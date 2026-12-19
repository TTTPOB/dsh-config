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

test('only fresh IM Flash sessions without a recorded selection get an initial effort', () => {
  const route = { provider: 'deepseek-official', model: 'deepseek-flash' };
  const manual = { ...route, reasoningEffort: 'low' };
  const alternate = { ...route, model: 'another-model' };
  const selected = [];
  let created;
  const records = new Map();
  apply({
    im: { sessions: records },
    sessionProjections: { getProjections: session => ({ values: { modelSelection: session.selection } }) },
    on(event, fn) { if (event === 'agent/created') created = fn; },
  });
  function open(id, { source = 'startup', owner = 'chat-router', agentPreset = 'assistant',
    pending = null, lastUsed = null, initial = route, configured = route } = {}) {
    if (id !== 'web') records.set(id, { owner, composition: { agentPreset, ...configured } });
    const selection = { next: pending ?? lastUsed, lastUsed };
    const model = { current: () => selection.next ?? initial, select: value => selected.push([id, value]) };
    created({ source, agent: { session: { id, selection }, model } });
  }
  open('first');
  open('after-new');
  open('first', { source: 'resume', lastUsed: manual });
  open('empty-resume', { source: 'resume' });
  open('pending', { pending: route });
  open('used', { lastUsed: route });
  open('other-model', { pending: alternate });
  open('explicit', { initial: manual });
  open('alternate-default', { initial: alternate });
  open('other-route', { configured: alternate, initial: alternate });
  open('web');
  open('other-owner', { owner: 'dispatcher' });
  open('other-preset', { agentPreset: 'standard' });
  const expected = { ...route, reasoningEffort: 'off' };
  assert.deepEqual(selected, [['first', expected], ['after-new', expected]]);
});
