import { z } from 'zod';
import { isPart, type CatalogEntry } from './catalog';
import { discoverLeaves, readLeaf, type Scalar } from './explorer-fields';
import { parseQuickFilter } from './explorer-quick-filter';
import { customFieldApplies, type CustomFieldDefinition } from './custom-fields';
import {
  genericStatusLabels,
  groupLibrary,
  movieStatusLabels,
  priorities,
  type LibraryEntry,
  type Tracking,
  type TrackingStatus
} from './tracking';
import { seriesRollup } from './tv';

export const EXPLORER_CONFIG_VERSION = 5 as const;

export const explorerPresetKinds = ['filter', 'display'] as const;
export type ExplorerPresetKind = (typeof explorerPresetKinds)[number];

// Version 2 stored fixed controls instead of field IDs.
const explorerSortValues = ['Recent', 'Rating', 'Priority', 'Title'] as const;
const explorerFormatValues = ['', 'movie', 'tv'] as const;
const explorerStatusValues = ['', 'caught-up', ...Object.keys(genericStatusLabels)] as const;
const explorerPriorityValues = ['', ...Object.keys(priorities)] as const;

export const explorerLayoutValues = ['cards', 'table'] as const;
export type ExplorerLayout = (typeof explorerLayoutValues)[number];

const uuid = z.uuid().toLowerCase();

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
type Option = { value: string; label: string };
export type ExplorerFieldCategory = 'catalog' | 'tracking' | 'ownership' | 'derived' | 'custom';
export type ExplorerFieldContext = {
  entry: CatalogEntry;
  tracking: Tracking | null;
  rollups: ExplorerContext['rollups'];
  childRollupStatus: ExplorerContext['childRollupStatus'];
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

function discoverExplorerFields(
  catalog: readonly CatalogEntry[],
  items: readonly LibraryEntry[],
  ownedEditionIds: ReadonlySet<string> = new Set(),
  customDefinitions: readonly CustomFieldDefinition[] = [],
  customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>
) {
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

function validPredicate(predicate: ExplorerFilterPredicate, field: ExplorerField): boolean {
  const operator = field.operators.find((item) => item.id === predicate.operator);
  return (
    !!operator &&
    (operator.valueType === 'strings'
      ? Array.isArray(predicate.value)
      : operator.valueType === 'none'
        ? predicate.value === null
        : typeof predicate.value === operator.valueType) &&
    (operator?.valueType === 'none' ||
      !field.options ||
      field.options.some((option) => option.value === predicate.value))
  );
}
const predicateSchema = z
  .strictObject({
    kind: z.literal('predicate'),
    fieldId: z.string().min(1).max(100),
    operator: z.string().min(1).max(100),
    value: z.union([
      z.string().max(200),
      z.number().finite(),
      z.boolean(),
      z.array(z.string().max(200)).max(100),
      z.null()
    ])
  })
  .superRefine((predicate, ctx) => {
    const field = explorerFields.find((item) => item.id === predicate.fieldId);
    if (field && !validPredicate(predicate, field)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid operator or value for field.' });
    }
  });
const filterNodeSchema: z.ZodType<ExplorerFilterNode> = z.lazy(() =>
  z.union([predicateSchema, filterGroupSchema])
);
const filterGroupSchema: z.ZodType<ExplorerFilterGroup> = z.strictObject({
  kind: z.literal('group'),
  op: z.enum(['all', 'any', 'none']),
  children: z.array(filterNodeSchema).max(100)
});
function boundedFilter(maxNodes: number, maxDepth: number) {
  return z
    .unknown()
    .refine((value) => {
      const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
      let count = 0;
      while (pending.length) {
        const current = pending.pop()!;
        if (++count > maxNodes || current.depth > maxDepth) return false;
        if (
          current.value &&
          typeof current.value === 'object' &&
          'children' in current.value &&
          Array.isArray(current.value.children)
        ) {
          if (current.value.children.length > 100) return false;
          for (const child of current.value.children)
            pending.push({ value: child, depth: current.depth + 1 });
        }
      }
      return true;
    }, 'Filter exceeds maximum depth or size.')
    .pipe(filterGroupSchema);
}
// A full v3 tree may gain an outer AND group and one tracking predicate.
const boundedFilterSchema = boundedFilter(102, 9);
export function validateExplorerFilter(filter: ExplorerFilterGroup): string | null {
  const parsed = boundedFilterSchema.safeParse(filter);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid filter.');
}
const sortRuleSchema = z.strictObject({
  fieldId: z.string().min(1).max(100),
  direction: z.enum(['asc', 'desc']),
  missing: z.enum(['first', 'last'])
});
const groupRuleSchema = z.strictObject({
  fieldId: z.string().min(1).max(100),
  direction: z.enum(['asc', 'desc']),
  bucket: z.enum(['year', 'month', 'decade', 'initial']).optional(),
  width: z.number().finite().optional()
});

export const explorerConfigV2Schema = z.strictObject({
  version: z.literal(2),
  membership: z.enum(['tracked', 'all', 'untracked']),
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  format: z.enum(explorerFormatValues),
  status: z.enum(explorerStatusValues),
  priority: z.enum(explorerPriorityValues),
  tag: z.string().max(100),
  sort: z.enum(explorerSortValues),
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.strictObject({}),
  tableSettings: z.strictObject({})
});

export const explorerQueryConfigSchema = z.strictObject({
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  filter: boundedFilterSchema,
  sorts: z.array(sortRuleSchema).max(20),
  groups: z.array(groupRuleSchema).max(20).optional(),
  limit: z.number().int().positive().safe().nullable().optional()
});
export type ExplorerQueryConfig = z.infer<typeof explorerQueryConfigSchema>;

const cardSettingsSchema = z.strictObject({
  layout: z.enum(['grid', 'shelf', 'list']),
  width: z.number().min(100).max(400),
  spacing: z.number().min(0).max(48),
  shelfRows: z.number().int().min(1).max(5),
  radius: z.number().min(0).max(32),
  fit: z.enum(['cover', 'contain']),
  artwork: z.boolean()
});

function defaultCardSettings(): z.infer<typeof cardSettingsSchema> {
  return {
    layout: 'grid',
    width: 165,
    spacing: 20,
    shelfRows: 1,
    radius: 10,
    fit: 'cover',
    artwork: true
  };
}

// Future display tickets extend cardSettings (#98), tableSettings (#99),
// and shared top-level keys renderers (#98), actions (#102), hierarchy (#105), formatting (#108).
export const explorerDisplayConfigSchema = z.strictObject({
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.union([cardSettingsSchema, z.strictObject({}).transform(defaultCardSettings)]),
  tableSettings: z.strictObject({}),
  statusBar: z.boolean().default(true),
  moveLeadingThe: z.boolean().default(true)
});
export type ExplorerDisplayConfig = z.infer<typeof explorerDisplayConfigSchema>;

const explorerConfigV4Schema = z.strictObject({
  version: z.literal(4),
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  filter: boundedFilterSchema,
  sorts: z.array(sortRuleSchema).max(20),
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.strictObject({}),
  tableSettings: z.strictObject({})
});

const explorerConfigV3Schema = explorerConfigV4Schema.extend({
  version: z.literal(3),
  membership: explorerConfigV2Schema.shape.membership,
  filter: boundedFilter(100, 8)
});

function legacySort(sort: string): ExplorerSortRule {
  switch (sort) {
    case 'Title':
      return { fieldId: 'title', direction: 'asc', missing: 'last' };
    case 'Rating':
      return { fieldId: 'rating', direction: 'desc', missing: 'last' };
    case 'Priority':
      return { fieldId: 'priority', direction: 'asc', missing: 'last' };
    default:
      return { fieldId: 'recent', direction: 'desc', missing: 'last' };
  }
}

function legacyFilter({ format, status, priority, tag }: ExplorerFilters): ExplorerFilterGroup {
  const children: ExplorerFilterPredicate[] = [];
  for (const [fieldId, value] of Object.entries({ format, status, priority, tag })) {
    if (value)
      children.push({
        kind: 'predicate',
        fieldId,
        operator: fieldId === 'tag' ? 'contains' : 'eq',
        value
      });
  }
  return { kind: 'group', op: 'all', children };
}

function withTracking(filter: ExplorerFilterGroup, tracked: boolean | null): ExplorerFilterGroup {
  if (tracked === null) return filter;
  const children = filter.op === 'all' ? filter.children : [filter];
  if (
    children.some(
      (node) =>
        node.kind === 'predicate' &&
        node.fieldId === 'tracked' &&
        node.operator === 'eq' &&
        node.value === tracked
    )
  )
    return filter;
  return {
    kind: 'group',
    op: 'all',
    children: [
      { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: tracked },
      ...children
    ]
  };
}

const legacyV2V3Config = z.union([
  explorerConfigV3Schema,
  explorerConfigV2Schema.transform(({ format, status, priority, tag, sort, ...config }) => ({
    ...config,
    filter: legacyFilter({ format, status, priority, tag }),
    sorts: [legacySort(sort)]
  }))
]);

const legacyV4Config = z.union([
  explorerConfigV4Schema,
  legacyV2V3Config.transform(({ membership, filter, ...config }) => ({
    ...config,
    version: 4 as const,
    filter: withTracking(filter, membership === 'all' ? null : membership === 'tracked')
  }))
]);

export const explorerFilterPresetConfigSchema = z.union([
  explorerQueryConfigSchema,
  legacyV4Config.transform(({ selectedIds, search, filter, sorts }): ExplorerQueryConfig => ({
    selectedIds,
    search,
    filter,
    sorts
  }))
]);

// Only working views carry reset targets. A saved preset never references another preset.
const explorerWorkingV5Schema = z.strictObject({
  version: z.literal(EXPLORER_CONFIG_VERSION),
  query: explorerQueryConfigSchema,
  display: explorerDisplayConfigSchema,
  appliedPresetId: uuid.optional(),
  appliedDisplayPresetId: uuid.optional()
});
export type ExplorerWorking = z.infer<typeof explorerWorkingV5Schema>;

const legacyWorkingSchema = z.union([
  explorerConfigV4Schema.extend({ appliedPresetId: uuid.optional() }),
  legacyV2V3Config.transform(({ membership, filter, ...config }) => ({
    ...config,
    version: 4 as const,
    filter: withTracking(filter, membership === 'all' ? null : membership === 'tracked'),
    appliedPresetId: undefined as string | undefined
  }))
]);

export const explorerWorkingSchema = z.union([
  explorerWorkingV5Schema,
  legacyWorkingSchema.transform(
    ({
      selectedIds,
      search,
      filter,
      sorts,
      layout,
      tableSettings,
      appliedPresetId
    }): ExplorerWorking => ({
      version: EXPLORER_CONFIG_VERSION,
      query: { selectedIds, search, filter, sorts },
      display: {
        layout,
        cardSettings: defaultCardSettings(),
        tableSettings,
        statusBar: true,
        moveLeadingThe: true
      },
      ...(appliedPresetId ? { appliedPresetId } : {})
    })
  )
]);

export const explorerInstanceSchema = z.strictObject({
  id: uuid,
  name: z.string().trim().min(1).max(120),
  position: z.number().finite(),
  working: explorerWorkingSchema,
  version: z.int32().positive(),
  updatedAt: z.iso.datetime()
});
export type ExplorerInstance = z.infer<typeof explorerInstanceSchema>;

export const explorerMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('working'),
    id: uuid,
    version: z.int32().positive(),
    working: explorerWorkingSchema
  })
]);
export type ExplorerMutation = z.infer<typeof explorerMutationSchema>;

