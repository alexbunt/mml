import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { jsonError } from '#lib/server/api.ts';
import { db } from '#lib/server/db.ts';
import { metadataTypes } from '#lib/server/metadata.ts';
import {
  metadataIdentities as identities,
  metadataSources as sources,
  metadataRelationships as relationships
} from '#lib/server/metadata-schema.ts';

const querySchema = z.union([
  z.strictObject({ entryId: z.uuid() }),
  z.strictObject({ type: z.enum(metadataTypes), q: z.string().trim().min(1) })
]);

export const GET: RequestHandler = async ({ url }) => {
  const query = querySchema.safeParse(Object.fromEntries(url.searchParams));
  if (!query.success) return jsonError('Invalid metadata query.', 400);
  const entryId = 'entryId' in query.data ? query.data.entryId : undefined;
  let ids: string[];
  if (entryId) {
    const rows = await db
      .select({ id: sources.identityId })
      .from(relationships)
      .innerJoin(sources, eq(relationships.sourceId, sources.id))
      .where(eq(relationships.entryId, entryId));
    ids = [...new Set(rows.map((row) => row.id))];
  } else {
    const search = query.data as { type: (typeof metadataTypes)[number]; q: string };
    const rows = await db
      .select({
        id: sources.identityId,
        name: sources.name,
        aliases: sources.aliases,
        overrideName: identities.overrideName
      })
      .from(sources)
      .innerJoin(identities, eq(sources.identityId, identities.id))
      .where(eq(identities.type, search.type));
    const term = search.q.toLocaleLowerCase();
    ids = [
      ...new Set(
        rows
          .filter((r) =>
            [r.name, ...r.aliases, r.overrideName ?? ''].some((name) =>
              name.toLocaleLowerCase().includes(term)
            )
          )
          .map((r) => r.id)
      )
    ];
  }
  if (!ids.length) return Response.json({ identities: [] });
  const rows = await db.select().from(identities).where(inArray(identities.id, ids));
  const members = await db
    .select()
    .from(sources)
    .where(inArray(sources.identityId, ids))
    .orderBy(sources.linkedAt, sources.id);
  const rels = entryId
    ? await db
        .select()
        .from(relationships)
        .where(
          and(
            eq(relationships.entryId, entryId),
            inArray(
              relationships.sourceId,
              members.map((m) => m.id)
            )
          )
        )
    : [];
  return Response.json({
    identities: rows.map((row) => {
      const ownSources = members.filter((s) => s.identityId === row.id);
      return {
        id: row.id,
        type: row.type,
        name: row.overrideName ?? ownSources[0]?.name ?? '',
        overrideName: row.overrideName,
        image: ownSources.find((s) => s.image)?.image ?? null,
        sources: ownSources.map(({ id, provider, scope, externalId, name, image, aliases }) => ({
          id,
          provider,
          scope,
          externalId,
          name,
          image,
          aliases
        })),
        relationships: rels
          .filter((r) => ownSources.some((s) => s.id === r.sourceId))
          .map(({ role, detail }) => ({ role, detail }))
      };
    })
  });
};
