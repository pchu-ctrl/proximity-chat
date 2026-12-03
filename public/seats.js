// Sitting down and pushing furniture around.
//
// Sitting: click (or tap) a seat on a sofa, armchair, bench, stool or a chair at a table. You
// settle into it and the view zooms in on that group, so the table or sofa and the people round
// it fill your screen. Walk (keys, joystick, or click somewhere else) and you get up again.
//
// Pushing: walk into a lighter piece of furniture (chairs, sofas, small tables, plants, lamps) and
// you shove it along. Where it ends up is shared with everyone.
const Seats = (() => {
  let seat = null;          // { f, i } while you're sitting
  let pending = null;       // a seat you clicked from across the room: sit when you get there
  const byId = new Map(), dirty = new Set();
  const REACH = 170, PUSH_MAX = 5;

  function init(world) {
    seat = pending = null; byId.clear(); dirty.clear();
    for (const f of [...world.lobby.furniture, ...world.rooms.flatMap(r => r.furniture)]) if (f.id) byId.set(f.id, f);
  }

  // ---------- where you can sit ----------
  function seatsOf(f) {
    const out = [];
    switch (f.kind) {
      case 'sofa': {
        const horiz = f.w > f.h, backFirst = f.back ? (f.back === 'top' || f.back === 'left') : Math.round(f.x + f.y) % 2 === 0;
        const n = Math.max(2, Math.round((horiz ? f.w : f.h) / 52));
        for (let i = 0; i < n; i++) {
          if (horiz) out.push([f.x + (i + 0.5) * f.w / n, f.y + f.h / 2 + (backFirst ? 8 : -8)]);
          else out.push([f.x + f.w / 2 + (backFirst ? 8 : -8), f.y + (i + 0.5) * f.h / n]);
        }
        break;
      }
      case 'armchair': {
        const b = f.back || 'top', o = { top: [0, 5], bottom: [0, -5], left: [5, 0], right: [-5, 0] }[b];
        out.push([f.x + f.w / 2 + o[0], f.y + f.h / 2 + o[1]]);
        break;
      }
      case 'bench': {
        const horiz = f.w > f.h, n = Math.max(2, Math.round((horiz ? f.w : f.h) / 60));
        for (let i = 0; i < n; i++) out.push(horiz ? [f.x + (i + 0.5) * f.w / n, f.y + f.h / 2] : [f.x + f.w / 2, f.y + (i + 0.5) * f.h / n]);
        break;
      }
      case 'table':
        for (let i = 0; i < f.seats; i++) {
          const a = i / f.seats * Math.PI * 2 + f.x;
          out.push([f.x + Math.cos(a) * (f.r + 14), f.y + Math.sin(a) * (f.r + 14)]);
        }
        break;
      case 'island':
        for (let x = f.x + 34; x < f.x + f.w - 20; x += 58) out.push([x, f.y - 26], [x, f.y + f.h + 26]);
        break;
      case 'bar':
        for (let x = f.x + 24; x < f.x + f.w - 10; x += 52) out.push([x, f.y + f.h + 20]);
        break;
      case 'diningtable':
        for (let i = 0; i < f.seats; i++) { const cx = f.x + (i + 0.5) * f.w / f.seats; out.push([cx, f.y - 23], [cx, f.y + f.h + 23]); }
        break;
    }
    return out;
  }
  const allFurniture = () => [...world.lobby.furniture, ...world.rooms.flatMap(r => r.furniture)];
  const seatPos = s => seatsOf(s.f)[s.i];
  function taken(x, y) {
    for (const p of peers.values()) if (p.hasPos && Math.hypot(p.x - x, p.y - y) < 18) return true;
    return !!Cats.catAt(x, y);
  }
  const takenMsg = (x, y) => { const c = Cats.catAt(x, y); return c ? `🐈 ${c.name} is ${c.mode === 'sleep' ? 'curled up' : 'sitting'} there` : 'Someone is sitting there'; };

  // ---------- sitting ----------
  function sit(s) {
    const [x, y] = seatPos(s);
    if (taken(x, y)) { toast(takenMsg(x, y)); return; }
    seat = s; pending = null; walkTarget = null; steer = null;
    me.x = x; me.y = y; me.vx = me.vy = 0; sendPos(true);
  }
  function stand(dx = 0, dy = 0) {
    if (!seat) return;
    const [sx, sy] = seatPos(seat), f = seat.f;
    seat = null;
    // step out the way you're heading, or failing that, away from the furniture
    const cx = f.shape === 'circle' ? f.x : f.x + f.w / 2, cy = f.shape === 'circle' ? f.y : f.y + f.h / 2;
    let ux = dx, uy = dy;
    if (!ux && !uy) { ux = sx - cx; uy = sy - cy; }
    const n = Math.hypot(ux, uy) || 1; ux /= n; uy /= n;
    for (let d = 20; d < 200; d += 8) for (const turn of [0, 0.5, -0.5, 1, -1, 1.6, -1.6, Math.PI]) {
      const c = Math.cos(turn), s = Math.sin(turn), vx = ux * c - uy * s, vy = ux * s + uy * c;
      const x = sx + vx * d, y = sy + vy * d;
      if (!collides(x, y)) { me.x = x; me.y = y; sendPos(true); return; }
    }
  }
  // called each frame before you walk: keep you in your seat, or get up if you're trying to move
  function hold(dx, dy) {
    if (!seat) return false;
    if (dx || dy) { stand(dx, dy); return false; }
    const [x, y] = seatPos(seat);
    if (x !== me.x || y !== me.y) { me.x = x; me.y = y; }
    return true;
  }
  function update() {
    if (pending && !seat) {
      const [x, y] = seatPos(pending), d = Math.hypot(me.x - x, me.y - y);
      if (d < 95 || (!walkTarget && d < REACH)) sit(pending);
      else if (!walkTarget) pending = null; // gave up
    }
    // pushed furniture arriving from other people slides into place
    for (const f of byId.values()) if (f.tx !== undefined) {
      f.x += (f.tx - f.x) * 0.35; f.y += (f.ty - f.y) * 0.35;
      if (Math.abs(f.tx - f.x) + Math.abs(f.ty - f.y) < 0.3) { f.x = f.tx; f.y = f.ty; delete f.tx; delete f.ty; }
    }
  }

  // a click on a seat: sit there (walking over first if it's across the room)
  function pointerDown(e) {
    const w = toWorld(e.clientX, e.clientY);
    let best = null, bd = 26;
    for (const f of allFurniture()) {
      const ss = seatsOf(f);
      for (let i = 0; i < ss.length; i++) {
        const p = P(ss[i][0], ss[i][1], 18), d = Math.hypot(w.x - p.x, w.y - p.y);
        if (d < bd) { bd = d; best = { f, i }; }
      }
    }
    if (!best) return false;
    if (seat && seat.f === best.f && seat.i === best.i) return true; // already sitting here
    const [x, y] = seatPos(best);
    if (taken(x, y)) { toast(takenMsg(x, y)); return true; }
    if (seat) stand();
    if (Math.hypot(me.x - x, me.y - y) < REACH) sit(best);
    else { pending = best; walkTarget = { x, y, stuck: 0 }; }
    return true;
  }

  // while sitting, frame the group you're part of
  function view() {
    if (!seat) return null;
    const f = seat.f;
    let x0, y0, x1, y1;
    if (['table', 'island', 'bar', 'diningtable'].includes(f.kind)) {
      [x0, y0, x1, y1] = itemBounds(f);
      if (f.kind !== 'table') { // a long table or counter: just your end of it
        const [sx] = seatPos(seat);
        x0 = Math.max(x0, sx - 150); x1 = Math.min(x1, sx + 150);
      }
    } else { // a sofa or armchair: take in the coffee table and the other seats round it
      const [sx, sy] = seatPos(seat);
      x0 = x1 = sx; y0 = y1 = sy;
      for (const o of allFurniture()) {
        if (!['sofa', 'armchair', 'coffeetable', 'bench'].includes(o.kind)) continue;
        const [a, b, c, d] = itemBounds(o), ox = (a + c) / 2, oy = (b + d) / 2;
        if (Math.hypot(ox - sx, oy - sy) > 210) continue;
        x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d);
      }
    }
    const pad = Math.min(150, innerWidth * 0.12), w = x1 - x0 + pad * 2, h = y1 - y0 + pad * 2;
    const z = Math.max(1, Math.min(2.2, Math.min(innerWidth / w, innerHeight / h)));
    return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z };
  }

  // faint rings on free seats near you, so you can see where you can sit
  function drawHints(now) {
    if (seat) return;
    const pulse = (Math.sin(now / 400) + 1) / 2;
    for (const f of allFurniture()) {
      const ss = seatsOf(f);
      if (!ss.length) continue;
      for (const [x, y] of ss) {
        if (Math.hypot(me.x - x, me.y - y) > 200 || taken(x, y)) continue;
        const p = P(x, y, 22);
        g.strokeStyle = `rgba(255,255,255,${0.25 + pulse * 0.25})`; g.lineWidth = 1.5;
        disc(p.x, p.y, 9 * p.k); g.stroke();
      }
    }
  }

  // ---------- pushing ----------
  function hits(f, s) {
    const fr = f.shape === 'circle' ? f.r + (f.reach || 0) * 0.5 : 0;
    if (f.shape === 'circle' && s.shape === 'circle') return Math.hypot(f.x - s.x, f.y - s.y) < fr + s.r + (s.reach || 0) * 0.5;
    if (f.shape === 'circle') return circleRect(f.x, f.y, fr, s);
    if (s.shape === 'circle') return circleRect(s.x, s.y, s.r + (s.reach || 0) * 0.5, f);
    return f.x < s.x + s.w && s.x < f.x + f.w && f.y < s.y + s.h && s.y < f.y + f.h;
  }
  function blocked(f) {
    const [a, b, c, d] = f.shape === 'circle' ? [f.x - f.r, f.y - f.r, f.x + f.r, f.y + f.r] : [f.x, f.y, f.x + f.w, f.y + f.h];
    if (a < 0 || b < 0 || c > world.w || d > world.h) return true;
    for (const s of solids) if (s !== f && hits(f, s)) return true;
    for (const r of world.rooms) if (!doors[r.id] && hits(f, r.door)) return true;
    for (const p of peers.values()) if (p.hasPos && hits(f, { shape: 'circle', x: p.x, y: p.y, r: COLLIDE_R })) return true;
    return false;
  }
  // you walked into something at (x, y): if it's light enough, shove it and follow it
  function push(x, y, dx, dy) {
    if (seat) return false;
    let target = null;
    for (const s of solids) {
      const hit = s.shape === 'circle' ? Math.hypot(x - s.x, y - s.y) < COLLIDE_R + s.r : circleRect(x, y, COLLIDE_R, s);
      if (!hit) continue;
      if (!s.movable || target) return false; // a wall, or two things at once
      target = s;
    }
    if (!target) return false;
    const n = Math.hypot(dx, dy), k = Math.min(1, PUSH_MAX / (n || 1)) * 0.6;
    const mx = dx * k, my = dy * k;
    target.x += mx; target.y += my;
    if (blocked(target)) { target.x -= mx; target.y -= my; return false; }
    delete target.tx; delete target.ty;
    dirty.add(target);
    if (!collides(me.x + mx, me.y + my)) { me.x += mx; me.y += my; }
    return true;
  }
  setInterval(() => {
    if (!me.id || !dirty.size) return;
    for (const f of dirty) post('/item', { from: me.id, id: f.id, x: f.x, y: f.y });
    dirty.clear();
  }, 120);
  function onItem(m) {
    const f = byId.get(m.id);
    if (!f || dirty.has(f)) return;
    f.tx = m.x; f.ty = m.y;
  }

  return { init, update, hold, stand, pointerDown, view, drawHints, push, onItem, seatsOf, get seated() { return !!seat; } };
})();
