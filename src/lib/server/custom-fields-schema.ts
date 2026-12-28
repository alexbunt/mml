import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uuid
} from 'drizzle-orm/pg-core';
import type { CustomFieldValue } from '../custom-fields';
import { user } from './auth-schema';
import { catalog } from './movie-schema';

// postgres.js already parses JSONB; Drizzle's jsonb mapper parses scalar strings a second time.
const customFieldValue = customType<{ data: CustomFieldValue; driverData: string }>({
  dataType: () => 'jsonb',
  toDriver: (value) => JSON.stringify(value)
});

export const customFieldIds = pgTable(
  'custom_field_ids',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull()
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const customFieldDefinitions = pgTable(
  'custom_field_definitions',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    label: text().notNull(),
    type: text().notNull(),
    mediaTypes: text('media_types').array(),
    currency: text(),
    position: integer().notNull(),
    version: integer().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.id] }),
    check('custom_field_definitions_version_check', sql`${table.version} >= 0`),
    check('custom_field_definitions_position_check', sql`${table.position} >= 0`)
  ]
);

export const customFieldOptions = pgTable(
  'custom_field_options',
  {
    userId: text('user_id').notNull(),
    fieldId: uuid('field_id').notNull(),
    id: uuid().notNull(),
    label: text().notNull(),
    position: integer().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.fieldId, table.id] }),
    foreignKey({
      columns: [table.userId, table.fieldId],
      foreignColumns: [customFieldDefinitions.userId, customFieldDefinitions.id]
    }).onDelete('cascade'),
    check('custom_field_options_position_check', sql`${table.position} >= 0`)
  ]
);

export const customFieldValues = pgTable(
  'custom_field_values',
  {
    userId: text('user_id').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => catalog.id, { onDelete: 'cascade' }),
    fieldId: uuid('field_id').notNull(),
    value: customFieldValue(),
    version: integer().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.entryId, table.fieldId] }),
    index('custom_field_values_entry_id_idx').on(table.entryId),
    index('custom_field_values_user_field_idx').on(table.userId, table.fieldId),
    foreignKey({
      columns: [table.userId, table.fieldId],
      foreignColumns: [customFieldDefinitions.userId, customFieldDefinitions.id]
    }).onDelete('cascade'),
    check('custom_field_values_version_check', sql`${table.version} >= 0`)
  ]
);

export const customFieldMutations = pgTable(
  'custom_field_mutations',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    id: uuid().notNull(),
    payload: text().notNull(),
    kind: text().notNull(),
    partCount: integer('part_count').notNull(),
    affectedEntries: integer('affected_entries')
  },
  (table) => [primaryKey({ columns: [table.userId, table.id] })]
);

export const customFieldMutationParts = pgTable(
  'custom_field_mutation_parts',
  {
    userId: text('user_id').notNull(),
    mutationId: uuid('mutation_id').notNull(),
    position: integer().notNull(),
    fieldId: uuid('field_id').notNull(),
    entryId: uuid('entry_id').references(() => catalog.id, { onDelete: 'cascade' }),
    response: jsonb().notNull()
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.mutationId, table.position] }),
    index('custom_field_mutation_parts_entry_id_idx')
      .on(table.entryId)
      .where(sql`${table.entryId} is not null`),
    index('custom_field_mutation_parts_user_field_idx').on(table.userId, table.fieldId),
    foreignKey({
      columns: [table.userId, table.mutationId],
      foreignColumns: [customFieldMutations.userId, customFieldMutations.id]
    }).onDelete('cascade'),
    foreignKey({
      columns: [table.userId, table.fieldId],
      foreignColumns: [customFieldDefinitions.userId, customFieldDefinitions.id]
    }).onDelete('cascade')
  ]
);
