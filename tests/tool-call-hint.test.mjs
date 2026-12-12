import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { apply, name } from '../plugins/tool-call-hint.mjs';
import { name as errorCodeRulesId } from '../plugins/error-code-rules.mjs';

const tool = 'job_output';
const unavailable = { code: 'FIXTURE_ERROR', message: `tool_protocol_error: Model called an unavailable tool: ${tool}.\r ` };
const claudeBlocked = { code: 'PI_AI_ERROR', message: 'native_tool_blocked: native_tool_blocked' };
const nativeTool = 'list_resources';
const agyBlockedMessage = toolName => `Model attempted a disabled native tool (${toolName}).`;
const agyBlocked = { code: 'PI_AI_ERROR', message: `native_tool_blocked: ${agyBlockedMessage(nativeTool)}` };
const invalidCallCode = 'upstream_invalid_tool_call';
const invalidCallMessage = 'The model returned an invalid tool call.; last startup transport failure: Cloud Code relay fetchAvailableModels failed during streaming_body (BrokenPipeError; elapsed_ms=142; bytes_relayed=14947)';
const agyInvalidCall = { code: 'PI_AI_ERROR', message: `${invalidCallCode}: ${invalidCallMessage}` };
const delegated = Symbol('delegated');

function fixture() {
  const listeners = new Map();
  apply({ on: (event, listener) => listeners.set(event, listener), effect: () => {} });
  const calls = [];
  const session = { id: 'fixture', append: (...args) => calls.push(args) };
  const base = { agent: { session }, turn: 2, step: 3, failure: unavailable, signal: new AbortController().signal };
  return {
    calls,
    session,
    attempt: overrides => listeners.get('agent/request-error')({ ...base, ...overrides }, () => delegated),
    dispose: () => listeners.get('session/disposed')(session),
  };
}

for (const [label, failure, instruction, native] of [
  ['unavailable tool', unavailable, new RegExp(`tools\\.${tool}\\(`)],
  ['agy invalid tool call', agyInvalidCall, /improperly formatted function call.*valid JSON matching/],
  ['agy blocked native tool', agyBlocked, new RegExp(`disabled native tool \\(${nativeTool}\\)`), true],
  ['Claude blocked native tool without a name', claudeBlocked, /disabled native tool\./, true],
]) {
  test(`${label} appends a corrective user hint then retries`, async () => {
    const { attempt, calls } = fixture();
    assert.deepEqual(await attempt({ failure }), { kind: 'retry' });
    assert.equal(calls.length, 1);
    const [event, message, options] = calls[0];
    assert.equal(event, 'user/message');
    assert.equal(message.role, 'user');
    assert.equal(message.source.kind, name);
    assert.equal(options.surfaceOp, 'append');
    assert.match(message.content[0].text, /turn 2, step 3/);
    assert.match(message.content[0].text, instruction);
    if (native) {
      assert.match(message.content[0].text, /only the tools listed in your tool schema, with their exact names/i);
      assert.doesNotMatch(message.content[0].text, /mcp_|run_code/);
    }
    assert.match(message.content[0].text, /discarded and no tool call in it ran/);
  });
}

test('unrelated and aborted failures delegate without appending', async () => {
  const { attempt, calls } = fixture();
  for (const message of [
    'upstream_error: failed', 'native_tool_blocked_extra: failed', 'upstream_error: native_tool_blocked: failed',
    `agy-gateway API error (502): {"code":"${invalidCallCode}"}`,
  ]) {
    assert.equal(await attempt({ failure: { code: claudeBlocked.code, message } }), delegated);
  }
  assert.equal(await attempt({ signal: AbortSignal.abort() }), delegated);
  assert.deepEqual(calls, []);
});

test('the retry budget is shared by tool rejection types and scoped to the session, turn and step', async () => {
  const { attempt, calls, session } = fixture();
  for (const failure of [unavailable, agyBlocked, agyInvalidCall]) {
    assert.deepEqual(await attempt({ failure }), { kind: 'retry' });
  }
  assert.equal(await attempt({ failure: agyInvalidCall }), delegated);
  assert.equal(calls.length, 3);
  assert.deepEqual(await attempt({ agent: { session: { ...session, id: 'another' } } }), { kind: 'retry' });
  assert.deepEqual(await attempt({ step: 4 }), { kind: 'retry' });
  assert.deepEqual(await attempt({ step: 4, turn: 3 }), { kind: 'retry' });
});

