import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { applyRules, lintRules, slotMarker } from '../plugins/prompt-rules/engine.mjs';
import { unlistedSections } from '../plugins/prompt-rules/agy.mjs';
import { apply, Config } from '../plugins/prompt-rules/index.mjs';

const part = (name, text = name) => ({ name, text, interpolate: false, order: 0 });
const runtimeHeading = 'dsh-config:runtime-tooling-guidance';
const runtimeText = rows => rows.filter(row => row.name === runtimeHeading || row.name.startsWith(runtimeHeading + ':'))
  .map(row => row.text).join('\n\n');
const presentation = (sections = [], contexts = []) => ({ sections, contexts, variables: {} });
const rewrite = (id, when) => ({ id, target: 'section:sample', replace: id, ...(when ? { when } : {}) });

test('rejects ambiguous or malformed rules before assembly', () => {
  const base = rewrite('base');
  for (const [rule, error] of [
    [{ ...base, drop: true }, /exactly one/],
    [[base, base], /duplicate id/],
    [{ ...base, when: { visibility: true } }, /unknown fact/],
    [{ id: 'add', target: 'section:sample', add: 'text' }, /slot/],
    [{ id: 'add', target: 'context:sample', slot: 'team', add: 'text' }, /only drop/],
    [{ ...base, target: 'context:sample' }, /only drop/],
    [{ ...base, replace: { file: 'text/missing.md' } }, /missing text file/],
    [{ ...base, target: 'ptc-ts-description:create_goal', match: 'old' }, /tsSdk/],
  ]) assert.throws(() => lintRules(Array.isArray(rule) ? rule : [rule]), error);
  assert.ok(Config['~standard'].validate({ rules: [{ ...base, replace: () => 'code' }] }).issues);
});

test('witness includes provider, boolean and visibility; disjoint open-string and tools predicates coexist', () => {
  const left = rewrite('left', { provider: ['a', 'b'], tsSdk: true, toolsAbsent: ['edit'] });
  const right = rewrite('right', { provider: 'b', toolsPresent: ['grep'] });
  assert.throws(() => lintRules([left, right]), /left.*right.*"provider":"b".*"tsSdk":true.*"toolsPresent":\["grep"\].*"toolsAbsent":\["edit"\]/);
  assert.doesNotThrow(() => lintRules([left, rewrite('exclude', { provider: { not: ['a', 'b'] } })]));
  assert.throws(() => lintRules([left, rewrite('exclude', { provider: { not: 'a' } })]), /"provider":"b"/);
  assert.doesNotThrow(() => lintRules([left, rewrite('must-edit', { toolsPresent: ['edit'] })]));
  assert.doesNotThrow(() => lintRules([left, rewrite('native', { tsSdk: false })]));
  const ptc = rewrite('ptc-languages', { ptcLanguage: ['typescript', 'python'] });
  assert.throws(() => lintRules([ptc, rewrite('python', { ptcLanguage: 'python' })]), /"ptcLanguage":"python"/);
  assert.doesNotThrow(() => lintRules([
    rewrite('typescript', { ptcLanguage: ['typescript'] }), rewrite('python', { ptcLanguage: 'python' }),
  ]));
});

test('function predicates reserve a target and SDK rules conflict with description edits', () => {
  assert.throws(() => lintRules([rewrite('function', () => false), rewrite('other')]), /exclusive/);
  const sdk = { id: 'sdk', target: 'section:tools:sdk', drop: true };
  const description = { id: 'description', target: 'ptc-ts-description:read', replace: 'new', match: 'old', when: { tsSdk: true } };
  assert.throws(() => lintRules([sdk, description]), /sdk.*description/);
  assert.throws(() => lintRules([{ id: 'sdk-match', target: sdk.target, match: 'old', replace: 'new' }, description]), /sdk-match.*description/);
  assert.doesNotThrow(() => lintRules([{ ...sdk, when: { tsSdk: false } }, description]));
});

