import { isPart, type CatalogEntry } from './catalog';
import type { CustomFieldDefinition } from './custom-fields';
import {
  compareValues,
  discoverExplorerFields,
  explorerFields,
  validPredicate,
  type ExplorerField,
  type ExplorerFieldContext,
  type ExplorerFieldValue,
  type ExplorerSharedMetadata,
  type ExplorerFilterNode,
  type ExplorerSortRule,
  type Scalar
} from './explorer-fields';
import { parseQuickFilter } from './explorer-quick-filter';
import {
  boundedFilterSchema,
  groupRuleSchema,
  legacyFilter,
  legacySort,
  sortRuleSchema,
  type ExplorerFilters
} from './explorer-schema';
import {
  groupLibrary,
  today,
  type LibraryEntry,
  type Tracking,
  type TrackingStatus
} from './tracking';
import { buildCatalogIndex, seriesRollup, type CatalogIndex, type SeriesRollup } from './tv';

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

type ExplorerMediaOptions = {
  catalog: readonly CatalogEntry[];
  items: readonly LibraryEntry[];
  records?: readonly LibraryEntry[];
  aliases?: ReadonlyMap<string, string>;
  catalogIndex?: CatalogIndex;
};

type ExplorerFieldOptions = {
  ownedEditionIds?: ReadonlySet<string>;
  customDefinitions?: readonly CustomFieldDefinition[];
  customValues?: ReadonlyMap<string, ReadonlyMap<string, ExplorerFieldValue>>;
  sharedMetadata?: ExplorerSharedMetadata;
};

type ExplorerMedia = {
  catalog: readonly CatalogEntry[];
  catalogIndex: CatalogIndex;
  active: readonly LibraryEntry[];
  activeById: ReadonlyMap<string, LibraryEntry>;
  aliases?: ReadonlyMap<string, string>;
  consumption: ReadonlyMap<string, Tracking>;
  currentDay: string;
  groups: { root: CatalogEntry; items: LibraryEntry[] }[];
  rollups: ReadonlyMap<string, SeriesRollup>;
  nonTvSeries: Set<string>;
  childRollupStatus: ReadonlyMap<string, TrackingStatus | 'caught-up'>;
  trackedRootIds: ReadonlySet<string>;
};

export type ExplorerContext = ExplorerMedia & {
  ownedEditionIds: ReadonlySet<string>;
  fields: readonly ExplorerField[];
  fieldMap: ReadonlyMap<string, ExplorerField>;
};

export function prepareExplorerMedia({
  catalog,
  items,
  records = items,
  aliases,
  catalogIndex = buildCatalogIndex(catalog)
}: ExplorerMediaOptions): ExplorerMedia {
  const consumption = new Map<string, Tracking>();
  for (const { entry, tracking } of records) consumption.set(entry.id, tracking);
  return buildExplorerMedia(catalog, catalogIndex, items, consumption, aliases);
}

function buildExplorerMedia(
  catalog: readonly CatalogEntry[],
  index: CatalogIndex,
  items: readonly LibraryEntry[],
  consumption: ReadonlyMap<string, Tracking>,
  aliases?: ReadonlyMap<string, string>,
  shared?: ExplorerMedia
): ExplorerMedia {
  const active = items.filter((item) => !item.tracking.deleted && index.byId.has(item.entry.id));
  const activeById = new Map<string, LibraryEntry>();
  for (const item of active) activeById.set(item.entry.id, item);
  const groups = groupLibrary(active, index.byId, aliases);
  const currentDay = today();
  const rollupIndexes = {
    seasonsBySeries: index.seasonsBySeries,
    episodesBySeason: index.episodesBySeason,
    consumption
  };
  const rollups = new Map<string, SeriesRollup>();
  function addRollup(entry: CatalogEntry) {
    if (
      entry.format !== 'series' ||
      index.seriesWithNonTvParts.has(entry.id) ||
      rollups.has(entry.id)
    )
      return;
    if (shared?.currentDay === currentDay) {
      const previous = shared.rollups.get(entry.id);
      const seasons = index.seasonsBySeries.get(entry.id);
      if (
        previous &&
        shared.catalogIndex.seasonsBySeries.get(entry.id) === seasons &&
        !seasons?.some(
          ({ id }) =>
            shared.catalogIndex.episodesBySeason.get(id) !== index.episodesBySeason.get(id)
        )
      ) {
        rollups.set(entry.id, previous);
        return;
      }
    }
    rollups.set(entry.id, seriesRollup(entry, catalog, active, currentDay, rollupIndexes));
  }

  // Untracked series only display progress if they have retained episode consumption.
  for (const [id, tracking] of consumption) {
    if (tracking.status !== 'completed') continue;
    const episode = index.byId.get(id);
    if (episode?.format !== 'episode') continue;
    const season = index.byId.get(episode.metadata.parentId);
    if (season?.format !== 'season' || season.metadata.number === 0) continue;
    const parent = index.byId.get(season.metadata.parentId);
    if (parent) addRollup(parent);
  }
  const trackedRootIds = new Set(activeById.keys());
  const childRollupStatus = new Map<string, TrackingStatus | 'caught-up'>();
  for (const item of active) addRollup(item.entry);
  for (const { root, items: children } of groups) {
    trackedRootIds.add(root.id);
    addRollup(root);
    const derived = !activeById.has(root.id) && rollups.get(root.id)?.status;
    if (derived) {
      for (const item of children) childRollupStatus.set(item.entry.id, derived);
    }
  }
  return {
    catalog,
    catalogIndex: index,
    active,
    activeById,
    aliases,
    consumption,
    currentDay,
    groups,
    rollups,
    nonTvSeries: index.seriesWithNonTvParts,
    childRollupStatus,
    trackedRootIds
  };
}

