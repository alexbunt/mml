import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogEntry } from '#lib/catalog.ts';
import { catalogEntryColumns } from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog } from '#lib/server/movie-schema.ts';
import { enqueueTmdbRefresh, tmdbRefreshStatus } from '#lib/server/tmdb-refresh-api.ts';
import { TMDB_MOVIE_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const POST: RequestHandler = async ({ params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) return Response.json({ message: 'Movie not found.' }, { status: 404 });
  const movieId = id.data.toLowerCase();
  const [row] = await db.select(catalogEntryColumns).from(catalog).where(eq(catalog.id, movieId));
  const entry = row as CatalogEntry | undefined;
  if (!entry || entry.format !== 'movie')
    return Response.json({ message: 'Movie not found.' }, { status: 404 });
  const ref = entry.references.find(
    (item) => item.provider === 'tmdb' && item.mediaType === 'movie'
  );
  const externalId = Number(ref?.externalId);
  if (!Number.isInteger(externalId) || externalId <= 0)
    return Response.json({ message: 'Movie is not linked to TMDB.' }, { status: 400 });

  return enqueueTmdbRefresh({
    dedupeKey: `tmdb:movie-refresh:${movieId}`,
    endpoint: 'movie-detail',
    kind: TMDB_MOVIE_REFRESH_KIND,
    subjectId: movieId,
    label: entry.title,
    payload: { movieId, tmdbMovieId: externalId }
  });
};

export const GET: RequestHandler = ({ params, url }) =>
  tmdbRefreshStatus(params.id, url.searchParams.get('jobId'), TMDB_MOVIE_REFRESH_KIND);
