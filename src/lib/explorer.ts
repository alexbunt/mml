import type { CatalogEntry } from './catalog';
import { groupLibrary, priorities, type LibraryEntry } from './tracking';
import { seriesRollup } from './tv';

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
