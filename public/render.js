// Drawing: floors, furniture in fake 3D, people, effects and the minimap.
// It reads the shared state (me, peers, world, doors, solids, g, cv) from index.html.
//
// The 3D trick: the "camera" hangs CAM_H pixels above you, looking straight down. Anything with
// height is drawn bigger and pushed away from the centre of the screen the higher it is, so the
// top of a lamp slides past faster than its base as you walk. Tall things are drawn as a stack
// of slices from the floor up, which reads as solid sides.

const CAM_H = 1000;   // lower = stronger 3D
const WALL_H = 64, DOOR_H = 54, PERSON_Z = 18;
let theme = THEMES.toy;
let camX = 0, camY = 0, viewW = 0, viewH = 0;
// The camera normally sits on you. At the shuffleboard it eases over (and on small screens zooms
// out) so the whole table fits. viewZ is the zoom, viewOX/viewOY how far the camera is shifted.
let viewZ = 1, viewOX = 0, viewOY = 0;
const toWorld = (sx, sy) => ({ x: camX + (sx - innerWidth / 2) / viewZ, y: camY + (sy - innerHeight / 2) / viewZ });
const toScreen = (x, y) => ({ x: (x - camX) * viewZ + innerWidth / 2, y: (y - camY) * viewZ + innerHeight / 2 });
const dust = [];
let lastMeX = 0, lastMeY = 0;

// ---------- Styles ----------
// Each room has its own look (set by the server from the room's name). Step through a door and the
// whole view cross-fades into it. Your own pick (the 🎨 button) is used in the lobby.
let myTheme = 'toy', themeKey = null;
function applyTheme(key) { // switch what's on screen
  if (!THEMES[key]) key = 'toy';
  if (key === themeKey) return;
  themeKey = key; theme = THEMES[key];
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(theme.ui)) root.setProperty('--' + k, v);
  resize();
}
function setMyTheme(key) {
  if (!THEMES[key]) key = 'toy';
  myTheme = key;
  try { localStorage.setItem('pc-theme', key); } catch {}
  document.getElementById('style').textContent = '🎨 ' + THEMES[key].title;
}
function cycleTheme() {
  const i = THEME_ORDER.indexOf(myTheme);
  const next = THEME_ORDER[(i + 1) % THEME_ORDER.length];
  setMyTheme(next);
  const r = me.id && roomAt(me.x, me.y);
  if (r && r.style) toast(`🎨 Your style: ${THEMES[next].title}. You'll see it in the lobby; ${r.name} has its own look.`);
  else { startFade(); applyTheme(next); if (me.id) toast(`🎨 Style: ${THEMES[next].title}  (${THEME_ORDER.indexOf(next) + 1} of ${THEME_ORDER.length})`); }
}
document.getElementById('style').onclick = cycleTheme;

// cross-fade: keep a copy of the last frame and fade it out over the new look
const fadeCv = document.createElement('canvas');
let fadeAt = -1e9;
function startFade() {
  if (!cv.width) return;
  fadeCv.width = cv.width; fadeCv.height = cv.height;
  fadeCv.getContext('2d').drawImage(cv, 0, 0);
  fadeAt = performance.now();
}
function drawFade(now) {
  const t = (now - fadeAt) / 500;
  if (t >= 1) return;
  g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1 - t * t;
  g.drawImage(fadeCv, 0, 0, cv.width, cv.height); g.restore();
}

