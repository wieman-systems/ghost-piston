/* GHOST PISTON — engine DSP core.
   Runs inside an AudioWorkletProcessor (preferred) or a ScriptProcessor fallback.
   Everything here is original, dependency-free, and per-sample. No template literals
   (this source is embedded in the page as text and re-evaluated at runtime). */

var TAU = Math.PI * 2;

function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }

/* xorshift32 — deterministic, fast, good enough for noise */
function Rng(seed) { this.s = (seed >>> 0) || 0x9e3779b9; }
Rng.prototype.next = function () {
  var s = this.s; s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; this.s = s;
  return s / 4294967296;
};
Rng.prototype.bip = function () { return this.next() * 2 - 1; };

/* RBJ-style biquad, transposed direct form II */
function Biquad() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
Biquad.prototype.set = function (type, f, q, gainDb, sr) {
  f = clamp(f, 8, sr * 0.45); q = Math.max(0.05, q || 0.707);
  var w = TAU * f / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  var A = Math.pow(10, (gainDb || 0) / 40), b0, b1, b2, a0, a1, a2, sa;
  switch (type) {
    case 'lp': b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break;
    case 'hp': b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break;
    case 'bp': b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; break;
    case 'peak': b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; break;
    case 'ls': sa = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) - (A - 1) * c + sa); b1 = 2 * A * ((A - 1) - (A + 1) * c); b2 = A * ((A + 1) - (A - 1) * c - sa);
      a0 = (A + 1) + (A - 1) * c + sa; a1 = -2 * ((A - 1) + (A + 1) * c); a2 = (A + 1) + (A - 1) * c - sa; break;
    case 'hs': sa = 2 * Math.sqrt(A) * al;
      b0 = A * ((A + 1) + (A - 1) * c + sa); b1 = -2 * A * ((A - 1) + (A + 1) * c); b2 = A * ((A + 1) + (A - 1) * c - sa);
      a0 = (A + 1) - (A - 1) * c + sa; a1 = 2 * ((A - 1) - (A + 1) * c); a2 = (A + 1) - (A - 1) * c - sa; break;
    default: b0 = 1; b1 = 0; b2 = 0; a0 = 1; a1 = 0; a2 = 0;
  }
  this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
};
Biquad.prototype.run = function (x) {
  var y = this.b0 * x + this.z1;
  this.z1 = this.b1 * x - this.a1 * y + this.z2;
  this.z2 = this.b2 * x - this.a2 * y;
  return y;
};
Biquad.prototype.reset = function () { this.z1 = 0; this.z2 = 0; };

/* Feedback comb with a damping one-pole in the loop: an exhaust pipe. */
function Pipe(maxSamples) {
  this.buf = new Float32Array(maxSamples); this.size = maxSamples; this.w = 0;
  this.delay = 400; this.fb = 0.5; this.damp = 0.5; this.lp = 0;
}
Pipe.prototype.run = function (x) {
  var d = this.delay, r = this.w - d; if (r < 0) r += this.size; if (r >= this.size) r -= this.size;
  var i0 = r | 0, fr = r - i0, i1 = i0 + 1; if (i1 >= this.size) i1 -= this.size;
  var tap = this.buf[i0] + (this.buf[i1] - this.buf[i0]) * fr;
  this.lp += (tap - this.lp) * (1 - this.damp);
  var y = x + this.lp * this.fb;
  this.buf[this.w] = y;
  if (++this.w >= this.size) this.w = 0;
  return y;
};
Pipe.prototype.clear = function () { this.buf.fill(0); this.lp = 0; };

/* Lookahead peak limiter: the reason the bass can be loud without ever clipping. */
function Limiter(sr) {
  this.n = Math.max(16, Math.round(sr * 0.0028));
  this.bufL = new Float32Array(this.n); this.bufR = new Float32Array(this.n); this.w = 0;
  this.env = 1; this.ceiling = 0.89;
  this.att = 1 - Math.exp(-1 / (this.n / 7));
  this.rel = 1 - Math.exp(-1 / (sr * 0.09));
  this.gr = 0; // running gain-reduction meter (dB-ish, for the UI)
}
Limiter.prototype.run = function (l, r, out) {
  var p = Math.max(Math.abs(l), Math.abs(r));
  var target = p > this.ceiling ? this.ceiling / p : 1;
  if (target < this.env) this.env += (target - this.env) * this.att; else this.env += (target - this.env) * this.rel;
  var dl = this.bufL[this.w], dr = this.bufR[this.w];
  this.bufL[this.w] = l; this.bufR[this.w] = r;
  if (++this.w >= this.n) this.w = 0;
  var g = this.env;
  var ol = dl * g, or = dr * g;
  // last-resort soft knee above 0.95 (rarely touched; the lookahead does the work)
  var al = Math.abs(ol); if (al > 0.95) ol = (ol > 0 ? 1 : -1) * (0.95 + Math.tanh((al - 0.95) * 8) * 0.045);
  var ar = Math.abs(or); if (ar > 0.95) or = (or > 0 ? 1 : -1) * (0.95 + Math.tanh((ar - 0.95) * 8) * 0.045);
  out[0] = ol; out[1] = or;
  this.gr = g;
};

