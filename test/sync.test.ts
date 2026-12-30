import { expect, test } from 'bun:test';
import { eq } from 'drizzle-orm';
import {
  partId,
  type CatalogEntry,
  type PartEntry,
  type ProviderReference
} from '../src/lib/catalog';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  explorerFilterPresetConfigSchema,
  explorerWorkingSchema,
  type DisplayPresetState,
  type ExplorerInstance,
  type ExplorerQueryConfig,
  type ExplorerStack,
  type ExplorerWorking,
  type FilterPresetState
} from '../src/lib/explorer';
import {
  attachVerifiedReferenceInDb,
  findCatalogClaims,
  importTmdbTvSeason,
  importTmdbTvSeries,
  lockCatalogClaims,
  writeCatalogEntry
} from '../src/lib/server/catalog';
import { administration, user } from '../src/lib/server/auth-schema';
import { customFieldDefinitions, customFieldValues } from '../src/lib/server/custom-fields-schema';
import { db, lockCatalogRemoval } from '../src/lib/server/db';
import { candidateBlocks, catalogBlockEvents } from '../src/lib/server/candidate-blocks-schema';
import {
  catalog,
  catalogMutations,
  catalogRemovedReferences,
  catalogRemovals,
  explorerMutations,
  explorerPresets,
  fetchJobs,
  fetchProviders,
  mediaExplorers
} from '../src/lib/server/movie-schema';
import { enqueueFetchJob, processNextFetchJob } from '../src/lib/server/fetch-queue';
import {
  loadAndImportTmdbSeason,
  seasonOutcomeToFetchResult,
  tmdbSeasonPayloadSchema
} from '../src/lib/server/tmdb-season-handler';
import { tvSeasonDetail, tvSeriesDetail, type tmdbSafe } from '../src/lib/server/tmdb';
import { refreshTmdbMovie, refreshTmdbSeries } from '../src/lib/server/tmdb-refresh-handler';
import { refreshTmdbMetadata } from '../src/lib/server/tmdb-metadata';
import { metadataRelationships } from '../src/lib/server/metadata-schema';
import { upstreamLimiter } from '../src/lib/server/upstream-limiter';
import { seriesRollup } from '../src/lib/tv';
import {
  markEpisodeWatched,
  trackEntry,
  type LibraryEntry,
  type Tracking
} from '../src/lib/tracking';

const origin = process.env.MML_TEST_ORIGIN ?? 'http://localhost:5173';
const integration = process.env.MML_INTEGRATION === 'true';
const tmdbFixture =
  integration && !!process.env.PLAYWRIGHT_TMDB_CONTROL_PORT && !!process.env.TMDB_TOKEN;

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

function mutate(
  path: Resource,
  account: Account,
  body: unknown,
  key = crypto.randomUUID(),
  seenAt?: string
) {
  return fetch(`${origin}/api/${path}`, {
    method: path === 'catalog' ? 'POST' : 'PUT',
    headers: {
      cookie: account.cookie,
      origin,
      'Content-Type': 'application/json',
      'X-MML-User': account.id,
      'Idempotency-Key': key,
      ...(seenAt ? { 'X-MML-Catalog-Seen-At': seenAt } : {})
    },
    body: JSON.stringify(body)
  });
}

function getExplorers(account: Account) {
  return fetch(`${origin}/api/explorers`, {
    headers: { cookie: account.cookie, 'X-MML-User': account.id }
  });
}