// Dim styles (Moody): darken everything, except pools of light round lamps, tables and people.
const darkCv = document.createElement('canvas'), dg = darkCv.getContext('2d');
function drawDarkness() {
  const w = Math.ceil(innerWidth / 2), h = Math.ceil(innerHeight / 2);
  if (darkCv.width !== w || darkCv.height !== h) { darkCv.width = w; darkCv.height = h; }
  dg.setTransform(1, 0, 0, 1, 0, 0); dg.globalCompositeOperation = 'source-over';
  dg.clearRect(0, 0, w, h);
  dg.fillStyle = `rgba(10,6,3,${theme.dark})`; dg.fillRect(0, 0, w, h);
  dg.setTransform(viewZ / 2, 0, 0, viewZ / 2, (innerWidth / 2 - camX * viewZ) / 2, (innerHeight / 2 - camY * viewZ) / 2);
  dg.globalCompositeOperation = 'destination-out';
  const light = (x, y, r, a = 1) => {
    if (!inView(x - r, y - r, x + r, y + r, 0)) return;
    const gr = dg.createRadialGradient(x, y, r * 0.15, x, y, r);
    gr.addColorStop(0, `rgba(0,0,0,${a})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
    dg.fillStyle = gr; dg.beginPath(); dg.arc(x, y, r, 0, Math.PI * 2); dg.fill();
  };
  for (const f of [...world.lobby.furniture, ...world.rooms.flatMap(r => r.furniture)]) {
    if (f.kind === 'lamp') light(f.x, f.y, 240);
    else if (f.kind === 'pooltable') for (const fx of [0.3, 0.7]) light(f.x + f.w * fx, f.y + f.h / 2, f.w * 0.55);
    else if (f.kind === 'shuffleboard') for (const fx of [0.1, 0.5, 0.9]) light(f.x + f.w * fx, f.y + f.h / 2, 150, 0.8);
    else if (f.kind === 'bar') light(f.x + f.w / 2, f.y + f.h / 2, f.w * 0.7, 0.8);
  }
  light(me.x, me.y, 190, 0.85);
  for (const p of peers.values()) if (p.hasPos) light(p.x, p.y, 140, 0.75);
  g.drawImage(darkCv, 0, 0, innerWidth, innerHeight);
}

function resize() {
  const px = theme.pixel || 0;
  const scale = px ? 1 / px : (devicePixelRatio || 1);
  cv.width = Math.ceil(innerWidth * scale); cv.height = Math.ceil(innerHeight * scale);
  cv.style.width = innerWidth + 'px'; cv.style.height = innerHeight + 'px';
  cv.classList.toggle('pixel', !!px);
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.imageSmoothingEnabled = !px;
}
addEventListener('resize', resize);
let _savedTheme = 'toy'; // default style for new visitors
try { _savedTheme = localStorage.getItem('pc-theme') || 'toy'; } catch {}
setMyTheme(_savedTheme);
applyTheme(myTheme);

// ---------- Geometry helpers ----------
function P(x, y, z) { // world point at height z -> where it appears (in world coordinates)
  const k = CAM_H / (CAM_H - z);
  return { x: camX + (x - camX) * k, y: camY + (y - camY) * k, k };
}
function rr(x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function disc(x, y, r) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); }
function inView(x0, y0, x1, y1, m = 160) {
  return x1 > camX - viewW / 2 - m && x0 < camX + viewW / 2 + m && y1 > camY - viewH / 2 - m && y0 < camY + viewH / 2 + m;
}
function distTo(x0, y0, x1, y1) { // how far the camera is from the nearest point of a footprint
  const dx = Math.max(x0 - camX, 0, camX - x1), dy = Math.max(y0 - camY, 0, camY - y1);
  return Math.hypot(dx, dy);
}
const fab = c => mapColor(c, FABRIC_KEYS, theme.fabrics);
const wood = c => mapColor(c, WOOD_KEYS, theme.woods);

// outline + glow for the top face of a solid (depends on the style)
function finish(top, edge) {
  const col = edge || (theme.outline === 'self' ? lighten(top, 0.35) : theme.outline);
  if (!col) return;
  g.strokeStyle = col; g.lineWidth = theme.outlineW || 1.5;
  if (theme.glow) { g.shadowColor = col; g.shadowBlur = theme.glow; }
  g.stroke();
  g.shadowBlur = 0;
}
// ink styles also outline the base, so objects get a chunky silhouette
function baseOutline() {
  if (!theme.outline || theme.outline === 'self') return;
  g.strokeStyle = theme.outline; g.lineWidth = (theme.outlineW || 1.5) * 1.6; g.stroke();
}

// a rounded box from height z0 to z1
function box(x, y, w, h, z0, z1, top, side, r = 0, edge) {
  side = side || shade(top, theme.sideShade);
  const b = P(x, y, z0); rr(b.x, b.y, w * b.k, h * b.k, r * b.k); baseOutline();
  g.fillStyle = side;
  const steps = Math.max(1, Math.ceil((z1 - z0) / 4));
  for (let i = 0; i < steps; i++) {
    const p = P(x, y, z0 + (z1 - z0) * i / steps);
    rr(p.x, p.y, w * p.k, h * p.k, r * p.k); g.fill();
  }
  const p = P(x, y, z1);
  g.fillStyle = top; rr(p.x, p.y, w * p.k, h * p.k, r * p.k); g.fill(); finish(top, edge);
  return p;
}
// a cylinder from height z0 to z1
function cyl(x, y, r, z0, z1, top, side) {
  side = side || shade(top, theme.sideShade);
  const b = P(x, y, z0); disc(b.x, b.y, r * b.k); baseOutline();
  g.fillStyle = side;
  const steps = Math.max(1, Math.ceil((z1 - z0) / 4));
  for (let i = 0; i < steps; i++) { const p = P(x, y, z0 + (z1 - z0) * i / steps); disc(p.x, p.y, r * p.k); g.fill(); }
  const p = P(x, y, z1);
  g.fillStyle = top; disc(p.x, p.y, r * p.k); g.fill(); finish(top);
  return p;
}

// ---------- Furniture ----------
function drawItem(f) {
  const T = theme;
  switch (f.kind) {
    case 'table': {
      for (let i = 0; i < f.seats; i++) {
        const a = i / f.seats * Math.PI * 2 + f.x;
        cyl(f.x + Math.cos(a) * (f.r + 14), f.y + Math.sin(a) * (f.r + 14), 10, 0, 16, T.chair);
      }
      const w = wood(f.color);
      cyl(f.x, f.y, 7, 0, 30, shade(w, 0.6));
      const p = cyl(f.x, f.y, f.r, 30, 36, w);
      g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 3 * p.k; disc(p.x, p.y, (f.r - 7) * p.k); g.stroke();
      break;
    }
    case 'hightable': {
      const w = wood(f.color);
      cyl(f.x, f.y, 5, 0, 48, shade(w, 0.6));
      const p = cyl(f.x, f.y, f.r, 48, 54, w);
      g.fillStyle = 'rgba(255,255,255,0.22)'; disc(p.x - 5 * p.k, p.y - 5 * p.k, f.r * 0.35 * p.k); g.fill();
      break;
    }
    case 'sofa': {
      const c = fab(f.color), horiz = f.w > f.h, backFirst = Math.round(f.x + f.y) % 2 === 0, t = 16;
      box(f.x, f.y, f.w, f.h, 0, 20, c, null, 10);
      // seat cushions, then the backrest (drawn after so it can lean over them)
      const seat = horiz ? { x: f.x + 6, y: backFirst ? f.y + t : f.y + 6, w: f.w - 12, h: f.h - t - 6 }
                         : { x: backFirst ? f.x + t : f.x + 6, y: f.y + 6, w: f.w - t - 6, h: f.h - 12 };
      const n = 3, p = P(seat.x, seat.y, 20);
      g.fillStyle = lighten(c, 0.16);
      for (let i = 0; i < n; i++) {
        if (horiz) rr(p.x + i * seat.w / n * p.k, p.y, (seat.w / n - 4) * p.k, seat.h * p.k, 6 * p.k);
        else rr(p.x, p.y + i * seat.h / n * p.k, seat.w * p.k, (seat.h / n - 4) * p.k, 6 * p.k);
        g.fill();
      }
      if (horiz) box(f.x, backFirst ? f.y : f.y + f.h - t, f.w, t, 20, 40, c, null, 7);
      else box(backFirst ? f.x : f.x + f.w - t, f.y, t, f.h, 20, 40, c, null, 7);
      break;
    }
    case 'armchair': {
      const c = fab(f.color);
      box(f.x, f.y, f.w, f.h, 0, 18, c, null, 12);
      const p = P(f.x + 9, f.y + 16, 18);
      g.fillStyle = lighten(c, 0.16); rr(p.x, p.y, (f.w - 18) * p.k, (f.h - 22) * p.k, 7 * p.k); g.fill();
      box(f.x, f.y, f.w, 14, 18, 36, c, null, 7);
      break;
    }
    case 'shelf': {
      const p = box(f.x, f.y, f.w, f.h, 0, 80, T.shelf, null, 2);
      const horiz = f.w > f.h, len = horiz ? f.w : f.h;
      for (let i = 5, k = 0; i < len - 9; i += 9 + (k % 3) * 2, k++) {
        g.fillStyle = T.books[(k * 7 + Math.round(f.x)) % T.books.length];
        if (horiz) g.fillRect(p.x + i * p.k, p.y + 4 * p.k, 7 * p.k, (f.h - 8) * p.k);
        else g.fillRect(p.x + 4 * p.k, p.y + i * p.k, (f.w - 8) * p.k, 7 * p.k);
      }
      break;
    }
    case 'plant': {
      cyl(f.x, f.y, f.r * 0.72, 0, 16, T.pot);
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2 + f.y;
        const p = P(f.x + Math.cos(a) * f.r * 0.6, f.y + Math.sin(a) * f.r * 0.6, 28 + (i % 2) * 6);
        g.fillStyle = T.leaf; disc(p.x, p.y, f.r * 0.52 * p.k); g.fill(); finish(T.leaf);
      }
      const p = P(f.x, f.y, 40);
      g.fillStyle = T.leafDark; disc(p.x, p.y, f.r * 0.45 * p.k); g.fill(); finish(T.leafDark);
      break;
    }
    case 'lamp': {
      cyl(f.x, f.y, 12, 0, 4, shade(T.lampShade, 0.5));
      const a = P(f.x, f.y, 4), b = P(f.x, f.y, 78);
      g.strokeStyle = T.lampPole; g.lineWidth = 3 * b.k; g.lineCap = 'round';
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      cyl(f.x, f.y, 20, 72, 94, shade(T.lampShade, 0.92), shade(T.lampShade, 0.7));
      const top = P(f.x, f.y, 94);
      g.shadowColor = T.lampShade; g.shadowBlur = T.glow ? 28 : 14;
      g.fillStyle = T.lampShade; disc(top.x, top.y, 11 * top.k); g.fill();
      g.shadowBlur = 0;
      break;
    }
    case 'shuffleboard': Shuffle.draw(f); break;
    case 'pooltable': Pool.draw(f); break;
    case 'bar': {
      for (let x = f.x + 24; x < f.x + f.w - 10; x += 52) cyl(x, f.y + f.h + 20, 11, 0, 28, T.chair);
      const c = T.bar, p = box(f.x, f.y, f.w, f.h, 0, 46, c, null, 8);
      g.fillStyle = 'rgba(255,255,255,0.16)'; rr(p.x + 6 * p.k, p.y + 6 * p.k, (f.w - 12) * p.k, 9 * p.k, 4 * p.k); g.fill();
      g.fillStyle = lighten(c, 0.75); g.font = `700 ${Math.round(13 * p.k)}px ${T.font}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('BAR', p.x + f.w / 2 * p.k, p.y + (f.h / 2 + 5) * p.k);
      break;
    }
  }
}
function itemBounds(f) {
  if (f.shape === 'circle') { const r = f.r + (f.reach || 0); return [f.x - r, f.y - r, f.x + r, f.y + r]; }
  return f.kind === 'bar' ? [f.x, f.y, f.x + f.w, f.y + f.h + 32] : [f.x, f.y, f.x + f.w, f.y + f.h];
}