function sat(x, drive) { // soft saturation, unity at small signals
  return Math.tanh(x * drive) / drive;
}

/* ---------------------------------------------------------------------------
   Engine processor
   --------------------------------------------------------------------------- */
var MAX_PULSES = 40;

function EngineCore(sr) {
  this.sr = sr; this.dt = 1 / sr;
  this.rng = new Rng(0xC0FFEE);
  this.rpm = 800; this.load = 0; this.subGain = 1; this.volume = 1;
  this.rpmS = 800; this.loadS = 0; this.loadSlow = 0;
  this.crank = 0;        // revolutions, wraps every cycle
  this.cycleRevs = 2;
  this.fireIdx = 0; this.crankAbs = 0;
  this.fireBase = new Float64Array(24); this.nextFire = new Float64Array(24);
  this.pulses = [];
  for (var i = 0; i < MAX_PULSES; i++) this.pulses.push({ on: false, t: 0, amp: 0, env: 0, envN: 0, dEnv: 0, dEnvN: 0, att: 0, ph: 0, f: 0, noise: 0, puff: 0, tone: 0, pan: 0, click: 0, clickEnv: 0 });
  this.pipeA = new Pipe(8192); this.pipeB = new Pipe(8192);
  this.hpA = new Biquad(); this.hpB = new Biquad();
  this.eqA = [new Biquad(), new Biquad(), new Biquad()]; this.eqB = [new Biquad(), new Biquad(), new Biquad()];
  this.lpA = new Biquad(); this.lpB = new Biquad();
  this.subLp1 = new Biquad(); this.subLp2 = new Biquad(); this.subHp = new Biquad();
  this.puffLp = new Biquad();
  this.intakeBp = new Biquad(); this.intakeBp2 = new Biquad();
  this.clickHp = new Biquad();
  this.bovBp = new Biquad();
  this.whineLp = new Biquad();
  this.noiseLp = new Biquad(); this.noiseLp2 = new Biquad(); this.noiseBp = new Biquad(); this.noiseBp2 = new Biquad();
  this.limiter = new Limiter(sr);
  this.tonePh = new Float64Array(16); this.toneMod = new Float64Array(16); this.toneModT = new Float64Array(16);
  for (i = 0; i < 16; i++) { this.tonePh[i] = this.rng.next(); this.toneMod[i] = 0; this.toneModT[i] = 0; }
  this.spool = 0; this.whinePh = 0; this.whinePh2 = 0; this.whinePh3 = 0;
  this.bovEnv = 0; this.bovF = 3000; this.bovArmed = 0;
  this.subPh = 0; this.lfo = 0; this.lfo2 = 0; this.seatPh = 0; this.seatPk = new Biquad(); this.seatHz = 45; this.seatAmt = 0.8;
  this.cylGain = new Float32Array(24);
  this.cylJit = new Float32Array(24);
  this.idleWobble = 0; this.idleWobbleT = 0;
  this.crackleT = 0;
  this.evPh = [0, 0, 0, 0, 0, 0]; this.warpPh = [0, 0, 0, 0, 0, 0]; this.warpThrob = 0;
  this.turbLp = new Biquad(); this.turbLp2 = new Biquad(); this.turbBp = new Biquad(); this.turbBp2 = new Biquad(); this.turbHp = new Biquad();
  this.preset = null;
  this.meter = 0; this.meterPeak = 0;
  this.tmp = [0, 0];
  this.setPreset(EngineCore.defaultPreset());
}

EngineCore.defaultPreset = function () {
  return {
    family: 'piston', cyl: 8, stroke: 4, idle: 800, redline: 6500,
    banks: null, angles: null,
    rough: 0.05, cylVar: 0.12, misfire: 0.0,
    pulse: { attack: 1.2, decay: 14, body: 110, noise: 0.5, noiseDecay: 6, puff: 1.0, tone: 0.8 },
    pipe: { len: 9.5, fb: 0.55, damp: 0.5, detune: 0.07 },
    eq: [{ f: 120, q: 1.2, g: 4 }, { f: 400, q: 1.5, g: 2 }, { f: 2400, q: 1, g: -3 }],
    tone: { level: 0.35, harm: [1, 0.6, 0.35, 0.25, 0.18, 0.12, 0.08, 0.05], vib: 0.1 },
    sub: { amount: 0.8, cutoff: 100, harm: [0.5, 0.9, 1.0, 0.5] },
    intake: { amount: 0.3, f: 600, q: 1.2 },
    whine: { type: 'none', amount: 0, fmin: 500, fmax: 4000, ratio: 10, lagUp: 0.7, lagDown: 1.2, bov: 0.5 },
    pops: 0.5, clatter: 0.0, hiss: 0,
    bright: 6500, drive: 1.6, gain: 1.0,
    gears: [185, 108, 72, 53, 40, 31], shiftUp: 0.9, shiftTime: 0.3
  };
};

