const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const { writeFileSync } = require('node:fs');
const path = require('node:path');
const { createBridge } = require('../../../../desktop/bridge.cjs');
const { createWorkChannel } = require('../../../../desktop/work-channel.cjs');
const { createWorkDevice } = require('../../../../desktop/work-device.cjs');

const { CT31_MODE: mode, CT31_OWNER: owner, CT31_LOGIN: login, TMPDIR: directory } = process.env;
const dryRun = !['fast', 'timed', 'missing'].includes(mode);
if (dryRun) {
  console.log('Dry run. Use verify_roundtrip.py for a disposable fixture.');
  process.exit(0);
}
const log = text => console.log('CT31 ' + text);
const check = (ok, message) => {
  if (!ok) { throw Object.assign(new Error('Fixture assertion'), { label: message }); }
};
const rest = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
check(rest.protocol === 'http:' && rest.hostname === '127.0.0.1' && rest.port && login && owner &&
  path.dirname(directory) === __dirname && path.basename(directory).startsWith('.ct31-'), 'invalid fixture');
const secret = () => randomBytes(32).toString('base64url');
const cap = 200;
Object.assign(process.env, {
  TELEGRAM_BOT_TOKEN: secret(), TELEGRAM_BOT_USERNAME: 'ct31_fixture_bot',
  TELEGRAM_WEBHOOK_SECRET: secret(), TELEGRAM_APP_ORIGIN: 'https://ct31.invalid',
  WORK_CANVAS_USERS: owner, WORK_CLI_USERS: owner, SESSION_ENCRYPTION_SECRET: secret(),
  ...(mode === 'missing' ? {} : { WORK_CHANNEL_USERS: owner, WORK_CHANNEL_MONTHLY_LIMIT: String(cap) }),
});
const nativeFetch = globalThis.fetch;
const calls = [];
const sent = [];
const deviceCalls = [];
const missingCalls = [];
const policies = [];
let unexpected = 0;
let dropRpc = false;
let recordedPull;
let stage = 'start';
const now = () => Math.floor(Date.now() / 1000);
const user = { id: owner, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
const session = { user, access_token: login, expires_at: now() + 800, expires_in: 800, refresh_token: secret(), token_type: 'bearer' };
const cookie = 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
const allowed = new Set([rest.origin]);

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  const headers = new Headers(init?.headers || input.headers);
  if (url.origin === rest.origin && url.pathname === '/auth/v1/user') {
    if (headers.get('authorization') !== 'Bearer ' + login) { return Response.json({}, { status: 401 }); }
    return Response.json(user);
  }
  if (url.origin === rest.origin && url.pathname.startsWith('/rest/v1/')) {
    url.pathname = url.pathname.slice('/rest/v1'.length);
    if (mode === 'missing') {
      const packet = JSON.parse(init.body);
      check(url.pathname === '/rpc/work_channel' && packet.p_op === 'receive' &&
        packet.p_data.enabledUsers.length === 0 && packet.p_data.monthlyLimit === 0, 'unexpected PC permission');
      const response = await nativeFetch(url, { ...init, redirect: 'error' });
      check(response.status === 404 && (await response.clone().json()).code === 'PGRST202', 'unexpected DB response');
      missingCalls.push(packet.p_data.plain);
      return response;
    }
    if (url.pathname === '/rpc/work_channel' && dropRpc) {
      dropRpc = false;
      return Response.json({ message: 'fixture offline' }, { status: 503 });
    }
    return nativeFetch(url, { ...init, redirect: 'error' });
  }
  if (url.origin === 'https://api.telegram.org' && url.pathname === '/bot' + process.env.TELEGRAM_BOT_TOKEN + '/sendMessage') {
    const payload = JSON.parse(init.body);
    if (init.method !== 'POST' || init.redirect !== 'error' || payload.chat_id !== '101' ||
        !payload.link_preview_options?.is_disabled || /server_private|pc_private|\.md|https?:|127\.0\.0\.1/.test(payload.text)) {
      unexpected++;
      throw new Error('unsafe mock output');
    }
    calls.push(payload.text);
    const policy = policies.shift();
    if (policy === 'lost') { throw new Error('simulated response loss'); }
    if (policy === 'rate') {
      return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { status: 429 });
    }
    sent.push(payload.text);
    return Response.json({ ok: true, result: { message_id: sent.length, chat: { id: 101 } } });
  }
  if (url.origin !== rest.origin && allowed.has(url.origin)) { return nativeFetch(input, init); }
  unexpected++;
  throw new Error('external fetch disabled');
};

