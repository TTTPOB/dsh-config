import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertBundleMigration, root, readDependencyCatalog, readYaml, renderMachine, validatePatch, webDisabled, withoutExternalPrivateRows } from '../scripts/lib.mjs';
import { isolatedTest } from '../scripts/deployment.mjs';
import { smokeFailure, smokeProviders, verifyToolCatalog, verifyDumpConfiguration, verifyPromptRendering } from '../scripts/profile-smoke-checks.mjs';
import { runProfileSmoke, launchHost, runSmokeCommand, openSmokePage } from '../scripts/profile-smoke.mjs';
import { probeInvalidCompression, createProbeAgent, rejectInactivePlugins, verifyQueryPeers } from '../scripts/profile-smoke-probe.mjs';

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-profile-smoke-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('failed smoke commands retain package-manager diagnostics written to stdout', t => {
  const directory = temporary(t);
  assert.throws(() => runSmokeCommand([process.execPath, '-e', 'console.log("ERR_PNPM_fixture"); process.exit(1)'], directory, process.env), /ERR_PNPM_fixture/);
});

test('probe Agent creation explicitly mounts its selected preset before publication', async () => {
  const scoped = {}, calls = [];
  const ctx = { agentDefaultModel: { currentSelection: () => ({ provider: 'fixture', model: 'fixture-model', reasoningEffort: 'low' }) }, agents: { create: async options => {
    assert.deepEqual(options.meta, { cwd: '/owned/workspace', agentPreset: 'standard-ptc-team' });
    assert.deepEqual(options.agentOptions, { provider: 'fixture', model: 'fixture-model' });
    await options.setup(scoped); calls.push('published'); return 'handle';
  } }, agentPresets: { mount: async (context, id) => {
    assert.equal(context, scoped); calls.push(id);
  } } };
  assert.equal(await createProbeAgent(ctx, 'standard-ptc-team', '/owned/workspace'), 'handle');
  assert.deepEqual(calls, ['standard-ptc-team', 'published']);
});

function catalog(team) {
  return ['subagent', 'subagent_fork', 'list_subagent_models', 'wait_agent', 'send_message', 'list_agents', 'interrupt_agent', 'workflow', 'ralph', 'context_compress', 'context_boundaries',
    ...(team ? ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update'] : [])]
    .map(name => ({ name, parameters: { type: 'object', properties: name === 'send_message' ? { agent: {} }
      : name === 'subagent' ? { provider: {}, model: {}, reasoning_effort: {} } : {} } }));
}
const runtimeRows = [{ id: 'ptc-runtime',
  name: '@deepseek-ai/dsh-ptc-runtime-node', config: { executionMode: 'per-call' } }];
const assembly = { tools: [{ name: 'run_code' }], sections: [{ name: 'tools:sdk', text: 'tools.context_compress tools.context_boundaries' }] };

test('query peers must resolve one entry even if the profile has a copy with the same version', t => {
  const root = temporary(t);
  const host = join(root, 'cli', 'package.json');
  const profile = join(root, 'profile');
  const install = directory => {
    const dir = join(directory, 'node_modules', '@deepseek-ai', 'dsh-session-query');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '1.0.0', main: 'index.js' }));
    writeFileSync(join(dir, 'index.js'), '');
  };
  install(root);
  const consumers = new Map([
    ['@deepseek-ai/dsh-session-query-sqlite', join(root, 'sqlite', 'package.json')],
    ['@deepseek-ai/dsh-api-session-controller', join(root, 'controller', 'package.json')],
    ['@deepseek-ai/dsh-client-ui-sidechat', join(profile, 'sidechat', 'package.json')],
  ]);
  assert.deepEqual(verifyQueryPeers(host, consumers), [...consumers.keys()]);
  install(profile);
  consumers.set('@deepseek-ai/dsh-client-ui-sidechat', join(profile, 'second', 'package.json'));
  assert.throws(() => verifyQueryPeers(host, consumers), /Inconsistent session query peer/);
});

test('smoke fails closed on optional plugin failures without disclosing the startup log', () => {
  assert.throws(() => rejectInactivePlugins('fixture (private-path): failed: private-value'), error => {
    assert.match(smokeFailure(error), /^Profile plugins did not activate/);
    assert.doesNotMatch(error.stack, /private-/);
    return true;
  });
});

