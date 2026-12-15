const fs = require('node:fs');
const path = require('node:path');
const { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } = require('node:crypto');

const hash = value => createHash('sha256').update(value).digest('hex');
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
const challengeValue = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const exact = (data, fields) => data && typeof data === 'object' && !Array.isArray(data)
  && Object.keys(data).length === fields.length && fields.every(key => Object.hasOwn(data, key));
const registered = data => uuid(data?.deviceId) && Number.isSafeInteger(data.generation) && data.generation > 0;
const deviceTarget = data => exact(data, ['deviceId', 'generation']) && registered(data);
const error = message => Object.assign(new Error(message), { status: 409 });
const unavailable = () => error('등록 PC 연결이나 서버 응답을 확인하지 못했습니다. 작업함에서 상태를 확인해 주세요.');
const signature = (key, data) => sign(null, Buffer.from(JSON.stringify(data)), key).toString('base64url');

function matchesRun(device, run) {
  return deviceTarget(device) && exact(run, ['runId', 'deviceId', 'generation', 'approvalHash'])
    && uuid(run.runId) && device.deviceId === run.deviceId && device.generation === run.generation
    && typeof run.approvalHash === 'string' && /^[0-9a-f]{64}$/.test(run.approvalHash);
}

function createWorkDevice({ origin, directory, safeStorage, showDialog, fetchImpl = fetch }) {
  const url = new URL(origin);
  if (url.origin !== origin || (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw unavailable();
  }
  const keyFile = path.join(directory, 'work-device-' + hash(origin) + '.bin');

  function privateKey(create) {
    try {
      if (!safeStorage?.isEncryptionAvailable() || (process.platform === 'linux' &&
          !['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6'].includes(safeStorage.getSelectedStorageBackend()))) {
        throw unavailable();
      }
      if (create && !fs.existsSync(keyFile)) {
        const { privateKey: key } = generateKeyPairSync('ed25519');
        const encoded = key.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
        fs.writeFileSync(keyFile, safeStorage.encryptString(encoded), { flag: 'wx', mode: 0o600 });
      }
      const decoded = safeStorage.decryptString(fs.readFileSync(keyFile));
      const key = createPrivateKey({ key: Buffer.from(decoded, 'base64url'), format: 'der', type: 'pkcs8' });
      if (key.asymmetricKeyType !== 'ed25519') { throw unavailable(); }
      return key;
    } catch {
      throw error('이 PC에서 등록 키를 안전하게 보관하거나 읽을 수 없습니다. PC 등록 상태를 확인해 주세요.');
    }
  }

  async function setup(data, signal) {
    if (data?.action === 'identity' && exact(data, ['action'])) {
      return { publicKey: createPublicKey(privateKey(true)).export({ format: 'der', type: 'spki' }).toString('base64url') };
    }
    if (data?.action !== 'confirm' || !exact(data, ['action', 'owner', 'deviceId', 'generation', 'challenge', 'code']) ||
        !registered(data) || !uuid(data.owner) || !challengeValue(data.challenge) ||
        typeof data.code !== 'string' || !/^\d{6}$/.test(data.code)) { throw unavailable(); }
    const { owner, deviceId, generation, challenge, code } = data;
    const key = privateKey(false);
    const dialogSignal = AbortSignal.any([signal, AbortSignal.timeout(300000)]);
    let answer;
    try {
      answer = await showDialog({
        title: 'CoffeeTide · PC 등록', type: 'question', message: '등록 번호 ' + code,
        detail: origin + '\n현재 웹 화면의 번호와 일치할 때만 이 PC를 등록하세요. 이전에 등록한 PC는 실행할 수 없게 됩니다.',
        checkboxLabel: '웹 화면과 번호가 같은지 확인했습니다.', checkboxChecked: false,
        buttons: ['취소', '이 PC 등록'], defaultId: 0, cancelId: 0, signal: dialogSignal,
      });
    } catch {
      throw error('등록 확인창을 열지 못했습니다. 데스크톱 앱을 확인해 주세요.');
    }
    if (dialogSignal.aborted || answer?.response !== 1 || answer.checkboxChecked !== true) {
      throw error('PC 등록 확인을 취소했습니다.');
    }
    return { signature: signature(key, ['enroll', owner, deviceId, generation, challenge, code]) };
  }

  async function openSession({ deviceId, generation }, signal, beforeRequest) {
    const key = privateKey(false);
    let token;
    async function post(route, payload, retryResult = false, cleanup = false) {
      const body = JSON.stringify(payload);
      const pathname = '/api/work-device/' + route;
      const headers = { 'Content-Type': 'application/json' };
      if (beforeRequest && !token) { headers['x-ct-channel'] = '1'; }
      if (token) {
        const time = Date.now();
        const nonce = randomUUID();
        headers.Authorization = 'Bearer ' + token;
        headers['x-ct-time'] = String(time);
        headers['x-ct-nonce'] = nonce;
        headers['x-ct-signature'] = signature(key, ['POST', pathname, hash(body), deviceId, generation, time, nonce, hash(token)]);
      }
      const timeout = AbortSignal.timeout(8000);
      const requestSignal = cleanup ? timeout : AbortSignal.any([signal, timeout]);
      if (requestSignal.aborted) { throw unavailable(); }
      beforeRequest?.(route);
      try {
        const response = await fetchImpl(origin + pathname, {
          method: 'POST', body, headers, signal: requestSignal, credentials: 'omit', redirect: 'error', cache: 'no-store',
        });
        if (!response.ok) {
          if (beforeRequest && [401, 403, 404, 409, 429].includes(response.status)) {
            throw Object.assign(unavailable(), { stopChannel: true });
          }
          if (retryResult && !signal.aborted && [502, 503, 504].includes(response.status)) { return post(route, payload); }
          throw unavailable();
        }
        return await response.json();
      } catch (issue) {
        if (issue?.stopChannel) { throw issue; }
        if (retryResult && !signal.aborted && !issue?.status) { return post(route, payload); }
        throw unavailable();
      }
    }
    const challenge = (await post('challenge', { deviceId, generation }))?.challenge;
    if (!challengeValue(challenge)) { throw unavailable(); }
    const session = await post('session', { deviceId, generation, challenge,
      signature: signature(key, ['session', deviceId, generation, challenge]) });
    if (typeof session?.token !== 'string' || session.token.length > 4096 ||
        !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(session.token)) { throw unavailable(); }
    token = session.token;
    return post;
  }

  async function execute(data, status, signal, cancel, launch) {
    const { requestId, provider, executionHash, confirmUnknownRemaining, deviceRun } = data;
    const { deviceId, generation, runId, approvalHash } = deviceRun;
    const post = await openSession({ deviceId, generation }, signal);
    const path = 'runs/' + runId + '/attempts';
    const claim = await post(path, {
      requestId, approvalHash, executionHash, provider, model: status.model, accountGeneration: status.accountGeneration,
      billingRevision: status.billingRevision, confirmUnknownRemaining, bytes: Buffer.byteLength(data.prompt),
    });
    if (claim?.runId !== runId || !uuid(claim.attemptId) || claim.status !== 'claimed' || claim.seq !== 1) { throw unavailable(); }
    const { attemptId } = claim;
    let seq = 1;
    async function event(kind, expected, extra) {
      const packet = { seq: ++seq, kind, ...extra };
      const reply = await post(path + '/' + attemptId + '/events', packet, kind === 'result', kind === 'unknown');
      if (reply?.runId !== runId || reply.attemptId !== attemptId || reply.seq !== packet.seq ||
          reply.status !== expected || reply.launch !== (kind === 'start')) { throw unavailable(); }
    }
    await event('start', 'running');
    if (signal.aborted) { throw unavailable(); }
    let pending, lost;
    const timer = setInterval(() => {
      if (pending || lost || signal.aborted) { return; }
      pending = event('renew', 'running').catch(issue => {
        lost = issue;
        cancel();
      }).finally(() => { pending = undefined; });
    }, 20000);
    let reply;
    try {
      try {
        reply = await launch();
      } finally {
        clearInterval(timer);
        await pending;
      }
      if (signal.aborted || lost) { throw unavailable(); }
    } catch (issue) {
      if (lost) { throw lost; }
      await event('unknown', 'unknown');
      throw issue;
    }
    await event('result', 'succeeded', { content: reply.answer, responseModel: reply.model });
    return { answer: '저장 완료', provider, requestId, configuredModel: reply.configuredModel,
      model: reply.model, runId, status: 'succeeded' };
  }

  return { setup, execute, openSession };
}

module.exports = { createWorkDevice, deviceTarget, matchesRun };
