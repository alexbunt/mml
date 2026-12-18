import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogEntry } from '#lib/catalog.ts';
import { tmdbSeriesId } from '#lib/tv.ts';
import { catalogEntryColumns } from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog } from '#lib/server/movie-schema.ts';
import { enqueueTmdbRefresh, tmdbRefreshStatus } from '#lib/server/tmdb-refresh-api.ts';
import { TMDB_TV_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const POST: RequestHandler = async ({ params }) => {
  const id = z.uuid().safeParse(params.id);
  if (!id.success) return Response.json({ message: 'Series not found.' }, { status: 404 });
  const seriesId = id.data.toLowerCase();
  const [row] = await db.select(catalogEntryColumns).from(catalog).where(eq(catalog.id, seriesId));
  const entry = row as CatalogEntry | undefined;
  if (!entry || entry.format !== 'series')
    return Response.json({ message: 'Series not found.' }, { status: 404 });
  const externalId = tmdbSeriesId(entry);
  if (!externalId)
    return Response.json({ message: 'Series is not linked to TMDB.' }, { status: 400 });

  return enqueueTmdbRefresh({
    dedupeKey: `tmdb:tv-refresh:${seriesId}`,
    endpoint: 'tv-detail',
    kind: TMDB_TV_REFRESH_KIND,
    subjectId: seriesId,
    label: entry.title,
    payload: { seriesId, tmdbSeriesId: externalId }
  });
};

export const GET: RequestHandler = ({ params, url }) =>
  tmdbRefreshStatus(params.id, url.searchParams.get('jobId'), TMDB_TV_REFRESH_KIND);
