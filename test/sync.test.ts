import { expect, test } from 'bun:test';
import type { CatalogEntry, Movie } from '../src/lib/movie';
import { newMovie } from '../src/lib/tracking';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';

type Account = { id: string; cookie: string };
type CatalogResult = { entry: CatalogEntry; movie: Movie | null };

async function registerUser(): Promise<Account> {
  const signup = await fetch(origin + '/api/auth/sign-up/email', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Sync test',
      email: `${crypto.randomUUID()}@example.test`,
      password: crypto.randomUUID()
    })
  });
  expect(signup.status).toBe(200);
  const { user } = (await signup.json()) as { user: { id: string } };
  const cookie = signup.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  return { id: user.id, cookie };
}

function get(path: 'catalog' | 'movies', account: Account, etag?: string) {
  return fetch(`${origin}/api/${path}`, {
    headers: {
      cookie: account.cookie,
      'X-MML-User': account.id,
      ...(etag ? { 'If-None-Match': etag } : {})
    }
  });
}

function mutate(
  path: 'catalog' | 'movies',
  account: Account,
  body: unknown,
  key = crypto.randomUUID()
) {
  return fetch(`${origin}/api/${path}`, {
    method: path === 'catalog' ? 'POST' : 'PUT',
    headers: {
      cookie: account.cookie,
      origin,
      'Content-Type': 'application/json',
      'X-MML-User': account.id,
      'Idempotency-Key': key
    },
    body: JSON.stringify(body)
  });
}

async function json<T>(response: Response, status = 200): Promise<T> {
  expect(response.status).toBe(status);
  return response.json();
}

function entry(title: string, year: number, tmdbId: number | null = null): CatalogEntry {
  return {
    id: crypto.randomUUID(),
    title,
    year,
    tmdbId,
    runtime: null,
    poster: null,
    overview: ''
  };
}

// devenv test runs the full application against a disposable PostgreSQL cluster.
test.skipIf(!integration)(
  'Dune can be added with or without collection, without sharing Tracking',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const dune1984 = entry('Dune', 1984, 841);
    const dune2021 = entry('Dune', 2021, 438631);
    const a = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune1984, collect: false })
    );
    expect(a.entry).toMatchObject({ title: 'Dune', year: 1984, tmdbId: dune1984.tmdbId });
    expect(a.movie).toBeNull();
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([]);

    const b = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune2021, collect: true })
    );
    expect(b.entry).toMatchObject({ title: 'Dune', year: 2021, tmdbId: dune2021.tmdbId });
    expect(b.movie).toMatchObject({ ...b.entry, version: 1, status: 'backlog', deleted: false });
    const aliceMovie = b.movie!;
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([aliceMovie]);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);

    const aliceEdit: Movie = {
      ...aliceMovie,
      title: 'Not the shared title',
      status: 'watching',
      queueOrder: 37,
      progress: 20,
      history: [{ started: '2026-01-01', finished: null }],
      rating: 9,
      notes: 'Alice only',
      priority: 'high',
      favourite: true,
      tags: ['alice-only']
    };
    const ghost = newMovie(entry('Ghost', 1990), 1);
    for (const edit of [aliceEdit, { ...aliceEdit, version: 0 }, ghost, { ...ghost, version: 1 }]) {
      expect((await mutate('movies', bob, edit)).status).toBe(404);
    }
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);

    const uncollected = { ...aliceEdit, ...a.entry };
    for (const version of [0, 1]) {
      expect((await mutate('movies', alice, { ...uncollected, version })).status).toBe(404);
    }

    const shared = await get('catalog', bob);
    const catalog = await json<CatalogEntry[]>(shared);
    expect(catalog).toContainEqual(a.entry);
    expect(catalog).toContainEqual(b.entry);
    for (const item of catalog) {
      expect(Object.keys(item).sort()).toEqual([
        'id',
        'overview',
        'poster',
        'runtime',
        'title',
        'tmdbId',
        'year'
      ]);
    }
    const catalogTag = shared.headers.get('etag') ?? '';
    expect(catalogTag).not.toBe('');
    expect((await get('catalog', bob, catalogTag)).status).toBe(304);

    const aliceUpdated = { ...aliceEdit, ...b.entry, version: 2 };
    expect(await json<Movie>(await mutate('movies', alice, aliceEdit))).toEqual(aliceUpdated);
    const bobCollect = await json<CatalogResult>(
      await mutate('catalog', bob, { entry: b.entry, collect: true })
    );
    expect(bobCollect.entry).toEqual(b.entry);
    expect(bobCollect.movie).toMatchObject({
      ...b.entry,
      status: 'backlog',
      version: 1,
      progress: 0,
      rating: null,
      notes: '',
      priority: 'normal',
      favourite: false,
      tags: [],
      history: [],
      deleted: false
    });
    const bobEdit = { ...bobCollect.movie!, notes: 'Bob only' };
    const bobUpdated = { ...bobEdit, version: 2 };
    expect(await json<Movie>(await mutate('movies', bob, bobEdit))).toEqual(bobUpdated);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([bobUpdated]);
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([aliceUpdated]);
    expect((await get('catalog', bob, catalogTag)).status).toBe(304);

    // Matching a TMDB entry by manual title and year must not merge the metadata.
    const manual = entry('Dune', 1984);
    expect(
      await json<CatalogResult>(await mutate('catalog', alice, { entry: manual, collect: false }))
    ).toEqual({ entry: manual, movie: null });
    const changed = await get('catalog', bob, catalogTag);
    expect(changed.headers.get('etag')).not.toBe(catalogTag);
    expect(await json<CatalogEntry[]>(changed)).toContainEqual(manual);
  },
  20000
);

