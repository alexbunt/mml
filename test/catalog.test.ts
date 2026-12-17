import { expect, test } from 'bun:test';
import {
  catalogEntrySchema,
  combineCatalogResults,
  fromMovieEntry,
  reconcileCatalogIdentity,
  type CatalogEntry
} from '../src/lib/catalog';
import { attachVerifiedReference } from '../src/lib/server/catalog';

const legacy = {
  id: '86f00a57-c672-4cf2-85b3-4b2f14651e6c',
  title: 'Perfect Blue',
  year: 1997,
  tmdbId: 42,
  poster: 'https://image.tmdb.org/t/p/w500/perfect_blue.jpg',
  overview: 'A singer becomes an actor.',
  runtime: 81
};
const tmdbMovie = { provider: 'tmdb', mediaType: 'movie', externalId: '42' };
const tmdbTv = { ...tmdbMovie, mediaType: 'tv' };
const otherMovie = { ...tmdbMovie, provider: 'other' };
const newId = 'aa5eb213-29c4-418a-9581-40872010b33a';
const manualId = '916102e9-21f4-4a49-a026-6a61bf6d0402';
const film = () => fromMovieEntry(legacy);

test('converts #37 metadata without changing UUID or inventing a manual reference', () => {
  expect(catalogEntrySchema.parse(film())).toEqual({
    id: legacy.id,
    title: 'Perfect Blue',
    year: 1997,
    poster: 'https://image.tmdb.org/t/p/w500/perfect_blue.jpg',
    overview: 'A singer becomes an actor.',
    format: 'movie',
    metadata: { runtime: 81 },
    classifications: [],
    references: [tmdbMovie]
  });
  const manual = fromMovieEntry({
    ...legacy,
    id: manualId,
    title: '  Manual title  ',
    tmdbId: null,
    runtime: null,
    year: null,
    poster: null
  });
  expect(catalogEntrySchema.parse(manual)).toMatchObject({
    id: manualId,
    title: 'Manual title',
    metadata: { runtime: null },
    year: null,
    poster: null,
    references: []
  });
});

test('keeps strict, format-specific movie metadata and existing validation constraints', () => {
  const entry = film();
  for (const overrides of [
    { id: 'not-a-uuid' },
    { title: '  ' },
    { title: 'x'.repeat(501) },
    { year: 1799 },
    { year: 10000 },
    { year: 2000.5 },
    { overview: 'x'.repeat(20001) },
    { poster: 'https://image.tmdb.org/t/p/w300/wrong_size.jpg' },
    { poster: 'https://example.test/t/p/w500/wrong_host.jpg' },
    { runtime: 81 },
    { metadata: {} },
    { metadata: { runtime: 0 } },
    { metadata: { runtime: 1.5 } },
    { metadata: { runtime: 2147483648 } },
    { metadata: { episodes: 6 } },
    { metadata: { runtime: 81, episodes: 6 } },
    { format: 'tv' },
    { references: [tmdbMovie, tmdbMovie] },
    { references: [{ ...tmdbMovie, externalId: ' ' }] },
    { references: [{ ...tmdbMovie, verified: true }] },
    { classifications: ['anime', 'anime'] }
  ]) {
    expect(catalogEntrySchema.safeParse({ ...entry, ...overrides }).success).toBe(false);
  }
  expect(() => fromMovieEntry({ ...legacy, tmdbId: 0 })).toThrow();
  expect(() => fromMovieEntry({ ...legacy, runtime: -1 })).toThrow();
});

test('reuses a full provider reference but distinguishes providers and media types', () => {
  const entry = film();
  const tv = { id: newId, format: 'tv', metadata: { episodes: 6 }, references: [tmdbTv] };
  const claims = [entry, tv];
  for (const id of [entry.id, manualId]) {
    expect(
      reconcileCatalogIdentity({ id, references: [tmdbMovie] }, claims, (claim) => claim)
    ).toEqual({ kind: 'reuse', entry });
  }
  expect(reconcileCatalogIdentity({ references: [tmdbTv] }, claims, (claim) => claim)).toEqual({
    kind: 'reuse',
    entry: tv
  });
  expect(reconcileCatalogIdentity({ references: [otherMovie] }, claims, (claim) => claim)).toEqual({
    kind: 'new'
  });
  expect(
    reconcileCatalogIdentity({ references: [tmdbMovie, tmdbTv] }, claims, (claim) => claim)
  ).toEqual({ kind: 'conflict' });
});

