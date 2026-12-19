import assert from 'node:assert/strict';
import test from 'node:test';
import { dependencyFeatures, resolveDependencyTargets, validateMachine, readYaml, root } from '../scripts/lib.mjs';
import { apply } from '../plugins/im-assistant-model.mjs';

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

test('only the direct chat-router assistant gets the explicit off selection', () => {
  let created;
  const composition = { agentPreset: 'assistant', provider: 'test-provider', model: 'test-model' };
  const records = new Map([
    ['im', { owner: 'chat-router', composition }], ['other', { owner: 'dispatcher', composition }],
    ['different-preset', { owner: 'chat-router', composition: { ...composition, agentPreset: 'standard' } }],
  ]);
  apply({ im: { sessions: records }, on(event, fn) { if (event === 'agent/created') created = fn; } });
  const selections = [];
  for (const id of ['web', 'other', 'different-preset', 'im']) {
    created({ agent: { session: { id }, model: { select: route => selections.push({ id, ...route }) } } });
  }
  assert.deepEqual(selections, [{ id: 'im', provider: composition.provider, model: composition.model, reasoningEffort: 'off' }]);
});
