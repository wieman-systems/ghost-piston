# Ghost Piston

A synthetic engine for an electric car: one self-contained `index.html` that runs in the
car's browser, reads GPS speed, and synthesizes engine sound in real time with the Web Audio
API (AudioWorklet, ScriptProcessor fallback). Zero external requests after load.

- `index.html` — the built, deployable single file (do not edit by hand)
- `src/` — `dsp.js` (engine synthesis), `presets.js` (engine library), `app.js` (vehicle model,
  GPS + heading, motion FX, UI), `body.html`, `style.css`
- `node build.js` — assembles `index.html` from `src/`
- `node test/render.js [--spec] [--cal] [engineId]` — offline render gate: every engine through
  a scripted drive; fails on NaN, panics, wrong firing rate, or peaks above −0.35 dBFS.
  `--cal` re-derives the per-engine loudness calibration baked into `CAL` in `presets.js`.
- `node tools/serve.js` — local static server on :8765 (GPS needs https, so use the slider locally)

Personal project. Everything original — no third-party code, audio, fonts, or branding.
