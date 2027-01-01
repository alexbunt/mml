import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import {
  catalogEntrySchema,
  extendEntry,
  isPart,
  mergeConflictMessage,
  partId,
  providerReferenceKey,
  providerReferenceSchema,
  reconcileCatalogIdentity,
  validateParents,
  volumeId,
  type CatalogCandidate,
  type CatalogEntry,
  type Edition,
  type PartEntry,
  type ProviderReference
} from '../catalog';
import type { Tracking } from '../tracking';
import {
  isTmdbSeason,
  seasonEpisodesLoaded,
  tmdbSeriesId,
  type EpisodeEntry,
  type SeasonEntry,
  type SeriesEntry
} from '../tv';
import { db, lockCatalogRemoval, type DbExecutor } from './db';
import {
  isAccessibleInAncestors,
  lockCatalogAncestors,
  unblockedCatalogCondition
} from './catalog-visibility';
import { isCandidateBlocked } from './candidate-blocks';
import {
  catalog,
  catalogReferences,
  catalogRemovedReferences,
  catalogRemovals,
  editions,
  fetchJobs,
  tracking
} from './movie-schema';
import { metadataIdentities, metadataRelationships, metadataSources } from './metadata-schema';
import { enqueueFetchJobs, PRIORITY_IMPORT } from './fetch-queue';
import type { TmdbEpisodeDetail, TmdbSeasonDetail, TmdbSeriesDetail } from './tmdb';

// Drizzle strips column qualifiers in single-table selects; keep the outer ID explicit.
const outerCatalogId = sql`${catalog}."id"`;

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
    where ${catalogReferences.catalogId} = ${outerCatalogId}
  ),
  '[]'::jsonb
)`;

const aggregatedEditions = sql<Edition[]>`coalesce(
   (
     select jsonb_agg(
       jsonb_strip_nulls(jsonb_build_object(
         'id', ${editions.id},
         'title', ${editions.title},
         'runtime', ${editions.runtime},
         'pages', ${editions.pages},
         'identifiers', ${editions.identifiers}
       ))
       order by ${editions.id}
     )
     from ${editions}
     where ${editions.entryId} = ${outerCatalogId}
   ),
   '[]'::jsonb
 )`;

const aggregatedClassifications = sql<
  string[]
>`case when ${catalog.corrections} ? 'classifications' then
  array(select jsonb_array_elements_text(${catalog.corrections}->'classifications'))
