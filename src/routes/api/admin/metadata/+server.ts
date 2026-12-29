import type { RequestHandler } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError } from '#lib/server/api.ts';
import {
  lockMetadata,
  mergeMetadata,
  detachMetadataSource,
  resolveMetadataId
} from '#lib/server/metadata.ts';
import { metadataIdentities as identities } from '#lib/server/metadata-schema.ts';

const id = z.uuid();
const name = z.string().trim().min(1).max(500).nullable();
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), id, name }),
  z.strictObject({ action: z.literal('merge'), targetId: id, sourceId: id, name: name.optional() }),
  z.strictObject({ action: z.literal('detach'), id, sourceId: id })
]);

export const POST: RequestHandler = async ({ locals, request }) => {
  const parsed = action.safeParse(await request.json().catch(() => null));
  return withAdministrator(locals.user!.id, async (tx) => {
    if (!parsed.success) return jsonError('Invalid metadata action.', 400);
    await lockMetadata(tx);
    const data = parsed.data;
    if (data.action === 'rename') {
      const identityId = await resolveMetadataId(tx, data.id);
      const updated = await tx
        .update(identities)
        .set({ overrideName: data.name })
        .where(eq(identities.id, identityId))
        .returning({ id: identities.id });
      return updated.length
        ? Response.json({ id: identityId })
        : jsonError('Identity not found.', 404);
    }
    if (data.action === 'detach') {
      const identityId = await resolveMetadataId(tx, data.id);
      const detached = await detachMetadataSource(tx, identityId, data.sourceId);
      return detached
        ? Response.json({ id: detached })
        : jsonError('Source not found or cannot be detached.', 404);
    }
    const targetId = await resolveMetadataId(tx, data.targetId);
    const sourceId = await resolveMetadataId(tx, data.sourceId);
    const result = await mergeMetadata(tx, targetId, sourceId, data.name);
    if (result === 'missing') return jsonError('Identity not found.', 404);
    if (result === 'type') return jsonError('Identity types must match.', 400);
    if (result === 'conflict') return jsonError('Choose the surviving name override.', 409);
    return Response.json({ id: targetId });
  });
};
