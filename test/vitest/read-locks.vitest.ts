import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig
} from '../../src/lib/explorer';
import {
  customFieldDefinitions,
  customFieldOptions,
  customFieldValues
} from '../../src/lib/server/custom-fields-schema';
import { db } from '../../src/lib/server/db';
import {
  catalog,
  catalogMergeAliases,
  explorerFieldOverrides,
  explorerLayouts,
  explorerPresetPreferences,
  explorerPresets,
  hiddenCatalogEntries,
  mediaExplorers
} from '../../src/lib/server/movie-schema';
import { GET as getCustomFields } from '../../src/routes/api/custom-fields/+server';
import { GET as getExplorers } from '../../src/routes/api/explorers/+server';
import { GET as getExplorerFields } from '../../src/routes/api/explorers/fields/+server';
import { GET as getExplorerLayout } from '../../src/routes/api/explorers/layout/+server';
import { GET as getExplorerPresets } from '../../src/routes/api/explorers/presets/+server';

type TxConfig = { isolationLevel?: string; accessMode?: string } | undefined;

type FakeRowSet = {
  catalog?: Array<{ id: string; parentId: string | null; format: string; blocked: boolean }>;
  customFieldValues?: Array<{
    entryId: string;
    fieldId: string;
    value: unknown;
    version: number;
  }>;
  customFieldDefinitions?: Array<{
    id: string;
    label: string;
    type: string;
    mediaTypes: string[] | null;
    currency: string | null;
    position: number;
    version: number;
  }>;
  customFieldOptions?: Array<{
    fieldId: string;
    id: string;
    label: string;
    position: number;
  }>;
  customFieldCounts?: Array<{ fieldId: string; count: number }>;
  explorerFieldOverrides?: Array<{
    fieldId: string;
    enabled: boolean | null;
    alias?: string | null;
  }>;
  explorerLayouts?: Array<{ userId: string; revision: number }>;
  mediaExplorers?: Array<{
    id: string;
    userId: string;
    name: string;
    position: number;
    working: unknown;
    version: number;
    updatedAt: string;
  }>;
  hiddenCatalogEntries?: Array<{ entryId: string }>;
  catalogMergeAliases?: Array<{ aliasId: string; entryId: string }>;
  explorerPresetPreferences?: Array<{
    userId: string;
    kind: 'filter' | 'display';
    revision: number;
    originalDefaultId: string | null;
    defaultId: string | null;
  }>;
  explorerPresets?: Array<{
    id: string;
    userId: string;
    kind: 'filter' | 'display';
    title: string;
    titleKey: string;
    config: unknown;
  }>;
};

