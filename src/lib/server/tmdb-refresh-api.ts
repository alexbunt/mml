import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { CatalogEntry } from '../catalog';
import { jsonError, uuidSchema } from './api';
import { catalogEntryColumns } from './catalog';
import { accessibleEntry } from './catalog-visibility';
import { db } from './db';
import { enqueueFetchJob, kickFetchQueue, PRIORITY_INTERACTIVE } from './fetch-queue';
import { catalog, fetchJobs } from './movie-schema';

export async function enqueueTmdbRefresh(input: {
  dedupeKey: string;
  endpoint: string;
  kind: string;
  subjectId: string;
  label: string;
  payload: Record<string, unknown>;
}) {
  const job = await enqueueFetchJob(db, {
    ...input,
    provider: 'tmdb',
    parentId: input.subjectId,
    priority: PRIORITY_INTERACTIVE,
    supersedeRunning: false
  });
  kickFetchQueue('tmdb');
  return Response.json({ jobId: job.id, status: job.status });
}

export async function tmdbRefreshStatus(
  subjectId: string | undefined,
  requestedJobId: string | null,
  kind: string
) {
  const id = uuidSchema.safeParse(subjectId);
  const jobId = uuidSchema.safeParse(requestedJobId);
  if (!id.success || !jobId.success) return jsonError('Invalid refresh job.', 400);
  const [job] = await db
    .select({ status: fetchJobs.status, message: fetchJobs.lastError })
    .from(fetchJobs)
    .where(
      and(eq(fetchJobs.id, jobId.data), eq(fetchJobs.subjectId, id.data), eq(fetchJobs.kind, kind))
    );
  return Response.json({
    jobId: jobId.data,
    status: job?.status ?? 'completed',
    ...(job?.message ? { message: job.message } : {})
  });
}

export function createTmdbRefreshHandlers<F extends 'movie' | 'series'>(config: {
  format: F;
  label: string;
  dedupePrefix: string;
  endpoint: string;
  kind: string;
  externalId: (entry: Extract<CatalogEntry, { format: F }>) => number | null;
  payload: (id: string, externalId: number) => Record<string, unknown>;
}): { POST: RequestHandler; GET: RequestHandler } {
  return {
    POST: async ({ params }) => {
      const parsed = uuidSchema.safeParse(params.id);
      if (!parsed.success) return jsonError(`${config.label} not found.`, 404);
      const id = parsed.data;
      const entry = await db.transaction(async (tx) => {
        if (!(await accessibleEntry(tx, id))) return null;
        const [row] = await tx.select(catalogEntryColumns).from(catalog).where(eq(catalog.id, id));
        return row as CatalogEntry | undefined;
      });
      if (!entry || entry.format !== config.format)
        return jsonError(`${config.label} not found.`, 404);
      const externalId = config.externalId(entry as Extract<CatalogEntry, { format: F }>);
      if (!externalId) return jsonError(`${config.label} is not linked to TMDB.`, 400);
      return enqueueTmdbRefresh({
        dedupeKey: `${config.dedupePrefix}:${id}`,
        endpoint: config.endpoint,
        kind: config.kind,
        subjectId: id,
        label: entry.title,
        payload: config.payload(id, externalId)
      });
    },
    GET: ({ params, url }) =>
      tmdbRefreshStatus(params.id, url.searchParams.get('jobId'), config.kind)
  };
}
