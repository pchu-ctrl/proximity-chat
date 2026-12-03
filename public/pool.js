// Pool (8-ball) in the Pool Hall. Same idea as shuffleboard: the server runs every shot and the
// rules; this file replays the shot with the same steps (mirroring pool_step in server.py) so you
// can watch it roll, then settles on the server's result.
// Table coordinates: (0, 0) is the top-left corner of the cloth, x along the long side.
const Pool = (() => {
  const SEAT = ['#ef476f', '#118ab2'];
  const BALL = { 1: '#f2c230', 2: '#2257c9', 3: '#d6312b', 4: '#6a3fa0', 5: '#f07c22', 6: '#21894a', 7: '#7a2630', 8: '#151515' };
  const ballColor = n => n === 0 ? '#fbf8ef' : BALL[n > 8 ? n - 8 : n];
  let C = null, table = null, room = null, state = null;
  let anim = null, acc = 0, aim = null, lastPanel = '', lastPanelAt = 0, showNote = false;
  const panel = document.getElementById('sb');

  function init(st, consts) {
    C = consts;
    table = room = null;
    for (const r of world.rooms) for (const f of r.furniture) if (f.kind === 'pooltable') { table = f; room = r; }
    if (!table) table = world.lobby.furniture.find(f => f.kind === 'pooltable') || null; // out in the open
    setState(st);
  }
  function setState(st) { state = st; anim = null; renderPanel(true); }

  // ---------- physics (mirrors pool_step in server.py) ----------
  function step(balls) {
    const { R, MU, DT, E, CE, L, W } = C;
    let moving = false, hit = 0;
    for (const b of balls) {
      const vx = b.vx, vy = b.vy;
      if (vx !== 0 || vy !== 0) {
        const sp = Math.sqrt(vx * vx + vy * vy), dec = MU * DT;
        if (sp <= dec) { b.vx = 0; b.vy = 0; }
        else { const f = (sp - dec) / sp; b.vx = vx * f; b.vy = vy * f; moving = true; }
        b.x = b.x + b.vx * DT; b.y = b.y + b.vy * DT;
      }
    }
    const n = balls.length;
    for (let i = 0; i < n; i++) {
      const a = balls[i];
      for (let j = i + 1; j < n; j++) {
        const c = balls[j];
        const dx = c.x - a.x, dy = c.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 > 0 && d2 < 4 * R * R) {
          const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
          const rv = (c.vx - a.vx) * nx + (c.vy - a.vy) * ny;
          if (rv < 0) {
            const imp = -(1 + E) * rv / 2;
            a.vx = a.vx - imp * nx; a.vy = a.vy - imp * ny;
            c.vx = c.vx + imp * nx; c.vy = c.vy + imp * ny;
            moving = true; if (-rv > hit) hit = -rv;
          }
          const ov = (2 * R - d) / 2;
          a.x = a.x - nx * ov; a.y = a.y - ny * ov;
          c.x = c.x + nx * ov; c.y = c.y + ny * ov;
        }
      }
    }
    const potted = [], left = [];
    for (const b of balls) {
      let dropped = false;
      for (const [px, py, pr] of C.POCKETS) {
        const ddx = b.x - px, ddy = b.y - py;
        if (ddx * ddx + ddy * ddy < pr * pr) { dropped = true; break; }
      }
      if (dropped) { potted.push(b.n); continue; }
      if (b.x < R) { b.x = R; if (b.vx < 0) b.vx = -b.vx * CE; }
      else if (b.x > L - R) { b.x = L - R; if (b.vx > 0) b.vx = -b.vx * CE; }
      if (b.y < R) { b.y = R; if (b.vy < 0) b.vy = -b.vy * CE; }
      else if (b.y > W - R) { b.y = W - R; if (b.vy > 0) b.vy = -b.vy * CE; }
      left.push(b);
    }
    return [left, potted, moving, hit];
  }

  // ---------- server messages ----------
  function onMessage(m) {
    state = m.pool;
    if (m.shot) {
      anim = { balls: m.shot.before.map(b => b.n === 0 ? { ...b, vx: m.shot.vx, vy: m.shot.vy } : { ...b }), steps: 0 };
      acc = 0; showNote = true;
    } else anim = null;
    if (m.note && near(500)) toast('🎱 ' + m.note);
    renderPanel(true);
  }
  function settled() {
    anim = null;
    if (showNote && state.note && near(500)) toast('🎱 ' + state.note);
    showNote = false;
    renderPanel(true);
  }
  function update(dt) {
    if (!C || !table) return;
    if (anim) {
      acc += dt;
      let loud = 0, sank = false;
      while (anim && acc >= C.DT) {
        acc -= C.DT;
        const [left, potted, moving, hit] = step(anim.balls);
        anim.balls = left; loud = Math.max(loud, hit); if (potted.length) sank = true;
        if (!moving || ++anim.steps > 2400) settled();
      }
      if (loud > 30) sound(1600, 700, Math.min(1, loud / 500) * 0.5, 0.05);
      if (sank) sound(220, 90, 0.5, 0.18);
    }
    if (performance.now() - lastPanelAt > 300) renderPanel(false);
  }
  function sound(f0, f1, strength, len) {
    if (!ctx) return;
    const v = strength * (roomAt(me.x, me.y) === room ? volumeAt(distToTable() * 0.6) : volumeAt(distToTable()) * 0.3);
    if (v < 0.01) return;
    const t = ctx.currentTime, o = ctx.createOscillator(), gn = ctx.createGain();
    o.type = 'triangle'; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len * 0.7);
    gn.gain.setValueAtTime(v, t); gn.gain.exponentialRampToValueAtTime(0.001, t + len);
    o.connect(gn).connect(ctx.destination); o.start(t); o.stop(t + len + 0.01);
  }

  // ---------- helpers ----------
  const ox = () => table.x + table.rail, oy = () => table.y + table.rail;
  const mySeat = () => state ? state.seats.indexOf(me.id) : -1;
  function distToTable() { // from you to the nearest edge of the table
    const dx = Math.max(table.x - me.x, 0, me.x - table.x - table.w), dy = Math.max(table.y - me.y, 0, me.y - table.y - table.h);
    return Math.hypot(dx, dy);
  }
  // only people in the Pool Hall itself (not just the other side of its wall) see the game
  // (out in the open, rather than in its own room: within a few steps of the table)
  function near() { return !!table && roomAt(me.x, me.y) === room && (!!room || distToTable() < 380); }
  const myTurn = () => state && table && !anim && state.phase === 'playing' && state.seats[state.turn] === me.id;
  const cue = () => (anim ? anim.balls : state.balls).find(b => b.n === 0);
  const REACH = 150; // how close you need to stand to take a shot

  // ---------- aiming: press anywhere on the table, pull back, let go ----------
  const pullLength = () => Math.min(170, innerWidth * 0.3);
  function pointerDown(e) {
    if (!myTurn()) return false;
    const a = toScreen(P(table.x, table.y, 30).x, P(table.x, table.y, 30).y);
    const bp = P(table.x + table.w, table.y + table.h, 30), b = toScreen(bp.x, bp.y);
    if (e.clientX < a.x - 24 || e.clientX > b.x + 24 || e.clientY < a.y - 24 || e.clientY > b.y + 24) return false;
    if (distToTable() > REACH) { toast('Walk up to the table to take your shot'); return true; }
    aim = { id: e.pointerId, ox: e.clientX, oy: e.clientY, x: e.clientX, y: e.clientY };
    walkTarget = null;
    try { cv.setPointerCapture(e.pointerId); } catch {}
    return true;
  }
  function aimShot() { // pull back = shoot the other way
    const dx = aim.ox - aim.x, dy = aim.oy - aim.y, len = Math.hypot(dx, dy);
    if (len < 12) return null;
    const power = Math.min(1, len / pullLength());
    const v = C.VMAX * Math.pow(power, 1.6); // gentle at the low end, for soft touches
    return { ux: dx / len, uy: dy / len, power, vx: dx / len * v, vy: dy / len * v };
  }
  cv.addEventListener('pointermove', e => { if (aim && e.pointerId === aim.id) { aim.x = e.clientX; aim.y = e.clientY; } });
  function release(e, cancel) {
    if (!aim || e.pointerId !== aim.id) return;
    const shot = cancel ? null : aimShot();
    aim = null;
    if (shot && myTurn()) post('/pool', { from: me.id, action: 'shoot', vx: shot.vx, vy: shot.vy });
  }
  cv.addEventListener('pointerup', e => release(e, false));
  cv.addEventListener('pointercancel', e => release(e, true));

  // where the aim line first meets a ball or a cushion (for the guide line)
  function firstContact(c, ux, uy) {
    const R = C.R;
    let best = Infinity, ghost = null;
    for (const b of state.balls) {
      if (b.n === 0) continue;
      const fx = b.x - c.x, fy = b.y - c.y, t = fx * ux + fy * uy;
      if (t <= 0) continue;
      const off2 = fx * fx + fy * fy - t * t, rr = 4 * R * R;
      if (off2 > rr) continue;
      const d = t - Math.sqrt(rr - off2);
      if (d < best) { best = d; ghost = b; }
    }
    const walls = [ux < 0 ? (R - c.x) / ux : ux > 0 ? (C.L - R - c.x) / ux : Infinity,
                   uy < 0 ? (R - c.y) / uy : uy > 0 ? (C.W - R - c.y) / uy : Infinity];
    const wall = Math.min(...walls);
    if (wall < best) return { d: wall, ball: null };
    return { d: best, ball: ghost };
  }

  // ---------- drawing ----------
  function draw(f) {
    if (!C) return;
    const T = theme, rail = f.rail, X0 = ox(), Y0 = oy(), L = C.L, W = C.W, R = C.R;
    const woodC = wood('#8c6845'), felt = theme === THEMES.blueprint ? '#15519c' : theme === THEMES.neon ? '#0d5c63' : '#1f7a4d';
    for (const [lx, ly] of [[18, 18], [f.w - 18, 18], [18, f.h - 18], [f.w - 18, f.h - 18]]) cyl(f.x + lx, f.y + ly, 9, 0, 22, shade(woodC, 0.55));
    box(f.x, f.y, f.w, f.h, 20, 29, woodC, null, 10);
    const cl = box(X0, Y0, L, W, 29, 30, felt, shade(felt, 0.7), 2);
    const k = cl.k, sx = x => cl.x + x * k, sy = y => cl.y + y * k;
    // a soft pool of light from the lamp over the table
    const grd = g.createRadialGradient(sx(L / 2), sy(W / 2), 10, sx(L / 2), sy(W / 2), L * 0.6 * k);
    grd.addColorStop(0, 'rgba(255,240,200,0.20)'); grd.addColorStop(1, 'rgba(255,240,200,0)');
    g.fillStyle = grd; g.fillRect(cl.x, cl.y, L * k, W * k);
    // head string and foot spot
    g.strokeStyle = 'rgba(255,255,255,0.18)'; g.lineWidth = 1.2 * k;
    g.beginPath(); g.moveTo(sx(L * 0.25), sy(4)); g.lineTo(sx(L * 0.25), sy(W - 4)); g.stroke();
    g.fillStyle = 'rgba(255,255,255,0.3)'; disc(sx(L * 0.72), sy(W / 2), 2 * k); g.fill();
    // pockets
    g.fillStyle = '#0b0b0b';
    for (const [px, py, pr] of C.POCKETS) { disc(sx(Math.max(0, Math.min(L, px))), sy(Math.max(0, Math.min(W, py))), (pr - 3) * k); g.fill(); }
    // cushions (the rails, raised a little above the cloth)
    const rc = shade(felt, 0.82), rt = woodC;
    box(f.x, f.y, f.w, rail, 30, 35, rt, null, 6); box(f.x, f.y + f.h - rail, f.w, rail, 30, 35, rt, null, 6);
    box(f.x, f.y, rail, f.h, 30, 35, rt, null, 6); box(f.x + f.w - rail, f.y, rail, f.h, 30, 35, rt, null, 6);
    g.fillStyle = rc; // the cushion lip
    g.fillRect(sx(0), sy(-3), L * k, 3 * k); g.fillRect(sx(0), sy(W), L * k, 3 * k);
    g.fillRect(sx(-3), sy(0), 3 * k, W * k); g.fillRect(sx(L), sy(0), 3 * k, W * k);
    g.fillStyle = '#0b0b0b'; // pockets again so they cut through the lip
    for (const [px, py, pr] of C.POCKETS) { const p = P(X0 + Math.max(0, Math.min(L, px)), Y0 + Math.max(0, Math.min(W, py)), 30); disc(p.x, p.y, (pr - 3) * p.k); g.fill(); }
    // little diamonds on the rails
    g.fillStyle = 'rgba(255,240,210,0.8)';
    for (let i = 1; i < 8; i++) if (i !== 4) for (const y of [-rail / 2, W + rail / 2]) { const p = P(X0 + L * i / 8, Y0 + y, 35); disc(p.x, p.y, 1.6 * p.k); g.fill(); }
    for (let i = 1; i < 4; i++) for (const x of [-rail / 2, L + rail / 2]) { const p = P(X0 + x, Y0 + W * i / 4, 35); disc(p.x, p.y, 1.6 * p.k); g.fill(); }

    const balls = anim ? anim.balls : state.balls;
    if (aim) drawGuide();
    for (const b of balls) ball(X0 + b.x, Y0 + b.y, b.n);
    if (aim) drawCue();
    // glow on the cue ball when it's your shot
    if (myTurn() && !aim) {
      const c = cue(); if (c) {
        const pulse = (Math.sin(performance.now() / 180) + 1) / 2, p = P(X0 + c.x, Y0 + c.y, 30 + R);
        g.strokeStyle = SEAT[state.turn]; g.globalAlpha = 0.4 + pulse * 0.4; g.lineWidth = 2.5 * p.k;
        disc(p.x, p.y, (R + 5 + pulse * 3) * p.k); g.stroke(); g.globalAlpha = 1;
      }
    }
  }
  function ball(x, y, n) {
    const R = C.R, s = P(x + 2, y + 3, 30);
    g.fillStyle = 'rgba(0,0,0,0.3)'; disc(s.x, s.y, R * s.k); g.fill();
    const p = P(x, y, 30 + R), r = R * p.k;
    const col = ballColor(n);
    g.fillStyle = n > 8 ? '#fbf8ef' : col; disc(p.x, p.y, r); g.fill();
    if (n > 8) { // stripe: a coloured band across the middle
      g.save(); disc(p.x, p.y, r); g.clip(); g.fillStyle = col; g.fillRect(p.x - r, p.y - r * 0.55, r * 2, r * 1.1); g.restore();
    }
    if (n > 0) { g.fillStyle = '#fff'; disc(p.x, p.y, r * 0.38); g.fill(); }
    if (theme.outline && theme.outline !== 'self') { g.strokeStyle = theme.outline; g.lineWidth = 1; disc(p.x, p.y, r); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,0.55)'; disc(p.x - r * 0.35, p.y - r * 0.4, r * 0.25); g.fill();
  }
  function drawGuide() {
    const shot = aimShot(), c = cue();
    if (!shot || !c) return;
    const hit = firstContact(c, shot.ux, shot.uy), X0 = ox(), Y0 = oy(), z = 30 + C.R;
    const a = P(X0 + c.x, Y0 + c.y, z), b = P(X0 + c.x + shot.ux * hit.d, Y0 + c.y + shot.uy * hit.d, z);
    g.strokeStyle = 'rgba(255,255,255,0.65)'; g.lineWidth = 1.5; g.setLineDash([5, 5]);
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); g.setLineDash([]);
    g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 1.5; disc(b.x, b.y, C.R * b.k); g.stroke(); // ghost ball
    if (hit.ball) { // which way the object ball will head
      const hb = hit.ball, gx = c.x + shot.ux * hit.d, gy = c.y + shot.uy * hit.d;
      const nx = hb.x - gx, ny = hb.y - gy, nl = Math.hypot(nx, ny) || 1;
      const s = P(X0 + hb.x, Y0 + hb.y, z), e = P(X0 + hb.x + nx / nl * 40, Y0 + hb.y + ny / nl * 40, z);
      g.strokeStyle = 'rgba(255,230,140,0.8)'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(s.x, s.y); g.lineTo(e.x, e.y); g.stroke();
    }
  }
  function drawCue() {
    const shot = aimShot(), c = cue();
    if (!c) return;
    const ux = shot ? shot.ux : 1, uy = shot ? shot.uy : 0, pull = shot ? shot.power : 0;
    const X0 = ox(), Y0 = oy(), z = 30 + C.R + 2;
    const gap = C.R + 4 + pull * 36, len = 190;
    const tip = P(X0 + c.x - ux * gap, Y0 + c.y - uy * gap, z), butt = P(X0 + c.x - ux * (gap + len), Y0 + c.y - uy * (gap + len), z + 18);
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 6; g.beginPath(); g.moveTo(tip.x + 3, tip.y + 4); g.lineTo(butt.x + 3, butt.y + 4); g.stroke();
    g.strokeStyle = '#d9b07a'; g.lineWidth = 4; g.beginPath(); g.moveTo(tip.x, tip.y); g.lineTo(butt.x, butt.y); g.stroke();
    const mid = { x: tip.x + (butt.x - tip.x) * 0.55, y: tip.y + (butt.y - tip.y) * 0.55 };
    g.strokeStyle = '#3b2416'; g.lineWidth = 6; g.beginPath(); g.moveTo(mid.x, mid.y); g.lineTo(butt.x, butt.y); g.stroke();
    g.fillStyle = '#4a90d9'; disc(tip.x, tip.y, 2.2); g.fill();
    if (shot) {
      g.font = `700 12px ${theme.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = theme.ui.ink; g.fillText(Math.round(shot.power * 100) + '%', butt.x, butt.y - 14);
    }
  }

  // ---------- camera: frame you and the table while you play ----------
  function view() {
    if (!table || !state || mySeat() < 0 || roomAt(me.x, me.y) !== room || distToTable() > 260) return null;
    const x0 = Math.min(me.x - 60, table.x - 20), x1 = Math.max(me.x + 60, table.x + table.w + 20);
    const y0 = Math.min(me.y - 60, table.y - 20), y1 = Math.max(me.y + 60, table.y + table.h + 20);
    const z = Math.min(1, innerWidth / (x1 - x0), (innerHeight - 300) / (y1 - y0));
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: Math.max(0.5, z) };
  }

  // ---------- scoreboard (shares the panel with shuffleboard; only one table is ever nearby) ----------
  const escape = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  function left(i) {
    const grp = state.groups[i];
    if (!grp) return null;
    return state.balls.filter(b => grp === 'solids' ? b.n >= 1 && b.n <= 7 : b.n >= 9).length;
  }
  function renderPanel(force) {
    lastPanelAt = performance.now();
    if (!state || !table || !me.id) return;
    if (!near(380)) { if (panel.dataset.owner === 'pool') { panel.style.display = 'none'; panel.dataset.owner = ''; } lastPanel = ''; return; }
    const st = state, seat = mySeat();
    const chip = i => st.seats[i]
      ? `<span class="chip${st.turn === i && st.phase === 'playing' && !anim ? ' turn' : ''}"><i style="background:${SEAT[i]}"></i>${escape(st.names[i])}${st.groups[i] ? ` · ${st.groups[i]} ${left(i)}` : ''}</span>`
      : `<span class="chip"><i style="background:${SEAT[i]}"></i><span class="msg">empty seat</span></span>`;
    let msg;
    if (st.phase === 'waiting') msg = 'Grab a cue for 8-ball. Pot your group, then the 8.';
    else if (anim) msg = '…';
    else if (st.phase === 'won') msg = escape(st.note);
    else {
      const who = st.seats[st.turn] === me.id ? 'Your' : escape(st.names[st.turn]) + "'s";
      msg = (st.note ? escape(st.note) + '<br>' : '') + `${who} shot`;
      if (st.seats[st.turn] === me.id) msg += distToTable() > REACH ? ' · walk up to the table' : ' · press on the table, pull back, let go';
    }
    const buttons = [];
    if (seat < 0 && st.seats.includes(null)) buttons.push('<button data-a="join">Join game</button>');
    if (seat >= 0) buttons.push('<button data-a="reset" class="quiet">New rack</button><button data-a="leave" class="quiet">Leave</button>');
    const html = `<div class="score">🎱 ${chip(0)}<span class="msg">vs</span>${chip(1)}</div><div class="msg">${msg}</div>${buttons.join('')}`;
    if (html !== lastPanel || force || panel.dataset.owner !== 'pool') {
      panel.dataset.owner = 'pool';
      lastPanel = html; panel.innerHTML = html;
      panel.querySelectorAll('button').forEach(b => b.onclick = () => post('/pool', { from: me.id, action: b.dataset.a }));
    }
    panel.style.display = 'block';
    const hud = document.getElementById('hud').getBoundingClientRect();
    const clash = hud.right + 8 > (innerWidth - panel.offsetWidth) / 2;
    panel.style.top = (clash ? hud.bottom + 8 : 12) + 'px';
  }

  return { init, setState, onMessage, update, pointerDown, draw, view, step, get state() { return state; } };
})();
