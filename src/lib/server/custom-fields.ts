import { and, asc, eq, sql } from 'drizzle-orm';
import {
  customFieldApplies,
  customFieldDefinitionSchema,
  type CustomFieldDefinition,
  type CustomFieldValue
} from '../custom-fields';
import { lockCatalogClaims } from './catalog';
import { db } from './db';
import { catalog } from './movie-schema';
import {
  customFieldDefinitions,
  customFieldOptions,
  customFieldValues
} from './custom-fields-schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function lockCustomFieldsOwner(tx: Tx, userId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`custom-fields:${userId}`}, 0))`
  );
}

async function lockEntryClaims(tx: Tx, ids: string[]) {
  const ancestors = await tx.select({ id: catalog.id }).from(catalog).where(sql`${catalog.id} in (
    with recursive ancestors as (
      select id, parent_id from catalog where id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `
      )})
      union
      select parent.id, parent.parent_id from catalog parent join ancestors child on child.parent_id = parent.id
    ) select id from ancestors
  )`);
  await lockCatalogClaims(tx, [...ids, ...ancestors.map((row) => row.id)], []);
}

// Lock the entry and its ancestors against Block and Removal until the transaction ends.
export async function accessibleEntry(tx: Tx, entryId: string) {
  await lockEntryClaims(tx, [entryId]);
  const rows = await tx
    .select({ id: catalog.id, format: catalog.format, blocked: catalog.blocked })
    .from(catalog)
    .where(
      sql`${catalog.id} in (
      with recursive ancestors as (
        select id, parent_id from catalog where id = ${entryId}::uuid
        union
        select parent.id, parent.parent_id from catalog parent join ancestors child on child.parent_id = parent.id
      ) select id from ancestors
    )`
    )
    .orderBy(
      sql`case when ${catalog.parentId} is null then 0
      when ${catalog.format} in ('season', 'volume', 'issue') then 1 else 2 end`,
      asc(catalog.id)
    )
    .for('share');
  const entry = rows.find((row) => row.id === entryId);
  return entry && !rows.some((row) => row.blocked) ? entry : null;
}

export async function readDefinitions(tx: Tx, userId: string) {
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
  return rows.map((row) =>
    customFieldDefinitionSchema.parse({
      id: row.id,
      label: row.label,
      type: row.type,
      mediaTypes: row.mediaTypes,
      version: row.version,
      ...(row.type === 'currency' ? { currency: row.currency } : {}),
      ...(row.type === 'single-choice' || row.type === 'multiple-choice'
        ? {
            options: options
              .filter((option) => option.fieldId === row.id)
              .map(({ id, label }) => ({ id, label }))
          }
        : {})
    })
  );
}

export async function readValues(tx: Tx, userId: string) {
  return tx
    .select({
      entryId: customFieldValues.entryId,
      fieldId: customFieldValues.fieldId,
      value: customFieldValues.value,
      version: customFieldValues.version
    })
    .from(customFieldValues)
    .where(eq(customFieldValues.userId, userId));
}

export async function definitionsWithCounts(tx: Tx, userId: string) {
  const definitions = await readDefinitions(tx, userId);
  const values = await readValues(tx, userId);
  return definitions.map((definition) => ({
    ...definition,
    affectedEntries: values.filter(
      (value) => value.fieldId === definition.id && value.value !== null
    ).length
  }));
}

export async function readCustomFields(tx: Tx, userId: string, entryId?: string) {
  const initialValues = await readValues(tx, userId);
  const ids = [
    ...new Set([...initialValues.map((value) => value.entryId), ...(entryId ? [entryId] : [])])
  ];
  if (!ids.length) return { definitions: await definitionsWithCounts(tx, userId), values: [] };
  await lockEntryClaims(tx, ids);
  const rows = await tx
    .select({
      id: catalog.id,
      parentId: catalog.parentId,
      format: catalog.format,
      blocked: catalog.blocked
    })
    .from(catalog)
    .where(
      sql`${catalog.id} in (
      with recursive ancestors as (
        select id, parent_id from catalog where id in (${sql.join(
          ids.map((id) => sql`${id}::uuid`),
          sql`, `
        )})
        union
        select parent.id, parent.parent_id from catalog parent join ancestors child on child.parent_id = parent.id
      ) select id from ancestors
    )`
    )
    .orderBy(
      sql`case when ${catalog.parentId} is null then 0
      when ${catalog.format} in ('season', 'volume', 'issue') then 1 else 2 end`,
      asc(catalog.id)
    )
    .for('share');
  const values = await readValues(tx, userId);
  const definitions = (await readDefinitions(tx, userId)).map((definition) => ({
    ...definition,
    affectedEntries: values.filter(
      (value) => value.fieldId === definition.id && value.value !== null
    ).length
  }));
  const candidates = entryId ? values.filter((value) => value.entryId === entryId) : values;
  const entries = new Map(rows.map((row) => [row.id, row]));
  const fields = new Map(definitions.map((definition) => [definition.id, definition]));
  return {
    definitions,
    values: candidates.filter((value) => {
      const entry = entries.get(value.entryId);
      const definition = fields.get(value.fieldId);
      if (!entry || !definition || !customFieldApplies(definition, entry.format)) return false;
      let current: typeof entry | undefined = entry;
      while (current) {
        if (current.blocked) return false;
        current = current.parentId ? entries.get(current.parentId) : undefined;
      }
      return true;
    })
  };
}

export async function saveDefinition(
  tx: Tx,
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
  tx: Tx,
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
  const values = await readValues(tx, userId);
  for (const row of values) {
    if (row.fieldId !== previous.id || row.value === null) continue;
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
    await tx
      .update(customFieldValues)
      .set({ value, version: row.version + 1 })
      .where(
        and(
          eq(customFieldValues.userId, userId),
          eq(customFieldValues.entryId, row.entryId),
          eq(customFieldValues.fieldId, row.fieldId)
        )
      );
  }
}
