import { expect, test } from 'bun:test';
import type { CatalogEntry, ProviderReference } from '../src/lib/catalog';
import { attachVerifiedReferenceInDb } from '../src/lib/server/catalog';
import { collectEntry, type CollectionEntry, type Tracking } from '../src/lib/tracking';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';

type Account = { id: string; cookie: string };
type CatalogResult = { entry: CatalogEntry; collection: CollectionEntry | null };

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

function get(path: 'catalog' | 'tracking', account: Account, etag?: string) {
  return fetch(`${origin}/api/${path}`, {
    headers: {
      cookie: account.cookie,
      'X-MML-User': account.id,
      ...(etag ? { 'If-None-Match': etag } : {})
    }
  });
}

function mutate(
  path: 'catalog' | 'tracking',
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

function entry(
  title: string,
  year: number,
  references: ProviderReference[] = [],
  runtime: number | null = null
): CatalogEntry {
  return {
    id: crypto.randomUUID(),
    format: 'movie',
    title,
    year,
    poster: null,
    overview: '',
    metadata: { runtime },
    classifications: [],
    references
  };
}

function tmdbRef(id: number, mediaType = 'movie'): ProviderReference {
  return { provider: 'tmdb', mediaType, externalId: String(id) };
}

// devenv test runs the full application against a disposable PostgreSQL cluster.
test.skipIf(!integration)(
  'Dune can be added with or without collection, without sharing Tracking, and /api/movies is retired',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const legacy = await fetch(`${origin}/api/movies`, {
      headers: { cookie: alice.cookie, 'X-MML-User': alice.id }
    });
    expect(legacy.status).toBe(404);

    const dune1984 = entry('Dune', 1984, [tmdbRef(841)]);
    const dune2021 = entry('Dune', 2021, [tmdbRef(438631)], 155);
    const a = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune1984, collect: false })
    );
    expect(a.entry).toMatchObject({
      format: 'movie',
      title: 'Dune',
      year: 1984,
      references: dune1984.references
    });
    expect(a.collection).toBeNull();
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([]);

    const b = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune2021, collect: true })
    );
    expect(b.entry).toMatchObject({
      format: 'movie',
      title: 'Dune',
      year: 2021,
      metadata: { runtime: 155 },
      references: dune2021.references
    });
    expect(b.collection).toMatchObject({
      entry: b.entry,
      tracking: { entryId: b.entry.id, version: 1, status: 'backlog', deleted: false }
    });
    const aliceItem = b.collection!;
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([aliceItem]);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);

    const aliceEdit: Tracking = {
      ...aliceItem.tracking,
      status: 'in-progress',
      queueOrder: 37,
      progress: { format: 'movie', minutes: 20 },
      history: [{ started: '2026-01-01', finished: null }],
      rating: 9,
      notes: 'Alice only',
      priority: 'high',
      favourite: true,
      tags: ['alice-only']
    };
    const ghost = collectEntry(entry('Ghost', 1990), 1).tracking;
    for (const edit of [aliceEdit, { ...aliceEdit, version: 0 }, ghost, { ...ghost, version: 1 }]) {
      expect((await mutate('tracking', bob, edit)).status).toBe(404);
    }
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);

    const uncollected: Tracking = { ...aliceEdit, entryId: a.entry.id };
    for (const version of [0, 1]) {
      expect((await mutate('tracking', alice, { ...uncollected, version })).status).toBe(404);
    }

    // Reject invalid format or out-of-range progress payloads.
    for (const badProgress of [
      { format: 'tv', episodes: 2 },
      { format: 'movie', minutes: -1 },
      { format: 'movie', minutes: 156 },
      20
    ]) {
      expect(
        (await mutate('tracking', alice, { ...aliceEdit, progress: badProgress })).status
      ).toBe(400);
    }

    const shared = await get('catalog', bob);
    const catalog = await json<CatalogEntry[]>(shared);
    expect(catalog).toContainEqual(a.entry);
    expect(catalog).toContainEqual(b.entry);
    for (const item of catalog) {
      expect(Object.keys(item).sort()).toEqual([
        'classifications',
        'format',
        'id',
        'metadata',
        'overview',
        'poster',
        'references',
        'title',
        'year'
      ]);
    }
    const catalogTag = shared.headers.get('etag') ?? '';
    expect(catalogTag).not.toBe('');
    expect((await get('catalog', bob, catalogTag)).status).toBe(304);

    const aliceUpdated: CollectionEntry = {
      entry: b.entry,
      tracking: { ...aliceEdit, version: 2 }
    };
    expect(await json<CollectionEntry>(await mutate('tracking', alice, aliceEdit))).toEqual(
      aliceUpdated
    );
    const bobCollect = await json<CatalogResult>(
      await mutate('catalog', bob, { entry: b.entry, collect: true })
    );
    expect(bobCollect.entry).toEqual(b.entry);
    expect(bobCollect.collection).toMatchObject({
      entry: b.entry,
      tracking: {
        entryId: b.entry.id,
        status: 'backlog',
        version: 1,
        progress: { format: 'movie', minutes: 0 },
        rating: null,
        notes: '',
        priority: 'normal',
        favourite: false,
        tags: [],
        history: [],
        deleted: false
      }
    });
    const bobEdit: Tracking = { ...bobCollect.collection!.tracking, notes: 'Bob only' };
    const bobUpdated: CollectionEntry = {
      entry: b.entry,
      tracking: { ...bobEdit, version: 2 }
    };
    expect(await json<CollectionEntry>(await mutate('tracking', bob, bobEdit))).toEqual(bobUpdated);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([bobUpdated]);
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([aliceUpdated]);
    expect((await get('catalog', bob, catalogTag)).status).toBe(304);

    // Attaching a verified reference changes both /api/catalog and /api/tracking ETags
    // even though entry count and tracking version do not change.
    const aliceTrackingBefore = await get('tracking', alice);
    const aliceTrackingTag = aliceTrackingBefore.headers.get('etag') ?? '';
    expect(aliceTrackingTag).not.toBe('');
    expect((await get('tracking', alice, aliceTrackingTag)).status).toBe(304);

    const extraRef: ProviderReference = {
      provider: 'imdb',
      mediaType: 'movie',
      externalId: `tt${crypto.randomUUID().slice(0, 8)}`
    };
    const attached = await attachVerifiedReferenceInDb(b.entry.id, extraRef);
    expect(attached.kind).toBe('attached');

    const refreshedCatalog = await get('catalog', bob, catalogTag);
    expect(refreshedCatalog.status).toBe(200);
    expect(refreshedCatalog.headers.get('etag')).not.toBe(catalogTag);
    const refreshedEntries = await json<CatalogEntry[]>(refreshedCatalog);
    expect(refreshedEntries.find((item) => item.id === b.entry.id)?.references).toContainEqual(
      extraRef
    );

    const refreshedTracking = await get('tracking', alice, aliceTrackingTag);
    expect(refreshedTracking.status).toBe(200);
    expect(refreshedTracking.headers.get('etag')).not.toBe(aliceTrackingTag);
    const refreshedAlice = await json<CollectionEntry[]>(refreshedTracking);
    expect(refreshedAlice[0].entry.references).toContainEqual(extraRef);

    // Matching a TMDB entry by manual title and year must not merge the metadata.
    const manual = entry('Dune', 1984);
    const afterRefTag = refreshedCatalog.headers.get('etag') ?? '';
    expect(
      await json<CatalogResult>(await mutate('catalog', alice, { entry: manual, collect: false }))
    ).toEqual({ entry: manual, collection: null });
    const changed = await get('catalog', bob, afterRefTag);
    expect(changed.headers.get('etag')).not.toBe(afterRefTag);
    expect(await json<CatalogEntry[]>(changed)).toContainEqual(manual);
  },
  20000
);

