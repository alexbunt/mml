import { tmdbSeriesId } from '#lib/tv.ts';
import { createTmdbRefreshHandlers } from '#lib/server/tmdb-refresh-api.ts';
import { TMDB_TV_REFRESH_KIND } from '#lib/server/tmdb-refresh-handler.ts';

export const { POST, GET } = createTmdbRefreshHandlers({
  format: 'series',
  label: 'Series',
  dedupePrefix: 'tmdb:tv-refresh',
  endpoint: 'tv-detail',
  kind: TMDB_TV_REFRESH_KIND,
  externalId: tmdbSeriesId,
  payload: (seriesId, tmdbSeriesId) => ({ seriesId, tmdbSeriesId })
});
