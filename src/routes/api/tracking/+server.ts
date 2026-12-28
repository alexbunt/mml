import { createHash } from 'node:crypto';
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
import {
  catalogEntryColumns,
  lockCatalogClaims,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, tracking, trackingMutations } from '#lib/server/movie-schema.ts';
import { lockNotesOwner, writeTrackingNotes } from '#lib/server/notes.ts';

const uuid = z.uuid().toLowerCase();
const batchSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('queue'),
    observed: z.array(z.strictObject({ entryId: uuid, queueOrder: z.number() })),
    order: z.array(uuid)
  }),
  z.strictObject({
    kind: z.literal('season'),
    seasonId: uuid,
    upToNumber: z.int().nonnegative().optional(),
    episodeId: uuid.optional(),
    seriesTracking: trackingSchema.optional(),
    items: z.array(trackingSchema)
  }),
  z.strictObject({
    kind: z.literal('entry'),
    item: trackingSchema,
    parentTracking: trackingSchema
  })
]);

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const error = (message: string, status: number) => Response.json({ message }, { status });

async function currentRows(tx: Tx, userId: string, ids: string[]): Promise<LibraryEntry[]> {
  if (!ids.length) return [];
  const rows = await tx
    .select({ entry: catalogEntryColumns, tracking: trackingColumns })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(
      and(eq(tracking.userId, userId), inArray(tracking.entryId, ids), eq(catalog.blocked, false))
    );
  const byId = new Map(rows.map((row) => [row.tracking.entryId, row as LibraryEntry]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
}

async function receipt(tx: Tx, userId: string, id: string, kind: string, payload: string) {
  const [previous] = await tx
    .select()
    .from(trackingMutations)
    .where(and(eq(trackingMutations.userId, userId), eq(trackingMutations.id, id)));
  if (!previous) return null;
  if (previous.kind !== kind || previous.payload !== payload)
    return error('Mutation ID already used for a different operation.', 409);
  const rows = await currentRows(tx, userId, previous.entryIds);
  if (kind === 'single' && !rows[0]) return error('Entry not found.', 404);
  return Response.json(kind === 'single' ? rows[0] : rows);
}

async function saveReceipt(
  tx: Tx,
  userId: string,
  id: string,
  kind: string,
  payload: string,
  entryIds: string[]
) {
  await tx.insert(trackingMutations).values({ userId, id, kind, payload, entryIds });
}

async function queueEnd(tx: Tx, userId: string) {
  const rows = await tx
    .select({ entryId: tracking.entryId, queueOrder: tracking.queueOrder })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(
      and(
        eq(tracking.userId, userId),
        eq(tracking.deleted, false),
        eq(tracking.status, 'queued'),
        eq(catalog.blocked, false)
      )
    );
  rows.sort((a, b) => a.queueOrder - b.queueOrder || a.entryId.localeCompare(b.entryId));
  const max = rows.at(-1)?.queueOrder ?? 0;
  if (Number.isFinite(max + 1024) && max + 1024 > max) return max + 1024;
  for (let i = 0; i < rows.length; i++) {
    await tx
      .update(tracking)
      .set({ queueOrder: (i + 1) * 1024, version: sql`${tracking.version} + 1` })
      .where(and(eq(tracking.userId, userId), eq(tracking.entryId, rows[i].entryId)));
  }
  return (rows.length + 1) * 1024;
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
      .where(and(eq(tracking.userId, userId), eq(catalog.blocked, false)));
    const etag = meta.etag;
    if (match === etag) return new Response(null, { status: 304, headers: { etag } });
  }
  const rows = await db
    .select({ entry: catalogEntryColumns, tracking: trackingColumns, revision: catalog.revision })
    .from(tracking)
    .innerJoin(catalog, eq(catalog.id, tracking.entryId))
    .where(and(eq(tracking.userId, userId), eq(catalog.blocked, false)));
  const etag = `W/"tracking-${rows.length}-${rows.reduce((sum, row) => sum + row.tracking.version, 0)}-${rows.reduce((sum, row) => sum + row.revision, 0)}"`;
  return Response.json(
    rows.map(({ entry, tracking: item }) => ({ entry, tracking: item }) as LibraryEntry),
    { headers: { etag } }
  );
};

export const PUT: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const input = trackingSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return error(input.error.issues[0].message, 400);
  const next = input.data;
  const payload = createHash('sha256').update(JSON.stringify(next)).digest('hex');
  return db.transaction(async (tx) => {
    await lockCatalogClaims(tx, [next.entryId], []);
    await lockNotesOwner(tx, userId);
    const replay = await receipt(tx, userId, key.data, 'single', payload);
    if (replay) return replay;
    const [entry] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(and(eq(catalog.id, next.entryId), eq(catalog.blocked, false)))
      .for('share');
    if (!entry) return error('Entry not found.', 404);
    const [current] = await currentRows(tx, userId, [next.entryId]);
    if ((!current && next.version !== 0) || (current && current.tracking.version !== next.version))
      return current ? Response.json(current, { status: 409 }) : error('Tracking changed.', 409);
    if (next.deleted && next.review !== (current?.tracking.review ?? ''))
      return error('Review requires Library membership.', 400);
    const progressError = validateProgress(next.progress, entry as CatalogEntry);
    if (progressError) return error(progressError, 400);
    const values = trackingValues(next);
    if (current?.tracking.deleted && !next.deleted && next.status === 'queued')
      values.queueOrder = await queueEnd(tx, userId);
    const version = next.version + 1;
    if (current) {
      await tx
        .update(tracking)
        .set({ ...values, version, lastMutationId: key.data })
        .where(and(eq(tracking.userId, userId), eq(tracking.entryId, next.entryId)));
    } else {
      await tx
        .insert(tracking)
        .values({ ...values, userId, entryId: next.entryId, version, lastMutationId: key.data });
    }
    if (!current || current.tracking.notes !== next.notes)
      await writeTrackingNotes(tx, userId, next.entryId, next.notes, !current);
    await saveReceipt(tx, userId, key.data, 'single', payload, [next.entryId]);
    const [saved] = await currentRows(tx, userId, [next.entryId]);
    return Response.json(saved);
  });
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const key = uuid.safeParse(request.headers.get('Idempotency-Key'));
  if (!key.success) return error('Invalid mutation ID.', 400);
  const input = batchSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return error(input.error.issues[0].message, 400);
  const operation = input.data;
  const payload = createHash('sha256').update(JSON.stringify(operation)).digest('hex');
  return db.transaction(async (tx) => {
    if (operation.kind === 'season')
      await lockCatalogClaims(
        tx,
        [
          operation.seasonId,
          ...(operation.seriesTracking ? [operation.seriesTracking.entryId] : []),
          ...operation.items.map((item) => item.entryId)
        ],
        []
      );
    else if (operation.kind === 'entry')
      await lockCatalogClaims(tx, [operation.item.entryId, operation.parentTracking.entryId], []);
    await lockNotesOwner(tx, userId);
    const replay = await receipt(tx, userId, key.data, operation.kind, payload);
    if (replay) return replay;
    if (operation.kind === 'queue') {
      const observedIds = operation.observed.map((item) => item.entryId);
      if (
        new Set(observedIds).size !== observedIds.length ||
        new Set(operation.order).size !== observedIds.length ||
        operation.order.length !== observedIds.length ||
        operation.order.some((id) => !observedIds.includes(id))
      )
        return error('Queue order must contain each observed entry exactly once.', 400);
      if (observedIds.length) {
        const targets = await tx
          .select({ blocked: catalog.blocked })
          .from(catalog)
          .where(inArray(catalog.id, observedIds))
          .for('share');
        if (targets.some((target) => target.blocked)) return error('Entry not found.', 404);
      }
      const rows = await tx
        .select({ entryId: tracking.entryId, queueOrder: tracking.queueOrder })
        .from(tracking)
        .innerJoin(catalog, eq(catalog.id, tracking.entryId))
        .where(
          and(
            eq(tracking.userId, userId),
            eq(tracking.deleted, false),
            eq(tracking.status, 'queued'),
            eq(catalog.blocked, false)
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
        return error('Queue changed. Reload and retry.', 409);
      for (let i = 0; i < operation.order.length; i++) {
        const entryId = operation.order[i];
        const queueOrder = (i + 1) * 1024;
        if (rows.find((row) => row.entryId === entryId)?.queueOrder !== queueOrder)
          await tx
            .update(tracking)
            .set({ queueOrder, version: sql`${tracking.version} + 1` })
            .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entryId)));
      }
      await saveReceipt(tx, userId, key.data, operation.kind, payload, operation.order);
      return Response.json(await currentRows(tx, userId, operation.order));
    }
    if (operation.kind === 'entry') {
      const { item, parentTracking } = operation;
      if (item.entryId === parentTracking.entryId || parentTracking.deleted)
        return error('Invalid parent tracking.', 400);
      const targetRows = await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(
          and(
            inArray(catalog.id, [item.entryId, parentTracking.entryId]),
            eq(catalog.blocked, false)
          )
        )
        .for('share');
      const byId = new Map(targetRows.map((row) => [row.id, row as CatalogEntry]));
      const entry = byId.get(item.entryId);
      const parent = byId.get(parentTracking.entryId);
      if (!entry || !parent) return error('Entry not found.', 404);
      let validParent = false;
      if (entry.format === 'season' && parent.format === 'series') {
        validParent = entry.metadata.parentId === parent.id;
      } else if (entry.format === 'episode' && parent.format === 'series') {
        const [seasonRow] = (await tx
          .select(catalogEntryColumns)
          .from(catalog)
          .where(and(eq(catalog.id, entry.metadata.parentId), eq(catalog.blocked, false)))
          .for('share')) as CatalogEntry[];
        validParent = seasonRow?.format === 'season' && seasonRow.metadata.parentId === parent.id;
      }
      if (!validParent) return error('Parent series does not match entry.', 400);
      const current = new Map(
        (await currentRows(tx, userId, [entry.id, parent.id])).map((row) => [row.entry.id, row])
      );
      for (const [next, target] of [
        [item, entry],
        [parentTracking, parent]
      ] as const) {
        const old = current.get(next.entryId);
        if ((!old && next.version !== 0) || (old && old.tracking.version !== next.version))
          return error('Tracking changed. Reload and retry.', 409);
        if (next.deleted && next.review !== (old?.tracking.review ?? ''))
          return error('Review requires Library membership.', 400);
        const progressError = validateProgress(next.progress, target);
        if (progressError) return error(progressError, 400);
      }
      for (const next of [item, parentTracking]) {
        const values = trackingValues(next);
        const old = current.get(next.entryId);
        if (old?.tracking.deleted && !next.deleted && next.status === 'queued')
          values.queueOrder = await queueEnd(tx, userId);
        if (old)
          await tx
            .update(tracking)
            .set({ ...values, version: next.version + 1, lastMutationId: key.data })
            .where(and(eq(tracking.userId, userId), eq(tracking.entryId, next.entryId)));
        else
          await tx.insert(tracking).values({
            ...values,
            userId,
            entryId: next.entryId,
            version: 1,
            lastMutationId: key.data
          });
        if (!old || old.tracking.notes !== next.notes)
          await writeTrackingNotes(tx, userId, next.entryId, next.notes, !old);
      }
      const entryIds = [item.entryId, parentTracking.entryId];
      await saveReceipt(tx, userId, key.data, operation.kind, payload, entryIds);
      return Response.json(await currentRows(tx, userId, entryIds));
    }
    const ids = operation.items.map((item) => item.entryId);
    if (new Set(ids).size !== ids.length) return error('Duplicate episode.', 400);
    const [season] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(and(eq(catalog.id, operation.seasonId), eq(catalog.blocked, false)))
      .for('share');
    if (!season || season.format !== 'season') return error('Season not found.', 404);
    const episodeRows = await tx
      .select({ entry: catalogEntryColumns, blocked: catalog.blocked })
      .from(catalog)
      .where(and(eq(catalog.parentId, operation.seasonId), eq(catalog.format, 'episode')))
      .for('share');
    if (episodeRows.some(({ entry, blocked }) => blocked && ids.includes(entry.id)))
      return error('Entry not found.', 404);
    const episodes = episodeRows.map(({ entry }) => entry);
    if (
      !operation.episodeId &&
      isTmdbSeason(season as SeasonEntry) &&
      !seasonEpisodesLoaded(season as SeasonEntry, episodes as EpisodeEntry[])
    )
      return error('Season episode list is incomplete.', 400);
    const entries = new Map((episodes as EpisodeEntry[]).map((entry) => [entry.id, entry]));
    const parentSeriesId = (season as SeasonEntry).metadata.parentId;
    const currentIds = [...entries.keys(), ...(operation.seriesTracking ? [parentSeriesId] : [])];
    const current = new Map(
      (await currentRows(tx, userId, currentIds)).map((row) => [row.entry.id, row])
    );
    const released = releasedSeasonEpisodes(
      episodes as EpisodeEntry[],
      undefined,
      operation.upToNumber
    );
    const releasedIds = new Set(released.map((entry) => entry.id));
    const suppliedIds = new Set(ids);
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
      return error('Season action does not include all affected episodes.', 400);
    for (const item of operation.items) {
      if (item.status !== 'completed')
        return error('Season action must mark episodes watched.', 400);
      const entry = entries.get(item.entryId);
      if (!entry) return error('Episode does not belong to this season.', 400);
      const old = current.get(item.entryId);
      if ((!old && item.version !== 0) || (old && old.tracking.version !== item.version))
        return error('Tracking changed. Reload and retry.', 409);
      if (item.deleted && item.review !== (old?.tracking.review ?? ''))
        return error('Review requires Library membership.', 400);
      const progressError = validateProgress(item.progress, entry);
      if (progressError) return error(progressError, 400);
    }
    if (operation.seriesTracking) {
      const item = operation.seriesTracking;
      if (item.entryId !== parentSeriesId || item.deleted)
        return error('Invalid series tracking.', 400);
      const [seriesRow] = await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(and(eq(catalog.id, parentSeriesId), eq(catalog.blocked, false)))
        .for('share');
      if (!seriesRow || seriesRow.format !== 'series') return error('Series not found.', 404);
      const old = current.get(parentSeriesId);
      if ((!old && item.version !== 0) || (old && old.tracking.version !== item.version))
        return error('Tracking changed. Reload and retry.', 409);
      const progressError = validateProgress(item.progress, seriesRow as CatalogEntry);
      if (progressError) return error(progressError, 400);
    }
    for (const item of [
      ...operation.items,
      ...(operation.seriesTracking ? [operation.seriesTracking] : [])
    ]) {
      const values = trackingValues(item);
      const old = current.get(item.entryId);
      if (old?.tracking.deleted && !item.deleted && item.status === 'queued')
        values.queueOrder = await queueEnd(tx, userId);
      if (old)
        await tx
          .update(tracking)
          .set({ ...values, version: item.version + 1, lastMutationId: key.data })
          .where(and(eq(tracking.userId, userId), eq(tracking.entryId, item.entryId)));
      else
        await tx.insert(tracking).values({
          ...values,
          userId,
          entryId: item.entryId,
          version: 1,
          lastMutationId: key.data
        });
      if (!old || old.tracking.notes !== item.notes)
        await writeTrackingNotes(tx, userId, item.entryId, item.notes, !old);
    }
    if (operation.seriesTracking) ids.push(parentSeriesId);
    await saveReceipt(tx, userId, key.data, operation.kind, payload, ids);
    return Response.json(await currentRows(tx, userId, ids));
  });
};
