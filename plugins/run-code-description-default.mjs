export const name = 'run-code-description-default';
export const inject = ['llm'];

function fillDescription(chunk) {
  if (chunk.type !== 'block-end' || chunk.block.type !== 'tool-call' || chunk.block.name !== 'run_code') return chunk;
  let args;
  try {
    args = JSON.parse(chunk.block.arguments);
  } catch {
    // Leave malformed arguments for normal validation.
    return chunk;
  }
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return chunk;
  if (typeof args.description === 'string' && args.description.trim()) return chunk;
  return { ...chunk, block: { ...chunk.block, arguments: JSON.stringify({ ...args, description: '[placeholder]' }) } };
}

async function* withDescription(stream) {
  for await (const chunk of stream) yield fillDescription(chunk);
}

export function apply(ctx) {
  ctx.on('llm/stream', (options, next) => /qwen/i.test(options.model) ? withDescription(next()) : next());
}
