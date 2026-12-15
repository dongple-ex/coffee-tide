const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { tmpdir } = require('node:os');
const { createCliAi } = require('../cli-ai.cjs');

const model = 'sample-model';
function setup(t, options = {}) {
  const owner = Symbol();
  const calls = [], runs = [];
  const account = {
    account: { type: 'chatgpt', email: 'mock@example.invalid', planType: 'prolite' },
    userId: randomUUID(), requiresOpenaiAuth: true,
    workspaceRouting: { chatgptAccountId: randomUUID(), backendOrigin: 'https://chatgpt.com' },
  };
  const bucket = {
    limitId: 'codex', planType: 'prolite', normalModelSlug: null, individualLimit: null, spendControlReached: false,
    primary: { usedPercent: 19, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 },
    secondary: null, rateLimitReachedType: null, credits: { hasCredits: false, unlimited: false, balance: '0.00' },
  };
  const limits = { accountId: account.workspaceRouting.chatgptAccountId, ordinaryUsageAllowed: true,
    rateLimits: bucket, rateLimitsByLimitId: { codex: bucket }, rateLimitResetCredits: { availableCount: 1 } };
  const models = { data: [{ model, hidden: false, defaultServiceTier: null, modelSpecialty: null }], nextCursor: null };
  const state = { account, limits, bucket, models, env: {} };
  const ai = createCliAi({
    defaultDirectory: tmpdir(), settings: { codex_cli: { model }, claude_cli: { model } },
    resolve: () => process.execPath, env: state.env, ...options,
    spawnProcess(file, args, opts) {
      const child = new EventEmitter();
      const auth = args.includes('auth') && args.includes('status') && !args.includes('-p');
      const meter = args.includes('--input-format') && args.includes('stream-json');
      const metadata = args[0] === 'app-server' || auth || meter;
      if (auth) { calls.push({ args, env: opts.env }); }
      if (!metadata) { runs.push({ args, opts }); }
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      child.kill = () => setImmediate(() => child.emit('close', 1));
      child.stdin = new Writable({ write(chunk, encoding, done) {
        if (meter) {
          const msg = JSON.parse(chunk.toString());
          if (msg.type === 'user') {
            runs.push({ args, opts, text: msg.message.content });
          } else {
            assert.equal(msg.type, 'control_request');
            const init = msg.request.subtype === 'initialize';
            if (!init) { assert.deepEqual(msg.request, { subtype: 'get_usage', skip_behaviors: true }); }
            const response = init ? { account: state.init, fast_mode_state: state.fast, models: [{ value: 'sonnet' }, { value: 'opus' }] } : state.usage;
            const packet = { type: 'control_response', response: { request_id: msg.request_id, subtype: 'success', response } };
            setImmediate(() => child.stdout.write(JSON.stringify(packet) + '\n'));
          }
        }
        if (args[0] === 'app-server') {
          for (const line of chunk.toString().trim().split('\n')) {
            const { id, method, params } = JSON.parse(line);
            calls.push({ method, params });
            if (id) {
              if (id === state.closeAt) { child.stdin.end(); continue; }
              const accountResult = id === 5 && Object.hasOwn(state, 'latest') ? state.latest : state.account;
              const result = { 'account/read': accountResult, 'account/rateLimits/read': state.limits,
                'model/list': state.models, initialize: {} }[method];
              const reply = JSON.stringify(id === state.errorAt ? { id, error: { code: -32601 } } : { id, result }) + '\n';
              setImmediate(() => child.stdout.write(reply));
            }
          }
        }
        done();
      } });
      child.stdin.on('finish', () => setImmediate(() => {
        if (args.includes('auth')) {
          child.stdout.end(JSON.stringify(state.claude ?? { authMethod: 'claude.ai', apiProvider: 'firstParty', loggedIn: true,
            subscriptionType: 'max', email: 'test@example.invalid' }));
        } else if (meter) {
          if (runs.some(entry => entry.opts === opts)) {
            if (state.onModel) { state.onModel(child); return; }
            child.stdout.end(JSON.stringify({ type: 'result', subtype: 'success', result: '모의 응답' }) + '\n');
          } else { child.stdout.end(); }
        } else if (args.includes('-p')) {
          child.stdout.end(JSON.stringify({ result: '모의 응답', model: args[args.indexOf('--model') + 1] }));
        } else if (args[0] === 'exec') {
          if (state.onModel) { state.onModel(child); return; }
          child.stdout.end('{"type":"item.completed","item":{"type":"agent_message","text":"모의 응답"}}\n{"type":"turn.completed"}');
        }
        child.emit('close', 0);
      }));
      return child;
    },
  });
  t.after(() => ai.close());
  const prompt = '모의 업무 선택문';
  const meta = { workInputVersion: 1, provider: 'codex_cli', requestId: randomUUID(),
    executionHash: createHash('sha256').update(prompt).digest('hex') };
  const status = (provider = 'codex_cli') => ai.workStatus({ ...meta, provider }, owner);
  const run = s => ai.chat({ ...meta, provider: s.provider, ticket: s.ticket, prompt, confirmUnknownRemaining: false }, owner);
  const confirm = async (s, extra = {}, who = owner) =>
    ai.confirmWork({ ...meta, provider: s.provider, ticket: s.ticket, ...extra }, who);
  return { state, status, calls, runs, run, ai, owner, confirm, meta, prompt };
}

