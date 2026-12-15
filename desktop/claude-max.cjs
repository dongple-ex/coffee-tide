const { createHash, randomUUID } = require('node:crypto');
const { claudeAccount } = require('./cli-account.cjs');

const currentModels = new Map([['sonnet', 'claude-sonnet-5-5'], ['opus', 'claude-opus-5-5'], ['haiku', 'claude-haiku-5-5']]);
const standard = new Set([
  ...currentModels.values(),
  'claude-sonnet-5', 'claude-sonnet-4-6',
  'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6',
  'claude-haiku-4-5-20251001',
]);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function maxProfile(selected, cwd) {
  const alias = selected || 'sonnet';
  const model = currentModels.get(alias) ?? alias;
  if (!standard.has(model)) { return null; }
  const options = { fastMode: false, fastModePerSessionOptIn: true, switchModelsOnFlag: false, availableModels: [model] };
  const restrictions = ['--restricted', '--settings', JSON.stringify(options)];
  const flags = ['--safe-mode', ...restrictions, '--model', model];
  const env = { CLAUDE_CODE_DISABLE_FAST_MODE: '1', CLAUDE_CODE_DISABLE_1M_CONTEXT: '1', ANTHROPIC_CONFIG_DIR: cwd };
  return { flags, restrictions, env, model };
}

function maxAccount(raw) {
  const account = claudeAccount(raw);
  const firstParty = raw.apiProvider === 'firstParty' && raw.apiKeySource == null;
  const tier = raw.planTier;
  if (!firstParty || !account.loggedIn || !account.email || account.authMethod !== 'Claude 구독' ||
      raw.subscriptionType !== 'max' || !['max_5x', 'max_20x'].includes(tier) ||
      raw.storedClaudeAiLogin !== true || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(raw.orgId) ||
      raw.orgId !== raw.storedLoginOrganizationUuid || typeof raw.loginExpiresAt !== 'string' ||
      !(Date.parse(raw.loginExpiresAt) > Date.now() + 120000) ||
      Object.keys(raw).some(key => /credit|billing|overage|autoReload|usage|rateLimit/i.test(key))) {
    return { ...account, firstParty };
  }
  return { ...account, firstParty, tier, identity: digest([raw.orgId, raw.loginExpiresAt, raw.planTier]) };
}

function matchesLogin(info, account, model) {
  const current = info?.account;
  const names = account.tier === 'max_20x' ? ['Claude Max', 'Claude Ultra'] : ['Claude Max'];
  return current?.apiProvider === 'firstParty' && current.apiKeySource == null && current.tokenSource == null &&
    current.email === account.email && current.organization === account.organization &&
    names.includes(current.subscriptionType) && info.fast_mode_state === 'off' &&
    Array.isArray(info.models) && info.models.some(row => row.value === model || currentModels.get(row.value) === model);
}

