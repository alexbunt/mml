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
import type {
  ExplorerDisplayConfig,
  ExplorerFormatting,
  ExplorerPresetKind,
  ExplorerQueryConfig,
  ExplorerWorking
} from '../explorer';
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
    corrections: jsonb()
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    revision: integer().notNull().default(1),
    blocked: boolean().notNull().default(false),
    parentId: uuid('parent_id').generatedAlwaysAs(sql`(metadata ->> 'parentId')::uuid`),
    volumeId: uuid('volume_id').generatedAlwaysAs(sql`(metadata ->> 'volumeId')::uuid`)
  },
  (table) => [
    foreignKey({ columns: [table.parentId], foreignColumns: [table.id] }),
    foreignKey({ columns: [table.volumeId], foreignColumns: [table.id] }),
    uniqueIndex('catalog_part_address_idx')
      .on(table.parentId, table.format, sql`(metadata -> 'number')`)
      .where(sql`${table.parentId} is not null`),
    index('catalog_volume_id_idx')
      .on(table.volumeId)
      .where(sql`${table.volumeId} is not null`),
    index('catalog_blocked_idx')
      .on(table.id)
      .where(sql`${table.blocked}`),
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

export const catalogRemovals = pgTable('catalog_removals', {
  id: uuid().primaryKey(),
  removedAt: timestamp('removed_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`)
});

export const catalogRemovedReferences = pgTable(
  'catalog_removed_references',
  {
    provider: text().notNull(),
    mediaType: text('media_type').notNull(),
    externalId: text('external_id').notNull(),
    removedAt: timestamp('removed_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`)
  },
  (table) => [primaryKey({ columns: [table.provider, table.mediaType, table.externalId] })]
);

export const catalogMergeAliases = pgTable(
  'catalog_merge_aliases',
  {
    aliasId: uuid('alias_id').primaryKey(),
    entryId: uuid('entry_id').notNull()
  },
  (table) => [index('catalog_merge_aliases_entry_id_idx').on(table.entryId)]
);

export const hiddenCatalogEntries = pgTable(
  'hidden_catalog_entries',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id, { onDelete: 'cascade' })
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.entryId] }),
    index('hidden_catalog_entries_entry_id_idx').on(table.entryId)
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
  (table) => [
    primaryKey({ columns: [table.userId, table.editionId] }),
    index('ownership_edition_id_idx').on(table.editionId)
  ]
);

export const ownershipMutations = pgTable(
  'ownership_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text()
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
    deleted: boolean().notNull(),
    hidden: boolean().notNull().default(false),
    status: text().$type<TrackingStatus>().notNull(),
    priority: text().$type<Priority>().notNull(),
    rating: doublePrecision(),
    favourite: boolean().notNull(),
    review: text().notNull().default(''),
    tags: text().array().notNull(),
    progress: jsonb().$type<Progress>().notNull(),
    queueOrder: doublePrecision('queue_order').notNull(),
    history: jsonb().$type<Tracking['history']>().notNull(),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.entryId] }),
    index('tracking_entry_id_idx').on(table.entryId)
  ]
);

export const mediaExplorers = pgTable(
  'media_explorers',
  {
    id: uuid().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text().notNull(),
    position: doublePrecision().notNull(),
    working: jsonb().$type<ExplorerWorking>().notNull(),
    version: integer().notNull().default(1),
    updatedAt: text('updated_at').notNull()
  },
  (table) => [
    index('media_explorers_user_position_idx').on(table.userId, table.position, table.id),
    check('media_explorers_version_check', sql`${table.version} >= 1`)
  ]
);

export const explorerLayouts = pgTable(
  'explorer_layouts',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    revision: integer().notNull().default(1)
  },
  (table) => [check('explorer_layouts_revision_check', sql`${table.revision} >= 1`)]
);

