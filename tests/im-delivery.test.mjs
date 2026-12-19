import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyFeatures, resolveDependencyTargets, validateMachine, readYaml, root } from '../scripts/lib.mjs';

const channels = { cwd: '/workspace', storageDir: '/state', telegramIdsFile: '/ids.json' };

test('only an opted-in Web profile gains IM dependencies, and reapplying preserves bundle order', () => {
  const catalog = { packages: [
    { package: 'test-im', scope: 'profile', policy: 'registry', version: '1.0.0', feature: 'imChannels', profiles: ['web'], bundle: true },
    { package: 'test-adapter', scope: 'profile', policy: 'registry', version: '2.0.0', feature: 'imChannels', profiles: ['web'], patchOnly: true },
  ] };
  const web = { dependencies: {}, dsh: { profile: { bundles: ['base', 'web'] } } };
  function plan(machine, webPackage = web) {
    return resolveDependencyTargets(root, { globalWorkspace: {}, webPackage, profiles: { tty: {} } }, catalog, dependencyFeatures(machine)).profiles;
  }
  assert.deepEqual(plan({}).web, web);
  const machine = { imChannels: channels };
  const first = plan(machine);
  assert.deepEqual(first.web.dsh.profile.bundles, [...web.dsh.profile.bundles, catalog.packages[0].package]);
  assert.deepEqual(Object.keys(first.web.dependencies), catalog.packages.map(p => p.package));
  assert.deepEqual(first.tty.dependencies, {});
  assert.deepEqual(plan(machine, first.web), first);
  const example = readYaml(`${root}/examples/workstation-machine.yaml`);
  assert.throws(() => validateMachine({ ...example, imChannels: { ...channels, cwd: 'relative' } }), /imChannels.cwd/);
});
