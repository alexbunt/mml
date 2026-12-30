import { error } from '@sveltejs/kit';
import { tmdbMovieId, tmdbSeriesId } from '../tv';
import { registerMediaProvider } from './media-providers';
import { candidateResultsSchema, film, multiSearch, tmdb, tvSearch, tvSeriesDetail } from './tmdb';
import { TMDB_MOVIE_REFRESH_KIND, TMDB_TV_REFRESH_KIND } from './tmdb-refresh-handler';

const movieResults = candidateResultsSchema(film);
const tvResults = candidateResultsSchema(tvSearch);

function parseTmdbId(raw: string): number {
  if (!raw || !/^[1-9]\d*$/.test(raw)) error(400, 'Invalid TMDB ID.');
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id > 2147483647) error(400, 'Invalid TMDB ID.');
  return id;
}

registerMediaProvider({
  id: 'tmdb',
  supportedFormats: ['movie', 'tv'],
  async search(query, format) {
    const encoded = encodeURIComponent(query);
    if (format === 'movie') {
      const data = await tmdb('search/movie?query=' + encoded, movieResults);
      return data.results;
    }
    if (format === 'tv') {
      const data = await tmdb('search/tv?query=' + encoded, tvResults);
      return data.results;
    }
    const data = await tmdb('search/multi?query=' + encoded, multiSearch);
    return data.results;
  },
  async fetchDetail(externalId, format) {
    const tmdbId = parseTmdbId(externalId);
    if (format === 'tv') {
      return tmdb('tv/' + tmdbId, tvSeriesDetail);
    }
    return tmdb('movie/' + tmdbId, film);
  },
  resolveRefresh(entry) {
    if (entry.format === 'movie') {
      const externalId = tmdbMovieId(entry);
      if (!externalId) return null;
      return {
        dedupeKey: `tmdb:movie-refresh:${entry.id}`,
        provider: 'tmdb',
        endpoint: 'movie-detail',
        kind: TMDB_MOVIE_REFRESH_KIND,
        label: entry.title,
        payload: { movieId: entry.id, tmdbMovieId: externalId }
      };
    }
    if (entry.format === 'series') {
      const externalId = tmdbSeriesId(entry);
      if (!externalId) return null;
      return {
        dedupeKey: `tmdb:tv-refresh:${entry.id}`,
        provider: 'tmdb',
        endpoint: 'tv-detail',
        kind: TMDB_TV_REFRESH_KIND,
        label: entry.title,
        payload: { seriesId: entry.id, tmdbSeriesId: externalId }
      };
    }
    return null;
  }
});