function putExplorer(account: Account, body: unknown, key: string = crypto.randomUUID()) {
  return fetch(`${origin}/api/explorers`, {
    method: 'PUT',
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

function getExplorerLayout(account: Account) {
  return fetch(`${origin}/api/explorers/layout`, {
    headers: { cookie: account.cookie, 'X-MML-User': account.id }
  });
}

function putExplorerLayout(account: Account, body: unknown, key = crypto.randomUUID()) {
  return fetch(`${origin}/api/explorers/layout`, {
    method: 'PUT',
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

function getPresets(account: Account, kind?: string) {
  const query = kind ? `?kind=${encodeURIComponent(kind)}` : '';
  return fetch(`${origin}/api/explorers/presets${query}`, {
    headers: { cookie: account.cookie, 'X-MML-User': account.id }
  });
}

function putPreset(account: Account, body: unknown, key = crypto.randomUUID()) {
  return fetch(`${origin}/api/explorers/presets`, {
    method: 'PUT',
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

function trackingBatch(account: Account, body: unknown, key = crypto.randomUUID()) {
  return fetch(`${origin}/api/tracking`, {
    method: 'POST',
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

async function removeTestAdministrator(id: string) {
  await db.transaction(async (tx) => {
    const [state] = await tx.select().from(administration).for('update');
    const users = await tx.select({ id: user.id }).from(user);
    const restore = state.administratorCount === 1 && users.length === 1 && users[0]?.id === id;
    if (restore) await tx.update(administration).set({ administratorCount: 2 });
    await tx.delete(user).where(eq(user.id, id));
    if (restore)
      await tx.update(administration).set({ administratorCount: null, bootstrapPending: true });
  });
}

test.skipIf(!integration)(
  'administrator Removal cascades hierarchy and rejects stale catalog replay',
  async () => {
    const admin = await registerUser();
    const ordinary = await registerUser();
    const ids: string[] = [];
    const remove = (account: Account, id: string) =>
      fetch(`${origin}/api/admin/catalog/${id}`, {
        method: 'DELETE',
        headers: { cookie: account.cookie, origin, 'X-MML-User': account.id }
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const edition = { id: crypto.randomUUID(), title: 'Edition' };
      const root = { ...series('Removal hierarchy'), editions: [edition] };
      const key = crypto.randomUUID();
      const payload = { entry: root, track: true };
      const staleRead = await get('catalog', ordinary);
      const staleToken = staleRead.headers.get('X-MML-Catalog-Seen-At')!;
      await json<CatalogResult>(await mutate('catalog', ordinary, payload, key));
      ids.push(root.id);
      const season = (await save(ordinary, part('season', 'Season', root.id))).entry;
      ids.push(season.id);
      const episode = (await save(ordinary, part('episode', 'Episode', season.id), true)).entry;
      ids.push(episode.id);
      const fieldId = crypto.randomUUID();
      await db.insert(customFieldDefinitions).values({
        userId: ordinary.id,
        id: fieldId,
        label: 'Private annotation',
        type: 'text',
        position: 0,
        version: 1
      });
      await db.insert(customFieldValues).values({
        userId: ordinary.id,
        entryId: episode.id,
        fieldId,
        value: 'private annotation value',
        version: 1
      });
      const management = await fetch(`${origin}/api/admin/catalog`, {
        headers: { cookie: admin.cookie, origin, 'X-MML-User': admin.id }
      });
      expect(await management.text()).not.toContain('private annotation value');
      const tracked = (await save(admin, episode, true)).library!.tracking;
      const trackingKey = crypto.randomUUID();
      expect((await mutate('tracking', admin, tracked, trackingKey)).status).toBe(200);
      const owned = { editionId: edition.id, owned: true };
      const ownershipKey = crypto.randomUUID();
      expect((await mutate('ownership', ordinary, owned, ownershipKey)).status).toBe(200);
      const tvKey = crypto.randomUUID();
      await db.insert(catalogMutations).values({
        userId: ordinary.id,
        id: tvKey,
        entryId: root.id,
        collect: false,
        kind: 'catalog-tv'
      });

      expect((await remove(ordinary, root.id)).status).toBe(403);
      const locked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pendingChild = db.transaction(async (tx) => {
        await lockCatalogClaims(tx, [root.id], []);
        locked.resolve();
        await release.promise;
        return writeCatalogEntry(tx, part('season', 'Concurrent season', root.id, 2));
      });
      await locked.promise;
      const removal = remove(admin, root.id);
      release.resolve();
      const child = await pendingChild;
      if ('entry' in child && child.entry) ids.push(child.entry.id);
      else throw new Error(child.message);
      expect((await removal).status).toBe(204);
      expect((await remove(admin, root.id)).status).toBe(404);
      expect((await mutate('catalog', ordinary, payload, key)).status).toBe(404);
      expect((await mutate('catalog', ordinary, payload)).status).toBe(409);
      expect(
        (await mutate('catalog', ordinary, payload, crypto.randomUUID(), staleToken)).status
      ).toBe(409);
      const tvReplay = await fetch(`${origin}/api/catalog/tv`, {
        method: 'POST',
        headers: {
          cookie: ordinary.cookie,
          origin,
          'X-MML-User': ordinary.id,
          'Content-Type': 'application/json',
          'Idempotency-Key': tvKey
        },
        body: JSON.stringify({ tmdbId: 1, track: false })
      });
      expect(tvReplay.status).toBe(404);
      expect((await mutate('tracking', admin, tracked, trackingKey)).status).toBe(404);
      expect((await mutate('ownership', ordinary, owned, ownershipKey)).status).toBe(404);
      expect(
        await db.select().from(customFieldValues).where(eq(customFieldValues.entryId, episode.id))
      ).toEqual([]);
      expect(await json<string[]>(await get('ownership', ordinary))).not.toContain(edition.id);
      const freshRead = await get('catalog', ordinary);
      const freshToken = freshRead.headers.get('X-MML-Catalog-Seen-At')!;
      const entries = await json<CatalogEntry[]>(freshRead);
      expect(entries.some((entry) => ids.includes(entry.id))).toBe(false);
      for (const account of [admin, ordinary]) {
        const library = await json<LibraryEntry[]>(await get('tracking', account));
        expect(library.some((item) => ids.includes(item.entry.id))).toBe(false);
      }
      expect(
        (await db.select().from(catalogRemovals).where(eq(catalogRemovals.id, episode.id))).length
      ).toBe(1);
      expect(
        (await mutate('catalog', ordinary, payload, crypto.randomUUID(), freshToken)).status
      ).toBe(200);
    } finally {
      if (ids[0]) await remove(admin, ids[0]);
      for (const id of ids) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, id));
      await db.delete(user).where(eq(user.id, ordinary.id));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'removing a volume preserves chapters linked to their series',
  async () => {
    const admin = await registerUser();
    let rootId: string | undefined;
    let volumeId: string | undefined;
    const remove = (id: string) =>
      fetch(`${origin}/api/admin/catalog/${id}`, {
        method: 'DELETE',
        headers: { cookie: admin.cookie, origin, 'X-MML-User': admin.id }
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const root = (await save(admin, series('Series with volume'))).entry;
      rootId = root.id;
      const volume = (await save(admin, part('volume', 'Volume', root.id))).entry;
      volumeId = volume.id;
      const chapter = part('chapter', 'Chapter', root.id);
      chapter.metadata = { ...chapter.metadata, volumeId: volume.id };
      const tracked = (await save(admin, chapter, true)).entry;
      expect((await remove(volume.id)).status).toBe(204);
      const catalogRows = await json<CatalogEntry[]>(await get('catalog', admin));
      const remaining = catalogRows.find((row) => row.id === tracked.id);
      expect(remaining?.metadata).toMatchObject({ parentId: root.id });
      expect(remaining?.metadata).not.toHaveProperty('volumeId');
      expect(
        (await json<LibraryEntry[]>(await get('tracking', admin))).some(
          (row) => row.entry.id === tracked.id
        )
      ).toBe(true);
    } finally {
      if (rootId) await remove(rootId);
      if (volumeId) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, volumeId));
      if (rootId) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, rootId));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'season imports do not resurrect a removed episode',
  async () => {
    const admin = await registerUser();
    let rootId: string | undefined;
    let seasonId: string | undefined;
    let episodeId: string | undefined;
    const tmdbEpisodeId = Math.floor(Math.random() * 1_000_000_000) + 1;
    const remove = (id: string) =>
      fetch(`${origin}/api/admin/catalog/${id}`, {
        method: 'DELETE',
        headers: { cookie: admin.cookie, origin, 'X-MML-User': admin.id }
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const root = (await save(admin, series('Removal import'))).entry;
      rootId = root.id;
      const season = (await save(admin, part('season', 'Season', root.id))).entry;
      seasonId = season.id;
      const imported = tvSeasonDetail.parse({
        id: 98765,
        season_number: 1,
        episodes: [
          {
            id: tmdbEpisodeId,
            episode_number: 1,
            name: 'Episode',
            air_date: null,
            runtime: null,
            overview: ''
          }
        ]
      });
      const initial = await db.transaction((tx) =>
        importTmdbTvSeason(tx, season.id, imported.episodes)
      );
      if (!('episodes' in initial)) throw new Error(initial.message);
      episodeId = initial.episodes[0].id;
      expect((await remove(episodeId)).status).toBe(204);
      const refreshed = await db.transaction((tx) =>
        importTmdbTvSeason(tx, season.id, imported.episodes)
      );
      if (!('episodes' in refreshed)) throw new Error(refreshed.message);
      expect(refreshed.episodes.some((episode) => episode.id === episodeId)).toBe(false);
      const renumbered = await db.transaction((tx) =>
        importTmdbTvSeason(
          tx,
          season.id,
          imported.episodes.map((episode) => ({ ...episode, number: 2 }))
        )
      );
      if (!('episodes' in renumbered)) throw new Error(renumbered.message);
      expect(renumbered.episodes).toEqual([]);
      const fresh = await get('catalog', admin);
      const token = fresh.headers.get('X-MML-Catalog-Seen-At')!;
      const restored = await json<CatalogResult>(
        await mutate(
          'catalog',
          admin,
          {
            entry: part('episode', 'Restored', season.id),
            track: false
          },
          crypto.randomUUID(),
          token
        )
      );
      expect(restored.entry.id).toBe(episodeId);
    } finally {
      if (rootId) await remove(rootId);
      if (episodeId) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, episodeId));
      await db
        .delete(catalogRemovedReferences)
        .where(eq(catalogRemovedReferences.externalId, String(tmdbEpisodeId)));
      if (seasonId) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, seasonId));
      if (rootId) await db.delete(catalogRemovals).where(eq(catalogRemovals.id, rootId));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)('Hidden tracking is private and independent of membership', async () => {
  const alice = await registerUser();
  const bob = await registerUser();
  const { entry: movie } = await save(alice, entry('Hidden isolation', 2026));
  const initial = { ...trackEntry(movie, 1024).tracking, deleted: true, hidden: true };
  const hidden = await json<LibraryEntry>(await mutate('tracking', alice, initial));
  expect(hidden.tracking).toMatchObject({ deleted: true, hidden: true });
  expect((await json<LibraryEntry[]>(await get('tracking', bob))).length).toBe(0);
  expect((await json<LibraryEntry[]>(await get('tracking', alice)))[0].tracking).toMatchObject({
    deleted: true,
    hidden: true
  });
  const restored = (await save(alice, movie, true)).library!.tracking;
  expect(restored).toMatchObject({ deleted: false, hidden: true });
  const visible = await json<LibraryEntry>(
    await mutate('tracking', alice, { ...restored, hidden: false })
  );
  expect(visible.tracking).toMatchObject({ deleted: false, hidden: false });
});

test.skipIf(!integration)('Reviews are isolated, retained and conflict-safe', async () => {
  const alice = await registerUser();
  const bob = await registerUser();
  const { entry: movie } = await save(alice, entry('Review isolation', 2026));

  const aliceTracked = (await save(alice, movie, true)).library!.tracking;
  const bobTracked = (await save(bob, movie, true)).library!.tracking;
  expect(aliceTracked.review).toBe('');
  const draft = { ...aliceTracked, review: 'Alice review' };
  const key = crypto.randomUUID();
  const lost = await mutate('tracking', alice, draft, key);
  expect(lost.status).toBe(200);
  await lost.body?.cancel();
  const saved = await json<LibraryEntry>(await mutate('tracking', alice, draft, key));
  expect(saved.tracking).toMatchObject({ review: 'Alice review' });
  expect(saved.tracking.version).toBe(aliceTracked.version + 1);
  expect((await mutate('tracking', alice, { ...draft, review: 'stale' })).status).toBe(409);
  expect((await mutate('tracking', alice, { ...draft, review: 'reused' }, key)).status).toBe(409);

  const bobSaved = await json<LibraryEntry>(
    await mutate('tracking', bob, { ...bobTracked, review: 'Bob review' })
  );
  expect(bobSaved.tracking).toMatchObject({ review: 'Bob review' });
  const [fresh] = await json<LibraryEntry[]>(await get('tracking', alice));
  expect(fresh.tracking.review).toBe('Alice review');
  const cleared = await json<LibraryEntry>(
    await mutate('tracking', alice, { ...fresh.tracking, review: '' })
  );
  expect(cleared.tracking.review).toBe('');
  expect(
    (await json<LibraryEntry>(await mutate('tracking', alice, draft, key))).tracking.review
  ).toBe('');
  const restoredReview = await json<LibraryEntry>(
    await mutate('tracking', alice, { ...cleared.tracking, review: 'Retained review' })
  );
  const removed = await json<LibraryEntry>(
    await mutate('tracking', alice, { ...restoredReview.tracking, deleted: true })
  );
  expect(
    (await mutate('tracking', alice, { ...removed.tracking, review: 'No membership' })).status
  ).toBe(400);
  const restored = (await save(alice, movie, true)).library!.tracking;
  expect(restored).toMatchObject({
    review: 'Retained review',
    deleted: false
  });
  expect((await json<LibraryEntry[]>(await get('tracking', bob)))[0].tracking.review).toBe(
    'Bob review'
  );
  const shared = JSON.stringify(await json<CatalogEntry[]>(await get('catalog', bob)));
  expect(shared).not.toContain('Retained review');
  expect(shared).not.toContain('Bob review');
  expect((await mutate('tracking', { id: bob.id, cookie: alice.cookie }, restored)).status).toBe(
    401
  );
});

test.skipIf(!integration)(
  'blocked catalog entries suppress tracking mutations and hide entries until unblocked',
  async () => {
    const alice = await registerUser();
    const { entry: movie } = await save(alice, entry('Blocked movie', 2026), true);

    const [beforeTrackingSave] = await json<LibraryEntry[]>(await get('tracking', alice));
    const editedReview = 'Edited blocked review';
    const edited = await json<LibraryEntry>(
      await mutate('tracking', alice, { ...beforeTrackingSave.tracking, review: editedReview })
    );
    expect(edited.tracking.review).toBe(editedReview);

    const visibleTracking = await get('tracking', alice);
    const visibleTag = visibleTracking.headers.get('etag') ?? '';
    expect(visibleTag).not.toBe('');
    expect((await get('tracking', alice, visibleTag)).status).toBe(304);

    await db.update(catalog).set({ blocked: true }).where(eq(catalog.id, movie.id));
    expect((await mutate('tracking', alice, edited.tracking)).status).toBe(409);
    const blockedResponse = await get('tracking', alice, visibleTag);
    expect(blockedResponse.status).toBe(200);
    const blockedTag = blockedResponse.headers.get('etag') ?? '';
    expect(blockedTag).not.toBe('');
    expect(blockedTag).not.toBe(visibleTag);
    const blockedTracking = await json<LibraryEntry[]>(blockedResponse);
    expect(JSON.stringify(blockedTracking)).not.toContain(editedReview);
    expect((await get('tracking', alice, blockedTag)).status).toBe(304);

    await db.update(catalog).set({ blocked: false }).where(eq(catalog.id, movie.id));
    const unblockedResponse = await get('tracking', alice, blockedTag);
    expect(unblockedResponse.status).toBe(200);
    expect(unblockedResponse.headers.get('etag')).toBe(visibleTag);
    const unblockedTracking = await json<LibraryEntry[]>(unblockedResponse);
    expect(unblockedTracking.find((item) => item.entry.id === movie.id)?.tracking.review).toBe(
      editedReview
    );
  },
  20000
);

test.skipIf(!integration)(
  'administrator Blocks preserve private Tracking and reject stale writes',
  async () => {
    const admin = await registerUser();
    const ordinary = await registerUser();
    let movieId: string | undefined;
    const changeBlock = (account: Account, id: string, blocked: boolean) =>
      fetch(`${origin}/api/admin/catalog/${id}`, {
        method: 'PATCH',
        headers: {
          cookie: account.cookie,
          origin,
          'X-MML-User': account.id,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ blocked })
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const { entry: movie, library } = await save(
        ordinary,
        entry('Private blocked draft', 2026),
        true
      );
      movieId = movie.id;
      const draft = { ...library!.tracking, review: 'Unsaved private draft' };
      const retryKey = crypto.randomUUID();
      expect((await changeBlock(ordinary, movie.id, true)).status).toBe(403);
      expect((await changeBlock(admin, movie.id, true)).status).toBe(204);
      expect(
        (await json<CatalogEntry[]>(await get('catalog', ordinary))).some(
          (row) => row.id === movie.id
        )
      ).toBe(false);
      expect(
        (await json<LibraryEntry[]>(await get('tracking', ordinary))).some(
          (row) => row.entry.id === movie.id
        )
      ).toBe(false);
      expect((await mutate('tracking', ordinary, draft, retryKey)).status).toBe(409);
      expect((await mutate('tracking', ordinary, draft, retryKey)).status).toBe(409);
      expect((await mutate('catalog', ordinary, { entry: movie, track: true })).status).toBe(409);
      expect((await changeBlock(admin, movie.id, false)).status).toBe(204);
      const restored = (await json<LibraryEntry[]>(await get('tracking', ordinary))).find(
        (row) => row.entry.id === movie.id
      );
      expect(restored?.tracking.review).toBe('');
    } finally {
      await db.delete(user).where(eq(user.id, ordinary.id));
      if (movieId) await db.delete(catalog).where(eq(catalog.id, movieId));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'candidate Blocks guard provider identity and manual title/year',
  async () => {
    const admin = await registerUser();
    const ordinary = await registerUser();
    const externalId = crypto.randomUUID();
    const reference = { provider: 'tmdb', mediaType: 'movie', externalId };
    const candidate = { ...reference, title: `Candidate ${externalId}`, year: 1984 };
    const createdIds: string[] = [];
    const manage = (account: Account, method: string, body: object) =>
      fetch(`${origin}/api/admin/candidate-blocks`, {
        method,
        headers: {
          cookie: account.cookie,
          origin,
          'X-MML-User': account.id,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      expect((await manage(ordinary, 'POST', candidate)).status).toBe(403);
      expect((await manage(admin, 'POST', candidate)).status).toBe(200);
      const manual = entry(`  CANDIDATE   ${externalId.toUpperCase()} `, 1984);
      const blockedKey = crypto.randomUUID();
      expect(
        (await mutate('catalog', ordinary, { entry: manual, track: true }, blockedKey)).status
      ).toBe(409);
      expect(
        (await mutate('catalog', ordinary, { entry: manual, track: true }, blockedKey)).status
      ).toBe(409);
      const otherYear = { ...manual, id: crypto.randomUUID(), year: 2021 };
      createdIds.push(otherYear.id);
      expect((await mutate('catalog', ordinary, { entry: otherYear, track: true })).status).toBe(
        200
      );
      const byId = {
        ...manual,
        id: crypto.randomUUID(),
        title: 'Different title',
        references: [reference]
      };
      expect((await mutate('catalog', ordinary, { entry: byId, track: true })).status).toBe(409);
      expect((await manage(admin, 'PATCH', { ...reference, allowManual: true })).status).toBe(200);
      const allowed = { ...manual, id: crypto.randomUUID() };
      createdIds.push(allowed.id);
      expect((await mutate('catalog', ordinary, { entry: allowed, track: true })).status).toBe(200);
      expect((await mutate('catalog', ordinary, { entry: byId, track: true })).status).toBe(409);
    } finally {
      await manage(admin, 'DELETE', reference);
      await db.delete(user).where(eq(user.id, ordinary.id));
      for (const id of createdIds) await db.delete(catalog).where(eq(catalog.id, id));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'first custom Tracking save is atomic, conflicts with competing creates, and stays private',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    const { entry: movie } = await save(alice, entry('First save', 2026, [], 90));
    const initial = trackEntry(movie, 1).tracking;
    const invalid = { ...initial, progress: { format: 'movie', minutes: 91 } };
    expect((await mutate('tracking', alice, invalid)).status).toBe(400);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([]);

    const first = { ...initial, review: 'First device', rating: 8 };
    const second = { ...initial, review: 'Second device', rating: 9 };
    const responses = await Promise.all([
      mutate('tracking', alice, first),
      mutate('tracking', alice, second)
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winner = await json<LibraryEntry>(responses.find((response) => response.status === 200)!);
    expect(winner.tracking).toMatchObject({ version: 1, deleted: false });
    expect([first.review, second.review]).toContain(winner.tracking.review);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([winner]);
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);

    const bobSave = { ...initial, review: 'Bob' };
    const bobItem = await json<LibraryEntry>(await mutate('tracking', bob, bobSave));
    expect(bobItem.tracking.review).toBe('Bob');
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([winner]);
    const impersonation = { ...bob, id: alice.id };
    expect((await mutate('tracking', impersonation, winner.tracking)).status).toBe(401);
  },
  20000
);

test.skipIf(!integration)(
  'Queue moves reject stale ordering, allow unrelated edits, and atomically renumber',
  async () => {
    const account = await registerUser();
    const movies = await Promise.all(
      ['Queue one', 'Queue two', 'Queue three'].map((title) => save(account, entry(title, 2026)))
    );
    const queued = await Promise.all(
      movies.map(async ({ entry }, index) =>
        json<LibraryEntry>(
          await mutate('tracking', account, {
            ...trackEntry(entry, 1 + index * Number.EPSILON).tracking,
            status: 'queued'
          })
        )
      )
    );
    const observed = queued.map(({ tracking }) => ({
      entryId: tracking.entryId,
      queueOrder: tracking.queueOrder
    }));
    const order = [observed[1].entryId, observed[0].entryId, observed[2].entryId];
    const move = { kind: 'queue', observed, order };
    const unrelated = await json<LibraryEntry>(
      await mutate('tracking', account, { ...queued[2].tracking, review: 'Unrelated edit' })
    );
    const key = crypto.randomUUID();
    const lost = await trackingBatch(account, move, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const after = await json<LibraryEntry[]>(await get('tracking', account));
    const sorted = after
      .filter(({ tracking }) => !tracking.deleted && tracking.status === 'queued')
      .sort((a, b) => a.tracking.queueOrder - b.tracking.queueOrder);
    expect(sorted.map(({ entry }) => entry.id)).toEqual(order);
    expect(new Set(sorted.map(({ tracking }) => tracking.queueOrder)).size).toBe(3);
    expect(sorted.find(({ entry }) => entry.id === unrelated.entry.id)!.tracking.review).toBe(
      'Unrelated edit'
    );

    const stale = await trackingBatch(account, {
      kind: 'queue',
      observed,
      order: [observed[2].entryId, observed[0].entryId, observed[1].entryId]
    });
    expect(stale.status).toBe(409);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual(after);
    const invalidMove = await trackingBatch(account, {
      kind: 'queue',
      observed: sorted.map(({ tracking }) => ({
        entryId: tracking.entryId,
        queueOrder: tracking.queueOrder
      })),
      order: [order[0], order[0], order[2]]
    });
    expect(invalidMove.status).toBe(400);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual(after);
    expect((await trackingBatch(account, move, key)).status).toBe(200);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual(after);

    const nextObserved = sorted.map(({ tracking }) => ({
      entryId: tracking.entryId,
      queueOrder: tracking.queueOrder
    }));
    const concurrent = await Promise.all([
      trackingBatch(account, {
        kind: 'queue',
        observed: nextObserved,
        order: [order[2], order[0], order[1]]
      }),
      trackingBatch(account, {
        kind: 'queue',
        observed: nextObserved,
        order: [order[1], order[2], order[0]]
      })
    ]);
    expect(concurrent.map((response) => response.status).sort()).toEqual([200, 409]);
    const final = await json<LibraryEntry[]>(await get('tracking', account));
    const finalOrder = final
      .sort((a, b) => a.tracking.queueOrder - b.tracking.queueOrder)
      .map(({ entry }) => entry.id);
    expect([
      [order[2], order[0], order[1]],
      [order[1], order[2], order[0]]
    ]).toContainEqual(finalOrder);
    expect((await trackingBatch(account, move, key)).status).toBe(200);
    const replayed = await json<LibraryEntry[]>(await get('tracking', account));
    expect(
      replayed
        .sort((a, b) => a.tracking.queueOrder - b.tracking.queueOrder)
        .map(({ entry }) => entry.id)
    ).toEqual(finalOrder);
  },
  20000
);

test.skipIf(!integration)(
  'restoring queued Tracking retains values and moves it behind the current Queue',
  async () => {
    const account = await registerUser();
    const first = await save(account, entry('Restored queue item', 2026), true);
    const queued = await json<LibraryEntry>(
      await mutate('tracking', account, {
        ...first.library!.tracking,
        status: 'queued',
        queueOrder: 1,
        review: 'Keep this'
      })
    );
    await json<LibraryEntry>(
      await mutate('tracking', account, { ...queued.tracking, deleted: true })
    );
    const second = await save(account, entry('Current queue item', 2026), true);
    await json<LibraryEntry>(
      await mutate('tracking', account, {
        ...second.library!.tracking,
        status: 'queued',
        queueOrder: 2
      })
    );

    const restored = await save(account, first.entry, true);
    expect(restored.library!.tracking).toMatchObject({
      deleted: false,
      status: 'queued',
      review: 'Keep this'
    });
    const items = await json<LibraryEntry[]>(await get('tracking', account));
    expect(
      items
        .filter(({ tracking }) => !tracking.deleted && tracking.status === 'queued')
        .sort((a, b) => a.tracking.queueOrder - b.tracking.queueOrder)
        .map(({ entry }) => entry.id)
    ).toEqual([second.entry.id, first.entry.id]);
  },
  20000
);

test.skipIf(!integration)(
  'episode and season watch actions record consumption and auto-track the parent series atomically',
  async () => {
    const account = await registerUser();
    const root = (await save(account, series('Season status'))).entry;
    const season = (await save(account, part('season', 'Season one', root.id))).entry;
    const episode = (await save(account, part('episode', 'Episode one', season.id))).entry;
    const watched = trackEntry(episode, 1);
    markEpisodeWatched(watched, '2026-01-01');
    watched.tracking.deleted = true;
    const seriesDraft = trackEntry(root, 1);
    const single = {
      kind: 'season',
      seasonId: season.id,
      episodeId: episode.id,
      items: [watched.tracking],
      seriesTracking: seriesDraft.tracking
    };
    const saved = await json<LibraryEntry[]>(await trackingBatch(account, single));
    expect(saved.find((item) => item.entry.id === root.id)?.tracking).toMatchObject({
      status: 'backlog',
      deleted: false
    });
    expect(saved.find((item) => item.entry.id === episode.id)?.tracking).toMatchObject({
      status: 'completed',
      deleted: true
    });
    expect(saved.some((item) => item.entry.id === season.id)).toBe(false);

    const currentSeries = saved.find((item) => item.entry.id === root.id)!.tracking;
    const batch = {
      kind: 'season',
      seasonId: season.id,
      items: [],
      seriesTracking: { ...currentSeries, status: 'in-progress' as const }
    };
    expect(
      (
        await trackingBatch(account, {
          ...batch,
          seriesTracking: { ...currentSeries, deleted: true }
        })
      ).status
    ).toBe(400);
    const updated = await json<LibraryEntry[]>(await trackingBatch(account, batch));
    expect(updated[0].tracking.status).toBe('in-progress');
    expect((await trackingBatch(account, batch)).status).toBe(409);
  },
  20000
);

test.skipIf(!integration)(
  'episode first watch and season batch commit together or not at all',
  async () => {
    const [account, other] = await Promise.all([registerUser(), registerUser()]);
    const root = (await save(account, series('Atomic season'))).entry;
    const season = (await save(account, part('season', 'Season one', root.id))).entry;
    const episodes = await Promise.all(
      [1, 2, 3].map(
        async (number) =>
          (await save(account, part('episode', `Episode ${number}`, season.id, number))).entry
      )
    );
    const watched = episodes.map((episode) => {
      const item = trackEntry(episode, 1);
      markEpisodeWatched(item, '2026-01-01');
      return item.tracking;
    });
    const invalid = { ...watched[0], progress: { format: 'movie', minutes: 1 } };
    expect((await mutate('tracking', account, invalid)).status).toBe(400);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual([]);

    const first = await json<LibraryEntry>(await mutate('tracking', account, watched[0]));
    expect(first.tracking).toMatchObject({ status: 'completed', version: 1, deleted: false });
    const current = await json<LibraryEntry>(
      await mutate('tracking', account, { ...first.tracking, review: 'Newer edit' })
    );
    const staleBatch = {
      kind: 'season',
      seasonId: season.id,
      items: [first.tracking, ...watched.slice(1)]
    };
    expect((await trackingBatch(account, staleBatch)).status).toBe(409);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual([current]);

    const invalidBatch = {
      ...staleBatch,
      items: [
        current.tracking,
        watched[1],
        { ...watched[2], progress: { format: 'movie', minutes: 1 } }
      ]
    };
    expect((await trackingBatch(account, invalidBatch)).status).toBe(400);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual([current]);

    const batch = { ...staleBatch, items: [current.tracking, ...watched.slice(1)] };
    const key = crypto.randomUUID();
    const lost = await trackingBatch(account, batch, key);
    expect(lost.status).toBe(200);
    await lost.body?.cancel();
    const saved = await json<LibraryEntry[]>(await get('tracking', account));
    expect(saved).toHaveLength(3);
    expect(saved.every(({ tracking }) => tracking.status === 'completed')).toBe(true);
    expect(await json<LibraryEntry[]>(await get('tracking', other))).toEqual([]);
    expect((await trackingBatch(account, batch, key)).status).toBe(200);
    expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual(saved);
    const later = saved.find(({ entry }) => entry.id === episodes[1].id)!;
    const edited = await json<LibraryEntry>(
      await mutate('tracking', account, { ...later.tracking, review: 'After season watch' })
    );
    const replay = await json<LibraryEntry[]>(await trackingBatch(account, batch, key));
    expect(replay.find(({ entry }) => entry.id === episodes[1].id)).toEqual(edited);
    const final = await json<LibraryEntry[]>(await get('tracking', account));
    expect(final.find(({ entry }) => entry.id === episodes[1].id)).toEqual(edited);
    expect(final).toHaveLength(3);
  },
  20000
);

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
      review: 'Alice only',
      priority: 'high',
      favourite: true,
      tags: ['alice-only']
    };
    const ghost = trackEntry(entry('Ghost', 1990), 1).tracking;
    expect((await mutate('tracking', bob, aliceEdit)).status).toBe(409);
    for (const edit of [ghost, { ...ghost, version: 1 }]) {
      expect((await mutate('tracking', bob, edit)).status).toBe(404);
    }
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
    expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([aliceItem]);

    const uncollected: Tracking = { ...aliceEdit, entryId: a.entry.id };
    expect((await mutate('tracking', alice, { ...uncollected, version: 1 })).status).toBe(409);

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
        review: '',
        priority: 'normal',
        favourite: false,
        tags: [],
        history: [],
        deleted: false
      }
    });
    const bobEdit: Tracking = { ...bobCollect.library!.tracking, review: 'Bob only' };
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
            review: 'Unauthorized edit'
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
  'a lost PUT cannot overwrite a later edit, and untracking retains Tracking',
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
    expect(await json<LibraryEntry>(await mutate('tracking', alice, edit, key))).toEqual(current);
    expect(await json<LibraryEntry>(await mutate('tracking', alice, edit), 409)).toEqual(current);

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
        progress: { format: 'movie', minutes: 40 }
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
        review: 'Keep my progress'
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
  'a catalog receipt cannot be reused for a TV import',
  async () => {
    const account = await registerUser();
    const key = crypto.randomUUID();
    const root = series('Replay series');
    const payload = { entry: root, track: true };
    const created = await json<CatalogResult>(await mutate('catalog', account, payload, key));

    const responses = await Promise.all([
      importTv(account, 42, true, key),
      importTv(account, 42, true, key)
    ]);
    expect(responses.map((response) => response.status)).toEqual([409, 409]);
    expect(await json<CatalogResult>(await mutate('catalog', account, payload, key))).toEqual(
      created
    );
  },
  20000
);

type TvImport = {
  entry: CatalogEntry;
  seasons: Extract<CatalogEntry, { format: 'season' }>[];
  episodes: Extract<CatalogEntry, { format: 'episode' }>[];
  library: LibraryEntry | null;
};

function fixtureTvId() {
  return 1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 400_000_000);
}

function importTv(account: Account, tmdbId: number, track: boolean, key = crypto.randomUUID()) {
  return fetch(`${origin}/api/catalog/tv`, {
    method: 'POST',
    headers: {
      cookie: account.cookie,
      origin,
      'Content-Type': 'application/json',
      'X-MML-User': account.id,
      'Idempotency-Key': key
    },
    body: JSON.stringify({ tmdbId, track })
  });
}

function expectFixtureHierarchy(result: TvImport) {
  expect(result.entry.format).toBe('series');
  expect(result.seasons.map((season) => season.metadata.number)).toEqual([0, 1, 2]);
  expect(result.seasons.every((season) => season.metadata.parentId === result.entry.id)).toBe(true);
  const episodeTitles = [
    ['Special Feature'],
    ['First 1', 'First 2', 'First 3'],
    ['Second 1', 'Second 2', 'Second 3']
  ];
  for (const [index, season] of result.seasons.entries()) {
    expect(
      result.episodes
        .filter((episode) => episode.metadata.parentId === season.id)
        .map((episode) => episode.title)
        .sort()
    ).toEqual(episodeTitles[index]);
  }
  expect(result.episodes).toHaveLength(7);
}

test.skipIf(!tmdbFixture)(
  'eager TV import replay returns persisted Specials and episodes without restoring Tracking',
  async () => {
    const account = await registerUser();
    const tmdbId = fixtureTvId();
    const key = crypto.randomUUID();
    const created = await json<TvImport>(await importTv(account, tmdbId, true, key));
    expectFixtureHierarchy(created);
    if (!created.library) throw new Error('expected tracked series');
    await json(await mutate('tracking', account, { ...created.library.tracking, deleted: true }));

    const callsUrl = `http://127.0.0.1:${process.env.PLAYWRIGHT_TMDB_CONTROL_PORT}/${tmdbId}`;
    const calls = await json<string[]>(await fetch(callsUrl));
    const replays = await Promise.all(
      [importTv(account, tmdbId, true, key), importTv(account, tmdbId, true, key)].map(
        async (response) => json<TvImport>(await response)
      )
    );
    for (const replay of replays) {
      expectFixtureHierarchy(replay);
      expect(replay.entry.id).toBe(created.entry.id);
      expect(replay.seasons.map((season) => season.id)).toEqual(
        created.seasons.map((season) => season.id)
      );
      expect(new Set(replay.episodes.map((episode) => episode.id))).toEqual(
        new Set(created.episodes.map((episode) => episode.id))
      );
      expect(replay.library).toBeNull();
    }
    expect(
      (await json<string[]>(await fetch(callsUrl))).filter((path) => path.includes('/season/'))
    ).toEqual(calls.filter((path) => path.includes('/season/')));
    const tracking = await json<LibraryEntry[]>(await get('tracking', account));
    expect(tracking.find(({ entry }) => entry.id === created.entry.id)?.tracking.deleted).toBe(
      true
    );
  },
  20000
);

test.skipIf(!tmdbFixture)(
  'concurrent eager TV imports converge on one complete hierarchy with private Tracking',
  async () => {
    const [alice, bob, carol] = await Promise.all([registerUser(), registerUser(), registerUser()]);
    const tmdbId = fixtureTvId();
    const control = `http://127.0.0.1:${process.env.PLAYWRIGHT_TMDB_CONTROL_PORT}/${tmdbId}`;
    expect((await fetch(`${control}/pause`, { method: 'POST' })).ok).toBe(true);
    const pending = [
      importTv(alice, tmdbId, true),
      importTv(bob, tmdbId, false),
      importTv(carol, tmdbId, true)
    ];
    let results: TvImport[];
    try {
      const deadline = Date.now() + 10_000;
      let calls: string[] = [];
      while (calls.filter((path) => path === `tv/${tmdbId}`).length < 3 && Date.now() < deadline) {
        calls = await json<string[]>(await fetch(control));
      }
      expect(calls.filter((path) => path === `tv/${tmdbId}`)).toHaveLength(3);
      expect((await fetch(`${control}/release`, { method: 'POST' })).ok).toBe(true);
      results = await Promise.all(pending.map(async (response) => json<TvImport>(await response)));
    } finally {
      await fetch(`${control}/release`, { method: 'POST' });
    }
    const [tracked, untracked, otherTracked] = results;
    for (const result of results) {
      expectFixtureHierarchy(result);
      expect(result.entry.id).toBe(tracked.entry.id);
      expect(result.seasons.map((season) => season.id)).toEqual(
        tracked.seasons.map((season) => season.id)
      );
      expect(new Set(result.episodes.map((episode) => episode.id))).toEqual(
        new Set(tracked.episodes.map((episode) => episode.id))
      );
    }
    expect(tracked.library?.entry.id).toBe(tracked.entry.id);
    expect(untracked.library).toBeNull();
    expect(otherTracked.library?.entry.id).toBe(tracked.entry.id);

    const catalog = await json<CatalogEntry[]>(await get('catalog', bob));
    for (const item of [tracked.entry, ...tracked.seasons, ...tracked.episodes]) {
      expect(catalog.filter((entry) => entry.id === item.id)).toHaveLength(1);
    }
    for (const account of [alice, carol]) {
      expect(
        (await json<LibraryEntry[]>(await get('tracking', account))).map(({ entry }) => entry.id)
      ).toContain(tracked.entry.id);
    }
    expect(await json<LibraryEntry[]>(await get('tracking', bob))).toEqual([]);
  },
  20000
);

test.skipIf(!tmdbFixture).each(['blocked', 'unblocked', 'overlapping transaction'])(
  'candidate Block cancels an in-flight eager TV import (%s)',
  async (mode) => {
    const admin = await registerUser();
    const account = await registerUser();
    const tmdbId = fixtureTvId();
    const reference = { provider: 'tmdb', mediaType: 'tv', externalId: String(tmdbId) };
    const control = `http://127.0.0.1:${process.env.PLAYWRIGHT_TMDB_CONTROL_PORT}/${tmdbId}`;
    const manage = (method: string, body: object) =>
      fetch(`${origin}/api/admin/candidate-blocks`, {
        method,
        headers: {
          cookie: admin.cookie,
          origin,
          'X-MML-User': admin.id,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body)
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      expect((await fetch(`${control}/pause`, { method: 'POST' })).ok).toBe(true);
      const inserted = Promise.withResolvers<void>();
      const commit = Promise.withResolvers<void>();
      const blockTransaction =
        mode === 'overlapping transaction'
          ? db.transaction(async (tx) => {
              await lockCatalogRemoval(tx, true);
              await tx.insert(candidateBlocks).values({
                ...reference,
                title: 'Blocked series',
                normalizedTitle: 'blocked series',
                year: 2026
              });
              await tx.insert(catalogBlockEvents).values(reference);
              inserted.resolve();
              await commit.promise;
            })
          : undefined;
      if (blockTransaction) await inserted.promise;
      const pending = importTv(account, tmdbId, true);
      try {
        expect((await fetch(`${control}/paused`)).status).toBe(204);
        if (blockTransaction) {
          commit.resolve();
          await blockTransaction;
        } else {
          expect(
            (await manage('POST', { ...reference, title: 'Blocked series', year: 2026 })).status
          ).toBe(200);
        }
        if (mode !== 'blocked') expect((await manage('DELETE', reference)).status).toBe(200);
      } finally {
        commit.resolve();
        await blockTransaction;
        await fetch(`${control}/release`, { method: 'POST' });
      }
      expect((await pending).status).toBe(409);
      expect(await findCatalogClaims(db, [], [reference])).toEqual([]);
      expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual([]);
    } finally {
      await manage('DELETE', reference);
      await db.delete(user).where(eq(user.id, account.id));
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!tmdbFixture)(
  'eager TV import converges when a catalog root is created during the provider fetch',
  async () => {
    const account = await registerUser();
    const tmdbId = fixtureTvId();
    const control = `http://127.0.0.1:${process.env.PLAYWRIGHT_TMDB_CONTROL_PORT}/${tmdbId}`;
    expect((await fetch(`${control}/pause`, { method: 'POST' })).ok).toBe(true);
    const pending = importTv(account, tmdbId, false);
    try {
      expect((await fetch(`${control}/paused`)).status).toBe(204);
      const root = {
        ...series('Concurrent catalog root'),
        references: [{ provider: 'tmdb', mediaType: 'tv', externalId: String(tmdbId) }]
      } satisfies CatalogEntry;
      const created = await save(account, root);
      expect(created.library).toBeNull();
      expect((await fetch(`${control}/release`, { method: 'POST' })).ok).toBe(true);
      const imported = await json<TvImport>(await pending);
      expect(imported.entry.id).toBe(created.entry.id);
      expect(imported.library).toBeNull();
      expectFixtureHierarchy(imported);
      const catalog = await json<CatalogEntry[]>(await get('catalog', account));
      for (const item of [imported.entry, ...imported.seasons, ...imported.episodes]) {
        expect(catalog.filter((entry) => entry.id === item.id)).toHaveLength(1);
      }
      expect(await json<LibraryEntry[]>(await get('tracking', account))).toEqual([]);
    } finally {
      await fetch(`${control}/release`, { method: 'POST' });
    }
  },
  20000
);

test.skipIf(!integration)(
  'TMDB TV series import includes Specials, converges on re-import, and rejects claimed season conflicts',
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
    expect(first.entry.metadata).toEqual({
      seriesStatus: 'ongoing',
      airDate: '2022-02-18',
      refreshedAt: firstRefresh
    });
    expect(first.seasons.map((s) => s.metadata.number)).toEqual([0, 1, 2]);
    expect(first.seasons[0].id).toBe(await partId(first.entry.id, 'season', 0));
    expect(first.seasons[1].metadata).toMatchObject({ airDate: '2022-02-18', episodeCount: 9 });

    // Re-importing converges on the same series and season UUIDs and updates status/refreshedAt.
    const secondRefresh = '2026-04-02T10:00:00.000Z';
    const updatedDetail = tvSeriesDetail.parse({
      id: tmdbId,
      name: 'Severance',
      first_air_date: '2022-02-19',
      overview: 'Updated overview',
      poster_path: null,
      status: 'Ended',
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
    const second = await db.transaction((tx) =>
      importTmdbTvSeries(tx, updatedDetail, secondRefresh)
    );
    expect('entry' in second).toBe(true);
    if (!('entry' in second)) throw new Error('expected re-import success');
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.metadata).toEqual({
      seriesStatus: 'ended',
      airDate: '2022-02-19',
      refreshedAt: secondRefresh
    });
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

test.skipIf(!integration)(
  'TMDB TV season import converges episodes, attaches unclaimed refs to manual episodes, and rejects conflicts',
  async () => {
    const baseId = 600_000 + Math.floor(Math.random() * 100_000);
    const tmdbSeriesId = baseId;
    const season1TmdbId = baseId + 10;
    const season2TmdbId = baseId + 20;
    const ep1TmdbId = baseId + 101;
    const ep2TmdbId = baseId + 102;
    const ep3TmdbId = baseId + 103;

    const seriesImport = await db.transaction((tx) =>
      importTmdbTvSeries(
        tx,
        tvSeriesDetail.parse({
          id: tmdbSeriesId,
          name: 'Andor',
          first_air_date: '2022-09-21',
          status: 'Returning Series',
          seasons: [
            {
              id: season1TmdbId,
              season_number: 1,
              name: 'Season 1',
              air_date: '2022-09-21',
              episode_count: 2
            },
            {
              id: season2TmdbId,
              season_number: 2,
              name: 'Season 2',
              air_date: '2025-04-22',
              episode_count: 1
            }
          ]
        }),
        '2026-04-01T12:00:00.000Z'
      )
    );
    expect('entry' in seriesImport).toBe(true);
    if (!('entry' in seriesImport)) throw new Error('expected series import');
    const [season1, season2] = seriesImport.seasons;

    // Seed a manual Episode 1 before lazy TMDB season fetch.
    const ep1Id = await partId(season1.id, 'episode', 1);
    const manualWrite = await db.transaction((tx) =>
      writeCatalogEntry(tx, {
        id: ep1Id,
        format: 'episode',
        title: 'Manual Ep 1',
        year: null,
        poster: null,
        overview: '',
        classifications: [],
        references: [],
        metadata: { parentId: season1.id, number: 1, runtime: null, airDate: null }
      })
    );
    expect('entry' in manualWrite).toBe(true);

    const parsedSeason1 = tvSeasonDetail.parse({
      id: season1TmdbId,
      season_number: 1,
      episodes: [
        {
          id: ep1TmdbId,
          episode_number: 1,
          name: 'Kassa',
          air_date: '2022-09-21',
          runtime: 42,
          overview: 'Cassian searches for his sister.'
        },
        {
          id: ep2TmdbId,
          episode_number: 2,
          name: 'That Would Be Me',
          air_date: '2022-09-21',
          runtime: 38,
          overview: 'Attempting to keep a low profile.'
        }
      ]
    });

    const first = await db.transaction((tx) =>
      importTmdbTvSeason(tx, season1.id, parsedSeason1.episodes)
    );
    expect('episodes' in first).toBe(true);
    if ('status' in first) throw new Error('expected season import');
    expect(first.episodes.map((e) => e.id)).toEqual([
      ep1Id,
      await partId(season1.id, 'episode', 2)
    ]);
    expect(first.episodes[0]).toMatchObject({
      title: 'Kassa',
      metadata: { parentId: season1.id, number: 1, runtime: 42, airDate: '2022-09-21' },
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(ep1TmdbId) }]
    });

    // Re-importing converges on the same episode UUIDs and updates metadata additively.
    const second = await db.transaction((tx) =>
      importTmdbTvSeason(tx, season1.id, [
        { ...parsedSeason1.episodes[0], runtime: 43 },
        parsedSeason1.episodes[1]
      ])
    );
    expect('episodes' in second).toBe(true);
    if ('status' in second) throw new Error('expected re-import');
    expect(second.episodes.map((e) => e.id)).toEqual(first.episodes.map((e) => e.id));
    expect(second.episodes[0].metadata.runtime).toBe(43);

    // Conflicting episode reference already claimed by season 1 -> 409 with zero partial persistence.
    const conflict = await db.transaction((tx) =>
      importTmdbTvSeason(tx, season2.id, [
        {
          number: 1,
          title: 'New S2E1',
          year: 2025,
          overview: '',
          poster: null,
          runtime: 50,
          airDate: '2025-04-22',
          references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(ep3TmdbId) }]
        },
        {
          number: 2,
          title: 'Claimed conflict',
          year: 2025,
          overview: '',
          poster: null,
          runtime: 50,
          airDate: '2025-04-22',
          references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(ep1TmdbId) }]
        }
      ])
    );
    expect('status' in conflict && conflict.status).toBe(409);

    const leaked = await findCatalogClaims(
      db,
      [],
      [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(ep3TmdbId) }]
    );
    expect(leaked).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'season endpoint serves persisted episodes and episode tracking enforces optimistic locking and runtime bounds',
  async () => {
    const account = await registerUser();
    const baseId = 700_000 + Math.floor(Math.random() * 100_000);
    const seriesImport = await db.transaction((tx) =>
      importTmdbTvSeries(
        tx,
        tvSeriesDetail.parse({
          id: baseId,
          name: 'Silo',
          first_air_date: '2023-05-05',
          status: 'Returning Series',
          seasons: [
            {
              id: baseId + 3,
              season_number: 0,
              name: 'Specials'
            },
            {
              id: baseId + 1,
              season_number: 1,
              name: 'Season 1',
              air_date: '2023-05-05'
            },
            {
              id: baseId + 2,
              season_number: 2,
              name: 'Season 2'
            }
          ]
        }),
        '2026-04-01T12:00:00.000Z'
      )
    );
    if (!('entry' in seriesImport)) throw new Error('expected series import');
    const [specials, season1] = seriesImport.seasons;
    const seasonImport = await db.transaction((tx) =>
      importTmdbTvSeason(tx, season1.id, [
        {
          number: 1,
          title: 'Freedom Day',
          year: 2023,
          overview: '',
          poster: null,
          runtime: 60,
          airDate: '2023-05-05',
          references: [
            { provider: 'tmdb', mediaType: 'tv-episode', externalId: String(baseId + 10) }
          ]
        }
      ])
    );
    if ('status' in seasonImport) throw new Error('expected season import');
    const [episode1] = seasonImport.episodes;

    // Already-populated season returns persisted episodes without requiring live TMDB.
    const seasonRes = await fetch(`${origin}/api/catalog/tv/${seriesImport.entry.id}/seasons/1`, {
      method: 'POST',
      headers: {
        cookie: account.cookie,
        origin,
        'X-MML-User': account.id,
        'Content-Type': 'application/json'
      }
    });
    const seasonData = await json<{ season: CatalogEntry; episodes: CatalogEntry[] }>(seasonRes);
    expect(seasonData.season.id).toBe(season1.id);
    expect(seasonData.episodes).toEqual([episode1]);
    expect(seasonData.season.metadata).toMatchObject({ loadedEpisodeNumbers: [1] });

    await db.transaction((tx) => importTmdbTvSeason(tx, specials.id, []));
    const empty = await fetch(`${origin}/api/catalog/tv/${seriesImport.entry.id}/seasons/0`, {
      method: 'POST',
      headers: {
        cookie: account.cookie,
        origin,
        'X-MML-User': account.id,
        'Content-Type': 'application/json'
      }
    });
    expect(await json(empty)).toMatchObject({
      season: { id: specials.id, metadata: { loadedEpisodeNumbers: [] } },
      episodes: []
    });

    // Invalid params return 400; unknown season returns 404.
    const badSeason = await fetch(`${origin}/api/catalog/tv/${seriesImport.entry.id}/seasons/-1`, {
      method: 'POST',
      headers: {
        cookie: account.cookie,
        origin,
        'X-MML-User': account.id,
        'Content-Type': 'application/json'
      }
    });
    expect(badSeason.status).toBe(400);
    const missingSeason = await fetch(
      `${origin}/api/catalog/tv/${seriesImport.entry.id}/seasons/9`,
      {
        method: 'POST',
        headers: {
          cookie: account.cookie,
          origin,
          'X-MML-User': account.id,
          'Content-Type': 'application/json'
        }
      }
    );
    expect(missingSeason.status).toBe(404);

    // Track episode, mark watched, verify idempotent replay, runtime bound 400, and stale version 409.
    const tracked = await json<CatalogResult>(
      await mutate('catalog', account, { entry: episode1, track: true })
    );
    expect(tracked.library?.tracking.version).toBe(1);

    const watchKey = crypto.randomUUID();
    const watchedPayload: Tracking = {
      ...tracked.library!.tracking,
      status: 'completed',
      progress: { format: 'episode', minutes: 60 },
      history: [{ started: null, finished: '2026-04-02' }],
      updatedAt: '2026-04-02T10:00:00.000Z'
    };
    const v2 = await json<LibraryEntry>(
      await mutate('tracking', account, watchedPayload, watchKey)
    );
    expect(v2.tracking.version).toBe(2);

    // Replay same idempotency key returns version 2 idempotently.
    const replayed = await json<LibraryEntry>(
      await mutate('tracking', account, watchedPayload, watchKey)
    );
    expect(replayed.tracking.version).toBe(2);

    // Stale version 1 with a new key gets 409 with current server state.
    const stale = await mutate('tracking', account, watchedPayload, crypto.randomUUID());
    expect(stale.status).toBe(409);

    // Progress exceeding episode runtime (61 > 60) gets 400.
    const tooLong = await mutate('tracking', account, {
      ...v2.tracking,
      progress: { format: 'episode', minutes: 61 }
    });
    expect(tooLong.status).toBe(400);

    const refreshed = await db.transaction((tx) =>
      importTmdbTvSeason(tx, season1.id, [
        {
          number: 1,
          title: 'Freedom Day',
          year: 2023,
          poster: null,
          overview: '',
          runtime: 55,
          airDate: '2023-05-05',
          references: episode1.references
        }
      ])
    );
    if ('status' in refreshed) throw new Error('expected season refresh');
    expect(refreshed.episodes[0].metadata.runtime).toBe(60);
    const edit = await mutate('tracking', account, { ...v2.tracking, review: 'Still valid' });
    expect(edit.status).toBe(200);
  },
  20000
);

test.skipIf(!integration).each(['series', 'season', 'episode candidate'])(
  'Block of %s cancels an in-flight queued season import even after unblock',
  async (target) => {
    const admin = await registerUser();
    const baseId = 800_000_000 + Math.floor(Math.random() * 100_000_000);
    const detail = tvSeriesDetail.parse({
      id: baseId,
      name: 'Interrupted series',
      seasons: [{ id: baseId + 1, season_number: 1, episode_count: 1 }]
    });
    const provider = `blocked-season-${crypto.randomUUID()}`;
    const imported = await db.transaction(async (tx) => {
      const result = await importTmdbTvSeries(tx, detail, undefined);
      if ('entry' in result)
        await tx.update(fetchJobs).set({ provider }).where(eq(fetchJobs.parentId, result.entry.id));
      return result;
    });
    if ('status' in imported) throw new Error(imported.message);
    const season = imported.seasons[0];
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const reference = { provider: 'tmdb', mediaType: 'tv-episode', externalId: String(baseId + 2) };
    const changeBlock = (blocked: boolean) =>
      fetch(
        target === 'episode candidate'
          ? `${origin}/api/admin/candidate-blocks`
          : `${origin}/api/admin/catalog/${target === 'series' ? imported.entry.id : season.id}`,
        {
          method: target === 'episode candidate' ? (blocked ? 'POST' : 'DELETE') : 'PATCH',
          headers: {
            cookie: admin.cookie,
            origin,
            'X-MML-User': admin.id,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(
            target === 'episode candidate'
              ? blocked
                ? { ...reference, title: 'Interrupted episode', year: null }
                : reference
              : { blocked }
          )
        }
      );
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const pending = processNextFetchJob({
        database: db,
        provider,
        parentId: imported.entry.id,
        runJob: async () =>
          seasonOutcomeToFetchResult(
            await loadAndImportTmdbSeason(
              season.id,
              baseId,
              1,
              db,
              async () => {
                started.resolve();
                await finish.promise;
                return {
                  ok: true,
                  data: tvSeasonDetail.parse({
                    id: baseId + 1,
                    season_number: 1,
                    episodes: [{ id: baseId + 2, episode_number: 1, name: 'Interrupted episode' }]
                  })
                };
              },
              'background'
            )
          )
      });
      await started.promise;
      try {
        const status = target === 'episode candidate' ? 200 : 204;
        expect((await changeBlock(true)).status).toBe(status);
        expect((await changeBlock(false)).status).toBe(status);
      } finally {
        finish.resolve();
      }
      expect(await pending).toMatchObject({ kind: 'completed', requeued: false });
      expect(
        await db.select().from(fetchJobs).where(eq(fetchJobs.parentId, imported.entry.id))
      ).toEqual([]);
      expect(await findCatalogClaims(db, [await partId(season.id, 'episode', 1)], [])).toEqual([]);
      const [savedSeason] = await findCatalogClaims(db, [season.id], []);
      expect(savedSeason.metadata).not.toHaveProperty('loadedEpisodeNumbers');
    } finally {
      await fetch(`${origin}/api/admin/catalog/${imported.entry.id}`, {
        method: 'DELETE',
        headers: { cookie: admin.cookie, origin, 'X-MML-User': admin.id }
      });
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'eager season jobs include Specials, promote shared on-demand loads, and reject stale season imports',
  async () => {
    const baseId = 800_000 + Math.floor(Math.random() * 100_000);
    const detail = tvSeriesDetail.parse({
      id: baseId,
      name: 'Foundation',
      seasons: [
        { id: baseId + 1, season_number: 0, name: 'Specials', episode_count: 1 },
        { id: baseId + 2, season_number: 1, name: 'Season 1', episode_count: 1 }
      ]
    });
    const provider = `season-test-${crypto.randomUUID()}`;
    const seriesImport = await db.transaction(async (tx) => {
      const imported = await importTmdbTvSeries(tx, detail, '2026-04-01T12:00:00.000Z');
      if ('entry' in imported) {
        await tx
          .update(fetchJobs)
          .set({ provider })
          .where(eq(fetchJobs.parentId, imported.entry.id));
      }
      return imported;
    });
    if (!('entry' in seriesImport)) throw new Error('expected series import');
    const [specials, season] = seriesImport.seasons;
    const seriesId = seriesImport.entry.id;
    const queued = () => db.select().from(fetchJobs).where(eq(fetchJobs.parentId, seriesId));

    expect(
      (await queued()).map((row) => tmdbSeasonPayloadSchema.parse(row.payload).seasonNumber).sort()
    ).toEqual([0, 1]);

    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    let promoted = false;
    const specialDetail = tvSeasonDetail.parse({
      id: baseId + 1,
      season_number: 0,
      episodes: [{ id: baseId + 100, episode_number: 1, name: 'Special' }]
    });
    const background = loadAndImportTmdbSeason(
      specials.id,
      baseId,
      0,
      db,
      async (_id, number, _season, _lane, promote) => {
        expect(number).toBe(0);
        started.resolve();
        await finish.promise;
        promoted = promote?.aborted === true;
        return { ok: true, data: specialDetail };
      },
      'background'
    );
    await started.promise;
    const interactive = loadAndImportTmdbSeason(specials.id, baseId, 0, db, async () => {
      throw new Error('Interactive load must reuse the pending request.');
    });
    finish.resolve();
    const [loaded, joined] = await Promise.all([background, interactive]);
    expect(loaded).toMatchObject({ ok: true, season: { metadata: { loadedEpisodeNumbers: [1] } } });
    expect(joined).toEqual(loaded);
    expect(promoted).toBe(true);
    expect((await queued()).map((row) => row.subjectId)).toEqual([season.id]);

    const episode1 = { id: baseId + 101, episode_number: 1, name: "The Emperor's Peace" };
    const staleDetail = tvSeasonDetail.parse({
      id: baseId + 2,
      season_number: 1,
      episodes: [episode1]
    });
    const staleStep = await processNextFetchJob({
      database: db,
      provider,
      parentId: seriesId,
      runJob: async () => {
        const outcome = await loadAndImportTmdbSeason(season.id, baseId, 1, db, async () => {
          const refreshed = await db.transaction(async (tx) => {
            const imported = await importTmdbTvSeries(
              tx,
              { ...detail, seasons: [{ ...detail.seasons[1], episodeCount: 2 }] },
              '2026-04-02T12:00:00.000Z'
            );
            await tx.update(fetchJobs).set({ provider }).where(eq(fetchJobs.parentId, seriesId));
            return imported;
          });
          expect(refreshed).toMatchObject({ seasons: [{ metadata: { episodeCount: 2 } }] });
          return { ok: true, data: staleDetail };
        });
        expect(outcome).toMatchObject({ ok: false, kind: 'stale' });
        return seasonOutcomeToFetchResult(outcome);
      }
    });
    expect(staleStep).toMatchObject({ kind: 'completed', requeued: true });
    const [refreshedSeason] = await findCatalogClaims(db, [season.id], []);
    expect(refreshedSeason.metadata).toMatchObject({ episodeCount: 2 });
    expect(refreshedSeason.metadata).not.toHaveProperty('loadedEpisodeNumbers');
    expect(await findCatalogClaims(db, [await partId(season.id, 'episode', 1)], [])).toEqual([]);

    const latestDetail = tvSeasonDetail.parse({
      id: baseId + 2,
      season_number: 1,
      episodes: [episode1, { id: baseId + 102, episode_number: 2, name: 'Preparing to Live' }]
    });
    const finalStep = await processNextFetchJob({
      database: db,
      provider,
      parentId: seriesId,
      runJob: async () =>
        seasonOutcomeToFetchResult(
          await loadAndImportTmdbSeason(season.id, baseId, 1, db, async () => ({
            ok: true,
            data: latestDetail
          }))
        )
    });
    expect(finalStep).toMatchObject({ kind: 'completed', requeued: false, detail: '2 episodes' });
    expect(await queued()).toEqual([]);
  },
  20000
);

test.skipIf(!integration).each(['movie', 'series', 'metadata'])(
  'Block and unblock cancels an in-flight %s refresh',
  async (kind) => {
    const admin = await registerUser();
    const base = 500_000_000 + Math.floor(Math.random() * 100_000_000);
    const reference = {
      provider: 'tmdb',
      mediaType: kind === 'series' ? 'tv' : 'movie',
      externalId: String(base)
    };
    let root: CatalogEntry;
    let seasonId: string | undefined;
    if (kind === 'series') {
      const imported = await db.transaction((tx) =>
        importTmdbTvSeries(
          tx,
          tvSeriesDetail.parse({
            id: base,
            name: 'Before refresh',
            seasons: [{ id: base + 1, season_number: 1, episode_count: 1 }]
          }),
          undefined,
          false
        )
      );
      if ('status' in imported) throw new Error(imported.message);
      root = imported.entry;
      seasonId = imported.seasons[0].id;
    } else {
      root = (await save(admin, entry('Before refresh', 2020, [reference]))).entry;
    }
    const [job] = await db
      .insert(fetchJobs)
      .values({
        dedupeKey: `blocked-refresh:${crypto.randomUUID()}`,
        provider: `test-${crypto.randomUUID()}`,
        endpoint: 'test',
        kind: `tmdb.${kind}_refresh`,
        subjectId: root.id,
        parentId: root.id,
        payload: {},
        status: 'running',
        leaseToken: crypto.randomUUID(),
        leasedUntil: new Date(Date.now() + 60_000)
      })
      .returning();
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const fetcher = (async (path: string, schema: { parse: (value: unknown) => unknown }) => {
      if (!path.includes('/season/')) {
        started.resolve();
        await finish.promise;
      }
      const value =
        kind === 'metadata'
          ? {
              id: base,
              genres: [{ id: base + 3, name: 'New genre' }],
              production_companies: [],
              credits: { cast: [], crew: [] }
            }
          : kind === 'movie'
            ? { id: base, title: 'After refresh', release_date: '2020-01-01' }
            : path.includes('/season/')
              ? {
                  id: base + 1,
                  season_number: 1,
                  episodes: [{ id: base + 2, episode_number: 1, name: 'New episode' }]
                }
              : {
                  id: base,
                  name: 'After refresh',
                  seasons: [{ id: base + 1, season_number: 1, episode_count: 1 }]
                };
      return { ok: true, data: schema.parse(value) };
    }) as unknown as typeof tmdbSafe;
    const changeBlock = (blocked: boolean) =>
      fetch(`${origin}/api/admin/catalog/${seasonId ?? root.id}`, {
        method: 'PATCH',
        headers: {
          cookie: admin.cookie,
          origin,
          'X-MML-User': admin.id,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ blocked })
      });
    try {
      await db.update(user).set({ admin: true }).where(eq(user.id, admin.id));
      const pending =
        kind === 'series'
          ? refreshTmdbSeries(
              { seriesId: root.id, tmdbSeriesId: base },
              { database: db, job },
              fetcher
            )
          : kind === 'movie'
            ? refreshTmdbMovie(
                { movieId: root.id, tmdbMovieId: base },
                { database: db, job },
                fetcher
              )
            : refreshTmdbMetadata(
                { entryId: root.id, format: 'movie', tmdbId: base, label: root.title },
                { database: db, job },
                fetcher
              );
      await started.promise;
      try {
        expect((await changeBlock(true)).status).toBe(204);
        expect((await changeBlock(false)).status).toBe(204);
      } finally {
        finish.resolve();
      }
      expect(await pending).toEqual({ kind: 'ok' });
      expect((await findCatalogClaims(db, [root.id], []))[0].title).toBe('Before refresh');
      if (seasonId)
        expect(await findCatalogClaims(db, [await partId(seasonId, 'episode', 1)], [])).toEqual([]);
      expect(
        await db
          .select()
          .from(metadataRelationships)
          .where(eq(metadataRelationships.entryId, root.id))
      ).toEqual([]);
      expect(await db.select().from(fetchJobs).where(eq(fetchJobs.parentId, root.id))).toHaveLength(
        1
      );
    } finally {
      await fetch(`${origin}/api/admin/catalog/${root.id}`, {
        method: 'DELETE',
        headers: { cookie: admin.cookie, origin, 'X-MML-User': admin.id }
      });
      await removeTestAdministrator(admin.id);
    }
  },
  20000
);

test.skipIf(!integration)(
  'TV refresh preserves partial inventory, retries incomplete regular seasons, and fences conflicts',
  async () => {
    const account = await registerUser();
    const base = 1_000_000 + Math.floor(Math.random() * 100_000);
    const initial = tvSeriesDetail.parse({
      id: base,
      name: 'Before',
      status: 'Returning Series',
      seasons: [{ id: base + 1, season_number: 1, episode_count: 1 }]
    });
    const imported = await db.transaction((tx) =>
      importTmdbTvSeries(tx, initial, '2020-01-01T00:00:00.000Z', false)
    );
    if ('status' in imported) throw new Error(imported.message);
    const saved = await save(account, imported.entry, true);
    const originalEpisode = tvSeasonDetail.parse({
      id: base + 1,
      season_number: 1,
      episodes: [{ id: base + 6, episode_number: 3, name: 'Retained' }]
    });
    await db.transaction((tx) =>
      importTmdbTvSeason(tx, imported.seasons[0].id, originalEpisode.episodes)
    );
    const [job] = await db
      .insert(fetchJobs)
      .values({
        dedupeKey: `refresh-test:${crypto.randomUUID()}`,
        provider: `test-${crypto.randomUUID()}`,
        endpoint: 'tv-detail',
        kind: 'tmdb.tv_refresh',
        subjectId: imported.entry.id,
        parentId: imported.entry.id,
        payload: {},
        status: 'running',
        leaseToken: crypto.randomUUID(),
        leasedUntil: new Date(Date.now() + 60_000)
      })
      .returning();
    const responses: Record<string, unknown> = {
      [`tv/${base}`]: {
        id: base,
        name: 'After',
        status: 'Returning Series',
        seasons: [
          { id: base + 2, season_number: 0, episode_count: 1, air_date: '2024-01-01' },
          { id: base + 1, season_number: 1, episode_count: 2, air_date: '2024-01-01' }
        ]
      },
      [`tv/${base}/season/0`]: {
        id: base + 2,
        season_number: 0,
        episodes: [{ id: base + 3, episode_number: 1, name: 'Special' }]
      },
      [`tv/${base}/season/1`]: {
        id: base + 1,
        season_number: 1,
        episodes: [
          { id: base + 4, episode_number: 1, name: 'Updated', runtime: 45 },
          { id: base + 5, episode_number: 2, name: 'New', air_date: '2025-01-01' }
        ]
      }
    };
    let fail = true;
    let activeSeasons = 0;
    let peakSeasons = 0;
    const failureBatch: string[] = [];
    const fetcher = (async (path: string, schema: { parse: (value: unknown) => unknown }) => {
      if (fail && path.includes('/season/')) {
        failureBatch.push(path);
        peakSeasons = Math.max(peakSeasons, ++activeSeasons);
        await Promise.resolve();
        activeSeasons--;
        if (path.endsWith('/season/1'))
          return { ok: false, kind: 'upstream', message: 'TMDB unavailable' };
      }
      return { ok: true, data: schema.parse(responses[path]) };
    }) as unknown as typeof tmdbSafe;
    const payload = { seriesId: imported.entry.id, tmdbSeriesId: base };
    const unconfigured = (async () => ({
      ok: false,
      kind: 'unconfigured',
      message: 'TMDB is not configured'
    })) as unknown as typeof tmdbSafe;
    expect(await refreshTmdbSeries(payload, { database: db, job }, unconfigured)).toEqual({
      kind: 'unconfigured',
      message: 'TMDB is not configured'
    });
    const seriesPath = `tv/${base}`;
    const twoSeasons = responses[seriesPath] as { seasons: unknown[] };
    responses[seriesPath] = {
      ...twoSeasons,
      seasons: [
        ...twoSeasons.seasons,
        ...[2, 3, 4].map((number) => ({
          id: base + 10 + number,
          season_number: number,
          episode_count: 0
        }))
      ]
    };
    for (const number of [2, 3, 4]) {
      responses[`${seriesPath}/season/${number}`] = {
        id: base + 10 + number,
        season_number: number,
        episodes: []
      };
    }
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'retryable'
    });
    expect(peakSeasons).toBe(4);
    expect(failureBatch).toEqual([0, 1, 2, 3].map((number) => `${seriesPath}/season/${number}`));
    responses[seriesPath] = twoSeasons;
    const [unchanged] = await findCatalogClaims(db, [imported.entry.id], []);
    expect(unchanged).toMatchObject({
      title: 'Before',
      metadata: { refreshedAt: '2020-01-01T00:00:00.000Z' }
    });
    expect(await findCatalogClaims(db, [await partId(imported.entry.id, 'season', 0)], [])).toEqual(
      []
    );
    expect(
      await findCatalogClaims(db, [await partId(imported.seasons[0].id, 'episode', 1)], [])
    ).toEqual([]);
    expect(
      await findCatalogClaims(db, [await partId(imported.seasons[0].id, 'episode', 2)], [])
    ).toEqual([]);
    expect(
      (await json<LibraryEntry[]>(await get('tracking', account))).find(
        (item) => item.entry.id === imported.entry.id
      )?.tracking
    ).toEqual(saved.library?.tracking);

    fail = false;
    const completeSeason = responses[`tv/${base}/season/1`];
    responses[`tv/${base}/season/1`] = {
      id: base + 1,
      season_number: 1,
      episodes: [{ id: base + 4, episode_number: 1, name: 'Updated' }]
    };
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'retryable',
      message: 'TMDB season inventory is incomplete.'
    });
    const specialId = await partId(imported.entry.id, 'season', 0);
    const seasonId = imported.seasons[0].id;
    const partialIds = [
      imported.entry.id,
      specialId,
      seasonId,
      await partId(specialId, 'episode', 1),
      await partId(seasonId, 'episode', 1),
      await partId(seasonId, 'episode', 3)
    ];
    const partial = await findCatalogClaims(db, partialIds, []);
    const partialSeries = partial.find((item) => item.id === imported.entry.id);
    const partialSeason = partial.find((item) => item.id === seasonId);
    expect(partialSeries).toMatchObject({
      title: 'After',
      metadata: { refreshedAt: '2020-01-01T00:00:00.000Z', seriesStatus: 'ongoing' }
    });
    expect(partialSeason).toMatchObject({ metadata: { episodeCount: 2 } });
    if (partialSeries?.format !== 'series' || partialSeason?.format !== 'season')
      throw new Error('expected partial series and season');
    expect(partialSeason.metadata.loadedEpisodeNumbers).toBeUndefined();
    expect(partial.find((item) => item.title === 'Updated')).toBeDefined();
    expect(partial.find((item) => item.title === 'Retained')).toBeDefined();
    const watched = partial
      .filter((item) => item.format === 'episode' && item.metadata.parentId === seasonId)
      .map((item) => {
        const library = trackEntry(item, 1);
        library.tracking.status = 'completed';
        return library;
      });
    expect(seriesRollup(partialSeries, partial, watched, '2026-01-01')).toMatchObject({
      complete: false,
      status: 'in-progress',
      allWatched: false
    });
    expect(
      (await json<LibraryEntry[]>(await get('tracking', account))).find(
        (item) => item.entry.id === imported.entry.id
      )?.tracking
    ).toEqual(saved.library?.tracking);
    responses[`tv/${base}/season/1`] = completeSeason;

    await db
      .update(fetchJobs)
      .set({ leaseToken: crypto.randomUUID() })
      .where(eq(fetchJobs.id, job.id));
    fail = false;
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'retryable',
      message: 'Refresh lease expired.'
    });
    await db.update(fetchJobs).set({ leaseToken: job.leaseToken }).where(eq(fetchJobs.id, job.id));
    const validSeason = responses[`tv/${base}/season/1`];
    responses[`tv/${base}/season/1`] = {
      id: base + 1,
      season_number: 1,
      episodes: [
        { id: base + 3, episode_number: 1, name: 'Conflicting identity' },
        { id: base + 5, episode_number: 2, name: 'New' }
      ]
    };
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'permanent'
    });
    expect(await findCatalogClaims(db, partialIds, [])).toEqual(partial);
    responses[`tv/${base}/season/1`] = validSeason;

    const completeSeries = { ...(responses[`tv/${base}`] as object), status: 'Ended' };
    responses[`tv/${base}`] = {
      id: base,
      name: 'After',
      status: 'Ended',
      seasons: [
        { id: base + 2, season_number: 0, episode_count: 2, air_date: '2024-01-01' },
        { id: base + 1, season_number: 1, episode_count: 2, air_date: '2024-01-01' }
      ]
    };
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'ok'
    });
    const [incompleteSpecial] = await findCatalogClaims(db, [specialId], []);
    expect(incompleteSpecial).toMatchObject({ metadata: { episodeCount: 2 } });
    if (incompleteSpecial.format !== 'season') throw new Error('expected Specials season');
    expect(incompleteSpecial.metadata.loadedEpisodeNumbers).toBeUndefined();
    const [addedEpisode] = await findCatalogClaims(db, [await partId(seasonId, 'episode', 2)], []);
    expect(addedEpisode).toMatchObject({ title: 'New' });
    expect(
      (await json<LibraryEntry[]>(await get('tracking', account))).find(
        (item) => item.entry.id === imported.entry.id
      )?.tracking
    ).toEqual(saved.library?.tracking);
    responses[`tv/${base}`] = completeSeries;
    expect(await refreshTmdbSeries(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'ok'
    });
    const [updated, special, specialEpisode, firstEpisode, episode] = await Promise.all([
      findCatalogClaims(db, [imported.entry.id], []),
      findCatalogClaims(db, [specialId], []),
      findCatalogClaims(db, [await partId(specialId, 'episode', 1)], []),
      findCatalogClaims(db, [await partId(seasonId, 'episode', 1)], []),
      findCatalogClaims(db, [await partId(seasonId, 'episode', 2)], [])
    ]);
    expect(updated[0]).toMatchObject({ title: 'After', metadata: { seriesStatus: 'ended' } });
    const [completedSeason] = await findCatalogClaims(db, [seasonId], []);
    expect(completedSeason).toMatchObject({ metadata: { loadedEpisodeNumbers: [1, 2] } });
    expect((updated[0] as typeof imported.entry).metadata.refreshedAt).not.toBe(
      '2020-01-01T00:00:00.000Z'
    );
    expect(special[0]).toMatchObject({ metadata: { number: 0, loadedEpisodeNumbers: [1] } });
    expect(specialEpisode[0]).toMatchObject({
      title: 'Special',
      metadata: { parentId: specialId, number: 1 }
    });
    expect(firstEpisode[0]).toMatchObject({
      title: 'Updated',
      metadata: { parentId: seasonId, number: 1 }
    });
    expect(episode[0]).toMatchObject({ title: 'New', metadata: { airDate: '2025-01-01' } });
    const [retained] = await findCatalogClaims(db, [await partId(seasonId, 'episode', 3)], []);
    expect(retained).toMatchObject({ title: 'Retained' });
    const library = await json<LibraryEntry[]>(await get('tracking', account));
    expect(library.find((item) => item.entry.id === imported.entry.id)?.tracking).toEqual(
      saved.library?.tracking
    );

    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const delayedFetcher = (async (
      path: string,
      schema: { parse: (value: unknown) => unknown }
    ) => {
      if (path === `tv/${base}`) {
        started.resolve();
        await finish.promise;
      }
      return { ok: true, data: schema.parse(responses[path]) };
    }) as unknown as typeof tmdbSafe;
    const staleRefresh = refreshTmdbSeries(payload, { database: db, job }, delayedFetcher);
    await started.promise;
    const newer = tvSeriesDetail.parse({
      ...(responses[`tv/${base}`] as Record<string, unknown>),
      name: 'Newer import'
    });
    const concurrentImport = await db.transaction((tx) =>
      importTmdbTvSeries(tx, newer, '2026-05-01T00:00:00.000Z', false)
    );
    expect('entry' in concurrentImport).toBe(true);
    finish.resolve();
    expect(await staleRefresh).toMatchObject({
      kind: 'retryable',
      message: 'Series changed while loading.'
    });
    expect((await findCatalogClaims(db, [imported.entry.id], []))[0]).toMatchObject({
      title: 'Newer import',
      metadata: { refreshedAt: '2026-05-01T00:00:00.000Z' }
    });

    const seasonStarted = Promise.withResolvers<void>();
    const seasonFinish = Promise.withResolvers<void>();
    const delayedSeasonFetcher = (async (
      path: string,
      schema: { parse: (value: unknown) => unknown }
    ) => {
      if (path === `tv/${base}`) {
        seasonStarted.resolve();
        await seasonFinish.promise;
      }
      return { ok: true, data: schema.parse(responses[path]) };
    }) as unknown as typeof tmdbSafe;
    const staleSeasonRefresh = refreshTmdbSeries(
      payload,
      { database: db, job },
      delayedSeasonFetcher
    );
    await seasonStarted.promise;
    const newerSeason = tvSeasonDetail.parse({
      id: base + 1,
      season_number: 1,
      episodes: [
        { id: base + 4, episode_number: 1, name: 'Newer episode' },
        { id: base + 5, episode_number: 2, name: 'New' }
      ]
    });
    const seasonImport = await db.transaction((tx) =>
      importTmdbTvSeason(tx, seasonId, newerSeason.episodes)
    );
    expect('episodes' in seasonImport).toBe(true);
    seasonFinish.resolve();
    expect(await staleSeasonRefresh).toMatchObject({
      kind: 'retryable',
      message: 'Season changed while loading.'
    });
    expect(
      (await findCatalogClaims(db, [await partId(seasonId, 'episode', 1)], []))[0]
    ).toMatchObject({
      title: 'Newer episode'
    });
    expect((await findCatalogClaims(db, [imported.entry.id], []))[0]).toMatchObject({
      title: 'Newer import'
    });
    expect(
      (await json<LibraryEntry[]>(await get('tracking', account))).find(
        (item) => item.entry.id === imported.entry.id
      )?.tracking
    ).toEqual(saved.library?.tracking);
    await db.delete(fetchJobs).where(eq(fetchJobs.id, job.id));
    await db.delete(user).where(eq(user.id, account.id));
  },
  20000
);

test.skipIf(!integration)(
  'movie refresh preserves catalog and tracking data and rejects failures and stale leases',
  async () => {
    const account = await registerUser();
    const tmdbId = 1_500_000 + Math.floor(Math.random() * 100_000);
    const initial = entry(
      'Before',
      2020,
      [
        { provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) },
        { provider: 'imdb', mediaType: 'movie', externalId: `tt${tmdbId}` }
      ],
      90
    );
    if (initial.format !== 'movie') throw new Error('Expected movie');
    initial.metadata.refreshedAt = '2020-01-01T00:00:00.000Z';
    initial.classifications = ['Drama'];
    initial.editions = [{ id: crypto.randomUUID(), title: 'Director cut', runtime: 100 }];
    const saved = await save(account, initial, true);
    const movieId = saved.entry.id;
    const [job] = await db
      .insert(fetchJobs)
      .values({
        dedupeKey: `refresh-test:${crypto.randomUUID()}`,
        provider: `test-${crypto.randomUUID()}`,
        endpoint: 'movie-detail',
        kind: 'tmdb.movie_refresh',
        subjectId: movieId,
        parentId: movieId,
        payload: {},
        status: 'running',
        leaseToken: crypto.randomUUID(),
        leasedUntil: new Date(Date.now() + 60_000)
      })
      .returning();
    const payload = { movieId, tmdbMovieId: tmdbId };
    const unconfigured = (async () => ({
      ok: false,
      kind: 'unconfigured',
      message: 'TMDB is not configured'
    })) as unknown as typeof tmdbSafe;
    expect(await refreshTmdbMovie(payload, { database: db, job }, unconfigured)).toEqual({
      kind: 'unconfigured',
      message: 'TMDB is not configured'
    });
    const failure = (async () => ({
      ok: false,
      kind: 'rate_limited',
      message: 'Slow down',
      retryAfterMs: 5000
    })) as unknown as typeof tmdbSafe;
    expect(await refreshTmdbMovie(payload, { database: db, job }, failure)).toMatchObject({
      kind: 'rate_limited',
      retryAfterMs: 5000
    });
    const fetcher = (async (_path: string, schema: { parse: (value: unknown) => unknown }) => ({
      ok: true,
      data: schema.parse({
        id: tmdbId,
        title: 'After',
        release_date: '2025-02-01',
        overview: 'Updated',
        runtime: 120
      })
    })) as unknown as typeof tmdbSafe;
    await db
      .update(fetchJobs)
      .set({ leaseToken: crypto.randomUUID() })
      .where(eq(fetchJobs.id, job.id));
    expect(await refreshTmdbMovie(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'retryable',
      message: 'Refresh lease expired.'
    });
    const [unchanged] = await findCatalogClaims(db, [movieId], []);
    expect(unchanged).toMatchObject({
      title: 'Before',
      metadata: { runtime: 90, refreshedAt: '2020-01-01T00:00:00.000Z' }
    });
    await db
      .update(fetchJobs)
      .set({ leaseToken: job.leaseToken, leasedUntil: new Date(0) })
      .where(eq(fetchJobs.id, job.id));
    expect(await refreshTmdbMovie(payload, { database: db, job }, fetcher)).toMatchObject({
      kind: 'retryable',
      message: 'Refresh lease expired.'
    });
    await db
      .update(fetchJobs)
      .set({ leasedUntil: new Date(Date.now() + 60_000) })
      .where(eq(fetchJobs.id, job.id));
    const conflictingFetcher = (async (
      _path: string,
      schema: { parse: (value: unknown) => unknown }
    ) => ({
      ok: true,
      data: schema.parse({ id: tmdbId + 1, title: 'Wrong movie' })
    })) as unknown as typeof tmdbSafe;
    expect(
      await refreshTmdbMovie(
        { movieId, tmdbMovieId: tmdbId + 1 },
        { database: db, job },
        conflictingFetcher
      )
    ).toEqual({ kind: 'permanent', message: 'TMDB movie identity conflict.' });
    const [afterConflict] = await findCatalogClaims(db, [movieId], []);
    expect(afterConflict).toMatchObject({
      title: 'Before',
      metadata: { refreshedAt: '2020-01-01T00:00:00.000Z' }
    });
    expect(await refreshTmdbMovie(payload, { database: db, job }, fetcher)).toEqual({ kind: 'ok' });
    const [updated] = await findCatalogClaims(db, [movieId], []);
    expect(updated).toMatchObject({
      title: 'After',
      year: 2025,
      overview: 'Updated',
      classifications: ['Drama'],
      metadata: { runtime: 120 },
      editions: initial.editions
    });
    expect(updated.references).toEqual(saved.entry.references);
    expect(updated.format === 'movie' && updated.metadata.refreshedAt).not.toBe(
      '2020-01-01T00:00:00.000Z'
    );
    const library = await json<LibraryEntry[]>(await get('tracking', account));
    expect(library.find((item) => item.entry.id === movieId)?.tracking).toEqual(
      saved.library?.tracking
    );
    await db.delete(fetchJobs).where(eq(fetchJobs.id, job.id));
    await db.delete(user).where(eq(user.id, account.id));
  },
  20000
);

test.skipIf(!integration)(
  'manual movie refresh joins the running job and exposes its status',
  async () => {
    const account = await registerUser();
    const tmdbId = 1_600_000 + Math.floor(Math.random() * 100_000);
    const saved = await save(
      account,
      entry('Join movie', 2025, [
        { provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) }
      ])
    );
    const movieId = saved.entry.id;
    const token = crypto.randomUUID();
    const [job] = await db
      .insert(fetchJobs)
      .values({
        dedupeKey: `tmdb:movie-refresh:${movieId}`,
        provider: 'tmdb',
        endpoint: 'movie-detail',
        kind: 'tmdb.movie_refresh',
        subjectId: movieId,
        parentId: movieId,
        payload: { movieId, tmdbMovieId: tmdbId },
        status: 'running',
        leaseToken: token,
        leasedUntil: new Date(Date.now() + 60_000)
      })
      .returning();
    const headers = { cookie: account.cookie, origin, 'X-MML-User': account.id };
    const path = `${origin}/api/catalog/movie/${movieId}/refresh`;
    expect((await fetch(`${path}?jobId=invalid`, { headers })).status).toBe(400);
    expect(
      (await fetch(`${origin}/api/catalog/movie/not-a-uuid/refresh`, { method: 'POST', headers }))
        .status
    ).toBe(404);
    const responses = await Promise.all(
      Array.from({ length: 2 }, () => fetch(path, { method: 'POST', headers }))
    );
    for (const response of responses)
      expect(await json(response)).toEqual({ jobId: job.id, status: 'running' });
    const [current] = await db.select().from(fetchJobs).where(eq(fetchJobs.id, job.id));
    expect(current.generation).toBe(job.generation);
    expect(current.leaseToken).toBe(token);
    expect(await json(await fetch(`${path}?jobId=${job.id}`, { headers }))).toEqual({
      jobId: job.id,
      status: 'running'
    });
    await db.delete(fetchJobs).where(eq(fetchJobs.id, job.id));
    expect(await json(await fetch(`${path}?jobId=${job.id}`, { headers }))).toEqual({
      jobId: job.id,
      status: 'completed'
    });
    await db.delete(user).where(eq(user.id, account.id));
  },
  20000
);