else
  coalesce(
    array(
      select name
      from (
        select distinct on (lower(name)) name, ord, tie
        from (
          select
            btrim(coalesce(
              mi.override_name,
              (
                select primary_source.name
                from metadata_sources primary_source
                where primary_source.identity_id = mi.id
                order by primary_source.linked_at asc, primary_source.id asc
                limit 1
              )
            )) as name,
            0 as ord,
            to_char(min(ms.linked_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || ':' || mi.id::text as tie
          from metadata_relationships mr
          join metadata_sources ms on ms.id = mr.source_id
          join metadata_identities mi on mi.id = ms.identity_id
          where mr.entry_id = ${outerCatalogId}
            and mr.type = 'classification'
          group by mi.id, mi.override_name
          union all
          select btrim(c.name) as name, 1 as ord, lpad(c.pos::text, 10, '0') as tie
          from unnest(${catalog.classifications}) with ordinality as c(name, pos)
        ) combined
        where name is not null and name <> ''
        order by lower(name), ord asc, tie asc
      ) deduped
      order by ord asc, tie asc
    ),
    '{}'::text[]
  )
end`;

const rawCatalogBaseColumns = {
  id: catalog.id,
  format: catalog.format,
  title: catalog.title,
  year: catalog.year,
  poster: catalog.poster,
  overview: catalog.overview,
  classifications: catalog.classifications,
  metadata: catalog.metadata
};

const catalogScalarColumns = {
  id: catalog.id,
  format: catalog.format,
  title: sql<string>`case when ${catalog.corrections} ? 'title' then ${catalog.corrections}->>'title' else ${catalog.title} end`,
  year: sql<
    number | null
  >`case when ${catalog.corrections} ? 'year' then (${catalog.corrections}->>'year')::integer else ${catalog.year} end`,
  poster: sql<
    string | null
  >`case when ${catalog.corrections} ? 'poster' then ${catalog.corrections}->>'poster' else ${catalog.poster} end`,
  overview: sql<string>`case when ${catalog.corrections} ? 'overview' then ${catalog.corrections}->>'overview' else ${catalog.overview} end`,
  metadata: sql<
    CatalogEntry['metadata']
  >`${catalog.metadata} || coalesce(${catalog.corrections}->'metadata', '{}'::jsonb)`
};

export const catalogBaseColumns = {
  ...catalogScalarColumns,
  classifications: sql<
    string[]
  >`case when ${catalog.corrections} ? 'classifications' then array(select jsonb_array_elements_text(${catalog.corrections}->'classifications')) else ${catalog.classifications} end`,
  classificationsOverridden: sql<boolean>`(${catalog.corrections} ? 'classifications')`
};

export type CatalogBaseRow = {
  id: string;
  format: CatalogEntry['format'];
  title: string;
  year: number | null;
  poster: string | null;
  overview: string;
  classifications: string[];
  classificationsOverridden?: boolean;
  metadata: CatalogEntry['metadata'];
};

export const catalogEntryColumns = {
  ...catalogScalarColumns,
  classifications: aggregatedClassifications,
  references: aggregatedReferences,
  editions: aggregatedEditions
};

function mergeClassifications(shared: readonly string[], stored: readonly string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of [shared, stored]) {
    for (const raw of list) {
      const value = raw.trim();
      if (!value) continue;
      const key = value.toLocaleLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(value);
    }
  }
  return merged;
}

export async function hydrateCatalogEntries(
  tx: DbExecutor,
  rows: readonly CatalogBaseRow[],
  options?: { fullTable?: boolean; includeSharedClassifications?: boolean }
): Promise<CatalogEntry[]> {
  if (!rows.length) return [];
  const fullTable = options?.fullTable ?? false;
  const includeSharedClassifications = options?.includeSharedClassifications ?? true;
  const ids = fullTable ? undefined : [...new Set(rows.map((row) => row.id))];
  const classificationName = sql<string>`coalesce(${metadataIdentities.overrideName}, (
    select primary_source.name
    from metadata_sources primary_source
    where primary_source.identity_id = ${metadataIdentities.id}
    order by primary_source.linked_at asc, primary_source.id asc
    limit 1
  ))`;
  const [refRows, editionRows, classificationRows] = await Promise.all([
    ids
      ? tx
          .select({
            catalogId: catalogReferences.catalogId,
            provider: catalogReferences.provider,
            mediaType: catalogReferences.mediaType,
            externalId: catalogReferences.externalId
          })
          .from(catalogReferences)
          .where(inArray(catalogReferences.catalogId, ids))
          .orderBy(
            asc(catalogReferences.provider),
            asc(catalogReferences.mediaType),
            asc(catalogReferences.externalId)
          )
      : tx
          .select({
            catalogId: catalogReferences.catalogId,
            provider: catalogReferences.provider,
            mediaType: catalogReferences.mediaType,
            externalId: catalogReferences.externalId
          })
          .from(catalogReferences)
          .orderBy(
            asc(catalogReferences.provider),
            asc(catalogReferences.mediaType),
            asc(catalogReferences.externalId)
          ),
    ids
      ? tx
          .select({
            id: editions.id,
            entryId: editions.entryId,
            title: editions.title,
            runtime: editions.runtime,
            pages: editions.pages,
            identifiers: editions.identifiers
          })
          .from(editions)
          .where(inArray(editions.entryId, ids))
          .orderBy(asc(editions.id))
      : tx
          .select({
            id: editions.id,
            entryId: editions.entryId,
            title: editions.title,
            runtime: editions.runtime,
            pages: editions.pages,
            identifiers: editions.identifiers
          })
          .from(editions)
          .orderBy(asc(editions.id)),
    !includeSharedClassifications
      ? Promise.resolve([])
      : ids
        ? tx
            .select({
              entryId: metadataRelationships.entryId,
              name: classificationName
            })
            .from(metadataRelationships)
            .innerJoin(metadataSources, eq(metadataRelationships.sourceId, metadataSources.id))
            .innerJoin(metadataIdentities, eq(metadataSources.identityId, metadataIdentities.id))
            .where(
              and(
                eq(metadataRelationships.type, 'classification'),
                inArray(metadataRelationships.entryId, ids)
              )
            )
            .orderBy(asc(metadataSources.linkedAt), asc(metadataIdentities.id))
        : tx
            .select({
              entryId: metadataRelationships.entryId,
              name: classificationName
            })
            .from(metadataRelationships)
            .innerJoin(metadataSources, eq(metadataRelationships.sourceId, metadataSources.id))
            .innerJoin(metadataIdentities, eq(metadataSources.identityId, metadataIdentities.id))
            .where(eq(metadataRelationships.type, 'classification'))
            .orderBy(asc(metadataSources.linkedAt), asc(metadataIdentities.id))
  ]);

  const refsByEntry = new Map<string, ProviderReference[]>();
  for (const row of refRows) {
    let list = refsByEntry.get(row.catalogId);
    if (!list) {
      list = [];
      refsByEntry.set(row.catalogId, list);
    }
    list.push({
      provider: row.provider,
      mediaType: row.mediaType,
      externalId: row.externalId
    });
  }

  const editionsByEntry = new Map<string, Edition[]>();
  for (const row of editionRows) {
    let list = editionsByEntry.get(row.entryId);
    if (!list) {
      list = [];
      editionsByEntry.set(row.entryId, list);
    }
    list.push({
      id: row.id,
      title: row.title,
      ...(row.runtime !== null ? { runtime: row.runtime } : {}),
      ...(row.pages !== null ? { pages: row.pages } : {}),
      ...(row.identifiers !== null ? { identifiers: row.identifiers } : {})
    });
  }

  const classificationsByEntry = new Map<string, string[]>();
  for (const row of classificationRows) {
    if (!row.name) continue;
    let list = classificationsByEntry.get(row.entryId);
    if (!list) {
      list = [];
      classificationsByEntry.set(row.entryId, list);
    }
    list.push(row.name);
  }

  return rows.map(({ classificationsOverridden, ...row }) => {
    const shared = classificationsOverridden ? undefined : classificationsByEntry.get(row.id);
    return {
      ...row,
      classifications: shared?.length
        ? mergeClassifications(shared, row.classifications)
        : row.classifications,
      references: refsByEntry.get(row.id) ?? [],
      editions: editionsByEntry.get(row.id) ?? []
    } as CatalogEntry;
  });
}

export const trackingColumns = {
  entryId: tracking.entryId,
  version: tracking.version,
  deleted: tracking.deleted,
  hidden: tracking.hidden,
  status: tracking.status,
  priority: tracking.priority,
  rating: tracking.rating,
  favourite: tracking.favourite,
  review: tracking.review,
  tags: tracking.tags,
  progress: tracking.progress,
  queueOrder: tracking.queueOrder,
  history: tracking.history,
  updatedAt: tracking.updatedAt
};

export function trackingValues(item: Tracking) {
  return {
    deleted: item.deleted,
    hidden: item.hidden,
    status: item.status,
    priority: item.priority,
    rating: item.rating,
    favourite: item.favourite,
    review: item.review,
    tags: item.tags,
    progress: item.progress,
    queueOrder: item.queueOrder,
    history: item.history,
    updatedAt: item.updatedAt
  };
}

export async function lockCatalogClaims(
  tx: DbExecutor,
  ids: readonly string[],
  references: readonly ProviderReference[],
  editionIds: readonly string[] = []
) {
  const keys = [
    ...new Set([
      ...ids.map((id) => `catalog:id:${id.toLowerCase()}`),
      // Keep the lock namespace compatible with older workers during a rolling deploy.
      ...references.map(
        ({ provider, mediaType, externalId }) =>
          `catalog:ref:${JSON.stringify([provider, mediaType, externalId])}`
      ),
      ...editionIds.map((id) => `catalog:edition:${id.toLowerCase()}`)
    ])
  ].sort();
  if (!keys.length) return;
  await lockCatalogRemoval(tx);
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(k, 0)) from unnest(array[${sql.join(
      keys.map((key) => sql`${key}::text`),
      sql`, `
    )}]) as k`
  );
}

