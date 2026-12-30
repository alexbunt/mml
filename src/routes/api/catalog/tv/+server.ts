import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { partId, type CatalogEntry } from '#lib/catalog.ts';
import { deepEqual } from '#lib/deep-equal.ts';
import { jsonError, parseIdempotentBody } from '#lib/server/api.ts';
import {
  createCatalogMembership,
  replayCatalogMembership
} from '#lib/server/catalog-membership.ts';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  findCatalogClaims,
  hydrateCatalogEntries,
  importTmdbTvSeason,
  importTmdbTvSeries,
  indexCatalogClaims,
  lockCatalogClaims,
  reconcileTmdbEpisode,
  reconcileTmdbSeason,
  reconcileTmdbSeries
} from '#lib/server/catalog.ts';
import {
  isAccessibleInAncestors,
  lockCatalogAncestors,
  unblockedCatalogCondition
} from '#lib/server/catalog-visibility.ts';
import {
  blockedSince,
  hasBlockedReferences,
  isCandidateBlocked
} from '#lib/server/candidate-blocks.ts';
import { catalogSeenAt, removedSince } from '#lib/server/catalog-removal.ts';
import { db, lockAdvisory } from '#lib/server/db.ts';
import { catalog, catalogMutations, catalogRemovedReferences } from '#lib/server/movie-schema.ts';
import { enqueueTmdbMetadata } from '#lib/server/tmdb-metadata.ts';
import {
  tmdb,
  tmdbSeasonSchemaFor,
  tmdbSeriesSchemaFor,
  type TmdbSeasonEpisodesDetail,
  type TmdbSeriesDetail
} from '#lib/server/tmdb.ts';
import { seasonEpisodesLoaded } from '#lib/tv.ts';

const importSchema = z.strictObject({
  tmdbId: z.int().positive(),
  track: z.boolean()
});

type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;

class ImportConflict extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

class ImportConverge extends Error {
  constructor(readonly snapshot: { id: string; revision: number }) {
    super();
  }
}

