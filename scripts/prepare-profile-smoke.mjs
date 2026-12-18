#!/usr/bin/env node
// Prepare smoke input without installing or starting a Host. By default the input is public and
// credential-free; --private <machine> loads that machine's private rows except external services.
// --local package=/absolute/file.tgz replaces a managed package with an unpublished build for this
// smoke only; the dependency catalog itself is never changed.
import assert from 'node:assert/strict';
import { readCandidates, tarballIdentity } from './candidate-assets.mjs';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import YAML from 'yaml';
import { root, readYaml, readDependencyCatalog, renderMachine, validatePatch, resolvesFromProfile,
  withoutExternalPrivateRows, webDisabled } from './lib.mjs';

import { smokeProviders } from './profile-smoke-checks.mjs';

const args = process.argv.slice(2);
const privateIndex = args.indexOf('--private');
const privateMachine = privateIndex < 0 ? undefined : args.splice(privateIndex, 2)[1];
assert.ok(privateIndex < 0 || ['workstation', 'server', 'nas'].includes(privateMachine), '--private expects workstation, server or nas');
const locals = new Map();
for (let index; (index = args.indexOf('--local')) >= 0;) {
  const spec = args.splice(index, 2)[1] ?? '';
  const path = spec.slice(spec.indexOf('=') + 1);
  assert.ok(spec.indexOf('=') > 0 && isAbsolute(path) && path.endsWith('.tgz') && existsSync(path), '--local expects package=/absolute/file.tgz');
  const name = spec.slice(0, spec.indexOf('='));
  assert.ok(!locals.has(name), 'Duplicate --local package: ' + name);
  locals.set(name, path);
}
assert.ok(args.length === 1 || args.length === 2, 'Expected a tarball directory and optional output directory');
const tarballDir = resolve(args[0]);
const output = resolve(args[1] ?? join(root, `generated/profile-smoke-input${privateMachine ? `-${privateMachine}` : ''}`));
const catalog = structuredClone(readDependencyCatalog());
const assets = readCandidates(tarballDir, catalog);
// Only an explicit smoke override may change this disposable copy's expected version.
for (const [name, path] of locals) {
  const manifest = tarballIdentity(path);
  assert.equal(manifest.name, name, `--local tarball contains ${manifest.name}, not ${name}`);
  const items = catalog.packages.filter(item => item.package === name);
  assert.ok(items.length, `--local package is not managed: ${name}`);
  for (const item of items) item.version = manifest.version;
  assets.set(name, path);
}

mkdirSync(output, { recursive: true, mode: 0o700 });
const machine = readYaml(join(root, 'examples/workstation-machine.yaml'));
// Offline check/update need an explicit preview home; isolatedTest supplies its own temporary home.
machine.deployment = { home: join(output, 'home') };
machine.features = { sessionTools: true, activeContext: true, promptOverlay: true };
machine.acp = { pressureDefault: { nudgeAtRatio: 0.70, resetBelowRatio: 0.65 }, pressureRoutes: [] };
machine.promptSections = { modulePath: join(root, 'plugins/prompt-sections.mjs'),
  promptFile: join(output, 'smoke-prompt.md'), identityFile: join(output, 'smoke-identity.md') };