EngineCore.prototype.setPreset = function (p) {
  var sr = this.sr, i;
  this.cycleRevs = (p.stroke === 2) ? 1 : 2;
  var cyl = Math.max(1, Math.min(24, Math.round(p.cyl || 1)));
  this.cyl = cyl;
  // firing schedule: angles in revolutions within the cycle
  var angles = [], banks = [];
  if (p.angles && p.angles.length === cyl) for (i = 0; i < cyl; i++) angles.push(p.angles[i] * this.cycleRevs);
  else for (i = 0; i < cyl; i++) angles.push(i * this.cycleRevs / cyl);
  if (p.banks && p.banks.length === cyl) for (i = 0; i < cyl; i++) banks.push(p.banks[i]); // 0 = pipe A, 1 = pipe B, 2 = both
  else for (i = 0; i < cyl; i++) banks.push(2);
  // keep the schedule sorted by angle (banks travel with their cylinder)
  var order = []; for (i = 0; i < cyl; i++) order.push(i);
  order.sort(function (a, b) { return angles[a] - angles[b]; });
  var sa = [], sb = []; for (i = 0; i < cyl; i++) { sa.push(angles[order[i]]); sb.push(banks[order[i]]); }
  this.angles = sa; this.banks = sb;
  var rng = new Rng(0xBEEF + cyl * 7919);
  for (i = 0; i < cyl; i++) { this.cylGain[i] = 1 + (rng.bip() * (p.cylVar || 0)); this.cylJit[i] = 0; }
  // absolute (never-wrapping) next-fire time per cylinder: a cylinder cannot re-fire within its own cycle
  this.fireIdx = 0; this.crankAbs = 0; this.crank = 0;
  for (i = 0; i < cyl; i++) { this.fireBase[i] = sa[i]; this.nextFire[i] = sa[i]; }
  // pipes
  var lenA = (p.pipe.len || 9) * 0.001 * sr, lenB = lenA * (1 + (p.pipe.detune || 0.05));
  this.pipeA.delay = clamp(lenA, 8, 8000); this.pipeB.delay = clamp(lenB, 8, 8000);
  this.pipeA.fb = clamp(p.pipe.fb, 0, 0.93); this.pipeB.fb = this.pipeA.fb;
  this.pipeA.damp = clamp(p.pipe.damp, 0, 0.98); this.pipeB.damp = this.pipeA.damp;
  this.hpA.set('hp', 28, 0.7, 0, sr); this.hpB.set('hp', 28, 0.7, 0, sr);
  for (i = 0; i < 3; i++) {
    var e = (p.eq && p.eq[i]) || { f: 1000, q: 1, g: 0 };
    this.eqA[i].set('peak', e.f, e.q, e.g, sr); this.eqB[i].set('peak', e.f, e.q, e.g, sr);
  }
  this.lpA.set('lp', p.bright || 6000, 0.6, 0, sr); this.lpB.set('lp', p.bright || 6000, 0.6, 0, sr);
  this.subLp1.set('lp', p.sub.cutoff || 100, 0.8, 0, sr); this.subLp2.set('lp', p.sub.cutoff || 100, 0.6, 0, sr);
  this.subHp.set('hp', 24, 0.7, 0, sr);
  this.puffLp.set('lp', 90, 0.7, 0, sr);
  this.intakeBp.set('bp', p.intake.f || 600, p.intake.q || 1.2, 0, sr);
  this.intakeBp2.set('bp', (p.intake.f || 600) * 0.45, 0.8, 0, sr);
  this.clickHp.set('hp', 1800, 0.7, 0, sr);
  this.bovBp.set('bp', 3000, 1.5, 0, sr);
  this.whineLp.set('lp', 9000, 0.7, 0, sr);
  this.noiseLp.set('lp', 700, 0.5, 0, sr); this.noiseLp2.set('lp', 700, 0.5, 0, sr);
  this.noiseBp.set('bp', 1200, 0.7, 0, sr); this.noiseBp2.set('bp', 2500, 1.2, 0, sr);
  this.turbLp.set('lp', 300, 0.5, 0, sr); this.turbLp2.set('lp', 300, 0.5, 0, sr); this.turbBp.set('bp', 900, 1, 0, sr); this.turbBp2.set('bp', 2400, 1.5, 0, sr); this.turbHp.set('hp', 60, 0.7, 0, sr);
  this.subAmt = p.sub.amount; this.subHarm = p.sub.harm || [0.5, 0.9, 1, 0.5]; this.subHalf = (p.sub.half == null) ? 0.8 : p.sub.half;
  this.harm = (p.tone && p.tone.harm) || [1];
  if (this.harm.length > 16) this.harm = this.harm.slice(0, 16);
  this.subOrders = (p.sub.orders && p.sub.orders.length === 4) ? p.sub.orders : [1, 2, 4, 8];
  // "seat" layer: a fixed-frequency thump (default 45 Hz — where car seats and subwoofers shake) that
  // pulses with combustion and swells with throttle, plus a gentle peak at the same frequency
  this.seatHz = clamp(p.seatHz || 45, 25, 90); this.seatAmt = (p.seat == null) ? 0.8 : clamp(p.seat, 0, 2.5);
  this.seatPk.set('peak', this.seatHz, 1.0, 3, sr);
  this.gainLin = (p.gain || 1) * 0.5;
  this.preset = p; // committed last, so a preset that throws above can never be left installed
};

