import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  type ExplorerInstance
} from '../../src/lib/explorer';
import { ExplorerPresets } from '../../src/lib/explorer-presets.svelte';
import { ExplorerController } from '../../src/lib/explorer-store.svelte';
import { Library } from '../../src/lib/library.svelte';
import { newTracking, trackEntry, type Tracking } from '../../src/lib/tracking';
import { isMediaRefreshStale } from '../../src/lib/tv';

const entry: CatalogEntry = {
  id: '2e950adc-4b41-4f68-8763-07903c997925',
  format: 'movie',
  title: 'Confirmed movie',
  year: 2024,
  poster: null,
  overview: '',
  metadata: { runtime: 100 },
  classifications: [],
  references: [],
  editions: []
};

const tracking = { ...newTracking(entry, 1024), version: 1 };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const series: Extract<CatalogEntry, { format: 'series' }> = {
  id: 'e0c613f8-f35f-4d92-80c3-b46d52f7dd9e',
  format: 'series',
  title: 'Series',
  year: 2024,
  poster: null,
  overview: '',
  metadata: { seriesStatus: 'ongoing' },
  classifications: [],
  references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '42' }]
};

describe('Movie refresh', () => {
  const movie = {
    ...entry,
    references: [{ provider: 'tmdb' as const, mediaType: 'movie' as const, externalId: '42' }]
  };

  it('uses a seven-day TTL and ignores movies without a valid TMDB reference', () => {
    const now = Date.parse('2026-12-18T00:00:00Z');
    expect(isMediaRefreshStale(movie, now)).toBe(true);
    expect(isMediaRefreshStale(entry, now)).toBe(false);
    expect(
      isMediaRefreshStale(
        { ...movie, references: [{ provider: 'tmdb', mediaType: 'movie', externalId: 'invalid' }] },
        now
      )
    ).toBe(false);
    expect(
      isMediaRefreshStale(
        { ...movie, metadata: { runtime: 100, refreshedAt: '2026-12-11T00:00:01Z' } },
        now
      )
    ).toBe(false);
    expect(
      isMediaRefreshStale(
        { ...movie, metadata: { runtime: 100, refreshedAt: '2026-12-11T00:00:00Z' } },
        now
      )
    ).toBe(true);
  });

  it('refreshes in the background, joins manual requests and reloads confirmed data', async () => {
    vi.useFakeTimers();
    let updated = false;
    const tracked = trackEntry(movie, 1024);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path === `/api/catalog/${movie.id}/refresh` && init?.method === 'POST')
        return Response.json({ jobId: 'job-1', status: 'queued' });
      if (path.includes('/refresh?')) {
        updated = true;
        return Response.json({ status: 'completed' });
      }
      const current = { ...movie, title: updated ? 'Updated movie' : movie.title };
      if (path === '/api/catalog') return Response.json([current]);
      if (path === '/api/tracking') return Response.json([{ ...tracked, entry: current }]);
      if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const library = new Library('user-a');
    await library.refresh();
    const joined = library.refreshMedia(movie, true);
    expect(
      fetchMock.mock.calls.filter(
        ([path, init]) => String(path).includes('/refresh') && init?.method === 'POST'
      )
    ).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1050);
    await joined;
    expect(library.catalog[0]?.title).toBe('Updated movie');
    expect(library.items[0]?.tracking).toEqual(tracked.tracking);
  });
});

describe('Hidden tracking', () => {
  it.each([true, false])(
    'saves hidden without changing part membership (deleted: %s)',
    async (deleted) => {
      const season: CatalogEntry = {
        ...series,
        id: crypto.randomUUID(),
        format: 'season',
        metadata: { parentId: series.id, number: 1 },
        references: []
      };
      const library = new Library('user-a');
      library.catalog = [series, season];
      const base = { ...newTracking(season, 1024), deleted };
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        return Response.json({ entry: season, tracking: { ...body, version: body.version + 1 } });
      });
      vi.stubGlobal('fetch', fetchMock);
      await library.saveEntryTracking(
        season,
        { ...base, hidden: true },
        { base, tracked: !deleted }
      );
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(fetchMock.mock.calls[0][1]?.method).toBe('PUT');
      expect(library.recordFor(season.id)?.tracking).toMatchObject({ deleted, hidden: true });
      expect(library.itemFor(series.id)).toBeUndefined();
    }
  );
});

describe('Season watch status', () => {
  it.each(['episode', 'up-to', 'season'] as const)(
    'records episode consumption and auto-tracks the parent series atomically for %s',
    async (action) => {
      const season: CatalogEntry = {
        ...series,
        id: crypto.randomUUID(),
        format: 'season',
        metadata: { parentId: series.id, number: 1 },
        references: []
      };
      const episode: CatalogEntry = {
        ...series,
        id: crypto.randomUUID(),
        format: 'episode',
        metadata: { parentId: season.id, number: 1, runtime: 30 },
        references: []
      };
      const library = new Library('user-a');
      library.catalog = [series, season, episode];
      const bodies: Array<Record<string, unknown>> = [];
      const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        const entries = [series, season, episode];
        const written = [...body.items, ...(body.seriesTracking ? [body.seriesTracking] : [])];
        return Response.json(
          written.map((tracking) => ({
            entry: entries.find((entry) => entry.id === tracking.entryId),
            tracking: { ...tracking, version: tracking.version + 1 }
          }))
        );
      });
      vi.stubGlobal('fetch', fetchMock);
      if (action === 'episode') await library.setEpisodeWatched(episode.id, true, '2026-01-01');
      else
        await library.markSeasonWatched(
          season.id,
          action === 'up-to' ? 1 : undefined,
          '2026-01-01'
        );
      expect(library.recordFor(episode.id)?.tracking).toMatchObject({
        status: 'completed',
        deleted: true
      });
      expect(library.itemFor(episode.id)).toBeUndefined();
      expect(library.recordFor(season.id)).toBeUndefined();
      expect(library.itemFor(series.id)?.tracking).toMatchObject({
        status: 'backlog',
        deleted: false
      });
      expect(bodies[0]).not.toHaveProperty('seasonTracking');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  );

  it('skips parent series writes when the series is already tracked', async () => {
    const season: CatalogEntry = {
      ...series,
      id: crypto.randomUUID(),
      format: 'season',
      metadata: { parentId: series.id, number: 1 },
      references: []
    };
    const episode: CatalogEntry = {
      ...series,
      id: crypto.randomUUID(),
      format: 'episode',
      metadata: { parentId: season.id, number: 1, runtime: 30 },
      references: []
    };
    const library = new Library('user-a');
    library.catalog = [series, season, episode];
    library.rows = [{ entryId: series.id, tracking: { ...newTracking(series, 1024), version: 1 } }];
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body));
        bodies.push(body);
        return Response.json(
          body.items.map((tracking: Tracking) => ({
            entry: episode,
            tracking: { ...tracking, version: tracking.version + 1 }
          }))
        );
      })
    );
    await library.setEpisodeWatched(episode.id, true, '2026-01-01');
    expect(bodies[0]).not.toHaveProperty('seriesTracking');
    expect(bodies[0]).not.toHaveProperty('seasonTracking');
    expect(library.recordFor(episode.id)?.tracking).toMatchObject({
      status: 'completed',
      deleted: true
    });
  });
});

