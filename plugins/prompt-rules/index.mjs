import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyRules, lintRules, SLOTS, slotMarker } from './engine.mjs';
import { computeFacts } from './facts.mjs';
import { DEFAULT_AGY_PROMPT_DIR, loadAgyProfile, projectAgy } from './agy.mjs';
import { provider as agyProvider } from './rules/agy.mjs';
import builtins from './rules/index.mjs';

export const name = 'prompt-rules';
export const inject = ['systemPrompt', 'tools'];

export const Config = {
  '~standard': {
    version: 1,
    vendor: name,
    validate(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)
        || Object.keys(input).some(key => !['rules', 'agyPromptDir'].includes(key))
        || (input.agyPromptDir !== undefined && (typeof input.agyPromptDir !== 'string' || !isAbsolute(input.agyPromptDir)))) {
        return { issues: [{ message: 'Expected optional literal rules and an absolute agyPromptDir' }] };
      }
      try {
        lintRules(input.rules === undefined ? [] : input.rules, { literal: true });
      } catch (error) {
        return { issues: [{ message: error.message }] };
      }
      return { value: input };
    },
  },
};

export function apply(ctx, config = {}) {
  const machine = config.rules ?? [];
  lintRules(machine, { literal: true });
  const rules = lintRules([...builtins, ...machine]);
  const agyDir = config.agyPromptDir ? pathToFileURL(join(config.agyPromptDir, './') + '/') : DEFAULT_AGY_PROMPT_DIR;
  const warned = new Set();
  const counters = new Map();
  let agyProfile;
  function warn(section) {
    if (warned.has(section)) return;
    warned.add(section);
    ctx.logger.warn(`prompt-rules: dropping unlisted agy section ${JSON.stringify(section)}`);
  }
  function observe(metric, delta, binding) {
    const key = binding === undefined ? metric : `${metric}{name=${JSON.stringify(binding)}}`;
    const count = (counters.get(key) ?? 0) + delta;
    counters.set(key, count);
    ctx.logger.info(`${key}=${count}`);
  }

  // Assembled sections omit order numbers. Empty registry markers locate the
  // slots without needing private registry state or evaluating facts twice.
  const slots = new Set(rules.filter(rule => 'add' in rule).map(rule => rule.slot));
  for (const slot of slots) {
    const [anchor, offset] = SLOTS[slot];
    const order = ctx.systemPrompt.getSectionOrder(anchor) + offset;
    ctx.effect(() => ctx.systemPrompt.section({ name: slotMarker(slot), order, text: '', interpolate: false }));
  }
  ctx.on('system-prompt/assemble', async (_draft, context, next) => {
    const source = await next();
    const facts = computeFacts(ctx, context, source);
    if (facts.provider !== agyProvider) return applyRules(source, facts, rules);
    if (!facts.tsSdk) throw new Error('agy-gateway supports only TypeScript PTC');
    agyProfile ??= loadAgyProfile(agyDir);
    const projected = projectAgy(source, await agyProfile, warn, observe);
    const approved = applyRules(projected, facts, rules);
    approved.sections = approved.sections.map(section => ({ ...section, interpolate: false }));
    const sessionId = context.agent?.session.id;
    if (sessionId) {
      const text = approved.sections.map(section => section.text).filter(Boolean).join('\n\n');
      ctx.emit('prompt-rules/agy-approved', sessionId, text);
    }
    return approved;
  });
}
