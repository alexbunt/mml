import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#lib/server/db.ts';
import { catalog, movies } from '#lib/server/movie-schema.ts';
import { movieColumns, trackingValues } from '#lib/server/catalog.ts';
import { movieInputSchema } from '#lib/movie.ts';

export const GET: RequestHandler = async ({ locals, request }) => {
  const match = request.headers.get('If-None-Match');
  if (match) {
    const [meta] = await db
      .select({
        etag: sql<string>`'W/"' || count(*) || '-' || coalesce(sum(${movies.version}), 0) || '"'`
      })
      .from(movies)
      .where(eq(movies.userId, locals.user!.id));
    if (meta && match === meta.etag)
      return new Response(null, { status: 304, headers: { etag: meta.etag } });
  }
  const rows = await db
    .select(movieColumns)
    .from(movies)
    .innerJoin(catalog, eq(catalog.id, movies.id))
    .where(eq(movies.userId, locals.user!.id));
  const etag = `W/"${rows.length}-${rows.reduce((sum, row) => sum + row.version, 0)}"`;
  return Response.json(rows, { headers: { etag } });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = movieInputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const movie = input.data;
  const mutationId = keyHeader.data.toLowerCase();
  const key = and(eq(movies.userId, userId), eq(movies.id, movie.id));
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ lastMutationId: movies.lastMutationId, movie: movieColumns })
      .from(movies)
      .innerJoin(catalog, eq(catalog.id, movies.id))
      .where(key)
      .for('update', { of: movies });
    if (!current) return Response.json({ message: 'Movie not found.' }, { status: 404 });

    const version = movie.version + 1;
    if (current.lastMutationId === mutationId && current.movie.version === version)
      return Response.json(current.movie);
    if (current.movie.deleted || current.movie.version !== movie.version)
      return Response.json(current.movie, { status: 409 });
    if (current.movie.runtime !== null && movie.progress > current.movie.runtime)
      return Response.json({ message: 'Progress exceeds runtime.' }, { status: 400 });

    const tracking = { ...trackingValues(movie), version };
    await tx
      .update(movies)
      .set({ ...tracking, lastMutationId: mutationId })
      .where(key);
    return Response.json({ ...current.movie, ...tracking });
  });
};
