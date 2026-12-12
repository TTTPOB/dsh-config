import { readFileSync, statSync } from 'node:fs';

export const SLOTS = {
  team: ['TEAM_POLICY', 1],
  'ptc-strings': ['TOOLS_SDK', 1],
  runtime: ['TOOLS_SDK', 2, { name: 'dsh-config:runtime-tooling-guidance', text: '## Runtime tooling', interpolate: false }],
  provider: ['DEPLOYMENT_PERSONA_SUFFIX', 1],
};
export const slotMarker = slot => `prompt-rules:slot:${slot}`;
const domains = {
  provider: null, model: null, role: ['root', 'child'], executor: ['native', 'ptc'],
  ptcLanguage: ['typescript', 'python'], tsSdk: [true, false],
  canReportToParent: [true, false], teamEnabled: [true, false], approvalNever: [true, false], backgroundJobs: [true, false],
  sdk: [true, false], hasTools: [true, false], grepRegex: [true, false], notifications: [true, false],
};
const toolKeys = ['toolsPresent', 'toolsAbsent'];
const ops = ['add', 'drop', 'replace'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => typeof value === 'string' && value.length > 0;
const list = value => Array.isArray(value) ? value : [value];
const openKeys = ['provider', 'model'];
const enumKeys = ['role', 'executor', 'ptcLanguage'];
const exclusions = value => object(value) ? list(value.not) : [];
const allows = (condition, value) => condition === undefined || (object(condition)
  ? !exclusions(condition).includes(value) : list(condition).includes(value));
const validOpen = value => (!object(value) || (Object.keys(value).length === 1 && Object.hasOwn(value, 'not')))
  && (object(value) ? list(value.not) : list(value)).length > 0
  && (object(value) ? list(value.not) : list(value)).every(string);
const fileUrl = (file, root) => new URL(file, root);
const fail = (rule, message) => { throw new Error(`prompt-rules: ${rule?.id ?? '<missing id>'}: ${message}`); };
const defaultRoot = new URL('./', import.meta.url);

export function validateRules(rules, { literal = false, root = defaultRoot } = {}) {
  if (!Array.isArray(rules)) throw new Error('prompt-rules: expected a rules array');
  const ids = new Set();
  for (const rule of rules) {
    if (!object(rule) || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(rule.id) || !string(rule.id)) fail(rule, 'expected a kebab-case id');
    if (ids.has(rule.id)) fail(rule, 'duplicate id');
    ids.add(rule.id);
    if (Object.keys(rule).some(key => !['id', 'when', 'target', 'slot', 'match', ...ops].includes(key))) fail(rule, 'unknown rule key');
    const description = /^ptc-ts-description:[^\s]+$/.test(rule.target);
    if (!string(rule.target) || !(description || /^(section|context):[^\s]+$/.test(rule.target))) fail(rule, 'invalid target');
    const operations = ops.filter(key => Object.hasOwn(rule, key));
    if (operations.length !== 1) fail(rule, 'expected exactly one operation');
    const [op] = operations;
    if (rule.target.startsWith('context:') && op !== 'drop') fail(rule, 'context targets support only drop');
    if (op === 'add' ? !Object.hasOwn(SLOTS, rule.slot) : Object.hasOwn(rule, 'slot')) fail(rule, 'add requires a known slot; other operations cannot use slot');
    if (Object.hasOwn(rule, 'match') && (op !== 'replace' || !string(rule.match))) fail(rule, 'match must be nonempty and used only with replace');
    if (description && (op !== 'replace' || !rule.match || rule.when?.tsSdk !== true)) fail(rule, 'SDK description requires match/replace and tsSdk: true');
    if (op === 'drop') {
      if (rule.drop !== true) fail(rule, 'drop must be true');
    } else {
      const text = rule[op];
      if (typeof text !== 'string' && (literal || typeof text !== 'function')) {
        if (literal || !object(text) || Object.keys(text).length !== 1 || !string(text.file)
          || !/^text\/(?:[\w-]+\/)*[\w.-]+\.md$/.test(text.file)) fail(rule, 'invalid text');
        if (!statSync(fileUrl(text.file, root), { throwIfNoEntry: false })?.isFile()) fail(rule, `missing text file ${text.file}`);
      }
    }
    if (rule.when === undefined || (!literal && typeof rule.when === 'function')) continue;
    if (!object(rule.when)) fail(rule, 'invalid when');
    for (const [key, value] of Object.entries(rule.when)) {
      if (toolKeys.includes(key)) {
        if (!Array.isArray(value) || !value.every(string)) fail(rule, `${key} must be a string array`);
      } else if (!Object.hasOwn(domains, key)) {
        fail(rule, `unknown fact ${key}`);
      } else if (openKeys.includes(key) ? !validOpen(value) : enumKeys.includes(key)
        ? !list(value).length || !list(value).every(entry => domains[key].includes(entry)) : !domains[key].includes(value)) {
        fail(rule, `invalid fact ${key}`);
      }
    }
    if (rule.when.toolsPresent?.some(tool => rule.when.toolsAbsent?.includes(tool))) fail(rule, 'contradictory tool conditions');
  }
}

function witness(a, b) {
  if (typeof a === 'function' || typeof b === 'function') return 'function predicate requires exclusive target';
  const facts = {};
  for (const [key, domain] of Object.entries(domains)) {
    const left = a?.[key], right = b?.[key];
    const inclusive = [left, right].find(value => value !== undefined && !object(value));
    let fresh = '<any>';
    const excluded = [...exclusions(left), ...exclusions(right)];
    while (excluded.includes(fresh)) fresh += '_';
    const values = inclusive !== undefined ? list(inclusive) : domain ?? [fresh];
    const allowed = values.filter(value => allows(left, value) && allows(right, value));
    if (!allowed.length) return;
    facts[key] = allowed[0];
  }
  const present = [...new Set([...(a?.toolsPresent ?? []), ...(b?.toolsPresent ?? [])])];
  const absent = [...new Set([...(a?.toolsAbsent ?? []), ...(b?.toolsAbsent ?? [])])];
  if (present.some(tool => absent.includes(tool))) return;
  return JSON.stringify({ ...facts, toolsPresent: present, toolsAbsent: absent });
}

const sdkSection = rule => rule.target === 'section:tools:sdk';
export function lintRules(rules, options) {
  validateRules(rules, options);
  for (const [i, a] of rules.entries()) for (const b of rules.slice(i + 1)) {
    if (a.target !== b.target && !(sdkSection(a) && b.target.startsWith('ptc-ts-description:'))
      && !(sdkSection(b) && a.target.startsWith('ptc-ts-description:'))) continue;
    const overlap = witness(a.when, b.when);
    if (overlap) fail(a, `conflicts with ${b.id} (witness: ${overlap})`);
  }
  return rules;
}

export function matches(when, facts) {
  if (typeof when === 'function') return when(facts);
  return Object.entries(when ?? {}).every(([key, value]) => key === 'toolsPresent'
    ? value.every(tool => facts.toolsPresent.includes(tool)) : key === 'toolsAbsent'
      ? value.every(tool => !facts.toolsPresent.includes(tool)) : allows(value, facts[key]));
}

function substitute(text, match, replacement, rule) {
  if (match === undefined) return replacement;
  const start = text.indexOf(match);
  if (start < 0 || text.indexOf(match, start + 1) >= 0) fail(rule, 'drift: expected exactly one match');
  return text.slice(0, start) + replacement + text.slice(start + match.length);
}

function rewriteDescription(text, binding, replacement, rule) {
  if (!text.trim()) return text;
  const args = /^interface ToolArgsMap (?:\{\}[ \t]*\r?$|\{\r?\n([\s\S]*?)^\})/m.exec(text);
  if (!args) fail(rule, 'drift: cannot locate TypeScript ToolArgsMap');
  if (!args[1]) return text;
  const offset = args.index + args[0].indexOf('\n') + 1;
  const members = /^  (?:(\/\*\*[^]*?\*\/)[ \t]*\r?\n  )?("(?:[^"\\]|\\.)*"|[$\w-]+): /gm;
  for (const member of args[1].matchAll(members)) {
    const name = member[2].startsWith('"') ? JSON.parse(member[2]) : member[2];
    if (name !== binding) continue;
    if (!member[1]) fail(rule, 'drift: binding has no JSDoc');
    const start = offset + member.index + 2;
    return text.slice(0, start) + substitute(member[1], rule.match, replacement, rule) + text.slice(start + member[1].length);
  }
  return text;
}

