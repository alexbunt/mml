import { z } from 'zod';
import {
  catalogEntrySchema as movieEntrySchema,
  type Candidate,
  type CatalogEntry as MovieEntry
} from './movie';

const name = z.string().trim().min(1);
const referencePart = z.string().refine((part) => part.length > 0 && part.trim() === part);
export const providerReferenceSchema = z.strictObject({
  provider: referencePart,
  mediaType: referencePart,
  externalId: referencePart
});
export type ProviderReference = z.infer<typeof providerReferenceSchema>;

export function providerReferenceKey({ provider, mediaType, externalId }: ProviderReference) {
  return JSON.stringify([provider, mediaType, externalId]);
}

export function sortReferences(references: readonly ProviderReference[]): ProviderReference[] {
  return [...references].sort(
    (a, b) =>
      a.provider.localeCompare(b.provider) ||
      a.mediaType.localeCompare(b.mediaType) ||
      a.externalId.localeCompare(b.externalId)
  );
}

const uuid = movieEntrySchema.shape.id.toLowerCase();
const { title, year, poster, overview, runtime } = movieEntrySchema.shape;
const positiveCount = z.int32().positive();
const editionSchema = z.strictObject({
  id: uuid,
  title,
  runtime: positiveCount.optional(),
  pages: positiveCount.optional(),
  identifiers: z.array(referencePart).optional()
});
export type Edition = z.infer<typeof editionSchema>;

const sharedCandidate = {
  title,
  year,
  poster,
  overview,
  classifications: z.array(name).refine((values) => new Set(values).size === values.length),
  references: z
    .array(providerReferenceSchema)
    .refine((refs) => new Set(refs.map(providerReferenceKey)).size === refs.length),
  editions: z
    .array(editionSchema)
    .refine((editions) => new Set(editions.map((edition) => edition.id)).size === editions.length)
    .optional()
};

function catalogVariant<Format extends string, Metadata extends z.ZodType>(
  format: Format,
  metadata: Metadata
) {
  return z.strictObject({ ...sharedCandidate, format: z.literal(format), metadata });
}

export const seriesStatusSchema = z.enum(['ongoing', 'ended', 'canceled', 'unknown']);
export type SeriesStatus = z.infer<typeof seriesStatusSchema>;

const airDate = z.iso.date().nullable().optional();
const partAddress = { parentId: uuid, number: z.int().nonnegative() };
const printedPart = { ...partAddress, pages: positiveCount.nullable().optional() };
const groupedPart = z.strictObject({ ...printedPart, volumeId: uuid.optional() });
const movie = catalogVariant(
  'movie',
  z.strictObject({
    runtime,
    refreshedAt: z.iso.datetime().nullable().optional()
  })
);
const series = catalogVariant(
  'series',
  z.strictObject({
    seriesStatus: seriesStatusSchema.optional(),
    refreshedAt: z.iso.datetime().nullable().optional()
  })
);
const season = catalogVariant(
  'season',
  z.strictObject({
    ...partAddress,
    airDate,
    episodeCount: z.int32().nonnegative().optional(),
    loadedEpisodeNumbers: z.array(z.int().positive()).optional()
  })
);
const episode = catalogVariant(
  'episode',
  z.strictObject({ ...partAddress, runtime: runtime.optional(), airDate })
);
const volume = catalogVariant('volume', z.strictObject(printedPart));
const chapter = catalogVariant('chapter', groupedPart);
const issue = catalogVariant('issue', groupedPart);
const entryId = { id: uuid };

export const catalogCandidateSchema = z.discriminatedUnion('format', [
  movie,
  series,
  season,
  episode,
  volume,
  chapter,
  issue
]);
export type CatalogCandidate = z.infer<typeof catalogCandidateSchema>;

const catalogMovie = movie.extend(entryId);
export const catalogEntrySchema = z.discriminatedUnion('format', [
  catalogMovie,
  series.extend(entryId),
  season.extend(entryId),
  episode.extend(entryId),
  volume.extend(entryId),
  chapter.extend(entryId),
  issue.extend(entryId)
]);
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;
export type PartEntry = Extract<CatalogEntry, { metadata: { parentId: string } }>;

export function isPart(entry: CatalogEntry): entry is PartEntry {
  return 'parentId' in entry.metadata;
}

export async function partId(
  parentId: string,
  format: PartEntry['format'],
  number: number
): Promise<string> {
  const address = `mml/catalog/part:${parentId.toLowerCase()}:${format}:${number}`;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(address));
  const bytes = new Uint8Array(digest, 0, 16);
  // RFC 9562 version 8: app-defined deterministic ID with the standard UUID variant.
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function volumeId(entry: CatalogEntry): string | undefined {
  return entry.format === 'chapter' || entry.format === 'issue'
    ? entry.metadata.volumeId
    : undefined;
}

export function validateParents(
  entry: CatalogEntry,
  parents: ReadonlyMap<string, CatalogEntry>
): string | null {
  if (!isPart(entry)) return null;
  const parentId = entry.metadata.parentId.toLowerCase();
  const expected = entry.format === 'episode' ? 'season' : 'series';
  if (parentId === entry.id.toLowerCase() || parents.get(parentId)?.format !== expected) {
    return `The ${entry.format} must have a ${expected} parent.`;
  }
  const grouping = volumeId(entry)?.toLowerCase();
  if (grouping) {
    const volume = parents.get(grouping);
    if (
      grouping === entry.id.toLowerCase() ||
      volume?.format !== 'volume' ||
      volume.metadata.parentId.toLowerCase() !== parentId
    ) {
      return 'A volume must belong to the same series as the chapter or issue.';
    }
  }
  return null;
}

