import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { previewCandidates } from '../scripts/preview-candidates.mjs';
import { readCandidates, withCandidates } from '../scripts/candidate-assets.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, statSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename, dirname, relative } from 'node:path';
import { root, readYaml, resolveDependencyTargets, parseCommandArguments, planAgentsMd, preserveLiveRows, validatePatch, renderMachine as render } from '../scripts/lib.mjs';
import { deploymentTargets, updateMachine as update, rollbackMachine, isolatedTest, runStep, verifiedPairs, grantVerifiedCompatibility } from '../scripts/deployment.mjs';
import { selectReport, formatUpdate, formatDoctor, summarizeAgentsMd, validationMessage } from '../scripts/report.mjs';

const url = 'https://github.com/example/plugin/releases/download/v2.0.0/plugin-2.0.0.tgz';
const catalog = { schemaVersion: 2, packages: [
  { package: 'managed-runtime', scope: 'global-override', policy: 'registry', version: '2.0.0' },
  { package: 'managed-plugin', scope: 'profile', policy: 'release', version: '2.0.0', url },
  { package: 'workstation-plugin', scope: 'profile', policy: 'registry', version: '1.0.0' },
] };
const read = path => readFileSync(path, 'utf8');
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n');

const updateMachine = (path, label, apply, options = {}) => update(path, label, apply, { ...options, generatedDir: join(dirname(path), 'generated') });
const renderMachine = (path, label, catalog) => render(path, label, catalog, { generatedDir: join(dirname(path), 'generated') });

