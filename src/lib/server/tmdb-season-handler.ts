import { and, eq, sql } from 'drizzle-orm';
import {
  isAccessibleInAncestors,
  lockCatalogAncestors,
  readCatalogAncestors,
  unblockedCatalogCondition
} from './catalog-visibility';
import { blockedSince, hasBlockedReferences } from './candidate-blocks';
import { z } from 'zod';
import { partId, type CatalogEntry } from '../catalog';
import { seasonEpisodesLoaded, sortParts, type EpisodeEntry, type SeasonEntry } from '../tv';
import {
  catalogBaseColumns,
  catalogEntryColumns,
  hydrateCatalogEntries,
  importTmdbTvSeason,
  lockCatalogClaims
} from './catalog';
import { db } from './db';
import { registerFetchHandler, type FetchHandlerResult } from './fetch-queue';
import { catalog } from './movie-schema';
import {
  TMDB_INTERACTIVE_TIMEOUT_MS,
  tmdbSafe,
  tmdbSeasonSchemaFor,
  type TmdbFetchResult,
  type TmdbSeasonEpisodesDetail
} from './tmdb';
import { upstreamFailureToHandlerResult } from './upstream-fetch';
import type { RequestLane } from './upstream-limiter';

export const TMDB_TV_SEASON_KIND = 'tmdb.tv_season';

export const tmdbSeasonPayloadSchema = z.strictObject({
  seasonId: z.uuid().toLowerCase(),
  seriesId: z.uuid().toLowerCase(),
  tmdbSeriesId: z.int().positive(),
  seasonNumber: z.int().nonnegative()
});

export type SeasonImportOutcome =
  | { ok: true; season: SeasonEntry; episodes: EpisodeEntry[] }
  | {
      ok: false;
      status: 400 | 404 | 409 | 502 | 503;
      kind?:
        | 'unconfigured'
        | 'not_found'
        | 'rate_limited'
        | 'upstream'
        | 'invalid'
        | 'conflict'
        | 'stale'
        | 'blocked';
      retryAfterMs?: number;
      message: string;
    };

export type SeasonFetcher = (
  tmdbSeriesId: number,
  seasonNumber: number,
  season: SeasonEntry,
  lane: RequestLane,
  promote?: AbortSignal
) => Promise<TmdbFetchResult<TmdbSeasonEpisodesDetail>>;

export function tvSeasonSchemaFor(season: SeasonEntry, seasonNumber: number) {
  return tmdbSeasonSchemaFor(season, seasonNumber);
}

const defaultFetchSeason: SeasonFetcher = (tmdbSeriesId, seasonNumber, season, lane, promote) =>
  tmdbSafe(`tv/${tmdbSeriesId}/season/${seasonNumber}`, tvSeasonSchemaFor(season, seasonNumber), {
    lane,
    endpoint: 'tv-season',
    promote
  });

async function readSeasonState(seasonId: string, database = db) {
  const [seasonRow] = await database
    .select({ ...catalogEntryColumns, revision: catalog.revision })
    .from(catalog)
    .where(and(eq(catalog.id, seasonId), unblockedCatalogCondition));
  if (!seasonRow) return null;
  const { revision, ...entry } = seasonRow;
  const season = entry as CatalogEntry;
  if (season.format !== 'season') return null;
  const episodeRows = await database
    .select(catalogBaseColumns)
    .from(catalog)
    .where(
      and(eq(catalog.parentId, seasonId), eq(catalog.format, 'episode'), unblockedCatalogCondition)
    );
  const episodes = sortParts(
    (await hydrateCatalogEntries(database, episodeRows)) as EpisodeEntry[]
  );
  return { season, episodes, revision };
}

const inFlightSeasons = new Map<
  string,
  { promise: Promise<SeasonImportOutcome>; promote?: AbortController }
>();

function joinBackgroundSeason(promise: Promise<SeasonImportOutcome>) {
  const timeout = AbortSignal.timeout(TMDB_INTERACTIVE_TIMEOUT_MS);
  const { promise: limit, resolve } = Promise.withResolvers<SeasonImportOutcome>();
  const onTimeout = () =>
    resolve({
      ok: false,
      status: 502,
      kind: 'upstream',
      message: 'TMDB did not respond in time. Try again later.'
    });
  timeout.addEventListener('abort', onTimeout, { once: true });
  return Promise.race([promise, limit]).finally(() =>
    timeout.removeEventListener('abort', onTimeout)
  );
}

