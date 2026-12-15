// Data mutation: NONE - 100% read-only
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { createWorkChannel } = require('../work-channel.cjs');

test('30 virtual days, channel traffic counted with zero CLI actions', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-01T00:00:00Z') });
  const disk = new Map();
  t.mock.method(fs, 'existsSync', file => disk.has(file));
  t.mock.method(fs, 'readFileSync', file => disk.get(file));
  t.mock.method(fs, 'writeFileSync', (file, body) => disk.set(file, body));
  t.mock.method(fs, 'renameSync', (file, dest) => { disk.set(dest, disk.get(file)); disk.delete(file); });
  t.mock.method(fs, 'rmSync', file => disk.delete(file));
  const traffic = { challenge: 0, session: 0, pull: 0 };
  const controller = new AbortController();
  const workDevice = { openSession(device, signal, debit) {
    for (const action of ['challenge', 'session']) { debit(action); traffic[action]++; }
    return route => {
      assert.equal(route, 'pull');
      debit(route);
      traffic[route]++;
      return { enabled: true, requests: [] };
    };
  } };
  const receiver = createWorkChannel({
    origin: 'https://example.invalid', directory: process.cwd(), workDevice,
    safeStorage: { isEncryptionAvailable: () => true, encryptString: input => input },
    openTray: () => ({ update() {}, close() {} }),
    showDialog: () => ({ response: 1, checkboxChecked: true }),
  });
  const start = Date.now();
  await receiver.request({ action: 'enable', deviceId: randomUUID(), generation: 1, alias: 'test',
    revision: 1, monthlyLimit: 20000, local: false }, controller.signal);
  const end = start + 30 * 86400000;
  await new Promise(resolve => setImmediate(resolve));
  while (Date.now() + 300000 < end) {
    t.mock.timers.tick(300000);
    await new Promise(resolve => setImmediate(resolve));
  }
  const status = await receiver.request({ action: 'status' });
  receiver.close();
  assert.deepEqual(traffic, { challenge: 4320, session: 4320, pull: 8640 });
  assert.equal(status.warning, true);
  assert.equal(status.used, 17280);
});
