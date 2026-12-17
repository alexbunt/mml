import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { film, tmdb } from '#lib/server/tmdb.ts';

export const GET: RequestHandler = async ({ url }) => {
  const q = url.searchParams.get('q')?.trim();
  if (!q || q.length > 200) return Response.json({ message: 'Enter a title.' }, { status: 400 });
  const data = await tmdb(
    'search/movie?query=' + encodeURIComponent(q),
    z.object({ results: z.array(film) })
  );
  return Response.json(data.results);
};
