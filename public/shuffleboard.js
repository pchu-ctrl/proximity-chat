// Shuffleboard in the Game Room: two players take turns sliding pucks down the table.
//
// The server runs the physics for each throw and keeps the score, so everyone sees the same game.
// This file runs the same steps (same maths, same order as server.py) to animate the throw, then
// settles on the server's result. Table coordinates: x runs from the thrower's end (0) to the far
// end (L), y runs across the table (0..W).
const Shuffle = (() => {
  const COLORS = ['#ef476f', '#118ab2'];
  let C = null, table = null, room = null, state = null;
  let anim = null, acc = 0, aim = null, lastPanel = '', lastPanelAt = 0, pendingResult = false;
  const panel = document.getElementById('sb');

  function init(game, consts) {
    C = consts;
    table = room = null;
    for (const r of world.rooms) for (const f of r.furniture) if (f.kind === 'shuffleboard') { table = f; room = r; }
    if (!table) table = world.lobby.furniture.find(f => f.kind === 'shuffleboard') || null; // out in the open
    setState(game);
  }
  function setState(game) { state = game; anim = null; renderPanel(true); }

  // ---------- physics (mirrors sb_step in server.py) ----------
  function step(pucks) {
    const { R, MU, DT, E } = C;
    let moving = false, hit = 0;
    for (const p of pucks) {
      const vx = p.vx, vy = p.vy;
      if (vx !== 0 || vy !== 0) {
        const sp = Math.sqrt(vx * vx + vy * vy), dec = MU * DT;
        if (sp <= dec) { p.vx = 0; p.vy = 0; }
        else { const f = (sp - dec) / sp; p.vx = vx * f; p.vy = vy * f; moving = true; }
        p.x = p.x + p.vx * DT; p.y = p.y + p.vy * DT;
      }
    }
    const n = pucks.length;
    for (let i = 0; i < n; i++) {
      const a = pucks[i];
      for (let j = i + 1; j < n; j++) {
        const b = pucks[j];
        const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 > 0 && d2 < 4 * R * R) {
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          const rv = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
          if (rv < 0) {
            const imp = -(1 + E) * rv / 2;
            a.vx = a.vx - imp * nx; a.vy = a.vy - imp * ny;
            b.vx = b.vx + imp * nx; b.vy = b.vy + imp * ny;
            moving = true; hit = Math.max(hit, -rv);
          }
          const ov = (2 * R - d) / 2;
          a.x = a.x - nx * ov; a.y = a.y - ny * ov;
          b.x = b.x + nx * ov; b.y = b.y + ny * ov;
        }
      }
    }
    return [pucks.filter(p => p.x <= C.L && p.y >= 0 && p.y <= C.W), moving, hit];
  }

  // ---------- server messages ----------
  function onMessage(m) {
    state = m.game;
    if (m.shot) {
      anim = { pucks: [...m.shot.before, m.shot.puck].map(p => ({ ...p })), steps: 0 };
      acc = 0;
      pendingResult = state.phase === 'scored' || state.phase === 'won';
    } else anim = null;
    if (m.note && nearTable(500)) toast('🥌 ' + m.note);
    renderPanel(true);
  }
  function settled() {
    anim = null;
    if (pendingResult && nearTable(500)) {
      pendingResult = false;
      const r = state.result;
      if (state.phase === 'won') toast(`🏆 ${state.names[r.leader]} wins ${state.score[r.leader]}–${state.score[1 - r.leader]}!`);
      else if (r && r.leader !== null && r.points) toast(`🥌 ${state.names[r.leader]} scores ${r.points} this round`);
      else toast('🥌 No points this round');
    }
    renderPanel(true);
  }

  function update(dt) {
    if (!C || !table) return;
    if (anim) {
      acc += dt;
      let loud = 0;
      while (anim && acc >= C.DT) {
        acc -= C.DT;
        const [pk, moving, hit] = step(anim.pucks);
        anim.pucks = pk; loud = Math.max(loud, hit);
        if (!moving || ++anim.steps > 2400) settled();
      }
      if (loud > 25) clack(loud);
    }
    if (performance.now() - lastPanelAt > 300) renderPanel(false);
  }

  function clack(strength) {
    if (!ctx) return;
    const d = Math.hypot(me.x - (table.x + table.w / 2), me.y - (table.y + table.h / 2));
    const v = Math.min(1, strength / 400) * 0.5 * (roomAt(me.x, me.y) === room ? volumeAt(d * 0.6) : volumeAt(d) * 0.3);
    if (v < 0.01) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), gn = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(1400, t); o.frequency.exponentialRampToValueAtTime(500, t + 0.05);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
    o.connect(gn).connect(ctx.destination); o.start(t); o.stop(t + 0.08);
  }

  // ---------- helpers ----------
  const mySeat = () => state ? state.seats.indexOf(me.id) : -1;
  const throwSpot = () => ({ x: table.x + C.START, y: table.y + C.W / 2 });
  // only people in the Game Room itself (not just the other side of its wall) see the game
  // in its own room: anywhere in that room. Out in the open: within a few steps of the table
  function nearTable() {
    if (!table || roomAt(me.x, me.y) !== room) return false;
    if (room) return true;
    const dx = Math.max(table.x - me.x, 0, me.x - table.x - table.w), dy = Math.max(table.y - me.y, 0, me.y - table.y - table.h);
    return Math.hypot(dx, dy) < 380;
  }
  const canThrow = () => state && table && !anim && (state.phase === 'playing' || state.phase === 'scored')
    && state.seats[state.turn] === me.id;
  const onScreen = (x, y, z) => { const p = P(x, y, z); return toScreen(p.x, p.y); };

  // ---------- aiming: press on the puck or anywhere on the table, pull back, let go ----------
  // (the pull is measured from where you pressed, so on a phone you can start mid-table and
  // still have room to pull)
  // screen pixels of pull for a full-power throw: shorter on phones so it fits on the screen
  const pullLength = () => Math.min(160, innerWidth * 0.24);
  function pointerDown(e) {
    if (!canThrow()) return false;
    const s = throwSpot(), sp = onScreen(s.x, s.y, 40);
    const a = onScreen(table.x, table.y, 36), b = onScreen(table.x + table.w, table.y + table.h, 36);
    const onPuck = Math.hypot(e.clientX - sp.x, e.clientY - sp.y) < 46;
    const onTable = e.clientX > a.x - 24 && e.clientX < b.x + 24 && e.clientY > a.y - 24 && e.clientY < b.y + 24;
    if (!onPuck && !onTable) return false;
    if (Math.hypot(me.x - s.x, me.y - s.y) > 230) { toast('Walk up to the left end of the table to throw'); return true; }
    aim = { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY };
    walkTarget = null;
    try { cv.setPointerCapture(e.pointerId); } catch {}
    return true;
  }
  function aimShot() { // pull back = throw the other way; clamp to a sensible angle down the table
    let dx = aim.ox - aim.x, dy = aim.oy - aim.y;
    const len = Math.hypot(dx, dy);
    if (len < 14 || dx <= 0) return null;
    let a = Math.atan2(dy, dx);
    a = Math.max(-0.3, Math.min(0.3, a));
    const power = Math.min(1, len / pullLength());
    return { a, power, vx: Math.cos(a) * power * C.VMAX, vy: Math.sin(a) * power * C.VMAX };
  }
  cv.addEventListener('pointermove', e => { if (aim && e.pointerId === aim.id) { aim.x = e.clientX; aim.y = e.clientY; } });
  function release(e, cancel) {
    if (!aim || e.pointerId !== aim.id) return;
    const shot = cancel ? null : aimShot();
    aim = null;
    if (!shot) return;
    if (!canThrow()) return;
    post('/game', { from: me.id, action: 'shoot', vx: shot.vx, vy: shot.vy });
  }
  cv.addEventListener('pointerup', e => release(e, false));
  cv.addEventListener('pointercancel', e => release(e, true));

  // ---------- drawing ----------
  function draw(f) {
    if (!C) return;
    const T = theme, L = f.w, W = f.h;
    const frame = wood('#8c6845'), surface = theme === THEMES.blueprint ? '#15519c' : lighten(wood('#c49a6c'), 0.55);
    for (const [lx, ly] of [[14, 4], [L - 14, 4], [14, W - 4], [L - 14, W - 4]]) cyl(f.x + lx, f.y + ly, 5, 0, 24, shade(frame, 0.6));
    box(f.x - 10, f.y - 10, L + 20, W + 20, 22, 30, frame, null, 6);        // frame + gutters
    const s = box(f.x, f.y, L, W, 30, 36, surface, null, 2);                // playing surface
    const k = s.k, X = x => s.x + x * k, Y = y => s.y + y * k;
    // scoring zones at the far end, the foul line, and the throwing spot
    const zones = [[L - 120, L - 80, 1], [L - 80, L - 40, 2], [L - 40, L, 3]];
    for (const [a, b, n] of zones) {
      g.fillStyle = n === 3 ? 'rgba(255,107,107,0.22)' : n === 2 ? 'rgba(255,190,11,0.18)' : 'rgba(58,134,255,0.14)';
      g.fillRect(X(a), Y(0), (b - a) * k, W * k);
      g.fillStyle = T.ui.ink + '88'; g.font = `800 ${Math.round(15 * k)}px ${T.font}`;
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(n), X((a + b) / 2), Y(W / 2));
    }
    g.strokeStyle = T.ui.ink + '66'; g.lineWidth = 1.5 * k;
    for (const x of [C.FOUL, L - 120, L - 80, L - 40]) { g.beginPath(); g.moveTo(X(x), Y(2)); g.lineTo(X(x), Y(W - 2)); g.stroke(); }
    g.setLineDash([3 * k, 4 * k]); disc(X(C.START), Y(W / 2), (C.R + 5) * k); g.stroke(); g.setLineDash([]);

    const pucks = anim ? anim.pucks : state.pucks;
    for (const p of pucks) puck(f.x + p.x, f.y + p.y, COLORS[p.s]);
    // the next puck, waiting at the thrower's end
    if (!anim && state && (state.phase === 'playing' || state.phase === 'scored') && state.seats[state.turn]) {
      const sp = throwSpot();
      if (aim) drawAim(sp);
      puck(sp.x, sp.y, COLORS[state.turn], canThrow());
    }
  }
  function puck(x, y, color, glow) {
    if (glow) {
      const pulse = (Math.sin(performance.now() / 180) + 1) / 2, p = P(x, y, 36);
      g.strokeStyle = color; g.globalAlpha = 0.35 + pulse * 0.4; g.lineWidth = 3 * p.k;
      disc(p.x, p.y, (C.R + 6 + pulse * 3) * p.k); g.stroke(); g.globalAlpha = 1;
    }
    const top = cyl(x, y, C.R, 36, 41, color);
    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 1.6 * top.k;
    disc(top.x, top.y, C.R * 0.55 * top.k); g.stroke();
  }
  function drawAim(sp) {
    const shot = aimShot(), a = P(sp.x, sp.y, 38);
    // a rubber band from the puck, stretched as far as you've pulled
    const fx = a.x + (aim.x - aim.ox) / viewZ, fy = a.y + (aim.y - aim.oy) / viewZ;
    g.strokeStyle = theme.ui.ink + '55'; g.lineWidth = 2; g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(fx, fy); g.stroke(); g.setLineDash([]);
    if (!shot) return;
    // an arrow down the table, longer and redder with more power
    const len = 40 + shot.power * 160, ex = a.x + Math.cos(shot.a) * len, ey = a.y + Math.sin(shot.a) * len;
    const col = shot.power > 0.85 ? '#ef476f' : shot.power > 0.6 ? '#f4a261' : '#06d6a0';
    g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 4; g.lineCap = 'round';
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(ex, ey); g.stroke();
    g.beginPath(); g.moveTo(ex + Math.cos(shot.a) * 10, ey + Math.sin(shot.a) * 10);
    g.lineTo(ex + Math.cos(shot.a + 2.4) * 10, ey + Math.sin(shot.a + 2.4) * 10);
    g.lineTo(ex + Math.cos(shot.a - 2.4) * 10, ey + Math.sin(shot.a - 2.4) * 10); g.fill();
    g.font = `700 12px ${theme.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = theme.ui.ink; g.fillText(Math.round(shot.power * 100) + '%', a.x, a.y - 26);
  }

  // ---------- camera: when you're at the table, frame you and the whole board ----------
  function view() {
    if (!table || !state || mySeat() < 0) return null; // only players; people watching move freely
    const s = throwSpot();
    if (Math.hypot(me.x - s.x, me.y - s.y) > 260 || roomAt(me.x, me.y) !== room) return null;
    const x0 = Math.min(me.x, table.x) - 70, x1 = table.x + table.w + 30;
    const y0 = Math.min(me.y, table.y) - 70, y1 = Math.max(me.y, table.y + table.h) + 70;
    // leave space for the scoreboard on top and the buttons at the bottom
    const z = Math.min(1, innerWidth / (x1 - x0), (innerHeight - 300) / (y1 - y0));
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: Math.max(0.55, z) };
  }

  // ---------- scoreboard panel (shows when you're in the Game Room) ----------
  const escape = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function renderPanel(force) {
    lastPanelAt = performance.now();
    if (!state || !table || !me.id) return;
    const show = nearTable(380);
    if (!show) { if (panel.dataset.owner === 'sb') { panel.style.display = 'none'; panel.dataset.owner = ''; } lastPanel = ''; return; }
    const seat = mySeat(), st = state, left = i => C.PUCKS - st.thrown[i];
    const chip = i => st.seats[i]
      ? `<span class="chip${st.turn === i && st.phase !== 'won' && !anim ? ' turn' : ''}"><i style="background:${COLORS[i]}"></i>${escape(st.names[i])} ${st.score[i]}</span>`
      : `<span class="chip"><i style="background:${COLORS[i]}"></i><span class="msg">empty seat</span></span>`;
    let msg;
    const turnName = st.seats[st.turn] === me.id ? 'Your' : escape(st.names[st.turn]) + "'s";
    if (st.phase === 'waiting') msg = 'Grab a seat to play. First to 15 wins.';
    else if (anim) msg = '…';
    else if (st.phase === 'won') msg = `🏆 ${escape(st.names[st.result.leader])} wins!`;
    else {
      const r = st.result;
      const pre = st.phase === 'scored' ? (r && r.leader !== null && r.points ? `${escape(st.names[r.leader])} +${r.points}. ` : 'No points. ') : '';
      const pucksLeft = st.phase === 'scored' ? C.PUCKS : left(st.turn);
      msg = `${pre}${turnName} throw · ${pucksLeft} puck${pucksLeft === 1 ? '' : 's'} left`;
      if (st.seats[st.turn] === me.id) {
        const s = throwSpot();
        msg += Math.hypot(me.x - s.x, me.y - s.y) > 230
          ? '<br>Walk to the left end of the table'
          : '<br>Press on the table, pull back (left), let go';
      }
    }
    const buttons = [];
    if (seat < 0 && st.seats.includes(null)) buttons.push('<button data-a="join">Join game</button>');
    if (seat >= 0 && (st.phase === 'won' || st.phase === 'scored')) buttons.push('<button data-a="reset" class="quiet">New game</button>');
    if (seat >= 0) buttons.push('<button data-a="leave" class="quiet">Leave</button>');
    const html = `<div class="score">🥌 ${chip(0)}<span class="msg">vs</span>${chip(1)}</div><div class="msg">${msg}</div>${buttons.join('')}`
      + (st.phase === 'waiting' || seat >= 0 && st.shots === 0 ? '<div class="msg" style="font-size:11px;margin-top:4px">Furthest puck takes the round · zones 1/2/3 · 4 if it hangs off the end</div>' : '');
    if (html !== lastPanel || force || panel.dataset.owner !== 'sb') {
      panel.dataset.owner = 'sb';
      lastPanel = html; panel.innerHTML = html;
      panel.querySelectorAll('button').forEach(b => b.onclick = () => post('/game', { from: me.id, action: b.dataset.a }));
    }
    panel.style.display = 'block';
    // sit just below the top bar (which wraps onto two lines on phones)
    const hud = document.getElementById('hud').getBoundingClientRect();
    const clash = hud.right + 8 > (innerWidth - panel.offsetWidth) / 2;
    panel.style.top = (clash ? hud.bottom + 8 : 12) + 'px';
  }

  return { init, setState, onMessage, update, pointerDown, draw, view, step, get state() { return state; } };
})();
