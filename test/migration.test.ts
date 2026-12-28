import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from 'bun:test';
import { asc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import type { CatalogEntry } from '../src/lib/catalog';
import {
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  explorerDisplayConfigSchema,
  explorerWorkingSchema
} from '../src/lib/explorer';
import {
  attachVerifiedReferenceInDb,
  catalogEntryColumns,
  trackingColumns
} from '../src/lib/server/catalog';
import * as authSchema from '../src/lib/server/auth-schema';
import * as customFieldsSchema from '../src/lib/server/custom-fields-schema';
import * as mediaSchema from '../src/lib/server/movie-schema';
import {
  catalog,
  catalogMutations,
  catalogReferences,
  editions,
  explorerMutations,
  explorerPresetPreferences,
  explorerPresets,
  fetchJobs,
  fetchProviders,
  mediaExplorers,
  ownership,
  ownershipMutations,
  privateNotes,
  tracking
} from '../src/lib/server/movie-schema';
import type { LibraryEntry } from '../src/lib/tracking';

const integration = process.env.MML_INTEGRATION === 'true';

function connectTo(database: string) {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    url.pathname = '/' + database;
    return postgres(url.toString(), { max: 1, idle_timeout: 5 });
  }
  return postgres({ database, max: 1, idle_timeout: 5 });
}

function adminDatabase() {
  if (process.env.DATABASE_URL) {
    const url = new URL(process.env.DATABASE_URL);
    return url.pathname.replace(/^\//, '') || 'postgres';
  }
  return process.env.PGDATABASE || 'postgres';
}

async function withDisposableDb<T>(run: (dbName: string) => Promise<T>): Promise<T> {
  const dbName = `mml_mig_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = connectTo(adminDatabase());
  try {
    await admin.unsafe(`CREATE DATABASE "${dbName}"`);
    return await run(dbName);
  } finally {
    await admin.unsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`
    );
    await admin.unsafe(`DROP DATABASE IF EXISTS "${dbName}"`);
    await admin.end();
  }
}

async function execMigrationFile(sql: postgres.Sql, path: string) {
  const content = await readFile(path, 'utf8');
  const statements = content
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  await sql.begin(async (tx) => {
    for (const statement of statements) {
      await tx.unsafe(statement);
    }
  });
}

test.skipIf(!integration)(
  'applies all migrations cleanly to an empty PostgreSQL database',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        const db = drizzle(sql, { schema: { ...authSchema, ...mediaSchema } });
        await migrate(db, { migrationsFolder: 'drizzle' });
        expect(await db.select().from(catalog)).toEqual([]);
        expect(await db.select().from(catalogReferences)).toEqual([]);
        expect(await db.select().from(tracking)).toEqual([]);
        expect(await db.select().from(privateNotes)).toEqual([]);
        expect(await db.select().from(mediaExplorers)).toEqual([]);
        expect(await db.select().from(explorerMutations)).toEqual([]);
        expect(await db.select().from(catalogMutations)).toEqual([]);
        expect(await db.select().from(fetchJobs)).toEqual([]);
        expect(await db.select().from(fetchProviders)).toEqual([]);
      } finally {
        await sql.end();
      }
    });
  },
  20000
);