// ---------- Floor layer (flat things, drawn first) ----------
function drawFloor(now) {
  const T = theme, x0 = Math.max(0, camX - viewW / 2 - 40), x1 = Math.min(world.w, camX + viewW / 2 + 40);
  const y0 = Math.max(0, camY - viewH / 2 - 40), y1 = Math.min(world.h, camY + viewH / 2 + 40);
  g.fillStyle = T.floor; g.fillRect(0, 0, world.w, world.h);
  if (T.checker) {
    g.fillStyle = T.checker;
    for (let x = Math.floor(x0 / 80) * 80; x < x1; x += 80)
      for (let y = Math.floor(y0 / 80) * 80; y < y1; y += 80) if (((x + y) / 80) % 2 === 0) g.fillRect(x, y, 80, 80);
  }
  for (const r of world.rooms) {
    if (!inView(r.x, r.y, r.x + r.w, r.y + r.h, 0)) continue;
    const fl = mapColor(r.floor, FLOOR_KEYS, T.floors);
    g.fillStyle = fl; g.fillRect(r.x, r.y, r.w, r.h);
    if (T.checker) {
      g.fillStyle = shade(fl, 0.95);
      for (let x = r.x; x < r.x + r.w; x += 40) for (let y = r.y; y < r.y + r.h; y += 40)
        if (((x - r.x + y - r.y) / 40) % 2 === 0) g.fillRect(x, y, Math.min(40, r.x + r.w - x), Math.min(40, r.y + r.h - y));
    }
  }
  if (T.grid) {
    const step = T.fineGrid ? 20 : 80;
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
      g.strokeStyle = T.fineGrid && x % 80 ? 'rgba(234,243,255,0.04)' : T.grid; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y1); g.stroke();
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      g.strokeStyle = T.fineGrid && y % 80 ? 'rgba(234,243,255,0.04)' : T.grid; g.lineWidth = 1;
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
    }
  }

  const all = [...world.lobby.furniture, ...world.rooms.flatMap(r => r.furniture)];
  // rugs
  for (const f of all) if (f.kind === 'rug' && inView(f.x, f.y, f.x + f.w, f.y + f.h)) {
    const c = fab(f.color);
    g.fillStyle = T.outline && T.outline !== 'self' ? lighten(c, 0.45) : c + '40';
    rr(f.x, f.y, f.w, f.h, 14); g.fill();
    if (T.outline && T.outline !== 'self') { g.strokeStyle = T.outline; g.lineWidth = T.outlineW; g.stroke(); }
    g.strokeStyle = T.glow ? c : c + '80'; g.lineWidth = 3;
    if (T.glow) { g.shadowColor = c; g.shadowBlur = 10; }
    rr(f.x + 9, f.y + 9, f.w - 18, f.h - 18, 9); g.stroke(); g.shadowBlur = 0;
  }
  // lamp light pools
  if (T.lampLight) for (const f of all) if (f.kind === 'lamp' && inView(f.x - 140, f.y - 140, f.x + 140, f.y + 140)) {
    const grd = g.createRadialGradient(f.x, f.y, 10, f.x, f.y, 140);
    grd.addColorStop(0, T.lampLight); grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd; disc(f.x, f.y, 140); g.fill();
  }
  // soft shadows under furniture
  if (T.shadow) {
    g.fillStyle = T.shadow;
    for (const f of all) {
      if (f.kind === 'rug') continue;
      const [a, b, c, d] = itemBounds(f);
      if (!inView(a, b, c, d)) continue;
      if (f.shape === 'circle') { disc(f.x + 7, f.y + 9, (f.kind === 'table' ? f.r + 18 : f.r) + 2); g.fill(); }
      else { rr(f.x + 7, f.y + 9, f.w, f.h, 10); g.fill(); }
    }
  }
  // open doorways get a threshold
  for (const r of world.rooms) if (doors[r.id]) {
    const d = r.door; g.fillStyle = T.glow ? T.doorTop + '55' : 'rgba(255,255,255,0.7)';
    g.fillRect(d.x, d.y + 4, d.w, d.h - 8);
  }
  // room names painted on the floor
  for (const r of world.rooms) {
    if (!inView(r.x, r.y, r.x + r.w, r.y + r.h, 0)) continue;
    const ly = r.y === 0 ? r.y + world.wall + 46 : r.y + r.h - world.wall - 44;
    g.font = `700 15px ${T.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = T.roomLabel;
    if (T.labelGlow) { g.shadowColor = T.roomLabel; g.shadowBlur = 12; }
    g.fillText((doors[r.id] ? '' : '🔒 ') + r.name + '  ♪', r.x + r.w / 2, ly);
    g.shadowBlur = 0;
  }
  // hearing range around you
  const grad = g.createRadialGradient(me.x, me.y, NEAR * 0.5, me.x, me.y, MAX_HEAR);
  grad.addColorStop(0, me.color + '22'); grad.addColorStop(1, me.color + '00');
  g.fillStyle = grad; disc(me.x, me.y, MAX_HEAR); g.fill();
  // lines to the people you can hear
  for (const p of peers.values()) if (p.hasPos && p.vol > 0.02) {
    g.strokeStyle = theme.glow ? `rgba(0,229,255,${p.vol * 0.4})` : `rgba(43,52,55,${p.vol * 0.3})`;
    if (theme === THEMES.blueprint) g.strokeStyle = `rgba(234,243,255,${p.vol * 0.4})`;
    g.lineWidth = 1 + p.vol * 2;
    g.beginPath(); g.moveTo(me.x, me.y); g.lineTo(p.x, p.y); g.stroke();
  }
  drawDust(now);
}

// ---------- Dust puffs when someone sprints ----------
function puff(x, y, dirx, diry) {
  dust.push({ x: x - dirx * 22 + (Math.random() - 0.5) * 14, y: y - diry * 22 + (Math.random() - 0.5) * 14,
    t: performance.now(), s: 0.7 + Math.random() * 0.6 });
  if (dust.length > 240) dust.shift();
}
function spawnDust() {
  const mdx = me.x - lastMeX, mdy = me.y - lastMeY, md = Math.hypot(mdx, mdy);
  if (me.sprinting && md > 0.5) puff(me.x, me.y, mdx / md, mdy / md);
  lastMeX = me.x; lastMeY = me.y;
  for (const p of peers.values()) {
    if (!p.hasPos || (p.spd || 0) < SPEED * 1.5) continue;
    const dx = p.tx - p.x, dy = p.ty - p.y, d = Math.hypot(dx, dy) || 1;
    if (Math.random() < 0.7) puff(p.x, p.y, dx / d, dy / d);
  }
}
function drawDust(now) {
  for (let i = dust.length - 1; i >= 0; i--) {
    const d = dust[i], age = (now - d.t) / 1000;
    if (age > 0.6) { dust.splice(i, 1); continue; }
    g.fillStyle = theme.dust + ((1 - age / 0.6) * 0.35).toFixed(3) + ')';
    disc(d.x, d.y - age * 10, (4 + age * 18) * d.s); g.fill();
  }
}

// ---------- People ----------
function avatar(x, y, r, color, name, level, alpha, vid, mirror) {
  const T = theme;
  if (T.shadow) { g.fillStyle = T.shadow; g.beginPath(); g.ellipse(x + 5, y + 8, r, r * 0.9, 0, 0, Math.PI * 2); g.fill(); }
  const p = P(x, y, PERSON_Z); x = p.x; y = p.y; r *= p.k;
  g.globalAlpha = alpha;
  if (level > 0.05) { // speaking ring
    g.strokeStyle = color; g.lineWidth = 3;
    if (T.glow) { g.shadowColor = color; g.shadowBlur = 16; }
    disc(x, y, r + 4 + level * 10); g.stroke(); g.shadowBlur = 0;
  }
  g.fillStyle = color; disc(x, y, r); g.fill();
  if (vid && vid.readyState >= 2 && vid.videoWidth) {
    // centre-crop the frame to a square and clip it to the circle
    const vw = vid.videoWidth, vh = vid.videoHeight, s = Math.min(vw, vh);
    g.save();
    disc(x, y, r - 2); g.clip();
    g.translate(x, y); if (mirror) g.scale(-1, 1);
    g.drawImage(vid, (vw - s) / 2, (vh - s) / 2, s, s, -r, -r, r * 2, r * 2);
    g.restore();
  } else {
    g.fillStyle = '#fff'; g.font = `700 ${Math.round(r * 0.6)}px ${T.font}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(name.replace(' (you)', '').slice(0, 1).toUpperCase(), x, y + 1);
  }
  if (T.bubbleRing === 'glow') {
    g.strokeStyle = color; g.lineWidth = 2; g.shadowColor = color; g.shadowBlur = 14;
    disc(x, y, r); g.stroke(); g.shadowBlur = 0;
  } else if (T.bubbleRing) {
    g.strokeStyle = T.bubbleRing; g.lineWidth = T.outlineW || 2; disc(x, y, r); g.stroke();
  }
  g.fillStyle = T.name; g.font = `${T.nameWeight} ${T.nameSize}px ${T.font}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(name, x, y + r + 14);
  g.globalAlpha = 1;
  return { x, y, r };
}

function drawReactions(list, x, y, r, now) {
  for (let i = list.length - 1; i >= 0; i--) {
    const age = (now - list[i].t) / 1000;
    if (age > 2.4) { list.splice(i, 1); continue; }
    g.globalAlpha = Math.min(1, (2.4 - age) * 2);
    g.font = `${28 + Math.min(age * 30, 8)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(list[i].e, x + Math.sin(age * 5 + i) * 8, y - r - 18 - age * 40);
  }
  g.globalAlpha = 1;
}

