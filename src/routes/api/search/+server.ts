import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { film, multiSearch, tmdb, tvSearch } from '#lib/server/tmdb.ts';

const formatSchema = z.enum(['all', 'movie', 'tv']);

export const GET: RequestHandler = async ({ url }) => {
  const q = url.searchParams.get('q')?.trim();
  if (!q || q.length > 200) return Response.json({ message: 'Enter a title.' }, { status: 400 });
  const format = formatSchema.safeParse(url.searchParams.get('format') ?? 'all');
  if (!format.success)
    return Response.json({ message: 'Invalid search format.' }, { status: 400 });

  const encoded = encodeURIComponent(q);
  if (format.data === 'movie') {
    const data = await tmdb('search/movie?query=' + encoded, z.object({ results: z.array(film) }));
    return Response.json(data.results);
  }
  if (format.data === 'tv') {
    const data = await tmdb('search/tv?query=' + encoded, z.object({ results: z.array(tvSearch) }));
    return Response.json(data.results);
  }
  const data = await tmdb('search/multi?query=' + encoded, multiSearch);
  return Response.json(data.results);
};