test('matched replacement fails on missing and repeated fragments but skips absent targets', () => {
  const rule = { ...rewrite('replace', { role: 'root' }), match: 'old', replace: '$& new' };
  const run = sections => applyRules(presentation(sections), { role: 'root' }, [rule]).sections;
  assert.deepEqual(run([part('other', 'old old')]), [part('other', 'old old')]);
  for (const text of ['other', 'old old']) assert.throws(() => run([part('sample', text)]), /replace.*drift/);
  assert.deepEqual(run([part('sample', 'before old after')]), [part('sample', 'before $& new after')]);
});

test('SDK description replacement is scoped to the binding JSDoc, not neighboring or property docs', () => {
  const before = 'interface ToolArgsMap {\n  /** old */\n  other: {};\n  /**\n   * old\n   */\n  read: {\n    /** old */\n    path: string;\n  };\n}\ninterface ToolOutputMap {}';
  const rule = { id: 'read-doc', when: { tsSdk: true }, target: 'ptc-ts-description:read', match: 'old', replace: 'new' };
  const run = text => applyRules(presentation([part('tools:sdk', text)]), { tsSdk: true }, [rule]).sections[0].text;
  assert.equal(run(before), before.replace('* old\n', '* new\n'));
  assert.equal(run(before.replace('read:', 'write:')), before.replace('read:', 'write:'));
  assert.throws(() => run(before.replace('/**\n   * old\n   */\n  ', '')), /read-doc.*drift/);
  assert.equal(run('interface ToolArgsMap {}'), 'interface ToolArgsMap {}');
  assert.throws(() => run('unrecognized nonempty SDK'), /read-doc.*drift/);
});

test('slot application preserves order and reloads referenced prose on each assembly', t => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-rules-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'text'));
  const path = join(dir, 'text/fixture.md');
  const options = { root: pathToFileURL(dir + '/') };
  writeFileSync(path, 'first');
  const rules = lintRules([
    { id: 'from-file', target: 'section:z', slot: 'provider', add: { file: 'text/fixture.md' } },
    { id: 'after-file', target: 'section:a', slot: 'provider', add: 'second' },
    { id: 'drop-context', target: 'context:remove', drop: true },
  ], options);
  const assembly = presentation([part('before'), part(slotMarker('provider')), part('after')],
    [part('remove'), part('next')]);
  const run = () => applyRules(assembly, {}, rules, options);
  assert.deepEqual(run().sections.map(({ name, text }) => [name, text]), [['before', 'before'], ['z', 'first'], ['a', 'second'], ['after', 'after']]);
  assert.deepEqual(run().contexts, [part('next')]);
  writeFileSync(path, 'changed');
  assert.equal(run().sections.find(row => row.name === 'z').text, 'changed');
});

function mount(config, { services = {}, schemas = [] } = {}) {
  const registered = [], warnings = [], hooks = {};
  const anchors = { TEAM_POLICY: 600, TOOLS_SDK: 5000, DEPLOYMENT_PERSONA_SUFFIX: 10200 };
  apply({
    effect: fn => fn(), on: (event, fn) => { hooks[event] = fn; }, get: key => services[key],
    systemPrompt: {
      getSectionOrder: anchor => anchors[anchor],
      section: ({ order, name, text }) => registered.push([order, part(name, text)]),
    },
    tools: { getAll: () => schemas },
    logger: { warn: message => warnings.push(message), info() {} },
  }, config);
  return {
    warnings, hooks,
    assemble: (entries, context = {}, contexts = []) => hooks['system-prompt/assemble']({}, context, async () => presentation(
      [...entries, ...registered].sort(([a], [b]) => a - b).map(([order, row]) => ({ ...row, order })), contexts,
    )),
  };
}

