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

const icon = fs.readFileSync(path.join(__dirname, 'assets', 'coffeetide-tray.png'));
const icoHeader = Buffer.alloc(22);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(1, 4);
icoHeader[6] = 192;
icoHeader[7] = 192;
icoHeader.writeUInt16LE(1, 10);
icoHeader.writeUInt16LE(32, 12);
icoHeader.writeUInt32LE(icon.length, 14);
icoHeader.writeUInt32LE(22, 18);
fs.writeFileSync(path.join(__dirname, 'dist', 'barista.ico'), Buffer.concat([icoHeader, icon]));

for (const file of [
  'tauri-runtime.cjs', 'work-channel.cjs', 'tauri-work.cjs', 'tauri-work.ps1', 'bridge.cjs', 'cli-ai.cjs', 'cli-account.cjs',
  'cli-models.cjs', 'work-cli.cjs', 'work-device.cjs', 'cli-billing.cjs', 'claude-max.cjs', 'package.json',
]) {
  fs.copyFileSync(path.join(__dirname, file), path.join(runtime, file));
}
fs.copyFileSync(process.execPath, path.join(runtime, 'node.exe'));
const sdk = path.join('node_modules', '@anthropic-ai', 'claude-agent-sdk');
fs.cpSync(path.join(__dirname, sdk), path.join(runtime, sdk), { recursive: true });
