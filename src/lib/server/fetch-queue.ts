import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  notInArray,
  or,
  sql
} from 'drizzle-orm';
import type { z } from 'zod';
import { db, lockCatalogRemoval, type DbExecutor, type DbTransaction } from './db';
import { fetchJobs, fetchProviders } from './movie-schema';
import { upstreamLimiter } from './upstream-limiter';

export const PRIORITY_INTERACTIVE = 100;
export const PRIORITY_IMPORT = 50;
export const PRIORITY_REFRESH = 10;

const LEASE_MS = 60_000;
const LEASE_RENEW_INTERVAL_MS = 20_000;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 3_600_000;
const STARTUP_RETRY_MS = 10_000;

export type FetchJobStatus = 'queued' | 'running' | 'failed';
export type FetchJobRow = typeof fetchJobs.$inferSelect;
export type FetchProviderRow = typeof fetchProviders.$inferSelect;

export type FetchHandlerResult =
  | { kind: 'ok'; detail?: string }
  | { kind: 'rate_limited'; retryAfterMs?: number; message: string }
  | { kind: 'retryable'; message: string }
  | { kind: 'unconfigured'; message: string }
  | { kind: 'permanent'; message: string };

export type FetchHandler<TPayload = Record<string, unknown>> = {
  provider: string;
  endpoint: string;
  payloadSchema: z.ZodType<TPayload>;
  run: (
    payload: TPayload,
    ctx: { database: typeof db; job: FetchJobRow }
  ) => Promise<FetchHandlerResult>;
};

export type EnqueueFetchJobInput = {
  dedupeKey: string;
  provider: string;
  endpoint: string;
  kind: string;
  subjectId?: string | null;
  parentId?: string | null;
  label?: string;
  payload: Record<string, unknown>;
  priority?: number;
  maxAttempts?: number;
  nextAttemptAt?: Date;
  supersedeRunning?: boolean;
};

export type QueueStepOutcome =
  | { kind: 'empty'; nextWakeAt?: Date }
  | { kind: 'completed'; jobId: string; dedupeKey: string; requeued: boolean; detail?: string }
  | { kind: 'failed'; jobId: string; dedupeKey: string; reason: string }
  | { kind: 'paused'; jobId: string; dedupeKey: string; reason: string }
  | { kind: 'retry'; jobId: string; dedupeKey: string; nextAttemptAt: Date; reason: string };

const handlers = new Map<string, FetchHandler<unknown>>();

export function registerFetchHandler<TPayload>(kind: string, handler: FetchHandler<TPayload>) {
  handlers.set(kind, handler as FetchHandler<unknown>);
}

export function getFetchHandler(kind: string): FetchHandler<unknown> | undefined {
  return handlers.get(kind);
}

export function renewJobLease({
  database,
  job
}: {
  database: Pick<typeof db, 'update'>;
  job: Pick<FetchJobRow, 'id' | 'leaseToken'>;
}) {
  // Long-running jobs may span many rate-limited requests. Renew only while this worker owns the lease.
  const timer = setInterval(() => {
    void database
      .update(fetchJobs)
      .set({ leasedUntil: new Date(Date.now() + LEASE_MS) })
      .where(and(eq(fetchJobs.id, job.id), eq(fetchJobs.leaseToken, job.leaseToken!)))
      .catch(() => {});
  }, LEASE_RENEW_INTERVAL_MS);
  timer.unref?.();
  return timer;
}

export async function lockJobLease(
  tx: DbTransaction,
  job: Pick<FetchJobRow, 'id' | 'leaseToken'>
): Promise<boolean> {
  // Take the catalog gate before the lease, matching Removal's lock order.
  await lockCatalogRemoval(tx);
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
    .set({ leasedUntil: new Date(Date.now() + LEASE_MS) })
    .where(eq(fetchJobs.id, job.id));
  return true;
}

