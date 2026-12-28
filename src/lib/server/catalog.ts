import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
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
import { db, type DbExecutor } from './db';
import { isAccessibleInAncestors, lockCatalogAncestors } from './catalog-visibility';
import {
  catalog,
  catalogReferences,
  editions,
  fetchJobs,
  privateNotes,
  tracking
} from './movie-schema';
import { enqueueFetchJob, PRIORITY_IMPORT } from './fetch-queue';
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

export const catalogEntryColumns = {
  id: catalog.id,
  format: catalog.format,
  title: catalog.title,
  year: catalog.year,
  poster: catalog.poster,
  overview: catalog.overview,
  classifications: catalog.classifications,
  metadata: catalog.metadata,
  references: aggregatedReferences,
  editions: aggregatedEditions
};

export const trackingColumns = {
  entryId: tracking.entryId,
  version: tracking.version,
  deleted: tracking.deleted,
  status: tracking.status,
  priority: tracking.priority,
  rating: tracking.rating,
  favourite: tracking.favourite,
  review: tracking.review,
  notes: sql<string>`coalesce((select ${privateNotes.notes} from ${privateNotes}
    where ${privateNotes.userId} = ${tracking}."user_id"
      and ${privateNotes.entryId} = ${tracking}."entry_id"
      and exists (select 1 from ${catalog} where ${catalog.id} = ${tracking}."entry_id"
        and not ${catalog.blocked})), '')`,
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
      ...references.map((ref) => `catalog:ref:${providerReferenceKey(ref)}`),
      ...editionIds.map((id) => `catalog:edition:${id.toLowerCase()}`)
    ])
  ].sort();
  if (!keys.length) return;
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
    .select(catalogEntryColumns)
    .from(catalog)
    .where(inArray(catalog.id, [...matchedIds]));
  return rows as CatalogEntry[];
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
      return { message: 'Entry not found.', status: 404 } as const;
  }

  if (!current && next.format === 'season' && next.metadata.loadedEpisodeNumbers !== undefined) {
    return { message: 'Only a season import can mark episodes loaded.', status: 400 } as const;
  }
  const entry = current ? extendEntry(current, next) : next;
  if (!entry) return identityConflict;
  if (entry === current) return { entry };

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
    metadata: { ...match.entry.metadata, runtime: candidate.metadata.runtime, refreshedAt }
  });
  await persistTmdbEntry(tx, { kind: 'update', entry });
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

function reconcileTmdbPart<Entry extends SeasonEntry | EpisodeEntry>(
  format: Entry['format'],
  parentId: string,
  entryId: string,
  part: TmdbSeasonDetail | TmdbEpisodeDetail,
  claims: readonly CatalogEntry[],
  mergeMetadata: (existing?: Entry['metadata']) => Entry['metadata']
) {
  const id = entryId.toLowerCase();
  const normalizedParentId = parentId.toLowerCase();
  const refKeys = new Set(part.references.map(providerReferenceKey));
  let slot: CatalogEntry | undefined;
  for (const claim of claims) {
    if (claim.id === id) {
      slot = claim;
    } else if (
      refKeys.size &&
      claim.references.some((ref) => refKeys.has(providerReferenceKey(ref)))
    ) {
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
    references: part.references,
    metadata: mergeMetadata(undefined)
  }) as Entry;
  return { kind: 'create', entry, addedReferences: part.references } as const;
}

