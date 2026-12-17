import { getTableColumns } from 'drizzle-orm';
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
