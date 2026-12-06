import { randomUUID } from 'node:crypto';

export const name = 'agy-interrupt-guard';
export const inject = ['agents', 'sessions'];

const TARGET_PROVIDER = 'agy-gateway';
const MESSAGES = {
  interrupted: 'Your previous response stopped after the tool results above were returned. Those tool calls already ran and their results are above. Continue the task from those results; do not repeat the calls.',
  empty_thinking: 'Your previous response contained only thinking, with no text and no tool call. Continue the task: reply with text or make the next tool call.',
};

const hasOnly = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const issue = (path, message) => ({ issues: [{ path, message }] });

export const Config = {
  '~standard': {
    version: 1,
    vendor: name,
    validate(input) {
      if (!hasOnly(input, ['maxPerTurn'])) {
        return issue([], 'Expected an object with optional maxPerTurn');
      }
      const { maxPerTurn = 2 } = input;
      if (!positiveInt(maxPerTurn)) {
        return issue(['maxPerTurn'], 'Expected a positive integer');
      }
      return { value: { maxPerTurn } };
    },
  },
};

function extractReason(message) {
  if (typeof message !== 'string') return undefined;
  const sse = /^generation_interrupted:\s*reason=([A-Za-z0-9_]+)\b/.exec(message);
  if (sse) return sse[1];
  const http = /^agy-gateway API error \(409\):\s*(\{.*\})$/s.exec(message);
  if (!http) return undefined;
  let body;
  try {
    body = JSON.parse(http[1]);
  } catch {
    return undefined;
  }
  const err = body?.code ? body : body?.error;
  if (err?.code !== 'generation_interrupted' || typeof err.message !== 'string') return undefined;
  return /^reason=([A-Za-z0-9_]+)\b/.exec(err.message)?.[1];
}

export function apply(ctx, config) {
  const retriesBySession = new Map();
  ctx.effect(() => () => retriesBySession.clear());
  ctx.on('session/disposed', ({ id }) => {
    retriesBySession.delete(id);
  });

  ctx.on('agent/request-error', async ({ agent, turn, provider, failure, signal }, next) => {
    if (provider !== TARGET_PROVIDER || signal.aborted) return next();
    const reason = extractReason(failure.message);
    const text = reason && MESSAGES[reason];
    if (!text) return next();

    const id = agent.session.id;
    const previous = retriesBySession.get(id);
    const retries = previous?.turn === turn ? previous.retries : 0;
    if (retries >= config.maxPerTurn) return next();

    agent.session.append('user/message', {
      id: randomUUID(), role: 'user', source: { kind: name },
      content: [{ type: 'text', text }],
    }, { surfaceOp: 'append' });
    retriesBySession.set(id, { turn, retries: retries + 1 });
    return { kind: 'retry' };
  });
}