test('manual title and year collisions keep independent UUIDs', () => {
  const provided = film();
  const manual = fromMovieEntry({ ...legacy, id: manualId, tmdbId: null });
  const another = { ...manual, id: newId };
  expect(reconcileCatalogIdentity(manual, [provided], (claim) => claim)).toEqual({ kind: 'new' });
  expect(reconcileCatalogIdentity(another, [provided, manual], (claim) => claim)).toEqual({
    kind: 'new'
  });
  expect(reconcileCatalogIdentity(another, [another, provided, manual], (claim) => claim)).toEqual({
    kind: 'reuse',
    entry: another
  });
});

test('attaches an unclaimed reference only through trusted matching, without changing identity', () => {
  const entry = film();
  const untrusted = { ...entry, references: [tmdbMovie, otherMovie], verified: true };
  expect(reconcileCatalogIdentity(untrusted, [entry], (claim) => claim)).toEqual({
    kind: 'reuse',
    entry
  });
  expect(entry.references).toEqual([tmdbMovie]);

  const attached = attachVerifiedReference(entry.id, otherMovie, [entry]);
  expect(attached).toEqual({
    kind: 'attached',
    entry: { ...entry, references: [tmdbMovie, otherMovie] }
  });
  if (attached.kind !== 'attached') throw new Error('Reference was not attached');
  expect(attachVerifiedReference(entry.id, otherMovie, [attached.entry])).toEqual({
    kind: 'unchanged',
    entry: attached.entry
  });
  expect(
    reconcileCatalogIdentity({ references: [otherMovie] }, [attached.entry], (claim) => claim)
  ).toEqual({ kind: 'reuse', entry: attached.entry });

  const manual = fromMovieEntry({ ...legacy, id: manualId, tmdbId: null });
  expect(attachVerifiedReference(manual.id, otherMovie, [entry, manual])).toEqual({
    kind: 'attached',
    entry: { ...manual, references: [otherMovie] }
  });
});

test('a claimed cross-provider reference reports a conflict without changing either entry', () => {
  const first = film();
  const second = { ...film(), id: newId, references: [otherMovie] };
  const claims = [first, second];
  const original = structuredClone(claims);
  expect(attachVerifiedReference(first.id, otherMovie, claims)).toEqual({ kind: 'conflict' });
  expect(attachVerifiedReference(second.id, tmdbMovie, claims)).toEqual({ kind: 'conflict' });
  expect(
    reconcileCatalogIdentity({ id: first.id, references: [otherMovie] }, claims, (claim) => claim)
  ).toEqual({ kind: 'conflict' });
  expect(claims).toEqual(original);
});

test('a movie classified as Anime appears once by UUID and candidates add nothing', () => {
  const anime = catalogEntrySchema.parse({
    ...film(),
    classifications: ['anime', 'award-winner'],
    references: [tmdbMovie, otherMovie]
  });
  const manual = fromMovieEntry({ ...legacy, id: manualId, tmdbId: null });
  const movies = [anime, manual];
  const animeEntries = movies.filter((entry) => entry.classifications.includes('anime'));
  const result = combineCatalogResults(
    [...movies, ...animeEntries],
    [tmdbMovie, otherMovie, tmdbTv, tmdbTv],
    (entry: CatalogEntry) => entry.references,
    (ref) => ref,
    () => true
  );
  expect(result.local).toEqual([anime, manual]);
  expect(result.local[0]).toMatchObject({ id: legacy.id, format: 'movie' });
  expect(result.remote).toEqual([tmdbTv]);
  expect(movies).toEqual([anime, manual]);
});
