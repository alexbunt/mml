import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import {
  customFieldApplies,
  customFieldDefinitionSchema,
  type CustomFieldDefinition,
  type CustomFieldValue
} from '../custom-fields';
import {
  accessibleEntry,
  isAccessibleInAncestors,
  readCatalogAncestors,
  unblockedCatalogCondition
} from './catalog-visibility';
import { lockAdvisory, type DbTransaction } from './db';
import {
  customFieldDefinitions,
  customFieldOptions,
  customFieldValues
} from './custom-fields-schema';
import { catalog } from './movie-schema';

export { accessibleEntry };

export async function lockCustomFieldsOwner(tx: DbTransaction, userId: string) {
  await lockAdvisory(tx, `custom-fields:${userId}`);
}

export async function readDefinitions(tx: DbTransaction, userId: string) {
  const rows = await tx
    .select()
    .from(customFieldDefinitions)
    .where(eq(customFieldDefinitions.userId, userId))
    .orderBy(asc(customFieldDefinitions.position), asc(customFieldDefinitions.id));
  const options = await tx
    .select()
    .from(customFieldOptions)
    .where(eq(customFieldOptions.userId, userId))
    .orderBy(asc(customFieldOptions.position), asc(customFieldOptions.id));
  const optionsByField = new Map<string, { id: string; label: string }[]>();
  for (const option of options) {
    const list = optionsByField.get(option.fieldId) ?? [];
    list.push({ id: option.id, label: option.label });
    optionsByField.set(option.fieldId, list);
  }
  return rows.map((row) =>
    customFieldDefinitionSchema.parse({
      id: row.id,
      label: row.label,
      type: row.type,
      mediaTypes: row.mediaTypes,
      version: row.version,
      ...(row.type === 'currency' ? { currency: row.currency } : {}),
      ...(row.type === 'single-choice' || row.type === 'multiple-choice'
        ? { options: optionsByField.get(row.id) ?? [] }
        : {})
    })
  );
}

export async function readValue(
  tx: DbTransaction,
  userId: string,
  entryId: string,
  fieldId: string
) {
  const [row] = await tx
    .select({
      entryId: customFieldValues.entryId,
      fieldId: customFieldValues.fieldId,
      value: customFieldValues.value,
      version: customFieldValues.version
    })
    .from(customFieldValues)
    .where(
      and(
        eq(customFieldValues.userId, userId),
        eq(customFieldValues.entryId, entryId),
        eq(customFieldValues.fieldId, fieldId)
      )
    );
  return row ?? null;
}

export async function countAffectedEntries(
  tx: DbTransaction,
  userId: string,
  fieldId?: string
): Promise<Map<string, number>> {
  const rows = await tx
    .select({
      fieldId: customFieldValues.fieldId,
      count: sql<number>`count(*)::int`
    })
    .from(customFieldValues)
    .innerJoin(catalog, eq(catalog.id, customFieldValues.entryId))
    .where(
      and(
        eq(customFieldValues.userId, userId),
        unblockedCatalogCondition,
        isNotNull(customFieldValues.value),
        fieldId ? eq(customFieldValues.fieldId, fieldId) : undefined
      )
    )
    .groupBy(customFieldValues.fieldId);
  return new Map(rows.map((row) => [row.fieldId, row.count]));
}

export async function definitionsWithCounts(tx: DbTransaction, userId: string) {
  const definitions = await readDefinitions(tx, userId);
  const counts = await countAffectedEntries(tx, userId);
  return definitions.map((definition) => ({
    ...definition,
    affectedEntries: counts.get(definition.id) ?? 0
  }));
}

