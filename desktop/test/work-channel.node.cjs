const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash, createPublicKey, randomBytes, randomUUID, verify } = require('node:crypto');
const { createWorkDevice } = require('../work-device.cjs');
const { createWorkChannel } = require('../work-channel.cjs');

const digest = text => createHash('sha256').update(text).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const flush = () => new Promise(resolve => setImmediate(resolve));
const job = (kind, expires = 600000) => ({ id: randomUUID(), kind, expiresAt: new Date(Date.now() + expires).toISOString() });

async function fixture(t, max = 100) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.parse('2026-12-01T00:00:00Z') });
  const directory = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpdir(), 'ct-channel-')));
  const file = path.join(directory, 'local.md');
  fs.writeFileSync(file, '- [ ] Private example\n- [x] a\n  - [X] b\n');
  const secrets = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(text) {
      const ref = randomBytes(32);
      secrets.set(ref.toString('hex'), text);
      return ref;
    },
    decryptString(bytes) { return secrets.get(bytes.toString('hex')); },
  };
  const origin = 'https://example.invalid';
  const state = { allowed: true, file, reply: { enabled: true, requests: [] }, tray: null };
  const calls = [];
  const challenge = random(), token = random() + '.' + random();
  const enable = { action: 'enable', deviceId: randomUUID(), generation: 3, alias: '작업', revision: 6, monthlyLimit: max, local: true };
  const requests = action => calls.filter(item => item.route === action);
  async function fetchImpl(url, options) {
    const { pathname } = new URL(url);
    const route = pathname.split('/').at(-1);
    const payload = JSON.parse(options.body);
    calls.push({ route, payload, options });
    const data = { challenge: { challenge }, session: { token }, pull: state.reply, result: { ok: true }, share: { state: 'sent' } }[route];
    if (!data) { throw Error('unexpected route'); }
    return await state.respond?.(route, data) ?? Response.json(data);
  }
  const workDevice = createWorkDevice({ origin, directory, safeStorage, fetchImpl });
  const { publicKey } = await workDevice.setup({ action: 'identity' });
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64url'), type: 'spki', format: 'der' });
  const controller = new AbortController();
  function start() {
    return createWorkChannel({
      origin, directory, safeStorage, workDevice,
      openTray(action) {
        state.tray = action;
        return { update(status) { state.label = status; }, close() { state.tray = null; } };
      },
      chooseFile: () => state.file,
      showDialog(options) {
        state.dialog = options;
        return state.allowed ? { response: 1, checkboxChecked: true } : { response: 0, checkboxChecked: false };
      },
    });
  }
  let receiver = start();
  t.after(() => {
    receiver.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const request = async (input = enable) => {
    const result = await receiver.request(input, controller.signal);
    await flush();
    return result;
  };
  return {
    state, requests, controller, enable, calls, key, token, file, request, status: () => request({ action: 'status' }),
    async restart() {
      receiver.close();
      receiver = start();
      receiver.resume();
      await flush();
    },
    async tick(ms = 300000) { t.mock.timers.tick(ms); await flush(); },
  };
}

test('signed receiver outlives the browser, sends only aggregates and resumes without web credentials', async t => {
  const { state, request, tick, restart, requests, controller, calls, key, token, enable, file } = await fixture(t);
  const item = job('open');
  state.reply.requests = [item, item, job('changed'), job('done'), job('done', -1)];
  await request();
  assert.equal(state.dialog.defaultId, 0);
  assert.equal(state.dialog.checkboxChecked, false);
  assert.deepEqual(calls.map(x => x.route), ['challenge', 'session', 'pull', 'result', 'result', 'result']);
  assert.deepEqual(requests('result').map(r => r.payload.count), [1, null, 2]);
  assert.ok(requests('result').every(r => r.payload.changedAt === fs.statSync(file).mtime.toISOString()));
  assert.ok(!JSON.stringify(calls).includes('Private example') && !JSON.stringify(calls).includes('local.md'));
  for (const { options, route } of calls) {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    const h = options.headers;
    if (route === 'challenge' || route === 'session') {
      assert.equal(h['x-ct-channel'], '1');
      assert.equal(h.Authorization, undefined);
    } else {
      const values = ['POST', '/api/work-device/' + route, digest(options.body), enable.deviceId, enable.generation,
        Number(h['x-ct-time']), h['x-ct-nonce'], digest(token)];
      assert.ok(verify(null, Buffer.from(JSON.stringify(values)), key, Buffer.from(h['x-ct-signature'], 'base64url')));
    }
  }
  state.reply.requests = [];
  controller.abort();
  await tick(120001);
  assert.equal(requests('pull').length, 1);
  await tick(179999);
  assert.equal(requests('pull').length, 2);
  assert.equal(requests('challenge').length, 1);
  await tick();
  assert.equal(requests('challenge').length, 2);
  await restart();
  assert.equal(requests('pull').length, 4);
  state.tray('pause');
  await restart();
  await tick();
  assert.equal(requests('pull').length, 4);
});

test('unknown policy, denial and missing credit cannot turn on the receiver', async t => {
  const { request, enable, state, calls } = await fixture(t);
  for (const input of [{ monthlyLimit: 0 }, { local: null }, { revision: -1 }, { path: state.file }, { monthlyLimit: 1000001 }]) {
    await assert.rejects(request({ ...enable, ...input }));
  }
  state.allowed = false;
  await assert.rejects(request());
  assert.equal(calls.length, 0);
  assert.equal(state.tray, null);
});

test('replacement and inaccessible sources cannot be mistaken for zero tasks', async t => {
  const { request, tick, state, file, requests } = await fixture(t);
  fs.writeFileSync(file, '- [x] test');
  state.reply.requests = [job('open')];
  await request();
  assert.equal(requests('result')[0].payload.count, 0);
  fs.renameSync(file, file + '.old');
  fs.writeFileSync(file, '- [ ] another file');
  state.reply.requests = [job('open')];
  await tick();
  const { count, changedAt } = requests('result')[1].payload;
  assert.equal(count, null);
  assert.equal(changedAt, null);
  state.reply.requests = [job('done')];
  fs.unlinkSync(file);
  await tick();
  assert.equal(requests('result')[2].payload.count, null);
  fs.linkSync(file + '.old', file);
  await assert.rejects(request());
});

test('persistent traffic cap includes credentials and renewed sessions, warns and stops at the limit', async t => {
  const { request, restart, status, tick, calls } = await fixture(t, 8);
  await request();
  await tick();
  assert.equal((await status()).used, 4);
  await restart();
  assert.equal((await status()).warning, true);
  await tick();
  assert.equal(calls.length, 8);
  assert.equal((await status()).enabled, false);
  await restart();
  await assert.rejects(request());
  await tick();
  assert.equal(calls.length, 8);
});

test('unlinked server or paused client cannot send a stale result', async t => {
  const { request, tick, state, status, calls } = await fixture(t);
  state.reply = { enabled: false, requests: [job('open')] };
  await request();
  assert.equal((await status()).enabled, false);
  await tick();
  assert.equal(calls.length, 3);
  let finish;
  state.respond = route => route === 'pull' ? new Promise(resolve => { finish = resolve; }) : undefined;
  await request();
  await request({ action: 'pause' });
  finish(Response.json({ enabled: true, requests: [job('open')] }));
  await tick();
  assert.equal(calls.length, 6);
});

test('web and tray use the same freshly retrieved preview, never an arbitrary message or chat', async t => {
  const { request, state, requests, enable } = await fixture(t);
  const ids = { runId: randomUUID(), shareId: randomUUID() };
  const body = { action: 'share', revision: enable.revision, ...ids };
  state.reply.share = { ...ids, preview: '공유할 시험 문구' };
  await request();
  await assert.rejects(request({ ...body, chat: 1 }));
  await assert.rejects(request({ ...body, runId: randomUUID() }));
  state.allowed = false;
  await assert.rejects(request(body));
  assert.equal(requests('share').length, 0);
  state.allowed = true;
  assert.deepEqual(await request(body), { state: 'sent' });
  assert.ok(state.dialog.detail.includes(state.reply.share.preview));
  const { payload } = requests('share')[0];
  assert.deepEqual(payload, { revision: enable.revision, ...ids });
  state.tray('share');
  await flush();
  assert.deepEqual(requests('share')[1].payload, payload);
});

test('changed ownership, alias, revision, scope, cap or authorization halt the receiver before aggregation', async t => {
  const { request, state, requests, tick, status } = await fixture(t);
  for (const changed of [{ monthlyLimit: 0 }, { monthlyLimit: 500 }, { alias: '다른 업무' },
    { local: false }, { revision: 7 }, { generation: 4 }, { deviceId: randomUUID() }]) {
    state.reply = { ...changed, enabled: true, requests: [job('open')] };
    await request();
    assert.equal((await status()).enabled, false);
    assert.equal(requests('result').length, 0);
  }
  for (const code of [401, 403]) {
    state.respond = () => new Response(null, { status: code });
    const n = requests('challenge').length;
    await request();
    await tick();
    assert.equal(requests('challenge').length, n + 1);
    assert.equal((await status()).enabled, false);
  }
});

test('manual share pull also handles waiting work without overlapping a background poll', async t => {
  const { state, request, requests, tick } = await fixture(t);
  await request();
  const ids = { shareId: randomUUID(), runId: randomUUID() };
  const share = { action: 'share', revision: 6, ...ids };
  state.reply = { enabled: true, requests: [job('done')], share: { ...ids, preview: '시험' } };
  let finish;
  state.respond = route => route === 'pull' ? new Promise(resolve => { finish = resolve; }) : undefined;
  const sending = request(share);
  await flush();
  await tick();
  await assert.rejects(request(share));
  assert.equal(requests('pull').length, 2);
  finish(Response.json(state.reply));
  await sending;
  assert.equal(requests('result').length, 1);
  assert.equal(requests('share').length, 1);
});

test('file change times match the filesystem date on both sides of the millisecond rounding boundary', async t => {
  const { file, state, request, requests, tick } = await fixture(t);
  await request();
  for (const fraction of [0.000125, 0.000875, 0.999875]) {
    const seconds = Date.parse('2026-12-01T00:00:00Z') / 1000 + fraction;
    fs.utimesSync(file, seconds, seconds);
    state.reply.requests = [job('changed')];
    await tick();
    assert.equal(requests('result').at(-1).payload.changedAt, fs.statSync(file).mtime.toISOString());
  }
});
