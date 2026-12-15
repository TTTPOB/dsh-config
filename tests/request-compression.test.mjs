import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync, zstdDecompressSync } from 'node:zlib';
import { apply, Config } from '../plugins/request-compression.mjs';

const origin = 'https://gateway.example';
const path = '/v1/responses';
const url = origin + path;
const body = JSON.stringify({ input: ['中文'.repeat(1000), 'data:image/png;base64,' + 'AQID'.repeat(5000)] });
const init = { method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': String(Buffer.byteLength(body)) }, body };
function setup(t, options = {}) {
  const saved = globalThis.fetch;
  const calls = [], logs = [];
  const original = globalThis.fetch = async (...args) => { calls.push(args); return new Response(null, { status: 415 }); };
  let dispose;
  t.after(() => { dispose?.(); globalThis.fetch = saved; });
  const { value } = Config['~standard'].validate({ origins: [origin], paths: [path], minBytes: Buffer.byteLength(body), ...options });
  t.mock.method(console, 'error', s => logs.push(s));
  apply({ effect: fn => { dispose = fn(); } }, value);
  return { calls, logs, original, dispose };
}

for (const [algorithm, decode] of [['zstd', zstdDecompressSync], ['gzip', gunzipSync]]) {
  test(`${algorithm} preserves JSON bytes, cancellation and dispatch options without retrying 415`, async t => {
    const { calls, logs } = setup(t, { algorithm });
    const signal = new AbortController().signal;
    const dispatcher = {};
    assert.equal((await fetch(new URL(url), { ...init, signal, dispatcher })).status, 415);
    assert.equal(calls.length, 1);
    const sent = calls[0][1];
    assert.equal(sent.signal, signal);
    assert.equal(sent.dispatcher, dispatcher);
    assert.equal(sent.headers.get('content-encoding'), algorithm);
    assert.equal(sent.headers.has('content-length'), false);
    assert.deepEqual(decode(sent.body), Buffer.from(body));
    assert.ok(logs.some(s => s.includes(`request_wire_body_bytes=${sent.body.length}`)));
    assert.ok(!logs.join('').includes('AQID'));
  });
}

test('only exact JSON targets are modified and disposal restores fetch', async t => {
  const { calls, original, dispose } = setup(t);
  for (const [target, opts] of [[origin + '.other' + path, init], [url + '/other', init], [url, { ...init, method: 'PUT' }],
    [url, { ...init, body: body.slice(1) }], [url, { ...init, body: Buffer.from(body) }],
    [url, { ...init, headers: { ...init.headers, 'Content-Encoding': 'gzip' } }], [url, { ...init, headers: {} }]]) {
    await fetch(target, opts);
    assert.equal(calls.pop()[1], opts);
  }
  await assert.rejects(fetch(url, { ...init, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(calls.length, 0);
  dispose();
  assert.equal(globalThis.fetch, original);
});
