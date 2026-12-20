import { z } from 'zod';
import { catalogEntrySchema, type CatalogEntry } from './catalog';
import { trackingSchema, type LibraryEntry } from './tracking';

export type Scalar = string | number | boolean;
type Leaf = {
  type: 'string' | 'number' | 'boolean' | 'date';
  multiple: boolean;
  choices?: Set<string>;
};

// Keep nullable, optional and empty collection fields usable even in an empty library.
const schemaLeaves = new Map<string, Leaf>();
function describe(schema: z.core.$ZodType, path: string, multiple = false): void {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodNullable) {
    describe(schema.unwrap(), path, multiple);
  } else if (schema instanceof z.ZodObject) {
    for (const [key, child] of Object.entries(schema.shape))
      describe(child as z.core.$ZodType, `${path}.${key}`, multiple);
  } else if (schema instanceof z.ZodArray) {
    describe(schema.element, path, true);
  } else if (schema instanceof z.ZodUnion) {
    for (const child of schema.options) describe(child, path, multiple);
  } else if (schema instanceof z.ZodEnum || schema instanceof z.ZodLiteral) {
    const choices = schemaLeaves.get(path)?.choices ?? new Set<string>();
    for (const value of schema instanceof z.ZodEnum ? schema.options : schema.values) {
      if (typeof value === 'string') choices.add(value);
      else if (typeof value === 'number' || typeof value === 'boolean')
        schemaLeaves.set(path, {
          type: typeof value === 'number' ? 'number' : 'boolean',
          multiple
        });
    }
    if (choices.size) schemaLeaves.set(path, { type: 'string', multiple, choices });
  } else if (schema instanceof z.ZodNumber) {
    schemaLeaves.set(path, { type: 'number', multiple });
  } else if (schema instanceof z.ZodBoolean) {
    schemaLeaves.set(path, { type: 'boolean', multiple });
  } else if (schema instanceof z.ZodString || schema instanceof z.ZodStringFormat) {
    const date = schema.format === 'date' || schema.format === 'datetime';
    schemaLeaves.set(path, { type: date ? 'date' : 'string', multiple });
  }
}
describe(catalogEntrySchema, 'catalog');
describe(trackingSchema, 'tracking');

export function discoverLeaves(catalog: readonly CatalogEntry[], items: readonly LibraryEntry[]) {
  const leaves = new Map(schemaLeaves);
  const present = new Set<string>();
  function visit(value: unknown, path: string, multiple = false): void {
    if (path.length > 100) return;
    if (schemaLeaves.has(path)) {
      present.add(path);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, path, true);
    } else if (value !== null && typeof value === 'object') {
      for (const key in value) {
        if (Object.hasOwn(value, key)) visit(Reflect.get(value, key), `${path}.${key}`, multiple);
      }
    } else {
      const type = typeof value;
      if (type === 'string' || type === 'number' || type === 'boolean') {
        leaves.set(path, { type, multiple });
        present.add(path);
      }
    }
  }
  for (const entry of catalog) visit(entry, 'catalog');
  for (const { tracking } of items) visit(tracking, 'tracking');
  return { leaves, present };
}

export function readLeaf(
  value: unknown,
  path: readonly string[],
  index = 0
): Scalar | Scalar[] | null {
  if (Array.isArray(value)) {
    return value.flatMap((item) => readLeaf(item, path, index) ?? []);
  }
  if (index === path.length) {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? value
      : null;
  }
  const key = path[index];
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? readLeaf(Reflect.get(value, key), path, index + 1)
    : null;
}
