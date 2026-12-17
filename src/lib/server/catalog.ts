import { getTableColumns } from 'drizzle-orm';
import {
  providerReferenceKey,
  providerReferenceSchema,
  reconcileCatalogIdentity,
  type CatalogEntry,
  type ProviderReference
} from '../catalog';
import type { Movie } from '../movie';
import { catalog, movies } from './movie-schema';

export const trackingColumns = {
  id: movies.id,
  version: movies.version,
  deleted: movies.deleted,
  status: movies.status,
  priority: movies.priority,
  rating: movies.rating,
  favourite: movies.favourite,
  notes: movies.notes,
  tags: movies.tags,
  progress: movies.progress,
  queueOrder: movies.queueOrder,
  history: movies.history,
  updatedAt: movies.updatedAt
};

export const movieColumns = { ...getTableColumns(catalog), ...trackingColumns };

// Only server code that has independently verified the match may call this.
export function attachVerifiedReference(
  entryId: string,
  reference: ProviderReference,
  claims: readonly CatalogEntry[]
) {
  const entry = claims.find(({ id }) => id === entryId);
  if (!entry) return { kind: 'missing' } as const;
  const ref = providerReferenceSchema.parse(reference);
  const key = providerReferenceKey(ref);
  const linked = entry.references.some((existing) => providerReferenceKey(existing) === key);
  const references = linked ? entry.references : [...entry.references, ref];
  const match = reconcileCatalogIdentity({ references }, claims, (claim) => claim);
  if (match.kind === 'conflict' || (match.kind === 'reuse' && match.entry.id !== entry.id))
    return { kind: 'conflict' } as const;
  return linked
    ? ({ kind: 'unchanged', entry } as const)
    : ({ kind: 'attached', entry: { ...entry, references } } as const);
}

export function trackingValues(movie: Movie) {
  return {
    deleted: movie.deleted,
    status: movie.status,
    priority: movie.priority,
    rating: movie.rating,
    favourite: movie.favourite,
    notes: movie.notes,
    tags: movie.tags,
    progress: movie.progress,
    queueOrder: movie.queueOrder,
    history: movie.history,
    updatedAt: movie.updatedAt
  };
}
