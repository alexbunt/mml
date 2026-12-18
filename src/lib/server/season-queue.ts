import { and, asc, eq, lt, lte, sql } from 'drizzle-orm';
import type { CatalogEntry } from '../catalog';
import { seasonEpisodesLoaded, sortParts, type EpisodeEntry, type SeasonEntry } from '../tv';
import { catalogEntryColumns, importTmdbTvSeason } from './catalog';
import { db } from './db';
import { catalog, seasonFetchQueue } from './movie-schema';
import {
  tmdbSafe,
  tvSeasonDetail,
  type TmdbFetchResult,
  type TmdbSeasonEpisodesDetail
} from './tmdb';

const MAX_ATTEMPTS = 5;
const LEASE_MS = 60_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;
const PACE_DELAY_MS = 250;

export type SeasonImportOutcome =
  | { ok: true; season: SeasonEntry; episodes: EpisodeEntry[] }
  | {
      ok: false;
      status: 400 | 404 | 409 | 502 | 503;
      kind?: 'unconfigured' | 'not_found' | 'rate_limited' | 'upstream' | 'invalid' | 'conflict';
      retryAfterMs?: number;
      message: string;
    };

export type QueueStepOutcome =
  | { kind: 'empty'; nextWakeAt?: Date }
  | { kind: 'imported'; seasonId: string; episodes: number }
  | { kind: 'skipped'; seasonId: string }
  | { kind: 'dropped'; seasonId: string; reason: string }
  | { kind: 'paused'; seasonId: string; reason: string }
  | { kind: 'retry'; seasonId: string; nextAttemptAt: Date; reason: string };

type SeasonFetcher = (
  tmdbSeriesId: number,
  seasonNumber: number,
  season: SeasonEntry
) => Promise<TmdbFetchResult<TmdbSeasonEpisodesDetail>>;

export function tvSeasonSchemaFor(season: SeasonEntry, seasonNumber: number) {
  return tvSeasonDetail.refine(
    (result) =>
      result.seasonNumber === seasonNumber &&
      season.references.some(
        (ref) =>
          ref.provider === 'tmdb' &&
          ref.mediaType === 'tv-season' &&
          ref.externalId === String(result.seasonId)
      )
  );
}

const defaultFetchSeason: SeasonFetcher = (tmdbSeriesId, seasonNumber, season) =>
  tmdbSafe(`tv/${tmdbSeriesId}/season/${seasonNumber}`, tvSeasonSchemaFor(season, seasonNumber));

async function readSeasonState(seasonId: string, database = db) {
  const [seasonRow] = await database
    .select(catalogEntryColumns)
    .from(catalog)
    .where(eq(catalog.id, seasonId));
  const season = seasonRow as CatalogEntry | undefined;
  if (!season || season.format !== 'season') return null;
  const episodes = sortParts(
    (await database
      .select(catalogEntryColumns)
      .from(catalog)
      .where(and(eq(catalog.parentId, seasonId), eq(catalog.format, 'episode')))) as EpisodeEntry[]
  );
  return { season, episodes };
}

const inFlightSeasons = new Map<string, Promise<SeasonImportOutcome>>();

export function loadAndImportTmdbSeason(
  seasonId: string,
  externalSeriesId: number,
  seasonNumber: number,
  database = db,
  fetchSeason: SeasonFetcher = defaultFetchSeason
): Promise<SeasonImportOutcome> {
  const normalizedId = seasonId.toLowerCase();
  const existing = inFlightSeasons.get(normalizedId);
  if (existing) return existing;

  const promise = (async (): Promise<SeasonImportOutcome> => {
    try {
      const state = await readSeasonState(normalizedId, database);
      if (!state) return { ok: false, status: 404, kind: 'not_found', message: 'Season not found.' };
      if (seasonEpisodesLoaded(state.season, state.episodes)) {
        await database
          .delete(seasonFetchQueue)
          .where(eq(seasonFetchQueue.seasonId, normalizedId));
        return { ok: true, season: state.season, episodes: state.episodes };
      }

      const fetched = await fetchSeason(externalSeriesId, seasonNumber, state.season);
      if (!fetched.ok) {
        return {
          ok: false,
          status: fetched.kind === 'unconfigured' ? 503 : 502,
          kind: fetched.kind,
          retryAfterMs: fetched.retryAfterMs,
          message: fetched.message
        };
      }

      const saved = await database.transaction((tx) =>
        importTmdbTvSeason(tx, normalizedId, fetched.data.episodes)
      );
      if ('status' in saved && saved.status !== undefined) {
        return {
          ok: false,
          status: saved.status,
          kind: saved.status === 409 ? 'conflict' : 'not_found',
          message: saved.message ?? 'Could not import season.'
        };
      }
      return { ok: true, season: saved.season!, episodes: saved.episodes! };
    } finally {
      inFlightSeasons.delete(normalizedId);
    }
  })();

  inFlightSeasons.set(normalizedId, promise);
  return promise;
}

