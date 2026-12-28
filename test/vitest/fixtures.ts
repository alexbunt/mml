import type { CatalogEntry } from '../../src/lib/catalog';
import { trackEntry, type LibraryEntry, type Tracking } from '../../src/lib/tracking';

type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;

export function makeLibraryEntry(
  entryOverrides: Partial<MovieEntry> = {},
  trackingOverrides: Partial<Tracking> = {}
): LibraryEntry {
  const entry: MovieEntry = {
    id: crypto.randomUUID(),
    format: 'movie',
    title: 'Untitled',
    year: 2020,
    poster: null,
    overview: '',
    metadata: { runtime: 100 },
    classifications: [],
    references: [],
    ...entryOverrides
  };
  const base = trackEntry(entry, 1024);
  return {
    entry,
    tracking: { ...base.tracking, version: 1, ...trackingOverrides }
  };
}
