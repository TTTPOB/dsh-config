import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { apply, Config, name } from '../plugins/error-code-rules.mjs';
import { renderMachine, root, validatePatch } from '../scripts/lib.mjs';

const rule = { providers: ['fixture-a', 'fixture-b'], match: '^outage:', code: 'SERVER' };
const validate = input => Config['~standard'].validate(input);
const stop = { type: 'finish', reason: { kind: 'stop' } };
const failure = (code, message = 'outage: temporarily unavailable') => ({ type: 'finish', reason: { kind: 'error', failure: { code, message } } });

function plugin(rules) {
  const listeners = new Map();
  const { value, issues } = validate({ rules });
  assert.equal(issues, undefined);
  apply({ on: (event, listener) => listeners.set(event, listener) }, value);
  return (provider, upstream) => listeners.get('llm/stream')({ provider }, () => upstream);
}

async function* source(...chunks) { yield* chunks; }

test('first matching rule changes only the failure code in a new finish chunk', async () => {
  const original = failure('PI_AI_ERROR');
  Object.assign(original.reason.failure, { status: 502, requestId: 'fixture-id', providerRetryAfterMs: 200 });
  const copy = structuredClone(original);
  const stream = plugin([
    { ...rule, providers: ['other'], code: 'AUTH' },
    { ...rule, match: '^different:', code: 'TIMEOUT' },
    rule,
    { ...rule, match: 'unavailable', code: 'RATE_LIMIT' },
  ]);
  for (const provider of rule.providers) {
    const [finish] = await Array.fromAsync(stream(provider, source(original)));
    assert.notEqual(finish, original);
    assert.deepEqual(original, copy);
    assert.deepEqual(finish, { ...copy, reason: { ...copy.reason, failure: { ...copy.reason.failure, code: rule.code } } });
  }
});

test('unlisted providers and empty rules return the original iterable', () => {
  const stream = plugin([rule]);
  for (const provider of ['other', 'Fixture-a', 'fixture-a-extra']) {
    const upstream = source(failure('PI_AI_ERROR'));
    assert.equal(stream(provider, upstream), upstream);
  }
  const upstream = source(failure('PI_AI_ERROR'));
  assert.equal(plugin([])('fixture-a', upstream), upstream);
});

test('non-finish chunks, unmatched messages, protected errors and aborted finishes retain identity', async () => {
  const stream = plugin([rule]);
  const aborted = { type: 'finish', reason: { ...failure('TRANSPORT').reason, kind: 'aborted' } };
  const delta = { type: 'text-delta', index: 0, text: 'outage: visible text' };
  for (const finish of [
    stop, aborted, failure('PI_AI_ERROR', 'wrapper: outage: temporarily unavailable'),
    ...['CONTEXT_WINDOW_EXCEEDED', 'EMPTY_RESPONSE', 'IMAGE_OFFLOAD_REQUIRED', 'STREAM_LOOP_DETECTED'].map(code => failure(code)),
  ]) {
    const output = await Array.fromAsync(stream('fixture-a', source(delta, finish)));
    assert.equal(output.length, 2);
    assert.equal(output[0], delta);
    assert.equal(output[1], finish);
  }
});

test('config rejects malformed regexes, unsupported codes and unknown keys', () => {
  for (const [input, path] of [
    [{ rules: [{ ...rule, match: '[' }] }, ['rules', 0, 'match']],
    [{ rules: [{ ...rule, code: 'UNKNOWN' }] }, ['rules', 0, 'code']],
    [{ rules: [{ ...rule, after: false }] }, ['rules', 0]],
    [{ rules: [{ ...rule, providers: [] }] }, ['rules', 0, 'providers']],
    [{ rules: [rule], extra: true }, []],
  ]) {
    assert.deepEqual(validate(input).issues[0].path, path);
  }
});

