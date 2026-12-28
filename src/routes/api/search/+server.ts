import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { jsonError } from '#lib/server/api.ts';
import { candidateResultsSchema, film, multiSearch, tmdb, tvSearch } from '#lib/server/tmdb.ts';

const formatSchema = z.enum(['all', 'movie', 'tv']);
const movieResults = candidateResultsSchema(film);
const tvResults = candidateResultsSchema(tvSearch);

export const GET: RequestHandler = async ({ url }) => {
  const q = url.searchParams.get('q')?.trim();
  if (!q || q.length > 200) return jsonError('Enter a title.', 400);
  const format = formatSchema.safeParse(url.searchParams.get('format') ?? 'all');
  if (!format.success) return jsonError('Invalid search format.', 400);

  const encoded = encodeURIComponent(q);
  if (format.data === 'movie') {
    const data = await tmdb('search/movie?query=' + encoded, movieResults);
    return Response.json(data.results);
  }
  if (format.data === 'tv') {
    const data = await tmdb('search/tv?query=' + encoded, tvResults);
    return Response.json(data.results);
  }
  const data = await tmdb('search/multi?query=' + encoded, multiSearch);
  return Response.json(data.results);
};
