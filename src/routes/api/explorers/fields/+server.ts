import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { db, type DbTransaction } from '#lib/server/db.ts';
import { lockExplorersOwner } from '#lib/server/explorers.ts';
import { explorerFieldMutations, explorerFieldOverrides } from '#lib/server/movie-schema.ts';

const mutationSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('set'),
      fieldId: z
        .string()
        .min(1)
        .max(100)
        .refine((id) => !id.includes('\0')),
      enabled: z.boolean()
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

async function readOverrides(tx: Pick<DbTransaction, 'select'>, userId: string) {
  const rows = await tx
    .select({ fieldId: explorerFieldOverrides.fieldId, enabled: explorerFieldOverrides.enabled })
    .from(explorerFieldOverrides)
    .where(eq(explorerFieldOverrides.userId, userId));
  return { overrides: Object.fromEntries(rows.map(({ fieldId, enabled }) => [fieldId, enabled])) };
}

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    return Response.json(await readOverrides(tx, userId));
  });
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
      return Response.json(await readOverrides(tx, userId));
    }
    if (mutation.kind === 'reset') {
      await tx.delete(explorerFieldOverrides).where(eq(explorerFieldOverrides.userId, userId));
    } else {
      await tx
        .insert(explorerFieldOverrides)
        .values({ userId, fieldId: mutation.fieldId, enabled: mutation.enabled })
        .onConflictDoUpdate({
          target: [explorerFieldOverrides.userId, explorerFieldOverrides.fieldId],
          set: { enabled: mutation.enabled }
        });
    }
    await tx.insert(explorerFieldMutations).values({ userId, id: key, payload });
    return Response.json(await readOverrides(tx, userId));
  });
};