writeFileSync(machine.promptSections.promptFile, 'This is a disposable profile composition smoke.\n', { mode: 0o600 });
writeFileSync(machine.promptSections.identityFile, 'You are a profile composition test agent.\n', { mode: 0o600 });
machine.homePrivate = '- insert: []\n'; machine.webPrivate = '- insert: []\n';
if (privateMachine) {
  const real = readYaml(join(root, 'private/machines', privateMachine, 'machine.yaml'));
  machine.overrides = real.overrides;
  machine.homePrivate = withoutExternalPrivateRows(real.homePrivate);
  machine.webPrivate = withoutExternalPrivateRows(real.webPrivate);
  // Real prompt files catch retired {{variables}}; paths from another machine keep the smoke files.
  for (const field of ['promptFile', 'identityFile']) {
    const path = real.promptSections?.[field];
    if (path && existsSync(path)) machine.promptSections[field] = path;
  }
}
const noWeb = webDisabled(machine);
if (noWeb) {
  // MCP-only machines have no Web service. Do not mask the missing dependency
  // with a test provider; the external MCP row itself is stripped above.
  catalog.packages = catalog.packages.filter(item => item.package !== '@firecrawl/dsh-firecrawl');
  assets.delete('@firecrawl/dsh-firecrawl');
}
const missing = catalog.packages.filter(item => item.policy === 'release' && !item.url && !assets.has(item.package));
assert.equal(missing.length, 0, `Missing required smoke tarballs: ${missing.map(item => item.package).join(', ')}`);
machine.installation = { globalWorkspace: { packages: ['.'] }, webPackage: { private: true,
  dependencies: Object.fromEntries(catalog.packages.filter(item => item.scope === 'profile').map(item => [item.package, item.version])),
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-web-mobile'] } } } };
const machinePath = join(output, 'machine.yaml');
writeFileSync(machinePath, YAML.stringify(machine), { mode: 0o600 });
const { rendered, localPlugins } = renderMachine(machinePath, 'profile-smoke', catalog, { stage: false });
const homeRows = validatePatch(rendered.home).map(row => row.entry);
const presets = homeRows.filter(row => row.name === '@deepseek-ai/dsh-agent-preset').map(row => row.config.id);
const expectedEntries = catalog.packages.map(item => ({ name: item.package, version: item.version, scope: item.scope,
  ...(item.scope === 'profile' ? { profile: 'web' } : {}) }));
const nativeTools = Object.fromEntries(homeRows.filter(row => row.name === '@deepseek-ai/dsh-agent-preset')
  .map(row => [row.config.id, row.config.plugins.find(plugin => plugin.name === 'dsh-progressive-tools/ptc').config.ptcNativeTools]));
const config = { runtimeVersion: catalog.runtimeVersion, webDisabled: noWeb, presets, nativeTools, acp: true, privateMachine: privateMachine ?? null,
  pressureDefault: machine.acp.pressureDefault, expectedBasic: readYaml(join(root, 'shared/defaults.yaml')).defaults.compaction,
  expectedPackages: [...expectedEntries.map(item => ({ ...item, profileOwned: resolvesFromProfile(item, expectedEntries, 'web') })),
    { name: '@deepseek-ai/dsh-client-ui-settings', version: catalog.runtimeVersion, scope: 'global-override' }],
  compatibility: catalog.packages.map(item => `${item.package}@${item.version}`)
    .filter(identity => catalog.verifiedCompatibility?.[identity]?.includes(catalog.runtimeVersion)) };
function controlledPatch(text) {
  const document = YAML.parseDocument(text, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: expression => expression }] });
  for (const operation of document.contents.items) {
    const entries = operation.has('insert') ? operation.get('insert').items : [operation];
    for (const entry of entries) {
      // Disable external clients before Loader evaluates credential-file expressions.
      if (entry.get('name') === '@deepseek-ai/dsh-mcp-client') entry.set('disabled', true);
      // Keep the index under the disposable DSH home, even with a private path override.
      if (entry.get('id') === 'session-query-sqlite' && entry.has('config')) {
        const path = new YAML.Scalar('process.env.DSH_HOME + "/smoke-search.db"');
        path.tag = 'tag:yaml.org,2002:js';
        entry.get('config').set('path', path);
      }
      // Load repository sources, not files deployed to the preview home.
      const local = localPlugins.find(file => file.row && file.id === entry.get('id'));
      if (local) entry.set('name', local.source);
    }
  }
  return document.toString();
}
const controlledHome = controlledPatch(rendered.home) + YAML.stringify([
  { insert: [{ id: 'profile-smoke-probe', name: join(root, 'scripts/profile-smoke-probe.mjs'), config }] },
]);
const controlledWeb = controlledPatch(rendered.web) + YAML.stringify([
  { id: 'webserver', config: { host: '127.0.0.1', port: 0, compression: 'none' } },
  { id: 'directory-picker', disabled: true },
  { insert: [
    { id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' },
    { id: 'ui-directory-picker-browse', name: '@deepseek-ai/dsh-client-ui-directory-picker-browse' },
  ] },
  ...smokeProviders(homeRows, noWeb).map(row => row.name ? { insert: [row] } : row),
]);
// Select credits for Release and candidate planning only after capturing the offline patches.
// The running probe keeps all quota sources disabled and never uses this synthetic account.
machine.quota = { accounts: [{ id: 'smoke', label: 'Smoke' }] };
machine.deployment.smoke = { cwd: root, resultFile: 'profile-smoke-report.json', argv: [process.execPath, join(root, 'scripts/profile-smoke.mjs'), '{testRoot}', '{home}'],
  homePatch: controlledHome, webPatch: controlledWeb };
writeFileSync(machinePath, YAML.stringify(machine), { mode: 0o600 });
const argv = [process.execPath, join(root, 'scripts/dsh-config.mjs'), 'test', machinePath];
for (const [name, path] of assets) argv.push('--tarball', `${name}=${path}`);
writeFileSync(join(output, 'argv.json'), JSON.stringify(argv, null, 2) + '\n', { mode: 0o600 });
console.log(`Prepared ${presets.length} presets and ${assets.size} tarballs (${locals.size} local). Next: node scripts/run-profile-smoke.mjs ${JSON.stringify(join(output, 'argv.json'))}`);