function sameEdition(a: Edition, b: Edition): boolean {
  return (
    a.title === b.title &&
    a.runtime === b.runtime &&
    a.pages === b.pages &&
    (a.identifiers?.length ?? 0) === (b.identifiers?.length ?? 0) &&
    (a.identifiers?.every((identifier, index) => identifier === b.identifiers?.[index]) ?? true)
  );
}

export function extendEntry(current: CatalogEntry, proposed: CatalogEntry): CatalogEntry | null {
  if (current.format !== proposed.format) return null;
  if (
    isPart(current) &&
    isPart(proposed) &&
    (current.metadata.parentId.toLowerCase() !== proposed.metadata.parentId.toLowerCase() ||
      current.metadata.number !== proposed.metadata.number)
  ) {
    return null;
  }

  const previousVolume = volumeId(current)?.toLowerCase();
  const nextVolume = volumeId(proposed)?.toLowerCase();
  if (previousVolume && nextVolume && previousVolume !== nextVolume) return null;

  let editions: Edition[] | undefined;
  if (proposed.editions?.length) {
    const existing = new Map(
      current.editions?.map((edition) => [edition.id.toLowerCase(), edition])
    );
    for (const edition of proposed.editions) {
      const known = existing.get(edition.id.toLowerCase());
      if (known) {
        if (!sameEdition(known, edition)) return null;
      } else {
        (editions ??= [...(current.editions ?? [])]).push(edition);
      }
    }
  }
  if (
    !previousVolume &&
    nextVolume &&
    (current.format === 'chapter' || current.format === 'issue')
  ) {
    return {
      ...current,
      ...(editions && { editions }),
      metadata: { ...current.metadata, volumeId: nextVolume }
    };
  }
  return editions ? { ...current, editions } : current;
}

const collectionPinSchema = z.strictObject({ entryId: uuid, editionId: uuid.optional() });

export function validateCollectionPin(pin: unknown, entry: CatalogEntry): string | null {
  const parsed = collectionPinSchema.safeParse(pin);
  if (!parsed.success) return 'Invalid collection pin.';
  const { entryId, editionId } = parsed.data;
  if (entryId !== entry.id.toLowerCase()) return 'The pin must reference this catalog entry.';
  if (editionId && !entry.editions?.some((edition) => edition.id.toLowerCase() === editionId)) {
    return 'The pinned edition must belong to this catalog entry.';
  }
  return null;
}

export function entryIdentityKeys(entry: Pick<CatalogEntry, 'id' | 'references'>): string[] {
  return [entry.id, ...entry.references.map(providerReferenceKey)];
}

type Identity = { id: string; references: readonly ProviderReference[] };

export function movieReference({ tmdbId }: Pick<Candidate, 'tmdbId'>): ProviderReference | null {
  return tmdbId === null
    ? null
    : { provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) };
}

export function movieReferences(entry: Pick<Candidate, 'tmdbId'>) {
  const reference = movieReference(entry);
  return reference ? [reference] : [];
}

export function movieIdentity(entry: Pick<MovieEntry, 'id' | 'tmdbId'>): Identity {
  return { id: entry.id, references: movieReferences(entry) };
}

export function movieIdentityKey(entry: Pick<MovieEntry, 'id' | 'tmdbId'>) {
  const reference = movieReference(entry);
  return reference ? providerReferenceKey(reference) : entry.id;
}

export function fromMovieEntry(entry: MovieEntry): z.infer<typeof catalogMovie> {
  const { id, title, year, poster, overview, runtime, tmdbId } = movieEntrySchema.parse(entry);
  return {
    id: id.toLowerCase(),
    title,
    year,
    poster,
    overview,
    format: 'movie',
    metadata: { runtime },
    classifications: [],
    references: movieReferences({ tmdbId })
  };
}

export const mergeConflictMessage = 'Merge conflict: Catalog identities disagree.';

// A proposal can locate an entry, but cannot add references to one it finds.
export function reconcileCatalogIdentity<T>(
  proposed: { id?: string; references: readonly ProviderReference[] },
  claims: Iterable<T>,
  identify: (claim: T) => Identity
) {
  const keys = new Set(proposed.references.map(providerReferenceKey));
  let match: { entry: T; id: string } | undefined;
  for (const entry of claims) {
    const { id, references } = identify(entry);
    const exact = references.some((ref) => keys.has(providerReferenceKey(ref)));
    if (id === proposed.id && !exact && (keys.size || references.length)) {
      return { kind: 'conflict' } as const;
    }
    if (!exact && id !== proposed.id) continue;
    if (match && match.id !== id) return { kind: 'conflict' } as const;
    match ??= { entry, id };
  }
  return match ? ({ kind: 'reuse', entry: match.entry } as const) : ({ kind: 'new' } as const);
}

export function combineCatalogResults<Entry extends { id: string }, Candidate>(
  entries: Iterable<Entry>,
  candidates: Iterable<Candidate>,
  references: (entry: Entry) => readonly ProviderReference[],
  reference: (candidate: Candidate) => ProviderReference | null,
  includes: (entry: Entry) => boolean
) {
  const remote = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const ref = reference(candidate);
    if (!ref) continue;
    const key = providerReferenceKey(ref);
    if (!remote.has(key)) remote.set(key, candidate);
  }
  const local = new Map<string, Entry>();
  for (const entry of entries) {
    let matched = false;
    if (remote.size) {
      for (const ref of references(entry)) {
        if (remote.delete(providerReferenceKey(ref))) matched = true;
      }
    }
    if (!local.has(entry.id) && (matched || includes(entry))) local.set(entry.id, entry);
  }
  return { local: [...local.values()], remote: [...remote.values()] };
}
