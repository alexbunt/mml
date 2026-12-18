import type { CatalogEntry } from './catalog';
import { today } from './tracking';

export type SeriesEntry = Extract<CatalogEntry, { format: 'series' }>;
export type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
export type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;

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

export function hasTmdbEpisodes(
  episodes: readonly Pick<CatalogEntry, 'format' | 'references'>[]
): boolean {
  return episodes.some(
    (ep) =>
      ep.format === 'episode' &&
      ep.references.some((r) => r.provider === 'tmdb' && r.mediaType === 'tv-episode')
  );
}
