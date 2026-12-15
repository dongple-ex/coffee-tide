const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createHash, createPublicKey, randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const test = require('node:test');

const origin = 'http://localhost:3000';
const other = 'http://127.0.0.1:3000';
const identity = { action: 'identity' };
const hash = value => createHash('sha256').update(value).digest('hex');

function parse(text) {
  try { return JSON.parse(text); }
  catch { throw new Error('Invalid Barista helper response'); }
}

async function withHelper(profile, legacy, run, runtime = path.join(__dirname, '../tauri-runtime.cjs')) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(SystemRoot|WINDIR|TEMP|TMP|USERPROFILE|LOCALAPPDATA|APPDATA|ProgramFiles|ProgramFiles\(x86\)|PATH)$/i.test(name)));
  const child = spawn(process.execPath, [
    runtime, origin, profile, legacy, '--smoke-test',
  ], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  const exited = once(child, 'close');
  const lines = readline.createInterface({ input: child.stdout });
  try {
    const first = await Promise.race([
      once(lines, 'line', { signal: AbortSignal.timeout(10000) }),
      exited.then(() => { throw new Error('Barista exited before ready'); }),
    ]);
    const ready = parse(first[0]);
    assert.equal(ready.event, 'ready');
    const { port, state } = ready.value;
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    assert.ok(/^\d{6}$/.test(state.code));
    const post = async (route, body, token, source = origin) => {
      const response = await fetch('http://127.0.0.1:' + port + '/' + route, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Origin: source, 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: parse(await response.text()) };
    };
    const pair = async (source = origin) => {
      const { status, data } = await post('pair', { code: state.code }, undefined, source);
      assert.equal(status, 200);
      assert.equal(data.workInputVersion, 1);
      assert.equal(data.terminalAi, true);
      assert.equal(data.windowControl, true);
      assert.ok(/^[a-f0-9]{64}$/.test(data.token));
      return data.token;
    };
    return await run(post, pair);
  } finally {
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 5000);
    try { assert.deepEqual(await exited, [0, null]); }
    finally { clearTimeout(timer); lines.close(); }
  }
}

async function profileFor(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'barista-tauri-work-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const profile = path.join(root, 'tauri');
  const legacy = path.join(root, 'legacy');
  await fs.mkdir(legacy);
  const keyFile = path.join(profile, 'work-device-' + hash(origin) + '.bin');
  return { profile, legacy, keyFile };
}

test('Tauri work requires a matching paired origin and refuses forged consent without launching a CLI', { timeout: 30000 }, async t => {
  const { profile, legacy, keyFile } = await profileFor(t);
  await withHelper(profile, legacy, async (post, pair) => {
    assert.equal((await post('ai/work-device', identity)).status, 401);
    const token = await pair(other);
    assert.equal((await post('ai/work-device', identity, token, other)).status, 403);
    assert.equal((await post('ai/work-device', identity, token, origin)).status, 403);
  });
  await withHelper(profile, legacy, async (post, pair) => {
    const token = await pair();
    assert.equal((await post('ai/work-device', { action: 'confirm', checkboxChecked: true }, token)).status, 409);
    for (const provider of ['claude_cli', 'codex_cli']) {
      const prompt = '단건 승인 확인';
      const meta = { provider, workInputVersion: 1, requestId: randomUUID(), executionHash: hash(prompt) };
      const proof = { ...meta, ticket: randomBytes(32).toString('hex') };
      assert.equal((await post('ai/work-confirm', { ...proof, confirmedOnPc: true }, token)).status, 400);
      assert.equal((await post('ai/work-confirm', proof, token)).status, 409);
      assert.equal((await post('ai/chat', { ...proof, prompt, confirmUnknownRemaining: false }, token)).status, 409);
      assert.equal((await post('ai/work-state', meta, token)).status, 409);
    }
    assert.equal((await post('disconnect', {}, token)).status, 200);
    assert.equal((await post('ai/work-device', identity, token)).status, 401);
  });
  await assert.rejects(fs.stat(keyFile), { code: 'ENOENT' });
});

test('Tauri work protects the device key across restarts and refuses damaged storage', { timeout: 60000 }, async t => {
  const { profile, legacy, keyFile } = await profileFor(t);
  const lookup = () => withHelper(profile, legacy, async (post, pair) => post('ai/work-device', identity, await pair()));
  const first = await lookup();
  if (process.platform !== 'win32') {
    assert.equal(first.status, 409);
    await assert.rejects(fs.stat(keyFile), { code: 'ENOENT' });
    return;
  }
  assert.equal(first.status, 200);
  assert.deepEqual(Object.keys(first.data), ['publicKey']);
  const key = createPublicKey({ key: Buffer.from(first.data.publicKey, 'base64url'), format: 'der', type: 'spki' });
  assert.equal(key.asymmetricKeyType, 'ed25519');
  const stored = await fs.readFile(keyFile);
  const dpapi = Buffer.from('01000000d08c9ddf0115d1118c7a00c04fc297eb', 'hex');
  assert.ok(stored.length > 64 && stored.subarray(0, dpapi.length).equals(dpapi));
  const second = await lookup();
  assert.equal(second.status, 200);
  assert.ok(first.data.publicKey === second.data.publicKey);
  assert.ok(stored.equals(await fs.readFile(keyFile)));
  const runtime = path.toNamespacedPath(path.resolve(__dirname, '../tauri-runtime.cjs'));
  const bundled = await withHelper(profile, legacy, async (post, pair) =>
    post('ai/work-device', identity, await pair()), runtime);
  assert.equal(bundled.status, 200);
  assert.ok(first.data.publicKey === bundled.data.publicKey);
  const damaged = Buffer.from(stored);
  damaged[damaged.length - 1] ^= 1;
  await fs.writeFile(keyFile, damaged);
  const third = await lookup();
  assert.equal(third.status, 409);
  assert.deepEqual(Object.keys(third.data), ['error']);
  assert.ok(damaged.equals(await fs.readFile(keyFile)));
  assert.deepEqual(await fs.readdir(legacy), []);
});
