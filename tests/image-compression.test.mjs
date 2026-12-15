import test from 'node:test';
import assert from 'node:assert/strict';
import { install } from '../plugins/image-compression.mjs';

function fixture({ metadata = {}, size = 5, fail = false, hidden = false } = {}) {
  const input = { data: Buffer.alloc(10), mediaType: 'image/png', name: 'screen.png' };
  const store = Object.create({ async saveImage(value) { return value; } });
  store.imageLimits = { maxImageBytes: 20, maxImagePixels: 100, maxImageDimension: 10, mediaTypes: ['image/png', 'image/webp'] };
  store.normalizationPolicy = { maxBytes: 15, maxPixels: 80, maxDimension: 9 };
  store.compression = { run: fn => fn() };
  const sharp = data => ({
    metadata: () => ({ format: 'png', depth: 'uchar', space: 'srgb', width: 8, height: 8, ...metadata }),
    clone() { return this; },
    webp(options) {
      if (fail || !options.lossless) throw new Error('encoding failed');
      return { toBuffer: () => Buffer.alloc(size) };
    },
    ensureAlpha() { return this; },
    raw() { return { toBuffer: () => Buffer.from([Number(hidden && data === input.data)]) }; },
  });
  sharp.versions = {};
  let dispatch, dispose;
  install({ attachments: store, on(event, fn) { if (event === 'tools/execute') dispatch = fn; }, effect(fn) { dispose = fn(); } }, sharp);
  const run = (name = 'read_image', value = input) => dispatch({ name }, async () => {
    await Promise.resolve();
    return store.saveImage(value);
  });
  return { store, run, input, dispose };
}

test('tool scope isolates concurrent uploads and disposal restores inherited saves', async () => {
  const { run, store, input, dispose } = fixture({ metadata: { hasAlpha: true } });
  const results = await Promise.all([run(), run('word_render_page'), run('powerpoint_render_slide'), run('other'), store.saveImage(input)]);
  for (const result of results.slice(0, 3)) {
    assert.equal(result.mediaType, 'image/webp');
    assert.ok(result.data.length < input.data.length);
    assert.equal(result.name, input.name);
  }
  for (const result of results.slice(3)) assert.equal(result, input);
  dispose();
  assert.equal(await run(), input);
  assert.equal(Object.hasOwn(store, 'saveImage'), false);
});

test('unchanged size, failed encoding, altered alpha pixels and non-pass-through images keep the original', async () => {
  for (const options of [{ size: 10 }, { fail: true }, { hidden: true, metadata: { hasAlpha: true } },
    ...[{ pages: 2 }, { width: 10 }, { orientation: 6 }, { icc: Buffer.alloc(1) }, { format: 'jpeg' }, { depth: 'ushort' }].map(metadata => ({ metadata }))]) {
    const { run, input } = fixture(options);
    assert.equal(await run(), input);
  }
});

test('oversized and non-PNG inputs stay with the original service', async () => {
  const { run, input, store } = fixture();
  store.imageLimits.maxImageBytes = input.data.length - 1;
  assert.equal(await run(), input);
  const jpeg = { ...input, mediaType: 'image/jpeg' };
  store.imageLimits.maxImageBytes = input.data.length;
  assert.equal(await run('read_image', jpeg), jpeg);
});