test('a personal Codex account with zero credits is not proof of the automatic reload setting', async t => {
  const { state, status, calls, runs, run } = setup(t);
  const s = await status();
  assert.equal(s.billingMode, 'subscription');
  assert.equal(s.apiKeyOverride, false);
  assert.equal(s.remaining, 'available');
  assert.equal(s.extraCharges, 'unknown');
  assert.equal(s.billingCheck, 'reload_unverified');
  assert.equal(s.modelAllowed, true);
  assert.ok(calls.some(c => c.method === 'account/rateLimits/read'));
  assert.ok(calls.some(c => c.method === 'model/list'));
  assert.ok(calls.every(c => ['initialize', 'initialized', 'account/read', 'account/rateLimits/read', 'model/list'].includes(c.method)));
  assert.ok(calls.filter(c => c.method === 'account/read').every(c => c.params.refreshToken === false));
  const result = JSON.stringify(s);
  for (const marker of ['mock@', state.limits.accountId, state.account.userId, 'usedPercent', 'balance']) {
    assert.equal(result.includes(marker), false);
  }
  await assert.rejects(run(s), { status: 409 });
  assert.equal(runs.length, 0);
});

test('Claude login alone does not establish a usage credit block', async t => {
  const { status, run, runs } = setup(t);
  const s = await status('claude_cli');
  assert.equal(s.billingMode, 'subscription');
  assert.equal(s.billingCheck, 'claude_credits_unverified');
  assert.equal(s.extraCharges, 'unknown');
  await assert.rejects(run(s), { status: 409 });
  assert.equal(runs.length, 0);
});

for (const [name, change, check] of [
  ['unsupported usage method', s => { s.errorAt = 3; }, 'usage_unverified'],
  ['early close before final account', s => { s.closeAt = 5; }, 'usage_unverified'],
  ['failed model list', s => { s.errorAt = 4; }, 'model_unverified'],
  ['duplicate model', s => { s.models.data.push({ ...s.models.data[0] }); }, 'model_unverified'],
  ['incomplete model list', s => { s.models.nextCursor = 'more'; }, 'model_unverified'],
  ['special model', s => { s.models.data[0].modelSpecialty = 'special'; }, 'model_unverified'],
  ['different limit pool', s => { s.limits.rateLimitsByLimitId.other = s.bucket; }, 'model_unverified'],
  ['account recheck failure', s => { s.errorAt = 5; }, 'account_mismatch'],
  ['user change', s => { s.latest = { ...s.account, userId: randomUUID() }; }, 'account_mismatch'],
  ['API key login', s => { s.account.account = { type: 'apiKey' }; }, 'api_override'],
  ['missing login', s => { s.account.account = null; }, 'account_unverified'],
  ['workspace mismatch', s => { s.limits.accountId = randomUUID(); }, 'account_mismatch'],
  ['missing usage permission', s => { s.limits.ordinaryUsageAllowed = null; }, 'usage_unverified'],
  ['included usage unavailable', s => { s.limits.ordinaryUsageAllowed = false; }, 'limit_reached'],
  ['exhausted secondary', s => { s.bucket.secondary = { ...s.bucket.primary, usedPercent: 100, windowDurationMins: 300 }; }, 'limit_reached'],
  ['stale reset', s => { s.bucket.primary.resetsAt = 1; }, 'usage_unverified'],
  ['invalid primary', s => { s.bucket.primary = null; }, 'usage_unverified'],
  ['unknown spend control', s => { s.bucket.spendControlReached = null; }, 'usage_unverified'],
  ['positive balance', s => { s.bucket.credits.balance = '0.001'; }, 'credits_available'],
  ['unlimited credits', s => { s.bucket.credits.unlimited = true; }, 'credits_available'],
  ['credits flag', s => { s.bucket.credits.hasCredits = true; }, 'credits_available'],
  ['missing credits', s => { s.bucket.credits = null; }, 'credits_unverified'],
  ['missing balance', s => { s.bucket.credits.balance = null; }, 'credits_unverified'],
  ['negative balance', s => { s.bucket.credits.balance = '-1'; }, 'credits_unverified'],
  ['non-personal', s => { s.account.account.planType = 'business'; }, 'personal_only'],
  ['missing model', s => { s.models.data = []; }, 'model_unverified'],
  ['premium tier', s => { s.models.data[0].defaultServiceTier = 'priority'; }, 'model_unverified'],
  ['conflicting buckets', s => { s.limits.rateLimits = { ...s.bucket, credits: null }; }, 'usage_unverified'],
  ['override environment', s => { s.env.OPENAI_API_KEY = randomUUID(); }, 'api_override'],
]) {
  test('work CLI blocks ' + name, async t => {
    const { state, status, run, runs } = setup(t);
    change(state);
    const s = await status();
    assert.equal(s.billingCheck, check);
    assert.notEqual(s.extraCharges, 'blocked');
    if (check === 'limit_reached') { assert.equal(s.remaining, 'exhausted'); }
    await assert.rejects(run(s), { status: 409 });
    assert.equal(runs.length, 0);
  });
}