/* Fire one cylinder: schedule an exhaust pulse (with load/overrun shaping). */
EngineCore.prototype.fire = function (cylIndex, overrun, popMix) {
  var p = this.preset, P = p.pulse, rng = this.rng;
  var load = this.loadS;
  var rpmN = clamp((this.rpmS - p.idle) / Math.max(200, p.redline - p.idle), 0, 1.2);
  var q = null, i;
  for (i = 0; i < MAX_PULSES; i++) if (!this.pulses[i].on) { q = this.pulses[i]; break; }
  if (!q) { // steal the oldest
    q = this.pulses[0]; for (i = 1; i < MAX_PULSES; i++) if (this.pulses[i].t > q.t) q = this.pulses[i];
  }
  var amp = (0.22 + 0.78 * load) * this.cylGain[cylIndex] * (1 + rng.bip() * 0.12 * (p.rough * 4 + 0.25));
  // lopey idle: occasional weak fire when cold/rough and near idle
  var lump = (p.misfire || 0) * clamp(1.4 - rpmN * 6, 0, 1);
  if (lump > 0 && rng.next() < lump * 0.35) amp *= 0.35;
  var decay = P.decay * 0.001, nDecay = P.noiseDecay * 0.001, body = P.body * (1 + 0.25 * load), noise = P.noise * (0.55 + 0.45 * load), puff = P.puff, tone = P.tone, click = p.clatter || 0;
  var isPop = false;
  if (overrun && popMix > 0) {
    var r = rng.next();
    if (r < popMix * 0.4) { // burble pop
      isPop = true; amp = 0.8 + rng.next() * 0.9; noise = 1.0; body *= 0.55 + rng.next() * 0.3; decay *= 2.2; nDecay *= 2.5; puff *= 1.6;
    } else if (r < popMix * 0.46) { // bang
      isPop = true; amp = 1.6 + rng.next() * 0.8; noise = 1.0; body *= 0.4; decay *= 3; nDecay *= 4; puff *= 2.2;
    } else amp *= 0.28; // overrun: soft pumping pulses
  }
  q.on = true; q.t = 0; q.amp = amp; q.f = body; q.ph = rng.next() * TAU;
  q.env = 1; q.dEnv = Math.exp(-this.dt / decay);
  q.envN = 1; q.dEnvN = Math.exp(-this.dt / nDecay);
  q.att = 1 / Math.max(0.0002, P.attack * 0.001);
  q.noise = noise; q.puff = puff; q.tone = tone; q.click = click; q.clickEnv = click > 0 ? 1 : 0;
  q.pan = this.banks[cylIndex];
  q.end = Math.max(decay, nDecay) * 7;
  return isPop;
};

