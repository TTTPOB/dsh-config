import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';

export const name = 'image-compression';
export const inject = ['attachments', 'tools'];
const targets = new Set(['read_image', 'powerpoint_render_slide', 'word_render_page']);

function loadSharp() {
  const cli = createRequire(realpathSync(process.argv[1]));
  const base = createRequire(cli.resolve('@deepseek-ai/dsh-base'));
  return createRequire(base.resolve('@deepseek-ai/dsh-attachment-local'))('sharp');
}

// Only replace PNGs the store would otherwise keep unchanged.
async function smallerImage(sharp, store, input) {
  const { imageLimits: limits, normalizationPolicy: policy } = store;
  const { data } = input;
  if (!data.byteLength || data.byteLength > Math.min(limits.maxImageBytes, policy.maxBytes)
    || !limits.mediaTypes.includes('image/png') || !limits.mediaTypes.includes('image/webp')) return input;
  const pixels = Math.min(limits.maxImagePixels, policy.maxPixels);
  const image = sharp(data, { limitInputPixels: pixels, failOn: 'error' });
  const m = await image.metadata();
  if (m.format !== 'png' || m.depth !== 'uchar' || m.space !== 'srgb' || m.pages > 1
    || m.orientation || m.hasProfile || m.icc || m.exif || m.iptc || m.xmp || m.comments || m.tifftagPhotoshop
    || m.width * m.height > pixels || Math.max(m.width, m.height) > Math.min(limits.maxImageDimension, policy.maxDimension)) return input;
  const encoded = await image.clone().webp({ lossless: true }).toBuffer();
  if (encoded.byteLength >= data.byteLength) return input;
  // libwebp can discard hidden RGB under transparent pixels.
  if (m.hasAlpha) {
    const before = await image.ensureAlpha().raw().toBuffer();
    const after = await sharp(encoded).ensureAlpha().raw().toBuffer();
    if (!before.equals(after)) return input;
  }
  return { ...input, data: encoded, mediaType: 'image/webp' };
}

export function apply(ctx) {
  let sharp;
  try {
    sharp = loadSharp();
  } catch (error) {
    console.error(`[${name}] disabled: Sharp unavailable (${error.code ?? error.name})`);
    return;
  }
  install(ctx, sharp);
}

export function install(ctx, sharp) {
  const scope = new AsyncLocalStorage();
  ctx.on('tools/execute', (exec, next) => scope.run(targets.has(exec.name), next));
  ctx.effect(() => {
    const store = ctx.attachments;
    const descriptor = Object.getOwnPropertyDescriptor(store, 'saveImage');
    const save = store.saveImage;

    async function saveImage(input) {
      if (!scope.getStore() || input.mediaType !== 'image/png') return save.call(this, input);
      let selected = input;
      try {
        selected = await store.compression.run(() => smallerImage(sharp, store, input));
      } catch (error) {
        console.error(`[${name}] keeping original (${error.code ?? error.name})`);
      }
      const ref = await save.call(this, selected);
      if (selected !== input) console.error(`[${name}] png_bytes=${input.data.byteLength} webp_bytes=${ref.bytes}`);
      return ref;
    }
    Object.defineProperty(store, 'saveImage', { configurable: true, writable: true, value: saveImage });
    console.error(`[${name}] enabled: lossless WebP (Sharp ${sharp.versions.sharp})`);
    return () => {
      if (Object.getOwnPropertyDescriptor(store, 'saveImage')?.value !== saveImage) return;
      if (descriptor) Object.defineProperty(store, 'saveImage', descriptor);
      else delete store.saveImage;
    };
  });
}
