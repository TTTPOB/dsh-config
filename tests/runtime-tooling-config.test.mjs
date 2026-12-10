import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { root, readYaml } from '../scripts/lib.mjs';
import { resolveLocalPlugins, planLocalPlugins } from '../scripts/local-plugins.mjs';
import { normalizeDeployment } from '../scripts/deployment.mjs';

const id = 'prompt-rules';
const module = 'prompt-rules/index.mjs';
const shared = readYaml(join(root, 'shared/defaults.yaml')).localPlugins;
test('declarative homes never borrow inspecting HOME and disagreeing live defaults block instead of redirecting', () => {
  const fixed = { globalWorkspacePath: '/neutral/pnpm/pnpm-workspace.yaml', globalBinDir: '/neutral/bin', hostManifest: '/neutral/host/package.json' };
  for (const userHome of ['/neutral/first-user', '/neutral/second-user']) {
    const live = normalizeDeployment(fixed, { userHome, env: {}, query: () => assert.fail('queried pnpm') });
    const machine = { localPlugins: [{ id: 'tool-call-hint', module: 'tool-call-hint.mjs', modulePath: join(live.home, 'plugins/tool-call-hint.mjs'), config: {} }] };
    const offline = planLocalPlugins(resolveLocalPlugins(shared, machine));
    const online = planLocalPlugins(resolveLocalPlugins(shared, machine, { home: live.home }));
    assert.equal(offline.find(row => row.id === id).path, join(live.home, 'plugins', module));
    assert.equal(online.find(row => row.id === id).path, offline.find(row => row.id === id).path);
    assert.throws(() => resolveLocalPlugins(shared, machine, { home: '/neutral/different-home' }), /differs/);
  }
  const home = '/neutral/explicit-home';
  const machine = { deployment: { home } };
  const live = normalizeDeployment({ ...fixed, home }, { userHome: '/neutral/unrelated-user', env: { DSH_HOME: '/neutral/unrelated-home' }, query: () => assert.fail('queried pnpm') });
  assert.deepEqual(resolveLocalPlugins(shared, machine), resolveLocalPlugins(shared, machine, { home: live.home }));
  const expanded = normalizeDeployment({ ...fixed, home: '$TARGET_HOME' }, { env: { TARGET_HOME: home }, query: () => assert.fail('queried pnpm') });
  assert.equal(resolveLocalPlugins(shared, { deployment: { home: '$TARGET_HOME' } }, { home: expanded.home }).find(row => row.id === id).modulePath, join(home, 'plugins', module));
});

test('missing or ambiguous offline homes and modulePath expressions fail, never silently expand', () => {
  assert.throws(() => resolveLocalPlugins(shared, {}), /requires deployment.home/);
  for (const home of ['~/.dsh', '$HOME/.dsh', '/neutral/$TARGET', { __jsExpr: 'process.env.DSH_HOME' }]) {
    assert.throws(() => resolveLocalPlugins(shared, { deployment: { home } }), /literal absolute/);
  }
  const entry = { id: 'tool-call-hint', module: 'tool-call-hint.mjs', config: {} };
  assert.throws(() => resolveLocalPlugins(shared, { localPlugins: [{ ...entry, modulePath: '/neutral/one/plugins/a.mjs' }, { ...entry, id: 'second', modulePath: '/neutral/two/plugins/b.mjs' }] }), /requires deployment.home/);
  for (const modulePath of ['$DSH_HOME/plugins/a.mjs', { __jsExpr: 'process.env.DSH_HOME' }]) {
    assert.throws(() => planLocalPlugins([{ ...entry, modulePath }]), /absolute/);
  }
  assert.throws(() => resolveLocalPlugins([{ id, module, modulePath: { __jsExpr: 'home' }, config: {} }], { deployment: { home: '/neutral/home' } }), /accepts only/);
});
