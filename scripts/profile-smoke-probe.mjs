// This local Loader plugin is mounted only by the disposable profile smoke.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { smokeFailure, verifyPromptRendering, verifyToolCatalog } from './profile-smoke-checks.mjs';

export const name = 'dsh-config-profile-smoke';
export const inject = ['loader', 'webServer', 'skills', 'agents', 'agentPresets', 'agentDefaultModel', 'tools', 'progressiveTools', 'systemPrompt', 'ptcRuntime', 'pluginPackages', 'workspaceCordis', 'workspaceEnvrc', 'agentTeams', 'sidechat'];

export function apply(ctx, config) {
  let result;
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/__dsh-config-smoke', handler: async (_request, response) => {
    result ??= inspect(ctx, config);
    try {
      const value = await result;
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: smokeFailure(error) }));
    }
  } }));
}

export async function executeProbeTool(ctx, { callId, name, arguments: args, agent, signal }) {
  const batch = await ctx.tools.execute({ calls: [{ type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) }], agent, signal });
  return batch.results[0].result;
}

export async function probeInvalidCompression(ctx, agent, { createAssistantMessage, createToolResultMessage }) {
  const session = agent.session;
  const callId = `smoke-acp-${randomUUID()}`;
  const args = { code: 'return await tools.context_compress({"regions":[]});', description: 'Verify ACP invalid input before compression' };
  session.append('turn/start', { turn: 1 });
  session.append('step/start', { turn: 1, step: 1 });
  session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    content: [{ type: 'tool-call', id: callId, name: 'run_code', arguments: JSON.stringify(args) }],
    source: { provider: 'profile-smoke', model: 'scripted-no-request' },
  }) }, { surfaceOp: 'append' });
  const call = session.append('tool/call', { turn: 1, step: 1, callId, name: 'run_code', arguments: JSON.stringify(args) });
  const surface = [...session.surface.nodes];
  const summaries = session.snapshotEvents().filter(event => event.type === 'compaction/summary').length;
  try {
    const result = await executeProbeTool(ctx, { callId, name: 'run_code', arguments: args, agent, signal: AbortSignal.timeout(30000) });
    assert.equal(result.isError, true, 'Empty ACP regions unexpectedly succeeded');
    assert.match(JSON.stringify(result), /ACP: submit 1-\d+ non-overlapping regions/,
      'Canonical per-call program did not reach ACP input validation');
    assert.deepEqual([...session.surface.nodes], surface, 'Invalid ACP call changed the existing Surface');
    assert.equal(session.snapshotEvents().filter(event => event.type === 'compaction/summary').length, summaries);
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId,
      content: result.content, isError: result.isError }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
    return { rejectedBeforeCompression: true, surfaceUnchanged: true, runtime: 'typescript/function-body/per-call' };
  } finally {
    session.append('step/end', { turn: 1, step: 1 });
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  }
}

