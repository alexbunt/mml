import { z } from 'zod';
import { catalogEntrySchema, isPart, type CatalogEntry } from './catalog';

const day = z.iso.date().nullable();

export const trackingStatusSchema = z.enum([
  'backlog',
  'queued',
  'in-progress',
  'on-hold',
  'dropped',
  'completed'
]);
export const prioritySchema = z.enum(['low', 'normal', 'high', 'urgent']);
export const historyEntrySchema = z
  .strictObject({ started: day, finished: day })
  .refine(
    ({ started, finished }) => !started || !finished || started <= finished,
    'Finish date must not precede start date.'
  );
export const historySchema = z.array(historyEntrySchema).max(1000);

export const movieProgressSchema = z.strictObject({
  format: z.literal('movie'),
  minutes: z.int32().nonnegative()
});
export const progressSchema = z.discriminatedUnion('format', [
  movieProgressSchema,
  movieProgressSchema.extend({ format: z.literal('episode') }),
  z.strictObject({
    format: z.literal(['volume', 'chapter', 'issue']),
    pages: z.int32().nonnegative()
  }),
  z.strictObject({
    format: z.literal(['series', 'season']),
    percentage: z.number().min(0).max(100)
  })
]);

export const trackingSchema = z.strictObject({
  entryId: z.uuid().toLowerCase(),
  version: z.int32().nonnegative(),
  deleted: z.boolean(),
  hidden: z.boolean(),
  status: trackingStatusSchema,
  priority: prioritySchema,
  rating: z.number().min(1).max(10).multipleOf(0.5).nullable(),
  favourite: z.boolean(),
  review: z.string().max(20000),
  tags: z.array(z.string().trim().min(1).max(80)).max(100),
  progress: progressSchema,
  queueOrder: z.number(),
  history: historySchema,
  updatedAt: z.iso.datetime()
});

export type TrackingStatus = z.infer<typeof trackingStatusSchema>;
export type Priority = z.infer<typeof prioritySchema>;
export type HistoryEntry = z.infer<typeof historyEntrySchema>;
export type MovieProgress = z.infer<typeof movieProgressSchema>;
export type Progress = z.infer<typeof progressSchema>;
export type Tracking = z.infer<typeof trackingSchema>;

export function progressBound(entry: CatalogEntry): number | null {
  switch (entry.format) {
    case 'series':
    case 'season':
      return 100;
    case 'movie':
    case 'episode':
      return entry.metadata.runtime ?? null;
    case 'volume':
    case 'chapter':
    case 'issue':
      return entry.metadata.pages ?? null;
  }
}

export function progressValue(progress: Progress): number {
  if ('minutes' in progress) return progress.minutes;
  if ('pages' in progress) return progress.pages;
  return progress.percentage;
}

export function validateProgress(progress: unknown, entry: CatalogEntry): string | null {
  if (
    !progress ||
    typeof progress !== 'object' ||
    !('format' in progress) ||
    typeof progress.format !== 'string'
  ) {
    return 'Invalid progress payload.';
  }
  if (progress.format !== entry.format) {
    return 'Progress format does not match Catalog entry format.';
  }
  const parsed = progressSchema.safeParse(progress);
  if (!parsed.success) return parsed.error.issues[0].message;
  const bound = progressBound(entry);
  if (!('percentage' in parsed.data) && bound !== null && progressValue(parsed.data) > bound) {
    return 'minutes' in parsed.data ? 'Progress exceeds runtime.' : 'Progress exceeds page count.';
  }
  return null;
}

export const libraryEntrySchema = z
  .strictObject({
    entry: catalogEntrySchema,
    tracking: trackingSchema
  })
  .superRefine(({ entry, tracking }, ctx) => {
    if (tracking.entryId !== entry.id) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracking', 'entryId'],
        message: 'Tracking entryId must match Catalog entry id.'
      });
    }
    const error = validateProgress(tracking.progress, entry);
    if (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['tracking', 'progress'],
        message: error
      });
    }
  });

export type LibraryEntry = z.infer<typeof libraryEntrySchema>;

function libraryRoot(
  entry: CatalogEntry,
  catalog: ReadonlyMap<string, CatalogEntry>,
  aliases?: ReadonlyMap<string, string>
): CatalogEntry {
  const canonical = aliases?.get(entry.id);
  if (canonical) entry = catalog.get(canonical) ?? entry;
  if (!isPart(entry)) return entry;
  const parent = catalog.get(entry.metadata.parentId);
  if (entry.format === 'episode') {
    if (parent?.format !== 'season') return entry;
    const series = catalog.get(parent.metadata.parentId);
    return series?.format === 'series' ? series : parent;
  }
  return parent?.format === 'series' ? parent : entry;
}