test('an incomplete account lookup cannot supply a billing decision', async t => {
  const { state, status, run, runs } = setup(t);
  state.account.billing = { check: { billingMode: 'subscription', apiKeyOverride: false,
    extraCharges: 'blocked', remaining: 'available', modelAllowed: true } };
  state.limits = null;
  const s = await status();
  assert.notEqual(s.extraCharges, 'blocked');
  assert.equal(s.billingCheck, 'usage_unverified');
  await assert.rejects(run(s), { status: 409 });
  assert.equal(runs.length, 0);
});

const accept = async () => ({ response: 1, checkboxChecked: true });

function maxFixture(t, options = {}) {
  const instance = setup(t, { settings: { claude_cli: { model: '' } }, showWorkDialog: accept, ...options });
  const org = randomUUID();
  instance.state.claude = {
    loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max',
    storedClaudeAiLogin: true, orgId: org, storedLoginOrganizationUuid: org, email: 'max@example.invalid',
    loginExpiresAt: new Date(Date.now() + 3600000).toISOString(),
  };
  const reset = new Date(Date.now() + 3600000).toISOString();
  instance.state.claude.planTier = 'max_5x';
  instance.state.claude.orgName = 'fixture';
  instance.state.init = { email: instance.state.claude.email, organization: 'fixture', subscriptionType: 'Claude Max', apiProvider: 'firstParty' };
  instance.state.fast = 'off';
  const meter = () => ({ utilization: 20, resets_at: reset });
  instance.state.meters = {
    five_hour: meter(), seven_day: meter(), model_scoped: [meter()],
    extra_usage: { is_enabled: false, credits_can_pay: 'no' }, spend: { enabled: false, auto_reload: null, balance: null },
    limits: ['session', 'weekly_all'].map(kind => ({ kind, percent: 20, resets_at: reset })),
  };
  instance.state.usage = { session: { total_cost_usd: 0, model_usage: {} }, subscription_type: 'max',
    rate_limits_available: true, rate_limits: instance.state.meters, behaviors: null };
  return instance;
}

