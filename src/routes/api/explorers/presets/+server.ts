import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { explorerPresetKinds, explorerPresetMutationSchema } from '#lib/explorer.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import { db } from '#lib/server/db.ts';
import {
  ensureExplorerPresets,
  readExistingExplorerPresetState,
  readExplorerPresetState
} from '#lib/server/explorer-presets.ts';
import { lockExplorersOwner } from '#lib/server/explorers.ts';
import {
  explorerPresetMutations,
  explorerPresetPreferences,
  explorerPresets
} from '#lib/server/movie-schema.ts';

const presetKindSchema = z.enum(explorerPresetKinds);

export const GET: RequestHandler = async ({ url, locals }) => {
  const rawKind = url.searchParams.get('kind') ?? 'filter';
  const kind = presetKindSchema.safeParse(rawKind);
  if (!kind.success) return jsonError('Invalid preset kind.', 400);
  const userId = locals.user!.id;
  const existing = await db.transaction(
    (tx) => readExistingExplorerPresetState(tx, userId, kind.data),
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  );
  if (existing) return Response.json(existing);
  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    return Response.json(await readExplorerPresetState(tx, userId, kind.data));
  });
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const parsed = await parseIdempotentBody(request, explorerPresetMutationSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data: mutation, payload } = parsed;
  const presetKind = mutation.presetKind;
  const userId = locals.user!.id;

  return db.transaction(async (tx) => {
    await lockExplorersOwner(tx, userId);
    await ensureExplorerPresets(tx, userId, presetKind);
    const [previous] = await tx
      .select()
      .from(explorerPresetMutations)
      .where(and(eq(explorerPresetMutations.userId, userId), eq(explorerPresetMutations.id, key)));
    const current = await readExplorerPresetState(tx, userId, presetKind);
    if (previous) {
      if (previous.payload !== payload)
        return jsonError('Mutation ID already used for a different operation.', 409);
      return Response.json(current);
    }
    if (mutation.revision !== current.revision) return Response.json(current, { status: 409 });

    const prefWhere = and(
      eq(explorerPresetPreferences.userId, userId),
      eq(explorerPresetPreferences.kind, presetKind)
    );
    const presetWhere = and(
      eq(explorerPresets.userId, userId),
      eq(explorerPresets.kind, presetKind),
      eq(explorerPresets.id, mutation.id)
    );
    const existing = current.presets.find((preset) => preset.id === mutation.id);
    if (mutation.kind !== 'create' && !existing) return jsonError('Preset not found.', 404);

    if (mutation.kind === 'create' || mutation.kind === 'rename') {
      const title = mutation.title.trim();
      const titleKey = title.toLowerCase();
      const [collision] = await tx
        .select({ id: explorerPresets.id })
        .from(explorerPresets)
        .where(
          and(
            eq(explorerPresets.userId, userId),
            eq(explorerPresets.kind, presetKind),
            eq(explorerPresets.titleKey, titleKey)
          )
        );
      if (collision && (mutation.kind === 'create' || collision.id !== mutation.id))
        return jsonError('A preset with that title already exists.', 409);
      if (mutation.kind === 'create') {
        const [inserted] = await tx
          .insert(explorerPresets)
          .values({
            id: mutation.id,
            userId,
            kind: presetKind,
            title,
            titleKey,
            config: mutation.config
          })
          .onConflictDoNothing()
          .returning({ id: explorerPresets.id });
        if (!inserted) return jsonError('Preset ID already exists.', 409);
      } else {
        await tx.update(explorerPresets).set({ title, titleKey }).where(presetWhere);
      }
    } else if (mutation.kind === 'overwrite') {
      await tx.update(explorerPresets).set({ config: mutation.config }).where(presetWhere);
    } else if (mutation.kind === 'default') {
      await tx.update(explorerPresetPreferences).set({ defaultId: mutation.id }).where(prefWhere);
    } else {
      const [preferences] = await tx.select().from(explorerPresetPreferences).where(prefWhere);
      await tx.delete(explorerPresets).where(presetWhere);
      const originalDefaultId =
        preferences.originalDefaultId === mutation.id ? null : preferences.originalDefaultId;
      const defaultId =
        preferences.defaultId === mutation.id
          ? originalDefaultId && current.presets.some((preset) => preset.id === originalDefaultId)
            ? originalDefaultId
            : null
          : preferences.defaultId;
      await tx
        .update(explorerPresetPreferences)
        .set({ originalDefaultId, defaultId })
        .where(prefWhere);
    }
    await tx
      .update(explorerPresetPreferences)
      .set({ revision: current.revision + 1 })
      .where(prefWhere);
    await tx.insert(explorerPresetMutations).values({ userId, id: key, payload });
    return Response.json(await readExplorerPresetState(tx, userId, presetKind));
  });
};
