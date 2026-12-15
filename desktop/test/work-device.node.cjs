const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { createHash, createPublicKey, randomBytes, randomUUID, verify } = require('node:crypto');
const { createWorkDevice } = require('../work-device.cjs');
const { createWorkCli } = require('../work-cli.cjs');
const { CliAiError } = require('../cli-ai.cjs');
const { createBridge } = require('../bridge.cjs');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');

const origin = 'https://example.invalid';
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const digest = () => hash(random());
const asPublicKey = key => createPublicKey({ key: Buffer.from(key, 'base64url'), type: 'spki', format: 'der' });
const valid = (key, values, signature) => verify(null, Buffer.from(JSON.stringify(values)), key, Buffer.from(signature, 'base64url'));

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'ct-device-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const secrets = new Map();
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(text) {
      const ref = randomBytes(32);
      secrets.set(ref.toString('hex'), text);
      return ref;
    },
    decryptString: data => secrets.get(data.toString('hex')),
  };
  const state = { response: 1, checkboxChecked: true };
  const calls = [], launches = [];
  const owner = randomUUID();
  const device = { deviceId: randomUUID(), generation: 2 };
  const binding = { ...device, approvalHash: digest(), runId: randomUUID() };
  const attemptId = randomUUID();
  const challenge = random();
  const token = random() + '.' + random();
  const control = new AbortController();
  const stop = () => control.abort();
  const options = {
    directory, origin, safeStorage,
    showDialog(dialog) { state.dialog = dialog; return state; },
    async fetchImpl(url, options) {
      const payload = JSON.parse(options.body);
      const pathname = new URL(url).pathname;
      const stage = payload.kind ?? pathname.split('/').at(-1);
      const row = { stage, payload, url, options };
      calls.push(row);
      const response = {
        challenge: { challenge }, session: { token },
        attempts: { runId: binding.runId, attemptId, status: 'claimed', seq: 1 },
        start: { runId: binding.runId, attemptId, seq: payload.seq, status: 'running', launch: true },
        renew: { runId: binding.runId, attemptId, seq: payload.seq, status: 'running', launch: false },
        result: { runId: binding.runId, attemptId, seq: payload.seq, status: 'succeeded', launch: false },
        unknown: { runId: binding.runId, attemptId, seq: payload.seq, status: 'unknown', launch: false },
      }[stage];
      return await state.respond?.(stage, response) ?? Response.json(response);
    },
  };
  const transport = createWorkDevice(options);
  const identity = () => transport.setup({ action: 'identity' }, control.signal);
  const cli = createWorkCli({
    defaultDirectory: directory, env: {}, execution: () => ({ executable: process.execPath, model: 'test', cwd: directory }),
    buildArguments: () => ['exec'], workDevice: transport, CliAiError,
    readAccount: async () => ({ loggedIn: true, authMethod: 'ChatGPT', email: 'pc@example.invalid' }),
    readWorkBilling: () => ({
      accountGeneration: 7, billingRevision: 3, modelAllowed: true, apiKeyOverride: false, billingMode: 'subscription',
      remaining: 'available', extraCharges: state.paid ? 'possible' : 'blocked',
    }),
  });
  const prompt = '비공개 합성 입력';
  const meta = { workInputVersion: 1, requestId: randomUUID(), provider: 'codex_cli', executionHash: hash(prompt) };
  async function prepare() {
    await identity();
    const { ticket } = await cli.status({ ...meta, device }, owner, control.signal);
    return { ...meta, ticket, prompt, confirmUnknownRemaining: false, deviceRun: binding };
  }
  const run = input => cli.chat(input, owner, async () => {
    launches.push(input.requestId);
    await state.onLaunch?.();
    return { answer: '응답 본문', model: 'reported', configuredModel: 'test' };
  }, control.signal, stop);
  return { identity, transport, state, control, calls, launches, safeStorage, directory, options, token,
    owner, challenge, binding, device, attemptId, prepare, run };
}