export async function findCatalogClaims(
  tx: DbExecutor,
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
    .select(rawCatalogBaseColumns)
    .from(catalog)
    .where(inArray(catalog.id, [...matchedIds]));
  return hydrateCatalogEntries(tx, rows, { includeSharedClassifications: false });
}

const identityConflict = { message: mergeConflictMessage, status: 409 } as const;

// Runs inside the caller's transaction so catalog, mutation and tracking writes commit together.
export async function writeCatalogEntry(tx: DbExecutor, proposed: CatalogEntry) {
  const suppliedId = proposed.id.toLowerCase();
  const parentIds: string[] = [];
  let id = suppliedId;
  if (isPart(proposed)) {
    const parentId = proposed.metadata.parentId.toLowerCase();
    const { number } = proposed.metadata;
    parentIds.push(parentId);
    const grouping = volumeId(proposed)?.toLowerCase();
    if (grouping) parentIds.push(grouping);
    if (parentIds.includes(suppliedId))
      return { message: 'A Catalog entry cannot be its own parent.', status: 400 } as const;
    id = await partId(parentId, proposed.format, number);
  }

  const ids = id === suppliedId ? [id] : [id, suppliedId];
  const { references } = proposed;
  await lockCatalogClaims(
    tx,
    [...ids, ...parentIds],
    references,
    proposed.editions?.map((edition) => edition.id)
  );
  const claims = await findCatalogClaims(tx, [...ids, ...parentIds], references);
  const next = { ...proposed, id };
  let current: CatalogEntry | undefined;
  if (isPart(next)) {
    const parentError = validateParents(next, new Map(claims.map((claim) => [claim.id, claim])));
    if (parentError) return { message: parentError, status: 400 } as const;

    const keys = new Set(references.map(providerReferenceKey));
    for (const claim of claims) {
      if (claim.id === id) {
        current = claim;
      } else if (
        claim.id === suppliedId ||
        (keys.size && claim.references.some((ref) => keys.has(providerReferenceKey(ref))))
      ) {
        return identityConflict;
      }
    }
    // A slot can converge without references, but a proposal cannot change existing claims.
    if (current?.references.length) {
      for (const ref of current.references) keys.delete(providerReferenceKey(ref));
      if (keys.size) return identityConflict;
    }
  } else {
    const match = reconcileCatalogIdentity({ id, references }, claims, (claim) => claim);
    if (match.kind === 'conflict') return identityConflict;
    if (match.kind === 'reuse') current = match.entry;
  }

  const visibilityIds = [...parentIds, ...(current ? [current.id] : [])];
  if (visibilityIds.length) {
    const ancestors = await lockCatalogAncestors(tx, visibilityIds);
    if (visibilityIds.some((entryId) => !isAccessibleInAncestors(entryId, ancestors)))
      return visibilityIds.some(
        (entryId) => ancestors.has(entryId) && !isAccessibleInAncestors(entryId, ancestors)
      )
        ? ({ message: 'Entry is blocked. Refresh and try again.', status: 409 } as const)
        : ({ message: 'Entry not found.', status: 404 } as const);
  }

  if (!current && next.format === 'season' && next.metadata.loadedEpisodeNumbers !== undefined) {
    return { message: 'Only a season import can mark episodes loaded.', status: 400 } as const;
  }
  const entry = current ? extendEntry(current, next) : next;
  if (!entry) return identityConflict;
  if (entry === current) {
    const [saved] = await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(eq(catalog.id, entry.id));
    return { entry: saved as CatalogEntry };
  }

  let addedEditions = entry.editions;
  if (current && addedEditions?.length) {
    const existingIds = new Set(current.editions?.map((edition) => edition.id));
    addedEditions = addedEditions.filter((edition) => !existingIds.has(edition.id));
  }
  if (addedEditions?.length) {
    const [claimed] = await tx
      .select({ id: editions.id })
      .from(editions)
      .where(
        inArray(
          editions.id,
          addedEditions.map((edition) => edition.id)
        )
      )
      .limit(1);
    if (claimed) return identityConflict;
  }

  if (current) {
    await tx
      .update(catalog)
      .set({
        metadata: entry.metadata === current.metadata ? undefined : entry.metadata,
        revision: sql`${catalog.revision} + 1`
      })
      .where(eq(catalog.id, entry.id));
  } else {
    const { format, title, year, poster, overview, classifications, metadata } = entry;
    await tx
      .insert(catalog)
      .values({ id, format, title, year, poster, overview, classifications, metadata });
    if (references.length) {
      await tx
        .insert(catalogReferences)
        .values(references.map((ref) => ({ ...ref, catalogId: id })));
    }
  }
  if (addedEditions?.length) {
    await tx
      .insert(editions)
      .values(addedEditions.map((edition) => ({ ...edition, entryId: entry.id })));
  }

  const [saved] = await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, entry.id));
  return { entry: saved as CatalogEntry };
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
  executor: Pick<typeof db, 'transaction'> = db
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

