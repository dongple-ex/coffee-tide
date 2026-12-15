const { EventEmitter, once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { mkdirSync, mkdtempSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createBridge } = require('../bridge.cjs');
const { bindTrayLifecycle } = require('../tray-lifecycle.cjs');

async function run({ app, powerMonitor, tray, BrowserWindow }) {
  const origin = 'http://localhost:3000';
  const bridge = createBridge({ origin, port: 0 });
  const port = await bridge.listen();
  const sample = { server: [true, false, false], pc: [false, true] };
  const updates = new Map();
  const replies = [];
  let pulls = 0;
  let failure;
  const receiver = {
    enabled: () => true,
    onError: error => { failure = error; },
    async poll(signal) {
      pulls++;
      for (const update of updates.values()) {
        signal.throwIfAborted();
        if (update.delivered || update.expires <= Date.now()) { continue; }
        assert.equal(update.command, '/pc');
        const remaining = rows => rows.filter(complete => !complete).length;
        replies.push({ server: remaining(sample.server), pc: remaining(sample.pc) });
        update.delivered = true;
      }
    },
  };
  bindTrayLifecycle({ app, powerMonitor, getTray: () => tray, receiver });
  try {
    const win = BrowserWindow && new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } });
    const paired = await fetch('http://127.0.0.1:' + port + '/pair', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: bridge.code }),
    });
    assert.equal(paired.status, 200);
    await paired.arrayBuffer();
    const closed = once(app, 'window-all-closed');
    if (win) { win.close(); } else { app.emit('window-all-closed'); }
    await closed;
    const start = Date.now();
    assert.equal(bridge.connected, true);
    if (win) { assert.equal(BrowserWindow.getAllWindows().length, 0); }
    await wait(124000);
    assert.equal(bridge.connected, false);
    assert.equal(tray.isDestroyed(), false);
    const receive = id => {
      if (!updates.has(id)) { updates.set(id, { command: '/pc', expires: Date.now() + 600000 }); }
    };
    receive(1);
    receive(1);
    powerMonitor.emit('suspend');
    powerMonitor.emit('resume');
    await wait(50);
    powerMonitor.emit('resume');
    await wait(50);
    if (failure) { throw failure; }
    if (win) { assert.equal(BrowserWindow.getAllWindows().length, 0); }
    assert.deepEqual(replies, [{ server: 2, pc: 1 }]);
    console.log(JSON.stringify({ runtime: win ? 'electron' : 'node', electron: process.versions.electron, mock: true,
      elapsedMs: Date.now() - start, webExpired: !bridge.connected, windows: BrowserWindow?.getAllWindows().length,
      trayLive: win ? !tray.isDestroyed() : undefined, pulls, replies }));
  } finally {
    await bridge.close();
    tray.destroy();
  }
}

if (process.versions.electron) {
  const { app, powerMonitor, nativeImage, Tray, BrowserWindow } = require('electron');
  const output = path.join(__dirname, '..', 'smoke-output');
  mkdirSync(output, { recursive: true });
  app.setPath('userData', mkdtempSync(path.join(output, 'tray-')));
  app.commandLine.appendSwitch('disable-background-networking');
  app.whenReady().then(() => {
    const tray = new Tray(nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 255), { width: 16, height: 16 }));
    tray.setToolTip('CoffeeTide · local tray preflight');
    return run({ app, powerMonitor, tray, BrowserWindow });
  }).then(() => app.quit(), error => { console.error(error); app.exit(1); });
} else {
  const app = new EventEmitter();
  app.quit = () => assert.fail('closed while polling');
  const tray = { isDestroyed: () => false, destroy: () => app.emit('will-quit') };
  run({ app, powerMonitor: new EventEmitter(), tray }).catch(error => { console.error(error); process.exitCode = 1; });
}
