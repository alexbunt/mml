import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Library, type Row } from '../../src/lib/library.svelte';
import type { Movie } from '../../src/lib/movie';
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
    return { lib, owner };
  }

  beforeEach(() => {
    setOnline(true);
    localStorage.clear();
    fetchSpy = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json([], { headers: { etag: '"init"' } }));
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

  it('preserves concurrent local edits made while a PUT is in flight and rebases base & version', async () => {
    setOnline(false);
    const { lib } = createLibrary();
    const initial = makeMovie({
      title: 'Dune',
      notes: 'first edit',
      updatedAt: '2026-01-01T00:00:00.000Z'
    });
    await lib.save(initial);
    await vi.waitFor(() => expect(lib.rows).toHaveLength(1));

    const firstPutStarted = deferred<void>();
    const firstPutResponse = deferred<Response>();
    const putPayloads: Movie[] = [];
    const putKeys: string[] = [];

    fetchSpy.mockImplementation(async (input, init) => {
      const url = String(input);
      if (init?.method === 'PUT' && url === '/api/movies') {
        const body = JSON.parse(String(init.body)) as Movie;
        putPayloads.push(body);
        putKeys.push(new Headers(init.headers).get('Idempotency-Key') ?? '');
        if (putPayloads.length === 1) {
          firstPutStarted.resolve();
          return firstPutResponse.promise;
        }
        return Response.json({ ...body, version: body.version + 1 });
      }
      return Response.json([putPayloads.length ? { ...putPayloads.at(-1)!, version: 2 } : initial]);
    });

    setOnline(true);
    const syncPromise = lib.sync();
    await firstPutStarted.promise;

    // Make a second local edit while the first PUT is still in flight.
    const afterFirstSave = lib.rows[0].movie;
    const secondEdit: Movie = { ...afterFirstSave, notes: 'second concurrent edit' };
    await lib.save(secondEdit);
    await vi.waitFor(() => expect(lib.rows[0].movie.notes).toBe('second concurrent edit'));

    // First PUT resolves with server version 1 of the first edit.
    const serverV1: Movie = { ...putPayloads[0], version: 1 };
    firstPutResponse.resolve(Response.json(serverV1));

    await syncPromise;
    await vi.waitFor(() => expect(lib.pending).toHaveLength(0));

    // Both edits were pushed in order, and the second edit was rebased onto version 1 before upload.
    expect(putPayloads).toHaveLength(2);
    expect(putPayloads[0].notes).toBe('first edit');
    expect(putPayloads[0].version).toBe(0);
    expect(putPayloads[1].notes).toBe('second concurrent edit');
    expect(putPayloads[1].version).toBe(1);
    expect(putKeys[0]).not.toBe(putKeys[1]);
    expect(lib.movies[0].notes).toBe('second concurrent edit');
    expect(lib.movies[0].version).toBe(2);
  });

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
      version: 1,
      status: 'queued',
      queueOrder: 2048
    });
    const serverConflict: Movie = { ...baseMovie, version: 2, notes: 'edited on phone' };

    fetchSpy.mockResolvedValueOnce(Response.json([baseMovie, otherQueued]));
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(2));

    // Local edit hits 409 conflict on push.
    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') return Response.json(serverConflict, { status: 409 });
      return Response.json([serverConflict, otherQueued]);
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
    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Movie;
        pushed.push(body);
        return Response.json({ ...body, version: body.version + 1 });
      }
      return Response.json([{ ...pushed[0], version: 3 }, otherQueued]);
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
    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT') return Response.json(serverV4, { status: 409 });
      return Response.json([serverV4, otherQueued]);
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
    fetchSpy.mockResolvedValue(Response.json([serverMovie]));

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
    'sets row.error on %i response and allows discard() to restore base or delete unsynced row',
    async (status, body, expectedMessage) => {
      const syncedMovie = makeMovie({ title: 'Heat', version: 1, notes: 'original' });
      fetchSpy.mockResolvedValueOnce(Response.json([syncedMovie]));

      const { lib } = createLibrary();
      await vi.waitFor(() => expect(lib.movies).toHaveLength(1));

      // Existing movie edit fails -> row.error set -> discard() restores base.
      fetchSpy.mockImplementation(async (_input, init) => {
        if (init?.method === 'PUT') return Response.json(body, { status });
        return Response.json([syncedMovie]);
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

      // Unsynced new movie fails -> row.error set -> discard() deletes row completely.
      const unsynced = makeMovie({ title: 'Unsynced Film', version: 0 });
      await lib.save(unsynced);
      await vi.waitFor(() =>
        expect(lib.rows.find((r) => r.movie.id === unsynced.id)?.error).toBe(expectedMessage)
      );

      const erroredNew = lib.rows.find((r) => r.movie.id === unsynced.id)!;
      await lib.discard(erroredNew);
      await vi.waitFor(() =>
        expect(lib.rows.find((r) => r.movie.id === unsynced.id)).toBeUndefined()
      );
    }
  );

  it('does not attach stale 400/422 error if a newer local edit superseded the in-flight PUT', async () => {
    setOnline(false);
    const { lib } = createLibrary();
    const movie = makeMovie({ title: 'Solaris', notes: 'invalid draft' });
    await lib.save(movie);
    await vi.waitFor(() => expect(lib.rows).toHaveLength(1));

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
        return Response.json({ ...payload, version: 1 });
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
    expect(lib.rows[0].movie.version).toBe(1);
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

  it('pushes soft-deletes before active creates/updates and sends tenant headers', async () => {
    setOnline(false);
    const { lib, owner } = createLibrary();

    const activeFirst = makeMovie({ title: 'Re-added Alien', tmdbId: 348, deleted: false });
    await lib.save(activeFirst);
    // Ensure a later timestamp for the soft-deleted row so ordering must come from `deleted` priority, not time.
    await new Promise((r) => setTimeout(r, 5));
    const softDeleted = makeMovie({ title: 'Old Alien', tmdbId: 348, version: 1, deleted: true });
    await lib.save(softDeleted);
    await vi.waitFor(() => expect(lib.pending).toHaveLength(2));

    const pushedOrder: Array<{
      id: string;
      deleted: boolean;
      userHeader: string | null;
      idempotencyKey: string | null;
    }> = [];
    fetchSpy.mockImplementation(async (_input, init) => {
      const headers = new Headers(init?.headers);
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Movie;
        pushedOrder.push({
          id: body.id,
          deleted: body.deleted,
          userHeader: headers.get('X-MML-User'),
          idempotencyKey: headers.get('Idempotency-Key')
        });
        return Response.json({ ...body, version: body.version + 1 });
      }
      return Response.json([]);
    });

    setOnline(true);
    await lib.sync();

    expect(pushedOrder).toHaveLength(2);
    expect(pushedOrder[0].id).toBe(softDeleted.id);
    expect(pushedOrder[0].deleted).toBe(true);
    expect(pushedOrder[1].id).toBe(activeFirst.id);
    expect(pushedOrder[1].deleted).toBe(false);
    for (const req of pushedOrder) {
      expect(req.userHeader).toBe(owner);
      expect(req.idempotencyKey).toBeTruthy();
    }
  });

  it('merges remote pulls without clobbering pending rows, honors ETag 304, and schedules backoff on failure', async () => {
    const movieA = makeMovie({ title: 'Movie A', version: 1, notes: 'v1' });
    const movieB = makeMovie({ title: 'Movie B', version: 1, notes: 'v1' });

    fetchSpy.mockResolvedValueOnce(
      Response.json([movieA, movieB], { headers: { etag: '"etag-1"' } })
    );
    const { lib } = createLibrary();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(2));

    // Make a local pending edit to movieA while offline so pull must skip it.
    setOnline(false);
    await lib.save({ ...movieA, notes: 'local pending edit' });
    await vi.waitFor(() => expect(lib.pending).toHaveLength(1));

    // Next sync: server rejects PUT? No, suppose we keep movieA errored (still pending, skipped in push)
    // and check pull merge skips pending movieA while updating movieB and adding movieC.
    const movieC = makeMovie({ title: 'Movie C', version: 1 });
    const serverA: Movie = { ...movieA, version: 5, notes: 'remote v5' };
    const serverB: Movie = { ...movieB, version: 2, notes: 'remote v2' };

    let capturedIfNoneMatch: string | null = null;
    fetchSpy.mockImplementation(async (_input, init) => {
      if (init?.method === 'PUT')
        return Response.json({ message: 'Hold pending' }, { status: 422 });
      capturedIfNoneMatch = new Headers(init?.headers).get('If-None-Match');
      return Response.json([serverA, serverB, movieC], { headers: { etag: '"etag-2"' } });
    });

    setOnline(true);
    await lib.sync();
    await vi.waitFor(() => expect(lib.movies).toHaveLength(3));

    expect(capturedIfNoneMatch).toBe('"etag-1"');
    const rowA = lib.rows.find((r) => r.movie.id === movieA.id) as Row;
    expect(rowA.pending).toBeTruthy();
    expect(rowA.movie.notes).toBe('local pending edit'); // Pending row was NOT overwritten by remote pull.
    expect(lib.movies.find((m) => m.id === movieB.id)?.notes).toBe('remote v2');
    expect(lib.movies.find((m) => m.id === movieC.id)?.title).toBe('Movie C');

    // Subsequent sync sends If-None-Match: "etag-2" and handles 304 without reading body.
    const jsonSpy = vi.fn();
    fetchSpy.mockImplementationOnce(async (_input, init) => {
      expect(new Headers(init?.headers).get('If-None-Match')).toBe('"etag-2"');
      return {
        status: 304,
        ok: false,
        headers: new Headers(),
        json: jsonSpy
      } as unknown as Response;
    });
    await lib.sync();
    expect(jsonSpy).not.toHaveBeenCalled();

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
