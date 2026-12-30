import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CatalogEntry } from '#lib/catalog.ts';
import { trackingSchema, validateProgress, type LibraryEntry } from '#lib/tracking.ts';
import {
  isTmdbSeason,
  releasedSeasonEpisodes,
  seasonEpisodesLoaded,
  type EpisodeEntry,
  type SeasonEntry
} from '#lib/tv.ts';
import { jsonError, parseIdempotentBody, uuidSchema } from '#lib/server/api.ts';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { appendQueueOrder, lockTrackingOwner } from '#lib/server/catalog-membership.ts';
import {
  isAccessibleInAncestors,
  lockCatalogAncestors,
  unblockedCatalogCondition
} from '#lib/server/catalog-visibility.ts';
import { db, type DbTransaction } from '#lib/server/db.ts';
import { catalog, tracking, trackingMutations } from '#lib/server/movie-schema.ts';

const batchSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('queue'),
    observed: z.array(z.strictObject({ entryId: uuidSchema, queueOrder: z.number() })),
    order: z.array(uuidSchema)
  }),
  z.strictObject({
    kind: z.literal('season'),
    seasonId: uuidSchema,
    upToNumber: z.int().nonnegative().optional(),
    episodeId: uuidSchema.optional(),
    seriesTracking: trackingSchema.optional(),
    items: z.array(trackingSchema)
  }),
  z.strictObject({
    kind: z.literal('entry'),
    item: trackingSchema,
    parentTracking: trackingSchema
  })
]);