export async function refreshTmdbMovieInDb(
  tx: DbExecutor,
  movieId: string,
  candidate: Extract<CatalogCandidate, { format: 'movie' }>,
  refreshedAt: string
) {
  await lockCatalogClaims(tx, [movieId], candidate.references);
  const ancestors = await lockCatalogAncestors(tx, [movieId]);
  if (!isAccessibleInAncestors(movieId, ancestors) || (await isCandidateBlocked(tx, candidate)))
    return { message: 'Entry is blocked.', status: 409 } as const;
  const claims = await findCatalogClaims(tx, [movieId], candidate.references);
  const match = reconcileCatalogIdentity(
    { id: movieId, references: candidate.references },
    claims,
    (claim) => claim
  );
  if (match.kind !== 'reuse' || match.entry.id !== movieId || match.entry.format !== 'movie')
    return identityConflict;
  const entry = catalogEntrySchema.parse({
    ...match.entry,
    title: candidate.title,
    year: candidate.year,
    poster: candidate.poster,
    overview: candidate.overview,
    metadata: {
      ...match.entry.metadata,
      runtime: candidate.metadata.runtime,
      ...(candidate.metadata.releaseDate != null
        ? { releaseDate: candidate.metadata.releaseDate }
        : {}),
      refreshedAt
    }
  });
  await persistCatalogEntry(tx, { kind: 'update', entry });
  return { entry };
}

type SeriesCandidate = Extract<CatalogCandidate, { format: 'series' }>;

export function reconcileTmdbSeries(
  proposedId: string,
  candidate: SeriesCandidate,
  refreshedAt: string | undefined,
  claims: readonly CatalogEntry[]
) {
  const id = proposedId.toLowerCase();
  const match = reconcileCatalogIdentity(
    { id, references: candidate.references },
    claims,
    (claim) => claim
  );
  if (match.kind === 'conflict') return { kind: 'conflict' } as const;
  if (match.kind === 'reuse') {
    if (match.entry.format !== 'series') return { kind: 'conflict' } as const;
    const entry = catalogEntrySchema.parse({
      ...match.entry,
      title: candidate.title,
      year: candidate.year,
      poster: candidate.poster,
      overview: candidate.overview,
      metadata: {
        ...match.entry.metadata,
        ...(candidate.metadata.airDate != null ? { airDate: candidate.metadata.airDate } : {}),
        ...(candidate.metadata.seriesStatus !== undefined
          ? { seriesStatus: candidate.metadata.seriesStatus }
          : {}),
        ...(refreshedAt !== undefined ? { refreshedAt } : {})
      }
    }) as SeriesEntry;
    return { kind: 'update', entry } as const;
  }
  const entry = catalogEntrySchema.parse({
    ...candidate,
    id,
    metadata: { ...candidate.metadata, ...(refreshedAt !== undefined ? { refreshedAt } : {}) }
  }) as SeriesEntry;
  return { kind: 'create', entry } as const;
}

export type CatalogClaimsIndex = {
  byId: ReadonlyMap<string, CatalogEntry>;
  byRefKey: ReadonlyMap<string, readonly CatalogEntry[]>;
};

