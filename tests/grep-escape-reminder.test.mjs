import assert from 'node:assert/strict';
import test from 'node:test';
import { apply } from '../plugins/grep-escape-reminder.mjs';

let hook;
apply({ on(event, fn) { if (event === 'tools/post-execute') hook = fn; } });
const old = { role: 'user' };
const decision = { kind: 'accept', additionalContexts: [old] };
const run = (pattern, error, overrides = {}, next = decision) => hook(
  { name: 'grep', parent: {}, arguments: { pattern }, ...overrides },
  { isError: !!error, content: [{ type: 'text', text: error || 'Found 1 match' }] }, async () => next);

test('nested grep keeps earlier feedback and suggests a usable raw pattern for parse errors', async () => {
  for (const reason of ['unclosed group', 'unclosed character class', 'repetition quantifier expects a valid decimal']) {
    const error = 'rg: regex parse error:\nerror: ' + reason;
    const response = await run('foo(', error);
    assert.equal(response.additionalContexts[0], old);
    const text = response.additionalContexts[1].content[0].text;
    const pattern = text.match(/@<<([A-Za-z_]\w*)\n(.+)\n\1\n/)[2];
    assert.ok(new RegExp(pattern).test('openSource('));
    assert.doesNotMatch((await run('foo(', error, { parent: undefined })).additionalContexts[1].content[0].text, /@<</);
  }
});

test('warns on a real backspace even with hits, not on valid word boundaries or unrelated failures', async () => {
  assert.match((await run('\bfoo')).additionalContexts[1].content[0].text, /backspace/i);
  assert.equal(await run('\\bfoo'), decision);
  assert.equal(await run('foo(', 'No such file'), decision);
  assert.equal(await run('\bfoo', null, { name: 'glob' }), decision);
  const blocked = { kind: 'block', feedback: [] };
  assert.equal(await run('\bfoo', null, {}, blocked), blocked);
  assert.match((await run('', 'invalid arguments', { arguments: { include: '!*.js' } })).additionalContexts[1].content[0].text, /positive glob/);
});
