import { z } from 'zod';
import { isPart, type CatalogEntry } from './catalog';
import {
  groupLibrary,
  priorities,
  type LibraryEntry,
  type Tracking,
  type TrackingStatus
} from './tracking';
import { seriesRollup } from './tv';

export const EXPLORER_CONFIG_VERSION = 3 as const;

export const explorerSortValues = ['Recent', 'Rating', 'Priority', 'Title'] as const;
export type ExplorerSort = (typeof explorerSortValues)[number];

export const explorerFormatValues = ['', 'movie', 'tv'] as const;
export type ExplorerFormat = (typeof explorerFormatValues)[number];

export const explorerStatusValues = [
  '',
  'caught-up',
  'backlog',
  'queued',
  'in-progress',
  'on-hold',
  'dropped',
  'completed'
] as const;
export type ExplorerStatus = (typeof explorerStatusValues)[number];

export const explorerPriorityValues = ['', 'urgent', 'high', 'normal', 'low'] as const;
export type ExplorerPriority = (typeof explorerPriorityValues)[number];

export const explorerLayoutValues = ['cards', 'table'] as const;
export type ExplorerLayout = (typeof explorerLayoutValues)[number];

const uuid = z.uuid().toLowerCase();

const stringOperators = [
  { id: 'eq', label: 'is', valueType: 'string' },
  { id: 'neq', label: 'is not', valueType: 'string' }
] as const;
const containsOperators = [
  { id: 'contains', label: 'contains', valueType: 'string' },
  { id: 'not_contains', label: 'does not contain', valueType: 'string' }
] as const;
const numberOperators = [
  ...['eq', 'neq', 'gt', 'gte', 'lt', 'lte'].map((id) => ({
    id,
    label: (
      {
        eq: 'is',
        neq: 'is not',
        gt: 'greater than',
        gte: 'at least',
        lt: 'less than',
        lte: 'at most'
      } as Record<string, string>
    )[id],
    valueType: 'number' as const
  }))
];
const options = (values: readonly string[]) =>
  values.filter(Boolean).map((value) => ({ value, label: value }));
export type ExplorerFieldContext = {
  entry: CatalogEntry;
  tracking: Tracking | null;
  rollups: ExplorerContext['rollups'];
  childRollupStatus: ExplorerContext['childRollupStatus'];
  library: boolean;
  index: number;
};
export type ExplorerFieldValue = string | number | boolean | readonly string[] | null;
export type ExplorerField = {
  id: string;
  label: string;
  type: 'string' | 'number' | 'date' | 'boolean';
  operators: readonly {
    id: string;
    label: string;
    valueType: 'string' | 'number' | 'boolean' | 'strings' | 'none';
    matches?: (actual: ExplorerFieldValue, value: ExplorerFilterPredicate['value']) => boolean;
  }[];
  sortable: boolean;
  options?: readonly { value: string; label: string }[];
  getValue: (context: ExplorerFieldContext) => ExplorerFieldValue;
  getSortValue?: (context: ExplorerFieldContext) => string | number | null;
};
const priorityOrder = Object.keys(priorities);
export const explorerFields: readonly ExplorerField[] = [
  {
    id: 'format',
    label: 'Format',
    type: 'string',
    operators: stringOperators,
    sortable: false,
    options: options(explorerFormatValues),
    getValue: ({ entry }) =>
      entry.format === 'movie'
        ? 'movie'
        : ['season', 'episode', 'series'].includes(entry.format)
          ? 'tv'
          : entry.format
  },
  {
    id: 'status',
    label: 'Status',
    type: 'string',
    operators: stringOperators,
    sortable: false,
    options: options(explorerStatusValues),
    getValue: ({ entry, tracking, rollups, childRollupStatus, library }) => {
      if (!tracking) return null;
      const primary = rollups.get(entry.id)?.status ?? tracking.status;
      const derived = library ? childRollupStatus.get(entry.id) : undefined;
      return derived && derived !== primary ? [primary, derived] : [primary];
    }
  },
  {
    id: 'priority',
    label: 'Priority',
    type: 'string',
    operators: stringOperators,
    sortable: true,
    options: options(explorerPriorityValues),
    getValue: ({ tracking }) => tracking?.priority ?? null,
    getSortValue: ({ tracking }) => (tracking ? priorityOrder.indexOf(tracking.priority) : null)
  },
  {
    id: 'tag',
    label: 'Tag',
    type: 'string',
    operators: containsOperators,
    sortable: false,
    getValue: ({ tracking }) => tracking?.tags ?? null
  },
  {
    id: 'title',
    label: 'Title',
    type: 'string',
    operators: [...containsOperators, ...stringOperators],
    sortable: true,
    getValue: ({ entry }) => entry.title
  },
  {
    id: 'rating',
    label: 'Rating',
    type: 'number',
    operators: numberOperators,
    sortable: true,
    getValue: ({ tracking }) => tracking?.rating ?? null
  },
  {
    id: 'recent',
    label: 'Recent',
    type: 'date',
    operators: [],
    sortable: true,
    getValue: ({ index }) => -index
  }
];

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