/* Render one stereo block. params: {rpm, load, sub, vol} (scalars) */
EngineCore.prototype.render = function (outL, outR, n, rpmIn, loadIn, subIn, volIn) {
  var p = this.preset, dt = this.dt, sr = this.sr, rng = this.rng, i, k;
  var fam = p.family;
  var aR = 1 - Math.exp(-dt / 0.035), aL = 1 - Math.exp(-dt / 0.05), aLS = 1 - Math.exp(-dt / 0.35);
  var subGainT = subIn, vol = volIn * this.gainLin;
  var cyl = this.cyl, angles = this.angles, cycle = this.cycleRevs;
  var harm = this.harm, nh = harm.length;
  var toneLevel = p.tone.level, vib = p.tone.vib || 0;
  var W = p.whine;
  var meter = 0, peak = 0;
  var pulses = this.pulses;
  var out2 = this.tmp;

  for (i = 0; i < n; i++) {
    // ---- control smoothing --------------------------------------------
    this.rpmS += (rpmIn - this.rpmS) * aR;
    this.loadS += (loadIn - this.loadS) * aL;
    this.loadSlow += (this.loadS - this.loadSlow) * aLS;
    this.subGain += (subGainT - this.subGain) * 0.001;
    var rpm = this.rpmS, load = this.loadS;
    var rpmN = clamp((rpm - p.idle) / Math.max(200, p.redline - p.idle), 0, 1.25);
    var overrun = (load < 0.14) && (rpm > Math.max(p.idle * 1.45, p.idle + 250));
    var popMix = overrun ? (p.pops || 0) * clamp((rpm - p.idle * 1.45) / (p.redline * 0.45), 0, 1) : 0;

    // slow LFOs (idle wobble, vibrato)
    this.lfo += dt * 0.7; if (this.lfo > 1) this.lfo -= 1;
    this.idleWobbleT += dt; if (this.idleWobbleT > 0.11) { this.idleWobbleT = 0; this.idleWobble = rng.bip(); }

    var l = 0, r = 0, mid = 0, sub = 0, puffExc = 0;

    if (fam === 'ev') {
      // ----------------------------------------------------------------
      // Electric: inverter/motor whine locked to speed + a soft tonal floor
      // ----------------------------------------------------------------
      var mf = Math.max(0, rpm) / 60 * (W.ratio || 6); // motor fundamental
      var spin = clamp(rpm / Math.max(1, p.redline), 0, 1.2);
      var e = this.evPh;
      e[0] += mf * dt; if (e[0] > 1) e[0] -= 1;
      e[1] += mf * 2.0 * dt; if (e[1] > 1) e[1] -= 1;
      e[2] += mf * 3.0 * dt; if (e[2] > 1) e[2] -= 1;
      e[3] += mf * 6.0 * dt; if (e[3] > 1) e[3] -= 1;
      e[4] += (60 + mf * 0.5) * dt; if (e[4] > 1) e[4] -= 1; // low floor
      var w = Math.sin(TAU * e[0]) * 0.6 + Math.sin(TAU * e[1]) * 0.35 + Math.sin(TAU * e[2]) * 0.2 + Math.sin(TAU * e[3]) * 0.12 * load;
      w *= (0.25 + 0.75 * load) * (0.15 + spin) * (W.amount || 0.6);
      w = this.whineLp.run(w);
      var floorT = Math.sin(TAU * e[4]) * 0.25 * (0.3 + 0.7 * load);
      var road = this.noiseLp.run(rng.bip()) * spin * 0.35 * (p.hiss || 0.3);
      mid = w + floorT * 0.4 + road;
      sub = floorT * (this.subAmt || 0.8) * 1.2 + this.noiseLp2.run(rng.bip()) * spin * 0.5;
      l = mid * 0.9 + this.pipeA.run(mid * 0.05); r = mid * 0.9 + this.pipeB.run(mid * 0.05);
    } else if (fam === 'turbine') {
      // ----------------------------------------------------------------
      // Jet turbine: shaped noise roar + spool whine, with real lag
      // ----------------------------------------------------------------
      var targ = clamp(rpmN * 0.75 + load * 0.35, 0, 1.15);
      var rate = targ > this.spool ? dt / (W.lagUp || 1.5) : dt / (W.lagDown || 2.2);
      this.spool += clamp(targ - this.spool, -rate, rate);
      var sp = clamp(this.spool, 0, 1.15);
      var n1 = (W.fmin || 250) + sp * ((W.fmax || 3200) - (W.fmin || 250));
      this.whinePh += n1 * dt; if (this.whinePh > 1) this.whinePh -= 1;
      this.whinePh2 += n1 * 2.02 * dt; if (this.whinePh2 > 1) this.whinePh2 -= 1;
      this.whinePh3 += n1 * 0.5 * dt; if (this.whinePh3 > 1) this.whinePh3 -= 1;
      var wh = (Math.sin(TAU * this.whinePh) + Math.sin(TAU * this.whinePh2) * 0.45 + Math.sin(TAU * this.whinePh3) * 0.5) * (0.05 + sp * sp) * (W.amount || 0.5) * 0.5;
      var nz = rng.bip();
      // roar: noise through sweeping bands; wider & louder with spool
      if ((i & 63) === 0) { this.turbBp.set('bp', 250 + sp * 900, 0.8, 0, sr); this.turbBp2.set('bp', 1200 + sp * 2600, 1.2, 0, sr); }
      var roar = this.turbBp.run(nz) * (0.25 + sp) + this.turbBp2.run(nz) * sp * 0.7 + this.turbLp.run(nz) * (0.2 + sp * 0.8) * 0.9;
      roar *= 0.5 + load * 0.6;
      mid = roar + wh;
      sub = this.turbLp2.run(nz * 0.7) * (0.3 + sp) * (this.subAmt || 0.8) + Math.sin(TAU * this.whinePh3 * 0.25) * sp * 0.25;
      l = mid + this.pipeA.run(roar * 0.15); r = mid + this.pipeB.run(roar * 0.15);
    } else if (fam === 'warp') {
      // ----------------------------------------------------------------
      // Warp core: detuned drone stack with a speed-locked throb
      // ----------------------------------------------------------------
      var base = (W.fmin || 38) + rpmN * ((W.fmax || 160) - (W.fmin || 38));
      var wp = this.warpPh;
      var det = 1 + Math.sin(TAU * this.lfo) * 0.004;
      wp[0] += base * dt; if (wp[0] > 1) wp[0] -= 1;
      wp[1] += base * 1.5 * det * dt; if (wp[1] > 1) wp[1] -= 1;
      wp[2] += base * 2.01 * dt; if (wp[2] > 1) wp[2] -= 1;
      wp[3] += base * 3.0 / det * dt; if (wp[3] > 1) wp[3] -= 1;
      wp[4] += base * 0.5 * dt; if (wp[4] > 1) wp[4] -= 1;
      var throbRate = 1.5 + rpmN * 9 + load * 3;
      this.warpThrob += throbRate * dt; if (this.warpThrob > 1) this.warpThrob -= 1;
      var throb = 0.55 + 0.45 * Math.pow(0.5 + 0.5 * Math.sin(TAU * this.warpThrob), 2);
      var drone = Math.sin(TAU * wp[0]) * 0.7 + Math.sin(TAU * wp[1]) * 0.35 + Math.sin(TAU * wp[2]) * 0.25 * (0.3 + load) + Math.sin(TAU * wp[3]) * 0.15 * load;
      drone = sat(drone * (1 + load), 1.5);
      var shim = this.noiseBp2.run(rng.bip()) * (0.05 + load * 0.35) * throb;
      mid = (drone * throb * (W.amount || 0.7) + shim) * (0.45 + 0.55 * clamp(rpmN + load * 0.5, 0, 1));
      sub = (Math.sin(TAU * wp[4]) * 0.8 + Math.sin(TAU * wp[0]) * 0.5) * throb * (this.subAmt || 1) * (0.5 + 0.5 * clamp(rpmN + load * 0.5, 0, 1));
      l = mid + this.pipeA.run(mid * 0.12); r = mid + this.pipeB.run(mid * 0.12);
    } else {
      // ----------------------------------------------------------------
      // Piston / rotary / steam family: crank-locked combustion pulses
      // ----------------------------------------------------------------
      var rps = Math.max(0, rpm) / 60;
      var adv = rps * dt;
      if (adv > 0) {
        var curAbs = this.crankAbs + adv, guard = 0;
        while (guard++ < cyl + 1) {
          var idx = this.fireIdx;
          if (this.nextFire[idx] >= curAbs) break;
          this.fire(idx, overrun, popMix);
          var rough = (p.rough || 0) * clamp(Math.pow(Math.max(p.idle, 100) / Math.max(rpm, 100), 0.8), 0.15, 1.4);
          this.fireBase[idx] += cycle;
          this.nextFire[idx] = this.fireBase[idx] + rng.bip() * rough * (cycle / cyl) * 0.45;
          this.fireIdx = (idx + 1) % cyl;
        }
        this.crankAbs = curAbs;
        if (curAbs > 20000) { // re-base occasionally so the absolute clock keeps full precision
          var kb = Math.floor(curAbs / cycle) * cycle; this.crankAbs -= kb;
          for (k = 0; k < cyl; k++) { this.fireBase[k] -= kb; this.nextFire[k] -= kb; }
        }
      }
      var cur = this.crank + adv; if (cur >= cycle) cur -= cycle;
      this.crank = cur;
      var firePhase = cur * cyl / cycle; // 1 period per firing event

      // overrun crackle (sparse noise spits into the pipes)
      if (popMix > 0) {
        this.crackleT -= dt;
        if (this.crackleT <= 0) { this.crackleT = 0.01 + rng.next() * 0.12 / (0.2 + popMix); this.fireCrackle(popMix); }
      }

      // ---- exhaust pulses -------------------------------------------
      var exA = 0, exB = 0, puffSum = 0, clickSum = 0;
      for (k = 0; k < MAX_PULSES; k++) {
        var q = pulses[k]; if (!q.on) continue;
        q.t += dt;
        var a = 1 - Math.exp(-q.t * q.att);
        q.env *= q.dEnv; q.envN *= q.dEnvN;
        var tone = Math.sin(TAU * (q.f * q.t) + q.ph) * q.env * q.tone;
        var nz2 = rng.bip() * q.envN * q.noise;
        var puff = q.env * q.puff * 0.9;
        var s = (tone + nz2 * 0.8 + puff) * a * q.amp;
        puffSum += puff * a * q.amp;
        if (q.click > 0) { q.clickEnv *= 0.985; clickSum += rng.bip() * q.clickEnv * q.click * q.amp; }
        if (q.pan === 0) exA += s; else if (q.pan === 1) exB += s; else { exA += s * 0.72; exB += s * 0.72; }
        if (q.t > q.end) q.on = false;
      }
      // tonal layer: harmonics of the firing frequency, phase-locked to the crank
      var toneSig = 0;
      if (toneLevel > 0 && rps > 0.5) {
        var vibm = 1 + vib * 0.01 * this.idleWobble;
        for (k = 0; k < nh; k++) {
          var hk = harm[k]; if (hk <= 0) continue;
          var tm = this.toneMod[k];
          if ((i & 255) === 0) { this.toneModT[k] += (rng.bip() - this.toneModT[k]) * 0.2; this.toneMod[k] = 1 + this.toneModT[k] * 0.18; tm = this.toneMod[k]; }
          toneSig += Math.sin(TAU * ((k + 1) * firePhase * vibm + this.tonePh[k])) * hk * tm;
        }
        toneSig *= toneLevel * (0.18 + 0.82 * load) * (0.35 + 0.65 * Math.min(1, rpmN + 0.3));
      }
      // intake / induction
      var inAmt = p.intake.amount * Math.pow(load, 1.4) * (0.25 + rpmN) + (p.hiss || 0) * 0.5;
      var intake = 0;
      if (inAmt > 0.001) { var nz3 = rng.bip(); intake = (this.intakeBp.run(nz3) * 0.8 + this.intakeBp2.run(nz3) * 0.5) * inAmt; }
      // whine family
      var whine = 0;
      if (W.type === 'turbo') {
        var tT = clamp(rpmN * 0.55 + load * 0.8 - 0.15, 0, 1.1);
        var rt = tT > this.spool ? dt / Math.max(0.1, W.lagUp) : dt / Math.max(0.1, W.lagDown);
        this.spool += clamp(tT - this.spool, -rt, rt);
        var spl = clamp(this.spool, 0, 1.1);
        var tf = W.fmin + spl * (W.fmax - W.fmin);
        this.whinePh += tf * dt; if (this.whinePh > 1) this.whinePh -= 1;
        this.whinePh2 += tf * 2.003 * dt; if (this.whinePh2 > 1) this.whinePh2 -= 1;
        whine = (Math.sin(TAU * this.whinePh) + Math.sin(TAU * this.whinePh2) * 0.3) * spl * spl * W.amount * (0.35 + 0.65 * load) * 0.6;
        // blow-off: sharp lift while spooled
        if (this.loadSlow - load > 0.3 && spl > 0.35 && this.bovArmed <= 0 && W.bov > 0) { this.bovEnv = W.bov * spl; this.bovF = 3800; this.bovArmed = 1.2; }
        if (this.bovArmed > 0) this.bovArmed -= dt;
        if (this.bovEnv > 0.001) {
          this.bovEnv *= 1 - dt / 0.28; this.bovF += (1400 - this.bovF) * dt * 5;
          if ((i & 63) === 0) this.bovBp.set('bp', this.bovF, 1.2, 0, sr);
          whine += this.bovBp.run(rng.bip()) * this.bovEnv * 1.6;
        }
      } else if (W.type === 'super' || W.type === 'gear') {
        var sf = rps * W.ratio;
        this.whinePh += sf * dt; if (this.whinePh > 1) this.whinePh -= 1;
        this.whinePh2 += sf * 2.0 * dt; if (this.whinePh2 > 1) this.whinePh2 -= 1;
        var sAmp = W.amount * (W.type === 'super' ? (0.3 + 0.7 * load) : 0.6) * Math.pow(clamp(rpmN + 0.2, 0, 1), 0.7);
        whine = (Math.sin(TAU * this.whinePh) * 0.8 + Math.sin(TAU * this.whinePh2) * 0.3 + this.noiseBp.run(rng.bip()) * 0.25) * sAmp * 0.5;
      } else if (W.type === 'prop') {
        var bf = rps * W.ratio; // blade pass frequency
        this.whinePh += bf * dt; if (this.whinePh > 1) this.whinePh -= 1;
        var chop = 0.5 + 0.5 * Math.sin(TAU * this.whinePh);
        whine = (this.noiseLp.run(rng.bip()) * 2.2 * chop + Math.sin(TAU * this.whinePh) * 0.12) * W.amount * (0.4 + 0.6 * load);
      }
      var click = (p.clatter > 0) ? this.clickHp.run(clickSum) : 0;
      mid = toneSig + intake + whine + click;
      // pipes (stereo), with a little tone bleeding into the exhaust
      var pa = this.pipeA.run(exA + toneSig * 0.25);
      var pb = this.pipeB.run(exB + toneSig * 0.25);
      pa = this.hpA.run(pa); pb = this.hpB.run(pb);
      l = pa + pb * 0.35 + mid; r = pb + pa * 0.35 + mid;
      // sub: crank-locked sine stack (half-order through 8th order) so that whichever
      // component sits in the 30-110 Hz "seat" band carries the weight at any rpm,
      // plus the low-passed pressure puffs of the pulses themselves.
      if (this.subAmt > 0) {
        var sh = this.subHarm, f0ph = this.crank; // crank revolutions within the cycle
        this.subPh += rps * 0.5 * dt; if (this.subPh > 1) this.subPh -= 1;
        var ss = Math.sin(TAU * this.subPh) * this.subHalf;
        var so = this.subOrders;
        ss += Math.sin(TAU * f0ph * so[0]) * sh[0];
        ss += Math.sin(TAU * f0ph * so[1]) * sh[1];
        ss += Math.sin(TAU * f0ph * so[2]) * sh[2];
        ss += Math.sin(TAU * f0ph * so[3]) * (sh[3] || 0);
        ss *= (0.35 + 0.65 * load) * this.subAmt * 0.5;
        if (rps < 0.5) ss = 0;
        puffExc = this.puffLp.run(puffSum);
        sub = ss + puffExc * 0.9 * this.subAmt;
      }
    }

    // ---- seat thump (fixed Hz, engine-rhythm modulated) --------------------
    if (this.seatAmt > 0) {
      this.seatPh += this.seatHz * dt; if (this.seatPh > 1) this.seatPh -= 1;
      var thump = puffExc * 3; if (thump > 1) thump = 1; if (thump < 0) thump = 0;
      var seatEnv = (0.22 + 0.78 * load) * (fam === 'piston' ? (0.5 + 0.5 * thump) : 1);
      if (fam === 'piston' && rpm < 30) seatEnv = 0;
      sub += Math.sin(TAU * this.seatPh) * this.seatAmt * seatEnv * 0.55;
    }
    // ---- bus processing ------------------------------------------------
    for (k = 0; k < 3; k++) { l = this.eqA[k].run(l); r = this.eqB[k].run(r); }
    l = this.lpA.run(l); r = this.lpB.run(r);
    var drive = p.drive || 1.3;
    var blast = 1 + 0.45 * load * load; // full throttle is audibly louder than cruise (calibration is done at full load)
    l = sat(l * blast, drive); r = sat(r * blast, drive);
    var sb = this.subHp.run(this.subLp2.run(this.subLp1.run(this.seatPk.run(sub)))) * this.subGain;
    sb = sat(sb * (1 + 0.3 * load * load), 0.9);
    l = (l + sb) * vol; r = (r + sb) * vol;
    this.limiter.run(l, r, out2);
    l = out2[0]; r = out2[1];
    outL[i] = l; outR[i] = r;
    var al = Math.abs(l); if (al > peak) peak = al;
    meter += l * l;
  }
  // denormal / NaN guard: if anything went bad, hard reset state rather than spew noise
  if (!(meter === meter) || meter === Infinity) { this.panic(); outL.fill(0); outR.fill(0); meter = 0; peak = 0; }
  this.meter = Math.sqrt(meter / n); this.meterPeak = peak;
};