test.skipIf(!integration)(
  'manual TV refresh joins a running job without superseding it',
  async () => {
    const account = await registerUser();
    const base = 1_200_000 + Math.floor(Math.random() * 100_000);
    const imported = await db.transaction((tx) =>
      importTmdbTvSeries(
        tx,
        tvSeriesDetail.parse({ id: base, name: 'Join test', seasons: [] }),
        '2020-01-01T00:00:00.000Z',
        false
      )
    );
    if ('status' in imported) throw new Error(imported.message);
    const seriesId = imported.entry.id;
    const token = crypto.randomUUID();
    const [job] = await db
      .insert(fetchJobs)
      .values({
        dedupeKey: `tmdb:tv-refresh:${seriesId}`,
        provider: 'tmdb',
        endpoint: 'tv-detail',
        kind: 'tmdb.tv_refresh',
        subjectId: seriesId,
        parentId: seriesId,
        payload: { seriesId, tmdbSeriesId: base },
        status: 'running',
        leaseToken: token,
        leasedUntil: new Date(Date.now() + 60_000)
      })
      .returning();
    const headers = { cookie: account.cookie, origin, 'X-MML-User': account.id };
    const path = `${origin}/api/catalog/tv/${seriesId}/refresh`;
    const responses = await Promise.all(
      Array.from({ length: 2 }, () => fetch(path, { method: 'POST', headers }))
    );
    for (const response of responses)
      expect(await json(response)).toEqual({ jobId: job.id, status: 'running' });
    const [current] = await db.select().from(fetchJobs).where(eq(fetchJobs.id, job.id));
    expect(current.generation).toBe(job.generation);
    expect(current.leaseToken).toBe(token);
    expect(await json(await fetch(`${path}?jobId=${job.id}`, { headers }))).toEqual({
      jobId: job.id,
      status: 'running'
    });
    await db.delete(fetchJobs).where(eq(fetchJobs.id, job.id));
    await db.delete(user).where(eq(user.id, account.id));
  },
  20000
);

