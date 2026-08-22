/* GHOST PISTON — engine library. Every engine is a parameter set over the same physical model. */
const ENGINE_BASE = {
  family: 'piston', cyl: 8, stroke: 4, idle: 800, redline: 6500,
  banks: null, angles: null,
  rough: 0.05, cylVar: 0.12, misfire: 0,
  pulse: { attack: 1.2, decay: 14, body: 110, noise: 0.5, noiseDecay: 6, puff: 1.0, tone: 0.8 },
  pipe: { len: 9.5, fb: 0.55, damp: 0.5, detune: 0.07 },
  eq: [{ f: 120, q: 1.2, g: 4 }, { f: 400, q: 1.5, g: 2 }, { f: 2400, q: 1, g: -3 }],
  tone: { level: 0.35, harm: [1, 0.6, 0.35, 0.25, 0.18, 0.12, 0.08, 0.05], vib: 0.1 },
  sub: { amount: 0.8, cutoff: 100, harm: [0.5, 0.9, 1.0, 0.5] },
  intake: { amount: 0.3, f: 600, q: 1.2 },
  whine: { type: 'none', amount: 0, fmin: 500, fmax: 4000, ratio: 10, lagUp: 0.7, lagDown: 1.2, bov: 0.5 },
  pops: 0.5, clatter: 0, hiss: 0, seatHz: 45, seat: 0.8,
  bright: 6500, drive: 1.6, gain: 1.0,
  gears: [185, 108, 72, 53, 40, 31], shiftUp: 0.9, shiftTime: 0.3
};

function deepClone(o) { return JSON.parse(JSON.stringify(o)); }
function deepMerge(base, over) {
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  for (const k in over) {
    const v = over[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) out[k] = deepMerge(base[k], v);
    else out[k] = Array.isArray(v) ? v.slice() : v;
  }
  return out;
}
/* Loudness calibration: measured so every engine's full-load pull lands at the same RMS (test/render.js --cal). */
const CAL = {
  'iron-v8': 0.545,
  'flat-v8': 0.531,
  'v10': 0.503,
  'v12': 0.503,
  'boxer-turbo': 0.568,
  'aircooled': 0.496,
  'straight-six': 0.554,
  'rally-four': 0.582,
  'screamer-four': 0.511,
  'rotary': 0.514,
  'diesel': 0.552,
  'vtwin': 0.62,
  'blown-v8': 0.574,
  'radial': 0.599,
  'electron': 0.735,
  'turbine': 0.676,
  'warp': 0.604,
  'two-stroke': 0.575,
  'steam': 0.685,
  'hyper-v6': 0.509
};
function mk(id, name, tag, color, layout, over) {
  const p = deepMerge(ENGINE_BASE, over);
  p.gain = +((p.gain || 1) * (CAL[id] || 1)).toFixed(3);
  p.id = id; p.name = name; p.tag = tag; p.color = color; p.layout = layout; p.builtin = true;
  return p;
}

const CROSSPLANE = [0, 1, 1, 0, 1, 0, 0, 1];
const ALT6 = [0, 1, 0, 1, 0, 1], ALT8 = [0, 1, 0, 1, 0, 1, 0, 1], ALT10 = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1], ALT12 = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1];

