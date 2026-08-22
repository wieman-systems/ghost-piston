// Assembles the single self-contained index.html from src/ parts.
const fs = require('fs');
const path = require('path');
const src = (f) => fs.readFileSync(path.join(__dirname, 'src', f), 'utf8');

const css = src('style.css');
const body = src('body.html');
const dsp = src('dsp.js');
const presets = src('presets.js');
const app = src('app.js');

for (const [name, code] of [['dsp', dsp], ['presets', presets], ['app', app]]) {
  if (/<\/script/i.test(code)) throw new Error(name + ' contains </script>');
}

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<meta name="theme-color" content="#07090d">
<meta name="color-scheme" content="dark">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data:; worker-src blob:; media-src blob:; base-uri 'none'; form-action 'none'">
<title>Ghost Piston — synthetic engine for your EV</title>
<link rel="icon" href="data:,">
<style>
${css}
</style>
</head>
<body>
${body}
<script type="text/plain" id="dsp-src">
${dsp}
</script>
<script>
${presets}
</script>
<script>
${app}
</script>
</body>
</html>
`;
fs.writeFileSync(path.join(__dirname, 'index.html'), html);
console.log('index.html written:', (html.length / 1024).toFixed(1), 'KB');
