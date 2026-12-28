import { z } from 'zod';
import { catalogEntrySchema, type CatalogEntry } from './catalog';
import { customFieldApplies, type CustomFieldDefinition } from './custom-fields';
import {
  genericStatusLabels,
  movieStatusLabels,
  priorities,
  trackingSchema,
  type LibraryEntry,
  type Tracking,
  type TrackingStatus
} from './tracking';
import type { SeriesRollup } from './tv';

export type Scalar = string | number | boolean;

type Leaf = {
  type: 'string' | 'number' | 'boolean' | 'date';
  multiple: boolean;
  choices?: Set<string>;
};

export type ExplorerFilterPredicate = {
  kind: 'predicate';
  fieldId: string;
  operator: string;
  value: string | number | boolean | string[] | null;
};

export type ExplorerFilterGroup = {
  kind: 'group';
  op: 'all' | 'any' | 'none';
  children: ExplorerFilterNode[];
};

export type ExplorerFilterNode = ExplorerFilterGroup | ExplorerFilterPredicate;

export type ExplorerSortRule = {
  fieldId: string;
  direction: 'asc' | 'desc';
  missing: 'first' | 'last';
};

export type ExplorerGroupRule = {
  fieldId: string;
  direction: 'asc' | 'desc';
  bucket?: 'year' | 'month' | 'decade' | 'initial';
  width?: number;
};

type Option = { value: string; label: string };
export type ExplorerFieldCategory = 'catalog' | 'tracking' | 'ownership' | 'derived' | 'custom';
export type ExplorerFieldContext = {
  entry: CatalogEntry;
  tracking: Tracking | null;
  rollups: ReadonlyMap<string, SeriesRollup>;
  childRollupStatus: ReadonlyMap<string, TrackingStatus | 'caught-up'>;
  library: boolean;
  ownedEditionIds: ReadonlySet<string>;
};
export type ExplorerFieldValue = Scalar | Scalar[] | null;
export type ExplorerField = {
  id: string;
  label: string;
  category: ExplorerFieldCategory;
  cliFlag: string;
  cliAliases?: readonly string[];
  type: 'string' | 'number' | 'date' | 'boolean';
  operators: readonly {
    id: string;
    label: string;
    valueType: 'string' | 'number' | 'boolean' | 'strings' | 'none';
    matches?: (actual: ExplorerFieldValue, value: ExplorerFilterPredicate['value']) => boolean;
  }[];
  sortable: boolean;
  options?: readonly Option[];
  quick?: readonly Option[];
  suggestions?: readonly Option[];
  present?: boolean;
  unit?: string;
  currency?: string;
  getValue: (context: ExplorerFieldContext) => ExplorerFieldValue;
  getSortValue?: (context: ExplorerFieldContext) => ExplorerFieldValue;
  isApplicable?: (context: ExplorerFieldContext) => boolean;
  compareSortValues?: (left: Scalar | Scalar[], right: Scalar | Scalar[]) => number;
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
      if (
        value !== null &&
        value !== undefined &&
        value !== '' &&
        (!Array.isArray(value) || value.length > 0)
      ) {
        present.add(path);
      }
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

export function compareDecimals(left: string, right: string): number {
  const parts = (value: string) => {
    const negative = value.startsWith('-');
    const [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.');
    return {
      negative,
      whole: whole!.replace(/^0+/, '') || '0',
      fraction: fraction.replace(/0+$/, '')
    };
  };
  const a = parts(left);
  const b = parts(right);
  const aNegative = a.negative && (a.whole !== '0' || a.fraction !== '');
  const bNegative = b.negative && (b.whole !== '0' || b.fraction !== '');
  if (aNegative !== bNegative) return aNegative ? -1 : 1;
  const maxFrac = Math.max(a.fraction.length, b.fraction.length);
  const aFrac = a.fraction.padEnd(maxFrac, '0');
  const bFrac = b.fraction.padEnd(maxFrac, '0');
  const order =
    a.whole.length - b.whole.length ||
    (a.whole < b.whole ? -1 : a.whole > b.whole ? 1 : 0) ||
    (aFrac < bFrac ? -1 : aFrac > bFrac ? 1 : 0);
  return aNegative ? -order : order;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export function compareValues(left: Scalar | Scalar[], right: Scalar | Scalar[]): number {
  if (Array.isArray(left) || Array.isArray(right)) {
    const a = Array.isArray(left) ? left : [left];
    const b = Array.isArray(right) ? right : [right];
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const order = compareValues(a[i], b[i]);
      if (order) return order;
    }
    return a.length - b.length;
  }
  return typeof left === 'string' && typeof right === 'string'
    ? collator.compare(left, right)
    : Number(left) - Number(right);
}

const stringOperators = [
  { id: 'eq', label: 'is', valueType: 'string' },
  { id: 'neq', label: 'is not', valueType: 'string' }
] as const;
const booleanOperators = [
  { id: 'eq', label: 'is', valueType: 'boolean' },
  { id: 'neq', label: 'is not', valueType: 'boolean' }
] as const;
const containsOperators = [
  { id: 'contains', label: 'contains', valueType: 'string' },
  { id: 'not_contains', label: 'does not contain', valueType: 'string' }
] as const;
const orderedOperators = [
  { id: 'gt', label: 'greater than' },
  { id: 'gte', label: 'at least' },
  { id: 'lt', label: 'less than' },
  { id: 'lte', label: 'at most' }
];
const numberOperators = [...stringOperators, ...orderedOperators].map((op) => ({
  ...op,
  valueType: 'number' as const
}));
const textOperators = [...containsOperators, ...stringOperators];
const dateOperators = [
  ...textOperators,
  ...orderedOperators.map((op) => ({
    ...op,
    valueType: 'string' as const
  }))
];

// Existing presets use these short IDs. New leaves keep their full, source-qualified path.
const savedIds = new Map(
  Object.entries({
    'catalog.title': 'title',
    'catalog.format': 'format',
    'tracking.status': 'status',
    'tracking.priority': 'priority',
    'tracking.tags': 'tag',
    'tracking.rating': 'rating',
    'tracking.favourite': 'favourite',
    'tracking.updatedAt': 'recent'
  })
);
const priorityOrder = Object.keys(priorities);
const booleanChoices = [
  { value: 'true', label: 'Yes' },
  { value: 'false', label: 'No' }
];
const humanize = (name: string) =>
  name
    .replace(/[._-]/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/^./, (s) => s.toUpperCase());
const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));
const toKebab = (value: string) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[^a-z0-9-]+/gi, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();

