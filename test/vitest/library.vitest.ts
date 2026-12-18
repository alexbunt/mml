import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromMovieEntry, partId, type CatalogEntry } from '../../src/lib/catalog';
import { Library, type Row } from '../../src/lib/library.svelte';
import type { CatalogEntry as LegacyCatalogEntry, Movie as LegacyMovie } from '../../src/lib/movie';
import {
  trackEntry,
  fromMovieTracking,
  newMovie,
  newTracking,
  type LibraryEntry,
  type Tracking
} from '../../src/lib/tracking';

type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;

function makeEntry(overrides: Partial<MovieEntry> = {}): MovieEntry {
  return {
    id: crypto.randomUUID(),
    format: 'movie',
    title: 'Alien',
    year: 1979,
    poster: null,
    overview: 'In space no one can hear you scream.',
    metadata: { runtime: 117 },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '348' }],
    ...overrides
  };
}

function makeLibraryEntry(
  entryOverrides: Partial<MovieEntry> = {},
  trackingOverrides: Partial<Tracking> = {}
): LibraryEntry {
  const entry = makeEntry(entryOverrides);
  const base = trackEntry(entry, 1024);
  return {
    entry,
    tracking: { ...base.tracking, ...trackingOverrides }
  };
}

function seriesEntry(title: string): Extract<CatalogEntry, { format: 'series' }> {
  return {
    id: crypto.randomUUID(),
    format: 'series',
    title,
    year: null,
    poster: null,
    overview: '',
    metadata: {},
    classifications: [],
    references: [],
    editions: []
  };
}

async function makeTvSeason(title: string, tmdbId: number) {
  const series = seriesEntry(title);
  series.references = [{ provider: 'tmdb', mediaType: 'tv', externalId: String(tmdbId) }];
  const season: Extract<CatalogEntry, { format: 'season' }> = {
    ...series,
    id: await partId(series.id, 'season', 1),
    format: 'season',
    title: 'Season 1',
    references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: String(tmdbId * 10) }],
    metadata: { parentId: series.id, number: 1, episodeCount: 1 }
  };
  const episode: Extract<CatalogEntry, { format: 'episode' }> = {
    ...season,
    id: await partId(season.id, 'episode', 1),
    format: 'episode',
    title: 'Pilot',
    references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(tmdbId * 100) }],
    metadata: { parentId: season.id, number: 1, runtime: 42 }
  };
  const loadedSeason = {
    ...season,
    metadata: { ...season.metadata, loadedEpisodeNumbers: [1] }
  };
  return { series, season, loadedSeason, episode };
}

function makeLegacyMovie(overrides: Partial<LegacyMovie> = {}): LegacyMovie {
  return {
    ...newMovie(
      {
        title: 'Alien',
        year: 1979,
        tmdbId: 348,
        poster: null,
        overview: 'In space no one can hear you scream.',
        runtime: 117
      },
      1024
    ),
    ...overrides
  };
}

function legacyEntryFrom({
  id,
  title,
  year,
  tmdbId,
  poster,
  overview,
  runtime
}: LegacyMovie): LegacyCatalogEntry {
  return { id, title, year, tmdbId, poster, overview, runtime };
}

function snapshot(
  input: RequestInfo | URL,
  items: LibraryEntry[],
  extraCatalog: CatalogEntry[] = []
) {
  if (String(input) === '/api/catalog') {
    const map = new Map<string, CatalogEntry>();
    for (const item of items) map.set(item.entry.id, item.entry);
    for (const entry of extraCatalog) map.set(entry.id, entry);
    return Response.json([...map.values()]);
  }
  return Response.json(items);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
}

