import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#lib/server/db.ts';
import { lockExplorersOwner } from '#lib/server/explorers.ts';
import { explorerFieldMutations, explorerFieldOverrides } from '#lib/server/movie-schema.ts';

const uuid = z.uuid().toLowerCase();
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
const error = (message: string, status: number) => Response.json({ message }, { status });

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function readOverrides(tx: Pick<Tx, 'select'>, userId: string) {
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
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const parsed = mutationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error(parsed.error.issues[0].message, 400);
  const mutation = parsed.data;
  const payload = createHash('sha256').update(JSON.stringify(mutation)).digest('hex');
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    const [previous] = await tx
      .select()
      .from(explorerFieldMutations)
      .where(
        and(eq(explorerFieldMutations.userId, userId), eq(explorerFieldMutations.id, key.data))
      );
    if (previous) {
      if (previous.payload !== payload)
        return error('Mutation ID already used with a different payload.', 409);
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
    await tx.insert(explorerFieldMutations).values({ userId, id: key.data, payload });
    return Response.json(await readOverrides(tx, userId));
  });
};
