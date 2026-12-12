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
import { apply, Config, name } from '../plugins/agy-interrupt-guard.mjs';
import { renderMachine, root, validatePatch } from '../scripts/lib.mjs';

const EXPECTED_TEXTS = {
  interrupted: 'Your previous response stopped after the tool results above were returned. Those tool calls already ran and their results are above. Continue the task from those results; do not repeat the calls.',
  empty_output: 'Your previous response contained no text and no tool call. Continue the task: reply with text or make the next tool call.',
};

function plugin(input = {}) {
  const listeners = new Map();
  const { value, issues } = Config['~standard'].validate(input);
  assert.equal(issues, undefined);
  apply({ on: (event, listener) => listeners.set(event, listener), effect: () => {} }, value);
  return listeners;
}

test('config validates maxPerTurn and rejects invalid values or unknown keys', () => {
  const { value, issues } = Config['~standard'].validate({});
  assert.equal(issues, undefined);
  assert.ok(Number.isSafeInteger(value.maxPerTurn) && value.maxPerTurn > 0);
  assert.equal(Config['~standard'].validate({ maxPerTurn: 3 }).value.maxPerTurn, 3);
  for (const invalid of [null, [], { maxPerTurn: 0 }, { maxPerTurn: -1 }, { maxPerTurn: 1.5 }, { maxPerTurn: '2' }, { extra: true }]) {
    assert.ok(Config['~standard'].validate(invalid).issues?.length > 0, JSON.stringify(invalid));
  }
});

test('handles agy-gateway SSE and HTTP generation_interrupted per turn, ignores unknown reasons and other providers', async () => {
  const listeners = plugin({ maxPerTurn: 2 });
  const handler = listeners.get('agent/request-error');
  const appended = [];
  const session = {
    id: 'sess-1',
    append(event, data, options) {
      appended.push({ event, data, options });
    },
  };
  const nextSentinel = { kind: 'delegated' };
  const attempt = (overrides = {}) => handler({
    agent: { session },
    turn: 1,
    step: 1,
    provider: 'agy-gateway',
    failure: {
      code: 'PI_AI_ERROR',
      message: 'generation_interrupted: reason=empty_output; the model returned no text or tool call',
    },
    signal: new AbortController().signal,
    ...overrides,
  }, async () => nextSentinel);

  // Non-agy-gateway provider delegates.
  assert.equal(await attempt({ provider: 'klaude-openai' }), nextSentinel);
  // Aborted signal delegates.
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await attempt({ signal: aborted.signal }), nextSentinel);
  // Unknown or retired reason delegates.
  assert.equal(await attempt({
    failure: { code: 'PI_AI_ERROR', message: 'generation_interrupted: reason=unknown_reason; something else' },
  }), nextSentinel);
  assert.equal(await attempt({
    failure: { code: 'PI_AI_ERROR', message: 'generation_interrupted: reason=empty_thinking; the model returned only thinking, with no text or tool call' },
  }), nextSentinel);
  // Unrelated error delegates.
  assert.equal(await attempt({
    failure: {
      code: 'PI_AI_ERROR',
      message: 'agy-gateway API error (409): {"code":"parked_turn_changed","message":"reason=interrupted; nope"}',
    },
  }), nextSentinel);
  assert.equal(appended.length, 0);

  // First injection in turn 1 (SSE empty_output).
  assert.deepEqual(await attempt(), { kind: 'retry' });
  assert.equal(appended.length, 1);
  assert.equal(appended[0].event, 'user/message');
  assert.deepEqual(appended[0].options, { surfaceOp: 'append' });
  assert.equal(appended[0].data.source.kind, name);
  assert.equal(appended[0].data.content[0].text, EXPECTED_TEXTS.empty_output);

  // Second injection in turn 1, even on a different step (HTTP 409 interrupted).
  assert.deepEqual(await attempt({
    step: 2,
    failure: {
      code: 'PI_AI_ERROR',
      message: 'agy-gateway API error (409): {"code":"generation_interrupted","message":"reason=interrupted; the previous generation ended after tool results and cannot continue without a new user message","status":409,"type":"gateway_error","retryable":false}',
    },
  }), { kind: 'retry' });
  assert.equal(appended.length, 2);
  assert.equal(appended[1].data.source.kind, name);
  assert.equal(appended[1].data.content[0].text, EXPECTED_TEXTS.interrupted);

  // Third failure in turn 1 exceeds maxPerTurn (2) and delegates.
  assert.equal(await attempt({ step: 3 }), nextSentinel);
  assert.equal(appended.length, 2);

  // New turn resets the per-turn counter.
  assert.deepEqual(await attempt({ turn: 2, step: 1 }), { kind: 'retry' });
  assert.equal(appended.length, 3);

  // Different session has an independent counter, and session/disposed cleans it up.
  assert.deepEqual(await attempt({ agent: { session: { ...session, id: 'sess-2' } }, turn: 2, step: 1 }), { kind: 'retry' });
  listeners.get('session/disposed')({ id: 'sess-1' });
  assert.deepEqual(await attempt({ turn: 2, step: 1 }), { kind: 'retry' });
});

