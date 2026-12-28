import { createHash } from 'node:crypto';
import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { catalogEntrySchema, type CatalogEntry } from '#lib/catalog.ts';
import { catalogEntryColumns, writeCatalogEntry } from '#lib/server/catalog.ts';
import {
  createCatalogMembership,
  replayCatalogMembership
} from '#lib/server/catalog-membership.ts';
import { db } from '#lib/server/db.ts';
import { catalog, catalogMutations } from '#lib/server/movie-schema.ts';

const additionSchema = z.strictObject({ entry: catalogEntrySchema, track: z.boolean() });

export const GET: RequestHandler = async ({ request }) => {
  const rows = await db
    .select({ entry: catalogEntryColumns, revision: catalog.revision })
    .from(catalog)
    .where(
      sql`${catalog.id} not in (
      with recursive blocked_entries(id) as (
        select id from catalog where blocked
        union
        select child.id from catalog child
        join blocked_entries parent on child.parent_id = parent.id
      )
      select id from blocked_entries
    )`
    )
    .orderBy(catalog.id);
  const hash = createHash('sha256');
  for (const row of rows) hash.update(`${row.entry.id}:${row.revision}\n`);
  const etag = `W/"catalog-${hash.digest('hex')}"`;
  if (request.headers.get('If-None-Match') === etag)
    return new Response(null, { status: 304, headers: { etag } });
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
      .select({ entry: catalogEntryColumns, track: catalogMutations.collect })
      .from(catalogMutations)
      .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
      .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

    if (previous) {
      const entry = previous.entry as CatalogEntry;
      return { entry, library: await replayCatalogMembership(tx, userId, entry, previous.track) };
    }

    const { entry: proposed, track } = input.data;
    const written = await writeCatalogEntry(tx, proposed);
    if ('message' in written) return written;
    const { entry } = written;

    await tx
      .insert(catalogMutations)
      .values({ userId, id: mutationId, entryId: entry.id, collect: track });
    return { entry, library: await createCatalogMembership(tx, userId, entry, track) };
  });
  return 'status' in result
    ? Response.json({ message: result.message }, { status: result.status })
    : Response.json(result);
};
