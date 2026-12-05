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
  // the recordings, each with a playback level that brings people talking in it to about the same loudness
  const CONVOS = [
    { src: 'music/sbc002.m4a', gain: 1.03 },
    { src: 'music/sbc015.m4a', gain: 1.52 },
    { src: 'music/sbc032.m4a', gain: 1.01 },
    { src: 'music/sbc049.m4a', gain: 2.71 },
    { src: 'music/sbc050.m4a', gain: 2.96 },
    { src: 'music/sbc051.m4a', gain: 2.86 },
  ];
  const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  const GROUP_GAIN = 0.7, WALK = 80, RING = 72;
  const bots = [], groups = [];
  let clockOffset = 0, ctx = null;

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
    startSounds();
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
  // Each group plays a real recorded conversation (from the Santa Barbara Corpus of Spoken
  // American English, see credits). They're 15-25 minutes long, so they stream rather than load
  // whole. The licence doesn't allow editing them, so they play exactly as recorded; the "gain"
  // only evens out how loud each one is at playback.
  // Phones only let audio players start during a tap, so the players are made and started (on
  // silence) when you press Join; the conversations are swapped in once the room is set up.
  const players = [];
  function unlock(audioCtx) {
    if (!active || players.length) return;
    for (let i = 0; i < 8; i++) {
      const el = new Audio();
      el.loop = true; el.preload = 'auto'; el.playsInline = true;
      el.src = SILENCE;
      el.play().then(() => el.pause()).catch(() => {});
      players.push({ el, node: audioCtx.createMediaElementSource(el) });
    }
  }
  function startSounds() {
    groups.forEach((g, i) => {
      const p = players[i];
      if (!p) return;
      const track = CONVOS[i % CONVOS.length];
      g.filter = ctx.createBiquadFilter(); g.filter.type = 'lowpass'; g.filter.frequency.value = 20000;
      g.gain = ctx.createGain(); g.gain.gain.value = 0;
      g.level_k = track.gain;
      g.panner = ctx.createStereoPanner();
      g.analyser = makeAnalyser(p.node);
      p.node.connect(g.filter).connect(g.gain).connect(g.panner).connect(ctx.destination);
      // join the conversation part-way through, at the same point for everyone watching the demo
      p.el.onloadedmetadata = () => { if (isFinite(p.el.duration)) p.el.currentTime = (now() + hash(i, 'off') * 3000) % p.el.duration; };
      p.el.src = track.src;
      p.el.play().catch(() => {});
    });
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
      g.gain.gain.setTargetAtTime(h.vol * GROUP_GAIN * (g.level_k || 1), at, 0.1);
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
      // the ring follows the recording, so it pulses with the speech and goes quiet in the pauses
      const talk = g && g.speaker === b ? Math.min(0.5, g.level * (g.level_k || 1) * 0.8) : 0;
      b.level = b.level * 0.8 + talk * 0.2;
    }
  }

  return { active, init, unlock, update, get bots() { return bots; } };
})();
