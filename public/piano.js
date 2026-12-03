// The Jazz Lounge piano. Stand at its keyboard and a keyboard panel opens: click or tap the keys,
// or on a computer play with the letter row (A W S E D F T G Y H U J K O L P ;, Z/X change octave;
// arrows still walk). Every note is sent to everyone, and you hear other people's playing from the
// piano's spot in the room, quieter and muffled from further away, like their voices.
const Piano = (() => {
  const REACH = 120;
  const CODES = ['KeyA', 'KeyW', 'KeyS', 'KeyE', 'KeyD', 'KeyF', 'KeyT', 'KeyG', 'KeyY', 'KeyH', 'KeyU', 'KeyJ',
                 'KeyK', 'KeyO', 'KeyL', 'KeyP', 'Semicolon'];
  const LABELS = ['A', 'W', 'S', 'E', 'D', 'F', 'T', 'G', 'Y', 'H', 'U', 'J', 'K', 'O', 'L', 'P', ';'];
  const BLACK = new Set([1, 3, 6, 8, 10]);
  let piano = null, room = null, ac = null, bus = null, octave = 0, open = false, musicId = null;
  const notes = [];      // floating ♪ { t, x, color, midi }
  const lit = [];        // recent key presses for the drawn keyboard { midi, t }
  const panel = document.getElementById('piano');

  function init(audioCtx, world) {
    ac = audioCtx;
    piano = null; room = null;
    for (const r of world.rooms) for (const f of r.furniture) if (f.kind === 'piano') { piano = f; room = r; }
    if (!piano) piano = world.lobby.furniture.find(f => f.kind === 'piano') || null; // out in the open
    const z = (world.zones || []).find(z => z.name === 'Jazz Lounge');
    musicId = room ? room.id : z && z.id;
    if (!ac || bus) { build(); return; }
    // a touch of room reverb-ish smear: short feedback delay
    bus = ac.createGain(); bus.gain.value = 1;
    const dly = ac.createDelay(0.5), fb = ac.createGain(), wet = ac.createGain();
    dly.delayTime.value = 0.11; fb.gain.value = 0.28; wet.gain.value = 0.22;
    bus.connect(ac.destination); bus.connect(dly); dly.connect(fb).connect(dly); dly.connect(wet).connect(ac.destination);
    build();
  }

  const keyPos = () => piano && { x: piano.x + piano.w / 2, y: piano.y + piano.h + 18 };
  function near() {
    if (!piano || !me.id || roomAt(me.x, me.y) !== room) return false;
    const k = keyPos();
    return Math.hypot(me.x - k.x, me.y - k.y) < REACH;
  }

  // ---- sound: a few decaying partials, brighter and louder when struck harder ----
  function play(midi, vol, muffled, pan) {
    if (!ac || vol < 0.01) return;
    const t = ac.currentTime, f0 = 440 * Math.pow(2, (midi - 69) / 12);
    const decay = 2.6 - (midi - 48) * 0.03;
    const out = ac.createGain(), lp = ac.createBiquadFilter(), pn = ac.createStereoPanner();
    lp.type = 'lowpass'; lp.frequency.value = muffled ? 900 : Math.min(9000, f0 * 9);
    pn.pan.value = pan || 0;
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(0.32 * vol, t + 0.006);
    out.gain.exponentialRampToValueAtTime(0.12 * vol, t + 0.35);
    out.gain.exponentialRampToValueAtTime(0.0008, t + decay);
    out.connect(lp).connect(pn).connect(bus);
    [[1, 1, 'triangle'], [2, 0.45, 'sine'], [3, 0.18, 'sine'], [4, 0.09, 'sine'], [1.003, 0.4, 'sine']].forEach(([m, a, type]) => {
      const o = ac.createOscillator(), og = ac.createGain();
      o.type = type; o.frequency.value = f0 * m; og.gain.value = a;
      og.gain.setValueAtTime(a, t); og.gain.exponentialRampToValueAtTime(a * 0.05 + 0.0001, t + decay * (1 / m));
      o.connect(og).connect(out); o.start(t); o.stop(t + decay + 0.05);
    });
    // hammer thunk
    const n = ac.createBufferSource(), nb = ac.createBuffer(1, ac.sampleRate * 0.03, ac.sampleRate), d = nb.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
    n.buffer = nb; const ng = ac.createGain(); ng.gain.value = 0.05 * vol; n.connect(ng).connect(lp); n.start(t);
  }

  function sound(midi, color) {
    const k = keyPos(), h = hearing(me.x, me.y, k.x, k.y);
    play(midi, Math.min(1, h.vol * 1.2), h.muffled, Math.max(-0.8, Math.min(0.8, (k.x - me.x) / 400)));
    if (inView(k.x - 300, k.y - 300, k.x + 300, k.y + 300, 0)) {
      notes.push({ t: performance.now(), x: (Math.random() - 0.5) * 70, color, midi });
      if (notes.length > 40) notes.shift();
    }
    lit.push({ midi, t: performance.now() });
    if (lit.length > 20) lit.shift();
    if (typeof Music !== 'undefined' && Music.duck && musicId) Music.duck(musicId);
    if (panel) { const el = panel.querySelector(`[data-m="${midi}"]`); if (el) { el.classList.add('on'); setTimeout(() => el.classList.remove('on'), 160); } }
  }

  function press(i) { // i = semitone from the panel's lowest C
    const midi = 60 + octave * 12 + i;
    sound(midi, me.color);
    post('/broadcast', { from: me.id, data: { piano: midi } });
  }
  function onRemote(p, midi) {
    if (!piano || typeof midi !== 'number' || midi < 24 || midi > 108) return;
    sound(midi, (p && p.info.color) || '#fff');
  }

  // ---- the on-screen keyboard ----
  function build() {
    if (!panel) return;
    const whites = [], blacks = [];
    for (let i = 0; i < CODES.length; i++) (BLACK.has(i % 12) ? blacks : whites).push(i);
    const W = 100 / whites.length;
    let html = '<div class="pk-head"><button class="pk-oct" data-d="-1">◀</button><span>🎹 Piano</span><button class="pk-oct" data-d="1">▶</button></div><div class="pk-keys">';
    whites.forEach((i, n) => { html += `<div class="pk w" data-i="${i}" style="left:${n * W}%;width:${W}%"><b>${LABELS[i]}</b></div>`; });
    blacks.forEach(i => {
      const n = whites.filter(w => w < i).length;
      html += `<div class="pk b" data-i="${i}" style="left:${n * W - W * 0.32}%;width:${W * 0.64}%"><b>${LABELS[i]}</b></div>`;
    });
    panel.innerHTML = html + '</div>';
    panel.querySelectorAll('.pk').forEach(el => {
      el.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); press(+el.dataset.i); });
    });
    panel.querySelectorAll('.pk-oct').forEach(b => b.onclick = e => { e.stopPropagation(); shift(+b.dataset.d); });
    panel.addEventListener('pointerdown', e => e.stopPropagation());
    relabel();
  }
  function relabel() {
    if (!panel) return;
    panel.querySelectorAll('.pk').forEach(el => el.dataset.m = 60 + octave * 12 + +el.dataset.i);
    const s = panel.querySelector('.pk-head span'); if (s) s.textContent = `🎹 Piano · C${4 + octave}`;
  }
  function shift(d) { octave = Math.max(-2, Math.min(2, octave + d)); relabel(); }

  // keyboard: returns true if the key was a piano key (so it doesn't also walk)
  function key(e) {
    if (!open) return false;
    if (e.code === 'KeyZ' || e.code === 'KeyX') { if (!e.repeat) shift(e.code === 'KeyZ' ? -1 : 1); return true; }
    const i = CODES.indexOf(e.code);
    if (i < 0) return false;
    e.preventDefault();
    if (!e.repeat) press(i);
    return true;
  }

  function update() {
    const n = near();
    if (n !== open) {
      open = n;
      if (panel) panel.style.display = n ? 'block' : 'none';
      document.body.classList.toggle('at-piano', n);
      if (n) { keys.clear(); toast(TOUCH ? '🎹 Tap the keys to play' : '🎹 Play with A W S E D F… (arrows still walk, Z/X octave)'); }
    }
  }

  // floating notes over the piano (world coordinates)
  function drawNotes(now) {
    if (!piano) return;
    const k = { x: piano.x + piano.w / 2, y: piano.y + piano.h * 0.4 };
    for (let i = notes.length - 1; i >= 0; i--) {
      const n = notes[i], a = (now - n.t) / 1000;
      if (a > 2) { notes.splice(i, 1); continue; }
      const p = P(k.x + n.x + Math.sin(a * 4 + n.midi) * 10, k.y - a * 60, 60 + a * 30);
      g.globalAlpha = Math.min(1, (2 - a) * 1.2);
      g.font = `700 ${Math.round(22 * p.k)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = n.color; g.shadowColor = n.color; g.shadowBlur = 10;
      g.fillText(n.midi % 2 ? '♪' : '♫', p.x, p.y);
    }
    g.globalAlpha = 1; g.shadowBlur = 0;
  }
  // which of the 14 drawn keys to light up
  function litKeys() {
    const now = performance.now(), out = [];
    for (const l of lit) if (now - l.t < 250) {
      const white = Math.floor((l.midi % 12) * 7 / 12) + 7 * (Math.floor(l.midi / 12) % 2);
      out.push(white);
    }
    return out;
  }

  return { init, update, key, onRemote, drawNotes, lit: litKeys, get open() { return open; } };
})();
