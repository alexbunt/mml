import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { mergeConflictMessage, movieIdentity, reconcileCatalogIdentity } from '#lib/catalog.ts';
import { catalogEntrySchema } from '#lib/movie.ts';
import { newMovie } from '#lib/tracking.ts';
import { trackingColumns, trackingValues } from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, catalogMutations, movies } from '#lib/server/movie-schema.ts';

const additionSchema = z.strictObject({ entry: catalogEntrySchema, collect: z.boolean() });
const catalogEtag = (size: number) => `W/"catalog-${size}"`;

export const GET: RequestHandler = async ({ request }) => {
  const match = request.headers.get('If-None-Match');
  // Catalog entries are immutable and never deleted; adding one always changes the count.
  if (match) {
    const etag = catalogEtag(await db.$count(catalog));
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
  }
  const entries = await db.select().from(catalog);
  return Response.json(entries, { headers: { etag: catalogEtag(entries.length) } });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = additionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const mutationId = keyHeader.data.toLowerCase();
  const result = await db.transaction(async (tx) => {
    // Serialize replays of the same action without retaining a copy of personal Tracking.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${mutationId}`}, 0))`
    );
    const [previous] = await tx
      .select({ entry: catalog, collect: catalogMutations.collect })
      .from(catalogMutations)
      .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
      .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

    if (previous) {
      const { entry, collect } = previous;
      if (!collect) return { entry, movie: null };
      const [movie] = await tx
        .select(trackingColumns)
        .from(movies)
        .where(and(eq(movies.userId, userId), eq(movies.id, entry.id), eq(movies.deleted, false)));
      return { entry, movie: movie ? { ...entry, ...movie } : null };
    }

    const { entry: proposed, collect } = input.data;
    proposed.id = proposed.id.toLowerCase();
    let [entry] = await tx.insert(catalog).values(proposed).onConflictDoNothing().returning();
    if (!entry) {
      const sameId = eq(catalog.id, proposed.id);
      // Read in a fresh statement so a concurrent insert that won the conflict is visible.
      const claims = await tx
        .select()
        .from(catalog)
        .where(proposed.tmdbId === null ? sameId : or(sameId, eq(catalog.tmdbId, proposed.tmdbId)));
      const match = reconcileCatalogIdentity(movieIdentity(proposed), claims, movieIdentity);
      if (match.kind === 'conflict') return null;
      if (match.kind === 'new') throw new Error('A conflicting Catalog entry was not found.');
      entry = match.entry;
    }
    await tx
      .insert(catalogMutations)
      .values({ userId, id: mutationId, entryId: entry.id, collect });
    if (!collect) return { entry, movie: null };

    const tracking = trackingValues(newMovie(entry, Date.now()));
    const [collected] = await tx
      .insert(movies)
      .values({ ...tracking, userId, id: entry.id, version: 1 })
      .onConflictDoUpdate({
        target: [movies.userId, movies.id],
        set: { ...tracking, version: sql`${movies.version} + 1`, lastMutationId: null },
        setWhere: eq(movies.deleted, true)
      })
      .returning(trackingColumns);
    if (collected) return { entry, movie: { ...entry, ...collected } };

    // Conflict with an active membership: leave Tracking untouched.
    const [movie] = await tx
      .select(trackingColumns)
      .from(movies)
      .where(and(eq(movies.userId, userId), eq(movies.id, entry.id)));
    return { entry, movie: { ...entry, ...movie } };
  });
  return result === null
    ? Response.json({ message: mergeConflictMessage }, { status: 409 })
    : Response.json(result);
};
