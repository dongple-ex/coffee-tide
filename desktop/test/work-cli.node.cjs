const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { createBridge } = require('../bridge.cjs');
const { createCliAi } = require('../cli-ai.cjs');

const metadata = (prompt, provider = 'claude_cli') => ({
  provider, requestId: randomUUID(), workInputVersion: 1,
  executionHash: createHash('sha256').update(prompt).digest('hex'),
});
const submission = (data, prompt, status) => ({ ...data, prompt, ticket: status.ticket, confirmUnknownRemaining: false });

async function fixture(t, useProof = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-work-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = {
    executable: process.execPath,
    env: { LANG: 'ko_KR.UTF-8', OTHER_PRIVATE_VALUE: randomUUID() },
    account: { loggedIn: true, authMethod: 'claude.ai', email: 'fixture@example.invalid', subscriptionType: 'max' },
    proof: {
      billingMode: 'subscription', apiKeyOverride: false, extraCharges: 'blocked', remaining: 'available',
      accountGeneration: 1, billingRevision: 2, modelAllowed: true, allowUnknownRemaining: false,
    },
  };
  const accounts = [], models = [];
  const spawnProcess = (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    let input = '';
    child.stdin = new Writable({ write(chunk, _encoding, next) {
      input += chunk.toString();
      if (args[0] === 'app-server') {
        for (const line of chunk.toString().trim().split('\n')) {
          const { id } = JSON.parse(line);
          if (id) {
            const result = id === 2 ? { account: { type: 'chatgpt', email: 'fixture@example.invalid', planType: 'plus' } } : {};
            setImmediate(() => child.stdout.write(JSON.stringify({ id, result }) + '\n'));
          }
        }
      }
      next();
    } });
    child.kill = () => setImmediate(() => child.emit('close', 1));
    child.stdin.once('finish', () => setImmediate(() => {
      const call = { args, options, input, file };
      if (args[0] === 'auth' || args[0] === 'app-server') {
        accounts.push(call);
        if (args[0] === 'auth') { child.stdout.end(JSON.stringify(state.account)); }
        state.afterAccount?.();
      } else {
        models.push(call);
        if (state.hang) { return; }
        child.stdout.end(state.output ?? (args[0] === 'exec'
          ? [JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '모의 초안' } }), '{"type":"turn.completed"}'].join('\n')
          : JSON.stringify({ result: '모의 초안', model: 'mock-response' })));
      }
      child.emit('close', 0);
    }));
    return child;
  };
  const cliAi = createCliAi({
    defaultDirectory: dir, env: state.env, resolve: () => state.executable, spawnProcess,
    settings: { claude_cli: { model: 'mock-fixed', workingDirectory: os.tmpdir() }, codex_cli: { model: 'mock-fixed' } },
    ...(useProof ? { readWorkBilling: () => state.proof } : {}),
  });
  const origin = 'http://localhost:3000';
  const bridge = createBridge({ origin, port: 0, cliAi });
  const port = await bridge.listen();
  t.after(() => bridge.close());
  const post = async (route, data, token) => {
    const response = await fetch(`http://127.0.0.1:${port}/${route}`, {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(data),
    });
    return { code: response.status, ...await response.json() };
  };
  const pair = () => post('pair', { code: bridge.code });
  const paired = await pair();
  return { paired, post, pair, state, accounts, models, dir, cliAi,
    status: data => post('ai/status', data, paired.token),
    chat: data => post('ai/chat', data, paired.token),
  };
}

test('paired work requests require more than subscription login, even with a forged web billing assertion', async t => {
  const { paired, status, chat, models } = await fixture(t, false);
  assert.equal(paired.workInputVersion, 1);
  const prompt = '모의 초안';
  const data = metadata(prompt);
  assert.equal((await status({ ...data, prompt })).code, 400);
  assert.equal((await status({ ...data, workInputVersion: 2 })).code, 400);
  const result = await status(data);
  assert.equal(result.code, 200);
  assert.deepEqual(result.account, { loggedIn: true, authMethod: 'Claude 구독' });
  assert.equal(result.extraCharges, 'unknown');
  assert.equal(result.executionHash, data.executionHash);
  assert.match(result.ticket, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(result).includes('fixture@'), false);
  const request = submission(data, prompt, result);
  assert.equal((await chat({ ...request, billingMode: 'subscription', extraCharges: 'blocked' })).code, 400);
  assert.equal((await chat(request)).code, 409);
  assert.equal((await chat({ provider: data.provider, requestId: data.requestId, prompt })).code, 400);
  assert.equal(models.length, 0);
});