test('enrollment requires safe key storage, explicit matching number confirmation and a live pairing', async t => {
  const { safeStorage, identity, state, directory, options, transport, device, control, owner, challenge } = fixture(t);
  const { publicKey } = await identity();
  const key = asPublicKey(publicKey);
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert.equal(fs.readdirSync(directory).length, 1);
  assert.equal(fs.statSync(path.join(directory, fs.readdirSync(directory)[0])).size, 32);
  assert.deepEqual(await createWorkDevice(options).setup({ action: 'identity' }, control.signal), { publicKey });
  const input = { ...device, action: 'confirm', challenge, code: '012345', owner };
  const sign = data => transport.setup(data, control.signal);
  await assert.rejects(sign({ ...input, code: 12345 }));
  await assert.rejects(sign({ ...input, next: origin }));
  state.checkboxChecked = false;
  await assert.rejects(sign(input));
  state.checkboxChecked = true;
  state.response = 0;
  await assert.rejects(sign(input));
  state.response = 1;
  const { signature } = await sign(input);
  assert.match(state.dialog.message, /012345/);
  assert.equal(state.dialog.defaultId, 0);
  assert.equal(state.dialog.checkboxChecked, false);
  const args = ['enroll', owner, device.deviceId, device.generation, challenge, input.code];
  assert.ok(valid(key, args, signature));
  args[3]++;
  assert.equal(valid(key, args, signature), false);
  control.abort();
  await assert.rejects(sign(input));
  safeStorage.isEncryptionAvailable = () => false;
  await assert.rejects(identity(), /안전하게/);
  assert.throws(() => createWorkDevice({ ...options, origin: 'http://example.invalid' }));
});

test('device registration requires an authenticated pairing with the configured origin and aborts when it changes', async t => {
  let handle;
  t.mock.method(http, 'createServer', callback => {
    handle = callback;
    return { close(done) { done(); }, closeAllConnections() {} };
  });
  const { transport, options, control, owner, device, challenge } = fixture(t);
  const dialog = Promise.withResolvers();
  const ready = Promise.withResolvers();
  const ai = {
    setupWorkDevice: createWorkDevice({ ...options, showDialog: data => { ready.resolve(data); return dialog.promise; } }).setup,
    cancel() {}, close() {},
  };
  const bridge = createBridge({ origin: 'http://localhost:3000', cliAi: ai });
  t.after(() => bridge.close());
  async function request(url, body, source, token) {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { url, method: 'POST', socket: { remoteAddress: '127.0.0.1' },
      headers: { origin: source, 'content-type': 'application/json', authorization: token && 'Bearer ' + token } });
    const res = Object.assign(new EventEmitter(), {
      setHeader() {}, writeHead(code) { this.code = code; return this; }, end(value) { this.data = value && JSON.parse(value); },
    });
    await handle(req, res);
    return { code: res.code, data: res.data };
  }
  const source = 'http://localhost:3000';
  const other = 'http://localhost:3001';
  const pair = async url => (await request('/pair', { code: bridge.code }, url)).data.token;
  const setup = (token, url = source, input = { action: 'identity' }) => request('/ai/work-device', input, url, token);
  assert.equal((await setup()).code, 401);
  const bad = await pair(other);
  assert.equal((await setup(bad, other)).code, 403);
  assert.equal((await request('/ai/chat', { deviceRun: {} }, other, bad)).code, 403);
  const token = await pair(source);
  assert.equal((await setup(bad)).code, 401);
  assert.deepEqual((await setup(token)).data, await transport.setup({ action: 'identity' }, control.signal));
  const pending = setup(token, source, { action: 'confirm', owner, ...device, challenge, code: '123456' });
  const native = await ready.promise;
  assert.equal((await setup(token)).code, 409);
  await pair(source);
  assert.equal(native.signal.aborted, true);
  dialog.resolve({ response: 1, checkboxChecked: true });
  const reply = await pending;
  assert.equal(reply.code, 409);
  assert.equal(reply.data.signature, undefined);
});