export function scopeExplorerMedia(
  media: ExplorerMedia,
  hiddenIds: readonly string[],
  aliases: ReadonlyMap<string, string>
): ExplorerMedia {
  const index = media.catalogIndex;
  const hidden = new Set(hiddenIds);
  const removed = new Set<CatalogEntry>();
  for (const id of hidden) {
    const entry = index.byId.get(id);
    if (entry) removed.add(entry);
  }
  let aliasedTracking = false;
  for (const [id, target] of aliases) {
    if (media.activeById.has(id)) aliasedTracking = true;
    if (hidden.has(target)) {
      const entry = index.byId.get(id);
      if (entry) removed.add(entry);
    }
  }
  if (!removed.size && !aliasedTracking) return aliases.size ? { ...media, aliases } : media;

  let catalog = media.catalog;
  let scopedIndex = index;
  if (removed.size) {
    const byId = new Map(index.byId);
    const seasonParents = new Set<string>();
    const episodeParents = new Set<string>();
    let nonTvPartsRemoved = false;
    for (const entry of removed) {
      byId.delete(entry.id);
      if (entry.format === 'season') seasonParents.add(entry.metadata.parentId);
      else if (entry.format === 'episode') episodeParents.add(entry.metadata.parentId);
      else if (isPart(entry)) nonTvPartsRemoved = true;
    }
    function withoutHidden<T extends CatalogEntry>(
      buckets: Map<string, T[]>,
      parents: Set<string>
    ) {
      if (!parents.size) return buckets;
      const scoped = new Map(buckets);
      for (const parent of parents) {
        const visible = buckets.get(parent)!.filter((entry) => byId.has(entry.id));
        if (visible.length) scoped.set(parent, visible);
        else scoped.delete(parent);
      }
      return scoped;
    }
    catalog = media.catalog.filter((entry) => byId.has(entry.id));
    let seriesWithNonTvParts = index.seriesWithNonTvParts;
    if (nonTvPartsRemoved) {
      seriesWithNonTvParts = new Set();
      for (const entry of catalog) {
        if (isPart(entry) && entry.format !== 'season' && entry.format !== 'episode')
          seriesWithNonTvParts.add(entry.metadata.parentId);
      }
    }
    scopedIndex = {
      byId,
      seasonsBySeries: withoutHidden(index.seasonsBySeries, seasonParents),
      episodesBySeason: withoutHidden(index.episodesBySeason, episodeParents),
      seriesWithNonTvParts
    };
  }
  return buildExplorerMedia(catalog, scopedIndex, media.active, media.consumption, aliases, media);
}

export function prepareExplorer(
  options: ExplorerFieldOptions & ({ media: ExplorerMedia } | ExplorerMediaOptions)
): ExplorerContext {
  const { ownedEditionIds, customDefinitions, customValues, sharedMetadata } = options;
  const media = 'media' in options ? options.media : prepareExplorerMedia(options);
  const owned = new Set<string>();
  for (const id of ownedEditionIds ?? []) owned.add(id.toLowerCase());
  const fields = discoverExplorerFields(
    media.catalog,
    media.active,
    owned,
    customDefinitions,
    customValues,
    sharedMetadata
  );
  return {
    ...media,
    ownedEditionIds: owned,
    fields,
    fieldMap: new Map(fields.map((field) => [field.id, field]))
  };
}