test.skipIf(!integration)(
  'upgrades populated #37 PostgreSQL data through parts and editions without losing replay state',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        // 1. Stand up the exact #37 schema (migrations 0000..0003).
        for (const file of [
          'drizzle/0000_foundation.sql',
          'drizzle/0001_movie_mutations.sql',
          'drizzle/0002_movie_progress_integer.sql',
          'drizzle/0003_catalog_and_administrators.sql'
        ]) {
          await execMigrationFile(sql, file);
        }

        // 2. Populate #37 users, catalog, movies (including watching, tombstone, lost-ACK state),
        //    and catalog_mutations receipts.
        const aliceId = 'user-alice-37';
        const bobId = 'user-bob-37';
        const tmdbEntryId = '86f00a57-c672-4cf2-85b3-4b2f14651e6c';
        const manualEntryId = '916102e9-21f4-4a49-a026-6a61bf6d0402';
        const keyA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const receiptAlice = '11111111-1111-4111-8111-111111111111';
        const receiptBob = '22222222-2222-4222-8222-222222222222';
        const updatedAt = '2026-04-02T10:00:00.000Z';
        const history = [{ started: '2026-04-02', finished: null }];

        await sql`
          INSERT INTO "user" ("id", "name", "email", "email_verified", "admin")
          VALUES
            (${aliceId}, 'Alice', 'alice@example.test', true, true),
            (${bobId}, 'Bob', 'bob@example.test', true, false)
        `;
        await sql`
          INSERT INTO "catalog" ("id", "title", "year", "tmdb_id", "poster", "overview", "runtime")
          VALUES
            (${tmdbEntryId}, 'Perfect Blue', 1997, 42, 'https://image.tmdb.org/t/p/w500/pb.jpg', 'A singer becomes an actor.', 81),
            (${manualEntryId}, 'Manual Film', 2020, NULL, NULL, 'Handmade.', NULL)
        `;
        await sql`
          INSERT INTO "movies" (
            "user_id", "id", "version", "last_mutation_id", "deleted", "status", "priority",
            "rating", "favourite", "notes", "tags", "progress", "queue_order", "history", "updated_at"
          )
          VALUES
            (
              ${aliceId}, ${tmdbEntryId}, 3, ${keyA}, false, 'watching', 'high',
              8.5, true, 'edit A', ARRAY['anime', 'thriller'], 35, 1024.5, ${sql.json(history)}, ${updatedAt}
            ),
            (
              ${aliceId}, ${manualEntryId}, 1, NULL, false, 'queued', 'normal',
              NULL, false, '', ARRAY[]::text[], 0, 2048, ${sql.json([])}, '2026-04-01T00:00:00.000Z'
            ),
            (
              ${bobId}, ${tmdbEntryId}, 2, NULL, true, 'completed', 'low',
              7.5, false, 'bob removed', ARRAY['done'], 81, 512, ${sql.json([{ started: '2026-03-01', finished: '2026-03-02' }])}, '2026-03-02T00:00:00.000Z'
            )
        `;
        await sql`
          INSERT INTO "catalog_mutations" ("user_id", "id", "entry_id", "collect")
          VALUES
            (${aliceId}, ${receiptAlice}, ${tmdbEntryId}, true),
            (${bobId}, ${receiptBob}, ${manualEntryId}, false)
        `;

        await execMigrationFile(sql, 'drizzle/0004_cross_media_catalog_and_tracking.sql');
        await execMigrationFile(sql, 'drizzle/0005_parts_and_editions.sql');
        await execMigrationFile(sql, 'drizzle/0006_fetch_queue.sql');
        await execMigrationFile(sql, 'drizzle/0007_tracking_mutations.sql');
        await execMigrationFile(sql, 'drizzle/0008_private_notes.sql');
        const legacyPayload = JSON.stringify({ notes: 'legacy private text' });
        await sql`
          INSERT INTO "tracking_mutations" ("user_id", "id", "kind", "payload", "entry_ids")
          VALUES (${aliceId}, ${keyA}, 'tracking', ${legacyPayload}, ARRAY[${tmdbEntryId}::uuid])
        `;
        await execMigrationFile(sql, 'drizzle/0009_blocked_notes.sql');
        await execMigrationFile(sql, 'drizzle/0010_media_explorers.sql');
        await execMigrationFile(sql, 'drizzle/0011_quiet_spectrum.sql');
        const explorerId = crypto.randomUUID();
        const saved = {
          version: 1,
          search: 'Old restore point',
          format: '',
          status: '',
          priority: '',
          tag: '',
          sort: 'Recent',
          layout: 'cards',
          cardSettings: {},
          tableSettings: {}
        };
        const working = {
          ...saved,
          version: 2,
          membership: 'tracked',
          selectedIds: null,
          search: 'Perfect Blue'
        };
        expect(explorerWorkingSchema.parse(working).display).toEqual(
          defaultExplorerDisplayConfig()
        );
        await sql`
          INSERT INTO "media_explorers" ("id", "user_id", "name", "position", "collapsed", "working", "saved", "version", "updated_at")
          VALUES (${explorerId}, ${aliceId}, 'My view', 1024, true, ${sql.json({ ...saved, search: 'Perfect Blue' })}, ${sql.json(saved)}, 2, ${updatedAt})
        `;
        await execMigrationFile(sql, 'drizzle/0012_remove_explorer_collapse.sql');
        await execMigrationFile(sql, 'drizzle/0013_explorer_presets.sql');
        await execMigrationFile(sql, 'drizzle/0014_separate_tracking_and_consumption.sql');
        await execMigrationFile(sql, 'drizzle/0017_custom_fields.sql');
        await execMigrationFile(sql, 'drizzle/0018_quick_spectrum.sql');
        await execMigrationFile(sql, 'drizzle/0019_server_hygiene_and_indexes.sql');
        const legacyReceipts = await sql`
          SELECT "payload" FROM "tracking_mutations" WHERE "user_id" = ${aliceId} AND "id" = ${keyA}
        `;
        expect(legacyReceipts[0].payload).toBe(
          createHash('sha256').update(legacyPayload).digest('hex')
        );
        const blockedRows = await sql`SELECT "blocked" FROM "catalog"`;
        expect([...blockedRows]).toEqual([{ blocked: false }, { blocked: false }]);

        // Verify converted data through Drizzle against the new schema.
        const db = drizzle(sql, {
          schema: { ...authSchema, ...mediaSchema, ...customFieldsSchema }
        });
        expect((await db.select().from(mediaExplorers)) as unknown).toEqual([
          {
            id: explorerId,
            userId: aliceId,
            name: 'My view',
            position: 1024,
            working,
            version: 2,
            updatedAt
          }
        ]);

        const catalogRows = (await db.select(catalogEntryColumns).from(catalog)) as CatalogEntry[];
        expect(catalogRows).toHaveLength(2);
        expect(catalogRows.find((e) => e.id === tmdbEntryId)).toEqual({
          id: tmdbEntryId,
          format: 'movie',
          title: 'Perfect Blue',
          year: 1997,
          poster: 'https://image.tmdb.org/t/p/w500/pb.jpg',
          overview: 'A singer becomes an actor.',
          classifications: [],
          metadata: { runtime: 81 },
          references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '42' }],
          editions: []
        });
        expect(catalogRows.find((e) => e.id === manualEntryId)).toEqual({
          id: manualEntryId,
          format: 'movie',
          title: 'Manual Film',
          year: 2020,
          poster: null,
          overview: 'Handmade.',
          classifications: [],
          metadata: { runtime: null },
          references: [],
          editions: []
        });

        expect(await db.select().from(privateNotes).orderBy(privateNotes.userId)).toEqual([
          { userId: aliceId, entryId: tmdbEntryId, notes: 'edit A', version: 1 },
          { userId: bobId, entryId: tmdbEntryId, notes: 'bob removed', version: 1 }
        ]);
        const notesColumn = await sql`
          SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'tracking' AND column_name = 'notes'
        `;
        expect(notesColumn).toHaveLength(0);

        const aliceRows = (await db
          .select({ entry: catalogEntryColumns, tracking: trackingColumns })
          .from(tracking)
          .innerJoin(catalog, eq(catalog.id, tracking.entryId))
          .where(eq(tracking.userId, aliceId))) as LibraryEntry[];
        expect(aliceRows).toHaveLength(2);
        expect(aliceRows.find((r) => r.entry.id === tmdbEntryId)?.tracking).toEqual({
          entryId: tmdbEntryId,
          version: 3,
          deleted: false,
          status: 'in-progress',
          priority: 'high',
          rating: 8.5,
          favourite: true,
          notes: 'edit A',
          review: '',
          tags: ['anime', 'thriller'],
          progress: { format: 'movie', minutes: 35 },
          queueOrder: 1024.5,
          history,
          updatedAt
        });
        expect(aliceRows.find((r) => r.entry.id === manualEntryId)?.tracking).toMatchObject({
          entryId: manualEntryId,
          version: 1,
          status: 'queued',
          progress: { format: 'movie', minutes: 0 },
          queueOrder: 2048
        });

        const [bobRetained] = await db
          .select({ entry: catalogEntryColumns, tracking: trackingColumns })
          .from(tracking)
          .innerJoin(catalog, eq(catalog.id, tracking.entryId))
          .where(eq(tracking.userId, bobId));
        expect(bobRetained.tracking).toMatchObject({
          entryId: tmdbEntryId,
          deleted: true,
          notes: 'bob removed',
          version: 2
        });

        // Preserved tracking versions and soft-delete flags after 0019 drops unused last_mutation_id.
        const allTrackingRows = await sql`
          SELECT "user_id", "entry_id", "version", "deleted"
          FROM "tracking"
          ORDER BY "user_id", "entry_id"
        `;
        expect([...allTrackingRows]).toEqual([
          {
            user_id: aliceId,
            entry_id: tmdbEntryId,
            version: 3,
            deleted: false
          },
          {
            user_id: aliceId,
            entry_id: manualEntryId,
            version: 1,
            deleted: false
          },
          {
            user_id: bobId,
            entry_id: tmdbEntryId,
            version: 2,
            deleted: true
          }
        ]);

        // Preserved catalog_mutations receipts.
        const receipts = await db.select().from(catalogMutations);
        expect(receipts).toHaveLength(2);
        expect(receipts).toContainEqual({
          userId: aliceId,
          id: receiptAlice,
          entryId: tmdbEntryId,
          collect: true,
          kind: null,
          payload: null
        });
        expect(receipts).toContainEqual({
          userId: bobId,
          id: receiptBob,
          entryId: manualEntryId,
          collect: false,
          kind: null,
          payload: null
        });

        // Reference uniqueness enforced on (provider, media_type, external_id):
        // duplicate exact reference fails, while different media_type or provider succeeds.
        let duplicateFailed = false;
        try {
          await db.insert(catalogReferences).values({
            catalogId: manualEntryId,
            provider: 'tmdb',
            mediaType: 'movie',
            externalId: '42'
          });
        } catch {
          duplicateFailed = true;
        }
        expect(duplicateFailed).toBe(true);

        const tvAttached = await attachVerifiedReferenceInDb(
          manualEntryId,
          { provider: 'tmdb', mediaType: 'tv', externalId: '42' },
          db
        );
        expect(tvAttached.kind).toBe('attached');

        const conflict = await attachVerifiedReferenceInDb(
          manualEntryId,
          { provider: 'tmdb', mediaType: 'movie', externalId: '42' },
          db
        );
        expect(conflict).toEqual({ kind: 'conflict' });

        // Attaching bumped catalog.revision even though catalog count remained 2.
        const [rev] = await db
          .select({ revision: catalog.revision })
          .from(catalog)
          .where(eq(catalog.id, manualEntryId));
        expect(rev.revision).toBe(2);

        const seriesId = '33333333-3333-4333-8333-333333333333';
        const otherSeriesId = '44444444-4444-4444-8444-444444444444';
        const volumeId = '55555555-5555-4555-8555-555555555555';
        const chapterId = '66666666-6666-4666-8666-666666666666';
        const otherChapterId = '77777777-7777-4777-8777-777777777777';
        const editionId = '88888888-8888-4888-8888-888888888888';
        const rejectedChapterId = '99999999-9999-4999-8999-999999999999';
        const missingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
        const title = 'Collected Stories';
        const overview = '';
        await db.insert(catalog).values([
          { id: seriesId, format: 'series', title, overview, metadata: {} },
          { id: otherSeriesId, format: 'series', title, overview, metadata: {} }
        ]);
        await db.insert(catalog).values({
          id: volumeId,
          format: 'volume',
          title,
          overview,
          metadata: { parentId: seriesId, number: 0 }
        });
        await db.insert(catalog).values([
          {
            id: chapterId,
            format: 'chapter',
            title,
            overview,
            metadata: { parentId: seriesId, volumeId, number: 0 }
          },
          {
            id: otherChapterId,
            format: 'chapter',
            title,
            overview,
            metadata: { parentId: otherSeriesId, number: 0 }
          }
        ]);

        const insertChapter = (metadata: { parentId: string; number: number; volumeId?: string }) =>
          db
            .insert(catalog)
            .values({ id: rejectedChapterId, format: 'chapter', title, overview, metadata })
            .execute();
        await expect(insertChapter({ parentId: seriesId, number: 0 })).rejects.toHaveProperty(
          'cause.code',
          '23505'
        );
        await expect(insertChapter({ parentId: seriesId, number: 1.5 })).rejects.toHaveProperty(
          'cause.code',
          '23514'
        );
        await expect(insertChapter({ parentId: missingId, number: 1 })).rejects.toHaveProperty(
          'cause.code',
          '23503'
        );
        await expect(
          insertChapter({ parentId: seriesId, volumeId: missingId, number: 1 })
        ).rejects.toHaveProperty('cause.code', '23503');

        await expect(
          db.insert(editions).values({ id: editionId, entryId: missingId, title }).execute()
        ).rejects.toHaveProperty('cause.code', '23503');
        await db.insert(editions).values({ id: editionId, entryId: tmdbEntryId, title });
        await expect(
          db.insert(editions).values({ id: editionId, entryId: chapterId, title }).execute()
        ).rejects.toHaveProperty('cause.code', '23505');

        await expect(
          db.insert(ownership).values({ userId: aliceId, editionId: missingId }).execute()
        ).rejects.toHaveProperty('cause.code', '23503');
        await expect(
          db.insert(ownership).values({ userId: 'missing-user', editionId }).execute()
        ).rejects.toHaveProperty('cause.code', '23503');
        await expect(
          db.insert(ownershipMutations).values({ userId: 'missing-user', id: keyA }).execute()
        ).rejects.toHaveProperty('cause.code', '23503');

        await db.insert(ownership).values({ userId: aliceId, editionId });
        expect(await db.select().from(ownership).where(eq(ownership.userId, bobId))).toEqual([]);
        await db.insert(ownership).values({ userId: bobId, editionId });
        await db.insert(ownershipMutations).values([
          { userId: aliceId, id: keyA },
          { userId: bobId, id: keyA }
        ]);

        await db.delete(authSchema.user).where(eq(authSchema.user.id, bobId));
        expect(await db.select().from(ownership)).toEqual([{ userId: aliceId, editionId }]);
        expect(await db.select().from(ownershipMutations)).toEqual([
          { userId: aliceId, id: keyA, payload: null }
        ]);
        expect(await db.select().from(privateNotes)).toEqual([
          { userId: aliceId, entryId: tmdbEntryId, notes: 'edit A', version: 1 }
        ]);
      } finally {
        await sql.end();
      }
    });
  },
  20000
);

