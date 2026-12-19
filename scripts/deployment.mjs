import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, openSync, closeSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, isAbsolute, delimiter } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { summarizeFiles, summarizeAgentsMd, formatDoctor, validationMessage } from './report.mjs';
import { root, readYaml, dependencyFeatures, readDependencyCatalog, bundledPackages, hotUpdateProfiles, resolveDependencyTargets, renderMachine, assertBundleMigration, validatePatch, resolvesFromProfile, preserveLiveRows, homeRetiredRows, webRetiredRows, planAgentsMd } from './lib.mjs';
import { resolveManagedHome } from './local-plugins.mjs';
import { withCandidates } from './candidate-assets.mjs';
import { planHotUpdate, applyHotBundles } from './hot-update.mjs';

import { normalizeDeployment } from './deployment-paths.mjs';
export { normalizeDeployment } from './deployment-paths.mjs';

const json = path => JSON.parse(readFileSync(path, 'utf8'));

export function resolveInstalledHost(deployment) {
  const directory = dirname(deployment.globalWorkspacePath);
  // Flat installation projects have a stable explicit anchor; global projects use the current pnpm selection.
  if (existsSync(join(directory, 'package.json'))) return realpathSync(deployment.hostManifest);
  const globalDir = deployment.globalDir ?? dirname(directory);
  const argv = [`--config.global-dir=${globalDir}`, '--ignore-workspace', 'list', '--global', '--depth', '0', '--json'];
  const child = spawnSync('pnpm', argv, { encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024 });
  if (child.error || child.status !== 0) throw new Error('Cannot discover current global DSH through pnpm list');
  const projects = JSON.parse(child.stdout);
  const anchors = projects.map(project => project.dependencies?.['@deepseek-ai/dsh']?.path).filter(Boolean);
  assert.equal(anchors.length, 1, 'Expected one current global DSH project');
  return realpathSync(join(anchors[0], 'package.json'));
}

export function globalInstallArguments(deployment, runtimeVersion, { recovery = false } = {}) {
  // Recovery trusts the backup version, not a potentially removed current installation.
  let targetVersion = runtimeVersion;
  if (!recovery) {
    const manifest = json(resolveInstalledHost(deployment));
    assert.equal(manifest.name, '@deepseek-ai/dsh', 'Global installation anchor must be official DSH');
    assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Global runtime version must be exact');
    targetVersion ??= manifest.version;
  }
  assert.match(targetVersion, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/, 'Target runtime version must be exact');
  assert.ok(isAbsolute(deployment.globalBinDir ?? ''), 'Absolute deployment.globalBinDir required for global apply');
  const globalDir = deployment.globalDir ?? dirname(dirname(deployment.globalWorkspacePath));
  assert.ok(isAbsolute(globalDir), 'Global directory must be absolute');
  return ['pnpm', '--config.auto-install-peers=true', '--config.enable-global-virtual-store=false', `--config.global-dir=${globalDir}`,
    `--config.global-bin-dir=${deployment.globalBinDir}`, '--ignore-workspace', 'add', '--global', `@deepseek-ai/dsh@${targetVersion}`];
}

export function validateDeployment(deployment, { requireHost = true } = {}) {
  assert.ok(deployment, 'machine.deployment is required');
  for (const key of ['globalWorkspacePath', 'home', ...(requireHost ? ['hostManifest'] : [])]) assert.ok(isAbsolute(deployment[key] ?? ''), `Missing absolute deployment.${key}`);
  assert.ok(deployment.profiles?.web, 'deployment.profiles.web is required');
  for (const [name, profile] of Object.entries(deployment.profiles)) {
    assert.match(name, /^[a-zA-Z0-9_-]+$/, 'Invalid deployment profile');
    assert.ok(isAbsolute(profile.packagePath ?? ''), 'Missing absolute profile packagePath');
    if (profile.patchPath) assert.ok(isAbsolute(profile.patchPath), 'Profile patchPath must be absolute');
  }
  if (deployment.homePatchPath) assert.ok(isAbsolute(deployment.homePatchPath), 'homePatchPath must be absolute');
  return deployment;
}

