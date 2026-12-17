import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, getTableColumns, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#lib/server/db.ts';
import { movies } from '#lib/server/movie-schema.ts';
import { movieSchema } from '#lib/movie.ts';

const { userId, lastMutationId, ...fields } = getTableColumns(movies);

export const GET: RequestHandler = async ({ locals, request }) => {
  const match = request.headers.get('If-None-Match');
  if (match) {
    const [meta] = await db
      .select({
        etag: sql<string>`'W/"' || count(*) || '-' || coalesce(sum(${movies.version}), 0) || '"'`
      })
      .from(movies)
      .where(eq(userId, locals.user!.id));
    if (meta && match === meta.etag)
      return new Response(null, { status: 304, headers: { etag: meta.etag } });
  }
  const rows = await db.select(fields).from(movies).where(eq(userId, locals.user!.id));
  const etag = `W/"${rows.length}-${rows.reduce((sum, row) => sum + row.version, 0)}"`;
  return Response.json(rows, { headers: { etag } });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = movieSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const movie = input.data;
  const key = and(eq(movies.userId, userId), eq(movies.id, movie.id));
  const next = { ...movie, version: movie.version + 1, lastMutationId: keyHeader.data };
  try {
    const result =
      movie.version === 0
        ? await db
            .insert(movies)
            .values({ ...next, userId })
            .onConflictDoNothing()
            .returning(fields)
        : await db
            .update(movies)
            .set(next)
            .where(and(key, eq(movies.version, movie.version)))
            .returning(fields);
    if (result.length) return Response.json(result[0]);
    const [current] = await db.select({ lastMutationId, movie: fields }).from(movies).where(key);
    if (current) {
      // A lost acknowledgement is safe to replay only until another edit wins.
      const replay =
        current.lastMutationId === keyHeader.data && current.movie.version === next.version;
      return Response.json(current.movie, { status: replay ? 200 : 409 });
    }
    if (movie.version > 0) return Response.json({ message: 'Movie not found.' }, { status: 404 });
  } catch (e) {
    const code =
      (e as { code?: string; cause?: { code?: string } }).cause?.code ??
      (e as { code?: string }).code;
    if (code !== '23505') throw e;
  }
  return Response.json({ message: 'Movie already in your library.' }, { status: 422 });
};
