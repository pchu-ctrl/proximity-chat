// Visual styles. Each one only swaps colours, fonts and a few drawing switches, so the rooms,
// furniture and people stay the same and you can flip between looks live (🎨 button or T).
//
// The server picks furniture colours from fixed palettes; each style maps those to its own.
const FABRIC_KEYS = ['#369693', '#de846a', '#a27c9b', '#415a5f', '#f1b57a', '#8eb39b'];
const WOOD_KEYS = ['#b98b5e', '#a0764f', '#c49a6c', '#8c6845'];
const FLOOR_KEYS = ['#e6efe8', '#f3e7d9', '#ebe5f1', '#e3edf0', '#f5edd6', '#f0e1dc', '#e9ecdf'];
const SYS_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const THEMES = {
  // Warm, soft and grown-up: paper tones, soft shadows, no outlines.
  cozy: {
    title: 'Cozy',
    ui: { bg: '#f6f3ee', ink: '#2b3437', muted: '#7a8588', panel: '#ffffffee', btn: '#eeeeee', accent: '#de846a', font: SYS_FONT },
    font: SYS_FONT, nameWeight: '500', nameSize: 12,
    outside: '#e2ddd3', floor: '#f6f3ee', grid: '#00000009', checker: null,
    floors: FLOOR_KEYS, fabrics: FABRIC_KEYS, woods: WOOD_KEYS,
    wallSide: '#2f4246', wallTop: '#4d6a70', doorSide: '#8c6845', doorTop: '#c49a6c',
    chair: '#d6c6b0', leaf: '#5f9e6e', leafDark: '#4c8a5b', pot: '#c47a55', shelf: '#7a5a3d', bar: '#6b4f38',
    lampShade: '#f7e6c4', lampPole: '#5b4b3f', lampLight: 'rgba(255,205,130,0.20)',
    shadow: 'rgba(70,45,20,0.13)', outline: null, outlineW: 0, glow: 0, sideShade: 0.74,
    roomLabel: '#2b3437aa', name: '#2b3437', bubbleRing: null, dust: 'rgba(120,100,80,',
    books: ['#369693', '#de846a', '#a27c9b', '#f1b57a', '#8eb39b', '#415a5f'],
  },

  // Night-club: dark floor, glowing neon edges and signs.
  neon: {
    title: 'Neon Night',
    ui: { bg: '#0b0d1f', ink: '#e9ecff', muted: '#8d93c4', panel: 'rgba(18,20,46,0.9)', btn: '#262a5a', accent: '#ff4fa3', font: SYS_FONT },
    font: SYS_FONT, nameWeight: '600', nameSize: 12,
    outside: '#05060f', floor: '#0f1229', grid: 'rgba(255,79,163,0.07)', checker: null,
    floors: ['#141838', '#191233', '#0f1c2e', '#1a1430', '#121a33', '#1b1226', '#101f26'],
    fabrics: ['#00e5d4', '#ff4fa3', '#b46cff', '#4f7dff', '#ffb347', '#5dff9e'],
    woods: ['#3d4494', '#4a3a8c', '#36508a', '#47367a'],
    wallSide: '#121530', wallTop: '#1d2250', wallEdge: '#00e5ff', doorSide: '#5a1840', doorTop: '#ff4fa3',
    chair: '#3a4190', leaf: '#38ffa0', leafDark: '#14c97a', pot: '#7a35ff', shelf: '#232857', bar: '#1c1f45',
    lampShade: '#fff3b0', lampPole: '#8d93c4', lampLight: 'rgba(255,230,140,0.16)',
    shadow: null, outline: 'self', outlineW: 1.6, glow: 12, sideShade: 0.5,
    roomLabel: '#00e5ffd0', labelGlow: true, name: '#e9ecff', bubbleRing: 'glow', dust: 'rgba(0,229,255,',
    books: ['#00e5d4', '#ff4fa3', '#b46cff', '#ffb347', '#5dff9e', '#4f7dff'],
  },

  // Playful and chunky: bright pastels, thick ink outlines, rounded type.
  toy: {
    title: 'Toybox',
    ui: { bg: '#fff4e6', ink: '#3a2e39', muted: '#8a7a86', panel: '#fffdf8f2', btn: '#ffe3c2', accent: '#ff6b6b',
      font: 'ui-rounded, "SF Pro Rounded", "Nunito", "Varela Round", system-ui, sans-serif' },
    font: 'ui-rounded, "SF Pro Rounded", "Nunito", "Varela Round", system-ui, sans-serif', nameWeight: '800', nameSize: 13,
    outside: '#ffcf99', floor: '#fff1dc', grid: null, checker: '#fbe6c8',
    floors: ['#d9f2e6', '#ffe0cc', '#e8dcff', '#d6ecff', '#fff0b3', '#ffd6dc', '#e6f5c9'],
    fabrics: ['#2ec4b6', '#ff6b6b', '#9b5de5', '#3a86ff', '#ffbe0b', '#06d6a0'],
    woods: ['#f4a261', '#e07a5f', '#f6bd60', '#d68c45'],
    wallSide: '#c8553d', wallTop: '#f28f6b', doorSide: '#6c3fb0', doorTop: '#9b5de5',
    chair: '#ffd166', leaf: '#06d6a0', leafDark: '#04a77d', pot: '#ff6b6b', shelf: '#b5651d', bar: '#9b5de5',
    lampShade: '#fff3a3', lampPole: '#3a2e39', lampLight: 'rgba(255,230,120,0.22)',
    shadow: 'rgba(58,46,57,0.2)', outline: '#3a2e39', outlineW: 2.5, glow: 0, sideShade: 0.78,
    roomLabel: '#3a2e39cc', name: '#3a2e39', bubbleRing: '#3a2e39', dust: 'rgba(255,190,11,',
    books: ['#ff6b6b', '#ffbe0b', '#3a86ff', '#06d6a0', '#9b5de5', '#2ec4b6'],
  },

  // Dim and moody: dark wood and charcoal, warm lamplight, everything else in shadow.
  moody: {
    title: 'Moody',
    dark: 0.55, // see drawDarkness() in render.js
    ui: { bg: '#17120f', ink: '#efe6da', muted: '#a39482', panel: 'rgba(32,25,20,0.92)', btn: '#3b3028', accent: '#e0a458', font: SYS_FONT },
    font: SYS_FONT, nameWeight: '600', nameSize: 12,
    outside: '#0c0a08', floor: '#2b231e', grid: null, checker: null,
    floors: ['#2c2520', '#2f2521', '#282328', '#232729', '#2e2821', '#2d2323', '#272922'],
    fabrics: ['#3f6e6a', '#8e4d3d', '#62495f', '#33454a', '#a0743f', '#55705e'],
    woods: ['#6e4c31', '#5c3f29', '#7a5533', '#4e3623'],
    wallSide: '#120e0b', wallTop: '#2e2620', doorSide: '#3a2a1d', doorTop: '#6e4c31',
    chair: '#4c3c30', leaf: '#43704e', leafDark: '#30583b', pot: '#6e402b', shelf: '#3a2a1d', bar: '#3a2a1d',
    lampShade: '#ffd79a', lampPole: '#8a7a6a', lampLight: 'rgba(255,186,105,0.32)',
    shadow: 'rgba(0,0,0,0.4)', outline: null, outlineW: 0, glow: 0, sideShade: 0.62,
    roomLabel: '#efe6da88', name: '#efe6da', bubbleRing: null, dust: 'rgba(255,210,150,',
    books: ['#8e4d3d', '#a0743f', '#3f6e6a', '#62495f', '#55705e', '#7a5533'],
  },

  // Retro 8-bit: rendered at low resolution and scaled up with hard pixels.
  pixel: {
    title: 'Pixel',
    pixel: 2,
    ui: { bg: '#1d2b53', ink: '#fff1e8', muted: '#c2c3c7', panel: 'rgba(29,43,83,0.95)', btn: '#7e2553', accent: '#ff004d',
      font: '"Courier New", ui-monospace, monospace' },
    font: '"Courier New", ui-monospace, monospace', nameWeight: '700', nameSize: 16,
    outside: '#000000', floor: '#5f574f', grid: null, checker: '#564f48',
    floors: ['#3b5d38', '#7a4a2c', '#5a4f73', '#2b3e66', '#6b2d4a', '#4a4540', '#285e73'],
    fabrics: ['#29adff', '#ff004d', '#ff77a8', '#83769c', '#ffa300', '#00e436'],
    woods: ['#ab5236', '#8a4128', '#c06a3e', '#7e2553'],
    wallSide: '#1d2b53', wallTop: '#c2c3c7', doorSide: '#7e2553', doorTop: '#ffa300',
    chair: '#ffccaa', leaf: '#00e436', leafDark: '#008751', pot: '#ab5236', shelf: '#5f2f1e', bar: '#7e2553',
    lampShade: '#ffec27', lampPole: '#000000', lampLight: 'rgba(255,236,39,0.14)',
    shadow: 'rgba(0,0,0,0.35)', outline: '#000000', outlineW: 1.5, glow: 0, sideShade: 0.6,
    roomLabel: '#fff1e8', name: '#fff1e8', bubbleRing: '#000000', dust: 'rgba(255,241,232,',
    books: ['#ff004d', '#ffa300', '#ffec27', '#00e436', '#29adff', '#ff77a8'],
  },

  // Architect's drawing: blue paper, white line work, almost no fill.
  blueprint: {
    title: 'Blueprint',
    ui: { bg: '#0d3b78', ink: '#eaf3ff', muted: '#9fc0ea', panel: 'rgba(10,45,95,0.92)', btn: '#1d5aa8', accent: '#ffcf5c',
      font: 'ui-monospace, "SF Mono", Menlo, monospace' },
    font: 'ui-monospace, "SF Mono", Menlo, monospace', nameWeight: '500', nameSize: 12,
    outside: '#082a57', floor: '#0d3b78', grid: 'rgba(234,243,255,0.10)', checker: null, fineGrid: true,
    floors: ['#0f4285', '#0e3f80', '#104489', '#0f4182', '#0e4084', '#10458a', '#0f4387'],
    fabrics: ['#15519c', '#15519c', '#15519c', '#15519c', '#15519c', '#15519c'],
    woods: ['#134a90', '#134a90', '#134a90', '#134a90'],
    wallSide: '#0a3166', wallTop: '#1b5bab', doorSide: '#0a3166', doorTop: '#ffcf5c',
    chair: '#134a90', leaf: '#15519c', leafDark: '#134a90', pot: '#134a90', shelf: '#134a90', bar: '#134a90',
    lampShade: '#ffcf5c', lampPole: '#eaf3ff', lampLight: null,
    shadow: null, outline: '#eaf3ff', outlineW: 1.2, glow: 0, sideShade: 0.82,
    roomLabel: '#eaf3ffcc', name: '#eaf3ff', bubbleRing: '#eaf3ff', dust: 'rgba(234,243,255,',
    books: ['#eaf3ff', '#9fc0ea', '#eaf3ff', '#9fc0ea', '#eaf3ff', '#ffcf5c'],
  },
};
const THEME_ORDER = ['toy', 'cozy', 'neon', 'moody', 'pixel', 'blueprint'];

// colour helpers (results cached: these run for every piece of furniture every frame)
const _shadeCache = new Map();
function shade(hex, f) {
  const key = hex + f;
  let v = _shadeCache.get(key);
  if (!v) {
    const n = parseInt(hex.slice(1, 7), 16);
    const c = x => Math.max(0, Math.min(255, Math.round(x * f)));
    v = `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
    _shadeCache.set(key, v);
  }
  return v;
}
function lighten(hex, f) {
  const n = parseInt(hex.slice(1, 7), 16);
  const c = x => Math.round(x + (255 - x) * f);
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
}
function mapColor(c, keys, vals) { const i = keys.indexOf(c); return i < 0 ? c : vals[i % vals.length]; }
