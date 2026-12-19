import { and, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { partId } from '../catalog';
import { isReleased } from '../tv';
import {
  importTmdbTvSeason,
  importTmdbTvSeries,
  lockCatalogClaims,
  refreshTmdbMovieInDb
} from './catalog';
import type { db } from './db';
import { registerFetchHandler, type FetchHandler, type FetchHandlerResult } from './fetch-queue';
import { catalog, fetchJobs } from './movie-schema';
import { film, tmdbSafe, tvSeasonDetail, tvSeriesDetail, type TmdbFetchResult } from './tmdb';

export const TMDB_TV_REFRESH_KIND = 'tmdb.tv_refresh';
export const TMDB_MOVIE_REFRESH_KIND = 'tmdb.movie_refresh';

function fetchFailure(
  result: Extract<TmdbFetchResult<unknown>, { ok: false }>
): FetchHandlerResult {
  if (result.kind === 'unconfigured') return { kind: 'permanent', message: result.message };
  if (result.kind === 'rate_limited')
    return { kind: 'rate_limited', message: result.message, retryAfterMs: result.retryAfterMs };
  if (result.kind === 'not_found') return { kind: 'permanent', message: result.message };
  return { kind: 'retryable', message: result.message };
}

type RefreshContext = Parameters<FetchHandler['run']>[1];
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function renewRefreshLease({ database, job }: RefreshContext) {
  // A refresh may span many rate-limited requests. Renew only while this worker owns the lease.
  return setInterval(() => {
    void database
      .update(fetchJobs)
      .set({ leasedUntil: new Date(Date.now() + 60_000) })
      .where(and(eq(fetchJobs.id, job.id), eq(fetchJobs.leaseToken, job.leaseToken!)))
      .catch(() => {});
  }, 20_000);
}

async function lockRefreshLease(tx: Transaction, job: RefreshContext['job']) {
  // Lock the lease through all catalog writes; expired owners must never publish.
  const [lease] = await tx
    .select({ id: fetchJobs.id })
    .from(fetchJobs)
    .where(
      and(
        eq(fetchJobs.id, job.id),
        eq(fetchJobs.leaseToken, job.leaseToken!),
        gt(fetchJobs.leasedUntil, new Date())
      )
    )
    .for('update');
  if (!lease) return false;
  await tx
    .update(fetchJobs)
    .set({ leasedUntil: new Date(Date.now() + 60_000) })
    .where(eq(fetchJobs.id, job.id));
  return true;
}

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
  const renew = renewRefreshLease({ database, job });
  try {
    const [snapshot] = await database
      .select({ revision: catalog.revision })
      .from(catalog)
      .where(eq(catalog.id, seriesId));
    if (!snapshot) return { kind: 'retryable', message: 'Series not found.' };
    const seasonSnapshots = await database
      .select({ id: catalog.id, revision: catalog.revision })
      .from(catalog)
      .where(and(eq(catalog.parentId, seriesId), eq(catalog.format, 'season')));
    const detail = await fetcher(
      `tv/${tmdbSeriesId}`,
      tvSeriesDetail.refine((value) =>
        value.series.references.some(
          (ref) =>
            ref.provider === 'tmdb' &&
            ref.mediaType === 'tv' &&
            ref.externalId === String(tmdbSeriesId)
        )
      ),
      { lane: 'background', endpoint: 'tv-detail' }
    );
    if (!detail.ok) return fetchFailure(detail);
    const seasons: z.infer<typeof tvSeasonDetail>[] = [];
    const shortSeasons = new Set<number>();
    let incomplete = false;
    for (const season of detail.data.seasons) {
      const result = await fetcher(
        `tv/${tmdbSeriesId}/season/${season.number}`,
        tvSeasonDetail.refine(
          (value) =>
            value.seasonNumber === season.number &&
            season.references.some(
              (ref) =>
                ref.provider === 'tmdb' &&
                ref.mediaType === 'tv-season' &&
                ref.externalId === String(value.seasonId)
            )
        ),
        { lane: 'background', endpoint: 'tv-season' }
      );
      if (!result.ok) return fetchFailure(result);
      if (season.episodeCount !== undefined && result.data.episodes.length < season.episodeCount) {
        shortSeasons.add(season.number);
        if (season.number !== 0 && isReleased(season.airDate)) incomplete = true;
      }
      seasons.push(result.data);
    }
    return await database.transaction(async (tx): Promise<FetchHandlerResult> => {
      if (!(await lockRefreshLease(tx, job)))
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
      await lockCatalogClaims(tx, ids, [
        ...detail.data.series.references,
        ...detail.data.seasons.flatMap((season) => season.references),
        ...seasons.flatMap((season) => season.episodes.flatMap((episode) => episode.references))
      ]);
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
        throw new Error('TMDB series identity conflict.');
      for (const season of seasons) {
        const savedSeason = series.seasons.find(
          (entry) => entry.metadata.number === season.seasonNumber
        );
        if (!savedSeason) throw new Error('TMDB season identity conflict.');
        const saved = await importTmdbTvSeason(tx, savedSeason.id, season.episodes);
        if ('status' in saved) throw new Error(saved.message);
        if (shortSeasons.has(season.seasonNumber)) {
          await tx
            .update(catalog)
            .set({ metadata: { ...saved.season.metadata, loadedEpisodeNumbers: undefined } })
            .where(eq(catalog.id, savedSeason.id));
        }
      }
      return incomplete
        ? { kind: 'retryable', message: 'TMDB season inventory is incomplete.' }
        : { kind: 'ok' };
    });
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
  const renew = renewRefreshLease({ database, job });
  try {
    const detail = await fetcher(
      `movie/${tmdbMovieId}`,
      film.refine((value) =>
        value.references.some(
          (ref) =>
            ref.provider === 'tmdb' &&
            ref.mediaType === 'movie' &&
            ref.externalId === String(tmdbMovieId)
        )
      ),
      { lane: 'background', endpoint: 'movie-detail' }
    );
    if (!detail.ok) return fetchFailure(detail);
    return await database.transaction(async (tx): Promise<FetchHandlerResult> => {
      if (!(await lockRefreshLease(tx, job)))
        return { kind: 'retryable', message: 'Refresh lease expired.' };
      const saved = await refreshTmdbMovieInDb(tx, movieId, detail.data, new Date().toISOString());
      if ('status' in saved) throw new Error('TMDB movie identity conflict.');
      return { kind: 'ok' };
    });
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
  payloadSchema,
  run: refreshTmdbSeries
});
