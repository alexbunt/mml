import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError } from '#lib/server/api.ts';
import { db, type DbTransaction } from '#lib/server/db.ts';
import {
  lockMetadata,
  mergeMetadata,
  detachMetadataSource,
  resolveMetadataId
} from '#lib/server/metadata.ts';
import {
  metadataIdentities as identities,
  metadataRelationships as relationships,
  metadataSources as sources
} from '#lib/server/metadata-schema.ts';
import { catalog } from '#lib/server/movie-schema.ts';

const id = z.uuid();
const name = z.string().trim().min(1).max(500).nullable();
const action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), id, name }),
  z.strictObject({ action: z.literal('merge'), targetId: id, sourceId: id, name: name.optional() }),
  z.strictObject({ action: z.literal('detach'), id, sourceId: id })
]);

async function linkedClassificationEntries(tx: DbTransaction, identityIds: string[]) {
  if (!identityIds.length) return [];
  const rows = await tx
    .select({ entryId: relationships.entryId })
    .from(relationships)
    .innerJoin(sources, eq(relationships.sourceId, sources.id))
    .where(
      and(
        eq(relationships.type, 'classification'),
        inArray(sources.identityId, identityIds)
      )
    );
  return [...new Set(rows.map((row) => row.entryId))];
}

export const POST: RequestHandler = async ({ locals, request }) => {
  const parsed = action.safeParse(await request.json().catch(() => null));
  let affectedEntryIds: string[] = [];
  const response = await withAdministrator(locals.user!.id, async (tx) => {
    if (!parsed.success) return jsonError('Invalid metadata action.', 400);
    await lockMetadata(tx);
    const data = parsed.data;
    if (data.action === 'rename') {
      const identityId = await resolveMetadataId(tx, data.id);
      const updated = await tx
        .update(identities)
        .set({ overrideName: data.name })
        .where(eq(identities.id, identityId))
        .returning({ id: identities.id, type: identities.type });
      if (!updated.length) return jsonError('Identity not found.', 404);
      if (updated[0].type === 'classification') {
        affectedEntryIds = await linkedClassificationEntries(tx, [identityId]);
      }
      return Response.json({ id: identityId });
    }
    if (data.action === 'detach') {
      const identityId = await resolveMetadataId(tx, data.id);
      const [existing] = await tx
        .select({ type: identities.type })
        .from(identities)
        .where(eq(identities.id, identityId));
      const detached = await detachMetadataSource(tx, identityId, data.sourceId);
      if (!detached) return jsonError('Source not found or cannot be detached.', 404);
      if (existing?.type === 'classification') {
        affectedEntryIds = await linkedClassificationEntries(tx, [identityId, detached]);
      }
      return Response.json({ id: detached });
    }
    const targetId = await resolveMetadataId(tx, data.targetId);
    const sourceId = await resolveMetadataId(tx, data.sourceId);
    const result = await mergeMetadata(tx, targetId, sourceId, data.name);
    if (result === 'missing') return jsonError('Identity not found.', 404);
    if (result === 'type') return jsonError('Identity types must match.', 400);
    if (result === 'conflict') return jsonError('Choose the surviving name override.', 409);
    const [target] = await tx
      .select({ type: identities.type })
      .from(identities)
      .where(eq(identities.id, targetId));
    if (target?.type === 'classification') {
      affectedEntryIds = await linkedClassificationEntries(tx, [targetId]);
    }
    return Response.json({ id: targetId });
  });
  if (affectedEntryIds.length) {
    // Bump outside the shared-metadata transaction so lock ordering never inverts with catalog locks.
    await db
      .update(catalog)
      .set({ revision: sql`${catalog.revision} + 1` })
      .where(inArray(catalog.id, affectedEntryIds));
  }
  return response;
};
