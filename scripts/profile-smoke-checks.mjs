import assert from 'node:assert/strict';

// Never serialize raw stacks, assertion diffs, tool output, or private paths.
export function smokeFailure(error) {
  const frames = String(error?.stack ?? '').split('\n').filter(line => /^\s+at /.test(line))
    .map(line => /(?:^|[/\\])([\w.-]+\.[cm]?[jt]s:\d+:\d+)\)?$/.exec(line)?.[1]).filter(Boolean).slice(0, 8);
  const message = String(error?.message ?? '').split('\n')[0];
  const safe = [
    /^cannot get property "\w+" without inject$/,
    /^Missing (?:profile service: \w+|Firecrawl Web provider|profile plugin skill session-stream|credits cache endpoint)$/,
    /^(?:Inconsistent session query peer|Profile plugins did not activate|Mobile workbench did not mount|MCP-only profile mounted Web|Controlled credits must not activate quota sources|Session stream socket path too long; use a shorter TMPDIR)$/,
    /^(?:@[\w.-]+\/)?[\w.-]+: resolver selected an unexpected package version$/,
    /^[\w-]+: (?:missing [\w -]+|expected TypeScript function-body PTC runtime)$/,
  ].some(pattern => pattern.test(message));
  const kind = /^[\w.-]+Error$/.test(error?.name) ? error.name : 'Error';
  const code = String(error?.message ?? '').match(/\bERR_PNPM_[A-Z0-9_]+\b/)?.[0];
  return [safe ? message : code ?? kind, ...frames].join(' <- ');
}

export function verifyToolCatalog(id, schemas, assembly, { teamEnabled, acp = true, nativeTools = [] } = {}) {
  const names = schemas.map(tool => tool.name);
  assert.equal(new Set(names).size, names.length, `${id}: duplicate tool names`);
  assert.equal(typeof teamEnabled, 'boolean', `${id}: Team mode must be specified`);
  const required = ['subagent', 'subagent_fork', 'list_subagent_models', 'send_message', 'list_agents', 'interrupt_agent', 'wait_agent', 'workflow', 'ralph'];
  for (const name of required) assert.ok(names.includes(name), `${id}: missing ${name}`);
  const taskTools = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'];
  if (teamEnabled) {
    for (const name of taskTools) assert.ok(names.includes(name), `${id}: missing ${name}`);
  } else {
    for (const name of names.filter(name => name.startsWith('team_task_'))) assert.fail(`${id}: unexpected ${name}`);
  }
  for (const name of ['spawn_teammate', 'list_agent_models']) assert.ok(!names.includes(name), `${id}: unexpected ${name}`);
  const spawn = schemas.find(tool => tool.name === 'subagent');
  for (const field of ['provider', 'model', 'reasoning_effort']) {
    assert.ok(spawn.parameters.properties[field], `${id}: missing spawn model field ${field}`);
  }
  const send = schemas.find(tool => tool.name === 'send_message');
  assert.ok(send.parameters.properties.agent, `${id}: wrong send_message implementation`);
  const modelTools = verifyPtcModelTools(id, schemas, assembly, nativeTools);
  if (acp) {
    assert.ok(names.includes('context_compress'), `${id}: ACP is not registered`);
    const sdk = assembly.sections.filter(section => section.name === 'tools:sdk').map(section => section.text).join('\n');
    assert.match(sdk, /context_compress/, `${id}: ACP is missing from the PTC SDK`);
    assert.ok(names.includes('context_boundaries'), `${id}: ACP boundary discovery is not registered`);
    assert.match(sdk, /context_boundaries/, `${id}: ACP boundary discovery is not eager in the PTC SDK`);
  }
  assert.ok(!names.includes('present'), `${id}: present is disabled for every preset`);
  return { id, teamEnabled, tools: names.sort(), modelTools, ptc: true, acp };
}

export function verifyPtcModelTools(id, schemas, assembly, nativeTools) {
  // Only the transport and direct exceptions belong on the wire.
  const modelTools = assembly.tools.map(tool => tool.name).sort();
  assert.ok(modelTools.includes('run_code'), `${id}: PTC transport is not model-visible`);
  for (const name of nativeTools) assert.ok(schemas.some(tool => tool.name === name), `${id}: missing native exception ${name}`);
  assert.deepEqual(modelTools, ['run_code', ...nativeTools].sort(), `${id}: unexpected model-visible PTC tools`);
  return modelTools;
}