export function indexCatalogClaims(claims: readonly CatalogEntry[]): CatalogClaimsIndex {
  const byId = new Map<string, CatalogEntry>();
  const byRefKey = new Map<string, CatalogEntry[]>();
  for (const claim of claims) {
    byId.set(claim.id, claim);
    for (const ref of claim.references) {
      const key = providerReferenceKey(ref);
      let list = byRefKey.get(key);
      if (!list) {
        list = [];
        byRefKey.set(key, list);
      }
      list.push(claim);
    }
  }
  return { byId, byRefKey };
}

export type CatalogPartCandidate = {
  number: number;
  title: string;
  year: number | null;
  overview: string;
  poster: string | null;
  references: readonly ProviderReference[];
};

export function reconcileCatalogPart<Entry extends PartEntry>(
  format: Entry['format'],
  parentId: string,
  entryId: string,
  part: CatalogPartCandidate,
  claims: readonly CatalogEntry[] | CatalogClaimsIndex,
  mergeMetadata: (existing?: Entry['metadata']) => Entry['metadata']
) {
  const id = entryId.toLowerCase();
  const normalizedParentId = parentId.toLowerCase();
  const indexed = 'byId' in claims ? claims : indexCatalogClaims(claims);
  const slot = indexed.byId.get(id);
  for (const ref of part.references) {
    const owners = indexed.byRefKey.get(providerReferenceKey(ref));
    if (owners?.some((owner) => owner.id !== id)) {
      return { kind: 'conflict' } as const;
    }
  }
  if (slot) {
    if (
      slot.format !== format ||
      slot.metadata.parentId !== normalizedParentId ||
      slot.metadata.number !== part.number
    ) {
      return { kind: 'conflict' } as const;
    }
    const existingKeys = new Set(slot.references.map(providerReferenceKey));
    const missing = part.references.filter((ref) => !existingKeys.has(providerReferenceKey(ref)));
    // Never overwrite or add conflicting provider references on a slot that already has claims.
    if (slot.references.length && missing.length) return { kind: 'conflict' } as const;
    const entry = catalogEntrySchema.parse({
      ...slot,
      title: part.title,
      year: part.year,
      poster: part.poster,
      overview: part.overview,
      references: missing.length ? [...slot.references, ...missing] : slot.references,
      metadata: mergeMetadata((slot as Entry).metadata)
    }) as Entry;
    return { kind: 'update', entry, addedReferences: missing } as const;
  }
  const entry = catalogEntrySchema.parse({
    id,
    format,
    title: part.title,
    year: part.year,
    poster: part.poster,
    overview: part.overview,
    classifications: [],
    references: [...part.references],
    metadata: mergeMetadata(undefined)
  }) as Entry;
  return { kind: 'create', entry, addedReferences: [...part.references] } as const;
}

export function reconcileTmdbSeason(
  seriesId: string,
  seasonId: string,
  season: TmdbSeasonDetail,
  claims: readonly CatalogEntry[] | CatalogClaimsIndex
) {
  const parentId = seriesId.toLowerCase();
  return reconcileCatalogPart<SeasonEntry>(
    'season',
    parentId,
    seasonId,
    season,
    claims,
    (existing) => {
      const next = {
        ...existing,
        parentId,
        number: season.number,
        airDate: season.airDate,
        ...(season.episodeCount !== undefined ? { episodeCount: season.episodeCount } : {})
      };
      if (season.episodeCount !== undefined && season.episodeCount !== existing?.episodeCount) {
        delete next.loadedEpisodeNumbers;
      }
      return next;
    }
  );
}

export type CatalogPersistPlan =
  | { kind: 'create'; entry: CatalogEntry; addedReferences?: readonly ProviderReference[] }
  | { kind: 'update'; entry: CatalogEntry; addedReferences?: readonly ProviderReference[] };

export async function persistCatalogEntry(tx: DbExecutor, plan: CatalogPersistPlan) {
  const { id, format, title, year, poster, overview, classifications, metadata, references } =
    plan.entry;
  if (plan.kind === 'create') {
    await tx
      .insert(catalog)
      .values({ id, format, title, year, poster, overview, classifications, metadata });
    if (references.length) {
      await tx
        .insert(catalogReferences)
        .values(references.map((ref) => ({ ...ref, catalogId: id })));
    }
    return;
  }
  await tx
    .update(catalog)
    .set({ title, year, poster, overview, metadata, revision: sql`${catalog.revision} + 1` })
    .where(eq(catalog.id, id));
  if (plan.addedReferences?.length) {
    await tx
      .insert(catalogReferences)
      .values(plan.addedReferences.map((ref) => ({ ...ref, catalogId: id })));
  }
}

