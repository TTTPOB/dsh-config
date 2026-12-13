import { randomUUID } from 'node:crypto';

export const name = 'grep-escape-reminder';
export const inject = ['tools'];

function advice(exec, result) {
  const { pattern, include } = exec.arguments ?? {};
  if (result.isError && typeof include === 'string' && include.startsWith('!')) {
    return 'grep include accepts one positive glob, not ! exclusions. Use a positive glob or omit include and filter the returned paths.';
  }
  let reason;
  if (typeof pattern === 'string' && pattern.includes('\u0008')) {
    reason = 'grep received a backspace (U+0008), not a word boundary. Even nonempty results may miss matches.';
  } else if (result.isError) {
    const error = result.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (/regex parse error/.test(error) && /unclosed group|unclosed character class|repetition quantifier expects a valid decimal/.test(error)) {
      reason = 'Check for an unmatched delimiter or a lost regex escape in the grep pattern.';
    }
  }
  if (!reason) return;
  return reason + (exec.parent === undefined
    ? ' Preserve regex backslashes when encoding JSON; double each backslash in a JSON string.'
    : ' In TypeScript run_code, use raw text, e.g.\nawait tools.grep({ pattern: @<<REGEX\n\\bopenSource\\(\nREGEX\n})\nIn Python use a raw string.');
}

export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (exec.name !== 'grep' || decision.kind !== 'accept') return decision;
    const text = advice(exec, result);
    if (!text) return decision;
    const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: name } };
    return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), message] };
  });
}