test('disposing a session clears its exhausted retry budget', async () => {
  const { attempt, dispose } = fixture();
  for (let i = 0; i < 3; i++) assert.deepEqual(await attempt(), { kind: 'retry' });
  assert.equal(await attempt(), delegated);
  dispose();
  assert.deepEqual(await attempt(), { kind: 'retry' });
});

async function loadAgentFixture(t, extra = []) {
  const require = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const url = path => pathToFileURL(path).href;
  const load = id => import(url(require.resolve(id)));
  const pkg = id => `@deepseek-ai/dsh-${id}`;
  const { Context } = await load('@deepseek-ai/cordis');
  const { default: Loader } = await load('@deepseek-ai/cordis-plugin-loader');
  const include = url(require.resolve('@deepseek-ai/cordis-plugin-include'));
  const { LlmAdapter, createUserMessage } = await load(pkg('llm'));
  const folder = mkdtempSync(join(tmpdir(), 'tool-call-hint-'));
  const ctx = new Context();
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { rmSync(folder, { recursive: true, force: true }); }
  });
  const localRow = (id, config) => {
    const modulePath = join(folder, `${id}.mjs`);
    copyFileSync(new URL(`../plugins/${id}.mjs`, import.meta.url), modulePath);
    return { id, name: url(modulePath), config };
  };
  const yaml = join(folder, 'cordis.yml');
  const core = ['llm', 'session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-registry-native', 'agent', 'agent-loop', 'llm-retry'];
  writeFileSync(yaml, JSON.stringify([
    ...core.map(id => ({ id, name: url(require.resolve(pkg(id))) })),
    localRow(name, {}),
    ...extra.map(({ id, local, config }) => local ? localRow(id, config) : { id, name: url(require.resolve(pkg(id))), config }),
  ]));
  await ctx.plugin(Loader);
  await ctx.loader.root.update([{ id: 'test', name: include, config: { path: url(yaml) } }]);
  await ctx.loader.await();
  return { ctx, LlmAdapter, createUserMessage };
}

test('installed Loader delivers each logged hint in the next model request', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const { ctx, LlmAdapter, createUserMessage } = await loadAgentFixture(t);

  const requests = [];
  const failures = [agyBlocked, { ...unavailable, code: claudeBlocked.code }];
  const failedText = 'Partial text from the agy attempt.';
  const fixtureTool = 'fixture_tool';
  const resultText = 'Tool finished.';
  let toolRuns = 0;
  ctx.tools.register({
    name: fixtureTool,
    description: 'Return a fixture value.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, text) => [{ type: 'text', text }] },
    execute() { toolRuns++; return resultText; },
  });
  class Adapter extends LlmAdapter {
    async resolveModel(provider, model) { return { provider, id: model, name: model }; }
    async *stream(request) {
      const attempt = requests.push(request) - 1;
      const failure = failures[attempt - 1];
      if (attempt === 0) {
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'block-end', index: 0, block: {
          type: 'tool-call', id: 'call_fixture', name: fixtureTool, arguments: '{}',
        } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
      } else if (failure) {
        if (failure === agyBlocked) {
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text: failedText };
          yield { type: 'block-end', index: 0, block: { type: 'text', text: failedText } };
        }
        yield { type: 'finish', reason: { kind: 'error', failure } };
      } else {
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text: 'Done.' };
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Done.' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
  }
  ctx.llm.registerAdapter(['fake'], new Adapter());
  const agent = await ctx.agentLoop.create(randomUUID(), { provider: 'fake', model: 'fixture' });
  agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }));
  await agent.whenIdle();

  assert.equal(requests.length, 4);
  assert.equal(toolRuns, 1);
  const events = agent.session.snapshotEvents();
  const logged = events.filter(event => event.type === 'user/message' && event.data.source.kind === name).map(event => event.data);
  assert.equal(logged.length, 2);
  assert.equal(requests[1].messages.at(-1).role, 'tool');
  assert.deepEqual(requests[2].messages, [...requests[1].messages, logged[0]]);
  assert.deepEqual(requests[3].messages, [...requests[2].messages, logged[1]]);
  assert.equal(events.filter(event => event.type === 'assistant/attempt').length, 2);
  assert.equal(events.find(event => event.type === 'turn/end')?.data.reason.kind, 'completed');
  assert.ok(!events.some(event => event.type === 'llm/retry'));
});

