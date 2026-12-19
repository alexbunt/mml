import type { RequestHandler } from '@sveltejs/kit';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { partId, type CatalogEntry } from '#lib/catalog.ts';
import { newTracking, type LibraryEntry } from '#lib/tracking.ts';
import {
  catalogEntryColumns,
  findCatalogClaims,
  importTmdbTvSeason,
  importTmdbTvSeries,
  lockCatalogClaims,
  reconcileTmdbEpisode,
  reconcileTmdbSeason,
  reconcileTmdbSeries,
  trackingColumns,
  trackingValues
} from '#lib/server/catalog.ts';
import { db } from '#lib/server/db.ts';
import { catalog, catalogMutations, tracking } from '#lib/server/movie-schema.ts';
import { tmdb, tvSeasonDetail, tvSeriesDetail } from '#lib/server/tmdb.ts';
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
  const keyHeader = z.uuid().safeParse(request.headers.get('Idempotency-Key'));
  if (!keyHeader.success)
    return Response.json({ message: 'Invalid mutation ID.' }, { status: 400 });
  const input = importSchema.safeParse(await request.json().catch(() => null));
  if (!input.success)
    return Response.json({ message: input.error.issues[0].message }, { status: 400 });
  const mutationId = keyHeader.data.toLowerCase();

  // Check if this mutation was already acknowledged before hitting TMDB.
  const [already] = await db
    .select({ entryId: catalogMutations.entryId })
    .from(catalogMutations)
    .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));
  const reference = {
    provider: 'tmdb',
    mediaType: 'tv',
    externalId: String(input.data.tmdbId)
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
  let detail: z.infer<typeof tvSeriesDetail> | null = null;
  let fetchError: unknown;
  const seasonDetails: z.infer<typeof tvSeasonDetail>[] = [];
  const fetchHierarchy = async () => {
    detail = null;
    fetchError = undefined;
    seasonDetails.length = 0;
    try {
      detail = await tmdb(
        'tv/' + input.data.tmdbId,
        tvSeriesDetail.refine((value) =>
          value.series.references.some(
            (ref) =>
              ref.provider === 'tmdb' &&
              ref.mediaType === 'tv' &&
              ref.externalId === String(input.data.tmdbId)
          )
        )
      );
      for (let i = 0; i < detail.seasons.length; i += 4) {
        const batch = detail.seasons.slice(i, i + 4);
        const loaded = await Promise.all(
          batch.map(async (season) => {
            const value = await tmdb(
              `tv/${input.data.tmdbId}/season/${season.number}`,
              tvSeasonDetail.refine(
                (value) =>
                  value.seasonNumber === season.number &&
                  season.references.some(
                    (ref) =>
                      ref.provider === 'tmdb' &&
                      ref.mediaType === 'tv-season' &&
                      ref.externalId === String(value.seasonId)
                  )
              )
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
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${userId}:${mutationId}`}, 0))`
      );
      const [previous] = await tx
        .select({ entry: catalogEntryColumns, track: catalogMutations.collect })
        .from(catalogMutations)
        .innerJoin(catalog, eq(catalog.id, catalogMutations.entryId))
        .where(and(eq(catalogMutations.userId, userId), eq(catalogMutations.id, mutationId)));

      if (previous) {
        const entry = previous.entry as CatalogEntry;
        const seasons = (await tx
          .select(catalogEntryColumns)
          .from(catalog)
          .where(
            and(eq(catalog.parentId, entry.id), eq(catalog.format, 'season'))
          )) as SeasonEntry[];
        seasons.sort((a, b) => a.metadata.number - b.metadata.number);
        const episodes = seasons.length
          ? ((await tx
              .select(catalogEntryColumns)
              .from(catalog)
              .where(
                and(
                  inArray(
                    catalog.parentId,
                    seasons.map((season) => season.id)
                  ),
                  eq(catalog.format, 'episode')
                )
              )) as EpisodeEntry[])
          : [];
        if (!previous.track) return { entry, seasons, episodes, library: null };
        await tx.execute(
          sql`select pg_advisory_xact_lock(hashtextextended(${`tracking:${userId}`}, 0))`
        );
        const [row] = await tx
          .select(trackingColumns)
          .from(tracking)
          .where(
            and(
              eq(tracking.userId, userId),
              eq(tracking.entryId, entry.id),
              eq(tracking.deleted, false)
            )
          );
        return {
          entry,
          seasons,
          episodes,
          library: row ? ({ entry, tracking: row } satisfies LibraryEntry) : null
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
      await lockCatalogClaims(tx, ids, [
        reference,
        ...detail.seasons.flatMap((season) => season.references),
        ...seasonDetails.flatMap((season) =>
          season.episodes.flatMap((episode) => episode.references)
        )
      ]);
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
          JSON.stringify(existing.metadata) === JSON.stringify(planned.metadata) &&
          JSON.stringify(existing.references) === JSON.stringify(planned.references);
        let complete =
          root?.format === 'series' &&
          !!root.metadata.refreshedAt &&
          seriesPlan.kind === 'update' &&
          matches(root, seriesPlan.entry);
        if (complete) {
          seasons = seasonIds.length
            ? ((await tx
                .select(catalogEntryColumns)
                .from(catalog)
                .where(
                  and(inArray(catalog.id, seasonIds), eq(catalog.format, 'season'))
                )) as SeasonEntry[])
            : [];
          episodes = seasons.length
            ? ((await tx
                .select(catalogEntryColumns)
                .from(catalog)
                .where(
                  and(
                    inArray(
                      catalog.parentId,
                      seasons.map((season) => season.id)
                    ),
                    eq(catalog.format, 'episode')
                  )
                )) as EpisodeEntry[])
            : [];
          for (let i = 0; i < detail.seasons.length && complete; i++) {
            const candidate = detail.seasons[i];
            const season = seasons.find((item) => item.id === seasonIds[i]);
            const plan = reconcileTmdbSeason(snapshot.id, seasonIds[i], candidate, allClaims);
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
              const episodePlan = reconcileTmdbEpisode(seasonIds[i], episodeId, episode, allClaims);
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
        const imported = await importTmdbTvSeries(tx, detail, new Date().toISOString(), false);
        if ('status' in imported) throw new ImportConflict(imported.message, imported.status);
        entry = imported.entry;
        seasons = imported.seasons;
        episodes = [];
        for (const seasonDetail of seasonDetails) {
          const season = seasons.find((item) => item.metadata.number === seasonDetail.seasonNumber);
          if (!season) throw new Error('TMDB season identity conflict.');
          const saved = await importTmdbTvSeason(tx, season.id, seasonDetail.episodes);
          if (saved.status !== undefined)
            throw new ImportConflict(saved.message ?? 'Season import failed.', saved.status);
          Object.assign(season, saved.season);
          episodes.push(...saved.episodes);
        }
      }

      await tx
        .insert(catalogMutations)
        .values({ userId, id: mutationId, entryId: entry.id, collect: input.data.track });
      if (!input.data.track) return { entry, seasons, episodes, library: null };

      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tracking:${userId}`}, 0))`
      );
      const initial = trackingValues(newTracking(entry, Date.now()));
      const [tracked] = await tx
        .insert(tracking)
        .values({ ...initial, userId, entryId: entry.id, version: 1 })
        .onConflictDoUpdate({
          target: [tracking.userId, tracking.entryId],
          set: {
            deleted: false,
            queueOrder: sql`case when ${tracking.status} = 'queued' then (
            select coalesce(max(q.queue_order), 0) + 1
            from tracking q
            where q.user_id = ${userId} and q.deleted = false and q.status = 'queued'
          ) else ${tracking.queueOrder} end`,
            version: sql`${tracking.version} + 1`,
            lastMutationId: null
          },
          setWhere: eq(tracking.deleted, true)
        })
        .returning(trackingColumns);
      if (tracked) {
        return {
          entry,
          seasons,
          episodes,
          library: { entry, tracking: tracked } satisfies LibraryEntry
        };
      }

      const [existing] = await tx
        .select(trackingColumns)
        .from(tracking)
        .where(and(eq(tracking.userId, userId), eq(tracking.entryId, entry.id)));
      return {
        entry,
        seasons,
        episodes,
        library: { entry, tracking: existing } satisfies LibraryEntry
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
  return Response.json(result);
};
