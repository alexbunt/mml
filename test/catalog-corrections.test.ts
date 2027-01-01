import { expect, test } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { DELETE, GET, PATCH } from '../src/routes/api/admin/catalog/[id]/correction/+server';
import { catalog, catalogReferences, tracking } from '../src/lib/server/movie-schema';
import { administration, user } from '../src/lib/server/auth-schema';
import { db } from '../src/lib/server/db';
import { catalogEntryColumns, refreshTmdbMovieInDb } from '../src/lib/server/catalog';

test.skipIf(process.env.MML_INTEGRATION !== 'true')(
  'admin corrections survive provider refresh and revert without changing private data',
  async () => {
    const admin = crypto.randomUUID();
    const ordinary = crypto.randomUUID();
    const id = crypto.randomUUID();
    const parts = Array.from({ length: 6 }, () => crypto.randomUUID());
    const ref = { provider: 'tmdb', mediaType: 'movie', externalId: crypto.randomUUID() };
    let bootstrapped = false;
    const call = (handler: typeof PATCH, actor: string, payload?: unknown, entryId = id) =>
      handler({
        locals: { user: { id: actor } },
        params: { id: entryId },
        request: new Request('http://localhost/api/admin/catalog/test/correction', {
          method: handler === PATCH ? 'PATCH' : handler === DELETE ? 'DELETE' : 'GET',
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
        })
      } as unknown as Parameters<typeof PATCH>[0]);
    try {
      await db.transaction(async (tx) => {
        const [state] = await tx.select().from(administration).for('update');
        bootstrapped = state.bootstrapPending;
        await tx.insert(user).values([
          { id: admin, name: admin, email: `${admin}@example.test`, admin: true },
          { id: ordinary, name: ordinary, email: `${ordinary}@example.test` }
        ]);
      });
      await db.insert(catalog).values({
        id,
        format: 'movie',
        title: 'Provider',
        year: 2020,
        poster: null,
        overview: '',
        classifications: [],
        metadata: { runtime: 100 }
      });
      await db.insert(catalogReferences).values({ catalogId: id, ...ref });
      await db.insert(tracking).values({
        userId: ordinary,
        entryId: id,
        version: 1,
        deleted: false,
        status: 'backlog',
        priority: 'normal',
        rating: null,
        favourite: false,
        review: 'private',
        tags: [],
        progress: { format: 'movie', minutes: 0 },
        queueOrder: 0,
        history: [],
        updatedAt: new Date().toISOString()
      });
      expect((await call(PATCH, ordinary, { title: 'Forbidden' })).status).toBe(403);
      expect((await call(GET, ordinary)).status).toBe(403);
      expect((await call(DELETE, ordinary)).status).toBe(403);
      expect((await call(PATCH, admin, { references: [] })).status).toBe(400);
      expect((await call(PATCH, admin, { metadata: { parentId: id } })).status).toBe(400);
      expect((await call(PATCH, admin, { year: 'invalid' })).status).toBe(400);
      const corrected = await call(PATCH, admin, {
        title: ' Corrected ',
        year: null,
        metadata: { runtime: 90, releaseDate: '2020-01-02' }
      });
      expect(corrected.status).toBe(200);
      expect(await corrected.json()).toMatchObject({
        entry: {
          title: 'Corrected',
          year: null,
          metadata: { runtime: 90, releaseDate: '2020-01-02' }
        },
        overrides: {
          title: 'Corrected',
          year: null,
          metadata: { runtime: 90, releaseDate: '2020-01-02' }
        }
      });
      await db.transaction((tx) =>
        refreshTmdbMovieInDb(
          tx,
          id,
          {
            format: 'movie',
            title: 'Updated provider',
            year: 2025,
            poster: null,
            overview: 'new',
            classifications: [],
            references: [ref],
            metadata: { runtime: 110, releaseDate: '2025-03-04' }
          },
          new Date().toISOString()
        )
      );
      const [visible] = await db
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, id));
      expect(visible).toMatchObject({
        title: 'Corrected',
        year: null,
        overview: 'new',
        metadata: { runtime: 90, releaseDate: '2020-01-02' },
        references: [ref]
      });
      expect((await db.select().from(tracking).where(eq(tracking.entryId, id)))[0].review).toBe(
        'private'
      );
      const reverted = await call(DELETE, admin);
      expect(await reverted.json()).toMatchObject({
        entry: {
          title: 'Updated provider',
          year: 2025,
          metadata: { runtime: 110, releaseDate: '2025-03-04' }
        },
        overrides: {}
      });

      await db.transaction((tx) =>
        refreshTmdbMovieInDb(
          tx,
          id,
          {
            format: 'movie',
            title: 'Updated provider',
            year: 2025,
            poster: null,
            overview: 'new',
            classifications: [],
            references: [ref],
            metadata: { runtime: 110, releaseDate: null }
          },
          new Date().toISOString()
        )
      );
      const [afterMissingDate] = await db
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, id));
      expect(afterMissingDate.metadata).toMatchObject({ releaseDate: '2025-03-04' });

      const formats: Pick<typeof catalog.$inferInsert, 'id' | 'format' | 'metadata'>[] = [
        { id: parts[0]!, format: 'series' as const, metadata: {} },
        { id: parts[1]!, format: 'season' as const, metadata: { parentId: parts[0]!, number: 1 } },
        { id: parts[2]!, format: 'episode' as const, metadata: { parentId: parts[1]!, number: 1 } },
        { id: parts[3]!, format: 'volume' as const, metadata: { parentId: parts[0]!, number: 1 } },
        { id: parts[4]!, format: 'chapter' as const, metadata: { parentId: parts[0]!, number: 1 } },
        { id: parts[5]!, format: 'issue' as const, metadata: { parentId: parts[0]!, number: 1 } }
      ];
      const patches = [
        { seriesStatus: 'ended', airDate: '2023-05-06' },
        { airDate: '2024-01-01', episodeCount: 4 },
        { airDate: null, runtime: 42 },
        { pages: 200 },
        { pages: null },
        { pages: 30 }
      ];
      for (let i = 0; i < formats.length; i++) {
        await db.insert(catalog).values({
          ...formats[i]!,
          title: 'Manual',
          year: null,
          poster: null,
          overview: '',
          classifications: []
        });
        const response = await call(PATCH, admin, { metadata: patches[i] }, parts[i]);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ entry: { metadata: patches[i] } });
      }
    } finally {
      await db.transaction(async (tx) => {
        await tx.select().from(administration).for('update');
        const users = await tx.select({ id: user.id }).from(user);
        const restore =
          bootstrapped && users.every((row) => row.id === admin || row.id === ordinary);
        if (restore) await tx.update(administration).set({ administratorCount: 2 });
        await tx.delete(user).where(inArray(user.id, [admin, ordinary]));
        if (restore)
          await tx.update(administration).set({ administratorCount: null, bootstrapPending: true });
      });
      await db.delete(catalogReferences).where(eq(catalogReferences.catalogId, id));
      for (const part of [...parts].reverse()) await db.delete(catalog).where(eq(catalog.id, part));
      await db.delete(catalog).where(eq(catalog.id, id));
    }
  }
);