test.skipIf(!integration)(
  'queue wakes at the earliest claimable job after cooldowns and leases',
  async () => {
    const provider = `test-${crypto.randomUUID()}`;
    let nowMs = Date.now();
    const due = new Date(nowMs + 75_000);
    const retryDue = new Date(nowMs + 45_000);
    const options = { database: db, provider, now: () => nowMs };
    try {
      const job = { provider, endpoint: 'fixture', kind: 'fixture', payload: {} };
      await enqueueFetchJob(db, {
        ...job,
        dedupeKey: `${provider}:first`,
        nextAttemptAt: new Date(nowMs)
      });
      await enqueueFetchJob(db, {
        ...job,
        dedupeKey: `${provider}:second`,
        nextAttemptAt: due
      });

      expect(
        await processNextFetchJob({
          ...options,
          runJob: async () => ({
            kind: 'rate_limited',
            retryAfterMs: 45_000,
            message: 'Test cooldown'
          })
        })
      ).toMatchObject({ kind: 'retry', nextAttemptAt: retryDue });
      expect(await processNextFetchJob(options)).toEqual({ kind: 'empty', nextWakeAt: retryDue });

      nowMs += 46_000;
      const claimed = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const running = processNextFetchJob({
        ...options,
        runJob: async () => {
          claimed.resolve();
          await finish.promise;
          return { kind: 'ok' };
        }
      });
      try {
        await claimed.promise;
        expect(await processNextFetchJob(options)).toEqual({ kind: 'empty', nextWakeAt: due });
      } finally {
        finish.resolve();
        await running;
      }
    } finally {
      await db.delete(fetchJobs).where(eq(fetchJobs.provider, provider));
      await db.delete(fetchProviders).where(eq(fetchProviders.provider, provider));
      upstreamLimiter.clearCooldown(provider);
    }
  },
  20000
);

