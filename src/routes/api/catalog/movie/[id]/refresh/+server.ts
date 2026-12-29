import '#lib/server/providers.ts';
import { createCatalogRefreshHandlers } from '#lib/server/refresh-api.ts';
import { TMDB_MOVIE_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const { POST, GET } = createCatalogRefreshHandlers({
  format: 'movie',
  label: 'Movie',
  kind: TMDB_MOVIE_REFRESH_KIND
});