export const explorerStackSchema = z.strictObject({
  revision: z.int32().positive(),
  explorers: z.array(explorerInstanceSchema),
  scope: z
    .strictObject({
      hiddenIds: z.array(uuid),
      aliases: z.record(z.string(), uuid)
    })
    .optional()
});
export type ExplorerStack = z.infer<typeof explorerStackSchema>;

const layoutRevision = z.int32().positive();
const explorerName = z.string().trim().min(1).max(120);
export const explorerLayoutMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    revision: layoutRevision,
    id: uuid,
    name: explorerName
  }),
  z.strictObject({
    kind: z.literal('rename'),
    revision: layoutRevision,
    id: uuid,
    name: explorerName
  }),
  z.strictObject({ kind: z.literal('remove'), revision: layoutRevision, id: uuid }),
  z.strictObject({ kind: z.literal('reorder'), revision: layoutRevision, ids: z.array(uuid) })
]);

export const filterPresetStateSchema = z.strictObject({
  kind: z.literal('filter'),
  revision: z.int32().positive(),
  defaultId: uuid.nullable(),
  presets: z.array(
    z.strictObject({ id: uuid, title: explorerName, config: explorerFilterPresetConfigSchema })
  )
});
export const displayPresetStateSchema = z.strictObject({
  kind: z.literal('display'),
  revision: z.int32().positive(),
  defaultId: uuid.nullable(),
  presets: z.array(
    z.strictObject({ id: uuid, title: explorerName, config: explorerDisplayConfigSchema })
  )
});
export const explorerPresetStateSchema = z.discriminatedUnion('kind', [
  filterPresetStateSchema,
  displayPresetStateSchema
]);
export type FilterPresetState = z.infer<typeof filterPresetStateSchema>;
export type DisplayPresetState = z.infer<typeof displayPresetStateSchema>;
export type ExplorerPresetState<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? FilterPresetState : K extends 'display' ? DisplayPresetState : never;
export type ExplorerPresetConfig<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? ExplorerQueryConfig : K extends 'display' ? ExplorerDisplayConfig : never;

