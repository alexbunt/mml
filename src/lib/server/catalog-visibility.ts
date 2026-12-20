import { eq } from 'drizzle-orm';
import type { db } from './db';
import { catalogMergeAliases, hiddenCatalogEntries } from './movie-schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function readExplorerScope(tx: Tx, userId: string) {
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
