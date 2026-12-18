import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core';
import type { CatalogEntry } from '../catalog';
import type { Priority, Progress, Tracking, TrackingStatus } from '../tracking';
import { user } from './auth-schema';

export const catalog = pgTable(
  'catalog',
  {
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
    revision: integer().notNull().default(1),
    parentId: uuid('parent_id').generatedAlwaysAs(sql`(metadata ->> 'parentId')::uuid`),
    volumeId: uuid('volume_id').generatedAlwaysAs(sql`(metadata ->> 'volumeId')::uuid`)
  },
  (table) => [
    foreignKey({ columns: [table.parentId], foreignColumns: [table.id] }),
    foreignKey({ columns: [table.volumeId], foreignColumns: [table.id] }),
    uniqueIndex('catalog_part_address_idx')
      .on(table.parentId, table.format, sql`(metadata -> 'number')`)
      .where(sql`${table.parentId} is not null`),
    check(
      'catalog_part_address_check',
      sql`case
        when ${table.format} in ('season', 'episode', 'volume', 'chapter', 'issue') then
          ${table.parentId} is not null
          and case when jsonb_typeof(${table.metadata} -> 'number') = 'number' then
            (${table.metadata} -> 'number')::numeric >= 0
            and mod((${table.metadata} -> 'number')::numeric, 1) = 0
          else false end
        else ${table.parentId} is null
      end`
    ),
    check(
      'catalog_volume_link_check',
      sql`${table.volumeId} is null or ${table.format} in ('chapter', 'issue')`
    )
  ]
);

export const editions = pgTable(
  'editions',
  {
    id: uuid().primaryKey(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id),
    title: text().notNull(),
    runtime: integer(),
    pages: integer(),
    identifiers: text().array()
  },
  (table) => [index('editions_entry_id_idx').on(table.entryId)]
);

export const ownership = pgTable(
  'ownership',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    editionId: uuid('edition_id')
      .notNull()
      .references(() => editions.id)
  },
  (table) => [primaryKey({ columns: [table.userId, table.editionId] })]
);

export const ownershipMutations = pgTable(
  'ownership_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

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

export const seasonFetchQueue = pgTable(
  'season_fetch_queue',
  {
    seasonId: uuid('season_id')
      .primaryKey()
      .references(() => catalog.id, { onDelete: 'cascade' }),
    seriesId: uuid('series_id')
      .notNull()
      .references(() => catalog.id, { onDelete: 'cascade' }),
    tmdbSeriesId: integer('tmdb_series_id').notNull(),
    seasonNumber: integer('season_number').notNull(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error')
  },
  (table) => [
    index('season_fetch_queue_due_idx').on(
      table.nextAttemptAt,
      table.createdAt,
      table.seasonNumber
    ),
    index('season_fetch_queue_series_idx').on(table.seriesId)
  ]
);
