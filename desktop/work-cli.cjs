const fs = require('node:fs');
const { billingStatus } = require('./cli-billing.cjs');
const { maxProfile } = require('./claude-max.cjs');
const { deviceTarget, matchesRun } = require('./work-device.cjs');
const path = require('node:path');
const { createHash, randomBytes, randomUUID } = require('node:crypto');

const hasWorkFields = data => ['workInputVersion', 'executionHash', 'ticket', 'confirmUnknownRemaining', 'device', 'deviceRun'].some(key => Object.hasOwn(data, key));
const STATUS_KEYS = ['workInputVersion', 'provider', 'requestId', 'executionHash'];
const CONFIRM_KEYS = [...STATUS_KEYS, 'ticket'];
const CHAT_KEYS = [...CONFIRM_KEYS, 'prompt', 'confirmUnknownRemaining'];
const SAFE_ENV = ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL'];
const API_ENV = /^(?:OPENAI_|CODEX_API_KEY|ANTHROPIC_|CLAUDE_CODE_(?:OAUTH_TOKEN|USE_)|CLAUDE_CONFIG_DIR|CODEX_HOME)/i;
const validDigest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
const revision = value => Number.isSafeInteger(value) && value > 0;
const validMeta = (data, keys) => data.workInputVersion === 1 && validDigest(data.executionHash)
  && typeof data.requestId === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(data.requestId)
  && Object.keys(data).length === keys.length && keys.every(key => Object.hasOwn(data, key));

function workEvidence(provider, model, account, overridden, proof, sequence) {
  if (!proof) {
    return { model, account: { loggedIn: account.loggedIn, authMethod: account.authMethod },
      accountGeneration: sequence, billingRevision: sequence, ...billingStatus(provider, model, account, overridden) };
  }
  const method = provider === 'codex_cli' ? 'ChatGPT' : 'Claude 구독';
  const api = overridden || account.authMethod === 'API 키';
  const verified = !api && account.loggedIn === true && account.authMethod === method && account.email
    && revision(proof?.accountGeneration) && revision(proof?.billingRevision);
  return {
    model,
    account: { loggedIn: account.loggedIn, authMethod: account.authMethod },
    accountGeneration: verified ? proof.accountGeneration : sequence,
    billingRevision: verified ? proof.billingRevision : sequence,
    modelAllowed: Boolean(model) && proof.modelAllowed === true,
    billingMode: api || proof?.billingMode === 'api' ? 'api' : verified && proof.billingMode === 'subscription' ? 'subscription' : 'unknown',
    apiKeyOverride: api || proof?.apiKeyOverride === true ? true : verified && proof.apiKeyOverride === false ? false : null,
    extraCharges: verified && ['blocked', 'possible'].includes(proof.extraCharges) ? proof.extraCharges : 'unknown',
    remaining: verified && ['available', 'exhausted'].includes(proof.remaining) ? proof.remaining : 'unknown',
    allowUnknownRemaining: Boolean(verified && proof.allowUnknownRemaining === true),
  };
}

function reloadEligible(status) {
  return status.billingCheck === 'reload_unverified' && status.extraCharges === 'unknown'
    && status.account.loggedIn === true && status.account.authMethod === 'ChatGPT'
    && status.billingMode === 'subscription' && status.apiKeyOverride === false
    && status.modelAllowed === true && status.remaining === 'available' && !status.allowUnknownRemaining;
}

function maxEligible(status) {
  return status.billingCheck === 'claude_reload_unverified' && status.extraCharges === 'unknown'
    && status.account.loggedIn === true && status.account.authMethod === 'Claude 구독'
    && status.billingMode === 'subscription' && status.apiKeyOverride === false
    && status.modelAllowed === true && status.remaining === 'available' && !status.allowUnknownRemaining;
}

