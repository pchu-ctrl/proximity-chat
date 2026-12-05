// Background music for each side room.
//
// Each room plays a real recorded track picked for its name (public/music/, credits in
// public/credits.html). If a room has no track, or its file won't load, it falls back to music
// generated live with Web Audio in a matching style.
//
// Music follows the same rules as voices: full inside the room, quiet and muffled through an open
// door, silent behind a closed one. Only the few rooms you can actually hear are playing at once.
const Music = (() => {
  const TRACKS = {
    'Jazz Lounge': 'jazz-lounge', 'Pool Hall': 'pool-hall', 'Wine Cellar': 'wine-cellar', 'Studio': 'studio',
    'Game Room': 'game-room', 'Record Shop': 'record-shop', 'Observatory': 'observatory', 'Map Room': 'map-room',
    'Workshop': 'workshop', 'The Library': 'the-library', 'Fireside Den': 'fireside-den', 'Tea Room': 'tea-room',
    'Greenhouse': 'greenhouse',
  };
  const TRACK_LEVEL = 0.75;  // recordings are mastered louder than the generated music
  const PLAYERS = 3;         // at most this many tracks streaming at once
  const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  const players = [];
  const STYLE_FOR = {
    'Jazz Lounge': 'jazz', 'Wine Cellar': 'jazz', 'Record Shop': 'jazz',
    'Studio': 'lofi', 'Tea Room': 'lofi', 'The Library': 'lofi',
    'Greenhouse': 'ambient', 'Observatory': 'ambient', 'Map Room': 'ambient',
    'Game Room': 'chip', 'Pool Hall': 'jazz', 'Workshop': 'chip', 'Fireside Den': 'folk',
  };
  const LABEL = { jazz: 'jazz', lofi: 'lo-fi', ambient: 'ambient', chip: 'chiptune', folk: 'acoustic' };
  const TEMPO = { jazz: 100, lofi: 78, ambient: 62, chip: 118, folk: 88 };
  const LEVEL = { jazz: 0.9, lofi: 0.95, ambient: 1.1, chip: 0.6, folk: 0.95 };
  const ZONE_FADE = 560;     // open plan: how far past an area's edge its music carries (the hall
                             // between areas sits ~270 px from them and should still hear it)
  const MASTER = 0.28;      // music sits well under voices (halved after feedback it was too loud)
  const KEYS = [0, -3, 2, -5, 5, -2, 3, -4];

  let ac, master, noiseBuf, enabled = true;
  try { enabled = localStorage.getItem('pc-music') !== 'off'; } catch {}
  const rooms = new Map();
  const btn = document.getElementById('music');
  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
  const pick = a => a[Math.floor(Math.random() * a.length)];

  function label() { if (!btn) return; btn.textContent = enabled ? '🎵 Music on' : '🎵 Music off'; btn.classList.toggle('off', !enabled); }
  label();

  // Called during the Join tap: iPhones only let an audio player start playing if it was first
  // started during a tap, so we start a few (silently) now and reuse them for every room.
  function unlock(audioCtx) {
    if (players.length) return;
    for (let i = 0; i < PLAYERS; i++) {
      const el = new Audio();
      el.loop = true; el.preload = 'auto'; el.playsInline = true;
      el.src = SILENCE;
      el.play().then(() => el.pause()).catch(() => {});
      const node = audioCtx.createMediaElementSource(el);
      const fade = audioCtx.createGain(); fade.gain.value = 0;
      node.connect(fade);
      players.push({ el, fade, room: null });
    }
  }

  function init(audioCtx, world) {
    ac = audioCtx;
    master = ac.createGain(); master.gain.value = enabled ? MASTER : 0; master.connect(ac.destination);
    noiseBuf = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    // music comes from the party rooms (not the quiet snugs) and, in the open plan, from each area
    const sources = [...world.rooms.filter(r => !r.quiet), ...(world.zones || []).map(z => ({ ...z, zone: true }))];
    sources.forEach((r, i) => {
      const style = STYLE_FOR[r.name] || ['jazz', 'lofi', 'ambient', 'chip', 'folk'][i % 5];
      const out = ac.createGain(); out.gain.value = TRACKS[r.name] ? TRACK_LEVEL : LEVEL[style];
      const filter = ac.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 18000;
      const gain = ac.createGain(); gain.gain.value = 0;
      const panner = ac.createStereoPanner();
      out.connect(filter).connect(gain).connect(panner).connect(master);
      const track = TRACKS[r.name] ? `music/${TRACKS[r.name]}.m4a` : null;
      rooms.set(r.id, { room: r, style, out, filter, gain, panner, key: KEYS[i % KEYS.length], track, pos: Math.random(),
        tempo: TEMPO[style] * (0.95 + ((i * 37) % 10) / 100), active: false, next: 0, step: 0, target: 0, quietSince: 0 });
    });
    for (const [id, v] of Object.entries(pendingStereo)) { const R = rooms.get(id); if (R) R.stereo = v; }
    setInterval(schedule, 50);
  }

  // called every frame: how loud is each room from where you're standing?
  function update(x, y) {
    if (!ac) return;
    const t = ac.currentTime, here = roomAt(x, y);
    // between areas the nearest one's music leads and the others drop back, so the hall isn't a mash of songs
    const zoneV = new Map();
    for (const R of rooms.values()) if (R.room.zone) zoneV.set(R, zoneLevel(R.room, x, y).v);
    const loudest = Math.max(0, ...zoneV.values());
    for (const R of rooms.values()) {
      const r = R.room;
      let v = 0, muffled = false, pan = 0;
      if (r.zone) {
        // an area of the open room: the same volume anywhere inside it, fading out as you walk away
        // from its edge, and only a murmur from inside a snug
        const z = zoneLevel(r, x, y);
        v = z.v * (loudest > 0 ? (z.v / loudest) ** 2 : 0);
        const dx = z.dx;
        if (here) { v *= 0.12; muffled = true; }
        v *= R.stereo ?? 1; // its stereo's volume knob
        pan = Math.max(-0.8, Math.min(0.8, dx / 400)); // from beside the area it comes from that side
      } else if (here === r) v = 1;
      else if (doors[r.id]) {
        const dx = r.door.x + r.door.w / 2 - x, dy = r.door.y + r.door.h / 2 - y;
        // spills out of the doorway, but fades within a few steps so the lobby isn't a jukebox
        v = volumeAt(Math.hypot(dx, dy) * 1.6) * 0.45; muffled = true;
        pan = Math.max(-0.8, Math.min(0.8, dx / 400));
      }
      if (R.duckUntil && t < R.duckUntil) v *= 0.3; // someone's playing the piano in here
      R.target = v;
      R.gain.gain.setTargetAtTime(v, t, 0.25);
      R.filter.frequency.setTargetAtTime(muffled ? 750 : 18000, t, 0.2);
      R.panner.pan.setTargetAtTime(pan, t, 0.2);
    }
  }

  function zoneLevel(r, x, y) {
    const [ax, ay, aw, ah] = r.rect || [r.x - r.r, r.y - r.r, r.r * 2, r.r * 2];
    const dx = Math.max(ax - x, 0, x - (ax + aw)) * Math.sign(ax + aw / 2 - x), dy = Math.max(ay - y, 0, y - (ay + ah));
    return { v: Math.max(0, 1 - Math.hypot(dx, dy) / ZONE_FADE) ** 1.5, dx };
  }

  function setStereo(id, vol) { const R = rooms.get(id); if (R) R.stereo = vol; else pendingStereo[id] = vol; }
  const pendingStereo = {};
  function duck(roomId) { const R = rooms.get(roomId); if (R && ac) R.duckUntil = ac.currentTime + 4; }

  function toggle() {
    enabled = !enabled;
    try { localStorage.setItem('pc-music', enabled ? 'on' : 'off'); } catch {}
    if (master) master.gain.setTargetAtTime(enabled ? MASTER : 0, ac.currentTime, 0.2);
    label();
    if (me.id) toast(enabled ? '🎵 Music on' : '🎵 Music off');
  }
  if (btn) btn.onclick = toggle;

  // ---- recorded tracks: hand the free players to the rooms you can hear ----
  function startTrack(R) {
    const p = players.find(p => !p.room);
    if (!p) return;
    p.room = R; R.player = p;
    p.fade.gain.cancelScheduledValues(ac.currentTime); p.fade.gain.setValueAtTime(0, ac.currentTime);
    p.fade.connect(R.out);
    const el = p.el;
    el.onerror = () => { if (p.room === R) { R.track = null; stopTrack(R); } }; // fall back to generated music
    el.onloadedmetadata = () => { if (p.room === R && isFinite(el.duration)) el.currentTime = R.pos * el.duration; };
    el.src = R.track;
    el.play().then(() => {
      if (p.room === R) p.fade.gain.setTargetAtTime(1, ac.currentTime, 0.4);
    }).catch(() => { if (p.room === R) stopTrack(R); });
  }
  function stopTrack(R) {
    const p = R.player;
    if (!p) return;
    if (isFinite(p.el.duration) && p.el.duration) R.pos = (p.el.currentTime / p.el.duration) % 1; // resume here later
    p.el.pause();
    p.el.onerror = p.el.onloadedmetadata = null;
    try { p.fade.disconnect(); } catch {}
    p.room = null; R.player = null;
  }

  // ---- the sequencer: a few notes ahead of time, sixteenth by sixteenth ----
  function schedule() {
    if (!ac) return;
    const t = ac.currentTime;
    for (const R of rooms.values()) {
      if (enabled && R.target > 0.002) {
        if (!R.active) { R.active = true; R.next = t + 0.08; R.step = 0; }
        R.quietSince = t;
      } else if (R.active && t - R.quietSince > 1.5) R.active = false;
      if (R.track && players.length) { // a recording: play it while you can hear the room
        if (R.active && !R.player) startTrack(R);
        if (!R.active && R.player) stopTrack(R);
        if (R.track) continue; // (if it failed to load, fall through to generated music)
      }
      if (!R.active) continue;
      const sixteenth = 60 / R.tempo / 4;
      while (R.next < t + 0.3) {
        STYLES[R.style](R, R.step, R.next, sixteenth);
        R.next += sixteenth; R.step++;
      }
    }
  }

  // ---- instruments ----
  function env(gn, t, a, peak, d) {
    gn.gain.setValueAtTime(0.0001, t);
    gn.gain.exponentialRampToValueAtTime(peak, t + a);
    gn.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function tone(out, type, f, t, a, peak, d, lp, detune = 0) {
    const o = ac.createOscillator(); o.type = type; o.frequency.value = f; o.detune.value = detune;
    const gn = ac.createGain(); env(gn, t, a, peak, d);
    if (lp) { const fl = ac.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; o.connect(fl).connect(gn); }
    else o.connect(gn);
    gn.connect(out); o.start(t); o.stop(t + a + d + 0.05);
  }
  function noise(out, t, peak, d, type, freq) {
    const s = ac.createBufferSource(); s.buffer = noiseBuf;
    const fl = ac.createBiquadFilter(); fl.type = type; fl.frequency.value = freq;
    const gn = ac.createGain(); env(gn, t, 0.002, peak, d);
    s.connect(fl).connect(gn).connect(out); s.start(t, Math.random() * 0.5); s.stop(t + d + 0.05);
  }
  const keysNote = (out, m, t, v, d) => { // soft electric piano
    tone(out, 'sine', mtof(m), t, 0.006, 0.11 * v, d);
    tone(out, 'sine', mtof(m) * 2, t, 0.004, 0.025 * v, d * 0.4);
    tone(out, 'triangle', mtof(m), t, 0.005, 0.03 * v, d * 0.6, 1400);
  };
  const chord = (out, notes, t, v, d, strum = 0.012) => notes.forEach((m, i) => keysNote(out, m, t + i * strum, v, d));
  const bass = (out, m, t, d, v = 1) => { tone(out, 'triangle', mtof(m), t, 0.01, 0.2 * v, d, 700); tone(out, 'sine', mtof(m), t, 0.01, 0.12 * v, d); };
  const pad = (out, notes, t, d) => notes.forEach(m => {
    tone(out, 'sawtooth', mtof(m), t, 0.8, 0.018, d, 900, -7);
    tone(out, 'sawtooth', mtof(m), t, 0.8, 0.018, d, 900, 7);
  });
  const bell = (out, m, t) => { tone(out, 'sine', mtof(m), t, 0.004, 0.055, 2.4); tone(out, 'sine', mtof(m) * 2.76, t, 0.002, 0.015, 1.1); };
  const pluck = (out, m, t, v = 1) => { tone(out, 'triangle', mtof(m), t, 0.003, 0.11 * v, 0.7, 2400); tone(out, 'sine', mtof(m) * 2, t, 0.002, 0.02 * v, 0.25); };
  const chipNote = (out, m, t, d, v = 1, lp = 3200) => tone(out, 'square', mtof(m), t, 0.003, 0.035 * v, d, lp);
  function kick(out, t, v = 1) {
    const o = ac.createOscillator(), gn = ac.createGain();
    o.frequency.setValueAtTime(130, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.16);
    env(gn, t, 0.003, 0.45 * v, 0.24); o.connect(gn).connect(out); o.start(t); o.stop(t + 0.3);
  }
  const snare = (out, t, v = 1) => noise(out, t, 0.11 * v, 0.12, 'bandpass', 1900);
  const brush = (out, t, v = 1) => noise(out, t, 0.05 * v, 0.18, 'highpass', 2600);
  const hat = (out, t, v = 1, open = false) => noise(out, t, 0.045 * v, open ? 0.22 : 0.035, 'highpass', 7000);
  const crackle = (out, t) => noise(out, t, 0.012 + Math.random() * 0.02, 0.008, 'highpass', 3000);

  // ---- styles: (room, step, time, sixteenth) -> schedule that step's notes ----
  const STYLES = {
    jazz(R, s, t, q) { // ii-V-I-VI, walking bass, swung ride, comping on 2 and 4
      const k = R.key, bar = Math.floor(s / 16), i = s % 16, c = bar % 4;
      const voicings = [[53, 60, 64, 69], [53, 59, 64, 69], [52, 59, 62, 67], [55, 61, 65, 70]];
      const tones = [[38, 41, 45, 48], [43, 47, 50, 53], [36, 40, 43, 47], [45, 49, 52, 55]];
      const sw = i % 4 === 2 ? q * 0.33 : 0, out = R.out;
      if (i % 4 === 0) {
        const nextRoot = tones[(c + 1) % 4][0];
        const m = i === 0 ? tones[c][0] : i === 12 ? nextRoot + pick([-1, 1]) : pick(tones[c]);
        bass(out, m + k, t, q * 3.6);
        hat(out, t, 0.7, true);
      }
      if (i === 6 || i === 14) hat(out, t + sw, 0.45);
      if (i === 4 || i === 12) brush(out, t, 0.6);
      if ((i === 4 && Math.random() < 0.75) || (i === 10 && Math.random() < 0.35))
        chord(out, voicings[c].map(m => m + k), t + sw, 0.75, 0.45);
    },
    lofi(R, s, t, q) { // dusty maj7 chords, lazy beat, vinyl crackle
      const k = R.key, bar = Math.floor(s / 16), i = s % 16, c = bar % 4, out = R.out;
      const chords = [[57, 60, 64, 65], [55, 59, 62, 64], [53, 57, 60, 64], [52, 55, 59, 64]];
      const roots = [41, 40, 38, 36];
      const sw = i % 4 === 2 ? q * 0.18 : 0;
      if (i === 0) chord(out, chords[c].map(m => m + k), t, 0.85, q * 14, 0.03);
      if (i === 10 && Math.random() < 0.5) chord(out, chords[c].map(m => m + k + 12), t + sw, 0.35, 0.5, 0.02);
      if (i === 0) bass(out, roots[c] + k, t, q * 5);
      if (i === 7 && Math.random() < 0.6) bass(out, roots[c] + k, t, q * 2, 0.8);
      if (i === 10) bass(out, roots[c] + k + 7, t + sw, q * 4, 0.8);
      if (i === 0 || i === 7 || (i === 10 && Math.random() < 0.3)) kick(out, t, 0.85);
      if (i === 4 || i === 12) snare(out, t, 0.55);
      if (i % 2 === 0) hat(out, t + sw, 0.25 + Math.random() * 0.2);
      if (Math.random() < 0.35) crackle(out, t + Math.random() * q);
    },
    ambient(R, s, t, q) { // slow pads, a low drone, sparse bells
      const k = R.key, bar = Math.floor(s / 16), i = s % 16, c = Math.floor(bar / 2) % 4, out = R.out;
      const pads = [[55, 59, 62, 64], [55, 59, 60, 64], [57, 60, 64, 71], [55, 59, 62, 64]];
      const roots = [36, 33, 29, 31];
      if (i === 0 && bar % 2 === 0) { pad(out, pads[c].map(m => m + k), t, q * 32); bass(out, roots[c] + k, t, q * 30, 0.6); }
      if (i % 2 === 0 && Math.random() < 0.2) bell(out, pick([72, 74, 76, 79, 81, 84]) + k, t);
    },
    chip(R, s, t, q) { // arcade arpeggios over a four-on-the-floor beat
      const k = R.key, bar = Math.floor(s / 16), i = s % 16, c = bar % 4, out = R.out;
      const triads = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]];
      const roots = [45, 41, 48, 43];
      chipNote(out, triads[c][i % 3] + k + 12 * (Math.floor(i / 3) % 2), t, q * 0.9, 0.8);
      if (i % 2 === 0) chipNote(out, roots[c] + k - 12 + (i % 4 === 2 ? 12 : 0), t, q * 1.8, 1.2, 900);
      if (i % 4 === 0) kick(out, t, 0.8);
      if (i === 4 || i === 12) snare(out, t, 0.7);
      if (i % 2 === 1) hat(out, t, 0.35);
    },
    folk(R, s, t, q) { // fingerpicked guitar over G-D-Em-C
      const k = R.key, bar = Math.floor(s / 16), i = s % 16, c = bar % 4, out = R.out;
      const shapes = [[55, 59, 62, 67], [50, 57, 62, 66], [52, 55, 59, 64], [48, 55, 60, 64]];
      const roots = [43, 38, 40, 36];
      const pattern = [0, 2, 1, 3, 2, 1, 3, 2];
      if (i % 2 === 0) pluck(out, shapes[c][pattern[(i / 2) % 8]] + k, t, i % 8 === 0 ? 1 : 0.75);
      if (i === 0) bass(out, roots[c] + k, t, q * 7);
      if (i === 8) bass(out, roots[c] + k + 7, t, q * 7, 0.8);
      if (i % 4 === 2) hat(out, t, 0.18);
    },
  };

  return { init, unlock, update, toggle, duck, setStereo, get playing() { return players.map(p => p.room && { room: p.room.room.name, at: Math.round(p.el.currentTime), paused: p.el.paused }); }, styleLabel: id => LABEL[(rooms.get(id) || {}).style] || 'music' };
})();