test('a healthy boot payload cannot hide an unmounted mobile workbench', async () => {
  await assert.rejects(openSmokePage('http://localhost/', async () => new Response('<script>window.__DSH_BOOT__={}</script>')),
    /Mobile workbench did not mount/);
});

test('Web smoke exchanges the launch token and sends its cookie to the clean index', async () => {
  const urls = [];
  const headers = await openSmokePage('http://127.0.0.1:49152/?token=fixture', async (url, options) => {
    urls.push(url);
    if (urls.length === 1) return { status: 303, headers: new Headers({ 'set-cookie': 'fixture=value; HttpOnly', location: './' }) };
    assert.equal(options.headers.cookie, 'fixture=value');
    return { status: 200, text: async () => '<meta name="dsh-mobile-install-name" content="fixture"><script>window.__DSH_BOOT__={}</script>' };
  });
  assert.equal(urls[1], 'http://127.0.0.1:49152/');
  assert.equal(headers.cookie, 'fixture=value');
});

test('profile assertions check the explicit Team mode independently of the preset', () => {
  const id = 'standard-ptc-team';
  const off = { teamEnabled: false }, on = { teamEnabled: true };
  assert.equal(verifyToolCatalog(id, catalog(false), assembly, off).teamEnabled, false);
  assert.equal(verifyToolCatalog(id, catalog(true), assembly, on).teamEnabled, true);
  assert.throws(() => verifyToolCatalog(id, catalog(true), assembly, off), /unexpected team_task_/);
  assert.throws(() => verifyToolCatalog(id, catalog(false), assembly, on), /missing team_task_/);
  assert.throws(() => verifyToolCatalog(id, catalog(false), assembly), /Team mode must be specified/);
  for (const options of [off, on]) {
    const schemas = () => catalog(options.teamEnabled);
    for (const name of ['subagent', 'subagent_fork', 'list_subagent_models', 'wait_agent']) {
      assert.throws(() => verifyToolCatalog(id, schemas().filter(row => row.name !== name), assembly, options), new RegExp('missing ' + name));
    }
    const noModel = schemas();
    delete noModel.find(row => row.name === 'subagent').parameters.properties.model;
    assert.throws(() => verifyToolCatalog(id, noModel, assembly, options), /missing spawn model field model/);
    const wrong = schemas();
    wrong.find(row => row.name === 'send_message').parameters = { type: 'object', properties: { target: {} } };
    assert.throws(() => verifyToolCatalog(id, wrong, assembly, options), /wrong send_message/);
  }
  assert.throws(() => verifyToolCatalog(id, catalog(false), { ...assembly, sections: [] }, off), /PTC SDK/);
  assert.throws(() => verifyToolCatalog(id, catalog(false), { ...assembly, sections: [
    { name: 'tools:sdk', text: 'tools.context_compress' },
  ] }, off), /boundary discovery is not eager/);
  assert.throws(() => verifyToolCatalog(id, catalog(false), { ...assembly, sections: [
    { name: 'active-context', text: 'Use context_compress for completed work.' },
    { name: 'tools:sdk', text: 'tools.list_agents' },
  ] }, off), /PTC SDK/);
  assert.throws(() => verifyToolCatalog(id, [...catalog(false), catalog(false)[0]], assembly, off), /duplicate/);
});

test('PTC wire tools include only the transport and configured native exceptions, independently of registry schemas', () => {
  const schemas = [...catalog(false), { name: 'fixture_probe' }];
  const nativeTools = ['fixture_probe', 'context_compress'];
  const wire = { ...assembly, tools: ['run_code', ...nativeTools].map(name => ({ name })) };
  verifyToolCatalog('standard-ptc', schemas, wire, { teamEnabled: false, nativeTools });
  assert.throws(() => verifyToolCatalog('standard-ptc', schemas, { ...wire, tools: schemas }, { teamEnabled: false, nativeTools }), /PTC transport/);
  assert.throws(() => verifyToolCatalog('standard-ptc', schemas, { ...wire, tools: assembly.tools }, { teamEnabled: false, nativeTools }), /model-visible PTC tools/);
  assert.throws(() => verifyToolCatalog('standard-ptc', schemas, { ...wire, tools: [...wire.tools, { name: 'subagent' }] }, { teamEnabled: false, nativeTools }), /model-visible PTC tools/);
});