type Match = (ctx: ExplorerFieldContext) => boolean;

function compileFilter(
  node: ExplorerFilterNode,
  fieldMap: ReadonlyMap<string, ExplorerField>,
  moveLeadingThe: boolean
): Match | null {
  if (node.kind === 'group') {
    const children: Match[] = [];
    for (const child of node.children) {
      const match = compileFilter(child, fieldMap, moveLeadingThe);
      if (!match) return null;
      children.push(match);
    }
    if (node.op === 'all') {
      return (ctx) => {
        for (const match of children) if (!match(ctx)) return false;
        return true;
      };
    }
    const any = node.op === 'any';
    return (ctx) => {
      for (const match of children) if (match(ctx)) return any;
      return !any;
    };
  }
  const field = fieldMap.get(node.fieldId);
  const operator = field?.operators.find(({ id }) => id === node.operator);
  if (!field || !operator || !validPredicate(node, field)) return null;
  const { id, matches } = operator;
  const { value } = node;
  const plain = value as Scalar;
  const needle = id === 'contains' || id === 'not_contains' ? String(value).toLowerCase() : '';
  let scalarMatch: ((actual: Scalar) => boolean) | undefined;
  switch (id) {
    case 'eq':
      scalarMatch = (actual) => actual === plain;
      break;
    case 'neq':
      scalarMatch = (actual) => actual !== plain;
      break;
    case 'contains':
      scalarMatch = (actual) => String(actual).toLowerCase().includes(needle);
      break;
    case 'not_contains':
      scalarMatch = (actual) => !String(actual).toLowerCase().includes(needle);
      break;
    case 'gt':
      scalarMatch = (actual) => actual > plain;
      break;
    case 'gte':
      scalarMatch = (actual) => actual >= plain;
      break;
    case 'lt':
      scalarMatch = (actual) => actual < plain;
      break;
    case 'lte':
      scalarMatch = (actual) => actual <= plain;
      break;
  }
  if (!matches && !scalarMatch) return null;
  const read = titleAware(field.getValue, moveLeadingThe && field.id === 'title');
  const applicable = field.isApplicable;
  return (ctx) => {
    if (applicable && !applicable(ctx)) return false;
    const actual = read(ctx);
    if (matches) return matches(actual, value);
    if (actual === null) return false;
    if (Array.isArray(actual)) {
      if (id === 'neq' || id === 'not_contains') return !actual.includes(plain);
      if (id === 'eq' || id === 'contains') return actual.includes(plain);
      return actual.some(scalarMatch!);
    }
    return scalarMatch!(actual);
  };
}

export function formatLeadingThe(title: string): string {
  const match = title.match(/^\s*(the)\s+(.+?)\s*$/i);
  return match ? `${match[2]}, ${match[1]}` : title;
}

export type ExplorerCandidate = { entry: CatalogEntry; tracking: Tracking | null };

function titleAware(
  read: ExplorerField['getValue'],
  moveLeadingThe: boolean
): ExplorerField['getValue'] {
  if (!moveLeadingThe) return read;
  return (ctx) => {
    const value = read(ctx);
    return typeof value === 'string' ? formatLeadingThe(value) : value;
  };
}

function makeFieldContext(context: ExplorerContext, library: boolean): ExplorerFieldContext {
  const { rollups, childRollupStatus, ownedEditionIds, catalogIndex, currentDay, consumption } =
    context;
  return {
    entry: undefined!,
    tracking: null,
    consumption,
    rollups,
    childRollupStatus,
    library,
    ownedEditionIds,
    catalogIndex,
    currentDay
  };
}

type CompiledSort = ExplorerSortRule & {
  read: ExplorerField['getValue'];
  isApplicable: ExplorerField['isApplicable'];
  compare: typeof compareValues;
};