const ENGINES = [
  mk('iron-v8', 'Iron Thunder', 'Big-block cross-plane V8. Lopey idle, chest-punch burble.', '#ff6a00', 'V8 · 7.0L', {
    cyl: 8, idle: 700, redline: 5800, banks: CROSSPLANE, rough: 0.07, cylVar: 0.15, misfire: 0.25,
    pulse: { attack: 1.4, decay: 18, body: 95, noise: 0.45, noiseDecay: 7, puff: 1.2, tone: 0.9 },
    pipe: { len: 11, fb: 0.6, damp: 0.55, detune: 0.08 },
    eq: [{ f: 90, q: 1, g: 5 }, { f: 350, q: 1.2, g: 2 }, { f: 2800, q: 1, g: -4 }],
    tone: { level: 0.3, harm: [1, 0.7, 0.4, 0.3, 0.2, 0.12, 0.08, 0.05], vib: 0.3 },
    sub: { amount: 1.0, cutoff: 95, harm: [0.4, 0.9, 1.0, 0.4] },
    intake: { amount: 0.35, f: 500, q: 1.2 }, pops: 0.7, bright: 5200, drive: 1.8,
    gears: [170, 100, 68, 50, 38], shiftUp: 0.88, shiftTime: 0.35
  }),
  mk('flat-v8', 'Scalpel', 'Flat-plane V8. Even, shrieking, Italian-exotic top end.', '#ff2d55', 'V8 · flat-plane', {
    cyl: 8, idle: 950, redline: 9000, banks: ALT8, rough: 0.02, cylVar: 0.05,
    pulse: { attack: 0.8, decay: 9, body: 180, noise: 0.4, noiseDecay: 4, puff: 0.7, tone: 1 },
    pipe: { len: 6.5, fb: 0.5, damp: 0.35, detune: 0.06 },
    eq: [{ f: 140, q: 1, g: 2 }, { f: 900, q: 1.5, g: 3 }, { f: 3500, q: 1, g: 1 }],
    tone: { level: 0.55, harm: [1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1, 0.08], vib: 0.05 },
    sub: { amount: 0.7, cutoff: 110 }, intake: { amount: 0.4, f: 900, q: 1.5 }, pops: 0.45, bright: 8000, drive: 1.4,
    gears: [200, 130, 95, 72, 56, 45, 37], shiftUp: 0.93, shiftTime: 0.12
  }),
  mk('v10', 'Banshee', 'Screaming V10. Formula-car wail all the way to the limiter.', '#ffd60a', 'V10 · 3.0L', {
    cyl: 10, idle: 1100, redline: 10500, banks: ALT10, rough: 0.015, cylVar: 0.04,
    pulse: { attack: 0.6, decay: 7, body: 220, noise: 0.35, noiseDecay: 3, puff: 0.6, tone: 1 },
    pipe: { len: 5, fb: 0.45, damp: 0.3, detune: 0.05 },
    eq: [{ f: 180, q: 1, g: 1 }, { f: 1200, q: 1.5, g: 4 }, { f: 4500, q: 1, g: 2 }],
    tone: { level: 0.65, harm: [1, 0.9, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25, 0.18, 0.12, 0.08, 0.06], vib: 0.04 },
    sub: { amount: 0.6, cutoff: 120, orders: [1.25, 2.5, 5, 10] }, intake: { amount: 0.45, f: 1200, q: 1.8 }, pops: 0.35, bright: 9500, drive: 1.3,
    gears: [215, 150, 112, 88, 70, 58, 48], shiftUp: 0.95, shiftTime: 0.08
  }),
  mk('v12', 'Velvet', 'Grand-touring V12. Silk at idle, a rising choir under load.', '#c77dff', 'V12 · 6.5L', {
    cyl: 12, idle: 800, redline: 8500, banks: ALT12, rough: 0.012, cylVar: 0.04,
    pulse: { attack: 0.9, decay: 10, body: 160, noise: 0.3, noiseDecay: 4, puff: 0.7, tone: 1 },
    pipe: { len: 7, fb: 0.55, damp: 0.4, detune: 0.06 },
    eq: [{ f: 120, q: 1, g: 2 }, { f: 700, q: 1.2, g: 2 }, { f: 3000, q: 1, g: 0 }],
    tone: { level: 0.6, harm: [1, 0.85, 0.65, 0.5, 0.38, 0.28, 0.2, 0.14, 0.1, 0.07], vib: 0.03 },
    sub: { amount: 0.75, cutoff: 105, orders: [1.5, 3, 6, 12] }, intake: { amount: 0.3, f: 800, q: 1.2 }, pops: 0.25, bright: 8500, drive: 1.35,
    gears: [190, 120, 88, 66, 52, 42, 35, 30], shiftUp: 0.9, shiftTime: 0.2
  }),
  mk('boxer-turbo', 'Boxer Turbo', 'Turbo flat-six. Spool, whistle, and a blow-off on every lift.', '#00d4ff', 'Flat-6 · turbo', {
    cyl: 6, idle: 750, redline: 7200, banks: ALT6, rough: 0.04, cylVar: 0.08,
    pulse: { attack: 1.0, decay: 12, body: 140, noise: 0.5, noiseDecay: 5, puff: 0.9, tone: 0.9 },
    pipe: { len: 8, fb: 0.5, damp: 0.45, detune: 0.07 },
    eq: [{ f: 110, q: 1, g: 3 }, { f: 600, q: 1.2, g: 2 }, { f: 2500, q: 1, g: -1 }],
    tone: { level: 0.4, harm: [1, 0.7, 0.5, 0.35, 0.25, 0.16, 0.1, 0.07], vib: 0.1 },
    sub: { amount: 0.8, cutoff: 100, orders: [1.5, 3, 6, 12] }, intake: { amount: 0.35, f: 700, q: 1.2 },
    whine: { type: 'turbo', amount: 0.5, fmin: 600, fmax: 5200, lagUp: 0.55, lagDown: 0.9, bov: 0.8 },
    pops: 0.55, bright: 7000, drive: 1.5, gears: [180, 112, 80, 62, 49, 40, 34], shiftUp: 0.9, shiftTime: 0.15
  }),
  mk('aircooled', 'Aircooled Six', 'Air-cooled flat-six. Metallic, rattly, alive at the top.', '#8ecae6', 'Flat-6 · NA', {
    cyl: 6, idle: 900, redline: 7800, banks: ALT6, rough: 0.035, cylVar: 0.1,
    pulse: { attack: 0.7, decay: 9, body: 200, noise: 0.55, noiseDecay: 4, puff: 0.7, tone: 1 },
    pipe: { len: 6.5, fb: 0.45, damp: 0.3, detune: 0.08 },
    eq: [{ f: 150, q: 1, g: 1 }, { f: 1000, q: 1.5, g: 4 }, { f: 4000, q: 1, g: 3 }],
    tone: { level: 0.5, harm: [1, 0.8, 0.7, 0.55, 0.45, 0.35, 0.25, 0.18, 0.12, 0.08], vib: 0.08 },
    sub: { amount: 0.6, cutoff: 110, orders: [1.5, 3, 6, 12] }, intake: { amount: 0.5, f: 1100, q: 1.5 },
    whine: { type: 'gear', amount: 0.15, ratio: 14 }, clatter: 0.35, pops: 0.4, bright: 9000, drive: 1.3,
    gears: [190, 118, 85, 66, 52], shiftUp: 0.92, shiftTime: 0.25
  }),
  mk('straight-six', 'Straight Six', 'Turbo inline-six. Smooth, deep, tuner-car pull.', '#4cc9f0', 'I6 · twin-turbo', {
    cyl: 6, idle: 700, redline: 7000, rough: 0.025, cylVar: 0.06,
    pulse: { attack: 1.0, decay: 12, body: 150, noise: 0.45, noiseDecay: 5, puff: 0.9, tone: 0.9 },
    pipe: { len: 8.5, fb: 0.55, damp: 0.45, detune: 0.1 },
    eq: [{ f: 100, q: 1, g: 3 }, { f: 500, q: 1.2, g: 2 }, { f: 2200, q: 1, g: 0 }],
    tone: { level: 0.45, harm: [1, 0.75, 0.55, 0.4, 0.3, 0.2, 0.14, 0.09], vib: 0.06 },
    sub: { amount: 0.85, cutoff: 100, orders: [1.5, 3, 6, 12] }, intake: { amount: 0.3, f: 650, q: 1.2 },
    whine: { type: 'turbo', amount: 0.45, fmin: 500, fmax: 4800, lagUp: 0.7, lagDown: 1.1, bov: 0.6 },
    pops: 0.5, bright: 7000, drive: 1.5, gears: [175, 108, 78, 60, 47, 39], shiftUp: 0.9, shiftTime: 0.2
  }),
  mk('rally-four', 'Rally Four', 'Anti-lag turbo four. Bangs, crackles, and a violent spool.', '#ff9f1c', 'I4 · turbo', {
    cyl: 4, idle: 1000, redline: 8000, rough: 0.05, cylVar: 0.1,
    pulse: { attack: 0.8, decay: 10, body: 170, noise: 0.6, noiseDecay: 5, puff: 0.8, tone: 0.9 },
    pipe: { len: 7.5, fb: 0.5, damp: 0.4, detune: 0.07 },
    eq: [{ f: 130, q: 1, g: 2 }, { f: 800, q: 1.3, g: 3 }, { f: 3000, q: 1, g: 1 }],
    tone: { level: 0.4, harm: [1, 0.6, 0.5, 0.35, 0.25, 0.15, 0.1, 0.06], vib: 0.1 },
    sub: { amount: 0.7, cutoff: 105 }, intake: { amount: 0.5, f: 800, q: 1.2 },
    whine: { type: 'turbo', amount: 0.55, fmin: 700, fmax: 5600, lagUp: 0.35, lagDown: 0.6, bov: 1.0 },
    pops: 1.0, bright: 8000, drive: 1.6, gears: [210, 135, 100, 78, 62, 50], shiftUp: 0.92, shiftTime: 0.1
  }),
  mk('screamer-four', 'Screamer Four', 'High-rev NA four. Lean, buzzy, lives above 6,000.', '#80ed99', 'I4 · NA', {
    cyl: 4, idle: 850, redline: 9000, rough: 0.03, cylVar: 0.06,
    pulse: { attack: 0.6, decay: 7, body: 240, noise: 0.45, noiseDecay: 3, puff: 0.6, tone: 1 },
    pipe: { len: 5.5, fb: 0.45, damp: 0.3, detune: 0.06 },
    eq: [{ f: 160, q: 1, g: 0 }, { f: 1400, q: 1.5, g: 4 }, { f: 4500, q: 1, g: 2 }],
    tone: { level: 0.6, harm: [1, 0.85, 0.7, 0.55, 0.45, 0.35, 0.28, 0.2, 0.14, 0.1], vib: 0.05 },
    sub: { amount: 0.5, cutoff: 115 }, intake: { amount: 0.6, f: 1300, q: 1.8 }, pops: 0.3, bright: 10000, drive: 1.3,
    gears: [205, 130, 96, 75, 60, 50], shiftUp: 0.95, shiftTime: 0.15
  }),
  mk('rotary', 'Twin Rotor', 'Two-rotor Wankel. Smooth brap that turns into a 9,500 rpm saw.', '#f72585', 'Rotary · 2R', {
    family: 'piston', cyl: 2, stroke: 2, banks: [0, 1], idle: 800, redline: 9500, rough: 0.02, cylVar: 0.05,
    pulse: { attack: 0.9, decay: 11, body: 260, noise: 0.6, noiseDecay: 6, puff: 0.8, tone: 1 },
    pipe: { len: 6, fb: 0.55, damp: 0.35, detune: 0.09 },
    eq: [{ f: 140, q: 1, g: 1 }, { f: 1100, q: 1.2, g: 4 }, { f: 5000, q: 1, g: 3 }],
    tone: { level: 0.55, harm: [1, 0.9, 0.75, 0.6, 0.5, 0.4, 0.3, 0.22, 0.16, 0.12, 0.08, 0.06], vib: 0.05 },
    sub: { amount: 0.6, cutoff: 110, harm: [0.3, 0.8, 1, 0.6] }, intake: { amount: 0.5, f: 900, q: 1.2 },
    pops: 0.5, bright: 10000, drive: 1.4, gears: [200, 128, 94, 74, 58, 48], shiftUp: 0.95, shiftTime: 0.15
  }),
  mk('diesel', 'Diesel Hauler', 'Turbo-diesel V8. Clatter, torque, a turbo that takes its time.', '#9d8189', 'V8 · turbo-diesel', {
    cyl: 8, idle: 650, redline: 3400, banks: CROSSPLANE, rough: 0.06, cylVar: 0.12,
    pulse: { attack: 1.8, decay: 22, body: 70, noise: 0.5, noiseDecay: 9, puff: 1.4, tone: 0.8 },
    pipe: { len: 13, fb: 0.6, damp: 0.6, detune: 0.09 },
    eq: [{ f: 70, q: 1, g: 5 }, { f: 300, q: 1.2, g: 3 }, { f: 2000, q: 1, g: -2 }],
    tone: { level: 0.25, harm: [1, 0.6, 0.35, 0.2, 0.12, 0.08], vib: 0.2 },
    sub: { amount: 1.1, cutoff: 90, harm: [0.5, 1, 0.9, 0.3] }, intake: { amount: 0.25, f: 400, q: 1 },
    whine: { type: 'turbo', amount: 0.4, fmin: 400, fmax: 3600, lagUp: 1.0, lagDown: 1.4, bov: 0.2 },
    clatter: 0.8, pops: 0.15, bright: 4500, drive: 1.9, gears: [120, 80, 58, 44, 34, 27, 22, 18], shiftUp: 0.85, shiftTime: 0.45
  }),
  mk('vtwin', 'Thumper Twin', '45° V-twin. Potato-potato idle, heavy uneven thump.', '#d4a373', 'V-twin · 45°', {
    cyl: 2, angles: [0, 0.4375], banks: [2, 2], idle: 900, redline: 5800, rough: 0.09, cylVar: 0.15, misfire: 0.15,
    pulse: { attack: 1.5, decay: 20, body: 90, noise: 0.45, noiseDecay: 8, puff: 1.3, tone: 0.9 },
    pipe: { len: 12, fb: 0.6, damp: 0.55, detune: 0.1 },
    eq: [{ f: 100, q: 1, g: 4 }, { f: 450, q: 1.2, g: 3 }, { f: 2500, q: 1, g: -2 }],
    tone: { level: 0.3, harm: [1, 0.7, 0.4, 0.3, 0.2, 0.1], vib: 0.3 },
    sub: { amount: 0.9, cutoff: 95, harm: [0.6, 1, 0.7, 0.3] }, intake: { amount: 0.3, f: 500, q: 1 },
    pops: 0.6, bright: 5500, drive: 1.8, gears: [150, 95, 70, 55, 45], shiftUp: 0.85, shiftTime: 0.25
  }),
  mk('blown-v8', 'Blown V8', 'Supercharged cross-plane V8. Blower whine riding the rumble.', '#ffb703', 'V8 · supercharged', {
    cyl: 8, idle: 750, redline: 6800, banks: CROSSPLANE, rough: 0.05, cylVar: 0.12, misfire: 0.1,
    pulse: { attack: 1.3, decay: 16, body: 100, noise: 0.45, noiseDecay: 6, puff: 1.1, tone: 0.9 },
    pipe: { len: 10, fb: 0.58, damp: 0.5, detune: 0.08 },
    eq: [{ f: 95, q: 1, g: 4 }, { f: 400, q: 1.2, g: 2 }, { f: 2600, q: 1, g: -2 }],
    tone: { level: 0.35, harm: [1, 0.7, 0.45, 0.3, 0.2, 0.12, 0.08, 0.05], vib: 0.2 },
    sub: { amount: 1.0, cutoff: 95 }, intake: { amount: 0.3, f: 550, q: 1.2 },
    whine: { type: 'super', amount: 0.55, ratio: 12 }, pops: 0.6, bright: 6000, drive: 1.7,
    gears: [175, 105, 72, 54, 41, 33], shiftUp: 0.9, shiftTime: 0.25
  }),
  mk('radial', 'Radial Warbird', 'Nine-cylinder aircraft radial with a prop. Slow, enormous, thrumming.', '#a7c957', 'R9 · 1,800 cu in', {
    cyl: 9, idle: 550, redline: 2400, rough: 0.07, cylVar: 0.15, misfire: 0.2,
    pulse: { attack: 2.2, decay: 30, body: 65, noise: 0.5, noiseDecay: 10, puff: 1.5, tone: 0.8 },
    pipe: { len: 16, fb: 0.6, damp: 0.6, detune: 0.12 },
    eq: [{ f: 60, q: 1, g: 5 }, { f: 250, q: 1.2, g: 3 }, { f: 1800, q: 1, g: -3 }],
    tone: { level: 0.3, harm: [1, 0.8, 0.5, 0.3, 0.2, 0.12, 0.08], vib: 0.25 },
    sub: { amount: 1.2, cutoff: 85, harm: [0.6, 1, 0.8, 0.3], orders: [2.25, 4.5, 9, 18] }, intake: { amount: 0.3, f: 350, q: 1 },
    whine: { type: 'prop', amount: 0.35, ratio: 2.0 }, pops: 0.3, bright: 4500, drive: 1.9,
    gears: [26], shiftUp: 0.99, shiftTime: 0.3
  }),
  mk('electron', 'Electron', 'Pure EV inverter whine, tuned up. The car you already have, amplified.', '#00f5d4', 'EV · inverter', {
    family: 'ev', idle: 0, redline: 16000, rough: 0, cylVar: 0,
    eq: [{ f: 100, q: 1, g: 0 }, { f: 1000, q: 1, g: 0 }, { f: 4000, q: 1, g: 0 }],
    tone: { level: 0, harm: [1] }, sub: { amount: 0.8, cutoff: 80 }, intake: { amount: 0, f: 600, q: 1 },
    whine: { type: 'ev', amount: 0.7, ratio: 4 }, hiss: 0.4, pops: 0, bright: 12000, drive: 1.1,
    gears: [160], shiftUp: 0.99, shiftTime: 0.1
  }),
  mk('turbine', 'Turbine', 'Jet engine. A hiss that spools into a roar, always a beat behind your foot.', '#e0e1dd', 'Turbojet · N1', {
    family: 'turbine', idle: 2000, redline: 12000, rough: 0, cylVar: 0,
    eq: [{ f: 80, q: 1, g: 3 }, { f: 1500, q: 1, g: 2 }, { f: 5000, q: 1, g: 2 }],
    tone: { level: 0, harm: [1] }, sub: { amount: 0.9, cutoff: 90 }, intake: { amount: 0, f: 600, q: 1 },
    whine: { type: 'turbine', amount: 0.6, fmin: 300, fmax: 3400, lagUp: 1.4, lagDown: 2.0 }, pops: 0, bright: 12000, drive: 1.2,
    gears: [140], shiftUp: 0.99, shiftTime: 0.1
  }),
  mk('warp', 'Warp Core', 'Sci-fi drive. A detuned drone that throbs faster the harder you push.', '#9d5cff', 'Warp · class IX', {
    family: 'warp', idle: 0, redline: 10000, rough: 0, cylVar: 0,
    eq: [{ f: 60, q: 1, g: 3 }, { f: 400, q: 1, g: 0 }, { f: 3000, q: 1, g: 0 }],
    tone: { level: 0, harm: [1] }, sub: { amount: 1.0, cutoff: 90 }, intake: { amount: 0, f: 600, q: 1 },
    whine: { type: 'warp', amount: 0.7, fmin: 36, fmax: 150 }, pops: 0, bright: 8000, drive: 1.3,
    gears: [120], shiftUp: 0.99, shiftTime: 0.1
  }),
  mk('two-stroke', 'Ring-Ding', 'Single-cylinder two-stroke. Four-strokes at idle, screams on the pipe.', '#fb5607', '1-cyl · 2-stroke', {
    cyl: 1, stroke: 2, idle: 1400, redline: 11000, rough: 0.12, cylVar: 0, misfire: 0.5,
    pulse: { attack: 0.4, decay: 5, body: 420, noise: 0.7, noiseDecay: 2.5, puff: 0.5, tone: 1 },
    pipe: { len: 4.5, fb: 0.6, damp: 0.25, detune: 0.05 },
    eq: [{ f: 200, q: 1, g: 0 }, { f: 1800, q: 1.5, g: 5 }, { f: 5000, q: 1, g: 3 }],
    tone: { level: 0.45, harm: [1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15], vib: 0.1 },
    sub: { amount: 0.4, cutoff: 120, harm: [0.2, 0.6, 1, 0.7] }, intake: { amount: 0.4, f: 1500, q: 1.5 },
    pops: 0.3, bright: 11000, drive: 1.3, gears: [240, 160, 120, 95, 78, 66], shiftUp: 0.95, shiftTime: 0.12
  }),
  mk('steam', 'Iron Horse', 'Steam locomotive. Four chuffs a wheel-turn, hissing at the platform.', '#6c757d', 'Steam · 2 cyl', {
    cyl: 4, stroke: 2, banks: [0, 1, 0, 1], idle: 0, redline: 420, rough: 0.02, cylVar: 0.1,
    pulse: { attack: 3, decay: 60, body: 40, noise: 1.0, noiseDecay: 45, puff: 0.8, tone: 0.3 },
    pipe: { len: 25, fb: 0.5, damp: 0.7, detune: 0.15 },
    eq: [{ f: 60, q: 1, g: 3 }, { f: 300, q: 0.8, g: 3 }, { f: 1500, q: 1, g: -2 }],
    tone: { level: 0, harm: [1] }, sub: { amount: 0.9, cutoff: 80, harm: [0, 0.5, 1, 0.5] }, intake: { amount: 0, f: 600, q: 1 },
    hiss: 0.25, pops: 0, bright: 5000, drive: 1.5, gears: [7], shiftUp: 0.99, shiftTime: 0.1
  }),
  mk('hyper-v6', 'Hyper Six', 'Twin-turbo hypercar V6. Surgical, fast-spooling, razor top end.', '#00b4d8', 'V6 · twin-turbo', {
    cyl: 6, idle: 900, redline: 8500, banks: ALT6, rough: 0.02, cylVar: 0.05,
    pulse: { attack: 0.7, decay: 8, body: 200, noise: 0.45, noiseDecay: 4, puff: 0.7, tone: 1 },
    pipe: { len: 6, fb: 0.5, damp: 0.35, detune: 0.07 },
    eq: [{ f: 150, q: 1, g: 2 }, { f: 1100, q: 1.4, g: 3 }, { f: 4000, q: 1, g: 2 }],
    tone: { level: 0.5, harm: [1, 0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.14, 0.1], vib: 0.05 },
    sub: { amount: 0.7, cutoff: 110, orders: [1.5, 3, 6, 12] }, intake: { amount: 0.45, f: 1000, q: 1.5 },
    whine: { type: 'turbo', amount: 0.5, fmin: 800, fmax: 6500, lagUp: 0.4, lagDown: 0.7, bov: 0.7 },
    pops: 0.5, bright: 9500, drive: 1.35, gears: [210, 140, 104, 82, 66, 54, 45], shiftUp: 0.94, shiftTime: 0.08
  })
];