function validPredicate(predicate: ExplorerFilterPredicate, field: ExplorerField): boolean {
  const operator = field.operators.find((item) => item.id === predicate.operator);
  return (
    !!operator &&
    (operator.valueType === 'strings'
      ? Array.isArray(predicate.value)
      : operator.valueType === 'none'
        ? predicate.value === null
        : typeof predicate.value === operator.valueType) &&
    (!field.options || field.options.some((option) => option.value === predicate.value))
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
const boundedFilterSchema = z
  .unknown()
  .refine((value) => {
    const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
    let count = 0;
    while (pending.length) {
      const current = pending.pop()!;
      if (++count > 100 || current.depth > 8) return false;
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
const sortRuleSchema = z.strictObject({
  fieldId: z.string().min(1).max(100),
  direction: z.enum(['asc', 'desc']),
  missing: z.enum(['first', 'last'])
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

const explorerConfigV3Schema = z.strictObject({
  version: z.literal(EXPLORER_CONFIG_VERSION),
  membership: z.enum(['tracked', 'all', 'untracked']),
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  filter: boundedFilterSchema,
  sorts: z.array(sortRuleSchema).max(20),
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.strictObject({}),
  tableSettings: z.strictObject({})
});

export type ExplorerConfig = z.infer<typeof explorerConfigV3Schema>;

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

export const explorerConfigSchema = z.union([
  explorerConfigV3Schema,
  explorerConfigV2Schema.transform(
    ({ format, status, priority, tag, sort, ...config }): ExplorerConfig => ({
      ...config,
      version: EXPLORER_CONFIG_VERSION,
      filter: {
        kind: 'group',
        op: 'all',
        children: [
          ...(format
            ? [{ kind: 'predicate' as const, fieldId: 'format', operator: 'eq', value: format }]
            : []),
          ...(status
            ? [{ kind: 'predicate' as const, fieldId: 'status', operator: 'eq', value: status }]
            : []),
          ...(priority
            ? [{ kind: 'predicate' as const, fieldId: 'priority', operator: 'eq', value: priority }]
            : []),
          ...(tag
            ? [{ kind: 'predicate' as const, fieldId: 'tag', operator: 'contains', value: tag }]
            : [])
        ]
      },
      sorts: [legacySort(sort)]
    })
  )
]);

export const explorerInstanceSchema = z.strictObject({
  id: uuid,
  name: z.string().trim().min(1).max(120),
  position: z.number().finite(),
  working: explorerConfigSchema,
  version: z.int32().positive(),
  updatedAt: z.iso.datetime()
});
export type ExplorerInstance = z.infer<typeof explorerInstanceSchema>;

export const explorerMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('working'),
    id: uuid,
    version: z.int32().positive(),
    working: explorerConfigSchema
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

export const explorerPresetStateSchema = z.strictObject({
  revision: z.int32().positive(),
  defaultId: uuid.nullable(),
  presets: z.array(z.strictObject({ id: uuid, title: explorerName, config: explorerConfigSchema }))
});
export type ExplorerPresetState = z.infer<typeof explorerPresetStateSchema>;

export const explorerPresetMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('create'),
    id: uuid,
    title: explorerName,
    config: explorerConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    kind: z.literal('overwrite'),
    id: uuid,
    config: explorerConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    kind: z.literal('rename'),
    id: uuid,
    title: explorerName,
    revision: layoutRevision
  }),
  z.strictObject({ kind: z.literal('remove'), id: uuid, revision: layoutRevision }),
  z.strictObject({ kind: z.literal('default'), id: uuid, revision: layoutRevision })
]);
export type ExplorerPresetMutation = z.infer<typeof explorerPresetMutationSchema>;

export function defaultExplorerConfig(): ExplorerConfig {
  return {
    version: EXPLORER_CONFIG_VERSION,
    membership: 'tracked',
    selectedIds: null,
    search: '',
    filter: { kind: 'group', op: 'all', children: [] },
    sorts: [legacySort('Recent')],
    layout: 'cards',
    cardSettings: {},
    tableSettings: {}
  };
}

export function cloneExplorerConfig(config: ExplorerConfig): ExplorerConfig {
  return explorerConfigSchema.parse(config);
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
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(bRecord, key) && deepEqual(aRecord[key], bRecord[key]));
}

export function explorerConfigsEqual(a: ExplorerConfig, b: ExplorerConfig): boolean {
  return deepEqual(a, b);
}

export function explorerConfigToFilters(config: ExplorerConfig): ExplorerFilters {
  return {
    term: config.search,
    membership: config.membership,
    selectedIds: config.selectedIds,
    filter: config.filter,
    sorts: config.sorts
  };
}

export type ExplorerFilters = {
  term?: string;
  membership?: 'tracked' | 'all' | 'untracked';
  selectedIds?: readonly string[] | null;
  status?: string;
  priority?: string;
  format?: string;
  tag?: string;
  sort?: string;
  filter?: ExplorerFilterGroup;
  sorts?: readonly ExplorerSortRule[];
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
  aliases
}: {
  catalog: readonly CatalogEntry[];
  items: readonly LibraryEntry[];
  records?: readonly LibraryEntry[];
  aliases?: ReadonlyMap<string, string>;
}) {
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
    groups: allGroups,
    rollups,
    nonTvSeries,
    childRollupStatus,
    trackedRootIds
  };
}