test('both providers execute once inside an empty workspace via the existing CLI slot, stdin and bounded arguments', async t => {
  const { accounts, models, dir, status, chat } = await fixture(t);
  for (const provider of ['codex_cli', 'claude_cli']) {
    const prompt = provider === 'codex_cli' ? '가'.repeat(16000) : '"'.repeat(48000);
    const data = metadata(prompt, provider);
    const approval = await status(data);
    assert.equal(approval.code, 200);
    assert.equal(approval.model, 'mock-fixed');
    assert.equal(approval.modelAllowed, true);
    const request = submission(data, prompt, approval);
    const reply = await chat(request);
    assert.equal(reply.code, 200);
    assert.equal(reply.answer, '모의 초안');
    assert.equal(reply.configuredModel, 'mock-fixed');
    assert.equal(reply.model, provider === 'claude_cli' ? 'mock-response' : undefined);
    assert.equal((await chat(request)).code, 409);
    assert.equal((await status(data)).code, 409);
    const call = models.at(-1);
    assert.equal(call.input, prompt);
    assert.equal(call.options.shell, false);
    assert.ok(call.args.includes('mock-fixed'));
    assert.ok(call.args.includes(provider === 'codex_cli' ? '--ephemeral' : '--safe-mode'));
    assert.ok(!call.args.includes(prompt));
    assert.equal(path.dirname(call.options.cwd), dir);
    assert.equal(accounts.at(-1).options.cwd, call.options.cwd);
    assert.deepEqual(call.options.env, { LANG: 'ko_KR.UTF-8' });
    assert.deepEqual(accounts.at(-1).options.env, call.options.env);
    assert.equal(fs.existsSync(call.options.cwd), false);
  }
  assert.equal(models.length, 2);
  assert.equal(accounts.length, 4);
});

test('work replies expose only safe, consistent response model IDs separately from the approved model', async t => {
  const { state, status, chat, models } = await fixture(t);
  for (const [provider, item, turn, expected] of [
    ['codex_cli', 'reported-a', undefined, 'reported-a'],
    ['codex_cli', undefined, 'reported-b', 'reported-b'],
    ['codex_cli', 'reported-a', 'reported-b', undefined],
    ['codex_cli', undefined, undefined, undefined],
    ['codex_cli', 'bad\nname', undefined, undefined],
    ['claude_cli', undefined, 'bad/name', undefined],
  ]) {
    const data = metadata('sample', provider);
    const approval = await status(data);
    state.output = provider === 'claude_cli' ? JSON.stringify({ result: 'sample', model: turn }) : [
      { type: 'turn.started', model: 'configured-only' },
      { type: 'item.completed', item: { type: 'agent_message', text: 'sample', model: item } },
      { type: 'turn.completed', model: turn },
    ].map(packet => JSON.stringify(packet)).join('\n');
    const count = models.length;
    const reply = await chat(submission(data, 'sample', approval));
    assert.equal(reply.code, 200);
    assert.equal(reply.configuredModel, approval.model);
    assert.equal(reply.model, expected);
    assert.equal(reply.answer, 'sample');
    assert.equal(models.length, count + 1);
  }
});

test('work confirmation rejects billing drift, auth changes, invalid signatures, API precedence and changed CLI settings', async t => {
  const { state, status, models, chat, cliAi } = await fixture(t);
  const prompt = '선택된 A1';
  for (const change of [
    () => { state.proof.billingRevision++; },
    () => { state.proof.accountGeneration++; },
    () => { state.proof.modelAllowed = false; },
    () => { state.proof.billingMode = 'api'; },
    () => { state.proof.apiKeyOverride = true; },
    () => { state.proof.extraCharges = 'possible'; },
    () => { state.proof.remaining = 'exhausted'; },
    () => { state.account.loggedIn = false; },
    () => { state.account.email = 'another@example.invalid'; },
    () => { state.account.authMethod = 'api_key'; },
    () => { state.account = null; },
    () => { state.env.ANTHROPIC_API_KEY = randomUUID(); },
    () => { state.env.LANG = 'ko_KR'; },
    () => { state.executable = __filename; },
    () => { state.afterAccount = () => { state.env.LANG = 'ko_KR'; }; },
    () => { cliAi.configure('claude_cli', { model: 'mock-new' }); },
  ]) {
    const old = structuredClone(state);
    const data = metadata(prompt);
    const approval = await status(data);
    assert.equal(approval.code, 200);
    change();
    assert.equal((await chat(submission(data, prompt, approval))).code, 409);
    for (const key of Object.keys(state.env)) { delete state.env[key]; }
    Object.assign(state.env, old.env);
    Object.assign(state, old, { env: state.env });
    delete state.afterAccount;
  }
  const data = metadata(prompt);
  const request = submission(data, prompt, await status(data));
  assert.equal((await chat({ ...request, prompt: '변경한 A1' })).code, 409);
  const large = '가'.repeat(16000) + 'a';
  const tooLarge = metadata(large);
  assert.equal((await chat(submission(tooLarge, large, await status(tooLarge)))).code, 400);
  assert.equal(models.length, 0);
});