test.skipIf(!integration)(
  'queue admin cannot cancel a job claimed after its snapshot',
  async () => {
    const account = await registerUser();
    await db.update(user).set({ admin: true }).where(eq(user.id, account.id));
    const provider = `test-${crypto.randomUUID()}`;
    try {
      await enqueueFetchJob(db, {
        dedupeKey: provider,
        provider,
        endpoint: 'fixture',
        kind: 'fixture',
        payload: {}
      });
      const headers = { cookie: account.cookie, origin, 'X-MML-User': account.id };
      const [job] = (
        await json<{ jobs: { id: string }[] }>(
          await fetch(`${origin}/api/admin/queue?provider=${provider}&status=queued`, { headers })
        )
      ).jobs;
      const claimed = Promise.withResolvers<string>();
      const finish = Promise.withResolvers<void>();
      const running = processNextFetchJob({
        provider,
        runJob: async (job) => {
          claimed.resolve(job.id);
          await finish.promise;
          return { kind: 'ok' };
        }
      });
      try {
        expect(await claimed.promise).toBe(job.id);
        const cancel = await fetch(`${origin}/api/admin/queue`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'cancel_job', id: job.id })
        });
        expect(cancel.status).toBe(409);
        const [leased] = await db.select().from(fetchJobs).where(eq(fetchJobs.id, job.id));
        expect(leased.status).toBe('running');
      } finally {
        finish.resolve();
        await running;
      }
    } finally {
      await db.delete(fetchJobs).where(eq(fetchJobs.provider, provider));
      await db.delete(user).where(eq(user.id, account.id));
    }
  },
  20000
);

