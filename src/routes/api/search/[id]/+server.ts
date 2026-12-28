import { error, type RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { film, tmdb, tvSeriesDetail } from '#lib/server/tmdb.ts';

const formatSchema = z.enum(['movie', 'tv']);

export const GET: RequestHandler = async ({ params, url }) => {
  if (!params.id || !/^[1-9]\d*$/.test(params.id)) error(400, 'Invalid TMDB ID.');
  const tmdbId = Number(params.id);
  if (!Number.isSafeInteger(tmdbId) || tmdbId > 2147483647) error(400, 'Invalid TMDB ID.');
  const format = formatSchema.safeParse(url?.searchParams.get('format') ?? 'movie');
  if (!format.success) error(400, 'Invalid media format.');
  if (format.data === 'tv') {
    return Response.json(await tmdb('tv/' + tmdbId, tvSeriesDetail));
  }
  return Response.json(await tmdb('movie/' + tmdbId, film));
};
