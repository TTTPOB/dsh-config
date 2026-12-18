import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { apply, hotSocket } from '../plugins/release-updater.mjs';
import { createHotRpc } from '../scripts/hot-rpc.mjs';

const asset = v => `https://github.com/org/demo/releases/download/v${v}/demo-${v}.tgz`;
const request = { expectedRuntime: '0.3.0', name: 'demo', from: '1.0.0', source: asset('1.0.0'), version: '1.1.0', spec: asset('1.1.0') };

// Wait for the real server to parse a complete request, not just for the client to connect.
function submitted(t) {
  const received = Promise.withResolvers();
  const clients = channel('net.client.socket');
  const servers = channel('net.server.socket');
  let client;
  const capture = ({ socket }) => { client = socket; };
  function listen({ socket }) {
    socket.on('data', function read(chunk) {
      if (!chunk.includes('\n')) return;
      socket.off('data', read);
      unsubscribe();
      // Let any unqueued, promise-based checks run while the picker is still blocked.
      setImmediate(() => received.resolve({ client, server: socket }));
    });
  }
  function unsubscribe() {
    clients.unsubscribe(capture);
    servers.unsubscribe(listen);
  }
  clients.subscribe(capture);
  servers.subscribe(listen);
  t.after(unsubscribe);
  return received.promise;
}

function fixture(t, profiles = { other: [request.name] }) {
  t.mock.method(globalThis, 'fetch', async () => new Response());
  const home = mkdtempSync(join(tmpdir(), 'hot-'));
  const profile = 'other';
  const path = hotSocket(home, profile);
  const calls = [];
  const bundle = { name: request.name, source: request.source, version: request.from, enabled: true,
    installed: true, removable: true, availability: 'profile', rows: [{ entryId: 'plugin' }] };
  const manager = {
    listBundles: () => [{ ...bundle }],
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
    get: key => ({ hmr: true, profileContext: { home, name: profile },
      pluginPackages: { resolution: { entries: [
        { scope: 'installation', name: '@deepseek-ai/dsh-app-boot', version: request.expectedRuntime },
      ] } } })[key],
    inject: (_, mount) => mount({ effect: fn => { dispose = fn(); } }),
    effect: fn => { fn(); },
  }, { profiles });
  return { home, path, calls, manager, rpc: createHotRpc({ home, profile }), dispose };
}

test('local apply reaches only the selected profile, grants the exact pair and removes the socket on disposal', async t => {
  const { home, path, calls, rpc, dispose } = fixture(t);
  await assert.rejects(createHotRpc({ home, profile: 'web' })(request), /No release-updater socket/);
  const exemptRuntime = request.expectedRuntime;
  const result = await rpc({ ...request, exemptRuntime });
  assert.equal(result.status, 'applied');
  assert.deepEqual(calls, [[`${request.name}@${request.version}`, exemptRuntime, true, true], request.name, request.spec]);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  dispose();
  assert.ok(!existsSync(path));
  await assert.rejects(rpc(request), /No release-updater socket/);
});

test('an allowlist for a different profile does not expose a local socket', async t => {
  const { rpc, calls } = fixture(t, { web: [request.name] });
  await assert.rejects(rpc(request), /other.*ENOENT/);
  assert.deepEqual(calls, []);
});

test('rejects arbitrary methods, other packages, stale sources and inactive rows before any mutation', async t => {
  const { rpc, manager, calls } = fixture(t);
  await assert.rejects(rpc({ method: 'removeBundle', name: request.name }), /not accepted/);
  await assert.rejects(rpc({ ...request, name: 'another' }), /not accepted/);
  await assert.rejects(rpc({ ...request, source: asset('0.9.0') }), /differs/);
  await assert.rejects(rpc({ ...request, expectedRuntime: '0.2.0' }), /runtime/i);
  await assert.rejects(rpc({ ...request, exemptRuntime: '0.2.0' }), /runtime/i);
  manager.listPlugins = () => [];
  await assert.rejects(rpc({ ...request, exemptRuntime: request.expectedRuntime }), /not active/);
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
  const received = submitted(t);
  const local = assert.rejects(rpc(request), /differs/);
  await received;
  release.resolve();
  await Promise.all([picker, local]);
  assert.deepEqual(calls, [request.name, request.spec]);
});

for (const reason of ['timeout', 'disposal']) {
  test(`${reason} cancels a queued update before it grants an exemption or writes`, async t => {
    const { manager, rpc, calls, dispose } = fixture(t);
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    fetch.mock.mockImplementationOnce(() => {
      started.resolve();
      return release.promise;
    });
    const pending = manager.updateBundle(request.name, request.version, { spec: request.spec });
    await started.promise;
    const received = submitted(t);
    const error = reason === 'timeout' ? /timed out.*outcome unknown/ : /outcome unknown/;
    const local = assert.rejects(rpc({ ...request, exemptRuntime: request.expectedRuntime }), error);
    const { client, server } = await received;
    if (reason === 'timeout') {
      const closed = once(server, 'close');
      client.emit('timeout');
      await closed;
    } else dispose();
    // The first picker leaves the original bundle intact. Drain the queue with a fresh picker.
    release.resolve(new Response(null, { status: 404 }));
    const nextSpec = asset('1.2.0');
    const next = manager.updateBundle(request.name, '1.2.0', { spec: nextSpec });
    await Promise.all([pending, local, next]);
    assert.deepEqual(calls, [request.name, nextSpec]);
  });
}

test('a disconnect during installation does not cancel restoration', async t => {
  const { manager, rpc, calls } = fixture(t);
  const installing = Promise.withResolvers();
  const release = Promise.withResolvers();
  const install = manager.installBundle;
  manager.installBundle = (source, options) => {
    if (source !== request.spec) return install(source, options);
    installing.resolve();
    return release.promise;
  };
  const received = submitted(t);
  const local = assert.rejects(rpc(request), /outcome unknown/);
  const { client, server } = await received;
  await installing.promise;
  const closed = once(server, 'close');
  client.destroy();
  await closed;
  release.resolve({ application: 'failed', stage: 'install' });
  await local;
  await assert.rejects(rpc({ ...request, source: asset('0.9.0') }), /differs/);
  assert.deepEqual(calls, [request.name, request.source]);
});

test('local updates confirm activation after install and restore inactive bundles', async t => {
  const { rpc, manager, calls } = fixture(t);
  manager.listPlugins = () => calls.at(-1) === request.spec ? [] : [{ entryId: 'plugin', fiberPhase: 'active' }];
  await assert.rejects(rpc(request), /activation not confirmed.*restored/);
  assert.deepEqual(calls, [request.name, request.spec, request.name, request.source]);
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
