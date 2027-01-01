import type { CatalogEntry } from './catalog';
import {
  statusLabels,
  today,
  type LibraryEntry,
  type Tracking,
  type TrackingStatus
} from './tracking';

export type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
export type SeriesEntry = Extract<CatalogEntry, { format: 'series' }>;
export type MediaEntry = MovieEntry | SeriesEntry;
export type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
export type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;

export type CatalogIndex = {
  byId: Map<string, CatalogEntry>;
  seasonsBySeries: Map<string, SeasonEntry[]>;
  episodesBySeason: Map<string, EpisodeEntry[]>;
  seriesWithNonTvParts: Set<string>;
};

export function buildCatalogIndex(catalog: readonly CatalogEntry[]): CatalogIndex {
  const byId = new Map<string, CatalogEntry>();
  const seasonsBySeries = new Map<string, SeasonEntry[]>();
  const episodesBySeason = new Map<string, EpisodeEntry[]>();
  const seriesWithNonTvParts = new Set<string>();

  for (const entry of catalog) {
    byId.set(entry.id, entry);
    if (entry.format === 'season') {
      const list = seasonsBySeries.get(entry.metadata.parentId) ?? [];
      list.push(entry);
      seasonsBySeries.set(entry.metadata.parentId, list);
    } else if (entry.format === 'episode') {
      const list = episodesBySeason.get(entry.metadata.parentId) ?? [];
      list.push(entry);
      episodesBySeason.set(entry.metadata.parentId, list);
    } else if (
      entry.format === 'volume' ||
      entry.format === 'chapter' ||
      entry.format === 'issue'
    ) {
      seriesWithNonTvParts.add(entry.metadata.parentId);
    }
  }
  return { byId, seasonsBySeries, episodesBySeason, seriesWithNonTvParts };
}

