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
// One style for the whole map. Rooms get their character from lighting instead (see drawLighting).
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
  const sb = document.getElementById('style'); if (sb) sb.textContent = '🎨 ' + THEMES[key].title;
}
function cycleTheme() {
  const i = THEME_ORDER.indexOf(myTheme);
  const next = THEME_ORDER[(i + 1) % THEME_ORDER.length];
  setMyTheme(next);
  startFade(); applyTheme(next);
  if (me.id) toast(`🎨 Style: ${THEMES[next].title}  (${THEME_ORDER.indexOf(next) + 1} of ${THEME_ORDER.length})`);
}
const _styleBtn = document.getElementById('style'); if (_styleBtn) _styleBtn.onclick = cycleTheme;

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

// ---------- Lighting ----------
// Each room has its own light, like rooms in a house: a darkness layer clipped to the room (warm or
// cool tinted), with pools of light cut out round its lamps, fire, tables and people. Coloured glows
// (firelight, neon) are then added on top.
const darkCv = document.createElement('canvas'), dg = darkCv.getContext('2d');
const TINT = { warm: '14,8,3', cool: '3,7,18' };
const flicker = (now, seed = 0) => 0.78 + 0.12 * Math.sin(now / 83 + seed) + 0.1 * Math.sin(now / 47 + seed * 3);
function lightsIn(furn, light, now) {
  for (const f of furn) {
    if (f.kind === 'lamp') light(f.x, f.y, 175, 0.9);
    else if (f.kind === 'pooltable') for (const fx of [0.3, 0.7]) light(f.x + f.w * fx, f.y + f.h / 2, f.w * 0.42, 0.9);
    else if (f.kind === 'shuffleboard') for (const fx of [0.1, 0.5, 0.9]) light(f.x + f.w * fx, f.y + f.h / 2, 150, 0.8);
    else if (f.kind === 'bar') light(f.x + f.w / 2, f.y + f.h / 2, f.w * 0.7, 0.8);
    else if (f.kind === 'piano') light(f.x + f.w / 2, f.y + f.h * 0.7, 170, 0.75);
    else if (f.kind === 'island') for (const fx of [0.25, 0.75]) light(f.x + f.w * fx, f.y + f.h / 2, 190, 0.9);
    else if (f.kind === 'diningtable') light(f.x + f.w / 2, f.y + f.h / 2, Math.max(220, f.w * 0.8), 0.95);
    else if (f.kind === 'counter') light(f.x + f.w / 2, f.y + f.h / 2, 110, 0.5);
    else if (f.kind === 'firepit') light(f.x, f.y, 260 * (0.94 + 0.06 * flicker(now, 2)), 1);
    else if (f.kind === 'stringlights') for (const [x, y] of f.points) light(x, y, 140, 0.55);
    else if (f.kind === 'neonsign') light(f.x, f.y, 170, 0.55);
    else if (f.kind === 'fireplace') {
      const fy = f.facing === 'up' ? f.y : f.y + f.h;
      light(f.x + f.w / 2, fy, 330 * (0.94 + 0.06 * flicker(now)), 1);
    }
  }
}
function drawLighting(now) {
  const w = Math.ceil(innerWidth / 2), h = Math.ceil(innerHeight / 2);
  if (darkCv.width !== w || darkCv.height !== h) { darkCv.width = w; darkCv.height = h; }
  dg.setTransform(1, 0, 0, 1, 0, 0); dg.globalCompositeOperation = 'source-over';
  dg.clearRect(0, 0, w, h);
  dg.setTransform(viewZ / 2, 0, 0, viewZ / 2, (innerWidth / 2 - camX * viewZ) / 2, (innerHeight / 2 - camY * viewZ) / 2);
  const light = (x, y, r, a = 1) => {
    if (!inView(x - r, y - r, x + r, y + r, 0)) return;
    const gr = dg.createRadialGradient(x, y, r * 0.15, x, y, r);
    gr.addColorStop(0, `rgba(0,0,0,${a})`); gr.addColorStop(1, 'rgba(0,0,0,0)');
    dg.fillStyle = gr; dg.beginPath(); dg.arc(x, y, r, 0, Math.PI * 2); dg.fill();
  };
  const lightPeople = (inside) => {
    if (inside(me.x, me.y)) light(me.x, me.y, 150, 0.7);
    for (const p of people()) if (p.hasPos && inside(p.x, p.y)) light(p.x, p.y, 120, 0.65);
  };
  let any = false;
  // the hall, kitchen, dining room and patio: each lit on its own, like the rooms
  const inA = (a, x, y) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h;
  for (const a of world.areas || []) {
    const v = a.vibe || {}, dark = Math.max(v.dark || 0, theme.dark || 0);
    if (!dark || !inView(a.x, a.y, a.x + a.w, a.y + a.h, 0)) continue;
    any = true; dg.save();
    dg.beginPath(); dg.rect(a.x, a.y, a.w, a.h); dg.clip();
    dg.fillStyle = `rgba(${TINT[v.tint] || TINT.warm},${Math.min(0.72, dark * 1.2)})`; dg.fillRect(a.x, a.y, a.w, a.h);
    dg.globalCompositeOperation = 'destination-out';
    lightsIn(world.lobby.furniture.filter(f => inA(a, f.x, f.y) || f.kind === 'stringlights' && a.vibe.outdoor), light, now);
    lightPeople((x, y) => inA(a, x, y) && !roomAt(x, y));
    dg.restore();
  }
  for (const r of world.rooms) {
    const v = r.vibe || {}, dark = Math.max(v.dark || 0, theme.dark || 0);
    if (!dark || !inView(r.x, r.y, r.x + r.w, r.y + r.h, 0)) continue;
    any = true; dg.save();
    dg.beginPath(); dg.rect(r.x, r.y, r.w, r.h); dg.clip();
    dg.fillStyle = `rgba(${TINT[v.tint] || TINT.warm},${Math.min(0.72, dark * 1.2)})`; dg.fillRect(r.x, r.y, r.w, r.h);
    dg.globalCompositeOperation = 'destination-out';
    lightsIn(r.furniture, light, now); lightPeople((x, y) => roomAt(x, y) === r);
    dg.restore();
  }
  if (any) g.drawImage(darkCv, 0, 0, innerWidth, innerHeight);
}