async function probeSuccessfulCompression(ctx, agent, { createAssistantMessage, createToolResultMessage, createUserMessage }) {
  const session = agent.session;
  const callId = 'smoke-acp-success-' + randomUUID();
  const anchor = 'Completed smoke history ' + randomUUID();
  const summary = 'Smoke summary ' + randomUUID() + ': completed work preserved.';
  const input = { regions: [{ range: [{ text: anchor, role: 'assistant' }, { text: anchor, role: 'assistant' }], summary }] };
  const args = { code: 'return await tools.context_compress(' + JSON.stringify(input) + ');', description: 'Compress completed smoke history' };
  const source = { provider: 'profile-smoke', model: 'scripted-no-request' };
  session.append('turn/start', { turn: 2 });
  session.append('step/start', { turn: 2, step: 1 });
  session.append('assistant/message', { turn: 2, step: 1, stream: [], message: createAssistantMessage({
    content: [{ type: 'text', text: anchor + '. Completed evidence and details. '.repeat(200) }], source,
  }) }, { surfaceOp: 'append' });
  session.append('step/end', { turn: 2, step: 1 });
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Preserve this current smoke task.' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
  session.append('step/start', { turn: 2, step: 2 });
  const assistant = session.append('assistant/message', { turn: 2, step: 2, stream: [], message: createAssistantMessage({
    content: [{ type: 'tool-call', id: callId, name: 'run_code', arguments: JSON.stringify(args) }], source,
  }) }, { surfaceOp: 'append' });
  const call = session.append('tool/call', { turn: 2, step: 2, callId, name: 'run_code', arguments: JSON.stringify(args) });
  try {
    const signal = AbortSignal.timeout(30000);
    const result = await executeProbeTool(ctx, { callId, name: 'run_code', arguments: args, agent, signal });
    assert.equal(result.isError, false, 'Canonical per-call compression failed: ' + JSON.stringify(result));
    const resultEvent = session.append('tool/result', { turn: 2, step: 2, message: createToolResultMessage({ callId,
      content: result.content, isError: result.isError }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
    const summaries = () => session.snapshotEvents().filter(event => event.type === 'compaction/summary');
    assert.equal(summaries().length, 1, 'Compression did not commit exactly one summary');
    assert.ok(JSON.stringify(summaries()[0]).includes(summary), 'Committed summary is missing');
    session.append('step/end', { turn: 2, step: 2 });
    // Run the mounted production pre-step chain without asking a model for another reply.
    await agent.ctx.waterfall('agent/pre-step', { agent, messages: [], turn: 2, step: 3, signal },
      async () => ({ kind: 'enter', messages: [] }));
    session.append('step/start', { turn: 2, step: 3 });
    const maintenance = session.snapshotEvents().find(event => event.type === 'user/message'
      && event.data.source.kind === 'acp-maintenance' && event.sourceEventSeqs?.includes(call.seq));
    assert.ok(maintenance && session.surface.nodes.includes(maintenance.seq), 'Successful root pair was not archived at the next step');
    assert.ok(!session.surface.nodes.includes(assistant.seq) && !session.surface.nodes.includes(resultEvent.seq), 'Root run_code call/result remains on the Surface');
    const messages = session.surface.nodes.map(seq => session.deriveEventMessage(session.eventAt(seq))).filter(Boolean);
    assert.equal(JSON.stringify(messages).split(summary).length - 1, 1, 'Summary appears more than once on the Surface');
    assert.equal(summaries().length, 1, 'Maintenance committed an extra summary');
    session.append('step/end', { turn: 2, step: 3 });
    return { summaryCommitted: true, rootPairArchivedNextStep: true, summaryOccurrences: 1,
      runtime: 'typescript/function-body/per-call' };
  } finally {
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
  }
}

export async function createProbeAgent(ctx, id, cwd) {
  // Agent metadata records the choice; the caller's setup composes its plugins. Like a Web
  // session, the Agent starts on the default model so {{provider}}/{{model}} render.
  const { provider, model } = ctx.agentDefaultModel.currentSelection();
  return ctx.agents.create({ sessionId: randomUUID(), agentOptions: { provider, model }, meta: { cwd, agentPreset: id },
    setup: agentCtx => ctx.agentPresets.mount(agentCtx, id).then(() => undefined) });
}

// The CLI warns about nonessential failures; the controlled profile must activate every enabled row.
export function rejectInactivePlugins(warning) {
  if (warning.includes('Session stream socketPath must be an absolute path of at most')) {
    throw new Error('Session stream socket path too long; use a shorter TMPDIR');
  }
  throw new Error('Profile plugins did not activate');
}

// Resolve from the actual consumers after DSH has installed its profile resolution hooks.
export function verifyQueryPeers(hostManifest, manifests) {
  const query = '@deepseek-ai/dsh-session-query';
  const entry = createRequire(hostManifest).resolve(query);
  const consumers = ['@deepseek-ai/dsh-session-query-sqlite', '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-client-ui-sidechat'];
  for (const consumer of consumers) {
    const manifest = manifests.get(consumer);
    if (!manifest || createRequire(manifest).resolve(query) !== entry) throw new Error('Inconsistent session query peer');
  }
  return consumers;
}

async function inspect(ctx, config) {
  await ctx.loader.await();
  const hostRequire = createRequire(process.env.DSH_SMOKE_HOST_MANIFEST);
  const load = name => import(pathToFileURL(hostRequire.resolve(name)).href);
  const [{ Context }, { ToolStep }, { auditStartupEntries }, { assembleContextFor }, { renderPrompt, renderContextSnapshot }] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/dsh-tools/pipeline'), load('@deepseek-ai/dsh-app-boot'), load('@deepseek-ai/dsh-agent'),
    load('@deepseek-ai/dsh-system-prompt'),
  ]);
  await auditStartupEntries(ctx[Context.root], 'dsh-config profile smoke', rejectInactivePlugins);
  for (const service of ['workspaceCordis', 'workspaceEnvrc', 'agentTeams']) {
    if (!ctx.get(service)) throw new Error(`Missing profile service: ${service}`);
  }
  const web = ctx.get('web');
  if (config.webDisabled) assert.ok(!web, 'MCP-only profile mounted Web');
  else {
    const providers = web?.listProviders();
    assert.ok(providers?.fetch.some(provider => provider.id === 'firecrawl'), 'Missing Firecrawl Web provider');
    assert.ok(providers.search.some(provider => provider.id === 'exa') && providers.fetch.some(provider => provider.id === 'exa'),
      'Missing Exa Web provider');
  }
  const manifests = new Map();
  const packages = config.expectedPackages.map(expected => {
    const anchor = expected.profileOwned ? join(process.env.DSH_HOME, 'profiles/web/package.json') : process.env.DSH_SMOKE_HOST_MANIFEST;
    const selected = ctx.pluginPackages.packageOf(expected.name, pathToFileURL(anchor).href);
    assert.equal(selected?.version, expected.version, `${expected.name}: resolver selected an unexpected package version`);
    manifests.set(expected.name, selected.manifestPath);
    return { name: expected.name, scope: expected.scope, version: selected.version };
  });
  const queryPeers = verifyQueryPeers(process.env.DSH_SMOKE_HOST_MANIFEST, manifests);
  if (!(await ctx.skills.list()).some(skill => skill.name === 'session-stream')) throw new Error('Missing profile plugin skill session-stream');
  const roster = await ctx.agentPresets.list();
  const results = [];
  const handles = [];
  try {
    // Keep the presets mounted together while checking both modes on every agent.
    for (const id of config.presets) {
      const declaration = roster.find(row => row.id === id);
      if (!declaration || declaration.broken) throw new Error(`${id}: ${declaration?.broken ?? 'missing preset'}`);
      handles.push(await createProbeAgent(ctx, id, process.env.DSH_CONFIG_TEST_ROOT));
    }
    for (const { agent } of handles) {
      const id = agent.session.header.agentPreset;
      const runtime = agent.ctx.get('ptcRuntime');
      if (runtime?.language !== 'typescript' || runtime.programFormat !== 'function-body') {
        throw new Error(`${id}: expected TypeScript function-body PTC runtime`);
      }
      const signal = AbortSignal.timeout(30000);
      const modelSelection = agent.model.current();
      for (const teamEnabled of [false, true]) {
        await ctx.agentTeams.setEnabled(agent, teamEnabled, signal);
        const toolStep = ToolStep.capture(ctx.tools, agent);
        const context = { ...assembleContextFor(agent, signal), modelSelection, toolStep };
        const assembly = await ctx.systemPrompt.assemble(context);
        const schemas = ctx.progressiveTools.definitions(context.scope, toolStep);
        for (const name of ['search_tools', 'describe_tools']) {
          if (!schemas.some(tool => tool.name === name)) throw new Error(`${id}: missing profile plugin tool ${name}`);
        }
        if (config.webDisabled) assert.ok(!schemas.some(tool => ['web_fetch', 'web_search'].includes(tool.name)),
          `${id}: MCP-only preset exposes built-in Web tools`);
        const note = assembly.sections.some(section => section.name === 'team:collaboration-notes' && section.text.trim());
        assert.equal(note, teamEnabled, `${id}: Team collaboration notes must follow Team mode`);
        const prompt = verifyPromptRendering(id, () => ({ prompt: renderPrompt(assembly),
          context: renderContextSnapshot(ctx.systemPrompt.refreshContext(assembly, context)) }));
        const nativeTools = config.nativeTools[id];
        results.push({ ...verifyToolCatalog(id, schemas, assembly, { teamEnabled, acp: config.acp, nativeTools }), prompt });
      }
      await ctx.agentTeams.setEnabled(agent, false, signal);
      const code = 'return { agents: await tools.list_agents({}) };';
      const execution = await executeProbeTool(ctx, { callId: `smoke-${randomUUID()}`, name: 'run_code',
        arguments: { code, description: 'Verify scoped profile tool SDK' }, agent, signal: AbortSignal.timeout(30000) });
      if (execution.isError) throw new Error(`${id}: run_code failed: ${JSON.stringify(execution.content)}`);
    }
    const messages = config.acp ? await load('@deepseek-ai/dsh-llm') : undefined;
    const acpInvalidCall = config.acp ? await probeInvalidCompression(ctx, handles[0].agent, messages) : undefined;
    const acpSuccessfulCall = config.acp ? await probeSuccessfulCompression(ctx, handles[0].agent, messages) : undefined;
    return { presets: results, packages, queryPeers, webDisabled: config.webDisabled, loaded: true, modelRequests: 0, privateMachine: config.privateMachine ?? null,
      acpInvalidCall, acpSuccessfulCall };
  } finally {
    for (const handle of handles.reverse()) await handle.dispose();
  }
}
