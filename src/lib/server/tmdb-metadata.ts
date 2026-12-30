import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  enqueueFetchJob,
  kickFetchQueue,
  lockJobLease,
  registerFetchHandler,
  renewJobLease,
  type FetchHandler,
  type FetchHandlerResult
} from './fetch-queue';
import { importMetadata } from './metadata';
import { isAccessibleInAncestors, lockCatalogAncestors } from './catalog-visibility';
import { blockedSince, isReferenceBlocked } from './candidate-blocks';
import { tmdbSafe } from './tmdb';
import { upstreamFailureToHandlerResult } from './upstream-fetch';

const named = z.object({
  id: z.int().positive(),
  name: z.string().trim().min(1),
  original_name: z.string().nullish()
});
const companySchema = named.extend({ logo_path: z.string().nullish() });
const personSchema = named.extend({ profile_path: z.string().nullish() });
const detailSchema = z.object({
  id: z.int().positive(),
  genres: z.array(named),
  production_companies: z.array(companySchema),
  belongs_to_collection: named.nullish(),
  credits: z.object({
    cast: z.array(personSchema.extend({ character: z.string().nullish() })),
    crew: z.array(personSchema.extend({ job: z.string().nullish() }))
  })
});

const tmdbImagePathPattern = /^\/[\w-]+\.[\w-]+$/;

function parseTmdbImage(
  path: string | null | undefined,
  size: 'w185' | 'w300' | 'w500' = 'w185'
): string | null | undefined {
  if (path === undefined) return undefined;
  if (!path || !tmdbImagePathPattern.test(path)) return null;
  return `https://image.tmdb.org/t/p/${size}${path}`;
}

const payloadSchema = z.strictObject({
  entryId: z.uuid().toLowerCase(),
  format: z.enum(['movie', 'tv']),
  tmdbId: z.int().positive(),
  label: z.string()
});
type Payload = z.infer<typeof payloadSchema>;
type Source = {
  type: 'person' | 'company' | 'classification' | 'franchise';
  provider: string;
  scope: string;
  externalId: string;
  name: string;
  image?: string | null;
  aliases: string[];
  relationships: { role: string; detail?: string }[];
};

export function parseTmdbMetadata(
  input: z.infer<typeof detailSchema>,
  format: 'movie' | 'tv'
): Source[] {
  const sources = new Map<string, Source>();
  function add(
    type: Source['type'],
    scope: string,
    item: z.infer<typeof named>,
    role: string,
    detail?: string | null,
    image?: string | null
  ) {
    const key = `${type}:${scope}:${item.id}`;
    let source = sources.get(key);
    if (!source) {
      source = {
        type,
        provider: 'tmdb',
        scope,
        externalId: String(item.id),
        name: item.name,
        ...(image !== undefined ? { image } : {}),
        aliases: [],
        relationships: []
      };
      sources.set(key, source);
    } else if (image && !source.image) {
      source.image = image;
    }
    for (const alias of [item.name, item.original_name?.trim()]) {
      if (alias && alias !== source.name && !source.aliases.includes(alias))
        source.aliases.push(alias);
    }
    const cleaned = detail?.trim();
    if (
      !source.relationships.some(
        (relationship) =>
          relationship.role === role && relationship.detail === (cleaned || undefined)
      )
    ) {
      source.relationships.push(cleaned ? { role, detail: cleaned } : { role });
    }
  }
  for (const genre of input.genres) add('classification', `${format}-genre`, genre, 'genre');
  for (const company of input.production_companies)
    add(
      'company',
      'company',
      company,
      'production_company',
      undefined,
      parseTmdbImage(company.logo_path)
    );
  if (input.belongs_to_collection)
    add('franchise', 'collection', input.belongs_to_collection, 'franchise');
  for (const person of input.credits.cast)
    add('person', 'person', person, 'cast', person.character, parseTmdbImage(person.profile_path));
  for (const person of input.credits.crew)
    add('person', 'person', person, 'crew', person.job, parseTmdbImage(person.profile_path));
  return [...sources.values()];
}

export const TMDB_METADATA_KIND = 'tmdb.metadata';

export function tmdbMetadataJob(
  entryId: string,
  format: 'movie' | 'tv',
  tmdbId: number,
  label: string
) {
  return {
    dedupeKey: `tmdb:metadata:${entryId}`,
    provider: 'tmdb',
    endpoint: `${format}-detail`,
    kind: TMDB_METADATA_KIND,
    subjectId: entryId,
    label,
    payload: { entryId, format, tmdbId, label },
    supersedeRunning: true
  };
}

export async function enqueueTmdbMetadata(
  database: Parameters<typeof enqueueFetchJob>[0],
  payload: Payload
) {
  await enqueueFetchJob(
    database,
    tmdbMetadataJob(payload.entryId, payload.format, payload.tmdbId, payload.label)
  );
  kickFetchQueue('tmdb');
}

export async function refreshTmdbMetadata(
  { entryId, format, tmdbId }: Payload,
  { database, job }: Parameters<FetchHandler<Payload>['run']>[1],
  fetcher: typeof tmdbSafe = tmdbSafe
): Promise<FetchHandlerResult> {
  const renew = renewJobLease({ database, job });
  try {
    const [start] = await database.execute<{ startedAt: string; snapshot: string }>(
      sql`select clock_timestamp()::text as "startedAt", pg_current_snapshot()::text as snapshot`
    );
    const result = await fetcher(
      `${format}/${tmdbId}?append_to_response=credits`,
      detailSchema.refine((detail) => detail.id === tmdbId),
      {
        lane: 'background',
        endpoint: `${format}-detail`
      }
    );
    if (!result.ok) return upstreamFailureToHandlerResult(result);
    const scopes = ['person', 'company', `${format}-genre`, 'collection'].map((scope) => ({
      provider: 'tmdb',
      scope
    }));
    let cancelled = false;
    const reference = { provider: 'tmdb', mediaType: format, externalId: String(tmdbId) };
    const imported = await importMetadata(
      entryId,
      parseTmdbMetadata(result.data, format),
      scopes,
      async (tx) => {
        if (!(await lockJobLease(tx, job))) return false;
        const ancestors = await lockCatalogAncestors(tx, [entryId]);
        cancelled =
          !isAccessibleInAncestors(entryId, ancestors) ||
          (await blockedSince(
            tx,
            start.startedAt,
            start.snapshot,
            [entryId, ...ancestors.keys()],
            [reference]
          )) ||
          (await isReferenceBlocked(tx, reference));
        return !cancelled;
      }
    );
    return imported || cancelled
      ? { kind: 'ok' }
      : { kind: 'retryable', message: 'Metadata lease expired.' };
  } finally {
    clearInterval(renew);
  }
}

registerFetchHandler(TMDB_METADATA_KIND, {
  provider: 'tmdb',
  endpoint: 'metadata',
  payloadSchema,
  run: refreshTmdbMetadata
});
