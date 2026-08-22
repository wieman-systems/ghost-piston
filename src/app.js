/* GHOST PISTON — app layer: audio host, vehicle model, GPS + heading, motion FX, HUD, UI. */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));
  const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
  const MPH = 2.2369362921, KMH = 3.6;
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };
  const num = (k, d, lo, hi) => { const v = Number(LS.get(k, d)); return Number.isFinite(v) ? clamp(v, lo, hi) : d; };
  const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const REDUCED = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ---------------------------------------------------------------- state
  const S = {
    ctx: null, node: null, core: null, master: null, fallback: false, running: false, started: false, sleeping: false, stopT: 0,
    preset: null, userPresets: [],
    units: LS.get('gp.units', 'mph') === 'kmh' ? 'kmh' : 'mph',
    volume: num('gp.vol', 0.75, 0, 1), bass: num('gp.bass', 1.0, 0, 2),
    source: LS.get('gp.source', 'gps') === 'manual' ? 'manual' : 'gps',
    fxOn: LS.get('gp.fx', true) !== false, autoWarp: LS.get('gp.autowarp', false) === true, warp: false, warpSince: 0,
    speed: 0, manualTarget: 0, prevSpeed: 0, accel: 0, prevAccel: 0,
    gps: { ok: false, speed: 0, t: 0, fixT: 0, acc: 0, err: null, last: null, watching: false, denied: false, aFix: 0, heading: null, headT: 0, headFixT: 0, yaw: 0, lockToast: false, gaps: [], period: 1, lastV: 0 },
    rpm: 800, load: 0, gear: 0, shifting: 0, shiftDir: 0, lastShift: 0, revHeld: false, wobble: 0, simT: 0,
    lat: 0, yaw: 0, stillSince: 0, controlsUntil: 0, driving: false,
    fx: { lon: 0, lat: 0, spd: 0, tiltX: 0, tiltY: 0, shiftFlash: 0, streaks: [], grid: 0 },
    trip: null, wake: null, meter: { rms: 0, peak: 0, gr: 1 },
    lastSim: 0, lastUi: 0, uiTimer: 0
  };
  const VEH = { mass: 1900, crr: 0.010, cda: 0.60, rho: 1.2, eff: 0.90, regen: 0.65, regenCap: 60000, aux: 400, whPerGal: 33705 };
  function newTrip() { return { dist: 0, time: 0, moving: 0, max: 0, wh: 0, eco: 100, started: performance.now() }; }
  S.trip = newTrip();

  // ---------------------------------------------------------------- preset hygiene
  const BAD_KEYS = ['__proto__', 'constructor', 'prototype'];
  const SECTIONS = ['pulse', 'pipe', 'tone', 'sub', 'intake', 'whine'];
  function fin(v, d, lo, hi) { v = Number(v); return Number.isFinite(v) ? clamp(v, lo, hi) : d; }
  function plain(o) { const out = {}; for (const k in o) { if (BAD_KEYS.includes(k)) continue; out[k] = o[k]; } return out; }
  /* Takes anything (import JSON, stale localStorage) and returns a preset the DSP can never choke on, or null. */
  function sanitizePreset(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const src = {};
    for (const k in raw) {
      if (BAD_KEYS.includes(k)) continue;
      const v = raw[k];
      if (SECTIONS.includes(k)) { if (v && typeof v === 'object' && !Array.isArray(v)) src[k] = plain(v); }
      else src[k] = v;
    }
    const q = deepMerge(ENGINE_BASE, src);
    STUDIO.forEach((d) => { if (!d.k) return; setPath(q, d.k, fin(getPath(q, d.k), getPath(ENGINE_BASE, d.k), d.min, d.max)); });
    const EXTRA = [['pulse.noiseDecay', 0.5, 200], ['pulse.tone', 0, 2], ['pipe.detune', 0, 0.5], ['tone.vib', 0, 1], ['sub.half', 0, 2], ['whine.fmin', 1, 20000], ['whine.fmax', 1, 20000], ['whine.ratio', 0.05, 200]];
    EXTRA.forEach(([k, lo, hi]) => setPath(q, k, fin(getPath(q, k), getPath(ENGINE_BASE, k), lo, hi)));
    q.family = ['piston', 'ev', 'turbine', 'warp'].includes(q.family) ? q.family : 'piston';
    q.cyl = Math.round(clamp(q.cyl, 1, 24)); q.stroke = q.stroke === 2 ? 2 : 4;
    if (q.redline <= q.idle + 200) q.redline = q.idle + 1000;
    const arrNum = (a, n, d, lo, hi) => (Array.isArray(a) && a.length && a.every((x) => Number.isFinite(x) && x >= lo && x <= hi)) ? a.slice(0, n) : d;
    q.gears = arrNum(q.gears, 10, ENGINE_BASE.gears.slice(), 0.5, 2000);
    q.tone.harm = arrNum(q.tone.harm, 16, ENGINE_BASE.tone.harm.slice(), 0, 2);
    q.sub.harm = arrNum(q.sub.harm, 4, ENGINE_BASE.sub.harm.slice(), 0, 2);
    if (q.sub.orders != null) { const o = arrNum(q.sub.orders, 4, null, 0.25, 64); if (o && o.length === 4) q.sub.orders = o; else delete q.sub.orders; }
    q.banks = (Array.isArray(q.banks) && q.banks.length === q.cyl && q.banks.every((x) => x === 0 || x === 1 || x === 2)) ? q.banks.slice() : null;
    q.angles = (Array.isArray(q.angles) && q.angles.length === q.cyl && q.angles.every((x) => Number.isFinite(x) && x >= 0 && x < 1)) ? q.angles.slice() : null;
    const eqIn = Array.isArray(q.eq) ? q.eq : [];
    q.eq = [0, 1, 2].map((i) => { const b = ENGINE_BASE.eq[i], o = (eqIn[i] && typeof eqIn[i] === 'object') ? eqIn[i] : {}; return { f: fin(o.f, b.f, 20, 16000), q: fin(o.q, b.q, 0.1, 10), g: fin(o.g, b.g, -12, 12) }; });
    q.whine.type = ['none', 'turbo', 'super', 'gear', 'prop', 'ev', 'turbine', 'warp'].includes(q.whine.type) ? q.whine.type : 'none';
    q.name = String(q.name || 'Custom').slice(0, 40); q.tag = String(q.tag || '').slice(0, 120); q.layout = String(q.layout || 'custom').slice(0, 24);
    q.color = HEX.test(String(q.color)) ? String(q.color) : '#8a94a6';
    q.id = (typeof q.id === 'string' && /^user-[a-z0-9]+$/.test(q.id)) ? q.id : ('user-' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36));
    q.builtin = false;
    return q;
  }
  function loadUserPresets() {
    const raw = LS.get('gp.user', []);
    const list = (Array.isArray(raw) ? raw : []).map(sanitizePreset).filter(Boolean);
    const seen = new Set();
    return list.filter((p) => { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
  }
  function allPresets() { return ENGINES.concat(S.userPresets); }
  function findPreset(id) { return allPresets().find((p) => p && p.id === id) || ENGINES[0]; }
  function cruiseGear(p) { // highest gear that keeps rpm above the downshift threshold at the current speed
    const gears = p.gears || [100], mph = S.speed * MPH, thr = Math.max(p.idle * 1.8, p.redline * 0.2) * 1.15;
    let gi = gears.length - 1; while (gi > 0 && mph * gears[gi] < thr) gi--; return gi;
  }
  function setPreset(p, opts) {
    S.preset = deepClone(p);
    S.gear = cruiseGear(S.preset); S.shifting = 0; S.lastShift = S.simT;
    if (!(S.rpm >= p.idle)) S.rpm = p.idle;
    sendPreset();
    buildTach(); buildGearStrip();
    $('#engine-name').textContent = p.name;
    $('#engine-layout').textContent = p.layout || '';
    const accent = HEX.test(String(p.color)) ? p.color : '#ff6a00';
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent-ink', luminance(accent) > 0.35 ? '#0b0d12' : '#f2f4f7');
    $('#start-sub').textContent = p.name + ' · ' + (p.layout || '') + ' · ' + (S.source === 'gps' ? 'GPS speed' : 'slider mode');
    if (!(opts && opts.silent)) LS.set('gp.preset', p.id);
  }
  function luminance(hex) {
    let h = hex.slice(1); if (h.length < 6) h = h.split('').map((c) => c + c).join('');
    const c = [0, 2, 4].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function sendPreset() {
    if (!S.preset) return;
    if (S.node && !S.fallback) S.node.port.postMessage({ type: 'preset', preset: S.preset });
    else if (S.core) S.core.setPreset(S.preset);
  }

  // ---------------------------------------------------------------- audio host
  function dspSource() { return document.getElementById('dsp-src').textContent; }
  function makeFallback(ctx) {
    const factory = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', dspSource() + '\n;return EngineCore;');
    const Core = factory(undefined, undefined, ctx.sampleRate);
    S.core = new Core(ctx.sampleRate);
    const sp = ctx.createScriptProcessor(2048, 0, 2);
    sp.onaudioprocess = (e) => {
      const L = e.outputBuffer.getChannelData(0), R = e.outputBuffer.getChannelData(1);
      S.core.render(L, R, L.length, S.rpm, S.load, S.bass, 1);
      S.meter = { rms: S.core.meter, peak: S.core.meterPeak, gr: S.core.limiter.gr };
    };
    S.fallback = true;
    return sp;
  }
  async function startAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) throw new Error('Web Audio is not supported in this browser');
    if (navigator.audioSession) { try { navigator.audioSession.type = 'playback'; } catch (e) { } } // iOS: ignore the silent switch
    let ctx;
    try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { ctx = new AC(); }
    S.ctx = ctx;
    try { await ctx.resume(); } catch (e) { /* resumed on next gesture */ }
    const master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination); S.master = master;
    let node = null;
    if (ctx.audioWorklet && typeof AudioWorkletNode === 'function') {
      try {
        const url = URL.createObjectURL(new Blob([dspSource()], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(url);
        node = new AudioWorkletNode(ctx, 'ghost-piston', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { sampleRate: ctx.sampleRate } });
        node.port.onmessage = (ev) => { const m = ev.data; if (m && m.type === 'meter') S.meter = m; };
        node.onprocessorerror = () => { // a dead worklet is silently dead forever: swap in the main-thread engine
          try { node.disconnect(); } catch (e) { }
          const sp = makeFallback(ctx); sp.connect(master); S.node = sp; sendPreset(); updateStatus();
        };
        S.fallback = false;
      } catch (e) { console.warn('AudioWorklet unavailable, using fallback:', e); node = null; }
    }
    if (!node) node = makeFallback(ctx);
    node.connect(master);
    S.node = node;
    sendPreset();
    setParam('sub', S.bass);
    master.gain.setTargetAtTime(S.volume, ctx.currentTime, 0.35);
    S.running = true;
  }
  function setParam(name, v) {
    if (!S.node || S.fallback || !Number.isFinite(v)) return;
    const p = S.node.parameters.get(name); if (p) p.value = v;
  }
  function pushAudioParams() { if (S.running) { setParam('rpm', S.rpm); setParam('load', S.load); } }
  function setVolume(v, quiet) {
    S.volume = clamp(v, 0, 1); LS.set('gp.vol', S.volume);
    if (S.master && S.ctx && !S.sleeping) S.master.gain.setTargetAtTime(S.volume, S.ctx.currentTime, 0.05);
    if (!quiet) toast('Volume ' + Math.round(S.volume * 100) + '%');
  }
  function setBass(v) { S.bass = clamp(v, 0, 2); LS.set('gp.bass', S.bass); setParam('sub', S.bass); }
  function stopAudio() {
    if (!S.ctx) return;
    S.running = false;
    S.master.gain.setTargetAtTime(0, S.ctx.currentTime, 0.1);
    clearTimeout(S.stopT);
    S.stopT = setTimeout(() => { if (S.ctx && !S.running && S.ctx.state === 'running') S.ctx.suspend(); }, 400);
  }
  async function resumeAudio() {
    if (!S.ctx) return;
    clearTimeout(S.stopT);
    try { await S.ctx.resume(); } catch (e) { }
    S.running = true; S.sleeping = false;
    S.master.gain.setTargetAtTime(S.volume, S.ctx.currentTime, 0.3);
  }
  function sleepAudio(on) { // long park: fade out, wake on motion (context stays alive so no gesture is needed)
    if (!S.ctx || !S.running || S.sleeping === on) return;
    S.sleeping = on;
    S.master.gain.setTargetAtTime(on ? 0 : S.volume, S.ctx.currentTime, on ? 2.5 : 0.4);
    toast(on ? 'Engine sleeping — wakes when you move' : 'Engine awake', 2500);
    updateStatus();
  }

  // ---------------------------------------------------------------- GPS + heading
  function haversine(a, b) {
    const R = 6371000, toR = Math.PI / 180;
    const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }
  function bearing(a, b) {
    const toR = Math.PI / 180, y = Math.sin((b.lon - a.lon) * toR) * Math.cos(b.lat * toR);
    const x = Math.cos(a.lat * toR) * Math.sin(b.lat * toR) - Math.sin(a.lat * toR) * Math.cos(b.lat * toR) * Math.cos((b.lon - a.lon) * toR);
    return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  }
  function wrapDeg(d) { while (d > 180) d -= 360; while (d < -180) d += 360; return d; }
  function dropToSlider(msg) {
    S.source = 'manual';
    updateStatus(); if (msg) toast(msg, 4000);
  }
  /* One accepted fix. Exposed as S._gpsFix for testing. */
  function onFix(lat, lon, speedRaw, headingRaw, accuracy, t) {
    const g = S.gps, now = performance.now();
    const here = { lat, lon, t, acc: accuracy };
    let v = (typeof speedRaw === 'number' && isFinite(speedRaw) && speedRaw >= 0) ? speedRaw : null;
    if (v == null && g.last) { // derive from displacement with a dead-band and a physical clamp
      const dtp = (t - g.last.t) / 1000;
      if (dtp >= 0.8 && dtp < 12 && accuracy < 40 && g.last.acc < 40) {
        const d = haversine(g.last, here);
        v = d < Math.max(2.5, 0.35 * accuracy) ? 0 : Math.min(d / dtp, 80);
        if (g.ok) v = g.speed + clamp(v - g.speed, -8 * dtp, 8 * dtp);
      }
    }
    // heading: the receiver's if it has one while moving, else the track between fixes
    let h = (typeof headingRaw === 'number' && isFinite(headingRaw) && (v == null || v > 1.5)) ? headingRaw : null;
    if (h == null && g.last && (v == null || v > 2) && accuracy < 40 && haversine(g.last, here) > 3) h = bearing(g.last, here);
    if (h != null) { // derivatives use the receiver's timestamps, not our delivery time
      if (g.heading != null && g.headFixT) { const dth = (t - g.headFixT) / 1000; if (dth > 0.2 && dth < 6) g.yaw = clamp(wrapDeg(h - g.heading) / dth, -90, 90); }
      g.heading = h; g.headT = now; g.headFixT = t;
    } else if (v != null && v < 1) { g.yaw = 0; }
    if (v != null && accuracy < 200 && t !== g.fixT) {
      if (g.ok) { g.gaps.push(clamp((t - g.fixT) / 1000, 0.1, 60)); if (g.gaps.length > 8) g.gaps.shift(); const srt = g.gaps.slice().sort((a, b) => a - b); g.period = srt[srt.length >> 1]; }
      g.lastV = v;
      const dtf = g.ok ? clamp((t - g.fixT) / 1000, 0.2, 10) : 1;
      g.aFix = g.ok ? clamp((v - g.speed) / dtf, -6, 6) : 0;
      g.speed = v; g.t = now; g.fixT = t;
      if (!g.ok) { g.ok = true; if (!g.lockToast) { g.lockToast = true; toast('GPS locked — engine is live', 2200); } }
    }
    g.last = here; g.acc = accuracy; g.err = null;
  }
  // how long a fix stays trustworthy: 3× the receiver's own cadence, never under 8 s
  function staleSec() { return clamp(S.gps.period * 3, 8, 30); }
  function startGps() {
    const g = S.gps;
    if (g.watching) return;
    if (!('geolocation' in navigator)) { g.err = 'unsupported'; if (S.source === 'gps') dropToSlider('No GPS in this browser — slider mode'); return; }
    if (!window.isSecureContext) { g.err = 'insecure'; if (S.source === 'gps') dropToSlider('GPS needs an https:// address — slider mode for now'); return; }
    g.watching = true;
    navigator.geolocation.watchPosition((pos) => {
      const c = pos.coords;
      onFix(c.latitude, c.longitude, c.speed, c.heading, c.accuracy, pos.timestamp || Date.now());
    }, (err) => {
      g.err = err.code === 1 ? 'denied' : err.code === 2 ? 'unavailable' : 'timeout';
      if (err.code === 1) g.denied = true;
      if (err.code !== 3 && S.source === 'gps' && !g.ok) dropToSlider(err.code === 1 ? 'GPS permission denied — slider mode' : 'No GPS here — slider mode');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  }

  // ---------------------------------------------------------------- wake lock
  async function keepAwake() {
    if (!('wakeLock' in navigator)) return;
    try {
      S.wake = await navigator.wakeLock.request('screen');
      S.wake.addEventListener('release', () => { S.wake = null; updateStatus(); });
    } catch (e) { S.wake = null; }
    updateStatus();
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.started) { keepAwake(); if (S.ctx && S.ctx.state !== 'running' && S.running) S.ctx.resume().catch(() => { }); }
  });

  // ---------------------------------------------------------------- vehicle model
  function simStep(dt) {
    const p = S.preset; if (!p) return;
    S.simT += dt; const now = S.simT;
    const g = S.gps;
    const gpsAge = g.ok ? (performance.now() - g.t) / 1000 : 1e9;
    // 1. speed source ------------------------------------------------
    let target = 0;
    if (S.source === 'manual') {
      target = S.manualTarget;
      const accelCap = 4.6 * clamp(1 - S.speed / 62, 0.22, 1), brakeCap = 5.5;
      S.speed += clamp(target - S.speed, -brakeCap * dt, accelCap * dt);
      if (S.speed < 0.25 && target < 0.25) S.speed = 0;
      const aRaw = (S.speed - S.prevSpeed) / dt;
      S.prevAccel = S.accel; S.accel += (aRaw - S.accel) * (1 - Math.exp(-dt / 0.4));
    } else {
      const fresh = Math.max(3, g.period * 2), stale = staleSec();
      if (gpsAge < fresh) { // ramp toward the fix at the fix-to-fix acceleration instead of stepping
        target = g.speed; const rate = Math.abs(g.aFix) + 0.5;
        S.speed += clamp(g.speed - S.speed, -rate * dt, rate * dt);
        S.prevAccel = S.accel; S.accel += (g.aFix - S.accel) * (1 - Math.exp(-dt / (g.aFix > S.accel ? 0.22 : 0.6))); // fast attack: flooring it must land now
      } else if (gpsAge < stale) { target = S.speed; S.prevAccel = S.accel; S.accel *= Math.exp(-dt / 0.8); }
      else { S.speed += (0 - S.speed) * (1 - Math.exp(-dt / 3)); S.prevAccel = S.accel; S.accel *= Math.exp(-dt / 0.8); }
      if (S.speed < 0.25 && target < 0.25) S.speed = 0;
    }
    S.prevSpeed = S.speed;
    const v = S.speed, mph = v * MPH, a = S.accel;
    // lateral: yaw rate from GPS heading (deg/s) → lateral g, decays if headings stop arriving
    const yawIn = (S.source === 'gps' && g.ok && (performance.now() - g.headT) / 1000 < 4 && v > 1.5) ? g.yaw : 0;
    S.yaw += (yawIn - S.yaw) * (1 - Math.exp(-dt / 0.5));
    S.lat = v * (S.yaw * Math.PI / 180) / 9.81;
    // 2. engine load (continuous across the lift-off region) ---------
    const hold = 0.10 + 0.55 * Math.pow(v / 35, 2);
    const w = clamp((a + 0.12) / 0.25, 0, 1), ws = w * w * (3 - 2 * w);
    let load = clamp(hold * (0.25 + 0.75 * ws) + a * (0.5 - 0.08 * ws), 0, 1);
    if (v === 0) load = 0.04;
    // 3. gearbox -----------------------------------------------------
    const gears = p.gears || [100], ng = gears.length;
    const rpmIn = (gi) => mph * gears[gi];
    if (S.shifting > 0) S.shifting -= dt;
    if (v === 0) { S.gear = 0; S.shifting = 0; }
    else if (ng > 1 && S.shifting <= 0 && now - S.lastShift > 0.7) {
      const gi = S.gear;
      const demand = clamp(a / 2.5, 0, 1), sm = demand * demand * (3 - 2 * demand);
      const upThr = p.redline * (0.30 + (p.shiftUp - 0.30) * sm);
      const downThr = Math.max(p.idle * 1.8, p.redline * 0.2);
      if (gi < ng - 1 && rpmIn(gi) > upThr && a > -0.1 && rpmIn(gi + 1) > downThr * 1.15) { S.gear = gi + 1; S.shifting = p.shiftTime; S.shiftDir = 1; S.lastShift = now; S.fx.shiftFlash = 1; }
      else if (gi > 0 && rpmIn(gi) < downThr && rpmIn(gi - 1) < upThr * 0.95) { S.gear = gi - 1; S.shifting = p.shiftTime; S.shiftDir = -1; S.lastShift = now; }
      else if (gi > 0 && load > 0.85 && rpmIn(gi) < p.redline * 0.5 && rpmIn(gi - 1) < p.redline * 0.85) { S.gear = gi - 1; S.shifting = p.shiftTime; S.shiftDir = -1; S.lastShift = now; }
    }
    let rpmTarget = Math.max(p.idle, rpmIn(S.gear));
    if (ng > 1 && mph < 12 && v > 0) rpmTarget = Math.max(rpmTarget, p.idle + load * p.redline * 0.55 * clamp(1 - mph / 12, 0, 1)); // launch slip
    if (S.shifting > 0) {
      if (S.shiftDir > 0) load *= 0.08;
      else load = Math.max(load, S.shifting > p.shiftTime * 0.5 ? 0.55 : 0);
    }
    let rise = 12000, fall = 7000;
    if (v === 0) {
      if (S.revHeld) { rpmTarget = p.redline * 1.03; load = 1; rise = 6500; fall = 6500; }
      else { rpmTarget = p.idle; fall = 3200; load = 0.04; }
    }
    if (rpmTarget <= p.idle + 50 && p.idle > 0) { S.wobble += (Math.random() - 0.5) * 14; S.wobble *= 0.93; rpmTarget += S.wobble * (p.rough * 8 + 0.3); }
    const tau = S.shifting > 0 ? 0.07 : 0.13;
    let next = S.rpm + (rpmTarget - S.rpm) * (1 - Math.exp(-dt / tau));
    next = S.rpm + clamp(next - S.rpm, -fall * dt, rise * dt);
    S.rpm = clamp(next, Math.min(p.idle, rpmTarget), p.redline * 1.04);
    if (v === 0 && S.revHeld && S.rpm > p.redline * 1.005) { S.rpm = p.redline * (0.955 + Math.random() * 0.03); load = 0.05; } // limiter bounce
    if (!Number.isFinite(S.rpm)) S.rpm = p.idle;
    S.load = clamp(load, 0, 1);
    // 4. trip + efficiency ---------------------------------------------
    const T = S.trip;
    T.time += dt;
    if (v > 0.3) { T.moving += dt; T.dist += v * dt; if (mph > T.max) T.max = mph; }
    const F = VEH.crr * VEH.mass * 9.81 + 0.5 * VEH.rho * VEH.cda * v * v;
    const pNet = F * v + VEH.mass * a * v;
    let pBatt = pNet >= 0 ? pNet / VEH.eff : Math.max(-VEH.regenCap, pNet * VEH.regen);
    pBatt += VEH.aux;
    T.wh += pBatt * dt / 3600;
    const harsh = Math.pow(clamp(Math.abs(a) / 3.2, 0, 1), 2);
    const jerk = (a - S.prevAccel) / dt;
    const jerkTerm = Math.pow(clamp(Math.abs(jerk) / 4, 0, 1), 2) * 0.6;
    const speedTerm = clamp((mph - 75) / 25, 0, 1) * 0.5;
    const latTerm = Math.pow(clamp(Math.abs(S.lat) / 0.45, 0, 1), 2) * 0.5;
    const instant = 100 * (1 - clamp(harsh + jerkTerm + speedTerm + latTerm, 0, 1));
    if (v > 0.3 || a > 0.3) T.eco += (instant - T.eco) * (1 - Math.exp(-dt / 12));
    // 5. hands-off housekeeping ----------------------------------------
    const wall = performance.now();
    if (v > 0.5 || S.revHeld) { S.stillSince = wall; if (S.sleeping) sleepAudio(false); }
    else if (!S.stillSince) S.stillSince = wall;
    else if (S.running && !S.sleeping && wall - S.stillSince > 15 * 60 * 1000) sleepAudio(true);
    const drivingNow = mph > 4;
    if (drivingNow !== S.driving) { S.driving = drivingNow; if (drivingNow) S.controlsUntil = wall + 4000; }
    if (S.autoWarp) {
      if (!S.warp && mph > 8) enterWarp(false);
      else if (S.warp && v === 0 && wall - S.stillSince > 4000 && wall - S.warpSince > 5000) exitWarp();
    }
    pushAudioParams();
  }

  // ---------------------------------------------------------------- tachometer + gear strip
  const TACH = { max: 7000, redline: 6500 };
  function polar(cx, cy, r, deg) { const t = (deg - 90) * Math.PI / 180; return [cx + r * Math.cos(t), cy + r * Math.sin(t)]; }
  function arcPath(cx, cy, r, a0, a1) {
    const [x0, y0] = polar(cx, cy, r, a0), [x1, y1] = polar(cx, cy, r, a1);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  const SWEEP = 240, A0 = -120;
  function buildTach() {
    const p = S.preset; if (!p) return;
    TACH.redline = p.redline;
    const step = p.redline >= 12000 ? 2000 : p.redline >= 3000 ? 1000 : p.redline >= 1000 ? 200 : 100;
    TACH.max = Math.ceil(p.redline * 1.07 / step) * step;
    const svg = $('#tach'); const cx = 200, cy = 200, r = 172;
    let html = `<path class="tach-track" d="${arcPath(cx, cy, r, A0, A0 + SWEEP)}"/>`;
    html += `<path class="tach-red" d="${arcPath(cx, cy, r, A0 + SWEEP * (p.redline / TACH.max), A0 + SWEEP)}"/>`;
    html += `<path id="tach-fill" class="tach-fill" d=""/>`;
    for (let v = 0; v <= TACH.max; v += step / 2) {
      const major = v % step === 0; const ang = A0 + SWEEP * (v / TACH.max);
      const [x0, y0] = polar(cx, cy, r - 12, ang), [x1, y1] = polar(cx, cy, r - (major ? 30 : 20), ang);
      html += `<line class="${major ? 'tick' : 'tick minor'}${v >= p.redline ? ' red' : ''}" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>`;
      if (major) { const [tx, ty] = polar(cx, cy, r - 50, ang); const lbl = step >= 1000 ? v / 1000 : v; html += `<text class="tick-lbl${v >= p.redline ? ' red' : ''}" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}">${lbl}</text>`; }
    }
    html += `<g id="needle"><polygon points="200,58 196.5,200 203.5,200"/><circle cx="200" cy="200" r="9"/></g>`;
    svg.innerHTML = html;
    $('#tach-unit').textContent = step >= 1000 ? 'RPM × 1000' : 'RPM';
  }
  function drawTach(rpm) {
    const frac = clamp(rpm / TACH.max, 0, 1), ang = A0 + SWEEP * frac;
    const n = $('#needle'); if (n) n.setAttribute('transform', `rotate(${ang.toFixed(2)} 200 200)`);
    const f = $('#tach-fill'); if (f) f.setAttribute('d', frac > 0.002 ? arcPath(200, 200, 172, A0, ang) : '');
    $('#tach').classList.toggle('shift', rpm > TACH.redline * 0.94);
  }
  function buildGearStrip() {
    const p = S.preset, ng = (p.gears || [100]).length;
    const labels = ['P'].concat(ng > 1 ? Array.from({ length: ng }, (_, i) => String(i + 1)) : ['D']);
    $('#gear').innerHTML = labels.map((l) => `<span>${l}</span>`).join('');
  }
  function drawGearStrip() {
    const spans = $('#gear').children; if (!spans.length) return;
    const p = S.preset, ng = (p.gears || [100]).length;
    const active = S.speed === 0 ? 0 : (ng > 1 ? S.gear + 1 : 1);
    for (let i = 0; i < spans.length; i++) spans[i].classList.toggle('on', i === active);
  }

  // ---------------------------------------------------------------- motion FX
  const FX = { canvas: null, g: null, w: 0, h: 0 };
  function fxInit() {
    FX.canvas = $('#fx'); FX.g = FX.canvas.getContext('2d', { alpha: true });
    const resize = () => { FX.w = FX.canvas.width = Math.round(window.innerWidth); FX.h = FX.canvas.height = Math.round(window.innerHeight); };
    window.addEventListener('resize', resize); resize();
    for (let i = 0; i < 80; i++) S.fx.streaks.push({ a: Math.random() * Math.PI * 2, r: Math.random(), len: 0.05 + Math.random() * 0.12, w: 1 + Math.random() * 1.5, seed: Math.random() });
  }
  function fxFrame(dt) {
    const f = S.fx, mph = S.speed * MPH;
    const lonT = clamp(S.accel / 4, -1, 1), latT = clamp(S.lat / 0.45, -1, 1), spdT = clamp(mph / 90, 0, 1);
    const k = 1 - Math.exp(-dt / 0.22);
    f.lon += (lonT - f.lon) * k; f.lat += (latT - f.lat) * k; f.spd += (spdT - f.spd) * (1 - Math.exp(-dt / 0.6));
    f.shiftFlash *= Math.exp(-dt / 0.12);
    const on = S.fxOn && !REDUCED;
    const root = document.documentElement.style;
    const accelPos = Math.max(0, f.lon), brake = Math.max(0, -f.lon);
    const main = $('#main');
    if (on && !S.warp) main.style.transform = `perspective(1600px) rotateY(${(-f.lat * 5).toFixed(2)}deg) rotateZ(${(-f.lat * 1.6).toFixed(2)}deg) rotateX(${(f.lon * 3.5).toFixed(2)}deg) translate3d(${(f.lat * 14).toFixed(1)}px, ${(-f.lon * 6).toFixed(1)}px, 0) scale(${(1 + accelPos * 0.018).toFixed(4)})`;
    else main.style.transform = '';
    root.setProperty('--glow-l', (Math.max(0, -f.lat) * 0.9).toFixed(3));
    root.setProperty('--glow-r', (Math.max(0, f.lat) * 0.9).toFixed(3));
    root.setProperty('--glow-b', (accelPos * 0.85).toFixed(3));
    root.setProperty('--glow-t', (brake * 0.8).toFixed(3));
    root.setProperty('--flash', (f.shiftFlash * 0.45).toFixed(3));
    root.setProperty('--speed-glow', (6 + accelPos * 40 + f.spd * 10).toFixed(1) + 'px');
    const ball = $('#gdot'); if (ball) ball.style.transform = `translate(${(f.lat * 34).toFixed(1)}px, ${(-f.lon * 34).toFixed(1)}px)`;
    $('#g-lat').textContent = Math.abs(S.lat).toFixed(2); $('#g-lon').textContent = Math.abs(S.accel / 9.81).toFixed(2);
    // canvas: perspective road grid streaming at speed, bending into turns, plus light streaks
    const g = FX.g; if (!g) return;
    g.clearRect(0, 0, FX.w, FX.h);
    if (!on || S.warp) return;
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff6a00';
    const cool = '#4cc9f0';
    const vx = (0.5 + f.lat * 0.18) * FX.w, vy = (0.40 - f.lon * 0.03) * FX.h;
    const energy = f.spd * 0.9 + accelPos * 0.8 + brake * 0.3;
    f.grid += dt * (0.15 + f.spd * 2.8 + accelPos * 1.2);
    const frac = f.grid - Math.floor(f.grid);
    const gridA = 0.05 + energy * 0.22;
    g.lineWidth = 1; g.strokeStyle = accent;
    const rows = 14;
    for (let i = 0; i < rows; i++) {
      const t = (i + frac) / rows; // 0 = horizon, 1 = bottom edge
      const y = vy + (FX.h - vy) * t * t;
      g.globalAlpha = gridA * Math.pow(t, 1.2);
      g.beginPath(); g.moveTo(0, y); g.lineTo(FX.w, y); g.stroke();
    }
    const cols = 12;
    for (let j = 0; j <= cols; j++) {
      const xb = vx + (j / cols - 0.5) * FX.w * 3.2 + f.lat * FX.w * 0.25;
      g.globalAlpha = gridA * 0.8;
      g.beginPath(); g.moveTo(vx, vy); g.lineTo(xb, FX.h); g.stroke();
    }
    g.globalAlpha = 0.35 + energy * 0.5; g.strokeStyle = 'rgba(255,255,255,0.35)';
    g.beginPath(); g.moveTo(0, vy); g.lineTo(FX.w, vy); g.stroke(); // horizon
    if (energy > 0.03) {
      const R = Math.hypot(FX.w, FX.h) * 0.62, dir = brake > 0.35 && f.spd < 0.2 ? -1 : 1;
      g.lineCap = 'round';
      for (const s of f.streaks) {
        s.r += dir * dt * (0.12 + f.spd * 0.9 + accelPos * 1.4) * (0.6 + s.seed);
        if (s.r > 1.15) { s.r = 0.02 + Math.random() * 0.1; s.a = Math.random() * Math.PI * 2; }
        if (s.r < 0.02) { s.r = 1.1; s.a = Math.random() * Math.PI * 2; }
        if (Math.sin(s.a) > 0.1 && s.r < 0.25) continue; // keep the lower centre clear for the speed readout
        const ca = Math.cos(s.a), sa = Math.sin(s.a);
        const r0 = s.r * R, r1 = (s.r + s.len * (0.3 + f.spd * 1.2 + accelPos * 1.5)) * R;
        g.strokeStyle = brake > accelPos + 0.15 ? cool : accent;
        g.globalAlpha = clamp((energy * 0.5) * Math.pow(s.r, 0.8) * (0.5 + s.seed * 0.5), 0, 0.6); g.lineWidth = s.w * (0.5 + f.spd);
        g.beginPath(); g.moveTo(vx + ca * r0, vy + sa * r0); g.lineTo(vx + ca * r1, vy + sa * r1); g.stroke();
      }
    }
    g.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- WARP mode (full-screen star tunnel)
  const WARP = { cv: null, g: null, w: 0, h: 0, stars: [], rings: [], t: 0 };
  function warpInit() {
    WARP.cv = $('#warp-cv'); WARP.g = WARP.cv.getContext('2d', { alpha: false });
    const resize = () => { WARP.w = WARP.cv.width = Math.round(window.innerWidth); WARP.h = WARP.cv.height = Math.round(window.innerHeight); };
    window.addEventListener('resize', resize); resize();
    for (let i = 0; i < 520; i++) WARP.stars.push(newStar(Math.random()));
    for (let i = 0; i < 9; i++) WARP.rings.push({ z: i / 9 });
  }
  function newStar(z) { const a = Math.random() * Math.PI * 2, r = 0.08 + Math.pow(Math.random(), 0.6) * 1.4; return { x: Math.cos(a) * r, y: Math.sin(a) * r, z, pz: z, seed: Math.random() }; }
  function enterWarp(gesture) {
    if (S.warp) return;
    S.warp = true; S.warpSince = performance.now();
    $('#warp').hidden = false; document.body.classList.add('warp');
    WARP.g.fillStyle = '#000'; WARP.g.fillRect(0, 0, WARP.w, WARP.h);
    if (gesture) { try { const fs = document.documentElement.requestFullscreen; if (fs && !document.fullscreenElement) fs.call(document.documentElement).catch(() => { }); } catch (e) { } }
    $('#w-name').textContent = S.preset.name;
  }
  function exitWarp() {
    if (!S.warp) return;
    S.warp = false; $('#warp').hidden = true; document.body.classList.remove('warp');
  }
  function warpFrame(dt) {
    const f = S.fx, g = WARP.g, w = WARP.w, h = WARP.h; if (!g) return;
    const accelPos = Math.max(0, f.lon), brake = Math.max(0, -f.lon);
    const speedW = Math.max(0.03, 0.12 + f.spd * 2.4 + accelPos * 3.2 - brake * 0.5);
    const cx = w * (0.5 + f.lat * 0.14), cy = h * (0.46 - f.lon * 0.03);
    const focal = Math.min(w, h) * 0.95;
    const roll = -f.lat * 0.22, cr = Math.cos(roll), sr = Math.sin(roll);
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#ff6a00';
    const cool = '#4cc9f0';
    // persistence trail: fade the last frame instead of clearing it
    g.globalAlpha = 1; g.fillStyle = 'rgba(0,0,0,' + (0.55 - f.spd * 0.25 - accelPos * 0.15).toFixed(3) + ')'; g.fillRect(0, 0, w, h);
    // tunnel rings
    g.lineWidth = 1;
    for (const r of WARP.rings) {
      r.z -= speedW * dt * 0.35; if (r.z <= 0.02) r.z += 1;
      const rad = focal * 0.18 / r.z; if (rad > Math.max(w, h) * 1.5) continue;
      g.globalAlpha = clamp((1 - r.z) * 0.22 * (0.3 + f.spd + accelPos), 0, 0.5); g.strokeStyle = accent;
      g.beginPath(); g.ellipse(cx, cy, rad, rad * (0.92 + Math.abs(f.lat) * 0.08), roll, 0, Math.PI * 2); g.stroke();
    }
    // stars
    g.lineCap = 'round';
    for (const s of WARP.stars) {
      s.pz = s.z; s.z -= speedW * dt * (0.5 + s.seed * 0.9);
      if (s.z <= 0.015) { const n = newStar(1); s.x = n.x; s.y = n.y; s.z = 1; s.pz = 1; s.seed = n.seed; continue; }
      const rx = s.x * cr - s.y * sr, ry = s.x * sr + s.y * cr;
      const x1 = cx + rx / s.z * focal * 0.5, y1 = cy + ry / s.z * focal * 0.5;
      const x0 = cx + rx / s.pz * focal * 0.5, y0 = cy + ry / s.pz * focal * 0.5;
      if (x1 < -50 || x1 > w + 50 || y1 < -50 || y1 > h + 50) { const n = newStar(1); s.x = n.x; s.y = n.y; s.z = 1; s.pz = 1; continue; }
      const near = 1 - s.z;
      g.globalAlpha = clamp(near * (0.35 + f.spd * 0.6 + accelPos * 0.5) + 0.05, 0, 1);
      g.strokeStyle = brake > accelPos + 0.2 ? cool : (s.seed > 0.72 ? '#ffffff' : accent);
      g.lineWidth = 0.6 + near * near * 3.2;
      g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke();
    }
    // core glow
    const gr = g.createRadialGradient(cx, cy, 0, cx, cy, 90 + f.spd * 220 + accelPos * 160);
    gr.addColorStop(0, 'rgba(255,255,255,' + (0.22 + accelPos * 0.4).toFixed(3) + ')'); gr.addColorStop(0.35, accent + '55'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.globalAlpha = 0.9; g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, 90 + f.spd * 220 + accelPos * 160, 0, Math.PI * 2); g.fill();
    // rpm ring around the core
    const R = Math.min(w, h) * 0.2, a0 = -120 * Math.PI / 180 - Math.PI / 2, sweep = 240 * Math.PI / 180;
    const frac = clamp(S.rpm / TACH.max, 0, 1), rl = clamp(TACH.redline / TACH.max, 0, 1);
    g.globalAlpha = 0.25; g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.5)'; g.beginPath(); g.arc(cx, cy, R, a0, a0 + sweep); g.stroke();
    g.globalAlpha = 0.6; g.strokeStyle = '#ff5c5c'; g.beginPath(); g.arc(cx, cy, R, a0 + sweep * rl, a0 + sweep); g.stroke();
    g.globalAlpha = 1; g.lineWidth = 4; g.strokeStyle = accent; g.shadowColor = accent; g.shadowBlur = 18;
    g.beginPath(); g.arc(cx, cy, R, a0, a0 + sweep * frac); g.stroke(); g.shadowBlur = 0;
    for (let i = 0; i <= 12; i++) { const a = a0 + sweep * i / 12; const ri = i % 2 === 0 ? 14 : 8; g.globalAlpha = 0.5; g.lineWidth = 1; g.strokeStyle = i / 12 >= rl ? '#ff5c5c' : 'rgba(255,255,255,0.6)'; g.beginPath(); g.moveTo(cx + Math.cos(a) * (R + 10), cy + Math.sin(a) * (R + 10)); g.lineTo(cx + Math.cos(a) * (R + 10 + ri), cy + Math.sin(a) * (R + 10 + ri)); g.stroke(); }
    if (f.shiftFlash > 0.04) { g.globalAlpha = f.shiftFlash * 0.35; g.fillStyle = accent; g.fillRect(0, 0, w, h); }
    g.globalAlpha = 1;
    // HUD text
    $('#w-speed').textContent = fmtSpeed(S.speed); $('#w-unit').textContent = unitLbl();
    $('#w-rpm').textContent = Math.round(S.rpm / 10) * 10;
    const p = S.preset, ng = (p.gears || [100]).length;
    $('#w-gear').textContent = S.speed === 0 ? (S.revHeld ? 'N' : 'P') : (ng > 1 ? String(S.gear + 1) : 'D');
    $('#w-g').textContent = Math.abs(S.lat).toFixed(2) + ' g lat · ' + Math.abs(S.accel / 9.81).toFixed(2) + ' g lon';
    $('#w-speed').style.textShadow = '0 0 ' + (10 + accelPos * 50 + f.spd * 20).toFixed(0) + 'px ' + accent;
  }

  // ---------------------------------------------------------------- UI
  function fmtSpeed(ms) { return Math.round(ms * (S.units === 'mph' ? MPH : KMH)); }
  function unitLbl() { return S.units === 'mph' ? 'MPH' : 'KM/H'; }
  function ecoLabel(e) { return e >= 90 ? 'GLIDE' : e >= 75 ? 'SMOOTH' : e >= 55 ? 'SPIRITED' : 'HOOLIGAN'; }
  function fmtTime(s) { s = Math.floor(s); const m = Math.floor(s / 60), h = Math.floor(m / 60); return h ? `${h}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`; }
  function mpge() {
    const T = S.trip, mi = T.dist / 1609.344;
    if (mi < 0.05) return null;
    const whPerMi = T.wh / mi;
    return whPerMi <= 1 ? 999 : Math.min(999, VEH.whPerGal / whPerMi);
  }
  function drawUi() {
    const p = S.preset; if (!p) return;
    drawTach(S.rpm); drawGearStrip();
    $('#rpm-num').textContent = Math.round(S.rpm / 10) * 10;
    $('#speed').textContent = fmtSpeed(S.speed);
    $('#unit').textContent = unitLbl();
    const power = S.speed > 0 || S.revHeld ? (S.accel > -0.12 ? S.load : 0) : 0, regen = S.speed > 0 ? clamp(-S.accel / 3.5, 0, 1) : 0;
    $('#pb-power').style.width = (power * 50).toFixed(1) + '%'; $('#pb-regen').style.width = (regen * 50).toFixed(1) + '%';
    const T = S.trip; const mi = T.dist / 1609.344;
    $('#t-dist').textContent = (S.units === 'mph' ? mi : T.dist / 1000).toFixed(1);
    $('#t-dist-l').textContent = S.units === 'mph' ? 'TRIP MI' : 'TRIP KM';
    const m = mpge(); $('#t-mpge').textContent = m == null ? '—' : Math.round(m);
    $('#t-eco').textContent = Math.round(T.eco); $('#t-eco-lbl').textContent = 'ECO · ' + ecoLabel(T.eco);
    $('#t-avg').textContent = T.moving > 1 ? fmtSpeed(T.dist / T.moving) : 0;
    $('#t-max').textContent = Math.round(T.max * (S.units === 'mph' ? 1 : 1.609344));
    $('#t-time').textContent = fmtTime(T.moving);
    $('#eco-bar').style.width = Math.round(T.eco) + '%';
    const showControls = !S.driving || performance.now() < S.controlsUntil;
    document.body.classList.toggle('driving', !showControls);
    $('#btn-rev').hidden = !(S.speed === 0);
    if (!$('#panel-hud').hidden) drawHudPanel();
  }
  function drawHudPanel() {
    const T = S.trip, m = mpge();
    $('#h-speed').textContent = fmtSpeed(S.speed);
    $('#h-mpge').textContent = m == null ? '—' : Math.round(m);
    $('#h-whmi').textContent = T.dist > 80 ? Math.round(T.wh / (T.dist / 1609.344)) : '—';
    $('#h-dist').textContent = (S.units === 'mph' ? T.dist / 1609.344 : T.dist / 1000).toFixed(2);
    $('#h-eco').textContent = Math.round(T.eco) + ' · ' + ecoLabel(T.eco);
    $('#h-time').textContent = fmtTime(T.moving) + ' moving · ' + fmtTime(T.time) + ' total';
    $('#h-gps').textContent = gpsText(true);
    $('#h-audio').textContent = S.ctx ? `${S.fallback ? 'compat engine' : 'worklet'} · ${S.ctx.sampleRate} Hz · limiter ${S.meter.gr < 0.999 ? (20 * Math.log10(S.meter.gr)).toFixed(1) + ' dB' : '0 dB'}${S.sleeping ? ' · sleeping' : ''}` : '—';
  }
  function gpsText(long) {
    const g = S.gps;
    if (g.err === 'unsupported') return long ? 'This browser has no GPS — using the slider' : 'NO GPS';
    if (g.err === 'insecure') return long ? 'GPS needs an https:// address' : 'GPS NEEDS HTTPS';
    if (g.denied) return long ? 'GPS permission denied — using the slider' : 'GPS DENIED';
    const age = g.ok ? (performance.now() - g.t) / 1000 : null;
    if (age == null) return long ? 'Searching for satellites…' : 'GPS SEARCHING';
    const cadence = g.gaps.length ? ` · fixes every ~${g.period < 1.5 ? '1' : Math.round(g.period)} s` : '';
    if (age > staleSec()) {
      // a parked car stops producing new fixes in many browsers — that is not a lost signal
      if (g.lastV < 0.5 && S.speed === 0 && age < 600) return long ? `GPS locked · parked, waiting for movement · last fix ${Math.round(age)} s ago${cadence}` : 'GPS LOCKED · PARKED';
      return long ? `GPS signal lost ${Math.round(age)} s ago${cadence}` : 'GPS LOST';
    }
    return long ? `GPS locked · ±${Math.round(g.acc)} m · heading ${g.heading == null ? '—' : Math.round(g.heading) + '°'} · last fix ${age.toFixed(0)} s ago${cadence}` : 'GPS LOCKED';
  }
  function updateStatus() {
    const g = S.gps;
    const st = $('#st-gps');
    if (S.source === 'manual') { st.textContent = 'SLIDER MODE'; st.className = 'pill warn'; }
    else { const txt = gpsText(false); st.textContent = txt; st.className = 'pill ' + (txt.startsWith('GPS LOCKED') ? 'ok' : (g.denied || g.err ? 'bad' : 'warn')); }
    const aw = $('#st-awake'); aw.hidden = !!S.wake || !S.started; aw.textContent = 'wakeLock' in navigator ? 'SCREEN MAY SLEEP' : 'NO WAKE LOCK';
    const au = $('#st-audio'); au.hidden = !S.started || (S.running && !S.sleeping && !S.fallback); au.textContent = !S.running ? 'ENGINE OFF' : S.sleeping ? 'SLEEPING' : 'COMPAT AUDIO'; au.className = 'pill ' + (!S.running ? 'bad' : 'warn');
    $('.slider-wrap').hidden = S.source !== 'manual';
    $('#manual').classList.toggle('gps', S.source !== 'manual');
    $('#btn-source').textContent = 'SPEED: ' + (S.source === 'gps' ? 'GPS' : 'SLIDER');
    $('#btn-fx').textContent = 'MOTION FX: ' + (S.fxOn ? 'ON' : 'OFF');
    $('#btn-autowarp').textContent = 'AUTO WARP: ' + (S.autoWarp ? 'ON' : 'OFF');
  }
  let toastT = 0;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT);
    toastT = setTimeout(() => { t.hidden = true; }, ms || 1400);
  }
  function openPanel(id) { $$('.panel').forEach((p) => { p.hidden = p.id !== id; }); if (id === 'panel-hud') drawHudPanel(); }
  function closePanels() { $$('.panel').forEach((p) => { p.hidden = true; }); }

  // ---------------------------------------------------------------- engines panel
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function buildEngineGrid() {
    const grid = $('#engine-grid'); grid.innerHTML = '';
    allPresets().forEach((p) => {
      const card = document.createElement('button');
      card.className = 'engine-card' + (S.preset && S.preset.id === p.id ? ' active' : '') + (p.builtin ? '' : ' user');
      card.style.setProperty('--c', HEX.test(String(p.color)) ? p.color : '#888');
      card.innerHTML = `<div class="ec-name">${esc(p.name)}</div><div class="ec-layout">${esc(p.layout || 'custom')}</div><div class="ec-tag">${esc(p.tag || '')}</div>`;
      card.addEventListener('click', () => { setPreset(p); buildEngineGrid(); toast(p.name); });
      if (!p.builtin) {
        const del = document.createElement('span'); del.className = 'ec-del'; del.textContent = '✕'; del.setAttribute('role', 'button');
        let armed = false;
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          if (!armed) { armed = true; del.textContent = 'DELETE?'; setTimeout(() => { armed = false; del.textContent = '✕'; }, 2500); return; }
          S.userPresets = S.userPresets.filter((u) => u.id !== p.id); LS.set('gp.user', S.userPresets);
          if (S.preset.id === p.id) setPreset(ENGINES[0]);
          buildEngineGrid(); toast('Deleted ' + p.name);
        });
        card.appendChild(del);
      }
      grid.appendChild(card);
    });
  }

  // ---------------------------------------------------------------- studio
  const STUDIO = [
    { sec: 'Engine' },
    { k: 'cyl', l: 'Cylinders', min: 1, max: 16, step: 1, fam: 'piston' },
    { k: 'stroke', l: 'Stroke (2 = one fire per rev)', min: 2, max: 4, step: 2, fam: 'piston' },
    { k: 'idle', l: 'Idle RPM', min: 0, max: 3000, step: 50 },
    { k: 'redline', l: 'Redline RPM', min: 300, max: 16000, step: 100 },
    { k: 'rough', l: 'Roughness (timing jitter)', min: 0, max: 0.25, step: 0.005, fam: 'piston' },
    { k: 'cylVar', l: 'Cylinder imbalance', min: 0, max: 0.4, step: 0.01, fam: 'piston' },
    { k: 'misfire', l: 'Lopey idle (misfire)', min: 0, max: 0.8, step: 0.02, fam: 'piston' },
    { sec: 'Combustion pulse', fam: 'piston' },
    { k: 'pulse.attack', l: 'Pulse attack (ms)', min: 0.2, max: 5, step: 0.1, fam: 'piston' },
    { k: 'pulse.decay', l: 'Pulse decay (ms)', min: 2, max: 80, step: 1, fam: 'piston' },
    { k: 'pulse.body', l: 'Pulse pitch (Hz)', min: 30, max: 600, step: 5, fam: 'piston' },
    { k: 'pulse.noise', l: 'Pulse noise', min: 0, max: 1, step: 0.02, fam: 'piston' },
    { k: 'pulse.puff', l: 'Pulse thump', min: 0, max: 2.5, step: 0.05, fam: 'piston' },
    { sec: 'Exhaust', fam: 'piston' },
    { k: 'pipe.len', l: 'Pipe length (ms)', min: 2, max: 40, step: 0.5, fam: 'piston' },
    { k: 'pipe.fb', l: 'Pipe resonance', min: 0, max: 0.9, step: 0.01, fam: 'piston' },
    { k: 'pipe.damp', l: 'Pipe damping', min: 0, max: 0.95, step: 0.01, fam: 'piston' },
    { k: 'pops', l: 'Decel pops & crackle', min: 0, max: 1.2, step: 0.02, fam: 'piston' },
    { k: 'clatter', l: 'Valvetrain clatter', min: 0, max: 1, step: 0.02, fam: 'piston' },
    { sec: 'Voice' },
    { k: 'tone.level', l: 'Harmonic tone', min: 0, max: 1, step: 0.02, fam: 'piston' },
    { k: 'intake.amount', l: 'Induction roar', min: 0, max: 1, step: 0.02, fam: 'piston' },
    { k: 'intake.f', l: 'Induction pitch (Hz)', min: 200, max: 2500, step: 10, fam: 'piston' },
    { k: 'whine.amount', l: 'Whine level (turbo / blower / ev)', min: 0, max: 1, step: 0.02 },
    { k: 'whine.lagUp', l: 'Spool lag up (s)', min: 0.1, max: 3, step: 0.05 },
    { k: 'whine.lagDown', l: 'Spool lag down (s)', min: 0.1, max: 3, step: 0.05 },
    { k: 'whine.bov', l: 'Blow-off', min: 0, max: 1.5, step: 0.05, fam: 'piston' },
    { k: 'hiss', l: 'Hiss / road noise', min: 0, max: 1, step: 0.02 },
    { sec: 'Bass & tone' },
    { k: 'seat', l: 'Seat thump (fixed-Hz bass)', min: 0, max: 2.5, step: 0.05 },
    { k: 'seatHz', l: 'Seat thump frequency (Hz)', min: 25, max: 90, step: 1 },
    { k: 'sub.amount', l: 'Sub bass (engine-pitched)', min: 0, max: 1.6, step: 0.02 },
    { k: 'sub.cutoff', l: 'Sub cutoff (Hz)', min: 50, max: 160, step: 2 },
    { k: 'eq.0.g', l: 'Low EQ gain (dB)', min: -8, max: 8, step: 0.5 },
    { k: 'eq.1.g', l: 'Mid EQ gain (dB)', min: -8, max: 8, step: 0.5 },
    { k: 'eq.2.g', l: 'High EQ gain (dB)', min: -8, max: 8, step: 0.5 },
    { k: 'bright', l: 'Brightness (LP Hz)', min: 1500, max: 14000, step: 100 },
    { k: 'drive', l: 'Saturation', min: 0.6, max: 3, step: 0.05 },
    { k: 'gain', l: 'Engine gain', min: 0.3, max: 2, step: 0.02 },
    { sec: 'Gearbox' },
    { k: 'shiftUp', l: 'Shift point (× redline)', min: 0.6, max: 0.99, step: 0.01 },
    { k: 'shiftTime', l: 'Shift time (s)', min: 0.05, max: 0.8, step: 0.01 }
  ];
  function getPath(o, k) { return k.split('.').reduce((a, b) => (a == null ? undefined : a[b]), o); }
  function setPath(o, k, v) { const ks = k.split('.'); let t = o; for (let i = 0; i < ks.length - 1; i++) { if (t[ks[i]] == null || typeof t[ks[i]] !== 'object') t[ks[i]] = {}; t = t[ks[i]]; } t[ks[ks.length - 1]] = v; }
  let sendT = 0;
  function buildStudio() {
    const host = $('#studio-sliders'); host.innerHTML = '';
    const p = S.preset; const fam = p.family === 'piston' ? 'piston' : 'other';
    $('#studio-base').textContent = 'Tuning: ' + p.name + (p.builtin ? ' (built-in — SAVE AS NEW keeps your version)' : '');
    STUDIO.forEach((d) => {
      if (d.fam && d.fam !== fam) return;
      if (d.sec) { const h = document.createElement('div'); h.className = 'sec'; h.textContent = d.sec; host.appendChild(h); return; }
      const cur = getPath(p, d.k); if (cur == null) return;
      const row = document.createElement('label'); row.className = 'srow';
      row.innerHTML = `<span class="sl">${esc(d.l)}</span><span class="sv"></span><input type="range" min="${d.min}" max="${d.max}" step="${d.step}">`;
      const inp = row.querySelector('input'), val = row.querySelector('.sv');
      inp.value = clamp(cur, d.min, d.max); val.textContent = fmtVal(cur, d.step);
      inp.addEventListener('input', () => {
        const v = parseFloat(inp.value); setPath(S.preset, d.k, v); val.textContent = fmtVal(v, d.step);
        if (d.k === 'redline' || d.k === 'idle') buildTach();
        clearTimeout(sendT); sendT = setTimeout(sendPreset, 40);
      });
      host.appendChild(row);
    });
  }
  function fmtVal(v, step) { return step >= 1 ? String(Math.round(v)) : v.toFixed(step < 0.01 ? 3 : 2); }
  function saveUserPreset() {
    const name = $('#preset-name').value.trim() || ('Custom ' + (S.userPresets.length + 1));
    const p = sanitizePreset(Object.assign(deepClone(S.preset), { id: null, name, tag: 'Your preset · from ' + (S.preset.builtin ? S.preset.name : (S.preset.tag || 'custom')) }));
    S.userPresets.push(p);
    const ok = LS.set('gp.user', S.userPresets);
    setPreset(p); buildStudio(); buildEngineGrid();
    toast(ok ? 'Saved "' + name + '"' : 'Saved for this session only (storage blocked)');
    $('#preset-name').value = '';
  }
  function exportPresets() {
    const box = $('#io-box'); box.hidden = false;
    box.value = JSON.stringify({ ghostPiston: 1, presets: S.userPresets.length ? S.userPresets : [S.preset] });
    box.select();
  }
  function importPresets() {
    const box = $('#io-box'); box.hidden = false;
    if (!box.value.trim()) { box.placeholder = 'Paste preset JSON here, then tap IMPORT again'; box.focus(); return; }
    if (box.value.length > 262144) { toast('That paste is too large'); return; }
    try {
      const data = JSON.parse(box.value);
      const list = Array.isArray(data) ? data : (data && data.presets);
      if (!Array.isArray(list)) throw new Error('no presets');
      let n = 0;
      list.slice(0, 50).forEach((raw) => { const q = sanitizePreset(raw); if (!q) return; q.id = 'user-' + Date.now().toString(36) + n.toString(36); S.userPresets.push(q); n++; });
      const ok = LS.set('gp.user', S.userPresets);
      buildEngineGrid();
      toast(n === 0 ? 'No usable presets in that JSON' : (ok ? `Imported ${n} preset${n === 1 ? '' : 's'}` : `Imported ${n} for this session only (storage blocked)`), 2500);
      if (ok && n) { box.value = ''; box.hidden = true; }
    } catch (e) { toast('Could not read that JSON'); }
  }

  // ---------------------------------------------------------------- loops
  function tick() {
    const now = performance.now();
    let dt = (now - S.lastSim) / 1000; S.lastSim = now;
    if (dt > 1.0) dt = 1.0; if (dt <= 0) return;
    const steps = Math.max(1, Math.min(60, Math.round(dt / 0.02)));
    for (let i = 0; i < steps; i++) simStep(dt / steps);
  }
  function uiLoop(now) {
    requestAnimationFrame(uiLoop);
    if (now - S.lastUi < 30) return;
    const dt = Math.min(0.1, (now - S.lastUi) / 1000); S.lastUi = now;
    if (!S.started) return;
    if (S.warp) { fxFrame(dt); warpFrame(dt); if ((now | 0) % 500 < 40) updateStatus(); return; }
    drawUi();
    fxFrame(dt);
    if ((now | 0) % 500 < 40) updateStatus();
  }

  // ---------------------------------------------------------------- boot
  function bind() {
    const ack = LS.get('gp.ack', false);
    $('#ack').hidden = !!ack;
    $('#btn-start').textContent = ack ? 'TAP TO START' : 'I UNDERSTAND — START';
    $('#btn-start').addEventListener('click', async () => {
      const b = $('#btn-start'); b.disabled = true; b.textContent = 'STARTING…';
      LS.set('gp.ack', true);
      try { await startAudio(); } catch (e) { b.disabled = false; b.textContent = 'AUDIO FAILED — TAP TO RETRY'; console.error(e); toast(String(e.message || e), 4000); return; }
      S.started = true; S.lastSim = performance.now(); S.stillSince = performance.now();
      $('#start').hidden = true; $('#dash').hidden = false;
      keepAwake(); startGps();
      try { const fs = document.documentElement.requestFullscreen; if (fs) fs.call(document.documentElement).catch(() => { }); } catch (e) { }
      updateStatus();
      S.uiTimer = setInterval(tick, 16);
      if (S.source === 'gps') toast('Waiting for GPS — the engine idles until you move', 3000);
    });
    $('#btn-engines').addEventListener('click', () => { buildEngineGrid(); openPanel('panel-engines'); });
    $('#btn-studio').addEventListener('click', () => { buildStudio(); openPanel('panel-studio'); });
    $('#btn-hud').addEventListener('click', () => openPanel('panel-hud'));
    $('#btn-warp').addEventListener('click', () => enterWarp(true));
    $('#warp').addEventListener('pointerdown', (e) => { if (performance.now() - S.warpSince > 700) { exitWarp(); S.controlsUntil = performance.now() + 8000; } });
    $('#btn-autowarp').addEventListener('click', () => { S.autoWarp = !S.autoWarp; LS.set('gp.autowarp', S.autoWarp); updateStatus(); if (S.autoWarp) toast('Warp engages by itself above 8 mph', 2500); });
    $('#btn-vol-dn').addEventListener('click', () => setVolume(S.volume - 0.1));
    $('#btn-vol-up').addEventListener('click', () => setVolume(S.volume + 0.1));
    $('#btn-stop').addEventListener('click', () => {
      if (S.running) { stopAudio(); $('#btn-stop').textContent = 'START'; toast('Engine off'); }
      else { resumeAudio(); $('#btn-stop').textContent = 'STOP'; toast('Engine on'); }
      updateStatus();
    });
    $$('[data-close]').forEach((b) => b.addEventListener('click', closePanels));
    $('#dash').addEventListener('pointerdown', () => { S.controlsUntil = performance.now() + 8000; });
    const slider = $('#speed-slider');
    const showSlider = () => { const v = parseFloat(slider.value); $('#slider-val').textContent = v + ' ' + (S.units === 'mph' ? 'mph' : 'km/h'); S.manualTarget = v / (S.units === 'mph' ? MPH : KMH); };
    slider.addEventListener('input', showSlider); showSlider();
    const rev = $('#btn-rev');
    const down = (e) => { e.preventDefault(); S.revHeld = true; rev.classList.add('on'); };
    const up = () => { S.revHeld = false; rev.classList.remove('on'); };
    rev.addEventListener('pointerdown', down); rev.addEventListener('pointerup', up); rev.addEventListener('pointercancel', up); rev.addEventListener('pointerleave', up);
    rev.addEventListener('contextmenu', (e) => e.preventDefault());
    $('#btn-save').addEventListener('click', saveUserPreset);
    $('#btn-reset').addEventListener('click', () => { const base = S.preset.builtin ? findPreset(S.preset.id) : (S.userPresets.find((u) => u.id === S.preset.id) || ENGINES[0]); setPreset(base); buildStudio(); toast('Reset'); });
    $('#btn-export').addEventListener('click', exportPresets);
    $('#btn-import').addEventListener('click', importPresets);
    $('#btn-units').addEventListener('click', () => { S.units = S.units === 'mph' ? 'kmh' : 'mph'; LS.set('gp.units', S.units); slider.max = S.units === 'mph' ? 120 : 200; showSlider(); drawHudPanel(); $('#btn-units').textContent = 'UNITS: ' + unitLbl(); });
    $('#btn-units').textContent = 'UNITS: ' + unitLbl();
    $('#btn-source').addEventListener('click', () => { S.source = S.source === 'gps' ? 'manual' : 'gps'; LS.set('gp.source', S.source); if (S.source === 'gps') { S.gps.watching = false; startGps(); } updateStatus(); });
    $('#btn-bass').addEventListener('click', () => { const steps = [0.6, 1.0, 1.4, 1.8]; const i = (steps.findIndex((s) => Math.abs(s - S.bass) < 0.01) + 1) % steps.length; setBass(steps[i]); $('#btn-bass').textContent = 'BASS: ' + ['LOW', 'NORMAL', 'BIG', 'SEISMIC'][i]; });
    { const steps = [0.6, 1.0, 1.4, 1.8]; let i = steps.findIndex((s) => Math.abs(s - S.bass) < 0.01); if (i < 0) i = 1; $('#btn-bass').textContent = 'BASS: ' + ['LOW', 'NORMAL', 'BIG', 'SEISMIC'][i]; }
    $('#btn-fx').addEventListener('click', () => { S.fxOn = !S.fxOn; LS.set('gp.fx', S.fxOn); updateStatus(); });
    $('#btn-trip').addEventListener('click', () => { S.trip = newTrip(); toast('Trip reset'); drawHudPanel(); });
    slider.max = S.units === 'mph' ? 120 : 200;
    // wide screens (the car) must not rubber-band or zoom; sliders and narrow phones keep native touch
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('touchmove', (e) => { if (!e.target.closest('.panel, #manual, input[type=range]') && window.innerWidth > 900) e.preventDefault(); }, { passive: false });
  }

  function boot() {
    try { S.userPresets = loadUserPresets(); } catch (e) { S.userPresets = []; LS.set('gp.user', []); }
    S.rpm = 800;
    fxInit(); warpInit();
    bind();
    const id = LS.get('gp.preset', ENGINES[0].id);
    setPreset(findPreset(typeof id === 'string' ? id : ENGINES[0].id), { silent: true });
    updateStatus();
    requestAnimationFrame(uiLoop);
  }
  boot();
  S._sim = simStep; S._tick = tick; S._gpsFix = onFix; S._fx = fxFrame; S._warp = { enter: enterWarp, exit: exitWarp, frame: warpFrame }; window.GP = S; // debug handles
})();
