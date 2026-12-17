import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core';
import type { Movie, Priority, Status } from '../movie';
import { user } from './auth-schema';

export const movies = pgTable(
  'movies',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    version: integer().notNull(),
    lastMutationId: uuid('last_mutation_id'),
    deleted: boolean().notNull(),
    title: text().notNull(),
    year: integer(),
    tmdbId: integer('tmdb_id'),
    poster: text(),
    overview: text().notNull(),
    runtime: integer(),
    status: text().$type<Status>().notNull(),
    priority: text().$type<Priority>().notNull(),
    rating: doublePrecision(),
    favourite: boolean().notNull(),
    notes: text().notNull(),
    tags: text().array().notNull(),
    progress: integer().notNull(),
    queueOrder: doublePrecision('queue_order').notNull(),
    history: jsonb().$type<Movie['history']>().notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    uniqueIndex('movies_user_tmdb_active_unique')
      .on(table.userId, table.tmdbId)
      .where(sql`not ${table.deleted} and ${table.tmdbId} is not null`)
  ]
);