function createFakeDb(state: FakeRowSet) {
  const txConfigs: TxConfig[] = [];
  const executed: unknown[] = [];
  const forLocks: string[] = [];
  const selectedTables: unknown[] = [];
  const insertedTables: unknown[] = [];

  function projectRows(rows: Record<string, unknown>[], fields?: Record<string, unknown>) {
    if (!fields) return rows;
    const keys = Object.keys(fields);
    return rows.map((row) => Object.fromEntries(keys.map((key) => [key, row[key]])));
  }

  function extractPresetKind(condition: unknown): 'filter' | 'display' | null {
    if (!condition || typeof condition !== 'object') return null;
    if ('value' in condition) {
      const val = (condition as { value: unknown }).value;
      if (val === 'filter' || val === 'display') return val;
    }
    if (
      'queryChunks' in condition &&
      Array.isArray((condition as { queryChunks: unknown[] }).queryChunks)
    ) {
      for (const chunk of (condition as { queryChunks: unknown[] }).queryChunks) {
        const found = extractPresetKind(chunk);
        if (found) return found;
      }
    }
    return null;
  }

  function resolveSelect(table: unknown, fields?: Record<string, unknown>, condition?: unknown) {
    selectedTables.push(table);
    let rows: Record<string, unknown>[] = [];
    if (table === catalog) rows = [...(state.catalog ?? [])];
    else if (table === customFieldValues) {
      rows =
        fields && 'count' in fields
          ? [...(state.customFieldCounts ?? [])]
          : [...(state.customFieldValues ?? [])];
    } else if (table === customFieldDefinitions) rows = [...(state.customFieldDefinitions ?? [])];
    else if (table === customFieldOptions) rows = [...(state.customFieldOptions ?? [])];
    else if (table === explorerFieldOverrides) rows = [...(state.explorerFieldOverrides ?? [])];
    else if (table === explorerLayouts) rows = [...(state.explorerLayouts ?? [])];
    else if (table === mediaExplorers) rows = [...(state.mediaExplorers ?? [])];
    else if (table === hiddenCatalogEntries) rows = [...(state.hiddenCatalogEntries ?? [])];
    else if (table === catalogMergeAliases) rows = [...(state.catalogMergeAliases ?? [])];
    else if (table === explorerPresetPreferences) {
      const kind = extractPresetKind(condition);
      rows = (state.explorerPresetPreferences ?? []).filter((row) => !kind || row.kind === kind);
    } else if (table === explorerPresets) {
      const kind = extractPresetKind(condition);
      rows = (state.explorerPresets ?? []).filter((row) => !kind || row.kind === kind);
    }
    return projectRows(rows, fields);
  }

  function makeSelect(fields?: Record<string, unknown>) {
    return {
      from: (table: unknown) => {
        let condition: unknown;
        const rows = () => resolveSelect(table, fields, condition);
        const query = {
          then: (resolve: (value: unknown) => void, reject?: (err: unknown) => void) =>
            Promise.resolve(rows()).then(resolve, reject),
          where: (cond: unknown) => {
            condition = cond;
            return query;
          },
          orderBy: () => query,
          innerJoin: () => query,
          groupBy: () => query,
          limit: () => query,
          for: (mode: string) => {
            forLocks.push(mode);
            return Promise.resolve(rows());
          }
        };
        return query;
      }
    };
  }

  function makeInsert(table: unknown) {
    return {
      values: (values: unknown) => {
        insertedTables.push(table);
        const items = Array.isArray(values) ? values : [values];
        let returningRows = items;
        if (table === explorerLayouts) {
          const created = items.map((row) => ({
            userId: (row as { userId: string }).userId,
            revision: 1
          }));
          state.explorerLayouts = [...(state.explorerLayouts ?? []), ...created];
          returningRows = created;
        } else if (table === mediaExplorers) {
          state.mediaExplorers = [
            ...(state.mediaExplorers ?? []),
            ...(items as NonNullable<FakeRowSet['mediaExplorers']>)
          ];
        } else if (table === explorerPresetPreferences) {
          const created = items.map((row) => ({
            revision: 1,
            ...(row as Record<string, unknown>)
          })) as NonNullable<FakeRowSet['explorerPresetPreferences']>;
          state.explorerPresetPreferences = [
            ...(state.explorerPresetPreferences ?? []),
            ...created
          ];
          returningRows = created;
        } else if (table === explorerPresets) {
          state.explorerPresets = [
            ...(state.explorerPresets ?? []),
            ...(items as NonNullable<FakeRowSet['explorerPresets']>)
          ];
        }
        return {
          then: (resolve: (value: unknown) => void, reject?: (err: unknown) => void) =>
            Promise.resolve(returningRows).then(resolve, reject),
          returning: async () => returningRows
        };
      }
    };
  }

  const tx = {
    select: (fields?: Record<string, unknown>) => makeSelect(fields),
    insert: (table: unknown) => makeInsert(table),
    execute: async (query: unknown) => {
      executed.push(query);
      return [];
    }
  };

  vi.spyOn(db, 'select').mockImplementation(((fields?: Record<string, unknown>) =>
    makeSelect(fields)) as unknown as typeof db.select);
  vi.spyOn(db, 'transaction').mockImplementation((async (
    callback: (txArg: unknown) => Promise<unknown>,
    config?: TxConfig
  ) => {
    txConfigs.push(config);
    return callback(tx);
  }) as unknown as typeof db.transaction);

  return { txConfigs, executed, forLocks, selectedTables, insertedTables };
}

