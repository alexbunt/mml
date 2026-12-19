import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { explorerMutationSchema } from '#lib/explorer.ts';
import { db } from '#lib/server/db.ts';
import {
  ensureExplorers,
  lockExplorersOwner,
  readExplorer,
  updateExplorerConfig
} from '#lib/server/explorers.ts';
import { explorerMutations } from '#lib/server/movie-schema.ts';

const uuid = z.uuid().toLowerCase();
const error = (message: string, status: number) => Response.json({ message }, { status });

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  const explorers = await db.transaction((tx) => ensureExplorers(tx, userId));
  return Response.json(explorers);
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const input = explorerMutationSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return error(input.error.issues[0].message, 400);
  const userId = locals.user!.id;
  const mutation = input.data;
  const payload = createHash('sha256').update(JSON.stringify(mutation)).digest('hex');

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    const [previous] = await tx
      .select()
      .from(explorerMutations)
      .where(and(eq(explorerMutations.userId, userId), eq(explorerMutations.id, key.data)));
    if (previous) {
      if (previous.kind !== mutation.kind || previous.payload !== payload)
        return error('Mutation ID already used for a different operation.', 409);
      const existing = await readExplorer(tx, userId, previous.explorerId);
      if (!existing) return error('Explorer not found.', 404);
      return Response.json(existing);
    }

    const current = await readExplorer(tx, userId, mutation.id);
    if (!current) return error('Explorer not found.', 404);
    if (current.version !== mutation.version) return Response.json(current, { status: 409 });

    const nextWorking = mutation.kind === 'restore' ? current.saved : mutation.working;
    const nextSaved = mutation.kind === 'save' ? mutation.working : current.saved;
    const updated = await updateExplorerConfig(tx, userId, current, nextWorking, nextSaved);
    await tx.insert(explorerMutations).values({
      userId,
      id: key.data,
      explorerId: current.id,
      kind: mutation.kind,
      payload
    });
    return Response.json(updated);
  });
};
