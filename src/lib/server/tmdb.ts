import { z } from 'zod';
import {
  catalogCandidateSchema,
  posterPattern,
  type CatalogCandidate,
  type ProviderReference,
  type SeriesStatus
} from '../catalog';
import {
  DEFAULT_INTERACTIVE_TIMEOUT_MS,
  unwrapUpstreamResult,
  upstreamFetchJson,
  type UpstreamFetchResult
} from './upstream-fetch';
import type { RequestLane } from './upstream-limiter';

const isoDate = z.iso.date();

function parseYear(date: string | null | undefined): number | null {
  const year = Number(date?.slice(0, 4));
  return Number.isInteger(year) && year >= 1800 && year <= 9999 ? year : null;
}

function parseAirDate(date: string | null | undefined): string | null {
  if (!date) return null;
  const parsed = isoDate.safeParse(date);
  return parsed.success ? parsed.data : null;
}

function parsePoster(path: string | null | undefined): string | null {
  const poster = path ? 'https://image.tmdb.org/t/p/w500' + path : null;
  return poster && posterPattern.test(poster) ? poster : null;
}

export function mapTmdbSeriesStatus(status: string | null | undefined): SeriesStatus {
  switch (status) {
    case 'Returning Series':
    case 'In Production':
    case 'Planned':
    case 'Pilot':
      return 'ongoing';
    case 'Ended':
      return 'ended';
    case 'Canceled':
      return 'canceled';
    default:
      return 'unknown';
  }
}

export const film = z
  .object({
    id: z.int().positive(),
    title: z.string(),
    release_date: z.string().nullish(),
    overview: z.string().nullish(),
    poster_path: z.string().nullish(),
    runtime: z.int().nullish()
  })
  .transform((item): Extract<CatalogCandidate, { format: 'movie' }> => ({
    format: 'movie',
    title: item.title.trim().slice(0, 500),
    year: parseYear(item.release_date),
    overview: (item.overview ?? '').slice(0, 20000),
    metadata: {
      runtime: item.runtime && item.runtime > 0 && item.runtime <= 2147483647 ? item.runtime : null,
      releaseDate: parseAirDate(item.release_date)
    },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(item.id) }],
    poster: parsePoster(item.poster_path)
  }));

export const tvSearch = z
  .object({
    id: z.int().positive(),
    name: z.string(),
    first_air_date: z.string().nullish(),
    overview: z.string().nullish(),
    poster_path: z.string().nullish()
  })
  .transform((item): Extract<CatalogCandidate, { format: 'series' }> => ({
    format: 'series',
    title: item.name.trim().slice(0, 500),
    year: parseYear(item.first_air_date),
    overview: (item.overview ?? '').slice(0, 20000),
    metadata: { airDate: parseAirDate(item.first_air_date) },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'tv', externalId: String(item.id) }],
    poster: parsePoster(item.poster_path)
  }));

export function candidateResultsSchema<T extends CatalogCandidate>(schema: z.ZodType<T>) {
  return z.object({
    results: z
      .array(schema)
      .transform((items) => items.filter((item) => catalogCandidateSchema.safeParse(item).success))
  });
}

export const multiSearch = z.object({
  results: z
    .array(z.looseObject({ media_type: z.string() }))
    .transform((items, ctx): CatalogCandidate[] => {
      const out: CatalogCandidate[] = [];
      for (const item of items) {
        if (item.media_type === 'movie') {
          const parsed = film.safeParse(item);
          if (!parsed.success) {
            ctx.addIssue({ code: 'custom', message: 'Invalid movie result.' });
            return z.NEVER;
          }
          if (catalogCandidateSchema.safeParse(parsed.data).success) out.push(parsed.data);
        } else if (item.media_type === 'tv') {
          const parsed = tvSearch.safeParse(item);
          if (!parsed.success) {
            ctx.addIssue({ code: 'custom', message: 'Invalid TV result.' });
            return z.NEVER;
          }
          if (catalogCandidateSchema.safeParse(parsed.data).success) out.push(parsed.data);
        }
      }
      return out;
    })
});

const rawSeason = z.object({
  id: z.int().positive(),
  season_number: z.int(),
  name: z.string().nullish(),
  air_date: z.string().nullish(),
  episode_count: z.int().nullish(),
  overview: z.string().nullish(),
  poster_path: z.string().nullish()
});

type TmdbPart = {
  number: number;
  title: string;
  year: number | null;
  overview: string;
  poster: string | null;
  airDate: string | null;
  references: ProviderReference[];
};

export type TmdbSeasonDetail = TmdbPart & { episodeCount?: number };

export type TmdbSeriesDetail = {
  series: Extract<CatalogCandidate, { format: 'series' }>;
  seasons: TmdbSeasonDetail[];
};

const rawEpisode = z.object({
  id: z.int().positive(),
  episode_number: z.int(),
  name: z.string().nullish(),
  air_date: z.string().nullish(),
  runtime: z.int().nullish(),
  overview: z.string().nullish(),
  still_path: z.string().nullish()
});

export type TmdbEpisodeDetail = TmdbPart & { runtime: number | null };

export type TmdbSeasonEpisodesDetail = {
  seasonId: number;
  seasonNumber: number;
  episodes: TmdbEpisodeDetail[];
};

