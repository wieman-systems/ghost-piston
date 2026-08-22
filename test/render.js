// Offline DSP test harness: renders every engine through scripted scenarios,
// checks peak/RMS/NaN/CPU, measures bass share, writes WAVs + spectrogram PNGs.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const ROOT = path.join(__dirname, '..');
const OUT = path.join(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

const SR = 48000;
const dspCode = fs.readFileSync(path.join(ROOT, 'src', 'dsp.js'), 'utf8');
const presetCode = fs.readFileSync(path.join(ROOT, 'src', 'presets.js'), 'utf8');
const EngineCore = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', dspCode + '\n;return EngineCore;')(undefined, undefined, SR);
const ENGINES = new Function(presetCode + '\n;return ENGINES;')();

// ---------------------------------------------------------------- helpers
function wav(file, L, R) {
  const n = L.length, buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SR, 24); buf.writeUInt32LE(SR * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4); buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4); }
  fs.writeFileSync(file, buf);
}
function fft(re, im) { // in-place radix-2
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j], ui = im[i + j], vr = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci, vi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ur + vr; im[i + j] = ui + vi; re[i + j + len / 2] = ur - vr; im[i + j + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}
function spectrum(sig, start, N) {
  const re = new Float64Array(N), im = new Float64Array(N);
  for (let i = 0; i < N; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); re[i] = (sig[start + i] || 0) * w; }
  fft(re, im);
  const mag = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) mag[i] = re[i] * re[i] + im[i] * im[i];
  return mag;
}
function bandShare(sig, start, N, lo, hi) {
  const m = spectrum(sig, start, N); let tot = 0, band = 0;
  for (let i = 1; i < m.length; i++) { const f = i * SR / N; tot += m[i]; if (f >= lo && f < hi) band += m[i]; }
  return tot > 0 ? band / tot : 0;
}
function png(file, w, h, rgb) { // minimal PNG encoder (RGB8)
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; rgb.copy(raw, y * (w * 3 + 1) + 1, y * w * 3, (y + 1) * w * 3); }
  const crcTable = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  const crc = (b) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32LE; len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}
function spectrogram(file, sig, maxHz) {
  const N = 4096, hop = 768, frames = Math.floor((sig.length - N) / hop), bins = Math.floor(maxHz / (SR / N)), SY = 3;
  const w = frames, h = bins * SY, rgb = Buffer.alloc(w * h * 3);
  const mags = []; let gmax = -1e9;
  for (let f = 0; f < frames; f++) { const m = spectrum(sig, f * hop, N); const db = new Float64Array(bins); for (let b = 0; b < bins; b++) { db[b] = 10 * Math.log10(m[b] + 1e-14); if (db[b] > gmax) gmax = db[b]; } mags.push(db); }
  for (let f = 0; f < frames; f++) for (let b = 0; b < bins; b++) {
    const v = Math.max(0, Math.min(1, (mags[f][b] - gmax + 75) / 75));
    for (let k = 0; k < SY; k++) { const y = h - 1 - (b * SY + k), o = (y * w + f) * 3; rgb[o] = Math.round(255 * Math.min(1, v * 1.5)); rgb[o + 1] = Math.round(255 * Math.max(0, v - 0.4) * 1.66); rgb[o + 2] = Math.round(255 * Math.max(0, 0.45 - Math.abs(v - 0.45)) * 1.5); }
  }
  png(file, w, h, rgb);
}

// ---------------------------------------------------------------- scenario: a scripted drive
// returns [{t, rpm, load}] keyframes (linear interpolation)
function driveScript(p) {
  const idle = p.idle, red = p.redline, k = [];
  let t = 0;
  const add = (dt, rpm, load) => { t += dt; k.push({ t, rpm, load }); };
  k.push({ t: 0, rpm: idle, load: 0.04 });
  add(2.0, idle, 0.04);                                  // idle
  const gears = p.gears.length > 1 ? 3 : 1;
  for (let g = 0; g < gears; g++) {                      // full-throttle pulls with upshifts
    add(0.05, g === 0 ? idle + (red - idle) * 0.15 : red * 0.62, 0.95);
    add(1.6 + g * 0.5, red * 0.97, 0.95);
    if (g < gears - 1) { add(0.12, red * 0.62, 0.05); }
  }
  add(0.3, red * 0.55, 0.3); add(2.0, red * 0.5, 0.3);    // cruise
  add(0.2, red * 0.5, 0.0); add(2.5, idle * 1.6 + 200, 0.0); // overrun / decel with pops
  add(0.6, idle, 0.04); add(1.5, idle, 0.04);            // back to idle
  return k;
}
function renderScript(core, keys, extraSec) {
  const dur = keys[keys.length - 1].t + (extraSec || 0), n = Math.ceil(dur * SR);
  const L = new Float32Array(n), R = new Float32Array(n);
  const B = 128; let ki = 0;
  const t0 = process.hrtime.bigint();
  for (let s = 0; s < n; s += B) {
    const t = s / SR;
    while (ki < keys.length - 2 && keys[ki + 1].t <= t) ki++;
    const a = keys[ki], b = keys[Math.min(ki + 1, keys.length - 1)];
    const f = b.t > a.t ? Math.max(0, Math.min(1, (t - a.t) / (b.t - a.t))) : 1;
    const rpm = a.rpm + (b.rpm - a.rpm) * f, load = a.load + (b.load - a.load) * f;
    const len = Math.min(B, n - s);
    const l = L.subarray(s, s + len), r = R.subarray(s, s + len);
    core.render(l, r, len, rpm, load, 1.0, 1.0);
  }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  return { L, R, cpu: ms / (n / SR) / 10 }; // % of one core
}
function stats(L, R) {
  let peak = 0, sum = 0, nan = 0;
  for (let i = 0; i < L.length; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a !== a || b !== b) nan++; if (a > peak) peak = a; if (b > peak) peak = b; sum += L[i] * L[i]; }
  return { peak, rms: Math.sqrt(sum / L.length), nan };
}