export function deploymentTargets(machine, snapshotDir, catalog) {
  const installation = structuredClone(machine.installation ?? {});
  const deployment = machine.deployment;
  if (!deployment?.globalWorkspacePath) {
    return resolveDependencyTargets(snapshotDir, installation, catalog, dependencyFeatures(machine), machine.quota);
  }
  validateDeployment(deployment);
  if (!existsSync(deployment.globalWorkspacePath)) throw new Error('Missing local deployment.globalWorkspacePath target; check pnpm global installation or provide an explicit override');
  const liveGlobal = readYaml(deployment.globalWorkspacePath);
  installation.globalWorkspace = { ...installation.globalWorkspace, ...liveGlobal, overrides: liveGlobal.overrides };
  installation.profiles ??= {};
  for (const [name, profile] of Object.entries(deployment.profiles)) {
    const declared = name === 'web' ? installation.webPackage : installation.profiles[name];
    if (!existsSync(profile.packagePath)) throw new Error(`Missing local deployment.profiles.${name}.packagePath target; prepare this profile or provide an explicit override`);
    const live = json(profile.packagePath);
    const merged = { ...declared, ...live, dependencies: live.dependencies };
    if (name === 'web') installation.webPackage = merged;
    else installation.profiles[name] = merged;
  }
  return resolveDependencyTargets(snapshotDir, installation, catalog, dependencyFeatures(machine), machine.quota,
    { declaredInstallation: machine.installation });
}

// Each inspection starts without modules or resolver state from an earlier installation.
export async function doctor(machine, targets) {
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./doctor-worker.mjs', import.meta.url))], {
    input: JSON.stringify({ machine, targets }), encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) throw new Error(
    `Doctor process failed (${child.error?.code ?? child.status ?? child.signal}): ${child.stderr?.trim() || 'no diagnostic output'}`,
  );
  return JSON.parse(child.stdout);
}

// Only the installed Host's public resolution and compatibility policy are used.
export async function inspectInstallation(machine, targets) {
  const deployment = validateDeployment(normalizeDeployment(machine.deployment));
  const hostManifest = resolveInstalledHost(deployment);
  const require = createRequire(hostManifest);
  const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href);
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { ModuleLoader } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis-plugin-loader')).href);
  const runtimeVersion = boot.getDshRuntimeVersion();
  const loader = ModuleLoader.fromInternal();
  if (!loader) throw new Error('Installed Host module resolver is unavailable; use the supported Node/Host runtime');
  const issues = [];
  const checks = [];
  const globals = readYaml(deployment.globalWorkspacePath);
  for (const [name, location] of Object.entries(deployment.profiles)) {
    const profile = boot.loadProfileDirectory('dsh-config doctor', dirname(location.packagePath), hostManifest);
    const resolution = await boot.createRuntimeResolution({ installAnchor: hostManifest, profile, home: deployment.home });
    const ctx = new Context();
    await ctx.plugin(boot.PluginPackages, { resolution });
    try {
      const { exemptions, warnings } = boot.readProfileCompatibility(profile.dir);
      const requested = json(location.packagePath).dependencies ?? {};
      for (const reason of warnings) issues.push({ profile: name, status: 'compatibility-warning', reason });
      for (const target of targets.entries.filter(row => row.version && (row.scope === 'global-override' || row.profile === name))) {
        const check = { profile: name, name: target.name, targetVersion: target.version };
        checks.push(check);
        const sources = target.scope === 'profile' ? requested : globals.overrides ?? {};
        const declaredKeys = Object.keys(sources).filter(key => key === target.name || (target.scope === 'global-override' && key.startsWith(target.name + '@')));
        if (target.target && (!declaredKeys.length || declaredKeys.some(key => sources[key] !== target.target))) issues.push({ profile: name, name: target.name, status: 'declared-source-mismatch', expected: target.target, actual: declaredKeys.length ? declaredKeys.map(key => `${key}=${sources[key]}`).join(', ') : '(未声明)' });
        const anchor = resolvesFromProfile(target, targets.entries, name) ? location.packagePath : hostManifest;
        const parentURL = pathToFileURL(anchor).href;
        const installed = ctx.pluginPackages.packageOf(target.name, parentURL);
        if (!installed) {
          issues.push({ profile: name, name: target.name, status: 'missing-installed-package' });
          continue;
        }
        check.installedVersion = installed.version;
        check.manifestPath = installed.manifestPath;
        if (installed.version !== target.version) issues.push({ profile: name, name: target.name, status: 'installed-version-mismatch', expected: target.version, actual: installed.version });
        const imports = target.entrypoints?.map(path => `${target.name}/${path}`) ?? [target.name];
        for (const specifier of imports) {
          try {
            const selected = loader.version === 'v2'
              ? loader.resolveSync(parentURL, { specifier, attributes: {} })
              : loader.resolveSync(specifier, parentURL, {});
            const entry = fileURLToPath(selected.url);
            check.entry ??= entry;
            if (target.entrypoints) (check.entries ??= {})[specifier] = entry;
            if (!existsSync(entry) || /\.tsx?$/.test(entry)) issues.push({ profile: name, name: target.name, status: 'invalid-built-entry', entry, manifestPath: installed.manifestPath, reason: !existsSync(entry) ? 'resolved-file-not-found' : 'resolved-to-typescript-source' });
          } catch (error) {
            issues.push({ profile: name, name: target.name, specifier, status: 'missing-built-entry', manifestPath: installed.manifestPath, reason: error.code ?? error.name, detail: error.message });
          }
        }
        const manifest = json(installed.manifestPath);
        const conflict = boot.evaluatePluginCompatibility(manifest, exemptions);
        if (conflict && !conflict.exempted) issues.push({ profile: name, name: target.name, version: installed.version, status: 'compatibility-blocked', reason: boot.pluginCompatibilityWarning(conflict) });
      }
    } finally { await ctx.fiber.dispose(); }
  }
  return { issues, checked: checks.length, checks, runtimeVersion, hostManifest, blocked: issues.length };
}

