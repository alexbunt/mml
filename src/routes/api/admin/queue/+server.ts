import type { RequestHandler } from '@sveltejs/kit';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withAdministrator, type AdminTransaction } from '#lib/server/admin.ts';
import {
  kickFetchQueue,
  PRIORITY_INTERACTIVE,
  setProviderPaused
} from '#lib/server/fetch-queue.ts';
import { fetchJobs, fetchProviders } from '#lib/server/movie-schema.ts';
import { upstreamLimiter } from '#lib/server/upstream-limiter.ts';

const statusFilterSchema = z.enum(['queued', 'running', 'failed']);
const providerNameSchema = z.string().trim().min(1).max(64);
const uuidSchema = z.uuid().toLowerCase();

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
  filters: { status?: 'queued' | 'running' | 'failed'; provider?: string }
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
    const limiter = upstreamLimiter.snapshot(name);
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

export const GET: RequestHandler = ({ locals, url }) => {
  const statusRaw = url.searchParams.get('status');
  const providerRaw = url.searchParams.get('provider');
  const statusParsed = statusRaw ? statusFilterSchema.safeParse(statusRaw) : null;
  if (statusParsed && !statusParsed.success) {
    return Response.json({ message: 'Invalid status filter.' }, { status: 400 });
  }
  const providerParsed = providerRaw ? providerNameSchema.safeParse(providerRaw) : null;
  if (providerParsed && !providerParsed.success) {
    return Response.json({ message: 'Invalid provider filter.' }, { status: 400 });
  }
  return withAdministrator(locals.user!.id, async (tx) =>
    Response.json(
      await buildQueueSnapshot(tx, {
        status: statusParsed?.data,
        provider: providerParsed?.data
      })
    )
  );
};

export const POST: RequestHandler = async ({ locals, request }) => {
  const parsed = adminQueueActionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return Response.json(
      { message: parsed.error.issues[0]?.message ?? 'Invalid queue action.' },
      { status: 400 }
    );
  }
  const input = parsed.data;
  const now = new Date();
  let kickProvider: string | undefined;
  let shouldKickAll = false;

  const response = await withAdministrator(locals.user!.id, async (tx) => {
    switch (input.action) {
      case 'pause_provider':
        await setProviderPaused(input.provider, true, tx);
        break;
      case 'resume_provider':
        await setProviderPaused(input.provider, false, tx);
        kickProvider = input.provider;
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
          .where(eq(fetchJobs.id, input.id))
          .returning({ provider: fetchJobs.provider });
        if (!updated) return Response.json({ message: 'Job not found.' }, { status: 404 });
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
          .where(eq(fetchJobs.id, input.id))
          .returning({ provider: fetchJobs.provider });
        if (!updated) return Response.json({ message: 'Job not found.' }, { status: 404 });
        kickProvider = updated.provider;
        break;
      }
      case 'cancel_job': {
        const [deleted] = await tx
          .delete(fetchJobs)
          .where(and(eq(fetchJobs.id, input.id), ne(fetchJobs.status, 'running')))
          .returning({ id: fetchJobs.id });
        if (!deleted) {
          const [job] = await tx
            .select({ id: fetchJobs.id })
            .from(fetchJobs)
            .where(eq(fetchJobs.id, input.id));
          return job
            ? Response.json({ message: 'Running jobs cannot be cancelled.' }, { status: 409 })
            : Response.json({ message: 'Job not found.' }, { status: 404 });
        }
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
    return Response.json(await buildQueueSnapshot(tx, {}));
  });

  if (response.ok) {
    if (input.action === 'resume_provider') upstreamLimiter.clearCooldown(input.provider);
    if (kickProvider) kickFetchQueue(kickProvider);
    else if (shouldKickAll) kickFetchQueue();
  }
  return response;
};
