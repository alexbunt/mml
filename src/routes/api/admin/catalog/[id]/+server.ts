import type { RequestHandler } from '@sveltejs/kit';
import { eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator } from '#lib/server/admin.ts';
import { jsonError, parseJsonBody, uuidSchema } from '#lib/server/api.ts';
import { lockCatalogClaims } from '#lib/server/catalog.ts';
import { catalogBlockEvents } from '#lib/server/candidate-blocks-schema.ts';
import { lockCatalogAncestors } from '#lib/server/catalog-visibility.ts';
import { lockCatalogRemoval } from '#lib/server/db.ts';
import {
  catalog,
  catalogMergeAliases,
  catalogReferences,
  catalogRemovedReferences,
  catalogRemovals,
  editions,
  fetchJobs,
  ownership,
  tracking
} from '#lib/server/movie-schema.ts';

export const PATCH: RequestHandler = async ({ params, locals, request }) =>
  withAdministrator(locals.user!.id, async (tx) => {
    const id = uuidSchema.safeParse(params.id);
    if (!id.success) return jsonError('Entry not found.', 404);
    const body = await parseJsonBody(request, z.strictObject({ blocked: z.boolean() }));
    if (!body.ok) return body.response;
    const ancestors = await lockCatalogAncestors(tx, [id.data], { shareLock: false });
    const entry = ancestors.get(id.data);
    if (!entry) return jsonError('Entry not found.', 404);
    if (entry.blocked !== body.data.blocked) {
      await tx
        .update(catalog)
        .set({ blocked: body.data.blocked, revision: sql`${catalog.revision} + 1` })
        .where(eq(catalog.id, id.data));
      if (body.data.blocked) await tx.insert(catalogBlockEvents).values({ catalogId: id.data });
    }
    return new Response(null, { status: 204 });
  });

export const DELETE: RequestHandler = async ({ params, locals }) =>
  withAdministrator(locals.user!.id, async (tx) => {
    const parsed = uuidSchema.safeParse(params.id);
    if (!parsed.success) return jsonError('Entry not found.', 404);
    const id = parsed.data;
    await lockCatalogRemoval(tx, true);

    const descendants = async () => {
      const rows = await tx.execute<{ id: string }>(sql`
        with recursive entries(id) as (
          select id from catalog where id = ${id}::uuid
          union
          select child.id from catalog child join entries parent
            on child.parent_id = parent.id
        ) select id from entries
      `);
      return rows.map((row) => row.id);
    };

    const initial = await descendants();
    if (!initial.length) return jsonError('Entry not found.', 404);
    const ancestors = await tx.execute<{ id: string }>(sql`
      with recursive parents(id, parent_id) as (
        select id, parent_id from catalog where id = ${id}::uuid
        union
        select c.id, c.parent_id from catalog c join parents p on c.id = p.parent_id
      ) select id from parents
    `);
    const parentIds = ancestors.map((row) => row.id);
    await tx
      .delete(fetchJobs)
      .where(
        or(
          inArray(fetchJobs.subjectId, [...initial, ...parentIds]),
          inArray(fetchJobs.parentId, [...initial, ...parentIds])
        )
      );
    const locked = await lockCatalogAncestors(tx, [id]);
    if (!locked.has(id)) return jsonError('Entry not found.', 404);
    const ids = await descendants();
    await lockCatalogClaims(tx, ids, []);
    await tx
      .insert(catalogRemovals)
      .values(ids.map((id) => ({ id })))
      .onConflictDoUpdate({
        target: catalogRemovals.id,
        set: { removedAt: sql`clock_timestamp()` }
      });
    await tx
      .update(catalog)
      .set({
        revision: sql`${catalog.revision} + 1`,
        metadata: sql`case when ${catalog.format} = 'season' then ${catalog.metadata} - 'loadedEpisodeNumbers' else ${catalog.metadata} end`
      })
      .where(
        inArray(
          catalog.id,
          parentIds.filter((parent) => parent !== id)
        )
      );
    await tx
      .update(catalog)
      .set({
        metadata: sql`${catalog.metadata} - 'volumeId'`,
        revision: sql`${catalog.revision} + 1`
      })
      .where(inArray(catalog.volumeId, ids));
    const editionIds = tx
      .select({ id: editions.id })
      .from(editions)
      .where(inArray(editions.entryId, ids));
    await tx.delete(ownership).where(inArray(ownership.editionId, editionIds));
    await tx.delete(editions).where(inArray(editions.entryId, ids));
    await tx.delete(tracking).where(inArray(tracking.entryId, ids));
    const references = await tx
      .select({
        provider: catalogReferences.provider,
        mediaType: catalogReferences.mediaType,
        externalId: catalogReferences.externalId
      })
      .from(catalogReferences)
      .where(inArray(catalogReferences.catalogId, ids));
    if (references.length)
      await tx
        .insert(catalogRemovedReferences)
        .values(references)
        .onConflictDoUpdate({
          target: [
            catalogRemovedReferences.provider,
            catalogRemovedReferences.mediaType,
            catalogRemovedReferences.externalId
          ],
          set: { removedAt: sql`clock_timestamp()` }
        });
    await tx.delete(catalogReferences).where(inArray(catalogReferences.catalogId, ids));
    await tx
      .delete(catalogMergeAliases)
      .where(
        or(inArray(catalogMergeAliases.entryId, ids), inArray(catalogMergeAliases.aliasId, ids))
      );
    await tx.delete(catalog).where(inArray(catalog.id, ids));
    return new Response(null, { status: 204 });
  });
