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
import {
  identifiableNext,
  partLabel,
  seriesReleasedEpisodeCount,
  seriesSeasonCount,
  type CatalogIndex,
  type SeriesRollup
} from './tv';

export type Scalar = string | number | boolean;

export type ExplorerSharedMetadata = Readonly<
  Record<string, { companies: string[]; people: string[]; franchises: string[] }>
>;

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
  consumption?: ReadonlyMap<string, Tracking>;
  rollups: ReadonlyMap<string, SeriesRollup>;
  childRollupStatus: ReadonlyMap<string, TrackingStatus | 'caught-up'>;
  library: boolean;
  ownedEditionIds: ReadonlySet<string>;
  catalogIndex?: CatalogIndex;
  currentDay?: string;
};
export type ExplorerFieldValue = Scalar | Scalar[] | null;
export type ExplorerField = {
  id: string;
  label: string;
  defaultLabel?: string;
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
const excludedSchemaFields = new Set([
  'catalog.id',
  'catalog.poster',
  'catalog.references.provider',
  'catalog.references.mediaType',
  'catalog.editions.id',
  'catalog.metadata.parentId',
  'catalog.metadata.volumeId',
  'catalog.metadata.episodeCount',
  'catalog.metadata.loadedEpisodeNumbers',
  'catalog.metadata.refreshedAt',
  'tracking.entryId',
  'tracking.version',
  'tracking.deleted',
  'tracking.hidden',
  'tracking.progress.format',
  'tracking.queueOrder'
]);
const schemaLeaves = new Map<string, Leaf>();
function describe(schema: z.core.$ZodType, path: string, multiple = false): void {
  if (excludedSchemaFields.has(path)) return;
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

type DiscoveryNode = {
  children: Map<string, DiscoveryNode>;
  leaf?: { index: number; suggest: boolean };
};
type Discovery = {
  present: Uint8Array;
  suggestions: (Set<string> | undefined)[];
  complete: Uint8Array;
};
type Probe = (value: unknown, state: Discovery) => boolean;

function childOf(node: DiscoveryNode, key: string): DiscoveryNode {
  let child = node.children.get(key);
  if (!child) node.children.set(key, (child = { children: new Map() }));
  return child;
}

function buildDiscovery() {
  const root: DiscoveryNode = { children: new Map() };
  let index = 0;
  for (const [key, leaf] of schemaLeaves) {
    let node = root;
    for (const part of key.split('.')) node = childOf(node, part);
    node.leaf = {
      index: index++,
      suggest: leaf.multiple && leaf.type === 'string' && !leaf.choices
    };
  }

  let branchCount = 0;
  function compile(node: DiscoveryNode): Probe {
    if (node.leaf) {
      const { index, suggest } = node.leaf;
      if (!suggest) {
        return (value, { present }) => {
          if (present[index]) return true;
          if (value == null || value === '' || (Array.isArray(value) && !value.length))
            return false;
          present[index] = 1;
          return true;
        };
      }
      return (value, { present, suggestions }) => {
        if (Array.isArray(value)) {
          if (value.length) present[index] = 1;
          for (const item of value) {
            if (item.length > 0 && item.length <= 200) (suggestions[index] ??= new Set()).add(item);
          }
        } else if (typeof value === 'string' && value.length) {
          present[index] = 1;
          if (value.length <= 200) (suggestions[index] ??= new Set()).add(value);
        }
        return false;
      };
    }

    const branch = branchCount++;
    const children = [...node.children].map(([key, child]) => ({ key, probe: compile(child) }));
    const visit: Probe = (value, state) => {
      if (state.complete[branch]) return true;
      if (Array.isArray(value)) {
        for (const item of value) if (visit(item, state)) return true;
      } else if (value != null) {
        const row = value as Record<string, unknown>;
        let complete = true;
        for (const { key, probe } of children) {
          if (!probe(row[key], state)) complete = false;
        }
        // A branch without suggestions (e.g. history) needs no more rows once found.
        if (complete) state.complete[branch] = 1;
        return complete;
      }
      return false;
    };
    return visit;
  }
  const catalog = compile(root.children.get('catalog')!);
  const tracking = compile(root.children.get('tracking')!);
  return { catalog, tracking, branchCount };
}

const discovery = buildDiscovery();

function collectDiscovery(catalog: readonly CatalogEntry[], items: readonly LibraryEntry[]) {
  const state: Discovery = {
    present: new Uint8Array(schemaLeaves.size),
    suggestions: [],
    complete: new Uint8Array(discovery.branchCount)
  };
  let hasNonMovies = false;
  let hasEditions = false;
  let hasSeries = false;
  let hasSeasons = false;
  let hasHistory = false;
  let hasReviews = false;
  let hasTags = false;
  for (const entry of catalog) {
    discovery.catalog(entry, state);
    hasNonMovies ||= entry.format !== 'movie';
    hasEditions ||= Boolean(entry.editions?.length);
    hasSeries ||= entry.format === 'series';
    hasSeasons ||= entry.format === 'season';
  }
  for (const { tracking } of items) {
    discovery.tracking(tracking, state);
    hasHistory ||= tracking.history.length > 0;
    hasReviews ||= tracking.review.trim().length > 0;
    hasTags ||= tracking.tags.length > 0;
  }
  return {
    ...state,
    hasNonMovies,
    hasEditions,
    hasSeries,
    hasSeasons,
    hasHistory,
    hasReviews,
    hasTags
  };
}

function readLeaf(value: unknown, path: readonly string[], index = 0): Scalar | Scalar[] | null {
  if (Array.isArray(value)) {
    return value.flatMap((item) => readLeaf(item, path, index) ?? []);
  }
  if (index === path.length) {
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      ? value
      : null;
  }
  const key = path[index];
  return value && typeof value === 'object'
    ? readLeaf((value as Record<string, unknown>)[key], path, index + 1)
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
    .replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`)
    .replace(/^./, (s) => s.toUpperCase());

const defaultFieldLabels: Readonly<Record<string, string>> = {
  title: 'Title',
  'catalog.year': 'Year',
  'catalog.overview': 'Overview',
  'catalog.classifications': 'Classifications',
  'catalog.references.externalId': 'Upstream reference',
  'catalog.editions.title': 'Edition title',
  'catalog.editions.runtime': 'Edition runtime',
  'catalog.editions.pages': 'Edition pages',
  'catalog.editions.identifiers': 'Edition identifiers',
  format: 'Format',
  'catalog.metadata.runtime': 'Runtime',
  'catalog.metadata.seriesStatus': 'Series status',
  'catalog.metadata.number': 'Part number',
  'catalog.metadata.airDate': 'Air date',
  'catalog.metadata.releaseDate': 'Release date',
  'catalog.metadata.pages': 'Pages',
  status: 'Status',
  priority: 'Priority',
  rating: 'Rating',
  favourite: 'Favourite',
  'tracking.review': 'Review',
  tag: 'Tags',
  'tracking.progress.minutes': 'Progress (min)',
  'tracking.progress.pages': 'Progress (pages)',
  'tracking.progress.percentage': 'Progress (%)',
  'tracking.history.started': 'Started',
  'tracking.history.finished': 'Finished',
  recent: 'Last updated'
};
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
  'catalog.references.externalId': ['reference', 'upstream-reference'],
  'catalog.metadata.airDate': ['first-air-date']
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

function isTvSeries({ entry, catalogIndex }: ExplorerFieldContext): boolean {
  return entry.format === 'series' && !catalogIndex?.seriesWithNonTvParts.has(entry.id);
}

function seriesTotalEpisodes(context: ExplorerFieldContext): number {
  const rollup = context.rollups.get(context.entry.id);
  if (rollup) return rollup.total;
  if (!context.catalogIndex) return 0;
  return seriesReleasedEpisodeCount(context.entry.id, context.catalogIndex, context.currentDay);
}

function computeCompletionPercent(context: ExplorerFieldContext): number | null {
  const { entry, tracking, rollups } = context;
  if (isTvSeries(context)) {
    if (tracking?.status === 'completed') return 100;
    const watched = rollups.get(entry.id)?.watched ?? 0;
    const total = seriesTotalEpisodes(context);
    if (total > 0 && (tracking !== null || watched > 0)) {
      return Math.min(100, Math.round((watched / total) * 100));
    }
    if (tracking?.progress.format === 'series') return tracking.progress.percentage;
    return null;
  }
  if (!tracking) return null;
  if (tracking.status === 'completed') return 100;
  if ('percentage' in tracking.progress) return tracking.progress.percentage;
  if ('minutes' in tracking.progress) {
    const runtime =
      entry.format === 'movie' || entry.format === 'episode' ? entry.metadata.runtime : null;
    if (runtime && runtime > 0) {
      return Math.min(100, Math.round((tracking.progress.minutes / runtime) * 100));
    }
    return tracking.progress.minutes === 0 ? 0 : null;
  }
  if ('pages' in tracking.progress) {
    const pages =
      entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue'
        ? entry.metadata.pages
        : null;
    if (pages && pages > 0) {
      return Math.min(100, Math.round((tracking.progress.pages / pages) * 100));
    }
    return tracking.progress.pages === 0 ? 0 : null;
  }
  return null;
}

export function discoverExplorerFields(
  catalog: readonly CatalogEntry[],
  items: readonly LibraryEntry[],
  ownedEditionIds: ReadonlySet<string> = new Set(),
  customDefinitions: readonly CustomFieldDefinition[] = [],
  customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>,
  sharedMetadata: ExplorerSharedMetadata = {}
): ExplorerField[] {
  const fields: ExplorerField[] = [];
  // Reserve built-in ownership/derived flags and aliases so dynamic leaves and custom fields cannot claim them.
  const usedFlags = new Set<string>([
    'owned',
    'owned-editions',
    'tracked',
    'hidden',
    'seasons',
    'season-count',
    'episodes',
    'episode-count',
    'total-episodes',
    'watched-episodes',
    'remaining-episodes',
    'next-episode',
    'completion',
    'progress',
    'completions',
    'watches',
    'watch-count',
    'last-finished',
    'last-watched',
    'first-started',
    'has-review',
    'reviewed',
    'tag-count',
    'companies',
    'people',
    'franchises',
    ...Object.values(fieldCliAliases).flat()
  ]);
  const {
    present,
    suggestions,
    hasNonMovies,
    hasEditions,
    hasSeries,
    hasSeasons,
    hasHistory,
    hasReviews,
    hasTags
  } = collectDiscovery(catalog, items);
  let index = 0;
  for (const [key, { type, multiple, choices }] of schemaLeaves) {
    const fieldIndex = index++;
    const [source, ...path] = key.split('.');
    const id = savedIds.get(key) ?? key;
    const category: ExplorerFieldCategory = source === 'catalog' ? 'catalog' : 'tracking';
    const cliFlag = allocateCliFlag(deriveCliFlagCandidate(id, key, path), source, key, usedFlags);
    const aliases = fieldCliAliases[id];
    const field: ExplorerField = {
      id,
      label: defaultFieldLabels[id] ?? humanize(id === key ? path.join('.') : id),
      category,
      cliFlag,
      ...(aliases ? { cliAliases: aliases } : {}),
      present: present[fieldIndex] === 1,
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
      getValue:
        path.length === 1 && !multiple
          ? ({ entry, tracking }) =>
              ((source === 'catalog' ? entry : tracking) as Record<string, Scalar> | null)?.[
                path[0]
              ] ?? null
          : ({ entry, tracking }) => readLeaf(source === 'catalog' ? entry : tracking, path)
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
      const labels = hasNonMovies ? genericStatusLabels : movieStatusLabels;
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
    } else if (key === 'tracking.progress.minutes') {
      field.unit = ' min';
      field.isApplicable = ({ entry }) => entry.format === 'movie' || entry.format === 'episode';
    } else if (key === 'tracking.progress.pages') {
      field.unit = ' pages';
      field.isApplicable = ({ entry }) =>
        entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue';
    } else if (key === 'tracking.progress.percentage') {
      field.unit = '%';
      field.isApplicable = ({ entry }) => entry.format === 'series' || entry.format === 'season';
    }

    if (type === 'boolean') {
      field.suggestions = booleanChoices;
      if (path.length === 1) field.quick = booleanChoices;
    } else if (field.options) {
      field.suggestions = field.options;
      if (path.length === 1) field.quick = field.options;
    } else if (multiple && type === 'string') {
      const values = suggestions[fieldIndex];
      if (values?.size) {
        const distinct = [...values].sort().map((value) => ({ value, label: value }));
        field.suggestions = distinct;
        if (path.length === 1) field.quick = distinct;
      }
    }
    fields.push(field);
  }
  for (const [key, label] of [
    ['companies', 'Companies'],
    ['people', 'People'],
    ['franchises', 'Franchises']
  ] as const) {
    const values = new Set<string>();
    for (const entry of catalog) {
      for (const value of sharedMetadata[entry.id]?.[key] ?? []) values.add(value);
    }
    const suggestions = [...values].sort().map((value) => ({ value, label: value }));
    fields.push({
      id: `catalog.${key}`,
      label,
      category: 'catalog',
      cliFlag: key,
      type: 'string',
      operators: containsOperators,
      sortable: true,
      present: values.size > 0,
      suggestions,
      quick: suggestions,
      getValue: ({ entry }) => sharedMetadata[entry.id]?.[key] ?? []
    });
  }
  const hasOwnershipData = ownedEditionIds.size > 0 || hasEditions;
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
    id: 'tracking.hidden',
    label: 'Hidden',
    category: 'tracking',
    cliFlag: 'hidden',
    type: 'boolean',
    operators: booleanOperators,
    sortable: true,
    quick: booleanChoices,
    suggestions: booleanChoices,
    present: true,
    getValue: ({ entry, tracking, consumption }) =>
      consumption?.get(entry.id)?.hidden ?? tracking?.hidden ?? false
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
  fields.push({
    id: 'seasonCount',
    label: 'Seasons',
    category: 'derived',
    cliFlag: 'seasons',
    cliAliases: ['season-count'],
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasSeries && hasSeasons,
    isApplicable: isTvSeries,
    getValue: (context) => {
      if (!isTvSeries(context) || !context.catalogIndex) return null;
      const count = seriesSeasonCount(context.entry.id, context.catalogIndex);
      return count > 0 ? count : null;
    }
  });
  fields.push({
    id: 'episodeCount',
    label: 'Episodes',
    category: 'derived',
    cliFlag: 'episodes',
    cliAliases: ['episode-count', 'total-episodes'],
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasSeasons,
    isApplicable: (context) => isTvSeries(context) || context.entry.format === 'season',
    getValue: (context) => {
      if (context.entry.format === 'season') {
        return (
          context.entry.metadata.episodeCount ??
          (context.catalogIndex?.episodesBySeason.get(context.entry.id)?.length || null)
        );
      }
      if (!isTvSeries(context)) return null;
      const total = seriesTotalEpisodes(context);
      return total > 0 ? total : null;
    }
  });
  fields.push({
    id: 'watchedEpisodes',
    label: 'Watched episodes',
    category: 'derived',
    cliFlag: 'watched-episodes',
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasSeries,
    isApplicable: isTvSeries,
    getValue: (context) => {
      if (!isTvSeries(context)) return null;
      return context.rollups.get(context.entry.id)?.watched ?? 0;
    }
  });
  fields.push({
    id: 'remainingEpisodes',
    label: 'Remaining episodes',
    category: 'derived',
    cliFlag: 'remaining-episodes',
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasSeries && hasSeasons,
    isApplicable: isTvSeries,
    getValue: (context) => {
      if (!isTvSeries(context)) return null;
      const total = seriesTotalEpisodes(context);
      if (total <= 0) return null;
      const watched = context.rollups.get(context.entry.id)?.watched ?? 0;
      return Math.max(0, total - watched);
    }
  });
  fields.push({
    id: 'nextEpisode',
    label: 'Next episode',
    category: 'derived',
    cliFlag: 'next-episode',
    type: 'string',
    operators: textOperators,
    sortable: true,
    present: hasSeries && hasSeasons,
    isApplicable: isTvSeries,
    getValue: (context) => {
      if (!isTvSeries(context) || !context.catalogIndex) return null;
      const rollup = context.rollups.get(context.entry.id);
      if (!rollup?.next) return null;
      const next = identifiableNext(
        context.entry as Extract<CatalogEntry, { format: 'series' }>,
        rollup.next,
        context.catalogIndex
      );
      if (!next) return null;
      const label = partLabel(next, context.catalogIndex.byId);
      return label ? `${label} · ${next.title}` : next.title;
    }
  });
  fields.push({
    id: 'completion',
    label: 'Completion',
    category: 'derived',
    cliFlag: 'completion',
    cliAliases: ['progress'],
    type: 'number',
    unit: '%',
    operators: numberOperators,
    sortable: true,
    present: items.length > 0,
    getValue: computeCompletionPercent
  });
  fields.push({
    id: 'completions',
    label: 'Completions',
    category: 'derived',
    cliFlag: 'completions',
    cliAliases: ['watches', 'watch-count'],
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasHistory,
    getValue: ({ tracking }) =>
      tracking ? tracking.history.filter((entry) => entry.finished !== null).length : null
  });
  fields.push({
    id: 'lastFinished',
    label: 'Last finished',
    category: 'derived',
    cliFlag: 'last-finished',
    cliAliases: ['last-watched'],
    type: 'date',
    operators: dateOperators,
    sortable: true,
    present: hasHistory,
    getValue: ({ tracking }) => {
      if (!tracking) return null;
      let latest: string | null = null;
      for (const item of tracking.history) {
        if (item.finished && (!latest || item.finished > latest)) latest = item.finished;
      }
      return latest;
    }
  });
  fields.push({
    id: 'firstStarted',
    label: 'First started',
    category: 'derived',
    cliFlag: 'first-started',
    type: 'date',
    operators: dateOperators,
    sortable: true,
    present: hasHistory,
    getValue: ({ tracking }) => {
      if (!tracking) return null;
      let earliest: string | null = null;
      for (const item of tracking.history) {
        if (item.started && (!earliest || item.started < earliest)) earliest = item.started;
      }
      return earliest;
    }
  });
  fields.push({
    id: 'hasReview',
    label: 'Has review',
    category: 'derived',
    cliFlag: 'has-review',
    cliAliases: ['reviewed'],
    type: 'boolean',
    operators: booleanOperators,
    sortable: true,
    quick: booleanChoices,
    suggestions: booleanChoices,
    present: hasReviews,
    getValue: ({ tracking }) => Boolean(tracking?.review.trim())
  });
  fields.push({
    id: 'tagCount',
    label: 'Tag count',
    category: 'derived',
    cliFlag: 'tag-count',
    type: 'number',
    operators: numberOperators,
    sortable: true,
    present: hasTags,
    getValue: ({ tracking }) => (tracking ? tracking.tags.length : null)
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

export function defaultTableFields(
  fields: readonly ExplorerField[],
  include: (field: ExplorerField) => boolean
): ExplorerField[] {
  const rank = (field: ExplorerField) => (field.id === 'title' ? 0 : field.quick ? 1 : 2);
  return fields.filter(include).sort((a, b) => rank(a) - rank(b));
}

export function resolveTableFields(
  fields: readonly ExplorerField[],
  columns: readonly string[] | undefined,
  isEnabled: (field: ExplorerField) => boolean,
  fallbackInclude: (field: ExplorerField) => boolean = isEnabled
): ExplorerField[] {
  if (columns === undefined) return defaultTableFields(fields, fallbackInclude);
  const byId = new Map(fields.map((field) => [field.id, field]));
  const resolved: ExplorerField[] = [];
  const title = byId.get('title');
  if (title) resolved.push(title);
  for (const id of columns) {
    if (id === 'title') continue;
    const field = byId.get(id);
    if (field && isEnabled(field)) resolved.push(field);
  }
  return resolved;
}

export function resolveCardFields(
  fields: readonly ExplorerField[],
  configured: readonly string[] | undefined,
  isEnabled: (field: ExplorerField) => boolean
): ExplorerField[] | undefined {
  if (configured === undefined) return undefined;
  const byId = new Map(fields.map((field) => [field.id, field]));
  const resolved: ExplorerField[] = [];
  for (const id of configured) {
    if (id === 'title') continue;
    const field = byId.get(id);
    if (field && isEnabled(field)) resolved.push(field);
  }
  return resolved;
}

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
