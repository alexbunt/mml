import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { jsonError, parseIdempotentBody, uuidSchema } from '#lib/server/api.ts';
import { accessibleEntry, unblockedCatalogCondition } from '#lib/server/catalog-visibility.ts';
import { db } from '#lib/server/db.ts';
import { catalog, editions, ownership, ownershipMutations } from '#lib/server/movie-schema.ts';

const ownershipSchema = z.strictObject({ editionId: uuidSchema, owned: z.boolean() });

export const GET: RequestHandler = async ({ locals }) => {
  const rows = await db
    .select({ editionId: ownership.editionId })
    .from(ownership)
    .innerJoin(editions, eq(editions.id, ownership.editionId))
    .innerJoin(catalog, eq(catalog.id, editions.entryId))
    .where(and(eq(ownership.userId, locals.user!.id), unblockedCatalogCondition));
  return Response.json(rows.map((row) => row.editionId));
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const parsed = await parseIdempotentBody(request, ownershipSchema);
  if (!parsed.ok) return parsed.response;
  const { key: id, data, payload } = parsed;
  const { editionId, owned } = data;
  const key = and(eq(ownership.userId, userId), eq(ownership.editionId, editionId));

  return db.transaction(async (tx) => {
    const [edition] = await tx
      .select({ id: editions.id, entryId: editions.entryId })
      .from(editions)
      .where(eq(editions.id, editionId));
    if (!edition || !(await accessibleEntry(tx, edition.entryId)))
      return jsonError('Edition not found.', 404);

    // Claim the key atomically so delayed retries never reapply an older choice.
    const [receipt] = await tx
      .insert(ownershipMutations)
      .values({ userId, id, payload })
      .onConflictDoNothing({ target: [ownershipMutations.userId, ownershipMutations.id] })
      .returning({ id: ownershipMutations.id });
    if (!receipt) {
      const [previous] = await tx
        .select({ payload: ownershipMutations.payload })
        .from(ownershipMutations)
        .where(and(eq(ownershipMutations.userId, userId), eq(ownershipMutations.id, id)));
      if (previous?.payload && previous.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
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
