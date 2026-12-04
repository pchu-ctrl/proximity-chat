// The house cats. The server decides where they go (see cat_loop in server.py); this draws them,
// lets you pet them, and plays their purring, which you hear by distance like everything else.
const Cats = (() => {
  const COATS = {
    ginger: { body: '#e39b4c', stripe: '#c27529', ear: '#f2b6a0' },
    black: { body: '#2a2a2f', stripe: '#1c1c20', ear: '#6b4a4a' },
    grey: { body: '#8d939b', stripe: '#6c727a', ear: '#e8b4b0' },
    white: { body: '#f4f1ea', stripe: '#e4ded3', ear: '#f0b8b0' },
    tabby: { body: '#9c8466', stripe: '#6b563f', ear: '#e5b29e' },
  };
  const REACH = 130, SIZE = 1.7; // cats are drawn 1.7x so they read next to people's bubbles
  const cats = new Map();
  let offset = 0, ac = null, purrBuf = null, lastHere = 0, bowl = null, lastMeowCheck = 0, toldHungry = 0;
  const BOWL_REACH = 120;
  const hearts = [];

  function init(audioCtx, list, serverNow, bowlState) {
    ac = audioCtx; cats.clear(); bowl = bowlState || null;
    offset = serverNow - Date.now() / 1000;
    for (const c of list || []) cats.set(c.id, { ...c, ang: Math.random() * 6.28, seen: performance.now() });
    if (ac && !recorded) loadPurr();
  }
  // A real purr (public domain, from Wikimedia Commons; see credits). The synthesised one below is
  // only a fallback if the recording can't be loaded.
  let recorded = null;
  async function loadPurr() {
    recorded = 'loading';
    try {
      const raw = await ac.decodeAudioData(await (await fetch('/music/purr.m4a')).arrayBuffer());
      // trim the encoder's silence off each end and blend the tail into the head so it loops cleanly
      const ch = raw.getChannelData(0), quiet = 0.003;
      let a = 0, b = ch.length - 1;
      while (a < b && Math.abs(ch[a]) < quiet) a++;
      while (b > a && Math.abs(ch[b]) < quiet) b--;
      const fade = Math.floor(raw.sampleRate * 0.08), n = b - a - fade;
      if (n < raw.sampleRate) throw new Error('purr too short');
      const out = ac.createBuffer(raw.numberOfChannels, n, raw.sampleRate);
      let peak = 0;
      for (let c = 0; c < raw.numberOfChannels; c++) {
        const src = raw.getChannelData(c), dst = out.getChannelData(c);
        for (let i = 0; i < n; i++) dst[i] = src[a + i];
        for (let i = 0; i < fade; i++) { const k = i / fade; dst[i] = src[a + i] * k + src[a + n + i] * (1 - k); }
        for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(dst[i]));
      }
      for (let c = 0; c < out.numberOfChannels; c++) { const d = out.getChannelData(c); for (let i = 0; i < n; i++) d[i] *= 0.8 / (peak || 1); }
      recorded = out;
    } catch (e) { console.warn('purr', e); recorded = null; }
  }
  const sNow = () => Date.now() / 1000 + offset;
  function pos(c) {
    const t = sNow();
    if (t >= c.t1 || c.t1 <= c.t0) return [c.tx, c.ty];
    const k = (t - c.t0) / (c.t1 - c.t0);
    return [c.x + (c.tx - c.x) * k, c.y + (c.ty - c.y) * k];
  }
  const moving = c => c.mode === 'walk' && sNow() < c.t1;

  function onMessage(m) {
    offset = offset * 0.8 + (m.now - Date.now() / 1000) * 0.2;
    const old = cats.get(m.cat.id) || {};
    const c = { ...old, ...m.cat };
    cats.set(c.id, c);
    if (c.mode === 'purr') {
      purr(c);
      if (Math.random() < 0.6) meow(c);
      if (m.petted_by && c.follow !== me.id) {
        const [x, y] = pos(c);
        if (Math.hypot(x - me.x, y - me.y) < 400) toast(`🐈 ${m.petted_by} is petting ${c.name}`);
      }
    }
  }

  // ---------- petting ----------
  function pointerDown(e) {
    const w = toWorld(e.clientX, e.clientY);
    if (bowl) { // the food bowl: fill it
      const bp = P(bowl.x, bowl.y, 4);
      if (Math.hypot(w.x - bp.x, w.y - bp.y) < 26) {
        if (Math.hypot(me.x - bowl.x, me.y - bowl.y) > BOWL_REACH) {
          toast('🥣 Walk over to the cat bowl to fill it');
          walkTarget = { x: bowl.x, y: bowl.y + 55, stuck: 0 };
        } else if (bowl.food > 0) toast(`🥣 The bowl's already got food in it`);
        else { post('/cat', { from: me.id, action: 'fill' }); bowl.food = 3; rattle(); toast('🥣 You filled the cats\' bowl'); }
        return true;
      }
    }
    let best = null, bd = 36;
    for (const c of cats.values()) {
      const [x, y] = pos(c), p = P(x, y, heightAt(x, y) + 8), d = Math.hypot(w.x - p.x, w.y - p.y);
      if (d < bd) { bd = d; best = c; }
    }
    if (!best) return false;
    const [x, y] = pos(best);
    if (Math.hypot(me.x - x, me.y - y) > REACH) {
      toast(`🐈 Walk over to pet ${best.name}`);
      walkTarget = { x, y: y + 60, stuck: 0 };
      return true;
    }
    if (best.mode === 'purr' && best.follow === me.id) { hearts.push({ c: best, t: performance.now(), dx: (Math.random() - 0.5) * 20 }); return true; }
    post('/cat', { from: me.id, id: best.id, action: 'pet' });
    toast(best.hungry ? `🐈 ${best.name} purrs, but they're hungry. Fill the bowl by the kitchen island` :
      `🐈 You pet ${best.name}. ${best.mode === 'sleep' ? 'They wake up and purr.' : 'Purrrr…'}`);
    return true;
  }

  // the cat you petted follows you for a bit: tell the server where you are now and then
  function onBowl(m) {
    bowl = m.bowl;
    if (m.by && Math.hypot(me.x - bowl.x, me.y - bowl.y) < 700) { toast(`🥣 ${m.by} filled the cats' bowl`); rattle(); }
  }

  function update() {
    const now = performance.now();
    if (now - lastMeowCheck > 1000) { // hungry cats meow now and then, and let you know once
      lastMeowCheck = now;
      for (const c of cats.values()) {
        if (!c.hungry || c.mode === 'eat' || c.mode === 'sleep') continue;
        if (Math.random() < 0.18) meow(c);
        const [x, y] = pos(c);
        if (now - toldHungry > 90000 && Math.hypot(me.x - x, me.y - y) < 350) {
          toldHungry = now;
          toast(`🐈 ${c.name} is hungry. Fill the bowl by the kitchen island`);
        }
      }
    }
    if (now - lastHere < 1200) return;
    for (const c of cats.values()) if (c.follow === me.id) {
      lastHere = now;
      post('/cat', { from: me.id, id: c.id, action: 'here', x: me.x, y: me.y });
    }
  }

  // is a cat curled up (or sitting) on this spot? Seats asks before letting you sit there.
  function catAt(x, y, r = 24) {
    for (const c of cats.values()) {
      if (moving(c)) continue;
      const [cx, cy] = pos(c);
      if (Math.hypot(cx - x, cy - y) < r) return c;
    }
    return null;
  }

  // ---------- sounds ----------
  // A purr is a soft flutter, about 25 a second, riding on the cat's breathing: a longer purr on
  // the breath out, a slightly quicker, quieter one on the breath in, and a tiny pause between. The
  // flutter wobbles a little and each beat is a soft swell of breathy rumble rather than a hard
  // pulse (hard, even pulses are what make it sound like a helicopter).
  function makePurr() {
    const sr = ac.sampleRate, segs = [];
    let len = 0;
    for (let b = 0; b < 3; b++) { // three breaths, each a little different, so the loop doesn't show
      const out = 1.15 + Math.random() * 0.35, inn = 0.8 + Math.random() * 0.25;
      segs.push([len, out, 1, 23 + Math.random() * 2]); len += out + 0.12;
      segs.push([len, inn, 0.6, 26 + Math.random() * 2]); len += inn + 0.16;
    }
    const n = Math.floor(sr * len), buf = ac.createBuffer(1, n, sr), d = buf.getChannelData(0);
    let phase = 0, rate = 25, lp1 = 0, lp2 = 0, peak = 0, si = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      while (si < segs.length - 1 && t >= segs[si + 1][0]) si++;
      const [s0, sl, amp, base] = segs[si], u = (t - s0) / sl;
      const env = u >= 0 && u <= 1 ? amp * Math.pow(Math.sin(Math.PI * u), 0.7) : 0;
      phase += rate / sr;
      if (phase >= 1) { phase -= 1; rate = base * (0.93 + Math.random() * 0.14); }
      const beat = 0.35 + 0.65 * Math.pow(Math.sin(Math.PI * phase), 2);
      const w = Math.random() * 2 - 1;
      lp1 += 0.1 * (w - lp1); lp2 += 0.1 * (lp1 - lp2);
      d[i] = (lp2 * 4 * beat + (w - lp1) * 0.05) * env;
      peak = Math.max(peak, Math.abs(d[i]));
    }
    for (let i = 0; i < n; i++) d[i] *= 0.8 / (peak || 1);
    return buf;
  }
  function purr(c) {
    if (!ac) return;
    const [x, y] = pos(c), h = hearing(me.x, me.y, x, y), v = Math.min(1, h.vol * 1.3);
    if (v < 0.02) return;
    const buf = recorded instanceof AudioBuffer ? recorded : (purrBuf = purrBuf || makePurr());
    const src = ac.createBufferSource(), gn = ac.createGain(), lo = ac.createBiquadFilter(), hi = ac.createBiquadFilter(), pn = ac.createStereoPanner();
    src.buffer = buf; src.loop = true;
    src.playbackRate.value = 0.92 + (c.name.charCodeAt(0) % 5) * 0.04; // each cat a touch different
    lo.type = 'lowpass'; lo.frequency.value = h.muffled ? 300 : 6000;
    hi.type = 'highpass'; hi.frequency.value = 70; // no sub-bass thump
    pn.pan.value = Math.max(-0.8, Math.min(0.8, (x - me.x) / 400));
    const t = ac.currentTime;
    gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(0.5 * v, t + 0.6);
    gn.gain.setValueAtTime(0.5 * v, t + 5); gn.gain.linearRampToValueAtTime(0, t + 6);
    src.connect(hi).connect(lo).connect(gn).connect(pn).connect(ac.destination);
    src.start(t, Math.random() * buf.duration); src.stop(t + 6.1);
  }
  function rattle() { // dry food pouring into a bowl: a quick patter of little clicks
    if (!ac) return;
    const t0 = ac.currentTime;
    for (let i = 0; i < 40; i++) {
      const t = t0 + i * 0.018 + Math.random() * 0.02, n = ac.createBufferSource();
      const nb = ac.createBuffer(1, Math.floor(ac.sampleRate * 0.012), ac.sampleRate), d = nb.getChannelData(0);
      for (let j = 0; j < d.length; j++) d[j] = (Math.random() * 2 - 1) * Math.pow(1 - j / d.length, 4);
      const bp = ac.createBiquadFilter(), gn = ac.createGain();
      bp.type = 'bandpass'; bp.frequency.value = 2500 + Math.random() * 2500; bp.Q.value = 6;
      gn.gain.value = 0.25 * (1 - i / 50);
      n.buffer = nb; n.connect(bp).connect(gn).connect(ac.destination); n.start(t);
    }
  }
  function meow(c) {
    if (!ac) return;
    const [x, y] = pos(c), h = hearing(me.x, me.y, x, y), v = Math.min(1, h.vol);
    if (v < 0.03) return;
    const t = ac.currentTime + 0.05, o = ac.createOscillator(), gn = ac.createGain(), f = ac.createBiquadFilter();
    const base = 520 + Math.random() * 200;
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(base, t); o.frequency.linearRampToValueAtTime(base * 1.45, t + 0.18); o.frequency.linearRampToValueAtTime(base * 0.8, t + 0.5);
    f.type = 'bandpass'; f.Q.value = 4;
    f.frequency.setValueAtTime(900, t); f.frequency.linearRampToValueAtTime(2000, t + 0.2); f.frequency.linearRampToValueAtTime(800, t + 0.5);
    gn.gain.setValueAtTime(0, t); gn.gain.linearRampToValueAtTime(0.22 * v, t + 0.06); gn.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
    o.connect(f).connect(gn).connect(ac.destination); o.start(t); o.stop(t + 0.6);
  }

  // ---------- drawing ----------
  // a cat on a sofa or the piano sits up on top of it
  function heightAt(x, y) {
    for (const f of world.lobby.furniture) {
      if (f.shape !== 'rect' || x < f.x || x > f.x + f.w || y < f.y || y > f.y + f.h) continue;
      if (f.kind === 'piano') return 42;
      if (f.kind === 'sofa' || f.kind === 'armchair') return 20;
      if (f.kind === 'bench' || f.kind === 'coffeetable') return 18;
    }
    return 2;
  }

  function drawBowl(now) {
    if (!bowl || !inView(bowl.x - 40, bowl.y - 40, bowl.x + 40, bowl.y + 40)) return;
    const p = P(bowl.x, bowl.y, 4), k = p.k;
    g.fillStyle = 'rgba(0,0,0,0.18)'; g.beginPath(); g.ellipse(p.x + 3, p.y + 4, 17 * k, 12 * k, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#d9534f'; disc(p.x, p.y, 15 * k); g.fill();
    g.fillStyle = '#b33f3b'; disc(p.x, p.y, 11 * k); g.fill();
    if (bowl.food > 0) { // kibble
      g.fillStyle = '#9a6234';
      for (let i = 0; i < 6 + bowl.food * 4; i++) { const a = i * 2.4, r = (i % 5) * 2 * k; disc(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, 2.2 * k); g.fill(); }
    }
    const hungry = [...cats.values()].some(c => c.hungry);
    if (bowl.food === 0 && Math.hypot(me.x - bowl.x, me.y - bowl.y) < 220) { // "fill me" ring
      const pulse = (Math.sin(now / 250) + 1) / 2;
      g.strokeStyle = `rgba(255,255,255,${(hungry ? 0.45 : 0.2) + pulse * 0.35})`; g.lineWidth = 1.5;
      disc(p.x, p.y, (20 + pulse * 3) * k); g.stroke();
    }
  }

  function draw(now) {
    drawBowl(now);
    for (const c of cats.values()) {
      const [x, y] = pos(c);
      if (!inView(x - 40, y - 40, x + 40, y + 40)) continue;
      const walking = moving(c);
      if (walking) c.ang = Math.atan2(c.ty - c.y, c.tx - c.x);
      else if (c.mode === 'eat' && bowl) c.ang = Math.atan2(bowl.y - y, bowl.x - x);
      const z = heightAt(x, y), p = P(x, y, z), k = p.k, col = COATS[c.coat] || COATS.tabby;
      // shadow
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.beginPath(); g.ellipse(p.x + 4, p.y + 6, 15 * k * SIZE, 10 * k * SIZE, 0, 0, Math.PI * 2); g.fill();
      g.save(); g.translate(p.x, p.y); g.scale(k * SIZE, k * SIZE); g.rotate(c.ang);
      if (c.mode === 'sleep') drawSleeping(col, now, c);
      else drawCat(col, now, c, walking);
      g.restore();
      // name tag when you're close
      if (Math.hypot(me.x - x, me.y - y) < 170) {
        g.font = `600 11px ${theme.font}`; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillStyle = theme.name; g.globalAlpha = 0.85;
        g.fillText(`${c.name}${c.mode === 'sleep' ? ' 💤' : c.mode === 'eat' ? ' 😋' : ''}`, p.x, p.y - 34 * k); g.globalAlpha = 1;
      }
      if (c.hungry && c.mode !== 'eat' && c.mode !== 'sleep') { // a little thought bubble: food please
        const bob = Math.sin(now / 300 + c.id.charCodeAt(1)) * 2, bx = p.x + 18 * k, by = p.y - 30 * k + bob;
        g.fillStyle = 'rgba(255,255,255,0.92)'; disc(bx, by, 11 * k); g.fill();
        disc(bx - 9 * k, by + 10 * k, 3 * k); g.fill();
        g.font = `${Math.round(13 * k)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('🥣', bx, by + 1);
      }
      if (c.mode === 'purr' && Math.random() < 0.05) hearts.push({ c, t: now, dx: (Math.random() - 0.5) * 20 });
    }
    for (let i = hearts.length - 1; i >= 0; i--) { // little hearts floating up while they purr
      const h = hearts[i], a = (now - h.t) / 1000;
      if (a > 1.6) { hearts.splice(i, 1); continue; }
      const [x, y] = pos(h.c), p = P(x + h.dx + Math.sin(a * 5) * 5, y - a * 40, 40 + a * 20);
      g.globalAlpha = Math.min(1, (1.6 - a) * 1.5); g.font = `${Math.round(16 * p.k)}px sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('❤️', p.x, p.y);
    }
    g.globalAlpha = 1;
  }

  function stripes(col, x0, x1, w) {
    g.strokeStyle = col.stripe; g.lineWidth = 2.2; g.lineCap = 'round';
    for (let x = x0; x <= x1; x += 6) { g.beginPath(); g.moveTo(x, -w); g.lineTo(x - 2, w); g.stroke(); }
  }
  function head(col, hx, tilt = 0) {
    g.save(); g.translate(hx, 0); g.rotate(tilt);
    g.fillStyle = col.body;
    for (const s of [-1, 1]) { // ears
      g.beginPath(); g.moveTo(1, s * 3); g.lineTo(-2, s * 10); g.lineTo(6, s * 7); g.closePath(); g.fill();
      g.fillStyle = col.ear; g.beginPath(); g.moveTo(1.5, s * 4.5); g.lineTo(0, s * 8.5); g.lineTo(4.5, s * 7); g.closePath(); g.fill();
      g.fillStyle = col.body;
    }
    g.beginPath(); g.ellipse(2, 0, 7.5, 8, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#e8a0a0'; g.beginPath(); g.arc(9, 0, 1.4, 0, Math.PI * 2); g.fill(); // nose
    g.restore();
  }
  function tail(col, x, sway, curl = 1) {
    g.strokeStyle = col.body; g.lineWidth = 4.5; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, 0); g.quadraticCurveTo(x - 12, sway * 10 * curl, x - 18, sway * 16 * curl); g.stroke();
  }
  function drawCat(col, now, c, walking) {
    const t = now / 1000, sway = Math.sin(t * (walking ? 6 : 1.6) + c.id.charCodeAt(1));
    if (walking) {
      const step = Math.sin(t * 12) * 3; // paws
      g.fillStyle = col.stripe;
      for (const [px, py] of [[8, 6], [8, -6], [-9, 6], [-9, -6]]) { g.beginPath(); g.arc(px + (py > 0 ? step : -step) * (px > 0 ? 1 : -1), py, 2.6, 0, Math.PI * 2); g.fill(); }
      tail(col, -13, sway);
      g.fillStyle = col.body; g.beginPath(); g.ellipse(0, 0, 15, 8.5, 0, 0, Math.PI * 2); g.fill();
      if (col !== COATS.black && col !== COATS.white) stripes(col, -8, 8, 6);
      head(col, 14, sway * 0.15);
    } else { // sitting up (washing, or purring away)
      tail(col, -9, Math.sin(t * 1.2) * 0.6 + 0.8, 1.3);
      g.fillStyle = col.body; g.beginPath(); g.ellipse(-1, 0, 10.5, 10, 0, 0, Math.PI * 2); g.fill();
      if (col !== COATS.black && col !== COATS.white) stripes(col, -6, 2, 7);
      const lick = c.mode === 'groom' ? Math.sin(t * 7) * 0.35 : c.mode === 'purr' ? Math.sin(t * 2) * 0.1 : 0;
      head(col, c.mode === 'eat' ? 11 + Math.sin(t * 9) * 1.5 : 8, lick);
      if (c.mode === 'groom') { g.fillStyle = col.body; g.beginPath(); g.arc(11, 6 + Math.sin(t * 7) * 2, 3, 0, Math.PI * 2); g.fill(); } // a paw up
    }
  }
  function drawSleeping(col, now, c) {
    const b = 1 + 0.04 * Math.sin(now / 700 + c.id.charCodeAt(1)); // breathing
    g.scale(b, b);
    g.strokeStyle = col.body; g.lineWidth = 5; g.lineCap = 'round'; // tail wrapped round
    g.beginPath(); g.arc(0, 0, 12, 0.3, 2.6); g.stroke();
    g.fillStyle = col.body; g.beginPath(); g.arc(0, 0, 12, 0, Math.PI * 2); g.fill();
    if (col !== COATS.black && col !== COATS.white) {
      g.strokeStyle = col.stripe; g.lineWidth = 2;
      for (let a = -2.4; a < 0.4; a += 0.55) { g.beginPath(); g.arc(0, 0, 8, a, a + 0.25); g.stroke(); }
    }
    head(col, 7, 1.1);
    const zz = (now / 1000 + c.id.charCodeAt(1)) % 2.4; // z z z
    g.rotate(-c.ang); g.fillStyle = 'rgba(255,255,255,0.75)'; g.font = '600 9px sans-serif';
    g.globalAlpha = Math.min(1, 2.4 - zz); g.fillText('z', 8 + zz * 4, -12 - zz * 8); g.globalAlpha = 1;
  }

  return { init, onMessage, onBowl, pointerDown, update, draw, catAt, get bowl() { return bowl; } };
})();