test('gateway tool rejections reach corrective hints rather than llm-retry', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const { root, renderMachine, validatePatch } = await import('../scripts/lib.mjs');
  const { rendered } = renderMachine(join(root, 'examples/workstation-machine.yaml'), 'tool-call-hint', undefined, { stage: false });
  const rows = validatePatch(rendered.home);
  const claude = 'klaude-cl';
  const agy = 'agy-gateway';
  const profile = rows.find(row => row.entry.id === 'llm-pi-ai').entry.config.providers[claude];
  const rules = rows.find(row => row.entry.id === errorCodeRulesId).entry.config;

  const cases = [
    ['tool_protocol_error', 'Model called an unavailable tool: timeout.', 'PI_AI_ERROR'],
    ['tool_protocol_error', 'Model called an unavailable tool: fetch.', 'PI_AI_ERROR'],
    ['native_tool_blocked', 'native_tool_blocked', 'PI_AI_ERROR'],
    ['upstream_error', 'upstream temporarily unavailable', 'SERVER'],
    ['tool_protocol_error', 'Tool result timeout', 'TIMEOUT'],
    ['native_tool_blocked', agyBlockedMessage('fetch'), 'PI_AI_ERROR', agy],
    ['native_tool_blocked', agyBlockedMessage('request_timeout'), 'PI_AI_ERROR', agy],
    ['tool_protocol_error', 'Tool result timeout', 'TIMEOUT', agy],
  ];
  const invalidPayload = ['tool_protocol_error', 'Invalid tool payload.'];
  const pending = [...cases,
    ['tool_protocol_error', 'Model called an unavailable tool: web_fetch.'], invalidPayload,
    ['native_tool_blocked', agyBlockedMessage('fetch')], invalidPayload,
    [invalidCallCode, invalidCallMessage], invalidPayload,
  ];
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    const [code, message] = pending.shift() ?? ['unexpected', 'Unexpected extra request'];
    const event = { type: 'response.failed', response: { status: 'failed', error: { code, message } } };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify(event)}\n\n`);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const key = 'DSH_CONFIG_TOOL_CALL_HINT_TEST_KEY';
  const oldKey = process.env[key];
  process.env[key] = 'fixture-key';
  t.after(() => {
    if (oldKey === undefined) delete process.env[key];
    else process.env[key] = oldKey;
  });
  const loopback = {
    ...profile, baseURL: `http://127.0.0.1:${server.address().port}/v1`, apiKeyEnv: key,
    retryPolicy: { mode: 'normal', maxRetries: 1,
      backoff: { initialDelayMs: 1, maxDelayMs: 1, jitterRatio: 0 } },
  };
  const { ctx, createUserMessage } = await loadAgentFixture(t, [
    { id: 'llm-pi-ai', config: { providers: { [claude]: loopback, [agy]: loopback } } },
    { id: errorCodeRulesId, local: true, config: rules },
  ]);
  const model = profile.models[0].id;
  for (const [wireCode, message, code, provider = claude] of cases) {
    let finish;
    for await (const chunk of ctx.llm.stream({ provider, model, messages: [] })) {
      if (chunk.type === 'finish') finish = chunk.reason;
    }
    assert.equal(finish?.kind, 'error');
    assert.ok(finish.failure.message.includes(`${wireCode}: ${message}`), finish.failure.message);
    assert.equal(finish.failure.code, code, finish.failure.message);
  }
  for (const [provider, hint] of [[claude, /tools\.web_fetch\(/], [agy, /disabled native tool \(fetch\)/], [agy, /improperly formatted function call/]]) {
    const initialRequests = requests.length;
    const agent = await ctx.agentLoop.create(randomUUID(), { provider, model });
    agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Go.' }], source: { kind: 'user' } }));
    await agent.whenIdle();

    assert.equal(requests.length, initialRequests + 2);
    const events = agent.session.snapshotEvents();
    const hints = events.filter(event => event.type === 'user/message' && event.data.source.kind === name);
    assert.equal(hints.length, 1);
    const text = hints[0].data.content[0].text;
    assert.match(text, hint);
    assert.ok(!events.some(event => event.type === 'llm/retry'));
    const last = requests.at(-1).input.at(-1);
    assert.equal(last.role, 'user');
    assert.deepEqual(last.content, [{ type: 'input_text', text }]);
  }
  assert.equal(pending.length, 0);
});