test.skipIf(!integration)(
  '0014 backfills parent series tracking and marks non-queued TV parts as consumption-only',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        for (const file of [
          'drizzle/0000_foundation.sql',
          'drizzle/0001_movie_mutations.sql',
          'drizzle/0002_movie_progress_integer.sql',
          'drizzle/0003_catalog_and_administrators.sql',
          'drizzle/0004_cross_media_catalog_and_tracking.sql',
          'drizzle/0005_parts_and_editions.sql',
          'drizzle/0006_fetch_queue.sql',
          'drizzle/0007_tracking_mutations.sql',
          'drizzle/0008_private_notes.sql',
          'drizzle/0009_blocked_notes.sql',
          'drizzle/0010_media_explorers.sql',
          'drizzle/0011_quiet_spectrum.sql',
          'drizzle/0012_remove_explorer_collapse.sql',
          'drizzle/0013_explorer_presets.sql'
        ]) {
          await execMigrationFile(sql, file);
        }

        const userId = 'user-backfill';
        const seriesId = '10000000-0000-4000-8000-000000000001';
        const seasonId = '10000000-0000-4000-8000-000000000002';
        const watchedEpId = '10000000-0000-4000-8000-000000000003';
        const queuedEpId = '10000000-0000-4000-8000-000000000004';
        const now = '2026-12-20T00:00:00.000Z';

        await sql`
          INSERT INTO "user" ("id", "name", "email", "email_verified", "admin")
          VALUES (${userId}, 'Alice', 'alice@example.test', true, false)
        `;
        await sql`
          INSERT INTO "catalog" ("id", "format", "title", "overview", "metadata")
          VALUES
            (${seriesId}, 'series', 'Backfill Show', '', '{}'::jsonb),
            (${seasonId}, 'season', 'Season 1', '', ${sql.json({ parentId: seriesId, number: 1 })}),
            (${watchedEpId}, 'episode', 'Episode 1', '', ${sql.json({ parentId: seasonId, number: 1 })}),
            (${queuedEpId}, 'episode', 'Episode 2', '', ${sql.json({ parentId: seasonId, number: 2 })})
        `;
        await sql`
          INSERT INTO "tracking" (
            "user_id", "entry_id", "version", "deleted", "status", "priority",
            "favourite", "tags", "progress", "queue_order", "history", "updated_at"
          )
          VALUES
            (${userId}, ${seasonId}, 1, false, 'in-progress', 'normal', false, '{}'::text[], '{"format":"season","percentage":0}'::jsonb, 0, '[]'::jsonb, ${now}),
            (${userId}, ${watchedEpId}, 1, false, 'completed', 'normal', false, '{}'::text[], '{"format":"episode","minutes":45}'::jsonb, 0, '[{"started":null,"finished":"2026-12-20"}]'::jsonb, ${now}),
            (${userId}, ${queuedEpId}, 1, false, 'queued', 'normal', false, '{}'::text[], '{"format":"episode","minutes":0}'::jsonb, 1024, '[]'::jsonb, ${now})
        `;

        await execMigrationFile(sql, 'drizzle/0014_separate_tracking_and_consumption.sql');

        const rows = await sql`
          SELECT "entry_id", "deleted", "status", "version"
          FROM "tracking"
          WHERE "user_id" = ${userId}
          ORDER BY "entry_id"
        `;
        expect([...rows]).toEqual([
          { entry_id: seriesId, deleted: false, status: 'backlog', version: 1 },
          { entry_id: seasonId, deleted: true, status: 'in-progress', version: 2 },
          { entry_id: watchedEpId, deleted: true, status: 'completed', version: 2 },
          { entry_id: queuedEpId, deleted: false, status: 'queued', version: 1 }
        ]);
      } finally {
        await sql.end();
      }
    });
  },
  20000
);