function eventFor(url: string, userId = 'user-1') {
  return {
    url: new URL(url, 'http://localhost'),
    locals: { user: { id: userId } }
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/custom-fields lock-free read path', () => {
  const movieId = '11111111-1111-4111-8111-111111111111';
  const blockedMovieId = '22222222-2222-4222-8222-222222222222';
  const blockedSeriesId = '33333333-3333-4333-8333-333333333333';
  const seasonUnderBlockedId = '44444444-4444-4444-8444-444444444444';
  const episodeUnderBlockedId = '55555555-5555-4555-8555-555555555555';
  const seriesId = '66666666-6666-4666-8666-666666666666';
  const movieOnlyFieldId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const allMediaFieldId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  it('reads library-wide custom fields in a read-only snapshot without advisory or FOR SHARE locks and filters inaccessible/inapplicable values', async () => {
    const spy = createFakeDb({
      catalog: [
        { id: movieId, parentId: null, format: 'movie', blocked: false },
        { id: blockedMovieId, parentId: null, format: 'movie', blocked: true },
        { id: blockedSeriesId, parentId: null, format: 'series', blocked: true },
        { id: seasonUnderBlockedId, parentId: blockedSeriesId, format: 'season', blocked: false },
        {
          id: episodeUnderBlockedId,
          parentId: seasonUnderBlockedId,
          format: 'episode',
          blocked: false
        },
        { id: seriesId, parentId: null, format: 'series', blocked: false }
      ],
      customFieldDefinitions: [
        {
          id: movieOnlyFieldId,
          label: 'Movie Note',
          type: 'short-text',
          mediaTypes: ['movie'],
          currency: null,
          position: 0,
          version: 0
        },
        {
          id: allMediaFieldId,
          label: 'General Note',
          type: 'short-text',
          mediaTypes: null,
          currency: null,
          position: 1,
          version: 0
        }
      ],
      customFieldCounts: [
        { fieldId: movieOnlyFieldId, count: 2 },
        { fieldId: allMediaFieldId, count: 3 }
      ],
      customFieldValues: [
        { entryId: movieId, fieldId: movieOnlyFieldId, value: 'Visible movie', version: 0 },
        { entryId: seriesId, fieldId: movieOnlyFieldId, value: 'Wrong medium', version: 0 },
        { entryId: blockedMovieId, fieldId: allMediaFieldId, value: 'Blocked direct', version: 0 },
        {
          entryId: episodeUnderBlockedId,
          fieldId: allMediaFieldId,
          value: 'Blocked ancestor',
          version: 0
        },
        { entryId: seriesId, fieldId: allMediaFieldId, value: 'Visible series', version: 1 }
      ]
    });

    const response = await getCustomFields(
      eventFor('/api/custom-fields') as unknown as Parameters<typeof getCustomFields>[0]
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.values).toEqual([
      { entryId: movieId, fieldId: movieOnlyFieldId, value: 'Visible movie', version: 0 },
      { entryId: seriesId, fieldId: allMediaFieldId, value: 'Visible series', version: 1 }
    ]);
    expect(spy.txConfigs).toEqual([{ isolationLevel: 'repeatable read', accessMode: 'read only' }]);
    expect(spy.executed).toEqual([]);
    expect(spy.forLocks).toEqual([]);
    expect(spy.selectedTables.filter((table) => table === catalog)).toHaveLength(1);
  });

  it('returns 404 for missing, blocked, or blocked-ancestor entryId without locking', async () => {
    const cases = [
      {
        name: 'missing',
        target: '99999999-9999-4999-8999-999999999999',
        catalogRows: [{ id: movieId, parentId: null, format: 'movie', blocked: false }]
      },
      {
        name: 'directly blocked',
        target: blockedMovieId,
        catalogRows: [{ id: blockedMovieId, parentId: null, format: 'movie', blocked: true }]
      },
      {
        name: 'blocked ancestor',
        target: episodeUnderBlockedId,
        catalogRows: [
          { id: blockedSeriesId, parentId: null, format: 'series', blocked: true },
          { id: seasonUnderBlockedId, parentId: blockedSeriesId, format: 'season', blocked: false },
          {
            id: episodeUnderBlockedId,
            parentId: seasonUnderBlockedId,
            format: 'episode',
            blocked: false
          }
        ]
      }
    ];

    for (const testCase of cases) {
      vi.restoreAllMocks();
      const spy = createFakeDb({
        catalog: testCase.catalogRows,
        customFieldValues: []
      });
      const response = await getCustomFields(
        eventFor(`/api/custom-fields?entryId=${testCase.target}`) as unknown as Parameters<
          typeof getCustomFields
        >[0]
      );
      expect(response.status, testCase.name).toBe(404);
      expect(spy.executed, testCase.name).toEqual([]);
      expect(spy.forLocks, testCase.name).toEqual([]);
      expect(spy.txConfigs, testCase.name).toEqual([
        { isolationLevel: 'repeatable read', accessMode: 'read only' }
      ]);
    }
  });
});