export async function processNextQueuedSeason({
  database = db,
  fetchSeason = defaultFetchSeason,
  now = () => Date.now(),
  seriesId
}: {
  database?: typeof db;
  fetchSeason?: SeasonFetcher;
  now?: () => number;
  seriesId?: string;
} = {}): Promise<QueueStepOutcome> {
  const currentMs = now();
  const currentDate = new Date(currentMs);
  const leaseUntil = new Date(currentMs + LEASE_MS);
  const scope = seriesId ? eq(seasonFetchQueue.seriesId, seriesId.toLowerCase()) : undefined;

  const claimed = await database.transaction(async (tx) => {
    const [candidate] = await tx
      .select()
      .from(seasonFetchQueue)
      .where(
        and(
          lte(seasonFetchQueue.nextAttemptAt, currentDate),
          lt(seasonFetchQueue.attempts, MAX_ATTEMPTS),
          scope
        )
      )
      .orderBy(
        asc(seasonFetchQueue.nextAttemptAt),
        asc(seasonFetchQueue.createdAt),
        asc(seasonFetchQueue.seasonNumber)
      )
      .limit(1);

    if (!candidate) return null;

    // Short lease prevents duplicate fetches without holding a DB lock across TMDB HTTP calls.
    const [leased] = await tx
      .update(seasonFetchQueue)
      .set({ nextAttemptAt: leaseUntil })
      .where(
        and(
          eq(seasonFetchQueue.seasonId, candidate.seasonId),
          lte(seasonFetchQueue.nextAttemptAt, currentDate)
        )
      )
      .returning();
    return leased ?? null;
  });

  if (!claimed) {
    const [nextDue] = await database
      .select({ nextAttemptAt: seasonFetchQueue.nextAttemptAt })
      .from(seasonFetchQueue)
      .where(and(lt(seasonFetchQueue.attempts, MAX_ATTEMPTS), scope))
      .orderBy(asc(seasonFetchQueue.nextAttemptAt))
      .limit(1);
    return { kind: 'empty', nextWakeAt: nextDue?.nextAttemptAt };
  }

  const outcome = await loadAndImportTmdbSeason(
    claimed.seasonId,
    claimed.tmdbSeriesId,
    claimed.seasonNumber,
    database,
    fetchSeason
  );
  if (outcome.ok) {
    return { kind: 'imported', seasonId: claimed.seasonId, episodes: outcome.episodes.length };
  }

  if (outcome.kind === 'unconfigured') {
    await database
      .update(seasonFetchQueue)
      .set({ nextAttemptAt: currentDate, lastError: outcome.message })
      .where(eq(seasonFetchQueue.seasonId, claimed.seasonId));
    return { kind: 'paused', seasonId: claimed.seasonId, reason: outcome.message };
  }

  if (outcome.kind === 'not_found' || outcome.kind === 'conflict') {
    await database.delete(seasonFetchQueue).where(eq(seasonFetchQueue.seasonId, claimed.seasonId));
    return { kind: 'dropped', seasonId: claimed.seasonId, reason: outcome.message };
  }

  const nextAttempts = claimed.attempts + 1;
  if (nextAttempts >= MAX_ATTEMPTS) {
    await database.delete(seasonFetchQueue).where(eq(seasonFetchQueue.seasonId, claimed.seasonId));
    return { kind: 'dropped', seasonId: claimed.seasonId, reason: outcome.message };
  }

  const backoffMs = Math.min(BASE_BACKOFF_MS * 2 ** claimed.attempts, MAX_BACKOFF_MS);
  const delayMs = Math.max(outcome.retryAfterMs ?? 0, backoffMs);
  const nextAttemptAt = new Date(now() + delayMs);
  await database
    .update(seasonFetchQueue)
    .set({ attempts: nextAttempts, nextAttemptAt, lastError: outcome.message })
    .where(eq(seasonFetchQueue.seasonId, claimed.seasonId));
  return { kind: 'retry', seasonId: claimed.seasonId, nextAttemptAt, reason: outcome.message };
}

let running = false;
let again = false;
let bootstrapped = false;
let wakeTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleWake(delayMs: number) {
  clearTimeout(wakeTimer);
  wakeTimer = setTimeout(() => {
    wakeTimer = undefined;
    kickSeasonQueue();
  }, Math.max(100, delayMs));
  wakeTimer.unref?.();
}

async function drainSeasonQueue() {
  if (running) {
    again = true;
    return;
  }
  running = true;
  clearTimeout(wakeTimer);
  wakeTimer = undefined;
  try {
    do {
      again = false;
      while (true) {
        const step = await processNextQueuedSeason();
        if (step.kind === 'paused') return;
        if (step.kind === 'empty') {
          if (step.nextWakeAt) {
            scheduleWake(step.nextWakeAt.getTime() - Date.now());
          }
          break;
        }
        if (step.kind === 'imported') {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, PACE_DELAY_MS);
            t.unref?.();
          });
        }
      }
    } while (again);
  } catch {
    // Retry gently on transient DB errors without crashing the server process.
    scheduleWake(BASE_BACKOFF_MS);
  } finally {
    running = false;
  }
}

export function kickSeasonQueue() {
  void drainSeasonQueue();
}

export function ensureSeasonQueueStarted() {
  if (bootstrapped) return;
  bootstrapped = true;
  void db
    .select({ count: sql<number>`count(*)::int` })
    .from(seasonFetchQueue)
    .then(([row]) => {
      if ((row?.count ?? 0) > 0) kickSeasonQueue();
    })
    .catch(() => {});
}