type NormalizedFetchJobInput = {
  dedupeKey: string;
  provider: string;
  endpoint: string;
  kind: string;
  subjectId: string | null;
  parentId: string | null;
  label: string;
  payload: Record<string, unknown>;
  priority: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  supersedeRunning: boolean;
};

export async function enqueueFetchJobs(
  database: DbExecutor,
  inputs: readonly EnqueueFetchJobInput[]
): Promise<Array<{ id: string; status: string }>> {
  if (!inputs.length) return [];
  const now = new Date();
  const deduped = new Map<string, NormalizedFetchJobInput>();
  for (const input of inputs) {
    const next: NormalizedFetchJobInput = {
      dedupeKey: input.dedupeKey,
      provider: input.provider,
      endpoint: input.endpoint,
      kind: input.kind,
      subjectId: input.subjectId ?? null,
      parentId: input.parentId ?? null,
      label: input.label ?? '',
      payload: input.payload,
      priority: input.priority ?? PRIORITY_IMPORT,
      maxAttempts: input.maxAttempts ?? 5,
      nextAttemptAt: input.nextAttemptAt ?? now,
      supersedeRunning: input.supersedeRunning ?? true
    };
    const prev = deduped.get(next.dedupeKey);
    if (prev) {
      deduped.set(next.dedupeKey, {
        ...next,
        priority: Math.max(prev.priority, next.priority),
        nextAttemptAt:
          prev.nextAttemptAt <= next.nextAttemptAt ? prev.nextAttemptAt : next.nextAttemptAt,
        supersedeRunning: prev.supersedeRunning || next.supersedeRunning
      });
    } else {
      deduped.set(next.dedupeKey, next);
    }
  }

  const groups: Array<{ supersedeRunning: boolean; rows: NormalizedFetchJobInput[] }> = [];
  for (const supersedeRunning of [true, false]) {
    const rows = [...deduped.values()].filter((row) => row.supersedeRunning === supersedeRunning);
    if (rows.length) groups.push({ supersedeRunning, rows });
  }

  const byKey = new Map<string, { id: string; status: string }>();
  for (const { supersedeRunning, rows } of groups) {
    const saved = await database
      .insert(fetchJobs)
      .values(
        rows.map((row) => ({
          dedupeKey: row.dedupeKey,
          provider: row.provider,
          endpoint: row.endpoint,
          kind: row.kind,
          subjectId: row.subjectId,
          parentId: row.parentId,
          label: row.label,
          payload: row.payload,
          priority: row.priority,
          status: 'queued',
          generation: 1,
          attempts: 0,
          maxAttempts: row.maxAttempts,
          nextAttemptAt: row.nextAttemptAt,
          createdAt: now,
          updatedAt: now
        }))
      )
      .onConflictDoUpdate({
        target: fetchJobs.dedupeKey,
        set: {
          provider: sql`excluded.provider`,
          endpoint: sql`excluded.endpoint`,
          kind: sql`excluded.kind`,
          subjectId: sql`excluded.subject_id`,
          parentId: sql`excluded.parent_id`,
          label: sql`excluded.label`,
          payload: sql`excluded.payload`,
          priority: sql`GREATEST(${fetchJobs.priority}, excluded.priority)`,
          status: sql`CASE WHEN ${fetchJobs.status} = 'running' THEN 'running' ELSE 'queued' END`,
          generation: supersedeRunning
            ? sql`CASE WHEN ${fetchJobs.status} = 'running' OR ${fetchJobs.status} = 'failed' THEN ${fetchJobs.generation} + 1 ELSE ${fetchJobs.generation} END`
            : sql`CASE WHEN ${fetchJobs.status} = 'failed' THEN ${fetchJobs.generation} + 1 ELSE ${fetchJobs.generation} END`,
          attempts: sql`CASE WHEN ${fetchJobs.status} = 'failed' THEN 0 ELSE ${fetchJobs.attempts} END`,
          lastError: sql`CASE WHEN ${fetchJobs.status} = 'failed' THEN NULL ELSE ${fetchJobs.lastError} END`,
          nextAttemptAt: sql`CASE WHEN ${fetchJobs.status} = 'failed' THEN excluded.next_attempt_at ELSE LEAST(${fetchJobs.nextAttemptAt}, excluded.next_attempt_at) END`,
          updatedAt: sql`excluded.updated_at`
        }
      })
      .returning({
        id: fetchJobs.id,
        dedupeKey: fetchJobs.dedupeKey,
        status: fetchJobs.status
      });
    for (const row of saved) {
      byKey.set(row.dedupeKey, { id: row.id, status: row.status });
    }
  }
  return inputs.map((input) => byKey.get(input.dedupeKey)!);
}

