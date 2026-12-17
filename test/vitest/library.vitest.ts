import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Library, type Row } from '../../src/lib/library.svelte';
import type { CatalogEntry, Movie } from '../../src/lib/movie';
import { newMovie } from '../../src/lib/tracking';

function makeMovie(overrides: Partial<Movie> = {}): Movie {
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

function entryFrom({ id, title, year, tmdbId, poster, overview, runtime }: Movie): CatalogEntry {
  return { id, title, year, tmdbId, poster, overview, runtime };
}

function snapshot(input: RequestInfo | URL, movies: Movie[]) {
  return Response.json(String(input) === '/api/catalog' ? movies.map(entryFrom) : movies);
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
    const entry = entryFrom(makeMovie({ title: 'Dune' }));
    const serverMovie = makeMovie({
      ...entry,
      id: crypto.randomUUID(),
      title: 'Dune (canonical)',
      version: 3,
      priority: 'high',
      queueOrder: 42
    });
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.movies).toHaveLength(1));
    await lib.save({ ...lib.movies[0], title: 'Not a metadata edit', notes: 'offline edit' });
    await vi.waitFor(() => expect(lib.movies[0].notes).toBe('offline edit'));
    expect(lib.movies[0].title).toBe(entry.title);
    expect(lib.pending).toHaveLength(1);

    const postStarted = deferred<void>();
    const postResponse = deferred<Response>();
    const firstPutStarted = deferred<void>();
    const firstPutResponse = deferred<Response>();
    const putPayloads: Movie[] = [];
    const putKeys: Array<string | null> = [];
    let server = serverMovie;

    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/catalog' && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ entry, collect: true });
        postStarted.resolve();
        return postResponse.promise;
      }
      if (String(input) === '/api/movies' && init?.method === 'PUT') {
        const body: Movie = JSON.parse(String(init.body));
        putPayloads.push(body);
        putKeys.push(new Headers(init.headers).get('Idempotency-Key'));
        server = { ...body, version: body.version + 1 };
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
    await lib.save({ ...lib.movies[0], favourite: true });
    await vi.waitFor(() => expect(lib.movies[0].favourite).toBe(true));
    expect(lib.pending).toHaveLength(1);
    postResponse.resolve(Response.json({ entry: entryFrom(serverMovie), movie: serverMovie }));

    await firstPutStarted.promise;
    await vi.waitFor(() => expect(lib.movies.map((movie) => movie.id)).toEqual([serverMovie.id]));
    await lib.save({ ...lib.movies[0], notes: 'edit during PUT' });
    firstPutResponse.resolve(Response.json(server));

    await syncing;
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));
    expect(putPayloads).toEqual([
      expect.objectContaining({
        id: serverMovie.id,
        title: serverMovie.title,
        version: 3,
        notes: 'offline edit',
        favourite: true,
        priority: 'high',
        queueOrder: 42
      }),
      expect.objectContaining({ id: serverMovie.id, version: 4, notes: 'edit during PUT' })
    ]);
    expect(putKeys[0]).not.toBe(putKeys[1]);
    expect(lib.catalog).toEqual([entryFrom(serverMovie)]);
    expect(lib.movies).toEqual([server]);
  });

  it('keeps a catalog-only add offline across reload without creating a personal movie', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const entry = entryFrom(makeMovie({ tmdbId: null }));
    await lib.add(entry, false);
    await vi.waitFor(() => expect(lib.catalog).toEqual([entry]));
    expect(lib.pending).toHaveLength(1);
    expect(lib.movies).toEqual([]);
    await expect(lib.save(makeMovie(entry))).rejects.toThrow('This movie is not in your library.');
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
        return Response.json({ entry, movie: null });
      }
      return Response.json(String(input) === '/api/catalog' ? [entry] : []);
    });
    setOnline(true);
    await reloaded.sync();
    await vi.waitFor(() => expect(reloaded.pending).toHaveLength(0));
    expect(writes).toEqual([['/api/catalog', 'POST', { entry, collect: false }]]);
    expect(reloaded.catalog).toEqual([entry]);
    expect(reloaded.movies).toEqual([]);
  });

  it('reuses an exact pending reference without merging manual entries or changing Tracking', async () => {
    const queued = makeMovie({ status: 'queued', queueOrder: 42, version: 1 });
    fetchSpy.mockImplementation(async (input) => snapshot(input, [queued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.catalog).toEqual([entryFrom(queued)]));
    setOnline(false);
    const first = entryFrom(makeMovie({ title: 'Arrival', year: 2016, tmdbId: 329865 }));
    const manual = { ...first, id: crypto.randomUUID(), tmdbId: null };
    const otherManual = { ...manual, id: crypto.randomUUID() };
    await lib.add(first, false);
    await lib.add({ ...first, id: crypto.randomUUID() }, false);
    await lib.add(manual, false);
    await lib.add(otherManual, false);
    await expect(lib.add({ ...first, id: queued.id }, true)).rejects.toThrow('Merge conflict');
    await expect(lib.add({ ...first, id: manual.id }, true)).rejects.toThrow('Merge conflict');

    await vi.waitFor(() => {
      expect(lib.catalog).toHaveLength(4);
      expect(lib.catalog).toEqual(
        expect.arrayContaining([entryFrom(queued), first, manual, otherManual])
      );
      expect(lib.pending).toHaveLength(3);
      expect(lib.movies).toEqual([queued]);
    });
  });

  it('replays a lost catalog acknowledgement across reload with the same key and TMDB identity', async () => {
    setOnline(false);
    const { lib, owner, stop } = createLibrary();
    const draft = entryFrom(makeMovie({ title: 'Offline title' }));
    const server = makeMovie({ tmdbId: draft.tmdbId, version: 1, queueOrder: 42 });
    const canonical = entryFrom(server);
    await lib.add(draft, true);
    await vi.waitFor(() => expect(lib.catalog).toEqual([draft]));
    const posts = new Map<string | null, string>();
    const replayed: Array<string | null> = [];
    const puts: Movie[] = [];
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
        return Response.json({ entry: canonical, movie: server });
      }
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)));
        saved = { ...puts[puts.length - 1], version: 2 };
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
    await reloaded.save({ ...reloaded.movies[0], notes: 'changed after lost acknowledgement' });
    await vi.waitFor(() =>
      expect(reloaded.movies[0].notes).toBe('changed after lost acknowledgement')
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
        id: canonical.id,
        version: 1,
        queueOrder: 42,
        notes: 'changed after lost acknowledgement'
      })
    ]);
    expect(reloaded.catalog).toEqual([canonical]);
    expect(reloaded.movies).toEqual([saved]);
  });

  it.each(['unedited', 'Use server', 'Keep local'])(
    'settles a lost collect acknowledgement after remote deletion: %s',
    async (resolution) => {
      const draft = entryFrom(makeMovie({ title: 'Offline title' }));
      const membership = makeMovie(
        resolution === 'unedited'
          ? { version: 1, tmdbId: draft.tmdbId }
          : { version: 1, id: draft.id, tmdbId: 123 }
      );
      const canonical = entryFrom(membership);
      const tombstone = { ...membership, version: 2, deleted: true };
      const recollected = { ...membership, version: 3 };
      const unrelated = makeMovie({ title: 'Arrival', tmdbId: 329865, version: 1 });
      const notes = 'edited after the lost acknowledgement';
      const writes: Array<[string, string, string | null, unknown]> = [];
      let collectKey: string | null = null;
      let serverMovie: Movie | undefined;
      let otherMovie: Movie | undefined;

      fetchSpy.mockImplementation(async (input, init) => {
        const path = String(input);
        if (!init?.method)
          return snapshot(
            input,
            [serverMovie, otherMovie].filter((movie) => movie !== undefined)
          );

        const key = new Headers(init.headers).get('Idempotency-Key');
        const body = JSON.parse(String(init.body));
        writes.push([path, init.method, key, body]);
        if (path === '/api/catalog' && init.method === 'POST') {
          if (body.entry.id === unrelated.id) {
            otherMovie = unrelated;
            return Response.json({ entry: entryFrom(unrelated), movie: otherMovie });
          }
          if (!serverMovie) {
            collectKey = key;
            serverMovie = membership;
            throw new TypeError('Lost response after commit');
          }
          if (key === collectKey) return Response.json({ entry: canonical, movie: null });
          serverMovie = recollected;
          return Response.json({ entry: canonical, movie: serverMovie });
        }
        if (path === '/api/movies' && init.method === 'PUT') {
          if (!serverMovie || serverMovie.deleted || body.version !== serverMovie.version)
            return Response.json(serverMovie, { status: 409 });
          serverMovie = { ...body, version: body.version + 1 };
          return Response.json(serverMovie);
        }
        throw new Error(`Unexpected request: ${init.method} ${path}`);
      });

      setOnline(false);
      const { lib, owner, stop } = createLibrary();
      await lib.add(draft, true);
      await vi.waitFor(() => expect(lib.movies[0]?.id).toBe(draft.id));
      setOnline(true);
      await lib.sync();
      expect(lib.warning).toContain('Local edits are kept');
      expect(collectKey).toBeTruthy();
      const collect = ['/api/catalog', 'POST', collectKey, { entry: draft, collect: true }];
      expect(writes).toEqual([collect]);

      serverMovie = tombstone;
      setOnline(false);
      if (resolution !== 'unedited') await lib.save({ ...lib.movies[0], notes });
      await lib.add(entryFrom(unrelated), true);
      setOnline(true);
      await lib.sync();
      await vi.waitFor(() => {
        expect(lib.catalog).toHaveLength(2);
        expect(lib.catalog).toContainEqual(canonical);
        expect(lib.movies).toContainEqual(unrelated);
      });
      expect(lib.warning).toBe('');
      expect(lib.catalogErrors).toEqual([]);
      expect(writes).toHaveLength(3);
      expect(writes.filter(([, , key]) => key === collectKey)).toEqual([collect, collect]);
      expect(writes).toContainEqual([
        '/api/catalog',
        'POST',
        expect.any(String),
        { entry: entryFrom(unrelated), collect: true }
      ]);
      expect(lib.rows).toContainEqual(
        expect.objectContaining(
          resolution === 'unedited'
            ? { movie: tombstone }
            : { conflict: expect.objectContaining({ deleted: true }) }
        )
      );

      if (resolution === 'unedited') {
        const remote = makeMovie({ title: 'Contact', tmdbId: 686, version: 1 });
        const fetchFromServer = fetchSpy.getMockImplementation()!;
        fetchSpy.mockImplementation(async (input, init) =>
          init?.method
            ? fetchFromServer(input, init)
            : snapshot(input, [tombstone, unrelated, remote])
        );
        await lib.sync();
        await vi.waitFor(() => expect(lib.movies).toContainEqual(remote));
        expect(lib.movies).toHaveLength(2);
        expect(lib.pending).toEqual([]);
        expect(lib.warning).toBe('');
        expect(writes).toHaveLength(3);
        return;
      }

      expect(lib.pending).toHaveLength(1);
      expect(lib.pendingRows).toMatchObject([
        {
          movie: { notes },
          conflict: { id: canonical.id, tmdbId: canonical.tmdbId, deleted: true }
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
        { movie: { notes }, conflict: { deleted: true } }
      ]);
      const [conflict] = reloaded.pendingRows;

      if (resolution === 'Use server') {
        await reloaded.discard(conflict);
        await vi.waitFor(() => {
          expect(reloaded.syncing).toBe(false);
          expect(reloaded.pending).toEqual([]);
          expect(reloaded.movies).toEqual([unrelated]);
        });
        expect(writes).toHaveLength(3);
      } else {
        await reloaded.save(conflict.movie, true);
        await vi.waitFor(() => {
          expect(reloaded.syncing).toBe(false);
          expect(reloaded.pending).toEqual([]);
          expect(reloaded.movies).toContainEqual({
            ...recollected,
            version: 4,
            notes,
            updatedAt: expect.any(String)
          });
        });
        expect(writes.slice(3)).toEqual([
          ['/api/catalog', 'POST', expect.any(String), { entry: canonical, collect: true }],
          [
            '/api/movies',
            'PUT',
            expect.any(String),
            expect.objectContaining({
              id: canonical.id,
              tmdbId: canonical.tmdbId,
              version: recollected.version,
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
    const baseMovie = makeMovie({
      title: 'Arrival',
      version: 1,
      status: 'queued',
      queueOrder: 1024,
      notes: 'base'
    });
    const otherQueued = makeMovie({
      title: 'Contact',
      tmdbId: 686,
      version: 1,
      status: 'queued',
      queueOrder: 2048
    });
    const serverConflict: Movie = { ...baseMovie, version: 2, notes: 'edited on phone' };

    fetchSpy.mockImplementation(async (input) => snapshot(input, [baseMovie, otherQueued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(2));

    // Local edit hits 409 conflict on push.
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return Response.json(serverConflict, { status: 409 });
      return snapshot(input, [serverConflict, otherQueued]);
    });

    await lib.save({ ...baseMovie, notes: 'edited on laptop' });
    await vi.waitFor(() =>
      expect(lib.rows.find((r) => r.movie.id === baseMovie.id)?.conflict).toEqual(serverConflict)
    );

    const conflictedRow = lib.rows.find((r) => r.movie.id === baseMovie.id)!;
    // Normal save() and moveQueue() are blocked while conflict exists.
    await expect(lib.save({ ...conflictedRow.movie, notes: 'another edit' })).rejects.toThrow(
      'Resolve the sync conflict before editing this movie.'
    );
    await expect(lib.moveQueue(baseMovie.id, 1)).rejects.toThrow(
      'Resolve the sync conflict before reordering this movie.'
    );

    // "Keep local" (save with resolve = true) rebases to conflict version and pushes cleanly.
    const pushed: Movie[] = [];
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Movie;
        pushed.push(body);
        return Response.json({ ...body, version: body.version + 1 });
      }
      return snapshot(input, [{ ...pushed[0], version: 3 }, otherQueued]);
    });

    await lib.save(conflictedRow.movie, true);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));

    expect(pushed).toHaveLength(1);
    expect(pushed[0].version).toBe(2);
    expect(pushed[0].notes).toBe('edited on laptop');
    expect(lib.rows.find((r) => r.movie.id === baseMovie.id)?.conflict).toBeUndefined();
    expect(lib.movies.find((m) => m.id === baseMovie.id)?.version).toBe(3);

    // Trigger another 409 conflict, then test "Use server" via discard(row).
    const serverV4: Movie = {
      ...lib.movies.find((m) => m.id === baseMovie.id)!,
      version: 4,
      notes: 'server wins'
    };
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return Response.json(serverV4, { status: 409 });
      return snapshot(input, [serverV4, otherQueued]);
    });

    await lib.save({ ...lib.movies.find((m) => m.id === baseMovie.id)!, notes: 'local loses' });
    await vi.waitFor(() =>
      expect(lib.rows.find((r) => r.movie.id === baseMovie.id)?.conflict).toEqual(serverV4)
    );

    const rowToDiscard = lib.rows.find((r) => r.movie.id === baseMovie.id)!;
    await lib.discard(rowToDiscard);
    await vi.waitFor(() => {
      const restored = lib.rows.find((r) => r.movie.id === baseMovie.id);
      expect(restored?.conflict).toBeUndefined();
      expect(restored?.pending).toBeUndefined();
      expect(restored?.movie).toEqual(serverV4);
    });
  });

  it('rejects stale saves when row.movie.updatedAt no longer matches', async () => {
    const serverMovie = makeMovie({
      title: 'Moon',
      version: 1,
      updatedAt: '2026-02-01T10:00:00.000Z'
    });
    fetchSpy.mockImplementation(async (input) => snapshot(input, [serverMovie]));

    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(1));

    const staleCopy: Movie = {
      ...serverMovie,
      updatedAt: '2026-01-01T00:00:00.000Z',
      notes: 'stale'
    };
    await expect(lib.save(staleCopy)).rejects.toThrow(
      'This movie changed. Reopen it to see the latest edits.'
    );
    expect(lib.movies[0].notes).toBe('');
  });

  it.each([
    [400, { message: 'Invalid movie payload.' }, 'Invalid movie payload.'],
    [404, {}, 'Could not save movie.'],
    [422, { message: 'Movie already in library.' }, 'Movie already in library.']
  ])(
    'sets row.error on %i response and allows discard() to restore the server base',
    async (status, body, expectedMessage) => {
      const syncedMovie = makeMovie({ title: 'Heat', version: 1, notes: 'original' });
      fetchSpy.mockImplementation(async (input) => snapshot(input, [syncedMovie]));

      const { lib } = createLibrary();
      await vi.waitFor(() => expect(lib.movies).toHaveLength(1));

      // Existing movie edit fails -> row.error set -> discard() restores base.
      fetchSpy.mockImplementation(async (input, init) => {
        if (init?.method === 'PUT') return Response.json(body, { status });
        return snapshot(input, [syncedMovie]);
      });

      await lib.save({ ...syncedMovie, notes: 'bad update' });
      await vi.waitFor(() =>
        expect(lib.rows.find((r) => r.movie.id === syncedMovie.id)?.error).toBe(expectedMessage)
      );

      const erroredExisting = lib.rows.find((r) => r.movie.id === syncedMovie.id)!;
      await lib.discard(erroredExisting);
      await vi.waitFor(() => {
        const restored = lib.rows.find((r) => r.movie.id === syncedMovie.id);
        expect(restored?.error).toBeUndefined();
        expect(restored?.pending).toBeUndefined();
        expect(restored?.movie.notes).toBe('original');
      });
    }
  );

  it('keeps a rejected POST and its drafts until catalog discard', async () => {
    const entry = entryFrom(makeMovie());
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
    expect(lib.movies).toHaveLength(1);

    await lib.discardCatalog(lib.catalogErrors[0].key);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));
    expect(lib.catalog).toEqual([]);
    expect(lib.movies).toEqual([]);
  });

  it('does not attach stale 400/422 error if a newer local edit superseded the in-flight PUT', async () => {
    const movie = makeMovie({ title: 'Solaris', version: 1 });
    fetchSpy.mockImplementation(async (input) => snapshot(input, [movie]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.rows).toHaveLength(1));
    setOnline(false);
    await lib.save({ ...movie, notes: 'invalid draft' });
    await vi.waitFor(() => expect(lib.pending).toHaveLength(1));

    const firstPutStarted = deferred<void>();
    const firstPutResponse = deferred<Response>();
    let putCount = 0;

    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') {
        putCount++;
        const payload = JSON.parse(String(init.body)) as Movie;
        if (putCount === 1) {
          firstPutStarted.resolve();
          return firstPutResponse.promise;
        }
        return Response.json({ ...payload, version: 2 });
      }
      return Response.json([]);
    });

    setOnline(true);
    const syncPromise = lib.sync();
    await firstPutStarted.promise;

    // Supersede with a valid local edit before the first PUT returns 422.
    await lib.save({ ...lib.rows[0].movie, notes: 'fixed draft' });
    firstPutResponse.resolve(Response.json({ message: 'Duplicate' }, { status: 422 }));

    await syncPromise;
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));

    expect(putCount).toBe(2);
    expect(lib.rows[0].error).toBeUndefined();
    expect(lib.rows[0].movie.notes).toBe('fixed draft');
    expect(lib.rows[0].movie.version).toBe(2);
  });

  it('clears localStorage mml-session and reloads on 401 response', async () => {
    localStorage.setItem('mml-session', JSON.stringify({ user: { id: 'u1' } }));
    const reloadSpy = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload: reloadSpy });

    setOnline(false);
    const { lib } = createLibrary('u1');
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 401 }));

    await expect(lib.request('movies')).rejects.toThrow('Sign in again.');
    expect(localStorage.getItem('mml-session')).toBeNull();
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it('pushes a soft-delete before collecting the same catalog ID and sends tenant headers', async () => {
    const old = makeMovie({ version: 1, notes: 'old notes' });
    const entry = entryFrom(old);
    fetchSpy.mockImplementation(async (input) => snapshot(input, [old]));
    const { lib, owner } = createLibrary();
    await vi.waitFor(() => expect(lib.movies).toEqual([old]));
    setOnline(false);
    await lib.save({ ...old, deleted: true });
    await lib.add(entry, true);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(2));

    const writes: Array<string | undefined> = [];
    const recollected = makeMovie({
      ...entry,
      version: 3,
      queueOrder: 1,
      updatedAt: '2026-05-04T12:00:00.000Z'
    });
    let server = old;
    fetchSpy.mockImplementation(async (input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-MML-User')).toBe(owner);
      if (init?.method) {
        writes.push(init.method);
        expect(headers.get('Idempotency-Key')).toBeTruthy();
      }
      if (init?.method === 'PUT') {
        const body: Movie = JSON.parse(String(init.body));
        expect(body).toMatchObject({ id: old.id, version: 1, deleted: true });
        server = { ...body, version: 2 };
        return Response.json(server);
      }
      if (init?.method === 'POST') {
        expect(server.deleted).toBe(true);
        expect(JSON.parse(String(init.body))).toEqual({ entry, collect: true });
        server = recollected;
        return Response.json({ entry, movie: server });
      }
      return snapshot(input, [server]);
    });

    setOnline(true);
    await lib.sync();

    expect(writes).toEqual(['PUT', 'POST']);
    await vi.waitFor(() => expect(lib.movies).toEqual([recollected]));
    expect(lib.catalog).toEqual([entry]);
    expect(lib.pending).toHaveLength(0);
  });

  it('merges remote pulls without clobbering pending rows, honors ETag 304, and schedules backoff on failure', async () => {
    const movieA = makeMovie({ title: 'Movie A', version: 1, notes: 'v1' });
    const movieB = makeMovie({ title: 'Movie B', tmdbId: 2, version: 1, notes: 'v1' });

    fetchSpy.mockImplementation(async (input) =>
      String(input) === '/api/catalog'
        ? Response.json([entryFrom(movieA), entryFrom(movieB)], {
            headers: { etag: '"catalog-1"' }
          })
        : Response.json([movieA, movieB], { headers: { etag: '"etag-1"' } })
    );
    const { lib } = createLibrary();
    await vi.waitFor(() => {
      expect(lib.syncing).toBe(false);
      expect(lib.movies).toHaveLength(2);
    });

    // Make a local pending edit to movieA while offline so pull must skip it.
    setOnline(false);
    await lib.save({ ...movieA, notes: 'local pending edit' });
    await vi.waitFor(() => expect(lib.pending).toHaveLength(1));

    const movieC = makeMovie({ title: 'Movie C', tmdbId: 3, version: 1 });
    const catalogOnly = entryFrom(makeMovie({ title: 'Catalog only', tmdbId: 4 }));
    const serverA: Movie = { ...movieA, version: 5, notes: 'remote v5' };
    const serverB: Movie = { ...movieB, version: 2, notes: 'remote v2' };

    const capturedIfNoneMatch = new Map<string, string | null>();
    const entries = [entryFrom(serverA), entryFrom(serverB), entryFrom(movieC), catalogOnly];
    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT')
        return Response.json({ message: 'Hold pending' }, { status: 422 });
      const path = String(input);
      capturedIfNoneMatch.set(path, new Headers(init?.headers).get('If-None-Match'));
      return path === '/api/catalog'
        ? Response.json(entries, { headers: { etag: '"catalog-2"' } })
        : Response.json([serverA, serverB, movieC], { headers: { etag: '"etag-2"' } });
    });

    setOnline(true);
    await lib.sync();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(3));

    expect(capturedIfNoneMatch.get('/api/movies')).toBe('"etag-1"');
    expect(capturedIfNoneMatch.get('/api/catalog')).toBe('"catalog-1"');
    await vi.waitFor(() => expect(lib.catalog).toContainEqual(catalogOnly));
    const rowA = lib.rows.find((r) => r.movie.id === movieA.id) as Row;
    expect(rowA.pending).toBeTruthy();
    expect(rowA.movie.notes).toBe('local pending edit'); // Pending row was NOT overwritten by remote pull.
    expect(lib.movies.find((m) => m.id === movieB.id)?.notes).toBe('remote v2');
    expect(lib.movies.find((m) => m.id === movieC.id)?.title).toBe('Movie C');

    const jsonSpy = vi.fn();
    fetchSpy.mockImplementation(async (input, init) => {
      const etag = String(input) === '/api/catalog' ? '"catalog-2"' : '"etag-2"';
      expect(new Headers(init?.headers).get('If-None-Match')).toBe(etag);
      return {
        status: 304,
        ok: false,
        headers: new Headers(),
        json: jsonSpy
      } as unknown as Response;
    });
    await lib.sync();
    expect(jsonSpy).not.toHaveBeenCalled();
    expect(lib.catalog).toContainEqual(catalogOnly);
    expect(lib.pending).toHaveLength(1);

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
    await lib.sync();
    expect(lib.warning).toBe('Sync unavailable. Local edits are kept on this device.');
    expect(scheduledDelays).toEqual([1500]);

    fetchSpy.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await lib.sync();
    expect(lib.warning).toBe('Sync unavailable. Local edits are kept on this device.');
    expect(scheduledDelays).toEqual([1500, 3000]);

    // Successful sync clears warning and resets reconnect backoff to 1500ms.
    fetchSpy.mockResolvedValueOnce({
      status: 304,
      ok: false,
      headers: new Headers()
    } as unknown as Response);
    await lib.sync();
    expect(lib.warning).toBe('');

    fetchSpy.mockResolvedValueOnce(new Response('Down again', { status: 503 }));
    await lib.sync();
    expect(scheduledDelays).toEqual([1500, 3000, 1500]);
  });
});