export const filterPresetMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('create'),
    id: uuid,
    title: explorerName,
    config: explorerFilterPresetConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('overwrite'),
    id: uuid,
    config: explorerFilterPresetConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('rename'),
    id: uuid,
    title: explorerName,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('remove'),
    id: uuid,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('default'),
    id: uuid,
    revision: layoutRevision
  })
]);
export const displayPresetMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('create'),
    id: uuid,
    title: explorerName,
    config: explorerDisplayConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('overwrite'),
    id: uuid,
    config: explorerDisplayConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('rename'),
    id: uuid,
    title: explorerName,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('remove'),
    id: uuid,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('default'),
    id: uuid,
    revision: layoutRevision
  })
]);
export const explorerPresetMutationSchema = z.union([
  filterPresetMutationSchema,
  displayPresetMutationSchema
]);
export type FilterPresetMutation = z.infer<typeof filterPresetMutationSchema>;
export type DisplayPresetMutation = z.infer<typeof displayPresetMutationSchema>;
export type ExplorerPresetMutation<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? FilterPresetMutation : K extends 'display' ? DisplayPresetMutation : never;

export function defaultExplorerQueryConfig(tracked: boolean | null = true): ExplorerQueryConfig {
  return {
    selectedIds: null,
    search: '',
    filter: withTracking({ kind: 'group', op: 'all', children: [] }, tracked),
    sorts: [legacySort('Recent')]
  };
}