export async function readCustomFields(tx: DbTransaction, userId: string, entryId?: string) {
  const candidates = await tx
    .select({
      entryId: customFieldValues.entryId,
      fieldId: customFieldValues.fieldId,
      value: customFieldValues.value,
      version: customFieldValues.version
    })
    .from(customFieldValues)
    .where(
      and(
        eq(customFieldValues.userId, userId),
        entryId ? eq(customFieldValues.entryId, entryId) : undefined
      )
    );
  const ids = [
    ...new Set([...candidates.map((value) => value.entryId), ...(entryId ? [entryId] : [])])
  ];
  const entries = ids.length ? await readCatalogAncestors(tx, ids) : new Map();
  if (entryId && !isAccessibleInAncestors(entryId, entries)) return null;

  const definitions = await definitionsWithCounts(tx, userId);
  if (!candidates.length) return { definitions, values: [] };

  const fields = new Map(definitions.map((definition) => [definition.id, definition]));
  return {
    definitions,
    values: candidates.filter((value) => {
      const entry = entries.get(value.entryId);
      const definition = fields.get(value.fieldId);
      return (
        !!entry &&
        !!definition &&
        customFieldApplies(definition, entry.format) &&
        isAccessibleInAncestors(value.entryId, entries)
      );
    })
  };
}

export async function saveDefinition(
  tx: DbTransaction,
  userId: string,
  definition: CustomFieldDefinition,
  position: number,
  create: boolean
) {
  const values = {
    label: definition.label,
    type: definition.type,
    mediaTypes: definition.mediaTypes,
    currency: definition.type === 'currency' ? definition.currency : null,
    position,
    version: definition.version
  };
  if (create)
    await tx.insert(customFieldDefinitions).values({ userId, id: definition.id, ...values });
  else
    await tx
      .update(customFieldDefinitions)
      .set(values)
      .where(
        and(eq(customFieldDefinitions.userId, userId), eq(customFieldDefinitions.id, definition.id))
      );
  await tx
    .delete(customFieldOptions)
    .where(
      and(eq(customFieldOptions.userId, userId), eq(customFieldOptions.fieldId, definition.id))
    );
  if (
    (definition.type === 'single-choice' || definition.type === 'multiple-choice') &&
    definition.options.length
  ) {
    await tx.insert(customFieldOptions).values(
      definition.options.map((option, position) => ({
        userId,
        fieldId: definition.id,
        ...option,
        position
      }))
    );
  }
}

export async function removeChoiceValues(
  tx: DbTransaction,
  userId: string,
  previous: CustomFieldDefinition,
  next: CustomFieldDefinition
) {
  if (
    (previous.type !== 'single-choice' && previous.type !== 'multiple-choice') ||
    (next.type !== 'single-choice' && next.type !== 'multiple-choice')
  )
    return;
  const allowed = new Set(next.options.map((option) => option.id));
  const removed = new Set(
    previous.options.filter((option) => !allowed.has(option.id)).map((option) => option.id)
  );
  if (!removed.size) return;
  const values = await tx
    .select({
      entryId: customFieldValues.entryId,
      fieldId: customFieldValues.fieldId,
      value: customFieldValues.value,
      version: customFieldValues.version
    })
    .from(customFieldValues)
    .where(
      and(
        eq(customFieldValues.userId, userId),
        eq(customFieldValues.fieldId, previous.id),
        isNotNull(customFieldValues.value)
      )
    );
  const updates: { entryId: string; value: CustomFieldValue; version: number }[] = [];
  for (const row of values) {
    if (row.value === null) continue;
    let value: CustomFieldValue = row.value;
    if (previous.type === 'single-choice' && typeof value === 'string' && removed.has(value))
      value = null;
    else if (
      previous.type === 'multiple-choice' &&
      Array.isArray(value) &&
      value.some((id) => removed.has(id))
    ) {
      const remaining = value.filter((id) => !removed.has(id));
      value = remaining.length ? remaining : null;
    } else continue;
    updates.push({ entryId: row.entryId, value, version: row.version + 1 });
  }
  if (!updates.length) return;
  await tx.execute(sql`
    update ${customFieldValues}
    set value = next.value, version = next.version
    from unnest(
      array[${sql.join(
        updates.map((u) => sql`${u.entryId}::uuid`),
        sql`, `
      )}],
      array[${sql.join(
        updates.map((u) =>
          u.value === null ? sql`null::jsonb` : sql`${JSON.stringify(u.value)}::jsonb`
        ),
        sql`, `
      )}],
      array[${sql.join(
        updates.map((u) => sql`${u.version}::integer`),
        sql`, `
      )}]
    ) as next(entry_id, value, version)
    where ${customFieldValues}.user_id = ${userId}
      and ${customFieldValues}.field_id = ${previous.id}::uuid
      and ${customFieldValues}.entry_id = next.entry_id
  `);
}
