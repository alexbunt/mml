import type { CatalogEntry } from './catalog';
import { today, type LibraryEntry, type TrackingStatus } from './tracking';

export type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
export type SeriesEntry = Extract<CatalogEntry, { format: 'series' }>;
export type MediaEntry = MovieEntry | SeriesEntry;
export type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
export type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;

export function hasTmdbMediaReference(entry: MediaEntry): boolean {
  return (entry.format === 'movie' ? tmdbMovieId(entry) : tmdbSeriesId(entry)) !== null;
}

export function isMediaRefreshStale(entry: MediaEntry, now = Date.now()): boolean {
  if (!hasTmdbMediaReference(entry)) return false;
  const refreshed = entry.metadata.refreshedAt ? Date.parse(entry.metadata.refreshedAt) : NaN;
  const days =
    entry.format === 'series' &&
    entry.metadata.seriesStatus !== 'ended' &&
    entry.metadata.seriesStatus !== 'canceled'
      ? 1
      : 7;
  return !Number.isFinite(refreshed) || now - refreshed >= days * 24 * 60 * 60 * 1000;
}

export function tmdbMovieId(entry: Pick<CatalogEntry, 'format' | 'references'>): number | null {
  if (entry.format !== 'movie') return null;
  const ref = entry.references.find((r) => r.provider === 'tmdb' && r.mediaType === 'movie');
  if (!ref) return null;
  const id = Number(ref.externalId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function isReleased(airDate: string | null | undefined, currentDay = today()): boolean {
  return airDate == null || airDate <= currentDay;
}

export function sortParts<T extends { metadata: { number: number } }>(parts: readonly T[]): T[] {
  return [...parts].sort((a, b) => a.metadata.number - b.metadata.number);
}

export function releasedSeasonEpisodes<T extends Pick<EpisodeEntry, 'metadata'>>(
  episodes: readonly T[],
  currentDay = today(),
  upToNumber?: number
): T[] {
  return sortParts(episodes).filter(
    (episode) =>
      isReleased(episode.metadata.airDate, currentDay) &&
      (upToNumber === undefined || episode.metadata.number <= upToNumber)
  );
}

export function seriesRollup(
  series: SeriesEntry,
  catalog: readonly CatalogEntry[],
  items: readonly LibraryEntry[],
  currentDay = today()
): {
  watched: number;
  total: number;
  next: EpisodeEntry | null;
  status: TrackingStatus | 'caught-up' | null;
  allWatched: boolean;
  complete: boolean;
} {
  const seasons = catalog.filter(
    (entry): entry is SeasonEntry =>
      entry.format === 'season' &&
      entry.metadata.parentId === series.id &&
      entry.metadata.number > 0
  );
  const episodesBySeason = new Map(seasons.map((season) => [season.id, [] as EpisodeEntry[]]));
  for (const entry of catalog) {
    if (entry.format === 'episode') episodesBySeason.get(entry.metadata.parentId)?.push(entry);
  }
  const consumption = new Map(items.map((item) => [item.entry.id, item.tracking]));
  const parentRow = consumption.get(series.id);
  const parentStatus = parentRow && !parentRow.deleted ? parentRow.status : null;
  let watched = 0;
  let total = 0;
  let complete = seasons.length > 0;
  let active = false;
  let hasUpcoming = false;
  let next: EpisodeEntry | null = null;
  let nextSeason = Infinity;
  let incompleteSeason = Infinity;
  let missingEpisode = Infinity;

  for (const season of seasons) {
    const seasonReleased = isReleased(season.metadata.airDate, currentDay);
    if (!seasonReleased) hasUpcoming = true;
    const episodes = episodesBySeason.get(season.id)!;
    const loaded = season.metadata.loadedEpisodeNumbers;
    const seasonComplete =
      (loaded !== undefined
        ? seasonEpisodesLoaded(season, episodes)
        : !isTmdbSeason(season) && season.metadata.episodeCount !== undefined) &&
      (season.metadata.episodeCount === undefined ||
        episodes.length >= season.metadata.episodeCount);
    if (seasonReleased && !seasonComplete) {
      complete = false;
      if (season.metadata.number < incompleteSeason) {
        incompleteSeason = season.metadata.number;
        const numbers = new Set(episodes.map((entry) => entry.metadata.number));
        missingEpisode = 1;
        while (numbers.has(missingEpisode)) missingEpisode++;
      }
    }
    let released = 0;
    for (const episode of episodes) {
      if (!isReleased(episode.metadata.airDate, currentDay)) {
        hasUpcoming = true;
        continue;
      }
      released++;
      const status = consumption.get(episode.id)?.status;
      if (status === 'completed') {
        watched++;
        active = true;
      } else {
        if (status === 'in-progress') active = true;
        if (
          season.metadata.number < nextSeason ||
          (season.metadata.number === nextSeason &&
            (next === null || episode.metadata.number < next.metadata.number))
        ) {
          next = episode;
          nextSeason = season.metadata.number;
        }
      }
    }
    total += released;
    if (seasonReleased && !seasonComplete && season.metadata.episodeCount !== undefined) {
      total += Math.max(0, season.metadata.episodeCount - episodes.length);
    }
  }

  const finished = complete && total > 0 && watched === total;
  const seriesStatus = series.metadata.seriesStatus;
  const status =
    parentStatus === 'on-hold' || parentStatus === 'dropped' || parentStatus === 'completed'
      ? parentStatus
      : active
        ? (seriesStatus === 'ongoing' ||
            seriesStatus === 'unknown' ||
            seriesStatus === undefined) &&
          finished
          ? 'caught-up'
          : 'in-progress'
        : parentStatus;

  return {
    watched,
    total,
    next:
      nextSeason < incompleteSeason ||
      (nextSeason === incompleteSeason && next !== null && next.metadata.number < missingEpisode)
        ? next
        : null,
    status,
    allWatched:
      (seriesStatus === 'ended' || seriesStatus === 'canceled') && finished && !hasUpcoming,
    complete
  };
}

export function tmdbSeriesId(entry: Pick<CatalogEntry, 'format' | 'references'>): number | null {
  if (entry.format !== 'series') return null;
  const ref = entry.references.find((r) => r.provider === 'tmdb' && r.mediaType === 'tv');
  if (!ref) return null;
  const id = Number(ref.externalId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function isTmdbSeason(entry: Pick<CatalogEntry, 'format' | 'references'>): boolean {
  return (
    entry.format === 'season' &&
    entry.references.some((r) => r.provider === 'tmdb' && r.mediaType === 'tv-season')
  );
}

export function seasonEpisodesLoaded(
  season: SeasonEntry,
  episodes: readonly EpisodeEntry[]
): boolean {
  // A Tracking pull can deliver a season and only some of its imported episodes.
  const loaded = season.metadata.loadedEpisodeNumbers;
  if (!loaded || episodes.length < loaded.length) return false;
  if (!loaded.length) return true;
  const missing = new Set(loaded);
  for (const episode of episodes) {
    if (episode.references.some((r) => r.provider === 'tmdb' && r.mediaType === 'tv-episode')) {
      missing.delete(episode.metadata.number);
    }
  }
  return !missing.size;
}