export function groupLibrary(
  items: readonly LibraryEntry[],
  catalog: readonly CatalogEntry[] | ReadonlyMap<string, CatalogEntry>,
  aliases?: ReadonlyMap<string, string>
): { root: CatalogEntry; items: LibraryEntry[] }[] {
  if (!items.length) return [];
  let entries: ReadonlyMap<string, CatalogEntry>;
  if ('get' in catalog) {
    entries = catalog;
  } else {
    const combined = new Map<string, CatalogEntry>();
    for (const item of items) combined.set(item.entry.id, item.entry);
    for (const entry of catalog) combined.set(entry.id, entry);
    entries = combined;
  }

  const seen = new Set<string>();
  const groups = new Map<string, { root: CatalogEntry; items: LibraryEntry[] }>();
  for (const item of items) {
    if (item.tracking.deleted || seen.has(item.entry.id)) continue;
    seen.add(item.entry.id);
    const root = libraryRoot(item.entry, entries, aliases);
    const group = groups.get(root.id);
    if (group) group.items.push(item);
    else groups.set(root.id, { root, items: [item] });
  }
  return [...groups.values()];
}

export const movieStatusLabels: Record<TrackingStatus, string> = {
  backlog: 'Backlog',
  queued: 'Queued',
  'in-progress': 'Watching',
  'on-hold': 'On hold',
  dropped: 'Dropped',
  completed: 'Watched'
};

export const genericStatusLabels: Record<TrackingStatus, string> = {
  ...movieStatusLabels,
  'in-progress': 'In progress',
  completed: 'Completed'
};

export function statusLabels(format: CatalogEntry['format']): Record<TrackingStatus, string> {
  return format === 'movie' ? movieStatusLabels : genericStatusLabels;
}

export const priorities: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  normal: 'Normal',
  low: 'Low'
};

export function formatRatingStars(rating: number | null | undefined): string {
  if (rating == null) return '';
  return `${rating / 2}`;
}

export function progressAt(format: CatalogEntry['format'], value: number): Progress {
  switch (format) {
    case 'movie':
      return { format, minutes: value };
    case 'episode':
      return { format, minutes: value };
    case 'volume':
    case 'chapter':
    case 'issue':
      return { format, pages: value };
    case 'series':
    case 'season':
      return { format, percentage: value };
  }
}

export function initialProgress(format: CatalogEntry['format']): Progress {
  return progressAt(format, 0);
}

export function progressEquals(a: Progress, b: Progress): boolean {
  return a.format === b.format && progressValue(a) === progressValue(b);
}

export function normalizeTrackingDraft(
  entry: CatalogEntry,
  tracking: Tracking,
  baseline: Tracking
) {
  if (tracking.status === 'completed') {
    const bound = progressBound(entry);
    if (bound !== null && entry.format !== 'series' && entry.format !== 'season') {
      tracking.progress = progressAt(entry.format, bound);
    }
  }
  if (tracking.status === 'queued' && baseline.status !== 'queued') {
    tracking.queueOrder = Date.now();
  }
  tracking.deleted = isPart(entry)
    ? tracking.status === 'queued'
      ? false
      : baseline.deleted
    : false;
}

export function newTracking(
  entry: Pick<CatalogEntry, 'id' | 'format'>,
  order: number,
  updatedAt = new Date().toISOString()
): Tracking {
  return {
    entryId: entry.id,
    version: 0,
    deleted: false,
    hidden: false,
    status: 'backlog',
    priority: 'normal',
    rating: null,
    favourite: false,
    review: '',
    tags: [],
    progress: initialProgress(entry.format),
    queueOrder: order,
    history: [],
    updatedAt
  };
}

export function trackEntry(
  entry: CatalogEntry,
  order: number,
  updatedAt = new Date().toISOString()
): LibraryEntry {
  const valid = catalogEntrySchema.parse(entry);
  return {
    entry: valid,
    tracking: newTracking(valid, order, updatedAt)
  };
}

export type StatusTransitionTarget = {
  status: TrackingStatus;
  history: HistoryEntry[];
};

export type TrackableEntry = {
  entry: CatalogEntry;
  tracking: Pick<Tracking, 'status' | 'history' | 'progress'>;
};

export function applyStatusTransition(
  target: StatusTransitionTarget,
  status: TrackingStatus,
  today: string,
  hooks: { reset(): void; complete(): void }
) {
  if (target.status === status) return;
  const last = target.history.at(-1);
  if (status === 'in-progress' && (!last || last.finished)) {
    target.history.push({ started: today, finished: null });
    if (last?.finished) hooks.reset();
  }
  if (status === 'completed') {
    if (last && !last.finished) last.finished = today;
    else target.history.push({ started: null, finished: today });
    hooks.complete();
  }
  target.status = status;
}

