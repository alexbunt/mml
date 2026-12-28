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
  type ExplorerFilterNode,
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
import { buildCatalogIndex, seriesRollup } from './tv';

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
  const index = buildCatalogIndex(catalog);
  const active = items.filter((item) => !item.tracking.deleted && index.byId.has(item.entry.id));
  const consumptionItems = (records ?? items).filter((item) => index.byId.has(item.entry.id));
  const consumptionMap = new Map(consumptionItems.map((item) => [item.entry.id, item.tracking]));
  const allGroups = groupLibrary(active, catalog, aliases);
  const currentDay = today();
  const rollupIndexes = {
    seasonsBySeries: index.seasonsBySeries,
    episodesBySeason: index.episodesBySeason,
    consumption: consumptionMap
  };
  const rollups = new Map(
    catalog.flatMap((entry) =>
      entry.format === 'series' && !index.seriesWithNonTvParts.has(entry.id)
        ? [
            [
              entry.id,
              seriesRollup(entry, catalog, consumptionItems, currentDay, rollupIndexes)
            ] as const
          ]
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
    catalogIndex: index,
    active,
    aliases,
    ownedEditionIds: normalizedOwnedEditionIds,
    groups: allGroups,
    rollups,
    nonTvSeries: index.seriesWithNonTvParts,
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
    const ctx = fieldContext(candidate);
    if (field.isApplicable && !field.isApplicable(ctx)) return false;
    const raw = field.getValue(ctx);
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
    // Schwartzian transform: compute sort keys once per candidate instead of O(N log N).
    const decorated = matches.map((candidate) => {
      const ctx = fieldContext(candidate);
      const keys = rules.map((sort) => {
        const applicable = sort.isApplicable?.(ctx) ?? true;
        const value = applicable ? sort.read(ctx) : null;
        const missing = value === null || (Array.isArray(value) && !value.length);
        return { applicable, value, missing };
      });
      return { candidate, keys };
    });
    decorated.sort((a, b) => {
      for (let i = 0; i < rules.length; i++) {
        const sort = rules[i]!;
        const left = a.keys[i]!;
        const right = b.keys[i]!;
        if (left.missing || right.missing) {
          if (left.missing !== right.missing)
            return (left.missing ? 1 : -1) * (sort.missing === 'last' ? 1 : -1);
          if (left.applicable !== right.applicable) return left.applicable ? -1 : 1;
          continue;
        }
        const result = sort.compare
          ? sort.compare(left.value!, right.value!)
          : compareValues(left.value!, right.value!);
        if (result) return sort.direction === 'asc' ? result : -result;
      }
      return a.candidate.entry.id < b.candidate.entry.id
        ? -1
        : a.candidate.entry.id > b.candidate.entry.id
          ? 1
          : 0;
    });
    for (let i = 0; i < decorated.length; i++) matches[i] = decorated[i]!.candidate;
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
      const ctx = fieldContext(candidate);
      const applicable = field.isApplicable?.(ctx) ?? true;
      const raw = applicable ? field.getValue(ctx) : null;
      const value =
        moveLeadingThe && field.id === 'title' && typeof raw === 'string'
          ? formatLeadingThe(raw)
          : raw;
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