test('smoke diagnostics retain actionable positions without private paths, query strings or error details', () => {
  const error = new Error('unsafe private diagnostic');
  error.stack = [error.toString(), '    at plugin (file:///private/machine/plugins/entry.mjs:10:8)',
    '    at https://host.invalid/index.js?secret=private:1:3', '    at /private/machine/other.js:33:2'].join('\n');
  const line = smokeFailure(error);
  assert.match(line, /entry\.mjs:10:8.*other\.js:33:2/);
  assert.doesNotMatch(line, /private|machine|host\.invalid|secret/);
  assert.match(smokeFailure(new Error('cannot get property "missing" without inject')), /missing.*without inject/);
  const install = smokeFailure(new Error('private command\nERR_PNPM_FETCH_403: private URL'));
  assert.match(install, /ERR_PNPM_FETCH_/);
  assert.doesNotMatch(install, /private|URL/);
});

test('prompt rendering failures name the preset that would fail its first model request', () => {
  assert.deepEqual(verifyPromptRendering('standard-ptc', () => ({ prompt: 'rendered', context: '' })), { promptChars: 8, contextChars: 0 });
  assert.throws(() => verifyPromptRendering('standard-ptc', () => { throw new Error('unknown prompt variable "cwd"'); }),
    /standard-ptc: system prompt rendering failed: unknown prompt variable "cwd"/);
  assert.throws(() => verifyPromptRendering('standard-ptc', () => ({ prompt: '', context: '' })), /empty/);
});

test('bundle migration guard rejects legacy insert rows for any non-patchOnly bundle and accepts id overrides', () => {
  const bundled = { packages: [
    { package: '@firecrawl/dsh-firecrawl', bundle: true },
    { package: 'dsh-session-tools', bundle: true },
  ] };
  const patchOnly = { packages: [
    { package: '@firecrawl/dsh-firecrawl', bundle: true, patchOnly: true },
    { package: 'dsh-session-tools', bundle: true, patchOnly: true },
  ] };
  const legacy = {
    homePrivate: '- insert:\n    - id: web-fetch-firecrawl\n      name: "@firecrawl/dsh-firecrawl/fetch"\n      config:\n        apiKey: "<REDACTED>"\n',
    webPrivate: '- insert: []\n',
  };
  assert.throws(() => assertBundleMigration(legacy, bundled), /Legacy bundle insert.*@firecrawl\/dsh-firecrawl/);
  assert.doesNotThrow(() => assertBundleMigration(legacy, patchOnly));
  const legacyWeb = { homePrivate: '- insert: []\n', webPrivate: legacy.homePrivate };
  assert.throws(() => assertBundleMigration(legacyWeb, bundled), /webPrivate/);
  const legacyOther = {
    homePrivate: '- insert:\n    - id: old-session-tools\n      name: dsh-session-tools\n',
    webPrivate: '- insert: []\n',
  };
  assert.throws(() => assertBundleMigration(legacyOther, bundled), /Legacy bundle insert.*dsh-session-tools/);
  assert.doesNotThrow(() => assertBundleMigration(legacyOther, patchOnly));
  const migrated = {
    homePrivate: '- id: firecrawl\n  config:\n    search: { enabled: false }\n    fetch: { enabled: true, apiKey: "<REDACTED>" }\n- id: session-tools\n  config: {}\n',
    webPrivate: '- insert: []\n',
  };
  assert.doesNotThrow(() => assertBundleMigration(migrated, bundled));
});

test('private smoke rows remain appendable when every private row is external', () => {
  const onlyExternal = '- insert:\n    - id: fixture\n      name: \"@deepseek-ai/dsh-mcp-client\"\n';
  const kept = withoutExternalPrivateRows(onlyExternal);
  assert.deepEqual(validatePatch('- insert: []\n' + kept), []);
});

test('private smoke rows drop external services and keep every local row with its expressions', () => {
  const text = [
    '- insert:',
    '    - id: mcp-fixture',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '    - id: web-fetch-fixture',
    "      name: '@firecrawl/dsh-firecrawl/fetch'",
    '- insert:',
    '    - id: mcp-only',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '    - id: local-fixture',
    "      name: '@deepseek-ai/dsh-client-ui-chat'",
    '- id: firecrawl',
    '  config:',
    '    fetch:',
    '      apiKey: <REDACTED>',
    '- id: connection',
    '  config:',
    '    trustedHosts: !!js ctx.webStartup.trustedHosts',
  ].join('\n');
  const kept = withoutExternalPrivateRows(text);
  assert.deepEqual(validatePatch(kept).map(row => row.entry.id), ['local-fixture', 'connection']);
  assert.match(kept, /trustedHosts: !!js ctx\.webStartup\.trustedHosts/);
});