export function changeStatus(item: TrackableEntry, status: TrackingStatus, today: string): void {
  const { entry, tracking } = item;
  if (entry.format === 'episode' && tracking.status === 'completed' && status === 'backlog') {
    tracking.progress = initialProgress(entry.format);
  }
  applyStatusTransition(tracking, status, today, {
    reset() {
      tracking.progress = initialProgress(entry.format);
    },
    complete() {
      const bound = progressBound(entry);
      if (bound !== null) tracking.progress = progressAt(entry.format, bound);
    }
  });
}

export function markEpisodeWatched(item: TrackableEntry, currentDay = today()): void {
  changeStatus(item, 'completed', currentDay);
}

export function markEpisodeUnwatched(item: TrackableEntry): void {
  changeStatus(item, 'backlog', today());
}

export function watchEpisodeAgain(item: TrackableEntry, currentDay = today()): void {
  if (item.tracking.status !== 'completed') {
    changeStatus(item, 'completed', currentDay);
    return;
  }
  const bound = progressBound(item.entry);
  if (bound !== null) item.tracking.progress = progressAt(item.entry.format, bound);
  item.tracking.history.push({ started: null, finished: currentDay });
}

export function today() {
  const date = new Date();
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export type OrderedQueueItem = { id: string; queueOrder: number };
export type QueueEntry = {
  entry: { id: string };
  tracking: { deleted: boolean; status: TrackingStatus; queueOrder: number };
};

function queueId(item: OrderedQueueItem | QueueEntry): string {
  return 'tracking' in item ? item.entry.id : item.id;
}

function queueOrderOf(item: OrderedQueueItem | QueueEntry): number {
  return 'tracking' in item ? item.tracking.queueOrder : item.queueOrder;
}

function withQueueOrder<T extends OrderedQueueItem | QueueEntry>(item: T, queueOrder: number): T {
  return 'tracking' in item
    ? ({ ...item, tracking: { ...item.tracking, queueOrder } } as T)
    : ({ ...item, queueOrder } as T);
}

export function sortQueue<T extends OrderedQueueItem | QueueEntry>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const order = queueOrderOf(a) - queueOrderOf(b);
    if (order) return order;
    const aId = queueId(a);
    const bId = queueId(b);
    return aId < bId ? -1 : aId > bId ? 1 : 0;
  });
}

export function selectQueue<T extends QueueEntry>(
  items: Iterable<T>,
  filter?: (item: T) => boolean
): T[] {
  const unique = new Map<string, T>();
  for (const item of items) {
    if (item.tracking.deleted || item.tracking.status !== 'queued') continue;
    if (unique.has(item.entry.id)) continue;
    if (filter && !filter(item)) continue;
    unique.set(item.entry.id, item);
  }
  return sortQueue([...unique.values()]);
}

export function queuePosition<T extends OrderedQueueItem | QueueEntry>(
  queue: readonly T[],
  index: number,
  step: -1 | 1
) {
  const adjacent = queueOrderOf(queue[index + step]);
  const other = queue[index + 2 * step];
  return other === undefined ? adjacent + step : (adjacent + queueOrderOf(other)) / 2;
}

export function reorderQueue<T extends OrderedQueueItem | QueueEntry>(
  queue: readonly T[],
  index: number,
  step: -1 | 1
): T[] {
  const target = index + step;
  if (index < 0 || target < 0 || index >= queue.length || target >= queue.length) return [];
  const adjacent = queueOrderOf(queue[target]);
  const otherItem = queue[index + 2 * step];
  const other = otherItem === undefined ? undefined : queueOrderOf(otherItem);
  const next = queuePosition(queue, index, step);
  const fits =
    step > 0
      ? next > adjacent && (other === undefined || next < other)
      : next < adjacent && (other === undefined || next > other);
  if (fits) return [withQueueOrder(queue[index], next)];
  const reordered = [...queue];
  [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
  return reordered.flatMap((item, i) => {
    const queueOrder = (i + 1) * 1024;
    return queueOrderOf(item) === queueOrder ? [] : [withQueueOrder(item, queueOrder)];
  });
}

export function reorderLibraryQueue<T extends QueueEntry>(
  entries: Iterable<T>,
  entryId: string,
  step: -1 | 1
): T[] {
  const queue = selectQueue(entries);
  const index = queue.findIndex((item) => item.entry.id === entryId);
  return index === -1 ? [] : reorderQueue(queue, index, step);
}
