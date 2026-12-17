import { sql } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid
} from 'drizzle-orm/pg-core';
import type { CatalogEntry } from '../catalog';
import type { Priority, Progress, Tracking, TrackingStatus } from '../tracking';
import { user } from './auth-schema';

export const catalog = pgTable('catalog', {
  id: uuid().primaryKey(),
  format: text().$type<CatalogEntry['format']>().notNull(),
  title: text().notNull(),
  year: integer(),
  poster: text(),
  overview: text().notNull(),
  classifications: text()
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  metadata: jsonb().$type<CatalogEntry['metadata']>().notNull(),
  revision: integer().notNull().default(1)
});

export const catalogReferences = pgTable(
  'catalog_references',
  {
    catalogId: uuid('catalog_id')
      .notNull()
      .references(() => catalog.id),
    provider: text().notNull(),
    mediaType: text('media_type').notNull(),
    externalId: text('external_id').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.provider, table.mediaType, table.externalId] }),
    index('catalog_references_catalog_id_idx').on(table.catalogId)
  ]
);

export const tracking = pgTable(
  'tracking',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id),
    version: integer().notNull(),
    lastMutationId: uuid('last_mutation_id'),
    deleted: boolean().notNull(),
    status: text().$type<TrackingStatus>().notNull(),
    priority: text().$type<Priority>().notNull(),
    rating: doublePrecision(),
    favourite: boolean().notNull(),
    notes: text().notNull(),
    tags: text().array().notNull(),
    progress: jsonb().$type<Progress>().notNull(),
    queueOrder: doublePrecision('queue_order').notNull(),
    history: jsonb().$type<Tracking['history']>().notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.entryId] })]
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
