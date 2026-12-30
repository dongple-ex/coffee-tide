const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'win32' || process.arch !== 'x64') {
  throw new Error('CoffeeTide Barista currently packages Windows x64 builds.');
}

require('./prepare.cjs');

const ui = path.join(__dirname, 'dist', 'tauri-ui');
const runtime = path.join(__dirname, 'dist', 'tauri-runtime');
fs.mkdirSync(ui, { recursive: true });
fs.mkdirSync(runtime, { recursive: true });

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const tauriHtml = html.replace(/^\s*<meta http-equiv="Content-Security-Policy"[^>]+>/m, '')
  .replace('<script src="renderer.js">', '<script src="tauri-renderer.js"></script>\n  <script src="renderer.js">');
if (!tauriHtml.includes('src="tauri-renderer.js"') || tauriHtml.includes('http-equiv="Content-Security-Policy"')) {
  throw new Error('Could not prepare the Tauri renderer.');
}
fs.writeFileSync(path.join(ui, 'index.html'), tauriHtml, 'utf8');
for (const file of ['styles.css', 'renderer.js', 'tauri-renderer.js']) {
  fs.copyFileSync(path.join(__dirname, file), path.join(ui, file));
}
fs.cpSync(path.join(__dirname, 'assets'), path.join(ui, 'assets'), { recursive: true });

for (const file of ['tauri-runtime.cjs', 'bridge.cjs', 'cli-ai.cjs', 'cli-account.cjs', 'cli-models.cjs', 'package.json']) {
  fs.copyFileSync(path.join(__dirname, file), path.join(runtime, file));
}
fs.copyFileSync(process.execPath, path.join(runtime, 'node.exe'));
const sdk = path.join('node_modules', '@anthropic-ai', 'claude-agent-sdk');
fs.cpSync(path.join(__dirname, sdk), path.join(runtime, sdk), { recursive: true });
