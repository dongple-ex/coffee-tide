const { execFile, spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const system = path.join(process.env.SystemRoot || '', 'System32');
const tools = path.join(system, 'WindowsPowerShell', 'v1.0');
const executable = path.join(tools, 'powershell.exe');
const directory = fs.realpathSync.native(__dirname);
const helper = path.join(directory, 'tauri-work.ps1');
const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', helper];
const env = { PATH: system, PSModulePath: path.join(tools, 'Modules') };
for (const key of ['SystemRoot', 'SystemDrive', 'WINDIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData']) {
  if (process.env[key]) { env[key] = process.env[key]; }
}
const options = { env, cwd: directory, windowsHide: true, encoding: 'utf8', maxBuffer: 16384 };
const unavailable = () => new Error('Windows의 보호 저장소와 PC 확인창을 사용할 수 있는지 확인해 주세요.');

function available() {
  return process.platform === 'win32' && path.isAbsolute(executable) && fs.existsSync(executable) && fs.existsSync(helper);
}

function protect(action, input) {
  if (!available() || !input.length || input.length > 8192) { throw unavailable(); }
  const result = spawnSync(executable, [...args, action], { ...options, timeout: 8000, input });
  if (result.error || result.status !== 0 || result.stderr || !result.stdout) { throw unavailable(); }
  const text = result.stdout.trim();
  const bytes = Buffer.from(text, 'base64');
  if (!bytes.length || bytes.toString('base64') !== text) { throw unavailable(); }
  return bytes;
}

const safeStorage = {
  isEncryptionAvailable: available,
  encryptString: value => protect('protect', Buffer.from(value, 'utf8').toString('base64')),
  decryptString: value => protect('unprotect', value.toString('base64')).toString('utf8'),
};

let showing = false;
async function showWorkDialog({ title, message, detail, checkboxLabel, buttons, checkboxChecked, defaultId, cancelId, signal }) {
  if (!available() || showing || signal?.aborted || checkboxChecked !== false || defaultId !== 0 || cancelId !== 0 ||
      !Array.isArray(buttons) || buttons.length !== 2 ||
      ![title, message, detail, checkboxLabel, ...buttons].every(value => typeof value === 'string' && value && !value.includes('\0'))) {
    throw unavailable();
  }
  showing = true;
  try {
    return await new Promise((resolve, reject) => {
      const interactive = { ...options, windowsHide: false, timeout: 300000, signal };
      const child = execFile(executable, ['-WindowStyle', 'Hidden', ...args, 'confirm'], interactive, (error, stdout, stderr) => {
        const result = stdout?.trim();
        if (error || stderr || signal?.aborted || !['approve', 'cancel'].includes(result)) {
          reject(unavailable());
          return;
        }
        const checked = result === 'approve';
        resolve({ response: checked ? 1 : 0, checkboxChecked: checked });
      });
      child.stdin.on('error', () => { child.kill(); reject(unavailable()); });
      child.stdin.end(JSON.stringify({ title, message, detail, checkboxLabel, buttons }), 'utf8');
    });
  } finally {
    showing = false;
  }
}

function chooseFile(signal) {
  if (!available() || signal.aborted) { throw unavailable(); }
  return new Promise((resolve, reject) => {
    const interactive = { ...options, windowsHide: false, timeout: 180000, signal };
    const child = execFile(executable, ['-WindowStyle', 'Hidden', ...args, 'choose'], interactive, (error, out, err) => {
      if (error || err || signal.aborted) { reject(unavailable()); return; }
      resolve(Buffer.from(out.trim(), 'base64').toString('utf8'));
    });
    child.stdin.on('error', () => { child.kill(); reject(unavailable()); });
    child.stdin.end('CoffeeTide · PC 조회 자료', 'utf8');
  });
}

function openTray(action, failed) {
  if (!available()) { throw unavailable(); }
  const child = spawn(executable, ['-WindowStyle', 'Hidden', ...args, 'tray'], { env, cwd: directory, windowsHide: false });
  const lines = require('node:readline').createInterface({ input: child.stdout });
  let closing = false;
  const fail = () => {
    if (!closing) { failed(); }
  };
  const timeout = setTimeout(fail, 15000);
  lines.on('line', line => {
    if (line === 'ready') { clearTimeout(timeout); }
    if (!closing && (line === 'pause' || line === 'share')) { action(line); }
  });
  child.once('error', fail);
  child.once('close', fail);
  child.stdin.on('error', fail);
  child.stderr.on('data', fail);
  function update(status, last) {
    if (closing) { return; }
    child.stdin.write(JSON.stringify({ status, last, share: '저장된 결과 공유…', pause: '수신 일시 중지' }) + '\n');
  }
  update('Telegram · 연결 중', '최근 응답 없음');
  return {
    update,
    close() {
      closing = true;
      clearTimeout(timeout);
      child.stdin.end();
      const kill = setTimeout(() => child.kill(), 1800);
      child.once('close', () => clearTimeout(kill));
      kill.unref();
    },
  };
}

module.exports = { safeStorage, showWorkDialog, chooseFile, openTray };