// Coloured light drawn over the darkness (world coordinates): firelight, neon strips and signs.
function drawGlows(now) {
  g.save(); g.globalCompositeOperation = 'lighter';
  const glow = (x, y, r, rgb, a) => {
    if (!inView(x - r, y - r, x + r, y + r, 0)) return;
    const gr = g.createRadialGradient(x, y, 0, x, y, r);
    gr.addColorStop(0, `rgba(${rgb},${a})`); gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr; disc(x, y, r); g.fill();
  };
  for (const r of world.rooms) {
    if (!inView(r.x, r.y, r.x + r.w, r.y + r.h, 0)) continue;
    const v = r.vibe || {};
    g.save(); g.beginPath(); g.rect(r.x, r.y, r.w, r.h); g.clip();
    if (v.dark) { // tint the whole room: amber lamplight, or a cool night-time blue
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = v.tint === 'cool' ? `rgba(140,165,255,${v.dark * 0.7})` : `rgba(255,170,95,${v.dark * 0.75})`;
      g.fillRect(r.x, r.y, r.w, r.h);
      g.globalCompositeOperation = 'lighter';
    }
    for (const f of r.furniture) {
      if (f.kind === 'fireplace') {
        const fy = f.facing === 'up' ? f.y - 10 : f.y + f.h + 10, k = flicker(now);
        glow(f.x + f.w / 2, fy, 300 * (0.95 + 0.05 * k), '255,120,40', 0.30 * k);
        glow(f.x + f.w / 2, fy, 110, '255,190,90', 0.25 * k);
      } else if (f.kind === 'lamp' && (v.dark || 0) >= 0.3) glow(f.x, f.y, 150, '255,190,110', 0.10);
    }
    if (v.neon) { // a neon strip running round the room, just inside the walls
      const W = world.wall + 6, x0 = r.x + W, y0 = r.y + W, x1 = r.x + r.w - W, y1 = r.y + r.h - W;
      const segs = [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]];
      g.lineWidth = 3; g.lineCap = 'round';
      segs.forEach((s, i) => {
        const c = v.neon[i % v.neon.length], pulse = 0.75 + 0.25 * Math.sin(now / 900 + i);
        g.strokeStyle = c; g.globalAlpha = 0.55 * pulse; g.shadowColor = c; g.shadowBlur = 18;
        g.beginPath(); g.moveTo(s[0], s[1]); g.lineTo(s[2], s[3]); g.stroke();
      });
      g.globalAlpha = 1; g.shadowBlur = 0;
    }
    g.restore();
  }
  for (const a of world.areas || []) {
    if (!a.vibe || !inView(a.x, a.y, a.x + a.w, a.y + a.h, 0)) continue; // (floor patches have no light of their own)
    const v = a.vibe;
    g.save(); g.beginPath(); g.rect(a.x, a.y, a.w, a.h); g.clip();
    if (v.dark) {
      g.globalCompositeOperation = 'multiply';
      g.fillStyle = v.tint === 'cool' ? `rgba(140,165,255,${v.dark * 0.7})` : `rgba(255,170,95,${v.dark * 0.75})`;
      g.fillRect(a.x, a.y, a.w, a.h);
      g.globalCompositeOperation = 'lighter';
    }
    for (const f of world.lobby.furniture) {
      if (f.kind === 'firepit') {
        const k = flicker(now, 2);
        glow(f.x, f.y, 250 * (0.95 + 0.05 * k), '255,120,40', 0.32 * k);
        glow(f.x, f.y, 80, '255,200,100', 0.3 * k);
      } else if (f.kind === 'fireplace') {
        const fy = f.facing === 'up' ? f.y - 10 : f.y + f.h + 10, k = flicker(now);
        glow(f.x + f.w / 2, fy, 300 * (0.95 + 0.05 * k), '255,120,40', 0.30 * k);
        glow(f.x + f.w / 2, fy, 110, '255,190,90', 0.25 * k);
      } else if (f.kind === 'lamp' && (v.dark || 0) >= 0.3) glow(f.x, f.y, 150, '255,190,110', 0.10);
      else if (f.kind === 'island') for (const fx of [0.25, 0.75]) glow(f.x + f.w * fx, f.y + f.h / 2, 150, '255,200,120', 0.12);
      else if (f.kind === 'diningtable') glow(f.x + f.w / 2, f.y + f.h / 2, 200, '255,190,110', 0.14);
    }
    g.restore();
  }
  // open plan: areas with their own colour (a cool wash round the games, neon along the wall behind)
  for (const z of world.zones || []) {
    const v = z.vibe || {}, [zx, zy, zw, zh] = z.rect;
    if (!inView(zx - 100, zy - 100, zx + zw + 100, zy + zh + 100, 0)) continue;
    if (v.tint === 'cool') {
      g.globalCompositeOperation = 'multiply';
      const R = Math.max(zw, zh) * 0.6, gr = g.createRadialGradient(zx + zw / 2, zy + zh / 2, R * 0.2, zx + zw / 2, zy + zh / 2, R);
      gr.addColorStop(0, 'rgba(150,175,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,1)');
      g.globalAlpha = 0.35; g.fillStyle = gr; g.fillRect(zx - 100, zy - 100, zw + 200, zh + 200); g.globalAlpha = 1;
      g.globalCompositeOperation = 'lighter';
    }
    if (v.neon && z.strip) {
      const [x0, y, x1] = z.strip, mid = (x0 + x1) / 2;
      g.lineWidth = 3; g.lineCap = 'round';
      [[x0, mid - 10], [mid + 10, x1]].forEach(([a, b], i) => {
        const c = v.neon[i % v.neon.length];
        g.strokeStyle = c; g.globalAlpha = 0.6 * (0.75 + 0.25 * Math.sin(now / 900 + i)); g.shadowColor = c; g.shadowBlur = 18;
        g.beginPath(); g.moveTo(a, y); g.lineTo(b, y); g.stroke();
      });
      g.globalAlpha = 1; g.shadowBlur = 0;
    }
  }
  g.restore();
  drawStringLights(now);
  // neon signs hang on the far wall and stay bright whatever the lighting
  const signs = [...world.rooms.flatMap(r => r.furniture.filter(f => f.kind === 'neonsign').map(f => [f, r])),
    ...world.lobby.furniture.filter(f => f.kind === 'neonsign').map(f => [f, { y: 0, h: world.h }])];
  for (const [f, r] of signs) {
    if (!inView(f.x - 120, f.y - 60, f.x + 120, f.y + 60, 0)) continue;
    const down = f.y < r.y + r.h / 2, p = P(f.x, f.y + (down ? 30 : -30), WALL_H - 4);
    const buzz = Math.sin(now / 37 + f.x) > 0.985 ? 0.45 : 1; // the odd flicker
    g.save(); g.font = `800 ${Math.round(24 * p.k)}px ${theme.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    const tw = g.measureText(f.text).width + 26 * p.k, th = 38 * p.k;
    g.fillStyle = 'rgba(16,14,22,0.92)'; rr(p.x - tw / 2, p.y - th / 2, tw, th, 6 * p.k); g.fill(); // the backboard
    g.globalAlpha = buzz;
    glowText(f.text, p.x, p.y, f.color);
    g.restore();
  }
}
// bulbs strung between the patio posts, sagging a little between each pair
function drawStringLights(now) {
  for (const f of world.lobby.furniture) if (f.kind === 'stringlights') {
    const pts = f.points.map(([x, y]) => P(x, y, 104));
    g.save(); g.strokeStyle = 'rgba(40,36,30,0.7)'; g.lineWidth = 1.2;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 + 14 * a.k;
      g.beginPath(); g.moveTo(a.x, a.y); g.quadraticCurveTo(mx, my, b.x, b.y); g.stroke();
      for (let t = 0.1; t < 1; t += 0.16) {
        const x = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * mx + t * t * b.x;
        const y = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * my + t * t * b.y;
        const tw = 0.75 + 0.25 * Math.sin(now / 600 + i * 3 + t * 20);
        g.globalCompositeOperation = 'lighter';
        const gr = g.createRadialGradient(x, y, 0, x, y, 26 * a.k);
        gr.addColorStop(0, `rgba(255,200,120,${0.45 * tw})`); gr.addColorStop(1, 'rgba(255,200,120,0)');
        g.fillStyle = gr; disc(x, y, 26 * a.k); g.fill();
        g.globalCompositeOperation = 'source-over';
        g.fillStyle = `rgba(255,236,190,${0.8 + 0.2 * tw})`; disc(x, y, 3.2 * a.k); g.fill();
      }
    }
    g.restore();
  }
}
function glowText(t, x, y, c) {
  g.shadowColor = c; g.shadowBlur = 24; g.strokeStyle = c; g.lineWidth = 4; g.strokeText(t, x, y);
  g.shadowBlur = 8; g.fillStyle = '#fff'; g.fillText(t, x, y); g.shadowBlur = 0;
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
// Everyone gets the same light "toy" style. (There used to be a style switcher; some phones still
// remember an old dark pick, so forget it.)
try { localStorage.removeItem('pc-theme'); } catch {}
setMyTheme('toy');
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
      const c = fab(f.color), horiz = f.w > f.h, backFirst = f.back ? (f.back === 'top' || f.back === 'left') : Math.round(f.x + f.y) % 2 === 0, t = 16;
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
      const b = f.back || 'top', cu = { top: [9, 16, 18, 22], bottom: [9, 6, 18, 22], left: [16, 9, 22, 18], right: [6, 9, 22, 18] }[b];
      const p = P(f.x + cu[0], f.y + cu[1], 18);
      g.fillStyle = lighten(c, 0.16); rr(p.x, p.y, (f.w - cu[2]) * p.k, (f.h - cu[3]) * p.k, 7 * p.k); g.fill();
      if (b === 'top') box(f.x, f.y, f.w, 14, 18, 36, c, null, 7);
      else if (b === 'bottom') box(f.x, f.y + f.h - 14, f.w, 14, 18, 36, c, null, 7);
      else if (b === 'left') box(f.x, f.y, 14, f.h, 18, 36, c, null, 7);
      else box(f.x + f.w - 14, f.y, 14, f.h, 18, 36, c, null, 7);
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
    case 'fireplace': drawFireplace(f); break;
    case 'stereo': Stereo.draw(f); break;
    case 'coffeetable': {
      const p = box(f.x, f.y, f.w, f.h, 0, 18, wood(f.color), null, 4);
      g.fillStyle = '#e9e2d0'; rr(p.x + 12 * p.k, p.y + 10 * p.k, 30 * p.k, 22 * p.k, 2 * p.k); g.fill(); // a book
      g.fillStyle = '#f4f1ea'; disc(p.x + (f.w - 22) * p.k, p.y + (f.h / 2) * p.k, 6 * p.k); g.fill(); // a mug
      g.fillStyle = '#6b4a33'; disc(p.x + (f.w - 22) * p.k, p.y + (f.h / 2) * p.k, 4 * p.k); g.fill();
      break;
    }
    case 'island': {
      for (let x = f.x + 34; x < f.x + f.w - 20; x += 58) for (const sy of [f.y - 26, f.y + f.h + 26]) cyl(x, sy, 11, 0, 28, T.chair);
      const p = box(f.x, f.y, f.w, f.h, 0, 44, '#f1eee8', '#9a8a74', 6);
      g.fillStyle = 'rgba(160,150,140,0.18)'; rr(p.x + 10 * p.k, p.y + 8 * p.k, (f.w - 20) * p.k, 4 * p.k, 2 * p.k); g.fill();
      Drinks.draw(f);
      break;
    }
    case 'counter': {
      const p = box(f.x, f.y, f.w, f.h, 0, 42, '#ece8e1', '#a3927c', 3);
      const horiz = f.w > f.h, cx = p.x + f.w / 2 * p.k, cy = p.y + f.h / 2 * p.k;
      if (Math.round(f.x) % 2) { // a sink
        g.fillStyle = '#c9ced1'; rr(cx - 22 * p.k, cy - 13 * p.k, 44 * p.k, 26 * p.k, 5 * p.k); g.fill();
        g.fillStyle = '#9aa2a6'; disc(cx, cy, 3 * p.k); g.fill();
      } else { // a hob
        g.fillStyle = '#2d2d31'; rr(cx - 30 * p.k, cy - 16 * p.k, 60 * p.k, 32 * p.k, 4 * p.k); g.fill();
        g.strokeStyle = '#55555c'; g.lineWidth = 2 * p.k;
        for (const [dx, dy] of [[-14, -7], [14, -7], [-14, 7], [14, 7]]) { disc(cx + dx * p.k, cy + dy * p.k, 5 * p.k); g.stroke(); }
      }
      if (!horiz) break;
      g.fillStyle = 'rgba(0,0,0,0.12)';
      for (let x = 50; x < f.w - 20; x += 70) if (Math.abs(x - f.w / 2) > 40) g.fillRect(p.x + x * p.k, p.y + 6 * p.k, 18 * p.k, 8 * p.k);
      break;
    }
    case 'fridge': {
      const p = box(f.x, f.y, f.w, f.h, 0, 86, '#e8edf0', '#b3bcc2', 6);
      g.fillStyle = '#9aa4aa'; rr(p.x + 8 * p.k, p.y + (f.h / 2 - 2) * p.k, (f.w - 16) * p.k, 4 * p.k, 2 * p.k); g.fill();
      break;
    }
    case 'diningtable': {
      const w = wood(f.color), n = f.seats;
      for (let i = 0; i < n; i++) {
        const cx = f.x + (i + 0.5) * f.w / n;
        box(cx - 13, f.y - 36, 26, 26, 0, 18, T.chair, null, 4); box(cx - 13, f.y - 40, 26, 7, 18, 40, T.chair, null, 3);
        box(cx - 13, f.y + f.h + 10, 26, 26, 0, 18, T.chair, null, 4); box(cx - 13, f.y + f.h + 33, 26, 7, 18, 40, T.chair, null, 3);
      }
      for (const [lx, ly] of [[10, 10], [f.w - 10, 10], [10, f.h - 10], [f.w - 10, f.h - 10]]) cyl(f.x + lx, f.y + ly, 5, 0, 30, shade(w, 0.6));
      const p = box(f.x, f.y, f.w, f.h, 30, 36, w, null, 6);
      g.fillStyle = 'rgba(255,255,255,0.35)'; rr(p.x + 30 * p.k, p.y + (f.h / 2 - 12) * p.k, (f.w - 60) * p.k, 24 * p.k, 3 * p.k); g.fill(); // runner
      for (const fx of [0.35, 0.5, 0.65]) { // candles
        const c = P(f.x + f.w * fx, f.y + f.h / 2, 46);
        g.fillStyle = '#f7f1e1'; disc(c.x, c.y, 3.5 * c.k); g.fill();
        g.fillStyle = '#ffcf6b'; g.shadowColor = '#ffb347'; g.shadowBlur = 10; disc(c.x, c.y - 2 * c.k, 2.2 * c.k); g.fill(); g.shadowBlur = 0;
      }
      break;
    }
    case 'console': case 'sideboard': {
      const p = box(f.x, f.y, f.w, f.h, 0, f.kind === 'console' ? 34 : 40, wood(f.kind === 'console' ? '#c49a6c' : '#8c6845'), null, 3);
      const horiz = f.w > f.h, L = horiz ? f.w : f.h;
      g.fillStyle = '#e7dccb'; disc(p.x + (horiz ? L * 0.3 : f.w / 2) * p.k, p.y + (horiz ? f.h / 2 : L * 0.3) * p.k, 7 * p.k); g.fill(); // a vase
      g.fillStyle = T.leaf; disc(p.x + (horiz ? L * 0.3 : f.w / 2) * p.k, p.y + (horiz ? f.h / 2 : L * 0.3) * p.k - 4 * p.k, 6 * p.k); g.fill();
      g.fillStyle = 'rgba(0,0,0,0.15)'; // a tray of something
      rr(p.x + (horiz ? L * 0.6 : 6) * p.k, p.y + (horiz ? 6 : L * 0.6) * p.k, (horiz ? 34 : f.w - 12) * p.k, (horiz ? f.h - 12 : 34) * p.k, 3 * p.k); g.fill();
      break;
    }
    case 'bench': {
      const p = box(f.x, f.y, f.w, f.h, 0, 18, wood('#a0764f'), null, 4);
      g.strokeStyle = 'rgba(0,0,0,0.18)'; g.lineWidth = 1.5;
      const horiz = f.w > f.h;
      for (let i = 1; i < 3; i++) {
        g.beginPath();
        if (horiz) { g.moveTo(p.x + 4 * p.k, p.y + i * f.h / 3 * p.k); g.lineTo(p.x + (f.w - 4) * p.k, p.y + i * f.h / 3 * p.k); }
        else { g.moveTo(p.x + i * f.w / 3 * p.k, p.y + 4 * p.k); g.lineTo(p.x + i * f.w / 3 * p.k, p.y + (f.h - 4) * p.k); }
        g.stroke();
      }
      break;
    }
    case 'winerack': {
      const p = box(f.x, f.y, f.w, f.h, 0, 70, '#4a3626', '#2e2118', 2);
      const horiz = f.w > f.h, L = horiz ? f.w : f.h;
      for (let i = 10, k = 0; i < L - 6; i += 13, k++) {
        g.fillStyle = k % 3 === 0 ? '#2f4a2a' : '#5b1726';
        disc(p.x + (horiz ? i : f.w / 2) * p.k, p.y + (horiz ? f.h / 2 : i) * p.k, 4.5 * p.k); g.fill();
      }
      break;
    }
    case 'coatrack': {
      cyl(f.x, f.y, 12, 0, 3, '#5a4030');
      const a = P(f.x, f.y, 3), b = P(f.x, f.y, 84);
      g.strokeStyle = '#5a4030'; g.lineWidth = 3 * b.k; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      ['#415a5f', '#de846a', '#a27c9b'].forEach((c, i) => {
        const ang = i * 2.1 + f.x, q = P(f.x + Math.cos(ang) * 9, f.y + Math.sin(ang) * 9, 70 - i * 4);
        g.fillStyle = c; g.beginPath(); g.ellipse(q.x, q.y, 9 * q.k, 13 * q.k, ang, 0, Math.PI * 2); g.fill();
      });
      g.fillStyle = '#5a4030'; disc(b.x, b.y, 4 * b.k); g.fill();
      break;
    }
    case 'firepit': {
      const now = performance.now();
      cyl(f.x, f.y, f.r, 0, 14, '#8d8780', '#6a655f');
      const p = P(f.x, f.y, 14);
      g.fillStyle = '#231a16'; disc(p.x, p.y, (f.r - 9) * p.k); g.fill();
      g.save(); g.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * Math.PI * 2 + now / 900, rr0 = 10 + 5 * Math.sin(now / 130 + i);
        const hgt = 14 + 9 * Math.abs(Math.sin(now / 170 + i * 1.3)), b = P(f.x + Math.cos(a) * rr0, f.y + Math.sin(a) * rr0, 14 + hgt / 2);
        const gr = g.createRadialGradient(b.x, b.y, 0, b.x, b.y, hgt * b.k);
        gr.addColorStop(0, 'rgba(255,220,120,0.9)'); gr.addColorStop(0.5, 'rgba(255,120,40,0.55)'); gr.addColorStop(1, 'rgba(200,40,10,0)');
        g.fillStyle = gr; disc(b.x, b.y, hgt * b.k); g.fill();
      }
      g.restore();
      break;
    }
    case 'bush': {
      for (let i = 0; i < 7; i++) {
        const a = i / 7 * Math.PI * 2 + f.x, q = P(f.x + Math.cos(a) * f.r * 0.5, f.y + Math.sin(a) * f.r * 0.5, 14 + (i % 3) * 5);
        g.fillStyle = i % 2 ? T.leaf : T.leafDark; disc(q.x, q.y, f.r * 0.55 * q.k); g.fill(); finish(T.leaf);
      }
      const q = P(f.x, f.y, 30); g.fillStyle = T.leaf; disc(q.x, q.y, f.r * 0.5 * q.k); g.fill(); finish(T.leaf);
      break;
    }
    case 'fence': box(f.x, f.y, f.w, f.h, 0, 30, wood('#a0764f'), null, 1); break;
    case 'stringlights':
      for (const [x, y] of f.points) if (inView(x - 10, y - 10, x + 10, y + 10)) { // wooden posts
        cyl(x, y, 7, 0, 3, '#4a3a2c');
        const a = P(x, y, 3), b = P(x, y, 104);
        g.strokeStyle = '#4a3a2c'; g.lineWidth = 4 * b.k; g.lineCap = 'round';
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      }
      break;
    case 'piano': drawPiano(f); break;
    case 'shuffleboard': Shuffle.draw(f); break;
    case 'pooltable': Pool.draw(f); break;
    case 'bar': {
      for (let x = f.x + 24; x < f.x + f.w - 10; x += 52) cyl(x, f.y + f.h + 20, 11, 0, 28, T.chair);
      const c = T.bar, p = box(f.x, f.y, f.w, f.h, 0, 46, c, null, 8);
      g.fillStyle = 'rgba(255,255,255,0.16)'; rr(p.x + 6 * p.k, p.y + 6 * p.k, (f.w - 12) * p.k, 9 * p.k, 4 * p.k); g.fill();
      g.fillStyle = lighten(c, 0.75); g.font = `700 ${Math.round(13 * p.k)}px ${T.font}`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('BAR', p.x + f.w / 2 * p.k, p.y + (f.h / 2 + 5) * p.k);
      Drinks.draw(f);
      break;
    }
  }
}
// Stone fireplace against the far wall; the opening faces into the room ('down' or 'up').
function drawFireplace(f) {
  const now = performance.now(), down = f.facing !== 'up', front = down ? f.y + f.h : f.y;
  const dir = down ? 1 : -1;
  // hearth slab on the floor in front
  const hp = P(f.x - 14, down ? front : front - 26, 1);
  g.fillStyle = '#5d5651'; rr(hp.x, hp.y, (f.w + 28) * hp.k, 26 * hp.k, 4 * hp.k); g.fill();
  box(f.x, f.y, f.w, f.h, 0, 58, '#9b918a', '#6f6762', 3);
  // mantel shelf
  box(f.x - 8, down ? f.y + f.h - 12 : f.y, f.w + 16, 12, 58, 64, '#6b4f38', '#4a3626', 2);
  // the opening: dark firebox, logs and flames, drawn just in front of the stone
  const ox = f.x + 22, ow = f.w - 44, oy = down ? front - 4 : front - 10;
  const op = P(ox, oy, 2);
  g.fillStyle = '#1d1512'; rr(op.x, op.y, ow * op.k, 14 * op.k, 3 * op.k); g.fill();
  for (let i = 0; i < 2; i++) {
    const lp = P(ox + 10 + i * 18, oy + 4 + dir * 2, 6);
    g.fillStyle = '#5a3a22'; rr(lp.x, lp.y, (ow - 38) * lp.k, 6 * lp.k, 3 * lp.k); g.fill();
  }
  g.save(); g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 7; i++) {
    const t = now / 1000, fx = ox + ow * (0.15 + 0.7 * i / 6) + Math.sin(t * 7 + i * 2.1) * 3;
    const hgt = 18 + 10 * Math.abs(Math.sin(t * (5 + i) + i * 1.7)), b = P(fx, oy + 6 + dir * 4, 6), tp = P(fx, oy + 6 + dir * 4, 6 + hgt);
    const gr = g.createLinearGradient(b.x, b.y, tp.x, tp.y - hgt * 0.6);
    gr.addColorStop(0, 'rgba(255,220,120,0.95)'); gr.addColorStop(0.5, 'rgba(255,130,40,0.8)'); gr.addColorStop(1, 'rgba(200,40,10,0)');
    g.fillStyle = gr; g.shadowColor = '#ff8a2a'; g.shadowBlur = 12;
    g.beginPath(); g.ellipse((b.x + tp.x) / 2, (b.y + tp.y) / 2 - dir * hgt * 0.15, 6 * b.k, (hgt * 0.45 + 4) * b.k, 0, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}

// Grand piano: keyboard along the bottom edge (the player stands below it), curved body above.
function pianoOutline(f, z) {
  const p = P(f.x, f.y, z), k = p.k, w = f.w * k, h = f.h * k, x = p.x, y = p.y, kb = 20 * k;
  g.beginPath();
  g.moveTo(x, y + h - kb); g.lineTo(x, y + 10 * k); g.quadraticCurveTo(x, y, x + 20 * k, y);
  g.lineTo(x + w * 0.42, y); g.bezierCurveTo(x + w * 0.66, y, x + w * 0.6, y + h * 0.42, x + w, y + h * 0.55);
  g.lineTo(x + w, y + h - kb); g.closePath();
}
function drawPiano(f) {
  const T = theme;
  for (const [lx, ly] of [[10, f.h - 26], [f.w - 10, f.h - 26], [f.w * 0.3, 12]]) cyl(f.x + lx, f.y + ly, 5, 0, 30, '#1a1a1e');
  // keyboard case and keys
  box(f.x, f.y + f.h - 22, f.w, 22, 22, 30, '#151518', '#0c0c0e', 3);
  const kp = P(f.x + 5, f.y + f.h - 19, 31), n = 14, kw = (f.w - 10) / n;
  g.fillStyle = '#f6f2e8'; rr(kp.x, kp.y, (f.w - 10) * kp.k, 14 * kp.k, 1.5 * kp.k); g.fill();
  g.strokeStyle = 'rgba(0,0,0,0.25)'; g.lineWidth = 1;
  for (let i = 1; i < n; i++) { g.beginPath(); g.moveTo(kp.x + i * kw * kp.k, kp.y); g.lineTo(kp.x + i * kw * kp.k, kp.y + 14 * kp.k); g.stroke(); }
  g.fillStyle = '#111';
  for (let i = 0; i < n; i++) if ([0, 1, 3, 4, 5].includes(i % 7) && i < n - 1) g.fillRect(kp.x + (i + 0.68) * kw * kp.k, kp.y, kw * 0.62 * kp.k, 8 * kp.k);
  const lit = typeof Piano !== 'undefined' && Piano.lit ? Piano.lit(f) : null; // keys someone is pressing
  if (lit) for (const i of lit) { g.fillStyle = 'rgba(255,200,90,0.6)'; g.fillRect(kp.x + i * kw * kp.k, kp.y, kw * kp.k, 14 * kp.k); }
  // body: slices up the side, then the glossy lid
  g.fillStyle = '#0d0d10';
  for (let z = 28; z < 42; z += 4) { pianoOutline({ ...f, h: f.h - 2 }, z); g.fill(); }
  pianoOutline({ ...f, h: f.h - 2 }, 42); g.fillStyle = '#1c1c22'; g.fill(); finish('#1c1c22');
  const hl = P(f.x + 14, f.y + 10, 42);
  g.fillStyle = 'rgba(255,255,255,0.10)'; rr(hl.x, hl.y, f.w * 0.35 * hl.k, 6 * hl.k, 3 * hl.k); g.fill();
  // music stand
  const sp = P(f.x + f.w * 0.3, f.y + f.h - 30, 50);
  g.fillStyle = '#26262c'; rr(sp.x, sp.y, f.w * 0.4 * sp.k, 5 * sp.k, 2 * sp.k); g.fill();
}

function itemBounds(f) {
  if (f.shape === 'circle') { const r = f.r + (f.reach || 0); return [f.x - r, f.y - r, f.x + r, f.y + r]; }
  if (f.kind === 'bar') return [f.x, f.y, f.x + f.w, f.y + f.h + 32];
  if (f.kind === 'island') return [f.x, f.y - 38, f.x + f.w, f.y + f.h + 38];
  if (f.kind === 'diningtable') return [f.x, f.y - 40, f.x + f.w, f.y + f.h + 40];
  if (f.kind === 'stringlights') { const xs = f.points.map(p => p[0]), ys = f.points.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; }
  return [f.x, f.y, f.x + f.w, f.y + f.h];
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
  for (const a of world.areas || []) {
    if (!inView(a.x, a.y, a.x + a.w, a.y + a.h, 0)) continue;
    if (a.floor === 'deck') { // patio decking
      const dw = wood('#a0764f');
      g.fillStyle = dw; g.fillRect(a.x, a.y, a.w, a.h);
      g.fillStyle = shade(dw, 0.88);
      for (let y = a.y + (Math.max(0, Math.floor((y0 - a.y) / 26)) * 26); y < Math.min(a.y + a.h, y1); y += 26) g.fillRect(a.x, y, a.w, 2);
      continue;
    }
    const fl = mapColor(a.floor, FLOOR_KEYS, T.floors);
    g.fillStyle = fl; g.fillRect(a.x, a.y, a.w, a.h);
    if (a.name === 'Kitchen') { // tiles
      g.fillStyle = shade(fl, 0.94);
      for (let x = a.x; x < a.x + a.w; x += 44) for (let y = a.y; y < a.y + a.h; y += 44)
        if (((x - a.x + y - a.y) / 44) % 2 === 0) g.fillRect(x, y, Math.min(44, a.x + a.w - x), Math.min(44, a.y + a.h - y));
    } else { // floorboards
      g.fillStyle = shade(fl, 0.95);
      for (let y = a.y + 20; y < a.y + a.h; y += 34) g.fillRect(a.x, y, a.w, 1.5);
    }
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
      if (f.kind === 'rug' || f.kind === 'stringlights' || f.kind === 'fence' || f.kind === 'neonsign') continue;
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
  // a lock painted on the floor of closed rooms (rooms have no names on screen)
  for (const r of world.rooms) {
    if (doors[r.id] || !inView(r.x, r.y, r.x + r.w, r.y + r.h, 0)) continue;
    const ly = r.y === 0 ? r.y + world.wall + 46 : r.y + r.h - world.wall - 44;
    g.font = `700 15px ${T.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = T.roomLabel;
    if (T.labelGlow) { g.shadowColor = T.roomLabel; g.shadowBlur = 12; }
    g.fillText('🔒', r.x + r.w / 2, ly);
    g.shadowBlur = 0;
  }
  // hearing range around you
  const grad = g.createRadialGradient(me.x, me.y, NEAR * 0.5, me.x, me.y, MAX_HEAR);
  grad.addColorStop(0, me.color + '22'); grad.addColorStop(1, me.color + '00');
  g.fillStyle = grad; disc(me.x, me.y, MAX_HEAR); g.fill();
  // lines to the people you can hear
  for (const p of people()) if (p.hasPos && p.vol > 0.02) {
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
  for (const p of people()) {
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
  const want = Shuffle.view() || Pool.view() || Seats.view() || { x: me.x, y: me.y, z: 1 }, ease = 1 - Math.exp(-dt * 4);
  viewOX += (want.x - me.x - viewOX) * ease; viewOY += (want.y - me.y - viewOY) * ease;
  viewZ += (want.z - viewZ) * ease;
  if (Math.abs(viewZ - 1) < 0.002 && want.z === 1) viewZ = 1;
  viewW = innerWidth / viewZ; viewH = innerHeight / viewZ; camX = me.x + viewOX; camY = me.y + viewOY;
  if (themeKey !== myTheme) applyTheme(myTheme);
  const T = theme, myRoom = roomAt(me.x, me.y);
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
    if (f.kind === 'rug' || f.kind === 'neonsign') continue;
    const b = itemBounds(f);
    if (!inView(...b)) continue;
    items.push({ d: distTo(...b), f: () => drawItem(f), b });
  }
  const drawn = new Map(), pieces = items.filter(it => it.b);
  for (const p of people()) {
    if (!p.hasPos || !inView(p.x - 60, p.y - 60, p.x + 60, p.y + 60)) continue;
    // someone sitting on a sofa or stool is drawn just after it, so the seat never covers them
    let d = Math.hypot(p.x - camX, p.y - camY);
    for (const it of pieces) if (p.x >= it.b[0] && p.x <= it.b[2] && p.y >= it.b[1] && p.y <= it.b[3]) d = Math.min(d, it.d - 0.01);
    items.push({ d, f: () => {
      drawn.set(p, avatar(p.x, p.y, bubbleR(p), p.info.color, p.info.name + linkNote(p), p.level, 0.4 + p.vol * 0.6, p.cam && !p.blocked && p.vid, false));
    } });
  }
  items.sort((a, b) => b.d - a.d);
  for (const it of items) it.f();
  Cats.draw(now);

  // closed rooms you're not in are dimmed: you can see in, but can't hear
  for (const r of world.rooms) if (!doors[r.id] && r !== myRoom) {
    g.fillStyle = T.glow ? 'rgba(0,0,0,0.35)' : 'rgba(43,52,55,0.16)'; g.fillRect(r.x, r.y, r.w, r.h);
  }

  // you, always on top, spinning if you've been nudged
  const spin = Math.min(1, Math.hypot(me.vx, me.vy) / NUDGE_SPEED);
  g.save(); g.translate(me.x, me.y); g.rotate(spin * now / 60); g.translate(-me.x, -me.y);
  avatar(me.x, me.y, BUBBLE_ME, me.color, me.name + ' (you)', me.level, 1, me.cam && me.vid, true);
  g.restore();
  // what people are carrying and what they'd like, on top of everyone's bubbles
  for (const p of drawn.keys()) Needs.drawBadges(p.x, p.y, bubbleR(p), p.need, p.hold);
  { const st = Needs.state(); Needs.drawBadges(me.x, me.y, BUBBLE_ME, st.need, st.hold); }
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
  Seats.drawHints(now);
  const near = doorNear();
  if (near) {
    const d = near.door, label = `E · ${doorLabel(near)}`, p = P(d.x + d.w / 2, d.y + d.h / 2, DOOR_H);
    g.font = `600 12px ${T.font}`;
    const w = g.measureText(label).width + 18;
    g.fillStyle = theme.ui.ink; g.globalAlpha = 0.9; rr(p.x - w / 2, p.y - 13, w, 26, 13); g.fill(); g.globalAlpha = 1;
    g.fillStyle = theme.ui.bg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, p.x, p.y + 1);
  }
  g.restore();
  drawLighting(now);
  g.save(); g.translate(innerWidth / 2, innerHeight / 2); g.scale(viewZ, viewZ); g.translate(-camX, -camY);
  drawGlows(now);
  if (typeof Piano !== 'undefined') Piano.drawNotes(now);
  g.restore();
  Drinks.post(now);
  drawMinimap(now);
  drawFade(now);
}

