import { expect, test } from 'bun:test';
import { newMovie } from '../src/lib/tracking';

const origin = 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';

async function registerUser() {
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
  const { user } = await signup.json();
  const cookie = signup.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  return { user, cookie };
}

// devenv test runs the full application against a disposable PostgreSQL cluster.
test.skipIf(!integration)(
  'a lost PUT response can be retried until another edit wins',
  async () => {
    const { user, cookie } = await registerUser();
    const movie = newMovie(
      { title: 'Moon', year: 2009, runtime: null, tmdbId: null, poster: null, overview: '' },
      1
    );
    const put = (key: string, version: number, progress: number) =>
      fetch(origin + '/api/movies', {
        method: 'PUT',
        headers: {
          cookie,
          origin,
          'Content-Type': 'application/json',
          'X-MML-User': user.id,
          'Idempotency-Key': key
        },
        body: JSON.stringify({ ...movie, version, progress })
      });

    const create = crypto.randomUUID();
    const update = crypto.randomUUID();
    for (const [version, key] of [create, update].entries()) {
      const first = await put(key, version, version * 20);
      await first.body?.cancel(); // Discard the committed response before reading its new version.
      const retry = await put(key, version, version * 20);
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({
        ...movie,
        version: version + 1,
        progress: version * 20
      });
    }
    for (const stale of [await put(create, 0, 0), await put(crypto.randomUUID(), 1, 40)]) {
      expect(stale.status).toBe(409);
      expect(await stale.json()).toEqual({ ...movie, version: 2, progress: 20 });
    }
  },
  20000
);

test.skipIf(!integration)(
  'enforces X-MML-User isolation, duplicate TMDB rules, 404s, and ETags',
  async () => {
    const alice = await registerUser();
    const bob = await registerUser();
    const headers = (acct: typeof alice, extra?: Record<string, string>) => ({
      cookie: acct.cookie,
      origin,
      'Content-Type': 'application/json',
      'X-MML-User': acct.user.id,
      ...extra
    });

    // Missing or mismatched X-MML-User is rejected with 401.
    expect(
      (await fetch(origin + '/api/movies', { headers: { cookie: alice.cookie } })).status
    ).toBe(401);
    expect(
      (
        await fetch(origin + '/api/movies', {
          headers: { cookie: alice.cookie, 'X-MML-User': bob.user.id }
        })
      ).status
    ).toBe(401);

    // Updating a nonexistent movie with version > 0 returns 404.
    const ghost = newMovie(
      { title: 'Ghost', year: 1990, runtime: null, tmdbId: null, poster: null, overview: '' },
      1
    );
    const missing = await fetch(origin + '/api/movies', {
      method: 'PUT',
      headers: headers(alice, { 'Idempotency-Key': crypto.randomUUID() }),
      body: JSON.stringify({ ...ghost, version: 1 })
    });
    expect(missing.status).toBe(404);

    // Duplicate active tmdbId returns 422, but soft-deleting allows re-adding.
    const first = newMovie(
      { title: 'Alien', year: 1979, runtime: 117, tmdbId: 348, poster: null, overview: '' },
      1
    );
    const created = await fetch(origin + '/api/movies', {
      method: 'PUT',
      headers: headers(alice, { 'Idempotency-Key': crypto.randomUUID() }),
      body: JSON.stringify(first)
    });
    expect(created.status).toBe(200);

    const dup = newMovie(
      { title: 'Alien', year: 1979, runtime: 117, tmdbId: 348, poster: null, overview: '' },
      2
    );
    const dupRes = await fetch(origin + '/api/movies', {
      method: 'PUT',
      headers: headers(alice, { 'Idempotency-Key': crypto.randomUUID() }),
      body: JSON.stringify(dup)
    });
    expect(dupRes.status).toBe(422);

    // Soft-delete first, then re-add succeeds; Bob still sees an empty library.
    expect(
      (
        await fetch(origin + '/api/movies', {
          method: 'PUT',
          headers: headers(alice, { 'Idempotency-Key': crypto.randomUUID() }),
          body: JSON.stringify({ ...first, version: 1, deleted: true })
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(origin + '/api/movies', {
          method: 'PUT',
          headers: headers(alice, { 'Idempotency-Key': crypto.randomUUID() }),
          body: JSON.stringify(dup)
        })
      ).status
    ).toBe(200);

    const bobList = await fetch(origin + '/api/movies', { headers: headers(bob) });
    expect(await bobList.json()).toEqual([]);

    // Conditional GET returns 304 until a new write occurs.
    const list1 = await fetch(origin + '/api/movies', { headers: headers(alice) });
    expect(list1.status).toBe(200);
    const etag = list1.headers.get('etag');
    expect(etag).toBeTruthy();
    const notModified = await fetch(origin + '/api/movies', {
      headers: headers(alice, { 'If-None-Match': etag! })
    });
    expect(notModified.status).toBe(304);
  },
  20000
);