EngineCore.prototype.fireCrackle = function (popMix) {
  var q = null, i;
  for (i = 0; i < MAX_PULSES; i++) if (!this.pulses[i].on) { q = this.pulses[i]; break; }
  if (!q) return;
  var rng = this.rng;
  q.on = true; q.t = 0; q.amp = 0.15 + rng.next() * 0.45 * popMix; q.f = 120 + rng.next() * 200; q.ph = 0;
  q.env = 1; q.dEnv = Math.exp(-this.dt / 0.012); q.envN = 1; q.dEnvN = Math.exp(-this.dt / 0.004);
  q.att = 1 / 0.0004; q.noise = 1; q.puff = 0.3; q.tone = 0.2; q.click = 0; q.clickEnv = 0;
  q.pan = rng.next() < 0.5 ? 0 : 1; q.end = 0.08;
};

EngineCore.prototype.panic = function () {
  var i;
  this.pipeA.clear(); this.pipeB.clear();
  var fs = [this.hpA, this.hpB, this.lpA, this.lpB, this.subLp1, this.subLp2, this.subHp, this.puffLp, this.intakeBp, this.intakeBp2, this.clickHp, this.bovBp, this.whineLp, this.noiseLp, this.noiseLp2, this.noiseBp, this.noiseBp2, this.turbLp, this.turbLp2, this.turbBp, this.turbBp2, this.turbHp, this.seatPk];
  for (i = 0; i < fs.length; i++) fs[i].reset();
  for (i = 0; i < 3; i++) { this.eqA[i].reset(); this.eqB[i].reset(); }
  for (i = 0; i < MAX_PULSES; i++) this.pulses[i].on = false;
  this.limiter.env = 1; this.limiter.bufL.fill(0); this.limiter.bufR.fill(0);
  this.spool = 0; this.bovEnv = 0; this.panics = (this.panics || 0) + 1; // control inputs (rpmS/loadS) are deliberately kept
};

