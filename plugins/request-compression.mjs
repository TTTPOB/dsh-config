import { promisify } from 'node:util';
import { constants, gzip, zstdCompress } from 'node:zlib';

export const name = 'request-compression';
const compress = {
  zstd: promisify(zstdCompress),
  gzip: promisify(gzip),
};

export const Config = {
  '~standard': {
    version: 1,
    vendor: name,
    validate(input) {
      const issue = key => ({ issues: [{ path: [key], message: `Invalid ${key}` }] });
      const { origins, paths, algorithm = 'zstd', level = 3, minBytes = 65536, metrics = true } = input ?? {};
      if (!Array.isArray(origins) || !origins.length || !origins.every(s => typeof s === 'string'
        && URL.canParse(s) && /^https?:/.test(s) && new URL(s).origin === s)) return issue('origins');
      if (!Array.isArray(paths) || !paths.length || !paths.every(s => typeof s === 'string' && s.startsWith('/'))) return issue('paths');
      if (!['zstd', 'gzip'].includes(algorithm)) return issue('algorithm');
      if (!Number.isInteger(level) || level < 1 || level > (algorithm === 'gzip' ? 9 : 22)) return issue('level');
      if (!Number.isSafeInteger(minBytes) || minBytes < 0) return issue('minBytes');
      if (typeof metrics !== 'boolean') return issue('metrics');
      return { value: { origins, paths, algorithm, level, minBytes, metrics } };
    },
  },
};

export function apply(ctx, { origins, paths, algorithm, level, minBytes, metrics }) {
  const options = algorithm === 'gzip' ? { level } : { params: { [constants.ZSTD_c_compressionLevel]: level } };
  ctx.effect(() => {
    const original = globalThis.fetch;
    let active = true;
    // Only intercept the SDK's serialized JSON form. Never consume a Request or stream.
    async function compressedFetch(input, init) {
      if (!active || init?.method !== 'POST' || typeof init.body !== 'string'
        || !(typeof input === 'string' || input instanceof URL) || !URL.canParse(input)) return original(input, init);
      const url = new URL(input);
      if (!origins.includes(url.origin) || !paths.includes(url.pathname)) return original(input, init);
      const headers = new Headers(init.headers);
      if (headers.has('content-encoding') || !/^application\/json(?:\s*;|$)/i.test(headers.get('content-type'))) return original(input, init);
      const bytes = Buffer.byteLength(init.body);
      if (bytes < minBytes) return original(input, init);
      init.signal?.throwIfAborted();
      const start = performance.now();
      let body;
      try {
        body = await compress[algorithm](init.body, options);
      } catch (error) {
        ctx.logger.warn(`Request compression failed (${error.code}); sending original JSON`);
        return original(input, init);
      }
      init.signal?.throwIfAborted();
      if (body.length >= bytes) return original(input, init);
      headers.delete('content-length');
      headers.set('content-encoding', algorithm);
      if (metrics) console.error(`[${name}] encoding=${algorithm} request_body_bytes=${bytes} request_wire_body_bytes=${body.length} request_compression_seconds=${((performance.now() - start) / 1000).toFixed(6)}`);
      // Never replay a POST after a transport or server error.
      return original(input, { ...init, headers, body });
    }
    globalThis.fetch = compressedFetch;
    if (metrics) console.error(`[${name}] enabled: ${algorithm} level ${level}`);
    return () => {
      active = false;
      if (globalThis.fetch === compressedFetch) globalThis.fetch = original;
    };
  });
}