export async function enqueueFetchJob(database: DbExecutor, input: EnqueueFetchJobInput) {
  const [job] = await enqueueFetchJobs(database, [input]);
  return job;
}

export async function recordProviderCooldown(
  provider: string,
  cooldownUntil: Date,
  lastError: string | null,
  database: DbExecutor = db
) {
  const now = new Date();
  const cooldownIso = cooldownUntil.toISOString();
  upstreamLimiter.setCooldown(provider, cooldownUntil.getTime());
  await database
    .insert(fetchProviders)
    .values({
      provider,
      paused: false,
      cooldownUntil,
      lastError,
      updatedAt: now
    })
    .onConflictDoUpdate({
      target: fetchProviders.provider,
      set: {
        cooldownUntil: sql`GREATEST(COALESCE(${fetchProviders.cooldownUntil}, ${cooldownIso}::timestamptz), ${cooldownIso}::timestamptz)`,
        lastError,
        updatedAt: now
      }
    });
}

export async function setProviderPaused(
  provider: string,
  paused: boolean,
  database: DbExecutor = db
) {
  const now = new Date();
  await database
    .insert(fetchProviders)
    .values({
      provider,
      paused,
      cooldownUntil: null,
      lastError: null,
      updatedAt: now
    })
    .onConflictDoUpdate({
      target: fetchProviders.provider,
      set: {
        paused,
        ...(paused ? {} : { cooldownUntil: null, lastError: null }),
        updatedAt: now
      }
    });
}

