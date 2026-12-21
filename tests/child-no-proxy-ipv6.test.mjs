import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../plugins/child-no-proxy-ipv6.mjs';

const inherited = 'example.com,localhost,127.0.0.1,::1,[::1]';
const cleaned = 'example.com,localhost,127.0.0.1,::1';

function install() {
  class Runtime {
    spawn(spec) { return spec; }
    async spawnTerminal(spec) { return spec; }
  }
  const runtime = new Runtime();
  const disposers = [];
  apply({ subprocess: runtime, on: (event, listener) => event === 'dispose' && disposers.push(listener) });
  return { runtime, dispose: () => disposers.forEach(listener => listener()) };
}

test('children receive the inherited bypass list without [::1]', async t => {
  t.after(() => { delete process.env.no_proxy; delete process.env.NO_PROXY; });
  process.env.no_proxy = process.env.NO_PROXY = inherited;
  const { runtime, dispose } = install();
  t.after(dispose);
  const spec = { argv: ['true'], env: { A: '1' } };
  assert.deepEqual(runtime.spawn(spec).env, { A: '1', no_proxy: cleaned, NO_PROXY: cleaned });
  assert.deepEqual(spec.env, { A: '1' });
  assert.deepEqual((await runtime.spawnTerminal({ argv: ['bash'] })).env, { no_proxy: cleaned, NO_PROXY: cleaned });
});

test('an explicit caller bypass list is cleaned instead of the inherited one', t => {
  t.after(() => { delete process.env.no_proxy; delete process.env.NO_PROXY; });
  process.env.no_proxy = process.env.NO_PROXY = inherited;
  const { runtime, dispose } = install();
  t.after(dispose);
  assert.deepEqual(runtime.spawn({ env: { NO_PROXY: 'internal,[::1]' } }).env, { NO_PROXY: 'internal', no_proxy: 'internal' });
});

test('without [::1] the env is passed through, and dispose restores the methods', () => {
  const { runtime, dispose } = install();
  const env = { A: '1' };
  assert.equal(runtime.spawn({ env }).env, env);
  dispose();
  process.env.no_proxy = inherited;
  try {
    assert.equal(runtime.spawn({ env }).env, env);
  } finally {
    delete process.env.no_proxy;
  }
});