test('MCP-only machines keep Exa outside smoke and never mount an orphan tool-web in custom presets', t => {
  const path = join(temporary(t), 'machine.yaml');
  const machine = readYaml(join(root, 'examples/workstation-machine.yaml'));
  const exa = { id: 'mcp-exa', name: '@deepseek-ai/dsh-mcp-client', config: { serverName: 'exa' } };
  machine.homePrivate = `- insert: [${JSON.stringify(exa)}]\n- id: web\n  disabled: true\n`;
  machine.webPrivate = '- id: web-search-deepseek\n  disabled: true\n- id: tool-web\n  disabled: true\n';
  machine.overrides.presetRows = { all: { 'tool-web': { disabled: true } } };
  const render = () => {
    writeFileSync(path, JSON.stringify(machine));
    const { rendered } = renderMachine(path, 'web-selection', undefined, { stage: false });
    return ['home', 'web'].flatMap(layer => validatePatch(rendered[layer]).map(row => row.entry));
  };
  const production = render();
  assert.deepEqual(production.find(row => row.id === exa.id), exa);
  const apiEnabled = rows => rows.findLast(row => row.id === 'web-deepseek-api')?.disabled !== true;
  assert.equal(apiEnabled(production), false);
  const disabledFirecrawl = production.findLast(row => row.id === 'firecrawl');
  assert.deepEqual(disabledFirecrawl, { id: 'firecrawl', config: { search: { enabled: false }, fetch: { enabled: false } } });
  assert.ok(!production.some(row => row.config?.fetchProvider));
  machine.homePrivate = withoutExternalPrivateRows(machine.homePrivate);
  const controlled = render();
  const providers = smokeProviders(controlled, webDisabled(machine));
  assert.ok(![...controlled, ...providers].some(row => row.name === exa.name || row.name?.startsWith('@firecrawl/')));
  const presets = controlled.filter(row => row.name === '@deepseek-ai/dsh-agent-preset');
  assert.ok(presets.length);
  const dump = [...controlled, ...providers, { id: 'webserver', config: { host: '127.0.0.1', port: 0 } }];
  const verify = () => verifyDumpConfiguration(dump, presets.map(row => row.config.id), undefined, undefined, true);
  dump.find(row => row.id === 'ptc-runtime').name = runtimeRows[0].name;
  verify();
  const api = dump.find(row => row.id === 'web-deepseek-api');
  delete api.disabled;
  assert.throws(verify, /unexpectedly enables a Web backend/);
  api.disabled = true;
  const fcIndex = dump.findLastIndex(row => row.id === 'firecrawl');
  const fc = dump[fcIndex];
  dump.splice(fcIndex, 1);
  assert.throws(verify, /missing firecrawl row/);
  dump.splice(fcIndex, 0, fc);
  delete fc.config.fetch.enabled;
  assert.throws(verify, /firecrawl\.fetch\.enabled to false/);
  fc.config.fetch.enabled = true;
  assert.throws(verify, /firecrawl\.fetch\.enabled to false/);
  fc.config.fetch.enabled = false;
  delete fc.config.search.enabled;
  assert.throws(verify, /firecrawl\.search\.enabled to false/);
  fc.config.search.enabled = true;
  assert.throws(verify, /firecrawl\.search\.enabled to false/);
  fc.config.search.enabled = false;
  for (const preset of presets) {
    const row = preset.config.plugins.find(row => row.id === 'tool-web');
    delete row.disabled;
    assert.throws(verify, /requires the disabled Web service/);
    row.disabled = true;
  }
  machine.homePrivate = '- insert: []';
  machine.webPrivate = '- insert: []';
  delete machine.overrides.presetRows;
  const enabled = render();
  assert.equal(apiEnabled(enabled), true);
  const selected = enabled.find(row => row.id === 'web').config.fetchProvider;
  assert.ok(smokeProviders(enabled, webDisabled(machine)).some(row => row.id === selected && row.config?.fetch?.enabled === true && row.config?.search?.enabled === false));
});

