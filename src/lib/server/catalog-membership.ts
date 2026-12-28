import { and, eq, sql } from 'drizzle-orm';
import type { CatalogEntry } from '#lib/catalog.ts';
import { newTracking, type LibraryEntry } from '#lib/tracking.ts';
import { trackingColumns, trackingValues } from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, tracking } from '#lib/server/movie-schema.ts';
import { lockNotesOwner } from '#lib/server/notes.ts';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function replayCatalogMembership(
  tx: Tx,
  userId: string,
  entry: CatalogEntry,
  track: boolean
) {
  if (!track) return null;
  await lockNotesOwner(tx, userId);
  const [row] = await tx
    .select(trackingColumns)
    .from(tracking)
    .where(
      and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id), eq(tracking.deleted, false))
    );
  return row ? ({ entry, tracking: row } satisfies LibraryEntry) : null;
}

export async function createCatalogMembership(
  tx: Tx,
  userId: string,
  entry: CatalogEntry,
  track: boolean
) {
  if (!track) return null;
  await lockNotesOwner(tx, userId);
  const [existing] = await tx
    .select(trackingColumns)
    .from(tracking)
    .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id)));
  if (existing && !existing.deleted) return { entry, tracking: existing } satisfies LibraryEntry;

  let queueOrder = existing?.queueOrder;
  if (existing?.status === 'queued') {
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
    if (Number.isFinite(max + 1024) && max + 1024 > max) queueOrder = max + 1024;
    else {
      for (let i = 0; i < rows.length; i++) {
        await tx
          .update(tracking)
          .set({ queueOrder: (i + 1) * 1024, version: sql`${tracking.version} + 1` })
          .where(and(eq(tracking.userId, userId), eq(tracking.entryId, rows[i].entryId)));
      }
      queueOrder = (rows.length + 1) * 1024;
    }
  }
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
        lastMutationId: null
      },
      setWhere: eq(tracking.deleted, true)
    })
    .returning(trackingColumns);
  return { entry, tracking: tracked } satisfies LibraryEntry;
}