test('Claude Max needs a checked PC dialog for the same subscription, model and one request', async t => {
  const dialogs = [];
  const { status, confirm, run, runs, state, calls } = maxFixture(t, {
    showWorkDialog: async data => { dialogs.push(data); return accept(); },
  });
  const candidate = await status('claude_cli');
  assert.equal(candidate.canConfirmClaudeMax, true);
  assert.equal(candidate.canConfirmReload, undefined);
  assert.equal(candidate.remaining, 'available');
  assert.equal(candidate.extraCharges, 'unknown');
  assert.equal(candidate.apiKeyOverride, false);
  assert.equal(candidate.allowUnknownRemaining, false);
  assert.equal(candidate.billingCheck, 'claude_reload_unverified');
  assert.equal(candidate.model, 'claude-sonnet-5-5');
  const approved = await confirm(candidate);
  assert.equal(runs.length, 0);
  assert.equal(dialogs.length, 1);
  const [dialog] = dialogs;
  assert.equal(dialog.defaultId, 0);
  assert.equal(dialog.cancelId, 0);
  assert.equal(dialog.checkboxChecked, false);
  for (const term of ['Claude Max', 'Usage credits', '자동 충전', '한도', candidate.model, candidate.executionHash.slice(0, 10), state.claude.email]) {
    assert.ok(JSON.stringify(dialog).includes(term), term);
  }
  assert.equal(JSON.stringify([candidate, approved]).includes(state.claude.email), false);
  assert.equal(JSON.stringify([candidate, approved]).includes(state.claude.orgId), false);
  assert.notEqual(approved.ticket, candidate.ticket);
  assert.equal((await run(approved)).answer, '모의 응답');
  await assert.rejects(run(approved), { status: 409 });
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, '모의 업무 선택문');
  const [{ args, opts }] = runs;
  assert.equal(args[args.indexOf('--model') + 1], candidate.model);
  assert.equal(args.filter(arg => arg === '--model').length, 1);
  assert.ok(args.includes('--safe-mode') && args.includes('--restricted') && args.includes('-p'));
  assert.ok(!args.includes('--fallback-model'));
  const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
  assert.equal(settings.fastMode, false);
  assert.equal(settings.switchModelsOnFlag, false);
  assert.deepEqual(settings.availableModels, [candidate.model]);
  assert.equal(opts.env.CLAUDE_CODE_DISABLE_FAST_MODE, '1');
  assert.equal(opts.env.CLAUDE_CODE_DISABLE_1M_CONTEXT, '1');
  assert.equal(opts.env.ANTHROPIC_CONFIG_DIR, opts.cwd);
  assert.equal(calls.length, 3);
  for (const check of calls) {
    assert.deepEqual(check.env, opts.env);
    assert.ok(check.args.includes('--safe-mode') && check.args.includes('--restricted'));
    assert.ok(!check.args.includes('-p'));
  }
});

test('Claude work reports only an unambiguous model from the assistant or final result', async t => {
  for (const [names, finalModel, expected] of [
    [['reported-a'], undefined, 'reported-a'],
    [[], 'reported-b', 'reported-b'],
    [['reported-a', 'reported-a'], 'reported-a', 'reported-a'],
    [[], undefined, undefined],
    [['reported-a', 'reported-b'], undefined, undefined],
    [['reported-a'], 'reported-b', undefined],
    [['bad model'], undefined, undefined],
    [['reported-a'], null, undefined],
    [[], 'a'.repeat(101), undefined],
  ]) {
    const { state, status, confirm, run, runs } = maxFixture(t);
    state.onModel = child => {
      const packets = [
        { type: 'system', model: 'configured-only' },
        { type: 'assistant', parent_tool_use_id: 'nested', message: { model: 'nested-model' } },
        ...names.map(model => ({ type: 'assistant', message: { role: 'assistant', model } })),
        { type: 'result', subtype: 'success', result: 'sample', model: finalModel },
      ];
      child.stdout.end(packets.map(packet => JSON.stringify(packet)).join('\n') + '\n');
      child.emit('close', 0);
    };
    const candidate = await status('claude_cli');
    const reply = await run(await confirm(candidate));
    assert.equal(reply.configuredModel, candidate.model);
    assert.equal(reply.model, expected);
    assert.equal(reply.answer, 'sample');
    assert.equal(runs.length, 1);
  }
});

test('Claude Max does not treat the initial ticket, browser assertions or cancellation as approval', async t => {
  for (const reason of ['direct', 'tamper', 'unchecked', 'cancel', 'no-dialog', 'expired', 'codex']) {
    const { ai, status, confirm, run, runs, owner, meta, prompt } = maxFixture(t, {
      showWorkDialog: reason === 'no-dialog' ? undefined : async () =>
        ({ response: reason === 'cancel' ? 0 : 1, checkboxChecked: reason !== 'unchecked' }),
    });
    const candidate = await status('claude_cli');
    if (reason === 'expired') {
      const now = Date.now();
      t.mock.method(Date, 'now', () => now + 120001);
    }
    if (reason === 'direct') {
      await assert.rejects(ai.chat({ ...meta, provider: 'claude_cli', ticket: candidate.ticket,
        prompt, confirmUnknownRemaining: true }, owner), { status: 409 });
    } else {
      const extra = reason === 'tamper' ? { confirmedOnPc: true } : reason === 'codex' ? { provider: 'codex_cli' } : {};
      await assert.rejects(confirm(candidate, extra));
    }
    if (reason === 'expired') { t.mock.restoreAll(); }
    await assert.rejects(run(candidate));
    assert.equal(runs.length, 0);
  }
});

test('Claude Max never replays a sent request when the result is missing', async t => {
  const { status, state, confirm, run, runs, ai, meta, owner } = maxFixture(t);
  state.onModel = child => {
    child.stdout.end(JSON.stringify({ type: 'assistant' }) + '\n');
    child.emit('close', 0);
  };
  const approved = await confirm(await status('claude_cli'));
  await assert.rejects(run(approved), { status: 502 });
  assert.equal(ai.workState({ ...meta, provider: 'claude_cli' }, owner).state, 'unknown');
  await assert.rejects(run(approved), { status: 409 });
  assert.equal(runs.length, 1);
});