export function runStep(argv, cwd, env = process.env, { logDir = join(root, 'generated'), timeoutMs = 600000, killSignal = 'SIGKILL' } = {}) {
  const kind = argv.includes('--global') ? 'global-install' : 'profile-install';
  const log = join(logDir, `${kind}.log`);
  mkdirSync(dirname(log), { recursive: true, mode: 0o700 });
  // File descriptors expose output immediately and do not wait on descendant pipe EOF.
  const fd = openSync(log, 'w', 0o600);
  console.error(`[apply] ${kind} started; private live log: ${log}`);
  let child;
  try {
    child = spawnSync(argv[0], argv.slice(1), { cwd, env, stdio: ['ignore', fd, fd], timeout: timeoutMs, killSignal });
  } finally { closeSync(fd); }
  console.error(`[apply] ${kind} finished: ${child.error?.code ?? child.status ?? child.signal}`);
  if (child.error || child.status !== 0) throw new Error(`Step failed (${kind}, ${child.error?.code ?? child.status ?? child.signal}); private log: ${log}`);
}

export function verifiedPairs(targets, report, catalog) {
  if (!report.blocked || !report.runtimeVersion) return [];
  const records = catalog.verifiedCompatibility ?? {};
  const pairs = report.issues.map(issue => ({ issue, identity: `${issue.name}@${issue.version}` }));
  // Existing doctor findings already establish installed version, source and built entry.
  // Do not grant anything while another installation issue or an unknown pair remains.
  if (pairs.some(({ issue, identity }) => issue.status !== 'compatibility-blocked'
    || !records[identity]?.includes(report.runtimeVersion)
    || !targets.entries.some(target => target.name === issue.name && target.version === issue.version
      && target.target && (target.scope === 'global-override' || target.profile === issue.profile)))) return [];
  return pairs;
}

export async function grantVerifiedCompatibility(machine, targets, report, catalog, grant) {
  const pairs = verifiedPairs(targets, report, catalog);
  if (!pairs.length) return [];
  if (!grant) {
    const require = createRequire(resolveInstalledHost(machine.deployment));
    const boot = await import(pathToFileURL(require.resolve('@deepseek-ai/dsh-app-boot')).href);
    grant = boot.setProfileVersionExemption;
  }
  const granted = [];
  for (const { issue, identity } of pairs) {
    await grant(dirname(machine.deployment.profiles[issue.profile].packagePath), identity, report.runtimeVersion, true, true);
    granted.push({ profile: issue.profile, packageVersion: identity, runtimeVersion: report.runtimeVersion });
  }
  return granted;
}