const fieldCliAliases: Readonly<Record<string, readonly string[]>> = {
  tag: ['tags'],
  favourite: ['favorite', 'fav'],
  recent: ['updated-at', 'updated'],
  'catalog.classifications': ['classification'],
  'tracking.notes': ['note']
};

function deriveCliFlagCandidate(id: string, key: string, path: readonly string[]): string {
  if (id !== key) return toKebab(id);
  const [head, ...rest] = path;
  if (head === 'editions' && rest.length) return `edition-${rest.map(toKebab).join('-')}`;
  if (head === 'progress' && rest.length) return `progress-${rest.map(toKebab).join('-')}`;
  if ((head === 'metadata' || head === 'history' || head === 'references') && rest.length) {
    return rest.map(toKebab).join('-');
  }
  return path.map(toKebab).join('-');
}

function allocateCliFlag(
  candidate: string,
  source: string,
  key: string,
  used: Set<string>
): string {
  const full = toKebab(key) || 'field';
  const base = candidate || full;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const prefixed = toKebab(`${source}-${base}`) || full;
  if (!used.has(prefixed)) {
    used.add(prefixed);
    return prefixed;
  }
  if (!used.has(full)) {
    used.add(full);
    return full;
  }
  let suffix = 2;
  while (used.has(`${full}-${suffix}`)) suffix += 1;
  const unique = `${full}-${suffix}`;
  used.add(unique);
  return unique;
}

function countOwnedEditions(entry: CatalogEntry, ownedEditionIds: ReadonlySet<string>): number {
  if (!entry.editions?.length || !ownedEditionIds.size) return 0;
  let count = 0;
  for (const edition of entry.editions) {
    if (ownedEditionIds.has(edition.id.toLowerCase())) count += 1;
  }
  return count;
}