export const tvSeasonDetail = z
  .object({
    id: z.int().positive(),
    season_number: z.int().nonnegative(),
    episodes: z.array(rawEpisode)
  })
  .transform((item): TmdbSeasonEpisodesDetail => {
    const seen = new Set<number>();
    const episodes: TmdbEpisodeDetail[] = [];
    for (const episode of item.episodes) {
      if (episode.episode_number <= 0 || seen.has(episode.episode_number)) continue;
      seen.add(episode.episode_number);
      episodes.push({
        number: episode.episode_number,
        title: episode.name?.trim().slice(0, 500) || `Episode ${episode.episode_number}`,
        year: parseYear(episode.air_date),
        overview: (episode.overview ?? '').slice(0, 20000),
        poster: parsePoster(episode.still_path),
        runtime:
          episode.runtime && episode.runtime > 0 && episode.runtime <= 2147483647
            ? episode.runtime
            : null,
        airDate: parseAirDate(episode.air_date),
        references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: String(episode.id) }]
      });
    }
    episodes.sort((a, b) => a.number - b.number);
    return { seasonId: item.id, seasonNumber: item.season_number, episodes };
  })
  .refine(({ episodes }) => {
    const ids = episodes.map((episode) => episode.references[0].externalId);
    return new Set(ids).size === ids.length;
  });

export const tvSeriesDetail = z
  .object({
    id: z.int().positive(),
    name: z.string(),
    first_air_date: z.string().nullish(),
    overview: z.string().nullish(),
    poster_path: z.string().nullish(),
    status: z.string().nullish(),
    seasons: z.array(rawSeason)
  })
  .transform((item): TmdbSeriesDetail => {
    const seen = new Set<number>();
    const seasons: TmdbSeasonDetail[] = [];
    for (const season of item.seasons) {
      if (season.season_number < 0 || seen.has(season.season_number)) continue;
      seen.add(season.season_number);
      const airDate = parseAirDate(season.air_date);
      const count = season.episode_count;
      const episodeCount =
        typeof count === 'number' && count >= 0 && count <= 2147483647 ? count : undefined;
      seasons.push({
        number: season.season_number,
        title: season.name?.trim().slice(0, 500) || `Season ${season.season_number}`,
        year: parseYear(season.air_date),
        overview: (season.overview ?? '').slice(0, 20000),
        poster: parsePoster(season.poster_path),
        airDate,
        ...(episodeCount !== undefined ? { episodeCount } : {}),
        references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: String(season.id) }]
      });
    }
    seasons.sort((a, b) => a.number - b.number);
    return {
      series: {
        format: 'series',
        title: item.name.trim().slice(0, 500),
        year: parseYear(item.first_air_date),
        overview: (item.overview ?? '').slice(0, 20000),
        metadata: {
          seriesStatus: mapTmdbSeriesStatus(item.status),
          airDate: parseAirDate(item.first_air_date)
        },
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv', externalId: String(item.id) }],
        poster: parsePoster(item.poster_path)
      },
      seasons
    };
  });

export function tmdbMovieSchemaFor(tmdbMovieId: number) {
  return film.refine((value) =>
    value.references.some(
      (ref) =>
        ref.provider === 'tmdb' &&
        ref.mediaType === 'movie' &&
        ref.externalId === String(tmdbMovieId)
    )
  );
}

export function tmdbSeriesSchemaFor(tmdbSeriesId: number) {
  return tvSeriesDetail.refine((value) =>
    value.series.references.some(
      (ref) =>
        ref.provider === 'tmdb' && ref.mediaType === 'tv' && ref.externalId === String(tmdbSeriesId)
    )
  );
}

export function tmdbSeasonSchemaFor(
  season: { references: readonly ProviderReference[] },
  seasonNumber: number
) {
  return tvSeasonDetail.refine(
    (result) =>
      result.seasonNumber === seasonNumber &&
      season.references.some(
        (ref) =>
          ref.provider === 'tmdb' &&
          ref.mediaType === 'tv-season' &&
          ref.externalId === String(result.seasonId)
      )
  );
}

export type TmdbFetchResult<T> = UpstreamFetchResult<T>;

function tmdbEndpointGroup(path: string): string {
  if (path.startsWith('search/')) return 'search';
  if (/^tv\/\d+\/season\/\d+/.test(path)) return 'tv-season';
  if (path.startsWith('tv/')) return 'tv-detail';
  if (path.startsWith('movie/')) return 'movie-detail';
  return 'default';
}

export const TMDB_INTERACTIVE_TIMEOUT_MS = DEFAULT_INTERACTIVE_TIMEOUT_MS;

const tmdbMessages = {
  unavailable: 'TMDB is unavailable. Check the API token or try again later.',
  rateLimited: 'TMDB rate limit exceeded.',
  notFound: 'TMDB resource not found.',
  invalid: 'Unexpected TMDB data.'
} as const;

export async function tmdbSafe<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { lane?: RequestLane; endpoint?: string; promote?: AbortSignal }
): Promise<TmdbFetchResult<T>> {
  // SvelteKit's virtual env module doesn't exist when Bun imports the film parser directly.
  const { TMDB_TOKEN: token } = await import('$app/env/private');
  if (!token) {
    return {
      ok: false,
      kind: 'unconfigured',
      message: 'TMDB search is not configured. Add an entry manually or set TMDB_TOKEN.'
    };
  }
  return upstreamFetchJson({
    provider: 'tmdb',
    endpoint: options?.endpoint ?? tmdbEndpointGroup(path),
    url: 'https://api.themoviedb.org/3/' + path,
    schema,
    init: { headers: { Authorization: 'Bearer ' + token } },
    lane: options?.lane ?? 'interactive',
    promote: options?.promote,
    interactiveTimeoutMs: TMDB_INTERACTIVE_TIMEOUT_MS,
    messages: tmdbMessages
  });
}

export async function tmdb<T>(
  path: string,
  schema: z.ZodType<T>,
  options?: { lane?: RequestLane; endpoint?: string }
): Promise<T> {
  return unwrapUpstreamResult(await tmdbSafe(path, schema, options));
}
