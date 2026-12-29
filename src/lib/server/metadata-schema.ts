import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid
} from 'drizzle-orm/pg-core';
import { catalog } from './movie-schema';

export const metadataIdentities = pgTable(
  'metadata_identities',
  {
    id: uuid().primaryKey().defaultRandom(),
    type: text().notNull(),
    overrideName: text('override_name')
  },
  (t) => [
    unique('metadata_identity_id_type_unique').on(t.id, t.type),
    check(
      'metadata_identity_type_check',
      sql`${t.type} in ('person', 'company', 'classification', 'franchise', 'media_series', 'platform', 'game_mode', 'player_perspective')`
    )
  ]
);

export const metadataSources = pgTable(
  'metadata_sources',
  {
    id: uuid().primaryKey().defaultRandom(),
    identityId: uuid('identity_id').notNull(),
    type: text().notNull(),
    provider: text().notNull(),
    scope: text().notNull(),
    externalId: text('external_id').notNull(),
    name: text().notNull(),
    image: text('image'),
    aliases: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    linkedAt: timestamp('linked_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`)
  },
  (t) => [
    foreignKey({
      columns: [t.identityId, t.type],
      foreignColumns: [metadataIdentities.id, metadataIdentities.type]
    }),
    uniqueIndex('metadata_source_ref_idx').on(t.type, t.provider, t.scope, t.externalId),
    unique('metadata_source_id_type_unique').on(t.id, t.type),
    index('metadata_source_identity_idx').on(t.identityId)
  ]
);

export const metadataRelationships = pgTable(
  'metadata_relationships',
  {
    sourceId: uuid('source_id').notNull(),
    type: text().notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id, { onDelete: 'cascade' }),
    role: text().notNull(),
    detail: text().notNull().default('')
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.entryId, t.role, t.detail] }),
    foreignKey({
      columns: [t.sourceId, t.type],
      foreignColumns: [metadataSources.id, metadataSources.type]
    }).onDelete('cascade'),
    check(
      'metadata_relationship_role_check',
      sql`case ${t.type}
    when 'person' then ${t.role} in ('cast', 'crew')
    when 'company' then ${t.role} in ('production_company', 'developer', 'publisher')
    when 'classification' then ${t.role} in ('genre', 'theme')
    when 'franchise' then ${t.role} = 'franchise'
    when 'media_series' then ${t.role} = 'series'
    when 'platform' then ${t.role} = 'platform'
    when 'game_mode' then ${t.role} = 'game_mode'
    when 'player_perspective' then ${t.role} = 'player_perspective'
    else false end`
    ),
    index('metadata_relationship_entry_idx').on(t.entryId)
  ]
);

export const metadataRejections = pgTable(
  'metadata_rejections',
  {
    sourceId: uuid('source_id')
      .notNull()
      .references(() => metadataSources.id, { onDelete: 'cascade' }),
    rejectedSourceId: uuid('rejected_source_id')
      .notNull()
      .references(() => metadataSources.id, { onDelete: 'cascade' })
  },
  (t) => [primaryKey({ columns: [t.sourceId, t.rejectedSourceId] })]
);

export const metadataRedirects = pgTable('metadata_redirects', {
  aliasId: uuid('alias_id').primaryKey(),
  identityId: uuid('identity_id')
    .notNull()
    .references(() => metadataIdentities.id)
});
