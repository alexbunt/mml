import { afterEach, describe, expect, it, vi } from 'vitest';
import { partId, type CatalogEntry } from '../../src/lib/catalog';
import type { CustomFieldDefinition } from '../../src/lib/custom-fields';
import {
  hydrateCatalogEntries,
  indexCatalogClaims,
  persistCatalogEntries,
  reconcileTmdbEpisode,
  reconcileTmdbSeason,
  type CatalogBaseRow
} from '../../src/lib/server/catalog';
import { removeChoiceValues } from '../../src/lib/server/custom-fields';
import {
  customFieldDefinitions,
  customFieldMutationParts,
  customFieldMutations,
  customFieldOptions,
  customFieldValues
} from '../../src/lib/server/custom-fields-schema';
import { db, type DbExecutor, type DbTransaction } from '../../src/lib/server/db';
import { enqueueFetchJobs, PRIORITY_IMPORT } from '../../src/lib/server/fetch-queue';
import {
  catalog,
  catalogReferences,
  editions,
  tracking,
  trackingMutations
} from '../../src/lib/server/movie-schema';
import { metadataRelationships } from '../../src/lib/server/metadata-schema';
import { POST as postCustomFields } from '../../src/routes/api/custom-fields/+server';
import { POST as postTracking } from '../../src/routes/api/tracking/+server';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('hydrateCatalogEntries', () => {
  it('short-circuits with zero queries when given no rows', async () => {
    const select = vi.fn();
    const tx = { select } as unknown as DbExecutor;

    expect(await hydrateCatalogEntries(tx, [])).toEqual([]);
    expect(select).not.toHaveBeenCalled();
  });

  it('hydrates multiple entries with three flat queries, merging shared classifications, stripping null edition fields and preserving order', async () => {
    const entryA = '11111111-1111-4111-8111-111111111111';
    const entryB = '22222222-2222-4222-8222-222222222222';
    const entryC = '33333333-3333-4333-8333-333333333333';
    const rows: CatalogBaseRow[] = [
      {
        id: entryA,
        format: 'movie',
        title: 'A',
        year: 2020,
        poster: null,
        overview: '',
        classifications: ['Adventure', 'Custom'],
        classificationsOverridden: false,
        metadata: { runtime: 100 }
      },
      {
        id: entryB,
        format: 'movie',
        title: 'B',
        year: 2021,
        poster: null,
        overview: '',
        classifications: ['Override Only'],
        classificationsOverridden: true,
        metadata: { runtime: null }
      },
      {
        id: entryC,
        format: 'series',
        title: 'C',
        year: 2022,
        poster: null,
        overview: '',
        classifications: [],
        classificationsOverridden: false,
        metadata: {}
      }
    ];

    let whereCalls = 0;
    const select = vi.fn(() => ({
      from: (table: unknown) => {
        const refData = [
          { catalogId: entryA, provider: 'imdb', mediaType: 'movie', externalId: 'tt001' },
          { catalogId: entryA, provider: 'tmdb', mediaType: 'movie', externalId: '42' }
        ];
        const editionData = [
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            entryId: entryA,
            title: 'Standard',
            runtime: null,
            pages: null,
            identifiers: null
          },
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            entryId: entryA,
            title: 'Extended',
            runtime: 130,
            pages: null,
            identifiers: ['ean:1']
          }
        ];
        const classificationData = [
          { entryId: entryA, name: 'Science Fiction' },
          { entryId: entryA, name: 'adventure' },
          { entryId: entryB, name: 'Ignored Because Overridden' },
          { entryId: entryC, name: 'Drama' }
        ];
        if (table === metadataRelationships) {
          const chain = {
            innerJoin: () => chain,
            where: () => {
              whereCalls += 1;
              return { orderBy: async () => classificationData };
            }
          };
          return chain;
        }
        const data = table === catalogReferences ? refData : table === editions ? editionData : [];
        return {
          where: () => {
            whereCalls += 1;
            return { orderBy: async () => data };
          },
          orderBy: async () => data
        };
      }
    }));
    const tx = { select } as unknown as DbExecutor;

    const subset = await hydrateCatalogEntries(tx, rows);
    expect(select).toHaveBeenCalledTimes(3);
    expect(whereCalls).toBe(3);
    expect(subset[0].classifications).toEqual(['Science Fiction', 'adventure', 'Custom']);
    expect('classificationsOverridden' in subset[0]).toBe(false);
    expect(subset[0].references).toEqual([
      { provider: 'imdb', mediaType: 'movie', externalId: 'tt001' },
      { provider: 'tmdb', mediaType: 'movie', externalId: '42' }
    ]);
    expect(subset[0].editions).toEqual([
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Standard' },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        title: 'Extended',
        runtime: 130,
        identifiers: ['ean:1']
      }
    ]);
    expect(subset[1].classifications).toEqual(['Override Only']);
    expect(subset[1].references).toEqual([]);
    expect(subset[1].editions).toEqual([]);
    expect(subset[2].classifications).toEqual(['Drama']);
    expect(subset[2].references).toEqual([]);
    expect(subset[2].editions).toEqual([]);

    select.mockClear();
    whereCalls = 0;
    const full = await hydrateCatalogEntries(tx, rows, { fullTable: true });
    expect(select).toHaveBeenCalledTimes(3);
    expect(whereCalls).toBe(1);
    expect(full).toEqual(subset);
  });
});