function compileSorts(
  sorts: readonly ExplorerSortRule[],
  fields: ReadonlyMap<string, ExplorerField>,
  moveLeadingThe: boolean
): CompiledSort[] | null {
  if (sorts.length > 20) return null;
  const rules: CompiledSort[] = [];
  for (const sort of sorts) {
    const field = fields.get(sort.fieldId);
    if (!field?.sortable || !sortRuleSchema.safeParse(sort).success) return null;
    rules.push({
      ...sort,
      read: titleAware(
        field.getSortValue ?? field.getValue,
        moveLeadingThe && field.id === 'title'
      ),
      isApplicable: field.isApplicable,
      compare: field.compareSortValues ?? compareValues
    });
  }
  return rules;
}

function sortCandidates<T>(
  rows: T[],
  rules: readonly CompiledSort[],
  ctx: ExplorerFieldContext,
  candidateOf: (row: T) => ExplorerCandidate
): void {
  if (rows.length < 2 || !rules.length) return;
  // Compute sort keys once per row, keeping inapplicable fields distinct from missing values.
  const decorated = rows.map((row) => {
    const { entry, tracking } = candidateOf(row);
    ctx.entry = entry;
    ctx.tracking = tracking;
    const keys = rules.map((sort) => {
      if (sort.isApplicable && !sort.isApplicable(ctx)) return { rank: 2, value: null };
      const value = sort.read(ctx);
      return { rank: value === null || (Array.isArray(value) && !value.length) ? 1 : 0, value };
    });
    return { row, id: entry.id, keys };
  });
  decorated.sort((a, b) => {
    for (let i = 0; i < rules.length; i++) {
      const sort = rules[i];
      const left = a.keys[i];
      const right = b.keys[i];
      if (left.rank || right.rank) {
        if (!left.rank || !right.rank)
          return (left.rank ? 1 : -1) * (sort.missing === 'last' ? 1 : -1);
        if (left.rank !== right.rank) return left.rank - right.rank;
        continue;
      }
      const result = sort.compare(left.value!, right.value!);
      if (result) return sort.direction === 'asc' ? result : -result;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  for (let i = 0; i < decorated.length; i++) rows[i] = decorated[i].row;
}

export function sortExplorerRows<T>(
  context: ExplorerContext,
  rows: T[],
  sorts: readonly ExplorerSortRule[],
  entryOf: (row: T) => CatalogEntry,
  moveLeadingThe: boolean
): void {
  const rules = compileSorts(sorts, context.fieldMap, moveLeadingThe);
  if (!rules?.length) return;
  sortCandidates(rows, rules, makeFieldContext(context, true), (row) => {
    const entry = entryOf(row);
    return context.activeById.get(entry.id) ?? { entry, tracking: null };
  });
}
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
    temporarilyVisibleHiddenIds?: ReadonlySet<string>;
    library?: boolean;
    fields?: readonly ExplorerField[];
    moveLeadingThe?: boolean;
  } & ({ context: ExplorerContext } | (ExplorerMediaOptions & ExplorerFieldOptions))
) {
  const { filters = {}, scopeIds, library = true, moveLeadingThe = true } = options;
  const context = 'context' in options ? options.context : prepareExplorer(options);
  const { catalog, catalogIndex, active, activeById, aliases, groups, rollups, trackedRootIds } =
    context;
  const fields = options.fields ?? context.fields;
  const fieldMap = options.fields
    ? new Map(fields.map((field) => [field.id, field]))
    : context.fieldMap;
  const parsedTerm = parseQuickFilter(filters.term ?? '', fields);
  const term = parsedTerm.textTerm.toLowerCase();
  const quickPredicates = parsedTerm.predicates;
  const selection =
    filters.selectedIds == null
      ? null
      : resolveExplorerSelection(filters.selectedIds, catalog, aliases).ids;
  const explicitEntries = selection !== null || scopeIds !== undefined;
  type Candidate = ExplorerCandidate;
  const filter = filters.filter ?? legacyFilter(filters);
  const hasHiddenFilter = (node: ExplorerFilterNode): boolean =>
    node.kind === 'predicate'
      ? node.fieldId === 'tracking.hidden'
      : node.children.some(hasHiddenFilter);
  const explicitlyFiltersHidden = hasHiddenFilter(filter) || quickPredicates.some(hasHiddenFilter);
  const sorts = filters.sorts ?? (filters.sort ? [legacySort(filters.sort)] : []);
  const testFilter = boundedFilterSchema.safeParse(filter).success
    ? compileFilter(filter, fieldMap, moveLeadingThe)
    : null;
  const quickTests = quickPredicates.map((predicate) =>
    compileFilter(predicate, fieldMap, moveLeadingThe)
  );
  const sortRules = compileSorts(sorts, fieldMap, moveLeadingThe);
  const valid =
    parsedTerm.errors.length === 0 &&
    testFilter !== null &&
    quickTests.every((test) => test !== null) &&
    sortRules !== null &&
    (filters.limit == null || (Number.isSafeInteger(filters.limit) && filters.limit > 0));
  const ctx = makeFieldContext(context, library);
  const matches: Candidate[] = [];
  const metadataFields = fields.filter((field) =>
    ['catalog.companies', 'catalog.people', 'catalog.franchises'].includes(field.id)
  );
  const matchesTerm = (entry: CatalogEntry) => {
    if (!term) return true;
    if (entry.title.toLowerCase().includes(term)) return true;
    if (moveLeadingThe && formatLeadingThe(entry.title).toLowerCase().includes(term)) return true;
    ctx.entry = entry;
    return metadataFields.some((field) => {
      const values = field.getValue(ctx);
      return (
        Array.isArray(values) && values.some((value) => String(value).toLowerCase().includes(term))
      );
    });
  };
  function consider(entry: CatalogEntry, item?: LibraryEntry) {
    if (
      (scopeIds && !scopeIds.has(entry.id)) ||
      (selection && !selection.has(entry.id)) ||
      (!explicitlyFiltersHidden &&
        context.consumption.get(entry.id)?.hidden &&
        !options.temporarilyVisibleHiddenIds?.has(entry.id)) ||
      !matchesTerm(entry)
    )
      return;
    ctx.entry = entry;
    ctx.tracking = item?.tracking ?? null;
    if (!testFilter!(ctx)) return;
    for (const test of quickTests) if (!test!(ctx)) return;
    matches.push(item ?? { entry, tracking: null });
  }
  if (valid) {
    for (const item of active) consider(item.entry, item);
    for (const entry of catalog) {
      if (
        explicitEntries
          ? !activeById.has(entry.id)
          : !isPart(entry) && !trackedRootIds.has(entry.id)
      )
        consider(entry);
    }
    sortCandidates(matches, sortRules, ctx, (candidate) => candidate);
    if (filters.limit != null) matches.splice(filters.limit);
  }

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
    const read = titleAware(field.getValue, moveLeadingThe && field.id === 'title');
    const optionIndex = field.options
      ? new Map(field.options.map((option, index) => [option.value, index]))
      : null;
    const optionLabel = field.options
      ? new Map(field.options.map((option) => [option.value, option.label]))
      : null;
    const useCustomSort =
      rule.bucket === undefined &&
      rule.width === undefined &&
      field.compareSortValues !== undefined;
    const buckets = new Map<
      string,
      { rank: 0 | 1 | 2; label: string; order: Scalar; matches: Candidate[]; ids: Set<string> }
    >();
    for (const candidate of candidates) {
      ctx.entry = candidate.entry;
      ctx.tracking = candidate.tracking;
      const applicable = field.isApplicable?.(ctx) ?? true;
      const value = applicable ? read(ctx) : null;
      const values = Array.isArray(value) ? value : value === null ? [] : [value];
      const members = values.length ? values : [null];
      for (const member of members) {
        let rank: 0 | 1 | 2 = 0;
        let identity: string;
        let label: string;
        let order: Scalar;
        if (member === null) {
          rank = applicable ? 1 : 2;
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
          const memberStr = String(member);
          label = optionLabel?.get(memberStr) ?? memberStr;
          order =
            optionIndex !== null && field.getSortValue
              ? (optionIndex.get(memberStr) ?? Number.MAX_SAFE_INTEGER)
              : member;
        }
        let bucket = buckets.get(identity);
        if (!bucket) {
          bucket = { rank, label, order, matches: [], ids: new Set() };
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
        if (a.rank !== b.rank) return a.rank - b.rank;
        const cmp =
          useCustomSort && a.rank === 0
            ? field.compareSortValues!(a.order, b.order)
            : compareValues(a.order, b.order);
        const order = cmp || aKey.localeCompare(bKey);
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
    : matches.flatMap(({ entry, tracking }) => (tracking ? [activeById.get(entry.id)!] : []));
  return {
    items: rows,
    groups: unchanged ? groups : groupLibrary(rows, catalogIndex.byId, aliases),
    rollups,
    matches,
    resultGroups,
    groupingError
  };
}
