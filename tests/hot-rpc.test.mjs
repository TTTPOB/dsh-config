import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { apply, hotSocket } from '../plugins/release-updater.mjs';
import { createHotRpc } from '../scripts/hot-rpc.mjs';

const asset = v => `https://github.com/org/demo/releases/download/v${v}/demo-${v}.tgz`;
const request = { name: 'demo', from: '1.0.0', source: asset('1.0.0'), version: '1.1.0', spec: asset('1.1.0') };

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'hot-'));
  const profile = 'other';
  const path = hotSocket(home, profile);
  const calls = [];
  const bundle = { name: request.name, source: request.source, version: request.from, enabled: true,
    installed: true, removable: true, availability: 'profile', rows: [{ entryId: 'plugin' }] };
  const manager = {
    listBundles: () => [bundle],
    listPlugins: () => [{ entryId: 'plugin', fiberPhase: 'active' }],
    setVersionExemption(...args) { calls.push(args); return { application: 'applied' }; },
    removeBundle(name) { calls.push(name); return { application: 'applied' }; },
    installBundle(source, { expected }) {
      calls.push(source);
      Object.assign(bundle, expected, { source });
      return { application: 'applied' };
    },
  };
  let dispose;
  t.after(() => { dispose?.(); rmSync(home, { recursive: true, force: true }); });
  apply({
    pluginManager: manager,
    get: key => ({ hmr: true, profileContext: { home, name: profile } })[key],
    inject: (_, mount) => mount({ effect: fn => { dispose = fn(); } }),
    effect: fn => { fn(); },
  }, { packages: [request.name] });
  return { home, path, calls, manager, rpc: createHotRpc({ home, profile }), dispose };
}

test('local apply reaches only the selected profile, grants the exact pair and removes the socket on disposal', async t => {
  const { home, path, calls, rpc, dispose } = fixture(t);
  await assert.rejects(createHotRpc({ home, profile: 'web' })(request), /No release-updater socket/);
  const exemptRuntime = '0.3.0';
  const result = await rpc({ ...request, exemptRuntime });
  assert.equal(result.status, 'applied');
  assert.deepEqual(calls, [[`${request.name}@${request.version}`, exemptRuntime, true, true], request.name, request.spec]);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  dispose();
  assert.ok(!existsSync(path));
  await assert.rejects(rpc(request), /No release-updater socket/);
});

test('rejects arbitrary methods, other packages, stale sources and inactive rows before any mutation', async t => {
  const { rpc, manager, calls } = fixture(t);
  await assert.rejects(rpc({ method: 'removeBundle', name: request.name }), /not accepted/);
  await assert.rejects(rpc({ ...request, name: 'another' }), /not accepted/);
  await assert.rejects(rpc({ ...request, source: asset('0.9.0') }), /differs/);
  manager.listPlugins = () => [];
  await assert.rejects(rpc({ ...request, exemptRuntime: '0.3.0' }), /not active/);
  assert.deepEqual(calls, []);
});

test('local requests wait for an in-flight picker update before checking the source', async t => {
  const { rpc, manager, calls } = fixture(t);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const install = manager.installBundle;
  manager.installBundle = async (...args) => {
    started.resolve();
    await release.promise;
    return install(...args);
  };
  const picker = manager.updateBundle(request.name, request.version, { spec: request.spec });
  await started.promise;
  const local = assert.rejects(rpc(request), /differs/);
  await new Promise(resolve => setImmediate(resolve));
  release.resolve();
  await Promise.all([picker, local]);
  assert.deepEqual(calls, [request.name, request.spec]);
});

test('local updates recheck the installed source and confirm activation after install', async t => {
  const { rpc, manager, calls } = fixture(t);
  manager.listPlugins = () => calls.length ? [] : [{ entryId: 'plugin', fiberPhase: 'active' }];
  await assert.rejects(rpc(request), /activation not confirmed/);
  await assert.rejects(rpc(request), /differs/);
  assert.deepEqual(calls, [request.name, request.spec]);
});

test('failed update confirms original bundle restoration over the same connection', async t => {
  const { rpc, manager } = fixture(t);
  const install = manager.installBundle;
  manager.installBundle = (spec, options) => spec === request.spec ? { application: 'failed', stage: 'install' } : install(spec, options);
  await assert.rejects(rpc(request), /restored/);
});

test('disconnect after submission reports unknown outcome without retry', async t => {
  const { rpc, path, dispose } = fixture(t);
  dispose();
  let attempts = 0;
  const server = createServer(socket => socket.once('data', () => { attempts++; socket.destroy(); }));
  t.after(() => server.close());
  server.listen(path);
  await assert.rejects(rpc(request), /outcome unknown/);
  assert.equal(attempts, 1);
});
