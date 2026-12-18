import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './db';
import { kickFetchQueue, PRIORITY_INTERACTIVE } from './fetch-queue';
import { fetchJobs } from './movie-schema';

export async function enqueueTmdbRefresh(input: {
  dedupeKey: string;
  endpoint: string;
  kind: string;
  subjectId: string;
  label: string;
  payload: Record<string, unknown>;
}) {
  const [job] = await db
    .insert(fetchJobs)
    .values({
      ...input,
      provider: 'tmdb',
      parentId: input.subjectId,
      priority: PRIORITY_INTERACTIVE
    })
    .onConflictDoUpdate({
      target: fetchJobs.dedupeKey,
      set: {
        status: sql`case when ${fetchJobs.status} = 'failed' then 'queued' else ${fetchJobs.status} end`,
        attempts: sql`case when ${fetchJobs.status} = 'failed' then 0 else ${fetchJobs.attempts} end`,
        lastError: sql`case when ${fetchJobs.status} = 'failed' then null else ${fetchJobs.lastError} end`,
        nextAttemptAt: sql`case when ${fetchJobs.status} = 'failed' then now() else ${fetchJobs.nextAttemptAt} end`,
        priority: sql`greatest(${fetchJobs.priority}, ${PRIORITY_INTERACTIVE})`
      }
    })
    .returning({ id: fetchJobs.id, status: fetchJobs.status });
  kickFetchQueue('tmdb');
  return Response.json({ jobId: job.id, status: job.status });
}

export async function tmdbRefreshStatus(
  subjectId: string | undefined,
  requestedJobId: string | null,
  kind: string
) {
  const id = z.uuid().safeParse(subjectId);
  const jobId = z.uuid().safeParse(requestedJobId);
  if (!id.success || !jobId.success)
    return Response.json({ message: 'Invalid refresh job.' }, { status: 400 });
  const normalizedJobId = jobId.data.toLowerCase();
  const [job] = await db
    .select({ status: fetchJobs.status, message: fetchJobs.lastError })
    .from(fetchJobs)
    .where(
      and(
        eq(fetchJobs.id, normalizedJobId),
        eq(fetchJobs.subjectId, id.data.toLowerCase()),
        eq(fetchJobs.kind, kind)
      )
    );
  return Response.json({
    jobId: normalizedJobId,
    status: job?.status ?? 'completed',
    ...(job?.message ? { message: job.message } : {})
  });
}
