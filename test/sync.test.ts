import { expect, test } from 'bun:test';
import {
  partId,
  type CatalogEntry,
  type PartEntry,
  type ProviderReference
} from '../src/lib/catalog';
import {
  attachVerifiedReferenceInDb,
  findCatalogClaims,
  importTmdbTvSeries
} from '../src/lib/server/catalog';
import { db } from '../src/lib/server/db';
import { tvSeriesDetail } from '../src/lib/server/tmdb';
import { trackEntry, type LibraryEntry, type Tracking } from '../src/lib/tracking';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';

type Account = { id: string; cookie: string };
type CatalogResult = { entry: CatalogEntry; library: LibraryEntry | null };
type Resource = 'catalog' | 'tracking' | 'ownership';
type Ownership = { editionId: string; owned: boolean };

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

function get(path: Resource, account: Account, etag?: string) {
  return fetch(`${origin}/api/${path}`, {
    headers: {
      cookie: account.cookie,
      'X-MML-User': account.id,
      ...(etag ? { 'If-None-Match': etag } : {})
    }
  });
}

function mutate(path: Resource, account: Account, body: unknown, key = crypto.randomUUID()) {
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

function tmdbRef(): ProviderReference {
  return { provider: 'tmdb', mediaType: 'movie', externalId: crypto.randomUUID() };
}

function series(title: string): CatalogEntry {
  return { ...entry(title, 2026), format: 'series', metadata: {} };
}

function part(format: PartEntry['format'], title: string, parentId: string, number = 1): PartEntry {
  return { ...entry(title, 2026), format, metadata: { parentId, number } };
}

async function save(account: Account, entry: CatalogEntry, track = false) {
  return json<CatalogResult>(await mutate('catalog', account, { entry, track }));
}

// devenv test runs the full application against a disposable PostgreSQL cluster.
test.skipIf(!integration)(
  'Dune can be added with or without library tracking, without sharing Tracking, and /api/movies is retired',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const legacy = await fetch(`${origin}/api/movies`, {
      headers: { cookie: alice.cookie, 'X-MML-User': alice.id }
    });
    expect(legacy.status).toBe(404);

    const dune1984 = entry('Dune', 1984, [tmdbRef()]);
    const dune2021 = entry('Dune', 2021, [tmdbRef()], 155);
    const a = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune1984, track: false })
    );
    expect(a.entry).toMatchObject({
      format: 'movie',
      title: 'Dune',
      year: 1984,
      references: dune1984.references,
      editions: []
    });
    expect(a.library).toBeNull();
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([]);

    const b = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: dune2021, track: true })
    );
    expect(b.entry).toMatchObject({
      format: 'movie',
      title: 'Dune',
      year: 2021,
      metadata: { runtime: 155 },
      references: dune2021.references,
      editions: []
    });
    expect(b.library).toMatchObject({
      entry: b.entry,
      tracking: { entryId: b.entry.id, version: 1, status: 'backlog', deleted: false }
    });
    const aliceItem = b.library!;
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([aliceItem]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);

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
    const ghost = trackEntry(entry('Ghost', 1990), 1).tracking;
    for (const edit of [aliceEdit, { ...aliceEdit, version: 0 }, ghost, { ...ghost, version: 1 }]) {
      expect((await mutate('tracking', bob, edit)).status).toBe(404);
    }
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);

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
    for (const item of [a.entry, b.entry, aliceItem.entry]) {
      expect(Object.keys(item).sort()).toEqual([
        'classifications',
        'editions',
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

    const aliceUpdated: LibraryEntry = {
      entry: b.entry,
      tracking: { ...aliceEdit, version: 2 }
    };
    expect(await json<LibraryEntry>(await mutate('tracking', alice, aliceEdit))).toEqual(
      aliceUpdated
    );
    const bobCollect = await json<CatalogResult>(
      await mutate('catalog', bob, { entry: b.entry, track: true })
    );
    expect(bobCollect.entry).toEqual(b.entry);
    expect(bobCollect.library).toMatchObject({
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
    const bobEdit: Tracking = { ...bobCollect.library!.tracking, notes: 'Bob only' };
    const bobUpdated: LibraryEntry = {
      entry: b.entry,
      tracking: { ...bobEdit, version: 2 }
    };
    expect(await json<LibraryEntry>(await mutate('tracking', bob, bobEdit))).toEqual(bobUpdated);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([bobUpdated]);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([aliceUpdated]);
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
    const refreshedAlice = await json<LibraryEntry[]>(refreshedTracking);
    expect(refreshedAlice[0].entry.references).toContainEqual(extraRef);

    // Matching a TMDB entry by manual title and year must not merge the metadata.
    const manual = entry('Dune', 1984);
    const afterRefTag = refreshedCatalog.headers.get('etag') ?? '';
    expect(
      await json<CatalogResult>(await mutate('catalog', alice, { entry: manual, track: false }))
    ).toEqual({ entry: { ...manual, editions: [] }, library: null });
    const changed = await get('catalog', bob, afterRefTag);
    expect(changed.headers.get('etag')).not.toBe(afterRefTag);
    expect(await json<CatalogEntry[]>(changed)).toContainEqual({ ...manual, editions: [] });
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
      await mutate('catalog', alice, { entry: candidate, track: true })
    );
    const aliceItem = created.library!;
    for (const account of [
      { id: '', cookie: '' },
      { id: alice.id, cookie: '' },
      { id: '', cookie: alice.cookie },
      { id: bob.id, cookie: alice.cookie }
    ]) {
      expect((await get('catalog', account)).status).toBe(401);
      expect((await get('tracking', account)).status).toBe(401);
      expect((await mutate('catalog', account, { entry: rejected, track: true })).status).toBe(401);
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
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([aliceItem]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
    const catalog = await json<CatalogEntry[]>(await get('catalog', alice));
    expect(catalog.some((item) => item.id === rejected.id)).toBe(false);
  },
  20000
);

test.skipIf(!integration)(
  'Catalog identity conflicts cannot move references or change Tracking',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const firstRef = tmdbRef();
    const secondRef = tmdbRef();
    const unclaimedRef = tmdbRef();
    const first = entry('Arrival', 2016, [firstRef]);
    const second = entry('Arrival', 2016, [secondRef]);
    const created = await json<CatalogResult>(
      await mutate('catalog', alice, { entry: first, track: true })
    );
    const queued = await json<LibraryEntry>(
      await mutate('tracking', alice, {
        ...created.library!.tracking,
        status: 'queued',
        queueOrder: 42
      })
    );
    await json<CatalogResult>(await mutate('catalog', bob, { entry: second, track: false }));

    const track = true;
    for (const proposed of [
      { ...first, id: second.id },
      { ...first, references: [unclaimedRef] },
      { ...first, references: [] },
      entry('Arrival', 2016, [firstRef, secondRef])
    ]) {
      const conflict = await json<{ message: string }>(
        await mutate('catalog', bob, { entry: proposed, track }),
        409
      );
      expect(conflict.message).toContain('Merge conflict');
    }
    for (const untrusted of [
      { entry: first, track, verified: true },
      { entry: { ...first, verified: true }, track },
      { entry: { ...first, format: 'tv' }, track }
    ]) {
      expect((await mutate('catalog', bob, untrusted)).status).toBe(400);
    }

    const lookup = await json<CatalogResult>(
      await mutate('catalog', bob, {
        entry: { ...first, id: crypto.randomUUID(), title: 'Different provider title' },
        track: false
      })
    );
    expect(lookup).toEqual({ entry: { ...first, editions: [] }, library: null });
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([queued]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
    const entries = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(entries).toContainEqual({ ...first, editions: [] });
    expect(entries).toContainEqual({ ...second, editions: [] });
    expect(
      entries.some(({ references }) =>
        references.some((ref) => ref.externalId === unclaimedRef.externalId)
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
    const ref = tmdbRef();
    const collect = { entry: entry('Alien', 1979, [ref]), track: true };
    const add = {
      entry: { ...entry('Alien', 1979, [ref]), overview: 'Another result' },
      track: false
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
    expect(addedResult).toEqual({ entry: recovered.entry, library: null });
    expect([collect.entry.id, add.entry.id]).toContain(recovered.entry.id);
    expect(recovered.library).toMatchObject({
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

    const item = recovered.library!;
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([item]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);

    const edited: Tracking = { ...item.tracking, progress: { format: 'movie', minutes: 20 } };
    const current: LibraryEntry = {
      entry: recovered.entry,
      tracking: { ...edited, version: 2 }
    };
    expect(await json<LibraryEntry>(await mutate('tracking', alice, edited))).toEqual(current);
    for (const key of [collectKey, crypto.randomUUID()]) {
      expect(await json<CatalogResult>(await mutate('catalog', alice, collect, key))).toEqual({
        entry: recovered.entry,
        library: current
      });
    }
    expect(
      await json<LibraryEntry>(
        await mutate('tracking', alice, {
          ...item.tracking,
          progress: { format: 'movie', minutes: 40 }
        }),
        409
      )
    ).toEqual(current);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([current]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'a lost PUT can be retried until another edit wins, and a tombstone can be re-collected',
  async () => {
    const alice = await registerUser();
    const candidate = entry('Moon', 2009, [tmdbRef()]);
    const collect = { entry: candidate, track: true };
    const collectKey = crypto.randomUUID();
    const created = await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey));
    const item = created.library!;
    const initial = await get('tracking', alice);
    const etag = initial.headers.get('etag') ?? '';
    expect(await json<LibraryEntry[]>(initial)).toEqual([item]);
    expect(etag).not.toBe('');
    expect((await get('tracking', alice, etag)).status).toBe(304);

    const key = crypto.randomUUID();
    const edit: Tracking = { ...item.tracking, progress: { format: 'movie', minutes: 20 } };
    const lost = await mutate('tracking', alice, edit, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const updated: LibraryEntry = {
      entry: created.entry,
      tracking: { ...edit, version: 2 }
    };
    expect(await json<LibraryEntry>(await mutate('tracking', alice, edit, key))).toEqual(updated);
    const changed = await get('tracking', alice, etag);
    expect(changed.headers.get('etag')).not.toBe(etag);
    expect(await json<LibraryEntry[]>(changed)).toEqual([updated]);

    const newer: Tracking = { ...updated.tracking, progress: { format: 'movie', minutes: 40 } };
    const current: LibraryEntry = {
      entry: created.entry,
      tracking: { ...newer, version: 3 }
    };
    expect(await json<LibraryEntry>(await mutate('tracking', alice, newer))).toEqual(current);
    for (const retryKey of [key, crypto.randomUUID()]) {
      expect(
        await json<LibraryEntry>(await mutate('tracking', alice, edit, retryKey), 409)
      ).toEqual(current);
    }

    const tombstone: LibraryEntry = {
      entry: created.entry,
      tracking: { ...current.tracking, deleted: true, version: 4 }
    };
    expect(
      await json<LibraryEntry>(
        await mutate('tracking', alice, { ...current.tracking, deleted: true })
      )
    ).toEqual(tombstone);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([tombstone]);
    expect(
      await json<LibraryEntry>(
        await mutate('tracking', alice, { ...tombstone.tracking, deleted: false }),
        409
      )
    ).toEqual(tombstone);

    expect(await json<CatalogResult>(await mutate('catalog', alice, collect, collectKey))).toEqual({
      entry: created.entry,
      library: null
    });
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([tombstone]);

    const restored = await json<CatalogResult>(
      await mutate('catalog', alice, {
        entry: { ...candidate, id: crypto.randomUUID() },
        track: true
      })
    );
    expect(restored.entry).toEqual(created.entry);
    if (restored.library === null) throw new Error('Expected a restored collection entry');
    expect(restored.library).toMatchObject({
      entry: created.entry,
      tracking: {
        entryId: created.entry.id,
        version: 5,
        status: 'backlog',
        deleted: false,
        progress: { format: 'movie', minutes: 0 }
      }
    });
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([restored.library]);
  },
  20000
);

test.skipIf(!integration)(
  'tracks episodes and issues independently and rejects invalid or cyclic parent links',
  async () => {
    const user = await registerUser();
    const root = series('Serial');
    await save(user, root);
    const { entry: season } = await save(user, part('season', 'Specials', root.id, 0));
    const episode = await save(
      user,
      {
        ...part('episode', 'Pilot', season.id),
        format: 'episode',
        metadata: {
          parentId: season.id,
          number: 1,
          runtime: 48
        }
      },
      true
    );
    const { entry: volume } = await save(user, part('volume', 'Collected stories', root.id));
    const issueProposal = part('issue', 'First issue', root.id);
    const issueWithVolume = {
      ...issueProposal,
      format: 'issue' as const,
      metadata: { ...issueProposal.metadata, volumeId: volume.id }
    };
    const issue = await save(user, issueWithVolume, true);
    expect(season.metadata).toEqual({ parentId: root.id, number: 0 });
    expect(episode.entry.metadata).toEqual({ parentId: season.id, number: 1, runtime: 48 });
    expect(episode.library?.tracking.progress).toEqual({ format: 'episode', minutes: 0 });
    expect(volume.metadata).toEqual({ parentId: root.id, number: 1 });
    expect(issue.entry.metadata).toEqual(issueWithVolume.metadata);
    expect(issue.library?.tracking.progress).toEqual({ format: 'issue', pages: 0 });

    for (const progress of [
      { format: 'movie', minutes: 20 },
      { format: 'episode', minutes: 49 },
      { format: 'episode', minutes: 20, pages: 1 }
    ]) {
      expect(
        (await mutate('tracking', user, { ...episode.library!.tracking, progress })).status
      ).toBe(400);
    }

    const selfId = crypto.randomUUID();
    const rejected = [
      part('season', 'Missing series', crypto.randomUUID()),
      part('episode', 'Wrong parent rank', root.id),
      { ...part('season', 'Self cycle', selfId), id: selfId },
      { ...season, metadata: { parentId: episode.entry.id, number: 0 } },
      { ...root, metadata: { parentId: season.id } },
      { ...issueWithVolume, metadata: { parentId: volume.id, number: 1 } }
    ];
    for (const entry of rejected) {
      expect((await mutate('catalog', user, { entry, track: true })).status).toBe(400);
    }

    const library = await json<LibraryEntry[]>(await get('tracking', user));
    expect(library).toHaveLength(2);
    expect(library).toContainEqual(episode.library!);
    expect(library).toContainEqual(issue.library!);
    const entries = await json<CatalogEntry[]>(await get('catalog', user));
    for (const expected of [
      { ...root, editions: [] },
      season,
      episode.entry,
      volume,
      issue.entry
    ]) {
      expect(entries).toContainEqual(expected);
    }
  },
  20000
);

test.skipIf(!integration)(
  'concurrent part proposals converge on the canonical slot without merging manual roots',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const first = series('Same manual title');
    const second = { ...first, id: crypto.randomUUID() };
    const roots = await Promise.all([save(alice, first), save(bob, second)]);
    expect(roots.map(({ entry }) => entry.id)).toEqual([first.id, second.id]);

    const proposed = part('chapter', 'Opening', first.id);
    const concurrent = { ...proposed, id: crypto.randomUUID() };
    const [created, reused] = await Promise.all([
      save(alice, proposed, true),
      save(bob, concurrent, true)
    ]);
    const id = await partId(first.id, 'chapter', 1);
    expect(created.entry.id).toBe(id);
    expect(reused.entry).toEqual(created.entry);

    const other = await save(bob, part('chapter', 'Opening', second.id));
    expect(other.entry.id).toBe(await partId(second.id, 'chapter', 1));
    expect(other.entry.id).not.toBe(id);
    const catalog = await json<CatalogEntry[]>(await get('catalog', bob));
    expect(
      catalog.filter(
        (item) =>
          item.format === 'chapter' &&
          item.metadata.parentId === first.id &&
          item.metadata.number === 1
      )
    ).toEqual([created.entry]);
    expect(catalog.some((item) => item.id === proposed.id || item.id === concurrent.id)).toBe(
      false
    );
    if (!created.library || !reused.library)
      throw new Error('Expected both chapters to be tracked');
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([created.library]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([reused.library]);
  },
  20000
);

test.skipIf(!integration)(
  'attaches a chapter to a volume without replacing its identity, references, or Tracking',
  async () => {
    const user = await registerUser();
    const root = series('Collected works');
    const otherRoot = series('Other collected works');
    await Promise.all([save(user, root), save(user, otherRoot)]);
    const [{ entry: volume }, { entry: competingVolume }, { entry: unrelatedVolume }] =
      await Promise.all([
        save(user, part('volume', 'Volume one', root.id)),
        save(user, part('volume', 'Volume two', root.id, 2)),
        save(user, part('volume', 'Unrelated volume', otherRoot.id))
      ]);

    const reference = {
      provider: 'fixture',
      mediaType: 'chapter',
      externalId: crypto.randomUUID()
    };
    const proposal = { ...part('chapter', 'Chapter one', root.id), references: [reference] };
    const created = await save(user, proposal, true);
    if (created.entry.format !== 'chapter') throw new Error('Expected a chapter');
    const tracked = await json<LibraryEntry>(
      await mutate('tracking', user, {
        ...created.library!.tracking,
        status: 'in-progress',
        progress: { format: 'chapter', pages: 7 },
        rating: 8,
        history: [{ started: '2026-01-01', finished: null }],
        notes: 'Keep my progress'
      })
    );

    for (const rejected of [
      { ...proposal, metadata: { parentId: root.id, number: 2 } },
      { ...proposal, references: [reference, { ...reference, externalId: crypto.randomUUID() }] }
    ]) {
      expect((await mutate('catalog', user, { entry: rejected, track: true })).status).toBe(409);
    }
    const attach = (volumeId: string): PartEntry => ({
      ...proposal,
      format: 'chapter',
      title: 'Do not replace the title',
      metadata: { ...proposal.metadata, volumeId }
    });
    expect(
      (await mutate('catalog', user, { entry: attach(unrelatedVolume.id), track: false })).status
    ).toBe(400);

    const beforeCatalog = await get('catalog', user);
    const catalogTag = beforeCatalog.headers.get('etag') ?? '';
    const beforeTracking = await get('tracking', user);
    const trackingTag = beforeTracking.headers.get('etag') ?? '';
    expect(catalogTag).not.toBe('');
    expect(trackingTag).not.toBe('');
    const unchangedCatalog = await json<CatalogEntry[]>(beforeCatalog);
    expect(
      unchangedCatalog.filter(
        (item) => item.format === 'chapter' && item.metadata.parentId === root.id
      )
    ).toEqual([created.entry]);
    expect(await json<LibraryEntry[]>(beforeTracking)).toEqual([tracked]);
    expect((await get('tracking', user, trackingTag)).status).toBe(304);

    const updated = await save(user, attach(volume.id));
    expect(updated).toEqual({
      entry: {
        ...created.entry,
        metadata: { parentId: root.id, number: 1, volumeId: volume.id }
      },
      library: null
    });
    expect(
      (await mutate('catalog', user, { entry: attach(competingVolume.id), track: false })).status
    ).toBe(409);
    expect(await save(user, proposal)).toEqual(updated);

    const freshCatalog = await get('catalog', user, catalogTag);
    expect(freshCatalog.headers.get('etag')).not.toBe(catalogTag);
    expect(await json<CatalogEntry[]>(freshCatalog)).toContainEqual(updated.entry);
    const freshTracking = await get('tracking', user, trackingTag);
    expect(freshTracking.headers.get('etag')).not.toBe(trackingTag);
    expect(await json<LibraryEntry[]>(freshTracking)).toEqual([
      { entry: updated.entry, tracking: tracked.tracking }
    ]);
  },
  20000
);

test.skipIf(!integration)(
  'adds multiple immutable editions to an existing work without splitting Tracking',
  async () => {
    const user = await registerUser();
    const work = entry('The feature', 2025, [], 90);
    const request = { entry: work, track: true };
    const key = crypto.randomUUID();
    const created = await json<CatalogResult>(await mutate('catalog', user, request, key));
    if (!created.library) throw new Error('Expected a tracked work');
    const cut = {
      id: crypto.randomUUID(),
      title: 'Extended cut',
      runtime: 103,
      identifiers: [`release:${crypto.randomUUID()}`]
    };
    const disc = { id: crypto.randomUUID(), title: 'Blu-ray', runtime: 90 };
    await save(user, { ...work, editions: [cut] });
    const added = await save(user, { ...work, title: 'Do not rename the work', editions: [disc] });
    expect(added.library).toBeNull();
    const { editions, ...workFields } = added.entry;
    expect(workFields).toEqual(work);
    expect(editions).toHaveLength(2);
    expect(editions).toContainEqual(cut);
    expect(editions).toContainEqual(disc);

    const otherWork = entry('Another feature', 2025);
    const other = await save(user, otherWork);
    const unpublished = entry('Unpublished feature', 2025);
    for (const entry of [
      { ...work, editions: [{ ...cut, runtime: 104 }] },
      { ...otherWork, editions: [cut] },
      { ...unpublished, editions: [disc] }
    ]) {
      expect((await mutate('catalog', user, { entry, track: true })).status).toBe(409);
    }
    const entries = await json<CatalogEntry[]>(await get('catalog', user));
    expect(entries).toContainEqual(added.entry);
    expect(entries).toContainEqual({ ...other.entry, editions: [] });
    expect(entries.some(({ id }) => id === unpublished.id)).toBe(false);
    const library = { entry: added.entry, tracking: created.library.tracking };
    expect(await json<LibraryEntry[]>(await get('tracking', user))).toEqual([library]);
    expect(await json<CatalogResult>(await mutate('catalog', user, request, key))).toEqual({
      entry: added.entry,
      library
    });
  },
  20000
);

test.skipIf(!integration)(
  'ownership is private and independent of Tracking, and replay cannot restore removed ownership',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const first = { id: crypto.randomUUID(), title: 'First edition' };
    const second = { id: crypto.randomUUID(), title: 'Second edition' };
    const created = await save(
      alice,
      { ...entry('A shared work', 2025), editions: [first, second] },
      true
    );
    const tracked = await json<LibraryEntry>(
      await mutate('tracking', alice, {
        ...created.library!.tracking,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 30 },
        rating: 9,
        history: [{ started: '2026-01-01', finished: null }]
      })
    );
    const own = { editionId: first.id, owned: true };
    const other = { editionId: second.id, owned: true };
    const remove = { ...own, owned: false };
    const key = crypto.randomUUID();
    const lost = await mutate('ownership', bob, own, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    expect(await json<Ownership>(await mutate('ownership', bob, other))).toEqual(other);

    expect(await json<string[]>(await get('ownership', alice))).toEqual([]);
    expect((await json<string[]>(await get('ownership', bob))).sort()).toEqual(
      [first.id, second.id].sort()
    );
    expect(
      (await mutate('ownership', bob, { editionId: crypto.randomUUID(), owned: true })).status
    ).toBe(404);

    expect(await json<Ownership>(await mutate('ownership', alice, own, key))).toEqual(own);
    const stale = { ...bob, id: alice.id };
    expect((await get('ownership', stale)).status).toBe(401);
    expect((await mutate('ownership', stale, remove)).status).toBe(401);
    expect((await json<string[]>(await get('ownership', bob))).sort()).toEqual(
      [first.id, second.id].sort()
    );
    expect(await json<Ownership>(await mutate('ownership', bob, remove))).toEqual(remove);
    expect(await json<Ownership>(await mutate('ownership', bob, own, key))).toEqual(remove);
    expect(await json<string[]>(await get('ownership', alice))).toEqual([first.id]);
    expect(await json<string[]>(await get('ownership', bob))).toEqual([second.id]);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([tracked]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'TMDB TV series import creates non-zero seasons, converges on re-import, and rejects claimed season conflicts',
  async () => {
    const tmdbId = 900000 + Math.floor(Math.random() * 90000);
    const season1TmdbId = tmdbId * 10 + 1;
    const season2TmdbId = tmdbId * 10 + 2;
    const detail = tvSeriesDetail.parse({
      id: tmdbId,
      name: 'Severance',
      first_air_date: '2022-02-18',
      overview: 'Office mystery',
      poster_path: null,
      status: 'Returning Series',
      seasons: [
        {
          id: tmdbId * 10,
          season_number: 0,
          name: 'Specials',
          air_date: '2022-02-01',
          episode_count: 2
        },
        {
          id: season1TmdbId,
          season_number: 1,
          name: 'Season 1',
          air_date: '2022-02-18',
          episode_count: 9
        },
        {
          id: season2TmdbId,
          season_number: 2,
          name: 'Season 2',
          air_date: '2025-01-17',
          episode_count: 10
        }
      ]
    });

    const firstRefresh = '2026-04-01T10:00:00.000Z';
    const first = await db.transaction((tx) => importTmdbTvSeries(tx, detail, firstRefresh));
    expect('entry' in first).toBe(true);
    if (!('entry' in first)) throw new Error('expected import success');
    expect(first.entry.metadata).toEqual({ seriesStatus: 'ongoing', refreshedAt: firstRefresh });
    expect(first.seasons.map((s) => s.metadata.number)).toEqual([1, 2]);
    expect(first.seasons[0].id).toBe(await partId(first.entry.id, 'season', 1));
    expect(first.seasons[0].metadata).toMatchObject({ airDate: '2022-02-18', episodeCount: 9 });

    // Re-importing converges on the same series and season UUIDs and updates status/refreshedAt.
    const secondRefresh = '2026-04-02T10:00:00.000Z';
    const updatedDetail = tvSeriesDetail.parse({
      id: tmdbId,
      name: 'Severance',
      first_air_date: '2022-02-18',
      overview: 'Updated overview',
      poster_path: null,
      status: 'Ended',
      seasons: [
        {
          id: season1TmdbId,
          season_number: 1,
          name: 'Season 1',
          air_date: '2022-02-18',
          episode_count: 9
        },
        {
          id: season2TmdbId,
          season_number: 2,
          name: 'Season 2',
          air_date: '2025-01-17',
          episode_count: 10
        }
      ]
    });
    const second = await db.transaction((tx) =>
      importTmdbTvSeries(tx, updatedDetail, secondRefresh)
    );
    expect('entry' in second).toBe(true);
    if (!('entry' in second)) throw new Error('expected re-import success');
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.metadata).toEqual({ seriesStatus: 'ended', refreshedAt: secondRefresh });
    expect(second.seasons.map((s) => s.id)).toEqual(first.seasons.map((s) => s.id));

    // Importing a different series claiming an already-claimed tv-season reference must return 409.
    const conflicting = tvSeriesDetail.parse({
      id: tmdbId + 1,
      name: 'Other Show',
      first_air_date: '2024-01-01',
      status: 'Ended',
      seasons: [
        {
          id: season1TmdbId,
          season_number: 1,
          name: 'Season 1',
          air_date: '2024-01-01',
          episode_count: 8
        }
      ]
    });
    const conflict = await db.transaction((tx) =>
      importTmdbTvSeries(tx, conflicting, secondRefresh)
    );
    expect('status' in conflict && conflict.status).toBe(409);

    // Verify zero partial persistence: the conflicting series must not exist in catalog.
    const remaining = await findCatalogClaims(
      db,
      [],
      [{ provider: 'tmdb', mediaType: 'tv', externalId: String(tmdbId + 1) }]
    );
    expect(remaining).toEqual([]);
  },
  20000
);
