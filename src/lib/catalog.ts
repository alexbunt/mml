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

const { id, title, year, poster, overview, runtime } = movieEntrySchema.shape;
const sharedCandidate = {
  title,
  year,
  poster,
  overview,
  classifications: z.array(name).refine((values) => new Set(values).size === values.length),
  references: z
    .array(providerReferenceSchema)
    .refine((refs) => new Set(refs.map(providerReferenceKey)).size === refs.length)
};
const shared = {
  id,
  ...sharedCandidate
};

export const catalogCandidateSchema = z.discriminatedUnion('format', [
  z.strictObject({
    ...sharedCandidate,
    format: z.literal('movie'),
    metadata: z.strictObject({ runtime })
  })
]);
export type CatalogCandidate = z.infer<typeof catalogCandidateSchema>;

export const catalogEntrySchema = z.discriminatedUnion('format', [
  z.strictObject({
    ...shared,
    format: z.literal('movie'),
    metadata: z.strictObject({ runtime })
  })
]);
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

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

export function fromMovieEntry(entry: MovieEntry): CatalogEntry {
  const { id, title, year, poster, overview, runtime, tmdbId } = movieEntrySchema.parse(entry);
  return {
    id,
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
