import { expect, test } from 'bun:test';
import type { CatalogEntry } from '../src/lib/catalog';
import {
  EXPLORER_CONFIG_VERSION,
  cloneExplorerConfig,
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  displayPresetStateSchema,
  explorerConfigsEqual,
  explorerConfigToFilters,
  explorerDisplayConfigSchema,
  explorerFields,
  explorerFilterPresetConfigSchema,
  explorerInstanceSchema,
  explorerMutationSchema,
  explorerPresetMutationSchema,
  explorerPresetStateSchema,
  explorerQueryConfigSchema,
  explorerStackSchema,
  explorerWorkingSchema,
  filterPresetStateSchema,
  formatLeadingThe,
  prepareExplorer,
  prepareExplorerMedia,
  queryExplorer,
  resolveCardFields,
  resolveExplorerSelection,
  resolveTableFields,
  scopeExplorerMedia,
  sortExplorerRows,
  type ExplorerDisplayConfig,
  type ExplorerFieldValue,
  type ExplorerFilterNode,
  type ExplorerQueryConfig,
  type ExplorerSortRule,
  type ExplorerWorking
} from '../src/lib/explorer';
import {
  displayPresetSettings,
  filterPresetSettings,
  presetSettings
} from '../src/lib/explorer-preset-details';
import {
  buildFilterChips,
  buildSelectionChip,
  buildSortChips,
  flipSortDirection,
  removeFilterChip,
  removeSortRule,
  reorderSorts
} from '../src/lib/explorer-status';
import {
  MAX_GROUP_RULES,
  addColumnSubgroup,
  applyGroupBucket,
  clampColumnWidth,
  clearColumnFilter,
  compatibleGroupBuckets,
  computeStickyOffsets,
  cycleHeaderSort,
  defaultColumnGroupRule,
  hasColumnFilter,
  inspectColumnFilter,
  normalizeTableSettings,
  orderPinnedTableFields,
  patchColumnOption,
  removeColumnGroup,
  reorderTableColumn,
  resetColumnCustomization,
  resolveColumnPresentation,
  setColumnGroup,
  updateColumnGroup,
  upsertColumnFilter
} from '../src/lib/explorer-table-header';
import { trackEntry } from '../src/lib/tracking';
import type { CustomFieldDefinition } from '../src/lib/custom-fields';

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

test('shared metadata supports search, filtering, sorting and missing values', () => {
  const context = prepareExplorer({
    catalog: [show, movie, season],
    items: [],
    sharedMetadata: {
      [show.id]: { companies: ['Zebra', 'Acme'], people: ['Jane Doe'], franchises: ['Saga'] },
      [movie.id]: { companies: ['Acme'], people: ['John Doe'], franchises: [] }
    }
  });
  const scopeIds = new Set([show.id, movie.id, season.id]);
  const ids = (filters: Parameters<typeof queryExplorer>[0]['filters']) =>
    queryExplorer({ context, scopeIds, filters }).matches.map(({ entry }) => entry.id);

  expect(ids({ term: 'jane' })).toEqual([show.id]);
  expect(ids({ term: 'saga' })).toEqual([show.id]);
  expect(ids({ term: '--companies=Acme' })).toEqual([show.id, movie.id]);
  expect(
    ids({
      filter: {
        kind: 'group',
        op: 'all',
        children: [
          { kind: 'predicate', fieldId: 'catalog.people', operator: 'contains', value: 'John Doe' }
        ]
      }
    })
  ).toEqual([movie.id]);
  expect(
    ids({
      sorts: [{ fieldId: 'catalog.companies', direction: 'asc', missing: 'last' }]
    })
  ).toEqual([movie.id, show.id, season.id]);
  expect(context.fieldMap.get('catalog.companies')?.suggestions).toEqual([
    { value: 'Acme', label: 'Acme' },
    { value: 'Zebra', label: 'Zebra' }
  ]);
  expect(context.fieldMap.get('catalog.franchises')?.present).toBe(true);
});

test('orders underlying values, breaks ties by identity and limits sorted matches', () => {
  const episode2 = { ...first, title: 'Episode 2' };
  const episode10 = { ...second, title: 'Episode 10' };
  const duplicate = { ...movie, title: 'Episode 2' };
  const items = [trackEntry(episode10, 1), trackEntry(duplicate, 2), trackEntry(episode2, 3)];
  items[0].tracking.priority = 'high';
  items[1].tracking.priority = 'urgent';
  items[2].tracking.priority = 'urgent';
  items[0].tracking.rating = 8;
  items[1].tracking.rating = null;
  items[2].tracking.rating = 9;
  const context = prepareExplorer({ catalog: [episode10, duplicate, episode2], items });
  const rule = (
    fieldId: string,
    direction: 'asc' | 'desc' = 'asc',
    missing: 'first' | 'last' = 'last'
  ) => ({ fieldId, direction, missing });
  const ids = (sorts: ExplorerSortRule[], limit?: number | null) =>
    queryExplorer({ context, filters: { sorts, limit } }).matches.map(({ entry }) => entry.id);

  expect(ids([rule('title')])).toEqual([episode2.id, duplicate.id, episode10.id]);
  expect(ids([rule('priority'), rule('title')], 2)).toEqual([episode2.id, duplicate.id]);
  expect(ids([rule('priority'), rule('title')], null)).toEqual([
    episode2.id,
    duplicate.id,
    episode10.id
  ]);
  expect(ids([rule('rating', 'desc', 'first')])).toEqual([duplicate.id, episode2.id, episode10.id]);
  expect(ids([rule('rating', 'desc', 'last')])).toEqual([episode2.id, episode10.id, duplicate.id]);
  for (const item of items) item.tracking.updatedAt = items[0].tracking.updatedAt;
  const tied = prepareExplorer({ catalog: [episode10, duplicate, episode2], items });
  expect(
    queryExplorer({ context: tied, filters: { sorts: [rule('recent', 'desc')] } }).matches.map(
      ({ entry }) => entry.id
    )
  ).toEqual([episode2.id, episode10.id, duplicate.id]);
  expect(
    explorerQueryConfigSchema.safeParse({ ...defaultExplorerQueryConfig(), limit: 0 }).success
  ).toBe(false);
  const base = defaultExplorerQueryConfig();
  expect(explorerConfigsEqual(base, { ...base, limit: undefined })).toBe(true);
  expect(explorerConfigsEqual(base, { ...base, limit: 2 })).toBe(false);
  expect(explorerFilterPresetConfigSchema.parse({ ...base, limit: 2 }).limit).toBe(2);
  expect(filterPresetSettings({ ...base, limit: 2 }, context)).toContainEqual({
    key: 'limit',
    label: 'Result limit',
    value: '2'
  });
});

test('grouping persists nested rules and groups sorted limited matches with distinct memberships', () => {
  const a = { ...first, title: 'Alpha' };
  const b = { ...second, title: 'Beta' };
  const c = { ...movie, title: 'Charlie' };
  const items = [trackEntry(a, 1), trackEntry(b, 2), trackEntry(c, 3)];
  items[0].tracking.tags = ['Shared', 'Shared', 'Other'];
  items[1].tracking.tags = ['Shared'];
  items[2].tracking.tags = ['Other'];
  const context = prepareExplorer({ catalog: [a, b, c], items });
  const config: ExplorerQueryConfig = {
    ...defaultExplorerQueryConfig(null),
    sorts: [{ fieldId: 'title', direction: 'asc', missing: 'last' }],
    groups: [
      { fieldId: 'tag', direction: 'asc' },
      { fieldId: 'title', direction: 'desc', bucket: 'initial' }
    ],
    limit: 2
  };
  const saved = explorerFilterPresetConfigSchema.parse(config);
  expect(saved.groups).toEqual(config.groups);
  expect(explorerConfigToFilters(saved).groups).toEqual(config.groups);
  const result = queryExplorer({ context, filters: explorerConfigToFilters(saved) });
  expect(result.groupingError).toBeNull();
  expect(result.matches.map(({ entry }) => entry.id)).toEqual([a.id, b.id]);
  expect(result.resultGroups.map(({ label, count }) => [label, count])).toEqual([
    ['Other', 1],
    ['Shared', 2]
  ]);
  expect(result.resultGroups[1]!.children.map(({ label, count }) => [label, count])).toEqual([
    ['B', 1],
    ['A', 1]
  ]);
  expect(result.resultGroups[0]!.children[0]!.key).not.toBe(
    result.resultGroups[1]!.children[1]!.key
  );
  expect(queryExplorer({ context }).resultGroups).toEqual([]);
});

test('grouping distinguishes missing and inapplicable and buckets dates and numeric bands', () => {
  const date: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000011',
    label: 'Date',
    type: 'date',
    mediaTypes: null,
    version: 1
  };
  const number: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000012',
    label: 'Number',
    type: 'number',
    mediaTypes: ['episode'],
    version: 1
  };
  const context = prepareExplorer({
    catalog: [first, second, movie],
    items: [],
    customDefinitions: [date, number],
    customValues: new Map([
      [
        first.id,
        new Map<string, ExplorerFieldValue>([
          [date.id, '2021-05-04'],
          [number.id, 0]
        ])
      ],
      [second.id, new Map<string, ExplorerFieldValue>([[date.id, '2021-06-01']])],
      [
        movie.id,
        new Map<string, ExplorerFieldValue>([
          [date.id, '1998-01-01'],
          [number.id, 11]
        ])
      ]
    ])
  });
  const scopeIds = new Set([first.id, second.id, movie.id]);
  const group = (fieldId: string, bucket?: 'year' | 'month' | 'decade', width?: number) =>
    queryExplorer({
      context,
      scopeIds,
      filters: { groups: [{ fieldId, direction: 'asc', bucket, width }] }
    }).resultGroups;
  expect(
    group(`custom.${number.id}`, undefined, 10).map(({ label, count }) => [label, count])
  ).toEqual([
    ['0 – <10', 1],
    ['Missing', 1],
    ['Not applicable', 1]
  ]);
  expect(group(`custom.${date.id}`, 'year').map(({ label, count }) => [label, count])).toEqual([
    ['1998', 1],
    ['2021', 2]
  ]);
  expect(group(`custom.${date.id}`, 'month').map(({ label }) => label)).toEqual([
    '1998-01',
    '2021-05',
    '2021-06'
  ]);
  expect(group(`custom.${date.id}`, 'decade').map(({ label, count }) => [label, count])).toEqual([
    ['1990s', 1],
    ['2020s', 2]
  ]);
});

test('broken grouping remains persisted and reports errors without discarding matches', () => {
  const context = prepareExplorer({ catalog: [movie], items: [] });
  const rules = [
    [{ fieldId: 'deleted', direction: 'asc' as const }],
    [{ fieldId: 'title', direction: 'asc' as const, width: 5 }],
    [
      { fieldId: 'title', direction: 'asc' as const },
      { fieldId: 'title', direction: 'desc' as const }
    ],
    [{ fieldId: 'ownedEditions', direction: 'asc' as const, width: 0 }]
  ];
  for (const groups of rules) {
    const saved = explorerFilterPresetConfigSchema.parse({
      ...defaultExplorerQueryConfig(null),
      groups
    });
    expect(saved.groups).toEqual(groups);
    const result = queryExplorer({ context, filters: explorerConfigToFilters(saved) });
    expect(result.groupingError).not.toBeNull();
    expect(result.resultGroups).toEqual([]);
    expect(result.matches.map(({ entry }) => entry.id)).toEqual([movie.id]);
  }
});