test('installed Loader + llm-pi-ai + llm-retry injects visible message once per failure and stops at maxPerTurn', {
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

  const { rendered } = renderMachine(join(root, 'examples/workstation-machine.yaml'), 'agy-interrupt-guard-e2e', undefined, { stage: false });
  const rows = validatePatch(rendered.home);
  const rulesConfig = rows.find(row => row.entry.id === 'error-code-rules').entry.config;
  const guardConfig = rows.find(row => row.entry.id === name).entry.config;
  const klaudeProfile = rows.find(row => row.entry.id === 'llm-pi-ai').entry.config.providers['klaude-openai'];

  const queue = [];
  const capturedRequests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    capturedRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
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

  const key = 'DSH_CONFIG_AGY_INTERRUPT_GUARD_TEST_KEY';
  const oldKey = process.env[key];
  process.env[key] = 'fixture-key';
  t.after(() => {
    if (oldKey === undefined) delete process.env[key];
    else process.env[key] = oldKey;
  });

  const folder = mkdtempSync(join(tmpdir(), 'agy-interrupt-guard-e2e-'));
  const ctx = new Context();
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const rulesPath = join(folder, 'error-code-rules.mjs');
  const guardPath = join(folder, 'agy-interrupt-guard.mjs');
  copyFileSync(new URL('../plugins/error-code-rules.mjs', import.meta.url), rulesPath);
  copyFileSync(new URL('../plugins/agy-interrupt-guard.mjs', import.meta.url), guardPath);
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
    { id: 'error-code-rules', name: url(rulesPath), config: rulesConfig },
    { id: name, name: url(guardPath), config: guardConfig },
  ]));
  await ctx.plugin(Loader);
  await ctx.loader.root.update([{ id: 'test', name: include, config: { path: url(yaml) } }]);
  await ctx.loader.await();

  const model = klaudeProfile.models[0].id;
  const runTurn = async (provider, steps) => {
    queue.push(...steps);
    const before = capturedRequests.length;
    const agent = await ctx.agentLoop.create(randomUUID(), { provider, model });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }));
    await agent.whenIdle();
    const events = agent.session.snapshotEvents();
    const injected = events
      .filter(event => event.type === 'user/message' && event.data.source?.kind === name)
      .map(event => event.data.content[0].text);
    return {
      attempts: capturedRequests.length - before,
      sentBodies: capturedRequests.slice(before),
      llmRetries: events.filter(event => event.type === 'llm/retry').map(event => event.data.failure.code),
      injected,
      lastRole: agent.session.deriveMessages().at(-1)?.role,
    };
  };

  // 1. agy-gateway SSE empty_output -> 1 injection, 2 provider calls, 0 llm-retry, 2nd request contains injected text.
  const sseResult = await runTurn('agy-gateway', [
    { sseError: { code: 'generation_interrupted', message: 'reason=empty_output; the model returned no text or tool call' } },
    {},
  ]);
  assert.equal(sseResult.attempts, 2);
  assert.deepEqual(sseResult.llmRetries, []);
  assert.equal(sseResult.lastRole, 'assistant');
  assert.deepEqual(sseResult.injected, [EXPECTED_TEXTS.empty_output]);
  assert.ok(JSON.stringify(sseResult.sentBodies[1]).includes(EXPECTED_TEXTS.empty_output));

  // 2. agy-gateway HTTP 409 interrupted -> 1 injection, 2 provider calls, 0 llm-retry, 2nd request contains injected text.
  const httpResult = await runTurn('agy-gateway', [
    { httpStatus: 409, payload: { code: 'generation_interrupted', message: 'reason=interrupted; the previous generation ended after tool results and cannot continue without a new user message', status: 409, type: 'gateway_error', retryable: false } },
    {},
  ]);
  assert.equal(httpResult.attempts, 2);
  assert.deepEqual(httpResult.llmRetries, []);
  assert.equal(httpResult.lastRole, 'assistant');
  assert.deepEqual(httpResult.injected, [EXPECTED_TEXTS.interrupted]);
  assert.ok(JSON.stringify(httpResult.sentBodies[1]).includes(EXPECTED_TEXTS.interrupted));

  // 3. Always-failing upstream stops after maxPerTurn (2) injections and surfaces error on attempt 3.
  const capResult = await runTurn('agy-gateway', [
    { httpStatus: 409, payload: { code: 'generation_interrupted', message: 'reason=interrupted; stopped', status: 409, type: 'gateway_error', retryable: false } },
    { httpStatus: 409, payload: { code: 'generation_interrupted', message: 'reason=empty_output; the model returned no text or tool call', status: 409, type: 'gateway_error', retryable: false } },
    { httpStatus: 409, payload: { code: 'generation_interrupted', message: 'reason=interrupted; stopped again', status: 409, type: 'gateway_error', retryable: false } },
  ]);
  assert.equal(capResult.attempts, 3);
  assert.deepEqual(capResult.llmRetries, []);
  assert.equal(capResult.lastRole, 'user');
  assert.deepEqual(capResult.injected, [EXPECTED_TEXTS.interrupted, EXPECTED_TEXTS.empty_output]);

  // 4. Non-agy-gateway provider with the same error does not inject or retry.
  const otherHttp = await runTurn('klaude-openai', [
    { httpStatus: 409, payload: { code: 'generation_interrupted', message: 'reason=interrupted; stopped', status: 409, type: 'gateway_error', retryable: false } },
  ]);
  assert.equal(otherHttp.attempts, 1);
  assert.deepEqual(otherHttp.llmRetries, []);
  assert.equal(otherHttp.lastRole, 'user');
  assert.deepEqual(otherHttp.injected, []);
});
