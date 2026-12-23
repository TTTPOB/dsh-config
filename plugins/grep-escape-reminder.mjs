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
  if (exec.definition?.parameters.properties?.literal) {
    reason += ' For plain text use literal instead of pattern, e.g. {"literal":["openSource(","close("]}.';
  }
  return reason + (exec.parent === undefined
    ? ' Preserve regex backslashes when encoding JSON; double each backslash in a JSON string.'
    : ' In TypeScript run_code, use raw text, e.g.\nawait tools.grep({ pattern: @<<REGEX\n\\bopenSource\\(\nREGEX\n})\nIn Python use a raw string.');
}

// Only translate literal searches. The built-in tool still validates path,
// include and all other arguments and owns the actual local or remote search.
function translate(args) {
  if (!args || typeof args !== 'object') return;
  if (!Object.hasOwn(args, 'literal')) return Object.hasOwn(args, 'pattern') ? args : undefined;
  if (Object.hasOwn(args, 'pattern')) return;
  const { literal, ...rest } = args;
  const words = Array.isArray(literal) ? literal : [literal];
  if (!words.length || words.some(word => typeof word !== 'string' || !word || /[\0\r\n]/.test(word))) return;
  const pattern = words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return { ...rest, pattern };
}

function withLiteral(base) {
  const { required = [], properties, ...schema } = base.parameters;
  const remaining = required.filter(key => key !== 'pattern');
  const literal = {
    description: 'Exact text, or an array to match any of the strings. Do not regex-escape literals.',
    oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
  };
  return {
    ...base, origin: base,
    description: 'Search file contents with literal (preferred) or pattern (ripgrep regex), not both. '
      + base.description.replace(/^Search file contents with a ripgrep regular expression\.\s*/, ''),
    parameters: { ...schema, properties: { literal, ...properties }, ...(remaining.length ? { required: remaining } : {}) },
    async execute(args, exec) {
      const input = translate(args);
      if (!input) throw new Error('grep requires exactly one of pattern or literal (a nonempty single-line string or a nonempty array of such strings).');
      return base.execute(input, exec);
    },
    isConcurrencySafe: args => base.isConcurrencySafe?.(translate(args)) ?? false,
    presentCall: args => base.presentCall?.(translate(args)),
    presentResult: (args, result) => base.presentResult?.(translate(args), result),
  };
}

function install(scope) {
  const registrations = new Map();
  function attach(agent) {
    if (registrations.has(agent)) return;
    // Resolve after preset restrictions, including PTC-only bindings. Never
    // introduce grep to an agent where it is absent or already extended.
    const base = scope.progressiveTools.definitions(agent).find(tool => tool.name === 'grep');
    if (!base?.parameters.properties?.pattern || base.parameters.properties.literal) return;
    registrations.set(agent, agent.ctx.tools.register(withLiteral(base)));
  }
  scope.on('agent/created', ({ agent }) => attach(agent));
  scope.on('agent/disposed', ({ agent }) => { registrations.delete(agent); });
  scope.effect(() => () => {
    for (const dispose of registrations.values()) dispose();
    registrations.clear();
  });
  for (const agent of scope.agents.list()) attach(agent);
}

export function apply(ctx) {
  ctx.inject(['agents', 'progressiveTools'], install);
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (exec.name !== 'grep' || decision.kind !== 'accept') return decision;
    const text = advice(exec, result);
    if (!text) return decision;
    const message = { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: name } };
    return { ...decision, additionalContexts: [...(decision.additionalContexts ?? []), message] };
  });
}
