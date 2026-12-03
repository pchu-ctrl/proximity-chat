// A stereo in each area of the open room. The area's music comes out of it, and anyone standing
// next to it can turn it up, down or off. Everyone hears the same setting.
const Stereo = (() => {
  const TITLES = {
    'Jazz Lounge': 'Night on the Docks (Sax)', 'Pool Hall': 'I Knew a Guy', 'Game Room': 'Dance Monster',
    'Fireside Den': 'As I Figure', 'The Library': 'Study and Relax',
  };
  const REACH = 140;
  let stereos = [], vols = {}, near = null, sendTimer = null, lastToast = 0;
  const panel = document.getElementById('stereo');

  function init(world, initial) {
    vols = { ...(initial || {}) };
    stereos = world.lobby.furniture.filter(f => f.kind === 'stereo' && f.zone);
    for (const [z, v] of Object.entries(vols)) Music.setStereo(z, v);
    near = null; if (panel) panel.style.display = 'none';
  }
  const zoneOf = s => (world.zones || []).find(z => z.id === s.zone);

  function render() {
    if (!panel || !near) return;
    const z = zoneOf(near), v = vols[near.zone] ?? 0.7;
    panel.innerHTML = `<div class="st-row"><span class="st-title">🔊 ${esc(TITLES[z && z.name] || 'Stereo')}</span>
      <button class="st-btn" data-d="-1" aria-label="Quieter">−</button>
      <input class="st-vol" type="range" min="0" max="100" step="5" value="${Math.round(v * 100)}" aria-label="Volume">
      <button class="st-btn" data-d="1" aria-label="Louder">+</button>
      <button class="st-btn st-off" aria-label="${v > 0 ? 'Turn off' : 'Turn on'}">${v > 0 ? '⏻' : '▶'}</button></div>`;
    panel.querySelector('.st-vol').oninput = e => set(+e.target.value / 100);
    panel.querySelectorAll('[data-d]').forEach(b => b.onclick = () => set((vols[near.zone] ?? 0.7) + 0.1 * +b.dataset.d, true));
    panel.querySelector('.st-off').onclick = () => set((vols[near.zone] ?? 0.7) > 0 ? 0 : 0.6, true);
    panel.onpointerdown = e => e.stopPropagation();
  }

  function set(v, redraw) {
    if (!near) return;
    v = Math.round(Math.max(0, Math.min(1, v)) * 100) / 100;
    vols[near.zone] = v;
    Music.setStereo(near.zone, v);
    if (redraw) render();
    else { const b = panel.querySelector('.st-off'); if (b) b.textContent = v > 0 ? '⏻' : '▶'; }
    const zone = near.zone;
    clearTimeout(sendTimer); // send once the slider settles
    sendTimer = setTimeout(() => post('/stereo', { from: me.id, zone, vol: vols[zone] }), 150);
  }

  function onMessage(m) {
    vols[m.zone] = m.vol;
    Music.setStereo(m.zone, m.vol);
    if (near && near.zone === m.zone) {
      render();
      if (performance.now() - lastToast > 2500) { lastToast = performance.now(); toast(`🔊 ${m.name} ${m.vol > 0 ? 'set the music to ' + Math.round(m.vol * 100) + '%' : 'turned the music off'}`); }
    }
  }

  function key(e) { // - and = while you're at a stereo
    if (!near) return false;
    if (e.code === 'Minus') { set((vols[near.zone] ?? 0.7) - 0.1, true); return true; }
    if (e.code === 'Equal') { set((vols[near.zone] ?? 0.7) + 0.1, true); return true; }
    return false;
  }

  function update() {
    let best = null, bd = REACH;
    for (const s of stereos) {
      const d = Math.hypot(me.x - (s.x + s.w / 2), me.y - (s.y + s.h / 2));
      if (d < bd) { bd = d; best = s; }
    }
    if (best !== near) {
      near = best;
      if (panel) panel.style.display = near ? 'block' : 'none';
      document.body.classList.toggle('at-stereo', !!near);
      render();
    }
  }

  // the box itself: two speakers and a row of lights showing the volume
  function draw(f) {
    const now = performance.now(), v = vols[f.zone] ?? 0.7;
    const p = box(f.x, f.y, f.w, f.h, 0, 28, '#2b2b31', '#18181c', 4);
    const horiz = f.w >= f.h, L = horiz ? f.w : f.h, D = horiz ? f.h : f.w;
    const at = (u, w) => horiz ? [p.x + u * p.k, p.y + w * p.k] : [p.x + w * p.k, p.y + u * p.k];
    for (const u of [13, L - 13]) { // speaker cones, thumping along when it's on
      const [cx, cy] = at(u, D / 2), beat = v > 0 ? 1 + 0.12 * Math.max(0, Math.sin(now / 115)) * v : 1;
      g.fillStyle = '#111'; disc(cx, cy, 10 * p.k * beat); g.fill();
      g.fillStyle = '#4a4a52'; disc(cx, cy, 4 * p.k * beat); g.fill();
    }
    for (let i = 0; i < 8; i++) { // the volume lights
      const [lx, ly] = at(L / 2 - 16 + i * 4.5, D / 2);
      const on = i < Math.round(v * 8);
      g.fillStyle = on ? (i > 5 ? '#ff6b5a' : '#5dde8a') : '#3a3a40';
      g.fillRect(lx - 1.5 * p.k, ly - 4 * p.k, 3 * p.k, 8 * p.k);
    }
    if (near === f) { // a ring so you know it's yours to fiddle with
      g.strokeStyle = 'rgba(255,255,255,0.55)'; g.lineWidth = 1.5; g.setLineDash([4, 4]);
      rr(p.x - 6 * p.k, p.y - 6 * p.k, (f.w + 12) * p.k, (f.h + 12) * p.k, 8 * p.k); g.stroke(); g.setLineDash([]);
    }
  }

  return { init, update, draw, onMessage, key };
})();
