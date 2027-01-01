import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { db, type DbTransaction } from '#lib/server/db.ts';
import { lockExplorersOwner } from '#lib/server/explorers.ts';
import { explorerFieldMutations, explorerFieldOverrides } from '#lib/server/movie-schema.ts';

const fieldIdSchema = z
  .string()
  .min(1)
  .max(100)
  .refine((id) => !id.includes('\0'));

const aliasSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .refine((value) => !value.includes('\0'))
  .nullable();

const mutationSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('set'),
      fieldId: fieldIdSchema,
      enabled: z.boolean()
    }),
    z.strictObject({
      kind: z.literal('setAlias'),
      fieldId: fieldIdSchema,
      alias: aliasSchema
    }),
    z.strictObject({ kind: z.literal('reset') })
  ])
  .refine(
    (mutation) =>
      mutation.kind !== 'set' ||
      mutation.enabled ||
      !['title', 'tracked'].includes(mutation.fieldId),
    { message: 'Required fields cannot be disabled.' }
  );

async function readPreferences(tx: Pick<DbTransaction, 'select'>, userId: string) {
  const rows = await tx
    .select({
      fieldId: explorerFieldOverrides.fieldId,
      enabled: explorerFieldOverrides.enabled,
      alias: explorerFieldOverrides.alias
    })
    .from(explorerFieldOverrides)
    .where(eq(explorerFieldOverrides.userId, userId));
  const overrides: Record<string, boolean> = {};
  const aliases: Record<string, string> = {};
  for (const row of rows) {
    if (typeof row.enabled === 'boolean') overrides[row.fieldId] = row.enabled;
    if (typeof row.alias === 'string') aliases[row.fieldId] = row.alias;
  }
  return { overrides, aliases };
}

export const GET: RequestHandler = async ({ locals }) => {
  return Response.json(await readPreferences(db, locals.user!.id));
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, mutationSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data: mutation, payload } = parsed;
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    const [previous] = await tx
      .select()
      .from(explorerFieldMutations)
      .where(and(eq(explorerFieldMutations.userId, userId), eq(explorerFieldMutations.id, key)));
    if (previous) {
      if (previous.payload !== payload)
        return jsonError('Mutation ID already used with a different payload.', 409);
      return Response.json(await readPreferences(tx, userId));
    }
    if (mutation.kind === 'reset') {
      await tx.delete(explorerFieldOverrides).where(eq(explorerFieldOverrides.userId, userId));
    } else if (mutation.kind === 'set') {
      await tx
        .insert(explorerFieldOverrides)
        .values({ userId, fieldId: mutation.fieldId, enabled: mutation.enabled })
        .onConflictDoUpdate({
          target: [explorerFieldOverrides.userId, explorerFieldOverrides.fieldId],
          set: { enabled: mutation.enabled }
        });
    } else if (mutation.alias !== null) {
      await tx
        .insert(explorerFieldOverrides)
        .values({ userId, fieldId: mutation.fieldId, alias: mutation.alias })
        .onConflictDoUpdate({
          target: [explorerFieldOverrides.userId, explorerFieldOverrides.fieldId],
          set: { alias: mutation.alias }
        });
    } else {
      const [existing] = await tx
        .select({ enabled: explorerFieldOverrides.enabled })
        .from(explorerFieldOverrides)
        .where(
          and(
            eq(explorerFieldOverrides.userId, userId),
            eq(explorerFieldOverrides.fieldId, mutation.fieldId)
          )
        );
      if (existing) {
        if (existing.enabled === null) {
          await tx
            .delete(explorerFieldOverrides)
            .where(
              and(
                eq(explorerFieldOverrides.userId, userId),
                eq(explorerFieldOverrides.fieldId, mutation.fieldId)
              )
            );
        } else {
          await tx
            .update(explorerFieldOverrides)
            .set({ alias: null })
            .where(
              and(
                eq(explorerFieldOverrides.userId, userId),
                eq(explorerFieldOverrides.fieldId, mutation.fieldId)
              )
            );
        }
      }
    }
    await tx.insert(explorerFieldMutations).values({ userId, id: key, payload });
    return Response.json(await readPreferences(tx, userId));
  });
};