export function discoverExplorerFields(
  catalog: readonly CatalogEntry[],
  items: readonly LibraryEntry[],
  ownedEditionIds: ReadonlySet<string> = new Set(),
  customDefinitions: readonly CustomFieldDefinition[] = [],
  customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>
): ExplorerField[] {
  const fields: ExplorerField[] = [];
  // Reserve built-in ownership/derived flags and aliases so dynamic leaves and custom fields cannot claim them.
  const usedFlags = new Set<string>([
    'owned',
    'owned-editions',
    'tracked',
    ...Object.values(fieldCliAliases).flat()
  ]);
  const { leaves, present } = discoverLeaves(catalog, items);
  for (const [key, { type, multiple, choices }] of leaves) {
    const [source, ...path] = key.split('.');
    const id = savedIds.get(key) ?? key;
    const category: ExplorerFieldCategory = source === 'catalog' ? 'catalog' : 'tracking';
    const cliFlag = allocateCliFlag(deriveCliFlagCandidate(id, key, path), source, key, usedFlags);
    const aliases = fieldCliAliases[id];
    const field: ExplorerField = {
      id,
      label: humanize(id === key ? path.join('.') : id),
      category,
      cliFlag,
      ...(aliases ? { cliAliases: aliases } : {}),
      present: present.has(key),
      type,
      operators:
        type === 'boolean'
          ? booleanOperators
          : type === 'number'
            ? numberOperators
            : type === 'date'
              ? dateOperators
              : choices
                ? stringOperators
                : multiple
                  ? containsOperators
                  : textOperators,
      sortable: true,
      options: choices && Array.from(choices, (value) => ({ value, label: humanize(value) })),
      getValue: ({ entry, tracking }) => readLeaf(source === 'catalog' ? entry : tracking, path)
    };
    if (id === 'format') {
      field.options = [...field.options!, { value: 'tv', label: 'TV' }];
      field.operators = stringOperators.map((op) => ({
        ...op,
        matches: (actual, value) => {
          const match =
            value === 'tv'
              ? actual === 'series' || actual === 'season' || actual === 'episode'
              : actual === value;
          return op.id === 'eq' ? match : !match;
        }
      }));
    } else if (id === 'status') {
      const labels = catalog.some((entry) => entry.format !== 'movie')
        ? genericStatusLabels
        : movieStatusLabels;
      field.options = options({ ...labels, 'caught-up': 'Caught up' });
      field.getValue = ({ entry, tracking, rollups, childRollupStatus, library }) => {
        if (!tracking) return null;
        const primary = rollups.get(entry.id)?.status ?? tracking.status;
        const derived = library && childRollupStatus.get(entry.id);
        return derived && derived !== primary ? [primary, derived] : primary;
      };
    } else if (id === 'priority') {
      field.options = options(priorities);
      field.getSortValue = ({ tracking }) =>
        tracking ? priorityOrder.indexOf(tracking.priority) : null;
    } else if (key === 'tracking.progress.minutes') field.unit = ' min';
    else if (key === 'tracking.progress.pages') field.unit = ' pages';
    else if (key === 'tracking.progress.percentage') field.unit = '%';

    if (type === 'boolean') {
      field.suggestions = booleanChoices;
      if (path.length === 1) field.quick = booleanChoices;
    } else if (field.options) {
      field.suggestions = field.options;
      if (path.length === 1) field.quick = field.options;
    } else if (multiple && type === 'string') {
      const values = new Set<string>();
      const collect = (row: CatalogEntry | Tracking) => {
        const list = readLeaf(row, path);
        if (Array.isArray(list)) {
          for (const value of list) {
            if (typeof value === 'string' && value.length > 0 && value.length <= 200) {
              values.add(value);
            }
          }
        }
      };
      if (source === 'catalog') for (const entry of catalog) collect(entry);
      else for (const { tracking } of items) collect(tracking);
      if (values.size) {
        const distinct = [...values].sort().map((value) => ({ value, label: value }));
        field.suggestions = distinct;
        if (path.length === 1) field.quick = distinct;
      }
    }
    fields.push(field);
  }
  const hasOwnershipData =
    ownedEditionIds.size > 0 || catalog.some((entry) => Boolean(entry.editions?.length));
  fields.push({
    id: 'owned',
    label: 'Owned',
    category: 'ownership',
    cliFlag: 'owned',
    type: 'boolean',
    operators: booleanOperators,
    sortable: true,
    quick: booleanChoices,
    suggestions: booleanChoices,
    present: hasOwnershipData,
    getValue: ({ entry, ownedEditionIds: owned }) => countOwnedEditions(entry, owned) > 0
  });
  fields.push({
    id: 'ownedEditions',
    label: 'Owned editions',
    category: 'ownership',
    cliFlag: 'owned-editions',
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasOwnershipData,
    getValue: ({ entry, ownedEditionIds: owned }) => countOwnedEditions(entry, owned)
  });
  fields.push({
    id: 'tracked',
    label: 'Tracked',
    category: 'derived',
    cliFlag: 'tracked',
    type: 'boolean',
    operators: booleanOperators,
    sortable: true,
    quick: booleanChoices,
    suggestions: booleanChoices,
    present: true,
    getValue: ({ tracking }) => tracking !== null
  });
  const customSlugCounts = new Map<string, number>();
  for (const definition of customDefinitions) {
    const slug = toKebab(definition.label);
    if (slug) customSlugCounts.set(slug, (customSlugCounts.get(slug) ?? 0) + 1);
  }
  for (const definition of customDefinitions) {
    const choices =
      definition.type === 'single-choice' || definition.type === 'multiple-choice'
        ? definition.options.map(({ id, label }) => ({ value: id, label }))
        : undefined;
    const choiceOrder = new Map(choices?.map((option, index) => [option.value, index]));
    const isNumber = definition.type === 'number';
    const isCurrency = definition.type === 'currency';
    const isBoolean = definition.type === 'checkbox';
    const isDate = definition.type === 'date';
    const type = isNumber ? 'number' : isBoolean ? 'boolean' : isDate ? 'date' : 'string';
    const baseOperators = isNumber
      ? numberOperators
      : isCurrency
        ? [
            ...stringOperators,
            ...orderedOperators.map((operator) => ({ ...operator, valueType: 'string' as const }))
          ]
        : isBoolean
          ? booleanOperators
          : isDate
            ? dateOperators
            : choices
              ? stringOperators
              : textOperators;
    const idAlias = `custom-${definition.id}`;
    const rawSlug = toKebab(definition.label);
    const compactId = definition.id.replace(/-/g, '');
    const candidate = !rawSlug
      ? `custom-${compactId.slice(0, 8)}`
      : (customSlugCounts.get(rawSlug) ?? 0) > 1
        ? `${rawSlug}-${compactId.slice(-4)}`
        : rawSlug;
    const cliFlag = allocateCliFlag(candidate, 'custom', idAlias, usedFlags);
    const field: ExplorerField = {
      id: `custom.${definition.id}`,
      label: definition.label,
      category: 'custom',
      cliFlag,
      ...(cliFlag !== idAlias ? { cliAliases: [idAlias] } : {}),
      type,
      operators: [
        ...baseOperators,
        {
          id: 'is_empty',
          label: 'is empty',
          valueType: 'none',
          matches: (actual) => actual === null
        },
        {
          id: 'is_not_empty',
          label: 'is not empty',
          valueType: 'none',
          matches: (actual) => actual !== null
        }
      ],
      sortable: true,
      present: true,
      options: choices,
      suggestions: choices ?? (isBoolean ? booleanChoices : undefined),
      currency: isCurrency ? definition.currency : undefined,
      isApplicable: ({ entry }) => customFieldApplies(definition, entry.format),
      getValue: ({ entry }) =>
        customFieldApplies(definition, entry.format)
          ? (customValues?.get(entry.id)?.get(definition.id) ?? null)
          : null
    };
    if (choices) {
      field.getSortValue = (context) => {
        const value = field.getValue(context);
        if (value === null) return null;
        if (Array.isArray(value))
          return value.map((id) => choiceOrder.get(String(id)) ?? -1).sort((a, b) => a - b);
        return choiceOrder.get(String(value)) ?? -1;
      };
    }
    if (isCurrency) {
      field.compareSortValues = (left, right) => compareDecimals(String(left), String(right));
      field.operators = [
        ...baseOperators.map((operator) => ({
          ...operator,
          matches: (actual: ExplorerFieldValue, value: ExplorerFilterPredicate['value']) => {
            if (actual === null || typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value))
              return false;
            const order = compareDecimals(String(actual), value);
            switch (operator.id) {
              case 'eq':
                return order === 0;
              case 'neq':
                return order !== 0;
              case 'gt':
                return order > 0;
              case 'gte':
                return order >= 0;
              case 'lt':
                return order < 0;
              case 'lte':
                return order <= 0;
              default:
                return false;
            }
          }
        })),
        {
          id: 'is_empty',
          label: 'is empty',
          valueType: 'none',
          matches: (actual) => actual === null
        },
        {
          id: 'is_not_empty',
          label: 'is not empty',
          valueType: 'none',
          matches: (actual) => actual !== null
        }
      ];
    }
    fields.push(field);
  }
  const labels = new Set<string>();
  for (const field of fields) {
    if (labels.has(field.label)) field.label += ` (${field.id})`;
    labels.add(field.label);
  }
  return fields;
}

export const explorerFields: readonly ExplorerField[] = discoverExplorerFields([], []);

export function validPredicate(predicate: ExplorerFilterPredicate, field: ExplorerField): boolean {
  const operator = field.operators.find((item) => item.id === predicate.operator);
  return (
    !!operator &&
    (operator.valueType === 'strings'
      ? Array.isArray(predicate.value)
      : operator.valueType === 'none'
        ? predicate.value === null
        : typeof predicate.value === operator.valueType) &&
    (operator.valueType === 'none' ||
      !field.options ||
      field.options.some((option) => option.value === predicate.value))
  );
}