export function queryExplorer(
  options: {
    filters?: ExplorerFilters;
    scopeIds?: ReadonlySet<string>;
    library?: boolean;
    fields?: readonly ExplorerField[];
  } & (
    | { context: ExplorerContext }
    | {
        catalog: readonly CatalogEntry[];
        items: readonly LibraryEntry[];
        records?: readonly LibraryEntry[];
        aliases?: ReadonlyMap<string, string>;
      }
  )
) {
  const { filters = {}, scopeIds, library = true, fields = explorerFields } = options;
  const { catalog, active, aliases, groups, rollups, childRollupStatus, trackedRootIds } =
    'context' in options ? options.context : prepareExplorer(options);
  const term = (filters.term ?? '').trim().toLowerCase();
  const membership = filters.membership ?? 'tracked';
  const selection =
    filters.selectedIds == null
      ? null
      : resolveExplorerSelection(filters.selectedIds, catalog, aliases).ids;
  const explicitEntries = selection !== null || scopeIds !== undefined;
  const tracked = new Map(active.map((item) => [item.entry.id, item]));
  const untrackedCatalog = catalog
    .filter((entry) =>
      explicitEntries ? !tracked.has(entry.id) : !isPart(entry) && !trackedRootIds.has(entry.id)
    )
    .map((entry) => ({ entry, tracking: null }));
  const candidates: Array<{ entry: CatalogEntry; tracking: Tracking | null }> =
    membership === 'tracked'
      ? [...active]
      : [...(membership === 'all' ? active : []), ...untrackedCatalog];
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
  const sorts = filters.sorts ?? (filters.sort ? [legacySort(filters.sort)] : []);
  const valid =
    (!filters.filter ||
      (boundedFilterSchema.safeParse(filters.filter).success && validNode(filters.filter))) &&
    sorts.length <= 20 &&
    sorts.every(
      (sort) => sortRuleSchema.safeParse(sort).success && fieldMap.get(sort.fieldId)?.sortable
    );
  type Candidate = (typeof candidates)[number];
  const recentOrder = new Map(candidates.map((candidate, index) => [candidate.entry.id, index]));
  const fieldContext = ({ entry, tracking }: Candidate): ExplorerFieldContext => ({
    entry,
    tracking,
    rollups,
    childRollupStatus,
    library,
    index: recentOrder.get(entry.id)!
  });
  const matchesNode = (node: ExplorerFilterNode, candidate: Candidate): boolean => {
    if (node.kind === 'group') {
      if (node.op === 'all') return node.children.every((child) => matchesNode(child, candidate));
      if (node.op === 'any') return node.children.some((child) => matchesNode(child, candidate));
      return !node.children.some((child) => matchesNode(child, candidate));
    }
    const value = node.value;
    const field = fieldMap.get(node.fieldId)!;
    const actual = field.getValue(fieldContext(candidate));
    const operator = field.operators.find((item) => item.id === node.operator)!;
    if (operator.matches) return operator.matches(actual, value);
    if (actual === null) return false;
    switch (node.operator) {
      case 'eq':
        return Array.isArray(actual) ? actual.includes(value as string) : actual === value;
      case 'neq':
        return Array.isArray(actual) ? !actual.includes(value as string) : actual !== value;
      case 'contains':
        return Array.isArray(actual)
          ? actual.includes(value as string)
          : typeof actual === 'string' &&
              actual.toLowerCase().includes((value as string).toLowerCase());
      case 'not_contains':
        return Array.isArray(actual)
          ? !actual.includes(value as string)
          : typeof actual === 'string' &&
              !actual.toLowerCase().includes((value as string).toLowerCase());
      case 'gt':
        return (actual as number) > (value as number);
      case 'gte':
        return (actual as number) >= (value as number);
      case 'lt':
        return (actual as number) < (value as number);
      case 'lte':
        return (actual as number) <= (value as number);
      default:
        return false;
    }
  };
  const matches = candidates.filter(
    ({ entry, tracking }) =>
      valid &&
      (!scopeIds || scopeIds.has(entry.id)) &&
      (!selection || selection.has(entry.id)) &&
      (!filters.format ||
        (filters.format === 'movie'
          ? entry.format === 'movie'
          : entry.format === 'season' ||
            entry.format === 'episode' ||
            entry.format === 'series')) &&
      (!filters.status ||
        (tracking !== null &&
          ((rollups.get(entry.id)?.status ?? tracking.status) === filters.status ||
            (library && childRollupStatus.get(entry.id) === filters.status)))) &&
      (!filters.priority || tracking?.priority === filters.priority) &&
      (!filters.tag || tracking?.tags.includes(filters.tag)) &&
      entry.title.toLowerCase().includes(term) &&
      (!filters.filter || matchesNode(filters.filter, { entry, tracking }))
  );
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const sortValue = (candidate: Candidate, fieldId: string): string | number | null => {
    const field = fieldMap.get(fieldId)!;
    const context = fieldContext(candidate);
    const value = field.getSortValue ? field.getSortValue(context) : field.getValue(context);
    return typeof value === 'string' || typeof value === 'number' ? value : null;
  };
  if (valid && sorts.length)
    matches.sort((a, b) => {
      for (const sort of sorts) {
        const left = sortValue(a, sort.fieldId);
        const right = sortValue(b, sort.fieldId);
        if (left === null || right === null) {
          if (left !== right) return (left === null ? 1 : -1) * (sort.missing === 'last' ? 1 : -1);
          continue;
        }
        const result =
          typeof left === 'string' && typeof right === 'string'
            ? collator.compare(left, right)
            : (left as number) - (right as number);
        if (result) return sort.direction === 'asc' ? result : -result;
      }
      return sorts.some((sort) => sort.fieldId === 'recent')
        ? 0
        : a.entry.id < b.entry.id
          ? -1
          : a.entry.id > b.entry.id
            ? 1
            : 0;
    });
  const unchanged =
    valid &&
    fields === explorerFields &&
    membership === 'tracked' &&
    !scopeIds &&
    !selection &&
    !term &&
    !filters.format &&
    !filters.status &&
    !filters.priority &&
    !filters.tag &&
    (!filters.filter || (filters.filter.op === 'all' && filters.filter.children.length === 0)) &&
    (sorts.length === 0 ||
      (sorts.length === 1 && sorts[0].fieldId === 'recent' && sorts[0].direction === 'desc'));
  const rows = unchanged
    ? active
    : matches.flatMap(({ entry, tracking }) => (tracking ? [tracked.get(entry.id)!] : []));
  return {
    items: rows,
    groups: unchanged ? groups : groupLibrary(rows, catalog, aliases),
    rollups,
    matches
  };
}