function allowed(status, confirmUnknownRemaining, confirmedOnPc) {
  if (confirmedOnPc === true) { return confirmUnknownRemaining === false && (reloadEligible(status) || maxEligible(status)); }
  return !status.billingCheck && status.modelAllowed && status.billingMode === 'subscription' && status.apiKeyOverride === false
    && status.extraCharges === 'blocked' && (status.remaining === 'available'
      || (status.remaining === 'unknown' && status.allowUnknownRemaining && confirmUnknownRemaining === true));
}

function createWorkCli({ defaultDirectory, env, execution, buildArguments, readAccount, readWorkBilling, showWorkDialog, workDevice, CliAiError }) {
  const seen = new Map();
  let session = null;
  let pending = null;
  const refused = () => new CliAiError('업무 요청의 승인·계정·비용 또는 실행 설정을 다시 확인해 주세요.', 409);
  const expired = ticket => Date.now() < ticket.created || Date.now() - ticket.created >= 120000;

  function consume(data, owner) {
    const current = pending;
    if (!current || current.owner !== owner || current.ticketHash !== digest(data.ticket)) { throw refused(); }
    pending = null;
    if (expired(current) || STATUS_KEYS.some(key => data[key] !== current[key])) { throw refused(); }
    return current;
  }

  function profile(provider, cwd) {
    if (path.dirname(cwd) !== fs.realpathSync(defaultDirectory)) { throw refused(); }
    const { executable, model: configuredModel, cwd: configuredDirectory } = execution(provider);
    const max = provider === 'claude_cli' && !readWorkBilling ? maxProfile(configuredModel, cwd) : null;
    const model = max?.model ?? configuredModel;
    const file = fs.statSync(executable, { bigint: true });
    if (!file.isFile() || !path.isAbsolute(executable)) { throw refused(); }
    const childEnv = Object.fromEntries(SAFE_ENV.filter(key => env[key]).map(key => [key, env[key]]));
    const args = buildArguments(provider, model);
    if (max) {
      Object.assign(childEnv, max.env);
      args[args.indexOf('--output-format') + 1] = 'stream-json';
      args.push('--input-format', 'stream-json', '--verbose', '--max-turns', '1', ...max.restrictions);
    }
    if (provider === 'codex_cli') { args.splice(1, 0, '-c', 'model_provider="openai"'); }
    return {
      executable, model, cwd, configuredDirectory, args, env: childEnv,
      ...(max ? { maxFlags: max.flags, configuredModel } : {}),
      identity: [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join('-'),
      overridden: Object.keys(env).some(key => API_ENV.test(key) && env[key]),
    };
  }

  async function inspect(data, cwd, prior, run) {
    const { provider, requestId } = data;
    const plan = profile(provider, cwd);
    const planHash = digest(JSON.stringify(plan));
    if (prior && (planHash !== prior.planHash || plan.overridden)) { throw refused(); }
    try {
      fs.mkdirSync(cwd, { mode: 0o700 });
    } catch {
      throw new CliAiError('업무 전용 임시 폴더를 준비할 수 없습니다.', 409);
    }
    try {
      function verify(account) {
        const proof = readWorkBilling?.({ provider, account, plan });
        const status = workEvidence(provider, plan.model, account, plan.overridden, proof, seen.size);
        if (planHash !== digest(JSON.stringify(profile(provider, cwd))) || fs.realpathSync(cwd) !== cwd || fs.readdirSync(cwd).length) { throw refused(); }
        const fingerprint = digest(JSON.stringify({ account, status }));
        if (prior && (expired(prior) || prior.fingerprint !== fingerprint)) { throw refused(); }
        if (run && !allowed(status, data.confirmUnknownRemaining, prior.confirmedOnPc)) { throw refused(); }
        return { planHash, fingerprint, status, email: account.email, tier: account.tier };
      }
      if (run && plan.maxFlags) { return await run(plan, verify); }
      const verified = verify(plan.overridden ? { loggedIn: null } : await readAccount(provider, requestId, plan));
      if (!run) { return verified; }
      return await run(plan);
    } finally {
      try {
        fs.rmdirSync(cwd);
      } catch {
        throw new CliAiError('업무 전용 임시 폴더를 정리하지 못했습니다. 실행 결과를 확인해 주세요.', 500);
      }
    }
  }

  return {
    handles: data => seen.has(data.requestId.toLowerCase()) || hasWorkFields(data),
    state(data, owner) {
      if (!validMeta(data, STATUS_KEYS)) { throw new CliAiError('업무 실행 상태 조회 항목을 확인해 주세요.'); }
      const record = seen.get(data.requestId.toLowerCase());
      if (!owner || owner !== session || !record || STATUS_KEYS.some(key => record[key] !== data[key])) {
        throw new CliAiError('같은 연결에서 확인한 업무 요청만 조회할 수 있습니다.', 409);
      }
      return { ...record };
    },
    async status(data, owner, signal) {
      const bound = Object.hasOwn(data, 'device');
      if (!owner || !validMeta(data, bound ? [...STATUS_KEYS, 'device'] : STATUS_KEYS) ||
          (bound && (!workDevice || !deviceTarget(data.device)))) { throw new CliAiError('업무 입력 버전과 확인 항목을 확인해 주세요.'); }
      if (bound) { data = { ...data, device: Object.freeze({ ...data.device }) }; }
      if ((session && session !== owner) || seen.has(data.requestId.toLowerCase())) { throw refused(); }
      if (seen.size >= 1024) { throw new CliAiError('확인한 요청이 많습니다. 데스크톱 앱을 다시 연결해 주세요.', 409); }
      session = owner;
      seen.set(data.requestId.toLowerCase(), { ...data, state: 'not_started' });
      pending = null;
      const cwd = path.join(fs.realpathSync(defaultDirectory), 'work-' + randomUUID());
      const { planHash, fingerprint, status } = await inspect(data, cwd);
      if (signal.aborted || session !== owner) { throw refused(); }
      const ticket = randomBytes(32).toString('hex');
      const canConfirmReload = data.provider === 'codex_cli' && !readWorkBilling
        && typeof showWorkDialog === 'function' && reloadEligible(status);
      const canConfirmClaudeMax = data.provider === 'claude_cli' && !readWorkBilling
        && typeof showWorkDialog === 'function' && maxEligible(status);
      pending = { ...data, planHash, fingerprint, status, canConfirmReload, canConfirmClaudeMax, owner, created: Date.now(), cwd, ticketHash: digest(ticket) };
      return { ...data, ...status, ticket, ...(canConfirmReload ? { canConfirmReload: true } : {}),
        ...(canConfirmClaudeMax ? { canConfirmClaudeMax: true } : {}) };
    },
    async confirm(data, owner, signal) {
      if (!validMeta(data, CONFIRM_KEYS) || !validDigest(data.ticket)) {
        throw new CliAiError('PC 확인에는 요청 정보와 기존 확인 번호만 사용할 수 있습니다.');
      }
      const current = consume(data, owner);
      const max = current.canConfirmClaudeMax && current.provider === 'claude_cli';
      if (current.confirmedOnPc || !(max || (current.canConfirmReload && current.provider === 'codex_cli'))) { throw refused(); }
      const { email, status, tier } = await inspect(data, current.cwd, current);
      if (!email || !(max ? maxEligible(status) : reloadEligible(status)) ||
          signal.aborted || session !== owner || expired(current)) { throw refused(); }
      const timeout = AbortSignal.timeout(Math.max(0, current.created + 120000 - Date.now()));
      const dialogSignal = AbortSignal.any([signal, timeout]);
      let result;
      try {
        result = await showWorkDialog({
          type: 'question', title: max ? 'CoffeeTide · Claude Max 한 번 작성' : 'CoffeeTide · Codex 한 번 작성',
          message: '이 계정의 자동 충전이 꺼져 있나요?',
          detail: max
            ? `Claude ${tier === 'max_20x' ? 'Ultra (기존 Max 20x)' : 'Max'} 계정  ${email}\n모델  ${status.model}\n요청 번호  ${current.executionHash.slice(0, 10)}\n\n구독 한도가 남아 있고 Usage credits 결제가 비활성입니다. Claude 설정 → 사용량에서 이 계정의 자동 충전이 꺼져 있는지 확인하세요. 요청 번호가 다르거나 확인할 수 없으면 취소하세요. 구독 사용량이 줄어듭니다.`
            : `ChatGPT 계정  ${email}\n모델  ${status.model}\n요청 번호  ${current.executionHash.slice(0, 10)}\n\n캔버스의 요청 번호와 같은지 대조하세요. ChatGPT 설정 → 사용량에서 이 계정의 자동 충전이 꺼져 있음을 방금 확인한 경우에만 진행하세요. 확인할 수 없으면 취소하세요. 구독 사용량이 줄어듭니다.`,
          checkboxLabel: '이 계정의 자동 충전이 꺼져 있음을 직접 확인했습니다.',
          checkboxChecked: false, buttons: ['취소', '한 번 작성'], defaultId: 0, cancelId: 0, signal: dialogSignal,
        });
      } catch {
        throw new CliAiError('PC 확인창을 열지 못해 작성을 취소했습니다. 데스크톱 앱을 확인해 주세요.', 409);
      }
      if (dialogSignal.aborted || session !== owner || expired(current)) { throw refused(); }
      if (result?.response !== 1 || result.checkboxChecked !== true) {
        throw new CliAiError('자동 충전 꺼짐을 확인하지 않아 작성을 취소했습니다.', 409);
      }
      const ticket = randomBytes(32).toString('hex');
      pending = { ...current, confirmedOnPc: true, ticketHash: digest(ticket) };
      return { ...data, ticket, confirmedOnPc: true };
    },
    async chat(data, owner, run, signal, cancel) {
      const bound = Object.hasOwn(data, 'deviceRun');
      if (!validMeta(data, bound ? [...CHAT_KEYS, 'deviceRun'] : CHAT_KEYS) || !validDigest(data.ticket) || typeof data.confirmUnknownRemaining !== 'boolean' || /[\ud800-\udfff]/u.test(data.prompt)) {
        throw new CliAiError('업무 입력 형식과 한 번 작성 확인을 다시 확인해 주세요.');
      }
      const current = consume(data, owner);
      if (bound !== Boolean(current.device) || (bound && !matchesRun(current.device, data.deviceRun)) ||
        digest(data.prompt) !== current.executionHash
        || !allowed(current.status, data.confirmUnknownRemaining, current.confirmedOnPc)) { throw refused(); }
      const record = seen.get(current.requestId.toLowerCase());
      if (!record || session !== owner || record.state !== 'not_started') { throw refused(); }
      record.state = 'unknown';
      try {
        const launch = () => inspect(data, current.cwd, current, async (plan, verify) => {
          if (signal.aborted || expired(current) || session !== owner) { throw refused(); }
          if (!verify) { record.state = 'running'; }
          const reply = await run(plan, verify && (account => {
            if (session !== owner || record.state !== 'unknown') { throw refused(); }
            verify(account);
            record.state = 'running';
          }));
          record.state = 'completed';
          return reply;
        });
        return bound ? await workDevice.execute(data, current.status, signal, cancel, launch) : await launch();
      } catch (error) {
        if (record.state === 'unknown') { record.state = 'not_started'; }
        else if (record.state === 'running') { record.state = 'unknown'; }
        throw error;
      }
    },
    invalidate() { pending = null; },
    cancel(requestId, owner) {
      if (owner !== session) { return false; }
      if (!requestId) { seen.clear(); session = null; }
      if (!pending || pending.owner !== owner || (requestId && requestId !== pending.requestId)) { return false; }
      pending = null;
      return true;
    },
  };
}

module.exports = { createWorkCli, hasWorkFields };