test.skipIf(!integration)(
  'catalog and movie APIs require a matching signed-in user',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const candidate = entry('Moon', 2009);
    const rejected = entry('Ghost', 1990);
    const created = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: candidate, collect: true })
    );
    const aliceMovie = created.movie!;
    for (const account of [
      { id: '', cookie: '' },
      { id: alice.id, cookie: '' },
      { id: '', cookie: alice.cookie },
      { id: bob.id, cookie: alice.cookie }
    ]) {
      expect((await get('catalog', account)).status).toBe(401);
      expect((await get('movies', account)).status).toBe(401);
      expect((await mutate('catalog', account, { entry: rejected, collect: true })).status).toBe(
        401
      );
      expect(
        (await mutate('movies', account, { ...aliceMovie, notes: 'Unauthorized edit' })).status
      ).toBe(401);
      expect((await mutate('movies', account, { ...aliceMovie, version: 0 })).status).toBe(401);
    }
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([aliceMovie]);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);
    const catalog = await json<CatalogEntry[]>(await get('catalog', alice));
    expect(catalog.some((item) => item.id === rejected.id)).toBe(false);
  },
  20000
);

test.skipIf(!integration)(
  'Catalog identity conflicts cannot move references or change Tracking',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const firstId = (parseInt(crypto.randomUUID().slice(0, 8), 16) % 2000000000) + 1;
    const first = entry('Arrival', 2016, firstId);
    const second = entry('Arrival', 2016, firstId + 1);
    const created = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: first, collect: true })
    );
    const queued = await json<Movie>(
      await mutate('movies', alice, { ...created.movie!, status: 'queued', queueOrder: 42 })
    );
    await json<CatalogResult>(await mutate('catalog', bob, { entry: second, collect: false }));

    const collect = true;
    for (const proposed of [
      { ...first, id: second.id },
      { ...first, tmdbId: firstId + 2 },
      { ...first, tmdbId: null }
    ]) {
      const conflict = await json<{ message: string }>(
        await mutate('catalog', bob, { entry: proposed, collect }),
        409
      );
      expect(conflict.message).toContain('Merge conflict');
    }
    for (const untrusted of [
      { entry: first, collect, verified: true },
      { entry: { ...first, references: [], verified: true }, collect }
    ]) {
      expect((await mutate('catalog', bob, untrusted)).status).toBe(400);
    }

    const lookup = await json<CatalogResult>(
      await mutate('catalog', bob, {
        entry: { ...first, id: crypto.randomUUID(), title: 'Different provider title' },
        collect: false
      })
    );
    expect(lookup).toEqual({ entry: first, movie: null });
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([queued]);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);
    const entries = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(entries).toContainEqual(first);
    expect(entries).toContainEqual(second);
    expect(entries.some(({ tmdbId }) => tmdbId === firstId + 2)).toBe(false);
  },
  20000
);

