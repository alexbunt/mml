import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { explorerPresetMutationSchema } from '#lib/explorer.ts';
import { db } from '#lib/server/db.ts';
import { ensureExplorerPresets, readExplorerPresetState } from '#lib/server/explorer-presets.ts';
import { lockExplorersOwner } from '#lib/server/explorers.ts';
import {
  explorerPresetMutations,
  explorerPresetPreferences,
  explorerPresets
} from '#lib/server/movie-schema.ts';

const uuid = z.uuid().toLowerCase();
const error = (message: string, status: number) => Response.json({ message }, { status });

export const GET: RequestHandler = async ({ locals }) => {
  const userId = locals.user!.id;
  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    await ensureExplorerPresets(tx, userId);
    return Response.json(await readExplorerPresetState(tx, userId));
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const body: unknown = await request.json().catch(() => null);
  const parsed = explorerPresetMutationSchema.safeParse(body);
  if (!parsed.success) return error(parsed.error.issues[0].message, 400);
  const mutation = parsed.data;
  const payload = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    await ensureExplorerPresets(tx, userId);
    const [previous] = await tx
      .select()
      .from(explorerPresetMutations)
      .where(
        and(eq(explorerPresetMutations.userId, userId), eq(explorerPresetMutations.id, key.data))
      );
    const current = await readExplorerPresetState(tx, userId);
    if (previous) {
      if (previous.payload !== payload)
        return error('Mutation ID already used for a different operation.', 409);
      return Response.json(current);
    }
    if (mutation.revision !== current.revision) return Response.json(current, { status: 409 });

    const where = and(eq(explorerPresets.userId, userId), eq(explorerPresets.id, mutation.id));
    const existing = current.presets.find((preset) => preset.id === mutation.id);
    if (mutation.kind !== 'create' && !existing) return error('Preset not found.', 404);

    if (mutation.kind === 'create' || mutation.kind === 'rename') {
      const title = mutation.title.trim();
      const titleKey = title.toLowerCase();
      const [collision] = await tx
        .select({ id: explorerPresets.id })
        .from(explorerPresets)
        .where(and(eq(explorerPresets.userId, userId), eq(explorerPresets.titleKey, titleKey)));
      if (collision && (mutation.kind === 'create' || collision.id !== mutation.id))
        return error('A preset with that title already exists.', 409);
      if (mutation.kind === 'create') {
        const [inserted] = await tx
          .insert(explorerPresets)
          .values({
            id: mutation.id,
            userId,
            title,
            titleKey,
            config: mutation.config
          })
          .onConflictDoNothing()
          .returning({ id: explorerPresets.id });
        if (!inserted) return error('Preset ID already exists.', 409);
      } else {
        await tx.update(explorerPresets).set({ title, titleKey }).where(where);
      }
    } else if (mutation.kind === 'overwrite') {
      await tx.update(explorerPresets).set({ config: mutation.config }).where(where);
    } else if (mutation.kind === 'default') {
      await tx
        .update(explorerPresetPreferences)
        .set({ defaultId: mutation.id })
        .where(eq(explorerPresetPreferences.userId, userId));
    } else {
      const [preferences] = await tx
        .select()
        .from(explorerPresetPreferences)
        .where(eq(explorerPresetPreferences.userId, userId));
      await tx.delete(explorerPresets).where(where);
      const originalTrackedId =
        preferences.originalTrackedId === mutation.id ? null : preferences.originalTrackedId;
      const defaultId =
        preferences.defaultId === mutation.id
          ? originalTrackedId && current.presets.some((preset) => preset.id === originalTrackedId)
            ? originalTrackedId
            : null
          : preferences.defaultId;
      await tx
        .update(explorerPresetPreferences)
        .set({ originalTrackedId, defaultId })
        .where(eq(explorerPresetPreferences.userId, userId));
    }
    await tx
      .update(explorerPresetPreferences)
      .set({ revision: current.revision + 1 })
      .where(eq(explorerPresetPreferences.userId, userId));
    await tx.insert(explorerPresetMutations).values({ userId, id: key.data, payload });
    return Response.json(await readExplorerPresetState(tx, userId));
  });
};