describe('indexCatalogClaims and reconcileTmdb*', () => {
  it('matches linear array reconciliation identically for create, update, and conflict cases', async () => {
    const seriesId = '11111111-1111-4111-8111-111111111111';
    const season1Id = await partId(seriesId, 'season', 1);
    const season2Id = await partId(seriesId, 'season', 2);
    const otherSeasonId = '99999999-9999-4999-8999-999999999999';
    const ep1Id = await partId(season1Id, 'episode', 1);
    const ep2Id = await partId(season1Id, 'episode', 2);

    const claims: CatalogEntry[] = [
      {
        id: season1Id,
        format: 'season',
        title: 'Season 1',
        year: 2020,
        poster: null,
        overview: '',
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: 's1' }],
        editions: [],
        metadata: { parentId: seriesId, number: 1, episodeCount: 10, loadedEpisodeNumbers: [1] }
      },
      {
        id: otherSeasonId,
        format: 'season',
        title: 'Other',
        year: 2020,
        poster: null,
        overview: '',
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: 'stolen' }],
        editions: [],
        metadata: { parentId: seriesId, number: 99 }
      },
      {
        id: ep1Id,
        format: 'episode',
        title: 'Pilot',
        year: 2020,
        poster: null,
        overview: '',
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: 'e1' }],
        editions: [],
        metadata: { parentId: season1Id, number: 1, runtime: 42, airDate: '2020-01-01' }
      }
    ];
    const indexed = indexCatalogClaims(claims);

    const seasonCases = [
      {
        id: season1Id,
        detail: {
          number: 1,
          title: 'Season 1 Updated',
          year: 2020,
          poster: null,
          overview: 'Updated',
          airDate: '2020-01-01',
          episodeCount: 10,
          references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: 's1' }]
        }
      },
      {
        id: season2Id,
        detail: {
          number: 2,
          title: 'Season 2',
          year: 2021,
          poster: null,
          overview: '',
          airDate: '2021-01-01',
          episodeCount: 8,
          references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: 's2' }]
        }
      },
      {
        id: season2Id,
        detail: {
          number: 2,
          title: 'Conflicting',
          year: 2021,
          poster: null,
          overview: '',
          airDate: null,
          episodeCount: 8,
          references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: 'stolen' }]
        }
      }
    ];

    for (const c of seasonCases) {
      expect(reconcileTmdbSeason(seriesId, c.id, c.detail, indexed)).toEqual(
        reconcileTmdbSeason(seriesId, c.id, c.detail, claims)
      );
    }

    const epCases = [
      {
        id: ep1Id,
        detail: {
          number: 1,
          title: 'Pilot Revised',
          year: 2020,
          poster: null,
          overview: '',
          runtime: 45,
          airDate: '2020-01-01',
          references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: 'e1' }]
        }
      },
      {
        id: ep2Id,
        detail: {
          number: 2,
          title: 'Episode 2',
          year: 2020,
          poster: null,
          overview: '',
          runtime: 44,
          airDate: '2020-01-08',
          references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: 'e2' }]
        }
      },
      {
        id: ep2Id,
        detail: {
          number: 2,
          title: 'Conflict',
          year: 2020,
          poster: null,
          overview: '',
          runtime: 44,
          airDate: '2020-01-08',
          references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: 'e1' }]
        }
      }
    ];

    for (const c of epCases) {
      expect(reconcileTmdbEpisode(season1Id, c.id, c.detail, indexed)).toEqual(
        reconcileTmdbEpisode(season1Id, c.id, c.detail, claims)
      );
    }
  });
});

