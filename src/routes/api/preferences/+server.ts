import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { explorerFormattingSchema, type ExplorerFormatting } from '#lib/explorer.ts';
import { normalizeExplorerFormatting } from '#lib/explorer-formatting.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { db, lockAdvisory, type DbTransaction } from '#lib/server/db.ts';
import {
  userDisplayPreferenceMutations,
  userDisplayPreferences
} from '#lib/server/movie-schema.ts';

const mutationSchema = z.strictObject({
  formatting: explorerFormattingSchema.nullable()
});

async function readPreferences(
  tx: Pick<DbTransaction, 'select'>,
  userId: string
): Promise<{ formatting: ExplorerFormatting | null }> {
  const [row] = await tx
    .select({ formatting: userDisplayPreferences.formatting })
    .from(userDisplayPreferences)
    .where(eq(userDisplayPreferences.userId, userId));
  if (!row) return { formatting: null };
  const parsed = explorerFormattingSchema.safeParse(row.formatting);
  const normalized = parsed.success ? normalizeExplorerFormatting(parsed.data) : undefined;
  return { formatting: normalized ?? null };
}

export const GET: RequestHandler = async ({ locals }) => {
  return Response.json(await readPreferences(db, locals.user!.id));
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, mutationSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data, payload } = parsed;
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    await lockAdvisory(tx, `preferences:${userId}`);
    const [previous] = await tx
      .select()
      .from(userDisplayPreferenceMutations)
      .where(
        and(
          eq(userDisplayPreferenceMutations.userId, userId),
          eq(userDisplayPreferenceMutations.id, key)
        )
      );
    if (previous) {
      if (previous.payload !== payload) {
        return jsonError('Mutation ID already used with a different payload.', 409);
      }
      return Response.json(await readPreferences(tx, userId));
    }

    const normalized = data.formatting ? normalizeExplorerFormatting(data.formatting) : undefined;
    if (!normalized) {
      await tx.delete(userDisplayPreferences).where(eq(userDisplayPreferences.userId, userId));
    } else {
      const updatedAt = new Date().toISOString();
      await tx
        .insert(userDisplayPreferences)
        .values({ userId, formatting: normalized, updatedAt })
        .onConflictDoUpdate({
          target: [userDisplayPreferences.userId],
          set: { formatting: normalized, updatedAt }
        });
    }
    await tx.insert(userDisplayPreferenceMutations).values({ userId, id: key, payload });
    return Response.json(await readPreferences(tx, userId));
  });
};