export async function processNextFetchJob({
  database = db,
  provider,
  parentId,
  now = () => Date.now(),
  runJob
}: {
  database?: typeof db;
  provider?: string;
  parentId?: string;
  now?: () => number;
  runJob?: (job: FetchJobRow) => Promise<FetchHandlerResult>;
} = {}): Promise<QueueStepOutcome> {
  const currentMs = now();
  const currentDate = new Date(currentMs);
  const leaseUntil = new Date(currentMs + LEASE_MS);
  const leaseToken = crypto.randomUUID();
  const normalizedParent = parentId?.toLowerCase();

  const limiterBlockedProviders: string[] = [];
  let earliestLimiterWakeMs: number | undefined;
  const candidateProviders = provider ? [provider] : upstreamLimiter.knownProviders();
  for (const name of candidateProviders) {
    const untilMs = upstreamLimiter.getCooldownUntil(name);
    if (untilMs > currentMs) {
      limiterBlockedProviders.push(name);
      earliestLimiterWakeMs =
        earliestLimiterWakeMs === undefined ? untilMs : Math.min(earliestLimiterWakeMs, untilMs);
    }
  }

  const scopeParts = [
    provider ? eq(fetchJobs.provider, provider) : undefined,
    normalizedParent ? eq(fetchJobs.parentId, normalizedParent) : undefined
  ];

  const eligibleCondition = or(
    and(eq(fetchJobs.status, 'queued'), lte(fetchJobs.nextAttemptAt, currentDate)),
    and(eq(fetchJobs.status, 'running'), lte(fetchJobs.leasedUntil, currentDate))
  );

  const providerNotBlocked = notExists(
    database
      .select({ provider: fetchProviders.provider })
      .from(fetchProviders)
      .where(
        and(
          eq(fetchProviders.provider, fetchJobs.provider),
          or(eq(fetchProviders.paused, true), gt(fetchProviders.cooldownUntil, currentDate))
        )
      )
  );

  const claimed = await database.transaction(async (tx) => {
    const [candidate] = await tx
      .select()
      .from(fetchJobs)
      .where(
        and(
          eligibleCondition,
          ...scopeParts,
          providerNotBlocked,
          limiterBlockedProviders.length
            ? notInArray(fetchJobs.provider, limiterBlockedProviders)
            : undefined
        )
      )
      .orderBy(desc(fetchJobs.priority), asc(fetchJobs.nextAttemptAt), asc(fetchJobs.createdAt))
      .limit(1)
      .for('update', { skipLocked: true });

    if (!candidate) return null;

    const [leased] = await tx
      .update(fetchJobs)
      .set({
        status: 'running',
        leaseToken,
        leasedUntil: leaseUntil,
        updatedAt: currentDate
      })
      .where(eq(fetchJobs.id, candidate.id))
      .returning();
    return leased ?? null;
  });

  if (!claimed) {
    const jobDue = sql`case when ${fetchJobs.status} = 'running'
      then ${fetchJobs.leasedUntil} else ${fetchJobs.nextAttemptAt} end`;
    const eligibleAt = sql`greatest(${jobDue}, ${fetchProviders.cooldownUntil})`.mapWith(
      fetchJobs.nextAttemptAt
    );
    const [next] = await database
      .select({ nextWakeAt: eligibleAt })
      .from(fetchJobs)
      .leftJoin(fetchProviders, eq(fetchProviders.provider, fetchJobs.provider))
      .where(
        and(
          ...scopeParts,
          inArray(fetchJobs.status, ['queued', 'running']),
          isNotNull(jobDue),
          or(isNull(fetchProviders.paused), eq(fetchProviders.paused, false))
        )
      )
      .orderBy(asc(eligibleAt))
      .limit(1);
    let nextWakeAt = next?.nextWakeAt;
    if (
      nextWakeAt &&
      earliestLimiterWakeMs !== undefined &&
      earliestLimiterWakeMs > nextWakeAt.getTime()
    ) {
      nextWakeAt = new Date(earliestLimiterWakeMs);
    }
    // A due row skipped while another transaction held its lock may still need a worker.
    return { kind: 'empty', nextWakeAt };
  }

  let outcome: FetchHandlerResult;
  try {
    if (runJob) {
      outcome = await runJob(claimed);
    } else {
      const handler = handlers.get(claimed.kind);
      if (!handler) {
        outcome = { kind: 'permanent', message: `Unknown job handler: ${claimed.kind}` };
      } else {
        const parsed = handler.payloadSchema.safeParse(claimed.payload);
        if (!parsed.success) {
          outcome = {
            kind: 'permanent',
            message: `Invalid payload for ${claimed.kind}: ${parsed.error.issues[0]?.message ?? 'invalid'}`
          };
        } else {
          outcome = await handler.run(parsed.data, { database, job: claimed });
        }
      }
    }
  } catch (err) {
    outcome = {
      kind: 'retryable',
      message: err instanceof Error ? err.message : 'Unexpected job execution error.'
    };
  }

  const finishedAt = new Date(now());
  const { id: jobId, dedupeKey, generation } = claimed;
  const leaseGuard = and(eq(fetchJobs.id, jobId), eq(fetchJobs.leaseToken, leaseToken));
  const generationGuard = and(leaseGuard, eq(fetchJobs.generation, generation));

  // Lease owners may release superseded attempts, but cannot settle the newer generation.
  const requeueSuperseded = async (): Promise<QueueStepOutcome> => {
    const [requeued] = await database
      .update(fetchJobs)
      .set({
        status: 'queued',
        leaseToken: null,
        leasedUntil: null,
        attempts: 0,
        lastError: null,
        nextAttemptAt: finishedAt,
        updatedAt: finishedAt
      })
      .where(and(leaseGuard, ne(fetchJobs.generation, generation)))
      .returning({ id: fetchJobs.id });
    return {
      kind: 'completed',
      jobId,
      dedupeKey,
      requeued: !!requeued,
      detail: outcome.kind === 'ok' ? outcome.detail : undefined
    };
  };

  if (outcome.kind === 'ok') {
    const deleted = await database
      .delete(fetchJobs)
      .where(generationGuard)
      .returning({ id: fetchJobs.id });

    if (deleted.length > 0) {
      return {
        kind: 'completed',
        jobId: claimed.id,
        dedupeKey: claimed.dedupeKey,
        requeued: false,
        detail: outcome.detail
      };
    }
    return requeueSuperseded();
  }

  if (outcome.kind === 'unconfigured') {
    const [updated] = await database
      .update(fetchJobs)
      .set({
        status: 'queued',
        leaseToken: null,
        leasedUntil: null,
        nextAttemptAt: finishedAt,
        lastError: outcome.message,
        updatedAt: finishedAt
      })
      .where(generationGuard)
      .returning({ id: fetchJobs.id });
    if (!updated) return requeueSuperseded();
    await database
      .insert(fetchProviders)
      .values({
        provider: claimed.provider,
        paused: false,
        cooldownUntil: null,
        lastError: outcome.message,
        updatedAt: finishedAt
      })
      .onConflictDoUpdate({
        target: fetchProviders.provider,
        set: { lastError: outcome.message, updatedAt: finishedAt }
      });
    return {
      kind: 'paused',
      jobId: claimed.id,
      dedupeKey: claimed.dedupeKey,
      reason: outcome.message
    };
  }

  if (outcome.kind === 'rate_limited') {
    const delayMs = Math.max(outcome.retryAfterMs ?? 0, BASE_BACKOFF_MS);
    const cooldownUntil = new Date(finishedAt.getTime() + delayMs);
    await recordProviderCooldown(claimed.provider, cooldownUntil, outcome.message, database);
    const [updated] = await database
      .update(fetchJobs)
      .set({
        status: 'queued',
        leaseToken: null,
        leasedUntil: null,
        nextAttemptAt: cooldownUntil,
        lastError: outcome.message,
        updatedAt: finishedAt
      })
      .where(generationGuard)
      .returning({ id: fetchJobs.id });
    if (!updated) return requeueSuperseded();
    return {
      kind: 'retry',
      jobId: claimed.id,
      dedupeKey: claimed.dedupeKey,
      nextAttemptAt: cooldownUntil,
      reason: outcome.message
    };
  }

  const nextAttempts = claimed.attempts + 1;
  if (outcome.kind === 'permanent' || nextAttempts >= claimed.maxAttempts) {
    const [updated] = await database
      .update(fetchJobs)
      .set({
        status: 'failed',
        attempts: nextAttempts,
        leaseToken: null,
        leasedUntil: null,
        lastError: outcome.message,
        updatedAt: finishedAt
      })
      .where(generationGuard)
      .returning({ id: fetchJobs.id });
    if (!updated) return requeueSuperseded();
    return {
      kind: 'failed',
      jobId: claimed.id,
      dedupeKey: claimed.dedupeKey,
      reason: outcome.message
    };
  }

  const backoffMs = Math.min(BASE_BACKOFF_MS * 2 ** claimed.attempts, MAX_BACKOFF_MS);
  const nextAttemptAt = new Date(finishedAt.getTime() + backoffMs);
  const [updated] = await database
    .update(fetchJobs)
    .set({
      status: 'queued',
      attempts: nextAttempts,
      leaseToken: null,
      leasedUntil: null,
      nextAttemptAt,
      lastError: outcome.message,
      updatedAt: finishedAt
    })
    .where(generationGuard)
    .returning({ id: fetchJobs.id });
  if (!updated) return requeueSuperseded();
  return {
    kind: 'retry',
    jobId: claimed.id,
    dedupeKey: claimed.dedupeKey,
    nextAttemptAt,
    reason: outcome.message
  };
}

