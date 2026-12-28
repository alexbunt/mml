import { tmdbMovieId } from '#lib/tv.ts';
import { createTmdbRefreshHandlers } from '#lib/server/tmdb-refresh-api.ts';
import { TMDB_MOVIE_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const { POST, GET } = createTmdbRefreshHandlers({
  format: 'movie',
  label: 'Movie',
  dedupePrefix: 'tmdb:movie-refresh',
  endpoint: 'movie-detail',
  kind: TMDB_MOVIE_REFRESH_KIND,
  externalId: tmdbMovieId,
  payload: (movieId, tmdbMovieId) => ({ movieId, tmdbMovieId })
});