// ---------- One frame ----------
function draw(now, dt = 0.016) {
  const want = Shuffle.view() || Pool.view() || { x: me.x, y: me.y, z: 1 }, ease = 1 - Math.exp(-dt * 5);
  viewOX += (want.x - me.x - viewOX) * ease; viewOY += (want.y - me.y - viewOY) * ease;
  viewZ += (want.z - viewZ) * ease;
  if (Math.abs(viewZ - 1) < 0.002 && !Shuffle.view() && !Pool.view()) viewZ = 1;
  viewW = innerWidth / viewZ; viewH = innerHeight / viewZ; camX = me.x + viewOX; camY = me.y + viewOY;
  const here = roomAt(me.x, me.y), look = (here && here.style) || myTheme;
  if (look !== themeKey) { startFade(); applyTheme(look); }
  const T = theme, myRoom = here;
  g.fillStyle = T.outside; g.fillRect(0, 0, innerWidth, innerHeight);
  g.save(); g.translate(innerWidth / 2, innerHeight / 2); g.scale(viewZ, viewZ); g.translate(-camX, -camY);

  spawnDust();
  drawFloor(now);
  // where you're heading (a tap, or your finger while you hold and drag)
  if (walkTarget) {
    const pulse = (Math.sin(now / 160) + 1) / 2;
    g.strokeStyle = theme.ui.ink; g.globalAlpha = 0.45 + pulse * 0.25; g.lineWidth = 2.5;
    disc(walkTarget.x, walkTarget.y, 12 + pulse * 4); g.stroke();
    g.fillStyle = theme.ui.accent; disc(walkTarget.x, walkTarget.y, 4); g.fill();
    g.globalAlpha = 1;
  }

  // everything with height, plus people, sorted far-to-near so nearer things overlap farther ones
  const items = [];
  for (const s of solids) {
    if (s.kind || !inView(s.x, s.y, s.x + s.w, s.y + s.h)) continue; // walls only (furniture added below)
    items.push({ d: distTo(s.x, s.y, s.x + s.w, s.y + s.h), f: () => box(s.x, s.y, s.w, s.h, 0, WALL_H, T.wallTop, T.wallSide, 0, T.wallEdge) });
  }
  for (const r of world.rooms) if (!doors[r.id]) {
    const d = r.door;
    if (!inView(d.x, d.y, d.x + d.w, d.y + d.h)) continue;
    items.push({ d: distTo(d.x, d.y, d.x + d.w, d.y + d.h), f: () => {
      const p = box(d.x + 2, d.y - 2, d.w - 4, d.h + 4, 0, DOOR_H, T.doorTop, T.doorSide, 2);
      g.fillStyle = '#e8c96b'; disc(p.x + (d.w - 16) * p.k, p.y + (d.h / 2 + 2) * p.k, 4 * p.k); g.fill();
    } });
  }
  for (const f of [...world.lobby.furniture, ...world.rooms.flatMap(r => r.furniture)]) {
    if (f.kind === 'rug') continue;
    const b = itemBounds(f);
    if (!inView(...b)) continue;
    items.push({ d: distTo(...b), f: () => drawItem(f) });
  }
  const drawn = new Map();
  for (const p of peers.values()) {
    if (!p.hasPos || !inView(p.x - 60, p.y - 60, p.x + 60, p.y + 60)) continue;
    items.push({ d: Math.hypot(p.x - camX, p.y - camY), f: () => {
      drawn.set(p, avatar(p.x, p.y, bubbleR(p), p.info.color, p.info.name + linkNote(p), p.level, 0.4 + p.vol * 0.6, p.cam && p.vid, false));
    } });
  }
  items.sort((a, b) => b.d - a.d);
  for (const it of items) it.f();

  // closed rooms you're not in are dimmed: you can see in, but can't hear
  for (const r of world.rooms) if (!doors[r.id] && r !== myRoom) {
    g.fillStyle = T.glow ? 'rgba(0,0,0,0.35)' : 'rgba(43,52,55,0.16)'; g.fillRect(r.x, r.y, r.w, r.h);
  }

  // you, always on top, spinning if you've been nudged
  const spin = Math.min(1, Math.hypot(me.vx, me.vy) / NUDGE_SPEED);
  g.save(); g.translate(me.x, me.y); g.rotate(spin * now / 60); g.translate(-me.x, -me.y);
  avatar(me.x, me.y, BUBBLE_ME, me.color, me.name + ' (you)', me.level, 1, me.cam && me.vid, true);
  g.restore();
  // stamina ring while it's not full
  if (me.stamina < 0.999) {
    const R = BUBBLE_ME + 9;
    g.lineWidth = 4; g.lineCap = 'round';
    g.strokeStyle = 'rgba(128,128,128,0.25)'; disc(me.x, me.y, R); g.stroke();
    g.strokeStyle = me.stamina > 0.25 ? theme.ui.ink : theme.ui.accent;
    g.beginPath(); g.arc(me.x, me.y, R, -Math.PI / 2, -Math.PI / 2 + me.stamina * Math.PI * 2); g.stroke();
  }

  // overlays: reactions, who you can nudge, door prompt
  for (const [p, a] of drawn) {
    drawReactions(p.reactions, a.x, a.y, a.r, now);
    if (nudgeable(p)) {
      g.strokeStyle = theme.ui.ink + '66'; g.setLineDash([4, 5]); g.lineWidth = 2;
      disc(a.x, a.y, a.r + 8); g.stroke(); g.setLineDash([]);
    }
  }
  drawReactions(me.reactions, me.x, me.y, BUBBLE_ME, now);
  const near = doorNear();
  if (near) {
    const d = near.door, label = `E · ${doorLabel(near)}`, p = P(d.x + d.w / 2, d.y + d.h / 2, DOOR_H);
    g.font = `600 12px ${T.font}`;
    const w = g.measureText(label).width + 18;
    g.fillStyle = theme.ui.ink; g.globalAlpha = 0.9; rr(p.x - w / 2, p.y - 13, w, 26, 13); g.fill(); g.globalAlpha = 1;
    g.fillStyle = theme.ui.bg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, p.x, p.y + 1);
  }
  g.restore();
  if (T.dark) drawDarkness();
  drawMinimap(now);
  drawFade(now);
}