function checkUsage(account, data) {
  const limits = data?.rate_limits;
  const extra = limits?.extra_usage;
  const spend = limits?.spend;
  const usage = data?.session?.model_usage;
  if (data?.subscription_type !== 'max' || data.rate_limits_available !== true || !limits ||
      data.session?.total_cost_usd !== 0 || !usage || typeof usage !== 'object' || Array.isArray(usage) ||
      Object.keys(usage).length || data.behaviors != null) { return; }
  if (extra?.is_enabled !== false || extra.credits_can_pay !== 'no' || spend?.enabled !== false ||
      !(spend.auto_reload === null || spend.auto_reload === false) || !(spend.balance === null || spend.balance === 0)) {
    if (extra?.is_enabled === true || extra?.credits_can_pay === 'yes' || spend?.enabled === true || spend?.auto_reload) {
      account.maxCheck = 'credits_available';
    }
    return;
  }
  const rows = limits.limits;
  if (!Array.isArray(rows) || !rows.some(row => row?.kind === 'weekly_all') ||
      (limits.five_hour === null ? account.tier !== 'max_20x' || rows.some(row => row?.kind === 'session')
        : !limits.five_hour || !rows.some(row => row?.kind === 'session')) ||
      !Array.isArray(limits.model_scoped)) { return; }
  const fableRow = row => row?.kind === 'weekly_scoped' && row.scope?.model?.display_name === 'Fable' &&
    row.scope.model.id === null && row.scope.surface === null;
  const separateFable = rows.some(fableRow) && limits.model_scoped.some(item => item?.display_name === 'Fable');
  const windows = [limits.seven_day, ...limits.model_scoped.filter(item => !separateFable || item?.display_name !== 'Fable')];
  if (limits.five_hour) { windows.push(limits.five_hour); }
  for (const key of ['seven_day_oauth_apps', 'seven_day_opus', 'seven_day_sonnet']) {
    if (limits[key] != null) { windows.push(limits[key]); }
  }
  const meters = [
    ...windows.map(item => [item?.utilization, item?.utilization_precise, item?.resets_at]),
    ...rows.filter(row => !separateFable || !fableRow(row)).map(row => [row?.percent, row?.percent_precise, row?.resets_at, row?.kind]),
  ];
  const validPercent = value => Number.isFinite(value) && value >= 0;
  if (meters.some(([value, precise, reset]) => !validPercent(value) || (precise != null && !validPercent(precise)) ||
      typeof reset !== 'string' || !(Date.parse(reset) > Date.now()))) { return; }
  if (meters.some(([value, precise]) => value >= 100 || precise >= 100)) {
    account.maxCheck = 'limit_reached';
    return;
  }
  account.windowKey = digest([meters, extra.is_enabled, extra.credits_can_pay, spend.enabled, spend.auto_reload, spend.balance]);
  account.maxCheck = 'claude_reload_unverified';
}

function control(request_id, request) {
  return { type: 'control_request', request_id, request };
}

async function maxSession(run, requestId, plan, timeout, authorize, prompt) {
  const { cwd, executable, model, env, maxFlags } = plan;
  const start = Date.now();
  const auth = await run(requestId, executable, [...maxFlags, 'auth', 'status', '--json'], cwd, '',
    Math.min(timeout, 12000), undefined, [0], env);
  const account = maxAccount(JSON.parse(auth));
  if (!account.identity) { return { account }; }
  const init = randomUUID(), usage = randomUUID();
  let waiting = init, sent = false, result;
  const responseModels = [];
  const protocol = {
    initial: control(init, { subtype: 'initialize' }),
    onLine(line, input) {
      if (!line.trim()) { return; }
      const packet = JSON.parse(line);
      if (sent) {
        if (packet.type === 'assistant' && packet.parent_tool_use_id == null &&
            (packet.message?.role === undefined || packet.message.role === 'assistant') && packet.message?.model !== undefined) {
          responseModels.push(packet.message.model);
        }
        if (packet.type === 'result') {
          if (result) { throw new Error('duplicate_result'); }
          result = packet;
        }
        return;
      }
      const reply = packet.response;
      if (packet.type !== 'control_response' || !waiting || reply?.request_id !== waiting || reply.subtype !== 'success') {
        throw new Error('unexpected_billing_response');
      }
      if (waiting === init) {
        if (!matchesLogin(reply.response, account, model)) { throw new Error('account_mismatch'); }
        waiting = usage;
        input.write(JSON.stringify(control(usage, { subtype: 'get_usage', skip_behaviors: true })) + '\n');
        return;
      }
      waiting = null;
      checkUsage(account, reply.response);
      if (!authorize || account.maxCheck !== 'claude_reload_unverified') { input.end(); return; }
      authorize(account);
      sent = true;
      input.end(JSON.stringify({ type: 'user', session_id: '', parent_tool_use_id: null,
        message: { role: 'user', content: prompt } }) + '\n');
    },
  };
  await run(requestId, executable, plan.args, cwd, '', Math.max(1, timeout - (Date.now() - start)), protocol, [0], env);
  return { account, result, sent, responseModels };
}

module.exports = { maxProfile, maxSession };
