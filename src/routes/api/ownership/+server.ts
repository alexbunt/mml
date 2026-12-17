import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '#lib/server/db.ts';
import { editions, ownership, ownershipMutations } from '#lib/server/movie-schema.ts';

const ownershipSchema = z.strictObject({ editionId: z.uuid(), owned: z.boolean() });

export const GET: RequestHandler = async ({ locals }) => {
  const rows = await db
    .select({ editionId: ownership.editionId })
    .from(ownership)
    .where(eq(ownership.userId, locals.user!.id));
  return Response.json(rows.map((row) => row.editionId));
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = ownershipSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const id = keyHeader.data.toLowerCase();
  const editionId = input.data.editionId.toLowerCase();
  const { owned } = input.data;
  const key = and(eq(ownership.userId, userId), eq(ownership.editionId, editionId));

  return db.transaction(async (tx) => {
    const [edition] = await tx
      .select({ id: editions.id })
      .from(editions)
      .where(eq(editions.id, editionId));
    if (!edition) return Response.json({ message: 'Edition not found.' }, { status: 404 });

    // Claim the key atomically so delayed retries never reapply an older choice.
    const [receipt] = await tx
      .insert(ownershipMutations)
      .values({ userId, id })
      .onConflictDoNothing({ target: [ownershipMutations.userId, ownershipMutations.id] })
      .returning({ id: ownershipMutations.id });
    if (!receipt) {
      const [current] = await tx
        .select({ editionId: ownership.editionId })
        .from(ownership)
        .where(key);
      return Response.json({ editionId, owned: Boolean(current) });
    }

    if (owned) {
      await tx
        .insert(ownership)
        .values({ userId, editionId })
        .onConflictDoNothing({ target: [ownership.userId, ownership.editionId] });
    } else {
      await tx.delete(ownership).where(key);
    }
    return Response.json({ editionId, owned });
  });
};
