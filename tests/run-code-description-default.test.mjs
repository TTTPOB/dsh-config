import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../plugins/run-code-description-default.mjs';

const listeners = new Map();
apply({ on: (event, listener) => listeners.set(event, listener) });
const listener = listeners.get('llm/stream');
const qwen = { model: 'Qwen4-35b-a3b' };
const end = (args, name = 'run_code') => Object.freeze({
  type: 'block-end', index: 0,
  block: Object.freeze({ type: 'tool-call', id: 'call', name, arguments: args }),
});
async function* source(...chunks) { yield* chunks; }

for (const [label, extra] of [
  ['missing', {}], ['empty', { description: '' }], ['blank', { description: '  \t' }],
  ['non-string', { description: 42 }],
]) {
  test(`Qwen fills a description (${label}) only on the completed call`, async () => {
    const args = { code: 'return 1;', ...extra };
    const delta = Object.freeze({ type: 'tool-call-delta', index: 0, id: 'call', name: 'run_code', argumentsDelta: JSON.stringify(args) });
    const chunk = end(delta.argumentsDelta);
    const [first, last] = await Array.fromAsync(listener(qwen, () => source(delta, chunk)));
    assert.equal(first, delta);
    assert.deepEqual(last, { ...chunk, block: { ...chunk.block, arguments: JSON.stringify({ ...args, description: '[placeholder]' }) } });
    assert.equal(chunk.block.arguments, delta.argumentsDelta);
  });
}

test('non-Qwen requests receive the original stream', async () => {
  const chunk = end('{"code":"return 1;"}');
  const stream = source(chunk);
  assert.equal(listener({ model: 'deepseek-flash', provider: 'qwen' }, () => stream), stream);
  assert.equal((await Array.fromAsync(stream))[0], chunk);
});

test('Qwen preserves valid descriptions, invalid argument objects and other tool calls', async () => {
  const chunks = [
    end('{ "description": " Keep this ", "code": "return 1;" }'),
    end('{broken'), end('null'), end('[]'), end('42'),
    end('{}', 'other_tool'),
    { type: 'block-end', index: 1, block: { type: 'text', text: 'done' } },
  ];
  const output = await Array.fromAsync(listener(qwen, () => source(...chunks)));
  assert.equal(output.length, chunks.length);
  output.forEach((chunk, index) => assert.equal(chunk, chunks[index]));
});