// ---------- Minimap (bottom-right, screen space) ----------
function minimapBox() {
  const small = innerWidth < 760;
  const w = small ? 132 : 220, h = Math.round(w * world.h / world.w);
  // on phones it sits above the emoji bar so the two don't collide; with a joystick it moves left
  if (TOUCH) return { x: 12, y: innerHeight - h - 78, w, h, s: w / world.w };
  return { x: innerWidth - w - 12, y: innerHeight - h - (small ? 78 : 14), w, h, s: w / world.w };
}

function drawMinimap(now) {
  const m = minimapBox(), s = m.s;
  const X = x => m.x + x * s, Y = y => m.y + y * s;
  const myRoom = roomAt(me.x, me.y);

  g.save();
  g.fillStyle = 'rgba(33,41,44,0.9)'; rr(m.x - 4, m.y - 4, m.w + 8, m.h + 8, 10); g.fill();
  rr(m.x, m.y, m.w, m.h, 6); g.clip();
  g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(m.x, m.y, m.w, m.h); // lobby floor

  // rooms: open ones faint, closed ones darker with a lock, yours highlighted
  for (const r of world.rooms) {
    const open = doors[r.id];
    g.fillStyle = r === myRoom ? 'rgba(255,255,255,0.22)' : open ? 'rgba(255,255,255,0.10)' : 'rgba(0,0,0,0.25)';
    g.fillRect(X(r.x), Y(r.y), r.w * s, r.h * s);
    g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 1;
    g.strokeRect(X(r.x) + 0.5, Y(r.y) + 0.5, r.w * s - 1, r.h * s - 1);
    const d = r.door;
    g.fillStyle = open ? 'rgba(43,52,55,0.9)' : '#c9a06e';
    g.fillRect(X(d.x), Y(d.y) - 1, d.w * s, Math.max(2, d.h * s) + 2);
    if (!open) {
      g.font = `${Math.max(8, Math.round(11 * s / 0.09))}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('🔒', X(r.x + r.w / 2), Y(r.y + r.h / 2));
    }
  }

  // the shuffleboard table
  for (const r of world.rooms) for (const f of r.furniture) if (f.kind === 'shuffleboard' || f.kind === 'pooltable') {
    if (f.kind === 'pooltable') { g.fillStyle = 'rgba(80,190,120,0.8)'; g.fillRect(X(f.x), Y(f.y), f.w * s, f.h * s); continue; }
    g.fillStyle = 'rgba(255,214,150,0.75)'; g.fillRect(X(f.x), Y(f.y), f.w * s, Math.max(2, f.h * s));
  }

  // the part of the space your screen is showing
  g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1;
  g.strokeRect(X(camX - viewW / 2) + 0.5, Y(camY - viewH / 2) + 0.5, viewW * s, viewH * s);

  // everyone else: coloured dots, a ring when they're talking
  for (const p of peers.values()) {
    if (!p.hasPos) continue;
    const px = X(p.x), py = Y(p.y);
    if (p.level > 0.08) { g.strokeStyle = p.info.color; g.lineWidth = 1.5; disc(px, py, 5 + p.level * 4); g.stroke(); }
    g.fillStyle = p.info.color; disc(px, py, 3.2); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.8)'; g.lineWidth = 1; g.stroke();
  }

  // you: a white dot with a gentle pulse so you can always find yourself
  const pulse = (Math.sin(now / 300) + 1) / 2;
  g.strokeStyle = `rgba(255,255,255,${0.35 + pulse * 0.4})`; g.lineWidth = 1.5;
  disc(X(me.x), Y(me.y), 6 + pulse * 2); g.stroke();
  g.fillStyle = '#fff'; disc(X(me.x), Y(me.y), 4); g.fill();
  g.fillStyle = me.color; disc(X(me.x), Y(me.y), 2.4); g.fill();
  g.restore();
}
