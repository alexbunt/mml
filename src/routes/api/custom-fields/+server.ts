import type { RequestHandler } from '@sveltejs/kit';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  customFieldApplies,
  customFieldDefinitionSchema,
  customFieldDefinitionUpdateSchema,
  customFieldValueSchema
} from '#lib/custom-fields.ts';
import { hashPayload, jsonError, parseJsonBody, uuidSchema } from '#lib/server/api.ts';
import { db } from '#lib/server/db.ts';
import {
  accessibleEntry,
  countAffectedEntries,
  definitionsWithCounts,
  lockCustomFieldsOwner,
  readCustomFields,
  readDefinitions,
  readValue,
  removeChoiceValues,
  saveDefinition
} from '#lib/server/custom-fields.ts';
import {
  customFieldDefinitions,
  customFieldIds,
  customFieldMutationParts,
  customFieldMutations,
  customFieldValues
} from '#lib/server/custom-fields-schema.ts';

const version = z.int32().nonnegative();
const mutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    operationId: uuidSchema,
    kind: z.literal('create-definition'),
    definition: customFieldDefinitionSchema
  }),
  z.strictObject({
    operationId: uuidSchema,
    kind: z.literal('update-definition'),
    definition: customFieldDefinitionSchema,
    expectedVersion: version
  }),
  z.strictObject({
    operationId: uuidSchema,
    kind: z.literal('delete-definition'),
    fieldId: uuidSchema,
    expectedVersion: version,
    expectedAffectedEntries: version
  }),
  z.strictObject({
    operationId: uuidSchema,
    kind: z.literal('reorder-definitions'),
    fields: z.array(z.strictObject({ id: uuidSchema, version }))
  }),
  z.strictObject({
    operationId: uuidSchema,
    kind: z.literal('set-value'),
    entryId: uuidSchema,
    fieldId: uuidSchema,
    definitionVersion: version,
    expectedVersion: version.nullable(),
    value: z.unknown()
  })
]);

function responseReferencesRemovedOptions(
  response: unknown,
  removedIds: ReadonlySet<string>
): boolean {
  if (!response || typeof response !== 'object') return false;
  const record = response as Record<string, unknown>;
  const valueWrapper = record.value;
  if (valueWrapper && typeof valueWrapper === 'object') {
    const raw = (valueWrapper as { value?: unknown }).value;
    if (typeof raw === 'string' && removedIds.has(raw)) return true;
    if (Array.isArray(raw) && raw.some((id) => typeof id === 'string' && removedIds.has(id)))
      return true;
  }
  const definition =
    record.definition && typeof record.definition === 'object'
      ? (record.definition as { options?: unknown })
      : (record as { options?: unknown });
  if (Array.isArray(definition.options)) {
    return definition.options.some(
      (option) =>
        option &&
        typeof option === 'object' &&
        typeof (option as { id?: unknown }).id === 'string' &&
        removedIds.has((option as { id: string }).id)
    );
  }
  return false;
}

