import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogEntry } from '#lib/catalog.ts';
import { newTracking, type LibraryEntry } from '#lib/tracking.ts';
import {
  catalogEntryColumns,
  importTmdbTvSeries,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, catalogMutations, fetchJobs, tracking } from '#lib/server/movie-schema.ts';
import { kickFetchQueue } from '#lib/server/fetch-queue.ts';
import '#lib/server/tmdb-season-handler.ts';
import { tmdb, tvSeriesDetail } from '#lib/server/tmdb.ts';

const importSchema = z.strictObject({
  tmdbId: z.int().positive(),
  track: z.boolean()
});

type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = importSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const mutationId = keyHeader.data.toLowerCase();

  // Check if this mutation was already acknowledged before hitting TMDB.
  const [already] = await db
    .select({ entryId: catalogMutations.entryId })
    .from(catalogMutations)
    .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));
  const detail = already ? null : await tmdb('tv/' + input.data.tmdbId, tvSeriesDetail);

  const result = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${mutationId}`}, 0))`
    );
    const [previous] = await tx
      .select({ entry: catalogEntryColumns, track: catalogMutations.collect })
      .from(catalogMutations)
      .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
      .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

    if (previous) {
      const entry = previous.entry as CatalogEntry;
      const seasons = (await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(and(eq(catalog.parentId, entry.id), eq(catalog.format, 'season')))) as SeasonEntry[];
      seasons.sort((a, b) => a.metadata.number - b.metadata.number);
      if (!previous.track) return { entry, seasons, library: null };
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tracking:${userId}`}, 0))`
      );
      const [row] = await tx
        .select(trackingColumns)
        .from(tracking)
        .where(
          and(
            eq(tracking.userId, userId),
            eq(tracking.entryId, entry.id),
            eq(tracking.deleted, false)
          )
        );
      return {
        entry,
        seasons,
        library: row ? ({ entry, tracking: row } satisfies LibraryEntry) : null
      };
    }

    const freshDetail = detail ?? (await tmdb('tv/' + input.data.tmdbId, tvSeriesDetail));
    const imported = await importTmdbTvSeries(tx, freshDetail, new Date().toISOString());
    if ('status' in imported) return imported;
    const { entry, seasons } = imported;

    await tx
      .insert(catalogMutations)
      .values({ userId, id: mutationId, entryId: entry.id, collect: input.data.track });
    if (!input.data.track) return { entry, seasons, library: null };

    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`tracking:${userId}`}, 0))`
    );
    const initial = trackingValues(newTracking(entry, Date.now()));
    const [tracked] = await tx
      .insert(tracking)
      .values({ ...initial, userId, entryId: entry.id, version: 1 })
      .onConflictDoUpdate({
        target: [tracking.userId, tracking.entryId],
        set: {
          deleted: false,
          queueOrder: sql`case when ${tracking.status} = 'queued' then (
            select coalesce(max(q.queue_order), 0) + 1
            from tracking q
            where q.user_id = ${userId} and q.deleted = false and q.status = 'queued'
          ) else ${tracking.queueOrder} end`,
          version: sql`${tracking.version} + 1`,
          lastMutationId: null
        },
        setWhere: eq(tracking.deleted, true)
      })
      .returning(trackingColumns);
    if (tracked) {
      return {
        entry,
        seasons,
        library: { entry, tracking: tracked } satisfies LibraryEntry
      };
    }

    const [existing] = await tx
      .select(trackingColumns)
      .from(tracking)
      .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id)));
    return {
      entry,
      seasons,
      library: { entry, tracking: existing } satisfies LibraryEntry
    };
  });

  if ('status' in result) {
    return Response.json({ message: result.message }, { status: result.status });
  }
  const [queueMeta] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(fetchJobs)
    .where(
      and(eq(fetchJobs.parentId, result.entry.id), inArray(fetchJobs.status, ['queued', 'running']))
    );
  const queued = queueMeta?.count ?? 0;
  if (queued > 0) kickFetchQueue('tmdb');
  return Response.json({ ...result, queued });
};
