import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import test from 'node:test';
import { createHotRpc } from '../scripts/hot-rpc.mjs';

const home = '/fixture/.dsh';
const launch = 'http://127.0.0.1:45123/?token=fixture-only';
const auth = 'dsh-auth-test=fixture-session';

function web(t, reply) {
  const calls = [];
  const peers = [];
  t.mock.method(globalThis, 'WebSocket', class {
    constructor(url, { headers }) {
      const peer = { url, cookie: headers.cookie, close() { this.closed = true; } };
      peers.push(peer);
      queueMicrotask(() => peer.onopen());
      return peer;
    }
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    if (url.pathname === '/connect') {
      return new Response(null, { status: 302, headers: { 'set-cookie': `${auth}; Path=/; HttpOnly` } });
    }
    const request = JSON.parse(init.body);
    return Response.json({ type: 'server-response', rpcId: request.rpcId, ...reply(request) });
  });
  return { calls, peers };
}

function service(t, environment) {
  const invocation = 'a'.repeat(32);
  const queries = [];
  t.mock.method(fs, 'readFileSync', path => {
    assert.equal(path, '/proc/12345/environ');
    return environment;
  });
  t.mock.method(childProcess, 'spawnSync', (command, args) => {
    if (command === 'systemctl') return { status: 0, stdout: `InvocationID=${invocation}\nMainPID=12345` };
    assert.equal(command, 'journalctl');
    assert.ok(args.includes(`_SYSTEMD_INVOCATION_ID=${invocation}`));
    queries.push(args);
    if (args.includes('--user')) return { status: 0, stdout: '-- No entries --' };
    return { status: 0, stdout: `dsh web: ${launch}\n` };
  });
  return queries;
}

test('uses the active home and invocation, then sends named arguments without leaking the launch URL', async t => {
  const queries = service(t, 'HOME=/fixture\0');
  const { calls, peers } = web(t, request => ({ result: { ok: true, value: request.payload.args.options.names } }));
  const rpc = createHotRpc({ home, url: null });
  const names = ['pkg-a', 'pkg-b'];
  assert.deepEqual(await rpc('listBundles', { options: { names } }), names);
  assert.deepEqual(queries.map(args => args.includes('--user')), [true, false]);
  const [login, call] = calls;
  assert.equal(login.url.href, launch.replace('/?', '/connect?'));
  assert.equal(login.init.redirect, 'manual');
  assert.equal(call.url.href, new URL('/api/pluginManager/listBundles', launch).href);
  assert.equal(call.init.headers.cookie, auth);
  assert.equal(call.init.redirect, 'manual');
  assert.equal(call.init.method, 'POST');
  const request = JSON.parse(call.init.body);
  assert.equal(request.type, 'client-request');
  assert.equal(request.method, call.url.pathname.slice('/api/'.length));
  assert.ok(request.rpcId);
  assert.equal(peers[0].url.href, new URL('/api/remote.mux', launch).href.replace('http:', 'ws:'));
  assert.equal(peers[0].cookie, auth);
  assert.ok(peers[0].closed);
});

test('refuses a different service home before reading its journal or sending credentials', async t => {
  const queries = service(t, 'HOME=/fixture\0DSH_HOME=/different\0');
  const { calls } = web(t);
  await assert.rejects(createHotRpc({ home, url: null })('updateBundle'), /DSH_HOME/);
  assert.deepEqual(queries, []);
  assert.deepEqual(calls, []);
});

test('rejects nonlocal, ambiguous or unauthenticated entries without requesting or printing them', async t => {
  const { calls } = web(t);
  for (const url of [launch.replace('127.0.0.1', 'remote.example'), `${launch}&token=other`, launch.split('?')[0], 'bad-url']) {
    await assert.rejects(createHotRpc({ home, url })('listBundles'), error => /loopback/.test(error.message) && !error.message.includes(url));
  }
  assert.deepEqual(calls, []);
});

test('does not treat a stale or denied RPC response as a completed update; releases the peer', async t => {
  const results = [
    { rpcId: 'stale', result: { ok: true, value: true } },
    { result: { ok: false, error: { code: 'gateway/arguments-invalid', message: launch } } },
  ];
  const { peers } = web(t, () => results.shift());
  const rpc = createHotRpc({ home, url: launch });
  await assert.rejects(rpc('updateBundle'), /outcome unknown/);
  await assert.rejects(rpc('updateBundle'), error => error.message.includes('gateway/arguments-invalid') && !error.message.includes(launch));
  assert.equal(peers.length, 2);
  assert.ok(peers.every(peer => peer.closed));
});

test('a rejected token never reaches the mutation endpoint or error log', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(launch, { status: 401 }));
  await assert.rejects(createHotRpc({ home, url: launch })('updateBundle'), error => error.message.includes('401') && !error.message.includes(launch));
  assert.equal(fetch.mock.callCount(), 1);
});
