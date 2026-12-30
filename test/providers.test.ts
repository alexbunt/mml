import { afterEach, expect, test } from 'bun:test';
import { z } from 'zod';
import { catalogEntrySchema, partId, type CatalogEntry } from '../src/lib/catalog';
import { reconcileCatalogPart } from '../src/lib/server/catalog';
import {
  findSearchProviders,
  registerMediaProvider,
  resolveDetailProvider,
  resolveRefreshJob,
  unregisterMediaProvider
} from '../src/lib/server/media-providers';
import '../src/lib/server/providers';
import {
  retryAfterDelay,
  upstreamFailureToHandlerResult,
  upstreamFetchJson
} from '../src/lib/server/upstream-fetch';
import { upstreamLimiter } from '../src/lib/server/upstream-limiter';

const mockProviders: string[] = [];

afterEach(() => {
  while (mockProviders.length) {
    unregisterMediaProvider(mockProviders.pop()!);
  }
});

test('media provider registry routes search, detail, and refresh across multiple providers', async () => {
  registerMediaProvider({
    id: 'openlibrary',
    supportedFormats: ['book'],
    async search(query) {
      return [
        {
          format: 'volume',
          title: query,
          year: 2024,
          poster: null,
          overview: '',
          classifications: [],
          references: [{ provider: 'openlibrary', mediaType: 'work', externalId: 'OL123W' }],
          metadata: { parentId: '11111111-1111-4111-8111-111111111111', number: 1 }
        }
      ];
    },
    async fetchDetail(externalId) {
      return { externalId, source: 'openlibrary' };
    },
    resolveRefresh(entry) {
      const ref = entry.references.find((r) => r.provider === 'openlibrary');
      if (!ref) return null;
      return {
        dedupeKey: `openlibrary:refresh:${entry.id}`,
        provider: 'openlibrary',
        endpoint: 'work-detail',
        kind: 'openlibrary.work_refresh',
        label: entry.title,
        payload: { entryId: entry.id, workId: ref.externalId }
      };
    }
  });
  mockProviders.push('openlibrary');

  expect(findSearchProviders('all')?.map((p) => p.id)).toContain('tmdb');
  expect(findSearchProviders('all')?.map((p) => p.id)).toContain('openlibrary');
  expect(findSearchProviders('book')?.map((p) => p.id)).toEqual(['openlibrary']);
  expect(findSearchProviders('movie', 'openlibrary')).toBeNull();
  expect(findSearchProviders('all', 'nonexistent')).toBeNull();

  const bookProvider = resolveDetailProvider('book');
  expect(bookProvider?.id).toBe('openlibrary');
  expect(await bookProvider?.fetchDetail?.('OL123W', 'book')).toEqual({
    externalId: 'OL123W',
    source: 'openlibrary'
  });

  const volume: CatalogEntry = catalogEntrySchema.parse({
    id: '22222222-2222-4222-8222-222222222222',
    format: 'volume',
    title: 'Dune',
    year: 1965,
    poster: null,
    overview: '',
    classifications: [],
    references: [{ provider: 'openlibrary', mediaType: 'work', externalId: 'OL123W' }],
    metadata: { parentId: '11111111-1111-4111-8111-111111111111', number: 1, pages: 412 }
  });
  expect(resolveRefreshJob(volume)).toEqual({
    dedupeKey: 'openlibrary:refresh:22222222-2222-4222-8222-222222222222',
    provider: 'openlibrary',
    endpoint: 'work-detail',
    kind: 'openlibrary.work_refresh',
    label: 'Dune',
    payload: { entryId: '22222222-2222-4222-8222-222222222222', workId: 'OL123W' }
  });
});

test('reconcileCatalogPart handles non-TV part formats like volumes', async () => {
  const seriesId = '11111111-1111-4111-8111-111111111111';
  const volId = await partId(seriesId, 'volume', 1);
  const plan = reconcileCatalogPart<Extract<CatalogEntry, { format: 'volume' }>>(
    'volume',
    seriesId,
    volId,
    {
      number: 1,
      title: 'Volume 1',
      year: 2020,
      overview: 'Opening volume',
      poster: null,
      references: [{ provider: 'openlibrary', mediaType: 'edition', externalId: 'OL1M' }]
    },
    [],
    (existing) => ({ ...existing, parentId: seriesId, number: 1, pages: 240 })
  );
  expect(plan.kind).toBe('create');
  if (plan.kind !== 'create') throw new Error('expected create');
  expect(plan.entry.format).toBe('volume');
  expect(plan.entry.metadata).toEqual({ parentId: seriesId, number: 1, pages: 240 });
});

test('upstreamFetchJson parses valid responses, sets cooldown on 429, and maps failures', async () => {
  const originalFetch = globalThis.fetch;
  const provider = `mock-${crypto.randomUUID()}`;
  const schema = z.object({ id: z.string() });
  try {
    globalThis.fetch = (async () => Response.json({ id: 'OL123W' })) as unknown as typeof fetch;
    expect(
      await upstreamFetchJson({
        provider,
        endpoint: 'detail',
        url: 'https://example.test/works/OL123W.json',
        schema
      })
    ).toEqual({ ok: true, data: { id: 'OL123W' } });

    globalThis.fetch = (async () =>
      new Response('slow down', {
        status: 429,
        headers: { 'Retry-After': '5' }
      })) as unknown as typeof fetch;
    const limited = await upstreamFetchJson({
      provider,
      endpoint: 'detail',
      url: 'https://example.test/works/OL123W.json',
      schema
    });
    expect(limited.ok).toBe(false);
    if (!limited.ok) {
      expect(limited.kind).toBe('rate_limited');
      expect(limited.retryAfterMs).toBe(5000);
      expect(upstreamFailureToHandlerResult(limited)).toMatchObject({
        kind: 'rate_limited',
        retryAfterMs: 5000
      });
    }
    expect(upstreamLimiter.getCooldownUntil(provider)).toBeGreaterThan(Date.now());
  } finally {
    upstreamLimiter.clearCooldown(provider);
    globalThis.fetch = originalFetch;
  }
});

test('retryAfterDelay parses delta-seconds and HTTP-date values', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  expect(retryAfterDelay('12', now)).toBe(12_000);
  expect(retryAfterDelay('Tue, 29 Dec 2026 12:00:30 GMT', now)).toBe(30_000);
  expect(retryAfterDelay('invalid', now)).toBeUndefined();
  expect(retryAfterDelay(null, now)).toBeUndefined();
});
