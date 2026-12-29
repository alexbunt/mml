import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { partId } from '../catalog';
import { isReleased } from '../tv';
import { blockedSince, hasBlockedReferences } from './candidate-blocks';
import { isAccessibleInAncestors, lockCatalogAncestors } from './catalog-visibility';
import {
  importTmdbTvSeries,
  lockCatalogClaims,
  persistTmdbTvSeason,
  refreshTmdbMovieInDb
} from './catalog';
import {
  lockJobLease,
  registerFetchHandler,
  renewJobLease,
  type FetchHandler,
  type FetchHandlerResult
} from './fetch-queue';
import { catalog } from './movie-schema';
import { enqueueTmdbMetadata } from './tmdb-metadata';
import {
  tmdbMovieSchemaFor,
  tmdbSafe,
  tmdbSeasonSchemaFor,
  tmdbSeriesSchemaFor,
  type TmdbSeasonEpisodesDetail
} from './tmdb';
import { upstreamFailureToHandlerResult } from './upstream-fetch';

export const TMDB_TV_REFRESH_KIND = 'tmdb.tv_refresh';
export const TMDB_MOVIE_REFRESH_KIND = 'tmdb.movie_refresh';

class PermanentRefreshError extends Error {}

const payloadSchema = z.strictObject({
  seriesId: z.uuid().toLowerCase(),
  tmdbSeriesId: z.int().positive()
});
type Payload = z.infer<typeof payloadSchema>;

export async function refreshTmdbSeries(
  { seriesId, tmdbSeriesId }: Payload,
  { database, job }: Parameters<FetchHandler<Payload>['run']>[1],
  fetcher: typeof tmdbSafe = tmdbSafe
): Promise<FetchHandlerResult> {
  const renew = renewJobLease({ database, job });
  try {
    const [start] = await database.execute<{ startedAt: string; snapshot: string }>(
      sql`select clock_timestamp()::text as "startedAt", pg_current_snapshot()::text as snapshot`
    );
    const [snapshot] = await database
      .select({ revision: catalog.revision })
      .from(catalog)
      .where(eq(catalog.id, seriesId));
    if (!snapshot) return { kind: 'permanent', message: 'Series not found.' };
    const seasonSnapshots = await database
      .select({ id: catalog.id, revision: catalog.revision })
      .from(catalog)
      .where(and(eq(catalog.parentId, seriesId), eq(catalog.format, 'season')));
    const detail = await fetcher(`tv/${tmdbSeriesId}`, tmdbSeriesSchemaFor(tmdbSeriesId), {
      lane: 'background',
      endpoint: 'tv-detail'
    });
    if (!detail.ok) return upstreamFailureToHandlerResult(detail);
    const seasons: TmdbSeasonEpisodesDetail[] = [];
    const shortSeasons = new Set<number>();
    let incomplete = false;
    for (let i = 0; i < detail.data.seasons.length; i += 4) {
      const batch = detail.data.seasons.slice(i, i + 4);
      const results = await Promise.all(
        batch.map((season) =>
          fetcher(
            `tv/${tmdbSeriesId}/season/${season.number}`,
            tmdbSeasonSchemaFor(season, season.number),
            { lane: 'background', endpoint: 'tv-season' }
          )
        )
      );
      for (const [index, result] of results.entries()) {
        if (!result.ok) return upstreamFailureToHandlerResult(result);
        const season = batch[index];
        if (
          season.episodeCount !== undefined &&
          result.data.episodes.length < season.episodeCount
        ) {
          shortSeasons.add(season.number);
          if (season.number !== 0 && isReleased(season.airDate)) incomplete = true;
        }
        seasons.push(result.data);
      }
    }
    const result = await database.transaction(
      async (tx): Promise<FetchHandlerResult | { kind: 'cancelled' }> => {
        if (!(await lockJobLease(tx, job)))
          return { kind: 'retryable', message: 'Refresh lease expired.' };
        const ids = [seriesId];
        const seasonIds: string[] = [];
        for (const season of seasons) {
          const seasonId = await partId(seriesId, 'season', season.seasonNumber);
          seasonIds.push(seasonId);
          ids.push(seasonId);
          ids.push(
            ...(await Promise.all(
              season.episodes.map((episode) => partId(seasonId, 'episode', episode.number))
            ))
          );
        }
        const references = [
          ...detail.data.series.references,
          ...detail.data.seasons.flatMap((season) => season.references),
          ...seasons.flatMap((season) => season.episodes.flatMap((episode) => episode.references))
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
          return { kind: 'cancelled' };
        const [current] = await tx
          .select({ revision: catalog.revision })
          .from(catalog)
          .where(eq(catalog.id, seriesId));
        if (!current || current.revision !== snapshot.revision)
          return { kind: 'retryable', message: 'Series changed while loading.' };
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
            return { kind: 'retryable', message: 'Season changed while loading.' };
        }
        const series = await importTmdbTvSeries(
          tx,
          detail.data,
          incomplete ? undefined : new Date().toISOString(),
          false
        );
        if ('status' in series || series.entry.id !== seriesId)
          throw new PermanentRefreshError('TMDB series identity conflict.');
        for (const season of seasons) {
          const savedSeason = series.seasons.find(
            (entry) => entry.metadata.number === season.seasonNumber
          );
          if (!savedSeason) continue;
          const saved = await persistTmdbTvSeason(tx, savedSeason.id, season.episodes);
          if ('status' in saved) throw new PermanentRefreshError(saved.message);
          if (shortSeasons.has(season.seasonNumber)) {
            const nextMetadata = { ...saved.season.metadata };
            delete nextMetadata.loadedEpisodeNumbers;
            await tx
              .update(catalog)
              .set({ metadata: nextMetadata })
              .where(eq(catalog.id, savedSeason.id));
          }
        }
        return incomplete
          ? { kind: 'retryable', message: 'TMDB season inventory is incomplete.' }
          : { kind: 'ok' };
      }
    );
    if (result.kind === 'cancelled') return { kind: 'ok' };
    if (result.kind === 'ok') {
      try {
        await enqueueTmdbMetadata(database, {
          entryId: seriesId,
          format: 'tv',
          tmdbId: tmdbSeriesId,
          label: detail.data.series.title
        });
      } catch (error) {
        console.error('Failed to enqueue TMDB metadata:', error);
      }
    }
    return result;
  } catch (error) {
    if (error instanceof PermanentRefreshError) {
      return { kind: 'permanent', message: error.message };
    }
    throw error;
  } finally {
    clearInterval(renew);
  }
}

