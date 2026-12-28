import { and, eq, sql } from 'drizzle-orm';
import { lockAdvisory, type DbTransaction } from './db';
import { privateNotes, tracking } from './movie-schema';

export async function lockTrackingOwner(tx: DbTransaction, userId: string) {
  await lockAdvisory(tx, `tracking:${userId}`);
}

export async function readNotes(
  tx: Pick<DbTransaction, 'select'>,
  userId: string,
  entryId: string
) {
  const [row] = await tx
    .select({
      entryId: privateNotes.entryId,
      notes: privateNotes.notes,
      version: privateNotes.version
    })
    .from(privateNotes)
    .where(and(eq(privateNotes.userId, userId), eq(privateNotes.entryId, entryId)));
  return row ?? { entryId, notes: '', version: 0 };
}

// Initial Tracking must not overwrite notes created before membership.
export async function writeTrackingNotes(
  tx: DbTransaction,
  userId: string,
  entryId: string,
  notes: string,
  initial: boolean
) {
  if (initial) {
    if (notes)
      await tx
        .insert(privateNotes)
        .values({ userId, entryId, notes, version: 1 })
        .onConflictDoNothing();
    return;
  }
  await tx
    .insert(privateNotes)
    .values({ userId, entryId, notes, version: 1 })
    .onConflictDoUpdate({
      target: [privateNotes.userId, privateNotes.entryId],
      set: { notes, version: sql`${privateNotes.version} + 1` }
    });
}

export async function updateNotes(
  tx: DbTransaction,
  userId: string,
  entryId: string,
  notes: string,
  version: number
) {
  await tx
    .insert(privateNotes)
    .values({ userId, entryId, notes, version: version + 1 })
    .onConflictDoUpdate({
      target: [privateNotes.userId, privateNotes.entryId],
      set: { notes, version: version + 1 }
    });
  await tx
    .update(tracking)
    .set({ version: sql`${tracking.version} + 1` })
    .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entryId)));
  return { entryId, notes, version: version + 1 };
}