type ProviderLoop = {
  activeWorkers: number;
  kick: number;
  paused: boolean;
  wakeTimer?: ReturnType<typeof setTimeout>;
  nextWakeMs?: number;
};

const loops = new Map<string, ProviderLoop>();

function loopFor(provider: string): ProviderLoop {
  let loop = loops.get(provider);
  if (!loop) {
    loop = { activeWorkers: 0, kick: 0, paused: false };
    loops.set(provider, loop);
  }
  return loop;
}

function scheduleProviderWake(provider: string, delayMs: number) {
  const loop = loopFor(provider);
  const delay = Math.min(2_147_483_647, Math.max(100, delayMs));
  const targetMs = Date.now() + delay;
  if (loop.wakeTimer && loop.nextWakeMs !== undefined && loop.nextWakeMs <= targetMs) return;
  if (loop.wakeTimer) clearTimeout(loop.wakeTimer);
  loop.nextWakeMs = targetMs;
  loop.wakeTimer = setTimeout(() => {
    loop.wakeTimer = undefined;
    loop.nextWakeMs = undefined;
    kickFetchQueue(provider);
  }, delay);
  loop.wakeTimer.unref?.();
}

async function runProviderWorker(provider: string) {
  const loop = loopFor(provider);
  loop.activeWorkers++;
  let kick = loop.kick;
  try {
    while (!loop.paused) {
      kick = loop.kick;
      const step = await processNextFetchJob({ provider });
      if (kick !== loop.kick) continue;
      if (step.kind === 'paused') {
        loop.paused = true;
        return;
      }
      if (step.kind === 'empty') {
        if (step.nextWakeAt) {
          scheduleProviderWake(provider, step.nextWakeAt.getTime() - Date.now());
        }
        return;
      }
    }
  } catch {
    scheduleProviderWake(provider, kick === loop.kick ? BASE_BACKOFF_MS : 0);
  } finally {
    loop.activeWorkers--;
  }
}