test('registered execution signs each request, starts once, and returns no model body to the browser', async t => {
  const { identity, state, calls, launches, prepare, run, challenge, token, binding, device, attemptId } = fixture(t);
  const key = asPublicKey((await identity()).publicKey);
  const input = await prepare();
  state.onLaunch = () => assert.deepEqual(calls.map(r => r.stage), ['challenge', 'session', 'attempts', 'start']);
  const reply = await run(input);
  await assert.rejects(run(input));
  assert.deepEqual(reply, { answer: '저장 완료', provider: input.provider, requestId: input.requestId, model: 'reported',
    configuredModel: 'test', runId: binding.runId, status: 'succeeded' });
  assert.equal(launches.length, 1);
  assert.deepEqual(calls.map(r => r.stage), ['challenge', 'session', 'attempts', 'start', 'result']);
  assert.deepEqual(calls[0].payload, device);
  assert.ok(valid(key, ['session', device.deviceId, device.generation, challenge], calls[1].payload.signature));
  assert.deepEqual(calls[2].payload, { requestId: input.requestId, provider: input.provider, model: 'test',
    accountGeneration: 7, billingRevision: 3, confirmUnknownRemaining: false, executionHash: hash(input.prompt),
    bytes: Buffer.byteLength(input.prompt), approvalHash: binding.approvalHash });
  assert.deepEqual(calls[4].payload, { seq: 3, kind: 'result', content: '응답 본문', responseModel: 'reported' });
  assert.equal(calls[4].url, origin + '/api/work-device/runs/' + binding.runId + '/attempts/' + attemptId + '/events');
  const nonces = new Set();
  for (const { url, options, stage } of calls) {
    assert.equal(new URL(url).origin, origin);
    assert.equal(options.method, 'POST');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.includes(input.prompt), false);
    assert.equal(options.body.includes(input.ticket), false);
    assert.equal(options.body.includes('응답 본문'), stage === 'result');
    const { headers } = options;
    if (stage === 'challenge' || stage === 'session') {
      assert.equal(headers.Authorization, undefined);
      continue;
    }
    assert.ok(headers.Authorization === 'Bearer ' + token);
    const nonce = headers['x-ct-nonce'];
    assert.ok(nonce && !nonces.has(nonce));
    nonces.add(nonce);
    assert.ok(valid(key, ['POST', new URL(url).pathname, hash(options.body), device.deviceId, device.generation,
      Number(headers['x-ct-time']), nonce, hash(token)], headers['x-ct-signature']));
  }
});

for (const change of ['missing-device', 'other-device', 'generation', 'provider', 'billing', 'modified-body']) {
  test('refuses unapproved execution before claim: ' + change, async t => {
    const { state, prepare, run, calls, launches } = fixture(t);
    if (change === 'billing') { state.paid = true; }
    const input = await prepare();
    if (change === 'missing-device') { delete input.deviceRun; }
    if (change === 'other-device') { input.deviceRun.deviceId = randomUUID(); }
    if (change === 'generation') { input.deviceRun.generation++; }
    if (change === 'provider') { input.provider = 'claude_cli'; }
    if (change === 'modified-body') { input.prompt += '?'; }
    await assert.rejects(run(input));
    assert.equal(launches.length, 0);
    assert.equal(calls.length, 0);
  });
}

for (const problem of ['start-lost', 'duplicate', 'stale', 'cancel', 'changed-billing', 'start-503', 'wrong-status']) {
  test('never starts after ' + problem, async t => {
    const { state, prepare, run, launches, calls, control } = fixture(t);
    state.respond = (stage, response) => {
      if (stage !== 'start') { return; }
      if (problem === 'start-lost') { throw new Error('response lost'); }
      if (problem === 'start-503') { return new Response(null, { status: 503 }); }
      if (problem === 'wrong-status') { response.status = 'claimed'; }
      if (problem === 'duplicate') { response.launch = false; }
      if (problem === 'stale') { response.attemptId = randomUUID(); }
      if (problem === 'cancel') { control.abort(); }
      if (problem === 'changed-billing') { state.paid = true; }
    };
    const input = await prepare();
    await assert.rejects(run(input));
    await assert.rejects(run(input));
    assert.equal(launches.length, 0);
    assert.equal(calls.filter(r => r.stage === 'start').length, 1);
    assert.equal(calls.filter(r => r.stage === 'result').length, 0);
  });
}

