import type { RequestHandler } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import type { CatalogEntry } from '../catalog';
import { jsonError, uuidSchema } from './api';
import { catalogEntryColumns } from './catalog';
import { accessibleEntry } from './catalog-visibility';
import { db } from './db';
import { enqueueFetchJob, kickFetchQueue, PRIORITY_INTERACTIVE } from './fetch-queue';
import { resolveRefreshJob, type CatalogRefreshJobSpec } from './media-providers';
import { catalog, fetchJobs } from './movie-schema';
import './providers';

export async function enqueueCatalogRefresh(subjectId: string, spec: CatalogRefreshJobSpec) {
  const job = await enqueueFetchJob(db, {
    ...spec,
    subjectId,
    parentId: subjectId,
    priority: PRIORITY_INTERACTIVE,
    supersedeRunning: false
  });
  kickFetchQueue(spec.provider);
  return Response.json({ jobId: job.id, status: job.status });
}

export async function catalogRefreshStatus(
  subjectId: string | undefined,
  requestedJobId: string | null,
  kind?: string
) {
  const id = uuidSchema.safeParse(subjectId);
  const jobId = uuidSchema.safeParse(requestedJobId);
  if (!id.success || !jobId.success) return jsonError('Invalid refresh job.', 400);
  const [job] = await db
    .select({ status: fetchJobs.status, message: fetchJobs.lastError })
    .from(fetchJobs)
    .where(
      and(
        eq(fetchJobs.id, jobId.data),
        eq(fetchJobs.subjectId, id.data),
        kind ? eq(fetchJobs.kind, kind) : undefined
      )
    );
  return Response.json({
    jobId: jobId.data,
    status: job?.status ?? 'completed',
    ...(job?.message ? { message: job.message } : {})
  });
}

export function createCatalogRefreshHandlers(options?: {
  format?: CatalogEntry['format'];
  label?: string;
  kind?: string;
}): { POST: RequestHandler; GET: RequestHandler } {
  const label = options?.label ?? 'Entry';
  return {
    POST: async ({ params, url }) => {
      const parsed = uuidSchema.safeParse(params.id);
      if (!parsed.success) return jsonError(`${label} not found.`, 404);
      const id = parsed.data;
      const entry = await db.transaction(async (tx) => {
        if (!(await accessibleEntry(tx, id))) return null;
        const [row] = await tx.select(catalogEntryColumns).from(catalog).where(eq(catalog.id, id));
        return row as CatalogEntry | undefined;
      });
      if (!entry || (options?.format && entry.format !== options.format))
        return jsonError(`${label} not found.`, 404);
      const providerId = url?.searchParams.get('provider')?.trim() || undefined;
      const spec = resolveRefreshJob(entry, providerId);
      if (!spec || (options?.kind && spec.kind !== options.kind))
        return jsonError(`${label} is not linked to a refreshable source.`, 400);
      return enqueueCatalogRefresh(id, spec);
    },
    GET: ({ params, url }) =>
      catalogRefreshStatus(params.id, url.searchParams.get('jobId'), options?.kind)
  };
}