test('Claude Max refuses missing or paid usage, a mismatched account, rollover and drift', async t => {
  for (const change of [
    s => { s.init.apiKeySource = 'apiKeyHelper'; },
    s => { s.init.apiProvider = 'gateway'; },
    s => { s.init.email = 'other@example.invalid'; },
    s => { s.init.organization = 'other'; },
    s => { s.init.tokenSource = 'env'; },
    s => { s.fast = 'on'; },
    s => { s.usage.rate_limits_available = false; },
    s => { s.usage.subscription_type = 'team'; },
    s => { s.meters.extra_usage = null; },
    s => { s.meters.extra_usage.is_enabled = true; },
    s => { s.meters.extra_usage.credits_can_pay = 'yes'; },
    s => { s.meters.spend.enabled = true; },
    s => { s.meters.spend.auto_reload = { enabled: true }; },
    s => { s.meters.seven_day.utilization = 100; },
    s => { s.meters.five_hour = null; },
    s => { s.meters.five_hour.utilization = 100; },
    s => { s.meters.limits[1].percent = 100; },
    s => { s.meters.limits[1].percent_precise = 'unknown'; },
    s => { s.meters.model_scoped[0].utilization_precise = 100; },
    s => { s.meters.seven_day.utilization_precise = -1; },
    s => { s.meters.limits[1].scope = { model: { display_name: 'Fable' } }; s.meters.limits[1].percent = 100; },
    s => { s.meters.model_scoped[0].utilization = 100; },
    s => { s.meters.seven_day.resets_at = new Date(0).toISOString(); },
    s => { s.meters.limits = null; },
    s => { s.usage.session.model_usage = { unexpected: {} }; },
    s => { s.usage.session.model_usage = true; },
    s => { s.usage.session.model_usage = []; },
    s => { s.meters.spend.balance = 1; },
    s => { delete s.meters.spend.auto_reload; },
    s => { s.meters.extra_usage.credits_can_pay = null; },
  ]) {
    for (const when of ['initial', 'before-send']) {
      const { status, state, confirm, run, runs } = maxFixture(t);
      if (when === 'initial') { change(state); }
      const s = await status('claude_cli');
      if (when === 'initial') {
        assert.equal(s.canConfirmClaudeMax, undefined);
        await assert.rejects(confirm(s));
      } else {
        const approved = await confirm(s);
        change(state);
        await assert.rejects(run(approved));
      }
      assert.equal(runs.length, 0);
    }
  }
});

test('the Max 20x subscription title can be Ultra with no session meter, but a mismatched tier is blocked', async t => {
  const { status, state, confirm, run, runs } = maxFixture(t);
  state.claude.planTier = 'max_20x';
  state.init.subscriptionType = 'Claude Ultra';
  state.meters.five_hour = null;
  state.meters.limits.shift();
  const s = await status('claude_cli');
  assert.equal(s.canConfirmClaudeMax, true);
  const approved = await confirm(s);
  state.claude.planTier = 'max_5x';
  await assert.rejects(run(approved));
  assert.equal(runs.length, 0);
});

test('Claude Max checks the selected model and never substitutes the latest alias for an older version', async t => {
  const { status, confirm, runs } = maxFixture(t, { settings: { claude_cli: { model: 'claude-sonnet-4-6' } } });
  const s = await status('claude_cli');
  assert.equal(s.canConfirmClaudeMax, undefined);
  await assert.rejects(confirm(s));
  assert.equal(runs.length, 0);
});

test('Claude Max excludes a clearly separate Fable meter but still requires the common weekly allowance', async t => {
  const { status, state, confirm, run, runs } = maxFixture(t);
  const reset = state.meters.seven_day.resets_at;
  state.meters.model_scoped = [{ display_name: 'Fable', utilization: 100, resets_at: reset }];
  state.meters.limits.push({ kind: 'weekly_scoped', scope: { model: { display_name: 'Fable', id: null }, surface: null },
    percent: 100, percent_precise: 100, resets_at: reset });
  const s = await status('claude_cli');
  assert.equal(s.canConfirmClaudeMax, true);
  const approved = await confirm(s);
  state.meters.seven_day.utilization = 100;
  await assert.rejects(run(approved), { status: 409, message: /업무 요청의 승인/ });
  assert.equal(runs.length, 0);
});