test('installed Loader lets llm-retry consume the rewritten failure code', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const require = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const url = path => pathToFileURL(path).href;
  const load = id => import(url(require.resolve(id)));
  const pkg = id => `@deepseek-ai/dsh-${id}`;
  const { Context } = await load('@deepseek-ai/cordis');
  const { default: Loader } = await load('@deepseek-ai/cordis-plugin-loader');
  const include = url(require.resolve('@deepseek-ai/cordis-plugin-include'));
  const { LlmAdapter, createUserMessage, resolveRetryPolicy } = await load(pkg('llm'));
  const folder = mkdtempSync(join(tmpdir(), 'error-code-rules-'));
  const ctx = new Context();
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const modulePath = join(folder, 'error-code-rules.mjs');
  copyFileSync(new URL('../plugins/error-code-rules.mjs', import.meta.url), modulePath);
  const yaml = join(folder, 'cordis.yml');
  const core = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop', 'llm-retry'];
  writeFileSync(yaml, JSON.stringify([
    ...core.map(id => ({ id, name: url(require.resolve(pkg(id))) })),
    { id: name, name: url(modulePath), config: { rules: [rule] } },
  ]));
  await ctx.plugin(Loader);
  await ctx.loader.root.update([{ id: 'test', name: include, config: { path: url(yaml) } }]);
  await ctx.loader.await();

  const calls = [];
  const policy = resolveRetryPolicy({ mode: 'normal', maxRetries: 1, retryableCodes: [rule.code],
    backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } }, 'fixture retryPolicy');
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    providerRetryPolicy() { return policy; }
    async *stream(request) {
      calls.push(request);
      if (calls.length === 1) {
        yield failure('PI_AI_ERROR');
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'Recovered.' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Recovered.' } };
        yield stop;
      }
    }
  }
  const [provider] = rule.providers;
  ctx.llm.registerAdapter([provider], new Adapter());
  const agent = await ctx.agentLoop.create(randomUUID(), { provider, model: 'fixture' });
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }));
  await agent.whenIdle();

  assert.equal(calls.length, 2);
  const retries = agent.session.snapshotEvents().filter(event => event.type === 'llm/retry');
  assert.deepEqual(retries.map(event => event.data.failure), [failure(rule.code).reason.failure]);
  const last = agent.session.deriveMessages().at(-1);
  assert.equal(last.role, 'assistant');
  assert.deepEqual(last.content, [{ type: 'text', text: 'Recovered.' }]);
});

function renderedDefaultRules() {
  const { rendered } = renderMachine(join(root, 'examples/workstation-machine.yaml'), 'error-code-rules-test', undefined, { stage: false });
  const rows = validatePatch(rendered.home);
  return rows.find(row => row.entry.id === name).entry.config.rules;
}