export async function persistCatalogEntries(tx: DbExecutor, plans: readonly CatalogPersistPlan[]) {
  const creates = plans.filter((plan) => plan.kind === 'create');
  if (creates.length) {
    await tx.insert(catalog).values(
      creates.map(
        ({ entry: { id, format, title, year, poster, overview, classifications, metadata } }) => ({
          id,
          format,
          title,
          year,
          poster,
          overview,
          classifications,
          metadata
        })
      )
    );
    const createdRefs = creates.flatMap(({ entry }) =>
      entry.references.map((ref) => ({ ...ref, catalogId: entry.id }))
    );
    if (createdRefs.length) {
      await tx.insert(catalogReferences).values(createdRefs);
    }
  }
  const updates = plans.filter((plan) => plan.kind === 'update');
  if (updates.length) {
    await tx.execute(sql`
      update ${catalog}
      set
        title = next.title,
        year = next.year,
        poster = next.poster,
        overview = next.overview,
        metadata = next.metadata,
        revision = ${catalog}.revision + 1
      from unnest(
        array[${sql.join(
          updates.map(({ entry }) => sql`${entry.id}::uuid`),
          sql`, `
        )}],
        array[${sql.join(
          updates.map(({ entry }) => sql`${entry.title}::text`),
          sql`, `
        )}],
        array[${sql.join(
          updates.map(({ entry }) => sql`${entry.year}::integer`),
          sql`, `
        )}],
        array[${sql.join(
          updates.map(({ entry }) => sql`${entry.poster}::text`),
          sql`, `
        )}],
        array[${sql.join(
          updates.map(({ entry }) => sql`${entry.overview}::text`),
          sql`, `
        )}],
        array[${sql.join(
          updates.map(({ entry }) => sql`${JSON.stringify(entry.metadata)}::jsonb`),
          sql`, `
        )}]
      ) as next(id, title, year, poster, overview, metadata)
      where ${catalog}.id = next.id
    `);
    const updatedRefs = updates.flatMap(({ entry, addedReferences }) =>
      (addedReferences ?? []).map((ref) => ({ ...ref, catalogId: entry.id }))
    );
    if (updatedRefs.length) {
      await tx.insert(catalogReferences).values(updatedRefs);
    }
  }
}

export async function importTmdbTvSeries(
  tx: DbExecutor,
  detail: TmdbSeriesDetail,
  refreshedAt: string | undefined,
  queueSeasons = true,
  includeRemovedParts = false
) {
  const proposedSeriesId = crypto.randomUUID().toLowerCase();
  await lockCatalogClaims(tx, [proposedSeriesId], detail.series.references);
  const seriesClaims = await findCatalogClaims(tx, [proposedSeriesId], detail.series.references);
  const seriesPlan = reconcileTmdbSeries(
    proposedSeriesId,
    detail.series,
    refreshedAt,
    seriesClaims
  );
  if (seriesPlan.kind === 'conflict') return identityConflict;

  const seriesId = seriesPlan.entry.id;
  if (await isCandidateBlocked(tx, detail.series)) return identityConflict;
  if (seriesPlan.kind === 'update') {
    const ancestors = await lockCatalogAncestors(tx, [seriesId]);
    if (!isAccessibleInAncestors(seriesId, ancestors)) return identityConflict;
  }
  const seasonIds = await Promise.all(
    detail.seasons.map((season) => partId(seriesId, 'season', season.number))
  );
  const allSeasonRefs = detail.seasons.flatMap((season) => season.references);
  if (seasonIds.length || allSeasonRefs.length) {
    await lockCatalogClaims(tx, seasonIds, allSeasonRefs);
  }
  const removedSeasons = seasonIds.length
    ? await tx
        .select({ id: catalogRemovals.id })
        .from(catalogRemovals)
        .where(inArray(catalogRemovals.id, seasonIds))
    : [];
  const removedSeasonIds = new Set(removedSeasons.map((row) => row.id));
  const allSeasonClaims =
    seasonIds.length || allSeasonRefs.length
      ? await findCatalogClaims(tx, seasonIds, allSeasonRefs)
      : [];
  const removedSeasonRefs = allSeasonRefs.length
    ? await tx
        .select()
        .from(catalogRemovedReferences)
        .where(
          or(
            ...allSeasonRefs.map((ref) =>
              and(
                eq(catalogRemovedReferences.provider, ref.provider),
                eq(catalogRemovedReferences.mediaType, ref.mediaType),
                eq(catalogRemovedReferences.externalId, ref.externalId)
              )
            )
          )
        )
    : [];
  const removedSeasonRefKeys = new Set(removedSeasonRefs.map(providerReferenceKey));

  // Reconcile every season before writing anything so a conflict leaves zero partial rows.
  const seasonClaimsIndex = indexCatalogClaims(allSeasonClaims);
  const seasonAncestors = await lockCatalogAncestors(
    tx,
    allSeasonClaims.map((claim) => claim.id)
  );
  const seasonPlans: Array<Exclude<ReturnType<typeof reconcileTmdbSeason>, { kind: 'conflict' }>> =
    [];
  for (let i = 0; i < detail.seasons.length; i++) {
    if (
      seasonAncestors.has(seasonIds[i]) &&
      !isAccessibleInAncestors(seasonIds[i], seasonAncestors)
    )
      continue;
    if (
      !includeRemovedParts &&
      !allSeasonClaims.some((claim) => claim.id === seasonIds[i]) &&
      (removedSeasonIds.has(seasonIds[i]) ||
        detail.seasons[i].references.some((ref) =>
          removedSeasonRefKeys.has(providerReferenceKey(ref))
        ))
    )
      continue;
    const seasonPlan = reconcileTmdbSeason(
      seriesId,
      seasonIds[i],
      detail.seasons[i],
      seasonClaimsIndex
    );
    if (seasonPlan.kind === 'conflict') return identityConflict;
    seasonPlans.push(seasonPlan);
  }

  await persistCatalogEntry(tx, seriesPlan);
  await persistCatalogEntries(tx, seasonPlans);

  const [savedSeries] = await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, seriesId));
  const savedSeasonRows = seasonIds.length
    ? await tx
        .select(catalogBaseColumns)
        .from(catalog)
        .where(and(inArray(catalog.id, seasonIds), unblockedCatalogCondition))
    : [];
  const savedSeasons = (await hydrateCatalogEntries(tx, savedSeasonRows)) as SeasonEntry[];
  savedSeasons.sort((a, b) => a.metadata.number - b.metadata.number);
  const externalSeriesId = tmdbSeriesId(savedSeries as SeriesEntry);
  if (queueSeasons && externalSeriesId && savedSeasons.length) {
    const existingEpisodeRows = await tx
      .select({
        id: catalog.id,
        parentId: catalog.parentId,
        metadata: catalog.metadata
      })
      .from(catalog)
      .where(and(inArray(catalog.parentId, seasonIds), eq(catalog.format, 'episode')));
    const episodeRefsById = new Map<string, ProviderReference[]>();
    if (existingEpisodeRows.length) {
      const episodeRefRows = await tx
        .select({
          catalogId: catalogReferences.catalogId,
          provider: catalogReferences.provider,
          mediaType: catalogReferences.mediaType,
          externalId: catalogReferences.externalId
        })
        .from(catalogReferences)
        .where(
          inArray(
            catalogReferences.catalogId,
            existingEpisodeRows.map((ep) => ep.id)
          )
        );
      for (const ref of episodeRefRows) {
        let list = episodeRefsById.get(ref.catalogId);
        if (!list) {
          list = [];
          episodeRefsById.set(ref.catalogId, list);
        }
        list.push({
          provider: ref.provider,
          mediaType: ref.mediaType,
          externalId: ref.externalId
        });
      }
    }
    const bySeason = new Map<string, Pick<EpisodeEntry, 'metadata' | 'references'>[]>();
    for (const ep of existingEpisodeRows) {
      if (!ep.parentId) continue;
      let list = bySeason.get(ep.parentId);
      if (!list) {
        list = [];
        bySeason.set(ep.parentId, list);
      }
      list.push({
        metadata: ep.metadata as EpisodeEntry['metadata'],
        references: episodeRefsById.get(ep.id) ?? []
      });
    }
    const toQueue = savedSeasons.filter(
      (season) =>
        isTmdbSeason(season) && !seasonEpisodesLoaded(season, bySeason.get(season.id) ?? [])
    );
    await enqueueFetchJobs(
      tx,
      toQueue.map((season) => ({
        dedupeKey: `tmdb:tv-season:${season.id}`,
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        subjectId: season.id,
        parentId: seriesId,
        label: `${savedSeries.title} · ${season.title}`,
        payload: {
          seasonId: season.id,
          seriesId,
          tmdbSeriesId: externalSeriesId,
          seasonNumber: season.metadata.number
        },
        priority: PRIORITY_IMPORT
      }))
    );
  }
  return { entry: savedSeries as SeriesEntry, seasons: savedSeasons };
}

