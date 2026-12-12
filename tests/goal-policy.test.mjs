import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as Plugin from '../plugins/goal-policy.mjs';
import goalRules from '../plugins/prompt-rules/rules/goal.mjs';

function mount({ jobs = [], warnings = [], callers = [] } = {}) {
  const listeners = new Map();
  Plugin.apply({
    on(event, listener) { listeners.set(event, listener); },
    jobs: { list(caller) { callers.push(caller); return jobs; } },
    logger: { warn(message) { warnings.push(message); } },
  });
  return {
    preStep(messages, decision) {
      return listeners.get('agent/pre-step')({ agent: { session: { id: 'fixture-session' } }, messages }, async () => decision);
    },
  };
}

const message = source => ({ id: 'input', role: 'user', content: [{ type: 'text', text: 'Continue work' }], source });
const goalRound = message({ kind: 'goal', goalId: 'goal-1', revision: 4, round: 2 });
const enter = (...messages) => ({ kind: 'enter', messages });
const jobs = [
  { id: 'job-alpha', label: 'Compile fixture', status: 'running' },
  { id: 'job-beta', label: 'Check fixture', status: 'running' },
  { id: 'job-stopping', label: 'Interrupted fixture', status: 'stopping' },
  { id: 'job-done', label: 'Finished fixture', status: 'completed' },
];

test('accepts an empty config and rejects extra keys and non-objects', () => {
  const { validate } = Plugin.Config['~standard'];
  assert.deepEqual(validate({}).value, {});
  for (const invalid of [{ text: 'override' }, [], null, true]) assert.ok(validate(invalid).issues);
});

test('does not check jobs for human input or goal round zero', async () => {
  const callers = [];
  const { preStep } = mount({ jobs, callers });
  for (const source of [{ kind: 'human' }, { ...goalRound.source, round: 0 }]) {
    const submitted = message(source);
    const decision = enter(submitted);
    assert.equal(await preStep([submitted], decision), decision);
  }
  assert.deepEqual(callers, []);
});

test('returns the downstream goal decision unchanged when no job is running', async () => {
  const { preStep } = mount({ jobs: jobs.filter(job => job.status !== 'running') });
  const decision = enter(goalRound);
  assert.equal(await preStep([goalRound], decision), decision);
});

test('appends one in-turn wait reminder with only running jobs and preserves downstream fields and messages', async () => {
  const callers = [];
  const { preStep } = mount({ jobs, callers });
  const decision = { ...enter(goalRound, message({ kind: 'downstream' })), startsRequestSeries: true };
  const { messages, ...fields } = await preStep([goalRound], decision);
  assert.deepEqual(callers, ['fixture-session']);
  assert.deepEqual(fields, { kind: 'enter', startsRequestSeries: true });
  assert.equal(messages.length, decision.messages.length + 1);
  assert.deepEqual(messages.slice(0, -1), decision.messages);
  const reminder = messages.at(-1);
  assert.equal(reminder.role, 'user');
  assert.equal(reminder.source.kind, Plugin.name);
  assert.notEqual(reminder.id, goalRound.id);
  assert.equal(reminder.content[0].type, 'text');
  const { text } = reminder.content[0];
  for (const { id, label, status } of jobs) {
    assert.equal(text.includes(id), status === 'running');
    assert.equal(text.includes(label), status === 'running');
  }
  assert.match(text, /job_output.*wait: true/);
});

test('passes through a rejected goal round without checking jobs', async () => {
  const callers = [];
  const { preStep } = mount({ jobs, callers });
  const reject = { kind: 'reject' };
  assert.equal(await preStep([goalRound], reject), reject);
  assert.deepEqual(callers, []);
});

test('installed Loader rewrites the live PTC SDK and guidance from tool-goal', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const runtime = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const url = path => pathToFileURL(path).href;
  const load = (resolver, id) => import(url(resolver.resolve(id)));
  const { Context } = await load(runtime, '@deepseek-ai/cordis');
  const { default: Loader } = await load(runtime, '@deepseek-ai/cordis-plugin-loader');
  const { default: Include } = await load(runtime, '@deepseek-ai/cordis-plugin-include');
  const toolResolver = createRequire(runtime.resolve('@deepseek-ai/dsh-tool-registry-ptc'));
  const { ToolStep } = await load(runtime, '@deepseek-ai/dsh-tools/pipeline');
  const { PtcRuntime } = await load(toolResolver, '@deepseek-ai/dsh-ptc-runtime');
  const persona = createRequire(runtime.resolve('@deepseek-ai/dsh-persona'));
  const { createScope } = await load(persona, '@deepseek-ai/dsh-scope');
  class AssemblyRuntime extends PtcRuntime {
    language = 'typescript';
    isolation = 'test';
    run() { throw new Error('Assembly tests must not execute code'); }
  }
  const ctx = new Context();
  const dir = mkdtempSync(join(tmpdir(), 'dsh-goal-policy-'));
  t.after(async () => {
    try { await ctx.fiber.dispose(); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  });
  await ctx.plugin(Loader);
  for (const id of ['session-store', 'session-data-persisted', 'session-projection']) {
    const { default: plugin } = await import(pathToFileURL(runtime.resolve('@deepseek-ai/dsh-' + id)).href);
    await ctx.plugin(plugin);
  }
  await ctx.plugin(AssemblyRuntime);
  // Tool registration needs these services, but an assembly must not call them.
  ctx.provide('agents', {});
  ctx.provide('goals', {});
  ctx.provide('jobs', {});
  async function include(context, file, rows) {
    const path = join(dir, file);
    writeFileSync(path, JSON.stringify(rows));
    const mounted = await context.plugin(Include, { path: url(path) });
    await ctx.loader.await();
    return mounted;
  }
  const installed = (id, resolver = runtime) => ({ id, name: url(resolver.resolve('@deepseek-ai/dsh-' + id)), config: {} });
  await include(ctx, 'core.yml', [installed('system-prompt', persona), installed('tools')]);
  const key = { agent: 'fixture' };
  let scope;
  await ctx.plugin(Object.assign(inner => { scope = createScope(inner, key); }, { inject: ['tools', 'systemPrompt'] }));
  await include(scope.ctx, 'preset.yml', [installed('tool-registry-ptc'), installed('tool-goal')]);
  const assemble = () => ctx.systemPrompt.assemble({ scope: key, toolStep: ToolStep.capture(ctx.tools, key) });
  const before = await assemble();
  const policy = await include(ctx, 'policy.yml', [
    { id: 'prompt-rules', name: new URL('../plugins/prompt-rules/index.mjs', import.meta.url).href, config: {} },
  ]);
  const after = await assemble();
  assert.deepEqual(after.tools.map(tool => tool.name), ['run_code']);
  assert.deepEqual(after.tools, before.tools);
  for (const [sectionName, rule] of [['tools:sdk', goalRules[1]], ['tool:goal', goalRules[0]]]) {
    const target = rule.match;
    const original = before.sections.find(section => section.name === sectionName)?.text;
    assert.ok(original?.includes(target), 'Installed PTC match target drifted: ' + sectionName);
    const text = after.sections.find(section => section.name === sectionName).text;
    assert.ok(!text.includes(target));
    assert.match(text, /explicitly asks to create, start, or set a goal.*Never infer goal intent/);
  }
  await policy.dispose();
  const restored = await assemble();
  assert.deepEqual(restored.sections, before.sections);
  assert.deepEqual(restored.tools, before.tools);
});