test('custom fields distinguish missing, inapplicable, false and zero', () => {
  const check: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000001',
    label: 'Checked',
    type: 'checkbox',
    mediaTypes: ['episode'],
    version: 1
  };
  const number: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000002',
    label: 'Amount',
    type: 'number',
    mediaTypes: null,
    version: 1
  };
  const customValues = new Map([
    [
      first.id,
      new Map<string, ExplorerFieldValue>([
        [check.id, false],
        [number.id, 0]
      ])
    ],
    [movie.id, new Map<string, ExplorerFieldValue>([[check.id, true]])]
  ]);
  const context = prepareExplorer({
    catalog: [first, second, movie],
    items: [],
    customDefinitions: [check, number],
    customValues
  });
  const fieldId = `custom.${check.id}`;
  const field = context.fields.find((item) => item.id === fieldId)!;
  const query = (id: string, operator: string, value: string | number | boolean | null) =>
    queryExplorer({
      context,
      scopeIds: new Set([first.id, second.id, movie.id]),
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId: id, operator, value }]
        }
      }
    }).matches.map(({ entry }) => entry.id);
  expect(field.category).toBe('custom');
  expect(query(fieldId, 'eq', false)).toEqual([first.id]);
  expect(query(`custom.${number.id}`, 'eq', 0)).toEqual([first.id]);
  expect(query(fieldId, 'is_empty', null)).toEqual([second.id]);
  expect(query(fieldId, 'is_not_empty', null)).toEqual([first.id]);
  for (const missing of ['first', 'last'] as const) {
    const ids = queryExplorer({
      context,
      scopeIds: new Set([first.id, second.id, movie.id]),
      filters: { sorts: [{ fieldId, direction: 'desc', missing }] }
    }).matches.map(({ entry }) => entry.id);
    expect(ids).toEqual(
      missing === 'first' ? [second.id, movie.id, first.id] : [first.id, second.id, movie.id]
    );
  }
  expect(queryExplorer({ context, filters: { term: 'Checked' } }).matches).toEqual([]);
});

test('custom choices use stable identities, configured order and fail closed for stale references', () => {
  const choice: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000003',
    label: 'Choice',
    type: 'multiple-choice',
    mediaTypes: null,
    version: 1,
    options: [
      { id: 'c0000000-0000-4000-8000-000000000001', label: 'Same' },
      { id: 'c0000000-0000-4000-8000-000000000002', label: 'Same' },
      { id: 'c0000000-0000-4000-8000-000000000003', label: 'Last' }
    ]
  };
  const [a, b, c] = choice.options.map((option) => option.id);
  const context = prepareExplorer({
    catalog: [first, second, movie],
    items: [],
    customDefinitions: [choice],
    customValues: new Map([
      [first.id, new Map([[choice.id, [c!, a!]]])],
      [second.id, new Map([[choice.id, [b!]]])],
      [movie.id, new Map([[choice.id, [a!]]])]
    ])
  });
  const fieldId = `custom.${choice.id}`;
  const field = context.fields.find((item) => item.id === fieldId)!;
  const scopeIds = new Set([first.id, second.id, movie.id]);
  const sorted = queryExplorer({
    context,
    scopeIds,
    filters: { sorts: [{ fieldId, direction: 'asc', missing: 'last' }] }
  }).matches.map(({ entry }) => entry.id);
  expect(sorted).toEqual([movie.id, first.id, second.id]);
  const quick = (value: string) =>
    queryExplorer({
      context,
      scopeIds,
      filters: { term: `--${field.cliFlag}=${value}` }
    }).matches.map(({ entry }) => entry.id);
  expect(quick(a!)).toEqual([first.id, movie.id]);
  expect(quick('Same')).toEqual([]);
  expect(quick('deleted')).toEqual([]);
  for (const [id, value] of [
    [fieldId, 'deleted'],
    ['custom.deleted', a!]
  ]) {
    expect(
      queryExplorer({
        context,
        scopeIds,
        filters: {
          filter: {
            kind: 'group',
            op: 'none',
            children: [{ kind: 'predicate', fieldId: id!, operator: 'eq', value: value! }]
          }
        }
      }).matches
    ).toEqual([]);
  }
});

test('custom currency filters and sorts preserve exact decimal order', () => {
  const field: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000004',
    label: 'Price',
    type: 'currency',
    currency: 'USD',
    mediaTypes: null,
    version: 1
  };
  const context = prepareExplorer({
    catalog: [first, second, movie],
    items: [],
    customDefinitions: [field],
    customValues: new Map([
      [first.id, new Map([[field.id, '9007199254740993.01']])],
      [second.id, new Map([[field.id, '9007199254740992.99']])],
      [movie.id, new Map([[field.id, '-1.00']])]
    ])
  });
  const fieldId = `custom.${field.id}`;
  const scopeIds = new Set([first.id, second.id, movie.id]);
  expect(
    queryExplorer({
      context,
      scopeIds,
      filters: {
        sorts: [{ fieldId, direction: 'asc', missing: 'last' }]
      }
    }).matches.map(({ entry }) => entry.id)
  ).toEqual([movie.id, second.id, first.id]);
  expect(
    queryExplorer({
      context,
      scopeIds,
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId, operator: 'gt', value: '9007199254740993.00' }]
        }
      }
    }).matches.map(({ entry }) => entry.id)
  ).toEqual([first.id]);
});

test('sorts collapsed and expanded rows by the displayed entry, including missing and inapplicable values', () => {
  const field: CustomFieldDefinition = {
    id: 'b0000000-0000-4000-8000-000000000008',
    label: 'Score',
    type: 'number',
    mediaTypes: ['series', 'episode', 'movie'],
    version: 1
  };
  const context = prepareExplorer({
    catalog,
    items: [trackEntry(first, 1)],
    customDefinitions: [field],
    customValues: new Map([
      [show.id, new Map([[field.id, 0]])],
      [first.id, new Map([[field.id, 10]])]
    ])
  });
  const rows = [
    { root: show, entry: first },
    { root: show, entry: season },
    { root: show, entry: show },
    { root: movie, entry: movie }
  ];
  sortExplorerRows(
    context,
    rows,
    [{ fieldId: `custom.${field.id}`, direction: 'asc', missing: 'last' }],
    (row) => row.entry,
    true
  );
  expect(rows.map(({ entry }) => entry.id)).toEqual([show.id, first.id, movie.id, season.id]);
});

test('custom fields get human-readable kebab-case cliFlags with collision handling and UUID aliases', () => {
  const defs: CustomFieldDefinition[] = [
    {
      id: 'b0000000-0000-4000-8000-000000000011',
      label: 'Personal Score',
      type: 'number',
      mediaTypes: null,
      version: 0
    },
    {
      id: 'b0000000-0000-4000-8000-000000000012',
      label: 'Title',
      type: 'short-text',
      mediaTypes: null,
      version: 0
    },
    {
      id: 'b0000000-0000-4000-8000-000000000013',
      label: 'Dup Label',
      type: 'short-text',
      mediaTypes: null,
      version: 0
    },
    {
      id: 'b0000000-0000-4000-8000-000000000014',
      label: 'Dup Label',
      type: 'short-text',
      mediaTypes: null,
      version: 0
    },
    {
      id: 'b0000000-0000-4000-8000-000000000015',
      label: '★★★',
      type: 'short-text',
      mediaTypes: null,
      version: 0
    }
  ];
  const context = prepareExplorer({
    catalog: [movie],
    items: [],
    customDefinitions: defs
  });
  const byId = new Map(context.fields.map((field) => [field.id, field]));
  expect(byId.get(`custom.${defs[0].id}`)).toMatchObject({
    cliFlag: 'personal-score',
    cliAliases: [`custom-${defs[0].id}`]
  });
  expect(byId.get(`custom.${defs[1].id}`)).toMatchObject({
    cliFlag: 'custom-title',
    cliAliases: [`custom-${defs[1].id}`]
  });
  expect(byId.get(`custom.${defs[2].id}`)?.cliFlag).toBe('dup-label-0013');
  expect(byId.get(`custom.${defs[3].id}`)?.cliFlag).toBe('dup-label-0014');
  expect(byId.get(`custom.${defs[4].id}`)?.cliFlag).toBe('custom-b0000000');
  for (const field of context.fields) {
    expect(field.cliFlag).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  }
});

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

test('scoped preparation hides inventory and follows aliases without changing library rollups', () => {
  const watched = trackEntry(first, 1);
  watched.tracking.status = 'completed';
  const tracked = trackEntry(show, 2);
  const unused = { ...show, ...fields(81, 'No consumption') };
  const formerShow = fields(82, 'Former title').id;
  const formerEpisode = fields(83, 'Former episode').id;
  const media = prepareExplorerMedia({ catalog: [...catalog, unused], items: [tracked, watched] });
  const scoped = prepareExplorer({
    media: scopeExplorerMedia(
      media,
      [first.id],
      new Map([
        [formerShow, show.id],
        [formerEpisode, first.id]
      ])
    )
  });

  expect(media.rollups.get(show.id)?.watched).toBe(1);
  expect(scoped.rollups.get(show.id)?.watched).toBe(0);
  expect(scoped.rollups.has(unused.id)).toBe(false);
  expect(scoped.groups).toEqual([{ root: show, items: [tracked] }]);
  expect(
    queryExplorer({
      context: scoped,
      filters: { selectedIds: [formerShow, formerEpisode] }
    }).matches.map(({ entry }) => entry.id)
  ).toEqual([show.id]);
});