const tool = (name, properties = {}) => ({ name, parameters: { properties } });
test('grep call examples only appear with a TypeScript SDK and a visible grep pattern', async () => {
  for (const [language, visible] of [['typescript', true], ['python', true], [undefined, true], ['typescript', false]]) {
    const policy = mount({}, { services: { ptcRuntime: { language } }, schemas: visible ? [tool('grep', { pattern: {} })] : [] });
    const result = await policy.assemble(language ? [[800, part('tools:ptc-only')], [5000, part('tools:sdk', 'interface ToolArgsMap {}')]] : []);
    assert.equal(runtimeText(result.sections).includes('tools.grep('), language === 'typescript' && visible);
  }
});

const sections = [
  [-1000, part('harness:identity')], [0, part('deployment:persona-prefix')], [80, part('active-context')],
  [100, part('dsh-prompt-overlay:kernel')], [500, part('plan:policy')], [600, part('team:policy')],
  [800, part('tools:ptc-only')], [950, part('secret-redact')], [1500, part('tool:grep')], [2400, part('tool:goal', 'not for this provider')],
  [2800, part('tool:subagent')], [4999, part('tools:progressive-disclosure')], [5000, part('tools:sdk', 'live SDK')],
  [10200, part('deployment:persona-suffix')],
];