test.skipIf(!integration)(
  'concurrent same-TMDB adds converge despite a lost collection acknowledgement',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    // Fresh TMDB identity on each run so both adds race against an absent entry.
    const tmdbId = (parseInt(crypto.randomUUID().slice(0, 8), 16) % 2147483647) + 1;
    const collect = { entry: entry('Alien', 1979, tmdbId), collect: true };
    const add = {
      entry: { ...entry('Alien', 1979, tmdbId), overview: 'Another result' },
      collect: false
    };
    const collectKey = crypto.randomUUID();
    const [lost, added] = await Promise.all([
      mutate('catalog', alice, collect, collectKey),
      mutate('catalog', bob, add)
    ]);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const addedResult = await json<CatalogResult>(added);
    const recovered = await json<CatalogResult>(
      await mutate('catalog', alice, collect, collectKey)
    );
    expect(addedResult).toEqual({ entry: recovered.entry, movie: null });
    expect([collect.entry.id, add.entry.id]).toContain(recovered.entry.id);
    expect(recovered.movie).toMatchObject({ ...recovered.entry, version: 1, status: 'backlog' });
    const catalog = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(catalog.filter((item) => item.tmdbId === tmdbId)).toEqual([recovered.entry]);
    const movie = recovered.movie!;
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([movie]);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);

    const edited = { ...movie, progress: 20 };
    const current = { ...edited, version: 2 };
    expect(await json<Movie>(await mutate('movies', alice, edited))).toEqual(current);
    for (const key of [collectKey, crypto.randomUUID()]) {
      expect(await json<CatalogResult>(await mutate('catalog', alice, collect, key))).toEqual({
        entry: recovered.entry,
        movie: current
      });
    }
    expect(
      await json<Movie>(await mutate('movies', alice, { ...movie, progress: 40 }), 409)
    ).toEqual(current);
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([current]);
    expect(await json<Movie[]>(await get('movies', bob))).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'a lost PUT can be retried until another edit wins, and a tombstone can be re-collected',
  async () => {
    const alice = await registerUser();
    const candidate = entry('Moon', 2009, 17431);
    const collect = { entry: candidate, collect: true };
    const collectKey = crypto.randomUUID();
    const created = await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey));
    const movie = created.movie!;
    const initial = await get('movies', alice);
    const etag = initial.headers.get('etag') ?? '';
    expect(await json<Movie[]>(initial)).toEqual([movie]);
    expect(etag).not.toBe('');
    expect((await get('movies', alice, etag)).status).toBe(304);

    const key = crypto.randomUUID();
    const edit = { ...movie, progress: 20 };
    const lost = await mutate('movies', alice, edit, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const updated = { ...edit, version: 2 };
    expect(await json<Movie>(await mutate('movies', alice, edit, key))).toEqual(updated);
    const changed = await get('movies', alice, etag);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await json<Movie[]>(changed)).toEqual([updated]);

    const newer = { ...updated, progress: 40 };
    const current = { ...newer, version: 3 };
    expect(await json<Movie>(await mutate('movies', alice, newer))).toEqual(current);
    for (const retryKey of [key, crypto.randomUUID()]) {
      expect(await json<Movie>(await mutate('movies', alice, edit, retryKey), 409)).toEqual(
        current
      );
    }

    const tombstone = { ...current, deleted: true, version: 4 };
    expect(await json<Movie>(await mutate('movies', alice, { ...current, deleted: true }))).toEqual(
      tombstone
    );
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([tombstone]);
    expect(
      await json<Movie>(await mutate('movies', alice, { ...tombstone, deleted: false }), 409)
    ).toEqual(tombstone);

    expect(await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey))).toEqual({
      entry: created.entry,
      movie: null
    });
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([tombstone]);

    const restored = await json<CatalogResult>(
      await mutate('catalog', alice, {
        entry: { ...candidate, id: crypto.randomUUID() },
        collect: true
      })
    );
    expect(restored.entry).toEqual(created.entry);
    if (restored.movie === null) throw new Error('Expected a restored movie');
    expect(restored.movie).toMatchObject({
      ...created.entry,
      version: 5,
      status: 'backlog',
      deleted: false,
      progress: 0
    });
    expect(await json<Movie[]>(await get('movies', alice))).toEqual([restored.movie]);
  },
  20000
);