function temporaryDirectory(t) {
  const directory = mkdtempSync(join(tmpdir(), 'dsh-deployment-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fixture(t) {
  const directory = temporaryDirectory(t);
  const globalDirectory = join(directory, 'installation');
  const home = join(directory, 'home');
  const profileDirectory = join(home, 'profiles/web');
  mkdirSync(globalDirectory, { recursive: true });
  mkdirSync(profileDirectory, { recursive: true });
  const machine = readYaml(join(root, 'examples/server-machine.yaml'));
  machine.installation = {
    globalWorkspace: { overrides: { 'managed-runtime@1.0.0': 'file:old.tgz', 'declared-unrelated': '1.0.0' } },
    webPackage: { private: true, dependencies: { 'managed-plugin': 'file:old.tgz' } },
  };
  machine.deployment = {
    globalWorkspacePath: join(globalDirectory, 'pnpm-workspace.yaml'),
    hostManifest: join(globalDirectory, 'package.json'), home, globalBinDir: join(directory, 'bin'),
    profiles: { web: { packagePath: join(profileDirectory, 'package.json') } },
  };
  writeJson(machine.deployment.globalWorkspacePath, { overrides: { 'managed-runtime@1.0.0': 'file:old.tgz', 'live-unrelated': '4.0.0' } });
  writeJson(machine.deployment.hostManifest, { name: '@deepseek-ai/dsh', version: '0.1.7-rc.2', private: true });
  writeJson(machine.deployment.profiles.web.packagePath, { private: true, dependencies: { 'managed-plugin': 'file:old.tgz', 'live-profile-plugin': '4.0.0' } });
  writeFileSync(join(home, 'cordis.patch.yml'), '[]\n');
  writeFileSync(join(profileDirectory, 'cordis.patch.yml'), '[]\n');
  const machinePath = join(directory, 'machine.yaml');
  writeJson(machinePath, machine);
  return { directory, home, machine, machinePath };
}

test('live and offline previews select ACP from machine features without touching the target', async t => {
  const { machine, machinePath } = fixture(t);
  machine.features.activeContext = true;
  writeJson(machinePath, machine);
  const selected = { packages: [
    { package: 'dsh-session-tools', scope: 'profile', policy: 'release', version: '0.2.0', url },
    { package: 'dsh-active-context', scope: 'profile', policy: 'release', version: '0.1.0', url },
  ] };
  const targetFiles = [machine.deployment.globalWorkspacePath, machine.deployment.profiles.web.packagePath,
    join(machine.deployment.home, 'cordis.patch.yml')];
  const before = targetFiles.map(read);
  for (const offline of [false, true]) {
    const report = await updateMachine(machinePath, 'active-context-preview', false, {
      offline, catalog: selected,
      doctor: () => assert.fail('preview called doctor'),
      runStep: () => assert.fail('preview called installer'),
    });
    assert.equal(report.apply, false);
    assert.equal(report.blocked, 0);
    assert.ok(report.entries.some(row => row.name === 'dsh-active-context' && row.profile === 'web' && row.status === 'verified-release'));
    assert.ok(!report.entries.some(row => row.name === 'dsh-session-tools'));
    assert.deepEqual(targetFiles.map(read), before);
  }
});

const healthy = async () => ({ issues: [], blocked: 0 });

function hotFixture(t) {
  const { machine, machinePath } = fixture(t);
  const web = machine.deployment.profiles.web.packagePath;
  const name = 'managed-plugin';
  const from = '1.0.0';
  const version = '2.0.0';
  const source = url.replaceAll(version, from);
  const manifest = { private: true, dependencies: { [name]: source }, dsh: { profile: { bundles: ['base', name] } } };
  writeJson(web, manifest);
  const catalog = { packages: [{ package: name, scope: 'profile', profiles: ['web'], policy: 'release', version, url, hotUpdate: true }] };
  const options = { catalog, hot: true, runStep: () => assert.fail('hot update ran an installer') };
  const workspace = join(dirname(web), 'pnpm-workspace.yaml');
  function prepared(packagePath = web) {
    const dir = dirname(packagePath);
    writeJson(join(dir, 'pnpm-workspace.yaml'), { nodeLinker: 'hoisted', autoInstallPeers: false });
    mkdirSync(join(dir, 'node_modules'));
    writeJson(join(dir, 'node_modules/.modules.yaml'), { nodeLinker: 'hoisted' });
  }
  function addProfile(profile) {
    const dir = join(machine.deployment.home, 'profiles', profile);
    const packagePath = join(dir, 'package.json');
    mkdirSync(dir);
    writeJson(packagePath, manifest);
    machine.deployment.profiles[profile] = { packagePath };
    writeJson(machinePath, machine);
    return packagePath;
  }
  return { machinePath, name, from, version, source, manifest, web, options, workspace, prepared, addProfile };
}

test('hot preview refuses a layout migration; cold apply preserves workspace settings and installs the hook', async t => {
  const { machinePath, options, workspace, name } = hotFixture(t);
  writeJson(workspace, { minimumReleaseAge: 42 });
  const before = read(workspace);
  const plan = await updateMachine(machinePath, 'preview', false, options);
  assert.ok(plan.layoutMigration && plan.cold);
  assert.equal(plan.blocked, 0);
  await assert.rejects(updateMachine(machinePath, 'cold', true, options), /Cold installation/);
  assert.equal(read(workspace), before);
  const calls = [];
  await updateMachine(machinePath, 'cold', true, { ...options, hot: false, doctor: healthy, runStep: argv => calls.push(argv) });
  assert.equal(readYaml(workspace).minimumReleaseAge, 42);
  assert.ok(calls.some(argv => argv.includes('--config.node-linker=' + readYaml(workspace).nodeLinker)));
  const home = readYaml(machinePath).deployment.home;
  const hook = validatePatch(read(join(home, 'cordis.patch.yml'))).find(row => row.entry.config?.profiles?.web?.includes(name));
  assert.ok(existsSync(hook.entry.name));
});

test('hot apply calls the running manager, confirms activation and reruns doctor without rewriting its manifest', async t => {
  const { machinePath, options, web, name, from, version, source, prepared } = hotFixture(t);
  prepared();
  const original = read(web);
  const cli = parseCommandArguments(['update', machinePath, '--hot', '--apply']);
  assert.ok(cli.hot && cli.apply);
  assert.throws(() => parseCommandArguments(['update', machinePath, '--hot', '--offline']));
  const { home, hostManifest } = readYaml(machinePath).deployment;
  const runtimeVersion = readYaml(hostManifest).version;
  const before = readdirSync(home, { recursive: true });
  let updated = false, checks = 0;
  const calls = [];
  options.doctor = async () => {
    checks++;
    const issues = updated ? [] : [{ profile: 'web', name, status: 'installed-version-mismatch' }];
    return { runtimeVersion, checks: [{ profile: 'web', name, installedVersion: updated ? version : from }], issues, blocked: issues.length };
  };
  options.createRpc = () => async request => {
    calls.push(request);
    updated = true;
    return { name, from, version, status: 'applied' };
  };
  const plan = await updateMachine(machinePath, 'preview', false, options);
  assert.equal(plan.blocked, 0);
  assert.equal(calls.length, 0);
  const result = await updateMachine(machinePath, 'live', true, options);
  assert.equal(checks, 2);
  assert.equal(result.restartRequired, false);
  assert.equal(result.updates[0].version, version);
  assert.deepEqual(calls, [{ name, from, source, version, spec: url, expectedRuntime: runtimeVersion }]);
  assert.ok(plan.files.every(file => file.kind === 'installation'));
  assert.deepEqual(readdirSync(home, { recursive: true }), before);
  assert.deepEqual(validatePatch(read(join(home, 'cordis.patch.yml'))), []);
  assert.deepEqual(validatePatch(read(join(dirname(web), 'cordis.patch.yml'))), []);
  assert.equal(read(web), original);
});

test('config drift alone is a hot no-op, and ordinary previews never classify hot actions', async t => {
  const { machinePath, web, manifest, name, options, prepared } = hotFixture(t);
  prepared();
  const regular = await updateMachine(machinePath, 'ordinary', false, { ...options, hot: false });
  assert.ok(regular.entries.some(row => row.name === name && row.changed));
  assert.ok(regular.entries.every(row => !row.action));
  assert.ok(regular.files.some(file => file.kind === 'local-plugin' && file.changed));
  manifest.dependencies[name] = url;
  writeJson(web, manifest);
  const { home } = readYaml(machinePath).deployment;
  const instructions = join(home, 'AGENTS.md');
  writeFileSync(instructions, 'keep');
  const preview = await updateMachine(machinePath, 'noop', false, options);
  assert.deepEqual(selectReport(preview).files, []);
  options.createRpc = () => assert.fail('no-op reached RPC');
  options.doctor = async () => ({ issues: [{ profile: 'web', name, status: 'missing-built-entry' }], blocked: 1 });
  await assert.rejects(updateMachine(machinePath, 'broken', true, options), /preflight/);
  options.doctor = healthy;
  const result = await updateMachine(machinePath, 'noop', true, options);
  assert.ok(!existsSync(join(dirname(machinePath), 'generated')));
  assert.ok(result.noOp && !result.backup);
  assert.equal(read(instructions), 'keep');
});

test('hot apply requires a doctor runtime before sending a request', async t => {
  const { machinePath, name, from, options, prepared } = hotFixture(t);
  prepared();
  options.doctor = async () => ({ issues: [], checks: [{ profile: 'web', name, installedVersion: from }] });
  options.createRpc = () => assert.fail('missing runtime reached RPC');
  await assert.rejects(updateMachine(machinePath, 'runtime', true, options), /runtime version/);
  assert.ok(!existsSync(join(dirname(machinePath), 'generated')));
});

test('a non-Web opt-in controls layout, doctor, socket, and rollback independently of the same Web package', async t => {
  const { machinePath, web, manifest, name, from, version, options, prepared, addProfile } = hotFixture(t);
  const profile = 'headless';
  const packagePath = addProfile(profile);
  const dir = dirname(packagePath);
  const { home, hostManifest } = readYaml(machinePath).deployment;
  options.catalog.packages[0].profiles = [profile];
  const { rendered } = renderMachine(machinePath, 'profiles', options.catalog);
  const hook = validatePatch(rendered.home).find(row => row.entry.config?.profiles?.[profile]?.includes(name));
  assert.deepEqual(hook.entry.config.profiles, { [profile]: [name] });
  const migration = await updateMachine(machinePath, 'migration', false, options);
  assert.deepEqual(migration.layoutMigration, [profile]);
  assert.ok(formatUpdate(selectReport(migration)).includes(`[${profile}]`));
  prepared(packagePath);
  const plan = await updateMachine(machinePath, 'prepared', false, options);
  assert.ok(!plan.cold);
  assert.deepEqual(plan.entries.filter(row => row.action === 'hot-bundle').map(row => row.profile), [profile]);
  const runtimeVersion = readYaml(hostManifest).version;
  options.catalog.verifiedCompatibility = { [`${name}@${version}`]: [runtimeVersion] };
  const checks = [{ name, profile: 'web', installedVersion: version }, { name, profile, installedVersion: from }];
  const issue = { profile: 'web', name, status: 'declared-source-mismatch' };
  const calls = [];
  options.doctor = async () => calls.length ? healthy() : { runtimeVersion, checks, issues: [issue], blocked: 1 };
  options.createRpc = address => async request => {
    calls.push({ address, request });
    writeJson(packagePath, { ...manifest, dependencies: { [name]: request.spec } });
    writeJson(join(dir, 'pnpm-workspace.yaml'), { changed: true });
    return { name, from, version, status: 'applied' };
  };
  await assert.rejects(updateMachine(machinePath, 'wrong-profile', true, options), /preflight/);
  assert.equal(calls.length, 0);
  issue.profile = profile;
  const workspace = join(dir, 'pnpm-workspace.yaml');
  const original = read(workspace);
  const result = await updateMachine(machinePath, 'live', true, options);
  assert.deepEqual(calls.map(call => call.address), [{ home, profile }]);
  assert.equal(calls[0].request.from, from);
  assert.equal(calls[0].request.expectedRuntime, runtimeVersion);
  assert.equal(calls[0].request.exemptRuntime, runtimeVersion);
  assert.equal(result.updates[0].profile, profile);
  assert.equal(readYaml(packagePath).dependencies[name], url);
  const installations = [];
  writeJson(web, { private: true });
  await rollbackMachine(machinePath, result.backup, { runStep: (argv, cwd) => installations.push(cwd) });
  assert.deepEqual(installations, [dir]);
  assert.deepEqual(readYaml(web), { private: true });
  assert.deepEqual(readYaml(packagePath), manifest);
  assert.equal(read(workspace), original);
});

test('each selected profile gets its own request and every request carries the doctor runtime', async t => {
  const { machinePath, name, from, options, prepared, addProfile } = hotFixture(t);
  prepared();
  prepared(addProfile('headless'));
  const { hostManifest, profiles } = readYaml(machinePath).deployment;
  const selected = Object.keys(profiles);
  options.catalog.packages[0].profiles = [];
  await assert.rejects(updateMachine(machinePath, 'implicit', false, options), /explicit profiles/);
  options.catalog.packages[0].profiles = selected;
  const runtimeVersion = readYaml(hostManifest).version;
  const checks = selected.map(profile => ({ profile, name, installedVersion: from }));
  options.doctor = async () => ({ runtimeVersion, checks, issues: [], blocked: 0 });
  const calls = [];
  options.createRpc = ({ profile }) => async request => {
    calls.push([profile, request.expectedRuntime]);
    return { ...request, status: 'applied' };
  };
  await updateMachine(machinePath, 'multiple', true, options);
  assert.deepEqual(calls, selected.map(profile => [profile, runtimeVersion]));
});

test('hotUpdateProfiles limits hot updates and gating to selected profiles and forces cold when another profile is also behind', async t => {
  const { machinePath, name, from, version, source, options, prepared, addProfile } = hotFixture(t);
  const targetUrl = options.catalog.packages[0].url;
  prepared();
  const headless = addProfile('headless');
  prepared(headless);
  const { home } = readYaml(machinePath).deployment;
  options.catalog.packages[0] = {
    package: name, scope: 'profile', required: true, bundle: true, policy: 'release',
    version, url: targetUrl, hotUpdate: true, hotUpdateProfiles: ['web'], hotUpdateGate: true,
  };
  await updateMachine(machinePath, 'shared-cold', true, { ...options, hot: false, doctor: healthy, runStep: () => {} });
  const webPath = readYaml(machinePath).deployment.profiles.web.packagePath;
  const webManifest = readYaml(webPath);
  const headlessManifest = readYaml(headless);
  assert.ok(webManifest.dsh.profile.bundles.includes(name));
  assert.ok(headlessManifest.dsh.profile.bundles.includes(name));
  assert.equal(webManifest.dependencies[name], targetUrl);
  assert.equal(headlessManifest.dependencies[name], targetUrl);
  const homePatch = validatePatch(read(join(home, 'cordis.patch.yml')));
  const hook = homePatch.find(row => row.entry.id === 'release-updater');
  assert.deepEqual(hook.entry.config.profiles, { web: [name] });
  assert.deepEqual(hook.entry.config.gatedPackages, [name]);
  const redactRows = homePatch.filter(row => row.entry.id === 'secret-redact');
  assert.equal(redactRows.length, 1, 'home patch must contain exactly one secret-redact row');
  assert.equal(redactRows[0].operation, 'patch', 'home patch must override secret-redact instead of inserting it');
  assert.ok(redactRows[0].entry.config?.statistical?.minLength > 0);
  // When only web is behind, the batch takes the hot path for web.
  writeJson(webPath, { ...webManifest, dependencies: { [name]: source } });
  const webOnly = await updateMachine(machinePath, 'web-only-hot', false, options);
  assert.deepEqual(webOnly.entries.filter(row => row.changed).map(row => [row.profile, row.action]), [['web', 'hot-bundle']]);
  assert.ok(!webOnly.cold);
  // When headless is also behind, the mixed batch stays cold rather than updating web independently.
  writeJson(headless, { ...headlessManifest, dependencies: { [name]: source } });
  const bothBehind = await updateMachine(machinePath, 'both-behind-cold', false, options);
  assert.deepEqual(
    bothBehind.entries.filter(row => row.changed).map(row => [row.profile, row.action]).sort(),
    [['headless', 'cold'], ['web', 'hot-bundle']],
  );
  assert.ok(bothBehind.cold);
  await assert.rejects(updateMachine(machinePath, 'both-behind-cold', true, options), /Cold installation/);
});

test('apply deduplicates legacy live secret-redact insert rows while keeping unrelated inserts', async t => {
  const { machinePath, options, name, version, prepared } = hotFixture(t);
  const targetUrl = options.catalog.packages[0].url;
  prepared();
  const { home } = readYaml(machinePath).deployment;
  const homePatchPath = join(home, 'cordis.patch.yml');
  writeFileSync(homePatchPath, `- insert:
    - id: secret-redact
      name: dsh-secret-redact
      config:
        statistical:
          minLength: 999
    - id: site-kept
      name: custom-site-plugin
`);
  options.catalog.packages[0] = {
    package: name, scope: 'profile', required: true, bundle: true, policy: 'release',
    version, url: targetUrl, hotUpdate: true, hotUpdateProfiles: ['web'], hotUpdateGate: true,
  };
  const applied = await updateMachine(machinePath, 'dedupe-secret-redact', true, {
    ...options, hot: false, doctor: healthy, runStep: () => {},
  });
  const patchFile = applied.files.find(file => file.path === homePatchPath);
  assert.ok(!patchFile.preserved.includes('secret-redact'), 'legacy secret-redact insert must not be preserved');
  assert.deepEqual(patchFile.preserved, ['site-kept']);
  const homePatch = validatePatch(read(homePatchPath));
  const redactRows = homePatch.filter(row => row.entry.id === 'secret-redact');
  assert.equal(redactRows.length, 1, 'live patch must not end up with duplicate secret-redact rows');
  assert.equal(redactRows[0].operation, 'patch', 'surviving secret-redact row must be the override patch row');
  assert.ok(redactRows[0].entry.config?.statistical?.minLength > 0);
  assert.ok(homePatch.some(row => row.operation === 'insert' && row.entry.id === 'site-kept'));
  // Second apply stays idempotent.
  await updateMachine(machinePath, 'dedupe-secret-redact-repeat', true, {
    ...options, hot: false, doctor: healthy, runStep: () => {},
  });
  const repeatRows = validatePatch(read(homePatchPath)).filter(row => row.entry.id === 'secret-redact');
  assert.equal(repeatRows.length, 1);
  assert.equal(repeatRows[0].operation, 'patch');
  // Standalone legacy insert wrapper is also dropped completely when secret-redact is its sole entry.
  const standalone = preserveLiveRows(
    read(homePatchPath),
    `- insert:\n    - id: secret-redact\n      name: dsh-secret-redact\n      config:\n        statistical:\n          minLength: 999\n`,
  );
  assert.ok(!standalone.preserved.includes('secret-redact'));
  const standaloneRows = validatePatch(standalone.text).filter(row => row.entry.id === 'secret-redact');
  assert.equal(standaloneRows.length, 1);
  assert.equal(standaloneRows[0].operation, 'patch');
});

test('a mixed hot and cold package change refuses the entire batch', async t => {
  const { machinePath, options, prepared } = hotFixture(t);
  prepared();
  options.catalog.packages.push({ ...catalog.packages[0] });
  const plan = await updateMachine(machinePath, 'mixed', false, options);
  assert.deepEqual(plan.entries.filter(row => row.changed).map(row => row.action).sort(), ['cold', 'hot-bundle']);
  assert.ok(plan.cold);
  await assert.rejects(updateMachine(machinePath, 'mixed', true, options), /Cold installation/);
});

test('hot mode never replaces a disabled bundle or ignores unrelated runtime changes', async t => {
  const { machinePath, options, web, manifest, name, prepared } = hotFixture(t);
  prepared();
  options.catalog.runtimeVersion = '9.0.0';
  await assert.rejects(updateMachine(machinePath, 'runtime', true, options), /Cold installation/);
  delete options.catalog.runtimeVersion;
  manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(item => item !== name);
  writeJson(web, manifest);
  await assert.rejects(updateMachine(machinePath, 'disabled', true, options), /Cold installation/);
});

test('local modules appear in both previews, apply without installation, and rollback restores or removes source', async t => {
  const { directory, home, machine, machinePath } = fixture(t);
  const options = { catalog, doctor: healthy, runStep: () => {} };
  await updateMachine(machinePath, 'baseline', true, options);
  const oldPatch = read(join(home, 'cordis.patch.yml'));
  for (const existing of [true, false]) {
    const modulePath = join(home, 'plugins', existing ? 'existing.mjs' : 'new.mjs');
    mkdirSync(dirname(modulePath), { recursive: true });
    if (existing) writeFileSync(modulePath, '// original module\n');
    machine.localPlugins = [{ id: 'ptc-raw-text-reminder', module: 'ptc-raw-text-reminder.mjs', modulePath, config: {} }];
    writeJson(machinePath, machine);
    for (const offline of [false, true]) {
      const preview = await updateMachine(machinePath, 'module-preview', false, { catalog, offline });
      const planned = preview.files.find(file => file.path === modulePath);
      assert.equal(planned.kind, 'local-plugin');
      assert.equal(planned.source, join(root, 'plugins/ptc-raw-text-reminder.mjs'));
      assert.equal(offline ? planned.planned : planned.changed, true);
      assert.match(formatUpdate(selectReport(preview)), /本地插件/);
      assert.equal(read(join(home, 'cordis.patch.yml')), oldPatch);
      assert.equal(existsSync(modulePath), existing);
      if (existing) assert.equal(read(modulePath), '// original module\n');
    }
    const applied = await updateMachine(machinePath, 'module-apply', true, { ...options, runStep: () => assert.fail('source-only apply must not install') });
    assert.equal(read(modulePath), read(join(root, 'plugins/ptc-raw-text-reminder.mjs')));
    assert.ok(JSON.parse(read(join(applied.backup, 'files.json'))).includes(modulePath));
    const noOp = await updateMachine(machinePath, 'module-noop', true, options);
    assert.equal(noOp.noOp, true);
    assert.equal(applied.restartRequired, false);
    assert.doesNotMatch(formatUpdate(selectReport(applied)), /重启|激活/);
    assert.equal(formatUpdate(selectReport(noOp)).split('\n').length, 1);
    await rollbackMachine(machinePath, applied.backup, { runStep: () => {}, generatedDir: join(directory, 'generated') });
    assert.equal(read(join(home, 'cordis.patch.yml')), oldPatch);
    assert.equal(existsSync(modulePath), existing);
    if (existing) assert.equal(read(modulePath), '// original module\n');
  }
});

test('directory plugin resources appear in previews and are backed up, applied and rolled back with their entry', async t => {
  const { home, machinePath } = fixture(t);
  const options = { catalog, doctor: healthy, runStep: () => {} };
  await updateMachine(machinePath, 'directory-baseline', true, options);
  const source = join(root, 'plugins/prompt-rules');
  const directory = join(home, 'plugins/prompt-rules');
  const nested = readdirSync(source, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile() && file.parentPath !== source);
  assert.ok(nested.length >= 2, 'fixture must contain at least two nested resources');
  const [existing, missing] = nested.slice(0, 2).map(file => {
    const asset = join(file.parentPath, file.name);
    return { source: asset, target: join(directory, relative(source, asset)) };
  });
  const oldContents = Buffer.from([0, 0xff, 0xfe]);
  writeFileSync(existing.target, oldContents);
  rmSync(missing.target);
  for (const offline of [false, true]) {
    const { files } = await updateMachine(machinePath, 'directory-preview', false, { catalog, offline });
    for (const asset of [existing, missing]) {
      const planned = files.find(file => file.path === asset.target);
      assert.equal(planned.kind, 'local-plugin');
      assert.equal(planned.source, asset.source);
      assert.equal(offline ? planned.planned : planned.changed, true);
    }
    assert.deepEqual(readFileSync(existing.target), oldContents);
    assert.ok(!existsSync(missing.target));
  }
  const applied = await updateMachine(machinePath, 'directory-apply', true, { ...options, runStep: () => assert.fail('resource-only apply must not install') });
  for (const asset of [existing, missing]) assert.deepEqual(readFileSync(asset.target), readFileSync(asset.source));
  assert.equal((await updateMachine(machinePath, 'directory-noop', true, options)).noOp, true);
  await rollbackMachine(machinePath, applied.backup, options);
  assert.deepEqual(readFileSync(existing.target), oldContents);
  assert.ok(!existsSync(missing.target));
});

test('shared plugin migration retires old live rows without losing unrelated rows or machine retirement', async t => {
  const { home, machine, machinePath } = fixture(t);
  const oldPluginIds = ['runtime-tooling-guidance', 'team-collaboration-notes', 'ptc-string-guidance', 'provider-prompt'];
  const retired = [...oldPluginIds, 'site-obsolete'];
  machine.rowOps = { home: { retire: ['site-obsolete'] } };
  writeJson(machinePath, machine);
  const patch = join(home, 'cordis.patch.yml');
  const original = '- insert:\n' + [...retired, 'site-kept'].map(id =>
    `    - id: ${id}\n      name: ${join(home, 'plugins', id + '.mjs')}\n`).join('');
  writeFileSync(patch, original);
  const options = { catalog, doctor: healthy, runStep: () => {} };
  const preview = await updateMachine(machinePath, 'retire-prompt-plugins', false, options);
  assert.deepEqual(preview.files.find(file => file.path === patch).retired, retired);
  assert.equal(read(patch), original);
  const applied = await updateMachine(machinePath, 'retire-prompt-plugins', true, options);
  const active = new Set(validatePatch(read(patch)).map(row => row.entry.id));
  for (const id of retired) assert.ok(!active.has(id), id);
  assert.ok(active.has('site-kept'));
  assert.ok(active.has('prompt-rules'));
  await rollbackMachine(machinePath, applied.backup, options);
  assert.equal(read(patch), original);
});

test('render appends private Markdown verbatim and rejects a non-string fragment', t => {
  const { home, machine, machinePath } = fixture(t);
  const base = renderMachine(machinePath, 'shared-instructions', catalog).rendered.agentsMd;
  assert.ok(base.trim());
  const extra = '## Fixture instructions\n\nKeep [[ literal ]] and {{model}} & <text>.\n';
  machine.agentsMd = extra;
  writeJson(machinePath, machine);
  const { output, rendered } = renderMachine(machinePath, 'private-instructions', catalog);
  assert.equal(rendered.agentsMd, base + '\n' + extra);
  assert.equal(read(join(output, 'AGENTS.md')), rendered.agentsMd);
  assert.ok(!existsSync(join(home, 'AGENTS.md')));

  machine.agentsMd = ['not a YAML block scalar'];
  writeJson(machinePath, machine);
  assert.throws(() => render(machinePath, 'invalid-instructions', catalog, { stage: false }), /agentsMd must be a Markdown string/);
});

test('AGENTS.md preview is read-only; apply and rollback handle old and new files', async t => {
  const { directory, home, machine, machinePath } = fixture(t);
  await updateMachine(machinePath, 'baseline', true, { catalog, doctor: healthy, runStep: () => {} });
  const path = join(home, 'AGENTS.md');
  const instruction = 'A machine-scoped fixture instruction.';
  machine.agentsMd = instruction;
  writeJson(machinePath, machine);
  const expected = render(machinePath, 'agents-preview', catalog, { stage: false }).rendered.agentsMd;
  const preview = { catalog, doctor: () => assert.fail('preview ran doctor'), runStep: () => assert.fail('preview ran installation') };
  const apply = { catalog, doctor: healthy, runStep: () => assert.fail('a Markdown-only change must not install') };
  const old = 'Prior instructions to restore.';
  for (const previous of [old, undefined]) {
    if (previous !== undefined) writeFileSync(path, previous + '\n');
    else rmSync(path);
    const offline = selectReport(await updateMachine(machinePath, 'agents-offline', false, { ...preview, offline: true }));
    const planned = offline.files.find(file => file.path === path);
    assert.equal(planned.kind, 'configuration');
    assert.equal(planned.planned, true);
    assert.equal(planned.changed, undefined);
    assert.equal(planned.diff, undefined);
    assert.ok(formatUpdate(offline).includes(path));

    const live = selectReport(await updateMachine(machinePath, 'agents-preview', false, preview));
    const change = live.files.find(file => file.path === path);
    assert.equal(change.kind, 'configuration');
    assert.equal(change.changed, true);
    assert.ok(change.diff.includes('+' + instruction));
    if (previous !== undefined) assert.ok(change.diff.includes('-' + previous));
    assert.ok(formatUpdate(live).includes('+' + instruction));
    assert.equal(existsSync(path) ? read(path) : undefined, previous === undefined ? undefined : previous + '\n');

    const applied = await updateMachine(machinePath, 'agents-apply', true, apply);
    assert.equal(read(path), expected);
    assert.ok(JSON.parse(read(join(applied.backup, 'files.json'))).includes(path));
    const aligned = await updateMachine(machinePath, 'agents-aligned', true, apply);
    assert.equal(aligned.noOp, true);
    assert.equal(aligned.files.find(file => file.path === path).changed, false);
    await rollbackMachine(machinePath, applied.backup, { runStep: () => {}, generatedDir: join(directory, 'generated') });
    assert.equal(existsSync(path) ? read(path) : undefined, previous === undefined ? undefined : previous + '\n');
  }
});

test('unknown local modules fail live and offline previews without creating output', async t => {
  const { directory, machine, machinePath } = fixture(t);
  machine.localPlugins = [{ id: 'missing', module: 'missing.mjs', modulePath: join(directory, 'missing.mjs'), config: {} }];
  writeJson(machinePath, machine);
  for (const offline of [true, false]) await assert.rejects(updateMachine(machinePath, 'unknown-module', false, { catalog, offline }), /Unknown or missing local plugin module/);
  assert.ok(!existsSync(join(directory, 'generated')));
});

test('an exact CLI dependency fills a missing peer without replacing unrelated workspace extensions', t => {
  const { machine } = fixture(t);
  const runtimeVersion = '1.0.0-rc.3';
  const selector = '@deepseek-ai/dsh@' + runtimeVersion;
  const peer = { ...catalog.packages[0], resetSelectors: true, cliDependencyFor: runtimeVersion };
  const selected = { runtimeVersion, packages: [peer] };
  const live = readYaml(machine.deployment.globalWorkspacePath);
  live.packageExtensions = { [selector]: { dependencies: { keep: '1.0.0' }, peerDependencies: { unrelated: '*' } } };
  writeJson(machine.deployment.globalWorkspacePath, live);
  const plan = input => deploymentTargets(machine, 'unused', input).globalWorkspace;
  assert.deepEqual(plan({ ...selected, runtimeVersion: '1.0.0' }).packageExtensions, live.packageExtensions);
  const candidate = withCandidates(selected, new Map([[peer.package, join(machine.deployment.home, 'candidate.tgz')]]));
  const target = plan(candidate);
  assert.deepEqual(target.packageExtensions[selector], { ...live.packageExtensions[selector],
    dependencies: { keep: '1.0.0', [peer.package]: runtimeVersion } });
  assert.equal(target.overrides[peer.package], candidate.packages[0].source);
  assert.deepEqual(plan(selected).packageExtensions, target.packageExtensions);
  assert.deepEqual(readYaml(machine.deployment.globalWorkspacePath), live);
});

test('managed runtime build policy converges without deleting unrelated approvals', () => {
  const installation = { globalWorkspace: { allowBuilds: { unrelated: false, koffi: false } } };
  const selected = { ...catalog, allowBuilds: { koffi: true, '@deepseek-ai/dsh-subprocess-local': true } };
  const targets = resolveDependencyTargets('unused', installation, selected);
  assert.deepEqual(targets.globalWorkspace.allowBuilds, { unrelated: false, koffi: true, '@deepseek-ai/dsh-subprocess-local': true });
  assert.equal(installation.globalWorkspace.allowBuilds.koffi, false);
});

test('explicit catalog runtime upgrades an otherwise aligned installation without touching preview targets', async t => {
  const { machine, machinePath } = fixture(t);
  const selected = { ...catalog, runtimeVersion: '0.2.1-rc.1' };
  await updateMachine(machinePath, 'runtime-baseline', true, { catalog, doctor: healthy, runStep: () => {} });
  const before = read(machine.deployment.globalWorkspacePath);
  const preview = await updateMachine(machinePath, 'runtime-preview', false, { catalog: selected });
  assert.deepEqual(preview.runtime, { targetVersion: '0.2.1-rc.1', installedVersion: '0.1.7-rc.2', changed: true });
  assert.equal(read(machine.deployment.globalWorkspacePath), before);
  assert.match(formatUpdate(selectReport(preview)), /CLI runtime: 0.1.7-rc.2 → 0.2.1-rc.1/);
  const calls = [];
  await updateMachine(machinePath, 'runtime-upgrade', true, { catalog: selected, doctor: healthy,
    runStep: argv => calls.push(argv) });
  assert.equal(calls[0].at(-1), '@deepseek-ai/dsh@0.2.1-rc.1');
  assert.ok(calls[0].includes('--config.auto-install-peers=true'));
  assert.ok(calls[1].includes('--config.auto-install-peers=false'));
  writeJson(machine.deployment.hostManifest, { name: '@deepseek-ai/dsh', version: '0.2.1-rc.1' });
  assert.equal((await updateMachine(machinePath, 'runtime-aligned', true, { catalog: selected,
    doctor: healthy, runStep: () => assert.fail('aligned runtime reinstalled') })).noOp, true);
});

test('apply installs the global DSH project only when a global target or global package needs it', async t => {
  const { machine, machinePath, home } = fixture(t);
  await updateMachine(machinePath, 'scope-baseline', true, { catalog, doctor: healthy, runStep: () => {} });
  const profileDirectory = join(home, 'profiles/web');
  const installs = async (label, options) => {
    const calls = [];
    await updateMachine(machinePath, label, true, { doctor: healthy, ...options, runStep: (argv, cwd) => calls.push(argv.includes('--global') ? 'global' : cwd) });
    return calls;
  };
  const pluginUpgrade = { ...catalog, packages: catalog.packages.map(row => row.package === 'managed-plugin'
    ? { ...row, version: '3.0.0', url: url.replaceAll('2.0.0', '3.0.0') } : row) };
  assert.deepEqual(await installs('scope-profile-manifest', { catalog: pluginUpgrade }), [profileDirectory]);
  const issue = (name, inspected = 0) => ({ catalog: pluginUpgrade, doctor: async () => inspected++ === 0
    ? { blocked: 1, issues: [{ profile: 'web', name, status: 'installed-version-mismatch' }] } : healthy() });
  assert.deepEqual(await installs('scope-profile-issue', issue('managed-plugin')), [profileDirectory]);
  assert.deepEqual(await installs('scope-global-issue', issue('managed-runtime')), ['global', profileDirectory]);
  const runtimeUpgrade = { ...pluginUpgrade, runtimeVersion: '0.2.1-rc.1' };
  assert.deepEqual(await installs('scope-runtime', { catalog: runtimeUpgrade }), ['global', profileDirectory]);
  writeJson(machine.deployment.hostManifest, { name: '@deepseek-ai/dsh', version: '0.2.1-rc.1' });
  const overrideUpgrade = { ...runtimeUpgrade, packages: runtimeUpgrade.packages.map(row => row.package === 'managed-runtime' ? { ...row, version: '3.0.0' } : row) };
  assert.deepEqual(await installs('scope-global-manifest', { catalog: overrideUpgrade }), ['global', profileDirectory]);
});

test('a failed global install leaves the global change visible to a retry without rollback', async t => {
  const { machinePath, home } = fixture(t);
  await updateMachine(machinePath, 'retry-baseline', true, { catalog, doctor: healthy, runStep: () => {} });
  const upgrade = { ...catalog, packages: catalog.packages.map(row => row.package === 'managed-runtime' ? { ...row, version: '3.0.0' }
    : row.package === 'managed-plugin' ? { ...row, version: '3.0.0', url: url.replaceAll('2.0.0', '3.0.0') } : row) };
  await assert.rejects(updateMachine(machinePath, 'retry-failed', true, { catalog: upgrade, doctor: healthy,
    runStep: argv => { if (argv.includes('--global')) throw new Error('fetch failed'); } }), /backup retained/);
  const calls = [];
  await updateMachine(machinePath, 'retry-again', true, { catalog: upgrade, doctor: healthy,
    runStep: (argv, cwd) => calls.push(argv.includes('--global') ? 'global' : cwd) });
  assert.deepEqual(calls, ['global', join(home, 'profiles/web')]);
});

const verifiedCatalog = { ...catalog, verifiedCompatibility: { 'managed-plugin@2.0.0': ['0.1.7-rc.2'] } };
const denied = { runtimeVersion: '0.1.7-rc.2', blocked: 1, issues: [
  { profile: 'web', name: 'managed-plugin', version: '2.0.0', status: 'compatibility-blocked' },
] };

test('apply grants a recorded installed exact pair, rechecks doctor and then converges without more writes', async t => {
  const { machinePath, directory, home } = fixture(t);
  let accepted = false, installs = 0, grants = 0, inspections = 0;
  const dependencies = { catalog: verifiedCatalog, runStep: () => installs++,
    doctor: async () => { inspections++; return accepted ? healthy() : denied; },
    grantExemption: async (profile, identity, runtime, enabled, acceptRisk) => {
      assert.equal(profile, join(home, 'profiles/web'));
      assert.equal(identity, 'managed-plugin@2.0.0');
      assert.equal(runtime, '0.1.7-rc.2');
      assert.equal(enabled, true); assert.equal(acceptRisk, true);
      grants++; accepted = true;
    },
  };
  const label = basename(directory) + '-verified';
  await updateMachine(machinePath, label, false, dependencies);
  assert.equal(inspections + installs + grants, 0, 'preview stays read-only');
  const first = await updateMachine(machinePath, label, true, dependencies);
  assert.equal(first.apply, true); assert.equal(first.granted.length, 1);
  assert.equal(inspections, 3); assert.equal(installs, 2); assert.equal(grants, 1);
  const mtime = statSync(join(home, 'cordis.patch.yml')).mtimeMs;
  const second = await updateMachine(machinePath, label, true, dependencies);
  assert.equal(second.noOp, true); assert.equal(installs, 2); assert.equal(grants, 1);
  assert.equal(statSync(join(home, 'cordis.patch.yml')).mtimeMs, mtime);
});

test('unknown installed version, runtime or source finding cannot acquire a recorded exemption', async t => {
  const { machine, machinePath } = fixture(t);
  const targets = deploymentTargets(machine, 'unused', verifiedCatalog);
  assert.equal(verifiedPairs(targets, denied, verifiedCatalog).length, 1);
  const grant = () => assert.fail('unverified pair was granted');
  await assert.rejects(updateMachine(machinePath, 'test-unknown-pair', true, {
    catalog, doctor: async () => denied, runStep: () => {}, grantExemption: grant,
  }), /doctor blocked/);
  const newer = { ...denied, issues: [{ ...denied.issues[0], version: '2.0.1' }] };
  assert.deepEqual(await grantVerifiedCompatibility(machine, targets, newer, verifiedCatalog, grant), []);
  assert.deepEqual(await grantVerifiedCompatibility(machine, targets, { ...denied, runtimeVersion: '0.1.7-rc.3' }, verifiedCatalog, grant), []);
  assert.deepEqual(await grantVerifiedCompatibility(machine, targets, { ...denied, issues: [...denied.issues, { status: 'declared-source-mismatch' }] }, verifiedCatalog, grant), []);
});

test('installer output is already visible in the private log before the command exits unsuccessfully', t => {
  const directory = temporaryDirectory(t);
  const log = join(directory, 'profile-install.log');
  const program = 'console.log("installation-progress"); const fs=require("node:fs"); if (!fs.readFileSync(process.argv[1],"utf8").includes("installation-progress")) process.exit(99); console.error("installation-failed"); process.exit(7);';
  assert.throws(() => runStep([process.execPath, '-e', program, log], directory, process.env, { logDir: directory }), /profile-install, 7/);
  assert.match(read(log), /installation-progress/);
  assert.match(read(log), /installation-failed/);
});

test('shared selections replace duplicate versions, preserve selectors and do not activate absent exclusive plugins', () => {
  const target = resolveDependencyTargets('unused', {
    globalWorkspace: { overrides: { 'managed-runtime@1.0.0': 'file:/private/old.tgz', other: '^3.0.0' } },
    webPackage: { dependencies: { 'managed-plugin': 'file:/private/old.tgz', 'unmanaged-plugin': '0.6.19' } },
  }, catalog);
  assert.equal(target.globalWorkspace.overrides['managed-runtime@1.0.0'], '2.0.0');
  assert.equal(target.globalWorkspace.overrides.other, '^3.0.0');
  assert.equal(target.profiles.web.dependencies['managed-plugin'], url);
  assert.ok(!('workstation-plugin' in target.profiles.web.dependencies));
  assert.ok(!target.entries.some(row => row.name === 'workstation-plugin'));
  assert.equal(target.entries.find(row => row.name === 'unmanaged-plugin').status, 'unmanaged-registry-pin');
  assert.ok(!JSON.stringify(target.entries).includes('/private/'));
});

test('source planning notices a stale selector even when another selector already matches', () => {
  const target = resolveDependencyTargets('unused', { globalWorkspace: { overrides: {
    'managed-runtime@1': '2.0.0', 'managed-runtime@2': '1.0.0',
  } } }, catalog);
  assert.equal(target.entries.find(row => row.name === 'managed-runtime').changed, true);
  assert.equal(target.globalWorkspace.overrides['managed-runtime@2'], '2.0.0');
});

test('patch-only plugins keep dependencies but remove duplicate bundle activation', () => {
  const selected = { packages: [{ ...catalog.packages[1], patchOnly: true }] };
  const target = resolveDependencyTargets('unused', { webPackage: { dependencies: { 'managed-plugin': 'file:old.tgz' },
    dsh: { profile: { bundles: ['official-base', 'managed-plugin', 'client-only-bundle'] } } } }, selected);
  assert.equal(target.profiles.web.dependencies['managed-plugin'], url);
  assert.deepEqual(target.profiles.web.dsh.profile.bundles, ['official-base', 'client-only-bundle']);
});

test('explicit consuming profiles share managed versions without installing absent plugins', () => {
  const target = resolveDependencyTargets('unused', {
    webPackage: { dependencies: { 'managed-plugin': 'file:old.tgz' } },
    profiles: { headless: { dependencies: { 'managed-plugin': 'file:other.tgz' } },
      research: { dependencies: { other: '1.0.0' } } },
  }, catalog);
  assert.equal(target.profiles.headless.dependencies['managed-plugin'], url);
  assert.ok(!('managed-plugin' in target.profiles.research.dependencies));
  const webOnly = { packages: [{ ...catalog.packages[1], profiles: ['web'] }] };
  const restricted = resolveDependencyTargets('unused', { profiles: { headless: { dependencies: { 'managed-plugin': 'file:other.tgz' } } } }, webOnly);
  assert.equal(restricted.profiles.headless.dependencies['managed-plugin'], 'file:other.tgz');
});

test('missing assets remain visible blockers without a file fallback and patch rendering still succeeds', t => {
  const { machine, machinePath } = fixture(t);
  const missing = { schemaVersion: 2, packages: [{ ...catalog.packages[1], url: undefined, reason: 'not published' }] };
  const target = deploymentTargets(machine, 'unused', missing);
  assert.equal(target.entries.find(row => row.name === 'managed-plugin').status, 'blocked-missing-release');
  assert.ok(!('managed-plugin' in target.profiles.web.dependencies));
  const { rendered } = renderMachine(machinePath, 'test-missing-release', missing);
  assert.ok(rendered.home.includes('!!js'));
});

test('live targets use installed dependency keys and report only unmanaged declaration drift', async t => {
  const { directory, machine, machinePath } = fixture(t);
  const { globalWorkspace, webPackage } = machine.installation;
  globalWorkspace.packages = ['declared-package'];
  webPackage.dsh = { profile: { bundles: ['declared-bundle'] } };
  globalWorkspace.overrides['retired-runtime@1'] = 'file:declared-retired.tgz';
  globalWorkspace.overrides['managed-runtime@obsolete'] = 'file:declared-managed.tgz';
  webPackage.dependencies['declared-plugin'] = 'file:declared-plugin.tgz';
  webPackage.dependencies['managed-plugin'] = 'file:declared-managed.tgz';
  machine.installation.profiles = { headless: { dependencies: { local: 'file:declared-local.tgz' } } };
  const headlessPath = join(directory, 'headless.json');
  machine.deployment.profiles.headless = { packagePath: headlessPath };
  const headless = { dependencies: { local: 'file:installed-local.tgz' } };
  writeJson(headlessPath, headless);
  writeJson(machinePath, machine);
  const [runtime, plugin, optional] = catalog.packages;
  const selected = { packages: [runtime, plugin, optional, { ...optional, package: 'required-plugin', required: true, profiles: ['web'] }],
    retiredGlobalOverrides: ['retired-runtime'] };
  const liveGlobal = readYaml(machine.deployment.globalWorkspacePath);
  const liveWeb = readYaml(machine.deployment.profiles.web.packagePath);
  const targets = deploymentTargets(machine, 'unused', selected);
  assert.deepEqual(targets.globalWorkspace.overrides, { ...liveGlobal.overrides, 'managed-runtime@1.0.0': runtime.version });
  assert.deepEqual(targets.profiles.web.dependencies, { ...liveWeb.dependencies, [plugin.package]: plugin.url, 'required-plugin': optional.version });
  assert.deepEqual(targets.profiles.headless.dependencies, headless.dependencies);
  assert.deepEqual(targets.globalWorkspace.packages, globalWorkspace.packages);
  assert.deepEqual(targets.profiles.web.dsh, webPackage.dsh);
  assert.deepEqual(targets.declarationDrift, [
    { scope: 'global-override', name: 'declared-unrelated', status: 'stale-declaration' },
    { scope: 'global-override', name: 'retired-runtime@1', status: 'stale-declaration' },
    { scope: 'global-override', name: 'live-unrelated', status: 'undeclared-installation' },
    { scope: 'profile', profile: 'web', name: 'declared-plugin', status: 'stale-declaration' },
    { scope: 'profile', profile: 'web', name: 'live-profile-plugin', status: 'undeclared-installation' },
    { scope: 'profile', profile: 'headless', name: 'local', status: 'declaration-value-mismatch' },
  ]);
  assert.ok(!targets.entries.some(row => row.status.startsWith('retired')));
  const noDeclaration = { ...machine };
  delete noDeclaration.installation;
  assert.deepEqual(deploymentTargets(noDeclaration, 'unused', selected).declarationDrift, []);

  const offline = await updateMachine(machinePath, 'offline-declarations', false, { catalog: selected, offline: true });
  assert.equal(offline.declarationDrift, undefined);
  for (const name of ['declared-unrelated', 'declared-plugin']) {
    assert.ok(offline.entries.some(row => row.name === name && row.status.startsWith('unmanaged')));
  }
  assert.ok(!offline.entries.some(row => row.name === 'live-unrelated' || row.name === 'live-profile-plugin'));
});

test('declaration drift alone does not change manifests or invoke the installer', async t => {
  const { machine, machinePath, home } = fixture(t);
  const selected = { packages: [] };
  const globalPath = machine.deployment.globalWorkspacePath;
  const webPath = machine.deployment.profiles.web.packagePath;
  writeJson(globalPath, {});
  writeJson(webPath, { private: true });
  const { rendered, localPlugins } = render(machinePath, 'drift-only', selected, { stage: false });
  for (const { path, contents } of localPlugins) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  }
  writeFileSync(join(home, 'cordis.patch.yml'), rendered.home);
  writeFileSync(join(home, 'profiles/web/cordis.patch.yml'), rendered.web);
  writeFileSync(join(home, 'AGENTS.md'), rendered.agentsMd);

  const report = selectReport(await updateMachine(machinePath, 'drift-only', true, {
    catalog: selected, doctor: healthy, runStep: () => assert.fail('declaration drift triggered the installer'),
  }));
  assert.equal(report.noOp, true);
  assert.equal(report.summary.changed, 0);
  assert.equal(report.files.length, 0);
  assert.ok(report.declarationDrift.some(row => row.status === 'stale-declaration'));
});

function packCandidate(directory, file, name, version) {
  mkdirSync(join(directory, 'package'), { recursive: true });
  writeJson(join(directory, 'package/package.json'), { name, version });
  execFileSync('tar', ['-czf', join(directory, file), '-C', directory, 'package']);
}

test('candidate preview uses live inputs only, isolates unpublished sources and leaves real updates blocked', async t => {
  const { machine, machinePath, directory } = fixture(t);
  const selected = { packages: catalog.packages.slice(0, 2).map(item => ({ ...item, policy: 'release', url: undefined, reason: 'pending' })) };
  const args = ['--machine', machinePath, directory];
  const targets = [machinePath, machine.deployment.globalWorkspacePath, machine.deployment.profiles.web.packagePath,
    join(machine.deployment.home, 'cordis.patch.yml')];
  const before = targets.map(read);
  await assert.rejects(previewCandidates([...args, '--apply'], selected), /Usage/);
  await assert.rejects(previewCandidates([...args, 'other-directory'], selected), /Usage/);
  await assert.rejects(previewCandidates(args, selected), /No candidate/);
  const [global, plugin] = selected.packages;
  packCandidate(directory, 'one.tgz', global.package, global.version);
  const partial = await previewCandidates(args, selected);
  assert.equal(partial.blocked, 1);
  assert.equal(partial.entries.find(row => row.name === plugin.package).status, 'blocked-missing-release');
  packCandidate(directory, 'two.tgz', plugin.package, plugin.version);
  const report = await previewCandidates(args, selected);
  assert.equal(report.blocked, 0);
  assert.equal(report.apply, false);
  assert.equal(report.input, 'live');
  assert.ok(report.entries.some(row => row.name === 'live-unrelated'));
  assert.ok(!report.entries.some(row => row.name === 'declared-unrelated'));
  assert.deepEqual(report.entries.filter(row => row.status === 'local-candidate').map(row => row.name), [global.package, plugin.package]);
  assert.ok(!JSON.stringify(report).includes(directory));
  const copy = withCandidates(selected, readCandidates(directory, selected));
  const plan = deploymentTargets(machine, directory, copy);
  assert.equal(plan.globalWorkspace.overrides['managed-runtime@1.0.0'], 'file:' + join(directory, 'one.tgz'));
  assert.equal(plan.profiles.web.dependencies[plugin.package], 'file:' + join(directory, 'two.tgz'));
  await assert.rejects(updateMachine(machinePath, 'test', true, { catalog: copy, doctor: () => assert.fail('must not inspect') }), /cannot be applied/);
  assert.equal((await updateMachine(machinePath, 'test', false, { catalog: selected })).blocked, 2);
  await assert.rejects(updateMachine(machinePath, 'test', true, { catalog: selected }), /Apply blocked/);
  assert.deepEqual(targets.map(read), before);
});

test('candidate directory rejects wrong, ambiguous or unreadable package identities before discovery', async t => {
  const directory = temporaryDirectory(t);
  const args = ['--machine', join(directory, 'absent.yaml'), directory];
  const item = catalog.packages[1];
  writeFileSync(join(directory, 'bad.tgz'), 'not a package');
  await assert.rejects(previewCandidates(args, catalog), /Cannot read package/);
  packCandidate(directory, 'bad.tgz', 'unmanaged', item.version);
  await assert.rejects(previewCandidates(args, catalog), /Not a managed Release/);
  packCandidate(directory, 'bad.tgz', catalog.packages[0].package, catalog.packages[0].version);
  await assert.rejects(previewCandidates(args, catalog), /Not a managed Release/);
  packCandidate(directory, 'bad.tgz', item.package, item.version + '-other');
  await assert.rejects(previewCandidates(args, catalog), /version differs/);
  for (const name of ['bad.tgz', 'other.tgz']) packCandidate(directory, name, item.package, item.version);
  await assert.rejects(previewCandidates(args, catalog), /Duplicate tarballs/);
});

test('preview and blocked apply cannot call installers or touch target files', async t => {
  const { machine, machinePath } = fixture(t);
  const before = read(machine.deployment.globalWorkspacePath);
  const dependencies = { catalog, offline: true, runStep: () => assert.fail('preview installed'), doctor: () => assert.fail('preview inspected installation') };
  const { apply } = parseCommandArguments(['update', '--machine', 'server']);
  const preview = await updateMachine(machinePath, 'test-preview', apply, dependencies);
  assert.equal(preview.apply, false);
  const missing = { packages: [{ ...catalog.packages[0], policy: 'release', reason: 'missing' }] };
  await assert.rejects(updateMachine(machinePath, 'test-preview', true, { ...dependencies, offline: false, catalog: missing }), /Apply blocked/);
  assert.equal(read(machine.deployment.globalWorkspacePath), before);
});

test('apply backs up manifests and lockfiles; a second aligned apply does no installation or target write', async t => {
  const { machine, machinePath, home, directory } = fixture(t);
  const label = basename(directory) + '-render';
  const lock = join(home, 'profiles/web/pnpm-lock.yaml');
  writeFileSync(lock, 'original-lock\n');
  const calls = [];
  const dependencies = { catalog, doctor: healthy, runStep: (argv, cwd) => calls.push({ argv, cwd }) };
  const first = await updateMachine(machinePath, label, true, dependencies);
  assert.ok(first.backup);
  assert.equal(calls.length, 2);
  const backupPaths = JSON.parse(read(join(first.backup, 'files.json')));
  assert.equal(read(join(first.backup, String(backupPaths.indexOf(lock)))), 'original-lock\n');
  const patch = join(home, 'cordis.patch.yml');
  const mtime = statSync(patch).mtimeMs;
  const backups = readdirSync(join(directory, 'generated')).filter(name => name.startsWith(label + '-backup-')).length;
  const second = await updateMachine(machinePath, label, true, dependencies);
  assert.equal(second.noOp, true);
  assert.ok(!existsSync(join(directory, 'generated', label)), 'aligned apply does not create staging files');
  assert.equal(calls.length, 2);
  assert.equal(statSync(patch).mtimeMs, mtime);
  assert.equal(readdirSync(join(directory, 'generated')).filter(name => name.startsWith(label + '-backup-')).length, backups);
  assert.equal(readYaml(machine.deployment.globalWorkspacePath).overrides['live-unrelated'], '4.0.0');
  assert.equal(readYaml(machine.deployment.profiles.web.packagePath).dependencies['live-profile-plugin'], '4.0.0');
});

test('apply announces a complete backup before changing installation files', async t => {
  const { machine, machinePath } = fixture(t);
  const original = read(machine.deployment.globalWorkspacePath);
  let announced;
  t.mock.method(console, 'error', message => {
    if (!message.startsWith('[apply] backup ready: ')) return;
    announced = message.slice('[apply] backup ready: '.length);
    const runtime = JSON.parse(read(join(announced, 'runtime.json')));
    assert.equal(runtime.installedVersion, '0.1.7-rc.2');
    assert.equal(runtime.deployment.globalWorkspacePath, machine.deployment.globalWorkspacePath);
    assert.ok(JSON.parse(read(join(announced, 'files.json'))).length > 0);
    assert.equal(read(machine.deployment.globalWorkspacePath), original);
  });
  const result = await updateMachine(machinePath, 'backup-ready', true, {
    catalog, doctor: healthy, runStep: () => assert.ok(announced, 'installer ran before backup was announced'),
  });
  assert.equal(result.backup, announced);
});

for (const legacy of [false, true]) {
  test('rollback recovers a missing global DSH without installed-package discovery; legacy=' + legacy, async t => {
    const { machine, machinePath } = fixture(t);
    const original = read(machine.deployment.globalWorkspacePath);
    const applied = await updateMachine(machinePath, 'missing-runtime', true, { catalog, doctor: healthy, runStep: () => {} });
    if (legacy) {
      const runtimePath = join(applied.backup, 'runtime.json');
      writeJson(runtimePath, { installedVersion: JSON.parse(read(runtimePath)).installedVersion });
    }
    rmSync(machine.deployment.hostManifest);
    delete machine.deployment.hostManifest;
    writeJson(machinePath, machine);
    const calls = [];
    await rollbackMachine(machinePath, applied.backup, {
      discovery: { query: () => assert.fail('rollback must not require a currently installed DSH') },
      runStep: (argv, cwd) => {
        assert.equal(read(machine.deployment.globalWorkspacePath), original, 'restore declarations before reinstall');
        calls.push({ argv, cwd });
      },
    });
    assert.ok(calls[0].argv.includes('@deepseek-ai/dsh@0.1.7-rc.2'));
    assert.equal(calls.length, 2);
  });
}

test('rollback restores the apply backup, removes files that apply created and reinstalls the recorded runtime', async t => {
  const { machine, machinePath, home } = fixture(t);
  const lock = join(home, 'profiles/web/pnpm-lock.yaml');
  writeFileSync(lock, 'original-lock\n');
  const before = { workspace: read(machine.deployment.globalWorkspacePath), profile: read(machine.deployment.profiles.web.packagePath), patch: read(join(home, 'cordis.patch.yml')) };
  const selected = { ...catalog, runtimeVersion: '0.2.1-rc.1' };
  const applied = await updateMachine(machinePath, 'rollback-apply', true, { catalog: selected, doctor: healthy, runStep: () => {} });
  writeFileSync(lock, 'new-lock\n');
  const created = join(home, 'profiles/web/compatibility.json');
  writeFileSync(created, '{}\n');
  assert.notEqual(read(machine.deployment.profiles.web.packagePath), before.profile);
  const calls = [];
  const result = await rollbackMachine(machinePath, applied.backup, { generatedDir: join(dirname(machinePath), 'generated'), runStep: (argv, cwd) => calls.push({ argv, cwd }) });
  assert.equal(result.runtimeVersion, '0.1.7-rc.2');
  assert.equal(read(machine.deployment.globalWorkspacePath), before.workspace);
  assert.equal(read(machine.deployment.profiles.web.packagePath), before.profile);
  assert.equal(read(join(home, 'cordis.patch.yml')), before.patch);
  assert.equal(read(lock), 'original-lock\n');
  assert.ok(!existsSync(created));
  assert.ok(calls[0].argv.includes('@deepseek-ai/dsh@0.1.7-rc.2'));
  assert.equal(calls.length, 2);
  assert.throws(() => parseCommandArguments(['rollback', '--machine', 'workstation']), /Usage/);
  assert.equal(parseCommandArguments(['rollback', '--machine', 'workstation', '--backup', '/abs/backup']).backup, '/abs/backup');
});

test('apply with omitted deployment discovers fixture targets and remains idempotent', async t => {
  const { machine, machinePath, home, directory } = fixture(t);
  const paths = machine.deployment;
  delete machine.deployment;
  writeJson(machinePath, machine);
  let calls = 0;
  const dependencies = { catalog, doctor: healthy, runStep: () => calls++, discovery: {
    env: { DSH_HOME: home }, userHome: directory, query: args => {
      if (args[0] === 'root') return join(directory, 'installation');
      if (args[0] === 'bin') return paths.globalBinDir;
      if (args[0] === 'config') return join(directory, 'installation');
      return JSON.stringify([{ dependencies: { '@deepseek-ai/dsh': { path: join(directory, 'installation') } } }]);
    },
  } };
  const label = basename(directory) + '-defaults';
  const preview = await updateMachine(machinePath, label, false, dependencies);
  assert.equal(calls, 0);
  const applied = await updateMachine(machinePath, label, true, dependencies);
  assert.deepEqual(preview.entries, applied.entries);
  const result = await updateMachine(machinePath, label, true, dependencies);
  assert.equal(result.input, 'live');
  assert.equal(result.noOp, true);
  assert.equal(calls, 2);
});

test('matching manifests do not conceal missing actual packages', async t => {
  const { machinePath } = fixture(t);
  let installs = 0;
  await updateMachine(machinePath, 'test-missing-actual', true, { catalog, doctor: healthy, runStep: () => installs++ });
  let inspections = 0;
  const report = await updateMachine(machinePath, 'test-missing-actual', true, {
    catalog, runStep: () => installs++, doctor: async () => ++inspections === 1
      ? { issues: [{ status: 'missing-installed-package', name: 'managed-plugin' }], blocked: 1 }
      : { issues: [], blocked: 0 },
  });
  assert.equal(installs, 4);
  assert.equal(report.noOp, undefined);
  assert.equal(report.restartRequired, true);
  assert.match(formatUpdate(selectReport(report)), /重启/);
});

test('post-install compatibility denial retains backups and untouched patches; authorized retry only applies configuration', async t => {
  const { machinePath, home, machine } = fixture(t);
  const patch = join(home, 'cordis.patch.yml');
  let installs = 0;
  await assert.rejects(updateMachine(machinePath, 'test-retry', true, { catalog,
    runStep: () => installs++, doctor: async () => ({ blocked: 1, issues: [{ status: 'compatibility-blocked', reason: 'official original reason' }] }),
  }), /backup retained/);
  assert.equal(read(patch), '[]\n');
  assert.equal(installs, 2);
  const report = await updateMachine(machinePath, 'test-retry', true, { catalog, runStep: () => assert.fail('retry reinstalled healthy packages'), doctor: healthy });
  assert.equal(report.apply, true);
  assert.ok(read(patch).includes('preset-standard-ptc'));
  assert.equal(readYaml(machine.deployment.profiles.web.packagePath).dependencies['live-profile-plugin'], '4.0.0');
});

test('isolated entry copies local tarballs and passes exact argv to an existing smoke without mutating formal input', t => {
  const directory = temporaryDirectory(t);
  const machine = readYaml(join(root, 'examples/server-machine.yaml'));
  machine.installation = { webPackage: { private: true, dependencies: { 'dsh-session-tools': 'file:old.tgz' } } };
  machine.deployment = { smoke: { ownsInstallation: true, cwd: directory, argv: [process.execPath, 'existing-smoke.mjs', '{tarball:dsh-session-tools}'] } };
  const machinePath = join(directory, 'machine.yaml');
  writeJson(machinePath, machine);
  const tarball = join(directory, 'plugin.tgz');
  writeFileSync(tarball, 'tarball-canary');
  const before = read(machinePath);
  const result = isolatedTest(machinePath, 'test-smoke-entry', [`dsh-session-tools=${tarball}`], (argv, cwd, env) => {
    assert.equal(argv[1], 'existing-smoke.mjs');
    assert.notEqual(argv[2], tarball);
    assert.equal(read(argv[2]), 'tarball-canary');
    assert.equal(cwd, directory);
    assert.ok(env.DSH_HOME.startsWith(env.DSH_CONFIG_TEST_ROOT));
    assert.equal(read(join(env.DSH_HOME, 'cordis.patch.yml')), '[]\n');
    assert.ok(readYaml(join(env.DSH_HOME, 'profiles/web/package.json')).dependencies['dsh-session-tools'].startsWith('file:'));
  }, { generatedDir: join(directory, 'generated') });
  assert.equal(result.cleaned, true);
  machine.deployment.smoke.resultFile = 'result.json';
  writeJson(machinePath, machine);
  const structured = isolatedTest(machinePath, 'test-structured-result', [`dsh-session-tools=${tarball}`], (_argv, _cwd, env) => {
    writeJson(join(env.DSH_CONFIG_TEST_ROOT, 'result.json'), { presets: ['standard-ptc', 'standard-ptc-team'] });
  }, { generatedDir: join(directory, 'generated') });
  assert.deepEqual(structured.smokeResult.presets, ['standard-ptc', 'standard-ptc-team']);
  assert.throws(() => isolatedTest(machinePath, 'test-structured-error', [`dsh-session-tools=${tarball}`], (_argv, _cwd, env) => {
    writeJson(join(env.DSH_CONFIG_TEST_ROOT, 'result.json'), { error: 'Team tools leaked into ordinary preset' });
    throw new Error('smoke process exited 1');
  }, { generatedDir: join(directory, 'generated') }), /smoke: Team tools leaked.*cleaned/);
  delete machine.deployment.smoke.resultFile;
  writeJson(machinePath, machine);
  assert.deepEqual(readdirSync(join(directory, 'generated')), []);
  assert.throws(() => isolatedTest(machinePath, 'test-smoke-failure', [`dsh-session-tools=${tarball}`], () => { throw new Error('controlled smoke failure'); }, { generatedDir: join(directory, 'generated') }), /controlled smoke failure/);
  assert.deepEqual(readdirSync(join(directory, 'generated')), []);
  machine.deployment.smoke.argv = [process.execPath, '-e', 'console.log("controlled smoke")'];
  writeJson(machinePath, machine);
  assert.equal(isolatedTest(machinePath, 'test-smoke-log', [], undefined, { generatedDir: join(directory, 'generated') }).cleaned, true);
  assert.deepEqual(readdirSync(join(directory, 'generated')), []);
  machine.deployment.smoke.argv = [process.execPath, '-e', 'process.exit(7)'];
  writeJson(machinePath, machine);
  assert.throws(() => isolatedTest(machinePath, 'test-smoke-log-failure', [], undefined, { generatedDir: join(directory, 'generated') }), /profile-install, 7.*cleaned/);
  assert.deepEqual(readdirSync(join(directory, 'generated')), []);
  writeFileSync(machinePath, before);
  assert.equal(result.smokeOwnsInstallation, true);
  assert.equal(result.renderedConfigurationVerified, false);
  assert.equal(read(machinePath), before);
});

test('offline update uses declared home but ignores other deployment paths and never invokes local discovery', async t => {
  const { machine, machinePath } = fixture(t);
  machine.deployment = { home: machine.deployment.home, globalWorkspacePath: '$UNDEFINED_OFFLINE_VAR' };
  writeJson(machinePath, machine);
  const result = await updateMachine(machinePath, 'test-offline-preview', false, {
    catalog, offline: true, discovery: { query: () => assert.fail('offline queried pnpm') },
  });
  assert.equal(result.input, 'offline');
  assert.ok(!result.entries.some(row => row.name === 'live-unrelated'));
  assert.ok(result.entries.some(row => row.name === 'declared-unrelated'));
  await assert.rejects(updateMachine(machinePath, 'test-offline-preview', true, { catalog, offline: true }), /cannot be combined/);
});

test('default live preview reads targets but never invokes doctor or installation', async t => {
  const { machinePath } = fixture(t);
  const result = await updateMachine(machinePath, 'test-live-preview', false, {
    catalog, doctor: () => assert.fail('live preview inspected'), runStep: () => assert.fail('live preview installed'),
  });
  assert.equal(result.input, 'live');
  assert.ok(result.entries.some(row => row.name === 'live-unrelated'));
});

test('live preview reports a missing local target with field context', async t => {
  const { machine, machinePath } = fixture(t);
  machine.deployment.globalWorkspacePath = '/missing/deployment-target/pnpm-workspace.yaml';
  writeJson(machinePath, machine);
  await assert.rejects(updateMachine(machinePath, 'test-missing-target', false, { catalog }), /Missing local deployment.globalWorkspacePath target/);
});

test('CLI separates JSON format from verbosity and hides unchanged items and private config values', async t => {
  const { machine, machinePath, home } = fixture(t);
  const aligned = deploymentTargets(machine, 'unused');
  const pendingAssets = aligned.entries.filter(row => row.status === 'blocked-missing-release').length;
  writeJson(machine.deployment.globalWorkspacePath, aligned.globalWorkspace);
  writeJson(machine.deployment.profiles.web.packagePath, aligned.profiles.web);
  const rendered = render(machinePath, 'output-test', undefined, { stage: false }).rendered;
  writeFileSync(join(home, 'cordis.patch.yml'), rendered.home);
  writeFileSync(join(home, 'profiles/web/cordis.patch.yml'), rendered.web);
  const source = readYaml(machine.deployment.globalWorkspacePath);
  machine.installation.globalWorkspace.overrides['live-unrelated'] = 'file:/fixture/declared-secret';
  source.overrides['live-unrelated'] = 'file:/fixture/installed-secret';
  const changedName = '@smithy/core';
  source.overrides[changedName] = '0.0.1';
  writeJson(machine.deployment.globalWorkspacePath, source);
  machine.homePrivate = '- insert:\n  - id: private-row\n    module: example\n    config:\n      token: secret-marker\n';
  writeJson(machinePath, machine);
  const cli = flags => {
    const result = spawnSync(process.execPath, [join(root, 'scripts/dsh-config.mjs'), 'update', machinePath, ...flags], { encoding: 'utf8' });
    assert.equal(result.status, pendingAssets ? 2 : 0, 'unpublished assets block update without hiding the preview');
    assert.equal(result.stderr, '');
    return result.stdout;
  };
  const compact = JSON.parse(cli(['--json']));
  const full = JSON.parse(cli(['--verbose', '--json']));
  assert.equal(compact.summary.changed, 1);
  assert.equal(compact.summary.blocked, pendingAssets);
  assert.equal(compact.entries.length, compact.summary.blocked + 1);
  assert.equal(compact.entries.find(row => row.name === changedName).currentSources[0].source, '0.0.1');
  assert.ok(full.entries.length > compact.entries.length);
  assert.deepEqual(compact.summary, full.summary);
  assert.deepEqual(compact.declarationDrift, full.declarationDrift);
  assert.deepEqual(new Set(compact.declarationDrift.map(row => row.status)),
    new Set(['stale-declaration', 'declaration-value-mismatch', 'undeclared-installation']));
  const text = cli([]), verbose = cli(['--verbose']);
  assert.ok(text.includes(changedName));
  assert.ok(!text.includes('node-addon-native-custom-loader'));
  assert.ok(verbose.includes('node-addon-native-custom-loader'));
  assert.ok(compact.files.some(file => file.added?.includes('private-row')));
  assert.doesNotMatch(text, /declared-unrelated|live-unrelated|live-profile-plugin/);
  assert.match(verbose, /\[global\] declared-unrelated: .*实际未安装，可删除/);
  assert.match(verbose, /\[global\] live-unrelated: 声明与实际取值不同/);
  assert.match(verbose, /\[web\] live-profile-plugin: 实际已安装/);
  for (const output of [text, verbose, JSON.stringify(compact), JSON.stringify(full)]) {
    assert.doesNotMatch(output, /secret-marker|declared-secret|installed-secret/);
  }
  assert.equal(readYaml(machine.deployment.globalWorkspacePath).overrides[changedName], '0.0.1', 'preview did not apply changes');
});

test('assertion diagnostics keep the explicit reason without leaking values', () => {
  const secret = 'private-value';
  assert.throws(() => assert.deepEqual({ key: secret }, {}, 'bad setting'), error => {
    assert.equal(validationMessage(error), 'bad setting');
    return true;
  });
  assert.throws(() => assert.equal(secret, 'expected'), error => {
    assert.ok(!validationMessage(error).includes(secret));
    return true;
  });
});

test('doctor summary retains actionable failures while verbose adds successful package observations', () => {
  const report = { checked: 2, runtimeVersion: '1.0.0', blocked: 1, next: 'repair installation', checks: [
    { profile: 'web', name: 'healthy-plugin', installedVersion: '1.0.0', targetVersion: '1.0.0', entry: '/fixture/healthy.js' },
  ], issues: [{ profile: 'web', name: 'broken-plugin', status: 'invalid-built-entry', entry: '/fixture/missing.js', reason: 'resolved-file-not-found' }] };
  const success = formatDoctor({ checked: 2, runtimeVersion: report.runtimeVersion, blocked: 0, issues: [] });
  assert.equal(success.split('\n').length, 1);
  assert.ok(success.includes(report.runtimeVersion));
  const summary = selectReport(report), full = selectReport(report, true);
  assert.ok(formatDoctor(summary).includes(report.next));
  assert.deepEqual(summary.issues, full.issues);
  assert.equal(summary.checks, undefined);
  assert.ok(formatDoctor(summary).includes('/fixture/missing.js'));
  assert.ok(!formatDoctor(summary).includes('healthy-plugin'));
  assert.ok(formatDoctor(full, true).includes('healthy-plugin'));
  const update = selectReport({ input: 'live', apply: false, entries: [{ name: 'unchanged', status: 'registry-pin', changed: false }] });
  assert.equal(update.summary.unchanged, 1);
  assert.ok(!formatUpdate(update).includes('unchanged'));
});

test('doctor reports instructions drift without showing private content or blocking installation', t => {
  const home = temporaryDirectory(t);
  const privateText = 'A private fixture note.';
  const file = planAgentsMd(home, privateText);
  const report = () => ({ checked: 0, blocked: 0, issues: [], next: '', files: [summarizeAgentsMd(file)] });
  writeFileSync(file.path, 'Old fixture instructions.');
  const changed = selectReport(report());
  assert.equal(changed.blocked, 0);
  assert.equal(changed.files[0].changed, true);
  assert.ok(formatDoctor(changed).includes(file.path));
  assert.ok(!JSON.stringify(changed).includes(privateText));
  assert.ok(!formatDoctor(changed).includes(privateText));

  writeFileSync(file.path, privateText);
  const aligned = report();
  assert.equal(aligned.files[0].changed, false);
  assert.ok(!formatDoctor(selectReport(aligned)).includes(file.path));
  assert.ok(formatDoctor(selectReport(aligned, true), true).includes(file.path));
});

test('CLI rejects plan without a compatibility alias', () => {
  assert.throws(() => parseCommandArguments(['plan', '--machine', 'server']), /Unknown command: plan/);
});

test('CLI reports specific option, command, and machine argument errors', () => {
  assert.throws(() => parseCommandArguments(['check', '--machine', 'server', '--json']), /Unsupported option --json for check[\s\S]*Usage:/);
  assert.throws(() => parseCommandArguments(['render']), /Missing machine name or path[\s\S]*Usage:/);
  assert.throws(() => parseCommandArguments(['render', '--machine']), /Missing machine name after --machine[\s\S]*Usage:/);
});

test('CLI accepts apply only for update and local tarballs only for test', () => {
  assert.deepEqual(parseCommandArguments(['update', '--machine', 'server', '--apply']), { command: 'update', machineArgument: 'server', apply: true });
  assert.deepEqual(parseCommandArguments(['test', '--machine', 'server', '--tarball', 'plugin=/example/plugin.tgz']), { command: 'test', machineArgument: 'server', tarballs: ['plugin=/example/plugin.tgz'] });
  assert.deepEqual(parseCommandArguments(['update', '--machine', 'server', '--offline']), { command: 'update', machineArgument: 'server', offline: true });
  assert.throws(() => parseCommandArguments(['render', '--machine', 'server', '--offline']), /Unsupported option --offline for render/);
  assert.throws(() => parseCommandArguments(['update', '--machine', 'server', '--offline', '--apply']), /cannot be combined[\s\S]*Usage:/);
  assert.throws(() => parseCommandArguments(['update', '--machine', 'server', '--live']), /Unsupported option --live for update/);
  assert.throws(() => parseCommandArguments(['doctor', '--machine', 'server', '--apply']), /Unsupported option --apply for doctor/);
  assert.throws(() => parseCommandArguments(['update', '--machine', 'server', '--tarball', 'plugin=/example/plugin.tgz']), /Unsupported option --tarball for update/);
});

test('formatUpdate and formatDoctor shorten GitHub Release URLs by default while keeping verbose and JSON full', () => {
  const oldRelease = 'https://github.com/example-org/mono-repo/releases/download/v1.0.0/pkg-a-1.0.0.tgz';
  const otherRelease = 'https://github.com/example-org/mono-repo/releases/download/v0.9.0/pkg-d-0.9.0.tgz';
  const newReleaseA = 'https://github.com/example-org/mono-repo/releases/download/v1.1.0/pkg-a-1.1.0.tgz';
  const newReleaseB = 'https://github.com/example-org/mono-repo/releases/download/v1.1.0/pkg-b-1.1.0.tgz';
  const customUrl = 'https://registry.example.invalid/pkg-c-2.0.0.tgz';
  const queryUrl = 'https://github.com/acme/r?next=/releases/download/tag/a.tgz';
  const report = {
    input: 'live',
    apply: false,
    summary: { changed: 4, unchanged: 0, unmanaged: 0, blocked: 0 },
    entries: [
      {
        scope: 'global-override',
        name: 'pkg-a',
        version: '1.1.0',
        status: 'verified-release',
        changed: true,
        target: newReleaseA,
        currentSources: [
          { selector: 'pkg-a@1.0.0', source: oldRelease },
          { selector: 'pkg-a@^1.0.0', source: oldRelease },
        ],
      },
      {
        scope: 'global-override',
        name: 'pkg-b',
        version: '1.1.0',
        status: 'verified-release',
        changed: true,
        target: newReleaseB,
        currentSources: [{ selector: 'pkg-b', source: '(local source)' }],
      },
      {
        scope: 'profile',
        profile: 'web',
        name: 'pkg-c',
        version: '2.0.0',
        status: 'registry-pin',
        changed: true,
        target: customUrl,
        currentSources: [{ selector: 'pkg-c', source: queryUrl }],
      },
      {
        scope: 'global-override',
        name: 'pkg-d',
        version: '1.1.0',
        status: 'verified-release',
        changed: true,
        target: newReleaseB,
        currentSources: [
          { selector: 'pkg-d@1.0.0', source: oldRelease },
          { selector: 'pkg-d@0.9.0', source: otherRelease },
        ],
      },
    ],
  };

  const compact = formatUpdate(report);
  assert.ok(compact.includes('[pkg-a@1.0.0, pkg-a@^1.0.0] example-org/mono-repo@v1.0.0/pkg-a-1.0.0.tgz → example-org/mono-repo@v1.1.0/pkg-a-1.1.0.tgz'));
  assert.ok(compact.includes('example-org/mono-repo@v1.1.0/pkg-b-1.1.0.tgz'));
  assert.ok(compact.includes(`pkg-d@1.0.0: example-org/mono-repo@v1.0.0/pkg-a-1.0.0.tgz`));
  assert.ok(compact.includes(`pkg-d@0.9.0: example-org/mono-repo@v0.9.0/pkg-d-0.9.0.tgz`));
  assert.ok(compact.includes(`${queryUrl} → ${customUrl}`));
  assert.ok(!compact.includes('https://github.com/example-org/'));
  assert.ok(compact.includes('(local source)'));

  const verbose = formatUpdate(report, true);
  assert.ok(verbose.includes(oldRelease));
  assert.ok(verbose.includes(otherRelease));
  assert.ok(verbose.includes(newReleaseA));
  assert.ok(verbose.includes(newReleaseB));

  const jsonSelected = selectReport(report);
  assert.equal(jsonSelected.entries[0].target, newReleaseA);
  assert.equal(jsonSelected.entries[0].currentSources[0].source, oldRelease);

  const doctorReport = {
    checked: 1,
    runtimeVersion: '1.0.0',
    blocked: 1,
    next: 'repair',
    issues: [{
      profile: 'web',
      name: 'pkg-a',
      status: 'declared-source-mismatch',
      actual: `pkg-a@1.0.0=${oldRelease}, pkg-a=${otherRelease}`,
      expected: newReleaseA,
    }],
  };
  const compactDoctor = formatDoctor(doctorReport);
  assert.ok(compactDoctor.includes('pkg-a@1.0.0=example-org/mono-repo@v1.0.0/pkg-a-1.0.0.tgz, pkg-a=example-org/mono-repo@v0.9.0/pkg-d-0.9.0.tgz'));
  assert.ok(compactDoctor.includes('example-org/mono-repo@v1.1.0/pkg-a-1.1.0.tgz'));
  assert.ok(!compactDoctor.includes('https://github.com/'));

  const verboseDoctor = formatDoctor(doctorReport, true);
  assert.ok(verboseDoctor.includes(`pkg-a@1.0.0=${oldRelease}, pkg-a=${otherRelease}`));
  assert.ok(verboseDoctor.includes(newReleaseA));
});

test('updateMachine forwards verbose to post-install doctor failure output', async t => {
  const { machinePath } = fixture(t);
  const actualUrl = 'https://github.com/example-org/mono-repo/releases/download/v1.0.0/pkg-1.0.0.tgz';
  const expectedUrl = 'https://github.com/example-org/mono-repo/releases/download/v1.1.0/pkg-1.1.0.tgz';
  const blockedDoctor = async () => ({
    checked: 1,
    runtimeVersion: '1.0.0',
    blocked: 1,
    issues: [{ profile: 'web', name: 'pkg', status: 'declared-source-mismatch', actual: `pkg=${actualUrl}`, expected: expectedUrl }],
  });

  await assert.rejects(
    updateMachine(machinePath, 'test-doctor-compact', true, { catalog, runStep: () => {}, doctor: blockedDoctor }),
    error => {
      assert.ok(error.message.includes('pkg=example-org/mono-repo@v1.0.0/pkg-1.0.0.tgz'));
      assert.ok(error.message.includes('example-org/mono-repo@v1.1.0/pkg-1.1.0.tgz'));
      assert.ok(!error.message.includes('https://github.com/'));
      return true;
    },
  );

  await assert.rejects(
    updateMachine(machinePath, 'test-doctor-verbose', true, { catalog, verbose: true, runStep: () => {}, doctor: blockedDoctor }),
    error => {
      assert.ok(error.message.includes(`pkg=${actualUrl}`));
      assert.ok(error.message.includes(expectedUrl));
      return true;
    },
  );
});
test('apply keeps hand-edited rows, removes retired ids and stays idempotent', async t => {
  const { directory, home, machine, machinePath } = fixture(t);
  const options = { catalog, doctor: healthy, runStep: () => {} };
  await updateMachine(machinePath, 'preserve-baseline', true, options);
  const webPatch = join(home, 'profiles/web/cordis.patch.yml');
  writeFileSync(webPatch, read(webPatch).replace(/\s+$/, '') + '\n- id: picked-in-ui\n  config:\n    value: 1\n- id: stale-row\n  disabled: true\n');
  machine.rowOps = { web: { retire: ['stale-row'] } };
  writeJson(machinePath, machine);
  const preview = await updateMachine(machinePath, 'preserve-preview', false, options);
  const file = preview.files.find(row => row.path === webPatch);
  assert.deepEqual(file.preserved, ['picked-in-ui']);
  assert.deepEqual(file.retired, ['stale-row']);
  assert.match(formatUpdate(selectReport(preview)), /保留行/);
  const applied = await updateMachine(machinePath, 'preserve-apply', true, options);
  assert.ok(!applied.noOp);
  const text = read(webPatch);
  assert.match(text, /id: picked-in-ui/);
  assert.doesNotMatch(text, /id: stale-row/);
  const stable = await updateMachine(machinePath, 'preserve-stable', true, options);
  assert.equal(stable.noOp, true);
  assert.equal(read(webPatch), text);
});