export const POST: RequestHandler = async ({ request, locals }) => {
  const userId = locals.user!.id;
  const parsed = await parseIdempotentBody(request, importSchema);
  if (!parsed.ok) return parsed.response;
  const { key: mutationId, data: inputData, payload } = parsed;
  const [start] = await db.execute<{ startedAt: string; snapshot: string }>(
    sql`select clock_timestamp()::text as "startedAt", pg_current_snapshot()::text as snapshot`
  );

  // Check if this mutation was already acknowledged before hitting TMDB.
  const [already] = await db
    .select({
      entryId: catalogMutations.entryId,
      kind: catalogMutations.kind,
      payload: catalogMutations.payload
    })
    .from(catalogMutations)
    .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));
  if (already && already.kind === 'catalog-tv' && already.payload && already.payload !== payload) {
    return jsonError('Mutation ID already used for a different operation.', 409);
  }
  const reference = {
    provider: 'tmdb',
    mediaType: 'tv',
    externalId: String(inputData.tmdbId)
  } as const;
  const claims = already ? [] : await findCatalogClaims(db, [], [reference]);
  let [snapshot] = claims.length
    ? await db
        .select({ id: catalog.id, revision: catalog.revision })
        .from(catalog)
        .where(
          inArray(
            catalog.id,
            claims.map((claim) => claim.id)
          )
        )
    : [];
  let seasonSnapshots = snapshot
    ? await db
        .select({ id: catalog.id, revision: catalog.revision })
        .from(catalog)
        .where(and(eq(catalog.parentId, snapshot.id), eq(catalog.format, 'season')))
    : [];
  let converging = false;
  let detail: TmdbSeriesDetail | null = null;
  let fetchError: unknown;
  const seasonDetails: TmdbSeasonEpisodesDetail[] = [];
  const fetchHierarchy = async () => {
    detail = null;
    fetchError = undefined;
    seasonDetails.length = 0;
    try {
      detail = await tmdb('tv/' + inputData.tmdbId, tmdbSeriesSchemaFor(inputData.tmdbId));
      for (let i = 0; i < detail.seasons.length; i += 4) {
        const batch = detail.seasons.slice(i, i + 4);
        const loaded = await Promise.all(
          batch.map(async (season) => {
            const value = await tmdb(
              `tv/${inputData.tmdbId}/season/${season.number}`,
              tmdbSeasonSchemaFor(season, season.number)
            );
            if (season.episodeCount !== undefined && value.episodes.length < season.episodeCount)
              throw new ImportConflict('TMDB season inventory is incomplete. Try again.', 503);
            return value;
          })
        );
        seasonDetails.push(...loaded);
      }
    } catch (error) {
      fetchError = error;
    }
  };
  if (!already) await fetchHierarchy();

  const runImport = () =>
    db.transaction(async (tx) => {
      await lockAdvisory(tx, `${userId}:${mutationId}`);
      const [previous] = await tx
        .select({
          entryId: catalogMutations.entryId,
          track: catalogMutations.collect,
          kind: catalogMutations.kind,
          payload: catalogMutations.payload
        })
        .from(catalogMutations)
        .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

      if (previous) {
        if (previous.kind !== 'catalog-tv' || (previous.payload && previous.payload !== payload))
          throw new ImportConflict('Mutation ID already used for a different operation.', 409);
        const ancestors = await lockCatalogAncestors(tx, [previous.entryId]);
        if (!ancestors.has(previous.entryId)) throw new ImportConflict('Entry not found.', 404);
        if (!isAccessibleInAncestors(previous.entryId, ancestors))
          throw new ImportConflict('Catalog entry is blocked.', 409);
        const [saved] = await tx
          .select(catalogEntryColumns)
          .from(catalog)
          .where(eq(catalog.id, previous.entryId));
        if (!saved) throw new ImportConflict('Entry not found.', 404);
        const entry = saved as CatalogEntry;
        const seasonRows = await tx
          .select(catalogBaseColumns)
          .from(catalog)
          .where(
            and(
              eq(catalog.parentId, entry.id),
              eq(catalog.format, 'season'),
              unblockedCatalogCondition
            )
          );
        const seasons = (await hydrateCatalogEntries(tx, seasonRows)) as SeasonEntry[];
        seasons.sort((a, b) => a.metadata.number - b.metadata.number);
        const episodeRows = seasons.length
          ? await tx
              .select(catalogBaseColumns)
              .from(catalog)
              .where(
                and(
                  inArray(
                    catalog.parentId,
                    seasons.map((season) => season.id)
                  ),
                  eq(catalog.format, 'episode'),
                  unblockedCatalogCondition
                )
              )
          : [];
        const episodes = (await hydrateCatalogEntries(tx, episodeRows)) as EpisodeEntry[];
        return {
          entry,
          seasons,
          episodes,
          library: await replayCatalogMembership(tx, userId, entry, previous.track)
        };
      }

      if (fetchError) throw fetchError;
      if (!detail) throw new Error('Import receipt disappeared.');

      // Acquire all known claims together, matching bulk tracking's sorted ID order.
      const ids: string[] = snapshot ? [snapshot.id] : [];
      const seasonIds: string[] = [];
      if (snapshot) {
        for (const season of detail.seasons) {
          const seasonId = await partId(snapshot.id, 'season', season.number);
          seasonIds.push(seasonId);
          ids.push(seasonId);
          const episodes = seasonDetails.find(
            (item) => item.seasonNumber === season.number
          )!.episodes;
          ids.push(
            ...(await Promise.all(
              episodes.map((episode) => partId(seasonId, 'episode', episode.number))
            ))
          );
        }
      }
      const references = [
        reference,
        ...detail.seasons.flatMap((season) => season.references),
        ...seasonDetails.flatMap((season) =>
          season.episodes.flatMap((episode) => episode.references)
        )
      ];
      await lockCatalogClaims(tx, ids, references);
      const ancestors = await lockCatalogAncestors(tx, ids);
      if (
        (await blockedSince(
          tx,
          start.startedAt,
          start.snapshot,
          [...ids, ...ancestors.keys()],
          references
        )) ||
        [...ancestors.keys()].some((id) => !isAccessibleInAncestors(id, ancestors)) ||
        (await hasBlockedReferences(tx, references))
      )
        throw new ImportConflict('Catalog entry or candidate was blocked while loading.', 409);
      if (await isCandidateBlocked(tx, detail.series))
        throw new ImportConflict('Catalog candidate is blocked.', 409);
      if (await removedSince(tx, [], [reference], catalogSeenAt(request)))
        throw new ImportConflict('Catalog entry was removed. Refresh and try again.', 409);
      const [removed] = await tx
        .select({ provider: catalogRemovedReferences.provider })
        .from(catalogRemovedReferences)
        .where(
          and(
            eq(catalogRemovedReferences.provider, reference.provider),
            eq(catalogRemovedReferences.mediaType, reference.mediaType),
            eq(catalogRemovedReferences.externalId, reference.externalId),
            sql`${catalogRemovedReferences.removedAt} >= ${start.startedAt}::timestamptz`
          )
        );
      if (removed) throw new ImportConflict('Series was removed while loading. Try again.', 409);
      const currentClaims = await findCatalogClaims(tx, [], [reference]);
      const [current] = currentClaims.length
        ? await tx
            .select({ id: catalog.id, revision: catalog.revision })
            .from(catalog)
            .where(
              inArray(
                catalog.id,
                currentClaims.map((claim) => claim.id)
              )
            )
        : [];
      if (!snapshot && current) throw new ImportConverge(current);
      if (current?.id !== snapshot?.id || current?.revision !== snapshot?.revision)
        throw new ImportConflict('Series changed while loading. Try again.', 409);
      if (seasonIds.length) {
        const currentSeasons = await tx
          .select({ id: catalog.id, revision: catalog.revision })
          .from(catalog)
          .where(inArray(catalog.id, seasonIds));
        const revisions = new Map(seasonSnapshots.map((season) => [season.id, season.revision]));
        const currentRevisions = new Map(
          currentSeasons.map((season) => [season.id, season.revision])
        );
        if (seasonIds.some((id) => revisions.get(id) !== currentRevisions.get(id)))
          throw new ImportConflict('Season changed while loading. Try again.', 409);
      }
      let entry: CatalogEntry | undefined;
      let seasons: SeasonEntry[] = [];
      let episodes: EpisodeEntry[] = [];
      if (converging && snapshot) {
        const allClaims = await findCatalogClaims(tx, ids, [
          reference,
          ...detail.seasons.flatMap((season) => season.references),
          ...seasonDetails.flatMap((season) =>
            season.episodes.flatMap((episode) => episode.references)
          )
        ]);
        const root = allClaims.find((claim) => claim.id === snapshot.id);
        const seriesPlan = reconcileTmdbSeries(snapshot.id, detail.series, undefined, allClaims);
        const matches = (existing: CatalogEntry | undefined, planned: CatalogEntry) =>
          !!existing &&
          existing.title === planned.title &&
          existing.year === planned.year &&
          existing.poster === planned.poster &&
          existing.overview === planned.overview &&
          deepEqual(existing.metadata, planned.metadata) &&
          deepEqual(existing.references, planned.references);
        let complete =
          root?.format === 'series' &&
          !!root.metadata.refreshedAt &&
          seriesPlan.kind === 'update' &&
          matches(root, seriesPlan.entry);
        if (complete) {
          const allClaimsIndex = indexCatalogClaims(allClaims);
          const seasonRows = seasonIds.length
            ? await tx
                .select(catalogBaseColumns)
                .from(catalog)
                .where(and(inArray(catalog.id, seasonIds), eq(catalog.format, 'season')))
            : [];
          seasons = (await hydrateCatalogEntries(tx, seasonRows)) as SeasonEntry[];
          const episodeRows = seasons.length
            ? await tx
                .select(catalogBaseColumns)
                .from(catalog)
                .where(
                  and(
                    inArray(
                      catalog.parentId,
                      seasons.map((season) => season.id)
                    ),
                    eq(catalog.format, 'episode')
                  )
                )
            : [];
          episodes = (await hydrateCatalogEntries(tx, episodeRows)) as EpisodeEntry[];
          for (let i = 0; i < detail.seasons.length && complete; i++) {
            const candidate = detail.seasons[i];
            const season = seasons.find((item) => item.id === seasonIds[i]);
            const plan = reconcileTmdbSeason(snapshot.id, seasonIds[i], candidate, allClaimsIndex);
            const inventory = seasonDetails.find((item) => item.seasonNumber === candidate.number)!;
            const seasonEpisodes = episodes.filter(
              (item) => item.metadata.parentId === seasonIds[i]
            );
            const loaded = season?.metadata.loadedEpisodeNumbers;
            complete =
              !!season &&
              plan.kind === 'update' &&
              matches(season, plan.entry) &&
              !!loaded &&
              loaded.length === inventory.episodes.length &&
              inventory.episodes.every((episode) => loaded.includes(episode.number)) &&
              seasonEpisodesLoaded(season, seasonEpisodes);
            for (const episode of inventory.episodes) {
              if (!complete) break;
              const episodeId = await partId(seasonIds[i], 'episode', episode.number);
              const existing = seasonEpisodes.find((item) => item.id === episodeId);
              const episodePlan = reconcileTmdbEpisode(
                seasonIds[i],
                episodeId,
                episode,
                allClaimsIndex
              );
              complete = episodePlan.kind === 'update' && matches(existing, episodePlan.entry);
            }
          }
        }
        if (complete) {
          entry = root;
          seasons.sort((a, b) => a.metadata.number - b.metadata.number);
          const seasonOrder = new Map(seasonIds.map((id, index) => [id, index]));
          episodes.sort(
            (a, b) =>
              seasonOrder.get(a.metadata.parentId)! - seasonOrder.get(b.metadata.parentId)! ||
              a.metadata.number - b.metadata.number
          );
        }
      }
      if (!entry) {
        const imported = await importTmdbTvSeries(
          tx,
          detail,
          new Date().toISOString(),
          false,
          !current
        );
        if ('status' in imported) throw new ImportConflict(imported.message, imported.status);
        entry = imported.entry;
        seasons = imported.seasons;
        episodes = [];
        for (const seasonDetail of seasonDetails) {
          const season = seasons.find((item) => item.metadata.number === seasonDetail.seasonNumber);
          if (!season) continue;
          const saved = await importTmdbTvSeason(
            tx,
            season.id,
            seasonDetail.episodes,
            undefined,
            !current
          );
          if ('status' in saved) throw new ImportConflict(saved.message, saved.status);
          Object.assign(season, saved.season);
          episodes.push(...saved.episodes);
        }
      }

      await tx.insert(catalogMutations).values({
        userId,
        id: mutationId,
        entryId: entry.id,
        collect: inputData.track,
        kind: 'catalog-tv',
        payload
      });
      return {
        entry,
        seasons,
        episodes,
        library: await createCatalogMembership(tx, userId, entry, inputData.track)
      };
    });

  const result = await runImport()
    .catch(async (error: unknown) => {
      if (!(error instanceof ImportConverge)) throw error;
      snapshot = error.snapshot;
      converging = true;
      seasonSnapshots = await db
        .select({ id: catalog.id, revision: catalog.revision })
        .from(catalog)
        .where(and(eq(catalog.parentId, snapshot.id), eq(catalog.format, 'season')));
      await fetchHierarchy();
      return runImport();
    })
    .catch((error: unknown) => {
      if (error instanceof ImportConflict) return error;
      throw error;
    });

  if (result instanceof ImportConflict)
    return Response.json({ message: result.message }, { status: result.status });
  try {
    await enqueueTmdbMetadata(db, {
      entryId: result.entry.id,
      format: 'tv',
      tmdbId: inputData.tmdbId,
      label: result.entry.title
    });
  } catch (error) {
    console.error('Could not schedule TMDB metadata import:', error);
  }
  return Response.json(result);
};
