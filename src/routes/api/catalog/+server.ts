import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  catalogEntrySchema,
  mergeConflictMessage,
  reconcileCatalogIdentity,
  sortReferences,
  type CatalogEntry
} from '#lib/catalog.ts';
import { newTracking, type CollectionEntry } from '#lib/tracking.ts';
import {
  catalogEntryColumns,
  findCatalogClaims,
  lockCatalogClaims,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import {
  catalog,
  catalogMutations,
  catalogReferences,
  tracking
} from '#lib/server/movie-schema.ts';

const additionSchema = z.strictObject({ entry: catalogEntrySchema, collect: z.boolean() });

async function readCatalogEtag() {
  const [meta] = await db
    .select({
      etag: sql<string>`'W/"catalog-' || count(*) || '-' || coalesce(sum(${catalog.revision}), 0) || '"'`
    })
    .from(catalog);
  return meta?.etag ?? 'W/"catalog-0-0"';
}

export const GET: RequestHandler = async ({ request }) => {
  const match = request.headers.get('If-None-Match');
  if (match) {
    const etag = await readCatalogEtag();
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
  }
  const rows = await db
    .select({ entry: catalogEntryColumns, revision: catalog.revision })
    .from(catalog);
  const etag = `W/"catalog-${rows.length}-${rows.reduce((sum, row) => sum + row.revision, 0)}"`;
  return Response.json(
    rows.map((row) => row.entry as CatalogEntry),
    { headers: { etag } }
  );
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = additionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const mutationId = keyHeader.data.toLowerCase();
  const result = await db.transaction(async (tx) => {
    // Serialize replays of the same action without retaining a copy of personal Tracking.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${mutationId}`}, 0))`
    );
    const [previous] = await tx
      .select({ entry: catalogEntryColumns, collect: catalogMutations.collect })
      .from(catalogMutations)
      .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
      .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

    if (previous) {
      const entry = previous.entry as CatalogEntry;
      if (!previous.collect) return { entry, collection: null };
      const [row] = await tx
        .select(trackingColumns)
        .from(tracking)
        .where(
          and(
            eq(tracking.userId, userId),
            eq(tracking.entryId, entry.id),
            eq(tracking.deleted, false)
          )
        );
      return {
        entry,
        collection: row ? ({ entry, tracking: row } satisfies CollectionEntry) : null
      };
    }

    const { entry: proposed, collect } = input.data;
    proposed.id = proposed.id.toLowerCase();
    const sortedRefs = sortReferences(proposed.references);
    await lockCatalogClaims(tx, [proposed.id], sortedRefs);

    const claims = await findCatalogClaims(tx, [proposed.id], sortedRefs);
    const match = reconcileCatalogIdentity(
      { id: proposed.id, references: sortedRefs },
      claims,
      (claim) => claim
    );
    if (match.kind === 'conflict') return null;

    let entry: CatalogEntry;
    if (match.kind === 'reuse') {
      entry = match.entry;
    } else {
      await tx.insert(catalog).values({
        id: proposed.id,
        format: proposed.format,
        title: proposed.title,
        year: proposed.year,
        poster: proposed.poster,
        overview: proposed.overview,
        classifications: proposed.classifications,
        metadata: proposed.metadata,
        revision: 1
      });
      if (sortedRefs.length) {
        await tx.insert(catalogReferences).values(
          sortedRefs.map((ref) => ({
            catalogId: proposed.id,
            provider: ref.provider,
            mediaType: ref.mediaType,
            externalId: ref.externalId
          }))
        );
      }
      entry = { ...proposed, references: sortedRefs };
    }

    await tx
      .insert(catalogMutations)
      .values({ userId, id: mutationId, entryId: entry.id, collect });
    if (!collect) return { entry, collection: null };

    const initial = trackingValues(newTracking(entry, Date.now()));
    const [collected] = await tx
      .insert(tracking)
      .values({ ...initial, userId, entryId: entry.id, version: 1 })
      .onConflictDoUpdate({
        target: [tracking.userId, tracking.entryId],
        set: { ...initial, version: sql`${tracking.version} + 1`, lastMutationId: null },
        setWhere: eq(tracking.deleted, true)
      })
      .returning(trackingColumns);
    if (collected)
      return { entry, collection: { entry, tracking: collected } satisfies CollectionEntry };

    // Conflict with an active membership: leave Tracking untouched.
    const [existing] = await tx
      .select(trackingColumns)
      .from(tracking)
      .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id)));
    return { entry, collection: { entry, tracking: existing } satisfies CollectionEntry };
  });
  return result === null
    ? Response.json({ message: mergeConflictMessage }, { status: 409 })
    : Response.json(result);
};
