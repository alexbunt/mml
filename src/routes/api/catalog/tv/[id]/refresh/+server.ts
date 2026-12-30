import '#lib/server/providers.ts';
import { createCatalogRefreshHandlers } from '#lib/server/refresh-api.ts';
import { TMDB_TV_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const { POST, GET } = createCatalogRefreshHandlers({
  format: 'series',
  label: 'Series',
  kind: TMDB_TV_REFRESH_KIND
});
