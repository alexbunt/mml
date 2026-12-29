import { boolean, integer, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';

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