function tmdbExternalId(
  entry: Pick<CatalogEntry, 'format' | 'references'>,
  format: 'movie' | 'series',
  mediaType: 'movie' | 'tv'
): number | null {
  if (entry.format !== format) return null;
  const ref = entry.references.find((r) => r.provider === 'tmdb' && r.mediaType === mediaType);
  if (!ref) return null;
  const id = Number(ref.externalId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function tmdbMovieId(entry: Pick<CatalogEntry, 'format' | 'references'>): number | null {
  return tmdbExternalId(entry, 'movie', 'movie');
}

export function tmdbSeriesId(entry: Pick<CatalogEntry, 'format' | 'references'>): number | null {
  return tmdbExternalId(entry, 'series', 'tv');
}

export type RefreshableReferenceRule = {
  format: CatalogEntry['format'];
  provider: string;
  mediaType: string;
  validId?: (externalId: string) => boolean;
};

const positiveIntId = (externalId: string) => {
  const id = Number(externalId);
  return Number.isInteger(id) && id > 0;
};

export const refreshableReferenceRules: readonly RefreshableReferenceRule[] = [
  { format: 'movie', provider: 'tmdb', mediaType: 'movie', validId: positiveIntId },
  { format: 'series', provider: 'tmdb', mediaType: 'tv', validId: positiveIntId }
];

export function hasRefreshableReference(
  entry: Pick<CatalogEntry, 'format' | 'references'>
): boolean {
  return refreshableReferenceRules.some(
    (rule) =>
      rule.format === entry.format &&
      entry.references.some(
        (ref) =>
          ref.provider === rule.provider &&
          ref.mediaType === rule.mediaType &&
          (rule.validId ? rule.validId(ref.externalId) : ref.externalId.length > 0)
      )
  );
}

export function hasTmdbMediaReference(entry: MediaEntry): boolean {
  return (entry.format === 'movie' ? tmdbMovieId(entry) : tmdbSeriesId(entry)) !== null;
}

export function isMediaRefreshStale(entry: MediaEntry, now = Date.now()): boolean {
  if (!hasRefreshableReference(entry)) return false;
  const refreshed = entry.metadata.refreshedAt ? Date.parse(entry.metadata.refreshedAt) : NaN;
  const days =
    entry.format === 'series' &&
    entry.metadata.seriesStatus !== 'ended' &&
    entry.metadata.seriesStatus !== 'canceled'
      ? 1
      : 7;
  return !Number.isFinite(refreshed) || now - refreshed >= days * 24 * 60 * 60 * 1000;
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

export type SeriesRollup = {
  watched: number;
  total: number;
  next: EpisodeEntry | null;
  status: TrackingStatus | 'caught-up' | null;
  allWatched: boolean;
  complete: boolean;
};

export type SeriesRollupIndexes = {
  seasonsBySeries: ReadonlyMap<string, readonly SeasonEntry[]>;
  episodesBySeason: ReadonlyMap<string, readonly EpisodeEntry[]>;
  consumption: ReadonlyMap<string, Tracking>;
};

export function seriesSeasonCount(
  seriesId: string,
  index: Pick<CatalogIndex, 'seasonsBySeries'>
): number {
  let count = 0;
  for (const season of index.seasonsBySeries.get(seriesId) ?? []) {
    if (season.metadata.number > 0) count++;
  }
  return count;
}

export function seriesReleasedEpisodeCount(
  seriesId: string,
  index: Pick<CatalogIndex, 'seasonsBySeries' | 'episodesBySeason'>,
  currentDay = today()
): number {
  let total = 0;
  for (const season of index.seasonsBySeries.get(seriesId) ?? []) {
    if (season.metadata.number <= 0) continue;
    const seasonReleased = isReleased(season.metadata.airDate, currentDay);
    const episodes = index.episodesBySeason.get(season.id) ?? [];
    const loaded = season.metadata.loadedEpisodeNumbers;
    const seasonComplete =
      (loaded !== undefined
        ? seasonEpisodesLoaded(season, episodes)
        : !isTmdbSeason(season) && season.metadata.episodeCount !== undefined) &&
      (season.metadata.episodeCount === undefined ||
        episodes.length >= season.metadata.episodeCount);
    for (const episode of episodes) {
      if (isReleased(episode.metadata.airDate, currentDay)) total++;
    }
    if (seasonReleased && !seasonComplete && season.metadata.episodeCount !== undefined) {
      total += Math.max(0, season.metadata.episodeCount - episodes.length);
    }
  }
  return total;
}

export function seriesRollup(
  series: SeriesEntry,
  catalog: readonly CatalogEntry[],
  items: readonly LibraryEntry[],
  currentDay = today(),
  indexes?: SeriesRollupIndexes
): SeriesRollup {
  const seasons = indexes
    ? (indexes.seasonsBySeries.get(series.id) ?? []).filter((season) => season.metadata.number > 0)
    : catalog.filter(
        (entry): entry is SeasonEntry =>
          entry.format === 'season' &&
          entry.metadata.parentId === series.id &&
          entry.metadata.number > 0
      );
  let episodesBySeason: ReadonlyMap<string, readonly EpisodeEntry[]>;
  if (indexes) {
    episodesBySeason = indexes.episodesBySeason;
  } else {
    const map = new Map(seasons.map((season) => [season.id, [] as EpisodeEntry[]]));
    for (const entry of catalog) {
      if (entry.format === 'episode') map.get(entry.metadata.parentId)?.push(entry);
    }
    episodesBySeason = map;
  }
  const consumption =
    indexes?.consumption ?? new Map(items.map((item) => [item.entry.id, item.tracking]));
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
    const episodes = episodesBySeason.get(season.id) ?? [];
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

export function isTmdbSeason(entry: Pick<CatalogEntry, 'format' | 'references'>): boolean {
  return (
    entry.format === 'season' &&
    entry.references.some((r) => r.provider === 'tmdb' && r.mediaType === 'tv-season')
  );
}

export function seasonEpisodesLoaded(
  season: Pick<SeasonEntry, 'metadata'>,
  episodes: readonly Pick<EpisodeEntry, 'metadata' | 'references'>[]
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

export function partLabel(entry: CatalogEntry, byId: ReadonlyMap<string, CatalogEntry>): string {
  switch (entry.format) {
    case 'season':
      return entry.metadata.number === 0 ? 'Specials' : `Season ${entry.metadata.number}`;
    case 'episode': {
      const season = byId.get(entry.metadata.parentId);
      const seasonNo = season?.format === 'season' ? season.metadata.number : 0;
      const episodeNo = String(entry.metadata.number).padStart(2, '0');
      return seasonNo === 0
        ? `Special ${entry.metadata.number}`
        : `S${String(seasonNo).padStart(2, '0')}E${episodeNo}`;
    }
    case 'volume':
      return `Vol. ${entry.metadata.number}`;
    case 'chapter':
      return `Ch. ${entry.metadata.number}`;
    case 'issue':
      return `#${entry.metadata.number}`;
    default:
      return '';
  }
}

export function partContext(entry: CatalogEntry, byId: ReadonlyMap<string, CatalogEntry>): string {
  if (entry.format === 'season') {
    const series = byId.get(entry.metadata.parentId);
    const label = partLabel(entry, byId);
    return series ? `${series.title} · ${label}` : label;
  }
  if (entry.format === 'episode') {
    const season = byId.get(entry.metadata.parentId);
    const series = season?.format === 'season' ? byId.get(season.metadata.parentId) : undefined;
    const label = partLabel(entry, byId);
    return series ? `${series.title} · ${label}` : label;
  }
  if (entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue') {
    const parent = byId.get(entry.metadata.parentId);
    const label = partLabel(entry, byId);
    return parent ? `${parent.title} · ${label}` : label;
  }
  return '';
}

export function isEditableEntry(
  entry: CatalogEntry,
  seriesWithNonTvParts: ReadonlySet<string>
): boolean {
  return (
    entry.format === 'movie' ||
    entry.format === 'season' ||
    entry.format === 'episode' ||
    (entry.format === 'series' && !seriesWithNonTvParts.has(entry.id))
  );
}

export function displayStatus(
  entry: CatalogEntry,
  status: TrackingStatus | 'caught-up' | null | undefined
): string {
  if (!status) return '';
  if (status === 'caught-up') return 'Caught up';
  if (entry.format === 'series' || entry.format === 'season' || entry.format === 'episode') {
    return status === 'in-progress'
      ? 'Watching'
      : status === 'completed'
        ? 'Watched'
        : statusLabels(entry.format)[status];
  }
  return statusLabels(entry.format)[status];
}

export function hasActiveChildren(
  entry: CatalogEntry,
  catalog: readonly CatalogEntry[],
  statusOf: (entryId: string) => TrackingStatus | undefined
): boolean {
  const isActive = (status: TrackingStatus | undefined) =>
    status === 'completed' || status === 'in-progress';

  if (entry.format === 'season') {
    return catalog.some(
      (candidate) =>
        candidate.format === 'episode' &&
        candidate.metadata.parentId === entry.id &&
        isActive(statusOf(candidate.id))
    );
  }
  if (entry.format === 'volume') {
    return catalog.some(
      (candidate) =>
        (candidate.format === 'chapter' || candidate.format === 'issue') &&
        candidate.metadata.volumeId === entry.id &&
        isActive(statusOf(candidate.id))
    );
  }
  if (entry.format === 'series') {
    const regularSeasonIds = new Set<string>();
    for (const candidate of catalog) {
      if (
        candidate.format === 'season' &&
        candidate.metadata.parentId === entry.id &&
        candidate.metadata.number > 0
      ) {
        regularSeasonIds.add(candidate.id);
      }
    }
    for (const candidate of catalog) {
      if (
        candidate.format === 'episode' &&
        regularSeasonIds.has(candidate.metadata.parentId) &&
        isActive(statusOf(candidate.id))
      ) {
        return true;
      }
      if (
        (candidate.format === 'volume' ||
          candidate.format === 'chapter' ||
          candidate.format === 'issue') &&
        candidate.metadata.parentId === entry.id &&
        isActive(statusOf(candidate.id))
      ) {
        return true;
      }
    }
  }
  return false;
}

export function identifiableNext(
  series: SeriesEntry,
  next: EpisodeEntry | null,
  index: Pick<CatalogIndex, 'seasonsBySeries' | 'episodesBySeason'>
): EpisodeEntry | null {
  if (!next) return null;
  const seasons = index.seasonsBySeries.get(series.id) ?? [];
  for (const season of seasons) {
    if (season.metadata.number <= 0) continue;
    const episodes = index.episodesBySeason.get(season.id) ?? [];
    if (
      isTmdbSeason(season) &&
      !seasonEpisodesLoaded(season, episodes) &&
      episodes.every((episode) => episode.id !== next.id)
    ) {
      return null;
    }
  }
  return next;
}