test.skipIf(!integration)(
  'catalog and tracking APIs require a matching signed-in user',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const candidate = entry('Moon', 2009);
    const rejected = entry('Ghost', 1990);
    const created = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: candidate, collect: true })
    );
    const aliceItem = created.collection!;
    for (const account of [
      { id: '', cookie: '' },
      { id: alice.id, cookie: '' },
      { id: '', cookie: alice.cookie },
      { id: bob.id, cookie: alice.cookie }
    ]) {
      expect((await get('catalog', account)).status).toBe(401);
      expect((await get('tracking', account)).status).toBe(401);
      expect((await mutate('catalog', account, { entry: rejected, collect: true })).status).toBe(
        401
      );
      expect(
        (
          await mutate('tracking', account, {
            ...aliceItem.tracking,
            notes: 'Unauthorized edit'
          })
        ).status
      ).toBe(401);
      expect(
        (await mutate('tracking', account, { ...aliceItem.tracking, version: 0 })).status
      ).toBe(401);
    }
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([aliceItem]);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);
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
    const first = entry('Arrival', 2016, [tmdbRef(firstId)]);
    const second = entry('Arrival', 2016, [tmdbRef(firstId + 1)]);
    const created = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: first, collect: true })
    );
    const queued = await json<CollectionEntry>(
      await mutate('tracking', alice, {
        ...created.collection!.tracking,
        status: 'queued',
        queueOrder: 42
      })
    );
    await json<CatalogResult>(await mutate('catalog', bob, { entry: second, collect: false }));

    const collect = true;
    for (const proposed of [
      { ...first, id: second.id },
      { ...first, references: [tmdbRef(firstId + 2)] },
      { ...first, references: [] },
      { ...entry('Arrival', 2016, [tmdbRef(firstId), tmdbRef(firstId + 1)]) }
    ]) {
      const conflict = await json<{ message: string }>(
        await mutate('catalog', bob, { entry: proposed, collect }),
        409
      );
      expect(conflict.message).toContain('Merge conflict');
    }
    for (const untrusted of [
      { entry: first, collect, verified: true },
      { entry: { ...first, verified: true }, collect },
      { entry: { ...first, format: 'tv' }, collect }
    ]) {
      expect((await mutate('catalog', bob, untrusted)).status).toBe(400);
    }

    const lookup = await json<CatalogResult>(
      await mutate('catalog', bob, {
        entry: { ...first, id: crypto.randomUUID(), title: 'Different provider title' },
        collect: false
      })
    );
    expect(lookup).toEqual({ entry: first, collection: null });
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([queued]);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);
    const entries = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(entries).toContainEqual(first);
    expect(entries).toContainEqual(second);
    expect(
      entries.some(({ references }) =>
        references.some((ref) => ref.externalId === String(firstId + 2))
      )
    ).toBe(false);
  },
  20000
);