describe('enqueueFetchJobs', () => {
  it('short-circuits on empty input and batches multiple jobs into a single insert with in-batch dedupe', async () => {
    const insertedBatches: Array<Array<Record<string, unknown>>> = [];
    const dbMock = {
      insert: vi.fn(() => ({
        values: (rows: Array<Record<string, unknown>>) => {
          insertedBatches.push(rows);
          return {
            onConflictDoUpdate: () => ({
              returning: async () =>
                rows.map((row, idx) => ({
                  id: `job-${insertedBatches.length}-${idx}`,
                  dedupeKey: row.dedupeKey as string,
                  status: 'queued'
                }))
            })
          };
        }
      }))
    } as unknown as DbExecutor;

    expect(await enqueueFetchJobs(dbMock, [])).toEqual([]);
    expect(dbMock.insert).not.toHaveBeenCalled();

    const tLate = new Date('2026-06-01T12:00:00.000Z');
    const tEarly = new Date('2026-06-01T10:00:00.000Z');
    const results = await enqueueFetchJobs(dbMock, [
      {
        dedupeKey: 'k1',
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        payload: { a: 1 },
        priority: 10,
        nextAttemptAt: tLate
      },
      {
        dedupeKey: 'k2',
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        payload: { b: 2 },
        priority: PRIORITY_IMPORT,
        nextAttemptAt: tLate
      },
      {
        dedupeKey: 'k1',
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        payload: { a: 2 },
        priority: 80,
        nextAttemptAt: tEarly
      }
    ]);

    expect(dbMock.insert).toHaveBeenCalledTimes(1);
    expect(insertedBatches[0]).toHaveLength(2);
    expect(insertedBatches[0][0]).toMatchObject({
      dedupeKey: 'k1',
      payload: { a: 2 },
      priority: 80,
      nextAttemptAt: tEarly
    });
    expect(results).toHaveLength(3);
    expect(results[0]).toEqual(results[2]);
    expect(results[0].id).not.toBe(results[1].id);
  });

  it('partitions mixed supersedeRunning flags cleanly and preserves result order', async () => {
    const dbMock = {
      insert: vi.fn(() => ({
        values: (rows: Array<Record<string, unknown>>) => ({
          onConflictDoUpdate: () => ({
            returning: async () =>
              rows.map((row) => ({
                id: `id:${row.dedupeKey as string}`,
                dedupeKey: row.dedupeKey as string,
                status: 'queued'
              }))
          })
        })
      }))
    } as unknown as DbExecutor;

    const results = await enqueueFetchJobs(dbMock, [
      {
        dedupeKey: 'a',
        provider: 'tmdb',
        endpoint: 'tv',
        kind: 'tmdb.tv',
        payload: {},
        supersedeRunning: false
      },
      {
        dedupeKey: 'b',
        provider: 'tmdb',
        endpoint: 'tv',
        kind: 'tmdb.tv',
        payload: {},
        supersedeRunning: true
      }
    ]);

    expect(dbMock.insert).toHaveBeenCalledTimes(2);
    expect(results).toEqual([
      { id: 'id:a', status: 'queued' },
      { id: 'id:b', status: 'queued' }
    ]);
  });
});

describe('persistCatalogEntries', () => {
  it('batches N catalog updates into a single execute(unnest) and 1 reference insert', async () => {
    const update = vi.fn();
    const execute = vi.fn(async () => []);
    const insertCalls: Array<{ table: unknown; rows: unknown }> = [];
    const tx = {
      update,
      execute,
      insert: vi.fn((table: unknown) => ({
        values: async (rows: unknown) => {
          insertCalls.push({ table, rows });
        }
      }))
    } as unknown as DbExecutor;

    const makeMovie = (id: string, title: string): CatalogEntry => ({
      id,
      format: 'movie',
      title,
      year: 2024,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      editions: [],
      metadata: { runtime: 100 }
    });

    await persistCatalogEntries(tx, [
      {
        kind: 'update',
        entry: makeMovie('11111111-1111-4111-8111-111111111111', 'One'),
        addedReferences: [{ provider: 'tmdb', mediaType: 'movie', externalId: '1' }]
      },
      {
        kind: 'update',
        entry: makeMovie('22222222-2222-4222-8222-222222222222', 'Two'),
        addedReferences: [{ provider: 'tmdb', mediaType: 'movie', externalId: '2' }]
      },
      {
        kind: 'update',
        entry: makeMovie('33333333-3333-4333-8333-333333333333', 'Three')
      }
    ]);

    expect(update).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(insertCalls).toHaveLength(1);
    expect(insertCalls[0].table).toBe(catalogReferences);
    expect(insertCalls[0].rows).toHaveLength(2);
  });
});

