import { z } from 'zod';
import type { CatalogEntry } from './catalog';
import { groupLibrary, priorities, type LibraryEntry } from './tracking';
import { seriesRollup } from './tv';

export const EXPLORER_CONFIG_VERSION = 1 as const;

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

export const explorerConfigV1Schema = z.strictObject({
  version: z.literal(EXPLORER_CONFIG_VERSION),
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

export const explorerConfigSchema = z.discriminatedUnion('version', [explorerConfigV1Schema]);
export type ExplorerConfig = z.infer<typeof explorerConfigSchema>;

const uuid = z.uuid().toLowerCase();

export const explorerInstanceSchema = z.strictObject({
  id: uuid,
  name: z.string().trim().min(1).max(120),
  position: z.number().finite(),
  collapsed: z.boolean(),
  working: explorerConfigSchema,
  saved: explorerConfigSchema,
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
  }),
  z.strictObject({
    kind: z.literal('save'),
    id: uuid,
    version: z.int32().positive(),
    working: explorerConfigSchema
  }),
  z.strictObject({
    kind: z.literal('restore'),
    id: uuid,
    version: z.int32().positive()
  })
]);
export type ExplorerMutation = z.infer<typeof explorerMutationSchema>;

export const explorerStackSchema = z.strictObject({
  revision: z.int32().positive(),
  explorers: z.array(explorerInstanceSchema)
});
export type ExplorerStack = z.infer<typeof explorerStackSchema>;

const layoutRevision = z.int32().positive();
const explorerName = z.string().trim().min(1).max(120);
export const explorerLayoutMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('add'), revision: layoutRevision, id: uuid, name: explorerName }),
  z.strictObject({
    kind: z.literal('duplicate'), revision: layoutRevision, id: uuid, sourceId: uuid,
    sourceVersion: z.int32().positive(), name: explorerName, working: explorerConfigSchema
  }),
  z.strictObject({ kind: z.literal('rename'), revision: layoutRevision, id: uuid, name: explorerName }),
  z.strictObject({ kind: z.literal('collapse'), revision: layoutRevision, id: uuid, collapsed: z.boolean() }),
  z.strictObject({ kind: z.literal('remove'), revision: layoutRevision, id: uuid }),
  z.strictObject({ kind: z.literal('reorder'), revision: layoutRevision, ids: z.array(uuid) })
]);

export function defaultExplorerConfig(): ExplorerConfig {
  return {
    version: EXPLORER_CONFIG_VERSION,
    search: '',
    format: '',
    status: '',
    priority: '',
    tag: '',
    sort: 'Recent',
    layout: 'cards',
    cardSettings: {},
    tableSettings: {}
  };
}

export function cloneExplorerConfig(config: ExplorerConfig): ExplorerConfig {
  return structuredClone(config);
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
    format: config.format,
    status: config.status,
    priority: config.priority,
    tag: config.tag,
    sort: config.sort
  };
}

export type ExplorerFilters = {
  term?: string;
  status?: string;
  priority?: string;
  format?: string;
  tag?: string;
  sort?: string;
};

export type ExplorerContext = ReturnType<typeof prepareExplorer>;

export function prepareExplorer({
  catalog,
  items,
  aliases
}: {
  catalog: readonly CatalogEntry[];
  items: readonly LibraryEntry[];
  aliases?: ReadonlyMap<string, string>;
}) {
  const active = items.filter((item) => !item.tracking.deleted);
  const allGroups = groupLibrary(active, catalog, aliases);
  const nonTvSeries = new Set<string>();
  for (const entry of catalog) {
    if (entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue') {
      nonTvSeries.add(entry.metadata.parentId);
    }
  }
  const rollups = new Map(
    allGroups.flatMap(({ root }) =>
      root.format === 'series' && !nonTvSeries.has(root.id)
        ? [[root.id, seriesRollup(root, catalog, active)] as const]
        : []
    )
  );

  const caughtUpChildren = new Set<string>();
  const trackedIds = new Set(active.map((item) => item.entry.id));
  for (const { root, items: children } of allGroups) {
    if (
      root.format === 'series' &&
      rollups.get(root.id)?.status === 'caught-up' &&
      !trackedIds.has(root.id)
    ) {
      for (const item of children) caughtUpChildren.add(item.entry.id);
    }
  }
  return { catalog, active, aliases, groups: allGroups, rollups, nonTvSeries, caughtUpChildren };
}

export function queryExplorer(
  options: {
    filters?: ExplorerFilters;
    scopeIds?: ReadonlySet<string>;
    library?: boolean;
  } & (
    | { context: ExplorerContext }
    | {
        catalog: readonly CatalogEntry[];
        items: readonly LibraryEntry[];
        aliases?: ReadonlyMap<string, string>;
      }
  )
) {
  const { filters = {}, scopeIds, library = true } = options;
  const { catalog, active, aliases, groups, rollups, caughtUpChildren } =
    'context' in options ? options.context : prepareExplorer(options);
  const term = (filters.term ?? '').trim().toLowerCase();
  if (
    !scopeIds &&
    !term &&
    !filters.format &&
    !filters.status &&
    !filters.priority &&
    !filters.tag &&
    (!filters.sort || filters.sort === 'Recent')
  ) {
    return { items: active, groups, rollups };
  }
  const rows = active.filter(
    (item) =>
      (!scopeIds || scopeIds.has(item.entry.id)) &&
      (!filters.format ||
        (filters.format === 'movie'
          ? item.entry.format === 'movie'
          : item.entry.format === 'season' ||
            item.entry.format === 'episode' ||
            item.entry.format === 'series')) &&
      (!filters.status ||
        (rollups.get(item.entry.id)?.status ?? item.tracking.status) === filters.status ||
        (library && filters.status === 'caught-up' && caughtUpChildren.has(item.entry.id))) &&
      (!filters.priority || item.tracking.priority === filters.priority) &&
      (!filters.tag || item.tracking.tags.includes(filters.tag)) &&
      item.entry.title.toLowerCase().includes(term)
  );
  if (filters.sort === 'Title') rows.sort((a, b) => a.entry.title.localeCompare(b.entry.title));
  if (filters.sort === 'Rating')
    rows.sort((a, b) => (b.tracking.rating ?? 0) - (a.tracking.rating ?? 0));
  if (filters.sort === 'Priority') {
    const order = Object.keys(priorities);
    rows.sort((a, b) => order.indexOf(a.tracking.priority) - order.indexOf(b.tracking.priority));
  }
  return { items: rows, groups: groupLibrary(rows, catalog, aliases), rollups };
}