export const explorerLayoutMutations = pgTable(
  'explorer_layout_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const explorerFieldOverrides = pgTable(
  'explorer_field_overrides',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    fieldId: text('field_id').notNull(),
    enabled: boolean(),
    alias: text()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.fieldId] }),
    check(
      'explorer_field_overrides_nonempty_check',
      sql`${table.enabled} is not null or ${table.alias} is not null`
    ),
    check(
      'explorer_field_overrides_alias_check',
      sql`${table.alias} is null or (length(btrim(${table.alias})) > 0 and length(${table.alias}) <= 60 and ${table.alias} = btrim(${table.alias}))`
    )
  ]
);

export const explorerFieldMutations = pgTable(
  'explorer_field_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const explorerPresetPreferences = pgTable(
  'explorer_preset_preferences',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text().$type<ExplorerPresetKind>().notNull().default('filter'),
    revision: integer().notNull().default(1),
    originalDefaultId: uuid('original_default_id'),
    defaultId: uuid('default_id')
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.kind] }),
    check('explorer_preset_preferences_kind_check', sql`${table.kind} in ('filter', 'display')`),
    check('explorer_preset_preferences_revision_check', sql`${table.revision} >= 1`)
  ]
);

export const explorerPresets = pgTable(
  'explorer_presets',
  {
    id: uuid().primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    kind: text().$type<ExplorerPresetKind>().notNull().default('filter'),
    title: text().notNull(),
    titleKey: text('title_key').notNull(),
    config: jsonb().$type<ExplorerQueryConfig | ExplorerDisplayConfig>().notNull()
  },
  (table) => [
    uniqueIndex('explorer_presets_user_title_idx').on(table.userId, table.kind, table.titleKey),
    check('explorer_presets_kind_check', sql`${table.kind} in ('filter', 'display')`),
    check('explorer_presets_title_check', sql`length(btrim(${table.title})) > 0`)
  ]
);

export const explorerPresetMutations = pgTable(
  'explorer_preset_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const explorerMutations = pgTable(
  'explorer_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    explorerId: uuid('explorer_id').notNull(),
    payload: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const trackingMutations = pgTable(
  'tracking_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    kind: text().notNull(),
    payload: text().notNull(),
    entryIds: uuid('entry_ids').array().notNull()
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
    entryId: uuid('entry_id').notNull(),
    collect: boolean().notNull(),
    kind: text(),
    payload: text()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    index('catalog_mutations_entry_id_idx').on(table.entryId)
  ]
);

export const fetchProviders = pgTable('fetch_providers', {
  provider: text().primaryKey(),
  paused: boolean().notNull().default(false),
  cooldownUntil: timestamp('cooldown_until', { withTimezone: true }),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const fetchJobs = pgTable(
  'fetch_jobs',
  {
    id: uuid().primaryKey().defaultRandom(),
    dedupeKey: text('dedupe_key').notNull(),
    provider: text().notNull(),
    endpoint: text().notNull(),
    kind: text().notNull(),
    subjectId: uuid('subject_id').references(() => catalog.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id').references(() => catalog.id, { onDelete: 'cascade' }),
    label: text().notNull().default(''),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    priority: integer().notNull().default(50),
    status: text().notNull().default('queued'),
    generation: integer().notNull().default(1),
    leaseToken: uuid('lease_token'),
    leasedUntil: timestamp('leased_until', { withTimezone: true }),
    attempts: integer().notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
  },
  (table) => [
    uniqueIndex('fetch_jobs_dedupe_key_idx').on(table.dedupeKey),
    index('fetch_jobs_claim_idx').on(
      table.provider,
      table.status,
      table.priority.desc().nullsFirst(),
      table.nextAttemptAt,
      table.createdAt
    ),
    index('fetch_jobs_running_lease_idx')
      .on(table.provider, table.leasedUntil)
      .where(sql`${table.status} = 'running'`),
    index('fetch_jobs_subject_id_idx')
      .on(table.subjectId)
      .where(sql`${table.subjectId} is not null`),
    index('fetch_jobs_parent_idx').on(table.parentId)
  ]
);

export const userDisplayPreferences = pgTable('user_display_preferences', {
  userId: text('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  formatting: jsonb().$type<ExplorerFormatting>().notNull(),
  updatedAt: text('updated_at').notNull()
});

export const userDisplayPreferenceMutations = pgTable(
  'user_display_preference_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);