describe('POST /api/tracking batch writes', () => {
  it('batches queue reordering into a single execute(unnest) instead of per-row updates', async () => {
    const ids = [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444'
    ];
    const trackingUpdates = vi.fn();
    let executeCount = 0;

    const tx = {
      execute: vi.fn(async () => {
        executeCount += 1;
        return [];
      }),
      update: trackingUpdates,
      insert: vi.fn(() => ({ values: async () => [] })),
      select: vi.fn((fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === catalog) {
            return {
              where: () => {
                const rows = ids.map((id) => ({
                  id,
                  parentId: null,
                  format: 'movie' as const,
                  blocked: false
                }));
                const promise = Promise.resolve(rows);
                return Object.assign(promise, {
                  orderBy: () => ({ for: async () => rows })
                });
              }
            };
          }
          if (table === trackingMutations) {
            return { where: async () => [] };
          }
          if (table === tracking) {
            const isQueueRead = fields !== undefined && 'entryId' in fields && !('entry' in fields);
            return {
              innerJoin: () => ({
                where: async () =>
                  isQueueRead
                    ? ids.map((entryId, i) => ({ entryId, queueOrder: (i + 1) * 1024 }))
                    : ids.map((id, i) => ({
                        entry: {
                          id,
                          format: 'movie',
                          title: `Movie ${i}`,
                          year: 2024,
                          poster: null,
                          overview: '',
                          classifications: [],
                          metadata: { runtime: 100 }
                        },
                        tracking: {
                          entryId: id,
                          version: 2,
                          deleted: false,
                          hidden: false,
                          status: 'queued',
                          priority: 'normal',
                          rating: null,
                          favourite: false,
                          review: '',
                          tags: [],
                          progress: { format: 'movie', minutes: 0 },
                          queueOrder: (i + 1) * 1024,
                          history: [],
                          updatedAt: '2026-01-01T00:00:00.000Z'
                        }
                      }))
              })
            };
          }
          if (table === metadataRelationships) {
            const chain = {
              innerJoin: () => chain,
              where: () => ({ orderBy: async () => [] })
            };
            return chain;
          }
          if (table === catalogReferences || table === editions) {
            return { where: () => ({ orderBy: async () => [] }) };
          }
          return { where: async () => [] };
        }
      }))
    };

    vi.spyOn(db, 'transaction').mockImplementation((async (fn: (t: DbTransaction) => unknown) =>
      fn(tx as unknown as DbTransaction)) as unknown as typeof db.transaction);

    const request = new Request('http://localhost/api/tracking', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
      },
      body: JSON.stringify({
        kind: 'queue',
        observed: ids.map((entryId, i) => ({ entryId, queueOrder: (i + 1) * 1024 })),
        order: [...ids].reverse()
      })
    });

    const response = await postTracking({
      request,
      locals: { user: { id: 'user-1' } }
    } as unknown as Parameters<typeof postTracking>[0]);

    expect(response.status).toBe(200);
    expect(trackingUpdates).not.toHaveBeenCalled();
    // Removal lock, catalog claims lock, tracking owner lock, then one bulk UPDATE.
    expect(executeCount).toBe(4);
  });

  it('batches season mark-watched upserts into a single insert(onConflictDoUpdate) and preserves appendQueueOrder', async () => {
    const seriesId = '11111111-1111-4111-8111-111111111111';
    const seasonId = '22222222-2222-4222-8222-222222222222';
    const epIds = [
      '33333333-3333-4333-8333-333333333333',
      '44444444-4444-4444-8444-444444444444',
      '55555555-5555-4555-8555-555555555555'
    ];
    const trackingUpdates = vi.fn();
    let upsertedRows: Array<Record<string, unknown>> | null = null;
    let trackingInsertCalls = 0;

    const tx = {
      execute: vi.fn(async () => []),
      update: trackingUpdates,
      insert: vi.fn((table: unknown) => ({
        values: (rows: Array<Record<string, unknown>>) => {
          if (table === tracking) {
            trackingInsertCalls += 1;
            upsertedRows = rows;
            return { onConflictDoUpdate: async () => [] };
          }
          return Promise.resolve([]);
        }
      })),
      select: vi.fn((fields?: Record<string, unknown>) => ({
        from: (table: unknown) => {
          if (table === catalog) {
            return {
              where: () => {
                if (fields && 'blocked' in fields && 'entry' in fields) {
                  return {
                    for: async () =>
                      epIds.map((id, i) => ({
                        blocked: false,
                        entry: {
                          id,
                          format: 'episode',
                          title: `Ep ${i + 1}`,
                          year: 2024,
                          poster: null,
                          overview: '',
                          classifications: [],
                          metadata: {
                            parentId: seasonId,
                            number: i + 1,
                            runtime: 45,
                            airDate: '2024-01-01'
                          }
                        }
                      }))
                  };
                }
                if (fields && 'references' in fields) {
                  const first =
                    selectCatalogCall++ === 0
                      ? {
                          id: seasonId,
                          format: 'season',
                          title: 'Season 1',
                          year: 2024,
                          poster: null,
                          overview: '',
                          classifications: [],
                          references: [],
                          editions: [],
                          metadata: { parentId: seriesId, number: 1, episodeCount: 3 }
                        }
                      : {
                          id: seriesId,
                          format: 'series',
                          title: 'Series',
                          year: 2024,
                          poster: null,
                          overview: '',
                          classifications: [],
                          references: [],
                          editions: [],
                          metadata: {}
                        };
                  return Promise.resolve([first]);
                }
                const ancestors = [
                  { id: seriesId, parentId: null, format: 'series', blocked: false },
                  { id: seasonId, parentId: seriesId, format: 'season', blocked: false },
                  ...epIds.map((id) => ({
                    id,
                    parentId: seasonId,
                    format: 'episode',
                    blocked: false
                  }))
                ];
                return Object.assign(Promise.resolve(ancestors), {
                  orderBy: () => ({ for: async () => ancestors })
                });
              }
            };
          }
          if (table === trackingMutations) {
            return { where: async () => [] };
          }
          if (table === tracking) {
            const isQueueOrderLookup =
              fields !== undefined && 'queueOrder' in fields && !('entry' in fields);
            return {
              innerJoin: () => ({
                where: async () =>
                  isQueueOrderLookup
                    ? [{ entryId: '99999999-9999-4999-8999-999999999999', queueOrder: 2048 }]
                    : [
                        {
                          entry: {
                            id: seriesId,
                            format: 'series',
                            title: 'Series',
                            year: 2024,
                            poster: null,
                            overview: '',
                            classifications: [],
                            metadata: {}
                          },
                          tracking: {
                            entryId: seriesId,
                            version: 1,
                            deleted: true,
                            status: 'queued',
                            priority: 'normal',
                            rating: null,
                            favourite: false,
                            review: '',
                            tags: [],
                            progress: { format: 'series', percentage: 0 },
                            queueOrder: 512,
                            history: [],
                            updatedAt: '2026-01-01T00:00:00.000Z'
                          }
                        }
                      ]
              })
            };
          }
          if (table === metadataRelationships) {
            const chain = {
              innerJoin: () => chain,
              where: () => ({ orderBy: async () => [] })
            };
            return chain;
          }
          if (table === catalogReferences || table === editions) {
            return { where: () => ({ orderBy: async () => [] }) };
          }
          return { where: async () => [] };
        }
      }))
    };
    let selectCatalogCall = 0;

    vi.spyOn(db, 'transaction').mockImplementation((async (fn: (t: DbTransaction) => unknown) =>
      fn(tx as unknown as DbTransaction)) as unknown as typeof db.transaction);

    const now = '2026-01-02T00:00:00.000Z';
    const request = new Request('http://localhost/api/tracking', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
      },
      body: JSON.stringify({
        kind: 'season',
        seasonId,
        seriesTracking: {
          entryId: seriesId,
          version: 1,
          deleted: false,
          hidden: false,
          status: 'queued',
          priority: 'normal',
          rating: null,
          favourite: false,
          review: '',
          tags: [],
          progress: { format: 'series', percentage: 0 },
          queueOrder: 512,
          history: [],
          updatedAt: now
        },
        items: epIds.map((entryId) => ({
          entryId,
          version: 0,
          deleted: true,
          hidden: false,
          status: 'completed',
          priority: 'normal',
          rating: null,
          favourite: false,
          review: '',
          tags: [],
          progress: { format: 'episode', minutes: 45 },
          queueOrder: 0,
          history: [{ started: null, finished: '2026-01-02' }],
          updatedAt: now
        }))
      })
    });

    const response = await postTracking({
      request,
      locals: { user: { id: 'user-1' } }
    } as unknown as Parameters<typeof postTracking>[0]);

    expect(response.status).toBe(200);
    expect(trackingUpdates).not.toHaveBeenCalled();
    expect(trackingInsertCalls).toBe(1);
    expect(upsertedRows).toHaveLength(4);
    expect(upsertedRows![3]).toMatchObject({
      entryId: seriesId,
      version: 2,
      queueOrder: 3072
    });
  });
});