function drainProviderQueue(provider: string) {
  const loop = loopFor(provider);
  loop.kick++;
  loop.paused = false;
  if (loop.wakeTimer) {
    clearTimeout(loop.wakeTimer);
    loop.wakeTimer = undefined;
    loop.nextWakeMs = undefined;
  }
  const targetWorkers = Math.max(1, upstreamLimiter.getPolicy(provider).backgroundConcurrent);
  while (loop.activeWorkers < targetWorkers) {
    void runProviderWorker(provider);
  }
}

let bootstrapped = false;
let discoveryInFlight = false;
let discoveryRetryTimer: ReturnType<typeof setTimeout> | undefined;

function discoverAndDrainProviders(markBootstrapped: boolean) {
  if (discoveryInFlight) return;
  discoveryInFlight = true;
  if (discoveryRetryTimer) {
    clearTimeout(discoveryRetryTimer);
    discoveryRetryTimer = undefined;
  }
  void db
    .selectDistinct({ provider: fetchJobs.provider })
    .from(fetchJobs)
    .where(inArray(fetchJobs.status, ['queued', 'running']))
    .then((rows) => {
      if (markBootstrapped) bootstrapped = true;
      for (const row of rows) void drainProviderQueue(row.provider);
    })
    .catch(() => {
      discoveryRetryTimer = setTimeout(() => {
        discoveryRetryTimer = undefined;
        discoverAndDrainProviders(markBootstrapped);
      }, STARTUP_RETRY_MS);
      discoveryRetryTimer.unref?.();
    })
    .finally(() => {
      discoveryInFlight = false;
    });
}

export function kickFetchQueue(provider?: string) {
  if (provider) {
    void drainProviderQueue(provider);
    return;
  }
  discoverAndDrainProviders(false);
}

export function ensureFetchQueueStarted() {
  if (bootstrapped) return;
  discoverAndDrainProviders(true);
}
