import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { defaultExplorerConfig, explorerLayoutMutationSchema } from '#lib/explorer.ts';
import { db } from '#lib/server/db.ts';
import { ensureExplorers, selectExplorers } from '#lib/server/explorers.ts';
import { explorerLayoutMutations, explorerLayouts, mediaExplorers } from '#lib/server/movie-schema.ts';

const uuid = z.uuid().toLowerCase();
const error = (message: string, status: number) => Response.json({ message }, { status });

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  return db.transaction(async (tx) => {
    const explorers = await ensureExplorers(tx, userId);
    const [layout] = await tx.select().from(explorerLayouts).where(eq(explorerLayouts.userId, userId));
    return Response.json({ revision: layout.revision, explorers });
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const parsed = explorerLayoutMutationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return error(parsed.error.issues[0].message, 400);
  const mutation = parsed.data;
  const payload = createHash('sha256').update(JSON.stringify(mutation)).digest('hex');
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    const explorers = await ensureExplorers(tx, userId);
    const [layout] = await tx.select().from(explorerLayouts).where(eq(explorerLayouts.userId, userId));
    const current = { revision: layout.revision, explorers };
    const [previous] = await tx.select().from(explorerLayoutMutations).where(
      and(eq(explorerLayoutMutations.userId, userId), eq(explorerLayoutMutations.id, key.data))
    );
    if (previous) {
      if (previous.payload !== payload) return error('Mutation ID already used for a different operation.', 409);
      return Response.json(current);
    }
    if (mutation.revision !== layout.revision) return Response.json(current, { status: 409 });

    if (mutation.kind === 'add' || mutation.kind === 'duplicate') {
      const source = mutation.kind === 'duplicate' ? explorers.find((item) => item.id === mutation.sourceId) : undefined;
      if (mutation.kind === 'duplicate' && !source) return error('Explorer not found.', 404);
      if (mutation.kind === 'duplicate' && source!.version !== mutation.sourceVersion)
        return Response.json(current, { status: 409 });
      const config = defaultExplorerConfig();
      const [inserted] = await tx.insert(mediaExplorers).values({
        id: mutation.id,
        userId,
        name: mutation.name,
        position: (explorers.at(-1)?.position ?? 0) + 1024,
        collapsed: false,
        working: mutation.kind === 'duplicate' ? mutation.working : config,
        saved: source?.saved ?? config,
        version: 1,
        updatedAt: new Date().toISOString()
      }).onConflictDoNothing().returning({ id: mediaExplorers.id });
      if (!inserted) return error('Explorer ID already exists.', 409);
    } else if (mutation.kind === 'reorder') {
      if (mutation.ids.length !== explorers.length || new Set(mutation.ids).size !== explorers.length ||
          mutation.ids.some((id) => !explorers.some((item) => item.id === id)))
        return error('Order must contain each Explorer exactly once.', 400);
      for (const [index, id] of mutation.ids.entries()) {
        await tx.update(mediaExplorers).set({ position: (index + 1) * 1024 })
          .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, id)));
      }
    } else {
      if (!explorers.some((item) => item.id === mutation.id)) return error('Explorer not found.', 404);
      const where = and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, mutation.id));
      if (mutation.kind === 'remove') await tx.delete(mediaExplorers).where(where);
      else if (mutation.kind === 'rename') await tx.update(mediaExplorers).set({ name: mutation.name }).where(where);
      else await tx.update(mediaExplorers).set({ collapsed: mutation.collapsed }).where(where);
    }
    await tx.update(explorerLayouts).set({ revision: layout.revision + 1 }).where(eq(explorerLayouts.userId, userId));
    await tx.insert(explorerLayoutMutations).values({ userId, id: key.data, payload });
    return Response.json({ revision: layout.revision + 1, explorers: await selectExplorers(tx, userId) });
  });
};