test('Claude Max refuses chargeable variants, other plans and incomplete identity', async t => {
  for (const model of ['claude-fable-5-2', 'fable', 'sonnet[1m]', 'claude-sonnet-4-6[1m]', 'opusplan', 'custom', 'claude-opus-5-5-fast']) {
    const { status, confirm, runs } = maxFixture(t, { settings: { claude_cli: { model } } });
    const s = await status('claude_cli');
    assert.equal(s.canConfirmClaudeMax, undefined);
    await assert.rejects(confirm(s));
    assert.equal(runs.length, 0);
  }
  for (const patch of [{ subscriptionType: 'pro' }, { subscriptionType: 'ultra' }, { subscriptionType: 'team' },
    { orgId: randomUUID() }, { storedClaudeAiLogin: false }, { storedLoginOrganizationUuid: null }, { email: null },
    { authMethod: 'api_key' }, { apiProvider: 'cloud' }, { apiKeySource: 'env' }, { loginExpiresAt: null },
    { loginExpiresAt: new Date(Date.now() + 20000).toISOString() }, { usageCreditsEnabled: true }]) {
    const { status, state, confirm, runs } = maxFixture(t);
    Object.assign(state.claude, patch);
    const s = await status('claude_cli');
    assert.equal(s.canConfirmClaudeMax, undefined);
    await assert.rejects(confirm(s));
    assert.equal(runs.length, 0);
  }
});

test('Claude Max rechecks identity and charging conditions before the dialog and before execution', async t => {
  for (const modify of [
    s => { s.claude.email = 'changed@example.invalid'; },
    s => { s.claude.orgId = s.claude.storedLoginOrganizationUuid = randomUUID(); },
    s => { s.claude.subscriptionType = 'pro'; },
    s => { s.claude.apiKeySource = 'apiKeyHelper'; },
    s => { s.env.ANTHROPIC_API_KEY = randomUUID(); },
    s => { s.env.CLAUDE_CODE_USE_BEDROCK = '1'; },
    s => { s.env.ANTHROPIC_PROFILE = 'changed'; },
  ]) {
    for (const when of ['before', 'after']) {
      const { state, status, confirm, run, runs } = maxFixture(t, { settings: { claude_cli: { model: 'opus' } } });
      const candidate = await status('claude_cli');
      assert.equal(candidate.canConfirmClaudeMax, true);
      if (when === 'before') {
        modify(state);
        await assert.rejects(confirm(candidate));
      } else {
        const approved = await confirm(candidate);
        modify(state);
        await assert.rejects(run(approved));
        await assert.rejects(run(approved));
      }
      assert.equal(runs.length, 0);
    }
  }
});


test('only a native, checked Codex confirmation rotates one ticket and does not start a model', async t => {
  const dialogs = [];
  const { status, calls, confirm, run, runs, state } = setup(t, { showWorkDialog: async options => {
    dialogs.push(options);
    return accept();
  } });
  const original = await status();
  assert.equal(original.canConfirmReload, true);
  assert.equal(original.extraCharges, 'unknown');
  const approved = await confirm(original);
  assert.equal(dialogs.length, 1);
  const dialog = dialogs[0];
  assert.equal(dialog.defaultId, 0);
  assert.equal(dialog.cancelId, 0);
  assert.equal(dialog.checkboxChecked, false);
  assert.match(dialog.checkboxLabel, /자동 충전/);
  assert.ok(dialog.detail.includes(state.account.account.email));
  assert.ok(dialog.detail.includes(model));
  assert.ok(dialog.detail.includes(original.executionHash.slice(0, 10)));
  assert.equal(JSON.stringify(approved).includes(state.account.account.email), false);
  assert.equal(approved.confirmedOnPc, true);
  assert.notEqual(approved.ticket, original.ticket);
  assert.equal(runs.length, 0);
  await assert.rejects(run(original), { status: 409 });
  assert.equal((await run(approved)).answer, '모의 응답');
  await assert.rejects(run(approved), { status: 409 });
  assert.equal(calls.filter(c => c.method === 'account/rateLimits/read').length, 3);
  assert.equal(runs.length, 1);
  assert.ok(runs[0].args.includes('--ignore-user-config'));
  assert.ok(runs[0].args.includes('model_provider="openai"'));
  assert.equal(runs[0].opts.env.OPENAI_API_KEY, undefined);
});

for (const [reason, showWorkDialog] of [
  ['default cancel', async () => ({ response: 0, checkboxChecked: true })],
  ['unchecked', async () => ({ response: 1, checkboxChecked: false })],
  ['missing result', async () => null],
  ['failure', async () => { throw new Error('mock dialog failure'); }],
  ['unavailable', undefined],
]) {
  test('no approval on ' + reason, async t => {
    const { status, runs, confirm, run } = setup(t, { showWorkDialog });
    const original = await status();
    await assert.rejects(confirm(original), { status: 409 });
    await assert.rejects(confirm(original), { status: 409 });
    await assert.rejects(run(original), { status: 409 });
    assert.equal(runs.length, 0);
  });
}

