import { and, eq, inArray, or, sql, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import type { ProviderReference } from '../catalog';
import type { DbExecutor } from './db';
import { catalogRemovedReferences, catalogRemovals } from './movie-schema';

export function catalogSeenAt(request: Request) {
  const parsed = z.iso.datetime().safeParse(request.headers.get('X-MML-Catalog-Seen-At'));
  return parsed.success ? parsed.data : null;
}

export async function removedSince(
  tx: DbExecutor,
  ids: string[],
  references: readonly ProviderReference[],
  seenAt: string | null
) {
  const later = (column: SQLWrapper) =>
    seenAt ? sql`${column} >= ${seenAt}::timestamptz` : sql`true`;
  if (ids.length) {
    const [removed] = await tx
      .select({ id: catalogRemovals.id })
      .from(catalogRemovals)
      .where(and(inArray(catalogRemovals.id, ids), later(catalogRemovals.removedAt)))
      .limit(1);
    if (removed) return true;
  }
  if (!references.length) return false;
  const [removed] = await tx
    .select({ provider: catalogRemovedReferences.provider })
    .from(catalogRemovedReferences)
    .where(
      and(
        later(catalogRemovedReferences.removedAt),
        or(
          ...references.map((ref) =>
            and(
              eq(catalogRemovedReferences.provider, ref.provider),
              eq(catalogRemovedReferences.mediaType, ref.mediaType),
              eq(catalogRemovedReferences.externalId, ref.externalId)
            )
          )
        )
      )
    )
    .limit(1);
  return Boolean(removed);
}
