const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const readline = require('node:readline');

test('Tauri helper preserves pairing, window, chat and preference contracts', { timeout: 10000 }, async t => {
  const origin = 'http://localhost:3000';
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'barista-tauri-'));
  const legacy = path.join(root, 'electron');
  const profile = path.join(root, 'tauri');
  const initialSettings = { appearance: 'photo', position: { x: -420, y: 30 } };
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'preferences.json'), JSON.stringify(initialSettings));
  const child = spawn(process.execPath, [
    path.join(__dirname, '../tauri-runtime.cjs'), origin, profile, legacy, '--smoke-test',
  ], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.stdin.end();
    await exited;
    await fs.rm(root, { recursive: true, force: true });
  });
  const messages = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  async function receive(predicate) {
    for (let next = await messages.next(); !next.done; next = await messages.next()) {
      const data = JSON.parse(next.value);
      if (predicate(data)) {
        return data;
      }
    }
    assert.fail('Desktop helper exited before replying');
  }

  const { value: ready } = await receive(({ event }) => event === 'ready');
  assert.equal(ready.state.appearance, 'photo');
  assert.deepEqual(ready.position, initialSettings.position);
  assert.match(ready.state.code, /^\d{6}$/);
  let token;
  const post = (route, payload) => fetch(`http://127.0.0.1:${ready.port}/${route}`, {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(payload),
  });
  const pair = await post('pair', { code: ready.state.code });
  assert.equal(pair.status, 200);
  const pairing = await pair.json();
  assert.equal(pairing.windowControl, true);
  assert.equal(pairing.terminalAi, true);
  token = pairing.token;
  assert.equal((await receive(({ event }) => event === 'state')).value.connected, true);
  await receive(({ event }) => event === 'show');

  const marker = 'abc123'.repeat(5) + 'ab';
  const pendingWindow = post('window', { action: 'minimize', marker });
  const native = await receive(({ event }) => event === 'window');
  assert.deepEqual(native.value, { action: 'minimize', marker });
  send({ id: native.id, name: 'windowResult', value: true });
  assert.deepEqual(await (await pendingWindow).json(), { ok: true });

  await post('state', { desktopChat: true, presetId: 'test' });
  send({ id: 1, name: 'requestOpen' });
  assert.equal((await receive(({ id }) => id === 1)).value, true);
  assert.equal((await (await post('state', { desktopChat: true, presetId: 'test' })).json()).action, 'open-copilot');

  const request = { requestId: 'cb31a1c6-827f-4c05-8b63-e57cedc68e79', text: '테스트 질문', history: [], mode: 'talk' };
  send({ id: 2, name: 'chatSend', value: request });
  send({ id: 3, name: 'appearance', value: 'cup' });
  await receive(({ id }) => id === 3);
  const polled = await (await post('state', { desktopChat: true, presetId: 'test' })).json();
  assert.deepEqual(polled.chatRequest, request);
  const chat = await post('chat/result', { requestId: request.requestId, answer: '테스트 응답' });
  assert.equal(chat.status, 200);
  assert.deepEqual((await receive(({ id }) => id === 2)).value, { answer: '테스트 응답' });
  const moved = { x: 150, y: 200 };
  send({ id: 5, name: 'position', value: moved });
  await receive(({ id }) => id === 5);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(profile, 'preferences.json'), 'utf8')), { appearance: 'cup', position: moved });
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(legacy, 'preferences.json'), 'utf8')), initialSettings);
  send({ id: 4, name: 'reset' });
  await receive(({ event }) => event === 'restore');
  const disconnected = await receive(({ event }) => event === 'state');
  assert.equal(disconnected.value.connected, false);
  assert.match(disconnected.value.code, /^\d{6}$/);
  assert.equal((await post('state', {})).status, 401);
});
