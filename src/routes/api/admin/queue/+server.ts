import type { RequestHandler } from '@sveltejs/kit';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator, type AdminTransaction } from '#lib/server/admin.ts';
import { jsonError, uuidSchema } from '#lib/server/api.ts';
import {
  kickFetchQueue,
  PRIORITY_INTERACTIVE,
  setProviderPaused
} from '#lib/server/fetch-queue.ts';
import { fetchJobs, fetchProviders } from '#lib/server/movie-schema.ts';
import { upstreamLimiter } from '#lib/server/upstream-limiter.ts';

const statusFilterSchema = z.enum(['queued', 'running', 'failed']);
const providerNameSchema = z.string().trim().min(1).max(64);

const adminQueueActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('pause_provider'), provider: providerNameSchema }),
  z.strictObject({ action: z.literal('resume_provider'), provider: providerNameSchema }),
  z.strictObject({ action: z.literal('retry_job'), id: uuidSchema }),
  z.strictObject({ action: z.literal('bump_priority'), id: uuidSchema }),
  z.strictObject({ action: z.literal('cancel_job'), id: uuidSchema }),
  z.strictObject({ action: z.literal('retry_failed'), provider: providerNameSchema.optional() }),
  z.strictObject({ action: z.literal('clear_failed'), provider: providerNameSchema.optional() })
]);

async function buildQueueSnapshot(
  tx: AdminTransaction,
  filters: {
    status?: 'queued' | 'running' | 'failed';
    provider?: string;
    clearedCooldownProvider?: string;
  }
) {
  const [providerRows, countRows, jobRows] = await Promise.all([
    tx.select().from(fetchProviders),
    tx
      .select({
        provider: fetchJobs.provider,
        status: fetchJobs.status,
        count: sql<number>`count(*)::int`
      })
      .from(fetchJobs)
      .groupBy(fetchJobs.provider, fetchJobs.status),
    tx
      .select({
        id: fetchJobs.id,
        dedupeKey: fetchJobs.dedupeKey,
        provider: fetchJobs.provider,
        endpoint: fetchJobs.endpoint,
        kind: fetchJobs.kind,
        label: fetchJobs.label,
        priority: fetchJobs.priority,
        status: fetchJobs.status,
        attempts: fetchJobs.attempts,
        maxAttempts: fetchJobs.maxAttempts,
        nextAttemptAt: fetchJobs.nextAttemptAt,
        leasedUntil: fetchJobs.leasedUntil,
        lastError: fetchJobs.lastError,
        createdAt: fetchJobs.createdAt,
        updatedAt: fetchJobs.updatedAt
      })
      .from(fetchJobs)
      .where(
        and(
          filters.status ? eq(fetchJobs.status, filters.status) : undefined,
          filters.provider ? eq(fetchJobs.provider, filters.provider) : undefined
        )
      )
      .orderBy(
        sql`CASE ${fetchJobs.status} WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END`,
        desc(fetchJobs.priority),
        asc(fetchJobs.nextAttemptAt),
        asc(fetchJobs.createdAt)
      )
      .limit(200)
  ]);

  const counts = { queued: 0, running: 0, failed: 0 };
  const byProvider = new Map<string, { queued: number; running: number; failed: number }>();
  for (const row of countRows) {
    const entry = byProvider.get(row.provider) ?? { queued: 0, running: 0, failed: 0 };
    if (row.status === 'queued' || row.status === 'running' || row.status === 'failed') {
      entry[row.status] += row.count;
      counts[row.status] += row.count;
    }
    byProvider.set(row.provider, entry);
  }

  const providerRowMap = new Map(providerRows.map((row) => [row.provider, row]));
  const allProviders = [
    ...new Set([
      ...upstreamLimiter.knownProviders(),
      ...providerRowMap.keys(),
      ...byProvider.keys()
    ])
  ].sort();

  const providers = allProviders.map((name) => {
    const dbRow = providerRowMap.get(name);
    const rawLimiter = upstreamLimiter.snapshot(name);
    const limiter =
      filters.clearedCooldownProvider === name
        ? { ...rawLimiter, cooldownUntil: null }
        : rawLimiter;
    const dbCooldown =
      dbRow?.cooldownUntil && dbRow.cooldownUntil.getTime() > Date.now()
        ? dbRow.cooldownUntil.toISOString()
        : null;
    const cooldownUntil =
      dbCooldown && limiter.cooldownUntil
        ? dbCooldown > limiter.cooldownUntil
          ? dbCooldown
          : limiter.cooldownUntil
        : (dbCooldown ?? limiter.cooldownUntil);
    return {
      provider: name,
      paused: dbRow?.paused ?? false,
      cooldownUntil,
      lastError: dbRow?.lastError ?? null,
      counts: byProvider.get(name) ?? { queued: 0, running: 0, failed: 0 },
      limiter
    };
  });

  return {
    counts,
    providers,
    jobs: jobRows.map((job) => ({
      ...job,
      nextAttemptAt: job.nextAttemptAt.toISOString(),
      leasedUntil: job.leasedUntil?.toISOString() ?? null,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString()
    }))
  };
}