test.skipIf(!integration)(
  'concurrent same-reference adds converge atomically despite a lost collection acknowledgement',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    // Fresh TMDB identity on each run so both adds race against an absent entry.
    const tmdbId = (parseInt(crypto.randomUUID().slice(0, 8), 16) % 2147483647) + 1;
    const ref = tmdbRef(tmdbId);
    const collect = { entry: entry('Alien', 1979, [ref]), collect: true };
    const add = {
      entry: { ...entry('Alien', 1979, [ref]), overview: 'Another result' },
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
    expect(addedResult).toEqual({ entry: recovered.entry, collection: null });
    expect([collect.entry.id, add.entry.id]).toContain(recovered.entry.id);
    expect(recovered.collection).toMatchObject({
      entry: recovered.entry,
      tracking: { entryId: recovered.entry.id, version: 1, status: 'backlog' }
    });
    const catalog = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(
      catalog.filter((item) =>
        item.references.some(
          (r) =>
            r.provider === ref.provider &&
            r.mediaType === ref.mediaType &&
            r.externalId === ref.externalId
        )
      )
    ).toEqual([recovered.entry]);
    // Neither losing UUID was left behind as an orphan catalog row.
    const losingId = recovered.entry.id === collect.entry.id ? add.entry.id : collect.entry.id;
    expect(catalog.some((item) => item.id === losingId)).toBe(false);

    const item = recovered.collection!;
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([item]);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);

    const edited: Tracking = { ...item.tracking, progress: { format: 'movie', minutes: 20 } };
    const current: CollectionEntry = {
      entry: recovered.entry,
      tracking: { ...edited, version: 2 }
    };
    expect(await json<CollectionEntry>(await mutate('tracking', alice, edited))).toEqual(current);
    for (const key of [collectKey, crypto.randomUUID()]) {
      expect(await json<CatalogResult>(await mutate('catalog', alice, collect, key))).toEqual({
        entry: recovered.entry,
        collection: current
      });
    }
    expect(
      await json<CollectionEntry>(
        await mutate('tracking', alice, {
          ...item.tracking,
          progress: { format: 'movie', minutes: 40 }
        }),
        409
      )
    ).toEqual(current);
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([current]);
    expect(await json<CollectionEntry[]>(await get('tracking', bob))).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'a lost PUT can be retried until another edit wins, and a tombstone can be re-collected',
  async () => {
    const alice = await registerUser();
    const candidate = entry('Moon', 2009, [tmdbRef(17431)]);
    const collect = { entry: candidate, collect: true };
    const collectKey = crypto.randomUUID();
    const created = await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey));
    const item = created.collection!;
    const initial = await get('tracking', alice);
    const etag = initial.headers.get('etag') ?? '';
    expect(await json<CollectionEntry[]>(initial)).toEqual([item]);
    expect(etag).not.toBe('');
    expect((await get('tracking', alice, etag)).status).toBe(304);

    const key = crypto.randomUUID();
    const edit: Tracking = { ...item.tracking, progress: { format: 'movie', minutes: 20 } };
    const lost = await mutate('tracking', alice, edit, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const updated: CollectionEntry = {
      entry: created.entry,
      tracking: { ...edit, version: 2 }
    };
    expect(await json<CollectionEntry>(await mutate('tracking', alice, edit, key))).toEqual(
      updated
    );
    const changed = await get('tracking', alice, etag);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await json<CollectionEntry[]>(changed)).toEqual([updated]);

    const newer: Tracking = { ...updated.tracking, progress: { format: 'movie', minutes: 40 } };
    const current: CollectionEntry = {
      entry: created.entry,
      tracking: { ...newer, version: 3 }
    };
    expect(await json<CollectionEntry>(await mutate('tracking', alice, newer))).toEqual(current);
    for (const retryKey of [key, crypto.randomUUID()]) {
      expect(
        await json<CollectionEntry>(await mutate('tracking', alice, edit, retryKey), 409)
      ).toEqual(current);
    }

    const tombstone: CollectionEntry = {
      entry: created.entry,
      tracking: { ...current.tracking, deleted: true, version: 4 }
    };
    expect(
      await json<CollectionEntry>(
        await mutate('tracking', alice, { ...current.tracking, deleted: true })
      )
    ).toEqual(tombstone);
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([tombstone]);
    expect(
      await json<CollectionEntry>(
        await mutate('tracking', alice, { ...tombstone.tracking, deleted: false }),
        409
      )
    ).toEqual(tombstone);

    expect(await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey))).toEqual({
      entry: created.entry,
      collection: null
    });
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([tombstone]);

    const restored = await json<CatalogResult>(
      await mutate('catalog', alice, {
        entry: { ...candidate, id: crypto.randomUUID() },
        collect: true
      })
    );
    expect(restored.entry).toEqual(created.entry);
    if (restored.collection === null) throw new Error('Expected a restored collection entry');
    expect(restored.collection).toMatchObject({
      entry: created.entry,
      tracking: {
        entryId: created.entry.id,
        version: 5,
        status: 'backlog',
        deleted: false,
        progress: { format: 'movie', minutes: 0 }
      }
    });
    expect(await json<CollectionEntry[]>(await get('tracking', alice))).toEqual([
      restored.collection
    ]);
  },
  20000
);
