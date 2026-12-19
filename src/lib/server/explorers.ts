import { and, asc, eq, sql } from 'drizzle-orm';
import {
  cloneExplorerConfig,
  defaultExplorerConfig,
  explorerInstanceSchema,
  type ExplorerConfig,
  type ExplorerInstance
} from '../explorer';
import { db } from './db';
import { explorerLayouts, mediaExplorers } from './movie-schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const explorerColumns = {
  id: mediaExplorers.id,
  name: mediaExplorers.name,
  position: mediaExplorers.position,
  collapsed: mediaExplorers.collapsed,
  working: mediaExplorers.working,
  saved: mediaExplorers.saved,
  version: mediaExplorers.version,
  updatedAt: mediaExplorers.updatedAt
};

export async function lockExplorersOwner(tx: Tx, userId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`explorers:${userId}`}, 0))`
  );
}

export async function selectExplorers(
  tx: Pick<Tx, 'select'>,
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
  tx: Pick<Tx, 'select'>,
  userId: string,
  id: string
): Promise<ExplorerInstance | null> {
  const [row] = await tx
    .select(explorerColumns)
    .from(mediaExplorers)
    .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, id)));
  return row ? explorerInstanceSchema.parse(row) : null;
}

export async function ensureExplorers(tx: Tx, userId: string): Promise<ExplorerInstance[]> {
  await lockExplorersOwner(tx, userId);
  const [layout] = await tx.select().from(explorerLayouts).where(eq(explorerLayouts.userId, userId));
  if (layout) return selectExplorers(tx, userId);
  await tx.insert(explorerLayouts).values({ userId });
  const existing = await selectExplorers(tx, userId);
  if (existing.length > 0) return existing;
  const config = defaultExplorerConfig();
  const initial: ExplorerInstance = {
    id: crypto.randomUUID(),
    name: 'Library',
    position: 1024,
    collapsed: false,
    working: config,
    saved: cloneExplorerConfig(config),
    version: 1,
    updatedAt: new Date().toISOString()
  };
  await tx.insert(mediaExplorers).values({ userId, ...initial });
  return [initial];
}

export async function updateExplorerConfig(
  tx: Tx,
  userId: string,
  current: ExplorerInstance,
  working: ExplorerConfig,
  saved: ExplorerConfig
): Promise<ExplorerInstance> {
  const next: ExplorerInstance = {
    ...current,
    working: cloneExplorerConfig(working),
    saved: cloneExplorerConfig(saved),
    version: current.version + 1,
    updatedAt: new Date().toISOString()
  };
  await tx
    .update(mediaExplorers)
    .set({
      working: next.working,
      saved: next.saved,
      version: next.version,
      updatedAt: next.updatedAt
    })
    .where(and(eq(mediaExplorers.userId, userId), eq(mediaExplorers.id, current.id)));
  return next;
}