test.skipIf(!integration)(
  'media explorers initialize equally, isolate accounts, enforce versions, and replay working changes safely',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    try {
      const [initA, initB] = await Promise.all([getExplorers(alice), getExplorers(alice)]);
      const [firstList, secondList] = await Promise.all([
        json<ExplorerInstance[]>(initA),
        json<ExplorerInstance[]>(initB)
      ]);
      expect(firstList).toHaveLength(1);
      expect(secondList).toEqual(firstList);
      const initial = firstList[0];
      expect(initial.name).toBe('Library');
      expect(initial.version).toBe(1);
      const [initialFilterPresets, initialDisplayPresets] = await Promise.all([
        json<FilterPresetState>(await getPresets(alice, 'filter')),
        json<DisplayPresetState>(await getPresets(alice, 'display'))
      ]);
      expect(initial.working).toEqual({
        ...defaultExplorerConfig(),
        appliedPresetId: initialFilterPresets.defaultId!,
        appliedDisplayPresetId: initialDisplayPresets.defaultId!
      });

      const bobList = await json<ExplorerInstance[]>(await getExplorers(bob));
      expect(bobList).toHaveLength(1);
      expect(bobList[0].id).not.toBe(initial.id);

      const { library: aliceMovie } = await save(alice, entry('Explorer test film', 2026), true);
      expect(aliceMovie).not.toBeNull();

      // Lost response on a working update -> idempotent replay returns confirmed state.
      const savedConfig: ExplorerWorking = {
        ...defaultExplorerConfig(),
        query: {
          ...defaultExplorerQueryConfig(),
          search: 'arrival',
          filter: {
            kind: 'group',
            op: 'all',
            children: [
              { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'movie' },
              { kind: 'predicate', fieldId: 'status', operator: 'eq', value: 'in-progress' },
              { kind: 'predicate', fieldId: 'priority', operator: 'eq', value: 'high' },
              { kind: 'predicate', fieldId: 'tag', operator: 'contains', value: 'sci-fi' }
            ]
          },
          sorts: [{ fieldId: 'rating', direction: 'desc', missing: 'last' }]
        },
        display: defaultExplorerDisplayConfig('table')
      };
      const saveKey = crypto.randomUUID();
      const savePayload = {
        kind: 'working' as const,
        id: initial.id,
        version: initial.version,
        working: savedConfig
      };
      const lost = await putExplorer(alice, savePayload, saveKey);
      expect(lost.status).toBe(200);
      await lost.body?.cancel();

      const replayedSave = await json<ExplorerInstance>(
        await putExplorer(alice, savePayload, saveKey)
      );
      expect(replayedSave.version).toBe(2);
      expect(replayedSave.working).toEqual(savedConfig);

      // A newer working edit survives replay of the earlier update.
      const editedWorking: ExplorerWorking = {
        ...savedConfig,
        query: {
          ...savedConfig.query,
          search: 'dune',
          sorts: [{ fieldId: 'title', direction: 'asc', missing: 'last' }]
        },
        display: defaultExplorerDisplayConfig('cards')
      };
      const afterWorking = await json<ExplorerInstance>(
        await putExplorer(alice, {
          kind: 'working',
          id: initial.id,
          version: replayedSave.version,
          working: editedWorking
        })
      );
      expect(afterWorking.version).toBe(3);
      expect(afterWorking.working).toEqual(editedWorking);

      // Replaying the old receipt must not overwrite the newer working edit.
      expect(await json<ExplorerInstance>(await putExplorer(alice, savePayload, saveKey))).toEqual(
        afterWorking
      );

      // Reusing old Idempotency-Key with a different payload -> 409.
      expect(
        (
          await putExplorer(
            alice,
            {
              ...savePayload,
              working: {
                ...savedConfig,
                query: { ...savedConfig.query, search: 'tampered' }
              }
            },
            saveKey
          )
        ).status
      ).toBe(409);

      // Stale version with a new key -> 409 with current confirmed ExplorerInstance.
      const staleConflict = await json<ExplorerInstance>(
        await putExplorer(alice, {
          kind: 'working',
          id: initial.id,
          version: 1,
          working: {
            ...defaultExplorerConfig(),
            query: { ...defaultExplorerQueryConfig(), search: 'stale' }
          }
        }),
        409
      );
      expect(staleConflict).toEqual(afterWorking);

      const updatedTracking = await json<LibraryEntry>(
        await mutate('tracking', alice, {
          ...aliceMovie!.tracking,
          rating: 9.5,
          status: 'completed'
        })
      );
      expect(await json<LibraryEntry[]>(await get('tracking', alice))).toEqual([updatedTracking]);

      // Reject malformed configurations, unknown keys, wrong versions, and invalid keys.
      for (const bad of [
        {
          kind: 'working',
          id: initial.id,
          version: afterWorking.version,
          working: { ...savedConfig, version: 1 }
        },
        {
          kind: 'working',
          id: initial.id,
          version: afterWorking.version,
          working: { ...savedConfig, extra: 1 }
        },
        {
          kind: 'working',
          id: initial.id,
          version: afterWorking.version,
          working: { ...savedConfig, query: { ...savedConfig.query, extra: 1 } }
        },
        {
          kind: 'working',
          id: initial.id,
          version: afterWorking.version,
          working: { ...savedConfig, display: { ...savedConfig.display, layout: 'grid' } }
        },
        {
          kind: 'working',
          id: initial.id,
          version: afterWorking.version,
          working: {
            ...savedConfig,
            display: { ...savedConfig.display, cardSettings: { extra: 1 } }
          }
        },
        { kind: 'restore', id: initial.id, version: afterWorking.version, working: savedConfig },
        { kind: 'working', id: initial.id, version: 0, working: savedConfig }
      ]) {
        expect((await putExplorer(alice, bad)).status).toBe(400);
      }
      expect(
        (
          await putExplorer(
            alice,
            {
              kind: 'working',
              id: initial.id,
              version: afterWorking.version,
              working: savedConfig
            },
            'not-a-uuid'
          )
        ).status
      ).toBe(400);

      // Two-account isolation & auth checks.
      expect(
        (
          await putExplorer(bob, {
            kind: 'working',
            id: initial.id,
            version: afterWorking.version,
            working: {
              ...defaultExplorerConfig(),
              query: { ...defaultExplorerQueryConfig(), search: 'bob-attack' }
            }
          })
        ).status
      ).toBe(404);
      expect(await json<ExplorerInstance[]>(await getExplorers(alice))).toEqual([afterWorking]);
      expect(await json<ExplorerInstance[]>(await getExplorers(bob))).toEqual(bobList);

      for (const account of [
        { id: '', cookie: '' },
        { id: alice.id, cookie: '' },
        { id: '', cookie: alice.cookie },
        { id: bob.id, cookie: alice.cookie }
      ]) {
        expect((await getExplorers(account)).status).toBe(401);
        expect(
          (
            await putExplorer(account, {
              kind: 'working',
              id: initial.id,
              version: afterWorking.version,
              working: savedConfig
            })
          ).status
        ).toBe(401);
      }

      const sharedCatalog = await json<CatalogEntry[]>(await get('catalog', bob));
      expect(JSON.stringify(sharedCatalog)).not.toContain('arrival');
      expect(JSON.stringify(sharedCatalog)).not.toContain(initial.id);
    } finally {
      await db.delete(user).where(eq(user.id, alice.id));
      await db.delete(user).where(eq(user.id, bob.id));
    }
    expect(
      await db.select().from(mediaExplorers).where(eq(mediaExplorers.userId, alice.id))
    ).toEqual([]);
    expect(
      await db.select().from(explorerMutations).where(eq(explorerMutations.userId, alice.id))
    ).toEqual([]);
  },
  20000
);