// ---------------------------------------------------------------- run
const only = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (process.argv.includes('--cal')) {
  // iterate each preset's gain until the full-load pull sits at the target RMS
  const TARGET = 0.2; const cal = {};
  for (const p of ENGINES) {
    let g = p.gain || 1;
    for (let it = 0; it < 4; it++) {
      const core = new EngineCore(SR); core.setPreset(Object.assign({}, p, { gain: g }));
      const { L } = renderScript(core, driveScript(p), 0.2);
      let s = 0; const a = Math.round(2.6 * SR), b = Math.round(3.6 * SR); for (let i = a; i < b; i++) s += L[i] * L[i];
      const rms = Math.sqrt(s / (b - a));
      g *= Math.pow(TARGET / rms, 0.85);
    }
    cal[p.id] = +(g / (p.gain || 1)).toFixed(3);
    console.log(p.id, '→ gain ×', cal[p.id]);
  }
  fs.writeFileSync(path.join(OUT, 'cal.json'), JSON.stringify(cal, null, 1));
  process.exit(0);
}
const rows = [];
for (const p of ENGINES) {
  if (only && p.id !== only) continue;
  const core = new EngineCore(SR);
  core.setPreset(p);
  // fire-rate probe: fires per crank revolution must equal cyl / cycleRevs (piston family)
  let fireRate = '-';
  if (core.preset.family === 'piston') {
    const probe = new EngineCore(SR); probe.setPreset(p); let fires = 0; const of = probe.fire.bind(probe); probe.fire = function () { fires++; return of.apply(probe, arguments); };
    const rpmP = Math.max(p.idle, 100) + (p.redline - Math.max(p.idle, 100)) * 0.5, secs = 3; const l = new Float32Array(128), r = new Float32Array(128);
    for (let b = 0; b < Math.round(SR / 128); b++) probe.render(l, r, 128, rpmP, 0.6, 1, 1); fires = 0; // 1 s warm-up so the rpm smoother has settled
    for (let b = 0; b < Math.round(secs * SR / 128); b++) probe.render(l, r, 128, rpmP, 0.6, 1, 1);
    const revs = rpmP / 60 * secs; const expect = core.cyl / core.cycleRevs; fireRate = (fires / revs / expect).toFixed(3);
  }
  const keys = driveScript(p);
  const { L, R, cpu } = renderScript(core, keys, 0.2);
  const st = stats(L, R);
  st.panics = core.panics || 0;
  // bass share during the first pull (t ≈ 3.0 s) and at idle (t ≈ 1.0 s)
  const N = 8192;
  const bassPull = bandShare(L, Math.round(3.0 * SR), N, 20, 120);
  const bassIdle = bandShare(L, Math.round(1.0 * SR), N, 20, 120);
  const hiPull = bandShare(L, Math.round(3.0 * SR), N, 2000, 20000);
  const b45 = bandShare(L, Math.round(3.0 * SR), N, 38, 52), b45i = bandShare(L, Math.round(1.0 * SR), N, 38, 52);
  // loudness at idle vs pull
  const seg = (t0, t1) => { let s = 0; const a = Math.round(t0 * SR), b = Math.round(t1 * SR); for (let i = a; i < b; i++) s += L[i] * L[i]; return 20 * Math.log10(Math.sqrt(s / (b - a)) + 1e-9); };
  const idleDb = seg(0.5, 1.9), pullDb = seg(2.6, 3.6);
  rows.push({ id: p.id, peak: st.peak.toFixed(3), rms: st.rms.toFixed(3), nan: st.nan, panics: st.panics, fire: fireRate, cpu: cpu.toFixed(1) + '%', idleDb: idleDb.toFixed(1), pullDb: pullDb.toFixed(1), bassIdle: (bassIdle * 100).toFixed(0) + '%', bassPull: (bassPull * 100).toFixed(0) + '%', hz45idle: (b45i * 100).toFixed(0) + '%', hz45pull: (b45 * 100).toFixed(0) + '%', hiPull: (hiPull * 100).toFixed(0) + '%' });
  wav(path.join(OUT, p.id + '.wav'), L, R);
  if (process.argv.includes('--spec')) spectrogram(path.join(OUT, p.id + '.png'), L, 1500);
}
console.table(rows);
const bad = rows.filter((r) => r.nan > 0 || r.panics > 0 || parseFloat(r.peak) > 0.96 || (r.fire !== '-' && Math.abs(parseFloat(r.fire) - 1) > 0.03));
if (bad.length) { console.error('FAILURES:', bad.map((b) => b.id).join(', ')); process.exit(1); }
console.log('OK — all engines render clean (no NaN, no panics, fire-rate exact, peak ≤ 0.96)');