export function applyRules(presentation, facts, rules, { root = defaultRoot, helpers = {} } = {}) {
  const sections = new Map(presentation.sections.map(part => [part.name, part]));
  const contexts = new Map(presentation.contexts.map(part => [part.name, part]));
  const additions = new Map();
  for (const rule of rules) {
    if (!matches(rule.when, facts)) continue;
    const separator = rule.target.indexOf(':');
    const kind = rule.target.slice(0, separator), name = rule.target.slice(separator + 1);
    const description = kind === 'ptc-ts-description';
    const parts = kind === 'context' ? contexts : sections;
    const key = description ? 'tools:sdk' : name;
    const part = parts.get(key);
    if (!('add' in rule) && !part) continue;
    if (rule.drop) {
      // Core restores required registered contexts at request admission.
      parts.delete(key);
      continue;
    }
    const source = rule.add ?? rule.replace;
    const text = typeof source === 'string' ? source : typeof source === 'function'
      ? source(facts, { ...helpers, original: part?.text }) : readFileSync(fileUrl(source.file, root), 'utf8').replace(/\n$/, '');
    if ('add' in rule) {
      if (part) fail(rule, 'add target is already present');
      if (!additions.has(rule.slot)) additions.set(rule.slot, []);
      if (text) additions.get(rule.slot).push({ name, text, interpolate: false });
    } else {
      parts.set(key, { ...part, text: description ? rewriteDescription(part.text, name, text, rule)
        : substitute(part.text, rule.match, text, rule) });
    }
  }
  return {
    ...presentation,
    sections: [...sections.values()].flatMap(part => {
      if (!part.name.startsWith(slotMarker(''))) return [part];
      const slot = part.name.slice(slotMarker('').length);
      const items = additions.get(slot);
      if (!items?.length) return [];
      const heading = SLOTS[slot][2];
      // RC1 sorts the result again by order, then name. Keep this slot inside
      // [marker, marker + 1) so lexical names cannot reorder the guidance.
      const rows = heading ? [heading, ...items] : items;
      return rows.map((row, index) => ({ ...row, order: part.order + index / rows.length }));
    }),
    contexts: [...contexts.values()],
  };
}
