const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate: settle } = require('node:timers/promises');
const { bindTrayLifecycle } = require('../tray-lifecycle.cjs');

function fixture(t, poll, onError = assert.fail) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const app = new EventEmitter();
  const power = new EventEmitter();
  let quits = 0;
  let enabled = true;
  let destroyed = false;
  app.quit = () => { quits++; };
  bindTrayLifecycle({ app, powerMonitor: power, getTray: () => ({ isDestroyed: () => destroyed }),
    receiver: poll ? { enabled: () => enabled, poll, onError } : undefined });
  t.after(() => app.emit('will-quit'));
  return {
    power,
    close: () => app.emit('window-all-closed'),
    quit: () => app.emit('will-quit'),
    disable: () => { enabled = false; },
    destroy: () => { destroyed = true; },
    quits: () => quits,
  };
}

test('without an enabled receiver or usable tray the last window still quits', async t => {
  const existing = fixture(t);
  existing.close();
  assert.equal(existing.quits(), 1);
});

test('the last window leaves a receiver alive and it checks once every five minutes', async t => {
  let pulls = 0;
  const f = fixture(t, async () => { pulls++; });
  await settle();
  f.close();
  assert.equal(f.quits(), 0);
  t.mock.timers.tick(299999);
  assert.equal(pulls, 1);
  t.mock.timers.tick(1);
  assert.equal(pulls, 2);
  await settle();
  t.mock.timers.tick(300000);
  assert.equal(pulls, 3);
  await settle();
  f.disable();
  t.mock.timers.tick(300000);
  assert.equal(pulls, 3);
  f.close();
  assert.equal(f.quits(), 1);
});

test('suspend aborts the outstanding pull and resumes do not overlap or replay missed intervals', async t => {
  const attempts = [];
  const f = fixture(t, signal => new Promise(resolve => { attempts.push({ signal, resolve }); }));
  f.power.emit('suspend');
  assert.equal(attempts[0].signal.aborted, true);
  t.mock.timers.tick(3600000);
  assert.equal(attempts.length, 1);
  f.power.emit('resume');
  f.power.emit('resume');
  assert.equal(attempts.length, 1);
  attempts[0].resolve();
  await settle();
  t.mock.timers.tick(1);
  assert.equal(attempts.length, 2);
  f.quit();
  assert.equal(attempts[1].signal.aborted, true);
  attempts[1].resolve();
  await settle();
  f.power.emit('resume');
  t.mock.timers.tick(600000);
  assert.equal(attempts.length, 2);
});

test('a failed pull is reported once without a rapid retry and a missing tray does not orphan the app', async t => {
  const errors = [];
  const f = fixture(t, async () => { throw new Error('mock failure'); }, e => errors.push(e.message));
  await settle();
  t.mock.timers.tick(299999);
  assert.deepEqual(errors, ['mock failure']);
  f.destroy();
  f.close();
  assert.equal(f.quits(), 1);
});