describe('Library sync engine & offline store', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  function createLibrary(owner = `user-${crypto.randomUUID()}`) {
    const lib = new Library(owner);
    const stop = lib.start();
    cleanups.push(async () => {
      await vi.waitFor(() => expect(lib.syncing).toBe(false));
      stop();
      await lib.destroy();
    });
    return { lib, owner, stop };
  }

  function captureCatchupTimers() {
    const scheduled: Array<{ delay: number; run: () => Promise<void> }> = [];
    const realSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number' && delay >= 1500 && typeof fn === 'function') {
        scheduled.push({ delay, run: async () => void (await fn(...args)) });
        return 900000 + scheduled.length;
      }
      return realSetTimeout(fn, delay, ...args);
    }) as typeof window.setTimeout);
    return scheduled;
  }

  beforeEach(() => {
    setOnline(true);
    localStorage.clear();
    fetchSpy = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
    vi.unstubAllGlobals();
    setOnline(true);
    localStorage.clear();
  });

  it('rebases edits before sync, during POST, and during PUT onto a canonical membership', async () => {
    setOnline(false);
    const { lib } = createLibrary();
    const entry = makeEntry({ title: 'Dune' });
    const serverItem = makeLibraryEntry(
      { ...entry, id: crypto.randomUUID(), title: 'Dune (canonical)' },
      { version: 3, priority: 'high', queueOrder: 42 }
    );
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.items).toHaveLength(1));
    await lib.save({ ...lib.items[0].tracking, notes: 'offline edit' });
    await vi.waitFor(() => expect(lib.items[0].tracking.notes).toBe('offline edit'));
    expect(lib.items[0].entry.title).toBe(entry.title);
    expect(lib.pending).toHaveLength(1);

    const postStarted = deferred<void>();
    const postResponse = deferred<Response>();
    const firstPutStarted = deferred<void>();
    const firstPutResponse = deferred<Response>();
    const putPayloads: Tracking[] = [];
    const putKeys: Array<string | null> = [];
    let server = serverItem;

    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/catalog' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ entry, track: true });
        postStarted.resolve();
        return postResponse.promise;
      }
      if (String(input) === '/api/tracking' && init?.method === 'PUT') {
        const body: Tracking = JSON.parse(String(init.body));
        putPayloads.push(body);
        putKeys.push(new Headers(init.headers).get('Idempotency-Key'));
        server = { entry: server.entry, tracking: { ...body, version: body.version + 1 } };
        if (putPayloads.length === 1) {
          firstPutStarted.resolve();
          return firstPutResponse.promise;
        }
        return Response.json(server);
      }
      return snapshot(input, [server]);
    });

    setOnline(true);
    const syncing = lib.sync();
    await postStarted.promise;
    await lib.save({ ...lib.items[0].tracking, favourite: true });
    await vi.waitFor(() => expect(lib.items[0].tracking.favourite).toBe(true));
    expect(lib.pending).toHaveLength(1);
    postResponse.resolve(Response.json({ entry: serverItem.entry, library: serverItem }));

    await firstPutStarted.promise;
    await vi.waitFor(() =>
      expect(lib.items.map((item) => item.entry.id)).toEqual([serverItem.entry.id])
    );
    await lib.save({ ...lib.items[0].tracking, notes: 'edit during PUT' });
    firstPutResponse.resolve(Response.json(server));

    await syncing;
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));
    expect(putPayloads).toEqual([
      expect.objectContaining({
        entryId: serverItem.entry.id,
        version: 3,
        notes: 'offline edit',
        favourite: true,
        priority: 'high',
        queueOrder: 42
      }),
      expect.objectContaining({
        entryId: serverItem.entry.id,
        version: 4,
        notes: 'edit during PUT'
      })
    ]);
    expect(putKeys[0]).not.toBe(putKeys[1]);
    expect(lib.catalog).toEqual([serverItem.entry]);
    expect(lib.items).toEqual([server]);
  });

  it('keeps a catalog-only add offline across reload without creating personal tracking', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const entry = makeEntry({ references: [] });
    await lib.add(entry, false);
    await vi.waitFor(() => expect(lib.catalog).toEqual([entry]));
    expect(lib.pending).toHaveLength(1);
    expect(lib.items).toEqual([]);
    await expect(lib.save(trackEntry(entry, 1).tracking)).rejects.toThrow(
      'This movie is not in your library.'
    );
    stop();

    const { lib: otherOwner } = createLibrary();
    await vi.waitFor(() => expect(otherOwner.loading).toBe(false));
    expect(otherOwner.catalog).toEqual([]);
    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.catalog).toEqual([entry]));
    expect(reloaded.pending).toHaveLength(1);

    const writes: unknown[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method) {
        writes.push([String(input), init.method, JSON.parse(String(init.body))]);
        return Response.json({ entry, library: null });
      }
      return Response.json(String(input) === '/api/catalog' ? [entry] : []);
    });
    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(0));
    expect(writes).toEqual([['/api/catalog', 'POST', { entry, track: false }]]);
    expect(reloaded.catalog).toEqual([entry]);
    expect(reloaded.items).toEqual([]);
  });

  it('reconnects a reloaded episode under remapped provider parents without tracking the parents', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const series = seriesEntry('The Expanse');
    series.references = [{ provider: 'tmdb', mediaType: 'tv', externalId: '63639' }];
    const season = {
      ...seriesEntry('Season 1'),
      format: 'season',
      references: [{ provider: 'tmdb', mediaType: 'season', externalId: '63639:1' }],
      metadata: { parentId: series.id, number: 1 }
    } satisfies CatalogEntry;
    const localSeasonId = await partId(series.id, 'season', 1);
    const episode = {
      ...seriesEntry('Dulcinea'),
      format: 'episode',
      metadata: { parentId: localSeasonId, number: 1, runtime: 45 }
    } satisfies CatalogEntry;
    const localEpisodeId = await partId(localSeasonId, 'episode', 1);

    await lib.add(series, false);
    await lib.add(season, false);
    const { lib: secondTab, stop: closeSecondTab } = createLibrary(owner);
    await Promise.all([
      lib.add(episode, true),
      secondTab.add({ ...episode, id: crypto.randomUUID() }, true)
    ]);
    closeSecondTab();
    await vi.waitFor(() =>
      expect(lib.groups).toMatchObject([
        {
          root: series,
          items: [{ entry: { id: localEpisodeId }, tracking: { entryId: localEpisodeId } }]
        }
      ])
    );
    await lib.save({
      ...lib.items[0].tracking,
      status: 'in-progress',
      progress: { format: 'episode', minutes: 18 },
      notes: 'saved offline'
    });
    stop();

    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => {
      expect(reloaded.items[0]?.tracking.notes).toBe('saved offline');
      expect(reloaded.pending).toHaveLength(3);
    });
    expect(reloaded.groups).toEqual([{ root: series, items: reloaded.items }]);
    expect(fetchSpy).not.toHaveBeenCalled();

    const canonicalSeries = { ...series, id: crypto.randomUUID() };
    const canonicalSeason = {
      ...season,
      id: await partId(canonicalSeries.id, 'season', 1),
      metadata: { ...season.metadata, parentId: canonicalSeries.id }
    };
    const canonicalEpisode = {
      ...episode,
      id: await partId(canonicalSeason.id, 'episode', 1),
      metadata: { ...episode.metadata, parentId: canonicalSeason.id }
    };
    const entries = {
      series: canonicalSeries,
      season: canonicalSeason,
      episode: canonicalEpisode
    };
    let serverItem = trackEntry(canonicalEpisode, 1024);
    serverItem.tracking.version = 1;
    const posts: Array<{ entry: CatalogEntry; track: boolean }> = [];
    const puts: Tracking[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body: (typeof posts)[number] = JSON.parse(String(init.body));
        posts.push(body);
        if (!(body.entry.format in entries))
          throw new Error(`Unexpected format: ${body.entry.format}`);
        const canonical = entries[body.entry.format as keyof typeof entries];
        return Response.json({ entry: canonical, library: body.track ? serverItem : null });
      }
      if (path === '/api/tracking' && init?.method === 'PUT') {
        const body: Tracking = JSON.parse(String(init.body));
        puts.push(body);
        serverItem = { entry: canonicalEpisode, tracking: { ...body, version: 2 } };
        return Response.json(serverItem);
      }
      if (!init?.method) return snapshot(input, [serverItem], [canonicalSeries, canonicalSeason]);
      throw new Error(`Unexpected request: ${init.method} ${path}`);
    });

    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toEqual([]));
    expect(posts).toEqual([
      { entry: series, track: false },
      { entry: canonicalSeason, track: false },
      { entry: canonicalEpisode, track: true }
    ]);
    expect(puts).toEqual([
      expect.objectContaining({
        entryId: canonicalEpisode.id,
        version: 1,
        status: 'in-progress',
        progress: { format: 'episode', minutes: 18 },
        notes: 'saved offline'
      })
    ]);
    expect(reloaded.catalog.map(({ id }) => id).sort()).toEqual(
      Object.values(entries)
        .map(({ id }) => id)
        .sort()
    );
    expect(reloaded.items).toEqual([serverItem]);
    expect(reloaded.groups).toEqual([{ root: canonicalSeries, items: [serverItem] }]);
  });

  it('groups a tracked chapter added to a volume offline without changing its Tracking', async () => {
    const series = seriesEntry('Collected comics');
    const volume = {
      ...seriesEntry('Volume 1'),
      id: await partId(series.id, 'volume', 1),
      format: 'volume',
      metadata: { parentId: series.id, number: 1 }
    } satisfies CatalogEntry;
    const chapter = {
      ...seriesEntry('Chapter 3'),
      id: await partId(series.id, 'chapter', 3),
      format: 'chapter',
      metadata: { parentId: series.id, number: 3, pages: 36 }
    } satisfies CatalogEntry;
    const grouped = { ...chapter, metadata: { ...chapter.metadata, volumeId: volume.id } };
    const tracked = trackEntry(chapter, 1024);
    const tracking: Tracking = {
      ...tracked.tracking,
      version: 2,
      status: 'in-progress',
      progress: { format: 'chapter', pages: 16 },
      rating: 8,
      history: [{ started: '2026-04-10', finished: null }]
    };
    const parent = trackEntry(series, 1);
    parent.tracking.progress = { format: 'series', percentage: 12 };
    parent.tracking.status = 'on-hold';
    parent.tracking.updatedAt = '2026-01-01T00:00:00.000Z';
    tracking.updatedAt = '2026-04-10T00:00:00.000Z';
    let serverItem = { entry: chapter as CatalogEntry, tracking };
    const posts: Array<{ entry: CatalogEntry; track: boolean }> = [];
    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/catalog' && init?.method === 'POST') {
        const body: (typeof posts)[number] = JSON.parse(String(init.body));
        posts.push(body);
        if (body.entry.format === 'chapter') serverItem = { entry: grouped, tracking };
        const entry = body.entry.format === 'volume' ? volume : grouped;
        return Response.json({ entry, library: null });
      }
      if (!init?.method) return snapshot(input, [serverItem, parent], posts.length ? [volume] : []);
      throw new Error(`Unexpected request: ${init.method} ${input}`);
    });

    const { lib, owner, stop } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.groups).toEqual([{ root: series, items: [serverItem, parent] }]);
      expect(lib.syncing).toBe(false);
    });
    setOnline(false);
    await lib.add({ ...volume, id: crypto.randomUUID() }, false);
    await lib.add({ ...grouped, id: crypto.randomUUID() }, false);
    const expected = [{ entry: grouped, tracking }, parent];
    await vi.waitFor(() => {
      expect(lib.groups).toEqual([{ root: series, items: expected }]);
      expect(lib.pending).toHaveLength(2);
    });
    stop();

    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.groups).toEqual([{ root: series, items: expected }]));
    expect(reloaded.items).toEqual(expected);
    expect(posts).toEqual([]);

    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toEqual([]));
    expect(posts).toEqual([
      { entry: volume, track: false },
      { entry: grouped, track: false }
    ]);
    expect(reloaded.groups).toEqual([{ root: series, items: expected }]);
    expect(reloaded.items).toEqual(expected);
    expect(reloaded.catalog).toContainEqual(volume);
  });

  it('reloads and retries owned Editions without leaking between accounts or dropping a newer edit', async () => {
    const first = { id: crypto.randomUUID(), title: 'Theatrical cut' };
    const second = { id: crypto.randomUUID(), title: 'Director’s cut' };
    const item = makeLibraryEntry(
      { editions: [first, second] },
      {
        version: 3,
        rating: 8,
        progress: { format: 'movie', minutes: 26 },
        history: [{ started: '2026-04-10', finished: null }]
      }
    );
    const owner = `owner-${crypto.randomUUID()}`;
    const other = `other-${crypto.randomUUID()}`;
    const remote = new Map([
      [owner, new Set<string>()],
      [other, new Set([first.id])]
    ]);
    const gets: Array<{ user: string; owned: string[] }> = [];
    const puts: Array<{ user: string; key: string | null; editionId: string; owned: boolean }> = [];
    const releaseRetry = deferred<void>();
    const retryStarted = deferred<void>();
    fetchSpy.mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      const user = headers.get('X-MML-User')!;
      const ownedIds = remote.get(user)!;
      if (String(input) === '/api/ownership') {
        if (!init?.method || init.method === 'GET') {
          const owned = [...ownedIds];
          gets.push({ user, owned });
          return Response.json(owned);
        }
        if (init.method === 'PUT') {
          const body: { editionId: string; owned: boolean } = JSON.parse(String(init.body));
          puts.push({ user, key: headers.get('Idempotency-Key'), ...body });
          if (body.owned) ownedIds.add(body.editionId);
          else ownedIds.delete(body.editionId);
          if (puts.length === 1) throw new TypeError('Lost response after commit');
          if (body.editionId === first.id && body.owned) {
            retryStarted.resolve();
            await releaseRetry.promise;
          }
          return Response.json({ editionId: body.editionId, owned: ownedIds.has(body.editionId) });
        }
      }
      if (!init?.method) return snapshot(input, user === owner ? [item] : [], [item.entry]);
      throw new Error(`Unexpected request: ${init.method} ${input}`);
    });

    const { lib, stop } = createLibrary(owner);
    await vi.waitFor(() => {
      expect(gets).toContainEqual({ user: owner, owned: [] });
      expect(lib.items).toEqual([item]);
      expect(lib.syncing).toBe(false);
    });
    expect(lib.ownedEditionIds).toEqual(new Set());
    setOnline(false);
    await lib.setOwned(first.id, true);
    await vi.waitFor(() => expect(lib.ownedEditionIds).toEqual(new Set([first.id])));
    expect(puts).toEqual([]);

    setOnline(true);
    await lib.sync();
    expect(lib.warning).toContain('Local edits are kept');
    expect(puts).toEqual([
      { user: owner, key: expect.any(String), editionId: first.id, owned: true }
    ]);
    setOnline(false);
    stop();

    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.ownedEditionIds).toEqual(new Set([first.id])));
    expect(reloaded.pending).toHaveLength(1);
    await reloaded.setOwned(second.id, true);
    await vi.waitFor(() =>
      expect(reloaded.ownedEditionIds).toEqual(new Set([first.id, second.id]))
    );

    const { lib: otherLibrary } = createLibrary(other);
    await vi.waitFor(() => expect(otherLibrary.loading).toBe(false));
    expect(otherLibrary.ownedEditionIds).toEqual(new Set());

    setOnline(true);
    const syncing = reloaded.sync();
    try {
      await Promise.race([retryStarted.promise, syncing]);
      expect(puts.filter(({ editionId }) => editionId === first.id)).toEqual([puts[0], puts[0]]);
      await reloaded.setOwned(first.id, false);
      await vi.waitFor(() => expect(reloaded.ownedEditionIds).toEqual(new Set([second.id])));
    } finally {
      releaseRetry.resolve();
      await syncing;
    }

    await vi.waitFor(() => expect(reloaded.pending).toEqual([]));
    expect(puts.filter(({ editionId }) => editionId === first.id)).toEqual([
      puts[0],
      puts[0],
      { user: owner, key: expect.any(String), editionId: first.id, owned: false }
    ]);
    expect(puts.filter(({ editionId }) => editionId === first.id)[2].key).not.toBe(puts[0].key);
    expect(puts.filter(({ editionId }) => editionId === second.id)).toEqual([
      { user: owner, key: expect.any(String), editionId: second.id, owned: true }
    ]);
    await vi.waitFor(() => expect(gets).toContainEqual({ user: owner, owned: [second.id] }));
    expect(reloaded.ownedEditionIds).toEqual(new Set([second.id]));
    expect(reloaded.groups).toEqual([{ root: item.entry, items: [item] }]);

    await otherLibrary.sync();
    await vi.waitFor(() => expect(otherLibrary.ownedEditionIds).toEqual(new Set([first.id])));
    expect(gets).toContainEqual({ user: other, owned: [first.id] });
    await otherLibrary.setOwned(second.id, true);
    await vi.waitFor(() => {
      expect(otherLibrary.ownedEditionIds).toEqual(new Set([first.id, second.id]));
      expect(gets).toContainEqual({ user: other, owned: [first.id, second.id] });
      expect(puts).toContainEqual({
        user: other,
        key: expect.any(String),
        editionId: second.id,
        owned: true
      });
    });
    expect(otherLibrary.items).toEqual([]);
    expect(otherLibrary.groups).toEqual([]);
    expect(reloaded.ownedEditionIds).toEqual(new Set([second.id]));
  });

  it('keeps ownership pending until an Edition queued during a catalog pull is published', async () => {
    const known = makeEntry({ editions: [{ id: crypto.randomUUID(), title: 'Original' }] });
    const edition = { id: crypto.randomUUID(), title: 'Restored' };
    const draft = makeEntry({ references: [], editions: [edition] });
    const catalog = [known];
    const owned = new Set<string>();
    const writes: unknown[] = [];
    const releasePull = deferred<void>();
    const releasePost = deferred<void>();
    let holdPull = false;
    let pulling = false;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        await releasePost.promise;
        catalog.push(body.entry);
        return Response.json({ entry: body.entry, library: null });
      }
      if (path === '/api/ownership' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        if (!catalog.some((entry) => entry.editions?.some(({ id }) => id === body.editionId)))
          return new Response(null, { status: 404 });
        if (body.owned) owned.add(body.editionId);
        return Response.json(body);
      }
      if (path === '/api/catalog' && holdPull) {
        pulling = true;
        await releasePull.promise;
      }
      if (path === '/api/ownership') return Response.json([...owned]);
      return snapshot(input, [], catalog);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.catalog).toEqual([known]);
      expect(lib.syncing).toBe(false);
    });
    holdPull = true;
    const syncing = lib.sync();
    const post = { entry: draft, track: false };
    try {
      await vi.waitFor(() => expect(pulling).toBe(true));
      await lib.add(draft, false);
      await lib.setOwned(edition.id, true);
      releasePull.resolve();
      await vi.waitFor(() => {
        expect(writes).toEqual([post]);
        expect(lib.pending).toContainEqual(
          expect.objectContaining({ editionId: edition.id, owned: true })
        );
        expect(lib.ownedEditionIds).toEqual(new Set([edition.id]));
      });
    } finally {
      releasePull.resolve();
      releasePost.resolve();
      await syncing;
    }
    await vi.waitFor(() => {
      expect(writes).toEqual([post, { editionId: edition.id, owned: true }]);
      expect(lib.syncing).toBe(false);
      expect(lib.pending).toEqual([]);
      expect(lib.ownedEditionIds).toEqual(new Set([edition.id]));
    });
  });

  it('does not read Ownership when there are no Editions', async () => {
    const item = makeLibraryEntry();
    fetchSpy.mockImplementation(async (input) => snapshot(input, [item]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.loading).toBe(false));
    await lib.sync();
    await vi.waitFor(() => expect(lib.syncing).toBe(false));
    expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual(
      expect.arrayContaining(['/api/catalog', '/api/tracking'])
    );
    expect(fetchSpy.mock.calls.some(([input]) => String(input) === '/api/ownership')).toBe(false);
    expect(lib.ownedEditionIds).toEqual(new Set());
  });

  it('clears orphaned ownership on catalog discard and recovers from 404 ownership rejection', async () => {
    const existingEdition = { id: crypto.randomUUID(), title: 'Original release' };
    const existing = makeEntry({ editions: [existingEdition] });
    const rejectedEdition = { id: crypto.randomUUID(), title: 'Conflicting release' };
    const rejectedEntry = makeEntry({ references: [], editions: [rejectedEdition] });
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog' && init?.method === 'POST') {
        return Response.json({ message: 'Catalog conflict.' }, { status: 409 });
      }
      if (path === '/api/ownership' && init?.method === 'PUT') {
        return Response.json({ message: 'Edition not found.' }, { status: 404 });
      }
      if (path === '/api/ownership') return Response.json([]);
      return snapshot(input, [], [existing]);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.catalog).toEqual([existing]);
      expect(lib.syncing).toBe(false);
    });

    setOnline(false);
    await lib.add(rejectedEntry, false);
    await lib.setOwned(rejectedEdition.id, true);
    await lib.setOwned(existingEdition.id, true);
    await vi.waitFor(() =>
      expect(lib.ownedEditionIds).toEqual(new Set([rejectedEdition.id, existingEdition.id]))
    );

    setOnline(true);
    await lib.sync();
    await vi.waitFor(() => {
      expect(lib.catalogErrors).toHaveLength(1);
      expect(lib.syncing).toBe(false);
    });
    // 404-rejected ownership cleared without deadlocking sync; unconfirmed op edition stays until discard.
    expect(lib.warning).toBe('');
    expect(lib.ownedEditionIds).toEqual(new Set([rejectedEdition.id]));

    await lib.discardCatalog(lib.catalogErrors[0].key);
    await vi.waitFor(() => {
      expect(lib.pending).toEqual([]);
      expect(lib.syncing).toBe(false);
    });
    expect(lib.warning).toBe('');
    expect(lib.ownedEditionIds).toEqual(new Set());
  });

  it('keeps an offline-readded series grouped with its tracked parts under one root', async () => {
    const series = seriesEntry('Ongoing serial');
    const chapter: CatalogEntry = {
      ...seriesEntry('Chapter 1'),
      id: await partId(series.id, 'chapter', 1),
      format: 'chapter',
      metadata: { parentId: series.id, number: 1 }
    };
    const trackedSeries = trackEntry(series, 1);
    trackedSeries.tracking.version = 1;
    const trackedChapter = trackEntry(chapter, 2);
    trackedChapter.tracking.version = 1;
    fetchSpy.mockImplementation(async (input) =>
      snapshot(input, [trackedSeries, trackedChapter], [series, chapter])
    );

    const { lib } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.groups).toHaveLength(1);
      expect(lib.syncing).toBe(false);
    });

    setOnline(false);
    await lib.save({ ...trackedSeries.tracking, deleted: true });
    await lib.add(series, true);
    await vi.waitFor(() => expect(lib.items).toHaveLength(2));
    expect(lib.groups).toHaveLength(1);
    expect(lib.groups[0].root).toEqual(series);
    expect(lib.groups[0].items.map(({ entry }) => entry.format).sort()).toEqual([
      'chapter',
      'series'
    ]);
  });

  it('reuses an exact pending reference without merging manual entries or changing Tracking', async () => {
    const queued = makeLibraryEntry({}, { status: 'queued', queueOrder: 42, version: 1 });
    fetchSpy.mockImplementation(async (input) => snapshot(input, [queued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.catalog).toEqual([queued.entry]));
    setOnline(false);
    const first = makeEntry({
      title: 'Arrival',
      year: 2016,
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '329865' }]
    });
    const manual = { ...first, id: crypto.randomUUID(), references: [] };
    const otherManual = { ...manual, id: crypto.randomUUID() };
    await lib.add(first, false);
    await lib.add({ ...first, id: crypto.randomUUID() }, false);
    await lib.add(manual, false);
    await lib.add(otherManual, false);
    await expect(lib.add({ ...first, id: queued.entry.id }, true)).rejects.toThrow(
      'Merge conflict'
    );
    await expect(lib.add({ ...first, id: manual.id }, true)).rejects.toThrow('Merge conflict');

    await vi.waitFor(() => {
      expect(lib.catalog).toHaveLength(4);
      expect(lib.catalog).toEqual(
        expect.arrayContaining([queued.entry, first, manual, otherManual])
      );
      expect(lib.pending).toHaveLength(3);
      expect(lib.items).toEqual([queued]);
    });
  });

  it('replays a lost catalog acknowledgement across reload with the same key and provider identity', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const draft = makeEntry({ title: 'Offline title' });
    const server = makeLibraryEntry(
      { references: draft.references },
      { version: 1, queueOrder: 42 }
    );
    await lib.add(draft, true);
    await vi.waitFor(() => expect(lib.catalog).toEqual([draft]));
    const posts = new Map<string | null, string>();
    const replayed: Array<string | null> = [];
    const puts: Tracking[] = [];
    let saved = server;
    fetchSpy.mockImplementation(async (input, init) => {
      const key = new Headers(init?.headers).get('Idempotency-Key');
      if (init?.method === 'POST') {
        const body = String(init.body);
        if (!posts.size) {
          posts.set(key, body);
          throw new TypeError('Lost response after commit');
        }
        expect(posts.get(key)).toBe(body);
        replayed.push(key);
        return Response.json({ entry: server.entry, library: server });
      }
      if (init?.method === 'PUT') {
        const body: Tracking = JSON.parse(String(init.body));
        puts.push(body);
        saved = { entry: server.entry, tracking: { ...body, version: 2 } };
        return Response.json(saved);
      }
      return snapshot(input, [saved]);
    });

    setOnline(true);
    await lib.sync();
    expect(lib.warning).toContain('Local edits are kept');
    setOnline(false);
    stop();
    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.catalog).toEqual([draft]));
    await reloaded.add({ ...draft, id: crypto.randomUUID() }, true);
    await reloaded.save({
      ...reloaded.items[0].tracking,
      notes: 'changed after lost acknowledgement'
    });
    await vi.waitFor(() =>
      expect(reloaded.items[0].tracking.notes).toBe('changed after lost acknowledgement')
    );
    expect(reloaded.pending).toHaveLength(1);

    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(0));
    const [originalKey] = posts.keys();
    expect(originalKey).toBeTruthy();
    expect(replayed).toEqual([originalKey]);
    expect(puts).toEqual([
      expect.objectContaining({
        entryId: server.entry.id,
        version: 1,
        queueOrder: 42,
        notes: 'changed after lost acknowledgement'
      })
    ]);
    expect(reloaded.catalog).toEqual([server.entry]);
    expect(reloaded.items).toEqual([saved]);
  });

  it.each(['unedited', 'Use server', 'Keep local'])(
    'settles a lost collect acknowledgement after remote deletion: %s',
    async (resolution) => {
      const draft = makeEntry({ title: 'Offline title' });
      const membership = makeLibraryEntry(
        resolution === 'unedited'
          ? { references: draft.references }
          : {
              id: draft.id,
              references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '123' }]
            },
        { version: 1 }
      );
      const canonical = membership.entry;
      const tombstone: LibraryEntry = {
        entry: canonical,
        tracking: { ...membership.tracking, version: 2, deleted: true }
      };
      const recollected: LibraryEntry = {
        entry: canonical,
        tracking: { ...membership.tracking, version: 3, deleted: false }
      };
      const unrelated = makeLibraryEntry(
        {
          title: 'Arrival',
          references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '329865' }]
        },
        { version: 1 }
      );
      const notes = 'edited after the lost acknowledgement';
      const writes: Array<[string, string, string | null, unknown]> = [];
      let collectKey: string | null = null;
      let serverItem: LibraryEntry | undefined;
      let otherItem: LibraryEntry | undefined;

      fetchSpy.mockImplementation(async (input, init) => {
        const path = String(input);
        if (!init?.method) {
          return snapshot(
            input,
            [serverItem, otherItem].filter((item): item is LibraryEntry => item !== undefined)
          );
        }

        const key = new Headers(init.headers).get('Idempotency-Key');
        const body = JSON.parse(String(init.body));
        writes.push([path, init.method, key, body]);
        if (path === '/api/catalog' && init.method === 'POST') {
          if (body.entry.id === unrelated.entry.id) {
            otherItem = unrelated;
            return Response.json({ entry: unrelated.entry, library: otherItem });
          }
          if (!serverItem) {
            collectKey = key;
            serverItem = membership;
            throw new TypeError('Lost response after commit');
          }
          if (key === collectKey) return Response.json({ entry: canonical, library: null });
          serverItem = recollected;
          return Response.json({ entry: canonical, library: serverItem });
        }
        if (path === '/api/tracking' && init.method === 'PUT') {
          if (
            !serverItem ||
            serverItem.tracking.deleted ||
            body.version !== serverItem.tracking.version
          )
            return Response.json(serverItem, { status: 409 });
          serverItem = {
            entry: serverItem.entry,
            tracking: { ...body, version: body.version + 1 }
          };
          return Response.json(serverItem);
        }
        throw new Error(`Unexpected request: ${init.method} ${path}`);
      });

      setOnline(false);
      const { lib, owner, stop } = createLibrary();
      await lib.add(draft, true);
      await vi.waitFor(() => expect(lib.items[0]?.entry.id).toBe(draft.id));
      setOnline(true);
      await lib.sync();
      expect(lib.warning).toContain('Local edits are kept');
      expect(collectKey).toBeTruthy();
      const collect = ['/api/catalog', 'POST', collectKey, { entry: draft, track: true }];
      expect(writes).toEqual([collect]);

      serverItem = tombstone;
      setOnline(false);
      if (resolution !== 'unedited') await lib.save({ ...lib.items[0].tracking, notes });
      await lib.add(unrelated.entry, true);
      setOnline(true);
      await lib.sync();
      await vi.waitFor(() => {
        expect(lib.catalog).toHaveLength(2);
        expect(lib.catalog).toContainEqual(canonical);
        expect(lib.items).toContainEqual(unrelated);
      });
      expect(lib.warning).toBe('');
      expect(lib.catalogErrors).toEqual([]);
      expect(writes).toHaveLength(3);
      expect(writes.filter(([, , key]) => key === collectKey)).toEqual([collect, collect]);
      expect(writes).toContainEqual([
        '/api/catalog',
        'POST',
        expect.any(String),
        { entry: unrelated.entry, track: true }
      ]);
      expect(lib.rows).toContainEqual(
        expect.objectContaining(
          resolution === 'unedited'
            ? { tracking: tombstone.tracking }
            : { conflict: expect.objectContaining({ deleted: true }) }
        )
      );

      if (resolution === 'unedited') {
        const remote = makeLibraryEntry(
          {
            title: 'Contact',
            references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '686' }]
          },
          { version: 1 }
        );
        const fetchFromServer = fetchSpy.getMockImplementation()!;
        fetchSpy.mockImplementation(async (input, init) =>
          init?.method
            ? fetchFromServer(input, init)
            : snapshot(input, [tombstone, unrelated, remote])
        );
        await lib.sync();
        await vi.waitFor(() => expect(lib.items).toContainEqual(remote));
        expect(lib.items).toHaveLength(2);
        expect(lib.pending).toEqual([]);
        expect(lib.warning).toBe('');
        expect(writes).toHaveLength(3);
        return;
      }

      expect(lib.pending).toHaveLength(1);
      expect(lib.pendingRows).toMatchObject([
        {
          entry: canonical,
          tracking: { notes },
          conflict: { entryId: canonical.id, deleted: true }
        }
      ]);

      setOnline(false);
      stop();
      const { lib: reloaded } = createLibrary(owner);
      await vi.waitFor(() => expect(reloaded.pendingRows).toHaveLength(1));
      setOnline(true);
      await reloaded.sync();
      expect(writes).toHaveLength(3);
      expect(reloaded.warning).toBe('');
      expect(reloaded.pendingRows).toMatchObject([
        { tracking: { notes }, conflict: { deleted: true } }
      ]);
      const [conflict] = reloaded.pendingRows;

      if (resolution === 'Use server') {
        await reloaded.discard(conflict);
        await vi.waitFor(() => {
          expect(reloaded.syncing).toBe(false);
          expect(reloaded.pending).toEqual([]);
          expect(reloaded.items).toEqual([unrelated]);
        });
        expect(writes).toHaveLength(3);
      } else {
        await reloaded.save(conflict.tracking, true);
        await vi.waitFor(() => {
          expect(reloaded.syncing).toBe(false);
          expect(reloaded.pending).toEqual([]);
          expect(reloaded.items).toContainEqual({
            entry: canonical,
            tracking: {
              ...recollected.tracking,
              version: 4,
              notes,
              updatedAt: expect.any(String)
            }
          });
        });
        expect(writes.slice(3)).toEqual([
          ['/api/catalog', 'POST', expect.any(String), { entry: canonical, track: true }],
          [
            '/api/tracking',
            'PUT',
            expect.any(String),
            expect.objectContaining({
              entryId: canonical.id,
              version: recollected.tracking.version,
              deleted: false,
              notes
            })
          ]
        ]);
        expect(writes[3][2]).not.toBe(collectKey);
      }
      expect(reloaded.warning).toBe('');
    }
  );

  it('handles 409 conflicts, blocks edits/reorders until resolved, and supports Keep local and Use server', async () => {
    const baseItem = makeLibraryEntry(
      { title: 'Arrival' },
      { version: 1, status: 'queued', queueOrder: 1024, notes: 'base' }
    );
    const otherQueued = makeLibraryEntry(
      {
        title: 'Contact',
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '686' }]
      },
      { version: 1, status: 'queued', queueOrder: 2048 }
    );
    const serverConflict: LibraryEntry = {
      entry: baseItem.entry,
      tracking: { ...baseItem.tracking, version: 2, notes: 'edited on phone' }
    };

    fetchSpy.mockImplementation(async (input) => snapshot(input, [baseItem, otherQueued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.items).toHaveLength(2));

    // Local edit hits 409 conflict on push.
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return Response.json(serverConflict, { status: 409 });
      return snapshot(input, [serverConflict, otherQueued]);
    });

    await lib.save({ ...baseItem.tracking, notes: 'edited on laptop' });
    await vi.waitFor(() =>
      expect(lib.rows.find((r) => r.entryId === baseItem.entry.id)?.conflict).toEqual(
        serverConflict.tracking
      )
    );

    const conflictedRow = lib.rows.find((r) => r.entryId === baseItem.entry.id)!;
    // Normal save() and moveQueue() are blocked while conflict exists.
    await expect(lib.save({ ...conflictedRow.tracking, notes: 'another edit' })).rejects.toThrow(
      'Resolve the sync conflict before editing this movie.'
    );
    await expect(lib.moveQueue(baseItem.entry.id, 1)).rejects.toThrow(
      'Resolve the sync conflict before reordering this movie.'
    );

    // "Keep local" (save with resolve = true) rebases to conflict version and pushes cleanly.
    const pushed: Tracking[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Tracking;
        pushed.push(body);
        return Response.json({
          entry: baseItem.entry,
          tracking: { ...body, version: body.version + 1 }
        });
      }
      return snapshot(input, [
        { entry: baseItem.entry, tracking: { ...pushed[0], version: 3 } },
        otherQueued
      ]);
    });

    await lib.save(conflictedRow.tracking, true);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));

    expect(pushed).toHaveLength(1);
    expect(pushed[0].version).toBe(2);
    expect(pushed[0].notes).toBe('edited on laptop');
    expect(lib.rows.find((r) => r.entryId === baseItem.entry.id)?.conflict).toBeUndefined();
    expect(lib.items.find((m) => m.entry.id === baseItem.entry.id)?.tracking.version).toBe(3);

    // Trigger another 409 conflict, then test "Use server" via discard(row).
    const serverV4: LibraryEntry = {
      entry: baseItem.entry,
      tracking: {
        ...lib.items.find((m) => m.entry.id === baseItem.entry.id)!.tracking,
        version: 4,
        notes: 'server wins'
      }
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return Response.json(serverV4, { status: 409 });
      return snapshot(input, [serverV4, otherQueued]);
    });

    await lib.save({
      ...lib.items.find((m) => m.entry.id === baseItem.entry.id)!.tracking,
      notes: 'local loses'
    });
    await vi.waitFor(() =>
      expect(lib.rows.find((r) => r.entryId === baseItem.entry.id)?.conflict).toEqual(
        serverV4.tracking
      )
    );

    const rowToDiscard = lib.rows.find((r) => r.entryId === baseItem.entry.id)!;
    await lib.discard(rowToDiscard);
    await vi.waitFor(() => {
      const restored = lib.rows.find((r) => r.entryId === baseItem.entry.id);
      expect(restored?.conflict).toBeUndefined();
      expect(restored?.pending).toBeUndefined();
      expect(restored?.tracking).toEqual(serverV4.tracking);
    });
  });

  it('rejects stale saves when row.tracking.updatedAt no longer matches', async () => {
    const serverItem = makeLibraryEntry(
      { title: 'Moon' },
      { version: 1, updatedAt: '2026-02-01T10:00:00.000Z' }
    );
    fetchSpy.mockImplementation(async (input) => snapshot(input, [serverItem]));

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.items).toHaveLength(1));

    const staleCopy: Tracking = {
      ...serverItem.tracking,
      updatedAt: '2026-01-01T00:00:00.000Z',
      notes: 'stale'
    };
    await expect(lib.save(staleCopy)).rejects.toThrow(
      'This movie changed. Reopen it to see the latest edits.'
    );
    expect(lib.items[0].tracking.notes).toBe('');
  });

  it.each([
    [400, { message: 'Invalid tracking payload.' }, 'Invalid tracking payload.'],
    [404, {}, 'Could not save movie.'],
    [422, { message: 'Entry rejected.' }, 'Entry rejected.']
  ])(
    'sets row.error on %i response and allows discard() to restore the server base',
    async (status, body, expectedMessage) => {
      const syncedItem = makeLibraryEntry({ title: 'Heat' }, { version: 1, notes: 'original' });
      fetchSpy.mockImplementation(async (input) => snapshot(input, [syncedItem]));

      const { lib } = createLibrary();
      await vi.waitFor(() => expect(lib.items).toHaveLength(1));

      fetchSpy.mockImplementation(async (input, init) => {
        if (init?.method === 'PUT') return Response.json(body, { status });
        return snapshot(input, [syncedItem]);
      });

      await lib.save({ ...syncedItem.tracking, notes: 'bad update' });
      await vi.waitFor(() =>
        expect(lib.rows.find((r) => r.entryId === syncedItem.entry.id)?.error).toBe(expectedMessage)
      );

      const erroredExisting = lib.rows.find((r) => r.entryId === syncedItem.entry.id)!;
      await lib.discard(erroredExisting);
      await vi.waitFor(() => {
        const restored = lib.rows.find((r) => r.entryId === syncedItem.entry.id);
        expect(restored?.error).toBeUndefined();
        expect(restored?.pending).toBeUndefined();
        expect(restored?.tracking.notes).toBe('original');
      });
    }
  );

  it('keeps a rejected POST and its drafts until catalog discard', async () => {
    const entry = makeEntry();
    fetchSpy.mockImplementation(async (_input, init) =>
      init?.method === 'POST'
        ? Response.json({ message: 'Catalog entry rejected.' }, { status: 422 })
        : Response.json([])
    );
    const { lib } = createLibrary();
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.catalogErrors).toHaveLength(1));
    expect(lib.catalogErrors[0]).toMatchObject({ entry, error: 'Catalog entry rejected.' });
    expect(lib.pending).toHaveLength(1);
    expect(lib.items).toHaveLength(1);

    await lib.discardCatalog(lib.catalogErrors[0].key);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));
    expect(lib.catalog).toEqual([]);
    expect(lib.items).toEqual([]);
  });

  it('does not attach stale 400/422 error if a newer local edit superseded the in-flight PUT', async () => {
    const item = makeLibraryEntry({ title: 'Solaris' }, { version: 1 });
    fetchSpy.mockImplementation(async (input) => snapshot(input, [item]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.rows).toHaveLength(1));
    setOnline(false);
    await lib.save({ ...item.tracking, notes: 'invalid draft' });
    await vi.waitFor(() => expect(lib.pending).toHaveLength(1));

    const firstPutStarted = deferred<void>();
    const firstPutResponse = deferred<Response>();
    let putCount = 0;

    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') {
        putCount++;
        const payload = JSON.parse(String(init.body)) as Tracking;
        if (putCount === 1) {
          firstPutStarted.resolve();
          return firstPutResponse.promise;
        }
        return Response.json({ entry: item.entry, tracking: { ...payload, version: 2 } });
      }
      return Response.json([]);
    });

    setOnline(true);
    const syncPromise = lib.sync();
    await firstPutStarted.promise;

    // Supersede with a valid local edit before the first PUT returns 422.
    await lib.save({ ...lib.rows[0].tracking, notes: 'fixed draft' });
    firstPutResponse.resolve(Response.json({ message: 'Duplicate' }, { status: 422 }));

    await syncPromise;
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));

    expect(putCount).toBe(2);
    expect(lib.rows[0].error).toBeUndefined();
    expect(lib.rows[0].tracking.notes).toBe('fixed draft');
    expect(lib.rows[0].tracking.version).toBe(2);
  });

  it('clears localStorage mml-session and reloads on 401 response', async () => {
    localStorage.setItem('mml-session', JSON.stringify({ user: { id: 'u1' } }));
    const reloadSpy = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload: reloadSpy });

    setOnline(false);
    const { lib } = createLibrary('u1');
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(lib.request('tracking')).rejects.toThrow('Sign in again.');
    expect(localStorage.getItem('mml-session')).toBeNull();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('pushes a soft-delete before collecting the same catalog ID and sends tenant headers', async () => {
    const old = makeLibraryEntry({}, { version: 1, notes: 'old notes' });
    const entry = old.entry;
    fetchSpy.mockImplementation(async (input) => snapshot(input, [old]));
    const { lib, owner } = createLibrary();
    await vi.waitFor(() => expect(lib.items).toEqual([old]));
    setOnline(false);
    await lib.save({ ...old.tracking, deleted: true });
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(2));

    const writes: Array<string | undefined> = [];
    const recollected: LibraryEntry = {
      entry,
      tracking: {
        ...trackEntry(entry, 1, '2026-05-04T12:00:00.000Z').tracking,
        version: 3
      }
    };
    let server = old;
    fetchSpy.mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-MML-User')).toBe(owner);
      if (init?.method) {
        writes.push(init.method);
        expect(headers.get('Idempotency-Key')).toBeTruthy();
      }
      if (init?.method === 'PUT') {
        const body: Tracking = JSON.parse(String(init.body));
        expect(body).toMatchObject({ entryId: old.entry.id, version: 1, deleted: true });
        server = { entry, tracking: { ...body, version: 2 } };
        return Response.json(server);
      }
      if (init?.method === 'POST') {
        expect(server.tracking.deleted).toBe(true);
        expect(JSON.parse(String(init.body))).toEqual({ entry, track: true });
        server = recollected;
        return Response.json({ entry, library: server });
      }
      return snapshot(input, [server]);
    });

    setOnline(true);
    await lib.sync();

    expect(writes).toEqual(['PUT', 'POST']);
    await vi.waitFor(() => expect(lib.items).toEqual([recollected]));
    expect(lib.catalog).toEqual([entry]);
    expect(lib.pending).toHaveLength(0);
  });

  it('merges remote pulls without clobbering pending rows, persists ETags across reload, refreshes changed references, and backs off on failure', async () => {
    const itemA = makeLibraryEntry({ title: 'Movie A' }, { version: 1, notes: 'v1' });
    const itemB = makeLibraryEntry(
      {
        title: 'Movie B',
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '2' }]
      },
      { version: 1, notes: 'v1' }
    );

    fetchSpy.mockImplementation(async (input) =>
      String(input) === '/api/catalog'
        ? Response.json([itemA.entry, itemB.entry], { headers: { etag: '"catalog-1"' } })
        : Response.json([itemA, itemB], { headers: { etag: '"etag-1"' } })
    );
    const { lib, owner, stop } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.syncing).toBe(false);
      expect(lib.items).toHaveLength(2);
    });

    // Reloading the library reuses persisted ETags so idle sync returns 304 without full downloads.
    stop();
    const reloadHeaders = new Map<string, string | null>();
    fetchSpy.mockImplementation(async (input, init) => {
      reloadHeaders.set(String(input), new Headers(init?.headers).get('If-None-Match'));
      return { status: 304, ok: false, headers: new Headers() } as unknown as Response;
    });
    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => {
      expect(reloaded.syncing).toBe(false);
      expect(reloaded.items).toHaveLength(2);
    });
    expect(reloadHeaders.get('/api/tracking')).toBe('"etag-1"');
    expect(reloadHeaders.get('/api/catalog')).toBe('"catalog-1"');

    // Make a local pending edit to itemA while offline so pull must skip it.
    setOnline(false);
    await reloaded.save({ ...itemA.tracking, notes: 'local pending edit' });
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(1));

    const itemC = makeLibraryEntry(
      {
        title: 'Movie C',
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '3' }]
      },
      { version: 1 }
    );
    const catalogOnly = makeEntry({
      title: 'Catalog only',
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '4' }]
    });
    const serverA: LibraryEntry = {
      entry: itemA.entry,
      tracking: { ...itemA.tracking, version: 5, notes: 'remote v5' }
    };
    const serverB: LibraryEntry = {
      entry: {
        ...itemB.entry,
        references: [
          ...itemB.entry.references,
          { provider: 'anilist', mediaType: 'anime', externalId: '99' }
        ]
      },
      tracking: { ...itemB.tracking, version: 2, notes: 'remote v2' }
    };

    const capturedIfNoneMatch = new Map<string, string | null>();
    const entries = [serverA.entry, serverB.entry, itemC.entry, catalogOnly];
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT')
        return Response.json({ message: 'Hold pending' }, { status: 422 });
      const path = String(input);
      capturedIfNoneMatch.set(path, new Headers(init?.headers).get('If-None-Match'));
      return path === '/api/catalog'
        ? Response.json(entries, { headers: { etag: '"catalog-2"' } })
        : Response.json([serverA, serverB, itemC], { headers: { etag: '"etag-2"' } });
    });

    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.items).toHaveLength(3));

    expect(capturedIfNoneMatch.get('/api/tracking')).toBe('"etag-1"');
    expect(capturedIfNoneMatch.get('/api/catalog')).toBe('"catalog-1"');
    await vi.waitFor(() => expect(reloaded.catalog).toContainEqual(catalogOnly));
    const rowA = reloaded.rows.find((r) => r.entryId === itemA.entry.id) as Row;
    expect(rowA.pending).toBeTruthy();
    expect(rowA.tracking.notes).toBe('local pending edit');
    expect(reloaded.items.find((m) => m.entry.id === itemB.entry.id)?.tracking.notes).toBe(
      'remote v2'
    );
    expect(reloaded.items.find((m) => m.entry.id === itemC.entry.id)?.entry.title).toBe('Movie C');

    // Even when entry count and tracking version do not change, a new attached reference refreshes cache.
    const enrichedCatalogOnly: CatalogEntry = {
      ...catalogOnly,
      references: [
        ...catalogOnly.references,
        { provider: 'imdb', mediaType: 'movie', externalId: 'tt0000004' }
      ]
    };
    const enrichedEntryB: CatalogEntry = {
      ...serverB.entry,
      references: [
        ...serverB.entry.references,
        { provider: 'imdb', mediaType: 'movie', externalId: 'tt0000002' }
      ]
    };
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog') {
        expect(new Headers(init?.headers).get('If-None-Match')).toBe('"catalog-2"');
        return Response.json([serverA.entry, enrichedEntryB, itemC.entry, enrichedCatalogOnly], {
          headers: { etag: '"catalog-3"' }
        });
      }
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"etag-2"');
      return { status: 304, ok: false, headers: new Headers() } as unknown as Response;
    });
    await reloaded.sync();
    await vi.waitFor(() => {
      expect(reloaded.catalog.find((e) => e.id === catalogOnly.id)?.references).toEqual(
        enrichedCatalogOnly.references
      );
      expect(reloaded.items.find((m) => m.entry.id === itemB.entry.id)?.entry.references).toEqual(
        enrichedEntryB.references
      );
    });

    const jsonSpy = vi.fn();
    fetchSpy.mockImplementation(async (input, init) => {
      const etag = String(input) === '/api/catalog' ? '"catalog-3"' : '"etag-2"';
      expect(new Headers(init?.headers).get('If-None-Match')).toBe(etag);
      return {
        status: 304,
        ok: false,
        headers: new Headers(),
        json: jsonSpy
      } as unknown as Response;
    });
    await reloaded.sync();
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(reloaded.pending).toHaveLength(1);

    // Network / 5xx failures set warning and schedule exponential backoff retries.
    const scheduledDelays: number[] = [];
    const realSetTimeout = window.setTimeout.bind(window);
    vi.spyOn(window, 'setTimeout').mockImplementation(((
      fn: TimerHandler,
      delay?: number,
      ...args: unknown[]
    ) => {
      if (typeof delay === 'number' && delay >= 1500) {
        scheduledDelays.push(delay);
        return 999999 as unknown as number;
      }
      return realSetTimeout(fn, delay, ...args);
    }) as typeof window.setTimeout);

    fetchSpy.mockResolvedValueOnce(new Response('Server error', { status: 500 }));
    await reloaded.sync();
    expect(reloaded.warning).toBe('Sync unavailable. Local edits are kept on this device.');
    expect(scheduledDelays).toEqual([1500]);

    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await reloaded.sync();
    expect(reloaded.warning).toBe('Sync unavailable. Local edits are kept on this device.');
    expect(scheduledDelays).toEqual([1500, 3000]);

    fetchSpy.mockResolvedValueOnce({
      status: 304,
      ok: false,
      headers: new Headers()
    } as unknown as Response);
    await reloaded.sync();
    expect(reloaded.warning).toBe('');

    fetchSpy.mockResolvedValueOnce(new Response('Down again', { status: 503 }));
    await reloaded.sync();
    expect(scheduledDelays).toEqual([1500, 3000, 1500]);
  });

  it('retains pending Catalog and Tracking changes from a v4 database', async () => {
    setOnline(false);
    const owner = `upgrade-v4-${crypto.randomUUID()}`;
    const legacyDb = new Dexie('mml-' + owner);
    legacyDb.version(4).stores({
      tracking: 'entryId',
      catalog: 'id',
      catalogOps: 'key,after',
      meta: 'key'
    });
    const saved = makeLibraryEntry({}, { version: 2, notes: 'before the update' });
    const draft = { ...saved.tracking, notes: 'saved in v4 while offline' };
    const catalogOnly = makeEntry({ references: [], title: 'Pending manual movie' });
    const savedKey = crypto.randomUUID();
    const catalogKey = crypto.randomUUID();
    try {
      await legacyDb.table('catalog').put(saved.entry);
      await legacyDb.table('tracking').put({
        entryId: draft.entryId,
        tracking: draft,
        base: saved.tracking,
        pending: savedKey
      } satisfies Row);
      await legacyDb
        .table('catalogOps')
        .put({ key: catalogKey, entry: catalogOnly, collect: false });
    } finally {
      legacyDb.close();
    }

    const { lib } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(2));
    expect(lib.groups).toEqual([
      { root: saved.entry, items: [{ entry: saved.entry, tracking: draft }] }
    ]);
    expect(lib.catalog).toContainEqual(catalogOnly);
    expect(lib.ownedEditionIds).toEqual(new Set());
    expect(fetchSpy).not.toHaveBeenCalled();

    let serverItem = saved;
    const extraCatalog: CatalogEntry[] = [];
    const writes: Array<[string, string, string | null, unknown]> = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (!init?.method) return snapshot(input, [serverItem], extraCatalog);
      const key = new Headers(init.headers).get('Idempotency-Key');
      const body = JSON.parse(String(init.body));
      writes.push([path, init.method, key, body]);
      if (path === '/api/tracking' && init.method === 'PUT') {
        serverItem = { ...saved, tracking: { ...body, version: 3 } };
        return Response.json(serverItem);
      }
      if (path === '/api/catalog' && init.method === 'POST') {
        extraCatalog.push(catalogOnly);
        return Response.json({ entry: catalogOnly, library: null });
      }
      throw new Error(`Unexpected request: ${init.method} ${path}`);
    });

    setOnline(true);
    await lib.sync();
    await vi.waitFor(() => expect(lib.pending).toEqual([]));
    expect(writes).toHaveLength(2);
    expect(writes).toEqual(
      expect.arrayContaining([
        ['/api/tracking', 'PUT', savedKey, draft],
        ['/api/catalog', 'POST', catalogKey, { entry: catalogOnly, track: false }]
      ])
    );
    expect(lib.items).toEqual([{ entry: saved.entry, tracking: { ...draft, version: 3 } }]);
    expect(lib.catalog).toContainEqual(catalogOnly);
  });

  it('upgrades #37 Dexie v2 in place and replays lost PUT A before rebasing newer edit B', async () => {
    const owner = `upgrade-gate-${crypto.randomUUID()}`;
    const dbName = 'mml-' + owner;
    cleanups.push(async () => {
      await Dexie.delete(dbName).catch(() => undefined);
    });

    // Seed a populated #37 Dexie v2 database where PUT A (version 2 -> 3) committed on the server
    // with lost acknowledgement, and the user made newer edit B while offline.
    const keyA = crypto.randomUUID();
    const keyB = crypto.randomUUID();
    const baseMovie = makeLegacyMovie({
      id: '86f00a57-c672-4cf2-85b3-4b2f14651e6c',
      title: 'Perfect Blue',
      year: 1997,
      tmdbId: 42,
      runtime: 81,
      version: 2,
      status: 'backlog',
      progress: 0,
      notes: 'original',
      updatedAt: '2026-04-01T10:00:00.000Z'
    });
    const snapshotA: LegacyMovie = {
      ...baseMovie,
      status: 'watching',
      progress: 35,
      history: [{ started: '2026-04-02', finished: null }],
      notes: 'edit A',
      updatedAt: '2026-04-02T10:00:00.000Z'
    };
    const draftB: LegacyMovie = {
      ...snapshotA,
      rating: 9.5,
      favourite: true,
      tags: ['anime', 'thriller'],
      updatedAt: '2026-04-02T11:00:00.000Z'
    };

    const legacyDb = new Dexie(dbName);
    legacyDb.version(2).stores({
      movies: 'movie.id,movie.tmdbId',
      catalog: 'id,tmdbId',
      catalogOps: 'key,after'
    });
    await legacyDb.table('catalog').put(legacyEntryFrom(baseMovie));
    await legacyDb.table('movies').put({
      movie: draftB,
      base: baseMovie,
      pending: keyB,
      sending: { key: keyA, movie: snapshotA }
    });
    legacyDb.close();

    // Open the upgraded client offline to verify the in-place conversion without network.
    setOnline(false);
    const { lib, stop } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.items).toHaveLength(1));

    // Legacy `movies` store is gone, `sending` preserved snapshot A (not reconstructed from B),
    // and `watching` converted to `in-progress` without adding a new viewing or changing timestamps.
    expect(lib.rows).toHaveLength(1);
    const upgradedRow = lib.rows[0];
    expect(upgradedRow.pending).toBe(keyB);
    expect(upgradedRow.sending).toEqual({
      key: keyA,
      tracking: fromMovieTracking(snapshotA)
    });
    expect(upgradedRow.tracking).toEqual(fromMovieTracking(draftB));
    expect(upgradedRow.sending?.tracking.status).toBe('in-progress');
    expect(upgradedRow.sending?.tracking.progress).toEqual({ format: 'movie', minutes: 35 });
    expect(upgradedRow.sending?.tracking.rating).toBeNull();
    expect(upgradedRow.tracking.rating).toBe(9.5);
    expect(upgradedRow.tracking.history).toEqual([{ started: '2026-04-02', finished: null }]);
    expect(upgradedRow.tracking.updatedAt).toBe(draftB.updatedAt);

    // Reload offline once more to prove upgraded state persists cleanly.
    stop();
    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.items).toHaveLength(1));
    expect(reloaded.rows[0].sending?.key).toBe(keyA);
    expect(reloaded.rows[0].pending).toBe(keyB);

    // Simulate upgraded server that already committed A at version 3 with lastMutationId = keyA.
    const canonicalEntry = fromMovieEntry(legacyEntryFrom(baseMovie));
    let serverTracking: Tracking = { ...fromMovieTracking(snapshotA), version: 3 };
    let lastMutationId: string | null = keyA;
    const putLog: Array<{ key: string | null; body: Tracking; status: number }> = [];

    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/tracking' && init?.method === 'PUT') {
        const key = new Headers(init.headers).get('Idempotency-Key');
        const body = JSON.parse(String(init.body)) as Tracking;
        const nextVersion = body.version + 1;
        if (lastMutationId === key && serverTracking.version === nextVersion) {
          putLog.push({ key, body, status: 200 });
          return Response.json({ entry: canonicalEntry, tracking: serverTracking });
        }
        if (serverTracking.deleted || serverTracking.version !== body.version) {
          putLog.push({ key, body, status: 409 });
          return Response.json(
            { entry: canonicalEntry, tracking: serverTracking },
            { status: 409 }
          );
        }
        serverTracking = { ...body, version: nextVersion };
        lastMutationId = key;
        putLog.push({ key, body, status: 200 });
        return Response.json({ entry: canonicalEntry, tracking: serverTracking });
      }
      return snapshot(input, [{ entry: canonicalEntry, tracking: serverTracking }]);
    });

    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(0));

    // Step 1: A replayed with keyA at version 2 -> acknowledged at version 3 without 409.
    // Step 2: B rebased onto version 3 -> sent with keyB -> committed at version 4.
    expect(putLog).toHaveLength(2);
    expect(putLog[0]).toMatchObject({
      key: keyA,
      status: 200,
      body: expect.objectContaining({
        entryId: canonicalEntry.id,
        version: 2,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 35 },
        notes: 'edit A',
        rating: null,
        favourite: false
      })
    });
    expect(putLog[1]).toMatchObject({
      key: keyB,
      status: 200,
      body: expect.objectContaining({
        entryId: canonicalEntry.id,
        version: 3,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 35 },
        notes: 'edit A',
        rating: 9.5,
        favourite: true,
        tags: ['anime', 'thriller']
      })
    });

    // Fresh device observes version 4 with both A and B applied exactly once.
    const { lib: freshDevice } = createLibrary();
    await vi.waitFor(() => expect(freshDevice.items).toHaveLength(1));
    expect(freshDevice.items[0]).toEqual({
      entry: canonicalEntry,
      tracking: expect.objectContaining({
        entryId: canonicalEntry.id,
        version: 4,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 35 },
        notes: 'edit A',
        rating: 9.5,
        favourite: true,
        tags: ['anime', 'thriller'],
        history: [{ started: '2026-04-02', finished: null }]
      })
    });
  });

  it('upgrades #37 Dexie v2 offline state with pending Add, Add & collect, dependent op, tombstone, conflict and errored draft', async () => {
    const owner = `upgrade-complex-${crypto.randomUUID()}`;
    const dbName = 'mml-' + owner;
    cleanups.push(async () => {
      await Dexie.delete(dbName).catch(() => undefined);
    });

    const addOnlyEntry: LegacyCatalogEntry = {
      id: crypto.randomUUID(),
      title: 'Catalog Only Film',
      year: 2001,
      tmdbId: 901,
      poster: null,
      overview: 'Pending add only',
      runtime: 95
    };
    const addCollectEntry: LegacyCatalogEntry = {
      id: crypto.randomUUID(),
      title: 'Provisional Collect',
      year: 2002,
      tmdbId: 902,
      poster: null,
      overview: 'Will reconcile to canonical UUID',
      runtime: 105
    };
    const addCollectDraft = makeLegacyMovie({
      ...addCollectEntry,
      version: 0,
      notes: 'offline draft note',
      status: 'watching',
      progress: 12
    });
    const addCollectBase = makeLegacyMovie({
      ...addCollectEntry,
      version: 0
    });

    const tombstoneMovie = makeLegacyMovie({
      id: crypto.randomUUID(),
      title: 'Delete Then Recollect',
      year: 2003,
      tmdbId: 903,
      version: 2,
      deleted: true
    });
    const reCollectLocalId = crypto.randomUUID();
    const reCollectDraft = makeLegacyMovie({
      ...legacyEntryFrom(tombstoneMovie),
      id: reCollectLocalId,
      version: 0
    });

    const conflictBase = makeLegacyMovie({
      id: crypto.randomUUID(),
      title: 'Conflicted Movie',
      year: 2004,
      tmdbId: 904,
      version: 3,
      notes: 'local conflict notes'
    });
    const conflictServer: LegacyMovie = {
      ...conflictBase,
      version: 4,
      notes: 'server conflict notes'
    };

    // Row with an invalid draft (progress > runtime) and error set must not abort Dexie upgrade.
    const erroredMovie = makeLegacyMovie({
      id: crypto.randomUUID(),
      title: 'Errored Draft',
      year: 2005,
      tmdbId: null,
      runtime: 90,
      progress: 120,
      version: 1
    });

    const addOnlyKey = crypto.randomUUID();
    const addCollectKey = crypto.randomUUID();
    const reCollectKey = crypto.randomUUID();

    const legacyDb = new Dexie(dbName);
    legacyDb.version(2).stores({
      movies: 'movie.id,movie.tmdbId',
      catalog: 'id,tmdbId',
      catalogOps: 'key,after'
    });
    await legacyDb
      .table('catalog')
      .bulkPut([
        legacyEntryFrom(tombstoneMovie),
        legacyEntryFrom(conflictBase),
        legacyEntryFrom(erroredMovie)
      ]);
    await legacyDb.table('catalogOps').bulkPut([
      { key: addOnlyKey, entry: addOnlyEntry, collect: false },
      {
        key: addCollectKey,
        entry: addCollectEntry,
        collect: true,
        localId: addCollectEntry.id
      },
      {
        key: reCollectKey,
        entry: legacyEntryFrom(tombstoneMovie),
        collect: true,
        localId: reCollectLocalId,
        after: tombstoneMovie.id
      }
    ]);
    await legacyDb.table('movies').bulkPut([
      {
        movie: addCollectDraft,
        base: addCollectBase,
        pending: crypto.randomUUID(),
        collect: addCollectKey
      },
      {
        movie: tombstoneMovie,
        base: { ...tombstoneMovie, deleted: false },
        pending: crypto.randomUUID()
      },
      {
        movie: reCollectDraft,
        base: reCollectDraft,
        collect: reCollectKey
      },
      {
        movie: conflictBase,
        base: { ...conflictBase, notes: 'original' },
        pending: crypto.randomUUID(),
        conflict: conflictServer
      },
      {
        movie: erroredMovie,
        base: { ...erroredMovie, progress: 10 },
        pending: crypto.randomUUID(),
        error: 'Progress exceeds runtime.'
      }
    ]);
    legacyDb.close();

    // Open offline & reload offline: all state survives intact without network.
    setOnline(false);
    const { lib, stop } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.catalog).toHaveLength(5));
    expect(lib.pending).toHaveLength(6); // 3 catalogOps + tombstone + conflict + errored
    stop();

    const { lib: reloaded } = createLibrary(owner);
    await vi.waitFor(() => expect(reloaded.catalog).toHaveLength(5));
    expect(reloaded.pending).toHaveLength(6);
    expect(reloaded.rows.find((r) => r.entryId === conflictBase.id)?.conflict).toEqual(
      fromMovieTracking(conflictServer)
    );
    expect(reloaded.rows.find((r) => r.entryId === erroredMovie.id)?.error).toBe(
      'Progress exceeds runtime.'
    );

    // Reconnect: provisional addCollectEntry reconciles to a canonical server UUID,
    // tombstone goes before dependent re-collect, conflict & errored rows stay untouched.
    const canonicalAddCollectId = crypto.randomUUID();
    const canonicalAddCollect = { ...fromMovieEntry(addCollectEntry), id: canonicalAddCollectId };
    const canonicalAddOnly = fromMovieEntry(addOnlyEntry);
    const canonicalRecollect = fromMovieEntry(legacyEntryFrom(tombstoneMovie));

    const order: string[] = [];
    const serverEntries = new Map<string, CatalogEntry>([
      [canonicalRecollect.id, canonicalRecollect],
      [conflictBase.id, fromMovieEntry(legacyEntryFrom(conflictBase))],
      [erroredMovie.id, fromMovieEntry(legacyEntryFrom(erroredMovie))]
    ]);
    const serverTracking = new Map<string, Tracking>([
      [tombstoneMovie.id, { ...fromMovieTracking(tombstoneMovie), deleted: false }],
      [conflictBase.id, fromMovieTracking(conflictServer)],
      [
        erroredMovie.id,
        { ...fromMovieTracking(erroredMovie), progress: { format: 'movie', minutes: 10 } }
      ]
    ]);

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/tracking' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Tracking;
        order.push(`PUT:${body.entryId}:${body.deleted}`);
        const saved = { ...body, version: body.version + 1 };
        serverTracking.set(saved.entryId, saved);
        return Response.json({ entry: serverEntries.get(saved.entryId)!, tracking: saved });
      }
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; track: boolean };
        const key = new Headers(init.headers).get('Idempotency-Key');
        order.push(`POST:${key}:${body.track}`);
        if (key === addOnlyKey) {
          serverEntries.set(canonicalAddOnly.id, canonicalAddOnly);
          return Response.json({ entry: canonicalAddOnly, library: null });
        }
        if (key === addCollectKey) {
          serverEntries.set(canonicalAddCollect.id, canonicalAddCollect);
          const initial = { ...trackEntry(canonicalAddCollect, 100).tracking, version: 1 };
          serverTracking.set(canonicalAddCollect.id, initial);
          return Response.json({
            entry: canonicalAddCollect,
            library: { entry: canonicalAddCollect, tracking: initial }
          });
        }
        if (key === reCollectKey) {
          expect(serverTracking.get(tombstoneMovie.id)?.deleted).toBe(true);
          const restored = { ...trackEntry(canonicalRecollect, 200).tracking, version: 4 };
          serverTracking.set(canonicalRecollect.id, restored);
          return Response.json({
            entry: canonicalRecollect,
            library: { entry: canonicalRecollect, tracking: restored }
          });
        }
      }
      if (path === '/api/catalog') return Response.json([...serverEntries.values()]);
      return Response.json(
        [...serverTracking.entries()].map(([id, tracking]) => ({
          entry: serverEntries.get(id)!,
          tracking
        }))
      );
    });

    setOnline(true);
    await reloaded.sync();

    // Tombstone PUT ran before dependent reCollect POST.
    expect(order.indexOf(`PUT:${tombstoneMovie.id}:true`)).toBeLessThan(
      order.indexOf(`POST:${reCollectKey}:true`)
    );
    // Provisional addCollect draft was reconciled to canonicalAddCollectId and its local edit synced.
    await vi.waitFor(() => {
      expect(reloaded.rows.find((r) => r.entryId === addCollectEntry.id)).toBeUndefined();
      expect(reloaded.rows.find((r) => r.entryId === reCollectLocalId)).toBeUndefined();
      expect(
        reloaded.items.find((c) => c.entry.id === canonicalAddCollectId)?.tracking
      ).toMatchObject({
        version: 2,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 12 },
        notes: 'offline draft note'
      });
    });
    // Recollected item exists once at canonical UUID; add-only item is in catalog but not collection.
    expect(reloaded.items.filter((c) => c.entry.id === tombstoneMovie.id)).toHaveLength(1);
    expect(reloaded.catalog.some((e) => e.id === addOnlyEntry.id)).toBe(true);
    expect(reloaded.items.some((c) => c.entry.id === addOnlyEntry.id)).toBe(false);
    // Unresolved conflict and errored draft remain intact.
    expect(reloaded.rows.find((r) => r.entryId === conflictBase.id)?.conflict).toEqual(
      fromMovieTracking(conflictServer)
    );
    expect(reloaded.rows.find((r) => r.entryId === erroredMovie.id)?.error).toBe(
      'Progress exceeds runtime.'
    );
  });

  it('imports a TMDB TV series with its non-zero seasons into IndexedDB and tracks it when requested', async () => {
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const season2Id = await partId(seriesId, 'season', 2);
    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: 'Office mystery',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing', refreshedAt: '2026-04-01T12:00:00.000Z' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: { parentId: seriesId, number: 1, airDate: '2022-02-18', episodeCount: 9 }
    };
    const season2: CatalogEntry = {
      id: season2Id,
      format: 'season',
      title: 'Season 2',
      year: 2025,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2002' }],
      metadata: { parentId: seriesId, number: 2, airDate: '2025-01-17', episodeCount: 10 }
    };
    const seriesTracking = newTracking(seriesEntry, Date.now());

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog/tv' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ tmdbId: 95396, track: true });
        return Response.json({
          entry: seriesEntry,
          seasons: [season1, season2],
          library: { entry: seriesEntry, tracking: { ...seriesTracking, version: 1 } }
        });
      }
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') return Response.json([]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.loading).toBe(false));

    await lib.importTmdbSeries(95396, true);

    await vi.waitFor(() => {
      expect(lib.catalog.map((e) => e.id).sort()).toEqual([seriesId, season1Id, season2Id].sort());
      expect(lib.items.map((i) => i.entry.id)).toEqual([seriesId]);
    });
  });

  it('syncs an offline-created manual TV hierarchy (series -> season -> episode) in parent-first order', async () => {
    setOnline(false);
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.offline).toBe(true));

    const seriesId = crypto.randomUUID();
    const seasonId = await partId(seriesId, 'season', 1);
    const episodeId = await partId(seasonId, 'episode', 1);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Manual Show',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { seriesStatus: 'ongoing' }
    };
    const seasonEntry: CatalogEntry = {
      id: seasonId,
      format: 'season',
      title: 'Season 1',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesId, number: 1, airDate: '2026-01-10' }
    };
    const episodeEntry: CatalogEntry = {
      id: episodeId,
      format: 'episode',
      title: 'Pilot',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seasonId, number: 1, runtime: 45, airDate: '2026-01-10' }
    };

    await lib.add(seriesEntry, true);
    await lib.add(seasonEntry, false);
    await lib.add(episodeEntry, false);

    await vi.waitFor(() => expect(lib.catalog).toHaveLength(3));
    expect(lib.items.map((i) => i.entry.id)).toEqual([seriesId]);

    const postedFormats: string[] = [];
    const serverCatalog = new Map<string, CatalogEntry>();
    const serverTracking = new Map<string, LibraryEntry>();

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; track: boolean };
        if (body.entry.format === 'season' && !serverCatalog.has(body.entry.metadata.parentId)) {
          return Response.json({ message: 'Missing parent series.' }, { status: 400 });
        }
        if (body.entry.format === 'episode' && !serverCatalog.has(body.entry.metadata.parentId)) {
          return Response.json({ message: 'Missing parent season.' }, { status: 400 });
        }
        postedFormats.push(body.entry.format);
        serverCatalog.set(body.entry.id, body.entry);
        const library = body.track
          ? { entry: body.entry, tracking: { ...newTracking(body.entry, Date.now()), version: 1 } }
          : null;
        if (library) serverTracking.set(body.entry.id, library);
        return Response.json({ entry: body.entry, library });
      }
      if (path === '/api/tracking') return Response.json([...serverTracking.values()]);
      if (path === '/api/catalog') return Response.json([...serverCatalog.values()]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    setOnline(true);
    await lib.sync();

    expect(postedFormats).toEqual(['series', 'season', 'episode']);
    expect(lib.catalogErrors).toEqual([]);
    expect(lib.pending).toEqual([]);
  });

  it('lazily fetches and caches TMDB season episodes in IndexedDB with in-flight deduplication', async () => {
    const owner = `lazy-season-${crypto.randomUUID()}`;
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const ep1Id = await partId(season1Id, 'episode', 1);
    const ep2Id = await partId(season1Id, 'episode', 2);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: { parentId: seriesId, number: 1, airDate: '2022-02-18', episodeCount: 2 }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Good News About Hell',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3001' }],
      metadata: { parentId: season1Id, number: 1, runtime: 57, airDate: '2022-02-18' }
    };
    const ep2: CatalogEntry = {
      id: ep2Id,
      format: 'episode',
      title: 'Half Loop',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3002' }],
      metadata: { parentId: season1Id, number: 2, runtime: 55, airDate: '2022-02-18' }
    };

    let seasonFetchCount = 0;
    const gate = deferred<Response>();
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === `/api/catalog/tv/${seriesId}/seasons/1` && init?.method === 'POST') {
        seasonFetchCount++;
        return gate.promise;
      }
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') return Response.json([seriesEntry, season1]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib, stop } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.catalog).toHaveLength(2));

    // Concurrent calls for the same season share one network request.
    const loadA = lib.loadSeasonEpisodes(seriesId, 1);
    const loadB = lib.loadSeasonEpisodes(seriesId, 1);
    try {
      await vi.waitFor(() => expect(seasonFetchCount).toBe(1));
    } finally {
      gate.resolve(Response.json({ season: season1, episodes: [ep1, ep2] }));
    }
    const [resA, resB] = await Promise.all([loadA, loadB]);
    expect(resA.map((e) => e.id)).toEqual([ep1Id, ep2Id]);
    expect(resB.map((e) => e.id)).toEqual([ep1Id, ep2Id]);

    await vi.waitFor(() =>
      expect(
        lib.catalog
          .filter((e) => e.format === 'episode')
          .map((e) => e.id)
          .sort()
      ).toEqual([ep1Id, ep2Id].sort())
    );

    // Reload offline: cached episodes remain in IndexedDB without any network fetch.
    stop();
    setOnline(false);
    const { lib: offlineLib } = createLibrary(owner);
    await vi.waitFor(() =>
      expect(offlineLib.catalog.filter((e) => e.format === 'episode')).toHaveLength(2)
    );
    await expect(offlineLib.loadSeasonEpisodes(seriesId, 2)).rejects.toThrow(
      'Connect to load episodes for this season.'
    );
  });

  it('serializes a season request against an in-flight catalog pull', async () => {
    const { series, season, loadedSeason, episode } = await makeTvSeason('Severance', 95396);
    const releasePull = deferred<void>();
    const order: string[] = [];
    let holdPull = false;
    let pullStarted = false;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === `/api/catalog/tv/${series.id}/seasons/1` && init?.method === 'POST') {
        order.push('season request');
        return Response.json({ season: loadedSeason, episodes: [episode] });
      }
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') {
        if (holdPull) {
          pullStarted = true;
          await releasePull.promise;
          order.push('catalog response');
        }
        return Response.json([series, season]);
      }
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.catalog).toHaveLength(2);
      expect(lib.syncing).toBe(false);
    });

    holdPull = true;
    const pull = lib.sync();
    try {
      await vi.waitFor(() => expect(pullStarted).toBe(true));
      const load = lib.loadSeasonEpisodes(series.id, 1);
      releasePull.resolve();
      const [, episodes] = await Promise.all([pull, load]);
      expect(episodes).toEqual([episode]);
      expect(order).toEqual(['catalog response', 'season request']);
      await vi.waitFor(() =>
        expect(lib.catalog).toEqual(expect.arrayContaining([loadedSeason, episode]))
      );
    } finally {
      releasePull.resolve();
      await pull;
    }
  });

  it('toggles episodes watched/unwatched/watch-again offline and syncs with per-row idempotency keys and optimistic locking', async () => {
    const owner = `ep-toggle-${crypto.randomUUID()}`;
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const ep1Id = await partId(season1Id, 'episode', 1);
    const ep3Id = await partId(season1Id, 'episode', 3);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesId, number: 1, airDate: '2022-02-18' }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Ep 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: season1Id, number: 1, runtime: 50, airDate: '2022-02-18' }
    };
    const ep3: CatalogEntry = {
      id: ep3Id,
      format: 'episode',
      title: 'Ep 3',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: season1Id, number: 3, runtime: 48, airDate: '2022-02-25' }
    };

    const serverCatalog = new Map<string, CatalogEntry>([
      [seriesId, seriesEntry],
      [season1Id, season1],
      [ep1Id, ep1],
      [ep3Id, ep3]
    ]);
    const serverTracking = new Map<string, LibraryEntry>();
    const putKeys = new Map<string, string>();

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; track: boolean };
        const entry = serverCatalog.get(body.entry.id) ?? body.entry;
        serverCatalog.set(entry.id, entry);
        let tracked = serverTracking.get(entry.id) ?? null;
        if (body.track && !tracked) {
          tracked = { entry, tracking: { ...newTracking(entry, Date.now()), version: 1 } };
          serverTracking.set(entry.id, tracked);
        }
        return Response.json({ entry, library: body.track ? tracked : null });
      }
      if (path === '/api/tracking' && init?.method === 'PUT') {
        const key = new Headers(init.headers).get('Idempotency-Key')!;
        const body = JSON.parse(String(init.body)) as Tracking;
        const current = serverTracking.get(body.entryId);
        if (!current) return Response.json({ message: 'Not found' }, { status: 404 });
        if (current.tracking.version !== body.version) {
          return Response.json(current, { status: 409 });
        }
        putKeys.set(body.entryId, key);
        const updated: LibraryEntry = {
          entry: current.entry,
          tracking: { ...body, version: body.version + 1 }
        };
        serverTracking.set(body.entryId, updated);
        return Response.json(updated);
      }
      if (path === '/api/tracking') return Response.json([...serverTracking.values()]);
      if (path === '/api/catalog') return Response.json([...serverCatalog.values()]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.catalog).toHaveLength(4));

    // Go offline and watch Episode 3 out of order, watch it again, and watch then unwatch Episode 1.
    setOnline(false);
    // Both tabs checked the same stale unchecked row.
    await Promise.all([
      lib.setEpisodeWatched(ep3Id, true, '2026-04-01'),
      lib.setEpisodeWatched(ep3Id, true, '2026-04-01')
    ]);
    await lib.watchEpisodeAgain(ep3Id, '2026-04-03');
    await lib.setEpisodeWatched(ep1Id, true, '2026-04-02');
    await lib.setEpisodeWatched(ep1Id, false, '2026-04-04');

    await vi.waitFor(() => {
      expect(lib.itemFor(ep3Id)?.tracking).toMatchObject({
        status: 'completed',
        progress: { format: 'episode', minutes: 48 },
        history: [
          { started: null, finished: '2026-04-01' },
          { started: null, finished: '2026-04-03' }
        ]
      });
      expect(lib.itemFor(ep1Id)?.tracking).toMatchObject({
        status: 'backlog',
        progress: { format: 'episode', minutes: 0 },
        history: [{ started: null, finished: '2026-04-02' }]
      });
    });

    // Reconnect and verify per-row idempotency keys and synced state.
    setOnline(true);
    await lib.sync();

    expect(lib.pending).toEqual([]);
    expect(putKeys.get(ep1Id)).toBeTruthy();
    expect(putKeys.get(ep3Id)).toBeTruthy();
    expect(putKeys.get(ep1Id)).not.toBe(putKeys.get(ep3Id));
    expect(serverTracking.get(ep3Id)?.tracking).toMatchObject({
      version: 2,
      status: 'completed',
      progress: { format: 'episode', minutes: 48 },
      history: [
        { started: null, finished: '2026-04-01' },
        { started: null, finished: '2026-04-03' }
      ]
    });
    expect(serverTracking.get(ep1Id)?.tracking).toMatchObject({
      version: 2,
      status: 'backlog',
      progress: { format: 'episode', minutes: 0 },
      history: [{ started: null, finished: '2026-04-02' }]
    });

    // Simulate another device advancing ep3 to version 3 -> local offline toggle hits 409 conflict.
    const remoteEp3 = serverTracking.get(ep3Id)!;
    serverTracking.set(ep3Id, {
      ...remoteEp3,
      tracking: { ...remoteEp3.tracking, version: 3, notes: 'edited on another device' }
    });
    setOnline(false);
    await lib.setEpisodeWatched(ep3Id, false, '2026-04-05');
    setOnline(true);
    await lib.sync();

    await vi.waitFor(() => {
      const row = lib.rows.find((r) => r.entryId === ep3Id);
      expect(row?.conflict?.version).toBe(3);
      expect(row?.conflict?.notes).toBe('edited on another device');
    });
  });

  it('keeps both viewing histories for resolution when another device first tracks an episode', async () => {
    const episode: CatalogEntry = {
      id: crypto.randomUUID(),
      format: 'episode',
      title: 'Pilot',
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: crypto.randomUUID(), number: 1, runtime: 42 }
    };
    const remote: LibraryEntry = {
      entry: episode,
      tracking: {
        ...newTracking(episode, 1),
        version: 2,
        status: 'completed',
        progress: { format: 'episode', minutes: 42 },
        history: [{ started: null, finished: '2026-04-02' }]
      }
    };
    let writes = 0;
    let collected = false;
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') return Response.json({ entry: episode, library: remote });
      if (init?.method === 'PUT') writes++;
      if (String(input) === '/api/catalog') return Response.json([episode]);
      return Response.json(collected ? [remote] : []);
    });
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.catalog).toEqual([episode]));
    setOnline(false);
    await lib.setEpisodeWatched(episode.id, true, '2026-04-01');
    collected = true;
    setOnline(true);
    await lib.sync();
    await vi.waitFor(() => expect(lib.pendingRows[0]?.conflict).toEqual(remote.tracking));
    expect(lib.pendingRows[0].tracking.history).toEqual([
      { started: null, finished: '2026-04-01' }
    ]);
    expect(writes).toBe(0);
    await lib.discard(lib.pendingRows[0]);
    await vi.waitFor(() => expect(lib.itemFor(episode.id)?.tracking).toEqual(remote.tracking));
  });

  it('marks a season or released prefix with lazy fetch and per-row offline sync', async () => {
    const owner = `bulk-season-${crypto.randomUUID()}`;
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const ep1Id = await partId(season1Id, 'episode', 1);
    const ep2Id = await partId(season1Id, 'episode', 2);
    const ep3Id = await partId(season1Id, 'episode', 3);
    const ep4Id = await partId(season1Id, 'episode', 4);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Andor',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '83867' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '4001' }],
      metadata: { parentId: seriesId, number: 1, airDate: '2026-04-01' }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Ep 1',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5001' }],
      metadata: { parentId: season1Id, number: 1, runtime: 40, airDate: '2026-04-01' }
    };
    const ep2: CatalogEntry = {
      id: ep2Id,
      format: 'episode',
      title: 'Ep 2',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5002' }],
      metadata: { parentId: season1Id, number: 2, runtime: 42, airDate: null }
    };
    const ep3: CatalogEntry = {
      id: ep3Id,
      format: 'episode',
      title: 'Ep 3',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5003' }],
      metadata: { parentId: season1Id, number: 3, runtime: 45, airDate: '2026-04-10' }
    };
    const ep4: CatalogEntry = {
      id: ep4Id,
      format: 'episode',
      title: 'Upcoming Ep 4',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5004' }],
      metadata: { parentId: season1Id, number: 4, runtime: 45, airDate: '2026-04-20' }
    };

    const serverCatalog = new Map<string, CatalogEntry>([
      [seriesId, seriesEntry],
      [season1Id, season1]
    ]);
    const serverTracking = new Map<string, LibraryEntry>();
    const putKeys: string[] = [];

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === `/api/catalog/tv/${seriesId}/seasons/1` && init?.method === 'POST') {
        for (const ep of [ep1, ep2, ep3, ep4]) serverCatalog.set(ep.id, ep);
        const loaded = {
          ...season1,
          metadata: { ...season1.metadata, loadedEpisodeNumbers: [1, 2, 3, 4] }
        };
        serverCatalog.set(season1Id, loaded);
        return Response.json({ season: loaded, episodes: [ep1, ep2, ep3, ep4] });
      }
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; track: boolean };
        const entry = serverCatalog.get(body.entry.id) ?? body.entry;
        serverCatalog.set(entry.id, entry);
        let tracked = serverTracking.get(entry.id) ?? null;
        if (body.track && !tracked) {
          tracked = { entry, tracking: { ...newTracking(entry, Date.now()), version: 1 } };
          serverTracking.set(entry.id, tracked);
        }
        return Response.json({ entry, library: body.track ? tracked : null });
      }
      if (path === '/api/tracking' && init?.method === 'PUT') {
        putKeys.push(new Headers(init.headers).get('Idempotency-Key')!);
        const body = JSON.parse(String(init.body)) as Tracking;
        const current = serverTracking.get(body.entryId)!;
        const updated: LibraryEntry = {
          entry: current.entry,
          tracking: { ...body, version: body.version + 1 }
        };
        serverTracking.set(body.entryId, updated);
        return Response.json(updated);
      }
      if (path === '/api/tracking') return Response.json([...serverTracking.values()]);
      if (path === '/api/catalog') return Response.json([...serverCatalog.values()]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.catalog).toHaveLength(2));

    // One cached episode without a summary count isn't proof of a successful season load.
    setOnline(false);
    await lib.add(ep1, false);
    setOnline(true);
    const marked = await lib.markSeasonWatched(season1Id, undefined, '2026-04-10');
    expect(marked).toBe(3);

    await vi.waitFor(() => {
      expect(serverTracking.get(ep1Id)?.tracking.status).toBe('completed');
      expect(serverTracking.get(ep2Id)?.tracking.status).toBe('completed');
      expect(serverTracking.get(ep3Id)?.tracking.status).toBe('completed');
      expect(lib.pending).toHaveLength(0);
    });
    expect(serverTracking.has(ep4Id)).toBe(false);
    expect(new Set(putKeys).size).toBe(3);

    // Go offline, unwatch ep1 & ep2, then mark only the released prefix,
    // leaving ep3 untouched and skipping upcoming ep4.
    setOnline(false);
    await lib.setEpisodeWatched(ep1Id, false, '2026-04-10');
    await lib.setEpisodeWatched(ep2Id, false, '2026-04-10');
    const caughtUp = await lib.markSeasonWatched(season1Id, 2, '2026-04-11');
    expect(caughtUp).toBe(2);

    await vi.waitFor(() => {
      expect(lib.itemFor(ep1Id)?.tracking.status).toBe('completed');
      expect(lib.itemFor(ep2Id)?.tracking.status).toBe('completed');
      expect(lib.itemFor(ep3Id)?.tracking.history).toEqual([
        { started: null, finished: '2026-04-10' }
      ]);
      expect(lib.itemFor(ep4Id)).toBeUndefined();
    });

    // Save full edits on an untracked season offline and verify reconnect sync.
    const seasonDraft = newTracking(season1, Date.now());
    seasonDraft.status = 'queued';
    seasonDraft.rating = 9.5;
    seasonDraft.favourite = true;
    seasonDraft.notes = 'Masterpiece season';
    seasonDraft.tags = ['sci-fi'];
    await lib.saveEntryTracking(season1, seasonDraft);

    setOnline(true);
    await lib.sync();

    expect(lib.pending).toEqual([]);
    expect(serverTracking.get(season1Id)?.tracking).toMatchObject({
      status: 'queued',
      rating: 9.5,
      favourite: true,
      notes: 'Masterpiece season',
      tags: ['sci-fi'],
      version: 2
    });
  });

  it('preserves unchanged episode conflicts when marking a season watched', async () => {
    const { series, loadedSeason, episode } = await makeTvSeason('Andor', 83867);
    const nextEpisode = {
      ...episode,
      id: await partId(loadedSeason.id, 'episode', 2),
      title: 'Episode 2',
      references: [],
      metadata: { ...episode.metadata, number: 2 }
    };
    const makeTracked = (entry: CatalogEntry): LibraryEntry => ({
      entry,
      tracking: { ...newTracking(entry, 1), version: 1 }
    });
    let first = makeTracked(episode);
    let next = makeTracked(nextEpisode);
    const remote = {
      ...first,
      tracking: { ...first.tracking, version: 2, notes: 'Edited on another device' }
    };
    const writes: string[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/tracking' && init?.method === 'PUT') {
        const tracking = JSON.parse(String(init.body)) as Tracking;
        writes.push(tracking.entryId);
        if (tracking.entryId === episode.id) {
          first = remote;
          return Response.json(remote, { status: 409 });
        }
        next = { entry: nextEpisode, tracking: { ...tracking, version: tracking.version + 1 } };
        return Response.json(next);
      }
      return snapshot(input, [first, next], [series, loadedSeason]);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.items).toHaveLength(2));
    await lib.setEpisodeWatched(episode.id, true, '2026-04-01');
    const conflictRow = () => lib.pendingRows.find((row) => row.entryId === episode.id);
    await vi.waitFor(() => {
      expect(conflictRow()?.conflict).toEqual(remote.tracking);
      expect(lib.syncing).toBe(false);
    });

    expect(await lib.markSeasonWatched(loadedSeason.id, undefined, '2026-04-02')).toBe(1);
    await vi.waitFor(() =>
      expect(lib.itemFor(nextEpisode.id)?.tracking).toMatchObject({
        version: 2,
        status: 'completed',
        history: [{ started: null, finished: '2026-04-02' }]
      })
    );
    expect(conflictRow()).toMatchObject({
      conflict: remote.tracking,
      tracking: {
        status: 'completed',
        history: [{ started: null, finished: '2026-04-01' }]
      }
    });
    expect(writes).toEqual([episode.id, nextEpisode.id]);
  });

  it('skips TMDB fetch for manual seasons, fetches TMDB seasons with only manual episodes, and preserves server queueOrder on non-queued saveEntryTracking', async () => {
    const owner = `tv-edge-${crypto.randomUUID()}`;
    const seriesId = crypto.randomUUID();
    const tmdbSeasonId = await partId(seriesId, 'season', 1);
    const manualSeasonId = await partId(seriesId, 'season', 2);
    const manualEp1Id = await partId(tmdbSeasonId, 'episode', 1);
    const tmdbEp2Id = await partId(tmdbSeasonId, 'episode', 2);
    const manualSeasonEpId = await partId(manualSeasonId, 'episode', 1);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Andor',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '83867' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const tmdbSeason: CatalogEntry = {
      id: tmdbSeasonId,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '4001' }],
      metadata: { parentId: seriesId, number: 1, airDate: '2022-09-21', episodeCount: 2 }
    };
    const manualSeason: CatalogEntry = {
      id: manualSeasonId,
      format: 'season',
      title: 'Bonus Season',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesId, number: 2, airDate: '2026-01-01' }
    };
    const manualEp1: CatalogEntry = {
      id: manualEp1Id,
      format: 'episode',
      title: 'Manual Ep 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: tmdbSeasonId, number: 1, runtime: 40, airDate: '2022-09-21' }
    };
    const tmdbEp1: CatalogEntry = {
      ...manualEp1,
      title: 'Kassa',
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5001' }]
    };
    const tmdbEp2: CatalogEntry = {
      id: tmdbEp2Id,
      format: 'episode',
      title: 'That Would Be Me',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '5002' }],
      metadata: { parentId: tmdbSeasonId, number: 2, runtime: 38, airDate: '2022-09-21' }
    };
    const manualSeasonEp: CatalogEntry = {
      id: manualSeasonEpId,
      format: 'episode',
      title: 'Manual Bonus',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: manualSeasonId, number: 1, runtime: 30, airDate: '2026-01-01' }
    };

    const serverCatalog = new Map<string, CatalogEntry>([
      [seriesId, seriesEntry],
      [tmdbSeasonId, tmdbSeason],
      [manualSeasonId, manualSeason],
      [manualEp1Id, manualEp1],
      [manualSeasonEpId, manualSeasonEp]
    ]);
    // Server already has manualSeason tracked & queued at queueOrder 777 on another device.
    const serverTracking = new Map<string, LibraryEntry>([
      [
        manualSeasonId,
        {
          entry: manualSeason,
          tracking: {
            ...newTracking(manualSeason, 777),
            status: 'queued',
            version: 2
          }
        }
      ]
    ]);
    const fetchedSeasons: number[] = [];

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      const match = path.match(/^\/api\/catalog\/tv\/[^/]+\/seasons\/(\d+)$/);
      if (match && init?.method === 'POST') {
        const num = Number(match[1]);
        fetchedSeasons.push(num);
        if (num === 1) {
          serverCatalog.set(manualEp1Id, tmdbEp1);
          serverCatalog.set(tmdbEp2Id, tmdbEp2);
          return Response.json({ season: tmdbSeason, episodes: [tmdbEp1, tmdbEp2] });
        }
        return Response.json({ message: 'Should not fetch manual season' }, { status: 502 });
      }
      if (path === '/api/catalog' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; track: boolean };
        const entry = serverCatalog.get(body.entry.id) ?? body.entry;
        serverCatalog.set(entry.id, entry);
        let tracked = serverTracking.get(entry.id) ?? null;
        if (body.track && !tracked) {
          tracked = { entry, tracking: { ...newTracking(entry, Date.now()), version: 1 } };
          serverTracking.set(entry.id, tracked);
        }
        return Response.json({ entry, library: body.track ? tracked : null });
      }
      if (path === '/api/tracking' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Tracking;
        const current = serverTracking.get(body.entryId)!;
        const updated: LibraryEntry = {
          entry: current.entry,
          tracking: { ...body, version: body.version + 1 }
        };
        serverTracking.set(body.entryId, updated);
        return Response.json(updated);
      }
      // Do not return manualSeason in initial pull to simulate offline edit before pull saw it.
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') return Response.json([...serverCatalog.values()]);
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.catalog).toHaveLength(5));

    // Manual season on TMDB series marks its local episode without calling TMDB.
    expect(await lib.markSeasonWatched(manualSeasonId, undefined, '2026-04-10')).toBe(1);
    expect(fetchedSeasons).toEqual([]);

    // A pending local episode is not part of the server's season response.
    const localId = await partId(tmdbSeasonId, 'episode', 3);
    setOnline(false);
    await lib.add(
      { ...manualEp1, id: localId, metadata: { ...manualEp1.metadata, number: 3 } },
      false
    );
    setOnline(true);
    expect(await lib.markSeasonWatched(tmdbSeasonId, undefined, '2026-04-10')).toBe(3);
    expect(fetchedSeasons).toEqual([1]);
    await vi.waitFor(() => {
      expect(serverTracking.get(manualEp1Id)?.tracking.status).toBe('completed');
      expect(serverTracking.get(tmdbEp2Id)?.tracking.status).toBe('completed');
      expect(serverTracking.get(localId)?.tracking.status).toBe('completed');
      expect(lib.syncing).toBe(false);
    });

    // Saving only rating/notes on untracked manualSeason offline must NOT clobber server queueOrder (777).
    setOnline(false);
    const seasonDraft = newTracking(manualSeason, 999999);
    seasonDraft.rating = 8.5;
    seasonDraft.notes = 'Solid';
    await lib.saveEntryTracking(manualSeason, seasonDraft);

    setOnline(true);
    await lib.sync();

    expect(serverTracking.get(manualSeasonId)?.tracking).toMatchObject({
      rating: 8.5,
      notes: 'Solid',
      queueOrder: 777,
      version: 3
    });
  });

  it('catches up queued TV season episodes into IndexedDB shortly after TMDB series import', async () => {
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const ep1Id = await partId(season1Id, 'episode', 1);

    const seriesEntry: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Pluto',
      year: 2023,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '216083' }],
      metadata: { seriesStatus: 'ended', refreshedAt: '2026-04-01T12:00:00.000Z' }
    };
    const season1Initial: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2023,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '9001' }],
      metadata: { parentId: seriesId, number: 1, airDate: '2023-10-26', episodeCount: 1 }
    };
    const season1Loaded: CatalogEntry = {
      ...season1Initial,
      metadata: { ...season1Initial.metadata, loadedEpisodeNumbers: [1] }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Episode 1',
      year: 2023,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '9002' }],
      metadata: { parentId: season1Id, number: 1, runtime: 60, airDate: '2023-10-26' }
    };
    const seriesTracking = newTracking(seriesEntry, Date.now());

    let serverCatalog: CatalogEntry[] = [];
    let catalogPulls = 0;

    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog/tv' && init?.method === 'POST') {
        serverCatalog = [seriesEntry, season1Initial];
        return Response.json({
          entry: seriesEntry,
          seasons: [season1Initial],
          library: { entry: seriesEntry, tracking: { ...seriesTracking, version: 1 } },
          queued: 1
        });
      }
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') {
        catalogPulls++;
        return Response.json(serverCatalog);
      }
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.loading).toBe(false));

    const scheduled = captureCatchupTimers();

    await lib.importTmdbSeries(216083, true);
    expect(lib.catalog.filter((e) => e.format === 'episode')).toEqual([]);
    expect(scheduled.map((s) => s.delay)).toEqual([1500]);

    // Simulate server queue completing Season 1 before the catch-up timer fires.
    serverCatalog = [seriesEntry, season1Loaded, ep1];
    const pullsBefore = catalogPulls;
    await scheduled.shift()!.run();

    await vi.waitFor(() =>
      expect(lib.catalog.map((e) => e.id).sort()).toEqual([seriesId, season1Id, ep1Id].sort())
    );
    expect(catalogPulls).toBe(pullsBefore + 1);

    // Once all TMDB seasons are loaded, no further catch-up timers are scheduled.
    expect(scheduled).toEqual([]);
  });

  it('coalesces overlapping catch-up polls after a second series import', async () => {
    const first = await makeTvSeason('Pluto', 216083);
    const second = await makeTvSeason('Andor', 83867);
    const imports = new Map([
      [216083, first],
      [83867, second]
    ]);
    let serverCatalog: CatalogEntry[] = [];
    let catalogPulls = 0;
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      if (path === '/api/catalog/tv' && init?.method === 'POST') {
        const { series, season } = imports.get(JSON.parse(String(init.body)).tmdbId)!;
        serverCatalog.push(series, season);
        return Response.json({ entry: series, seasons: [season], library: null, queued: 1 });
      }
      if (path === '/api/tracking') return Response.json([]);
      if (path === '/api/catalog') {
        catalogPulls++;
        return Response.json(serverCatalog);
      }
      throw new Error(`Unexpected fetch: ${path}`);
    });

    const { lib, owner } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.loading).toBe(false);
      expect(lib.syncing).toBe(false);
    });
    const scheduled = captureCatchupTimers();
    await lib.importTmdbSeries(216083, false);
    expect(scheduled).toHaveLength(1);
    const pullsBefore = catalogPulls;

    const releaseLock = deferred<void>();
    const lockRequests = vi.spyOn(navigator.locks, 'request');
    const heldLock = navigator.locks.request(`mml-sync-${owner}`, () => releaseLock.promise);
    const nextImport = lib.importTmdbSeries(83867, false);
    let stalePoll: Promise<void> | undefined;
    try {
      // Queue the old poll behind the new import, which supersedes it before it gets the lock.
      await vi.waitFor(() => expect(lockRequests).toHaveBeenCalledTimes(2));
      stalePoll = scheduled.shift()!.run();
      await vi.waitFor(() => expect(lockRequests).toHaveBeenCalledTimes(3));
      releaseLock.resolve();
      await Promise.all([nextImport, stalePoll, lockRequests.mock.results[2].value]);
      expect(catalogPulls).toBe(pullsBefore);
      expect(scheduled).toHaveLength(1);

      serverCatalog = [first, second].flatMap(({ series, loadedSeason, episode }) => [
        series,
        loadedSeason,
        episode
      ]);
      await scheduled.shift()!.run();
      await vi.waitFor(() =>
        expect(lib.catalog).toEqual(expect.arrayContaining([first.episode, second.episode]))
      );
      expect(catalogPulls).toBe(pullsBefore + 1);
      expect(scheduled).toEqual([]);
    } finally {
      releaseLock.resolve();
      await Promise.all([heldLock, nextImport, stalePoll]);
    }
  });
});