test('defaults rules classify agy-gateway SSE and HTTP failures without touching other providers', async () => {
  const stream = plugin(renderedDefaultRules());
  const rewrite = async (provider, code, message) => {
    const [chunk] = await Array.fromAsync(stream(provider, source(failure(code, message))));
    return chunk.reason.failure.code;
  };

  // Both SSE and HTTP forms match agy-gateway transient errors, including when elapsed_ms=429 trips RATE_LIMIT.
  for (const [inputCode, message, expected] of [
    ['PI_AI_ERROR', 'relay_transport_error: Cloud Code relay streamGenerateContent failed during streaming_body (BrokenPipeError; elapsed_ms=12; bytes_relayed=0)', 'TRANSPORT'],
    ['RATE_LIMIT', 'relay_transport_error: Cloud Code relay streamGenerateContent failed during headers (TimeoutError; elapsed_ms=429; bytes_relayed=0)', 'TRANSPORT'],
    ['SERVER', 'agy-gateway API error (502): {"code":"relay_transport_error","message":"Cloud Code relay connect failed","status":502,"type":"gateway_error","retryable":true}', 'TRANSPORT'],
    ['PI_AI_ERROR', 'history_seed_failed: could not write and verify native session history', 'SERVER'],
    ['SERVER', 'agy-gateway API error (500): {"code":"history_seed_failed","message":"could not write and verify native session history","status":500,"type":"gateway_error","retryable":false}', 'SERVER'],
    ['PI_AI_ERROR', 'acp_disconnected: agy closed its output stream', 'SERVER'],
    ['PI_AI_ERROR', 'agy-gateway API error (502): {"code":"acp_disconnected","message":"agy closed its input stream","status":502,"type":"gateway_error","retryable":true}', 'SERVER'],
    // Both SSE and HTTP 429 forms on agy-gateway map to non-retryable PI_AI_ERROR.
    ['RATE_LIMIT', 'upstream_rate_limited: agy reported a quota or rate limit; the request was not retried', 'PI_AI_ERROR'],
    ['RATE_LIMIT', 'agy-gateway API error (429): {"code":"upstream_rate_limited","message":"agy reported a quota or rate limit; the request was not retried","status":429,"type":"gateway_error","retryable":false}', 'PI_AI_ERROR'],
    ['RATE_LIMIT', 'agy-gateway API error (429): Too Many Requests', 'PI_AI_ERROR'],
    // Non-retryable 409 conflicts stay PI_AI_ERROR.
    ['PI_AI_ERROR', 'agy-gateway API error (409): {"code":"parked_turn_changed","message":"cannot settle a parked batch after history or settings change","status":409,"type":"gateway_error","retryable":false}', 'PI_AI_ERROR'],
  ]) {
    assert.equal(await rewrite('agy-gateway', inputCode, message), expected, message);
  }

  for (const [inputCode, message] of [
    ['TRANSPORT', 'upstream_invalid_tool_call: The model returned an invalid tool call.; last startup transport failure: Cloud Code relay fetchAvailableModels failed during streaming_body (BrokenPipeError; elapsed_ms=142; bytes_relayed=14947)'],
    ['SERVER', 'agy-gateway API error (502): {"code":"upstream_invalid_tool_call","message":"The model returned an invalid tool call.","status":502,"type":"gateway_error","retryable":false}'],
  ]) {
    assert.equal(await rewrite('agy-gateway', inputCode, message), 'PI_AI_ERROR', message);
    for (const provider of ['klaude-openai', 'klaude-cl', 'deepseek-official']) {
      assert.equal(await rewrite(provider, inputCode, message), inputCode, provider);
    }
  }

  // Already-classified EMPTY_RESPONSE remains protected from rule rewrites.
  assert.equal(await rewrite('agy-gateway', 'EMPTY_RESPONSE', 'upstream_rate_limited: protected'), 'EMPTY_RESPONSE');

  // Other providers keep their 429 RATE_LIMIT classification untouched.
  for (const provider of ['klaude-openai', 'klaude-cl', 'deepseek-official']) {
    assert.equal(await rewrite(provider, 'RATE_LIMIT', `${provider} API error (429): {"code":"upstream_rate_limited","message":"rate limited"}`), 'RATE_LIMIT', provider);
    assert.equal(await rewrite(provider, 'RATE_LIMIT', 'upstream_rate_limited: rate limited'), 'RATE_LIMIT', provider);
  }
});

