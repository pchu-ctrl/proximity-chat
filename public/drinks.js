// Drinks and snacks on the kitchen island. Walk up and click (or tap) one to pick it up, then hand it
// to someone (see needs.js); if you're on your own, you just have it. A drink is a gulp, and for 30
// seconds your view goes wavy and doubled and your walking wanders a bit. Only you see the wobble;
// everyone near sees a 🍺 pop up over your head. The island restocks after a little while.
const Drinks = (() => {
  const DURATION = 30, RAMP_IN = 3, RAMP_OUT = 7, REACH = 150, REFILL = 20000;
  const KINDS = [
    { name: 'beer', emoji: '🍺', body: '#e2a233', top: '#fff6dc', r: 7, h: 16 },
    { name: 'wine', emoji: '🍷', body: '#8e1b34', top: '#b8324f', r: 6, h: 18, stem: true },
    { name: 'cocktail', emoji: '🍸', body: '#7fd6b5', top: '#c6f5e2', r: 8, h: 14, stem: true, olive: true },
    { name: 'whisky', emoji: '🥃', body: '#b8682a', top: '#e6a560', r: 7, h: 10 },
  ];
  const SNACKS = [
    { name: 'slice of pizza', emoji: '🍕', snack: true, col: '#f2c14e', dot: '#c0392b' },
    { name: 'cookie', emoji: '🍪', snack: true, col: '#c58b4c', dot: '#4a2c17' },
    { name: 'pretzel', emoji: '🥨', snack: true, col: '#a0612b', dot: '#f4efe6' },
  ];
  let glasses = [], drunkAt = -1e9, ac = null, bar = null;
  const copy = document.createElement('canvas'), cg = copy.getContext('2d');

  function init(audioCtx, world) {
    ac = audioCtx; glasses = [];
    bar = world.lobby.furniture.find(f => f.kind === 'island' || f.kind === 'bar');
    if (!bar) return;
    const n = Math.max(3, Math.floor((bar.w - 40) / 46));
    for (let i = 0; i < n; i++) {
      glasses.push({ x: bar.x + 30 + i * (bar.w - 60) / (n - 1), y: bar.y + bar.h / 2 + (i % 2 ? -10 : 10),
        kind: i % 3 === 2 ? SNACKS[Math.floor(i / 3) % SNACKS.length] : KINDS[(i - Math.floor(i / 3)) % KINDS.length], goneUntil: 0 });
    }
  }

  // how drunk you are right now, 0..1
  function level(now = performance.now()) {
    const a = (now - drunkAt) / 1000;
    if (a < 0 || a > DURATION) return 0;
    return Math.min(1, a / RAMP_IN, (DURATION - a) / RAMP_OUT);
  }

  // drawn by render.js on the bar top (world coordinates)
  function draw(f) {
    const now = performance.now();
    for (const gl of glasses) {
      if (now < gl.goneUntil) continue;
      const k = gl.kind, z0 = 46;
      if (k.snack) { // a little plate with something on it
        const p = cyl(gl.x, gl.y, 11, z0, z0 + 1.5, '#ffffff', '#dcdcdc');
        g.fillStyle = k.col; disc(p.x, p.y, 6.5 * p.k); g.fill();
        g.fillStyle = k.dot; for (let j = 0; j < 3; j++) { disc(p.x + Math.cos(j * 2.1) * 3 * p.k, p.y + Math.sin(j * 2.1) * 3 * p.k, 1.3 * p.k); g.fill(); }
        if (near(gl)) {
          const pulse = (Math.sin(now / 250) + 1) / 2;
          g.strokeStyle = `rgba(255,255,255,${0.35 + pulse * 0.4})`; g.lineWidth = 1.5;
          disc(p.x, p.y, (15 + pulse * 2) * p.k); g.stroke();
        }
        continue;
      }
      if (k.stem) {
        cyl(gl.x, gl.y, 4, z0, z0 + 1, 'rgba(255,255,255,0.6)');
        const a = P(gl.x, gl.y, z0), b = P(gl.x, gl.y, z0 + 8);
        g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 1.5 * b.k;
        g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
      }
      const zb = z0 + (k.stem ? 8 : 0), p = cyl(gl.x, gl.y, k.r, zb, zb + k.h, k.top, k.body);
      g.fillStyle = 'rgba(255,255,255,0.35)'; disc(p.x - k.r * 0.35 * p.k, p.y - k.r * 0.35 * p.k, k.r * 0.28 * p.k); g.fill();
      if (k.olive) { g.fillStyle = '#5c7a2a'; disc(p.x + 2 * p.k, p.y, 2.5 * p.k); g.fill(); }
      if (near(gl)) { // a soft ring says "you can grab this"
        const pulse = (Math.sin(now / 250) + 1) / 2;
        g.strokeStyle = `rgba(255,255,255,${0.35 + pulse * 0.4})`; g.lineWidth = 1.5;
        disc(p.x, p.y, (k.r + 5 + pulse * 2) * p.k); g.stroke();
      }
    }
  }

  const near = gl => Math.hypot(me.x - gl.x, me.y - gl.y) < REACH;

  function pointerDown(e) {
    if (!glasses.length) return false;
    const w = toWorld(e.clientX, e.clientY), now = performance.now();
    for (const gl of glasses) {
      if (now < gl.goneUntil) continue;
      const p = P(gl.x, gl.y, 56);
      if (Math.hypot(w.x - p.x, w.y - p.y) > 20) continue;
      if (!near(gl)) { toast(`${gl.kind.emoji} Walk up to the island to grab that`); walkTarget = { x: gl.x, y: gl.y + (gl.y > bar.y + bar.h / 2 ? 1 : -1) * 75, stuck: 0 }; return true; }
      if (Needs.holding) { toast(`${Needs.holding.emoji} Your hands are full. Hand that ${Needs.holding.name} to someone first`); return true; }
      gl.goneUntil = performance.now() + REFILL;
      Needs.pick({ type: gl.kind.snack ? 'snack' : 'drink', name: gl.kind.name, emoji: gl.kind.emoji });
      return true;
    }
    return false;
  }

  // you have a drink (one you grabbed, or one somebody brought you)
  function drink(item, from) {
    gulp();
    const was = level() > 0;
    drunkAt = performance.now() - (was ? RAMP_IN * 1000 : 0); // another round tops you back up
    react(was ? '🥴' : item.emoji);
    toast(from ? `${item.emoji} ${from} brought you a ${item.name}. Cheers!` : was ? '🥴 Another one…' : `${item.emoji} Cheers! (${item.name})`);
  }
  function eat(item, from) {
    crunch();
    react(item.emoji);
    toast(from ? `${item.emoji} ${from} brought you a ${item.name}. Yum!` : `${item.emoji} Mmm, a ${item.name}`);
  }
  function crunch() { // a few bitey crunches
    if (!ac) return;
    const t0 = ac.currentTime;
    for (let i = 0; i < 4; i++) {
      const t = t0 + i * 0.28 + Math.random() * 0.05, n = ac.createBufferSource();
      const nb = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.09), ac.sampleRate), d = nb.getChannelData(0);
      for (let j = 0; j < d.length; j++) d[j] = (Math.random() * 2 - 1) * Math.pow(1 - j / d.length, 2) * (Math.random() < 0.3 ? 1 : 0.4);
      const bp = ac.createBiquadFilter(), gn = ac.createGain();
      bp.type = 'bandpass'; bp.frequency.value = 1800 + Math.random() * 900; bp.Q.value = 1.2; gn.gain.value = 0.3;
      n.buffer = nb; n.connect(bp).connect(gn).connect(ac.destination); n.start(t);
    }
  }

  // three swallows: a low thump that drops in pitch, plus a wet click
  function gulp() {
    if (!ac) return;
    const t0 = ac.currentTime;
    for (let i = 0; i < 3; i++) {
      const t = t0 + i * 0.34;
      const o = ac.createOscillator(), og = ac.createGain(), lp = ac.createBiquadFilter();
      o.type = 'sine'; o.frequency.setValueAtTime(260 - i * 20, t); o.frequency.exponentialRampToValueAtTime(70, t + 0.16);
      og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.55, t + 0.015); og.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      lp.type = 'lowpass'; lp.frequency.value = 600;
      o.connect(og).connect(lp).connect(ac.destination); o.start(t); o.stop(t + 0.25);
      const n = ac.createBufferSource(), nb = ac.createBuffer(1, ac.sampleRate * 0.06, ac.sampleRate), d = nb.getChannelData(0);
      for (let j = 0; j < d.length; j++) d[j] = (Math.random() * 2 - 1) * Math.pow(1 - j / d.length, 3);
      const bp = ac.createBiquadFilter(), ng = ac.createGain();
      bp.type = 'bandpass'; bp.frequency.value = 900 + i * 150; bp.Q.value = 3; ng.gain.value = 0.35;
      n.buffer = nb; n.connect(bp).connect(ng).connect(ac.destination); n.start(t + 0.02);
    }
    // the satisfied "ahh"
    const t = t0 + 1.1, o = ac.createOscillator(), og = ac.createGain(), f = ac.createBiquadFilter();
    o.type = 'sawtooth'; o.frequency.setValueAtTime(190, t); o.frequency.linearRampToValueAtTime(150, t + 0.5);
    f.type = 'bandpass'; f.frequency.value = 800; f.Q.value = 2;
    og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(0.12, t + 0.06); og.gain.exponentialRampToValueAtTime(0.001, t + 0.6);
    o.connect(f).connect(og).connect(ac.destination); o.start(t); o.stop(t + 0.65);
  }

  // stumbling: every second or few, a lurch in a random direction, even when you're standing still
  let nextLurch = 0;
  function stumble(now) {
    const L = level(now);
    if (L < 0.15 || Seats.seated) { nextLurch = Math.max(nextLurch, now + 600); return; }
    if (now < nextLurch) return;
    nextLurch = now + (900 + Math.random() * 2300) / (0.6 + 0.4 * L);
    const a = Math.random() * Math.PI * 2, S = 170 + 330 * L * (0.6 + Math.random() * 0.4);
    me.vx += Math.cos(a) * S; me.vy += Math.sin(a) * S;
  }

  // your voice while you're tipsy: everyone else hears it wobble in pitch and go woolly, more so the
  // drunker you are. Your mic goes through a little effects chain and that's what's sent out; once
  // you've sobered up the plain mic goes back.
  let fx = null, lastVoice = 0;
  function voiceChain() {
    if (fx || !ac || !localStream) return fx;
    const mic = localStream.getAudioTracks()[0];
    if (!mic) return null;
    const src = ac.createMediaStreamSource(new MediaStream([mic])), out = ac.createMediaStreamDestination();
    const dry = ac.createGain(), wet = ac.createGain();
    const dl = ac.createDelay(0.2); dl.delayTime.value = 0.045;
    for (const [hz, depth] of [[0.8, 0.014], [0.27, 0.01]]) { // two slow wobbles: the pitch sags and swims
      const o = ac.createOscillator(), og = ac.createGain();
      o.frequency.value = hz; og.gain.value = depth; o.connect(og).connect(dl.delayTime); o.start();
    }
    const lp = ac.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1900;
    const sh = ac.createWaveShaper(), curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(2.2 * x) / Math.tanh(2.2); }
    sh.curve = curve;
    dry.gain.value = 1; wet.gain.value = 0;
    src.connect(dry).connect(out);
    src.connect(dl).connect(sh).connect(lp).connect(wet).connect(out);
    return fx = { mic, dry, wet, track: out.stream.getAudioTracks()[0] };
  }
  function voice(now) {
    const L = level(now);
    if (!L && !fx) return;
    const f = voiceChain();
    if (!f) return;
    f.wet.gain.value = Math.min(1, L * 1.3); f.dry.gain.value = 1 - 0.9 * Math.min(1, L * 1.3);
    if (now - lastVoice < 400) return;
    lastVoice = now;
    const want = L > 0 ? f.track : f.mic; // swap what each connection sends (no reconnecting needed)
    for (const p of peers.values()) {
      if (!p.pc) continue;
      for (const sd of p.pc.getSenders()) {
        if (sd.track && sd.track.kind === 'audio' && sd.track !== want) sd.replaceTrack(want).catch(() => {});
      }
    }
  }

  // turns your walking direction a little, so you weave
  function steer(dx, dy, now) {
    const L = level(now);
    if (!L) return [dx, dy];
    const a = L * (0.55 * Math.sin(now / 700) + 0.25 * Math.sin(now / 263));
    const c = Math.cos(a), s = Math.sin(a);
    return [dx * c - dy * s, dx * s + dy * c];
  }

  // after the frame is drawn: wavy strips, a doubled image and a slow tilt (screen space)
  function post(now) {
    const L = level(now);
    if (!L) return;
    const W = cv.width, H = cv.height;
    if (copy.width !== W || copy.height !== H) { copy.width = W; copy.height = H; }
    cg.setTransform(1, 0, 0, 1, 0, 0); cg.clearRect(0, 0, W, H); cg.drawImage(cv, 0, 0);
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
    const t = now / 1000, amp = 18 * L * W / innerWidth, strip = Math.max(4, Math.round(H / 140));
    // slow sway of the whole view
    g.translate(W / 2, H / 2); g.rotate(Math.sin(t * 0.6) * 0.035 * L); g.scale(1 + 0.03 * L, 1 + 0.03 * L); g.translate(-W / 2, -H / 2);
    for (let y = 0; y < H; y += strip) {
      const off = Math.sin(y / H * 9 + t * 2.3) * amp + Math.sin(y / H * 23 - t * 3.1) * amp * 0.35;
      g.drawImage(copy, 0, y, W, strip, off, y, W, strip);
    }
    // double vision drifting apart and back
    const dv = (10 + 8 * Math.sin(t * 0.9)) * L * W / innerWidth;
    g.globalAlpha = 0.33 * L; g.drawImage(copy, dv, dv * 0.4);
    g.restore();
    // a warm boozy haze at the edges
    const vg = g.createRadialGradient(innerWidth / 2, innerHeight / 2, Math.min(innerWidth, innerHeight) * 0.3,
      innerWidth / 2, innerHeight / 2, Math.max(innerWidth, innerHeight) * 0.75);
    vg.addColorStop(0, 'rgba(255,170,80,0)'); vg.addColorStop(1, `rgba(140,60,20,${0.35 * L})`);
    g.fillStyle = vg; g.fillRect(0, 0, innerWidth, innerHeight);
  }

  return { init, draw, pointerDown, steer, stumble, voice, post, level, drink, eat };
})();
