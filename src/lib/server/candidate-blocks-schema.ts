import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid
} from 'drizzle-orm/pg-core';

export const catalogBlockEvents = pgTable(
  'catalog_block_events',
  {
    id: uuid().primaryKey().defaultRandom(),
    catalogId: uuid('catalog_id'),
    provider: text(),
    mediaType: text('media_type'),
    externalId: text('external_id'),
    transactionId: text('transaction_id')
      .notNull()
      .default(sql`pg_current_xact_id()::text`),
    blockedAt: timestamp('blocked_at', { withTimezone: true, mode: 'string' })
      .notNull()
      .default(sql`clock_timestamp()`)
  },
  (table) => [
    index('catalog_block_events_catalog_idx').on(table.catalogId, table.blockedAt),
    index('catalog_block_events_reference_idx').on(
      table.provider,
      table.mediaType,
      table.externalId,
      table.blockedAt
    )
  ]
);

export const candidateBlocks = pgTable(
  'candidate_blocks',
  {
    provider: text().notNull(),
    mediaType: text('media_type').notNull(),
    externalId: text('external_id').notNull(),
    title: text().notNull(),
    normalizedTitle: text('normalized_title').notNull(),
    year: integer(),
    allowManual: boolean('allow_manual').notNull().default(false)
  },
  (table) => [primaryKey({ columns: [table.provider, table.mediaType, table.externalId] })]
);
