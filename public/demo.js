// Demo mode (open /demo): the room filled with pretend guests, so you can show someone what a
// busy party feels like without twenty real people. Only you see them; real guests in the room
// don't. Each group chats (a crowd recording played at the group's spot, through the same
// distance / door / muffling rules as real voices), so the room is a murmur from the doorway and
// gets louder as you walk up to a group. Now and then someone wanders over to another group.
//
// Everything comes from the world layout and the server's clock, not from random numbers, so two
// people opening /demo at the same time see the same guests doing the same things.
const Demo = (() => {
  const active = location.pathname === '/demo';
  const NAMES = ['Maya', 'Jonah', 'Priya', 'Leo', 'Sofia', 'Kenji', 'Amara', 'Theo', 'Nina', 'Omar', 'Hazel', 'Marco',
    'Zoe', 'Sam', 'Ines', 'Felix', 'Ruby', 'Dev', 'Clara', 'Abe', 'Lena', 'Kofi', 'Iris', 'Max',
    'Gus', 'Tara', 'Yusuf', 'Bea', 'Rafa', 'Elif', 'June', 'Nico', 'Ava', 'Raj', 'Mila', 'Otis'];
  const PALETTE = ['#369693', '#de846a', '#96d1ab', '#f1b57a', '#a27c9b', '#415a5f', '#e0a3b5', '#7aa6d6'];
  const TRACKS = ['music/crowd1.m4a', 'music/crowd2.m4a', 'music/crowd3.m4a'];
  const GROUP_GAIN = 0.55, WALK = 80, RING = 52;
  const bots = [], groups = [];
  let clockOffset = 0, ctx = null, buffers = [];

  // ---------- deterministic helpers ----------
  function hash(...xs) { // a few numbers/strings -> a number in [0, 1)
    let h = 2166136261;
    for (const c of xs.join('|')) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return (h >>> 0) / 4294967296;
  }
  const now = () => (Date.now() + clockOffset) / 1000; // seconds, shared with everyone via the server

  // ---------- setting up the crowd ----------
  function init(audioCtx, w, serverNow) {
    if (!active) return;
    ctx = audioCtx;
    clockOffset = serverNow * 1000 - Date.now();
    const seed = w.id || 'world';
    const furniture = w.lobby.furniture;

    // seated groups: a sofa or armchair with seats close together
    const seats = [];
    for (const f of furniture) if (['sofa', 'armchair', 'bench'].includes(f.kind)) for (const [x, y] of Seats.seatsOf(f)) seats.push({ x, y });
    const used = new Set();
    const order = seats.map((s, i) => i).sort((a, b) => hash(seed, 'seat', a) - hash(seed, 'seat', b));
    for (const i of order) {
      if (groups.length >= 3) break;
      if (used.has(i)) continue;
      const near = seats.map((s, j) => j).filter(j => !used.has(j) && Math.hypot(seats[j].x - seats[i].x, seats[j].y - seats[i].y) < 170);
      if (near.length < 2) continue;
      const pick = near.slice(0, 4);
      pick.forEach(j => used.add(j));
      addGroup(pick.map(j => seats[j]), false);
    }

    // standing groups: circles of people on open floor
    for (let k = 0; groups.length < 7 && k < 400; k++) {
      const x = 150 + hash(seed, 'gx', k) * (w.w - 300), y = 150 + hash(seed, 'gy', k) * (w.h - 300);
      if (roomAt(x, y) || groups.some(g => Math.hypot(g.x - x, g.y - y) < 330)) continue;
      const n = 3 + Math.floor(hash(seed, 'gn', k) * 3), spots = [];
      for (let i = 0; i < n; i++) {
        const a = i / n * Math.PI * 2 + hash(seed, 'ga', k) * 6;
        spots.push({ x: x + Math.cos(a) * RING, y: y + Math.sin(a) * RING });
      }
      if (spots.some(s => collides(s.x, s.y, 20)) || collides(x, y, 30)) continue;
      addGroup(spots, true);
    }

    // the guests: one per spot; some of the standing ones drift between standing groups
    let n = 0;
    for (const g of groups) for (const s of g.spots) {
      const i = n++;
      bots.push({
        bot: true, home: g, spot: s, mobile: g.standing && hash(seed, 'mob', i) < 0.4, idx: i,
        info: { id: 'demo' + i, name: NAMES[i % NAMES.length], color: PALETTE[Math.floor(hash(seed, 'col', i) * PALETTE.length)] },
        x: s.x, y: s.y, tx: s.x, ty: s.y, hasPos: true, cam: false, level: 0, vol: 0, spd: 0, reactions: [],
      });
    }
    loadSounds().then(startSounds);
    document.getElementById('demoBadge').style.display = 'block';
  }
  function addGroup(spots, standing) {
    const x = spots.reduce((s, p) => s + p.x, 0) / spots.length, y = spots.reduce((s, p) => s + p.y, 0) / spots.length;
    groups.push({ id: groups.length, x, y, spots, standing, level: 0 });
  }

  // ---------- who's where right now ----------
  // A drifting guest spends a while (60-150 s) in one group, then walks to another. Which group is
  // worked out from the time alone, so it needs no memory and is the same for everyone.
  function stayAt(b, period) {
    const standing = groups.filter(g => g.standing);
    if (period < 0 || !b.mobile) return b.home;
    const r = hash(b.idx, 'stay', period);
    return r < 0.45 ? b.home : standing[Math.floor(r * 7919) % standing.length];
  }
  function placeOf(b, g) {
    if (g === b.home) return b.spot;
    const a = hash(b.idx, g.id, 'visit') * Math.PI * 2; // squeeze in at the edge of their circle
    return { x: g.x + Math.cos(a) * (RING + 22), y: g.y + Math.sin(a) * (RING + 22) };
  }
  function moveBots(t) {
    for (const b of bots) {
      if (!b.mobile) continue;
      const len = 60 + hash(b.idx, 'len') * 90, k = Math.floor((t + hash(b.idx, 'ph') * len) / len);
      const from = placeOf(b, stayAt(b, k - 1)), to = placeOf(b, stayAt(b, k));
      const since = (t + hash(b.idx, 'ph') * len) - k * len, dur = Math.hypot(to.x - from.x, to.y - from.y) / WALK;
      const f = Math.min(1, since / Math.max(dur, 0.01));
      b.walking = f < 1;
      b.tx = from.x + (to.x - from.x) * f; b.ty = from.y + (to.y - from.y) * f;
      b.group = b.walking ? null : stayAt(b, k);
    }
  }

  // ---------- sound ----------
  async function loadSounds() {
    const got = await Promise.all(TRACKS.map(u => fetch(u).then(r => r.ok ? r.arrayBuffer() : null)
      .then(a => a && ctx.decodeAudioData(a)).catch(() => null)));
    buffers = got.filter(Boolean).map(tidy);
    if (!buffers.length) buffers = [babble(1), babble(2), babble(3)]; // no recordings: made-up murmur
  }
  // Make each recording loop without a jump (the last second fades into the first) and bring them
  // all to the same loudness, so no group is much louder than the others.
  function tidy(buf) {
    const sr = buf.sampleRate, fade = Math.min(sr, buf.length >> 2), len = buf.length - fade;
    const out = ctx.createBuffer(1, len, sr), d = out.getChannelData(0);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const x = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] += x[i] / buf.numberOfChannels;
      for (let i = 0; i < fade; i++) d[i] += (x[len + i] / buf.numberOfChannels) * (1 - i / fade) - (x[i] / buf.numberOfChannels) * (1 - i / fade);
    }
    let sq = 0; for (let i = 0; i < len; i++) sq += d[i] * d[i];
    const k = 0.1 / Math.max(1e-4, Math.sqrt(sq / len));
    for (let i = 0; i < len; i++) d[i] *= k;
    return out;
  }
  // a stand-in when no recordings are around: noise shaped into syllable-ish bursts at voice pitch
  function babble(seed) {
    const sr = ctx.sampleRate, len = sr * 12, buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
    let b1 = 0, b2 = 0, env = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr, n = Math.random() * 2 - 1;
      b1 += 0.12 * (n - b1); b2 += 0.03 * (b1 - b2);   // soften the hiss into a vowel-ish band
      const syl = 0.5 + 0.5 * Math.sin(t * (4 + seed * 0.7) * 6.283 + Math.sin(t * 0.9 * seed) * 3);
      env += ((syl > 0.55 ? 1 : 0.15) - env) * 0.002;
      d[i] = (b1 - b2) * env * 3;
    }
    return buf;
  }
  function startSounds() {
    for (const g of groups) {
      const src = ctx.createBufferSource();
      src.buffer = buffers[g.id % buffers.length]; src.loop = true;
      src.playbackRate.value = 0.96 + hash(g.id, 'rate') * 0.08;
      g.filter = ctx.createBiquadFilter(); g.filter.type = 'lowpass'; g.filter.frequency.value = 20000;
      g.gain = ctx.createGain(); g.gain.gain.value = 0;
      g.panner = ctx.createStereoPanner();
      g.analyser = makeAnalyser(src);
      src.connect(g.filter).connect(g.gain).connect(g.panner).connect(ctx.destination);
      src.start(0, (now() + hash(g.id, 'off') * 600) % src.buffer.duration);
    }
  }

  // ---------- every frame ----------
  function update() {
    if (!active || !bots.length) return;
    const t = now(), at = ctx.currentTime;
    moveBots(t);
    for (const g of groups) {
      const h = hearing(me.x, me.y, g.x, g.y);
      g.level = g.level * 0.7 + (g.analyser ? levelOf(g.analyser) : 0) * 0.3;
      if (!g.gain) continue;
      g.gain.gain.setTargetAtTime(h.vol * GROUP_GAIN, at, 0.1);
      g.filter.frequency.setTargetAtTime(h.muffled ? 900 : 20000, at, 0.1);
      g.panner.pan.setTargetAtTime(Math.max(-0.8, Math.min(0.8, (g.x - me.x) / 400)), at, 0.1);
      // one person at a time does most of the talking; the turn passes every few seconds
      const members = bots.filter(b => (b.mobile ? b.group : b.home) === g);
      const turn = Math.floor(t / (3 + hash(g.id, 'turn') * 3));
      g.speaker = members.length ? members[Math.floor(hash(g.id, turn) * members.length)] : null;
    }
    for (const b of bots) {
      b.x += (b.tx - b.x) * 0.25; b.y += (b.ty - b.y) * 0.25;
      b.spd = 0;
      b.vol = hearing(me.x, me.y, b.x, b.y).vol;
      const g = b.mobile ? b.group : b.home;
      // crowd recordings are a steady hum, so the speaker's ring is given the rise and fall of speech
      const talk = g && g.speaker === b && g.level > 0.05
        ? 0.4 * Math.max(0, Math.sin(t * 9 + b.idx) * 0.6 + 0.4) * (0.6 + 0.4 * Math.sin(t * 2.3 + b.idx * 2)) : 0;
      b.level = b.level * 0.8 + talk * 0.2;
    }
  }

  return { active, init, update, get bots() { return bots; } };
})();
