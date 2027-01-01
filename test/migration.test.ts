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
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries,
  persistCatalogEntries,
  trackingColumns
} from '../src/lib/server/catalog';
import { countAffectedEntries, removeChoiceValues } from '../src/lib/server/custom-fields';
import { enqueueFetchJobs } from '../src/lib/server/fetch-queue';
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
        await execMigrationFile(sql, 'drizzle/0015_explorer_field_availability.sql');
        await execMigrationFile(sql, 'drizzle/0016_explorer_display_presets.sql');
        await execMigrationFile(sql, 'drizzle/0017_custom_fields.sql');
        await execMigrationFile(sql, 'drizzle/0018_quick_spectrum.sql');
        await execMigrationFile(sql, 'drizzle/0019_server_hygiene_and_indexes.sql');
        await execMigrationFile(sql, 'drizzle/0020_drop_private_notes.sql');
        await execMigrationFile(sql, 'drizzle/0021_perf_indexes.sql');
        await execMigrationFile(sql, 'drizzle/0022_small_wildside.sql');
        await execMigrationFile(sql, 'drizzle/0023_solid_piledriver.sql');
        await execMigrationFile(sql, 'drizzle/0024_tiny_otto_octavius.sql');
        await execMigrationFile(sql, 'drizzle/0025_red_newton_destine.sql');
        await execMigrationFile(sql, 'drizzle/0026_amazing_darkhawk.sql');
        const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as {
          entries: { idx: number; tag: string }[];
        };
        for (const { tag } of journal.entries.filter((entry) => entry.idx > 26)) {
          await execMigrationFile(sql, `drizzle/${tag}.sql`);
        }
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

        const privateNotesTable = await sql`
          SELECT table_name FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'private_notes'
        `;
        expect(privateNotesTable).toHaveLength(0);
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
          hidden: false,
          status: 'in-progress',
          priority: 'high',
          rating: 8.5,
          favourite: true,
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