const moviePayloadSchema = z.strictObject({
  movieId: z.uuid().toLowerCase(),
  tmdbMovieId: z.int().positive()
});
type MoviePayload = z.infer<typeof moviePayloadSchema>;

export async function refreshTmdbMovie(
  { movieId, tmdbMovieId }: MoviePayload,
  { database, job }: Parameters<FetchHandler<MoviePayload>['run']>[1],
  fetcher: typeof tmdbSafe = tmdbSafe
): Promise<FetchHandlerResult> {
  const renew = renewJobLease({ database, job });
  try {
    const [start] = await database.execute<{ startedAt: string; snapshot: string }>(
      sql`select clock_timestamp()::text as "startedAt", pg_current_snapshot()::text as snapshot`
    );
    const detail = await fetcher(`movie/${tmdbMovieId}`, tmdbMovieSchemaFor(tmdbMovieId), {
      lane: 'background',
      endpoint: 'movie-detail'
    });
    if (!detail.ok) return upstreamFailureToHandlerResult(detail);
    const result = await database.transaction(
      async (tx): Promise<FetchHandlerResult | { kind: 'cancelled' }> => {
        if (!(await lockJobLease(tx, job)))
          return { kind: 'retryable', message: 'Refresh lease expired.' };
        const references = detail.data.references;
        await lockCatalogClaims(tx, [movieId], references);
        const ancestors = await lockCatalogAncestors(tx, [movieId]);
        if (
          (await blockedSince(
            tx,
            start.startedAt,
            start.snapshot,
            [movieId, ...ancestors.keys()],
            references
          )) ||
          !isAccessibleInAncestors(movieId, ancestors) ||
          (await hasBlockedReferences(tx, references))
        )
          return { kind: 'cancelled' };
        const saved = await refreshTmdbMovieInDb(
          tx,
          movieId,
          detail.data,
          new Date().toISOString()
        );
        if ('status' in saved) throw new PermanentRefreshError('TMDB movie identity conflict.');
        return { kind: 'ok' };
      }
    );
    if (result.kind === 'cancelled') return { kind: 'ok' };
    if (result.kind === 'ok') {
      try {
        await enqueueTmdbMetadata(database, {
          entryId: movieId,
          format: 'movie',
          tmdbId: tmdbMovieId,
          label: detail.data.title
        });
      } catch (error) {
        console.error('Failed to enqueue TMDB metadata:', error);
      }
    }
    return result;
  } catch (error) {
    if (error instanceof PermanentRefreshError) {
      return { kind: 'permanent', message: error.message };
    }
    throw error;
  } finally {
    clearInterval(renew);
  }
}

registerFetchHandler(TMDB_MOVIE_REFRESH_KIND, {
  provider: 'tmdb',
  endpoint: 'movie-detail',
  payloadSchema: moviePayloadSchema,
  run: refreshTmdbMovie
});

registerFetchHandler(TMDB_TV_REFRESH_KIND, {
  provider: 'tmdb',
  endpoint: 'tv-detail',
  payloadSchema: payloadSchema,
  run: refreshTmdbSeries
});
