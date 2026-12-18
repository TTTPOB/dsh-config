import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root, readYaml, readDependencyCatalog, bundledPackages, hotUpdateProfiles, renderMachine, resolveDependencyTargets, validatePatch, homeRetiredRows, preserveLiveRows } from '../scripts/lib.mjs';

const recoveryName = 'dsh-claude-image-recovery';
const sessionToolsName = 'dsh-session-tools';

test('claude-image-recovery installs on every managed profile from empty deps while hot updates stay web-only', () => {
  const realCatalog = readDependencyCatalog();
  const realRecovery = realCatalog.packages.find(item => item.package === recoveryName);
  assert.equal(realRecovery.required, true);
  assert.equal(realRecovery.bundle, true);
  assert.equal(realRecovery.profiles, undefined);
  assert.deepEqual(realRecovery.hotUpdateProfiles, ['web']);
  assert.ok(hotUpdateProfiles(realCatalog).web.includes(recoveryName));
  assert.ok(!Object.entries(hotUpdateProfiles(realCatalog)).some(([profile, list]) => profile !== 'web' && list.includes(recoveryName)));

  const catalog = {
    packages: [
      {
        package: recoveryName,
        scope: 'profile',
        required: true,
        policy: 'release',
        bundle: true,
        hotUpdate: true,
        hotUpdateProfiles: ['web'],
        version: '0.2.0',
        url: 'https://github.com/example/recovery/releases/download/v0.2.0/dsh-claude-image-recovery-0.2.0.tgz',
      },
      {
        package: sessionToolsName,
        scope: 'profile',
        profiles: ['web'],
        policy: 'release',
        bundle: true,
        hotUpdate: true,
        version: '0.13.0',
        url: 'https://github.com/example/session-tools/releases/download/v0.13.0/dsh-session-tools-0.13.0.tgz',
      },
    ],
  };
  const installation = {
    webPackage: {
      dependencies: {
        [sessionToolsName]: 'https://github.com/example/session-tools/releases/download/v0.12.0/dsh-session-tools-0.12.0.tgz',
      },
      dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
    },
    profiles: {
      headless: {
        dependencies: {},
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless'] } },
      },
    },
  };
  const ready = resolveDependencyTargets('unused', installation, catalog);
  assert.deepEqual(ready.profiles.web.dsh.profile.bundles, [
    '@deepseek-ai/dsh-base',
    '@deepseek-ai/dsh-web-app',
    recoveryName,
    sessionToolsName,
  ]);
  assert.equal(ready.profiles.web.dependencies[recoveryName], catalog.packages[0].url);
  assert.equal(ready.profiles.web.dependencies[sessionToolsName], catalog.packages[1].url);
  assert.equal(ready.profiles.headless.dependencies[recoveryName], catalog.packages[0].url);
  assert.deepEqual(ready.profiles.headless.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-headless', recoveryName]);
  assert.deepEqual({ ...hotUpdateProfiles(catalog) }, { web: [recoveryName, sessionToolsName] });
});

test('examples/claude-image-recovery-machine.yaml selects the recovery bundle even without prior dependency', () => {
  const catalog = readDependencyCatalog();
  const recovery = catalog.packages.find(item => item.package === recoveryName);
  const { rendered } = renderMachine(join(root, 'examples/claude-image-recovery-machine.yaml'), 'cir-example', catalog, { stage: false });
  const webPackage = JSON.parse(rendered.webPackage);
  assert.equal(webPackage.dependencies[recoveryName], recovery.url);
  assert.ok(webPackage.dsh.profile.bundles.includes(recoveryName));
});

test('rendered home patch overrides claude-image-recovery by id, drops session-tools insert, and keeps agy-image-recovery', t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-p4-host-render-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const machine = readYaml(join(root, 'examples/workstation-machine.yaml'));
  machine.features.activeContext = false;
  machine.features.promptOverlay = false;
  const machinePath = join(dir, 'machine.yaml');
  writeFileSync(machinePath, JSON.stringify(machine));
  const { rendered } = renderMachine(machinePath, 'test-host-bundles', undefined, { stage: false });
  const shared = readYaml(join(root, 'shared/defaults.yaml'));
  const rows = validatePatch(rendered.home);
  const llmProviders = Object.keys(rows.find(row => row.entry.id === 'llm-pi-ai').entry.config.providers);
  const recoveryRows = rows.filter(row => row.entry.id === 'claude-image-recovery');
  assert.equal(recoveryRows.length, 1);
  assert.equal(recoveryRows[0].operation, 'patch');
  assert.ok(Array.isArray(recoveryRows[0].entry.config.providers) && recoveryRows[0].entry.config.providers.length > 0);
  for (const provider of recoveryRows[0].entry.config.providers) {
    assert.ok(llmProviders.includes(provider), `Expected recovery provider ${provider} in llm-pi-ai`);
  }
  assert.equal(rows.filter(row => row.entry.id === 'session-tools').length, 0);
  const agyRows = rows.filter(row => row.entry.id === 'agy-image-recovery');
  assert.equal(agyRows.length, 1);
  assert.equal(agyRows[0].operation, 'insert');
  assert.deepEqual(agyRows[0].entry.config, shared.localPlugins.find(item => item.id === 'agy-image-recovery').config);
});

test('preserveLiveRows retires legacy session-tools insert by module name from live home patch', () => {
  const shared = readYaml(join(root, 'shared/defaults.yaml'));
  const machine = readYaml(join(root, 'examples/workstation-machine.yaml'));
  const bundled = bundledPackages(readDependencyCatalog());
  const rendered = '- id: claude-image-recovery\n  config:\n    providers: [klaude-cl]\n';
  const live = `- insert:\n    - id: session-tools\n      name: dsh-session-tools\n- insert:\n    - id: custom-row\n      name: custom-plugin\n`;
  const retired = homeRetiredRows(machine, shared);
  const merged = preserveLiveRows(rendered, live, retired, bundled);
  assert.ok(merged.retired.includes('session-tools'));
  assert.ok(merged.preserved.includes('custom-row'));
  const rows = validatePatch(merged.text);
  assert.equal(rows.filter(row => row.entry.id === 'session-tools').length, 0);
  assert.equal(rows.filter(row => row.entry.id === 'custom-row').length, 1);
  assert.ok(!merged.text.includes('session-tools'));
});