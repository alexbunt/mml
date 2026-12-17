import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import {
  providerReferenceKey,
  providerReferenceSchema,
  reconcileCatalogIdentity,
  type CatalogEntry,
  type ProviderReference
} from '../catalog';
import type { Tracking } from '../tracking';
import { db } from './db';
import { catalog, catalogReferences, tracking } from './movie-schema';

type Executor = Pick<typeof db, 'select' | 'insert' | 'update' | 'execute'>;

export const aggregatedReferences = sql<ProviderReference[]>`coalesce(
  (
    select jsonb_agg(
      jsonb_build_object(
        'provider', ${catalogReferences.provider},
        'mediaType', ${catalogReferences.mediaType},
        'externalId', ${catalogReferences.externalId}
      )
      order by ${catalogReferences.provider}, ${catalogReferences.mediaType}, ${catalogReferences.externalId}
    )
    from ${catalogReferences}
    where ${catalogReferences.catalogId} = ${catalog.id}
  ),
  '[]'::jsonb
)`;

export const catalogEntryColumns = {
  id: catalog.id,
  format: catalog.format,
  title: catalog.title,
  year: catalog.year,
  poster: catalog.poster,
  overview: catalog.overview,
  classifications: catalog.classifications,
  metadata: catalog.metadata,
  references: aggregatedReferences
};

export const trackingColumns = {
  entryId: tracking.entryId,
  version: tracking.version,
  deleted: tracking.deleted,
  status: tracking.status,
  priority: tracking.priority,
  rating: tracking.rating,
  favourite: tracking.favourite,
  notes: tracking.notes,
  tags: tracking.tags,
  progress: tracking.progress,
  queueOrder: tracking.queueOrder,
  history: tracking.history,
  updatedAt: tracking.updatedAt
};

export function trackingValues(item: Tracking) {
  return {
    deleted: item.deleted,
    status: item.status,
    priority: item.priority,
    rating: item.rating,
    favourite: item.favourite,
    notes: item.notes,
    tags: item.tags,
    progress: item.progress,
    queueOrder: item.queueOrder,
    history: item.history,
    updatedAt: item.updatedAt
  };
}

export async function lockCatalogClaims(
  tx: Executor,
  ids: readonly string[],
  references: readonly ProviderReference[]
) {
  const keys = [
    ...new Set([
      ...ids.map((id) => `id:${id.toLowerCase()}`),
      ...references.map((ref) => `ref:${providerReferenceKey(ref)}`)
    ])
  ].sort();
  for (const key of keys) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`catalog:${key}`}, 0))`);
  }
}

export async function findCatalogClaims(
  tx: Executor,
  ids: readonly string[],
  references: readonly ProviderReference[]
): Promise<CatalogEntry[]> {
  const matchedIds = new Set(ids.map((id) => id.toLowerCase()));
  if (references.length) {
    const refConditions: SQL[] = references.map((ref) =>
      and(
        eq(catalogReferences.provider, ref.provider),
        eq(catalogReferences.mediaType, ref.mediaType),
        eq(catalogReferences.externalId, ref.externalId)
      )!
    );
    const refRows = await tx
      .select({ catalogId: catalogReferences.catalogId })
      .from(catalogReferences)
      .where(refConditions.length === 1 ? refConditions[0] : or(...refConditions));
    for (const row of refRows) matchedIds.add(row.catalogId);
  }
  if (!matchedIds.size) return [];
  const rows = await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(inArray(catalog.id, [...matchedIds]));
  return rows as CatalogEntry[];
}

// Only server code that has independently verified the match may call this.
export function attachVerifiedReference(
  entryId: string,
  reference: ProviderReference,
  claims: readonly CatalogEntry[]
) {
  const entry = claims.find(({ id }) => id === entryId);
  if (!entry) return { kind: 'missing' } as const;
  const ref = providerReferenceSchema.parse(reference);
  const key = providerReferenceKey(ref);
  const linked = entry.references.some((existing) => providerReferenceKey(existing) === key);
  const references = linked ? entry.references : [...entry.references, ref];
  const match = reconcileCatalogIdentity({ references }, claims, (claim) => claim);
  if (match.kind === 'conflict' || (match.kind === 'reuse' && match.entry.id !== entry.id))
    return { kind: 'conflict' } as const;
  return linked
    ? ({ kind: 'unchanged', entry } as const)
    : ({ kind: 'attached', entry: { ...entry, references } } as const);
}

// Atomically attaches a server-verified provider reference and bumps catalog.revision.
export async function attachVerifiedReferenceInDb(
  entryId: string,
  reference: ProviderReference,
  executor: typeof db = db
) {
  const id = entryId.toLowerCase();
  const ref = providerReferenceSchema.parse(reference);
  return executor.transaction(async (tx) => {
    await lockCatalogClaims(tx, [id], [ref]);
    const claims = await findCatalogClaims(tx, [id], [ref]);
    const result = attachVerifiedReference(id, ref, claims);
    if (result.kind !== 'attached') return result;
    await tx.insert(catalogReferences).values({
      catalogId: id,
      provider: ref.provider,
      mediaType: ref.mediaType,
      externalId: ref.externalId
    });
    await tx
      .update(catalog)
      .set({ revision: sql`${catalog.revision} + 1` })
      .where(eq(catalog.id, id));
    return result;
  });
}
