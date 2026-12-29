import { asc, eq, sql } from 'drizzle-orm';
import type { CatalogEntry } from '../catalog';
import { lockCatalogClaims } from './catalog';
import type { DbExecutor, DbTransaction } from './db';
import { catalog, catalogMergeAliases, hiddenCatalogEntries } from './movie-schema';

export type CatalogAncestorRow = {
  id: string;
  parentId: string | null;
  format: CatalogEntry['format'];
  blocked: boolean;
};

export const unblockedCatalogCondition = sql`${catalog.id} not in (
  with recursive blocked_entries(id) as (
    select id from catalog where blocked
    union
    select child.id from catalog child
    join blocked_entries parent on child.parent_id = parent.id
  )
  select id from blocked_entries
)`;

function ancestorFilter(ids: readonly string[]) {
  return sql`${catalog.id} in (
    with recursive ancestors as (
      select id, parent_id from catalog where id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `
      )})
      union
      select parent.id, parent.parent_id from catalog parent join ancestors child on child.parent_id = parent.id
    ) select id from ancestors
  )`;
}

export async function readCatalogAncestors(
  tx: DbExecutor,
  ids: readonly string[]
): Promise<Map<string, CatalogAncestorRow>> {
  const uniqueIds = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return new Map();

  const rows = await tx
    .select({
      id: catalog.id,
      parentId: catalog.parentId,
      format: catalog.format,
      blocked: catalog.blocked
    })
    .from(catalog)
    .where(ancestorFilter(uniqueIds));
  return new Map(rows.map((row) => [row.id, row]));
}

export async function lockCatalogAncestors(
  tx: DbExecutor,
  ids: readonly string[],
  { shareLock = true }: { shareLock?: boolean } = {}
): Promise<Map<string, CatalogAncestorRow>> {
  const uniqueIds = [...new Set(ids.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return new Map();

  const ancestorIds = await tx
    .select({ id: catalog.id })
    .from(catalog)
    .where(ancestorFilter(uniqueIds));
  await lockCatalogClaims(tx, [...uniqueIds, ...ancestorIds.map((row) => row.id)], []);

  const query = tx
    .select({
      id: catalog.id,
      parentId: catalog.parentId,
      format: catalog.format,
      blocked: catalog.blocked
    })
    .from(catalog)
    .where(ancestorFilter(uniqueIds))
    .orderBy(
      sql`case when ${catalog.parentId} is null then 0
      when ${catalog.format} in ('season', 'volume', 'issue') then 1 else 2 end`,
      asc(catalog.id)
    );
  const rows = shareLock ? await query.for('share') : await query;
  return new Map(rows.map((row) => [row.id, row]));
}

export function isAccessibleInAncestors(
  id: string,
  ancestors: ReadonlyMap<string, CatalogAncestorRow>
): boolean {
  let current = ancestors.get(id.toLowerCase());
  if (!current) return false;
  while (current) {
    if (current.blocked) return false;
    current = current.parentId ? ancestors.get(current.parentId) : undefined;
  }
  return true;
}

// Lock the entry and its ancestors against Block and Removal until the transaction ends.
export async function accessibleEntry(
  tx: DbExecutor,
  entryId: string
): Promise<CatalogAncestorRow | null> {
  const normalized = entryId.toLowerCase();
  const ancestors = await lockCatalogAncestors(tx, [normalized]);
  return isAccessibleInAncestors(normalized, ancestors)
    ? (ancestors.get(normalized) ?? null)
    : null;
}

export async function readExplorerScope(tx: DbTransaction, userId: string) {
  const [hidden, aliases] = await Promise.all([
    tx
      .select({ entryId: hiddenCatalogEntries.entryId })
      .from(hiddenCatalogEntries)
      .where(eq(hiddenCatalogEntries.userId, userId)),
    tx
      .select({ aliasId: catalogMergeAliases.aliasId, entryId: catalogMergeAliases.entryId })
      .from(catalogMergeAliases)
  ]);
  return {
    hiddenIds: hidden.map(({ entryId }) => entryId),
    aliases: Object.fromEntries(aliases.map(({ aliasId, entryId }) => [aliasId, entryId]))
  };
}