test('installed Loader + llm-pi-ai + llm-retry retries transient agy-gateway errors and stops on 429', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const require = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const url = path => pathToFileURL(path).href;
  const load = id => import(url(require.resolve(id)));
  const pkg = id => `@deepseek-ai/dsh-${id}`;
  const { Context } = await load('@deepseek-ai/cordis');
  const { default: Loader } = await load('@deepseek-ai/cordis-plugin-loader');
  const include = url(require.resolve('@deepseek-ai/cordis-plugin-include'));
  const { createUserMessage } = await load(pkg('llm'));

  const { rendered } = renderMachine(join(root, 'examples/workstation-machine.yaml'), 'error-code-rules-e2e', undefined, { stage: false });
  const rows = validatePatch(rendered.home);
  const rulesConfig = rows.find(row => row.entry.id === name).entry.config;
  const klaudeProfile = rows.find(row => row.entry.id === 'llm-pi-ai').entry.config.providers['klaude-openai'];

  const queue = [];
  let requests = 0;
  const server = createServer(async (req, res) => {
    for await (const _ of req) { /* drain */ }
    requests++;
    const step = queue.shift();
    if (!step) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'unexpected_retry', message: 'unexpected extra request' } }));
      return;
    }
    if (step.httpStatus) {
      res.writeHead(step.httpStatus, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: step.payload }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    if (step.sseError) {
      res.end(`data: ${JSON.stringify({ type: 'response.failed', response: { status: 'failed', error: step.sseError } })}\n\n`);
      return;
    }
    const item = { id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK' }] };
    res.end([
      `data: ${JSON.stringify({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } })}`,
      `data: ${JSON.stringify({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'OK' })}`,
      `data: ${JSON.stringify({ type: 'response.output_text.done', output_index: 0, content_index: 0, text: 'OK' })}`,
      `data: ${JSON.stringify({ type: 'response.output_item.done', output_index: 0, item })}`,
      `data: ${JSON.stringify({ type: 'response.completed', response: { id: 'resp_ok', status: 'completed', output: [item], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}`,
      '',
    ].join('\n\n'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve())));

  const key = 'DSH_CONFIG_ERROR_CODE_RULES_TEST_KEY';
  const oldKey = process.env[key];
  process.env[key] = 'fixture-key';
  t.after(() => {
    if (oldKey === undefined) delete process.env[key];
    else process.env[key] = oldKey;
  });

  const folder = mkdtempSync(join(tmpdir(), 'error-code-rules-e2e-'));
  const ctx = new Context();
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const modulePath = join(folder, 'error-code-rules.mjs');
  copyFileSync(new URL('../plugins/error-code-rules.mjs', import.meta.url), modulePath);
  const yaml = join(folder, 'cordis.yml');
  const baseProvider = {
    ...klaudeProfile,
    baseURL: `http://127.0.0.1:${server.address().port}/v1`,
    apiKeyEnv: key,
    retryPolicy: { mode: 'normal', maxRetries: 2, backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  };
  const core = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop', 'llm-retry'];
  writeFileSync(yaml, JSON.stringify([
    ...core.map(id => ({ id, name: url(require.resolve(pkg(id))) })),
    { id: 'llm-pi-ai', name: url(require.resolve(pkg('llm-pi-ai'))), config: { providers: { 'agy-gateway': baseProvider, 'klaude-openai': baseProvider } } },
    { id: name, name: url(modulePath), config: rulesConfig },
  ]));
  await ctx.plugin(Loader);
  await ctx.loader.root.update([{ id: 'test', name: include, config: { path: url(yaml) } }]);
  await ctx.loader.await();

  const model = klaudeProfile.models[0].id;
  const runTurn = async (provider, steps) => {
    queue.push(...steps);
    const before = requests;
    const agent = await ctx.agentLoop.create(randomUUID(), { provider, model });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    return {
      attempts: requests - before,
      retries: agent.session.snapshotEvents().filter(event => event.type === 'llm/retry').map(event => event.data.failure.code),
      lastRole: agent.session.deriveMessages().at(-1)?.role,
    };
  };

  // 1. agy-gateway HTTP 429 and SSE upstream_rate_limited never retry.
  assert.deepEqual(
    await runTurn('agy-gateway', [{ httpStatus: 429, payload: { code: 'upstream_rate_limited', message: 'agy reported a quota or rate limit; the request was not retried', status: 429, retryable: false } }]),
    { attempts: 1, retries: [], lastRole: 'user' },
  );
  assert.deepEqual(
    await runTurn('agy-gateway', [{ sseError: { code: 'upstream_rate_limited', message: 'agy reported an upstream rate limit' } }]),
    { attempts: 1, retries: [], lastRole: 'user' },
  );

  // 2. klaude-openai HTTP 429 still retries via RATE_LIMIT.
  assert.deepEqual(
    await runTurn('klaude-openai', [{ httpStatus: 429, payload: { code: 'upstream_rate_limited', message: 'rate limited' } }, {}]),
    { attempts: 2, retries: ['RATE_LIMIT'], lastRole: 'assistant' },
  );

  // 3. agy-gateway transient errors (SSE relay with elapsed_ms=429, SSE history_seed_failed) retry and recover.
  assert.deepEqual(
    await runTurn('agy-gateway', [
      { sseError: { code: 'relay_transport_error', message: 'Cloud Code relay streamGenerateContent failed during streaming_body (BrokenPipeError; elapsed_ms=429; bytes_relayed=0)' } },
      {},
    ]),
    { attempts: 2, retries: ['TRANSPORT'], lastRole: 'assistant' },
  );
  assert.deepEqual(
    await runTurn('agy-gateway', [
      { sseError: { code: 'history_seed_failed', message: 'could not write and verify native session history' } },
      {},
    ]),
    { attempts: 2, retries: ['SERVER'], lastRole: 'assistant' },
  );

  // 4. agy-gateway HTTP 409 parked_turn_changed does not retry.
  assert.deepEqual(
    await runTurn('agy-gateway', [{ httpStatus: 409, payload: { code: 'parked_turn_changed', message: 'cannot settle a parked batch after history or settings change', status: 409, retryable: false } }]),
    { attempts: 1, retries: [], lastRole: 'user' },
  );
});