export const GET: RequestHandler = async ({ url, locals }) => {
  const raw = url.searchParams.get('entryId');
  const parsed = raw === null ? null : uuidSchema.safeParse(raw);
  if (parsed && !parsed.success) return jsonError('Invalid entry ID.', 400);
  const entryId = parsed?.success ? parsed.data : undefined;
  return db.transaction(
    async (tx) => {
      const result = await readCustomFields(tx, locals.user!.id, entryId);
      if (!result) return jsonError('Entry not found.', 404);
      return Response.json(result);
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseJsonBody(request, mutationSchema);
  if (!parsed.ok) return parsed.response;
  const mutation = parsed.data;
  const userId = locals.user!.id;
  const payload = hashPayload(mutation);
  return db.transaction(async (tx) => {
    await lockCustomFieldsOwner(tx, userId);
    const entry =
      mutation.kind === 'set-value' ? await accessibleEntry(tx, mutation.entryId) : null;
    if (mutation.kind === 'set-value' && !entry) return jsonError('Entry not found.', 404);
    const [receipt] = await tx
      .select()
      .from(customFieldMutations)
      .where(
        and(
          eq(customFieldMutations.userId, userId),
          eq(customFieldMutations.id, mutation.operationId)
        )
      );
    if (receipt) {
      if (receipt.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
      const parts = await tx
        .select()
        .from(customFieldMutationParts)
        .where(
          and(
            eq(customFieldMutationParts.userId, userId),
            eq(customFieldMutationParts.mutationId, mutation.operationId)
          )
        )
        .orderBy(asc(customFieldMutationParts.position));
      if (parts.length !== receipt.partCount)
        return jsonError('Original result is no longer available.', 409);
      if (mutation.kind === 'set-value') {
        const definition = (await readDefinitions(tx, userId)).find(
          (field) => field.id === mutation.fieldId
        );
        if (!definition || !entry || !customFieldApplies(definition, entry.format))
          return jsonError('Field does not apply to this entry.', 409);
      }
      if (receipt.kind === 'delete-definition')
        return Response.json({ affectedEntries: receipt.affectedEntries });
      if (receipt.kind === 'reorder-definitions')
        return Response.json({ definitions: parts.map((part) => part.response) });
      return Response.json(parts[0].response);
    }
    const definitions = await readDefinitions(tx, userId);
    const parts: { fieldId: string; entryId?: string; response: unknown }[] = [];
    let affectedCount: number | null = null;
    let result: unknown;
    if (mutation.kind === 'create-definition') {
      if (mutation.definition.version !== 0) return jsonError('Initial version must be zero.', 400);
      const [reserved] = await tx
        .insert(customFieldIds)
        .values({ userId, id: mutation.definition.id })
        .onConflictDoNothing()
        .returning();
      if (!reserved) return jsonError('Field ID already used.', 409);
      await saveDefinition(tx, userId, mutation.definition, definitions.length, true);
      result = { definition: mutation.definition, affectedEntries: 0 };
      parts.push({ fieldId: mutation.definition.id, response: result });
    } else if (mutation.kind === 'reorder-definitions') {
      const definitionsById = new Map(definitions.map((definition) => [definition.id, definition]));
      if (
        mutation.fields.length !== definitions.length ||
        new Set(mutation.fields.map((field) => field.id)).size !== definitions.length ||
        mutation.fields.some((field) => definitionsById.get(field.id)?.version !== field.version)
      )
        return jsonError('Definitions changed.', 409);
      const updates: { id: string; position: number; version: number }[] = [];
      for (const [position, field] of mutation.fields.entries()) {
        if (definitions[position].id === field.id) continue;
        updates.push({ id: field.id, position, version: field.version + 1 });
      }
      if (updates.length) {
        await tx.execute(sql`
          update ${customFieldDefinitions}
          set position = next.position, version = next.version
          from unnest(
            array[${sql.join(
              updates.map((u) => sql`${u.id}::uuid`),
              sql`, `
            )}],
            array[${sql.join(
              updates.map((u) => sql`${u.position}::integer`),
              sql`, `
            )}],
            array[${sql.join(
              updates.map((u) => sql`${u.version}::integer`),
              sql`, `
            )}]
          ) as next(id, position, version)
          where ${customFieldDefinitions}.user_id = ${userId}
            and ${customFieldDefinitions}.id = next.id
        `);
      }
      const reordered = await definitionsWithCounts(tx, userId);
      result = { definitions: reordered };
      parts.push(
        ...reordered.map((definition) => ({ fieldId: definition.id, response: definition }))
      );
    } else if (mutation.kind === 'set-value') {
      const definition = definitions.find((field) => field.id === mutation.fieldId);
      if (!definition) return jsonError('Field not found.', 404);
      if (definition.version !== mutation.definitionVersion)
        return jsonError('Definition changed.', 409);
      if (!entry || !customFieldApplies(definition, entry.format))
        return jsonError('Field does not apply to this entry.', 400);
      const value = customFieldValueSchema(definition).safeParse(mutation.value);
      if (!value.success) return jsonError(value.error.issues[0].message, 400);
      const current = await readValue(tx, userId, mutation.entryId, mutation.fieldId);
      if ((current?.version ?? null) !== mutation.expectedVersion)
        return jsonError('Value changed.', 409);
      const saved = {
        entryId: mutation.entryId,
        fieldId: mutation.fieldId,
        value: value.data,
        version: current ? current.version + 1 : 0
      };
      await tx
        .insert(customFieldValues)
        .values({ userId, ...saved })
        .onConflictDoUpdate({
          target: [customFieldValues.userId, customFieldValues.entryId, customFieldValues.fieldId],
          set: { value: saved.value, version: saved.version }
        });
      result = { value: saved };
      parts.push({ fieldId: mutation.fieldId, entryId: mutation.entryId, response: result });
    } else {
      const id = mutation.kind === 'update-definition' ? mutation.definition.id : mutation.fieldId;
      const previous = definitions.find((field) => field.id === id);
      if (!previous) return jsonError('Field not found.', 404);
      if (previous.version !== mutation.expectedVersion)
        return jsonError('Definition changed.', 409);
      const affectedEntries = (await countAffectedEntries(tx, userId, id)).get(id) ?? 0;
      if (mutation.kind === 'delete-definition') {
        if (mutation.expectedAffectedEntries !== affectedEntries)
          return jsonError('Affected entry count changed.', 409);
        await tx
          .delete(customFieldDefinitions)
          .where(and(eq(customFieldDefinitions.userId, userId), eq(customFieldDefinitions.id, id)));
        const remaining = definitions.filter((field) => field.id !== id);
        if (remaining.length) {
          await tx.execute(sql`
            update ${customFieldDefinitions}
            set position = next.position
            from unnest(
              array[${sql.join(
                remaining.map((field) => sql`${field.id}::uuid`),
                sql`, `
              )}],
              array[${sql.join(
                remaining.map((_, position) => sql`${position}::integer`),
                sql`, `
              )}]
            ) as next(id, position)
            where ${customFieldDefinitions}.user_id = ${userId}
              and ${customFieldDefinitions}.id = next.id
          `);
        }
        result = { affectedEntries };
        affectedCount = affectedEntries;
      } else {
        if (mutation.definition.version !== mutation.expectedVersion)
          return jsonError('Definition version does not match.', 400);
        const validated = customFieldDefinitionUpdateSchema(previous).safeParse(
          mutation.definition
        );
        if (!validated.success) return jsonError(validated.error.issues[0].message, 400);
        const definition = { ...validated.data, version: previous.version + 1 };
        if (
          (previous.type === 'single-choice' || previous.type === 'multiple-choice') &&
          (definition.type === 'single-choice' || definition.type === 'multiple-choice')
        ) {
          const nextIds = new Set(definition.options.map((option) => option.id));
          const removedIds = new Set(
            previous.options.filter((option) => !nextIds.has(option.id)).map((option) => option.id)
          );
          if (removedIds.size) {
            const receipts = await tx
              .select()
              .from(customFieldMutationParts)
              .where(
                and(
                  eq(customFieldMutationParts.userId, userId),
                  eq(customFieldMutationParts.fieldId, id)
                )
              );
            const toDelete = receipts.filter((receipt) =>
              responseReferencesRemovedOptions(receipt.response, removedIds)
            );
            if (toDelete.length) {
              await tx.execute(sql`
                delete from ${customFieldMutationParts}
                using unnest(
                  array[${sql.join(
                    toDelete.map((r) => sql`${r.mutationId}::uuid`),
                    sql`, `
                  )}],
                  array[${sql.join(
                    toDelete.map((r) => sql`${r.position}::integer`),
                    sql`, `
                  )}]
                ) as stale(mutation_id, position)
                where ${customFieldMutationParts}.user_id = ${userId}
                  and ${customFieldMutationParts}.mutation_id = stale.mutation_id
                  and ${customFieldMutationParts}.position = stale.position
              `);
            }
          }
        }
        await removeChoiceValues(tx, userId, previous, definition);
        await saveDefinition(
          tx,
          userId,
          definition,
          definitions.findIndex((field) => field.id === id),
          false
        );
        result = { definition, affectedEntries };
        parts.push({ fieldId: id, response: result });
      }
    }
    await tx.insert(customFieldMutations).values({
      userId,
      id: mutation.operationId,
      payload,
      kind: mutation.kind,
      partCount: parts.length,
      affectedEntries: affectedCount
    });
    if (parts.length)
      await tx.insert(customFieldMutationParts).values(
        parts.map((part, position) => ({
          userId,
          mutationId: mutation.operationId,
          position,
          fieldId: part.fieldId,
          entryId: part.entryId ?? null,
          response: part.response
        }))
      );
    return Response.json(result);
  });
};
