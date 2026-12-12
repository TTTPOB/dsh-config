import { slotMarker } from './engine.mjs';
import { decisions } from './rules/agy.mjs';

export const DEFAULT_AGY_PROMPT_DIR = new URL('../agy-gateway/prompt/', import.meta.url);

export function unlistedSections(sections) {
  return [...new Set(sections.map(({ name }) => name).filter(name => !name.startsWith(slotMarker('')) && !decisions.has(name)))];
}

export async function loadAgyProfile(dir) {
  const { loadTemplate, loadSections, renderUnits } = await import(new URL('../prompt.mjs', dir));
  const [template, manifest] = await Promise.all([
    loadTemplate(new URL('template.md', dir)), loadSections(new URL('sections.json', dir)),
  ]);
  const sdk = manifest.get('tools:sdk');
  if (!sdk) throw new Error('prompt-rules: agy manifest has no tools:sdk entry');
  return { template, sdk, renderUnits };
}

export function projectAgy(assembly, { template, sdk, renderUnits }, warn, observe) {
  for (const name of unlistedSections(assembly.sections)) warn(name);
  const sections = [{ name: 'agy-gateway:tool-use', order: assembly.sections[0].order, interpolate: false, text: template }];
  for (const part of assembly.sections) {
    if (part.name.startsWith(slotMarker('')) || decisions.get(part.name) === 'passthrough') sections.push(part);
    else if (decisions.get(part.name) === 'keep') {
      sections.push({ ...part, interpolate: false, text: renderUnits(sdk, part.text, observe) });
    }
  }
  return { ...assembly, sections, contexts: [] };
}