for (const [reason, change] of [
  ['account', s => { s.account.userId = randomUUID(); }],
  ['quota window', s => { s.bucket.primary.resetsAt += 1; }],
  ['API payment', s => { s.env.OPENAI_API_KEY = randomUUID(); }],
  ['credits', s => { s.bucket.credits.balance = '5'; }],
  ['usage', s => { s.limits.ordinaryUsageAllowed = false; }],
  ['model', s => { s.models.data = []; }],
]) {
  test(reason + ' changes at confirmation and before execution are both blocked', async t => {
    for (const before of [true, false]) {
      let dialogs = 0;
      const { state, status, confirm, run, runs } = setup(t, { showWorkDialog: () => {
        dialogs++;
        return accept();
      } });
      const s = await status();
      if (before) {
        change(state);
        await assert.rejects(confirm(s), { status: 409 });
        assert.equal(dialogs, 0);
      } else {
        const approved = await confirm(s);
        change(state);
        await assert.rejects(run(approved), { status: 409 });
        await assert.rejects(run(approved), { status: 409 });
        assert.equal(dialogs, 1);
      }
      assert.equal(runs.length, 0);
    }
  });
}

test('a browser cannot assert confirmation, include text or move the ticket to another pairing', async t => {
  let count = 0;
  const { status, confirm, run, runs } = setup(t, { showWorkDialog: () => { count++; return accept(); } });
  const s = await status();
  await assert.rejects(confirm(s, { confirmedOnPc: true }), { status: 400 });
  await assert.rejects(confirm(s, { prompt: 'no' }), { status: 400 });
  await assert.rejects(confirm(s, {}, Symbol()), { status: 409 });
  await assert.rejects(run(s), { status: 409 });
  assert.equal(count, 0);
  assert.equal(runs.length, 0);
});

test('Claude cannot use the Codex PC confirmation', async t => {
  const { status, confirm, runs } = setup(t, { showWorkDialog: accept });
  const s = await status('claude_cli');
  assert.equal(s.canConfirmReload, undefined);
  await assert.rejects(confirm(s), { status: 409 });
  assert.equal(runs.length, 0);
});

for (const event of ['cancel', 'disconnect', 'expiry']) {
  test('late native agreement is invalid after ' + event, async t => {
    const shown = Promise.withResolvers();
    const result = Promise.withResolvers();
    const { ai, owner, status, confirm, runs, run } = setup(t, {
      showWorkDialog: options => { shown.resolve(options); return result.promise; },
    });
    const s = await status();
    const pending = confirm(s);
    const options = await Promise.race([shown.promise, pending]);
    await assert.rejects(confirm(s), { status: 409 });
    if (event === 'expiry') {
      const now = Date.now();
      t.mock.method(Date, 'now', () => now + 120001);
    } else {
      assert.equal(ai.cancel(event === 'disconnect' ? undefined : s.requestId, owner), true);
      assert.equal(options.signal.aborted, true);
    }
    result.resolve(await accept());
    await assert.rejects(pending, { status: 409 });
    await assert.rejects(run(s), { status: 409 });
    assert.equal(runs.length, 0);
  });
}

test('reissuing a ticket does not restart the original two-minute window', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const { status, confirm, run, runs } = setup(t, { showWorkDialog: accept });
  const original = await status();
  now += 100000;
  const approved = await confirm(original);
  now += 20000;
  await assert.rejects(run(approved), { status: 409 });
  assert.equal(runs.length, 0);
});

test('confirmed permission is invalidated by another prompt, a different pairing or cancellation', async t => {
  for (const event of ['content', 'pairing', 'cancel', 'reconfirm', 'remaining']) {
    const { status, confirm, run, runs, ai, owner } = setup(t, { showWorkDialog: accept });
    const approved = await confirm(await status());
    if (event === 'cancel' || event === 'pairing') {
      assert.equal(ai.cancel(event === 'cancel' ? approved.requestId : undefined, owner), true);
    } else if (event === 'reconfirm') {
      await assert.rejects(confirm(approved), { status: 409 });
    } else {
      const { workInputVersion, provider, requestId, executionHash, ticket } = approved;
      await assert.rejects(ai.chat({ workInputVersion, provider, requestId, executionHash, ticket,
        prompt: event === 'content' ? '다른 자료' : '모의 업무 선택문', confirmUnknownRemaining: event === 'remaining' }, owner), { status: 409 });
    }
    await assert.rejects(run(approved), { status: 409 });
    assert.equal(runs.length, 0);
  }
});