// Without globalArguments only the profiles are installed; the global DSH project is left as is.
async function installDeclared(deployment, globalArguments, execute) {
  if (globalArguments) await execute(globalArguments, dirname(deployment.globalWorkspacePath), { ...process.env, PATH: deployment.globalBinDir + delimiter + process.env.PATH });
  for (const profile of Object.values(deployment.profiles)) {
    const dir = dirname(profile.packagePath);
    const workspace = join(dir, 'pnpm-workspace.yaml');
    const hoisted = existsSync(workspace) && readYaml(workspace)?.nodeLinker === 'hoisted';
    await execute(['pnpm', 'install', '--no-frozen-lockfile', '--ignore-workspace', '--config.auto-install-peers=false',
      '--config.enable-global-virtual-store=false', ...(hoisted ? ['--config.node-linker=hoisted'] : [])], dir);
  }
}

/**
 * Restore the files of one apply backup and reinstall the runtime it recorded. Files absent before
 * that apply are removed. The caller keeps the Host stopped and starts it afterwards.
 */
export async function rollbackMachine(machinePath, backup, dependencies = {}) {
  const machine = readYaml(machinePath);
  const { installedVersion, deployment: savedDeployment, hotProfiles } = json(join(backup, 'runtime.json'));
  // New backups preserve resolved locations; older backups can discover paths without DSH installed.
  const deployment = validateDeployment(savedDeployment ?? normalizeDeployment(machine.deployment,
    { ...dependencies.discovery, discoverHost: false }), { requireHost: false });
  const files = json(join(backup, 'files.json'));
  for (const [index, path] of files.entries()) {
    const saved = join(backup, String(index));
    if (existsSync(saved)) copyFileSync(saved, path);
    else rmSync(path, { force: true });
  }
  const generatedDir = dependencies.generatedDir ?? join(root, 'generated');
  const execute = dependencies.runStep ?? ((argv, cwd, env) => runStep(argv, cwd, env, { logDir: generatedDir }));
  if (hotProfiles) {
    const profiles = Object.fromEntries(hotProfiles.map(name => [name, deployment.profiles[name]]));
    await installDeclared({ ...deployment, profiles }, undefined, execute);
  } else {
    await installDeclared(deployment, globalInstallArguments(deployment, installedVersion, { recovery: true }), execute);
  }
  return { backup, restoredFiles: files.length, ...(hotProfiles ? { hotProfiles } : { runtimeVersion: installedVersion }), restartRequired: true };
}

function backupInstallation(generatedDir, label, deployment, backupFiles, installedVersion, hotProfiles) {
  mkdirSync(generatedDir, { recursive: true, mode: 0o700 });
  const backup = mkdtempSync(join(generatedDir, `${label}-backup-`));
  for (const [index, path] of backupFiles.entries()) if (existsSync(path)) copyFileSync(path, join(backup, String(index)));
  writeFileSync(join(backup, 'files.json'), JSON.stringify(backupFiles), { mode: 0o600 });
  installedVersion ??= json(resolveInstalledHost(deployment)).version;
  writeFileSync(join(backup, 'runtime.json'), JSON.stringify({ installedVersion, deployment, hotProfiles }), { mode: 0o600 });
  // Report a usable backup before mutation so an external timeout can still recover.
  console.error(`[apply] backup ready: ${backup}`);
  return backup;
}

