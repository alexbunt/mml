import { z } from 'zod';
import { catalogEntrySchema, fromMovieEntry, type CatalogEntry } from './catalog';
import { movieInputSchema, type Candidate, type Movie, type Status as LegacyStatus } from './movie';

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
export const progressSchema = z.discriminatedUnion('format', [movieProgressSchema]);

export const trackingSchema = z.strictObject({
  entryId: z.uuid(),
  version: z.int32().nonnegative(),
  deleted: z.boolean(),
  status: trackingStatusSchema,
  priority: prioritySchema,
  rating: z.number().min(1).max(10).multipleOf(0.5).nullable(),
  favourite: z.boolean(),
  notes: z.string().max(20000),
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

type FormatEntry = { format: string; metadata?: unknown };

function movieRuntime(entry: FormatEntry): number | null {
  if (entry.format !== 'movie' || !entry.metadata || typeof entry.metadata !== 'object')
    return null;
  const runtime = (entry.metadata as { runtime?: unknown }).runtime;
  return typeof runtime === 'number' ? runtime : null;
}

export function validateProgress(progress: unknown, entry: FormatEntry): string | null {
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
  const runtime = movieRuntime(entry);
  if (runtime !== null && parsed.data.minutes > runtime) {
    return 'Progress exceeds runtime.';
  }
  return null;
}

export const collectionEntrySchema = z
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

export type CollectionEntry = z.infer<typeof collectionEntrySchema>;

export const statuses = {
  backlog: 'Backlog',
  queued: 'Queued',
  watching: 'Watching',
  'on-hold': 'On hold',
  dropped: 'Dropped',
  completed: 'Watched'
};

export const movieStatusLabels: Record<TrackingStatus, string> = {
  backlog: 'Backlog',
  queued: 'Queued',
  'in-progress': 'Watching',
  'on-hold': 'On hold',
  dropped: 'Dropped',
  completed: 'Watched'
};

export function statusLabels(format: CatalogEntry['format']): Record<TrackingStatus, string> {
  switch (format) {
    case 'movie':
      return movieStatusLabels;
  }
}

export const priorities: Record<Priority, string> = {
  urgent: 'Urgent',
  high: 'High',
  normal: 'Normal',
  low: 'Low'
};

export function initialProgress(format: CatalogEntry['format']): Progress {
  switch (format) {
    case 'movie':
      return { format: 'movie', minutes: 0 };
  }
}

export function progressEquals(a: Progress, b: Progress): boolean {
  return a.format === b.format && a.minutes === b.minutes;
}

export function mapLegacyStatus(status: LegacyStatus): TrackingStatus {
  return status === 'watching' ? 'in-progress' : status;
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
    status: 'backlog',
    priority: 'normal',
    rating: null,
    favourite: false,
    notes: '',
    tags: [],
    progress: initialProgress(entry.format),
    queueOrder: order,
    history: [],
    updatedAt
  };
}

export function collectEntry(
  entry: CatalogEntry,
  order: number,
  updatedAt = new Date().toISOString()
): CollectionEntry {
  const valid = catalogEntrySchema.parse(entry);
  return {
    entry: valid,
    tracking: newTracking(valid, order, updatedAt)
  };
}

export function fromMovieTracking(movie: Movie): Tracking {
  const parsed = movieInputSchema.parse(movie);
  return trackingSchema.parse({
    entryId: parsed.id,
    version: parsed.version,
    deleted: parsed.deleted,
    status: mapLegacyStatus(parsed.status),
    priority: parsed.priority,
    rating: parsed.rating,
    favourite: parsed.favourite,
    notes: parsed.notes,
    tags: [...parsed.tags],
    progress: { format: 'movie', minutes: parsed.progress },
    queueOrder: parsed.queueOrder,
    history: parsed.history.map((item) => ({ ...item })),
    updatedAt: parsed.updatedAt
  });
}

export function fromMovie(movie: Movie): CollectionEntry {
  const parsed = movieInputSchema.parse(movie);
  const entry = fromMovieEntry({
    id: parsed.id,
    title: parsed.title,
    year: parsed.year,
    tmdbId: parsed.tmdbId,
    poster: parsed.poster,
    overview: parsed.overview,
    runtime: parsed.runtime
  });
  return collectionEntrySchema.parse({
    entry,
    tracking: fromMovieTracking(parsed)
  });
}

export function newMovie(data: Candidate, order: number): Movie {
  return {
    ...data,
    id: crypto.randomUUID(),
    version: 0,
    status: 'backlog',
    deleted: false,
    priority: 'normal',
    progress: 0,
    favourite: false,
    rating: null,
    notes: '',
    tags: [],
    queueOrder: order,
    history: [],
    updatedAt: new Date().toISOString()
  };
}

type StatusTransitionTarget = {
  status: TrackingStatus;
  history: HistoryEntry[];
};

type TrackableEntry = {
  entry: FormatEntry;
  tracking: { status: TrackingStatus; history: HistoryEntry[]; progress: unknown };
};

function applyStatusTransition(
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

export function changeStatus(movie: Movie, status: LegacyStatus, today: string): void;
export function changeStatus(item: TrackableEntry, status: TrackingStatus, today: string): void;
export function changeStatus(
  target: Movie | TrackableEntry,
  status: LegacyStatus | TrackingStatus,
  today: string
) {
  if ('tracking' in target) {
    const { entry, tracking } = target;
    applyStatusTransition(tracking, status as TrackingStatus, today, {
      reset() {
        if (entry.format === 'movie') tracking.progress = initialProgress('movie');
      },
      complete() {
        const runtime = movieRuntime(entry);
        if (runtime !== null) tracking.progress = { format: 'movie', minutes: runtime };
      }
    });
    return;
  }

  if (target.status === status) return;
  const state: StatusTransitionTarget = {
    status: mapLegacyStatus(target.status),
    history: target.history
  };
  applyStatusTransition(state, mapLegacyStatus(status as LegacyStatus), today, {
    reset() {
      target.progress = 0;
    },
    complete() {
      if (target.runtime) target.progress = target.runtime;
    }
  });
  target.status = status as LegacyStatus;
}

export function today() {
  const date = new Date();
  return new Date(+date - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

type OrderedQueueItem = { id: string; queueOrder: number };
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
  return [...items].sort(
    (a, b) => queueOrderOf(a) - queueOrderOf(b) || queueId(a).localeCompare(queueId(b))
  );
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

export function reorderCollectionQueue<T extends QueueEntry>(
  entries: Iterable<T>,
  entryId: string,
  step: -1 | 1
): T[] {
  const queue = selectQueue(entries);
  const index = queue.findIndex((item) => item.entry.id === entryId);
  return index === -1 ? [] : reorderQueue(queue, index, step);
}

export function comparePending(
  a: Pick<Tracking, 'deleted' | 'updatedAt'>,
  b: Pick<Tracking, 'deleted' | 'updatedAt'>
) {
  return (
    Number(b.deleted) - Number(a.deleted) ||
    (a.updatedAt > b.updatedAt ? 1 : a.updatedAt < b.updatedAt ? -1 : 0)
  );
}
