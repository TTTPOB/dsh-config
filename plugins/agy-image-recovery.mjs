import { createHash } from 'node:crypto';

export const name = 'agy-image-recovery';
export const inject = ['agents', 'sessions', 'llm', 'attachments'];

const marker = 'AGY_IMAGE_REPAIR_V1:';
const required = 'image_repair_required';
const unavailable = 'image_repair_unavailable';

// Pi renders response.failed as "code: message" and HTTP 422 as a provider-prefixed SDK error.
// undefined delegates unrelated errors; null stops an unsafe or malformed repair without retry.
export function parseImageRepair(message) {
  if (typeof message !== 'string') return;
  let body;
  if (message.startsWith(`${unavailable}:`)) return null;
  if (message.startsWith(`${required}:`)) {
    if (!message.startsWith(`${required}: `)) return null;
    body = message.slice(required.length + 2);
  } else {
    const prefix = /^[^\r\n]+ API error \(422\): /.exec(message);
    if (!prefix) return;
    let error;
    try {
      error = JSON.parse(message.slice(prefix[0].length));
    } catch {
      return;
    }
    if (error?.code === unavailable) return null;
    if (error?.code !== required) return;
    if (error.type !== 'invalid_request_error') return null;
    body = error.message;
  }
  if (typeof body !== 'string' || !body.startsWith(marker)) return null;
  let value;
  try {
    value = JSON.parse(body.slice(marker.length));
  } catch {
    return null;
  }
  if (!value || Object.keys(value).length !== 3 || !Number.isSafeInteger(value.count)
    || !Array.isArray(value.indexes) || !value.indexes.length || value.indexes.length > 63
    || value.indexes.some((n, i, all) => !Number.isSafeInteger(n) || n < 0 || n >= value.count || (i && n <= all[i - 1]))
    || typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256)) return null;
  return value;
}

function locate(session, repair) {
  let retained = 0;
  const targets = [];
  const selected = [];
  for (const seq of session.surface.nodes) {
    const event = session.eventAt(seq);
    if (event.type !== 'user/message' && event.type !== 'tool/result') continue;
    let imageIndex = 0;
    const imageIndexes = [];
    for (const block of session.deriveEventMessage(event).content) {
      if (block.type !== 'image') continue;
      // Native indexes include offloaded images; the gateway ordinal excludes them.
      const index = imageIndex++;
      if (block.offloaded) continue;
      if (retained === repair.indexes[selected.length]) {
        imageIndexes.push(index);
        selected.push({ ordinal: retained, ref: block.attachment });
      }
      retained++;
    }
    if (imageIndexes.length) targets.push({ seq, imageIndexes });
  }
  if (retained === repair.count && selected.length === repair.indexes.length) return { targets, selected };
}

export function apply(ctx, config) {
  if (!Array.isArray(config?.providers) || config.providers.some(p => typeof p !== 'string' || !p.trim())) {
    throw new Error(`${name}: configure an explicit providers array`);
  }
  const providers = new Set(config.providers);
  const attempts = new WeakMap();
  const repairs = new WeakMap();
  // The loop has frozen the request at start. Appends change length; replacements and
  // message projections advance contentGeneration. Only scan images on a repair.
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type !== 'start') return;
    const { session } = agent;
    const route = session.requestHeader()?.config;
    attempts.delete(agent);
    if (!route?.model || !providers.has(route.provider)) return;
    attempts.set(agent, {
      turn: frame.turn, step: frame.step, provider: route.provider, model: route.model,
      generation: session.surface.contentGeneration, length: session.surface.nodes.length,
    });
  });
  ctx.on('agent/request-error', async ({ agent, turn, step, provider, failure, signal }, next) => {
    if (!providers.has(provider)) return next();
    const repair = parseImageRepair(failure.message);
    if (repair === undefined) return next();
    const attempt = attempts.get(agent);
    attempts.delete(agent);
    if (!repair || !attempt || attempt.turn !== turn || attempt.step !== step || attempt.provider !== provider) return;
    const previous = repairs.get(agent);
    if (previous && previous.turn === turn && previous.step === step) return;
    const { session } = agent;
    const current = () => {
      const route = session.requestHeader()?.config;
      return !signal.aborted && !attempts.has(agent) && route?.provider === provider && route.model === attempt.model
        && session.surface.contentGeneration === attempt.generation && session.surface.nodes.length === attempt.length
        && ctx.sessions.messageProjections.some(p => p.type === 'image/offload');
    };
    if (!current()) return;
    try {
      const match = locate(session, repair);
      if (!match) return;
      const digest = createHash('sha256');
      for (const { ordinal, ref } of match.selected) {
        const target = ctx.llm.imageRequestTarget(provider, attempt.model, ref);
        const image = await ctx.attachments.readImageRequest(ref, target, signal);
        if (!current()) return;
        const hash = createHash('sha256').update(image.data).digest('hex');
        digest.update(`${ordinal}:${image.mediaType}:${hash}\n`, 'ascii');
      }
      if (digest.digest('hex') !== repair.sha256) return;
      session.append('image/offload', { targets: match.targets });
    } catch {
      if (!signal.aborted) ctx.logger.warn(`${name}: request image verification or offload failed`);
      return;
    }
    repairs.set(agent, { turn, step });
    return { kind: 'retry' };
  }, { prepend: true });
}
