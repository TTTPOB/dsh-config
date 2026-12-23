import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import * as plugin from '../plugins/grep-escape-reminder.mjs';
const { apply } = plugin;

let hook;
apply({ inject() {}, on(event, fn) { if (event === 'tools/post-execute') hook = fn; } });
const old = { role: 'user' };
const decision = { kind: 'accept', additionalContexts: [old] };
const run = (pattern, error, overrides = {}, next = decision) => hook(
  { name: 'grep', parent: {}, arguments: { pattern }, ...overrides },
  { isError: !!error, content: [{ type: 'text', text: error || 'Found 1 match' }] }, async () => next);

test('nested grep keeps earlier feedback and suggests a usable raw pattern for parse errors', async () => {
  for (const reason of ['unclosed group', 'unclosed character class', 'repetition quantifier expects a valid decimal']) {
    const error = 'rg: regex parse error:\nerror: ' + reason;
    const response = await run('foo(', error);
    assert.equal(response.additionalContexts[0], old);
    const text = response.additionalContexts[1].content[0].text;
    const pattern = text.match(/@<<([A-Za-z_]\w*)\n(.+)\n\1\n/)[2];
    assert.ok(new RegExp(pattern).test('openSource('));
    assert.doesNotMatch((await run('foo(', error, { parent: undefined })).additionalContexts[1].content[0].text, /@<</);
  }
});

test('warns on a real backspace even with hits, not on valid word boundaries or unrelated failures', async () => {
  assert.match((await run('\bfoo')).additionalContexts[1].content[0].text, /backspace/i);
  assert.equal(await run('\\bfoo'), decision);
  assert.equal(await run('foo(', 'No such file'), decision);
  assert.equal(await run('\bfoo', null, { name: 'glob' }), decision);
  const blocked = { kind: 'block', feedback: [] };
  assert.equal(await run('\bfoo', null, {}, blocked), blocked);
  assert.match((await run('', 'invalid arguments', { arguments: { include: '!*.js' } })).additionalContexts[1].content[0].text, /positive glob/);
});

test('literal searches keep regex metacharacters, alternatives, filters and the execution target distinct', async () => {
  const base = {
    name: 'grep', description: 'Search files', parameters: { properties: { pattern: {} }, required: ['pattern'] },
    execute: ({ pattern, ...rest }, exec) => ({ hits: lines.filter(line => new RegExp(pattern).test(line)), rest, exec }),
  };
  const lines = ['a.b', 'axb', 'foo(', 'foo', 'a|b', 'x[y]', '.*+?^${}()|[]\\'];
  let grep;
  const agent = { ctx: { tools: { register(tool) { grep = tool; } } } };
  apply({ on() {}, inject(_, install) {
    install({ on() {}, effect() {}, agents: { list: () => [agent] }, progressiveTools: { definitions: () => [base] } });
  } });
  const exec = { host: {} };
  const filters = { include: '*.js', path: 'src' };
  for (const literal of lines) {
    const result = await grep.execute({ literal, ...filters }, exec);
    assert.deepEqual(result.hits, lines.filter(line => line.includes(literal)));
    assert.deepEqual(result.rest, filters);
    assert.equal(result.exec, exec);
  }
  assert.deepEqual((await grep.execute({ literal: ['a.b', 'foo('] })).hits, ['a.b', 'foo(']);
  assert.deepEqual((await grep.execute({ pattern: '^a.b$' })).hits, ['a.b', 'axb', 'a|b']);
  for (const args of [{}, { literal: 'abc', pattern: 'def' }, ...['', [], ['a', ''], [1], null, 'a\nb'].map(literal => ({ literal }))]) {
    await assert.rejects(grep.execute(args), /exactly one/);
  }
});

test('real grep searches in native and PTC scopes, respects denied grep and restores the original on unload', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const require = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const load = id => import(require.resolve('@deepseek-ai/' + id));
  const { Context } = await load('cordis');
  const { ToolStep } = await load('dsh-tools/pipeline');
  const { PtcToolRegistry } = await load('dsh-tool-registry-ptc');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const dir = mkdtempSync(join(tmpdir(), 'grep-literal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'input.js'), 'a.b\naxb\nfoo(\nbar[\na|b\n');
  writeFileSync(join(dir, 'ignored.txt'), 'foo(\n');
  ctx.provide('workingDirectory', { ensure: () => dir });
  for (const id of ['session-store', 'session-data-persisted', 'session-projection', 'system-prompt', 'tools', 'tool-registry-native',
    'llm', 'agent', 'agent-loop', 'subprocess-local', 'tool-fs-search']) {
    const mod = await load('dsh-' + id);
    await ctx.plugin(mod.default ?? mod, id === 'tool-fs-search' ? { sampleOverCapGlobResults: false } : {}).await();
  }
  const make = async sessionId => (await ctx.agents.create({ sessionId, agentOptions: { provider: 'fixture', model: 'mock' } })).agent;
  const native = await make('native');
  const denied = await make('denied');
  denied.ctx.tools.restrict({ deny: ['grep'] });
  const ptc = await make('ptc');
  ctx.provide('ptcRuntime', { language: 'typescript' });
  const registry = new PtcToolRegistry(ptc.ctx, { name: 'run_code', host: 'bound' });
  registry.mountRoot();
  ctx.provide('progressiveTools', { definitions: agent => agent === ptc ? registry.bindings(agent) : ctx.tools.getAll(agent) });
  const original = ctx.tools.get('grep', native);
  assert.ok(original);
  const fiber = await ctx.plugin(plugin).await();
  const late = await make('late');
  assert.equal(ctx.tools.get('grep', denied), undefined);
  const step = ToolStep.capture(ctx.tools, ptc);
  assert.match(registry.renderSdk(step), /literal\?: string \| string\[\]/);
  const binding = registry.bindings(ptc, step).find(tool => tool.name === 'grep');
  for (const [agent, grep] of [[native, ctx.tools.get('grep', native)], [late, ctx.tools.get('grep', late)], [ptc, binding]]) {
    const args = { literal: ['a.b', 'foo(', 'bar['], include: '*.js' };
    const exec = { agent, signal: new AbortController().signal };
    assert.ok(grep.isConcurrencySafe(args));
    assert.ok(grep.presentCall(args));
    assert.deepEqual((await grep.execute(args, exec)).matches.map(row => row.line), ['a.b', 'foo(', 'bar[']);
    assert.deepEqual((await grep.execute({ pattern: '^a.b$' }, exec)).matches.map(row => row.line), ['a.b', 'axb', 'a|b']);
  }
  await fiber.dispose();
  assert.equal(ctx.tools.get('grep', native), original);
  assert.equal(registry.bindings(ptc).find(tool => tool.name === 'grep'), original);
});