test('explorer config and mutation schemas strictly validate versioned payloads', () => {
  const base = defaultExplorerConfig();
  expect(base.version).toBe(EXPLORER_CONFIG_VERSION);
  expect(explorerWorkingSchema.parse(base)).toEqual(base);
  expect(explorerConfigsEqual(base, { ...base })).toBe(true);
  expect(explorerConfigsEqual(base, { ...base, query: { ...base.query, search: 'dune' } })).toBe(
    false
  );
  expect(
    explorerConfigsEqual(base, { ...base, display: { ...base.display, layout: 'table' } })
  ).toBe(false);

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
  const migrated = explorerWorkingSchema.parse(customized);
  expect(migrated).not.toHaveProperty('membership');
  expect(migrated).toEqual({
    version: 5,
    query: {
      selectedIds: [first.id],
      search: 'dark',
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
      sorts: [{ fieldId: 'priority', direction: 'asc', missing: 'last' }],
      moveLeadingThe: true
    },
    display: defaultExplorerDisplayConfig('table')
  });
  const copy = cloneExplorerConfig(migrated);
  copy.query.filter.children.push({
    kind: 'predicate',
    fieldId: 'title',
    operator: 'eq',
    value: 'changed'
  });
  expect(migrated.query.filter.children).toHaveLength(4);

  for (const badConfig of [
    { ...base, version: 1 },
    { ...base, version: 4 },
    { ...base, membership: 'unknown' },
    { ...base, extra: true },
    { ...base, query: { ...base.query, selectedIds: ['invalid'] } },
    { ...base, query: { ...base.query, extra: true } },
    {
      ...base,
      query: {
        ...base.query,
        sorts: [{ fieldId: 'title', direction: 'sideways', missing: 'last' }]
      }
    },
    { ...base, query: { ...base.query, search: 'x'.repeat(201) } },
    { ...base, display: { ...base.display, extra: true } },
    { ...base, display: { ...base.display, layout: 'grid' } },
    { ...base, display: { ...base.display, cardSettings: { extra: true } } },
    { ...base, display: { ...base.display, tableSettings: { extra: true } } }
  ]) {
    expect(explorerWorkingSchema.safeParse(badConfig).success).toBe(false);
  }

  for (const badDisplay of [
    { ...defaultExplorerDisplayConfig(), extra: true },
    { ...defaultExplorerDisplayConfig(), layout: 'grid' },
    { ...defaultExplorerDisplayConfig(), cardSettings: { density: 'compact' } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { extra: true } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { columns: ['title', 'title'] } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { columns: [''] } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { widths: { status: 40 } } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { widths: { status: 900 } } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { widths: { '': 180 } } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { density: 'tiny' } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { thumbnails: 'yes' } },
    { ...defaultExplorerDisplayConfig(), tableSettings: { columnOptions: { status: {} } } },
    {
      ...defaultExplorerDisplayConfig(),
      tableSettings: { columnOptions: { status: { alias: 'State' } } }
    },
    {
      ...defaultExplorerDisplayConfig(),
      tableSettings: { columnOptions: { status: { align: 'justify' } } }
    },
    {
      ...defaultExplorerDisplayConfig(),
      tableSettings: { columnOptions: { title: { pin: 'right' } } }
    },
    {
      ...defaultExplorerDisplayConfig(),
      tableSettings: { columnOptions: { title: { pin: 'left' } } }
    },
    {
      ...defaultExplorerDisplayConfig(),
      cardSettings: { ...defaultExplorerDisplayConfig().cardSettings, fields: ['status', 'status'] }
    },
    { ...defaultExplorerDisplayConfig(), statusBar: 'yes' },
    { ...defaultExplorerDisplayConfig(), moveLeadingThe: 'yes' }
  ]) {
    expect(explorerDisplayConfigSchema.safeParse(badDisplay).success).toBe(false);
  }
  expect(
    explorerDisplayConfigSchema.parse({
      ...defaultExplorerDisplayConfig('table'),
      tableSettings: {
        columns: ['title', 'rating', 'status'],
        widths: { title: 320, rating: 180 },
        density: 'compact',
        thumbnails: true,
        columnOptions: {
          title: { align: 'center', wrap: false, truncate: true },
          rating: { align: 'right', pin: 'right' },
          status: { pin: 'left', wrap: true }
        }
      }
    }).tableSettings
  ).toEqual({
    columns: ['title', 'rating', 'status'],
    widths: { title: 320, rating: 180 },
    density: 'compact',
    thumbnails: true,
    columnOptions: {
      title: { align: 'center', wrap: false, truncate: true },
      rating: { align: 'right', pin: 'right' },
      status: { pin: 'left', wrap: true }
    }
  });
  expect(
    explorerDisplayConfigSchema.parse({
      ...defaultExplorerDisplayConfig('cards'),
      cardSettings: { ...defaultExplorerDisplayConfig().cardSettings, fields: ['status', 'tag'] }
    }).cardSettings.fields
  ).toEqual(['status', 'tag']);
  expect(
    explorerDisplayConfigSchema.parse({ ...defaultExplorerDisplayConfig(), statusBar: false })
      .statusBar
  ).toBe(false);
  expect(
    explorerFilterPresetConfigSchema.parse({
      ...defaultExplorerQueryConfig(),
      moveLeadingThe: false
    }).moveLeadingThe
  ).toBe(false);
  expect(
    explorerFilterPresetConfigSchema.parse({
      selectedIds: null,
      search: '',
      filter: { kind: 'group', op: 'all', children: [] },
      sorts: []
    }).moveLeadingThe
  ).toBe(true);
  expect(
    explorerDisplayConfigSchema.parse({
      ...defaultExplorerDisplayConfig(),
      moveLeadingThe: false
    })
  ).toEqual(defaultExplorerDisplayConfig());
  const migratedFromDisplay = explorerWorkingSchema.parse({
    version: 5,
    query: {
      selectedIds: null,
      search: '',
      filter: { kind: 'group', op: 'all', children: [] },
      sorts: []
    },
    display: { ...defaultExplorerDisplayConfig(), moveLeadingThe: false }
  });
  expect(migratedFromDisplay.query.moveLeadingThe).toBe(false);
  expect(migratedFromDisplay.display).toEqual(defaultExplorerDisplayConfig());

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

test('card settings validate their full contract and migrate legacy display settings', () => {
  const defaults = defaultExplorerDisplayConfig();
  expect(defaults.cardSettings).toEqual({
    layout: 'grid',
    width: 165,
    spacing: 20,
    shelfRows: 1,
    radius: 10,
    fit: 'cover',
    artwork: true
  });

  for (const cardSettings of [
    {
      layout: 'grid',
      width: 100,
      spacing: 0,
      shelfRows: 1,
      radius: 0,
      fit: 'cover',
      artwork: true
    },
    {
      layout: 'shelf',
      width: 400,
      spacing: 48,
      shelfRows: 5,
      radius: 32,
      fit: 'contain',
      artwork: false
    },
    { ...defaults.cardSettings, layout: 'list', width: 165.5, spacing: 20.5, radius: 10.5 }
  ] as const) {
    expect(explorerDisplayConfigSchema.parse({ ...defaults, cardSettings }).cardSettings).toEqual(
      cardSettings
    );
  }

  for (const cardSettings of [
    { ...defaults.cardSettings, layout: 'table' },
    { ...defaults.cardSettings, width: 99 },
    { ...defaults.cardSettings, width: 401 },
    { ...defaults.cardSettings, spacing: -1 },
    { ...defaults.cardSettings, spacing: 49 },
    { ...defaults.cardSettings, shelfRows: 0 },
    { ...defaults.cardSettings, shelfRows: 6 },
    { ...defaults.cardSettings, shelfRows: 1.5 },
    { ...defaults.cardSettings, radius: -1 },
    { ...defaults.cardSettings, radius: 33 },
    { ...defaults.cardSettings, fit: 'stretch' },
    { ...defaults.cardSettings, artwork: 'true' },
    { ...defaults.cardSettings, source: 'poster' },
    { layout: 'grid' }
  ]) {
    expect(explorerDisplayConfigSchema.safeParse({ ...defaults, cardSettings }).success).toBe(
      false
    );
  }

  const legacyDisplay = { layout: 'table', cardSettings: {}, tableSettings: {} };
  const migratedDisplay = defaultExplorerDisplayConfig('table');
  expect(explorerDisplayConfigSchema.parse(legacyDisplay)).toEqual(migratedDisplay);

  const filterId = crypto.randomUUID();
  const displayId = crypto.randomUUID();
  const working = {
    ...defaultExplorerConfig(),
    display: legacyDisplay,
    appliedPresetId: filterId,
    appliedDisplayPresetId: displayId
  };
  expect(explorerWorkingSchema.parse(working)).toEqual({ ...working, display: migratedDisplay });
  expect(
    displayPresetStateSchema.parse({
      kind: 'display',
      revision: 1,
      defaultId: displayId,
      presets: [{ id: displayId, title: 'Legacy', config: legacyDisplay }]
    }).presets[0].config
  ).toEqual(migratedDisplay);
});

test('v2, v3, and v4 working configs and legacy filter presets migrate cleanly into v5', () => {
  const filterPresetId = crypto.randomUUID();
  const displayPresetId = crypto.randomUUID();

  const legacyV2 = {
    version: 2 as const,
    membership: 'tracked' as const,
    selectedIds: [movie.id],
    search: 'dune',
    format: 'movie' as const,
    status: 'completed' as const,
    priority: '' as const,
    tag: 'favorite',
    sort: 'Rating' as const,
    layout: 'table' as const,
    cardSettings: {},
    tableSettings: {}
  };
  const v2Working = explorerWorkingSchema.parse(legacyV2);
  expect(v2Working).toEqual({
    version: 5,
    query: {
      selectedIds: [movie.id],
      search: 'dune',
      filter: {
        kind: 'group',
        op: 'all',
        children: [
          { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: true },
          { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'movie' },
          { kind: 'predicate', fieldId: 'status', operator: 'eq', value: 'completed' },
          { kind: 'predicate', fieldId: 'tag', operator: 'contains', value: 'favorite' }
        ]
      },
      sorts: [{ fieldId: 'rating', direction: 'desc', missing: 'last' }],
      moveLeadingThe: true
    },
    display: defaultExplorerDisplayConfig('table')
  });
  expect(v2Working).not.toHaveProperty('appliedPresetId');

  const legacyV3 = {
    version: 3 as const,
    membership: 'untracked' as const,
    selectedIds: null,
    search: 'andor',
    filter: {
      kind: 'group' as const,
      op: 'all' as const,
      children: [{ kind: 'predicate' as const, fieldId: 'format', operator: 'eq', value: 'tv' }]
    },
    sorts: [{ fieldId: 'title', direction: 'asc' as const, missing: 'last' as const }],
    layout: 'cards' as const,
    cardSettings: {},
    tableSettings: {}
  };
  const v3Working = explorerWorkingSchema.parse(legacyV3);
  expect(v3Working).toEqual({
    version: 5,
    query: {
      selectedIds: null,
      search: 'andor',
      filter: {
        kind: 'group',
        op: 'all',
        children: [
          { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: false },
          { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' }
        ]
      },
      sorts: [{ fieldId: 'title', direction: 'asc', missing: 'last' }],
      moveLeadingThe: true
    },
    display: defaultExplorerDisplayConfig('cards')
  });

  const legacyV4 = {
    version: 4 as const,
    selectedIds: [first.id],
    search: 'severance',
    filter: {
      kind: 'group' as const,
      op: 'all' as const,
      children: [{ kind: 'predicate' as const, fieldId: 'tracked', operator: 'eq', value: true }]
    },
    sorts: [{ fieldId: 'recent', direction: 'desc' as const, missing: 'last' as const }],
    layout: 'table' as const,
    cardSettings: {},
    tableSettings: {},
    appliedPresetId: filterPresetId
  };
  const v4Working = explorerWorkingSchema.parse(legacyV4);
  expect(v4Working).toEqual({
    version: 5,
    query: {
      selectedIds: [first.id],
      search: 'severance',
      filter: legacyV4.filter,
      sorts: legacyV4.sorts,
      moveLeadingThe: true
    },
    display: defaultExplorerDisplayConfig('table'),
    appliedPresetId: filterPresetId
  });
  const legacyV4Preset = { ...legacyV4 };
  delete (legacyV4Preset as { appliedPresetId?: string }).appliedPresetId;
  expect(explorerWorkingSchema.parse(legacyV4Preset)).not.toHaveProperty('appliedPresetId');

  const v5WithBoth: ExplorerWorking = {
    ...defaultExplorerConfig(),
    appliedPresetId: filterPresetId,
    appliedDisplayPresetId: displayPresetId
  };
  expect(explorerWorkingSchema.parse(v5WithBoth)).toEqual(v5WithBoth);

  for (const [legacyPreset, expectedQuery] of [
    [legacyV2, v2Working.query],
    [legacyV3, v3Working.query],
    [legacyV4Preset, v4Working.query]
  ] as const) {
    const parsed = explorerFilterPresetConfigSchema.parse(legacyPreset);
    expect(parsed).toEqual(expectedQuery);
    expect(Object.keys(parsed).sort()).toEqual([
      'filter',
      'moveLeadingThe',
      'search',
      'selectedIds',
      'sorts'
    ]);
    expect(parsed).not.toHaveProperty('version');
    expect(parsed).not.toHaveProperty('layout');
    expect(parsed).not.toHaveProperty('cardSettings');
    expect(parsed).not.toHaveProperty('tableSettings');
  }
});

test('legacy tracking scope stays outside any and none groups and can be removed', () => {
  const context = prepareExplorer({ catalog: [show, movie], items: [trackEntry(movie, 1)] });
  const matches = (config: ExplorerWorking) =>
    queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches.map(
      ({ entry }) => entry.id
    );
  const v3Base = {
    version: 3 as const,
    selectedIds: null,
    search: '',
    sorts: [{ fieldId: 'recent', direction: 'desc' as const, missing: 'last' as const }],
    layout: 'cards' as const,
    cardSettings: {},
    tableSettings: {}
  };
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
      const migrated = explorerWorkingSchema.parse({
        ...v3Base,
        membership,
        filter
      });
      expect(matches(cloneExplorerConfig(migrated))).toEqual([...expected]);
      if (membership !== 'all') {
        migrated.query.filter.children.shift();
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
    version: 3 as const,
    membership: 'tracked' as const,
    selectedIds: null,
    search: '',
    sorts: [{ fieldId: 'recent', direction: 'desc' as const, missing: 'last' as const }],
    layout: 'cards' as const,
    cardSettings: {},
    tableSettings: {},
    filter: {
      kind: 'group',
      op: 'any',
      children: [tree, ...Array<ExplorerFilterNode>(92).fill(rule)]
    } satisfies ExplorerQueryConfig['filter']
  };
  const migrated = explorerWorkingSchema.parse(legacy);
  expect(cloneExplorerConfig(migrated).query.filter.children).toEqual([rule, legacy.filter]);
  legacy.filter.children.push(rule);
  expect(explorerWorkingSchema.safeParse(legacy).success).toBe(false);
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
  config.query.filter = {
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
  config.query.filter = { kind: 'group', op: 'none', children: [predicate('unknown', 'eq', 'x')] };
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches).toEqual([]);
  config.query.filter = {
    kind: 'group',
    op: 'none',
    children: [predicate('title', 'unknown', 'x')]
  };
  expect(queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches).toEqual([]);
});

test('ordered sorts and filters apply to candidates within scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.priority = 'high';
  secondItem.tracking.priority = 'high';
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });
  const config = defaultExplorerConfig();
  config.query.filter = {
    kind: 'group',
    op: 'all',
    children: [{ kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' }]
  };
  config.query.sorts = [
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
  const config = defaultExplorerQueryConfig();
  config.filter = {
    kind: 'group',
    op: 'none',
    children: [{ kind: 'predicate', fieldId: 'custom.removed', operator: 'eq', value: 'yes' }]
  };
  const id = crypto.randomUUID();
  const snapshot = filterPresetStateSchema.parse({
    kind: 'filter',
    revision: 1,
    defaultId: id,
    presets: [{ id, title: 'Saved', config }]
  }).presets[0].config;
  expect(snapshot.filter).toEqual(config.filter);
  expect(queryExplorer({ context, filters: explorerConfigToFilters(snapshot) }).matches).toEqual(
    []
  );
  snapshot.filter = { kind: 'group', op: 'all', children: [] };
  snapshot.sorts = [{ fieldId: 'custom.removed', direction: 'asc', missing: 'last' }];
  expect(explorerFilterPresetConfigSchema.parse(snapshot).sorts).toEqual(snapshot.sorts);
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
  config.query.sorts = [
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
    config.query.filter.children = [{ kind: 'predicate', fieldId, operator: 'eq', value }];
    expect(matches()).toEqual([...expected]);
  }
});

test('discovers nested edition fields, preserving numeric array comparisons and missing order', () => {
  const withEditions = (entry: CatalogEntry, runtimes: number[]): CatalogEntry => ({
    ...entry,
    editions: runtimes.map((runtime, i) => ({
      id: fields(i + 90, entry.title).id,
      title: `Edition ${i + 1}`,
      runtime
    }))
  });
  const entries = [movie, withEditions(first, [10, 2]), withEditions(second, [2, 12])];
  const context = prepareExplorer({ catalog: entries, items: [] });
  const config = defaultExplorerConfig(false);
  config.query.selectedIds = entries.map((entry) => entry.id);
  const fieldId = 'catalog.editions.runtime';
  config.query.sorts = [{ fieldId, direction: 'asc', missing: 'last' }];
  const matches = () =>
    queryExplorer({ context, filters: explorerConfigToFilters(config) }).matches.map(
      ({ entry }) => entry.id
    );
  expect(matches()).toEqual([second.id, first.id, movie.id]);
  config.query.filter.children = [{ kind: 'predicate', fieldId, operator: 'gt', value: 10 }];
  expect(matches()).toEqual([second.id]);
  config.query.filter.children = [
    { kind: 'predicate', fieldId: 'catalog.year', operator: 'gt', value: '2000' }
  ];
  expect(explorerWorkingSchema.safeParse(config).success).toBe(false);
});

test('host field definitions filter supplied candidates without escaping scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const config = defaultExplorerConfig();
  config.query.filter = {
    kind: 'group',
    op: 'all',
    children: [{ kind: 'predicate', fieldId: 'host.title-length', operator: 'gte', value: 13 }]
  };
  const hostFields = [
    ...explorerFields,
    {
      id: 'host.title-length',
      label: 'Title length',
      category: 'derived' as const,
      cliFlag: 'title-length',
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

test('hidden filtering and sorting include retained untracked records without changing membership', () => {
  const visible = trackEntry(show, 1);
  const hidden = trackEntry(movie, 2);
  hidden.tracking.hidden = true;
  hidden.tracking.deleted = true;
  const context = prepareExplorer({ catalog: [show, movie, season], items: [visible, hidden] });
  const ids = [show.id, movie.id, season.id];
  const query = (filter: ExplorerFilterNode, direction: 'asc' | 'desc' = 'asc') =>
    queryExplorer({
      context,
      filters: {
        selectedIds: ids,
        filter: { kind: 'group', op: 'all', children: [filter] },
        sorts: [{ fieldId: 'tracking.hidden', direction, missing: 'last' }]
      }
    }).matches;
  const predicate = (value: boolean): ExplorerFilterNode => ({
    kind: 'predicate',
    fieldId: 'tracking.hidden',
    operator: 'eq',
    value
  });
  expect(
    queryExplorer({ context, filters: { selectedIds: ids } }).matches.map(({ entry }) => entry.id)
  ).toEqual([show.id, season.id]);
  expect(query(predicate(true))).toEqual([{ entry: movie, tracking: null }]);
  expect(query(predicate(false)).map(({ entry }) => entry.id)).toEqual([show.id, season.id]);
  const either: ExplorerFilterNode = {
    kind: 'group',
    op: 'any',
    children: [predicate(true), predicate(false)]
  };
  expect(query(either).map(({ entry }) => entry.id)).toEqual([show.id, season.id, movie.id]);
  expect(query(either, 'desc').map(({ entry }) => entry.id)).toEqual([
    movie.id,
    show.id,
    season.id
  ]);
  expect(
    queryExplorer({
      context,
      temporarilyVisibleHiddenIds: new Set([movie.id]),
      filters: { selectedIds: ids }
    }).matches.map(({ entry }) => entry.id)
  ).toEqual([show.id, movie.id, season.id]);
  expect(
    queryExplorer({
      context,
      temporarilyVisibleHiddenIds: new Set([movie.id]),
      filters: {
        selectedIds: ids,
        filter: { kind: 'group', op: 'all', children: [predicate(false)] }
      }
    }).matches.map(({ entry }) => entry.id)
  ).toEqual([show.id, season.id]);
});

test('quick hidden filters discover tracked and untracked hidden entries', () => {
  const tracked = trackEntry(show, 1);
  tracked.tracking.hidden = true;
  const untracked = trackEntry(movie, 2);
  untracked.tracking.deleted = true;
  untracked.tracking.hidden = true;
  const context = prepareExplorer({ catalog: [show, movie], items: [tracked, untracked] });
  expect(queryExplorer({ context }).matches).toEqual([]);
  expect(queryExplorer({ context, filters: { term: '--hidden' } }).matches).toEqual([
    tracked,
    { entry: movie, tracking: null }
  ]);
  expect(queryExplorer({ context, filters: { term: '--hidden --tracked' } }).matches).toEqual([
    tracked
  ]);
  expect(queryExplorer({ context, filters: { term: '--hidden --no-tracked' } }).matches).toEqual([
    { entry: movie, tracking: null }
  ]);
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
  untracked.query.filter.children.push({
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
      filters: { filter: defaultExplorerQueryConfig(false).filter, selectedIds: [show.id] }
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
  const queryConfig = defaultExplorerQueryConfig();
  const displayConfig: ExplorerDisplayConfig = defaultExplorerDisplayConfig('table');

  expect(
    filterPresetStateSchema.safeParse({
      kind: 'filter',
      revision: 1,
      defaultId: id,
      presets: [{ id, title: 'Tracked', config: queryConfig }]
    }).success
  ).toBe(true);
  expect(
    displayPresetStateSchema.safeParse({
      kind: 'display',
      revision: 1,
      defaultId: id,
      presets: [{ id, title: 'Table', config: displayConfig }]
    }).success
  ).toBe(true);
  expect(
    explorerPresetStateSchema.safeParse({
      kind: 'filter',
      revision: 1,
      defaultId: id,
      presets: [{ id, title: 'Mismatched', config: displayConfig }]
    }).success
  ).toBe(false);
  expect(
    explorerPresetStateSchema.safeParse({
      kind: 'display',
      revision: 1,
      defaultId: id,
      presets: [{ id, title: 'Mismatched', config: queryConfig }]
    }).success
  ).toBe(false);

  expect(
    explorerPresetMutationSchema.parse({
      presetKind: 'filter',
      kind: 'create',
      id,
      title: '  My filter preset  ',
      config: queryConfig,
      revision: 1
    })
  ).toEqual({
    presetKind: 'filter',
    kind: 'create',
    id,
    title: 'My filter preset',
    config: queryConfig,
    revision: 1
  });
  expect(
    explorerPresetMutationSchema.parse({
      presetKind: 'display',
      kind: 'create',
      id,
      title: '  Compact table  ',
      config: displayConfig,
      revision: 1
    })
  ).toEqual({
    presetKind: 'display',
    kind: 'create',
    id,
    title: 'Compact table',
    config: displayConfig,
    revision: 1
  });

  for (const invalidMutation of [
    {
      presetKind: 'filter',
      kind: 'create',
      id,
      title: 'Wrong',
      config: displayConfig,
      revision: 1
    },
    { presetKind: 'filter', kind: 'overwrite', id, config: displayConfig, revision: 1 },
    { presetKind: 'display', kind: 'create', id, title: 'Wrong', config: queryConfig, revision: 1 },
    { presetKind: 'display', kind: 'overwrite', id, config: queryConfig, revision: 1 },
    { kind: 'create', id, title: 'Missing kind', config: queryConfig, revision: 1 },
    { presetKind: 'filter', kind: 'remove', id, revision: 1, config: queryConfig },
    { presetKind: 'display', kind: 'remove', id, revision: 1, config: displayConfig },
    {
      presetKind: 'filter',
      kind: 'create',
      id,
      title: 'Extra query key',
      config: { ...queryConfig, extra: true },
      revision: 1
    },
    {
      presetKind: 'display',
      kind: 'create',
      id,
      title: 'Extra display key',
      config: { ...displayConfig, cardSettings: { extra: true } },
      revision: 1
    }
  ]) {
    expect(explorerPresetMutationSchema.safeParse(invalidMutation).success).toBe(false);
  }
  expect(explorerQueryConfigSchema.safeParse({ ...queryConfig, extra: true }).success).toBe(false);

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

test('preset detail formatters summarize filter and display preset configs', () => {
  const datedMovie: CatalogEntry = {
    ...fields(20, 'Dune'),
    year: 2021,
    format: 'movie',
    metadata: { runtime: 155 }
  };
  const aliasId = fields(21, 'Old Dune').id;
  const missingId = fields(22, 'Missing').id;
  const context = prepareExplorer({
    catalog: [datedMovie, movie],
    items: [],
    aliases: new Map([[aliasId, datedMovie.id]])
  });

  const emptyFilter: ExplorerQueryConfig = {
    selectedIds: null,
    search: '',
    filter: { kind: 'group', op: 'all', children: [] },
    sorts: [],
    moveLeadingThe: true
  };
  expect(filterPresetSettings(emptyFilter, context)).toEqual([
    { key: 'search', label: 'Search', value: 'No search' },
    { key: 'selectedIds', label: 'Catalog entries', value: 'All entries' },
    { key: 'filter', label: 'Filters', value: 'ALL (empty)' },
    { key: 'sorts', label: 'Sort', value: 'None' },
    { key: 'groups', label: 'Grouping', value: 'None' },
    { key: 'moveLeadingThe', label: 'Leading "The"', value: '"Title, The"' }
  ]);

  const customFilter: ExplorerQueryConfig = {
    selectedIds: [aliasId, movie.id, missingId],
    search: 'dune',
    filter: {
      kind: 'group',
      op: 'all',
      children: [
        { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: true },
        {
          kind: 'group',
          op: 'any',
          children: [{ kind: 'predicate', fieldId: 'title', operator: 'contains', value: 'dune' }]
        }
      ]
    },
    sorts: [{ fieldId: 'recent', direction: 'desc', missing: 'last' }],
    moveLeadingThe: true
  };
  const filterRows = filterPresetSettings(customFilter, context);
  expect(filterRows).toEqual([
    { key: 'search', label: 'Search', value: 'dune' },
    {
      key: 'selectedIds',
      label: 'Catalog entries',
      value: 'Dune (2021), Standalone, 1 unavailable selection'
    },
    {
      key: 'filter',
      label: 'Filters',
      value: 'ALL (Tracked is Yes, ANY (Title contains dune))'
    },
    { key: 'sorts', label: 'Sort', value: 'Last updated desc (missing last)' },
    { key: 'groups', label: 'Grouping', value: 'None' },
    { key: 'moveLeadingThe', label: 'Leading "The"', value: '"Title, The"' }
  ]);
  expect(presetSettings('filter', customFilter, context)).toEqual(filterRows);
  expect(filterPresetSettings({ ...customFilter, moveLeadingThe: false }, context).at(-1)).toEqual({
    key: 'moveLeadingThe',
    label: 'Leading "The"',
    value: '"The Title"'
  });

  const cardsRows = displayPresetSettings(defaultExplorerDisplayConfig('cards'));
  expect(cardsRows).toEqual([
    { key: 'layout', label: 'Layout', value: 'Cards' },
    {
      key: 'cardSettings',
      label: 'Card settings',
      value: 'grid, 165px wide (2:3), 20px spacing, 1 shelf row, 10px radius, cover, artwork shown'
    },
    { key: 'tableSettings', label: 'Table settings', value: 'Default' },
    { key: 'statusBar', label: 'Status bar', value: 'Shown' }
  ]);
  expect(presetSettings('display', defaultExplorerDisplayConfig('cards'), context)).toEqual(
    cardsRows
  );

  const tableRows = displayPresetSettings(defaultExplorerDisplayConfig('table'));
  expect(tableRows).toEqual([
    { key: 'layout', label: 'Layout', value: 'Table' },
    {
      key: 'cardSettings',
      label: 'Card settings',
      value: 'grid, 165px wide (2:3), 20px spacing, 1 shelf row, 10px radius, cover, artwork shown'
    },
    { key: 'tableSettings', label: 'Table settings', value: 'Default' },
    { key: 'statusBar', label: 'Status bar', value: 'Shown' }
  ]);
  expect(presetSettings('display', defaultExplorerDisplayConfig('table'), context)).toEqual(
    tableRows
  );
  expect(
    displayPresetSettings({ ...defaultExplorerDisplayConfig('table'), statusBar: false })[3]
  ).toEqual({ key: 'statusBar', label: 'Status bar', value: 'Hidden' });

  expect(
    displayPresetSettings({
      ...defaultExplorerDisplayConfig(),
      cardSettings: {
        layout: 'shelf',
        width: 240,
        spacing: 8,
        shelfRows: 3,
        radius: 0,
        fit: 'contain',
        artwork: false
      }
    })[1]
  ).toEqual({
    key: 'cardSettings',
    label: 'Card settings',
    value: 'shelf, 240px wide (2:3), 8px spacing, 3 shelf rows, 0px radius, contain, artwork hidden'
  });

  expect(
    displayPresetSettings(
      {
        ...defaultExplorerDisplayConfig('table'),
        cardSettings: {
          ...defaultExplorerDisplayConfig().cardSettings,
          fields: ['status', 'rating']
        },
        tableSettings: { columns: ['title', 'rating', 'status'], widths: { title: 280 } }
      },
      context
    )
  ).toEqual([
    { key: 'layout', label: 'Layout', value: 'Table' },
    {
      key: 'cardSettings',
      label: 'Card settings',
      value:
        'grid, 165px wide (2:3), 20px spacing, 1 shelf row, 10px radius, cover, artwork shown, fields: Status, Rating'
    },
    {
      key: 'tableSettings',
      label: 'Table settings',
      value: 'Columns: Title, Rating, Status; 1 resized column'
    },
    { key: 'statusBar', label: 'Status bar', value: 'Shown' }
  ]);
  expect(
    displayPresetSettings(
      {
        ...defaultExplorerDisplayConfig('table'),
        tableSettings: {
          density: 'compact',
          thumbnails: true,
          columns: ['title', 'status', 'rating'],
          widths: { title: 300 },
          columnOptions: {
            status: { pin: 'left', wrap: true },
            rating: { pin: 'right', align: 'right' }
          }
        }
      },
      context
    )[2]
  ).toEqual({
    key: 'tableSettings',
    label: 'Table settings',
    value:
      'Compact density; Thumbnails shown; Columns: Title, Status, Rating; Pinned: 1 left, 1 right; 2 formatted columns; 1 resized column'
  });
});

test('table header helpers cycle sorts, reorder columns safely, clamp widths, and edit column filters', () => {
  const titleField = explorerFields.find((f) => f.id === 'title')!;
  const ratingField = explorerFields.find((f) => f.id === 'rating')!;
  const statusField = explorerFields.find((f) => f.id === 'status')!;

  // Single-click sort cycles default direction -> flipped -> cleared.
  let sorts = cycleHeaderSort([], titleField, false);
  expect(sorts).toEqual([{ fieldId: 'title', direction: 'asc', missing: 'last' }]);
  sorts = cycleHeaderSort(sorts, titleField, false);
  expect(sorts).toEqual([{ fieldId: 'title', direction: 'desc', missing: 'last' }]);
  sorts = cycleHeaderSort(sorts, titleField, false);
  expect(sorts).toEqual([]);

  // Shift-click appends, flips in place, and removes multi-sort rules.
  sorts = cycleHeaderSort([], ratingField, false);
  expect(sorts).toEqual([{ fieldId: 'rating', direction: 'desc', missing: 'last' }]);
  sorts = cycleHeaderSort(sorts, titleField, true);
  expect(sorts).toEqual([
    { fieldId: 'rating', direction: 'desc', missing: 'last' },
    { fieldId: 'title', direction: 'asc', missing: 'last' }
  ]);
  sorts = cycleHeaderSort(sorts, titleField, true);
  expect(sorts[1]?.direction).toBe('desc');
  sorts = cycleHeaderSort(sorts, titleField, true);
  expect(sorts).toEqual([{ fieldId: 'rating', direction: 'desc', missing: 'last' }]);

  // Reordering keeps title pinned and rejects no-op moves.
  expect(
    reorderTableColumn(['title', 'status', 'rating', 'tag'], 'tag', 'status', 'before', true)
  ).toEqual(['title', 'tag', 'status', 'rating']);
  expect(
    reorderTableColumn(['title', 'status', 'rating'], 'title', 'rating', 'after', true)
  ).toBeNull();
  expect(
    reorderTableColumn(['title', 'status', 'rating'], 'rating', 'title', 'before', true)
  ).toBeNull();

  // Width clamping respects both global and column minimums.
  expect(clampColumnWidth(50, 140)).toBe(140);
  expect(clampColumnWidth(999, 140)).toBe(800);
  expect(clampColumnWidth(240.4, 140)).toBe(240);

  // Column filter upsert/inspect/clear works cleanly on top-level and non-all groups.
  let filter = upsertColumnFilter(
    { kind: 'group', op: 'all', children: [] },
    { kind: 'predicate', fieldId: statusField.id, operator: 'eq', value: 'completed' }
  );
  expect(hasColumnFilter(filter, statusField.id)).toBe(true);
  expect(inspectColumnFilter(filter, statusField.id)).toEqual({
    predicate: { kind: 'predicate', fieldId: 'status', operator: 'eq', value: 'completed' },
    hasAny: true,
    hasComplex: false
  });
  filter = upsertColumnFilter(filter, {
    kind: 'predicate',
    fieldId: statusField.id,
    operator: 'eq',
    value: 'backlog'
  });
  expect(filter.children).toHaveLength(1);
  expect(clearColumnFilter(filter, statusField.id).children).toEqual([]);
});

test('table column presentation, pinning zones, sticky offsets, and normalization stay canonical', () => {
  const titleField = explorerFields.find((f) => f.id === 'title')!;
  const statusField = explorerFields.find((f) => f.id === 'status')!;
  const ratingField = explorerFields.find((f) => f.id === 'rating')!;
  const priorityField = explorerFields.find((f) => f.id === 'priority')!;
  const favField = explorerFields.find((f) => f.id === 'favourite')!;

  // Defaults: title wraps & stays pinned left; text cells truncate; graphical cells skip text flow.
  expect(resolveColumnPresentation(titleField)).toMatchObject({
    label: 'Title',
    defaultLabel: 'Title',
    hasAlias: false,
    align: 'left',
    wrap: true,
    truncate: false,
    effectivePin: 'left',
    supportsTextFlow: true,
    canPin: false,
    canHide: false
  });
  expect(
    resolveColumnPresentation({ ...ratingField, label: 'Score', defaultLabel: 'Rating' })
  ).toMatchObject({
    label: 'Score',
    defaultLabel: 'Rating',
    hasAlias: true,
    customized: false
  });
  expect(resolveColumnPresentation(statusField)).toMatchObject({
    label: 'Status',
    wrap: false,
    truncate: true,
    effectivePin: null,
    supportsTextFlow: true,
    canPin: true,
    canHide: true
  });
  expect(resolveColumnPresentation(ratingField)).toMatchObject({
    supportsTextFlow: false,
    wrap: false,
    truncate: false
  });
  expect(resolveColumnPresentation(favField).supportsTextFlow).toBe(false);

  // Patching & normalizing prunes default values so clearing options returns to `{}`.
  let settings = patchColumnOption({}, 'status', {
    align: 'center',
    wrap: true,
    pin: 'left'
  });
  settings = patchColumnOption(settings, 'rating', { pin: 'right', align: 'right', wrap: true });
  expect(settings).toEqual({
    columnOptions: {
      status: { align: 'center', wrap: true, pin: 'left' },
      rating: { align: 'right', pin: 'right' }
    }
  });
  expect(
    normalizeTableSettings({
      density: 'comfortable',
      thumbnails: false,
      widths: {},
      columnOptions: { title: { wrap: true, truncate: false, align: 'left' } }
    })
  ).toEqual({});

  // Pin ordering places title + left-pinned first, center in middle, right-pinned at end.
  const ordered = orderPinnedTableFields(
    [titleField, priorityField, ratingField, statusField, favField],
    settings.columnOptions
  );
  expect(ordered.map((f) => f.id)).toEqual(['title', 'status', 'priority', 'favourite', 'rating']);

  // Sticky offsets accumulate left-to-right and right-to-left with edge flags on boundaries.
  const offsets = computeStickyOffsets([
    { id: 'title', effectivePin: 'left', width: 220 },
    { id: 'status', effectivePin: 'left', width: 140 },
    { id: 'priority', effectivePin: null, width: 150 },
    { id: 'favourite', effectivePin: 'right', width: 96 },
    { id: 'rating', effectivePin: 'right', width: 160 }
  ]);
  expect(offsets.get('title')).toEqual({ side: 'left', offset: 0, edge: false });
  expect(offsets.get('status')).toEqual({ side: 'left', offset: 220, edge: true });
  expect(offsets.has('priority')).toBe(false);
  expect(offsets.get('favourite')).toEqual({ side: 'right', offset: 160, edge: true });
  expect(offsets.get('rating')).toEqual({ side: 'right', offset: 0, edge: false });

  // Reordering stays within a column's pin zone and blocks cross-zone drops.
  expect(
    reorderTableColumn(
      ['title', 'priority', 'rating', 'status', 'favourite'],
      'priority',
      'status',
      'before',
      true,
      settings.columnOptions
    )
  ).toBeNull();
  expect(
    reorderTableColumn(
      ['title', 'priority', 'rating', 'status', 'favourite'],
      'favourite',
      'priority',
      'before',
      true,
      settings.columnOptions
    )
  ).toEqual(['title', 'favourite', 'priority', 'rating', 'status']);

  // Resetting a single column clears both its width and options cleanly.
  expect(
    resetColumnCustomization({ ...settings, widths: { status: 210, rating: 190 } }, 'status')
  ).toEqual({
    widths: { rating: 190 },
    columnOptions: { rating: { align: 'right', pin: 'right' } }
  });
});

test('resolveTableFields and resolveCardFields honor explicit order and intersect with enabled fields non-destructively', () => {
  const disabled = new Set(['priority', 'tag']);
  const isEnabled = (field: (typeof explorerFields)[number]) => !disabled.has(field.id);

  // Default table columns rank title first, then quick fields, then remaining enabled fields.
  const defaults = resolveTableFields(explorerFields, undefined, isEnabled);
  expect(defaults[0]?.id).toBe('title');
  expect(defaults.some((f) => f.id === 'priority')).toBe(false);

  // Explicit table columns always pin title first, respect custom order, and hide globally disabled or unknown fields.
  const customTable = resolveTableFields(
    explorerFields,
    ['rating', 'priority', 'status', 'missing.field'],
    isEnabled
  );
  expect(customTable.map((f) => f.id)).toEqual(['title', 'rating', 'status']);

  // Undefined card fields keep default card layout; explicit array filters disabled/title non-destructively.
  expect(resolveCardFields(explorerFields, undefined, isEnabled)).toBeUndefined();
  expect(
    resolveCardFields(explorerFields, ['title', 'tag', 'rating', 'status'], isEnabled)?.map(
      (f) => f.id
    )
  ).toEqual(['rating', 'status']);
  expect(resolveCardFields(explorerFields, [], isEnabled)).toEqual([]);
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
  config.query.filter.children.push({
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
      filter: defaultExplorerQueryConfig(false).filter,
      selectedIds: [first.id, untrackedEp.id]
    }
  });
  expect(exactEp.matches.map((m) => m.entry.id)).toEqual([first.id, untrackedEp.id]);
});

test('explorer status helpers format selection, filter, and sort chips and mutate cleanly', () => {
  const trackedMovie = trackEntry(movie, 1);
  trackedMovie.tracking.tags = ['sci-fi'];
  const aliasId = fields(30, 'Alias').id;
  const missingId = fields(31, 'Missing').id;
  const context = prepareExplorer({
    catalog: [movie, show],
    items: [trackedMovie],
    aliases: new Map([[aliasId, movie.id]])
  });

  expect(buildSelectionChip(null, context)).toBeNull();
  expect(buildSelectionChip([], context)).toEqual({
    label: 'Selection: none',
    title: 'Catalog selection: none',
    hasUnavailable: false
  });
  expect(buildSelectionChip([aliasId], context)).toEqual({
    label: 'Selection: 1 entry',
    title: 'Catalog selection: Standalone',
    hasUnavailable: false
  });
  expect(buildSelectionChip([aliasId, show.id, missingId], context)).toEqual({
    label: 'Selection: 2 (+1 unavailable)',
    title: 'Catalog selection: Standalone, Contextual Show, 1 unavailable selection',
    hasUnavailable: true
  });

  const filter: ExplorerQueryConfig['filter'] = {
    kind: 'group',
    op: 'all',
    children: [
      { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: true },
      { kind: 'predicate', fieldId: 'status', operator: 'neq', value: 'dropped' },
      { kind: 'predicate', fieldId: 'tag', operator: 'contains', value: 'sci-fi' },
      { kind: 'predicate', fieldId: 'rating', operator: 'gte', value: 8 },
      {
        kind: 'group',
        op: 'any',
        children: [
          { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' },
          { kind: 'predicate', fieldId: 'title', operator: 'not_contains', value: 'pilot' }
        ]
      },
      { kind: 'predicate', fieldId: 'unknown.field', operator: 'eq', value: 'x' }
    ]
  };
  const filterChips = buildFilterChips(filter, context.fields);
  expect(filterChips.map((chip) => ({ label: chip.label, invalid: chip.invalid }))).toEqual([
    { label: 'Tracked: Yes', invalid: false },
    { label: 'Status ≠ Dropped', invalid: false },
    { label: 'Tags: sci-fi', invalid: false },
    { label: 'Rating ≥ 8', invalid: false },
    { label: 'Any (2 rules)', invalid: false },
    { label: 'unknown.field eq x', invalid: true }
  ]);
  expect(filterChips[4].title).toBe('Any: Format is TV OR Title does not contain pilot');

  expect(buildFilterChips({ kind: 'group', op: 'all', children: [] }, context.fields)).toEqual([]);
  expect(buildFilterChips({ kind: 'group', op: 'none', children: [] }, context.fields)).toEqual([]);
  expect(buildFilterChips({ kind: 'group', op: 'any', children: [] }, context.fields)).toEqual([
    { key: 'root', index: null, label: 'Any (empty)', title: 'Any (empty)', invalid: false }
  ]);

  const removedChild = removeFilterChip(filter, 2);
  expect(removedChild.children).toHaveLength(5);
  expect(removeFilterChip({ kind: 'group', op: 'any', children: [] }, null)).toEqual({
    kind: 'group',
    op: 'all',
    children: []
  });

  const sorts: ExplorerQueryConfig['sorts'] = [
    { fieldId: 'recent', direction: 'desc', missing: 'last' },
    { fieldId: 'title', direction: 'asc', missing: 'first' },
    { fieldId: 'missing.field', direction: 'asc', missing: 'last' }
  ];
  expect(buildSortChips(sorts, context.fields)).toEqual([
    {
      index: 0,
      fieldId: 'recent',
      label: 'Last updated',
      direction: 'desc',
      missing: 'last',
      title: 'Sort by Last updated (descending, missing last)',
      invalid: false
    },
    {
      index: 1,
      fieldId: 'title',
      label: 'Title',
      direction: 'asc',
      missing: 'first',
      title: 'Sort by Title (ascending, missing first)',
      invalid: false
    },
    {
      index: 2,
      fieldId: 'missing.field',
      label: 'missing.field',
      direction: 'asc',
      missing: 'last',
      title: 'Unknown or unsortable field: missing.field',
      invalid: true
    }
  ]);

  expect(flipSortDirection(sorts, 0)[0].direction).toBe('asc');
  expect(flipSortDirection(sorts, 1)[1].direction).toBe('desc');
  expect(removeSortRule(sorts, 1).map((rule) => rule.fieldId)).toEqual(['recent', 'missing.field']);
  expect(reorderSorts(sorts, 0, 2).map((rule) => rule.fieldId)).toEqual([
    'title',
    'missing.field',
    'recent'
  ]);
  expect(reorderSorts(sorts, 2, 0).map((rule) => rule.fieldId)).toEqual([
    'missing.field',
    'recent',
    'title'
  ]);

  // Default preset rules still surface active filter and sort chips.
  const trackedPreset = defaultExplorerQueryConfig(true);
  expect(buildSelectionChip(null, context)).toBeNull();
  expect(buildFilterChips(trackedPreset.filter, context.fields)).toEqual([
    {
      key: 'child-0',
      index: 0,
      label: 'Tracked: Yes',
      title: 'Tracked is Yes',
      invalid: false
    }
  ]);
  expect(
    buildSortChips(trackedPreset.sorts, context.fields).map(
      (chip) => `${chip.label}:${chip.direction}`
    )
  ).toEqual(['Last updated:desc']);
});

test('discovered Explorer fields have valid categories, unique kebab-case cliFlags, and ownership metadata', () => {
  const validCategories = new Set(['catalog', 'tracking', 'ownership', 'derived']);
  const flags = new Set<string>();
  for (const field of explorerFields) {
    expect(validCategories.has(field.category)).toBe(true);
    expect(field.cliFlag).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(flags.has(field.cliFlag)).toBe(false);
    flags.add(field.cliFlag);
  }

  const byId = new Map(explorerFields.map((field) => [field.id, field]));
  expect(byId.get('title')).toMatchObject({ category: 'catalog', cliFlag: 'title' });
  expect(byId.get('catalog.year')).toMatchObject({ category: 'catalog', cliFlag: 'year' });
  expect(byId.get('catalog.metadata.runtime')).toMatchObject({
    category: 'catalog',
    cliFlag: 'runtime'
  });
  expect(byId.get('catalog.editions.runtime')).toMatchObject({
    category: 'catalog',
    cliFlag: 'edition-runtime'
  });
  expect(byId.get('catalog.editions.pages')).toMatchObject({
    category: 'catalog',
    cliFlag: 'edition-pages'
  });
  expect(byId.get('tracking.progress.minutes')).toMatchObject({
    category: 'tracking',
    cliFlag: 'progress-minutes'
  });
  expect(byId.get('tracking.progress.pages')).toMatchObject({
    category: 'tracking',
    cliFlag: 'progress-pages'
  });
  expect(byId.get('tracking.history.started')).toMatchObject({
    category: 'tracking',
    cliFlag: 'started'
  });
  expect(byId.get('tracking.history.finished')).toMatchObject({
    category: 'tracking',
    cliFlag: 'finished'
  });
  expect(byId.get('owned')).toMatchObject({
    category: 'ownership',
    cliFlag: 'owned',
    type: 'boolean',
    present: false
  });
  expect(byId.get('ownedEditions')).toMatchObject({
    category: 'ownership',
    cliFlag: 'owned-editions',
    type: 'number',
    present: false
  });
  expect(byId.get('tracked')).toMatchObject({
    category: 'derived',
    cliFlag: 'tracked',
    type: 'boolean'
  });
});

test('ownership fields normalize edition IDs and support filtering and sorting', () => {
  const editionA = 'd0000000-0000-4000-8000-000000000001';
  const editionB = 'd0000000-0000-4000-8000-000000000002';
  const editionC = 'd0000000-0000-4000-8000-000000000003';
  const twoOwned: CatalogEntry = {
    ...fields(40, 'Two Editions'),
    format: 'movie',
    metadata: { runtime: 110 },
    editions: [
      { id: editionA, title: 'DVD' },
      { id: editionB, title: '4K Blu-ray' }
    ]
  };
  const oneOwned: CatalogEntry = {
    ...fields(41, 'One Edition'),
    format: 'movie',
    metadata: { runtime: 95 },
    editions: [{ id: editionC, title: 'Blu-ray' }]
  };
  const unowned: CatalogEntry = {
    ...fields(42, 'Unowned Movie'),
    format: 'movie',
    metadata: { runtime: 100 }
  };
  const context = prepareExplorer({
    catalog: [unowned, oneOwned, twoOwned],
    items: [trackEntry(unowned, 1), trackEntry(oneOwned, 2), trackEntry(twoOwned, 3)],
    ownedEditionIds: new Set([editionA.toUpperCase(), editionB, editionC.toUpperCase()])
  });

  const ownedField = context.fields.find((field) => field.id === 'owned')!;
  const countField = context.fields.find((field) => field.id === 'ownedEditions')!;
  expect(ownedField.present).toBe(true);
  expect(countField.present).toBe(true);

  expect(
    queryExplorer({
      context,
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId: 'owned', operator: 'eq', value: true }]
        },
        sorts: [{ fieldId: 'ownedEditions', direction: 'desc', missing: 'last' }]
      }
    }).matches.map((m) => m.entry.id)
  ).toEqual([twoOwned.id, oneOwned.id]);

  expect(
    queryExplorer({ context, filters: { term: '--owned-editions>=2' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([twoOwned.id]);

  expect(
    queryExplorer({ context, filters: { term: '--no-owned' } }).matches.map((m) => m.entry.id)
  ).toEqual([unowned.id]);
});

test('queryExplorer evaluates CLI quick filters alongside title search without widening scope or failing on invalid tokens', () => {
  const editionId = 'e0000000-0000-4000-8000-000000000001';
  const yj: CatalogEntry = {
    ...fields(50, 'Yellowjackets'),
    year: 2021,
    overview: 'Survival drama in the wilderness',
    format: 'series',
    metadata: {},
    editions: [{ id: editionId, title: 'Collector Box' }]
  };
  const dune: CatalogEntry = {
    ...fields(51, 'Dune'),
    year: 2021,
    overview: 'Desert planet sci-fi epic',
    format: 'movie',
    metadata: { runtime: 155 }
  };
  const matrix: CatalogEntry = {
    ...fields(52, 'The Matrix'),
    year: 1999,
    overview: 'Simulated reality wilderness',
    format: 'movie',
    metadata: { runtime: 136 }
  };

  const yjItem = trackEntry(yj, 1);
  yjItem.tracking.tags = ['thriller'];
  yjItem.tracking.favourite = true;
  const duneItem = trackEntry(dune, 2);
  duneItem.tracking.tags = ['sci-fi'];
  duneItem.tracking.review = 'IMAX viewing';
  const matrixItem = trackEntry(matrix, 3);
  matrixItem.tracking.tags = ['sci-fi'];

  const context = prepareExplorer({
    catalog: [yj, dune, matrix],
    items: [yjItem, duneItem, matrixItem],
    ownedEditionIds: new Set([editionId])
  });

  // Plain text searches title only (does NOT match overview "wilderness")
  expect(queryExplorer({ context, filters: { term: 'wilderness' } }).matches).toEqual([]);
  expect(
    queryExplorer({ context, filters: { term: '--overview=wilderness' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([yj.id, matrix.id]);

  // CLI flags filter any field & combine with plain text
  expect(
    queryExplorer({ context, filters: { term: '--title=Yellowjackets' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([yj.id]);
  expect(
    queryExplorer({ context, filters: { term: '--year>2020 --tag=sci-fi' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([dune.id]);
  expect(
    queryExplorer({ context, filters: { term: 'Dune --review=imax' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([dune.id]);
  expect(
    queryExplorer({ context, filters: { term: '--owned --favourite' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([yj.id]);

  // Invalid tokens cannot silently broaden results.
  expect(
    queryExplorer({ context, filters: { term: '--unknown=foo --year>' } }).matches.map(
      (m) => m.entry.id
    )
  ).toEqual([]);
  expect(
    queryExplorer({ context, filters: { term: 'Dune --stat' } }).matches.map((m) => m.entry.id)
  ).toEqual([]);

  // Parent scopeIds is strictly preserved and never widened by CLI flags
  expect(
    queryExplorer({
      context,
      scopeIds: new Set([matrix.id]),
      filters: { term: '--year>2020' }
    }).matches
  ).toEqual([]);
  expect(
    queryExplorer({
      context,
      scopeIds: new Set([matrix.id]),
      filters: { term: '--tag=sci-fi' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([matrix.id]);
});

test('moveLeadingThe sorts, filters, and groups "The Title" as "Title, The" by default and can be disabled', () => {
  expect(formatLeadingThe('The Matrix')).toBe('Matrix, The');
  expect(formatLeadingThe('the lord of the rings')).toBe('lord of the rings, the');
  expect(formatLeadingThe('The')).toBe('The');
  expect(formatLeadingThe('There Will Be Blood')).toBe('There Will Be Blood');

  const arrival: CatalogEntry = {
    ...fields(60, 'Arrival'),
    format: 'movie',
    metadata: { runtime: null }
  };
  const matrix: CatalogEntry = {
    ...fields(61, 'The Matrix'),
    format: 'movie',
    metadata: { runtime: null }
  };
  const memento: CatalogEntry = {
    ...fields(62, 'Memento'),
    format: 'movie',
    metadata: { runtime: null }
  };
  const bareThe: CatalogEntry = {
    ...fields(63, 'The'),
    format: 'movie',
    metadata: { runtime: null }
  };
  const there: CatalogEntry = {
    ...fields(64, 'There Will Be Blood'),
    format: 'movie',
    metadata: { runtime: null }
  };
  const context = prepareExplorer({
    catalog: [arrival, matrix, memento, bareThe, there],
    items: [arrival, matrix, memento, bareThe, there].map((entry, i) => trackEntry(entry, i + 1))
  });

  // Default (moveLeadingThe = true): sort, initial/exact grouping, rule filters, and search.
  const sortedDefault = queryExplorer({
    context,
    filters: { sorts: [{ fieldId: 'title', direction: 'asc', missing: 'last' }] }
  });
  expect(sortedDefault.matches.map((m) => m.entry.title)).toEqual([
    'Arrival',
    'The Matrix',
    'Memento',
    'The',
    'There Will Be Blood'
  ]);

  const groupedInitial = queryExplorer({
    context,
    filters: { groups: [{ fieldId: 'title', direction: 'asc', bucket: 'initial' }] }
  });
  expect(groupedInitial.resultGroups.map(({ label, count }) => [label, count])).toEqual([
    ['A', 1],
    ['M', 2],
    ['T', 2]
  ]);

  const groupedExact = queryExplorer({
    context,
    filters: { groups: [{ fieldId: 'title', direction: 'asc' }] }
  });
  expect(groupedExact.resultGroups.map((group) => group.label)).toEqual([
    'Arrival',
    'Matrix, The',
    'Memento',
    'The',
    'There Will Be Blood'
  ]);

  expect(
    queryExplorer({
      context,
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId: 'title', operator: 'eq', value: 'Matrix, The' }]
        }
      }
    }).matches.map((m) => m.entry.title)
  ).toEqual(['The Matrix']);
  expect(
    queryExplorer({
      context,
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId: 'title', operator: 'contains', value: ', The' }]
        }
      }
    }).matches.map((m) => m.entry.title)
  ).toEqual(['The Matrix']);
  expect(
    queryExplorer({ context, filters: { term: 'matrix, the' } }).matches.map((m) => m.entry.title)
  ).toEqual(['The Matrix']);
  expect(
    queryExplorer({ context, filters: { term: 'the matrix' } }).matches.map((m) => m.entry.title)
  ).toEqual(['The Matrix']);

  // Disabled (moveLeadingThe = false): raw titles are used everywhere.
  const sortedRaw = queryExplorer({
    context,
    moveLeadingThe: false,
    filters: { sorts: [{ fieldId: 'title', direction: 'asc', missing: 'last' }] }
  });
  expect(sortedRaw.matches.map((m) => m.entry.title)).toEqual([
    'Arrival',
    'Memento',
    'The',
    'The Matrix',
    'There Will Be Blood'
  ]);

  const groupedRaw = queryExplorer({
    context,
    moveLeadingThe: false,
    filters: { groups: [{ fieldId: 'title', direction: 'asc', bucket: 'initial' }] }
  });
  expect(groupedRaw.resultGroups.map(({ label, count }) => [label, count])).toEqual([
    ['A', 1],
    ['M', 1],
    ['T', 3]
  ]);
  expect(
    queryExplorer({
      context,
      moveLeadingThe: false,
      filters: {
        filter: {
          kind: 'group',
          op: 'all',
          children: [{ kind: 'predicate', fieldId: 'title', operator: 'eq', value: 'The Matrix' }]
        }
      }
    }).matches.map((m) => m.entry.title)
  ).toEqual(['The Matrix']);
  expect(
    queryExplorer({
      context,
      moveLeadingThe: false,
      filters: { term: 'matrix, the' }
    }).matches
  ).toEqual([]);
});

test('derived TV series and cross-media progress/history/annotation fields filter, sort, and group accurately', () => {
  const miniSeries: CatalogEntry = {
    ...fields(70, 'Mini Series'),
    format: 'series',
    metadata: { seriesStatus: 'ended' }
  };
  const miniS1: CatalogEntry = {
    ...fields(71, 'Season 1'),
    format: 'season',
    metadata: { parentId: miniSeries.id, number: 1, airDate: '2020-01-01', episodeCount: 2 }
  };
  const miniSpecials: CatalogEntry = {
    ...fields(72, 'Specials'),
    format: 'season',
    metadata: { parentId: miniSeries.id, number: 0, airDate: '2020-01-01', episodeCount: 1 }
  };
  const miniE1: CatalogEntry = {
    ...fields(73, 'Pilot'),
    format: 'episode',
    metadata: { parentId: miniS1.id, number: 1, airDate: '2020-01-01' }
  };
  const miniE2: CatalogEntry = {
    ...fields(74, 'Finale'),
    format: 'episode',
    metadata: { parentId: miniS1.id, number: 2, airDate: '2020-01-08' }
  };
  const miniSpecialEp: CatalogEntry = {
    ...fields(75, 'Bonus'),
    format: 'episode',
    metadata: { parentId: miniSpecials.id, number: 1, airDate: '2020-01-15' }
  };

  const epicSeries: CatalogEntry = {
    ...fields(76, 'Epic Series'),
    format: 'series',
    metadata: { seriesStatus: 'ongoing' }
  };
  const epicS1: CatalogEntry = {
    ...fields(77, 'Season 1'),
    format: 'season',
    metadata: { parentId: epicSeries.id, number: 1, airDate: '2021-01-01', episodeCount: 2 }
  };
  const epicS2: CatalogEntry = {
    ...fields(78, 'Season 2'),
    format: 'season',
    metadata: { parentId: epicSeries.id, number: 2, airDate: '2022-01-01', episodeCount: 3 }
  };
  const epicS1E1: CatalogEntry = {
    ...fields(79, 'Opening'),
    format: 'episode',
    metadata: { parentId: epicS1.id, number: 1, airDate: '2021-01-01' }
  };
  const epicS1E2: CatalogEntry = {
    ...fields(80, 'Second'),
    format: 'episode',
    metadata: { parentId: epicS1.id, number: 2, airDate: '2021-01-08' }
  };

  const filmA: CatalogEntry = {
    ...fields(81, 'Film A'),
    format: 'movie',
    metadata: { runtime: 120 }
  };
  const filmB: CatalogEntry = {
    ...fields(82, 'Film B'),
    format: 'movie',
    metadata: { runtime: 100 }
  };

  const miniTracked = trackEntry(miniSeries, 1);
  const miniE1Watched = trackEntry(miniE1, 2);
  miniE1Watched.tracking.status = 'completed';
  miniE1Watched.tracking.deleted = true;

  const filmATracked = trackEntry(filmA, 3);
  filmATracked.tracking.status = 'in-progress';
  filmATracked.tracking.progress = { format: 'movie', minutes: 90 };
  filmATracked.tracking.review = 'Compelling thriller';
  filmATracked.tracking.tags = ['thriller', 'neo-noir'];
  filmATracked.tracking.history = [
    { started: '2024-03-01', finished: '2024-03-02' },
    { started: '2026-01-10', finished: '2026-01-12' }
  ];

  const filmBTracked = trackEntry(filmB, 4);
  filmBTracked.tracking.status = 'completed';
  filmBTracked.tracking.progress = { format: 'movie', minutes: 100 };
  filmBTracked.tracking.tags = [];
  filmBTracked.tracking.history = [{ started: '2025-05-01', finished: '2025-05-01' }];

  const context = prepareExplorer({
    catalog: [
      miniSeries,
      miniS1,
      miniSpecials,
      miniE1,
      miniE2,
      miniSpecialEp,
      epicSeries,
      epicS1,
      epicS2,
      epicS1E1,
      epicS1E2,
      filmA,
      filmB
    ],
    items: [miniTracked, filmATracked, filmBTracked],
    records: [miniTracked, miniE1Watched, filmATracked, filmBTracked]
  });

  // Regular seasons exclude specials (number === 0), and untracked series still report season/episode counts.
  expect(
    queryExplorer({
      context,
      filters: { term: '--seasons>=2' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([epicSeries.id]);

  expect(
    queryExplorer({
      context,
      filters: {
        sorts: [{ fieldId: 'seasonCount', direction: 'desc', missing: 'last' }]
      }
    }).matches.map((m) => m.entry.id)
  ).toEqual([epicSeries.id, miniSeries.id, filmA.id, filmB.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--episodes=5' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([epicSeries.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--watched-episodes=1 --remaining-episodes=1' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([miniSeries.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--next-episode=S01E02' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([miniSeries.id]);

  // Unified completion % orders Film B (100%), Film A (75%), Mini Series (50%), and Epic Series (untracked -> missing last).
  expect(
    queryExplorer({
      context,
      filters: {
        sorts: [{ fieldId: 'completion', direction: 'desc', missing: 'last' }]
      }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmB.id, filmA.id, miniSeries.id, epicSeries.id]);

  // History & annotation derived fields: completions, lastFinished, firstStarted, hasReview, tagCount.
  expect(
    queryExplorer({
      context,
      filters: { term: '--completions>=2' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmA.id]);

  expect(
    queryExplorer({
      context,
      filters: {
        term: '--tracked',
        sorts: [{ fieldId: 'lastFinished', direction: 'desc', missing: 'last' }]
      }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmA.id, filmB.id, miniSeries.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--first-started<2025-01-01' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmA.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--has-review' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmA.id]);

  expect(
    queryExplorer({
      context,
      filters: { term: '--tag-count=2' }
    }).matches.map((m) => m.entry.id)
  ).toEqual([filmA.id]);

  // Grouping by a TV-only derived field separates movies as Not applicable.
  const grouped = queryExplorer({
    context,
    filters: { groups: [{ fieldId: 'seasonCount', direction: 'desc' }] }
  });
  expect(grouped.resultGroups.map(({ label, count }) => [label, count])).toEqual([
    ['2', 1],
    ['1', 1],
    ['Not applicable', 2]
  ]);
});

test('table heading grouping helpers derive compatible buckets and manage primary/subgroup rules', () => {
  const byId = new Map(explorerFields.map((field) => [field.id, field]));
  const title = byId.get('title')!;
  const status = byId.get('status')!;
  const rating = byId.get('rating')!;
  const favourite = byId.get('favourite')!;
  const lastFinished = byId.get('lastFinished')!;

  expect(defaultColumnGroupRule(title)).toEqual({
    fieldId: 'title',
    direction: 'asc',
    bucket: 'initial'
  });
  expect(defaultColumnGroupRule(status)).toEqual({ fieldId: 'status', direction: 'asc' });

  expect(compatibleGroupBuckets(title).map((b) => b.value)).toEqual(['exact', 'initial']);
  expect(compatibleGroupBuckets(rating).map((b) => b.value)).toEqual(['exact', 'decade', 'width']);
  expect(compatibleGroupBuckets(lastFinished).map((b) => b.value)).toEqual([
    'exact',
    'year',
    'month',
    'decade'
  ]);
  expect(compatibleGroupBuckets(favourite).map((b) => b.value)).toEqual(['exact']);

  const widthRule = applyGroupBucket(defaultColumnGroupRule(rating), 'width', 5);
  expect(widthRule).toEqual({ fieldId: 'rating', direction: 'asc', width: 5 });
  expect(applyGroupBucket(widthRule, 'width', 0)).toEqual({
    fieldId: 'rating',
    direction: 'asc',
    width: 10
  });
  expect(applyGroupBucket(widthRule, 'decade')).toEqual({
    fieldId: 'rating',
    direction: 'asc',
    bucket: 'decade'
  });
  expect(
    applyGroupBucket({ fieldId: 'title', direction: 'desc', bucket: 'initial' }, 'exact')
  ).toEqual({
    fieldId: 'title',
    direction: 'desc'
  });

  let rules = setColumnGroup(status);
  expect(rules).toEqual([{ fieldId: 'status', direction: 'asc' }]);

  rules = addColumnSubgroup(rules, status);
  expect(rules).toHaveLength(1);

  rules = addColumnSubgroup(rules, rating);
  expect(rules).toEqual([
    { fieldId: 'status', direction: 'asc' },
    { fieldId: 'rating', direction: 'asc' }
  ]);

  rules = updateColumnGroup(rules, { fieldId: 'rating', direction: 'desc', width: 2 });
  expect(rules[1]).toEqual({ fieldId: 'rating', direction: 'desc', width: 2 });

  rules = removeColumnGroup(rules, 'status');
  expect(rules).toEqual([{ fieldId: 'rating', direction: 'desc', width: 2 }]);

  const fullRules = Array.from({ length: MAX_GROUP_RULES }, (_, i) => ({
    fieldId: `field-${i}`,
    direction: 'asc' as const
  }));
  expect(addColumnSubgroup(fullRules, title)).toHaveLength(MAX_GROUP_RULES);
});