export function loadAndImportTmdbSeason(
  seasonId: string,
  externalSeriesId: number,
  seasonNumber: number,
  database = db,
  fetchSeason: SeasonFetcher = defaultFetchSeason,
  lane: RequestLane = 'interactive'
): Promise<SeasonImportOutcome> {
  const normalizedId = seasonId.toLowerCase();
  const existing = inFlightSeasons.get(normalizedId);
  if (existing) {
    if (lane === 'interactive' && existing.promote) {
      existing.promote.abort();
      return joinBackgroundSeason(existing.promise);
    }
    return existing.promise;
  }

  const promote = lane === 'background' ? new AbortController() : undefined;
  const promise = (async (): Promise<SeasonImportOutcome> => {
    try {
      const [start] = await database.execute<{ startedAt: string; snapshot: string }>(
        sql`select clock_timestamp()::text as "startedAt", pg_current_snapshot()::text as snapshot`
      );
      const state = await readSeasonState(normalizedId, database);
      if (!state) {
        const ancestors = await readCatalogAncestors(database, [normalizedId]);
        if (ancestors.has(normalizedId) && !isAccessibleInAncestors(normalizedId, ancestors))
          return { ok: false, status: 409, kind: 'blocked', message: 'Season is blocked.' };
        return { ok: false, status: 404, kind: 'not_found', message: 'Season not found.' };
      }
      if (seasonEpisodesLoaded(state.season, state.episodes)) {
        return { ok: true, season: state.season, episodes: state.episodes };
      }

      const fetched = await fetchSeason(
        externalSeriesId,
        seasonNumber,
        state.season,
        lane,
        promote?.signal
      );
      if (!fetched.ok) {
        return {
          ok: false,
          status: fetched.kind === 'unconfigured' ? 503 : 502,
          kind: fetched.kind,
          retryAfterMs: fetched.retryAfterMs,
          message: fetched.message
        };
      }

      const saved = await database.transaction(async (tx) => {
        const ids = [
          normalizedId,
          ...(await Promise.all(
            fetched.data.episodes.map((episode) => partId(normalizedId, 'episode', episode.number))
          ))
        ];
        const references = fetched.data.episodes.flatMap((episode) => episode.references);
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
          return {
            message: 'Entry was blocked while episodes were loading.',
            status: 409,
            kind: 'blocked'
          } as const;
        return importTmdbTvSeason(tx, normalizedId, fetched.data.episodes, state.revision);
      });
      if ('status' in saved) {
        return {
          ok: false,
          status: saved.status,
          kind: 'kind' in saved ? saved.kind : saved.status === 409 ? 'conflict' : 'not_found',
          message: saved.message
        };
      }
      return { ok: true, season: saved.season, episodes: saved.episodes };
    } finally {
      inFlightSeasons.delete(normalizedId);
    }
  })();

  inFlightSeasons.set(normalizedId, { promise, promote });
  return promise;
}

export function seasonOutcomeToFetchResult(outcome: SeasonImportOutcome): FetchHandlerResult {
  if (outcome.ok) {
    return { kind: 'ok', detail: `${outcome.episodes.length} episodes` };
  }
  if (outcome.kind === 'blocked') return { kind: 'ok' };
  return upstreamFailureToHandlerResult({ ...outcome, kind: outcome.kind });
}

registerFetchHandler(TMDB_TV_SEASON_KIND, {
  provider: 'tmdb',
  endpoint: 'tv-season',
  payloadSchema: tmdbSeasonPayloadSchema,
  async run(payload, { database }) {
    const outcome = await loadAndImportTmdbSeason(
      payload.seasonId,
      payload.tmdbSeriesId,
      payload.seasonNumber,
      database,
      defaultFetchSeason,
      'background'
    );
    return seasonOutcomeToFetchResult(outcome);
  }
});