test.skipIf(!integration)(
  'legacy Explorer and preset snapshots migrate on read and write',
  async () => {
    const account = await registerUser();
    try {
      const [instance] = await json<ExplorerInstance[]>(await getExplorers(account));
      const [state, displayState] = await Promise.all([
        json<FilterPresetState>(await getPresets(account, 'filter')),
        json<DisplayPresetState>(await getPresets(account, 'display'))
      ]);
      const preset = state.presets.find((item) => item.id === state.defaultId)!;
      const legacy = {
        version: 2,
        membership: 'all',
        selectedIds: [crypto.randomUUID()],
        search: 'legacy',
        format: 'movie',
        status: 'queued',
        priority: 'high',
        tag: 'classic',
        sort: 'Rating',
        layout: 'table',
        cardSettings: {},
        tableSettings: {}
      };
      const migratedWorking = explorerWorkingSchema.parse(legacy);
      const migratedFilterConfig = explorerFilterPresetConfigSchema.parse(legacy);
      await db
        .update(mediaExplorers)
        .set({ working: legacy as unknown as ExplorerWorking })
        .where(eq(mediaExplorers.id, instance.id));
      await db
        .update(explorerPresets)
        .set({ config: legacy as unknown as ExplorerQueryConfig })
        .where(eq(explorerPresets.id, preset.id));

      const [loaded] = await json<ExplorerInstance[]>(await getExplorers(account));
      expect(loaded.working).toEqual(migratedWorking);
      expect(
        (await json<FilterPresetState>(await getPresets(account, 'filter'))).presets.find(
          (item) => item.id === preset.id
        )?.config
      ).toEqual(migratedFilterConfig);

      const stack = await json<ExplorerStack>(await getExplorerLayout(account));
      const newId = crypto.randomUUID();
      const added = await json<ExplorerStack>(
        await putExplorerLayout(account, {
          kind: 'add',
          id: newId,
          name: 'Migrated default',
          revision: stack.revision
        })
      );
      expect(added.explorers.find((item) => item.id === newId)?.working).toEqual({
        version: 5,
        query: migratedFilterConfig,
        display: defaultExplorerDisplayConfig('cards'),
        appliedPresetId: preset.id,
        appliedDisplayPresetId: displayState.defaultId!
      });

      const updated = await json<ExplorerInstance>(
        await putExplorer(account, {
          kind: 'working',
          id: instance.id,
          version: loaded.version,
          working: legacy
        })
      );
      expect(updated.working).toEqual(migratedWorking);
      const [stored] = await db
        .select()
        .from(mediaExplorers)
        .where(eq(mediaExplorers.id, instance.id));
      expect(stored.working).toEqual(migratedWorking);
      const saved = await json<FilterPresetState>(
        await putPreset(account, {
          presetKind: 'filter',
          kind: 'overwrite',
          id: preset.id,
          config: legacy,
          revision: state.revision
        })
      );
      expect(saved.presets.find((item) => item.id === preset.id)?.config).toEqual(
        migratedFilterConfig
      );
      const [storedPreset] = await db
        .select()
        .from(explorerPresets)
        .where(eq(explorerPresets.id, preset.id));
      expect(storedPreset.config).toEqual(migratedFilterConfig);
    } finally {
      await db.delete(user).where(eq(user.id, account.id));
    }
  },
  20000
);

test.skipIf(!integration)(
  'Explorer presets are private, normalized, revisioned and replay-safe',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    try {
      let state = await json<FilterPresetState>(await getPresets(alice));
      expect(state.kind).toBe('filter');
      expect((await getPresets(alice, 'invalid')).status).toBe(400);
      const bobInitial = await json<FilterPresetState>(await getPresets(bob, 'filter'));
      const displayState = await json<DisplayPresetState>(await getPresets(alice, 'display'));
      expect(state.presets.map((preset) => preset.title).sort()).toEqual([
        'All',
        'Tracked',
        'Untracked'
      ]);
      const tracked = state.presets.find((preset) => preset.title === 'Tracked')!;
      expect(state.defaultId).toBe(tracked.id);
      expect(tracked.config).toEqual(defaultExplorerQueryConfig());

      for (const account of [
        { id: '', cookie: '' },
        { id: alice.id, cookie: '' },
        { id: '', cookie: alice.cookie },
        { id: bob.id, cookie: alice.cookie }
      ]) {
        expect((await getPresets(account, 'filter')).status).toBe(401);
        expect(
          (
            await putPreset(account, {
              presetKind: 'filter',
              kind: 'remove',
              id: tracked.id,
              revision: state.revision
            })
          ).status
        ).toBe(401);
      }
      expect(
        (
          await putPreset(bob, {
            presetKind: 'filter',
            kind: 'remove',
            id: tracked.id,
            revision: bobInitial.revision
          })
        ).status
      ).toBe(404);

      const id = crypto.randomUUID();
      const config: ExplorerQueryConfig = {
        ...defaultExplorerQueryConfig(null),
        selectedIds: [crypto.randomUUID()],
        search: 'Dune'
      };
      const create = {
        presetKind: 'filter' as const,
        kind: 'create' as const,
        id,
        title: '  Dune views  ',
        config,
        revision: state.revision
      };
      const createKey = crypto.randomUUID();
      const lost = await putPreset(alice, create, createKey);
      expect(lost.status).toBe(200);
      await lost.body?.cancel();
      state = await json<FilterPresetState>(await getPresets(alice, 'filter'));
      expect(state.presets.find((preset) => preset.id === id)).toEqual({
        id,
        title: 'Dune views',
        config
      });

      const collision = await putPreset(alice, {
        presetKind: 'filter',
        kind: 'create',
        id: crypto.randomUUID(),
        title: ' dUnE VIEWS ',
        config: defaultExplorerQueryConfig(),
        revision: state.revision
      });
      expect(collision.status).toBe(409);
      expect(await json<FilterPresetState>(await getPresets(alice, 'filter'))).toEqual(state);
      expect(
        (
          await putPreset(alice, {
            presetKind: 'filter',
            kind: 'rename',
            id: tracked.id,
            title: ' DUNE VIEWS ',
            revision: state.revision
          })
        ).status
      ).toBe(409);
      expect(
        (
          await putPreset(alice, {
            presetKind: 'filter',
            kind: 'create',
            id: crypto.randomUUID(),
            title: '   ',
            config,
            revision: state.revision
          })
        ).status
      ).toBe(400);

      const staleRevision = state.revision;
      state = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'default',
          id,
          revision: state.revision
        })
      );
      expect(state.defaultId).toBe(id);
      const staleOverwrite = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'overwrite',
          id,
          config: defaultExplorerQueryConfig(),
          revision: staleRevision
        }),
        409
      );
      expect(staleOverwrite).toEqual(state);
      expect(staleOverwrite.presets.find((preset) => preset.id === id)?.config).toEqual(config);

      const revisedConfig: ExplorerQueryConfig = { ...config, search: 'Arrival' };
      const overwrite = {
        presetKind: 'filter' as const,
        kind: 'overwrite' as const,
        id,
        config: revisedConfig,
        revision: state.revision
      };
      const overwriteKey = crypto.randomUUID();
      const lostOverwrite = await putPreset(alice, overwrite, overwriteKey);
      expect(lostOverwrite.status).toBe(200);
      await lostOverwrite.body?.cancel();
      state = await json<FilterPresetState>(await getPresets(alice, 'filter'));
      expect(state.defaultId).toBe(id);
      expect(state.presets.find((preset) => preset.id === id)).toEqual({
        id,
        title: 'Dune views',
        config: revisedConfig
      });
      state = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'rename',
          id,
          title: 'New title',
          revision: state.revision
        })
      );
      expect(
        await json<FilterPresetState>(await putPreset(alice, overwrite, overwriteKey))
      ).toEqual(state);
      expect(state.presets.find((preset) => preset.id === id)?.title).toBe('New title');
      const beforeAdd = await json<ExplorerStack>(await getExplorerLayout(alice));
      const newExplorerId = crypto.randomUUID();
      const withNew = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'add',
          id: newExplorerId,
          name: 'New view',
          revision: beforeAdd.revision
        })
      );
      expect(withNew.explorers.find((explorer) => explorer.id === newExplorerId)?.working).toEqual({
        version: 5,
        query: revisedConfig,
        display: defaultExplorerDisplayConfig('cards'),
        appliedPresetId: id,
        appliedDisplayPresetId: displayState.defaultId!
      });
      expect(withNew.explorers[0].working).toEqual(beforeAdd.explorers[0].working);
      expect(await json<FilterPresetState>(await putPreset(alice, create, createKey))).toEqual(
        state
      );
      expect((await putPreset(alice, { ...create, title: 'Changed' }, createKey)).status).toBe(409);
      expect(await json<FilterPresetState>(await getPresets(bob, 'filter'))).toEqual(bobInitial);

      const competingRevision = state.revision;
      const competing = await Promise.all([
        putPreset(alice, {
          presetKind: 'filter',
          kind: 'default',
          id: tracked.id,
          revision: competingRevision
        }),
        putPreset(alice, {
          presetKind: 'filter',
          kind: 'remove',
          id,
          revision: competingRevision
        })
      ]);
      expect(competing.map((response) => response.status).sort()).toEqual([200, 409]);
      state = await json<FilterPresetState>(await getPresets(alice, 'filter'));
      if (state.presets.some((preset) => preset.id === id)) {
        state = await json<FilterPresetState>(
          await putPreset(alice, {
            presetKind: 'filter',
            kind: 'remove',
            id,
            revision: state.revision
          })
        );
      }
      expect(state.defaultId).toBe(tracked.id);
      expect(state.presets.some((preset) => preset.id === id)).toBe(false);

      state = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'remove',
          id: tracked.id,
          revision: state.revision
        })
      );
      expect(state.defaultId).toBeNull();
      const stack = await json<ExplorerStack>(await getExplorerLayout(alice));
      const newId = crypto.randomUUID();
      const added = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'add',
          id: newId,
          name: 'Factory',
          revision: stack.revision
        })
      );
      const all = state.presets.find((preset) => preset.title === 'All')!;
      expect(added.explorers.find((explorer) => explorer.id === newId)?.working).toEqual({
        version: 5,
        query: all.config,
        display: defaultExplorerDisplayConfig('cards'),
        appliedPresetId: all.id,
        appliedDisplayPresetId: displayState.defaultId!
      });
    } finally {
      await db.delete(user).where(eq(user.id, alice.id));
      await db.delete(user).where(eq(user.id, bob.id));
    }
  },
  20000
);