export function reconcileTmdbEpisode(
  seasonId: string,
  episodeId: string,
  episode: TmdbEpisodeDetail,
  claims: readonly CatalogEntry[] | CatalogClaimsIndex
) {
  const parentId = seasonId.toLowerCase();
  return reconcileCatalogPart<EpisodeEntry>(
    'episode',
    parentId,
    episodeId,
    episode,
    claims,
    (existing) => ({
      ...existing,
      parentId,
      number: episode.number,
      runtime: episode.runtime ?? existing?.runtime ?? null,
      airDate: episode.airDate
    })
  );
}

export async function importTmdbTvSeason(
  tx: DbExecutor,
  seasonId: string,
  episodes: readonly TmdbEpisodeDetail[],
  expectedRevision?: number,
  includeRemovedParts = false
) {
  const saved = await persistTmdbTvSeason(
    tx,
    seasonId,
    episodes,
    expectedRevision,
    includeRemovedParts
  );
  if (saved.status !== undefined) return saved;

  const savedEpisodeRows = await tx
    .select(catalogBaseColumns)
    .from(catalog)
    .where(
      and(
        eq(catalog.parentId, saved.season.id),
        eq(catalog.format, 'episode'),
        unblockedCatalogCondition
      )
    );
  const savedEpisodes = (await hydrateCatalogEntries(tx, savedEpisodeRows)) as EpisodeEntry[];
  savedEpisodes.sort((a, b) => a.metadata.number - b.metadata.number);
  return { season: saved.season, episodes: savedEpisodes };
}

