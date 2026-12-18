import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogEntry } from '#lib/catalog.ts';
import { trackingSchema, validateProgress, type LibraryEntry } from '#lib/tracking.ts';
import {
  catalogEntryColumns,
  lockCatalogClaims,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, tracking } from '#lib/server/movie-schema.ts';

export const GET: RequestHandler = async ({ locals, request }) => {
  const userId = locals.user!.id;
  const match = request.headers.get('If-None-Match');
  if (match) {
    const [meta] = await db
      .select({
        etag: sql<string>`'W/"tracking-' || count(*) || '-' || coalesce(sum(${tracking.version}), 0) || '-' || coalesce(sum(${catalog.revision}), 0) || '"'`
      })
      .from(tracking)
      .innerJoin(catalog, eq(catalog.id, tracking.entryId))
      .where(eq(tracking.userId, userId));
    const etag = meta?.etag ?? 'W/"tracking-0-0-0"';
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
  }

  const rows = await db
    .select({ entry: catalogEntryColumns, tracking: trackingColumns, revision: catalog.revision })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(eq(tracking.userId, userId));
  const versionSum = rows.reduce((sum, row) => sum + row.tracking.version, 0);
  const revisionSum = rows.reduce((sum, row) => sum + row.revision, 0);
  const etag = `W/"tracking-${rows.length}-${versionSum}-${revisionSum}"`;
  return Response.json(
    rows.map(({ entry, tracking: item }) => ({ entry, tracking: item }) as LibraryEntry),
    { headers: { etag } }
  );
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = trackingSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const next = input.data;
  const entryId = next.entryId.toLowerCase();
  const mutationId = keyHeader.data.toLowerCase();
  const key = and(eq(tracking.userId, userId), eq(tracking.entryId, entryId));

  return db.transaction(async (tx) => {
    // Serialize validation with season imports that can tighten the runtime bound.
    if (next.progress.format === 'episode') await lockCatalogClaims(tx, [entryId], []);
    const [current] = await tx
      .select({
        lastMutationId: tracking.lastMutationId,
        entry: catalogEntryColumns,
        tracking: trackingColumns
      })
      .from(tracking)
      .innerJoin(catalog, eq(catalog.id, tracking.entryId))
      .where(key)
      .for('update', { of: tracking });
    if (!current) return Response.json({ message: 'Entry not found.' }, { status: 404 });

    const entry = current.entry as CatalogEntry;
    const version = next.version + 1;
    if (current.lastMutationId === mutationId && current.tracking.version === version) {
      return Response.json({ entry, tracking: current.tracking } satisfies LibraryEntry);
    }
    if (current.tracking.deleted || current.tracking.version !== next.version) {
      return Response.json({ entry, tracking: current.tracking } satisfies LibraryEntry, {
        status: 409
      });
    }
    const progressError = validateProgress(next.progress, entry);
    if (progressError) return Response.json({ message: progressError }, { status: 400 });

    const values = { ...trackingValues(next), version };
    await tx
      .update(tracking)
      .set({ ...values, lastMutationId: mutationId })
      .where(key);
    return Response.json({
      entry,
      tracking: { entryId, ...values }
    } satisfies LibraryEntry);
  });
};
