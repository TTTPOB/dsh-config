import assert from 'node:assert/strict';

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

export function verifyDumpConfiguration(rows, expectedPresets, pressureDefault, expectedBasic) {
  const entries = rows.flatMap(row => row.insert ?? [row]);
  for (const id of expectedPresets) {
    const preset = entries.find(row => row.name === '@deepseek-ai/dsh-agent-preset' && row.config.id === id);
    assert.ok(preset, `dump-config: missing preset ${id}`);
    const registries = preset.config.plugins.filter(row => !row.disabled &&
      /^(?:@deepseek-ai\/dsh-tool-registry-|dsh-progressive-tools\/)(?:ptc|native)$/.test(row.name));
    assert.deepEqual(registries.map(row => row.name), ['dsh-progressive-tools/ptc'], `${id}: expected one progressive PTC registry`);
    if (pressureDefault) {
      const compaction = preset.config.plugins.find(row => row.id === 'compaction');
      const acp = compaction?.config.find(row => row.id === 'active-context');
      assert.deepEqual(acp?.config.acp.pressureDefault, pressureDefault, `${id}: ACP default ratios`);
      assert.deepEqual(acp?.config.acp.pressureRoutes ?? [], [], `${id}: unexpected exact ACP routes`);
      assert.deepEqual(acp?.config.basic, expectedBasic, `${id}: incomplete native Basic policy`);
    }
  }
  const runtime = entries.find(row => row.id === 'ptc-runtime');
  assert.equal(runtime?.name, '@deepseek-ai/dsh-ptc-runtime-node');
  assert.equal(runtime?.config.executionMode, 'per-call');
  assert.ok(!runtime.disabled, 'dump-config: Node PTC runtime is disabled');
  const webserver = entries.find(row => row.id === 'webserver');
  assert.equal(webserver?.config.host, '127.0.0.1');
  assert.equal(webserver?.config.port, 0);
}