test('a lost result acknowledgement retries precisely the result and uses a new transport nonce', async t => {
  const { state, prepare, run, calls, launches } = fixture(t);
  let lost = true;
  state.respond = stage => {
    if (stage === 'result' && lost) { lost = false; throw new Error('lost'); }
  };
  await run(await prepare());
  const results = calls.filter(r => r.stage === 'result');
  assert.equal(results.length, 2);
  assert.equal(launches.length, 1);
  assert.deepEqual(results[0].payload, results[1].payload);
  assert.notEqual(results[0].options.headers['x-ct-nonce'], results[1].options.headers['x-ct-nonce']);
});

for (const status of [502, 503, 504]) {
  test('result retry after HTTP ' + status + ' preserves payload and signs a fresh nonce', async t => {
    const { state, prepare, run, calls, launches } = fixture(t);
    let first = true;
    state.respond = stage => {
      if (stage === 'result' && first) { first = false; return new Response(null, { status }); }
    };
    const reply = await run(await prepare());
    assert.equal(reply.status, 'succeeded');
    assert.equal(launches.length, 1);
    assert.deepEqual(calls.map(row => row.stage), ['challenge', 'session', 'attempts', 'start', 'result', 'result']);
    const [a, b] = calls.slice(-2);
    assert.equal(a.payload.seq, 3);
    assert.equal(a.url, b.url);
    assert.equal(a.options.body, b.options.body);
    assert.notEqual(a.options.headers['x-ct-nonce'], b.options.headers['x-ct-nonce']);
    assert.notEqual(a.options.headers['x-ct-signature'], b.options.headers['x-ct-signature']);
  });
}

for (const status of [400, 401, 403, 409, 429, 500, 503]) {
  test('a persistent HTTP ' + status + ' outcome never launches again', async t => {
    const { state, prepare, run, calls, launches } = fixture(t);
    state.respond = stage => {
      if (stage === 'result') { return new Response(null, { status }); }
    };
    const input = await prepare();
    await assert.rejects(run(input));
    await assert.rejects(run(input));
    assert.equal(launches.length, 1);
    assert.equal(calls.filter(row => row.stage === 'result').length, status === 503 ? 2 : 1);
    assert.equal(calls.filter(row => row.stage === 'start').length, 1);
  });
}

for (const violation of ['launch', 'status', 'http-503']) {
  test('invalid renewal blocks result without a new launch: ' + violation, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { prepare, run, state, calls, launches, control } = fixture(t);
    state.onLaunch = async () => {
      t.mock.timers.tick(20000);
      await new Promise(resolve => setImmediate(resolve));
    };
    state.respond = (stage, reply) => {
      if (stage !== 'renew') { return; }
      if (violation === 'launch') { reply.launch = true; }
      if (violation === 'status') { reply.status = 'claimed'; }
      if (violation === 'http-503') { return new Response(null, { status: 503 }); }
    };
    await assert.rejects(run(await prepare()));
    assert.equal(control.signal.aborted, true);
    assert.equal(launches.length, 1);
    assert.deepEqual(calls.slice(3).map(row => row.stage), ['start', 'renew']);
  });
}

for (const revoked of [true, false]) {
  test('serialized lease renewal before result, revoked=' + revoked, async t => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const { prepare, run, state, calls, launches, control } = fixture(t);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    state.onLaunch = () => { started.resolve(); return release.promise; };
    state.respond = stage => {
      if (stage === 'renew' && revoked) { return new Response(null, { status: 403 }); }
    };
    const task = run(await prepare());
    await started.promise;
    t.mock.timers.tick(19999);
    assert.equal(calls.length, 4);
    t.mock.timers.tick(1);
    await new Promise(resolve => setImmediate(resolve));
    release.resolve();
    if (revoked) { await assert.rejects(task); }
    else { await task; }
    assert.equal(control.signal.aborted, revoked);
    assert.equal(launches.length, 1);
    assert.deepEqual(calls.slice(3).map(r => [r.stage, r.payload.seq]),
      revoked ? [['start', 2], ['renew', 3]] : [['start', 2], ['renew', 3], ['result', 4]]);
    t.mock.timers.tick(60000);
    assert.equal(calls.length, revoked ? 5 : 6);
  });
}
