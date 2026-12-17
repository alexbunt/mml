import {
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid
} from 'drizzle-orm/pg-core';
import type { Movie, Priority, Status } from '../movie';
import { user } from './auth-schema';

export const catalog = pgTable('catalog', {
  id: uuid().primaryKey(),
  title: text().notNull(),
  year: integer(),
  tmdbId: integer('tmdb_id').unique(),
  poster: text(),
  overview: text().notNull(),
  runtime: integer()
});

export const movies = pgTable(
  'movies',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid()
      .notNull()
      .references(() => catalog.id),
    version: integer().notNull(),
    lastMutationId: uuid('last_mutation_id'),
    deleted: boolean().notNull(),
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
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const catalogMutations = pgTable(
  'catalog_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id),
    collect: boolean().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);