async function updateHot(machine, targets, catalog, preview, bundles, label, dependencies) {
  if (preview.cold) throw new Error('Cold installation changes pending; --hot made no changes');
  const result = { ...preview, apply: true, restartRequired: false };
  const inspect = dependencies.doctor ?? doctor;
  const before = await inspect(machine, targets);
  const unexpected = before.issues.some(issue => !(['declared-source-mismatch', 'installed-version-mismatch'].includes(issue.status)
    && bundles.some(row => row.profile === issue.profile && row.name === issue.name)));
  if (unexpected) throw new Error(`--hot preflight failed: ${formatDoctor(before)}`);
  if (!bundles.length) return { ...result, noOp: true };
  if (!before.runtimeVersion) throw new Error('--hot requires a runtime version from doctor');
  const deployment = machine.deployment;
  const hotProfiles = [...new Set(bundles.map(row => row.profile))];
  const files = hotProfiles.flatMap(profile => {
    const { packagePath } = deployment.profiles[profile];
    return [packagePath, ...['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'compatibility.json'].map(file => join(dirname(packagePath), file))];
  });
  const backup = backupInstallation(dependencies.generatedDir ?? join(root, 'generated'), label, deployment, files,
    preview.runtime?.installedVersion, hotProfiles);
  try {
    const updates = await applyHotBundles(bundles, deployment, before, catalog, dependencies.createRpc);
    const after = await inspect(machine, targets);
    if (after.blocked) {
      writeFileSync(join(backup, 'doctor.json'), JSON.stringify(after, null, 2), { mode: 0o600 });
      throw new Error(`Post-update doctor failed:\n${formatDoctor(after, dependencies.verbose)}`);
    }
    return { ...result, backup, updates };
  } catch (error) {
    throw new Error(`${validationMessage(error)}; backup retained: ${backup}`);
  }
}

export async function updateMachine(machinePath, label, apply = false, dependencies = {}) {
  const machine = readYaml(machinePath);
  const catalog = dependencies.catalog ?? readDependencyCatalog();
  assertBundleMigration(machine, catalog);
  if (apply && catalog.packages.some(item => item.policy === 'local-candidate')) {
    throw new Error('Local candidates cannot be applied to an installation');
  }
  if (apply && dependencies.offline) throw new Error('--offline cannot be combined with --apply');
  const live = !dependencies.offline;
  if (live) machine.deployment = normalizeDeployment(machine.deployment, dependencies.discovery);
  const targets = live
    ? deploymentTargets(machine, join(dirname(machinePath), 'snapshot'), catalog)
    : resolveDependencyTargets(join(dirname(machinePath), 'snapshot'), machine.installation, catalog, dependencyFeatures(machine), machine.quota);
  const blocked = targets.entries.filter(row => row.status.startsWith('blocked'));
  const preview = { input: live ? 'live' : 'offline', entries: targets.entries, blocked: blocked.length, apply: false };
  if (live) preview.declarationDrift = targets.declarationDrift;
  if (catalog.runtimeVersion) {
    preview.runtime = { targetVersion: catalog.runtimeVersion };
    if (live) {
      preview.runtime.installedVersion = json(resolveInstalledHost(machine.deployment)).version;
      preview.runtime.changed = preview.runtime.installedVersion !== catalog.runtimeVersion;
    }
  }
  if (dependencies.hot && !live) throw new Error('--hot requires a live machine');
  const configuration = () => renderMachine(machinePath, label, catalog,
    { stage: false, generatedDir: dependencies.generatedDir, deploymentHome: live ? machine.deployment.home : undefined });
  if (!live) {
    const { rendered, localPlugins } = configuration();
    const { path, source, kind } = planAgentsMd(resolveManagedHome(machine), rendered.agentsMd);
    preview.files = [{ path, source, kind, planned: true },
      ...localPlugins.map(({ path, source }) => ({ path, source, kind: 'local-plugin', planned: true }))];
    return preview;
  }
  if (apply && blocked.length) throw new Error(`Apply blocked: ${blocked.length} exact Release assets are missing; no files changed.`);
  const deployment = validateDeployment(machine.deployment);
  const manifests = [
    [deployment.globalWorkspacePath, YAML.stringify(targets.globalWorkspace)],
    ...Object.entries(targets.profiles).map(([name, manifest]) => {
      assert.ok(deployment.profiles[name], `Missing deployment location for ${name}`);
      return [deployment.profiles[name].packagePath, JSON.stringify(manifest, null, 2) + '\n'];
    }),
  ];
  // In an isolated pnpm layout Node may keep serving the previous package after a successful reinstall.
  const allowed = hotUpdateProfiles(catalog);
  for (const [profile, manifest] of Object.entries(targets.profiles)) {
    const selected = manifest.dsh?.profile?.bundles ?? [];
    if (!allowed[profile]?.some(name => selected.includes(name))) continue;
    const dir = dirname(deployment.profiles[profile].packagePath);
    const path = join(dir, 'pnpm-workspace.yaml');
    const workspace = YAML.parseDocument(existsSync(path) ? readFileSync(path, 'utf8') : '{}');
    workspace.set('nodeLinker', 'hoisted');
    workspace.set('autoInstallPeers', false);
    manifests.push([path, workspace.toString()]);
    const modules = join(dir, 'node_modules/.modules.yaml');
    if (!existsSync(modules) || readYaml(modules)?.nodeLinker !== 'hoisted') (preview.layoutMigration ??= []).push(profile);
  }
  if (dependencies.hot) {
    assert.match(label, /^[a-zA-Z0-9_-]+$/, 'Invalid output label');
    assert.equal(new Set(manifests.map(([path]) => path)).size, manifests.length, 'Duplicate deployment file target');
    preview.hot = true;
    preview.files = summarizeFiles(manifests, []);
    const { cold, bundles } = planHotUpdate(preview, allowed, deployment, targets);
    if (cold) preview.cold = true;
    if (!apply) return preview;
    return updateHot(machine, targets, catalog, preview, bundles, label, dependencies);
  }
  const { rendered, localPlugins } = configuration();
  const agentsMd = planAgentsMd(deployment.home, rendered.agentsMd);
  // A rendered patch owns its rows; anything else already in the live file is kept,
  // so hand-edited and UI-owned rows survive an apply. retire ids are removed instead.
  const patches = [
    [deployment.homePatchPath ?? join(deployment.home, 'cordis.patch.yml'), rendered.home, homeRetiredRows(machine)],
    [deployment.profiles.web.patchPath ?? join(dirname(deployment.profiles.web.packagePath), 'cordis.patch.yml'), rendered.web, webRetiredRows(machine)],
  ].map(([path, contents, retire]) => {
    const live = existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const { text, preserved, retired } = preserveLiveRows(contents, live, retire, bundledPackages(catalog));
    validatePatch(text);
    return { path, text, preserved, retired };
  });
  const configFiles = [...patches.map(({ path, text }) => [path, text]), [agentsMd.path, agentsMd.contents]];
  const files = [...manifests, ...configFiles, ...localPlugins.map(file => [file.path, file.contents])];
  assert.equal(new Set(files.map(([path]) => path)).size, files.length, 'Duplicate deployment file target');
  preview.files = [
    ...summarizeFiles(manifests, patches.map(patch => [patch.path, patch.text, { preserved: patch.preserved, retired: patch.retired }]), localPlugins),
    summarizeAgentsMd(agentsMd, { withDiff: !apply }),
  ];
  if (!apply) return preview;
  const inspect = dependencies.doctor ?? doctor;
  console.error('[apply] pre-install doctor started');
  const before = await inspect(machine, targets);
  console.error(`[apply] pre-install doctor finished: blocked=${before.blocked}`);
  const changedManifests = preview.files.filter(file => file.kind === 'installation' && file.changed).map(file => file.path);
  const configChanged = preview.files.some(file => file.kind !== 'installation' && file.changed);
  const installIssues = before.issues.filter(issue => ['missing-installed-package', 'installed-version-mismatch', 'declared-source-mismatch', 'missing-built-entry', 'invalid-built-entry'].includes(issue.status));
  // A profile package resolves from its profile; every other issue concerns the global DSH project.
  const fromProfile = issue => targets.entries.some(row => row.scope === 'profile' && row.profile === issue.profile && row.name === issue.name);
  const needsGlobalInstall = preview.runtime?.changed || changedManifests.includes(deployment.globalWorkspacePath) || installIssues.some(issue => !fromProfile(issue));
  const needsInstall = needsGlobalInstall || changedManifests.length > 0 || installIssues.length > 0 || !!preview.layoutMigration;
  let granted = [];
  if (!needsInstall && !configChanged && !before.blocked) return { ...preview, apply: true, noOp: true, granted, restartRequired: false };
  const installArguments = needsGlobalInstall ? globalInstallArguments(deployment, catalog.runtimeVersion) : undefined;
  const generatedDir = dependencies.generatedDir ?? join(root, 'generated');
  const backupFiles = [...new Set([...files.map(([path]) => path),
    ...manifests.map(([path]) => join(dirname(path), 'pnpm-lock.yaml')),
    join(dirname(deployment.globalWorkspacePath), 'package.json'),
    ...Object.values(deployment.profiles).map(location => join(dirname(location.packagePath), 'compatibility.json'))])];
  const backup = backupInstallation(generatedDir, label, deployment, backupFiles, preview.runtime?.installedVersion);
  const execute = dependencies.runStep ?? ((argv, cwd, env) => runStep(argv, cwd, env, { logDir: generatedDir }));
  let globalPending = Boolean(installArguments);
  try {
    let report = before;
    if (needsInstall) {
      for (const [path, contents] of manifests) if (changedManifests.includes(path)) writeFileSync(path, contents, { mode: 0o600 });
      await installDeclared(deployment, installArguments, async (argv, cwd, env) => {
        await execute(argv, cwd, env);
        if (argv === installArguments) globalPending = false;
      });
      console.error('[apply] post-install doctor started');
      report = await inspect(machine, targets);
      console.error(`[apply] post-install doctor finished: blocked=${report.blocked}`);
    }
    if (report.blocked) {
      granted = await grantVerifiedCompatibility(machine, targets, report, catalog, dependencies.grantExemption);
      if (granted.length) {
        console.error(`[apply] granted ${granted.length} verified exact pairs; fresh doctor started`);
        report = await inspect(machine, targets);
        console.error(`[apply] fresh doctor finished: blocked=${report.blocked}`);
      }
    }
    if (report.blocked) {
      writeFileSync(join(backup, 'doctor.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
      throw new Error(`Post-install doctor blocked configuration application:\n${formatDoctor(report, dependencies.verbose)}\nFull report: ${join(backup, 'doctor.json')}`);
    }
    if (!configChanged) return { ...preview, apply: true, backup, granted, restartRequired: needsInstall };
    // Publish source files before the patch that references them.
    for (const { path, contents } of localPlugins) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, contents, { mode: 0o600 });
    }
    for (const [path, contents] of configFiles) writeFileSync(path, contents, { mode: 0o600 });
  } catch (error) {
    // Restore the global declaration so a retry without rollback still sees the global change.
    if (globalPending) copyFileSync(join(backup, String(backupFiles.indexOf(deployment.globalWorkspacePath))), deployment.globalWorkspacePath);
    throw new Error(`${validationMessage(error)}; backup retained: ${backup}`);
  }
  return { ...preview, apply: true, backup, granted, restartRequired: needsInstall };
}

export function isolatedTest(machinePath, label, tarballs = [], execute, { generatedDir = tmpdir() } = {}) {
  const machine = readYaml(machinePath);
  const smoke = machine.deployment?.smoke;
  assert.ok(Array.isArray(smoke?.argv) && smoke.argv.length && smoke.argv.every(arg => typeof arg === 'string'), 'Explicit smoke argv required');
  assert.ok(isAbsolute(smoke.cwd ?? ''), 'Absolute smoke cwd required');
  if (smoke.resultFile !== undefined) assert.match(smoke.resultFile, /^[a-zA-Z0-9_.-]+\.json$/, 'Smoke resultFile must be a JSON basename');
  assert.ok(smoke.ownsInstallation === true || smoke.argv.some(arg => arg.includes('{testRoot}') || arg.includes('{home}')), 'Smoke must declare its own installation or receive the isolated root');
  if (!smoke.ownsInstallation) {
    validatePatch(smoke.homePatch);
    validatePatch(smoke.webPatch);
  }
  const catalog = readDependencyCatalog();
  const sources = new Map();
  for (const input of tarballs) {
    const separator = input?.indexOf('=') ?? -1;
    assert.ok(separator > 0, 'Tarball must be package=/absolute/file.tgz');
    const name = input.slice(0, separator), path = input.slice(separator + 1);
    assert.ok(isAbsolute(path) && path.endsWith('.tgz') && existsSync(path), 'Missing absolute local tarball');
    assert.ok(catalog.packages.some(item => item.package === name), 'Tarball package is not managed');
    assert.ok(!sources.has(name), 'Duplicate local tarball: ' + name);
    sources.set(name, path);
  }
  mkdirSync(generatedDir, { recursive: true, mode: 0o700 });
  const testRoot = mkdtempSync(join(generatedDir, 'dsh-isolated-'));
  try {
    renderMachine(machinePath, label, undefined, { stage: false, generatedDir: testRoot, deploymentHome: join(testRoot, 'home') });
    const copiedTarballs = new Map();
    for (const [name, source] of sources) {
      const destination = join(testRoot, name.replaceAll('/', '-').replace('@', '') + '.tgz');
      copyFileSync(source, destination);
      copiedTarballs.set(name, destination);
    }
    // Resolve local sources before merging selectors and selecting bundles. An
    // unpublished Release has no URL to stage and must not remove its selectors.
    const targets = deploymentTargets(machine, join(dirname(machinePath), 'snapshot'), withCandidates(catalog, copiedTarballs));
    const blocked = targets.entries.filter(row => row.status.startsWith('blocked'));
    if (blocked.length && !smoke.ownsInstallation) throw new Error(`Isolated test blocked: provide local tarballs for ${blocked.map(row => row.name).join(', ')}`);
    const home = join(testRoot, 'home');
    mkdirSync(join(home, 'profiles/web'), { recursive: true, mode: 0o700 });
    mkdirSync(join(testRoot, 'installation'), { mode: 0o700 });
    const paths = { testRoot, home, globalWorkspace: join(testRoot, 'installation/pnpm-workspace.yaml'), webPackage: join(home, 'profiles/web/package.json'), homePatch: join(home, 'cordis.patch.yml'), webPatch: join(home, 'profiles/web/cordis.patch.yml') };
    writeFileSync(paths.globalWorkspace, YAML.stringify(targets.globalWorkspace), { mode: 0o600 });
    for (const [name, manifest] of Object.entries(targets.profiles)) {
      mkdirSync(join(home, 'profiles', name), { recursive: true, mode: 0o700 });
      writeFileSync(join(home, 'profiles', name, 'package.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
      writeFileSync(join(home, 'profiles', name, '.npmrc'), 'auto-install-peers=false\n', { mode: 0o600 });
    }
    writeFileSync(paths.homePatch, smoke.homePatch ?? '[]\n', { mode: 0o600 });
    writeFileSync(paths.webPatch, smoke.webPatch ?? '[]\n', { mode: 0o600 });
    const argv = smoke.argv.map(arg => arg
      .replace(/\{tarball:([^}]+)\}/g, (_, name) => {
        assert.ok(copiedTarballs.has(name), `Missing smoke tarball: ${name}`);
        return copiedTarballs.get(name);
      })
      .replace(/\{(testRoot|home|globalWorkspace|webPackage|homePatch|webPatch)\}/g, (_, key) => paths[key]));
    (execute ?? ((argv, cwd, env) => runStep(argv, cwd, env, { logDir: testRoot, timeoutMs: 1800000, killSignal: 'SIGTERM' })))(argv, smoke.cwd, { ...process.env, DSH_HOME: home, DSH_CONFIG_TEST_ROOT: testRoot });
    const smokeResult = smoke.resultFile ? json(join(testRoot, smoke.resultFile)) : undefined;
    return { ...(smokeResult === undefined ? {} : { smokeResult }), cleaned: true, smokeOwnsInstallation: smoke.ownsInstallation === true, renderedConfigurationVerified: false,
      unresolvedAssets: blocked.map(row => row.name),
      configuration: 'Normal render validated without staging; only explicit controlled smoke patches staged. Smoke behavior determines which layout is verified.', hostStartedByConfig: false };
  } catch (error) {
    const resultPath = smoke.resultFile && join(testRoot, smoke.resultFile);
    const diagnostic = resultPath && existsSync(resultPath) ? json(resultPath).error : undefined;
    if (typeof diagnostic === 'string') error.message += `; smoke: ${diagnostic}`;
    error.message = `${error.message.replaceAll(testRoot, '<cleaned temporary directory>')}; isolated temporary files cleaned`;
    throw error;
  } finally { rmSync(testRoot, { recursive: true, force: true }); }
}