describe('TV refresh staleness', () => {
  it('uses status TTLs and treats missing timestamps as stale only for TMDB series', () => {
    const now = Date.parse('2026-12-18T00:00:00Z');
    expect(isMediaRefreshStale(series, now)).toBe(true);
    expect(isMediaRefreshStale({ ...series, references: [] }, now)).toBe(false);
    const recent = {
      ...series,
      metadata: { seriesStatus: 'ongoing' as const, refreshedAt: '2026-12-17T00:00:01Z' }
    };
    expect(isMediaRefreshStale(recent, now)).toBe(false);
    expect(
      isMediaRefreshStale(
        { ...recent, metadata: { ...recent.metadata, refreshedAt: '2026-12-17T00:00:00Z' } },
        now
      )
    ).toBe(true);
    for (const status of ['ended', 'canceled'] as const) {
      expect(
        isMediaRefreshStale(
          { ...recent, metadata: { seriesStatus: status, refreshedAt: '2026-12-11T00:00:01Z' } },
          now
        )
      ).toBe(false);
      expect(
        isMediaRefreshStale(
          { ...recent, metadata: { seriesStatus: status, refreshedAt: '2026-12-11T00:00:00Z' } },
          now
        )
      ).toBe(true);
    }
  });
});

describe('TV refresh', () => {
  it('bounds polling, backs off, and batches reloads without losing late completions', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const entries = Array.from({ length: 5 }, (_, i) => ({
      ...series,
      id: `00000000-0000-4000-8000-00000000000${i}`,
      title: `Series ${i}`
    }));
    const started: string[] = [];
    const polls = new Map<string, number[]>();
    const complete = new Set<string>();
    const firstReload = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.includes('/refresh')) {
        const id = path.split('/')[3];
        if (init?.method === 'POST') {
          started.push(id);
          return Response.json({ jobId: id, status: 'queued' });
        }
        let times = polls.get(id);
        if (!times) polls.set(id, (times = []));
        times.push(Date.now() - startedAt);
        if (id !== entries[4].id && times.length < 3) return Response.json({ status: 'running' });
        complete.add(id);
        return Response.json({ status: 'completed' });
      }
      if (path === '/api/catalog' || path === '/api/tracking') {
        const current = entries.map((entry) =>
          complete.has(entry.id) ? { ...entry, title: 'Updated' } : entry
        );
        if (path === '/api/tracking')
          return Response.json(current.map((entry, i) => trackEntry(entry, (i + 1) * 1024)));
        if (++reads === 2) return firstReload.promise;
        return Response.json(current);
      }
      if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
      return Response.json([]);
    });
    const library = new Library('user-a');
    await library.refresh();
    const joined = Promise.all(entries.map((entry) => library.refreshMedia(entry, true)));
    expect(started).toEqual(entries.slice(0, 4).map((entry) => entry.id));

    await vi.advanceTimersByTimeAsync(7999);
    expect(started).toHaveLength(4);
    expect([...polls.values()]).toEqual(Array.from({ length: 4 }, () => [1000, 3000]));
    await vi.advanceTimersByTimeAsync(51);
    expect(started).toEqual(entries.map((entry) => entry.id));
    expect(polls.get(entries[0].id)).toEqual([1000, 3000, 8000]);
    expect(reads).toBe(2);

    await vi.advanceTimersByTimeAsync(1000);
    expect(polls.get(entries[4].id)).toEqual([9000]);
    expect(reads).toBe(2);
    firstReload.resolve(Response.json(entries));
    await joined;
    expect(reads).toBe(3);
    expect(library.catalog.map((entry) => entry.title)).toEqual(Array(5).fill('Updated'));
  });

  it('joins in-flight work and reloads confirmed catalog when the job completes', async () => {
    vi.useFakeTimers();
    let updated = false;
    const tracked = trackEntry(series, 1024);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.includes('/refresh') && init?.method === 'POST')
        return Response.json({ jobId: 'job-1', status: 'queued' });
      if (path.includes('/refresh?')) {
        updated = true;
        return Response.json({ jobId: 'job-1', status: 'completed' });
      }
      if (path === '/api/catalog')
        return Response.json([{ ...series, title: updated ? 'Updated series' : series.title }]);
      if (path === '/api/tracking')
        return Response.json([
          { ...tracked, entry: { ...series, title: updated ? 'Updated series' : series.title } }
        ]);
      if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
      return Response.json([]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const library = new Library('user-a');
    await library.refresh();
    const joined = library.refreshMedia(series, true);
    expect(
      fetchMock.mock.calls.filter(
        ([path, init]) => String(path).includes('/refresh') && init?.method === 'POST'
      )
    ).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/catalog/${series.id}/refresh`,
      expect.objectContaining({ method: 'POST' })
    );
    await vi.advanceTimersByTimeAsync(1050);
    await joined;
    expect(library.catalog[0]?.title).toBe('Updated series');
    expect(library.items[0]?.tracking).toEqual(tracked.tracking);
  });

  it('retains confirmed data when a refresh job fails', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'POST') return Response.json({ jobId: 'job-1', status: 'running' });
        if (String(input).includes('/refresh?'))
          return Response.json({ jobId: 'job-1', status: 'failed', message: 'TMDB unavailable' });
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    library.catalog = [series];
    const refresh = library.refreshMedia(series, true);
    const failed = expect(refresh).rejects.toThrow('TMDB unavailable');
    await vi.advanceTimersByTimeAsync(1000);
    await failed;
    expect(library.catalog).toEqual([series]);
  });
});

describe('TV import', () => {
  it('publishes the complete catalog only after confirmation and retries an uncertain import', async () => {
    const season: CatalogEntry = {
      id: 'fb0b172e-14bf-4512-bf09-47414fda069c',
      format: 'season',
      title: 'Specials',
      year: 2024,
      poster: null,
      overview: '',
      metadata: { parentId: series.id, number: 0, episodeCount: 1, loadedEpisodeNumbers: [1] },
      classifications: [],
      references: [],
      editions: []
    };
    const episode: CatalogEntry = {
      id: '1d25a23d-dcae-43e6-ad02-51d0e32cc832',
      format: 'episode',
      title: 'Special',
      year: 2024,
      poster: null,
      overview: '',
      metadata: { parentId: season.id, number: 1, runtime: 30 },
      classifications: [],
      references: [],
      editions: []
    };
    const response = Promise.withResolvers<Response>();
    const requests: RequestInit[] = [];
    const confirmed = { entry: series, seasons: [season], episodes: [episode], library: null };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === '/api/catalog/tv') {
          requests.push(init!);
          return requests.length === 1 ? response.promise : Response.json(confirmed);
        }
        if (String(input) === '/api/catalog') return Response.json([series, season, episode]);
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    const importing = library.importTmdbSeries(42, false);
    expect(library.pending).toBe(true);
    expect(library.catalog).toEqual([]);
    response.reject(new TypeError('Lost response'));
    await expect(importing).rejects.toThrow('Lost response');
    expect(library.catalog).toEqual([]);
    expect(library.retryableWrite).toBe(true);

    await library.retry();
    expect(library.catalog).toEqual([series, season, episode]);
    expect(library.items).toEqual([]);
    expect(new Headers(requests[1].headers).get('Idempotency-Key')).toBe(
      new Headers(requests[0].headers).get('Idempotency-Key')
    );
    expect(requests[1].body).toBe(requests[0].body);
  });

  it('makes tracked imports and their episodes available immediately', async () => {
    const season: CatalogEntry = {
      id: 'fb0b172e-14bf-4512-bf09-47414fda069c',
      format: 'season',
      title: 'Season 1',
      year: 2024,
      poster: null,
      overview: '',
      metadata: { parentId: series.id, number: 1, episodeCount: 1, loadedEpisodeNumbers: [1] },
      classifications: [],
      references: [],
      editions: []
    };
    const episode: CatalogEntry = {
      id: '1d25a23d-dcae-43e6-ad02-51d0e32cc832',
      format: 'episode',
      title: 'Episode 1',
      year: 2024,
      poster: null,
      overview: '',
      metadata: { parentId: season.id, number: 1, runtime: 30 },
      classifications: [],
      references: [],
      editions: []
    };
    const tracked = { entry: series, tracking: { ...newTracking(series, 1024), version: 1 } };
    const fetcher = vi.fn(async () =>
      Response.json({ entry: series, seasons: [season], episodes: [episode], library: tracked })
    );
    vi.stubGlobal('fetch', fetcher);
    const library = new Library('user-a');
    await library.importTmdbSeries(42, true);
    expect(library.catalog).toEqual([series, season, episode]);
    expect(library.itemFor(series.id)).toEqual(tracked);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Queue moves', () => {
  const entries = [
    { ...entry, id: '00000000-0000-4000-8000-000000000001' },
    { ...entry, id: '00000000-0000-4000-8000-000000000002' },
    { ...entry, id: '00000000-0000-4000-8000-000000000003' }
  ];
  const queued = entries.map((item, index) => ({
    entry: item,
    tracking: {
      ...newTracking(item, (index + 1) * 1024),
      status: 'queued' as const,
      version: 1,
      updatedAt: '2026-01-01T00:00:00.000Z'
    }
  }));

  it('does not write when moving past either end or moving an unknown entry', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const library = new Library('user-a');
    library.catalog = entries;
    library.rows = queued.map(({ entry, tracking }) => ({ entryId: entry.id, tracking }));

    await library.moveQueue(entries[0].id, -1);
    await library.moveQueue(entries[2].id, 1);
    await library.moveQueue('missing', 1);

    expect(fetcher).not.toHaveBeenCalled();
    expect(library.items.map(({ tracking }) => tracking.queueOrder)).toEqual([1024, 2048, 3072]);
  });

  it('sends the sorted observed snapshot and publishes the server-confirmed move', async () => {
    const response = Promise.withResolvers<Response>();
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('/api/tracking');
      expect(JSON.parse(String(init?.body))).toEqual({
        kind: 'queue',
        observed: queued.map(({ entry, tracking }) => ({
          entryId: entry.id,
          queueOrder: tracking.queueOrder
        })),
        order: [entries[1].id, entries[0].id, entries[2].id]
      });
      return response.promise;
    });
    vi.stubGlobal('fetch', fetcher);
    const library = new Library('user-a');
    library.catalog = entries;
    library.rows = [...queued].reverse().map(({ entry, tracking }) => ({
      entryId: entry.id,
      tracking
    }));

    const moving = library.moveQueue(entries[1].id, -1);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(library.itemFor(entries[1].id)?.tracking.queueOrder).toBe(2048);

    response.resolve(
      Response.json([
        { ...queued[1], tracking: { ...queued[1].tracking, queueOrder: 1024 } },
        { ...queued[0], tracking: { ...queued[0].tracking, queueOrder: 2048 } }
      ])
    );
    await moving;
    expect(library.itemFor(entries[1].id)?.tracking.queueOrder).toBe(1024);
    expect(library.itemFor(entries[0].id)?.tracking.queueOrder).toBe(2048);
  });

  it('retains confirmed order when a move fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Network unavailable');
      })
    );
    const library = new Library('user-a');
    library.catalog = entries;
    library.rows = queued.map(({ entry, tracking }) => ({ entryId: entry.id, tracking }));

    await expect(library.moveQueue(entries[0].id, 1)).rejects.toThrow('Network unavailable');
    expect(entries.map((item) => library.itemFor(item.id)?.tracking.queueOrder)).toEqual([
      1024, 2048, 3072
    ]);
  });
});

describe('Library confirmed state', () => {
  it('retains confirmed data after a failed read until an explicit successful retry', async () => {
    let unavailable = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (unavailable) throw new TypeError('Network unavailable');
        if (String(input) === '/api/catalog') return Response.json([entry]);
        if (String(input) === '/api/tracking') return Response.json([{ entry, tracking }]);
        if (String(input) === '/api/explorers/layout')
          return Response.json({ revision: 1, explorers: [] });
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    await library.refresh();
    expect(library.items[0]?.entry.title).toBe('Confirmed movie');

    unavailable = true;
    await library.refresh();
    expect(library.stale).toBe(true);
    expect(library.items[0]?.entry.title).toBe('Confirmed movie');
    unavailable = false;
    expect(library.stale).toBe(true);
    await library.retry();
    expect(library.stale).toBe(false);
    expect(library.items[0]?.tracking).toEqual(tracking);
  });

  it('publishes only confirmed writes and retries an uncertain save with its original key', async () => {
    const response = Promise.withResolvers<Response>();
    const requests: RequestInit[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(init!);
        if (requests.length === 1) return response.promise;
        return Response.json({ entry, tracking: { ...tracking, version: 2, review: 'Confirmed' } });
      })
    );
    const library = new Library('user-a');
    library.catalog = [entry];
    library.rows = [{ entryId: entry.id, tracking }];
    const draft = { ...tracking, review: 'Confirmed' };
    const saving = library.saveEntryTracking(entry, draft, { base: tracking, tracked: true });
    expect(library.pending).toBe(true);
    expect(library.items[0]?.tracking.review).toBe('');
    response.reject(new TypeError('Lost response'));
    await expect(saving).rejects.toThrow('Lost response');
    expect(library.pending).toBe(false);
    expect(library.items[0]?.tracking.review).toBe('');

    await library.retry();
    expect(library.items[0]?.tracking.review).toBe('Confirmed');
    const firstHeaders = new Headers(requests[0]?.headers);
    const retryHeaders = new Headers(requests[1]?.headers);
    expect(firstHeaders.get('Idempotency-Key')).toBeTruthy();
    expect(retryHeaders.get('Idempotency-Key')).toBe(firstHeaders.get('Idempotency-Key'));
    expect(requests[1]?.body).toBe(requests[0]?.body);
  });
});

describe('Explorer layout refresh', () => {
  it('ignores a stale layout read after a rename and ignores responses after account teardown', async () => {
    const config = defaultExplorerConfig();
    const source: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Library',
      position: 1024,
      working: config,
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };
    const stale = Promise.withResolvers<Response>();
    const pending = Promise.withResolvers<Response>();
    let reads = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/explorers/layout' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          if (body.name === 'Late') return pending.promise;
          return Response.json({ revision: 2, explorers: [{ ...source, name: 'Renamed' }] });
        }
        if (path === '/api/explorers/layout') {
          reads++;
          return reads === 2 ? stale.promise : Response.json({ revision: 1, explorers: [source] });
        }
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    const stop = library.start();
    await vi.waitFor(() => expect(library.explorers).toHaveLength(1));
    const refresh = library.refresh(false);
    await library.changeExplorerLayout({ kind: 'rename', id: source.id, name: 'Renamed' });
    stale.resolve(Response.json({ revision: 1, explorers: [source] }));
    await refresh;
    expect(library.explorers[0].name).toBe('Renamed');

    const late = library.changeExplorerLayout({ kind: 'rename', id: source.id, name: 'Late' });
    stop();
    pending.resolve(Response.json({ revision: 3, explorers: [{ ...source, name: 'Late' }] }));
    await late;
    expect(library.explorers).toEqual([]);
  });
});

describe('Explorer layout', () => {
  it('preserves layout metadata across config responses and retries a lost layout response', async () => {
    vi.useFakeTimers();
    const config = defaultExplorerConfig();
    const source: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Original',
      position: 1024,
      working: config,
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };
    const requests: Array<{ key: string | null; body: Record<string, unknown> }> = [];
    let layout = { revision: 1, explorers: [source] };
    let lost = true;
    const configResponse = Promise.withResolvers<Response>();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/explorers/layout' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          requests.push({ key: new Headers(init.headers).get('Idempotency-Key'), body });
          if (lost) {
            lost = false;
            layout = { revision: 2, explorers: [{ ...source, name: body.name }] };
            throw new TypeError('Lost response');
          }
          return Response.json(layout);
        }
        if (path === '/api/explorers/layout') return Response.json(layout);
        if (path === '/api/explorers' && init?.method === 'PUT') return configResponse.promise;
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    await library.refresh(false);
    const original = library.explorers[0];
    original.updateQuery({ search: 'draft' });
    await library.changeExplorerLayout({ kind: 'rename', id: source.id, name: 'Renamed' });
    expect(library.layoutRetryable).toBe(true);
    expect(requests[0].body).toMatchObject({ kind: 'rename', id: source.id, name: 'Renamed' });
    await library.retryExplorerLayout();
    expect(requests[1]).toEqual(requests[0]);
    expect(library.explorers[0].working.query.search).toBe('draft');

    await vi.advanceTimersByTimeAsync(250);
    original.applyRefresh({ ...source, name: 'Renamed', position: 2048 });
    configResponse.resolve(
      Response.json({
        ...source,
        version: 2,
        working: { ...config, query: { ...config.query, search: 'draft' } }
      })
    );
    await vi.waitFor(() => expect(original.pending).toBe(false));
    expect(original.name).toBe('Renamed');
    expect(original.position).toBe(2048);
    original.destroy();
  });
});

describe('ExplorerController', () => {
  function makeExplorer(overrides: Partial<ExplorerInstance> = {}): ExplorerInstance {
    const config = defaultExplorerConfig();
    return {
      id: '33333333-3333-4333-8333-333333333333',
      name: 'Library',
      position: 1024,
      working: { ...config },
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z',
      ...overrides
    };
  }

  it('copies nested filter and sort edits by value', () => {
    const controller = new ExplorerController(makeExplorer(), async () => Response.json({}));
    const filter = {
      kind: 'group' as const,
      op: 'all' as const,
      children: [
        { kind: 'predicate' as const, fieldId: 'title', operator: 'contains', value: 'Dune' }
      ]
    };
    const sorts = [{ fieldId: 'title', direction: 'asc' as const, missing: 'last' as const }];
    controller.updateQuery({ filter, sorts });
    filter.children[0].value = 'Arrival';
    sorts[0].fieldId = 'rating';
    expect(controller.working.query.filter.children[0]).toMatchObject({ value: 'Dune' });
    expect(controller.working.query.sorts[0].fieldId).toBe('title');
    controller.destroy();
  });

  it('keeps edits when a preset reset fails or a newer edit overtakes the response', async () => {
    const id = crypto.randomUUID();
    const baseConfig = defaultExplorerConfig();
    const initial = makeExplorer({
      working: {
        ...baseConfig,
        appliedPresetId: id,
        query: { ...baseConfig.query, search: 'draft' }
      }
    });
    const pending = Promise.withResolvers<Response>();
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockReturnValueOnce(pending.promise);
    const controller = new ExplorerController(initial, request);
    expect(await controller.resetFilters()).toBe(false);
    expect(controller.resetError).toContain('Could not load presets');
    expect(controller.working.query.search).toBe('draft');
    const reset = controller.resetFilters();
    controller.updateQuery({ search: 'newer edit' });
    pending.resolve(
      Response.json({
        kind: 'filter',
        revision: 2,
        defaultId: id,
        presets: [{ id, title: 'My preset', config: defaultExplorerQueryConfig() }]
      })
    );
    expect(await reset).toBe(false);
    expect(controller.working.query.search).toBe('newer edit');
    expect(controller.working.appliedPresetId).toBe(id);
    controller.destroy();
  });

  it('tracks changedFromFilterPreset and changedFromDisplayPreset independently and preserves the other half on reset', async () => {
    const filterPresetId = crypto.randomUUID();
    const displayPresetId = crypto.randomUUID();
    const baseConfig = defaultExplorerConfig();
    const initial = makeExplorer({
      working: {
        ...baseConfig,
        appliedPresetId: filterPresetId,
        appliedDisplayPresetId: displayPresetId
      }
    });
    let version = 1;
    const requester = vi.fn(async (path: string, init?: RequestInit) => {
      if (path === 'explorers/presets?kind=filter') {
        return Response.json({
          kind: 'filter',
          revision: 1,
          defaultId: filterPresetId,
          presets: [{ id: filterPresetId, title: 'Tracked', config: defaultExplorerQueryConfig() }]
        });
      }
      if (path === 'explorers/presets?kind=display') {
        return Response.json({
          kind: 'display',
          revision: 1,
          defaultId: displayPresetId,
          presets: [
            { id: displayPresetId, title: 'Cards', config: defaultExplorerDisplayConfig('cards') }
          ]
        });
      }
      if (path === 'explorers' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { working: ExplorerInstance['working'] };
        version += 1;
        return Response.json({ ...initial, version, working: body.working });
      }
      return Response.json({});
    });
    const filterPresets = new ExplorerPresets(requester, 'filter');
    const displayPresets = new ExplorerPresets(requester, 'display');
    await Promise.all([filterPresets.refresh(), displayPresets.refresh()]);
    const controller = new ExplorerController(initial, requester, filterPresets, displayPresets);

    expect(controller.changedFromFilterPreset).toBe(false);
    expect(controller.changedFromDisplayPreset).toBe(false);

    // Query edit flips only changedFromFilterPreset.
    controller.updateQuery({ search: 'dune' });
    expect(controller.changedFromFilterPreset).toBe(true);
    expect(controller.changedFromDisplayPreset).toBe(false);
    expect(controller.working.display.layout).toBe('cards');

    // Display edit flips changedFromDisplayPreset without affecting query.
    controller.updateDisplay({ layout: 'table' });
    expect(controller.changedFromFilterPreset).toBe(true);
    expect(controller.changedFromDisplayPreset).toBe(true);
    expect(controller.working.query.search).toBe('dune');

    // resetFilters restores query while preserving display edits.
    expect(await controller.resetFilters()).toBe(true);
    await vi.waitFor(() => expect(controller.pending).toBe(false));
    expect(controller.working.query.search).toBe('');
    expect(controller.changedFromFilterPreset).toBe(false);
    expect(controller.working.display.layout).toBe('table');
    expect(controller.changedFromDisplayPreset).toBe(true);

    // resetDisplay restores display while preserving query edits.
    controller.updateQuery({ search: 'arrival' });
    expect(controller.changedFromFilterPreset).toBe(true);
    expect(await controller.resetDisplay()).toBe(true);
    await vi.waitFor(() => expect(controller.pending).toBe(false));
    expect(controller.working.display.layout).toBe('cards');
    expect(controller.changedFromDisplayPreset).toBe(false);
    expect(controller.working.query.search).toBe('arrival');
    expect(controller.changedFromFilterPreset).toBe(true);

    controller.destroy();
  });

  it('keeps display edits when resetDisplay fails or a newer display edit overtakes the response', async () => {
    const id = crypto.randomUUID();
    const baseConfig = defaultExplorerConfig(true, 'table');
    const initial = makeExplorer({
      working: {
        ...baseConfig,
        appliedDisplayPresetId: id,
        query: { ...baseConfig.query, search: 'keep-me' }
      }
    });
    const pending = Promise.withResolvers<Response>();
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockReturnValueOnce(pending.promise);
    const controller = new ExplorerController(initial, request);

    expect(await controller.resetDisplay()).toBe(false);
    expect(controller.resetDisplayError).toContain('Could not load presets');
    expect(controller.working.display.layout).toBe('table');
    expect(controller.working.query.search).toBe('keep-me');

    const reset = controller.resetDisplay();
    controller.updateDisplay({ layout: 'cards' });
    pending.resolve(
      Response.json({
        kind: 'display',
        revision: 2,
        defaultId: id,
        presets: [{ id, title: 'Table', config: defaultExplorerDisplayConfig('table') }]
      })
    );
    expect(await reset).toBe(false);
    expect(controller.working.display.layout).toBe('cards');
    expect(controller.working.appliedDisplayPresetId).toBe(id);
    expect(controller.working.query.search).toBe('keep-me');
    controller.destroy();
  });

  it('coalesces overlapping working edits, ignores stale refreshes, and preserves drafts on focus refresh', async () => {
    vi.useFakeTimers();
    const firstGate = Promise.withResolvers<Response>();
    const secondGate = Promise.withResolvers<Response>();
    const calls: Array<{ key: string; body: Record<string, unknown> }> = [];
    const base = makeExplorer();

    const controller = new ExplorerController(base, async (_path, init) => {
      const key = new Headers(init?.headers).get('Idempotency-Key') ?? '';
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push({ key, body });
      return calls.length === 1 ? firstGate.promise : secondGate.promise;
    });

    controller.updateQuery({ search: 'du' });
    expect(calls).toHaveLength(0);

    // Focus refresh during debounce must NOT erase the local draft.
    controller.applyRefresh({
      ...base,
      version: 1,
      working: { ...base.working, query: { ...base.working.query, search: '' } }
    });
    expect(controller.working.query.search).toBe('du');

    await vi.runOnlyPendingTimersAsync();
    expect(calls).toHaveLength(1);
    expect(controller.pending).toBe(true);
    expect(controller.pendingAction).toBe('working');

    // Type further while first PUT is in flight -> no second concurrent PUT yet.
    controller.updateQuery({ search: 'dune' });
    expect(calls).toHaveLength(1);

    // Resolve first PUT -> preserves 'dune' and immediately sends follow-up PUT with version 2.
    firstGate.resolve(
      Response.json({
        ...base,
        version: 2,
        working: { ...base.working, query: { ...base.working.query, search: 'du' } }
      })
    );
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(controller.working.query.search).toBe('dune');
    expect(calls[1].body).toMatchObject({
      kind: 'working',
      version: 2,
      working: { query: { search: 'dune' } }
    });

    secondGate.resolve(
      Response.json({
        ...base,
        version: 3,
        working: { ...base.working, query: { ...base.working.query, search: 'dune' } }
      })
    );
    await vi.waitFor(() => expect(controller.pending).toBe(false));
    expect(controller.version).toBe(3);
    expect(controller.confirmedWorking.query.search).toBe('dune');

    // Stale refresh response (older version) must be ignored.
    controller.applyRefresh({
      ...base,
      version: 2,
      working: { ...base.working, query: { ...base.working.query, search: 'stale' } }
    });
    expect(controller.version).toBe(3);
    expect(controller.working.query.search).toBe('dune');
    controller.destroy();
  });

  it('retries failed saves with the original Idempotency-Key and preserves drafts on 409 conflicts', async () => {
    const base = makeExplorer();
    const requests: Array<{ key: string; body: Record<string, unknown> }> = [];
    let attempt = 0;

    const controller = new ExplorerController(base, async (_path, init) => {
      attempt += 1;
      const key = new Headers(init?.headers).get('Idempotency-Key') ?? '';
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push({ key, body });
      if (attempt === 1) throw new TypeError('Network lost');
      if (attempt === 2) {
        return Response.json({
          ...base,
          version: 2,
          working: body.working
        });
      }
      if (attempt === 3) {
        return Response.json(
          {
            ...base,
            version: 3,
            working: { ...base.working, query: { ...base.working.query, search: 'remote' } }
          },
          { status: 409 }
        );
      }
      return Response.json({
        ...base,
        version: 4,
        working: body.working
      });
    });

    controller.updateQuery({ search: 'saved-view' }, { immediate: true });
    await vi.waitFor(() => expect(controller.retryable).toBe(true));
    expect(controller.error).toContain('Network lost');
    expect(controller.working.query.search).toBe('saved-view');

    // Explicit retry reuses the exact Idempotency-Key and payload.
    await controller.retry();
    expect(controller.retryable).toBe(false);
    expect(controller.version).toBe(2);
    expect(requests[1].key).toBe(requests[0].key);
    expect(requests[1].body).toEqual(requests[0].body);

    // 409 conflict preserves the user's draft and allows explicitly applying it.
    controller.updateQuery({ search: 'local-conflict' }, { immediate: true });
    await vi.waitFor(() => expect(controller.conflict).toBe(true));
    expect(controller.working.query.search).toBe('local-conflict');
    expect(controller.confirmedWorking.query.search).toBe('remote');
    expect(controller.version).toBe(3);

    await controller.applyDraft();
    expect(controller.conflict).toBe(false);
    expect(controller.version).toBe(4);
    expect(controller.confirmedWorking.query.search).toBe('local-conflict');
    controller.destroy();
  });
});

describe('ExplorerPresets', () => {
  it.each(['filter', 'display'] as const)(
    'refreshes, mutates with presetKind, and retries failed writes for %s presets',
    async (kind) => {
      const initialId = crypto.randomUUID();
      const createdId = crypto.randomUUID();
      const initialConfig =
        kind === 'filter' ? defaultExplorerQueryConfig() : defaultExplorerDisplayConfig('cards');
      const createdConfig =
        kind === 'filter'
          ? defaultExplorerQueryConfig(null)
          : defaultExplorerDisplayConfig('table');
      const puts: Array<{ key: string | null; body: Record<string, unknown> }> = [];
      let failFirstPut = true;

      const requester = vi.fn(async (path: string, init?: RequestInit) => {
        if (path === `explorers/presets?kind=${kind}` && (!init?.method || init.method === 'GET')) {
          return Response.json({
            kind,
            revision: 1,
            defaultId: initialId,
            presets: [{ id: initialId, title: 'Default', config: initialConfig }]
          });
        }
        if (path === 'explorers/presets' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          puts.push({ key: new Headers(init.headers).get('Idempotency-Key'), body });
          if (failFirstPut) {
            failFirstPut = false;
            return Response.json({ message: 'Unavailable' }, { status: 503 });
          }
          return Response.json({
            kind,
            revision: 2,
            defaultId: initialId,
            presets: [
              { id: initialId, title: 'Default', config: initialConfig },
              { id: createdId, title: 'Custom', config: createdConfig }
            ]
          });
        }
        return Response.json({}, { status: 404 });
      });

      const store = new ExplorerPresets(requester, kind);
      const loaded = await store.refresh();
      expect(loaded?.kind).toBe(kind);
      expect(store.state?.presets).toHaveLength(1);

      const firstAttempt =
        kind === 'filter'
          ? await (store as ExplorerPresets<'filter'>).mutate({
              kind: 'create',
              id: createdId,
              title: 'Custom',
              config: createdConfig as ReturnType<typeof defaultExplorerQueryConfig>
            })
          : await (store as ExplorerPresets<'display'>).mutate({
              kind: 'create',
              id: createdId,
              title: 'Custom',
              config: createdConfig as ReturnType<typeof defaultExplorerDisplayConfig>
            });
      expect(firstAttempt).toBe(false);
      expect(store.retryable).toBe(true);
      expect(puts[0].body).toMatchObject({
        presetKind: kind,
        kind: 'create',
        id: createdId,
        title: 'Custom',
        revision: 1
      });

      expect(await store.retry()).toBe(true);
      expect(store.retryable).toBe(false);
      expect(puts[1]).toEqual(puts[0]);
      expect(store.state?.revision).toBe(2);
      expect(store.state?.presets.map((p) => p.title)).toEqual(['Default', 'Custom']);
    }
  );
});

describe('Library membership index', () => {
  it('tracks reference membership as rows and catalog change, excluding deleted rows', () => {
    const library = new Library('user-a');
    const referenced = {
      ...entry,
      references: [{ provider: 'tmdb' as const, mediaType: 'movie' as const, externalId: '42' }]
    };
    const candidate = { ...referenced, id: '11111111-1111-4111-8111-111111111111' };
    library.catalog = [referenced];
    library.rows = [{ entryId: referenced.id, tracking }];
    expect(library.isInLibrary(candidate)).toBe(true);
    library.rows = [{ entryId: referenced.id, tracking: { ...tracking, deleted: true } }];
    expect(library.isInLibrary(candidate)).toBe(false);
    library.rows = [{ entryId: referenced.id, tracking }];
    library.catalog = [{ ...referenced, references: [] }];
    expect(library.isInLibrary(candidate)).toBe(false);
    expect(library.isInLibrary(referenced)).toBe(true);
  });
});

describe('Library ETag / 304 and focus refresh coalescing', () => {
  function headerOf(init: RequestInit | undefined, name: string): string | null {
    return new Headers(init?.headers).get(name);
  }

  it('sends If-None-Match, preserves array references on 304, and handles mixed 304/200 responses', async () => {
    let catalogTag = 'W/"catalog-1"';
    let trackingTag = 'W/"tracking-1"';
    let currentCatalog: CatalogEntry[] = [entry];
    let currentTracking = [{ entry, tracking }];
    const catalogIfNoneMatch: Array<string | null> = [];
    const trackingIfNoneMatch: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/catalog') {
          const match = headerOf(init, 'If-None-Match');
          catalogIfNoneMatch.push(match);
          if (match === catalogTag)
            return new Response(null, { status: 304, headers: { etag: catalogTag } });
          return Response.json(currentCatalog, { headers: { etag: catalogTag } });
        }
        if (path === '/api/tracking') {
          const match = headerOf(init, 'If-None-Match');
          trackingIfNoneMatch.push(match);
          if (match === trackingTag)
            return new Response(null, { status: 304, headers: { etag: trackingTag } });
          return Response.json(currentTracking, { headers: { etag: trackingTag } });
        }
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        if (path === '/api/custom-fields') return Response.json({ definitions: [], values: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    await library.refresh(false);
    expect(catalogIfNoneMatch).toEqual([null]);
    expect(trackingIfNoneMatch).toEqual([null]);
    const initialCatalogRef = library.catalog;
    const initialRowsRef = library.rows;
    expect(library.items).toHaveLength(1);

    // Both 304: keep exact references without parsing JSON or recomputing arrays.
    await library.refresh(false);
    expect(catalogIfNoneMatch).toEqual([null, 'W/"catalog-1"']);
    expect(trackingIfNoneMatch).toEqual([null, 'W/"tracking-1"']);
    expect(library.catalog).toBe(initialCatalogRef);
    expect(library.rows).toBe(initialRowsRef);
    expect(library.stale).toBe(false);

    // Mixed: tracking changes (200) while catalog stays 304 -> rows update, catalog ref preserved.
    trackingTag = 'W/"tracking-2"';
    currentTracking = [{ entry, tracking: { ...tracking, version: 2, review: 'Remote review' } }];
    await library.refresh(false);
    expect(library.catalog).toBe(initialCatalogRef);
    expect(library.rows).not.toBe(initialRowsRef);
    expect(library.items[0]?.tracking.review).toBe('Remote review');
    const updatedRowsRef = library.rows;

    // Mixed: untracked catalog entry added (200) while tracking stays 304 -> catalog updates, rows ref preserved.
    const secondMovie: CatalogEntry = {
      ...entry,
      id: '8f16f33c-b0d9-4c87-a03f-65b7bb529b01',
      title: 'Second movie'
    };
    catalogTag = 'W/"catalog-2"';
    currentCatalog = [entry, secondMovie];
    await library.refresh(false);
    expect(library.catalog).not.toBe(initialCatalogRef);
    expect(library.catalog).toHaveLength(2);
    expect(library.rows).toBe(updatedRowsRef);
    expect(library.items[0]?.tracking.review).toBe('Remote review');

    // Both 200: tracking catalog-entry overlay applies cleanly on the fresh catalog array.
    const overlaidEntry: CatalogEntry = { ...entry, title: 'Overlaid title' };
    catalogTag = 'W/"catalog-3"';
    trackingTag = 'W/"tracking-3"';
    currentCatalog = [entry, secondMovie];
    currentTracking = [
      { entry: overlaidEntry, tracking: { ...tracking, version: 3, review: 'Overlay check' } }
    ];
    await library.refresh(false);
    expect(library.catalog.find((item) => item.id === entry.id)?.title).toBe('Overlaid title');
    expect(library.items[0]?.tracking.review).toBe('Overlay check');

    const refreshMedia = vi.spyOn(library, 'refreshMedia').mockResolvedValue();
    trackingTag = 'W/"tracking-4"';
    currentTracking = [{ entry: overlaidEntry, tracking: { ...tracking, deleted: true } }];
    await library.refresh();
    expect(library.groups).toEqual([]);
    expect(refreshMedia).not.toHaveBeenCalled();

    trackingTag = 'W/"tracking-5"';
    currentTracking = [{ entry: overlaidEntry, tracking }];
    await library.refresh();
    expect(refreshMedia).toHaveBeenCalledWith(library.groups[0].root);
    const groups = library.groups;
    await library.refresh();
    expect(library.groups).toBe(groups);
  });

  it('rejects an unexpected 304 when no If-None-Match was sent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input);
        if (path === '/api/catalog') return new Response(null, { status: 304 });
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        if (path === '/api/custom-fields') return Response.json({ definitions: [], values: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    await library.refresh(false);
    expect(library.stale).toBe(true);
    expect(library.catalog).toEqual([]);
  });

  it('invalidates stored ETags after local mutations and destroy/account switch', async () => {
    const catalogIfNoneMatch: Array<string | null> = [];
    const trackingIfNoneMatch: Array<string | null> = [];
    const season: CatalogEntry = {
      ...series,
      id: 'fb0b172e-14bf-4512-bf09-47414fda069c',
      format: 'season',
      title: 'Season 1',
      metadata: { parentId: series.id, number: 1, episodeCount: 1, loadedEpisodeNumbers: [1] },
      references: []
    };
    const episode: CatalogEntry = {
      ...series,
      id: '1d25a23d-dcae-43e6-ad02-51d0e32cc832',
      format: 'episode',
      title: 'Episode 1',
      metadata: { parentId: season.id, number: 1, runtime: 30 },
      references: []
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/catalog' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { entry: CatalogEntry };
          return Response.json({ entry: body.entry, library: null });
        }
        if (path === '/api/tracking' && init?.method === 'PUT') {
          const next = JSON.parse(String(init.body)) as Tracking;
          return Response.json({ entry, tracking: { ...next, version: next.version + 1 } });
        }
        if (path === `/api/catalog/tv/${series.id}/seasons/1` && init?.method === 'POST') {
          return Response.json({ season, episodes: [episode] });
        }
        if (path === '/api/catalog') {
          catalogIfNoneMatch.push(headerOf(init, 'If-None-Match'));
          return Response.json([entry, series], { headers: { etag: 'W/"catalog-a"' } });
        }
        if (path === '/api/tracking') {
          trackingIfNoneMatch.push(headerOf(init, 'If-None-Match'));
          return Response.json([{ entry, tracking }], { headers: { etag: 'W/"tracking-a"' } });
        }
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        if (path === '/api/custom-fields') return Response.json({ definitions: [], values: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    await library.refresh(false);
    expect(catalogIfNoneMatch.at(-1)).toBeNull();
    expect(trackingIfNoneMatch.at(-1)).toBeNull();

    // Local tracking write clears both ETags so the next refresh does not send stale If-None-Match.
    await library.saveEntryTracking(
      entry,
      { ...tracking, review: 'Local edit' },
      { base: tracking, tracked: true }
    );
    await library.refresh(false);
    expect(catalogIfNoneMatch.at(-1)).toBeNull();
    expect(trackingIfNoneMatch.at(-1)).toBeNull();

    // Local add() clears catalogEtag.
    await library.add(
      { ...entry, id: '6d8b92f0-95b3-4449-9311-5ff7a4c4b5f1', title: 'Added locally' },
      false
    );
    await library.refresh(false);
    expect(catalogIfNoneMatch.at(-1)).toBeNull();
    expect(trackingIfNoneMatch.at(-1)).toBe('W/"tracking-a"');

    // Local loadSeasonEpisodes() clears catalogEtag.
    await library.loadSeasonEpisodes(series.id, 1);
    await library.refresh(false);
    expect(catalogIfNoneMatch.at(-1)).toBeNull();

    // destroy() clears ETags and a new account instance starts without ETags.
    await library.destroy();
    const other = new Library('user-b');
    await other.refresh(false);
    expect(catalogIfNoneMatch.at(-1)).toBeNull();
    expect(trackingIfNoneMatch.at(-1)).toBeNull();
  });

  it('coalesces overlapping focus events without blocking immediate refresh after server changes', async () => {
    const firstCatalogGate = Promise.withResolvers<Response>();
    const focusCatalogGate = Promise.withResolvers<Response>();
    let catalogCalls = 0;
    let trackingCalls = 0;
    let fieldPrefCalls = 0;
    let review = 'Initial';
    let trackingTag = 'W/"tracking-1"';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/catalog') {
          catalogCalls += 1;
          if (catalogCalls === 1) return firstCatalogGate.promise;
          if (catalogCalls === 2) return focusCatalogGate.promise;
          if (headerOf(init, 'If-None-Match') === 'W/"catalog-1"')
            return new Response(null, { status: 304, headers: { etag: 'W/"catalog-1"' } });
          return Response.json([entry], { headers: { etag: 'W/"catalog-1"' } });
        }
        if (path === '/api/tracking') {
          trackingCalls += 1;
          if (headerOf(init, 'If-None-Match') === trackingTag)
            return new Response(null, { status: 304, headers: { etag: trackingTag } });
          return Response.json([{ entry, tracking: { ...tracking, review } }], {
            headers: { etag: trackingTag }
          });
        }
        if (path === '/api/explorers/fields') {
          fieldPrefCalls += 1;
          return Response.json({ overrides: {} });
        }
        if (path === '/api/explorers/presets?kind=filter') {
          return Response.json({ kind: 'filter', revision: 1, defaultId: null, presets: [] });
        }
        if (path === '/api/explorers/presets?kind=display') {
          return Response.json({ kind: 'display', revision: 1, defaultId: null, presets: [] });
        }
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        if (path === '/api/custom-fields') return Response.json({ definitions: [], values: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    const stop = library.start();
    try {
      expect(catalogCalls).toBe(1);
      expect(trackingCalls).toBe(1);

      // Rapid focus burst while initial start() refresh is still in flight -> coalesced.
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      expect(catalogCalls).toBe(1);
      expect(trackingCalls).toBe(1);

      firstCatalogGate.resolve(Response.json([entry], { headers: { etag: 'W/"catalog-1"' } }));
      await vi.waitFor(() => expect(library.loading).toBe(false));
      expect(library.items[0]?.tracking.review).toBe('Initial');
      const fieldsAfterStart = fieldPrefCalls;

      // Server changes out-of-band; immediate focus refresh picks it up and coalesces rapid duplicates.
      review = 'Updated elsewhere';
      trackingTag = 'W/"tracking-2"';
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('focus'));
      expect(catalogCalls).toBe(2);
      expect(trackingCalls).toBe(2);

      focusCatalogGate.resolve(
        new Response(null, { status: 304, headers: { etag: 'W/"catalog-1"' } })
      );
      await vi.waitFor(() => expect(library.items[0]?.tracking.review).toBe('Updated elsewhere'));
      expect(fieldPrefCalls).toBeLessThanOrEqual(fieldsAfterStart + 1);
    } finally {
      stop();
    }
  });

  it('allows focus refresh immediately after a write supersedes an older in-flight refresh', async () => {
    const staleCatalog = Promise.withResolvers<Response>();
    let catalogCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        if (path === '/api/tracking' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as Tracking;
          return Response.json({ entry, tracking: { ...body, version: body.version + 1 } });
        }
        if (path === '/api/catalog') {
          catalogCalls += 1;
          if (catalogCalls === 2) return staleCatalog.promise;
          return Response.json([entry], { headers: { etag: 'W/"catalog-1"' } });
        }
        if (path === '/api/tracking') {
          return Response.json(
            [{ entry, tracking: { ...tracking, version: 2, review: 'Fresh' } }],
            {
              headers: { etag: 'W/"tracking-2"' }
            }
          );
        }
        if (path === '/api/explorers/fields') return Response.json({ overrides: {} });
        if (path === '/api/explorers/presets?kind=filter')
          return Response.json({ kind: 'filter', revision: 1, defaultId: null, presets: [] });
        if (path === '/api/explorers/presets?kind=display')
          return Response.json({ kind: 'display', revision: 1, defaultId: null, presets: [] });
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        if (path === '/api/custom-fields') return Response.json({ definitions: [], values: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    const stop = library.start();
    try {
      await vi.waitFor(() => expect(library.loading).toBe(false));
      const inFlight = library.refresh(false);
      expect(catalogCalls).toBe(2);

      // A local write supersedes the older in-flight refresh.
      await library.saveEntryTracking(
        entry,
        { ...tracking, review: 'Local' },
        { base: tracking, tracked: true }
      );

      // A focus event arriving before the superseded refresh settles must still start a fresh read.
      window.dispatchEvent(new Event('focus'));
      expect(catalogCalls).toBe(3);
      await vi.waitFor(() => expect(library.items[0]?.tracking.review).toBe('Fresh'));

      staleCatalog.resolve(Response.json([entry], { headers: { etag: 'W/"catalog-stale"' } }));
      await inFlight;
      expect(library.items[0]?.tracking.review).toBe('Fresh');
    } finally {
      stop();
    }
  });

  it('patches customValueRecords incrementally, ignores stale versions, guards inactive state, and supersedes in-flight refreshes while preserving ETags', async () => {
    const fieldId = '33333333-3333-4333-8333-333333333333';
    const staleCustom = Promise.withResolvers<Response>();
    let customCalls = 0;
    const seenCatalogIfNoneMatch: Array<string | null> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input);
        const headers = new Headers(init?.headers);
        if (path === '/api/catalog') {
          const inm = headers.get('If-None-Match');
          seenCatalogIfNoneMatch.push(inm);
          if (inm === 'W/"catalog-1"') {
            return new Response(null, { status: 304, headers: { etag: 'W/"catalog-1"' } });
          }
          return Response.json([entry], { headers: { etag: 'W/"catalog-1"' } });
        }
        if (path === '/api/tracking') {
          if (headers.get('If-None-Match') === 'W/"tracking-1"') {
            return new Response(null, { status: 304, headers: { etag: 'W/"tracking-1"' } });
          }
          return Response.json([{ entry, tracking }], { headers: { etag: 'W/"tracking-1"' } });
        }
        if (path === '/api/custom-fields') {
          customCalls += 1;
          if (customCalls === 2) return staleCustom.promise;
          return Response.json({
            definitions: [],
            values: [{ entryId: entry.id, fieldId, value: 'Initial', version: 0 }]
          });
        }
        if (path === '/api/explorers/fields') return Response.json({ overrides: {} });
        if (path === '/api/explorers/presets?kind=filter')
          return Response.json({ kind: 'filter', revision: 1, defaultId: null, presets: [] });
        if (path === '/api/explorers/presets?kind=display')
          return Response.json({ kind: 'display', revision: 1, defaultId: null, presets: [] });
        if (path === '/api/explorers/layout') return Response.json({ revision: 1, explorers: [] });
        return Response.json([]);
      })
    );

    const library = new Library('user-a');
    const stop = library.start();
    try {
      await vi.waitFor(() => expect(library.loading).toBe(false));
      expect(library.customValues.get(entry.id)?.get(fieldId)).toBe('Initial');

      // Start a refresh that hangs on custom-fields, then apply a confirmed write.
      const inFlight = library.refresh(false);
      expect(
        library.applyCustomFieldValue({
          entryId: entry.id,
          fieldId,
          value: 'Confirmed',
          version: 1
        })
      ).toBe(true);
      expect(library.customValues.get(entry.id)?.get(fieldId)).toBe('Confirmed');

      // Stale receipt replay with older version must not regress the confirmed value.
      expect(
        library.applyCustomFieldValue({
          entryId: entry.id,
          fieldId,
          value: 'Old replay',
          version: 0
        })
      ).toBe(true);
      expect(library.customValues.get(entry.id)?.get(fieldId)).toBe('Confirmed');

      // When the older in-flight refresh settles with stale data, it must not clobber Confirmed.
      staleCustom.resolve(
        Response.json({
          definitions: [],
          values: [{ entryId: entry.id, fieldId, value: 'Stale snapshot', version: 0 }]
        })
      );
      await inFlight;
      expect(library.customValues.get(entry.id)?.get(fieldId)).toBe('Confirmed');

      // Inserting a second field appends without clearing catalog/tracking ETags.
      const secondFieldId = '44444444-4444-4444-8444-444444444444';
      expect(
        library.applyCustomFieldValue({
          entryId: entry.id,
          fieldId: secondFieldId,
          value: 42,
          version: 0
        })
      ).toBe(true);
      expect(library.customValues.get(entry.id)?.get(secondFieldId)).toBe(42);

      await library.refresh(false);
      expect(seenCatalogIfNoneMatch.at(-1)).toBe('W/"catalog-1"');
    } finally {
      stop();
    }

    // Inactive library ignores incremental updates.
    expect(
      library.applyCustomFieldValue({
        entryId: entry.id,
        fieldId,
        value: 'After stop',
        version: 2
      })
    ).toBe(false);
  });
});