test('work state never grants permission and an unstarted request remains blocked', async t => {
  const { ai, owner, meta, status, run, calls, runs } = setup(t);
  const s = await status();
  const reads = calls.length;
  const expected = { ...meta, state: 'not_started' };
  assert.deepEqual(ai.workState(meta, owner), expected);
  assert.throws(() => ai.workState(meta, Symbol()), { status: 409 });
  await assert.rejects(run(s), { status: 409 });
  assert.deepEqual(ai.workState(meta, owner), expected);
  assert.equal(calls.length, reads);
  assert.equal(runs.length, 0);
});

test('work state stays unknown after interruption or an incomplete response', async t => {
  for (const cancel of [false, true]) {
    const { ai, owner, meta, status, confirm, run, state, calls, runs } = setup(t, { showWorkDialog: accept });
    const started = Promise.withResolvers();
    state.onModel = child => started.resolve(child);
    const approved = await confirm(await status());
    const task = run(approved);
    const child = await started.promise;
    const reads = calls.length;
    if (cancel) {
      assert.equal(ai.cancel(meta.requestId, owner), true);
    } else {
      child.stdout.end('{"type":"item.completed","item":{"type":"agent_message","text":"private"}}');
      child.emit('close', 0);
    }
    await assert.rejects(task, { status: cancel ? 409 : 502 });
    assert.deepEqual(ai.workState(meta, owner), { ...meta, state: 'unknown' });
    await assert.rejects(run(approved), { status: 409 });
    assert.deepEqual(ai.workState(meta, owner), { ...meta, state: 'unknown' });
    assert.equal(runs.length, 1);
    assert.equal(calls.length, reads);
  }
});

test('loopback confirmation requires a paired browser and rejects web confirmation flags', async t => {
  const { createBridge } = require('../bridge.cjs');
  const { ai, runs, meta, prompt, state, calls } = setup(t, { showWorkDialog: accept });
  const origin = 'http://127.0.0.1:3000';
  const bridge = createBridge({ origin, port: 0, cliAi: ai });
  const port = await bridge.listen();
  t.after(() => bridge.close());
  const post = (route, body, token) => fetch(`http://127.0.0.1:${port}/${route}`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const { token } = await (await post('pair', { code: bridge.code })).json();
  const status = await (await post('ai/status', meta, token)).json();
  assert.equal(status.canConfirmReload, true);
  const data = { ...meta, ticket: status.ticket };
  const read = async () => (await post('ai/work-state', meta, token)).json();
  assert.equal((await post('ai/work-state', meta)).status, 401);
  for (const extra of [{ prompt }, { ticket: status.ticket }, { state: 'completed' }, { workInputVersion: 2 }]) {
    assert.equal((await post('ai/work-state', { ...meta, ...extra }, token)).status, 400);
  }
  for (const other of [{ requestId: randomUUID() }, { provider: 'claude_cli' }, { executionHash: '0'.repeat(64) }]) {
    assert.equal((await post('ai/work-state', { ...meta, ...other }, token)).status, 409);
  }
  assert.deepEqual(await read(), { ...meta, state: 'not_started' });
  assert.equal((await post('ai/work-confirm', data)).status, 401);
  assert.equal((await post('ai/work-confirm', { ...data, confirmedOnPc: true }, token)).status, 400);
  const response = await post('ai/work-confirm', data, token);
  assert.equal(response.status, 200);
  const approved = await response.json();
  assert.equal(approved.confirmedOnPc, true);
  assert.equal(runs.length, 0);
  const chat = { ...meta, ticket: approved.ticket, prompt, confirmUnknownRemaining: false };
  const started = Promise.withResolvers();
  state.onModel = child => started.resolve(child);
  const chatReply = post('ai/chat', chat, token);
  const child = await started.promise;
  const reads = calls.length;
  assert.deepEqual(await read(), { ...meta, state: 'running' });
  child.stdout.end('{"type":"item.completed","item":{"type":"agent_message","text":"private"}}\n{"type":"turn.completed"}');
  child.emit('close', 0);
  assert.equal((await chatReply).status, 200);
  assert.deepEqual(await read(), { ...meta, state: 'completed' });
  assert.equal((await post('ai/chat', chat, token)).status, 409);
  assert.deepEqual(await read(), { ...meta, state: 'completed' });
  assert.equal(calls.length, reads);
  assert.equal(runs.length, 1);
  const next = await (await post('pair', { code: bridge.code })).json();
  assert.equal((await post('ai/work-state', meta, token)).status, 401);
  assert.equal((await post('ai/work-state', meta, next.token)).status, 409);
});