test.skipIf(!integration)(
  '0021 creates performance indexes and batched hydration/write helpers match PostgreSQL semantics',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        const db = drizzle(sql, {
          schema: { ...authSchema, ...mediaSchema, ...customFieldsSchema }
        });
        await migrate(db, { migrationsFolder: 'drizzle' });

        // 1. Verify expected indexes from 0021_perf_indexes.sql exist with exact definitions.
        const indexes = await sql<{ indexname: string; indexdef: string }[]>`
          SELECT indexname, indexdef
          FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'catalog_blocked_idx',
              'catalog_merge_aliases_entry_id_idx',
              'fetch_jobs_claim_idx',
              'fetch_jobs_running_lease_idx',
              'fetch_jobs_subject_id_idx'
            )
          ORDER BY indexname
        `;
        const byName = new Map(indexes.map((row) => [row.indexname, row.indexdef]));
        expect(byName.get('catalog_blocked_idx')).toContain('WHERE blocked');
        expect(byName.get('catalog_merge_aliases_entry_id_idx')).toContain('(entry_id)');
        expect(byName.get('fetch_jobs_claim_idx')).toContain(
          '(provider, status, priority DESC, next_attempt_at, created_at)'
        );
        expect(byName.get('fetch_jobs_running_lease_idx')).toContain(
          "(provider, leased_until) WHERE (status = 'running'::text)"
        );
        expect(byName.get('fetch_jobs_subject_id_idx')).toContain(
          '(subject_id) WHERE (subject_id IS NOT NULL)'
        );

        // 2. Verify hydrateCatalogEntries matches catalogEntryColumns output identically.
        const entryA = '11111111-1111-4111-8111-111111111111';
        const entryB = '22222222-2222-4222-8222-222222222222';
        const entryC = '33333333-3333-4333-8333-333333333333';
        await db.insert(catalog).values([
          {
            id: entryA,
            format: 'movie',
            title: 'Alpha',
            year: 2020,
            poster: 'https://image.tmdb.org/t/p/w500/a.jpg',
            overview: 'First.',
            classifications: ['sci-fi'],
            metadata: { runtime: 120 }
          },
          {
            id: entryB,
            format: 'movie',
            title: 'Beta',
            year: null,
            poster: null,
            overview: 'Second.',
            classifications: [],
            metadata: { runtime: null }
          },
          {
            id: entryC,
            format: 'series',
            title: 'Gamma',
            year: 2024,
            poster: null,
            overview: '',
            classifications: [],
            metadata: {}
          }
        ]);
        await db.insert(catalogReferences).values([
          { catalogId: entryA, provider: 'tmdb', mediaType: 'movie', externalId: '200' },
          { catalogId: entryA, provider: 'imdb', mediaType: 'movie', externalId: 'tt002' },
          { catalogId: entryA, provider: 'imdb', mediaType: 'movie', externalId: 'tt001' },
          { catalogId: entryC, provider: 'tmdb', mediaType: 'tv', externalId: '99' }
        ]);
        await db.insert(editions).values([
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            entryId: entryA,
            title: 'Director Cut',
            runtime: 145,
            pages: null,
            identifiers: ['ean:123']
          },
          {
            id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            entryId: entryA,
            title: 'Theatrical',
            runtime: null,
            pages: null,
            identifiers: null
          }
        ]);

        const sqlEntries = (await db
          .select(catalogEntryColumns)
          .from(catalog)
          .orderBy(asc(catalog.id))) as CatalogEntry[];
        const baseRows = await db.select(catalogBaseColumns).from(catalog).orderBy(asc(catalog.id));
        const hydratedFull = await hydrateCatalogEntries(db, baseRows, { fullTable: true });
        const hydratedSubset = await hydrateCatalogEntries(db, baseRows.slice(0, 2));

        expect(hydratedFull).toEqual(sqlEntries);
        expect(hydratedSubset).toEqual(sqlEntries.slice(0, 2));
        expect(hydratedFull[0].editions).toEqual([
          { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', title: 'Theatrical' },
          {
            id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            title: 'Director Cut',
            runtime: 145,
            identifiers: ['ean:123']
          }
        ]);
        expect(hydratedFull[1].references).toEqual([]);
        expect(hydratedFull[1].editions).toEqual([]);

        // 3. Verify bulk persistCatalogEntries updates rows, handles NULLs, bumps revision, adds refs.
        await persistCatalogEntries(db, [
          {
            kind: 'update',
            entry: {
              ...sqlEntries[0],
              title: 'Alpha Reloaded',
              year: null,
              poster: null,
              overview: 'Updated A',
              metadata: { runtime: 130 }
            } as CatalogEntry,
            addedReferences: [{ provider: 'tmdb', mediaType: 'movie', externalId: '201' }]
          },
          {
            kind: 'update',
            entry: {
              ...sqlEntries[1],
              title: 'Beta Reloaded',
              year: 2025,
              poster: 'https://image.tmdb.org/t/p/w500/b.jpg',
              overview: 'Updated B',
              metadata: { runtime: 95 }
            } as CatalogEntry
          }
        ]);
        const updatedRows = await db
          .select({
            id: catalog.id,
            title: catalog.title,
            year: catalog.year,
            poster: catalog.poster,
            overview: catalog.overview,
            metadata: catalog.metadata,
            revision: catalog.revision
          })
          .from(catalog)
          .orderBy(asc(catalog.id));
        expect(updatedRows[0]).toEqual({
          id: entryA,
          title: 'Alpha Reloaded',
          year: null,
          poster: null,
          overview: 'Updated A',
          metadata: { runtime: 130 },
          revision: 2
        });
        expect(updatedRows[1]).toEqual({
          id: entryB,
          title: 'Beta Reloaded',
          year: 2025,
          poster: 'https://image.tmdb.org/t/p/w500/b.jpg',
          overview: 'Updated B',
          metadata: { runtime: 95 },
          revision: 2
        });
        const refsAfterPersist = await db
          .select({ externalId: catalogReferences.externalId })
          .from(catalogReferences)
          .where(eq(catalogReferences.catalogId, entryA))
          .orderBy(asc(catalogReferences.externalId));
        expect(refsAfterPersist.map((r) => r.externalId)).toEqual(['200', '201', 'tt001', 'tt002']);

        // 4. Verify bulk enqueueFetchJobs handles dedupe, priority GREATEST, nextAttemptAt LEAST, and failed reset.
        const t1 = new Date('2026-06-01T12:00:00.000Z');
        const t2 = new Date('2026-06-01T10:00:00.000Z');
        const jobs = await enqueueFetchJobs(db, [
          {
            dedupeKey: 'tmdb:test:1',
            provider: 'tmdb',
            endpoint: 'tv-season',
            kind: 'tmdb.tv_season',
            subjectId: entryA,
            payload: { v: 1 },
            priority: 10,
            nextAttemptAt: t1
          },
          {
            dedupeKey: 'tmdb:test:1',
            provider: 'tmdb',
            endpoint: 'tv-season',
            kind: 'tmdb.tv_season',
            subjectId: entryA,
            payload: { v: 2 },
            priority: 50,
            nextAttemptAt: t2
          },
          {
            dedupeKey: 'tmdb:test:2',
            provider: 'tmdb',
            endpoint: 'tv-season',
            kind: 'tmdb.tv_season',
            subjectId: entryB,
            payload: { v: 3 },
            priority: 20,
            nextAttemptAt: t1
          }
        ]);
        expect(jobs).toHaveLength(3);
        expect(jobs[0].id).toBe(jobs[1].id);
        const storedJobs = await db.select().from(fetchJobs).orderBy(asc(fetchJobs.dedupeKey));
        expect(storedJobs).toHaveLength(2);
        expect(storedJobs[0]).toMatchObject({
          dedupeKey: 'tmdb:test:1',
          payload: { v: 2 },
          priority: 50,
          nextAttemptAt: t2,
          status: 'queued',
          generation: 1
        });
        await db
          .update(fetchJobs)
          .set({ status: 'failed', attempts: 3, lastError: 'boom' })
          .where(eq(fetchJobs.dedupeKey, 'tmdb:test:2'));
        await enqueueFetchJobs(db, [
          {
            dedupeKey: 'tmdb:test:1',
            provider: 'tmdb',
            endpoint: 'tv-season',
            kind: 'tmdb.tv_season',
            subjectId: entryA,
            payload: { v: 4 },
            priority: 10,
            nextAttemptAt: t1
          },
          {
            dedupeKey: 'tmdb:test:2',
            provider: 'tmdb',
            endpoint: 'tv-season',
            kind: 'tmdb.tv_season',
            subjectId: entryB,
            payload: { v: 5 },
            priority: 30,
            nextAttemptAt: t1
          }
        ]);
        const updatedJobs = await db.select().from(fetchJobs).orderBy(asc(fetchJobs.dedupeKey));
        expect(updatedJobs[0]).toMatchObject({
          priority: 50,
          nextAttemptAt: t2,
          payload: { v: 4 },
          generation: 1
        });
        expect(updatedJobs[1]).toMatchObject({
          status: 'queued',
          attempts: 0,
          lastError: null,
          generation: 2,
          priority: 30,
          payload: { v: 5 }
        });

        // 5. Verify bulk removeChoiceValues writes SQL NULL (not JSONB 'null') and preserves JSONB arrays.
        const userId = 'user-custom-bulk';
        const singleFieldId = '44444444-4444-4444-8444-444444444444';
        const multiFieldId = '55555555-5555-4555-8555-555555555555';
        const optKeep = '66666666-6666-4666-8666-666666666666';
        const optDrop = '77777777-7777-4777-8777-777777777777';
        await sql`
          INSERT INTO "user" ("id", "name", "email", "email_verified", "admin")
          VALUES (${userId}, 'Bulk', 'bulk@example.test', true, false)
        `;
        await db.insert(customFieldsSchema.customFieldDefinitions).values([
          {
            userId,
            id: singleFieldId,
            label: 'Single',
            type: 'single-choice',
            mediaTypes: null,
            currency: null,
            position: 0,
            version: 0
          },
          {
            userId,
            id: multiFieldId,
            label: 'Multi',
            type: 'multiple-choice',
            mediaTypes: null,
            currency: null,
            position: 1,
            version: 0
          }
        ]);
        await db.insert(customFieldsSchema.customFieldValues).values([
          { userId, entryId: entryA, fieldId: singleFieldId, value: optDrop, version: 1 },
          { userId, entryId: entryB, fieldId: singleFieldId, value: optKeep, version: 2 },
          {
            userId,
            entryId: entryA,
            fieldId: multiFieldId,
            value: [optKeep, optDrop],
            version: 1
          },
          { userId, entryId: entryB, fieldId: multiFieldId, value: [optDrop], version: 3 }
        ]);
        await db.transaction(async (tx) => {
          await removeChoiceValues(
            tx,
            userId,
            {
              id: singleFieldId,
              label: 'Single',
              type: 'single-choice',
              mediaTypes: null,
              version: 0,
              options: [
                { id: optKeep, label: 'Keep' },
                { id: optDrop, label: 'Drop' }
              ]
            },
            {
              id: singleFieldId,
              label: 'Single',
              type: 'single-choice',
              mediaTypes: null,
              version: 1,
              options: [{ id: optKeep, label: 'Keep' }]
            }
          );
          await removeChoiceValues(
            tx,
            userId,
            {
              id: multiFieldId,
              label: 'Multi',
              type: 'multiple-choice',
              mediaTypes: null,
              version: 0,
              options: [
                { id: optKeep, label: 'Keep' },
                { id: optDrop, label: 'Drop' }
              ]
            },
            {
              id: multiFieldId,
              label: 'Multi',
              type: 'multiple-choice',
              mediaTypes: null,
              version: 1,
              options: [{ id: optKeep, label: 'Keep' }]
            }
          );
          const counts = await countAffectedEntries(tx, userId);
          expect(counts.get(singleFieldId)).toBe(1);
          expect(counts.get(multiFieldId)).toBe(1);
        });
        const finalValues = await db
          .select()
          .from(customFieldsSchema.customFieldValues)
          .orderBy(
            asc(customFieldsSchema.customFieldValues.fieldId),
            asc(customFieldsSchema.customFieldValues.entryId)
          );
        expect(finalValues).toEqual([
          { userId, entryId: entryA, fieldId: singleFieldId, value: null, version: 2 },
          { userId, entryId: entryB, fieldId: singleFieldId, value: optKeep, version: 2 },
          { userId, entryId: entryA, fieldId: multiFieldId, value: [optKeep], version: 2 },
          { userId, entryId: entryB, fieldId: multiFieldId, value: null, version: 4 }
        ]);
      } finally {
        await sql.end();
      }
    });
  },
  20000
);