// Model requests render the prompt only after assembly; unknown {{variables}} fail there.
export function verifyPromptRendering(id, render) {
  let rendered;
  try {
    rendered = render();
  } catch (error) {
    throw new Error(`${id}: system prompt rendering failed: ${error.message}`);
  }
  assert.ok(rendered.prompt.length > 0, `${id}: rendered system prompt is empty`);
  return { promptChars: rendered.prompt.length, contextChars: rendered.context.length };
}

// An empty binding list alone activates the plugin's automatic discovery and
// built-in adapters (including the user's OpenCode key file). Disable both.
function offlineCredits(homeRows) {
  const providers = homeRows.find(row => row.id === 'llm-pi-ai')?.config.providers ?? {};
  const ids = new Set(['deepseek-official', 'deepseek-account', ...Object.keys(providers)]);
  return { id: 'dsh-credits', config: {
    quotaSources: [
      { id: 'deepseek', kind: 'balance', enabled: false },
      { id: 'opencode-go', kind: 'usage', enabled: false },
    ],
    providerQuotas: [...ids].map(providerId => ({ providerId, enabled: false })),
  } };
}

export function smokeProviders(homeRows, webDisabled) {
  const rows = [offlineCredits(homeRows)];
  if (!webDisabled) rows.push({ id: 'firecrawl', config: { search: { enabled: false }, fetch: { enabled: true, apiKey: '<FIRECRAWL_API_KEY>' } } });
  return rows;
}

export function verifyDumpConfiguration(rows, expectedPresets, pressureDefault, expectedBasic, webDisabled = false) {
  const entries = rows.flatMap(row => row.insert ?? [row]);
  for (const id of expectedPresets) {
    const preset = entries.find(row => row.name === '@deepseek-ai/dsh-agent-preset' && row.config.id === id);
    assert.ok(preset, `dump-config: missing preset ${id}`);
    const registries = preset.config.plugins.filter(row => !row.disabled &&
      /^(?:@deepseek-ai\/dsh-tool-registry-|dsh-progressive-tools\/)(?:ptc|native)$/.test(row.name));
    assert.deepEqual(registries.map(row => row.name), ['dsh-progressive-tools/ptc'], `${id}: expected one progressive PTC registry`);
    if (webDisabled) {
      const requiresWeb = preset.config.plugins.some(row => row.name === '@deepseek-ai/dsh-tool-web' && row.disabled !== true);
      assert.ok(!requiresWeb, `${id}: enabled tool-web requires the disabled Web service`);
    }
    if (pressureDefault) {
      const compaction = preset.config.plugins.find(row => row.id === 'compaction');
      const acp = compaction?.config.find(row => row.id === 'active-context');
      assert.deepEqual(acp?.config.acp.pressureDefault, pressureDefault, `${id}: ACP default ratios`);
      assert.deepEqual(acp?.config.acp.pressureRoutes ?? [], [], `${id}: unexpected exact ACP routes`);
      assert.deepEqual(acp?.config.basic, expectedBasic, `${id}: incomplete native Basic policy`);
    }
  }
  if (webDisabled) {
    assert.ok(!entries.some(row => row.disabled !== true && (['web', 'web-fetch-http', 'web-search-deepseek', 'web-deepseek-api'].includes(row.id)
      || row.name === '@firecrawl/dsh-firecrawl/fetch')), 'dump-config: MCP-only preset unexpectedly enables a Web backend');
    const firecrawl = entries.findLast(row => row.id === 'firecrawl');
    assert.ok(firecrawl, 'dump-config: missing firecrawl row for MCP-only preset');
    assert.equal(firecrawl.config?.search?.enabled, false, 'dump-config: MCP-only preset must set firecrawl.search.enabled to false');
    assert.equal(firecrawl.config?.fetch?.enabled, false, 'dump-config: MCP-only preset must set firecrawl.fetch.enabled to false');
  }
  const runtime = entries.find(row => row.id === 'ptc-runtime');
  assert.equal(runtime?.name, '@deepseek-ai/dsh-ptc-runtime-node');
  assert.equal(runtime?.config.executionMode, 'per-call');
  assert.ok(!runtime.disabled, 'dump-config: Node PTC runtime is disabled');
  const webserver = entries.find(row => row.id === 'webserver');
  assert.equal(webserver?.config.host, '127.0.0.1');
  assert.equal(webserver?.config.port, 0);
}
