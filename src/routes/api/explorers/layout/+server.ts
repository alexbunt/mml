import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { explorerLayoutMutationSchema } from '#lib/explorer.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { readExplorerScope } from '#lib/server/catalog-visibility.ts';
import { db } from '#lib/server/db.ts';
import { defaultExplorerConfigForOwner } from '#lib/server/explorer-presets.ts';
import { ensureExplorers, selectExplorers } from '#lib/server/explorers.ts';
import {
  explorerLayoutMutations,
  explorerLayouts,
  mediaExplorers
} from '#lib/server/movie-schema.ts';

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  const existing = await db.transaction(
    async (tx) => {
      const [layout] = await tx
        .select({ revision: explorerLayouts.revision })
        .from(explorerLayouts)
        .where(eq(explorerLayouts.userId, userId));
      if (!layout) return null;
      const [explorers, scope] = await Promise.all([
        selectExplorers(tx, userId),
        readExplorerScope(tx, userId)
      ]);
      return { revision: layout.revision, explorers, scope };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
  if (existing) return Response.json(existing);
  return db.transaction(async (tx) => {
    const explorers = await ensureExplorers(tx, userId);
    const [layout] = await tx
      .select()
      .from(explorerLayouts)
      .where(eq(explorerLayouts.userId, userId));
    const scope = await readExplorerScope(tx, userId);
    return Response.json({ revision: layout.revision, explorers, scope });
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, explorerLayoutMutationSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data: mutation, payload } = parsed;
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    const explorers = await ensureExplorers(tx, userId);
    const [layout] = await tx
      .select()
      .from(explorerLayouts)
      .where(eq(explorerLayouts.userId, userId));
    const current = { revision: layout.revision, explorers };
    const [previous] = await tx
      .select()
      .from(explorerLayoutMutations)
      .where(and(eq(explorerLayoutMutations.userId, userId), eq(explorerLayoutMutations.id, key)));
    if (previous) {
      if (previous.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
      return Response.json(current);
    }
    if (mutation.revision !== layout.revision) return Response.json(current, { status: 409 });

    if (mutation.kind === 'add') {
      const config = await defaultExplorerConfigForOwner(tx, userId);
      const [inserted] = await tx
        .insert(mediaExplorers)
        .values({
          id: mutation.id,
          userId,
          name: mutation.name,
          position: (explorers.at(-1)?.position ?? 0) + 1024,
          working: config,
          version: 1,
          updatedAt: new Date().toISOString()
        })
        .onConflictDoNothing()
        .returning({ id: mediaExplorers.id });
      if (!inserted) return jsonError('Explorer ID already exists.', 409);
    } else if (mutation.kind === 'reorder') {
      if (
        mutation.ids.length !== explorers.length ||
        new Set(mutation.ids).size !== explorers.length ||
        mutation.ids.some((id) => !explorers.some((item) => item.id === id))
      )
        return jsonError('Order must contain each Explorer exactly once.', 400);
      for (const [index, id] of mutation.ids.entries()) {
        await tx
          .update(mediaExplorers)
          .set({ position: (index + 1) * 1024 })
          .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, id)));
      }
    } else {
      if (!explorers.some((item) => item.id === mutation.id))
        return jsonError('Explorer not found.', 404);
      const where = and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, mutation.id));
      if (mutation.kind === 'remove') await tx.delete(mediaExplorers).where(where);
      else await tx.update(mediaExplorers).set({ name: mutation.name }).where(where);
    }
    await tx
      .update(explorerLayouts)
      .set({ revision: layout.revision + 1 })
      .where(eq(explorerLayouts.userId, userId));
    await tx.insert(explorerLayoutMutations).values({ userId, id: key, payload });
    return Response.json({
      revision: layout.revision + 1,
      explorers: await selectExplorers(tx, userId)
    });
  });
};