test.skipIf(!integration)(
  '0031 promotes per-explorer column aliases to explorer_field_overrides and strips them from explorer configs',
  async () => {
    await withDisposableDb(async (dbName) => {
      const sql = connectTo(dbName);
      try {
        const journal = JSON.parse(await readFile('drizzle/meta/_journal.json', 'utf8')) as {
          entries: { tag: string }[];
        };
        for (const entry of journal.entries) {
          if (entry.tag === '0031_explorer_field_aliases') break;
          await execMigrationFile(sql, `drizzle/${entry.tag}.sql`);
        }

        const userId = 'user-0031';
        const firstExplorerId = '11111111-1111-4111-8111-111111111111';
        const secondExplorerId = '22222222-2222-4222-8222-222222222222';
        const presetId = '33333333-3333-4333-8333-333333333333';

        await sql`
          INSERT INTO "user" ("id", "name", "email", "email_verified", "admin")
          VALUES (${userId}, 'Alias User', 'alias@example.test', true, false)
        `;
        await sql`
          INSERT INTO "explorer_field_overrides" ("user_id", "field_id", "enabled")
          VALUES (${userId}, 'rating', false)
        `;
        const firstWorking = {
          ...defaultExplorerDisplayConfig('table'),
          tableSettings: {
            columnOptions: {
              rating: { alias: '  Score  ', align: 'right' },
              status: { alias: 'State' }
            }
          }
        };
        const secondWorking = {
          ...defaultExplorerDisplayConfig('table'),
          tableSettings: {
            columnOptions: {
              rating: { alias: 'Stars' },
              priority: { alias: 'Urgency', pin: 'left' }
            }
          }
        };
        await sql`
          INSERT INTO "media_explorers" ("id", "user_id", "name", "position", "working", "version", "updated_at")
          VALUES
            (${firstExplorerId}, ${userId}, 'First', 1024, ${sql.json({ version: 5, query: defaultExplorerQueryConfig(), display: firstWorking })}, 1, '2026-12-20T00:00:00.000Z'),
            (${secondExplorerId}, ${userId}, 'Second', 2048, ${sql.json({ version: 5, query: defaultExplorerQueryConfig(), display: secondWorking })}, 1, '2026-12-20T00:00:00.000Z')
        `;
        await sql`
          INSERT INTO "explorer_presets" ("id", "user_id", "kind", "title", "title_key", "config")
          VALUES (${presetId}, ${userId}, 'display', 'Custom table', 'custom table', ${sql.json(firstWorking)})
        `;

        await execMigrationFile(sql, 'drizzle/0031_explorer_field_aliases.sql');

        const overrides = await sql`
          SELECT "field_id", "enabled", "alias"
          FROM "explorer_field_overrides"
          WHERE "user_id" = ${userId}
          ORDER BY "field_id"
        `;
        expect([...overrides]).toEqual([
          { field_id: 'priority', enabled: null, alias: 'Urgency' },
          { field_id: 'rating', enabled: false, alias: 'Score' },
          { field_id: 'status', enabled: null, alias: 'State' }
        ]);

        const explorers = await sql`
          SELECT "id", "working"
          FROM "media_explorers"
          WHERE "user_id" = ${userId}
          ORDER BY "position"
        `;
        expect(explorerWorkingSchema.parse(explorers[0].working).display.tableSettings).toEqual({
          columnOptions: { rating: { align: 'right' } }
        });
        expect(explorerWorkingSchema.parse(explorers[1].working).display.tableSettings).toEqual({
          columnOptions: { priority: { pin: 'left' } }
        });

        const [preset] = await sql`
          SELECT "config" FROM "explorer_presets" WHERE "id" = ${presetId}
        `;
        expect(explorerDisplayConfigSchema.parse(preset.config).tableSettings).toEqual({
          columnOptions: { rating: { align: 'right' } }
        });
      } finally {
        await sql.end();
      }
    });
  },
  20000
);