test.skipIf(!integration)(
  '0016 upgrades explorer presets and preferences with filter/display kinds and scoped constraints',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        for (const file of [
          'drizzle/0000_foundation.sql',
          'drizzle/0001_movie_mutations.sql',
          'drizzle/0002_movie_progress_integer.sql',
          'drizzle/0003_catalog_and_administrators.sql',
          'drizzle/0004_cross_media_catalog_and_tracking.sql',
          'drizzle/0005_parts_and_editions.sql',
          'drizzle/0006_fetch_queue.sql',
          'drizzle/0007_tracking_mutations.sql',
          'drizzle/0008_private_notes.sql',
          'drizzle/0009_blocked_notes.sql',
          'drizzle/0010_media_explorers.sql',
          'drizzle/0011_quiet_spectrum.sql',
          'drizzle/0012_remove_explorer_collapse.sql',
          'drizzle/0013_explorer_presets.sql',
          'drizzle/0014_separate_tracking_and_consumption.sql',
          'drizzle/0015_explorer_field_availability.sql'
        ]) {
          await execMigrationFile(sql, file);
        }

        const aliceId = 'user-alice-0016';
        const bobId = 'user-bob-0016';
        const trackedId = '11111111-1111-4111-8111-111111111111';
        const customId = '22222222-2222-4222-8222-222222222222';
        const bobAllId = '33333333-3333-4333-8333-333333333333';
        const trackedConfig = defaultExplorerQueryConfig(true);
        const customConfig = { ...defaultExplorerQueryConfig(null), search: 'dune' };
        const allConfig = defaultExplorerQueryConfig(null);

        await sql`
          INSERT INTO "user" ("id", "name", "email", "email_verified", "admin")
          VALUES
            (${aliceId}, 'Alice', 'alice@example.test', true, false),
            (${bobId}, 'Bob', 'bob@example.test', true, false)
        `;
        await sql`
          INSERT INTO "explorer_preset_preferences" ("user_id", "revision", "original_tracked_id", "default_id")
          VALUES
            (${aliceId}, 3, ${trackedId}, ${customId}),
            (${bobId}, 1, NULL, NULL)
        `;
        await sql`
          INSERT INTO "explorer_presets" ("id", "user_id", "title", "title_key", "config")
          VALUES
            (${trackedId}, ${aliceId}, 'Tracked', 'tracked', ${sql.json(trackedConfig)}),
            (${customId}, ${aliceId}, 'Custom', 'custom', ${sql.json(customConfig)}),
            (${bobAllId}, ${bobId}, 'All', 'all', ${sql.json(allConfig)})
        `;

        await execMigrationFile(sql, 'drizzle/0016_explorer_display_presets.sql');

        const renamedColumns = await sql`
          SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'explorer_preset_preferences'
            AND column_name IN ('original_tracked_id', 'original_default_id')
          ORDER BY column_name
        `;
        expect([...renamedColumns]).toEqual([{ column_name: 'original_default_id' }]);

        const db = drizzle(sql, { schema: { ...authSchema, ...mediaSchema } });
        expect(
          await db
            .select()
            .from(explorerPresetPreferences)
            .orderBy(asc(explorerPresetPreferences.userId), asc(explorerPresetPreferences.kind))
        ).toEqual([
          {
            userId: aliceId,
            kind: 'filter',
            revision: 3,
            originalDefaultId: trackedId,
            defaultId: customId
          },
          {
            userId: bobId,
            kind: 'filter',
            revision: 1,
            originalDefaultId: null,
            defaultId: null
          }
        ]);

        expect(
          await db
            .select()
            .from(explorerPresets)
            .orderBy(asc(explorerPresets.userId), asc(explorerPresets.titleKey))
        ).toEqual([
          {
            id: customId,
            userId: aliceId,
            kind: 'filter',
            title: 'Custom',
            titleKey: 'custom',
            config: customConfig
          },
          {
            id: trackedId,
            userId: aliceId,
            kind: 'filter',
            title: 'Tracked',
            titleKey: 'tracked',
            config: trackedConfig
          },
          {
            id: bobAllId,
            userId: bobId,
            kind: 'filter',
            title: 'All',
            titleKey: 'all',
            config: allConfig
          }
        ]);

        // Composite PK (user_id, kind) allows one display preferences row per user and rejects duplicates.
        const cardsId = '44444444-4444-4444-8444-444444444444';
        await db.insert(explorerPresetPreferences).values({
          userId: aliceId,
          kind: 'display',
          revision: 1,
          originalDefaultId: cardsId,
          defaultId: cardsId
        });
        await expect(
          db
            .insert(explorerPresetPreferences)
            .values({ userId: aliceId, kind: 'filter', revision: 1 })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23505');
        await expect(
          db
            .insert(explorerPresetPreferences)
            .values({ userId: aliceId, kind: 'display', revision: 1 })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23505');

        // Existing display presets retain their layout when legacy card settings are read.
        const legacyDisplayId = crypto.randomUUID();
        await sql`
          INSERT INTO "explorer_presets" ("id", "user_id", "kind", "title", "title_key", "config")
          VALUES (${legacyDisplayId}, ${aliceId}, 'display', 'Legacy', 'legacy',
            ${JSON.stringify({ layout: 'table', cardSettings: {}, tableSettings: {} })}::jsonb)
        `;
        const [legacyDisplay] = await sql`
          SELECT "config" FROM "explorer_presets" WHERE "id" = ${legacyDisplayId}
        `;
        expect(explorerDisplayConfigSchema.parse(legacyDisplay.config)).toEqual(
          defaultExplorerDisplayConfig('table')
        );

        // Duplicate titles are allowed across filter and display, but rejected within the same kind.
        const displayCustomId = '55555555-5555-4555-8555-555555555555';
        await db.insert(explorerPresets).values({
          id: displayCustomId,
          userId: aliceId,
          kind: 'display',
          title: 'Custom',
          titleKey: 'custom',
          config: defaultExplorerDisplayConfig('table')
        });
        await expect(
          db
            .insert(explorerPresets)
            .values({
              id: '66666666-6666-4666-8666-666666666666',
              userId: aliceId,
              kind: 'display',
              title: 'CUSTOM',
              titleKey: 'custom',
              config: defaultExplorerDisplayConfig('cards')
            })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23505');
        await expect(
          db
            .insert(explorerPresets)
            .values({
              id: '77777777-7777-4777-8777-777777777777',
              userId: aliceId,
              kind: 'filter',
              title: 'CUSTOM',
              titleKey: 'custom',
              config: trackedConfig
            })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23505');

        // CHECK constraints reject invalid kind values on both tables.
        await expect(
          db
            .insert(explorerPresetPreferences)
            .values({ userId: bobId, kind: 'invalid' as never, revision: 1 })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23514');
        await expect(
          db
            .insert(explorerPresets)
            .values({
              id: '88888888-8888-4888-8888-888888888888',
              userId: bobId,
              kind: 'invalid' as never,
              title: 'Bad',
              titleKey: 'bad',
              config: trackedConfig
            })
            .execute()
        ).rejects.toHaveProperty('cause.code', '23514');
      } finally {
        await sql.end();
      }
    });
  },
  20000
);