test('unknown remaining requires trusted opt-in AND the confirmation for this request', async t => {
  const { state, status, models, chat } = await fixture(t);
  state.proof.remaining = 'unknown';
  for (const allow of [false, true]) {
    state.proof.allowUnknownRemaining = allow;
    for (const confirm of [false, true]) {
      const data = metadata('prompt');
      const request = submission(data, 'prompt', await status(data));
      const result = await chat({ ...request, confirmUnknownRemaining: confirm });
      assert.equal(result.code, allow && confirm ? 200 : 409);
    }
  }
  assert.equal(models.length, 1);
});

test('a pending or running work request cannot be downgraded, replayed, or cancelled by another owner', async t => {
  const { cliAi, models, status, chat, state, post, paired } = await fixture(t);
  const prompt = '모의 초안';
  const data = metadata(prompt);
  const item = submission(data, prompt, await status(data));
  const ordinary = { provider: data.provider, requestId: data.requestId, prompt };
  assert.equal(cliAi.cancel(undefined, Symbol('device')), false);
  assert.equal((await chat(ordinary)).code, 400);
  state.hang = true;
  const result = chat(item);
  const stop = Date.now() + 3000;
  while (models.length === 0 && Date.now() < stop) { await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(models.length, 1);
  assert.equal((await chat(item)).code, 409);
  assert.equal((await chat({ ...ordinary, requestId: randomUUID() })).code, 409);
  assert.equal(cliAi.cancel(data.requestId, Symbol('device')), false);
  assert.equal((await post('ai/cancel', { requestId: data.requestId }, paired.token)).cancelled, true);
  assert.equal((await result).code, 409);
  assert.equal((await chat(item)).code, 409);
  assert.equal(models.length, 1);
  state.hang = false;
  assert.equal((await chat({ ...ordinary, requestId: randomUUID() })).code, 200);
});

test('a real Node child process receives only the approved mock text on stdin', async t => {
  const { spawn } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-work-process-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const script = `
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { text += chunk; });
    process.stdin.on('end', () => {
      if (process.env.TEST_PRIVATE_VALUE) { process.exit(1); }
      const reply = process.argv[1] === 'auth'
        ? { loggedIn: true, authMethod: 'claude.ai', email: 'test@example.invalid' }
        : { result: text };
      process.stdout.write(JSON.stringify(reply));
    });
  `;
  const ai = createCliAi({
    defaultDirectory: dir, resolve: () => process.execPath, settings: { claude_cli: { model: 'mock-fixed' } },
    env: { TEST_PRIVATE_VALUE: randomUUID(), SystemRoot: process.env.SystemRoot },
    spawnProcess: (file, args, options) => spawn(file, ['-e', script, '--', args[0]], options),
    readWorkBilling: () => ({ modelAllowed: true, accountGeneration: 2, billingRevision: 3, billingMode: 'subscription',
      apiKeyOverride: false, extraCharges: 'blocked', remaining: 'available' }),
  });
  t.after(() => ai.close());
  const owner = Symbol('fixture');
  const prompt = '모의 업무 A의 선택한 A1 문구만 전달';
  const data = metadata(prompt);
  const status = await ai.workStatus(data, owner);
  const reply = await ai.chat(submission(data, prompt, status), owner);
  assert.equal(reply.answer, prompt);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('work confirmation expires, cancels and cannot move between pairings', async t => {
  const { paired, post, pair, status, models, chat } = await fixture(t);
  const now = Date.now();
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const data = metadata('prompt');
  const request = submission(data, 'prompt', await status(data));
  clock += 120000;
  assert.equal((await chat(request)).code, 409);
  const next = metadata('prompt');
  const second = submission(next, 'prompt', await status(next));
  assert.equal((await post('ai/cancel', { requestId: next.requestId }, paired.token)).cancelled, true);
  assert.equal((await chat(second)).code, 409);
  const final = metadata('prompt');
  const previous = submission(final, 'prompt', await status(final));
  const replacement = await pair();
  assert.equal((await post('ai/chat', previous, replacement.token)).code, 409);
  assert.equal(models.length, 0);
});