test.skipIf(!integration)(
  'Display presets have independent namespaces, revisions, default fallback, and account isolation',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    try {
      let filterState = await json<FilterPresetState>(await getPresets(alice, 'filter'));
      let displayState = await json<DisplayPresetState>(await getPresets(alice, 'display'));
      const bobDisplayInitial = await json<DisplayPresetState>(await getPresets(bob, 'display'));

      expect(displayState.kind).toBe('display');
      expect(displayState.revision).toBe(1);
      expect(displayState.presets.map((preset) => preset.title)).toEqual(['Cards', 'Table']);
      const cards = displayState.presets.find((preset) => preset.title === 'Cards')!;
      const table = displayState.presets.find((preset) => preset.title === 'Table')!;
      expect(displayState.defaultId).toBe(cards.id);
      expect(cards.config).toEqual(defaultExplorerDisplayConfig('cards'));
      expect(table.config).toEqual(defaultExplorerDisplayConfig('table'));

      // Auth checks and two-account isolation on display presets.
      for (const account of [
        { id: '', cookie: '' },
        { id: alice.id, cookie: '' },
        { id: '', cookie: alice.cookie },
        { id: bob.id, cookie: alice.cookie }
      ]) {
        expect((await getPresets(account, 'display')).status).toBe(401);
        expect(
          (
            await putPreset(account, {
              presetKind: 'display',
              kind: 'remove',
              id: cards.id,
              revision: displayState.revision
            })
          ).status
        ).toBe(401);
      }
      expect(
        (
          await putPreset(bob, {
            presetKind: 'display',
            kind: 'remove',
            id: cards.id,
            revision: bobDisplayInitial.revision
          })
        ).status
      ).toBe(404);

      // Mismatched presetKind vs config payloads are rejected.
      expect(
        (
          await putPreset(alice, {
            presetKind: 'display',
            kind: 'create',
            id: crypto.randomUUID(),
            title: 'Wrong display config',
            config: defaultExplorerQueryConfig(),
            revision: displayState.revision
          })
        ).status
      ).toBe(400);
      expect(
        (
          await putPreset(alice, {
            presetKind: 'filter',
            kind: 'create',
            id: crypto.randomUUID(),
            title: 'Wrong filter config',
            config: defaultExplorerDisplayConfig('table'),
            revision: filterState.revision
          })
        ).status
      ).toBe(400);

      // Independent title namespaces & revisions across filter and display.
      const sharedDisplayId = crypto.randomUUID();
      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'create',
          id: sharedDisplayId,
          title: 'Tracked',
          config: defaultExplorerDisplayConfig('table'),
          revision: displayState.revision
        })
      );
      expect(displayState.revision).toBe(2);
      expect(await json<FilterPresetState>(await getPresets(alice, 'filter'))).toEqual(filterState);

      filterState = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'create',
          id: crypto.randomUUID(),
          title: 'Cards',
          config: defaultExplorerQueryConfig(false),
          revision: filterState.revision
        })
      );
      expect(filterState.revision).toBe(2);
      expect(await json<DisplayPresetState>(await getPresets(alice, 'display'))).toEqual(
        displayState
      );

      // Duplicate title within display kind is rejected (case-insensitive).
      expect(
        (
          await putPreset(alice, {
            presetKind: 'display',
            kind: 'create',
            id: crypto.randomUUID(),
            title: '  TRACKED ',
            config: defaultExplorerDisplayConfig('cards'),
            revision: displayState.revision
          })
        ).status
      ).toBe(409);

      // CRUD, lost-ACK idempotency replay, optimistic locking 409, and default inheritance.
      const customId = crypto.randomUUID();
      const createDisplay = {
        presetKind: 'display' as const,
        kind: 'create' as const,
        id: customId,
        title: '  Compact table  ',
        config: defaultExplorerDisplayConfig('table'),
        revision: displayState.revision
      };
      const createKey = crypto.randomUUID();
      const lostCreate = await putPreset(alice, createDisplay, createKey);
      expect(lostCreate.status).toBe(200);
      await lostCreate.body?.cancel();
      displayState = await json<DisplayPresetState>(await getPresets(alice, 'display'));
      expect(displayState.presets.find((preset) => preset.id === customId)).toEqual({
        id: customId,
        title: 'Compact table',
        config: defaultExplorerDisplayConfig('table')
      });

      const overwriteDisplay = {
        presetKind: 'display' as const,
        kind: 'overwrite' as const,
        id: customId,
        config: defaultExplorerDisplayConfig('cards'),
        revision: displayState.revision
      };
      const overwriteKey = crypto.randomUUID();
      const lostOverwrite = await putPreset(alice, overwriteDisplay, overwriteKey);
      expect(lostOverwrite.status).toBe(200);
      await lostOverwrite.body?.cancel();
      displayState = await json<DisplayPresetState>(await getPresets(alice, 'display'));
      expect(displayState.presets.find((preset) => preset.id === customId)?.config).toEqual(
        defaultExplorerDisplayConfig('cards')
      );

      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'rename',
          id: customId,
          title: 'Reading table',
          revision: displayState.revision
        })
      );
      expect(displayState.presets.find((preset) => preset.id === customId)?.title).toBe(
        'Reading table'
      );
      // Replaying old idempotency receipts returns current state without undoing later changes.
      expect(
        await json<DisplayPresetState>(await putPreset(alice, overwriteDisplay, overwriteKey))
      ).toEqual(displayState);
      expect(
        await json<DisplayPresetState>(await putPreset(alice, createDisplay, createKey))
      ).toEqual(displayState);
      expect(
        (await putPreset(alice, { ...createDisplay, title: 'Tampered' }, createKey)).status
      ).toBe(409);

      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'overwrite',
          id: customId,
          config: defaultExplorerDisplayConfig('table'),
          revision: displayState.revision
        })
      );
      const staleRevision = displayState.revision;
      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'default',
          id: customId,
          revision: displayState.revision
        })
      );
      expect(displayState.defaultId).toBe(customId);

      // Stale revision returns 409 with current DisplayPresetState.
      const staleConflict = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'overwrite',
          id: customId,
          config: defaultExplorerDisplayConfig('cards'),
          revision: staleRevision
        }),
        409
      );
      expect(staleConflict).toEqual(displayState);

      // New Explorers inherit both custom default Filter and custom default Display presets.
      const untracked = filterState.presets.find((preset) => preset.title === 'Untracked')!;
      filterState = await json<FilterPresetState>(
        await putPreset(alice, {
          presetKind: 'filter',
          kind: 'default',
          id: untracked.id,
          revision: filterState.revision
        })
      );
      const stackBefore = await json<ExplorerStack>(await getExplorerLayout(alice));
      const inheritedId = crypto.randomUUID();
      const stackWithInherited = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'add',
          id: inheritedId,
          name: 'Inherited defaults',
          revision: stackBefore.revision
        })
      );
      expect(
        stackWithInherited.explorers.find((explorer) => explorer.id === inheritedId)?.working
      ).toEqual({
        version: 5,
        query: untracked.config,
        display: defaultExplorerDisplayConfig('table'),
        appliedPresetId: untracked.id,
        appliedDisplayPresetId: customId
      });

      // Removing current default Display preset falls back to starter Cards.
      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'remove',
          id: customId,
          revision: displayState.revision
        })
      );
      expect(displayState.defaultId).toBe(cards.id);
      expect(displayState.presets.some((preset) => preset.id === customId)).toBe(false);

      // Removing starter Cards clears defaultId and falls back to the first alphabetical remaining display preset.
      displayState = await json<DisplayPresetState>(
        await putPreset(alice, {
          presetKind: 'display',
          kind: 'remove',
          id: cards.id,
          revision: displayState.revision
        })
      );
      expect(displayState.defaultId).toBeNull();
      const fallbackId = crypto.randomUUID();
      const stackAfterCardsRemoved = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'add',
          id: fallbackId,
          name: 'Fallback display',
          revision: stackWithInherited.revision
        })
      );
      expect(
        stackAfterCardsRemoved.explorers.find((explorer) => explorer.id === fallbackId)?.working
      ).toEqual({
        version: 5,
        query: untracked.config,
        display: table.config,
        appliedPresetId: untracked.id,
        appliedDisplayPresetId: table.id
      });

      // Bob's display presets remain completely isolated.
      expect(await json<DisplayPresetState>(await getPresets(bob, 'display'))).toEqual(
        bobDisplayInitial
      );
    } finally {
      await db.delete(user).where(eq(user.id, alice.id));
      await db.delete(user).where(eq(user.id, bob.id));
    }
  },
  20000
);

test.skipIf(!integration)(
  'concurrent preset titles cannot overwrite one another',
  async () => {
    const account = await registerUser();
    try {
      const initial = await json<FilterPresetState>(await getPresets(account, 'filter'));
      const create = (title: string) => ({
        presetKind: 'filter',
        kind: 'create',
        id: crypto.randomUUID(),
        title,
        config: defaultExplorerQueryConfig(),
        revision: initial.revision
      });
      const responses = await Promise.all([
        putPreset(account, create('  Shared title ')),
        putPreset(account, create('SHARED TITLE'))
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
      const state = await json<FilterPresetState>(await getPresets(account, 'filter'));
      expect(
        state.presets.filter((preset) => preset.title.toLowerCase() === 'shared title')
      ).toHaveLength(1);
    } finally {
      await db.delete(user).where(eq(user.id, account.id));
    }
  },
  20000
);

test.skipIf(!integration)(
  'Explorer layout revisions preserve working views, isolate accounts, and replay without undoing later changes',
  async () => {
    const [alice, bob] = await Promise.all([registerUser(), registerUser()]);
    try {
      let stack = await json<ExplorerStack>(await getExplorerLayout(alice));
      const original = stack.explorers[0];
      const other = await json<ExplorerStack>(await getExplorerLayout(bob));
      const draft: ExplorerWorking = {
        ...defaultExplorerConfig(),
        query: { ...defaultExplorerQueryConfig(), search: 'working draft' }
      };
      const savedSource = await json<ExplorerInstance>(
        await putExplorer(alice, {
          kind: 'working',
          id: original.id,
          version: original.version,
          working: draft
        })
      );
      const copyId = crypto.randomUUID();
      const add = { kind: 'add', revision: stack.revision, id: copyId, name: 'Second' };
      const addKey = crypto.randomUUID();
      stack = await json<ExplorerStack>(await putExplorerLayout(alice, add, addKey));
      expect(stack.explorers[0].working).toEqual(draft);
      const stale = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'rename',
          revision: add.revision,
          id: original.id,
          name: 'Stale'
        }),
        409
      );
      expect(stale).toEqual(stack);
      expect((await putExplorerLayout(alice, { ...add, name: 'Changed' }, addKey)).status).toBe(
        409
      );
      expect(
        (
          await putExplorerLayout(bob, {
            kind: 'remove',
            revision: other.revision,
            id: original.id
          })
        ).status
      ).toBe(404);
      expect(
        (
          await putExplorerLayout(alice, {
            kind: 'reorder',
            revision: stack.revision,
            ids: [original.id, original.id]
          })
        ).status
      ).toBe(400);

      stack = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'reorder',
          revision: stack.revision,
          ids: [copyId, original.id]
        })
      );
      expect(stack.explorers.map((item) => item.id)).toEqual([copyId, original.id]);
      expect(
        (
          await putExplorerLayout(alice, {
            kind: 'collapse',
            revision: stack.revision,
            id: copyId,
            collapsed: true
          })
        ).status
      ).toBe(400);
      stack = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'rename',
          revision: stack.revision,
          id: copyId,
          name: 'Renamed'
        })
      );
      expect(stack.explorers[0].name).toBe('Renamed');
      const unchanged = (await json<ExplorerInstance[]>(await getExplorers(alice)))[1];
      expect(unchanged.working).toEqual(savedSource.working);
      expect(unchanged.version).toBe(savedSource.version);
      stack = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'remove',
          revision: stack.revision,
          id: copyId
        })
      );
      expect(await json<ExplorerStack>(await putExplorerLayout(alice, add, addKey))).toEqual(stack);
      stack = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'remove',
          revision: stack.revision,
          id: original.id
        })
      );
      expect(stack.explorers).toEqual([]);
      expect(await json<ExplorerStack>(await getExplorerLayout(alice))).toMatchObject(stack);
      expect(await json<ExplorerInstance[]>(await getExplorers(alice))).toEqual([]);
      expect(await json<ExplorerStack>(await getExplorerLayout(bob))).toEqual(other);
      const newId = crypto.randomUUID();
      stack = await json<ExplorerStack>(
        await putExplorerLayout(alice, {
          kind: 'add',
          revision: stack.revision,
          id: newId,
          name: 'New'
        })
      );
      expect(stack.explorers.map((item) => item.id)).toEqual([newId]);
      const competing = await Promise.all([
        putExplorerLayout(alice, {
          kind: 'rename',
          revision: stack.revision,
          id: newId,
          name: 'One'
        }),
        putExplorerLayout(alice, {
          kind: 'rename',
          revision: stack.revision,
          id: newId,
          name: 'Two'
        })
      ]);
      expect(competing.map((response) => response.status).sort()).toEqual([200, 409]);
      for (const account of [
        { id: '', cookie: '' },
        { id: bob.id, cookie: alice.cookie }
      ]) {
        expect((await getExplorerLayout(account)).status).toBe(401);
        expect(
          (
            await putExplorerLayout(account, {
              kind: 'remove',
              revision: stack.revision,
              id: newId
            })
          ).status
        ).toBe(401);
      }
    } finally {
      await db.delete(user).where(eq(user.id, alice.id));
      await db.delete(user).where(eq(user.id, bob.id));
    }
  },
  20000
);
