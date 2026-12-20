import { expect, test } from 'bun:test';
import type { CatalogEntry } from '../src/lib/catalog';
import {
  defaultExplorerConfig,
  type ExplorerConfig,
  type ExplorerFilterNode,
  explorerConfigSchema,
  explorerConfigToFilters,
  explorerFields,
  cloneExplorerConfig,
  explorerConfigsEqual,
  explorerInstanceSchema,
  explorerMutationSchema,
  prepareExplorer,
  queryExplorer,
  resolveExplorerSelection,
  explorerPresetStateSchema,
  explorerPresetMutationSchema,
  explorerStackSchema
} from '../src/lib/explorer';
import { trackEntry } from '../src/lib/tracking';

function fields(id: number, title: string) {
  return {
    id: `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title,
    year: null,
    poster: null,
    overview: '',
    classifications: [],
    references: []
  };
}

const show = {
  ...fields(1, 'Contextual Show'),
  format: 'series',
  metadata: {}
} satisfies CatalogEntry;
const season = {
  ...fields(2, 'First Season'),
  format: 'season',
  metadata: { parentId: show.id, number: 1, episodeCount: 2 }
} satisfies CatalogEntry;
const first = {
  ...fields(3, 'First Episode'),
  format: 'episode',
  metadata: { parentId: season.id, number: 1 }
} satisfies CatalogEntry;
const second = {
  ...fields(4, 'Second Episode'),
  format: 'episode',
  metadata: { parentId: season.id, number: 2 }
} satisfies CatalogEntry;
const movie = {
  ...fields(5, 'Standalone'),
  format: 'movie',
  metadata: { runtime: null }
} satisfies CatalogEntry;
const catalog = [show, season, first, second, movie];

test('prepared context reuses groups and rollups while respecting query scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.status = 'completed';
  secondItem.tracking.status = 'completed';
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });

  const all = queryExplorer({ context });
  expect(all.groups).toBe(context.groups);
  expect(all.rollups).toBe(context.rollups);
  const scoped = queryExplorer({
    context,
    scopeIds: new Set([first.id]),
    filters: { status: 'caught-up' }
  });
  expect(scoped.items).toEqual([firstItem]);
  expect(scoped.rollups).toBe(context.rollups);
  expect(queryExplorer({ context, filters: { term: 'second' } }).items).toEqual([secondItem]);
});

test('resetting filters on a restricted prepared context keeps only supplied active entries', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  const deleted = trackEntry(season, 4);
  deleted.tracking.deleted = true;
  const groups = prepareExplorer({ catalog, items: [firstItem, secondItem, movieItem] }).groups;
  const options = { catalog, items: [firstItem, deleted], groups };
  const context = prepareExplorer(options);

  expect(queryExplorer({ context, filters: { term: 'first episode' } }).items).toEqual([firstItem]);
  const reset = queryExplorer({ context, filters: { term: '' } });
  expect(reset.items).toEqual([firstItem]);
  expect(reset.groups).toEqual([{ root: show, items: [firstItem] }]);
});

test('scope and title search only match active supplied entries before grouping', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  const deleted = trackEntry(season, 4);
  deleted.tracking.deleted = true;
  const items = [firstItem, secondItem, movieItem, deleted];
  const scopeIds = new Set([first.id, movie.id, season.id]);
  const query = (term: string) => queryExplorer({ catalog, items, scopeIds, filters: { term } });

  expect(query('').items).toEqual([firstItem, movieItem]);
  expect(query('').groups).toEqual([
    { root: show, items: [firstItem] },
    { root: movie, items: [movieItem] }
  ]);
  expect(query('contextual').items).toEqual([]);
  expect(query('second').items).toEqual([]);
  expect(query(' FIRST ').items).toEqual([firstItem]);
  expect(query('').items).toEqual([firstItem, movieItem]);
  expect(queryExplorer({ catalog, items, scopeIds: new Set() }).groups).toEqual([]);
});

test('deduplicates roots while preserving filters and ordering within the supplied selection', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  firstItem.tracking.tags = ['selected'];
  secondItem.tracking.tags = ['selected'];
  firstItem.tracking.priority = 'urgent';
  secondItem.tracking.priority = 'high';
  const items = [movieItem, secondItem, firstItem];
  const scopeIds = new Set([first.id, second.id]);
  const result = queryExplorer({
    catalog,
    items,
    scopeIds,
    filters: { tag: 'selected', format: 'tv', sort: 'Title' }
  });
  expect(result.items).toEqual([firstItem, secondItem]);
  expect(result.groups).toEqual([{ root: show, items: [firstItem, secondItem] }]);
  expect(
    queryExplorer({ catalog, items, scopeIds, filters: { priority: 'urgent' } }).items
  ).toEqual([firstItem]);
  expect(queryExplorer({ catalog, items, scopeIds, filters: { format: 'movie' } }).items).toEqual(
    []
  );
});

test('caught-up status derives from supplied tracking without creating a parent match', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.status = 'completed';
  secondItem.tracking.status = 'completed';
  const items = [firstItem, secondItem];
  const scopeIds = new Set([first.id]);
  const result = queryExplorer({ catalog, items, scopeIds, filters: { status: 'caught-up' } });
  expect(result.rollups.get(show.id)?.status).toBe('caught-up');
  expect(result.items).toEqual([firstItem]);
  expect(result.groups).toEqual([{ root: show, items: [firstItem] }]);
  expect(
    queryExplorer({ catalog, items, scopeIds, library: false, filters: { status: 'caught-up' } })
      .items
  ).toEqual([]);
  expect(
    queryExplorer({ catalog, items: [firstItem], filters: { status: 'caught-up' } }).items
  ).toEqual([]);
});

test('explorer config and mutation schemas strictly validate versioned payloads', () => {
  const base = defaultExplorerConfig();
  expect(explorerConfigSchema.parse(base)).toEqual(base);
  expect(explorerConfigsEqual(base, { ...base })).toBe(true);
  expect(explorerConfigsEqual(base, { ...base, search: 'dune' })).toBe(false);
  expect(explorerConfigsEqual(base, { ...base, layout: 'table' })).toBe(false);

  const customized = {
    version: 2 as const,
    membership: 'all' as const,
    selectedIds: [first.id],
    search: 'dark',
    format: 'tv' as const,
    status: 'in-progress' as const,
    priority: 'urgent' as const,
    tag: 'sci-fi',
    sort: 'Priority' as const,
    layout: 'table' as const,
    cardSettings: {},
    tableSettings: {}
  };
  const migrated = explorerConfigSchema.parse(customized);
  expect(migrated).not.toHaveProperty('membership');
  expect(migrated).toMatchObject({
    version: 4,
    selectedIds: [first.id],
    search: 'dark',
    layout: 'table',
    filter: {
      kind: 'group',
      op: 'all',
      children: [
        { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' },
        { kind: 'predicate', fieldId: 'status', operator: 'eq', value: 'in-progress' },
        { kind: 'predicate', fieldId: 'priority', operator: 'eq', value: 'urgent' },
        { kind: 'predicate', fieldId: 'tag', operator: 'contains', value: 'sci-fi' }
      ]
    },
    sorts: [{ fieldId: 'priority', direction: 'asc', missing: 'last' }]
  });
  const copy = cloneExplorerConfig(migrated);
  copy.filter.children.push({
    kind: 'predicate',
    fieldId: 'title',
    operator: 'eq',
    value: 'changed'
  });
  expect(migrated.filter.children).toHaveLength(4);

  for (const badConfig of [
    { ...base, version: 1 },
    { ...base, membership: 'unknown' },
    { ...base, selectedIds: ['invalid'] },
    { ...base, extra: true },
    { ...base, sorts: [{ fieldId: 'title', direction: 'sideways', missing: 'last' }] },
    { ...base, layout: 'grid' },
    { ...base, cardSettings: { extra: true } },
    { ...base, tableSettings: { extra: true } },
    { ...base, search: 'x'.repeat(201) }
  ]) {
    expect(explorerConfigSchema.safeParse(badConfig).success).toBe(false);
  }

  const id = crypto.randomUUID();
  expect(
    explorerInstanceSchema.safeParse({
      id,
      name: 'Library',
      position: 1024,
      working: customized,
      version: 2,
      updatedAt: '2026-12-19T00:00:00.000Z'
    }).success
  ).toBe(true);

  expect(
    explorerMutationSchema.safeParse({ kind: 'working', id, version: 1, working: customized })
      .success
  ).toBe(true);
  expect(
    explorerMutationSchema.safeParse({ kind: 'save', id, version: 1, working: customized }).success
  ).toBe(false);
  expect(explorerMutationSchema.safeParse({ kind: 'restore', id, version: 1 }).success).toBe(false);
  expect(
    explorerMutationSchema.safeParse({ kind: 'restore', id, version: 1, working: base }).success
  ).toBe(false);
  expect(
    explorerMutationSchema.safeParse({ kind: 'working', id, version: 0, working: base }).success
  ).toBe(false);
  expect(
    explorerMutationSchema.safeParse({
      kind: 'working',
      id: 'not-a-uuid',
      version: 1,
      working: base
    }).success
  ).toBe(false);
});

test('legacy tracking scope stays outside any and none groups and can be removed', () => {
  const context = prepareExplorer({ catalog: [show, movie], items: [trackEntry(movie, 1)] });
  const matches = (config: ExplorerConfig) =>
    queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches.map(
      ({ entry }) => entry.id
    );
  for (const op of ['any', 'none'] as const) {
    const filter = {
      kind: 'group',
      op,
      children: [
        {
          kind: 'predicate',
          fieldId: 'title',
          operator: 'contains',
          value: op === 'any' ? 'o' : 'absent'
        }
      ]
    };
    for (const [membership, expected] of [
      ['tracked', [movie.id]],
      ['untracked', [show.id]],
      ['all', [movie.id, show.id]]
    ] as const) {
      const migrated = explorerConfigSchema.parse({
        ...defaultExplorerConfig(),
        version: 3,
        membership,
        filter
      });
      expect(matches(cloneExplorerConfig(migrated))).toEqual([...expected]);
      if (membership !== 'all') {
        migrated.filter.children.shift();
        expect(matches(migrated)).toEqual([movie.id, show.id]);
      }
    }
  }
});

test('maximal v3 filters still round-trip with an added tracking rule', () => {
  const rule = { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: true } as const;
  let tree: ExplorerFilterNode = rule;
  for (let depth = 0; depth < 6; depth++) tree = { kind: 'group', op: 'all', children: [tree] };
  const legacy = {
    ...defaultExplorerConfig(),
    version: 3,
    membership: 'tracked',
    filter: {
      kind: 'group',
      op: 'any',
      children: [tree, ...Array<ExplorerFilterNode>(92).fill(rule)]
    } satisfies ExplorerConfig['filter']
  };
  const migrated = explorerConfigSchema.parse(legacy);
  expect(cloneExplorerConfig(migrated).filter.children).toEqual([rule, legacy.filter]);
  legacy.filter.children.push(rule);
  expect(explorerConfigSchema.safeParse(legacy).success).toBe(false);
});

test('nested filter groups fail closed for unknown fields and operators', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.priority = 'urgent';
  secondItem.tracking.priority = 'high';
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });
  const predicate = (fieldId: string, operator: string, value: string) => ({
    kind: 'predicate' as const,
    fieldId,
    operator,
    value
  });
  const config = defaultExplorerConfig();
  config.filter = {
    kind: 'group',
    op: 'all',
    children: [
      {
        kind: 'group',
        op: 'any',
        children: [predicate('priority', 'eq', 'urgent'), predicate('priority', 'eq', 'normal')]
      },
      { kind: 'group', op: 'none', children: [predicate('title', 'contains', 'second')] }
    ]
  };
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).items).toEqual([
    firstItem
  ]);
  config.filter = { kind: 'group', op: 'none', children: [predicate('unknown', 'eq', 'x')] };
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches).toEqual([]);
  config.filter = { kind: 'group', op: 'none', children: [predicate('title', 'unknown', 'x')] };
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches).toEqual([]);
});

test('ordered sorts and filters apply to candidates within scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.priority = 'high';
  secondItem.tracking.priority = 'high';
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });
  const config = defaultExplorerConfig();
  config.filter = {
    kind: 'group',
    op: 'all',
    children: [{ kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' }]
  };
  config.sorts = [
    { fieldId: 'priority', direction: 'asc', missing: 'last' },
    { fieldId: 'title', direction: 'desc', missing: 'last' }
  ];
  const result = queryExplorer({
    context,
    scopeIds: new Set([first.id, second.id, show.id, movie.id]),
    filters: explorerConfigToFilters(config)
  });
  expect(result.matches).toEqual([secondItem, firstItem, { entry: show, tracking: null }]);
});

test('unavailable snapshot fields and sorts remain visible and fail closed', () => {
  const item = trackEntry(first, 1);
  const context = prepareExplorer({ catalog, items: [item] });
  const config = defaultExplorerConfig();
  config.filter = {
    kind: 'group',
    op: 'none',
    children: [{ kind: 'predicate', fieldId: 'private.removed', operator: 'eq', value: 'yes' }]
  };
  const id = crypto.randomUUID();
  const snapshot = explorerPresetStateSchema.parse({
    revision: 1,
    defaultId: id,
    presets: [{ id, title: 'Saved', config }]
  }).presets[0].config;
  expect(snapshot.filter).toEqual(config.filter);
  expect(queryExplorer({ context, filters: explorerConfigToFilters(snapshot) }).matches).toEqual(
    []
  );
  snapshot.filter = { kind: 'group', op: 'all', children: [] };
  snapshot.sorts = [{ fieldId: 'private.removed', direction: 'asc', missing: 'last' }];
  expect(explorerConfigSchema.parse(snapshot).sorts).toEqual(snapshot.sorts);
  expect(queryExplorer({ context, filters: explorerConfigToFilters(snapshot) }).matches).toEqual(
    []
  );
});

test('rules distinguish favourites, non-favourites and absent tracking after a saved view round trip', () => {
  const favourite = trackEntry(first, 1);
  favourite.tracking.favourite = true;
  const ordinary = trackEntry(second, 2);
  const deleted = trackEntry(movie, 3);
  deleted.tracking.deleted = true;
  deleted.tracking.favourite = true;
  const context = prepareExplorer({ catalog, items: [ordinary, deleted, favourite] });
  const config = defaultExplorerConfig(null);
  config.sorts = [
    { fieldId: 'tracked', direction: 'desc', missing: 'last' },
    { fieldId: 'favourite', direction: 'desc', missing: 'last' }
  ];
  const matches = () =>
    queryExplorer({
      context,
      filters: explorerConfigToFilters(cloneExplorerConfig(config))
    }).matches.map(({ entry }) => entry.id);
  expect(matches()).toEqual([first.id, second.id, movie.id]);
  for (const [fieldId, value, expected] of [
    ['favourite', true, [first.id]],
    ['favourite', false, [second.id]],
    ['tracked', true, [first.id, second.id]],
    ['tracked', false, [movie.id]]
  ] as const) {
    config.filter.children = [{ kind: 'predicate', fieldId, operator: 'eq', value }];
    expect(matches()).toEqual([...expected]);
  }
});

test('discovers later nested fields, preserving numeric array comparisons and missing order', () => {
  const extra = (entry: CatalogEntry, scores: number[]) => ({
    ...entry,
    reviews: scores.map((score) => ({ score }))
  });
  const entries = [movie, extra(first, [10, 2]), extra(second, [2, 12])];
  const context = prepareExplorer({ catalog: entries, items: [] });
  const config = defaultExplorerConfig(false);
  config.selectedIds = entries.map((entry) => entry.id);
  const fieldId = 'catalog.reviews.score';
  config.sorts = [{ fieldId, direction: 'asc', missing: 'last' }];
  const matches = () =>
    queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches.map(
      ({ entry }) => entry.id
    );
  expect(matches()).toEqual([second.id, first.id, movie.id]);
  config.filter.children = [{ kind: 'predicate', fieldId, operator: 'gt', value: 10 }];
  expect(matches()).toEqual([second.id]);
  config.filter.children = [
    { kind: 'predicate', fieldId: 'catalog.year', operator: 'gt', value: '2000' }
  ];
  expect(explorerConfigSchema.safeParse(config).success).toBe(false);
});

test('host field definitions filter supplied candidates without escaping scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const config = defaultExplorerConfig();
  config.filter = {
    kind: 'group',
    op: 'all',
    children: [{ kind: 'predicate', fieldId: 'host.title-length', operator: 'gte', value: 13 }]
  };
  const hostFields = [
    ...explorerFields,
    {
      id: 'host.title-length',
      label: 'Title length',
      type: 'number' as const,
      sortable: true,
      operators: [{ id: 'gte', label: 'at least', valueType: 'number' as const }],
      getValue: ({ entry }: { entry: CatalogEntry }) => entry.title.length
    }
  ];
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });
  expect(
    queryExplorer({
      context,
      fields: hostFields,
      scopeIds: new Set([first.id]),
      filters: explorerConfigToFilters(config)
    }).matches
  ).toEqual([firstItem]);
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches).toEqual([]);
});

test('membership and selection intersect scope without fabricating tracking', () => {
  const tracked = trackEntry(first, 1);
  tracked.tracking.rating = 3;
  const deleted = trackEntry(movie, 2);
  deleted.tracking.deleted = true;
  const context = prepareExplorer({ catalog, items: [tracked, deleted] });
  const result = queryExplorer({
    context,
    scopeIds: new Set([first.id, movie.id]),
    filters: { selectedIds: [first.id, movie.id, second.id], sort: 'Rating' }
  });
  expect(result.matches).toEqual([tracked, { entry: movie, tracking: null }]);
  expect(result.items).toEqual([tracked]);
  const untracked = defaultExplorerConfig(false);
  untracked.filter.children.push({
    kind: 'predicate',
    fieldId: 'status',
    operator: 'eq',
    value: 'backlog'
  });
  expect(queryExplorer({ context, filters: explorerConfigToFilters(untracked) }).matches).toEqual(
    []
  );
  expect(queryExplorer({ context, filters: { selectedIds: [] } }).matches).toEqual([]);
  expect(
    queryExplorer({
      context,
      filters: { filter: defaultExplorerConfig(false).filter, selectedIds: [show.id] }
    }).matches
  ).toEqual([{ entry: show, tracking: null }]);
  const restricted = prepareExplorer({ catalog: [movie], items: [tracked] });
  expect(queryExplorer({ context: restricted }).matches).toEqual([
    { entry: movie, tracking: null }
  ]);
});

test('selection resolves aliases and preserves unavailable selections', () => {
  const old = fields(6, 'Old').id;
  const intermediate = fields(7, 'Intermediate').id;
  const missing = fields(8, 'Missing').id;
  const cycle = fields(9, 'Cycle').id;
  const aliases = new Map([
    [old, intermediate],
    [intermediate, first.id],
    [cycle, cycle]
  ]);
  expect(
    resolveExplorerSelection([old, first.id, missing, missing, cycle], catalog, aliases)
  ).toEqual({ ids: new Set([first.id]), unavailableCount: 2 });
  expect(resolveExplorerSelection([], catalog).ids.size).toBe(0);
});

test('preset and stack schemas validate strict contracts', () => {
  const id = crypto.randomUUID();
  const config = defaultExplorerConfig();
  expect(
    explorerPresetStateSchema.safeParse({
      revision: 1,
      defaultId: id,
      presets: [{ id, title: 'Tracked', config }]
    }).success
  ).toBe(true);
  expect(
    explorerPresetMutationSchema.parse({
      kind: 'create',
      id,
      title: '  My preset  ',
      config,
      revision: 1
    })
  ).toEqual({ kind: 'create', id, title: 'My preset', config, revision: 1 });
  expect(
    explorerPresetMutationSchema.safeParse({
      kind: 'remove',
      id,
      revision: 1,
      config
    }).success
  ).toBe(false);
  expect(
    explorerStackSchema.safeParse({
      revision: 1,
      explorers: [],
      scope: { hiddenIds: [id], aliases: { [id]: first.id } }
    }).success
  ).toBe(true);
  expect(
    explorerStackSchema.safeParse({
      revision: 1,
      explorers: [],
      scope: { hiddenIds: [], aliases: {}, extra: true }
    }).success
  ).toBe(false);
});

test('All and Untracked exclude structural parts by default and partition top-level works cleanly', () => {
  const showTracked = trackEntry(show, 1);
  const epWatched = trackEntry(first, 2);
  epWatched.tracking.status = 'completed';
  epWatched.tracking.deleted = true;
  const untrackedShow: CatalogEntry = {
    ...fields(10, 'Catalog Show'),
    format: 'series',
    metadata: {}
  };
  const untrackedSeason: CatalogEntry = {
    ...fields(11, 'Catalog Season 1'),
    format: 'season',
    metadata: { parentId: untrackedShow.id, number: 1, episodeCount: 1 }
  };
  const untrackedEp: CatalogEntry = {
    ...fields(12, 'Catalog Ep 1'),
    format: 'episode',
    metadata: { parentId: untrackedSeason.id, number: 1 }
  };
  const untrackedEpWatched = trackEntry(untrackedEp, 3);
  untrackedEpWatched.tracking.status = 'completed';
  untrackedEpWatched.tracking.deleted = true;
  const fullCatalog = [...catalog, untrackedShow, untrackedSeason, untrackedEp];
  const context = prepareExplorer({
    catalog: fullCatalog,
    items: [showTracked],
    records: [showTracked, epWatched, untrackedEpWatched]
  });

  // Tracked: only the tracked series (with rolled-up episode consumption from deleted: true record).
  const trackedRes = queryExplorer({
    context,
    filters: explorerConfigToFilters(defaultExplorerConfig())
  });
  expect(trackedRes.matches.map((m) => m.entry.id)).toEqual([show.id]);
  expect(trackedRes.rollups.get(show.id)).toMatchObject({
    watched: 1,
    total: 2,
    status: 'in-progress'
  });

  // Filtering Tracked by derived in-progress status matches the series!
  const config = defaultExplorerConfig();
  config.filter.children.push({
    kind: 'predicate',
    fieldId: 'status',
    operator: 'eq',
    value: 'in-progress'
  });
  const inProgress = queryExplorer({ context, filters: explorerConfigToFilters(config) });
  expect(inProgress.matches.map((m) => m.entry.id)).toEqual([show.id]);

  // Untracked: only untracked top-level works (movie + untrackedShow), zero seasons/episodes, no overlap!
  const untrackedRes = queryExplorer({
    context,
    filters: explorerConfigToFilters(defaultExplorerConfig(false))
  });
  expect(untrackedRes.matches.map((m) => m.entry.id)).toEqual([movie.id, untrackedShow.id]);
  // Even untracked series retain consumption roll-up counts from deleted: true episodes.
  expect(untrackedRes.rollups.get(untrackedShow.id)).toMatchObject({ watched: 1, total: 1 });

  // All: tracked works + untracked top-level works, zero seasons/episodes!
  const allRes = queryExplorer({
    context,
    filters: explorerConfigToFilters(defaultExplorerConfig(null))
  });
  expect(allRes.matches.map((m) => m.entry.id)).toEqual([show.id, movie.id, untrackedShow.id]);

  // Explicit selectedIds still allows targeting individual episodes.
  const exactEp = queryExplorer({
    context,
    filters: {
      filter: defaultExplorerConfig(false).filter,
      selectedIds: [first.id, untrackedEp.id]
    }
  });
  expect(exactEp.matches.map((m) => m.entry.id)).toEqual([first.id, untrackedEp.id]);
});