const until = async (test, reason, max = 12000) => {
  const end = Date.now() + max;
  while (!(await test())) {
    check(Date.now() < end, reason);
    await delay(80);
  }
};
const post = async (base, route, body, extra = {}, expected = 200) => {
  check(allowed.has(base) && new URL(route, base).origin === base, 'local HTTP only');
  const res = await nativeFetch(base + route, { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', origin: base, ...extra },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const value = await res.json().catch(() => null);
  check(res.status === expected, stage + ' expected=' + expected + ' got=' + res.status);
  return value;
};

async function run() {
  const next = require('next');
  const app = next({ dev: false, hostname: '127.0.0.1', dir: process.cwd() });
  let bridge, receiver, server;
  try {
    await app.prepare();
    server = createServer(app.getRequestHandler());
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    allowed.add(origin);
    const credential = { cookie, 'x-ct-owner': owner };
    const web = (route, body, status) => post(origin, '/api/' + route, body, credential, status);
    const settings = (change, status) => web('work-channel', change ?? { action: 'status' }, status);
    const change = (mode, revision) => settings({ action: 'save', mode, revision, taskId: 'task',
      alias: '납품', local: true, server: true, sharing: false });
    const hook = (id, text, patch = {}, status = 200, auth = process.env.TELEGRAM_WEBHOOK_SECRET) =>
      post(origin, '/api/telegram/webhook', { update_id: id,
        message: { from: { id: 101 }, chat: { type: 'private', id: 101 }, date: now(), text, ...patch } },
      { 'x-telegram-bot-api-secret-token': auth }, status);
    stage = 'web guard';
    await post(origin, '/api/work-channel', { action: 'status' }, {}, 401);
    if (mode === 'missing') {
      stage = 'missing RPC with no PC allowlist or budget';
      await hook(20, '일반 대화', {}, 503);
      await hook(21, '/pc 납품 남은 일', {}, 503);
      check(missingCalls.length === 2 && missingCalls[0] === true && missingCalls[1] === false &&
        calls.length === 0 && unexpected === 0, 'missing RPC paths');
      log('PASS no PC access, real missing RPC PGRST202, general and PC HTTP 503, external calls=0');
      return;
    }
    stage = 'web status';
    check((await settings()).mode === 'server', 'original mode');
    stage = 'webhook guard';
    await hook(1, '/pc 남은 일', {}, 401, secret());
    await hook(2, '/pc 남은 일', { chat: { type: 'group', id: 101 } });
    await hook(3, '/pc 남은 일', { forward_origin: { type: 'user' } });
    await hook(4, '/pc 남은 일', { date: now() - 601 });
    await hook(5, '/pc 남은 일', { from: { id: 102 } });
    check(calls.length === 0, 'rejected input had a reply');
    log('PASS guards, mock login, existing server mode');
    const file = path.join(directory, 'checklist.md');
    writeFileSync(file, '- [ ] pc_private\n- [X] a\n- [x] b\n', { flag: 'wx', mode: 0o600 });
    const vault = new Map();
    const safeStorage = {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString(value) {
        const handle = randomBytes(32);
        vault.set(handle.toString('hex'), value);
        return handle;
      },
      decryptString(handle) { return vault.get(handle.toString('hex')); },
    };
    const showDialog = options => {
      check(!options.checkboxChecked && options.defaultId === 0, 'PC dialog must default to cancellation');
      return { response: 1, checkboxChecked: true };
    };
    const workDevice = createWorkDevice({ origin, directory, safeStorage, showDialog,
      async fetchImpl(url, options) {
        const route = new URL(url).pathname.split('/').at(-1);
        if (new URL(url).origin !== origin || !['pull', 'result', 'challenge', 'session'].includes(route) ||
            options.credentials !== 'omit' || options.redirect !== 'error' || /pc_private|checklist\.md/.test(options.body)) {
          unexpected++;
          throw new Error('invalid device request');
        }
        if (route === 'pull') { recordedPull = { url, options }; }
        const response = await nativeFetch(url, options);
        deviceCalls.push({ route, status: response.status });
        return response;
      },
    });
    let ready = 0, trayAction;
    const makeReceiver = () => createWorkChannel({ origin, directory, safeStorage, showDialog, workDevice,
      chooseFile: () => file,
      openTray(action) {
        trayAction = action;
        return { update(text) { if (text.includes('조회 준비됨')) { ready++; } }, close() { trayAction = null; } };
      },
    });
    receiver = makeReceiver();
    const restart = async () => {
      const target = ready + 1;
      receiver.close();
      receiver = makeReceiver();
      receiver.resume();
      await until(() => ready >= target, 'resume failed');
    };
    bridge = createBridge({ origin, port: 0, workChannel: receiver,
      cliAi: { setupWorkDevice: workDevice.setup, close() {}, cancel() {} } });
    const desktop = 'http://127.0.0.1:' + await bridge.listen();
    allowed.add(desktop);
    stage = 'pair';
    const { token } = await post(desktop, '/pair', { code: bridge.code }, { origin });
    const local = (route, body, status) => post(desktop, route, body, { origin, authorization: 'Bearer ' + token }, status);
    stage = 'synthetic registration';
    const identity = await local('/ai/work-device', { action: 'identity' });
    const challenge = await web('work-devices/enroll', identity);
    const signature = await local('/ai/work-device', { action: 'confirm', owner, ...challenge });
    const { deviceId, generation, code } = challenge;
    const registration = await web('work-devices/' + deviceId + '/confirm', { generation, code, ...signature });
    check(registration.deviceId === deviceId && generation === 1, 'synthetic generation');
    stage = 'enable';
    const state = await change('pc', 0);
    check(state.mode === 'pc' && state.monthlyLimit === cap && state.revision === 1, 'PC account and cap');
    await local('/ai/work-channel', { action: 'enable', generation, deviceId, monthlyLimit: cap,
      revision: state.revision, local: state.local, alias: state.alias });
    await until(() => ready === 1, 'no first signed pull');
    const start = Date.now();
    const replay = await nativeFetch(recordedPull.url, { ...recordedPull.options, signal: AbortSignal.timeout(6000) });
    check(replay.status === 401, 'replayed device signature');
    await replay.arrayBuffer();
    log('PASS synthetic device, Ed25519, real signed pull, replay denied');
    if (mode === 'timed') {
      stage = 'web expiry';
      await delay(123000);
      await local('/state', {}, 401);
      check(!bridge.connected && ready === 1, 'pairing expiry independent of tray');
      log('PASS expired web pairing HTTP 401 elapsedMs=' + (Date.now() - start));
    }
    stage = 'durable receipt';
    const query = '/pc 납품 남은 일';
    dropRpc = true;
    await hook(10, query, {}, 503);
    check(!dropRpc, 'no unavailable RPC observed');
    await Promise.all(Array.from({ length: 4 }, () => hook(10, query)));
    check(calls.length === 0, 'replied before pull');
    log('PASS unavailable RPC returns 503, four duplicate updates accepted');
    if (mode === 'timed') {
      await until(() => ready === 2, 'no five minute reply', 211000);
      check(Date.now() - start >= 299000, 'early polling interval');
    } else {
      await restart();
    }
    check(calls.length === 1 && sent.length === 1 && sent[0].includes('서버 2건 · PC 1건'), 'single aggregate');
    await hook(10, query);
    check(calls.length === 1, 'duplicate after sent');
    log('PASS one mock reply server=2 pc=1 elapsedMs=' + (Date.now() - start));
    stage = 'recover delivery';
    policies.push('rate', 'lost');
    await hook(11, '/pc 납품 완료 건수');
    await hook(12, '/pc 납품 최종 변경 시각');
    await restart();
    check(calls.length === 3 && calls[1].includes('서버 1건 · PC 2건') && calls[2].includes('최종 변경 시각') &&
      !calls[2].includes('확인 불가'), 'done and timestamp');
    await delay(1300);
    await restart();
    await restart();
    check(calls.length === 4 && sent.length === 2 && sent[1].includes('서버 1건 · PC 2건'), 'one deferred retry');
    log('PASS explicit 429 retried once, no replay after lost response');
    stage = 'cancel and pause';
    await hook(13, '/pcstatus');
    await hook(14, '/pcai 초안');
    await hook(15, query);
    await hook(16, '/pccancel');
    await restart();
    check(calls.length === 7 && sent[2].includes('원격 작성 꺼짐') &&
      sent[3].includes('조회만 가능합니다') && sent[4].includes('취소'), 'status help cancellation');
    await hook(17, query);
    trayAction('pause');
    check(!(await receiver.request({ action: 'status' })).enabled, 'PC tray pause');
    const paused = await change('paused', 1);
    check(paused.mode === 'paused', 'server pause');
    await hook(17, query);
    await hook(18, '남은 일');
    check(calls.length === 8 && sent[5].includes('수신이 중지'), 'paused route');
    stage = 'revoke';
    await change('pc', 2);
    const revoked = await web('work-devices/' + deviceId + '/revoke', { generation });
    check(revoked.revoked && (await settings()).mode === 'paused', 'revocation');
    await post(origin, '/api/work-device/challenge', { deviceId, generation }, { 'x-ct-channel': '1' }, 401);
    check(unexpected === 0 && policies.length === 0 && deviceCalls.every(call => call.status === 200), 'unexpected access');
    log('PASS status, unsupported writing, cancel, pause, revoke, external calls=0');
  } finally {
    receiver?.close();
    if (bridge) { await bridge.close(); }
    if (server) { server.closeAllConnections(); await new Promise(done => server.close(done)); }
    await app.close();
  }
}
run().then(() => process.exit(0)).catch(error => {
  log('FAIL ' + stage + ' ' + (error.label || error.name) + ' unexpected=' + unexpected);
  process.exit(1);
});
