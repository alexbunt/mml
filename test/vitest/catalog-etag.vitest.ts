import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import { db } from '../../src/lib/server/db';
import { metadataRelationships } from '../../src/lib/server/metadata-schema';
import { catalogReferences, editions } from '../../src/lib/server/movie-schema';
import { GET as getCatalog } from '../../src/routes/api/catalog/+server';

const movie: CatalogEntry = {
  id: '2e950adc-4b41-4f68-8763-07903c997925',
  format: 'movie',
  title: 'Dune',
  year: 2021,
  poster: null,
  overview: 'Desert planet.',
  metadata: { runtime: 155 },
  classifications: [],
  references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '438631' }],
  editions: []
};

type DbRow = { entry: CatalogEntry; revision: number };

function mockCatalogDb(getRows: () => DbRow[]) {
  const selects: Array<Record<string, unknown>> = [];
  vi.spyOn(db, 'execute').mockResolvedValue([{ seenAt: '2026-01-01T00:00:00.000000Z' }] as never);
  vi.spyOn(db, 'select').mockImplementation(((fields?: Record<string, unknown>) => {
    selects.push(fields ?? {});
    const isMetaOnly = fields !== undefined && 'id' in fields && !('entry' in fields);
    return {
      from: (table: unknown) => {
        if (table === catalogReferences) {
          return {
            orderBy: async () =>
              getRows().flatMap(({ entry }) =>
                entry.references.map((ref) => ({ catalogId: entry.id, ...ref }))
              )
          };
        }
        if (table === metadataRelationships) {
          const chain = {
            innerJoin: () => chain,
            where: () => ({ orderBy: async () => [] })
          };
          return chain;
        }
        if (table === editions) {
          return {
            orderBy: async () =>
              getRows().flatMap(({ entry }) =>
                (entry.editions ?? []).map((edition) => ({
                  entryId: entry.id,
                  id: edition.id,
                  title: edition.title,
                  runtime: edition.runtime ?? null,
                  pages: edition.pages ?? null,
                  identifiers: edition.identifiers ?? null
                }))
              )
          };
        }
        return {
          where: () => ({
            orderBy: async () => {
              const current = getRows();
              return isMetaOnly
                ? current.map((row) => ({ id: row.entry.id, revision: row.revision }))
                : current.map(({ entry, revision }) => ({
                    entry: {
                      id: entry.id,
                      format: entry.format,
                      title: entry.title,
                      year: entry.year,
                      poster: entry.poster,
                      overview: entry.overview,
                      classifications: entry.classifications,
                      metadata: entry.metadata
                    },
                    revision
                  }));
            }
          })
        };
      }
    };
  }) as unknown as typeof db.select);
  return selects;
}

function catalogRequest(etag?: string) {
  return {
    request: new Request('http://localhost/api/catalog', {
      headers: etag ? { 'If-None-Match': etag } : undefined
    })
  } as unknown as Parameters<typeof getCatalog>[0];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GET /api/catalog ETag pre-check', () => {
  it('returns 200 with an ETag without running a pre-check when If-None-Match is absent', async () => {
    const selects = mockCatalogDb(() => [{ entry: movie, revision: 1 }]);

    const response = await getCatalog(catalogRequest());

    expect(response.status).toBe(200);
    expect(response.headers.get('x-mml-catalog-seen-at')).toBe('2026-01-01T00:00:00.000000Z');
    expect(response.headers.get('etag')).toMatch(/^W\/"catalog-[0-9a-f]{64}"$/);
    expect(await response.json()).toEqual([movie]);
    expect(selects).toHaveLength(4);
    expect(Object.keys(selects[0]).sort()).toEqual(['entry', 'revision']);
  });

  it('returns 304 via the lightweight (id, revision) query without selecting full catalog rows', async () => {
    const selects = mockCatalogDb(() => [{ entry: movie, revision: 1 }]);

    const initial = await getCatalog(catalogRequest());
    const etag = initial.headers.get('etag')!;
    selects.length = 0;

    const cached = await getCatalog(catalogRequest(etag));

    expect(cached.status).toBe(304);
    expect(cached.headers.get('x-mml-catalog-seen-at')).toBe('2026-01-01T00:00:00.000000Z');
    expect(cached.headers.get('etag')).toBe(etag);
    expect(await cached.text()).toBe('');
    expect(selects).toHaveLength(1);
    expect(Object.keys(selects[0]).sort()).toEqual(['id', 'revision']);
  });

  it('falls through to full catalog query and emits a new ETag when revision changes', async () => {
    let current: DbRow[] = [{ entry: movie, revision: 1 }];
    const selects = mockCatalogDb(() => current);

    const initial = await getCatalog(catalogRequest());
    const firstEtag = initial.headers.get('etag')!;
    selects.length = 0;

    const updated = { ...movie, title: 'Dune (Updated)' };
    current = [{ entry: updated, revision: 2 }];

    const refreshed = await getCatalog(catalogRequest(firstEtag));

    expect(refreshed.status).toBe(200);
    const secondEtag = refreshed.headers.get('etag')!;
    expect(secondEtag).not.toBe(firstEtag);
    expect(await refreshed.json()).toEqual([updated]);
    expect(selects).toHaveLength(5);
    expect(Object.keys(selects[0]).sort()).toEqual(['id', 'revision']);
    expect(Object.keys(selects[1]).sort()).toEqual(['entry', 'revision']);

    selects.length = 0;
    const cachedAgain = await getCatalog(catalogRequest(secondEtag));
    expect(cachedAgain.status).toBe(304);
    expect(selects).toHaveLength(1);
    expect(Object.keys(selects[0]).sort()).toEqual(['id', 'revision']);
  });

  it('computes the 200 ETag from the full query snapshot if a write lands after the pre-check', async () => {
    let calls = 0;
    const updated = { ...movie, title: 'Concurrent update' };
    mockCatalogDb(() => {
      calls += 1;
      return calls === 1 ? [{ entry: movie, revision: 2 }] : [{ entry: updated, revision: 3 }];
    });

    const response = await getCatalog(catalogRequest('W/"catalog-stale"'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([updated]);

    const verifySelects = mockCatalogDb(() => [{ entry: updated, revision: 3 }]);
    const check = await getCatalog(catalogRequest(response.headers.get('etag')!));
    expect(check.status).toBe(304);
    expect(verifySelects).toHaveLength(1);
  });
});