describe('custom fields bulk writes', () => {
  it('batches removeChoiceValues into a single execute(unnest) and skips execute when nothing changes', async () => {
    const fieldId = '11111111-1111-4111-8111-111111111111';
    const optKeep = '22222222-2222-4222-8222-222222222222';
    const optDrop = '33333333-3333-4333-8333-333333333333';
    const previous: CustomFieldDefinition = {
      id: fieldId,
      label: 'Tags',
      type: 'multiple-choice',
      mediaTypes: null,
      version: 0,
      options: [
        { id: optKeep, label: 'Keep' },
        { id: optDrop, label: 'Drop' }
      ]
    };
    const next: CustomFieldDefinition = {
      ...previous,
      version: 1,
      options: [{ id: optKeep, label: 'Keep' }]
    };

    const update = vi.fn();
    const execute = vi.fn(async () => []);
    let stored = [
      {
        entryId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        fieldId,
        value: [optKeep, optDrop],
        version: 1
      },
      { entryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', fieldId, value: [optDrop], version: 2 },
      { entryId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', fieldId, value: [optKeep], version: 3 }
    ];
    const tx = {
      update,
      execute,
      select: vi.fn(() => ({
        from: () => ({
          where: async () => stored
        })
      }))
    } as unknown as DbTransaction;

    await removeChoiceValues(tx, 'user-1', previous, next);
    expect(update).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);

    execute.mockClear();
    stored = [
      { entryId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', fieldId, value: [optKeep], version: 3 }
    ];
    await removeChoiceValues(tx, 'user-1', previous, next);
    expect(execute).not.toHaveBeenCalled();
  });

  it('batches reorder-definitions, delete-definition compaction, and option-removal receipt deletes', async () => {
    const defA = '11111111-1111-4111-8111-111111111111';
    const defB = '22222222-2222-4222-8222-222222222222';
    const defC = '33333333-3333-4333-8333-333333333333';
    const optKeep = '44444444-4444-4444-8444-444444444444';
    const optDrop = '55555555-5555-4555-8555-555555555555';

    const makeMockTx = (
      opts: {
        receiptParts?: Array<{ mutationId: string; position: number; response: unknown }>;
      } = {}
    ) => {
      const counts = { execute: 0, updateDef: 0, deleteParts: 0 };
      const tx = {
        execute: vi.fn(async () => {
          counts.execute += 1;
          return [];
        }),
        insert: vi.fn(() => ({ values: async () => [] })),
        update: vi.fn((table: unknown) => {
          if (table === customFieldDefinitions) counts.updateDef += 1;
          return { set: () => ({ where: async () => [] }) };
        }),
        delete: vi.fn((table: unknown) => {
          if (table === customFieldMutationParts) counts.deleteParts += 1;
          return { where: async () => [] };
        }),
        select: vi.fn(() => ({
          from: (table: unknown) => {
            if (table === customFieldMutations) return { where: async () => [] };
            if (table === customFieldDefinitions) {
              return {
                where: () => ({
                  orderBy: async () => [
                    {
                      id: defA,
                      label: 'Choice',
                      type: 'single-choice',
                      mediaTypes: null,
                      currency: null,
                      position: 0,
                      version: 0
                    },
                    {
                      id: defB,
                      label: 'Text',
                      type: 'short-text',
                      mediaTypes: null,
                      currency: null,
                      position: 1,
                      version: 0
                    },
                    {
                      id: defC,
                      label: 'Num',
                      type: 'number',
                      mediaTypes: null,
                      currency: null,
                      position: 2,
                      version: 0
                    }
                  ]
                })
              };
            }
            if (table === customFieldOptions) {
              return {
                where: () => ({
                  orderBy: async () => [
                    { fieldId: defA, id: optKeep, label: 'Keep', position: 0 },
                    { fieldId: defA, id: optDrop, label: 'Drop', position: 1 }
                  ]
                })
              };
            }
            if (table === customFieldValues) {
              const where = () => {
                const rows: unknown[] = [];
                return Object.assign(Promise.resolve(rows), {
                  groupBy: async () => []
                });
              };
              return { where, innerJoin: () => ({ where }) };
            }
            if (table === customFieldMutationParts) {
              return { where: async () => opts.receiptParts ?? [] };
            }
            return { where: async () => [] };
          }
        }))
      };
      return { tx, counts };
    };

    // 1. reorder-definitions: 1 lock + 1 bulk UPDATE (0 per-row updates)
    {
      const { tx, counts } = makeMockTx();
      vi.spyOn(db, 'transaction').mockImplementation((async (fn: (t: DbTransaction) => unknown) =>
        fn(tx as unknown as DbTransaction)) as unknown as typeof db.transaction);
      const res = await postCustomFields({
        request: new Request('http://localhost/api/custom-fields', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            kind: 'reorder-definitions',
            fields: [
              { id: defC, version: 0 },
              { id: defA, version: 0 },
              { id: defB, version: 0 }
            ]
          })
        }),
        locals: { user: { id: 'user-1' } }
      } as unknown as Parameters<typeof postCustomFields>[0]);
      expect(res.status).toBe(200);
      expect(counts.updateDef).toBe(0);
      expect(counts.execute).toBe(2);
    }

    // 2. delete-definition: 1 lock + 1 bulk compaction UPDATE (0 per-row updates)
    {
      const { tx, counts } = makeMockTx();
      vi.spyOn(db, 'transaction').mockImplementation((async (fn: (t: DbTransaction) => unknown) =>
        fn(tx as unknown as DbTransaction)) as unknown as typeof db.transaction);
      const res = await postCustomFields({
        request: new Request('http://localhost/api/custom-fields', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operationId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            kind: 'delete-definition',
            fieldId: defA,
            expectedVersion: 0,
            expectedAffectedEntries: 0
          })
        }),
        locals: { user: { id: 'user-1' } }
      } as unknown as Parameters<typeof postCustomFields>[0]);
      expect(res.status).toBe(200);
      expect(counts.updateDef).toBe(0);
      expect(counts.execute).toBe(2);
    }

    // 3. update-definition removing choice option: 1 lock + 1 bulk DELETE for 3 stale receipts (0 per-row deletes)
    {
      const { tx, counts } = makeMockTx({
        receiptParts: [
          {
            mutationId: '10000000-0000-4000-8000-000000000001',
            position: 0,
            response: { value: { value: optDrop } }
          },
          {
            mutationId: '10000000-0000-4000-8000-000000000002',
            position: 0,
            response: { definition: { options: [{ id: optDrop, label: 'Drop' }] } }
          },
          {
            mutationId: '10000000-0000-4000-8000-000000000003',
            position: 1,
            response: { value: { value: optKeep } }
          }
        ]
      });
      vi.spyOn(db, 'transaction').mockImplementation((async (fn: (t: DbTransaction) => unknown) =>
        fn(tx as unknown as DbTransaction)) as unknown as typeof db.transaction);
      const res = await postCustomFields({
        request: new Request('http://localhost/api/custom-fields', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            kind: 'update-definition',
            expectedVersion: 0,
            definition: {
              id: defA,
              label: 'Choice',
              type: 'single-choice',
              mediaTypes: null,
              version: 0,
              options: [{ id: optKeep, label: 'Keep' }]
            }
          })
        }),
        locals: { user: { id: 'user-1' } }
      } as unknown as Parameters<typeof postCustomFields>[0]);
      expect(res.status).toBe(200);
      expect(counts.deleteParts).toBe(0);
      // 1: lockCustomFieldsOwner, 2: single bulk DELETE FROM custom_field_mutation_parts USING unnest
      expect(counts.execute).toBe(2);
    }
  });
});
