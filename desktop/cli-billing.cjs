const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

const personal = new Set(['plus', 'pro', 'prolite', 'promax']);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function identity(value) {
  const { account, userId, workspaceRouting, requiresOpenaiAuth } = value ?? {};
  if (account?.type !== 'chatgpt' || requiresOpenaiAuth !== true || !nonempty(account.email) || !nonempty(userId) ||
      !nonempty(workspaceRouting?.chatgptAccountId) || workspaceRouting.backendOrigin !== 'https://chatgpt.com') {
    return null;
  }
  return fingerprint([userId, workspaceRouting.chatgptAccountId, account.email, account.planType]);
}

function subscriptionCheck(auth, usage, catalog, latest, model) {
  const accountKey = identity(auth);
  const plan = auth?.account?.planType;
  const check = { billingMode: 'unknown', apiKeyOverride: null, remaining: 'unknown', extraCharges: 'unknown', modelAllowed: false };
  const result = billingCheck => ({ accountKey, check: { ...check, billingCheck } });
  if (!personal.has(plan)) { return result('personal_only'); }
  if (!accountKey || accountKey !== identity(latest) || usage?.accountId !== auth.workspaceRouting.chatgptAccountId) {
    return result('account_mismatch');
  }
  check.billingMode = 'subscription';
  check.apiKeyOverride = false;
  const bucket = usage.rateLimitsByLimitId?.codex;
  if (!bucket || bucket.limitId !== 'codex' || bucket.planType !== plan || !isDeepStrictEqual(bucket, usage.rateLimits) ||
      bucket.individualLimit !== null || bucket.normalModelSlug !== null) { return result('usage_unverified'); }
  const windows = [bucket.primary];
  if (bucket.secondary !== null) { windows.push(bucket.secondary); }
  if (usage.ordinaryUsageAllowed === false || bucket.spendControlReached === true || bucket.rateLimitReachedType ||
      windows.some(row => Number.isFinite(row?.usedPercent) && row.usedPercent >= 100)) {
    check.remaining = 'exhausted';
    return result('limit_reached');
  }
  if (usage.ordinaryUsageAllowed !== true || bucket.spendControlReached !== false || bucket.rateLimitReachedType !== null ||
      windows.some(row => !Number.isSafeInteger(row?.usedPercent) || row.usedPercent < 0 ||
        !Number.isSafeInteger(row.windowDurationMins) || row.windowDurationMins < 1 ||
        !Number.isSafeInteger(row.resetsAt) || row.resetsAt <= Date.now() / 1000)) { return result('usage_unverified'); }
  check.remaining = 'available';
  const c = bucket.credits;
  if (c?.hasCredits === true || c?.unlimited === true || (typeof c?.balance === 'string' && /^\d+(?:\.\d+)?$/.test(c.balance) && /[1-9]/.test(c.balance))) {
    check.extraCharges = 'possible';
    return result('credits_available');
  }
  if (c?.hasCredits !== false || c.unlimited !== false || typeof c.balance !== 'string' || !/^0(?:\.0+)?$/.test(c.balance)) {
    return result('credits_unverified');
  }
  const matches = Array.isArray(catalog?.data) ? catalog.data.filter(row => row?.model === model) : [];
  if (!nonempty(model) || matches.length !== 1 || matches[0].hidden !== false ||
      matches[0].defaultServiceTier !== null || matches[0].modelSpecialty !== null || catalog.nextCursor !== null ||
      Object.keys(usage.rateLimitsByLimitId).length !== 1) { return result('model_unverified'); }
  check.modelAllowed = true;
  return { ...result('reload_unverified'), windowKey: fingerprint(windows.map(w => [w.windowDurationMins, w.resetsAt])) };
}

function billingStatus(provider, model, account, overridden) {
  const blocked = { billingMode: 'unknown', apiKeyOverride: null, extraCharges: 'unknown',
    remaining: 'unknown', allowUnknownRemaining: false, modelAllowed: false };
  if (overridden || account.authMethod === 'API 키') {
    return { ...blocked, billingMode: 'api', apiKeyOverride: true, extraCharges: 'possible', billingCheck: 'api_override' };
  }
  if (account.loggedIn !== true || !account.email) { return { ...blocked, billingCheck: 'account_unverified' }; }
  if (provider === 'claude_cli' && account.authMethod === 'Claude 구독' && account.firstParty &&
      ['max', 'pro', 'ultra'].includes(account.plan)) {
    const status = { ...blocked, billingMode: 'subscription', billingCheck: 'claude_credits_unverified' };
    if (account.plan !== 'max' || !account.identity) { return status; }
    if (account.maxCheck === 'credits_available') {
      return { ...status, billingCheck: account.maxCheck, extraCharges: 'possible' };
    }
    if (account.maxCheck === 'limit_reached') {
      return { ...status, billingCheck: account.maxCheck, remaining: 'exhausted' };
    }
    if (account.maxCheck !== 'claude_reload_unverified' || !account.windowKey || !model) { return status; }
    return { ...status, apiKeyOverride: false, remaining: 'available', modelAllowed: true, billingCheck: account.maxCheck };
  }
  if (provider !== 'codex_cli' || account.authMethod !== 'ChatGPT' || !account.check) {
    return { ...blocked, billingCheck: 'usage_unverified' };
  }
  return { ...blocked, ...account.check, modelAllowed: Boolean(model) && account.check.modelAllowed };
}

module.exports = { subscriptionCheck, billingStatus };