async function currentRows(
  tx: DbTransaction,
  userId: string,
  ids: string[]
): Promise<LibraryEntry[]> {
  if (!ids.length) return [];
  const rows = await tx
    .select({ entry: catalogBaseColumns, tracking: trackingColumns })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(
      and(eq(tracking.userId, userId), inArray(tracking.entryId, ids), unblockedCatalogCondition)
    );
  const hydrated = await hydrateCatalogEntries(
    tx,
    rows.map((row) => row.entry)
  );
  const byId = new Map(
    rows.map((row, index) => [
      row.tracking.entryId,
      { entry: hydrated[index], tracking: row.tracking } as LibraryEntry
    ])
  );
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

async function receipt(
  tx: DbTransaction,
  userId: string,
  id: string,
  kind: string,
  payload: string
) {
  const [previous] = await tx
    .select()
    .from(trackingMutations)
    .where(and(eq(trackingMutations.userId, userId), eq(trackingMutations.id, id)));
  if (!previous) return null;
  if (previous.kind !== kind || previous.payload !== payload)
    return jsonError('Mutation ID already used for a different operation.', 409);
  const rows = await currentRows(tx, userId, previous.entryIds);
  if (kind === 'single' && !rows[0]) return jsonError('Entry not found.', 404);
  return Response.json(kind === 'single' ? rows[0] : rows);
}

async function saveReceipt(
  tx: DbTransaction,
  userId: string,
  id: string,
  kind: string,
  payload: string,
  entryIds: string[]
) {
  await tx.insert(trackingMutations).values({ userId, id, kind, payload, entryIds });
}

function validateTracking(
  next: z.infer<typeof trackingSchema>,
  entry: CatalogEntry,
  current: LibraryEntry | undefined,
  single = false
) {
  if ((!current && next.version !== 0) || (current && current.tracking.version !== next.version))
    return single
      ? current
        ? Response.json(current, { status: 409 })
        : jsonError('Tracking changed.', 409)
      : jsonError('Tracking changed. Reload and retry.', 409);
  if (next.deleted && next.review !== (current?.tracking.review ?? ''))
    return jsonError('Review requires Library membership.', 400);
  const progressError = validateProgress(next.progress, entry);
  if (progressError) return jsonError(progressError, 400);
}

async function saveTracking(
  tx: DbTransaction,
  userId: string,
  next: z.infer<typeof trackingSchema>,
  current: LibraryEntry | undefined
) {
  const values = trackingValues(next);
  if (current?.tracking.deleted && !next.deleted && next.status === 'queued')
    values.queueOrder = await appendQueueOrder(tx, userId);
  const version = next.version + 1;
  if (current)
    await tx
      .update(tracking)
      .set({ ...values, version })
      .where(and(eq(tracking.userId, userId), eq(tracking.entryId, next.entryId)));
  else
    await tx.insert(tracking).values({
      ...values,
      userId,
      entryId: next.entryId,
      version
    });
}

async function saveTrackingBatch(
  tx: DbTransaction,
  userId: string,
  items: readonly z.infer<typeof trackingSchema>[],
  current: ReadonlyMap<string, LibraryEntry>
) {
  if (!items.length) return;
  const rows = [];
  for (const next of items) {
    const existing = current.get(next.entryId);
    const values = trackingValues(next);
    if (existing?.tracking.deleted && !next.deleted && next.status === 'queued') {
      values.queueOrder = await appendQueueOrder(tx, userId);
    }
    rows.push({
      ...values,
      userId,
      entryId: next.entryId,
      version: next.version + 1
    });
  }
  await tx
    .insert(tracking)
    .values(rows)
    .onConflictDoUpdate({
      target: [tracking.userId, tracking.entryId],
      set: {
        version: sql`excluded.version`,
        deleted: sql`excluded.deleted`,
        hidden: sql`excluded.hidden`,
        status: sql`excluded.status`,
        priority: sql`excluded.priority`,
        rating: sql`excluded.rating`,
        favourite: sql`excluded.favourite`,
        review: sql`excluded.review`,
        tags: sql`excluded.tags`,
        progress: sql`excluded.progress`,
        queueOrder: sql`excluded.queue_order`,
        history: sql`excluded.history`,
        updatedAt: sql`excluded.updated_at`
      }
    });
}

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
      .where(and(eq(tracking.userId, userId), unblockedCatalogCondition));
    const etag = meta.etag;
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
  }
  const rows = await db
    .select({
      entry: catalogBaseColumns,
      tracking: trackingColumns,
      revision: catalog.revision
    })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(and(eq(tracking.userId, userId), unblockedCatalogCondition));
  const hydrated = await hydrateCatalogEntries(
    db,
    rows.map((row) => row.entry)
  );
  const etag = `W/"tracking-${rows.length}-${rows.reduce((sum, row) => sum + row.tracking.version, 0)}-${rows.reduce((sum, row) => sum + row.revision, 0)}"`;
  return Response.json(
    rows.map(
      ({ tracking: item }, index) => ({ entry: hydrated[index], tracking: item }) as LibraryEntry
    ),
    { headers: { etag } }
  );
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const parsed = await parseIdempotentBody(request, trackingSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data: next, payload } = parsed;
  return db.transaction(async (tx) => {
    const ancestors = await lockCatalogAncestors(tx, [next.entryId]);
    if (!isAccessibleInAncestors(next.entryId, ancestors))
      return ancestors.has(next.entryId)
        ? jsonError('Entry is blocked. Refresh and try again.', 409)
        : jsonError('Entry not found.', 404);
    await lockTrackingOwner(tx, userId);
    const replay = await receipt(tx, userId, key, 'single', payload);
    if (replay) return replay;
    const [entry] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(eq(catalog.id, next.entryId));
    if (!entry) return jsonError('Entry not found.', 404);
    const [current] = await currentRows(tx, userId, [next.entryId]);
    const validationError = validateTracking(next, entry as CatalogEntry, current, true);
    if (validationError) return validationError;
    await saveTracking(tx, userId, next, current);
    await saveReceipt(tx, userId, key, 'single', payload, [next.entryId]);
    const [saved] = await currentRows(tx, userId, [next.entryId]);
    return Response.json(saved);
  });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const parsed = await parseIdempotentBody(request, batchSchema);
  if (!parsed.ok) return parsed.response;
  const { key, data: operation, payload } = parsed;
  return db.transaction(async (tx) => {
    const lockIds =
      operation.kind === 'season'
        ? [
            operation.seasonId,
            ...(operation.seriesTracking ? [operation.seriesTracking.entryId] : []),
            ...operation.items.map((item) => item.entryId)
          ]
        : operation.kind === 'entry'
          ? [operation.item.entryId, operation.parentTracking.entryId]
          : operation.observed.map((item) => item.entryId);
    const ancestors = lockIds.length ? await lockCatalogAncestors(tx, lockIds) : new Map();
    if (lockIds.some((id) => ancestors.has(id) && !isAccessibleInAncestors(id, ancestors)))
      return jsonError('Entry is blocked. Refresh and try again.', 409);
    await lockTrackingOwner(tx, userId);
    const replay = await receipt(tx, userId, key, operation.kind, payload);
    if (replay) return replay;
    if (operation.kind === 'queue') {
      const observedIds = operation.observed.map((item) => item.entryId);
      const observedIdSet = new Set(observedIds);
      if (
        observedIdSet.size !== observedIds.length ||
        new Set(operation.order).size !== observedIds.length ||
        operation.order.length !== observedIds.length ||
        operation.order.some((id) => !observedIdSet.has(id))
      )
        return jsonError('Queue order must contain each observed entry exactly once.', 400);
      if (observedIds.some((id) => !isAccessibleInAncestors(id, ancestors)))
        return jsonError('Entry not found.', 404);
      const rows = await tx
        .select({ entryId: tracking.entryId, queueOrder: tracking.queueOrder })
        .from(tracking)
        .innerJoin(catalog, eq(catalog.id, tracking.entryId))
        .where(
          and(
            eq(tracking.userId, userId),
            eq(tracking.deleted, false),
            eq(tracking.status, 'queued'),
            unblockedCatalogCondition
          )
        );
      rows.sort((a, b) => a.queueOrder - b.queueOrder || a.entryId.localeCompare(b.entryId));
      if (
        rows.length !== operation.observed.length ||
        rows.some(
          (row, i) =>
            row.entryId !== operation.observed[i].entryId ||
            row.queueOrder !== operation.observed[i].queueOrder
        )
      )
        return jsonError('Queue changed. Reload and retry.', 409);
      const currentOrderById = new Map(rows.map((row) => [row.entryId, row.queueOrder]));
      const changedEntryIds: string[] = [];
      const changedOrders: number[] = [];
      for (let i = 0; i < operation.order.length; i++) {
        const entryId = operation.order[i];
        const queueOrder = (i + 1) * 1024;
        if (currentOrderById.get(entryId) !== queueOrder) {
          changedEntryIds.push(entryId);
          changedOrders.push(queueOrder);
        }
      }
      if (changedEntryIds.length) {
        await tx.execute(sql`
          update ${tracking}
          set queue_order = next.queue_order, version = ${tracking}.version + 1
          from unnest(
            array[${sql.join(
              changedEntryIds.map((id) => sql`${id}::uuid`),
              sql`, `
            )}],
            array[${sql.join(
              changedOrders.map((order) => sql`${order}::double precision`),
              sql`, `
            )}]
          ) as next(entry_id, queue_order)
          where ${tracking}.user_id = ${userId} and ${tracking}.entry_id = next.entry_id
        `);
      }
      await saveReceipt(tx, userId, key, operation.kind, payload, operation.order);
      return Response.json(await currentRows(tx, userId, operation.order));
    }
    if (operation.kind === 'entry') {
      const { item, parentTracking } = operation;
      if (item.entryId === parentTracking.entryId || parentTracking.deleted)
        return jsonError('Invalid parent tracking.', 400);
      if (
        !isAccessibleInAncestors(item.entryId, ancestors) ||
        !isAccessibleInAncestors(parentTracking.entryId, ancestors)
      )
        return jsonError('Entry not found.', 404);
      const targetBaseRows = await tx
        .select(catalogBaseColumns)
        .from(catalog)
        .where(inArray(catalog.id, [item.entryId, parentTracking.entryId]));
      const targetRows = await hydrateCatalogEntries(tx, targetBaseRows);
      const byId = new Map(targetRows.map((row) => [row.id, row]));
      const entry = byId.get(item.entryId);
      const parent = byId.get(parentTracking.entryId);
      if (!entry || !parent) return jsonError('Entry not found.', 404);
      let validParent = false;
      if (entry.format === 'season' && parent.format === 'series') {
        validParent = entry.metadata.parentId === parent.id;
      } else if (entry.format === 'episode' && parent.format === 'series') {
        const seasonAncestor = ancestors.get(entry.metadata.parentId);
        validParent =
          seasonAncestor?.format === 'season' &&
          !seasonAncestor.blocked &&
          seasonAncestor.parentId === parent.id;
      }
      if (!validParent) return jsonError('Parent series does not match entry.', 400);
      const current = new Map(
        (await currentRows(tx, userId, [entry.id, parent.id])).map((row) => [row.entry.id, row])
      );
      for (const [next, target] of [
        [item, entry],
        [parentTracking, parent]
      ] as const) {
        const validationError = validateTracking(next, target, current.get(next.entryId));
        if (validationError) return validationError;
      }
      for (const next of [item, parentTracking])
        await saveTracking(tx, userId, next, current.get(next.entryId));
      const entryIds = [item.entryId, parentTracking.entryId];
      await saveReceipt(tx, userId, key, operation.kind, payload, entryIds);
      return Response.json(await currentRows(tx, userId, entryIds));
    }
    const ids = operation.items.map((item) => item.entryId);
    const suppliedIds = new Set(ids);
    if (suppliedIds.size !== ids.length) return jsonError('Duplicate episode.', 400);
    if (!isAccessibleInAncestors(operation.seasonId, ancestors))
      return jsonError('Season not found.', 404);
    const [season] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(eq(catalog.id, operation.seasonId));
    if (!season || season.format !== 'season') return jsonError('Season not found.', 404);
    const episodeBaseRows = await tx
      .select({ entry: catalogBaseColumns, blocked: catalog.blocked })
      .from(catalog)
      .where(and(eq(catalog.parentId, operation.seasonId), eq(catalog.format, 'episode')))
      .for('share');
    if (episodeBaseRows.some(({ entry, blocked }) => blocked && suppliedIds.has(entry.id)))
      return jsonError('Entry is blocked. Refresh and try again.', 409);
    const allEpisodes = (await hydrateCatalogEntries(
      tx,
      episodeBaseRows.map(({ entry }) => entry)
    )) as EpisodeEntry[];
    const visibleEpisodes = episodeBaseRows.flatMap(({ blocked }, index) =>
      blocked ? [] : [allEpisodes[index]]
    );
    if (
      !operation.episodeId &&
      isTmdbSeason(season as SeasonEntry) &&
      !seasonEpisodesLoaded(season as SeasonEntry, allEpisodes)
    )
      return jsonError('Season episode list is incomplete.', 400);
    const entries = new Map(visibleEpisodes.map((entry) => [entry.id, entry]));
    const parentSeriesId = (season as SeasonEntry).metadata.parentId;
    const currentIds = [...entries.keys(), ...(operation.seriesTracking ? [parentSeriesId] : [])];
    const current = new Map(
      (await currentRows(tx, userId, currentIds)).map((row) => [row.entry.id, row])
    );
    const released = releasedSeasonEpisodes(visibleEpisodes, undefined, operation.upToNumber);
    const releasedIds = new Set(released.map((entry) => entry.id));
    if (
      operation.episodeId
        ? operation.upToNumber !== undefined ||
          ids.length !== 1 ||
          ids[0] !== operation.episodeId ||
          !entries.has(operation.episodeId)
        : ids.some((id) => !releasedIds.has(id)) ||
          released.some((entry) => {
            const old = current.get(entry.id);
            return (!old || old.tracking.status !== 'completed') && !suppliedIds.has(entry.id);
          })
    )
      return jsonError('Season action does not include all affected episodes.', 400);
    for (const item of operation.items) {
      if (item.status !== 'completed')
        return jsonError('Season action must mark episodes watched.', 400);
      const entry = entries.get(item.entryId);
      if (!entry) return jsonError('Episode does not belong to this season.', 400);
      const validationError = validateTracking(item, entry, current.get(item.entryId));
      if (validationError) return validationError;
    }
    if (operation.seriesTracking) {
      const item = operation.seriesTracking;
      if (item.entryId !== parentSeriesId || item.deleted)
        return jsonError('Invalid series tracking.', 400);
      if (!isAccessibleInAncestors(parentSeriesId, ancestors))
        return jsonError('Series not found.', 404);
      const [seriesRow] = await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(eq(catalog.id, parentSeriesId));
      if (!seriesRow || seriesRow.format !== 'series') return jsonError('Series not found.', 404);
      const validationError = validateTracking(
        item,
        seriesRow as CatalogEntry,
        current.get(parentSeriesId)
      );
      if (validationError) return validationError;
    }
    await saveTrackingBatch(
      tx,
      userId,
      [...operation.items, ...(operation.seriesTracking ? [operation.seriesTracking] : [])],
      current
    );
    if (operation.seriesTracking) ids.push(parentSeriesId);
    await saveReceipt(tx, userId, key, operation.kind, payload, ids);
    return Response.json(await currentRows(tx, userId, ids));
  });
};
