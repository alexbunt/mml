import type { CatalogEntry } from './catalog';
import {
  changeStatus,
  initialProgress,
  today,
  type Tracking
} from './tracking';

export type SeriesEntry = Extract<CatalogEntry, { format: 'series' }>;
export type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
export type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;

type TrackableEpisode = {
  entry: CatalogEntry;
  tracking: Pick<Tracking, 'status' | 'history' | 'progress'>;
};

export function isReleased(airDate: string | null | undefined, currentDay = today()): boolean {
  return airDate == null || airDate <= currentDay;
}

export function sortSeasons<T extends Pick<SeasonEntry, 'metadata'>>(seasons: readonly T[]): T[] {
  return [...seasons].sort((a, b) => a.metadata.number - b.metadata.number);
}

export function sortEpisodes<T extends Pick<EpisodeEntry, 'metadata'>>(
  episodes: readonly T[]
): T[] {
  return [...episodes].sort((a, b) => a.metadata.number - b.metadata.number);
}

export function releasedSeasonEpisodes<T extends Pick<EpisodeEntry, 'metadata'>>(
  episodes: readonly T[],
  currentDay = today(),
  upToNumber?: number
): T[] {
  return sortEpisodes(episodes).filter(
    (episode) =>
      isReleased(episode.metadata.airDate, currentDay) &&
      (upToNumber === undefined || episode.metadata.number <= upToNumber)
  );
}

export function tmdbSeriesId(entry: Pick<CatalogEntry, 'format' | 'references'>): number | null {
  if (entry.format !== 'series') return null;
  const ref = entry.references.find((r) => r.provider === 'tmdb' && r.mediaType === 'tv');
  if (!ref) return null;
  const id = Number(ref.externalId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function markEpisodeWatched(item: TrackableEpisode, currentDay = today()): void {
  changeStatus(item, 'completed', currentDay);
}

export function markEpisodeUnwatched(item: TrackableEpisode): void {
  item.tracking.status = 'backlog';
  item.tracking.progress = initialProgress(item.entry.format);
}

export function watchEpisodeAgain(item: TrackableEpisode, currentDay = today()): void {
  item.tracking.status = 'completed';
  if (item.entry.format === 'episode' && item.entry.metadata.runtime != null) {
    item.tracking.progress = { format: 'episode', minutes: item.entry.metadata.runtime };
  }
  item.tracking.history.push({ started: null, finished: currentDay });
}