export async function persistTmdbTvSeason(
  tx: DbExecutor,
  seasonId: string,
  episodes: readonly TmdbEpisodeDetail[],
  expectedRevision?: number,
  includeRemovedParts = false
) {
  const normalizedSeasonId = seasonId.toLowerCase();
  const episodeIds = await Promise.all(
    episodes.map((episode) => partId(normalizedSeasonId, 'episode', episode.number))
  );
  const allRefs = episodes.flatMap((episode) => episode.references);
  await lockCatalogClaims(tx, [normalizedSeasonId, ...episodeIds], allRefs);
  const ancestors = await lockCatalogAncestors(tx, [normalizedSeasonId, ...episodeIds]);
  if (!isAccessibleInAncestors(normalizedSeasonId, ancestors))
    return { message: 'Season not found.', status: 404 } as const;

  if (expectedRevision !== undefined) {
    const [current] = await tx
      .select({ revision: catalog.revision })
      .from(catalog)
      .where(eq(catalog.id, normalizedSeasonId));
    if (current && current.revision !== expectedRevision) {
      return {
        message: 'Season changed while episodes were loading. Try again.',
        kind: 'stale',
        status: 409
      } as const;
    }
  }

  const removedEpisodes = episodeIds.length
    ? await tx
        .select({ id: catalogRemovals.id })
        .from(catalogRemovals)
        .where(inArray(catalogRemovals.id, episodeIds))
    : [];
  const removedEpisodeIds = new Set(removedEpisodes.map((row) => row.id));
  const claims = await findCatalogClaims(tx, [normalizedSeasonId, ...episodeIds], allRefs);
  const removedRefs = allRefs.length
    ? await tx
        .select()
        .from(catalogRemovedReferences)
        .where(
          or(
            ...allRefs.map((ref) =>
              and(
                eq(catalogRemovedReferences.provider, ref.provider),
                eq(catalogRemovedReferences.mediaType, ref.mediaType),
                eq(catalogRemovedReferences.externalId, ref.externalId)
              )
            )
          )
        )
    : [];
  const removedRefKeys = new Set(removedRefs.map(providerReferenceKey));
  const claimsIndex = indexCatalogClaims(claims);
  const season = claimsIndex.byId.get(normalizedSeasonId);
  if (!season || season.format !== 'season') {
    return { message: 'Season not found.', status: 404 } as const;
  }

  // Reconcile every episode before writing anything so a conflict leaves zero partial rows.
  const episodePlans: Array<
    Exclude<ReturnType<typeof reconcileTmdbEpisode>, { kind: 'conflict' }>
  > = [];
  for (let i = 0; i < episodes.length; i++) {
    if (ancestors.has(episodeIds[i]) && !isAccessibleInAncestors(episodeIds[i], ancestors)) {
      removedEpisodeIds.add(episodeIds[i]);
      continue;
    }
    if (
      !includeRemovedParts &&
      !claimsIndex.byId.has(episodeIds[i]) &&
      (removedEpisodeIds.has(episodeIds[i]) ||
        episodes[i].references.some((ref) => removedRefKeys.has(providerReferenceKey(ref))))
    ) {
      removedEpisodeIds.add(episodeIds[i]);
      continue;
    }
    removedEpisodeIds.delete(episodeIds[i]);
    const plan = reconcileTmdbEpisode(normalizedSeasonId, episodeIds[i], episodes[i], claimsIndex);
    if (plan.kind === 'conflict') return identityConflict;
    episodePlans.push(plan);
  }

  // A shorter or newly supplied runtime must not invalidate anyone's saved minutes.
  const previous = new Map(
    claims
      .filter((entry) => entry.format === 'episode')
      .map((entry) => [entry.id, entry.metadata.runtime])
  );
  const tightened = episodePlans.filter(
    ({ kind, entry }) =>
      kind === 'update' &&
      entry.metadata.runtime != null &&
      entry.metadata.runtime < (previous.get(entry.id) ?? Infinity)
  );
  if (tightened.length) {
    const maxima = await tx
      .select({
        id: tracking.entryId,
        minutes: sql<number>`max((${tracking.progress}->>'minutes')::integer)`
      })
      .from(tracking)
      .where(
        inArray(
          tracking.entryId,
          tightened.map(({ entry }) => entry.id)
        )
      )
      .groupBy(tracking.entryId);
    const minutes = new Map(maxima.map((row) => [row.id, row.minutes]));
    for (const { entry } of tightened) {
      if ((minutes.get(entry.id) ?? 0) > entry.metadata.runtime!) {
        entry.metadata.runtime = previous.get(entry.id) ?? null;
      }
    }
  }
  await persistCatalogEntries(tx, episodePlans);

  // Only a successful import can establish completeness, including an empty season.
  const updatedSeason = catalogEntrySchema.parse({
    ...season,
    metadata: {
      ...season.metadata,
      loadedEpisodeNumbers: episodes
        .filter((_, index) => !removedEpisodeIds.has(episodeIds[index]))
        .map((episode) => episode.number)
    }
  }) as SeasonEntry;
  await tx
    .update(catalog)
    .set({ metadata: updatedSeason.metadata, revision: sql`${catalog.revision} + 1` })
    .where(eq(catalog.id, updatedSeason.id));
  await tx
    .delete(fetchJobs)
    .where(
      and(
        eq(fetchJobs.dedupeKey, `tmdb:tv-season:${normalizedSeasonId}`),
        eq(fetchJobs.status, 'queued')
      )
    );

  const [savedSeason] = await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, updatedSeason.id));
  return { season: savedSeason as SeasonEntry };
}
