import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { catalogEntrySchema, type CatalogEntry } from '#lib/catalog.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries,
  writeCatalogEntry
} from '#lib/server/catalog.ts';
import {
  createCatalogMembership,
  replayCatalogMembership
} from '#lib/server/catalog-membership.ts';
import { unblockedCatalogCondition } from '#lib/server/catalog-visibility.ts';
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
  const match = request.headers.get('If-None-Match');
  if (match) {
    const meta = await db
      .select({ id: catalog.id, revision: catalog.revision })
      .from(catalog)
      .where(unblockedCatalogCondition)
      .orderBy(catalog.id);
    const etag = catalogEtag(meta);
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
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
  return Response.json(entries, { headers: { etag } });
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
        entry: catalogEntryColumns,
        track: catalogMutations.collect,
        kind: catalogMutations.kind,
        payload: catalogMutations.payload
      })
      .from(catalogMutations)
      .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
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
      const entry = previous.entry as CatalogEntry;
      return { entry, library: await replayCatalogMembership(tx, userId, entry, previous.track) };
    }

    const { entry: proposed, track } = data;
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
