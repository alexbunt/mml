import { and, asc, eq } from 'drizzle-orm';
import {
  cloneExplorerConfig,
  explorerInstanceSchema,
  type ExplorerWorking,
  type ExplorerInstance
} from '../explorer';
import { lockAdvisory, type DbTransaction } from './db';
import { defaultExplorerConfigForOwner } from './explorer-presets';
import { explorerLayouts, mediaExplorers } from './movie-schema';

const explorerColumns = {
  id: mediaExplorers.id,
  name: mediaExplorers.name,
  position: mediaExplorers.position,
  working: mediaExplorers.working,
  version: mediaExplorers.version,
  updatedAt: mediaExplorers.updatedAt
};

export async function lockExplorersOwner(tx: DbTransaction, userId: string) {
  await lockAdvisory(tx, `explorers:${userId}`);
}

export async function selectExplorers(
  tx: Pick<DbTransaction, 'select'>,
  userId: string
): Promise<ExplorerInstance[]> {
  const rows = await tx
    .select(explorerColumns)
    .from(mediaExplorers)
    .where(eq(mediaExplorers.userId, userId))
    .orderBy(asc(mediaExplorers.position), asc(mediaExplorers.id));
  return rows.map((row) => explorerInstanceSchema.parse(row));
}

export async function readExplorer(
  tx: Pick<DbTransaction, 'select'>,
  userId: string,
  id: string
): Promise<ExplorerInstance | null> {
  const [row] = await tx
    .select(explorerColumns)
    .from(mediaExplorers)
    .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, id)));
  return row ? explorerInstanceSchema.parse(row) : null;
}

export async function readExistingExplorers(
  tx: Pick<DbTransaction, 'select'>,
  userId: string
): Promise<ExplorerInstance[] | null> {
  const [layout] = await tx
    .select({ revision: explorerLayouts.revision })
    .from(explorerLayouts)
    .where(eq(explorerLayouts.userId, userId));
  if (!layout) return null;
  return selectExplorers(tx, userId);
}

export async function ensureExplorers(
  tx: DbTransaction,
  userId: string
): Promise<ExplorerInstance[]> {
  await lockExplorersOwner(tx, userId);
  const [layout] = await tx
    .select()
    .from(explorerLayouts)
    .where(eq(explorerLayouts.userId, userId));
  if (layout) return selectExplorers(tx, userId);
  await tx.insert(explorerLayouts).values({ userId });
  const existing = await selectExplorers(tx, userId);
  if (existing.length > 0) return existing;
  const config = await defaultExplorerConfigForOwner(tx, userId);
  const initial: ExplorerInstance = {
    id: crypto.randomUUID(),
    name: 'Library',
    position: 1024,
    working: config,
    version: 1,
    updatedAt: new Date().toISOString()
  };
  await tx.insert(mediaExplorers).values({ userId, ...initial });
  return [initial];
}

export async function updateExplorerConfig(
  tx: DbTransaction,
  userId: string,
  current: ExplorerInstance,
  working: ExplorerWorking
): Promise<ExplorerInstance> {
  const next: ExplorerInstance = {
    ...current,
    working: cloneExplorerConfig(working),
    version: current.version + 1,
    updatedAt: new Date().toISOString()
  };
  await tx
    .update(mediaExplorers)
    .set({
      working: next.working,
      version: next.version,
      updatedAt: next.updatedAt
    })
    .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, current.id)));
  return next;
}
