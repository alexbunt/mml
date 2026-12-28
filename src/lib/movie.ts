import { z } from 'zod';
import {
  catalogMovieSchema,
  catalogOverview,
  catalogPoster,
  catalogRuntime,
  catalogTitle,
  catalogYear,
  posterPattern,
  providerReferenceKey,
  type CatalogIdentity,
  type ProviderReference
} from './catalog';
import {
  applyStatusTransition,
  historySchema,
  libraryEntrySchema,
  prioritySchema,
  trackingSchema,
  type LibraryEntry,
  type StatusTransitionTarget,
  type Tracking,
  type TrackingStatus
} from './tracking';

export { posterPattern };

const statusSchema = z.enum(['backlog', 'queued', 'watching', 'on-hold', 'dropped', 'completed']);

export const catalogEntrySchema = z.strictObject({
  id: z.uuid(),
  title: catalogTitle,
  year: catalogYear,
  tmdbId: z.int32().positive().nullable(),
  poster: catalogPoster,
  overview: catalogOverview,
  runtime: catalogRuntime
});

export const movieInputSchema = z.strictObject({
  ...catalogEntrySchema.shape,
  version: z.int32().nonnegative(),
  deleted: z.boolean(),
  status: statusSchema,
  priority: prioritySchema,
  rating: z.number().min(1).max(10).multipleOf(0.5).nullable(),
  favourite: z.boolean(),
  notes: z.string().max(20000),
  tags: z.array(z.string().trim().min(1).max(80)).max(100),
  progress: z.int32().nonnegative(),
  queueOrder: z.number(),
  history: historySchema,
  updatedAt: z.iso.datetime()
});

export const movieSchema = movieInputSchema.refine(
  ({ runtime, progress }) => runtime === null || progress <= runtime,
  { path: ['progress'], message: 'Progress exceeds runtime.' }
);

export type Movie = z.infer<typeof movieSchema>;
export type Candidate = Pick<
  Movie,
  'title' | 'year' | 'tmdbId' | 'poster' | 'overview' | 'runtime'
>;
export type CatalogEntry = Candidate & { id: string };
export type Status = z.infer<typeof statusSchema>;
export type Priority = z.infer<typeof prioritySchema>;

export const statuses = {
  backlog: 'Backlog',
  queued: 'Queued',
  watching: 'Watching',
  'on-hold': 'On hold',
  dropped: 'Dropped',
  completed: 'Watched'
};

export function mapLegacyStatus(status: Status): TrackingStatus {
  return status === 'watching' ? 'in-progress' : status;
}

export function movieReference({ tmdbId }: Pick<Candidate, 'tmdbId'>): ProviderReference | null {
  return tmdbId === null
    ? null
    : { provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) };
}

export function movieReferences(entry: Pick<Candidate, 'tmdbId'>) {
  const reference = movieReference(entry);
  return reference ? [reference] : [];
}

export function movieIdentity(entry: Pick<CatalogEntry, 'id' | 'tmdbId'>): CatalogIdentity {
  return { id: entry.id, references: movieReferences(entry) };
}

export function movieIdentityKey(entry: Pick<CatalogEntry, 'id' | 'tmdbId'>) {
  const reference = movieReference(entry);
  return reference ? providerReferenceKey(reference) : entry.id;
}

export function fromMovieEntry(entry: CatalogEntry): z.infer<typeof catalogMovieSchema> {
  const { id, title, year, poster, overview, runtime, tmdbId } = catalogEntrySchema.parse(entry);
  return {
    id: id.toLowerCase(),
    title,
    year,
    poster,
    overview,
    format: 'movie',
    metadata: { runtime },
    classifications: [],
    references: movieReferences({ tmdbId })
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
    review: '',
    tags: [...parsed.tags],
    progress: { format: 'movie', minutes: parsed.progress },
    queueOrder: parsed.queueOrder,
    history: parsed.history.map((item) => ({ ...item })),
    updatedAt: parsed.updatedAt
  });
}

export function fromMovie(movie: Movie): LibraryEntry {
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
  return libraryEntrySchema.parse({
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

export function changeLegacyMovieStatus(target: Movie, status: Status, today: string): void {
  if (target.status === status) return;
  const state: StatusTransitionTarget = {
    status: mapLegacyStatus(target.status),
    history: target.history
  };
  applyStatusTransition(state, mapLegacyStatus(status), today, {
    reset() {
      target.progress = 0;
    },
    complete() {
      if (target.runtime) target.progress = target.runtime;
    }
  });
  target.status = status;
}