async function missingOrConflict(tx: AdminTransaction, id: string, conflictMessage: string) {
  const [job] = await tx.select({ id: fetchJobs.id }).from(fetchJobs).where(eq(fetchJobs.id, id));
  return job ? jsonError(conflictMessage, 409) : jsonError('Job not found.', 404);
}

export const GET: RequestHandler = ({ locals, url }) => {
  const statusRaw = url.searchParams.get('status');
  const providerRaw = url.searchParams.get('provider');
  const statusParsed = statusRaw ? statusFilterSchema.safeParse(statusRaw) : null;
  const providerParsed = providerRaw ? providerNameSchema.safeParse(providerRaw) : null;
  return withAdministrator(locals.user!.id, async (tx) => {
    if (statusParsed && !statusParsed.success) return jsonError('Invalid status filter.', 400);
    if (providerParsed && !providerParsed.success)
      return jsonError('Invalid provider filter.', 400);
    return Response.json(
      await buildQueueSnapshot(tx, {
        status: statusParsed?.data,
        provider: providerParsed?.data
      })
    );
  });
};

export const POST: RequestHandler = async ({ locals, request }) => {
  const parsed = adminQueueActionSchema.safeParse(await request.json().catch(() => null));
  const now = new Date();
  let kickProvider: string | undefined;
  let shouldKickAll = false;
  let resumedProvider: string | undefined;

  const response = await withAdministrator(locals.user!.id, async (tx) => {
    if (!parsed.success) {
      return jsonError(parsed.error.issues[0]?.message ?? 'Invalid queue action.', 400);
    }
    const input = parsed.data;
    switch (input.action) {
      case 'pause_provider':
        await setProviderPaused(input.provider, true, tx);
        break;
      case 'resume_provider':
        await setProviderPaused(input.provider, false, tx);
        kickProvider = input.provider;
        resumedProvider = input.provider;
        break;
      case 'retry_job': {
        const [updated] = await tx
          .update(fetchJobs)
          .set({
            status: 'queued',
            attempts: 0,
            leaseToken: null,
            leasedUntil: null,
            nextAttemptAt: now,
            lastError: null,
            generation: sql`${fetchJobs.generation} + 1`,
            updatedAt: now
          })
          .where(and(eq(fetchJobs.id, input.id), ne(fetchJobs.status, 'running')))
          .returning({ provider: fetchJobs.provider });
        if (!updated) return missingOrConflict(tx, input.id, 'Running jobs cannot be retried.');
        kickProvider = updated.provider;
        break;
      }
      case 'bump_priority': {
        const [updated] = await tx
          .update(fetchJobs)
          .set({
            priority: PRIORITY_INTERACTIVE,
            nextAttemptAt: now,
            updatedAt: now
          })
          .where(and(eq(fetchJobs.id, input.id), eq(fetchJobs.status, 'queued')))
          .returning({ provider: fetchJobs.provider });
        if (!updated)
          return missingOrConflict(tx, input.id, 'Only queued jobs can be prioritized.');
        kickProvider = updated.provider;
        break;
      }
      case 'cancel_job': {
        const [deleted] = await tx
          .delete(fetchJobs)
          .where(and(eq(fetchJobs.id, input.id), ne(fetchJobs.status, 'running')))
          .returning({ id: fetchJobs.id });
        if (!deleted) return missingOrConflict(tx, input.id, 'Running jobs cannot be cancelled.');
        break;
      }
      case 'retry_failed': {
        await tx
          .update(fetchJobs)
          .set({
            status: 'queued',
            attempts: 0,
            leaseToken: null,
            leasedUntil: null,
            nextAttemptAt: now,
            lastError: null,
            generation: sql`${fetchJobs.generation} + 1`,
            updatedAt: now
          })
          .where(
            and(
              eq(fetchJobs.status, 'failed'),
              input.provider ? eq(fetchJobs.provider, input.provider) : undefined
            )
          );
        if (input.provider) kickProvider = input.provider;
        else shouldKickAll = true;
        break;
      }
      case 'clear_failed': {
        await tx
          .delete(fetchJobs)
          .where(
            and(
              eq(fetchJobs.status, 'failed'),
              input.provider ? eq(fetchJobs.provider, input.provider) : undefined
            )
          );
        break;
      }
    }
    return Response.json(
      await buildQueueSnapshot(tx, { clearedCooldownProvider: resumedProvider })
    );
  });

  if (response.ok) {
    if (resumedProvider) upstreamLimiter.clearCooldown(resumedProvider);
    if (kickProvider) kickFetchQueue(kickProvider);
    else if (shouldKickAll) kickFetchQueue();
  }
  return response;
};
