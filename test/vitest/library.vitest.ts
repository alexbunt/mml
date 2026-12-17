import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromMovieEntry, type CatalogEntry } from '../../src/lib/catalog';
import { Library, type Row } from '../../src/lib/library.svelte';
import type { CatalogEntry as LegacyCatalogEntry, Movie as LegacyMovie } from '../../src/lib/movie';
import {
  collectEntry,
  fromMovieTracking,
  newMovie,
  type CollectionEntry,
  type Tracking
} from '../../src/lib/tracking';

function makeEntry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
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

function makeCollection(
  entryOverrides: Partial<CatalogEntry> = {},
  trackingOverrides: Partial<Tracking> = {}
): CollectionEntry {
  const entry = makeEntry(entryOverrides);
  const base = collectEntry(entry, 1024);
  return {
    entry,
    tracking: { ...base.tracking, ...trackingOverrides }
  };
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
  items: CollectionEntry[],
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
    const serverItem = makeCollection(
      { ...entry, id: crypto.randomUUID(), title: 'Dune (canonical)' },
      { version: 3, priority: 'high', queueOrder: 42 }
    );
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.collection).toHaveLength(1));
    await lib.save({ ...lib.collection[0].tracking, notes: 'offline edit' });
    await vi.waitFor(() => expect(lib.collection[0].tracking.notes).toBe('offline edit'));
    expect(lib.collection[0].entry.title).toBe(entry.title);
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
        expect(JSON.parse(String(init.body))).toEqual({ entry, collect: true });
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
    await lib.save({ ...lib.collection[0].tracking, favourite: true });
    await vi.waitFor(() => expect(lib.collection[0].tracking.favourite).toBe(true));
    expect(lib.pending).toHaveLength(1);
    postResponse.resolve(Response.json({ entry: serverItem.entry, collection: serverItem }));

    await firstPutStarted.promise;
    await vi.waitFor(() =>
      expect(lib.collection.map((item) => item.entry.id)).toEqual([serverItem.entry.id])
    );
    await lib.save({ ...lib.collection[0].tracking, notes: 'edit during PUT' });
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
    expect(lib.collection).toEqual([server]);
  });

  it('keeps a catalog-only add offline across reload without creating personal tracking', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const entry = makeEntry({ references: [] });
    await lib.add(entry, false);
    await vi.waitFor(() => expect(lib.catalog).toEqual([entry]));
    expect(lib.pending).toHaveLength(1);
    expect(lib.collection).toEqual([]);
    await expect(lib.save(collectEntry(entry, 1).tracking)).rejects.toThrow(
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
        return Response.json({ entry, collection: null });
      }
      return Response.json(String(input) === '/api/catalog' ? [entry] : []);
    });
    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(0));
    expect(writes).toEqual([['/api/catalog', 'POST', { entry, collect: false }]]);
    expect(reloaded.catalog).toEqual([entry]);
    expect(reloaded.collection).toEqual([]);
  });

  it('reuses an exact pending reference without merging manual entries or changing Tracking', async () => {
    const queued = makeCollection({}, { status: 'queued', queueOrder: 42, version: 1 });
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
      expect(lib.collection).toEqual([queued]);
    });
  });

  it('replays a lost catalog acknowledgement across reload with the same key and provider identity', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const draft = makeEntry({ title: 'Offline title' });
    const server = makeCollection({ references: draft.references }, { version: 1, queueOrder: 42 });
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
        return Response.json({ entry: server.entry, collection: server });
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
      ...reloaded.collection[0].tracking,
      notes: 'changed after lost acknowledgement'
    });
    await vi.waitFor(() =>
      expect(reloaded.collection[0].tracking.notes).toBe('changed after lost acknowledgement')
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
    expect(reloaded.collection).toEqual([saved]);
  });

  it.each(['unedited', 'Use server', 'Keep local'])(
    'settles a lost collect acknowledgement after remote deletion: %s',
    async (resolution) => {
      const draft = makeEntry({ title: 'Offline title' });
      const membership = makeCollection(
        resolution === 'unedited'
          ? { references: draft.references }
          : {
              id: draft.id,
              references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '123' }]
            },
        { version: 1 }
      );
      const canonical = membership.entry;
      const tombstone: CollectionEntry = {
        entry: canonical,
        tracking: { ...membership.tracking, version: 2, deleted: true }
      };
      const recollected: CollectionEntry = {
        entry: canonical,
        tracking: { ...membership.tracking, version: 3, deleted: false }
      };
      const unrelated = makeCollection(
        {
          title: 'Arrival',
          references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '329865' }]
        },
        { version: 1 }
      );
      const notes = 'edited after the lost acknowledgement';
      const writes: Array<[string, string, string | null, unknown]> = [];
      let collectKey: string | null = null;
      let serverItem: CollectionEntry | undefined;
      let otherItem: CollectionEntry | undefined;

      fetchSpy.mockImplementation(async (input, init) => {
        const path = String(input);
        if (!init?.method) {
          return snapshot(
            input,
            [serverItem, otherItem].filter((item): item is CollectionEntry => item !== undefined)
          );
        }

        const key = new Headers(init.headers).get('Idempotency-Key');
        const body = JSON.parse(String(init.body));
        writes.push([path, init.method, key, body]);
        if (path === '/api/catalog' && init.method === 'POST') {
          if (body.entry.id === unrelated.entry.id) {
            otherItem = unrelated;
            return Response.json({ entry: unrelated.entry, collection: otherItem });
          }
          if (!serverItem) {
            collectKey = key;
            serverItem = membership;
            throw new TypeError('Lost response after commit');
          }
          if (key === collectKey) return Response.json({ entry: canonical, collection: null });
          serverItem = recollected;
          return Response.json({ entry: canonical, collection: serverItem });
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
      await vi.waitFor(() => expect(lib.collection[0]?.entry.id).toBe(draft.id));
      setOnline(true);
      await lib.sync();
      expect(lib.warning).toContain('Local edits are kept');
      expect(collectKey).toBeTruthy();
      const collect = ['/api/catalog', 'POST', collectKey, { entry: draft, collect: true }];
      expect(writes).toEqual([collect]);

      serverItem = tombstone;
      setOnline(false);
      if (resolution !== 'unedited') await lib.save({ ...lib.collection[0].tracking, notes });
      await lib.add(unrelated.entry, true);
      setOnline(true);
      await lib.sync();
      await vi.waitFor(() => {
        expect(lib.catalog).toHaveLength(2);
        expect(lib.catalog).toContainEqual(canonical);
        expect(lib.collection).toContainEqual(unrelated);
      });
      expect(lib.warning).toBe('');
      expect(lib.catalogErrors).toEqual([]);
      expect(writes).toHaveLength(3);
      expect(writes.filter(([, , key]) => key === collectKey)).toEqual([collect, collect]);
      expect(writes).toContainEqual([
        '/api/catalog',
        'POST',
        expect.any(String),
        { entry: unrelated.entry, collect: true }
      ]);
      expect(lib.rows).toContainEqual(
        expect.objectContaining(
          resolution === 'unedited'
            ? { tracking: tombstone.tracking }
            : { conflict: expect.objectContaining({ deleted: true }) }
        )
      );

      if (resolution === 'unedited') {
        const remote = makeCollection(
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
        await vi.waitFor(() => expect(lib.collection).toContainEqual(remote));
        expect(lib.collection).toHaveLength(2);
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
          expect(reloaded.collection).toEqual([unrelated]);
        });
        expect(writes).toHaveLength(3);
      } else {
        await reloaded.save(conflict.tracking, true);
        await vi.waitFor(() => {
          expect(reloaded.syncing).toBe(false);
          expect(reloaded.pending).toEqual([]);
          expect(reloaded.collection).toContainEqual({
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
          ['/api/catalog', 'POST', expect.any(String), { entry: canonical, collect: true }],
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
    const baseItem = makeCollection(
      { title: 'Arrival' },
      { version: 1, status: 'queued', queueOrder: 1024, notes: 'base' }
    );
    const otherQueued = makeCollection(
      {
        title: 'Contact',
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '686' }]
      },
      { version: 1, status: 'queued', queueOrder: 2048 }
    );
    const serverConflict: CollectionEntry = {
      entry: baseItem.entry,
      tracking: { ...baseItem.tracking, version: 2, notes: 'edited on phone' }
    };

    fetchSpy.mockImplementation(async (input) => snapshot(input, [baseItem, otherQueued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.collection).toHaveLength(2));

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
    expect(lib.collection.find((m) => m.entry.id === baseItem.entry.id)?.tracking.version).toBe(3);

    // Trigger another 409 conflict, then test "Use server" via discard(row).
    const serverV4: CollectionEntry = {
      entry: baseItem.entry,
      tracking: {
        ...lib.collection.find((m) => m.entry.id === baseItem.entry.id)!.tracking,
        version: 4,
        notes: 'server wins'
      }
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return Response.json(serverV4, { status: 409 });
      return snapshot(input, [serverV4, otherQueued]);
    });

    await lib.save({
      ...lib.collection.find((m) => m.entry.id === baseItem.entry.id)!.tracking,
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
    const serverItem = makeCollection(
      { title: 'Moon' },
      { version: 1, updatedAt: '2026-02-01T10:00:00.000Z' }
    );
    fetchSpy.mockImplementation(async (input) => snapshot(input, [serverItem]));

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.collection).toHaveLength(1));

    const staleCopy: Tracking = {
      ...serverItem.tracking,
      updatedAt: '2026-01-01T00:00:00.000Z',
      notes: 'stale'
    };
    await expect(lib.save(staleCopy)).rejects.toThrow(
      'This movie changed. Reopen it to see the latest edits.'
    );
    expect(lib.collection[0].tracking.notes).toBe('');
  });

  it.each([
    [400, { message: 'Invalid tracking payload.' }, 'Invalid tracking payload.'],
    [404, {}, 'Could not save movie.'],
    [422, { message: 'Entry rejected.' }, 'Entry rejected.']
  ])(
    'sets row.error on %i response and allows discard() to restore the server base',
    async (status, body, expectedMessage) => {
      const syncedItem = makeCollection({ title: 'Heat' }, { version: 1, notes: 'original' });
      fetchSpy.mockImplementation(async (input) => snapshot(input, [syncedItem]));

      const { lib } = createLibrary();
      await vi.waitFor(() => expect(lib.collection).toHaveLength(1));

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
    expect(lib.collection).toHaveLength(1);

    await lib.discardCatalog(lib.catalogErrors[0].key);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));
    expect(lib.catalog).toEqual([]);
    expect(lib.collection).toEqual([]);
  });

  it('does not attach stale 400/422 error if a newer local edit superseded the in-flight PUT', async () => {
    const item = makeCollection({ title: 'Solaris' }, { version: 1 });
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
    const old = makeCollection({}, { version: 1, notes: 'old notes' });
    const entry = old.entry;
    fetchSpy.mockImplementation(async (input) => snapshot(input, [old]));
    const { lib, owner } = createLibrary();
    await vi.waitFor(() => expect(lib.collection).toEqual([old]));
    setOnline(false);
    await lib.save({ ...old.tracking, deleted: true });
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(2));

    const writes: Array<string | undefined> = [];
    const recollected: CollectionEntry = {
      entry,
      tracking: {
        ...collectEntry(entry, 1, '2026-05-04T12:00:00.000Z').tracking,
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
        expect(JSON.parse(String(init.body))).toEqual({ entry, collect: true });
        server = recollected;
        return Response.json({ entry, collection: server });
      }
      return snapshot(input, [server]);
    });

    setOnline(true);
    await lib.sync();

    expect(writes).toEqual(['PUT', 'POST']);
    await vi.waitFor(() => expect(lib.collection).toEqual([recollected]));
    expect(lib.catalog).toEqual([entry]);
    expect(lib.pending).toHaveLength(0);
  });

  it('merges remote pulls without clobbering pending rows, persists ETags across reload, refreshes changed references, and backs off on failure', async () => {
    const itemA = makeCollection({ title: 'Movie A' }, { version: 1, notes: 'v1' });
    const itemB = makeCollection(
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
      expect(lib.collection).toHaveLength(2);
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
      expect(reloaded.collection).toHaveLength(2);
    });
    expect(reloadHeaders.get('/api/tracking')).toBe('"etag-1"');
    expect(reloadHeaders.get('/api/catalog')).toBe('"catalog-1"');

    // Make a local pending edit to itemA while offline so pull must skip it.
    setOnline(false);
    await reloaded.save({ ...itemA.tracking, notes: 'local pending edit' });
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(1));

    const itemC = makeCollection(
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
    const serverA: CollectionEntry = {
      entry: itemA.entry,
      tracking: { ...itemA.tracking, version: 5, notes: 'remote v5' }
    };
    const serverB: CollectionEntry = {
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
    await vi.waitFor(() => expect(reloaded.collection).toHaveLength(3));

    expect(capturedIfNoneMatch.get('/api/tracking')).toBe('"etag-1"');
    expect(capturedIfNoneMatch.get('/api/catalog')).toBe('"catalog-1"');
    await vi.waitFor(() => expect(reloaded.catalog).toContainEqual(catalogOnly));
    const rowA = reloaded.rows.find((r) => r.entryId === itemA.entry.id) as Row;
    expect(rowA.pending).toBeTruthy();
    expect(rowA.tracking.notes).toBe('local pending edit');
    expect(reloaded.collection.find((m) => m.entry.id === itemB.entry.id)?.tracking.notes).toBe(
      'remote v2'
    );
    expect(reloaded.collection.find((m) => m.entry.id === itemC.entry.id)?.entry.title).toBe(
      'Movie C'
    );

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
      expect(
        reloaded.collection.find((m) => m.entry.id === itemB.entry.id)?.entry.references
      ).toEqual(enrichedEntryB.references);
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

    // Open upgraded client offline first to verify in-place Dexie v2 -> v4 conversion without network.
    setOnline(false);
    const { lib, stop } = createLibrary(owner);
    await vi.waitFor(() => expect(lib.collection).toHaveLength(1));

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
    await vi.waitFor(() => expect(reloaded.collection).toHaveLength(1));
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
    await vi.waitFor(() => expect(freshDevice.collection).toHaveLength(1));
    expect(freshDevice.collection[0]).toEqual({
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
        const body = JSON.parse(String(init.body)) as { entry: CatalogEntry; collect: boolean };
        const key = new Headers(init.headers).get('Idempotency-Key');
        order.push(`POST:${key}:${body.collect}`);
        if (key === addOnlyKey) {
          serverEntries.set(canonicalAddOnly.id, canonicalAddOnly);
          return Response.json({ entry: canonicalAddOnly, collection: null });
        }
        if (key === addCollectKey) {
          serverEntries.set(canonicalAddCollect.id, canonicalAddCollect);
          const initial = { ...collectEntry(canonicalAddCollect, 100).tracking, version: 1 };
          serverTracking.set(canonicalAddCollect.id, initial);
          return Response.json({
            entry: canonicalAddCollect,
            collection: { entry: canonicalAddCollect, tracking: initial }
          });
        }
        if (key === reCollectKey) {
          expect(serverTracking.get(tombstoneMovie.id)?.deleted).toBe(true);
          const restored = { ...collectEntry(canonicalRecollect, 200).tracking, version: 4 };
          serverTracking.set(canonicalRecollect.id, restored);
          return Response.json({
            entry: canonicalRecollect,
            collection: { entry: canonicalRecollect, tracking: restored }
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
        reloaded.collection.find((c) => c.entry.id === canonicalAddCollectId)?.tracking
      ).toMatchObject({
        version: 2,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 12 },
        notes: 'offline draft note'
      });
    });
    // Recollected item exists once at canonical UUID; add-only item is in catalog but not collection.
    expect(reloaded.collection.filter((c) => c.entry.id === tombstoneMovie.id)).toHaveLength(1);
    expect(reloaded.catalog.some((e) => e.id === addOnlyEntry.id)).toBe(true);
    expect(reloaded.collection.some((c) => c.entry.id === addOnlyEntry.id)).toBe(false);
    // Unresolved conflict and errored draft remain intact.
    expect(reloaded.rows.find((r) => r.entryId === conflictBase.id)?.conflict).toEqual(
      fromMovieTracking(conflictServer)
    );
    expect(reloaded.rows.find((r) => r.entryId === erroredMovie.id)?.error).toBe(
      'Progress exceeds runtime.'
    );
  });
});