export function defaultExplorerDisplayConfig(
  layout: ExplorerLayout = 'cards'
): ExplorerDisplayConfig {
  return {
    layout,
    cardSettings: defaultCardSettings(),
    tableSettings: {},
    statusBar: true,
    moveLeadingThe: true
  };
}

export function defaultExplorerConfig(
  tracked: boolean | null = true,
  layout: ExplorerLayout = 'cards'
): ExplorerWorking {
  return {
    version: EXPLORER_CONFIG_VERSION,
    query: defaultExplorerQueryConfig(tracked),
    display: defaultExplorerDisplayConfig(layout)
  };
}

export function cloneExplorerConfig(config: ExplorerWorking): ExplorerWorking {
  return explorerWorkingSchema.parse(config);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord).filter((key) => aRecord[key] !== undefined);
  const bKeys = Object.keys(bRecord).filter((key) => bRecord[key] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(bRecord, key) && deepEqual(aRecord[key], bRecord[key]));
}

export function explorerConfigsEqual<
  T extends ExplorerWorking | ExplorerQueryConfig | ExplorerDisplayConfig
>(a: T, b: T): boolean {
  return deepEqual(a, b);
}

export function explorerConfigToFilters(
  config: ExplorerQueryConfig | ExplorerWorking
): ExplorerFilters {
  const query = 'query' in config ? config.query : config;
  return {
    term: query.search,
    selectedIds: query.selectedIds,
    filter: query.filter,
    sorts: query.sorts,
    groups: query.groups,
    limit: query.limit
  };
}

export type ExplorerFilters = {
  term?: string;
  selectedIds?: readonly string[] | null;
  status?: string;
  priority?: string;
  format?: string;
  tag?: string;
  sort?: string;
  filter?: ExplorerFilterGroup;
  sorts?: readonly ExplorerSortRule[];
  groups?: readonly ExplorerGroupRule[];
  limit?: number | null;
};