test('agy profile drops upstream/context text, uses reviewed renderer and preserves conditional local guidance', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-rules-agy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agyPromptDir = join(dir, 'prompt');
  mkdirSync(agyPromptDir);
  writeFileSync(join(dir, 'prompt.mjs'), `import { readFileSync } from 'node:fs';
    export const loadTemplate = url => readFileSync(url, 'utf8');
    export const loadSections = url => new Map(Object.entries(JSON.parse(readFileSync(url, 'utf8'))));
    export const renderUnits = (unit, source) => unit + ' ← ' + source;`);
  writeFileSync(join(agyPromptDir, 'template.md'), 'provider opener');
  writeFileSync(join(agyPromptDir, 'sections.json'), JSON.stringify({ 'tools:sdk': 'reviewed SDK' }));
  assert.deepEqual(unlistedSections(sections.map(([, row]) => row)), []);
  const policy = mount({ agyPromptDir, rules: [
    { id: 'agy-local', when: { provider: 'agy-gateway', model: 'selected' }, target: 'section:local:agy', slot: 'provider', add: 'local rule' },
  ] }, { services: { ptcRuntime: { language: 'typescript' }, agentTeams: { isEnabled: () => true } } });
  const unrelated = [3000, part('third-party:new')];
  const context = {
    agent: { options: { provider: 'not-active' }, session: { id: 'fixture-session', header: {} } },
    modelSelection: { provider: 'agy-gateway', model: 'selected' },
    toolStep: { declarations: [tool('subagent'), tool('wait_agent')] },
  };
  const run = () => policy.assemble([...sections, unrelated], context, [part('runtime')]);
  const result = await run();
  assert.deepEqual(result.contexts, []);
  assert.deepEqual(result.sections.filter(row => !row.name.startsWith(runtimeHeading + ':')).map(row => row.name), [
    'agy-gateway:tool-use', 'team:collaboration-notes', 'tools:sdk', 'dsh-config:ptc-string-guidance',
    runtimeHeading, 'local:agy',
  ]);
  assert.equal(result.sections[0].text, 'provider opener');
  assert.ok(result.sections.every((row, index) => Number.isFinite(row.order)
    && (!index || row.order > result.sections[index - 1].order)), 'Core sorting must preserve AGY and runtime rule order');
  assert.equal(result.sections.find(row => row.name === 'tools:sdk').text, 'reviewed SDK ← live SDK');
  assert.ok(result.sections.every(row => row.interpolate === false));
  const blocks = result.sections.map(({ text }) => ({ type: 'text', text }));
  const request = {
    provider: context.modelSelection.provider, sessionId: context.agent.session.id,
    messages: [{ role: 'system', content: [{ type: 'text', text: '  ' }, ...blocks] },
      { role: 'tool', content: [{ type: 'text', text: 'output' }, { type: 'image', mimeType: 'image/png' }] }],
  };
  const stream = policy.hooks['llm/stream'];
  const headers = req => policy.hooks['llm-pi-ai/request-headers'](req, {}, () => new Headers());
  const wire = blocks.map(b => b.text.trim()).filter(Boolean).join('\n\n');
  const header = 'X-Agy-Tool-Prompt-Sha256';
  const sent = stream(request, async function* () {
    assert.equal(headers(request).get(header), createHash('sha256').update(wire).digest('hex'));
    yield request.messages[1].content;
  });
  assert.deepEqual(await Array.fromAsync(sent), [request.messages[1].content]);
  for (const other of [{ purpose: 'session-title' }, { provider: 'other' }]) {
    const req = { ...request, ...other, messages: [] };
    assert.equal(stream(req, () => headers(req)).get(header), null);
  }
  const reject = (patch, error) => assert.rejects(stream({ ...request, ...patch },
    () => assert.fail('unexpected transport')).next(), error);
  for (const content of [[...blocks, { type: 'text', text: 'extra' }], [{ type: 'text', text: 'replacement' }]]) {
    await reject({ messages: [{ role: 'system', content }] }, /later prompt writer/);
  }
  await reject({ system: 'override' }, /complete preset/);
  await reject({ messages: [...request.messages, { role: 'developer', content: blocks }] }, /later prompt writer/);
  await reject({ sessionId: 'other-session' }, /missing prompt-rules approval/);
  policy.hooks['session/disposed'](context.agent.session);
  await reject({}, /missing prompt-rules approval/);
  await assert.rejects(() => policy.assemble(sections.filter(([, row]) => row.name !== 'tools:sdk'), context), /only TypeScript PTC/);
  const runtime = runtimeText(result.sections);
  assert.match(runtime, /closing message is omitted.*Never tell a subagent/);
  assert.match(runtime, /Don't call `wait_agent` or repeat `list_agents`/);
  const side = { ...part('sidechat:policy', 'inspect without writing'), replacement: 'clear previous policy' };
  const withSide = await policy.assemble([...sections, [502, side]], context);
  assert.deepEqual(withSide.sections.find(row => row.name === side.name), { ...side, order: 502 });
  const cleared = await policy.assemble([...sections, [502, { ...side, text: '' }]], context);
  assert.equal(cleared.sections.find(row => row.name === side.name).replacement, side.replacement);
  writeFileSync(join(agyPromptDir, 'template.md'), 'new opener');
  assert.equal((await run()).sections[0].text, 'provider opener');
  assert.equal(policy.warnings.length, 1);
  assert.match(policy.warnings[0], /third-party:new/);
  const withoutWait = await policy.assemble(sections, { ...context, toolStep: { declarations: [tool('subagent')] } });
  assert.doesNotMatch(runtimeText(withoutWait.sections), /Don't call `wait_agent`/);
  assert.match(runtime, /stop unrelated work\.\n\nDon't call `wait_agent`/);
});

test('child reporting requires live parent, owned continuable identity, and effective messaging', async () => {
  const agent = { session: { header: { parentSession: 'parent' }, isOwnSeq: seq => seq === 4 } };
  let parent = {}, seq = 4;
  const policy = mount({}, { services: {
    agents: { get: () => parent }, ptcRuntime: { language: 'python' },
    sessionProjections: { getProjections: () => ({ values: { subagent: { mode: 'continuable', seq } } }) },
    approval: { overrideOf: () => 'never', config: { policy: 'ask' } },
    agentTeams: { isEnabled() { throw Object.assign(new Error('unavailable'), { name: 'SubagentError', code: 'UNAUTHORIZED' }); } },
  } });
  const run = async (declarations, entries = sections.filter(([, row]) => row.name !== 'tool:goal')) => (await policy.assemble(entries, { agent, toolStep: { declarations } })).sections;
  const report = runtimeText;
  const messaging = tool('send_message', { agent: {}, message: {} });
  const ptc = await run([messaging]);
  assert.match(report(ptc), /Send your report.*SDK binding.*approval policy is `never`/s);
  assert.doesNotMatch(ptc.map(row => row.text).join(' '), /PTC string construction|You are notified only/);
  assert.doesNotMatch(report(await run([tool('send_message', { message: {} })])), /Send your report/);
  assert.doesNotMatch(report(await run([messaging], [[800, part('tools:ptc-only')]])), /Send your report/);
  seq = 3;
  assert.doesNotMatch(report(await run([messaging])), /Send your report/);
  seq = 4;
  parent = undefined;
  assert.doesNotMatch(report(await run([messaging])), /Send your report/);
});

test('runtime slot emits a single heading only when a matching paragraph has text', () => {
  const assembly = presentation([part(slotMarker('runtime'))]);
  const slots = [{ id: 'optional', when: { hasTools: true }, target: 'section:optional', slot: 'runtime', add: 'contribution' }];
  assert.deepEqual(applyRules(assembly, { hasTools: false }, slots).sections, []);
  assert.deepEqual(applyRules(assembly, { hasTools: true }, [{ ...slots[0], add: '' }]).sections, []);
  const rows = applyRules(assembly, { hasTools: true }, slots).sections;
  assert.deepEqual(rows.map(row => row.name), [runtimeHeading, 'optional']);
  assert.ok(rows[0].order < rows[1].order && rows[1].order < assembly.sections[0].order + 1);
});

test('PTC string guidance follows the TypeScript SDK independently of the PTC marker', async () => {
  const sdk = [5000, part('tools:sdk', 'interface ToolArgsMap {}')];
  const policy = mount({}, { services: { ptcRuntime: { language: 'typescript' } } });
  const { sections: result } = await policy.assemble([sdk], { toolStep: { declarations: [tool('read')] } });
  assert.ok(result.some(row => row.name === 'dsh-config:ptc-string-guidance'));
  assert.match(runtimeText(result), /Native tool calling/);
  assert.doesNotMatch(runtimeText(result), /Promise.all/);
});

test('shared provider additions follow the selected provider and model in order', async () => {
  const policy = mount({});
  const run = async (provider, model) => (await policy.assemble([], { modelSelection: { provider, model } })).sections;
  for (const model of ['claude-opus-5-5', 'claude-fable-5-2']) {
    const both = await run('klaude-cl', model);
    assert.equal(both.length, 2);
    assert.match(both[0].text, /actual tool schema/);
    assert.match(both[1].text, /Delegating to GPT models/);
  }
  assert.equal((await run('klaude-cl', 'another-model')).length, 1);
  assert.deepEqual(await run('another-provider', 'claude-fable-5-2'), []);
});

test('background capability needs an admitted launcher plus job output and cancellation', async () => {
  const policy = mount({ rules: [
    { id: 'can-manage-jobs', when: { backgroundJobs: true }, target: 'section:fixture:jobs', slot: 'provider', add: 'job playbook' },
  ] });
  const launcher = tool('bash', { run_in_background: { type: 'boolean' } });
  const output = tool('job_output', { job_id: {} });
  const cancel = tool('job_kill', { job_id: {} });
  const run = async (declarations, sections = []) => (await policy.assemble(sections, { toolStep: { declarations } })).sections;
  const contributes = rows => rows.some(row => row.name === 'fixture:jobs');
  assert.equal(contributes(await run([launcher, output, cancel])), true);
  assert.equal(contributes(await run([launcher, output])), false);
  assert.equal(contributes(await run([launcher, output, cancel], [[800, part('tools:ptc-only')]])), false);
  assert.equal(contributes(await run([tool('subagent')])), false);
});