export function reconcileTmdbSeason(
  seriesId: string,
  seasonId: string,
  season: TmdbSeasonDetail,
  claims: readonly CatalogEntry[]
) {
  const parentId = seriesId.toLowerCase();
  return reconcileTmdbPart<SeasonEntry>(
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

type TmdbPersistPlan =
  | { kind: 'create'; entry: CatalogEntry; addedReferences?: readonly ProviderReference[] }
  | { kind: 'update'; entry: CatalogEntry; addedReferences?: readonly ProviderReference[] };

async function persistTmdbEntry(tx: DbExecutor, plan: TmdbPersistPlan) {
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

async function persistTmdbEntries(tx: DbExecutor, plans: readonly TmdbPersistPlan[]) {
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
  const updatedRefs: Array<ProviderReference & { catalogId: string }> = [];
  for (const plan of plans) {
    if (plan.kind !== 'update') continue;
    const { id, title, year, poster, overview, metadata } = plan.entry;
    await tx
      .update(catalog)
      .set({ title, year, poster, overview, metadata, revision: sql`${catalog.revision} + 1` })
      .where(eq(catalog.id, id));
    if (plan.addedReferences?.length) {
      updatedRefs.push(...plan.addedReferences.map((ref) => ({ ...ref, catalogId: id })));
    }
  }
  if (updatedRefs.length) {
    await tx.insert(catalogReferences).values(updatedRefs);
  }
}

export async function importTmdbTvSeries(
  tx: DbExecutor,
  detail: TmdbSeriesDetail,
  refreshedAt: string | undefined,
  queueSeasons = true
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
  const seasonIds = await Promise.all(
    detail.seasons.map((season) => partId(seriesId, 'season', season.number))
  );
  const allSeasonRefs = detail.seasons.flatMap((season) => season.references);
  if (seasonIds.length || allSeasonRefs.length) {
    await lockCatalogClaims(tx, seasonIds, allSeasonRefs);
  }
  const allSeasonClaims =
    seasonIds.length || allSeasonRefs.length
      ? await findCatalogClaims(tx, seasonIds, allSeasonRefs)
      : [];

  // Reconcile every season before writing anything so a conflict leaves zero partial rows.
  const seasonPlans: Array<Exclude<ReturnType<typeof reconcileTmdbSeason>, { kind: 'conflict' }>> =
    [];
  for (let i = 0; i < detail.seasons.length; i++) {
    const seasonPlan = reconcileTmdbSeason(
      seriesId,
      seasonIds[i],
      detail.seasons[i],
      allSeasonClaims
    );
    if (seasonPlan.kind === 'conflict') return identityConflict;
    seasonPlans.push(seasonPlan);
  }

  await persistTmdbEntry(tx, seriesPlan);
  await persistTmdbEntries(tx, seasonPlans);

  const [savedSeries] = await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, seriesId));
  const savedSeasons = seasonIds.length
    ? ((await tx
        .select(catalogEntryColumns)
        .from(catalog)
        .where(inArray(catalog.id, seasonIds))) as SeasonEntry[])
    : [];
  savedSeasons.sort((a, b) => a.metadata.number - b.metadata.number);
  const externalSeriesId = tmdbSeriesId(savedSeries as SeriesEntry);
  if (queueSeasons && externalSeriesId && savedSeasons.length) {
    const existingEpisodes = (await tx
      .select(catalogEntryColumns)
      .from(catalog)
      .where(
        and(inArray(catalog.parentId, seasonIds), eq(catalog.format, 'episode'))
      )) as EpisodeEntry[];
    const bySeason = new Map<string, EpisodeEntry[]>();
    for (const ep of existingEpisodes) {
      const list = bySeason.get(ep.metadata.parentId) ?? [];
      list.push(ep);
      bySeason.set(ep.metadata.parentId, list);
    }
    const toQueue = savedSeasons.filter(
      (season) =>
        isTmdbSeason(season) && !seasonEpisodesLoaded(season, bySeason.get(season.id) ?? [])
    );
    for (const season of toQueue) {
      await enqueueFetchJob(tx, {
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
      });
    }
  }
  return { entry: savedSeries as SeriesEntry, seasons: savedSeasons };
}

export function reconcileTmdbEpisode(
  seasonId: string,
  episodeId: string,
  episode: TmdbEpisodeDetail,
  claims: readonly CatalogEntry[]
) {
  const parentId = seasonId.toLowerCase();
  return reconcileTmdbPart<EpisodeEntry>(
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
  expectedRevision?: number
) {
  const normalizedSeasonId = seasonId.toLowerCase();
  const episodeIds = await Promise.all(
    episodes.map((episode) => partId(normalizedSeasonId, 'episode', episode.number))
  );
  const allRefs = episodes.flatMap((episode) => episode.references);
  await lockCatalogClaims(tx, [normalizedSeasonId, ...episodeIds], allRefs);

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

  const claims = await findCatalogClaims(tx, [normalizedSeasonId, ...episodeIds], allRefs);
  const season = claims.find((claim) => claim.id === normalizedSeasonId);
  if (!season || season.format !== 'season') {
    return { message: 'Season not found.', status: 404 } as const;
  }

  // Reconcile every episode before writing anything so a conflict leaves zero partial rows.
  const episodePlans: Array<
    Exclude<ReturnType<typeof reconcileTmdbEpisode>, { kind: 'conflict' }>
  > = [];
  for (let i = 0; i < episodes.length; i++) {
    const plan = reconcileTmdbEpisode(normalizedSeasonId, episodeIds[i], episodes[i], claims);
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
  await persistTmdbEntries(tx, episodePlans);

  // Only a successful import can establish completeness, including an empty season.
  const updatedSeason = catalogEntrySchema.parse({
    ...season,
    metadata: {
      ...season.metadata,
      loadedEpisodeNumbers: episodes.map((episode) => episode.number)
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

  const savedEpisodes = (await tx
    .select(catalogEntryColumns)
    .from(catalog)
    .where(
      and(eq(catalog.parentId, normalizedSeasonId), eq(catalog.format, 'episode'))
    )) as EpisodeEntry[];
  savedEpisodes.sort((a, b) => a.metadata.number - b.metadata.number);
  return { season: updatedSeason, episodes: savedEpisodes };
}
