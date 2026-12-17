import { error } from '@sveltejs/kit';
import { z } from 'zod';
import type { CatalogCandidate } from '../catalog';
import { posterPattern } from '../movie';

export const film = z
  .object({
    id: z.int().positive(),
    title: z.string(),
    release_date: z.string().nullish(),
    overview: z.string().nullish(),
    poster_path: z.string().nullish(),
    runtime: z.int().nullish()
  })
  .transform((item): CatalogCandidate => {
    const year = Number(item.release_date?.slice(0, 4));
    const poster = item.poster_path ? 'https://image.tmdb.org/t/p/w500' + item.poster_path : null;
    return {
      format: 'movie',
      title: item.title.trim().slice(0, 500),
      year: Number.isInteger(year) && year >= 1800 && year <= 9999 ? year : null,
      overview: (item.overview ?? '').slice(0, 20000),
      metadata: {
        runtime:
          item.runtime && item.runtime > 0 && item.runtime <= 2147483647 ? item.runtime : null
      },
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(item.id) }],
      poster: poster && posterPattern.test(poster) ? poster : null
    };
  });

export async function tmdb<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  // SvelteKit's virtual env module doesn't exist when Bun imports the film parser directly.
  const { TMDB_TOKEN: token } = await import('$app/env/private');
  if (!token) error(503, 'TMDB search is not configured. Add a movie manually or set TMDB_TOKEN.');
  const response = await fetch('https://api.themoviedb.org/3/' + path, {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(8000)
  }).catch(() => null);
  if (!response?.ok) error(502, 'TMDB is unavailable. Check the API token or try again later.');
  const raw = await response.json().catch(() => null);
  const data = schema.safeParse(raw);
  if (!data.success) error(502, 'Unexpected TMDB data.');
  return data.data;
}