export function resolveExplorerSelection(
  ids: readonly string[],
  entries: readonly CatalogEntry[],
  aliases?: ReadonlyMap<string, string>
): { ids: Set<string>; unavailableCount: number } {
  const available = new Set(entries.map((entry) => entry.id));
  const resolved = new Set<string>();
  const unavailable = new Set<string>();
  for (const id of ids) {
    let current = id;
    const visited = new Set<string>();
    while (aliases?.has(current) && !visited.has(current)) {
      visited.add(current);
      current = aliases.get(current)!;
    }
    if (visited.has(current) || !available.has(current)) unavailable.add(current);
    else resolved.add(current);
  }
  return { ids: resolved, unavailableCount: unavailable.size };
}

export type ExplorerContext = ReturnType<typeof prepareExplorer>;

export function prepareExplorer({
  catalog,
  items,
  records,
  aliases,
  ownedEditionIds,
  customDefinitions,
  customValues
}: {
  catalog: readonly CatalogEntry[];
  items: readonly LibraryEntry[];
  records?: readonly LibraryEntry[];
  aliases?: ReadonlyMap<string, string>;
  ownedEditionIds?: ReadonlySet<string>;
  customDefinitions?: readonly CustomFieldDefinition[];
  customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>;
}) {
  const normalizedOwnedEditionIds: ReadonlySet<string> = ownedEditionIds?.size
    ? new Set(Array.from(ownedEditionIds, (id) => id.toLowerCase()))
    : new Set<string>();
  const permitted = new Set(catalog.map((entry) => entry.id));
  const active = items.filter((item) => !item.tracking.deleted && permitted.has(item.entry.id));
  const consumption = (records ?? items).filter((item) => permitted.has(item.entry.id));
  const allGroups = groupLibrary(active, catalog, aliases);
  const nonTvSeries = new Set<string>();
  for (const entry of catalog) {
    if (entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue') {
      nonTvSeries.add(entry.metadata.parentId);
    }
  }
  const rollups = new Map(
    catalog.flatMap((entry) =>
      entry.format === 'series' && !nonTvSeries.has(entry.id)
        ? [[entry.id, seriesRollup(entry, catalog, consumption)] as const]
        : []
    )
  );

  const trackedIds = new Set(active.map((item) => item.entry.id));
  const trackedRootIds = new Set(trackedIds);
  const childRollupStatus = new Map<string, TrackingStatus | 'caught-up'>();
  for (const { root, items: children } of allGroups) {
    trackedRootIds.add(root.id);
    const derived =
      root.format === 'series' && !trackedIds.has(root.id) ? rollups.get(root.id)?.status : null;
    if (derived) {
      for (const item of children) childRollupStatus.set(item.entry.id, derived);
    }
  }
  return {
    catalog,
    active,
    aliases,
    ownedEditionIds: normalizedOwnedEditionIds,
    groups: allGroups,
    rollups,
    nonTvSeries,
    childRollupStatus,
    trackedRootIds,
    fields: discoverExplorerFields(
      catalog,
      active,
      normalizedOwnedEditionIds,
      customDefinitions,
      customValues
    )
  };
}

function compare(actual: Scalar, operator: string, value: Scalar): boolean {
  switch (operator) {
    case 'eq':
      return actual === value;
    case 'neq':
      return actual !== value;
    case 'contains':
      return String(actual).toLowerCase().includes(String(value).toLowerCase());
    case 'not_contains':
      return !String(actual).toLowerCase().includes(String(value).toLowerCase());
    case 'gt':
      return actual > value;
    case 'gte':
      return actual >= value;
    case 'lt':
      return actual < value;
    case 'lte':
      return actual <= value;
    default:
      return false;
  }
}

