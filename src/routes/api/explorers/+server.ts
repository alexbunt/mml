import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { explorerMutationSchema } from '#lib/explorer.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { db } from '#lib/server/db.ts';
import {
  ensureExplorers,
  lockExplorersOwner,
  readExistingExplorers,
  readExplorer,
  updateExplorerConfig
} from '#lib/server/explorers.ts';
import { explorerMutations } from '#lib/server/movie-schema.ts';

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  const existing = await db.transaction((tx) => readExistingExplorers(tx, userId), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only'
  });
  if (existing) return Response.json(existing);
  const explorers = await db.transaction((tx) => ensureExplorers(tx, userId));
  return Response.json(explorers);
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, explorerMutationSchema);
  if (!parsed.ok) return parsed.response;
  const userId = locals.user!.id;
  const { key, data: mutation, payload } = parsed;

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    const [previous] = await tx
      .select()
      .from(explorerMutations)
      .where(and(eq(explorerMutations.userId, userId), eq(explorerMutations.id, key)));
    if (previous) {
      if (previous.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
      const existing = await readExplorer(tx, userId, previous.explorerId);
      if (!existing) return jsonError('Explorer not found.', 404);
      return Response.json(existing);
    }

    const current = await readExplorer(tx, userId, mutation.id);
    if (!current) return jsonError('Explorer not found.', 404);
    if (current.version !== mutation.version) return Response.json(current, { status: 409 });

    const updated = await updateExplorerConfig(tx, userId, current, mutation.working);
    await tx.insert(explorerMutations).values({
      userId,
      id: key,
      explorerId: current.id,
      payload
    });
    return Response.json(updated);
  });
};
