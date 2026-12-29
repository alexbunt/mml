import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { catalogEntrySchema, isPart, partId, type CatalogEntry } from '#lib/catalog.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries,
  lockCatalogClaims,
  writeCatalogEntry
} from '#lib/server/catalog.ts';
import {
  createCatalogMembership,
  replayCatalogMembership
} from '#lib/server/catalog-membership.ts';
import {
  isAccessibleInAncestors,
  lockCatalogAncestors,
  unblockedCatalogCondition
} from '#lib/server/catalog-visibility.ts';
import { isCandidateBlocked } from '#lib/server/candidate-blocks.ts';
import { catalogSeenAt, removedSince } from '#lib/server/catalog-removal.ts';
import { db, lockAdvisory } from '#lib/server/db.ts';
import { catalog, catalogMutations } from '#lib/server/movie-schema.ts';
import { enqueueTmdbMetadata } from '#lib/server/tmdb-metadata.ts';
import { tmdbMovieId, tmdbSeriesId } from '#lib/tv.ts';

const additionSchema = z.strictObject({ entry: catalogEntrySchema, track: z.boolean() });

function catalogEtag(rows: readonly { id: string; revision: number }[]) {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(`${row.id}:${row.revision}\n`);
  return `W/"catalog-${hash.digest('hex')}"`;
}

export const GET: RequestHandler = async ({ request }) => {
  const [snapshot] = await db.execute<{ seenAt: string }>(sql`
    select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "seenAt"
  `);
  const headers = { 'X-MML-Catalog-Seen-At': snapshot.seenAt };
  const match = request.headers.get('If-None-Match');
  if (match) {
    const meta = await db
      .select({ id: catalog.id, revision: catalog.revision })
      .from(catalog)
      .where(unblockedCatalogCondition)
      .orderBy(catalog.id);
    const etag = catalogEtag(meta);
    if (match === etag) return new Response(null, { status: 304, headers: { etag, ...headers } });
  }
  const rows = await db
    .select({ entry: catalogBaseColumns, revision: catalog.revision })
    .from(catalog)
    .where(unblockedCatalogCondition)
    .orderBy(catalog.id);
  const entries = await hydrateCatalogEntries(
    db,
    rows.map((row) => row.entry),
    { fullTable: true }
  );
  const etag = catalogEtag(rows.map((row) => ({ id: row.entry.id, revision: row.revision })));
  return Response.json(entries, { headers: { etag, ...headers } });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const parsed = await parseIdempotentBody(request, additionSchema);
  if (!parsed.ok) return parsed.response;
  const { key: mutationId, data, payload } = parsed;

  const result = await db.transaction(async (tx) => {
    // Serialize replays of the same action without retaining a copy of personal Tracking.
    await lockAdvisory(tx, `${userId}:${mutationId}`);
    const [previous] = await tx
      .select({
        entryId: catalogMutations.entryId,
        track: catalogMutations.collect,
        kind: catalogMutations.kind,
        payload: catalogMutations.payload
      })
      .from(catalogMutations)
      .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

    if (previous) {
      if (
        (previous.kind && previous.kind !== 'catalog') ||
        (previous.payload && previous.payload !== payload)
      )
        return {
          message: 'Mutation ID already used for a different operation.',
          status: 409
        } as const;
      const ancestors = await lockCatalogAncestors(tx, [previous.entryId]);
      if (!ancestors.has(previous.entryId))
        return { message: 'Entry not found.', status: 404 } as const;
      if (!isAccessibleInAncestors(previous.entryId, ancestors))
        return { message: 'Catalog entry is blocked.', status: 409 } as const;
      const [saved] = await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, previous.entryId));
      if (!saved) return { message: 'Entry not found.', status: 404 } as const;
      const entry = saved as CatalogEntry;
      return { entry, library: await replayCatalogMembership(tx, userId, entry, previous.track) };
    }

    const { entry: proposed, track } = data;
    const id = isPart(proposed)
      ? await partId(proposed.metadata.parentId, proposed.format, proposed.metadata.number)
      : proposed.id;
    await lockCatalogClaims(tx, [id, proposed.id], proposed.references);
    if (await isCandidateBlocked(tx, proposed))
      return { message: 'Catalog candidate is blocked.', status: 409 } as const;
    if (await removedSince(tx, [id, proposed.id], proposed.references, catalogSeenAt(request)))
      return { message: 'Catalog entry was removed. Refresh and try again.', status: 409 } as const;
    const written = await writeCatalogEntry(tx, proposed);
    if ('message' in written) return written;
    const { entry } = written;

    await tx.insert(catalogMutations).values({
      userId,
      id: mutationId,
      entryId: entry.id,
      collect: track,
      kind: 'catalog',
      payload
    });
    return { entry, library: await createCatalogMembership(tx, userId, entry, track) };
  });
  if ('message' in result && result.message !== undefined)
    return jsonError(result.message, result.status);

  const entry = result.entry;
  const format = entry.format === 'movie' ? 'movie' : entry.format === 'series' ? 'tv' : null;
  const tmdbId =
    format === 'movie' ? tmdbMovieId(entry) : format === 'tv' ? tmdbSeriesId(entry) : null;
  if (format && tmdbId) {
    try {
      await enqueueTmdbMetadata(db, { entryId: entry.id, format, tmdbId, label: entry.title });
    } catch (error) {
      console.error('Could not schedule TMDB metadata import:', error);
    }
  }
  return Response.json(result);
};