describe('Explorer GET endpoints lock-free fast paths and initialization fallbacks', () => {
  const explorerRow = {
    id: '11111111-1111-4111-8111-111111111111',
    userId: 'user-1',
    name: 'Library',
    position: 1024,
    working: defaultExplorerConfig(),
    version: 1,
    updatedAt: '2026-12-21T00:00:00.000Z'
  };

  it('GET /api/explorers/fields reads overrides and aliases directly without transaction or advisory lock', async () => {
    const spy = createFakeDb({
      explorerFieldOverrides: [
        { fieldId: 'rating', enabled: false, alias: 'Score' },
        { fieldId: 'status', enabled: null, alias: 'State' }
      ]
    });

    const response = await getExplorerFields(
      eventFor('/api/explorers/fields') as unknown as Parameters<typeof getExplorerFields>[0]
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      overrides: { rating: false },
      aliases: { rating: 'Score', status: 'State' }
    });
    expect(spy.txConfigs).toEqual([]);
    expect(spy.executed).toEqual([]);
  });

  it('GET /api/explorers uses lock-free read-only snapshot when initialized and locked ensureExplorers when uninitialized', async () => {
    const fastSpy = createFakeDb({
      explorerLayouts: [{ userId: 'user-1', revision: 3 }],
      mediaExplorers: [explorerRow]
    });

    const fastRes = await getExplorers(
      eventFor('/api/explorers') as unknown as Parameters<typeof getExplorers>[0]
    );
    expect(fastRes.status).toBe(200);
    expect(await fastRes.json()).toHaveLength(1);
    expect(fastSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    ]);
    expect(fastSpy.executed).toEqual([]);
    expect(fastSpy.insertedTables).toEqual([]);

    vi.restoreAllMocks();
    const initSpy = createFakeDb({
      explorerLayouts: [],
      mediaExplorers: [],
      explorerPresetPreferences: [],
      explorerPresets: []
    });

    const initRes = await getExplorers(
      eventFor('/api/explorers') as unknown as Parameters<typeof getExplorers>[0]
    );
    expect(initRes.status).toBe(200);
    const created = await initRes.json();
    expect(created).toHaveLength(1);
    expect(created[0].name).toBe('Library');
    expect(initSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
      undefined
    ]);
    expect(initSpy.executed).toHaveLength(1);
    expect(initSpy.insertedTables).toContain(explorerLayouts);
    expect(initSpy.insertedTables).toContain(mediaExplorers);
  });

  it('GET /api/explorers/layout uses lock-free read-only snapshot when initialized and falls back to locked initialization for new users', async () => {
    const fastSpy = createFakeDb({
      explorerLayouts: [{ userId: 'user-1', revision: 4 }],
      mediaExplorers: [explorerRow],
      hiddenCatalogEntries: [{ entryId: '22222222-2222-4222-8222-222222222222' }],
      catalogMergeAliases: [
        {
          aliasId: '33333333-3333-4333-8333-333333333333',
          entryId: '44444444-4444-4444-8444-444444444444'
        }
      ]
    });

    const fastRes = await getExplorerLayout(
      eventFor('/api/explorers/layout') as unknown as Parameters<typeof getExplorerLayout>[0]
    );
    expect(fastRes.status).toBe(200);
    const fastBody = await fastRes.json();
    expect(fastBody.revision).toBe(4);
    expect(fastBody.explorers).toHaveLength(1);
    expect(fastBody.scope).toEqual({
      hiddenIds: ['22222222-2222-4222-8222-222222222222'],
      aliases: {
        '33333333-3333-4333-8333-333333333333': '44444444-4444-4444-8444-444444444444'
      }
    });
    expect(fastSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    ]);
    expect(fastSpy.executed).toEqual([]);

    vi.restoreAllMocks();
    const initSpy = createFakeDb({
      explorerLayouts: [],
      mediaExplorers: [],
      hiddenCatalogEntries: [],
      catalogMergeAliases: [],
      explorerPresetPreferences: [],
      explorerPresets: []
    });

    const initRes = await getExplorerLayout(
      eventFor('/api/explorers/layout') as unknown as Parameters<typeof getExplorerLayout>[0]
    );
    expect(initRes.status).toBe(200);
    const initBody = await initRes.json();
    expect(initBody.revision).toBe(1);
    expect(initBody.explorers).toHaveLength(1);
    expect(initSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
      undefined
    ]);
    expect(initSpy.executed).toHaveLength(1);
  });

  it('GET /api/explorers/presets uses lock-free read-only snapshot when initialized and falls back to locked initialization for new users', async () => {
    const presetId = '55555555-5555-4555-8555-555555555555';
    const fastSpy = createFakeDb({
      explorerPresetPreferences: [
        {
          userId: 'user-1',
          kind: 'filter',
          revision: 2,
          originalDefaultId: presetId,
          defaultId: presetId
        }
      ],
      explorerPresets: [
        {
          id: presetId,
          userId: 'user-1',
          kind: 'filter',
          title: 'Tracked',
          titleKey: 'tracked',
          config: defaultExplorerQueryConfig(true)
        }
      ]
    });

    const fastRes = await getExplorerPresets(
      eventFor('/api/explorers/presets?kind=filter') as unknown as Parameters<
        typeof getExplorerPresets
      >[0]
    );
    expect(fastRes.status).toBe(200);
    const fastBody = await fastRes.json();
    expect(fastBody.revision).toBe(2);
    expect(fastBody.defaultId).toBe(presetId);
    expect(fastSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    ]);
    expect(fastSpy.executed).toEqual([]);
    expect(fastSpy.insertedTables).toEqual([]);

    vi.restoreAllMocks();
    const initSpy = createFakeDb({
      explorerPresetPreferences: [],
      explorerPresets: []
    });

    const initRes = await getExplorerPresets(
      eventFor('/api/explorers/presets?kind=display') as unknown as Parameters<
        typeof getExplorerPresets
      >[0]
    );
    expect(initRes.status).toBe(200);
    const initBody = await initRes.json();
    expect(initBody.kind).toBe('display');
    expect(initBody.presets.map((p: { title: string }) => p.title)).toEqual(['Cards', 'Table']);
    expect(initBody.presets[0].config).toEqual(defaultExplorerDisplayConfig('cards'));
    expect(initSpy.txConfigs).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
      undefined
    ]);
    expect(initSpy.executed).toHaveLength(1);
    expect(initSpy.insertedTables).toContain(explorerPresetPreferences);
    expect(initSpy.insertedTables).toContain(explorerPresets);
  });
});
