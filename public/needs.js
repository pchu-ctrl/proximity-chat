// Looking after each other. Every so often you get thirsty (💧) or peckish (🍕), and a little bubble
// over your head shows it to everyone. You can't sort yourself out: someone has to grab a drink or a
// snack from the kitchen island and hand it to you (tap you while they're next to you). Nothing bad
// happens if nobody does; it's just something to talk about. On your own in the room, you can help
// yourself.
const Needs = (() => {
  const MIN = 60e3, GIVE_RANGE = 140, HOLD_FOR = 3 * MIN;
  const EMOJI = new Set(['🍺', '🍷', '🍸', '🥃', '🍕', '🍪', '🥨']);
  const rnd = (a, b) => a + Math.random() * (b - a);
  let holding = null, heldAt = 0, thirstAt = 0, hungerAt = 0, told = {};

  function init() {
    holding = null; told = {};
    const now = Date.now();
    thirstAt = now + rnd(8, 14) * MIN; hungerAt = now + rnd(14, 22) * MIN;
  }
  const thirsty = () => Date.now() > thirstAt, hungry = () => Date.now() > hungerAt;
  const othersHere = () => [...peers.values()].some(p => p.hasPos && !p.away);

  // what other people need to know: sent along with your position
  function state() { return { need: (thirsty() ? '💧' : '') + (hungry() ? '🍕' : ''), hold: holding ? holding.emoji : '' }; }

  function pick(item) {
    if (!othersHere()) return consume(item, null); // nobody to hand it to: have it yourself
    holding = item; heldAt = Date.now(); sendPos(true);
    toast(`${item.emoji} Got a ${item.name}. ${TOUCH ? 'Tap' : 'Click'} someone next to you to hand it over`);
  }

  // you tapped someone next to you: if you're carrying something, it's theirs
  function give(p) {
    if (!holding) return false;
    signal(p.info.id, { give: { type: holding.type, name: holding.name, emoji: holding.emoji } });
    p.reactions.push({ e: holding.emoji, t: performance.now() });
    toast(`${holding.emoji} You gave ${p.info.name} a ${holding.name}`);
    holding = null; sendPos(true);
    return true;
  }
  function nearestTo(maxD) {
    let best = null, bd = maxD;
    for (const p of peers.values()) {
      const d = Math.hypot(p.x - me.x, p.y - me.y);
      if (p.hasPos && d < bd) { best = p; bd = d; }
    }
    return best;
  }

  function received(p, item) {
    if (!item || !p.hasPos || Math.hypot(me.x - p.x, me.y - p.y) > GIVE_RANGE + 150) return;
    if (!['drink', 'snack'].includes(item.type) || !EMOJI.has(item.emoji)) return;
    consume({ type: item.type, name: String(item.name || '').slice(0, 20), emoji: item.emoji }, p.info.name);
  }

  function consume(item, from) {
    if (item.type === 'drink') { thirstAt = Date.now() + rnd(8, 14) * MIN; told.thirst = false; Drinks.drink(item, from); }
    else { hungerAt = Date.now() + rnd(14, 22) * MIN; told.hunger = false; Drinks.eat(item, from); }
    sendPos(true);
  }

  function update() {
    if (!me.id) return;
    if (holding && Date.now() - heldAt > HOLD_FOR) {
      toast(`${holding.emoji} You put the ${holding.name} back`);
      holding = null; sendPos(true);
    }
    const ask = othersHere();
    if (thirsty() && !told.thirst) {
      told.thirst = true; sendPos(true);
      toast(ask ? "💧 You're getting thirsty. Ask someone to bring you a drink from the kitchen island" : "💧 You're getting thirsty. Grab a drink from the kitchen island");
    }
    if (hungry() && !told.hunger) {
      told.hunger = true; sendPos(true);
      toast(ask ? "🍕 You're getting peckish. Ask someone to bring you a snack" : "🍕 You're getting peckish. There are snacks on the kitchen island");
    }
  }

  // over someone's bubble: what they're carrying (by their side) and what they'd like (thought bubble)
  function drawBadges(x, y, r, need, hold) {
    if (!need && !hold) return;
    const p = P(x, y, PERSON_Z), k = p.k, R = r * k;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    if (hold) {
      g.font = `${Math.round(20 * k)}px sans-serif`;
      g.fillText(hold, p.x + R * 0.85, p.y + R * 0.6);
    }
    if (need) {
      const bob = Math.sin(performance.now() / 400 + x) * 2 * k;
      const bx = p.x - R * 0.85, by = p.y - R * 0.95 + bob, w = (need.length > 2 ? 30 : 13) * k;
      g.fillStyle = 'rgba(255,255,255,0.94)'; g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = 1;
      rr(bx - w, by - 12 * k, w * 2, 24 * k, 12 * k); g.fill(); g.stroke();
      disc(bx + w * 0.6, by + 15 * k, 3 * k); g.fill();
      g.font = `${Math.round(14 * k)}px sans-serif`; g.fillStyle = '#000';
      g.fillText(need, bx, by + 1);
    }
  }

  // for testing: make yourself thirsty/hungry right now
  function debug(t = true, h = true) { if (t) thirstAt = 0; if (h) hungerAt = 0; }

  return { init, state, pick, give, nearestTo, received, update, drawBadges, debug, get holding() { return holding; } };
})();