// ---------- Minimap (bottom-right, screen space) ----------
function minimapBox() {
  const small = innerWidth < 760;
  const w = small ? 132 : 220, h = Math.round(w * world.h / world.w);
  if (TOUCH) return { x: 12, y: innerHeight - h - 16, w, h, s: w / world.w }; // the joystick has the right corner
  return { x: innerWidth - w - 12, y: innerHeight - h - 14, w, h, s: w / world.w };
}

function drawMinimap(now) {
  const m = minimapBox(), s = m.s;
  const X = x => m.x + x * s, Y = y => m.y + y * s;
  const myRoom = roomAt(me.x, me.y);

  g.save();
  g.fillStyle = 'rgba(33,41,44,0.9)'; rr(m.x - 4, m.y - 4, m.w + 8, m.h + 8, 10); g.fill();
  rr(m.x, m.y, m.w, m.h, 6); g.clip();
  g.fillStyle = 'rgba(255,255,255,0.06)'; g.fillRect(m.x, m.y, m.w, m.h); // shared floor
  for (const a of world.areas || []) if (a.vibe && a.vibe.outdoor) { g.fillStyle = 'rgba(160,118,79,0.35)'; g.fillRect(X(a.x), Y(a.y), a.w * s, a.h * s); }
  g.fillStyle = 'rgba(255,255,255,0.35)';
  for (const w of world.walls || []) g.fillRect(X(w.x), Y(w.y), Math.max(1, w.w * s), Math.max(1, w.h * s));
  for (const f of world.lobby.furniture) if (f.kind === 'island' || f.kind === 'diningtable') {
    g.fillStyle = 'rgba(255,214,150,0.6)'; g.fillRect(X(f.x), Y(f.y), f.w * s, f.h * s);
  }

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
  for (const p of people()) {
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
