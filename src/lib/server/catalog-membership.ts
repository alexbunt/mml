import { and, eq, sql } from 'drizzle-orm';
import type { CatalogEntry } from '../catalog';
import { newTracking, type LibraryEntry } from '../tracking';
import { trackingColumns, trackingValues } from './catalog';
import { unblockedCatalogCondition } from './catalog-visibility';
import { lockAdvisory, type DbTransaction } from './db';
import { catalog, tracking } from './movie-schema';

export async function lockTrackingOwner(tx: DbTransaction, userId: string) {
  await lockAdvisory(tx, `tracking:${userId}`);
}

export async function appendQueueOrder(tx: DbTransaction, userId: string): Promise<number> {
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
  const max = rows.at(-1)?.queueOrder ?? 0;
  if (Number.isFinite(max + 1024) && max + 1024 > max) return max + 1024;
  if (rows.length) {
    const entryIds = rows.map((row) => row.entryId);
    const orders = rows.map((_, i) => (i + 1) * 1024);
    await tx.execute(sql`
      update ${tracking}
      set queue_order = next.queue_order, version = ${tracking}.version + 1
      from unnest(${sql`array[${sql.join(
        entryIds.map((id) => sql`${id}::uuid`),
        sql`, `
      )}]`}, ${sql`array[${sql.join(
        orders.map((order) => sql`${order}::double precision`),
        sql`, `
      )}]`}) as next(entry_id, queue_order)
      where ${tracking}.user_id = ${userId} and ${tracking}.entry_id = next.entry_id
    `);
  }
  return (rows.length + 1) * 1024;
}

export async function replayCatalogMembership(
  tx: DbTransaction,
  userId: string,
  entry: CatalogEntry,
  track: boolean
) {
  if (!track) return null;
  await lockTrackingOwner(tx, userId);
  const [row] = await tx
    .select(trackingColumns)
    .from(tracking)
    .where(
      and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id), eq(tracking.deleted, false))
    );
  return row ? ({ entry, tracking: row } satisfies LibraryEntry) : null;
}

export async function createCatalogMembership(
  tx: DbTransaction,
  userId: string,
  entry: CatalogEntry,
  track: boolean
) {
  if (!track) return null;
  await lockTrackingOwner(tx, userId);
  const [existing] = await tx
    .select(trackingColumns)
    .from(tracking)
    .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id)));
  if (existing && !existing.deleted) return { entry, tracking: existing } satisfies LibraryEntry;

  const queueOrder =
    existing?.status === 'queued' ? await appendQueueOrder(tx, userId) : existing?.queueOrder;
  const initial = trackingValues(newTracking(entry, Date.now()));
  const [tracked] = await tx
    .insert(tracking)
    .values({ ...initial, userId, entryId: entry.id, version: 1 })
    .onConflictDoUpdate({
      target: [tracking.userId, tracking.entryId],
      set: {
        deleted: false,
        queueOrder: queueOrder ?? sql`${tracking.queueOrder}`,
        version: sql`${tracking.version} + 1`,
        updatedAt: initial.updatedAt
      },
      setWhere: eq(tracking.deleted, true)
    })
    .returning(trackingColumns);
  return { entry, tracking: tracked } satisfies LibraryEntry;
}
