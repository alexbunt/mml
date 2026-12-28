import type { CatalogEntry } from './catalog';
import type { Tracking } from './tracking';

export function normalizeTrackingDraft(
  entry: CatalogEntry,
  tracking: Tracking,
  baseline: Tracking
) {
  if (
    (entry.format === 'movie' || entry.format === 'episode') &&
    (tracking.progress.format === 'movie' || tracking.progress.format === 'episode') &&
    tracking.status === 'completed' &&
    entry.metadata.runtime != null
  ) {
    tracking.progress.minutes = entry.metadata.runtime;
  }
  if (tracking.status === 'queued' && baseline.status !== 'queued') {
    tracking.queueOrder = Date.now();
  }
  const isPart = entry.format === 'season' || entry.format === 'episode';
  tracking.deleted = isPart ? (tracking.status === 'queued' ? false : baseline.deleted) : false;
}