function compareDecimals(left: string, right: string): number {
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
  const order =
    a.whole.length - b.whole.length ||
    (a.whole < b.whole ? -1 : a.whole > b.whole ? 1 : 0) ||
    (a.fraction.padEnd(Math.max(a.fraction.length, b.fraction.length), '0') <
    b.fraction.padEnd(Math.max(a.fraction.length, b.fraction.length), '0')
      ? -1
      : a.fraction.padEnd(Math.max(a.fraction.length, b.fraction.length), '0') >
          b.fraction.padEnd(Math.max(a.fraction.length, b.fraction.length), '0')
        ? 1
        : 0);
  return aNegative ? -order : order;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function compareValues(left: Scalar | Scalar[], right: Scalar | Scalar[]): number {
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

export function formatLeadingThe(title: string): string {
  const match = title.match(/^\s*(the)\s+(.+?)\s*$/i);
  return match ? `${match[2]}, ${match[1]}` : title;
}

export type ExplorerCandidate = { entry: CatalogEntry; tracking: Tracking | null };
export type ExplorerResultGroup = {
  key: string;
  label: string;
  count: number;
  children: ExplorerResultGroup[];
  matches: ExplorerCandidate[];
};

export function queryExplorer(
  options: {
    filters?: ExplorerFilters;
    scopeIds?: ReadonlySet<string>;
    library?: boolean;
    fields?: readonly ExplorerField[];
    moveLeadingThe?: boolean;
  } & (
    | { context: ExplorerContext }
    | {
        catalog: readonly CatalogEntry[];
        items: readonly LibraryEntry[];
        records?: readonly LibraryEntry[];
        aliases?: ReadonlyMap<string, string>;
        ownedEditionIds?: ReadonlySet<string>;
        customDefinitions?: readonly CustomFieldDefinition[];
        customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>;
      }
  )
) {
  const { filters = {}, scopeIds, library = true, moveLeadingThe = true } = options;
  const context = 'context' in options ? options.context : prepareExplorer(options);
  const {
    catalog,
    active,
    aliases,
    ownedEditionIds,
    groups,
    rollups,
    childRollupStatus,
    trackedRootIds
  } = context;
  const fields = options.fields ?? context.fields;
  const parsedTerm = parseQuickFilter(filters.term ?? '', fields);
  const term = parsedTerm.textTerm.toLowerCase();
  const quickPredicates = parsedTerm.predicates;
  const selection =
    filters.selectedIds == null
      ? null
      : resolveExplorerSelection(filters.selectedIds, catalog, aliases).ids;
  const explicitEntries = selection !== null || scopeIds !== undefined;
  const tracked = new Map(active.map((item) => [item.entry.id, item]));
  type Candidate = ExplorerCandidate;
  const fieldMap = new Map(fields.map((field) => [field.id, field]));
  const validNode = (node: ExplorerFilterNode): boolean => {
    if (node.kind === 'group') return node.children.every(validNode);
    const field = fieldMap.get(node.fieldId);
    return (
      !!field &&
      validPredicate(node, field) &&
      (['eq', 'neq', 'contains', 'not_contains', 'gt', 'gte', 'lt', 'lte'].includes(
        node.operator
      ) ||
        !!field.operators.find((operator) => operator.id === node.operator)?.matches)
    );
  };
  const filter = filters.filter ?? legacyFilter(filters);
  const sorts = filters.sorts ?? (filters.sort ? [legacySort(filters.sort)] : []);
  const valid =
    parsedTerm.errors.length === 0 &&
    boundedFilterSchema.safeParse(filter).success &&
    validNode(filter) &&
    quickPredicates.every(validNode) &&
    (filters.limit == null || (Number.isSafeInteger(filters.limit) && filters.limit > 0)) &&
    sorts.length <= 20 &&
    sorts.every(
      (sort) => sortRuleSchema.safeParse(sort).success && fieldMap.get(sort.fieldId)?.sortable
    );
  const fieldContext = ({ entry, tracking }: Candidate): ExplorerFieldContext => ({
    entry,
    tracking,
    rollups,
    childRollupStatus,
    library,
    ownedEditionIds
  });
  const matchesNode = (node: ExplorerFilterNode, candidate: Candidate): boolean => {
    if (node.kind === 'group') {
      if (node.op === 'all') return node.children.every((child) => matchesNode(child, candidate));
      if (node.op === 'any') return node.children.some((child) => matchesNode(child, candidate));
      return !node.children.some((child) => matchesNode(child, candidate));
    }
    const value = node.value;
    const field = fieldMap.get(node.fieldId)!;
    const context = fieldContext(candidate);
    if (field.isApplicable && !field.isApplicable(context)) return false;
    const raw = field.getValue(context);
    const actual =
      moveLeadingThe && field.id === 'title' && typeof raw === 'string'
        ? formatLeadingThe(raw)
        : raw;
    const operator = field.operators.find((item) => item.id === node.operator)!;
    if (operator.matches) return operator.matches(actual, value);
    if (actual === null) return false;
    if (Array.isArray(actual)) {
      if (node.operator === 'neq' || node.operator === 'not_contains')
        return !actual.includes(value as Scalar);
      if (node.operator === 'contains' || node.operator === 'eq')
        return actual.includes(value as Scalar);
      return actual.some((item) => compare(item, node.operator, value as Scalar));
    }
    return compare(actual, node.operator, value as Scalar);
  };
  const matches: Candidate[] = [];
  const matchesTerm = (title: string) => {
    if (!term) return true;
    if (title.toLowerCase().includes(term)) return true;
    return moveLeadingThe && formatLeadingThe(title).toLowerCase().includes(term);
  };
  function consider(entry: CatalogEntry, item?: LibraryEntry) {
    if (
      (scopeIds && !scopeIds.has(entry.id)) ||
      (selection && !selection.has(entry.id)) ||
      !matchesTerm(entry.title)
    )
      return;
    const candidate = item ?? { entry, tracking: null };
    if (
      matchesNode(filter, candidate) &&
      quickPredicates.every((predicate) => matchesNode(predicate, candidate))
    ) {
      matches.push(candidate);
    }
  }
  if (valid) {
    for (const item of active) consider(item.entry, item);
    for (const entry of catalog) {
      if (
        explicitEntries ? !tracked.has(entry.id) : !isPart(entry) && !trackedRootIds.has(entry.id)
      )
        consider(entry);
    }
  }
  if (valid && sorts.length) {
    const rules = sorts.map((sort) => {
      const field = fieldMap.get(sort.fieldId)!;
      const baseRead = field.getSortValue ?? field.getValue;
      const read =
        moveLeadingThe && field.id === 'title'
          ? (ctx: ExplorerFieldContext) => {
              const raw = baseRead(ctx);
              return typeof raw === 'string' ? formatLeadingThe(raw) : raw;
            }
          : baseRead;
      return { ...sort, read, isApplicable: field.isApplicable, compare: field.compareSortValues };
    });
    matches.sort((a, b) => {
      for (const sort of rules) {
        const leftContext = fieldContext(a);
        const rightContext = fieldContext(b);
        const leftApplicable = sort.isApplicable?.(leftContext) ?? true;
        const rightApplicable = sort.isApplicable?.(rightContext) ?? true;
        const left = leftApplicable ? sort.read(leftContext) : null;
        const right = rightApplicable ? sort.read(rightContext) : null;
        const leftMissing = left === null || (Array.isArray(left) && !left.length);
        const rightMissing = right === null || (Array.isArray(right) && !right.length);
        if (leftMissing || rightMissing) {
          if (leftMissing !== rightMissing)
            return (leftMissing ? 1 : -1) * (sort.missing === 'last' ? 1 : -1);
          if (leftApplicable !== rightApplicable) return leftApplicable ? -1 : 1;
          continue;
        }
        const result = sort.compare ? sort.compare(left, right) : compareValues(left, right);
        if (result) return sort.direction === 'asc' ? result : -result;
      }
      return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
    });
  }
  if (valid && filters.limit != null) matches.splice(filters.limit);

  const groupRules = filters.groups ?? [];
  const seenGroupFields = new Set<string>();
  let groupingError: string | null = null;
  if (groupRules.length > 20) groupingError = 'Too many grouping rules.';
  for (const rule of groupRules) {
    const field = fieldMap.get(rule.fieldId);
    if (!groupRuleSchema.safeParse(rule).success || !field || seenGroupFields.has(rule.fieldId)) {
      groupingError = `Invalid grouping field: ${rule.fieldId}.`;
      break;
    }
    seenGroupFields.add(rule.fieldId);
    if (
      (rule.width !== undefined &&
        (field.type !== 'number' || rule.width <= 0 || rule.bucket !== undefined)) ||
      (rule.bucket === 'initial' && field.type !== 'string') ||
      ((rule.bucket === 'year' || rule.bucket === 'month') && field.type !== 'date') ||
      (rule.bucket === 'decade' && field.type !== 'date' && field.type !== 'number')
    ) {
      groupingError = `Invalid grouping options for ${field.label}.`;
      break;
    }
  }

  const buildGroups = (
    candidates: Candidate[],
    depth: number,
    path: string
  ): ExplorerResultGroup[] => {
    if (depth >= groupRules.length) return [];
    const rule = groupRules[depth]!;
    const field = fieldMap.get(rule.fieldId)!;
    const buckets = new Map<
      string,
      { label: string; order: Scalar; matches: Candidate[]; ids: Set<string> }
    >();
    for (const candidate of candidates) {
      const context = fieldContext(candidate);
      const applicable = field.isApplicable?.(context) ?? true;
      const raw = applicable ? field.getValue(context) : null;
      const value =
        moveLeadingThe && field.id === 'title' && typeof raw === 'string'
          ? formatLeadingThe(raw)
          : raw;
      const values = Array.isArray(value) ? value : value === null ? [] : [value];
      const members = values.length ? values : [null];
      for (const member of members) {
        let identity: string;
        let label: string;
        let order: Scalar;
        if (member === null) {
          identity = applicable ? 'missing' : 'inapplicable';
          label = applicable ? 'Missing' : 'Not applicable';
          order = label;
        } else if (rule.bucket === 'initial') {
          label = String(member).trim().charAt(0).toLocaleUpperCase() || '#';
          identity = `initial:${label}`;
          order = label;
        } else if (rule.bucket === 'year' || rule.bucket === 'month' || rule.bucket === 'decade') {
          const text = String(member);
          const year = Number(text.slice(0, 4));
          if (!Number.isFinite(year)) {
            identity = `value:${JSON.stringify(member)}`;
            label = text;
            order = text;
          } else if (rule.bucket === 'decade') {
            const decade = Math.floor(year / 10) * 10;
            identity = `decade:${decade}`;
            label = `${decade}s`;
            order = decade;
          } else {
            label = rule.bucket === 'month' ? text.slice(0, 7) : text.slice(0, 4);
            identity = `${rule.bucket}:${label}`;
            order = label;
          }
        } else if (rule.width !== undefined) {
          const start = Math.floor(Number(member) / rule.width) * rule.width;
          identity = `band:${start}`;
          label = `${start} – <${start + rule.width}`;
          order = start;
        } else {
          identity = `value:${JSON.stringify(member)}`;
          label =
            field.options?.find((option) => option.value === String(member))?.label ??
            String(member);
          order = member;
        }
        let bucket = buckets.get(identity);
        if (!bucket) {
          bucket = { label, order, matches: [], ids: new Set() };
          buckets.set(identity, bucket);
        }
        if (!bucket.ids.has(candidate.entry.id)) {
          bucket.ids.add(candidate.entry.id);
          bucket.matches.push(candidate);
        }
      }
    }
    return [...buckets.entries()]
      .sort(([aKey, a], [bKey, b]) => {
        const order = compareValues(a.order, b.order) || aKey.localeCompare(bKey);
        return rule.direction === 'asc' ? order : -order;
      })
      .map(([identity, bucket]) => {
        const key = `${path}/${encodeURIComponent(rule.fieldId)}:${encodeURIComponent(identity)}`;
        return {
          key,
          label: bucket.label,
          count: bucket.ids.size,
          children: buildGroups(bucket.matches, depth + 1, key),
          matches: bucket.matches
        };
      });
  };
  const resultGroups = groupingError || !groupRules.length ? [] : buildGroups(matches, 0, '');
  const unchanged =
    valid &&
    (fields === context.fields || fields === explorerFields) &&
    !scopeIds &&
    !selection &&
    !term &&
    quickPredicates.length === 0 &&
    filter.op === 'all' &&
    filter.children.length === 0 &&
    sorts.length === 0 &&
    filters.limit == null;
  const rows = unchanged
    ? active
    : matches.flatMap(({ entry, tracking }) => (tracking ? [tracked.get(entry.id)!] : []));
  return {
    items: rows,
    groups: unchanged ? groups : groupLibrary(rows, catalog, aliases),
    rollups,
    matches,
    resultGroups,
    groupingError
  };
}