/* ------------------------------------------------------------------------
   Worklet glue (only defined when running inside an AudioWorkletGlobalScope)
   ------------------------------------------------------------------------ */
if (typeof AudioWorkletProcessor !== 'undefined' && typeof registerProcessor === 'function') {
  class GhostPistonProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'rpm', defaultValue: 800, minValue: 0, maxValue: 20000, automationRate: 'k-rate' },
        { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'sub', defaultValue: 1, minValue: 0, maxValue: 2, automationRate: 'k-rate' },
        { name: 'vol', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
      ];
    }
    constructor(options) {
      super();
      var sr = (options && options.processorOptions && options.processorOptions.sampleRate) || sampleRate;
      this.core = new EngineCore(sr);
      this.frames = 0;
      var self = this;
      this.port.onmessage = function (ev) {
        var m = ev.data || {};
        if (m.type === 'preset' && m.preset) self.core.setPreset(m.preset);
        else if (m.type === 'panic') self.core.panic();
      };
    }
    process(inputs, outputs, params) {
      var out = outputs[0]; if (!out || out.length === 0) return true;
      var L = out[0], R = out[1] || out[0];
      this.core.render(L, R, L.length, params.rpm[0], params.load[0], params.sub[0], params.vol[0]);
      if (++this.frames >= 6) { this.frames = 0; this.port.postMessage({ type: 'meter', rms: this.core.meter, peak: this.core.meterPeak, gr: this.core.limiter.gr }); }
      return true;
    }
  }
  registerProcessor('ghost-piston', GhostPistonProcessor);
}
