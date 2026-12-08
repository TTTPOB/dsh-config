import type { Schema } from './types.ts';

const keywords = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
]);

/** Retain DSH-supported keywords and convert disjoint scalar unions without weakening them. */
export function normalizeSchema(input: Schema, describe: (text: string) => string): Schema {
  const output: Schema = {};
  for (const [key, value] of Object.entries(input)) {
    if (key === 'anyOf') {
      const branches = value as Schema[];
      const types = branches.map(branch => branch.type);
      if (types.some(type => !['string', 'number', 'boolean', 'null'].includes(type ?? ''))
        || new Set(types).size !== types.length)
        throw new Error('Office catalog anyOf cannot be converted to disjoint oneOf');
      output.oneOf = branches.map(branch => normalizeSchema(branch, describe));
    } else if (!keywords.has(key)) {
      continue;
    } else if (key === 'properties') {
      output.properties = Object.fromEntries(Object.entries(value as Record<string, Schema>)
        .map(([name, schema]) => [name, normalizeSchema(schema, describe)]));
    } else if (key === 'oneOf') {
      output.oneOf = (value as Schema[]).map(schema => normalizeSchema(schema, describe));
    } else if (key === 'items') {
      output.items = normalizeSchema(value as Schema, describe);
    } else if (key === 'additionalProperties' && typeof value !== 'boolean') {
      throw new Error('Office catalog schema-valued additionalProperties is not supported by DSH');
    } else {
      output[key] = key === 'description' ? describe(value as string) : value;
    }
  }
  return output;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const arrB = b as unknown[];
    return a.length === arrB.length && a.every((v, i) => deepEqual(v, arrB[i]));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  return keysA.length === keysB.length && keysA.every(k => Object.prototype.hasOwnProperty.call(objB, k) && deepEqual(objA[k], objB[k]));
}

export function stripDescriptions(schema: Schema): Schema {
  const output: Schema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'description') continue;
    if (key === 'properties') {
      output.properties = Object.fromEntries(
        Object.entries(value as Record<string, Schema>).map(([k, v]) => [k, stripDescriptions(v)])
      );
    } else if (key === 'oneOf') {
      output.oneOf = (value as Schema[]).map(stripDescriptions);
    } else if (key === 'items') {
      output.items = stripDescriptions(value as Schema);
    } else {
      output[key] = value;
    }
  }
  return output;
}

/** Strip repeated property descriptions in later oneOf branches when identical to an earlier branch. */
export function dedupeOneOfDescriptions(schema: Schema): Schema {
  const output: Schema = { ...schema };
  if (output.properties) {
    output.properties = Object.fromEntries(
      Object.entries(output.properties).map(([k, v]) => [k, dedupeOneOfDescriptions(v)])
    );
  }
  if (output.items) {
    output.items = dedupeOneOfDescriptions(output.items);
  }
  if (output.oneOf) {
    const branches = output.oneOf.map(dedupeOneOfDescriptions);
    for (let i = 1; i < branches.length; i++) {
      const branch = branches[i];
      if (!branch.properties) continue;
      let nextProps: Record<string, Schema> | undefined;
      for (const [propName, propSchema] of Object.entries(branch.properties)) {
        const hasEarlierMatch = branches.slice(0, i).some(
          earlier => earlier.properties && Object.prototype.hasOwnProperty.call(earlier.properties, propName)
            && deepEqual(earlier.properties[propName], propSchema)
        );
        if (hasEarlierMatch) {
          nextProps ??= { ...branch.properties };
          nextProps[propName] = stripDescriptions(propSchema);
        }
      }
      if (nextProps) branches[i] = { ...branch, properties: nextProps };
    }
    output.oneOf = branches;
  }
  return output;
}

/** Resolve only whole raw tool-name references, leaving already-qualified names untouched. */
export function qualifyDescriptions(prefix: string, clientNames: string[]) {
  const names = new Set(clientNames);
  return (text: string) => text.replace(/\b[A-Za-z][A-Za-z0-9_]*\b/g,
    name => names.has(name) ? prefix + name : name);
}