test('dump assertions require the isolated bind and a single progressive registry', () => {
  const rows = [...runtimeRows, { id: 'webserver', config: { host: '127.0.0.1', port: 0 } },
    { name: '@deepseek-ai/dsh-agent-preset', config: { id: 'standard-ptc', plugins: [{ id: 'progressive-ptc-registry', name: 'dsh-progressive-tools/ptc' }] } }];
  verifyDumpConfiguration(rows, ['standard-ptc']);
  const duplicate = structuredClone(rows);
  duplicate[2].config.plugins.push({ id: 'tool-registry-native', name: '@deepseek-ai/dsh-tool-registry-native' });
  assert.throws(() => verifyDumpConfiguration(duplicate, ['standard-ptc']), /one progressive PTC registry/);
  duplicate[2].config.plugins.pop();
  duplicate[2].config.plugins[0].name = '@deepseek-ai/dsh-tool-registry-ptc';
  assert.throws(() => verifyDumpConfiguration(duplicate, ['standard-ptc']), /one progressive PTC registry/);
  assert.throws(() => verifyDumpConfiguration([...runtimeRows, { ...rows[1], config: { host: '127.0.0.1', port: 53083 } }, rows[2]], ['standard-ptc']));
});

test('smoke orchestration preserves workspace overrides, never ignores build policy and always stops its Host', async t => {
  const directory = temporary(t), home = join(directory, 'home'), installation = join(directory, 'installation');
  mkdirSync(join(home, 'profiles/web'), { recursive: true });
  mkdirSync(installation);
  const options = { runtimeVersion: readDependencyCatalog().runtimeVersion, presets: ['standard-ptc'], compatibility: ['fixture@1.0.0-fork1'] };
  writeFileSync(join(home, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ id: 'profile-smoke-probe', config: options }] }]));
  writeFileSync(join(installation, 'pnpm-workspace.yaml'), JSON.stringify({ overrides: { fixture: 'file:/owned/fixture.tgz' } }));
  const previous = { DSH_HOME: process.env.DSH_HOME, DSH_CONFIG_TEST_ROOT: process.env.DSH_CONFIG_TEST_ROOT, DSH_SECRET_CANARY: process.env.DSH_SECRET_CANARY };
  Object.assign(process.env, { DSH_HOME: home, DSH_CONFIG_TEST_ROOT: directory, DSH_SECRET_CANARY: 'must-not-reach-host' });
  t.after(() => { for (const [key, value] of Object.entries(previous)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  let stopped = 0, launched = 0;
  let teamModes = [false, true];
  let credits = {}, creditReads = 0;
  const commands = [];
  const dependencies = {
    run: (argv, cwd, env) => {
      commands.push(argv);
      assert.equal(env.DSH_HOME, home);
      assert.equal(env.TMPDIR, join(directory, 'tmp'));
      assert.equal(env.DSH_SECRET_CANARY, undefined);
      assert.ok(cwd.startsWith(directory));
      assert.ok(!argv.includes('--ignore-workspace'));
      return JSON.stringify([...runtimeRows, { id: 'webserver', config: { host: '127.0.0.1', port: 0 } },
        { name: '@deepseek-ai/dsh-agent-preset', config: { id: 'standard-ptc', plugins: [{ id: 'progressive-ptc-registry', name: 'dsh-progressive-tools/ptc' }] } }]);
    },
    resolveCli: () => join(installation, 'fixture-cli.mjs'),
    launch: async () => { launched++; return { url: 'http://127.0.0.1:49152', stop: async () => { stopped++; } }; },
    fetch: async (url, request) => {
      const target = new URL(url);
      assert.equal(target.origin, 'http://127.0.0.1:49152');
      if (target.pathname === '/query-credits') {
        creditReads++;
        assert.equal(target.search, '');
        assert.equal(request.method, 'GET');
        assert.equal(request.redirect, 'manual');
        return Response.json({ views: credits });
      }
      return { status: 200, text: async () => '<meta name="dsh-mobile-install-name" content="fixture"><script>window.__DSH_BOOT__={}</script>',
        json: async () => ({ loaded: true, presets: teamModes.map(teamEnabled => ({ id: options.presets[0], teamEnabled })) }) };
    },
  };
  const patchPath = join(home, 'cordis.patch.yml');
  const patch = readFileSync(patchPath, 'utf8');
  writeFileSync(patchPath, patch.replace(options.runtimeVersion, `${options.runtimeVersion}-mismatch`));
  await assert.rejects(runProfileSmoke(directory, home, dependencies), /Smoke runtime must match the selected catalog/);
  assert.equal(launched, 0);
  writeFileSync(patchPath, patch);
  assert.equal((await runProfileSmoke(directory, home, dependencies)).isolatedHost, true);
  assert.equal(launched, 1); assert.equal(stopped, 1);
  assert.equal(creditReads, 1);
  for (const path of [join(installation, 'pnpm-workspace.yaml'), join(home, 'profiles/web/pnpm-workspace.yaml')]) {
    const workspace = readYaml(path);
    assert.equal(workspace.overrides.fixture, 'file:/owned/fixture.tgz');
    assert.equal(workspace.allowBuilds.koffi, true);
    assert.equal(workspace.allowBuilds['@deepseek-ai/dsh-subprocess-local'], true);
    assert.equal(workspace.blockExoticSubdeps, false);
    assert.equal(workspace.autoInstallPeers, path.startsWith(installation));
  }
  assert.ok(commands.some(argv => argv.includes('allow-version') && argv.includes('fixture@1.0.0-fork1')));
  await assert.rejects(runProfileSmoke(directory, home, { ...dependencies, fetch: async () => { throw new Error('probe failed'); } }), /probe failed/);
  assert.equal(stopped, 2);
  teamModes = [false, false];
  await assert.rejects(runProfileSmoke(directory, home, dependencies), /expected both Team modes/);
  assert.equal(stopped, 3);
  teamModes = [false, true];
  credits = { unexpected: { ok: false } };
  await assert.rejects(runProfileSmoke(directory, home, dependencies), /must not activate quota sources/);
  assert.equal(stopped, 4);
  await assert.rejects(runProfileSmoke(directory, join(directory, '..', 'unowned-home'), dependencies));
});

test('ACP process probe requires canonical input validation and an unchanged Surface', async () => {
  const events = [];
  const session = { surface: { nodes: [] }, snapshotEvents: () => events,
    append(type, data, options) {
      const event = { type, data, seq: events.length };
      events.push(event);
      if (options?.surfaceOp === 'append') session.surface.nodes.push(event.seq);
      return event;
    } };
  const agent = { session };
  const messages = { createAssistantMessage: value => value, createToolResultMessage: value => value };
  const ctx = { tools: { execute: async execution => {
    assert.equal(execution.calls.length, 1);
    assert.equal(JSON.parse(execution.calls[0].arguments).code, 'return await tools.context_compress({"regions":[]});');
    return { results: [{ callId: execution.calls[0].id, result: { isError: true, content: [{ type: 'text', text: 'ACP: submit 1-16 non-overlapping regions' }] } }] };
  } } };
  assert.equal((await probeInvalidCompression(ctx, agent, messages)).surfaceUnchanged, true);
  assert.equal(events.at(-1).type, 'turn/end');
  ctx.tools.execute = async () => ({ results: [{ result: { isError: true, content: [{ type: 'text', text: 'ACP: independent call required' }] } }] });
  await assert.rejects(probeInvalidCompression(ctx, agent, messages), /did not reach ACP input validation/);
});

test('managed process helper stops its own child and removes signal handlers, including startup failure', async t => {
  const directory = temporary(t);
  const env = { ...process.env, DSH_CONFIG_TEST_ROOT: directory };
  const listeners = process.listenerCount('SIGTERM');
  const child = await launchHost([process.execPath, '-e', 'console.log("dsh web: http://127.0.0.1:49152/?token=fixture"); setInterval(() => {}, 1000)'], directory, env);
  t.after(() => child.stop());
  assert.equal(child.url, 'http://127.0.0.1:49152/?token=fixture');
  await child.stop();
  await child.stop();
  assert.equal(process.listenerCount('SIGTERM'), listeners);
  await assert.rejects(launchHost([process.execPath, '-e', 'process.exit(7)'], directory, env), /exited before startup/);
  assert.equal(process.listenerCount('SIGTERM'), listeners);
});

test('preparation stages credential-free full preset input and an executable tarball argv without installing', t => {
  const directory = temporary(t), assets = join(directory, 'assets'), packageDir = join(directory, 'package');
  mkdirSync(assets); mkdirSync(packageDir);
  const packages = new Map(readDependencyCatalog().packages.filter(item => item.policy === 'release').map(item => [item.package, item]));
  let index = 0;
  for (const item of packages.values()) {
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: item.package, version: item.version }));
    execFileSync('tar', ['-czf', join(assets, `${index++}.tgz`), '-C', directory, 'package']);
  }
  const output = join(directory, 'output');
  execFileSync(process.execPath, [join(root, 'scripts/prepare-profile-smoke.mjs'), assets, output], { encoding: 'utf8' });
  const machinePath = join(output, 'machine.yaml');
  const machine = readYaml(machinePath);
  // Prepared input must remain usable by the documented offline check, without a real installation.
  execFileSync(process.execPath, [join(root, 'scripts/dsh-config.mjs'), 'check', machinePath], { stdio: 'pipe' });
  const planned = renderMachine(machinePath, 'fixture', undefined, { stage: false });
  assert.ok(planned.localPlugins.every(file => file.path.startsWith(machine.deployment.home + '/')));
  // Give only the subprocess fixture a live installation. Its normal dry run
  // must still see the missing URLs after a successful candidate preview.
  const live = structuredClone(machine);
  const global = join(directory, 'pnpm-workspace.yaml');
  const hostManifest = join(directory, 'package.json');
  const profile = join(directory, 'web', 'package.json');
  mkdirSync(join(directory, 'web'));
  writeFileSync(global, JSON.stringify(machine.installation.globalWorkspace));
  writeFileSync(hostManifest, JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.1' }));
  writeFileSync(profile, JSON.stringify(machine.installation.webPackage));
  live.deployment = { home: join(directory, 'live-home'), globalWorkspacePath: global, globalBinDir: join(directory, 'bin'),
    hostManifest, profiles: { web: { packagePath: profile } } };
  const livePath = join(directory, 'live.yaml');
  writeFileSync(livePath, JSON.stringify(live));
  const run = (command, ...args) => spawnSync(process.execPath, [join(root, 'scripts', command), ...args], { encoding: 'utf8' });
  const candidate = run('preview-candidates.mjs', '--machine', livePath, assets);
  assert.equal(candidate.status, 0, candidate.stderr);
  const report = JSON.parse(candidate.stdout);
  assert.deepEqual(new Set(report.entries.filter(row => row.status === 'local-candidate').map(row => row.name)), new Set(packages.keys()));
  const formal = run('dsh-config.mjs', 'update', livePath, '--json');
  const missing = new Set([...packages.values()].filter(item => !item.url).map(item => item.package));
  assert.equal(formal.status, missing.size ? 2 : 0, formal.stderr);
  assert.deepEqual(new Set(JSON.parse(formal.stdout).entries.filter(row => row.status === 'blocked-missing-release').map(row => row.name)), missing);
  assert.ok(!existsSync(live.deployment.home));
  const rows = validatePatch(machine.deployment.smoke.homePatch).map(row => row.entry);
  for (const file of planned.localPlugins.filter(file => file.row)) {
    const row = rows.find(row => row.id === file.id);
    assert.ok(existsSync(row.name), 'Controlled local plugin must be importable before deployment');
    assert.deepEqual(readFileSync(row.name), file.contents);
  }
  for (const patch of [machine.deployment.smoke.homePatch, machine.deployment.smoke.webPatch]) {
    const clients = validatePatch(patch).map(row => row.entry).filter(row => row.name === '@deepseek-ai/dsh-mcp-client');
    assert.ok(clients.every(row => row.disabled === true), 'Smoke must not load external MCP clients or credentials');
  }
  const credits = validatePatch(machine.deployment.smoke.webPatch).map(row => row.entry).find(row => row.id === 'dsh-credits');
  assert.ok(credits.config.quotaSources.every(source => source.enabled === false));
  assert.ok(credits.config.providerQuotas.every(binding => binding.enabled === false));
  if (!missing.size) isolatedTest(machinePath, 'fixture', [], (_argv, _cwd, env) => {
    writeFileSync(join(env.DSH_CONFIG_TEST_ROOT, machine.deployment.smoke.resultFile), '{}');
    const web = readYaml(join(env.DSH_HOME, 'profiles/web/package.json'));
    for (const item of packages.values()) {
      if (item.scope === 'profile') assert.equal(web.dependencies[item.package], item.url, item.package);
    }
  }, { generatedDir: directory });
  const tarballs = [...packages.keys()].map((name, index) => name + '=' + join(assets, index + '.tgz'));
  let isolatedHome;
  const isolated = isolatedTest(machinePath, 'fixture', tarballs, (_argv, _cwd, env) => {
    isolatedHome = env.DSH_HOME;
    writeFileSync(join(env.DSH_CONFIG_TEST_ROOT, machine.deployment.smoke.resultFile), '{}');
    assert.notEqual(isolatedHome, machine.deployment.home);
    assert.ok(isolatedHome.startsWith(env.DSH_CONFIG_TEST_ROOT + '/'));
    const global = readYaml(join(env.DSH_CONFIG_TEST_ROOT, 'installation/pnpm-workspace.yaml'));
    const web = readYaml(join(isolatedHome, 'profiles/web/package.json'));
    for (const { package: name, scope, version } of packages.values()) {
      const source = scope === 'profile' ? web.dependencies[name] : global.overrides[name];
      assert.ok(source.startsWith('file:' + env.DSH_CONFIG_TEST_ROOT + '/'), 'Smoke must own the source of ' + name);
      const manifest = JSON.parse(execFileSync('tar', ['-xOf', source.slice(5), 'package/package.json']));
      assert.deepEqual([manifest.name, manifest.version], [name, version]);
    }
  }, { generatedDir: directory });
  assert.equal(isolated.cleaned, true);
  assert.ok(!existsSync(isolatedHome));
  assert.ok(!existsSync(machine.deployment.home), 'Preview home must never be installed by preparation or isolated execution');
  assert.ok(!rows.some(row => row.id === 'mcp-codegraph'));
  assert.ok(!rows.some(row => row.id === 'mcp-playwright'));
  assert.ok(!machine.deployment.smoke.ownsInstallation);
  const argv = JSON.parse(readFileSync(join(output, 'argv.json'), 'utf8'));
  assert.equal(argv.filter(arg => arg === '--tarball').length, packages.size);
  assert.ok(!argv.includes('--apply'));

  // An unpublished local build replaces its Release asset only in this smoke input.
  const catalog = readDependencyCatalog();
  const exemptions = Object.entries(catalog.verifiedCompatibility).filter(([, runtimes]) => runtimes.includes(catalog.runtimeVersion)).map(([identity]) => identity);
  assert.deepEqual(rows.find(row => row.id === 'profile-smoke-probe').config.compatibility.toSorted(), exemptions.toSorted());
  const exempt = [...packages.values()].find(item => exemptions.includes(`${item.package}@${item.version}`));
  const name = exempt?.package ?? packages.keys().next().value;
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name, version: '9.9.9-local' }));
  const local = join(directory, 'local.tgz');
  execFileSync('tar', ['-czf', local, '-C', directory, 'package']);
  const localOutput = join(directory, 'local-output');
  execFileSync(process.execPath, [join(root, 'scripts/prepare-profile-smoke.mjs'), assets, localOutput, '--local', `${name}=${local}`], { encoding: 'utf8' });
  const localArgv = JSON.parse(readFileSync(join(localOutput, 'argv.json'), 'utf8'));
  assert.ok(localArgv.includes(`${name}=${local}`));
  assert.equal(localArgv.filter(arg => arg === '--tarball').length, packages.size);
  const probe = validatePatch(readYaml(join(localOutput, 'machine.yaml')).deployment.smoke.homePatch)
    .map(row => row.entry).find(row => row.id === 'profile-smoke-probe');
  assert.ok(probe.config.expectedPackages.filter(item => item.name === name).every(item => item.version === '9.9.9-local'));
  assert.deepEqual(probe.config.compatibility.toSorted(), exemptions.filter(identity => identity !== `${name}@${packages.get(name).version}`).toSorted());
  assert.equal(readDependencyCatalog().packages.find(item => item.package === name).version, packages.get(name).version);
  assert.throws(() => execFileSync(process.execPath, [join(root, 'scripts/prepare-profile-smoke.mjs'), assets, localOutput, '--local', `unmanaged=${local}`], { stdio: 'pipe' }), /contains/);
});
