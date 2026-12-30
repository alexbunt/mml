import { expect, test } from 'bun:test';
import { catalogCandidateSchema, catalogEntrySchema, partId } from '../src/lib/catalog';
import { parseTmdbMetadata } from '../src/lib/server/tmdb-metadata';
import {
  reconcileTmdbEpisode,
  reconcileTmdbSeason,
  reconcileTmdbSeries
} from '../src/lib/server/catalog';
import {
  mapTmdbSeriesStatus,
  film,
  multiSearch,
  tvSearch,
  tvSeasonDetail,
  tvSeriesDetail
} from '../src/lib/server/tmdb';

test('TMDB metadata retains scoped identities, aliases and multiple credit roles', () => {
  const sources = parseTmdbMetadata(
    {
      id: 1,
      genres: [{ id: 28, name: 'Action' }],
      production_companies: [{ id: 7, name: 'Studio' }],
      belongs_to_collection: { id: 8, name: 'Saga' },
      credits: {
        cast: [
          { id: 4, name: 'Actor', original_name: 'Original', character: 'Hero' },
          { id: 4, name: 'Actor', character: 'Villain' }
        ],
        crew: [{ id: 4, name: 'Actor', job: 'Director' }]
      }
    },
    'movie'
  );

  expect(sources).toContainEqual({
    type: 'person',
    provider: 'tmdb',
    scope: 'person',
    externalId: '4',
    name: 'Actor',
    aliases: ['Original'],
    relationships: [
      { role: 'cast', detail: 'Hero' },
      { role: 'cast', detail: 'Villain' },
      { role: 'crew', detail: 'Director' }
    ]
  });
  expect(sources).toContainEqual({
    type: 'classification',
    provider: 'tmdb',
    scope: 'movie-genre',
    externalId: '28',
    name: 'Action',
    aliases: [],
    relationships: [{ role: 'genre' }]
  });
  expect(sources).toContainEqual({
    type: 'franchise',
    provider: 'tmdb',
    scope: 'collection',
    externalId: '8',
    name: 'Saga',
    aliases: [],
    relationships: [{ role: 'franchise' }]
  });
});

test('TV metadata does not require a movie collection', () => {
  expect(
    parseTmdbMetadata(
      {
        id: 2,
        genres: [{ id: 28, name: 'Action' }],
        production_companies: [],
        credits: { cast: [], crew: [] }
      },
      'tv'
    )
  ).toEqual([
    {
      type: 'classification',
      provider: 'tmdb',
      scope: 'tv-genre',
      externalId: '28',
      name: 'Action',
      aliases: [],
      relationships: [{ role: 'genre' }]
    }
  ]);
});

test('TMDB metadata parses company logo and person profile images safely', () => {
  const sources = parseTmdbMetadata(
    {
      id: 3,
      genres: [],
      production_companies: [
        { id: 10, name: 'Showtime', logo_path: '/showtime.png' },
        { id: 11, name: 'Bad Logo', logo_path: '/../evil.png' },
        { id: 12, name: 'No Logo', logo_path: null }
      ],
      credits: {
        cast: [
          { id: 20, name: 'Melanie Lynskey', profile_path: '/melanie.jpg', character: 'Shauna' }
        ],
        crew: [
          { id: 20, name: 'Melanie Lynskey', profile_path: null, job: 'Producer' },
          { id: 21, name: 'Director Name', profile_path: '/dir.jpg', job: 'Director' }
        ]
      }
    },
    'tv'
  );

  expect(sources).toContainEqual({
    type: 'company',
    provider: 'tmdb',
    scope: 'company',
    externalId: '10',
    name: 'Showtime',
    image: 'https://image.tmdb.org/t/p/w185/showtime.png',
    aliases: [],
    relationships: [{ role: 'production_company' }]
  });
  expect(sources).toContainEqual({
    type: 'company',
    provider: 'tmdb',
    scope: 'company',
    externalId: '11',
    name: 'Bad Logo',
    image: null,
    aliases: [],
    relationships: [{ role: 'production_company' }]
  });
  expect(sources).toContainEqual({
    type: 'company',
    provider: 'tmdb',
    scope: 'company',
    externalId: '12',
    name: 'No Logo',
    image: null,
    aliases: [],
    relationships: [{ role: 'production_company' }]
  });
  expect(sources).toContainEqual({
    type: 'person',
    provider: 'tmdb',
    scope: 'person',
    externalId: '20',
    name: 'Melanie Lynskey',
    image: 'https://image.tmdb.org/t/p/w185/melanie.jpg',
    aliases: [],
    relationships: [
      { role: 'cast', detail: 'Shauna' },
      { role: 'crew', detail: 'Producer' }
    ]
  });
  expect(sources).toContainEqual({
    type: 'person',
    provider: 'tmdb',
    scope: 'person',
    externalId: '21',
    name: 'Director Name',
    image: 'https://image.tmdb.org/t/p/w185/dir.jpg',
    aliases: [],
    relationships: [{ role: 'crew', detail: 'Director' }]
  });
});

test('maps TMDB TV statuses to canonical seriesStatus values', () => {
  expect(mapTmdbSeriesStatus('Returning Series')).toBe('ongoing');
  expect(mapTmdbSeriesStatus('In Production')).toBe('ongoing');
  expect(mapTmdbSeriesStatus('Planned')).toBe('ongoing');
  expect(mapTmdbSeriesStatus('Pilot')).toBe('ongoing');
  expect(mapTmdbSeriesStatus('Ended')).toBe('ended');
  expect(mapTmdbSeriesStatus('Canceled')).toBe('canceled');
  expect(mapTmdbSeriesStatus('Some Future Status')).toBe('unknown');
  expect(mapTmdbSeriesStatus(null)).toBe('unknown');
  expect(mapTmdbSeriesStatus(undefined)).toBe('unknown');
});

test('parses TMDB TV search results into valid series catalog candidates', () => {
  const parsed = tvSearch.parse({
    id: 1396,
    name: '  Breaking Bad  ',
    first_air_date: '2008-01-20',
    overview: 'A chemistry teacher diagnosed with cancer...',
    poster_path: '/ggFHVNu6YYI5L9pCfOacjizRGt.jpg'
  });

  expect(catalogCandidateSchema.parse(parsed)).toEqual({
    format: 'series',
    title: 'Breaking Bad',
    year: 2008,
    overview: 'A chemistry teacher diagnosed with cancer...',
    poster: 'https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
    metadata: { airDate: '2008-01-20' },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '1396' }]
  });

  const malformed = tvSearch.parse({
    id: 42,
    name: 'Untitled',
    first_air_date: 'bad',
    overview: null,
    poster_path: '/../evil.jpg'
  });
  expect(malformed.year).toBeNull();
  expect(malformed.poster).toBeNull();
  expect(malformed.overview).toBe('');
  expect(malformed.metadata.airDate).toBeNull();
});

test('TMDB missing or invalid dates remain unknown', () => {
  for (const date of [undefined, null, '', '2024-02-30', 'not-a-date']) {
    expect(
      film.parse({ id: 1, title: 'Movie', release_date: date }).metadata.releaseDate
    ).toBeNull();
    expect(
      tvSearch.parse({ id: 1, name: 'Series', first_air_date: date }).metadata.airDate
    ).toBeNull();
    expect(
      tvSeriesDetail.parse({ id: 1, name: 'Series', first_air_date: date, seasons: [] }).series
        .metadata.airDate
    ).toBeNull();
  }
});

test('multiSearch keeps movies and TV series while ignoring people and other media types', () => {
  const { results } = multiSearch.parse({
    results: [
      {
        media_type: 'movie',
        id: 438631,
        title: 'Dune',
        release_date: '2021-09-15',
        overview: 'Paul Atreides...',
        poster_path: '/dune.jpg'
      },
      {
        media_type: 'person',
        id: 1190668,
        name: 'Timothee Chalamet'
      },
      {
        media_type: 'tv',
        id: 1399,
        name: 'Game of Thrones',
        first_air_date: '2011-04-17',
        overview: 'Seven noble families...',
        poster_path: '/got.jpg'
      }
    ]
  });

  expect(results).toHaveLength(2);
  expect(results[0]).toMatchObject({
    format: 'movie',
    title: 'Dune',
    year: 2021,
    metadata: { releaseDate: '2021-09-15' },
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '438631' }]
  });
  expect(results[1]).toMatchObject({
    format: 'series',
    title: 'Game of Thrones',
    year: 2011,
    metadata: { airDate: '2011-04-17' },
    references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '1399' }]
  });
});

test('tvSeriesDetail requires an explicit season inventory', () => {
  const series = { id: 95396, name: 'Severance' };

  expect(tvSeriesDetail.safeParse(series).success).toBe(false);
  expect(tvSeriesDetail.parse({ ...series, seasons: [] }).seasons).toEqual([]);
});

test('tvSeriesDetail parses series status and includes Season 0 Specials', () => {
  const detail = tvSeriesDetail.parse({
    id: 95396,
    name: 'Severance',
    first_air_date: '2022-02-18',
    overview: 'Mark leads a team of office workers...',
    poster_path: '/severance.jpg',
    status: 'Returning Series',
    seasons: [
      {
        id: 1000,
        season_number: 0,
        name: 'Specials',
        air_date: '2022-02-01',
        episode_count: 3,
        overview: 'Behind the scenes',
        poster_path: '/specials.jpg'
      },
      {
        id: 2002,
        season_number: 2,
        name: '  ',
        air_date: '2025-01-17',
        episode_count: 10,
        overview: null,
        poster_path: null
      },
      {
        id: 2001,
        season_number: 1,
        name: 'Season 1',
        air_date: '2022-02-18',
        episode_count: 9,
        overview: 'Season one overview',
        poster_path: '/s1.jpg'
      }
    ]
  });

  expect(catalogCandidateSchema.parse(detail.series)).toEqual({
    format: 'series',
    title: 'Severance',
    year: 2022,
    overview: 'Mark leads a team of office workers...',
    poster: 'https://image.tmdb.org/t/p/w500/severance.jpg',
    metadata: { seriesStatus: 'ongoing', airDate: '2022-02-18' },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }]
  });

  expect(detail.seasons).toEqual([
    {
      number: 0,
      title: 'Specials',
      year: 2022,
      overview: 'Behind the scenes',
      poster: 'https://image.tmdb.org/t/p/w500/specials.jpg',
      airDate: '2022-02-01',
      episodeCount: 3,
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '1000' }]
    },
    {
      number: 1,
      title: 'Season 1',
      year: 2022,
      overview: 'Season one overview',
      poster: 'https://image.tmdb.org/t/p/w500/s1.jpg',
      airDate: '2022-02-18',
      episodeCount: 9,
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }]
    },
    {
      number: 2,
      title: 'Season 2',
      year: 2025,
      overview: '',
      poster: null,
      airDate: '2025-01-17',
      episodeCount: 10,
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2002' }]
    }
  ]);
});

test('reconcileTmdbSeries converges on exact (tmdb, tv, id), updates status/refreshedAt, and rejects conflicts', () => {
  const refreshedAt = '2026-04-01T12:00:00.000Z';
  const detail = tvSeriesDetail.parse({
    id: 95396,
    name: 'Severance',
    first_air_date: '2022-02-18',
    overview: 'Updated overview',
    poster_path: '/severance.jpg',
    status: 'Ended',
    seasons: []
  });

  const seriesId = '11111111-1111-4111-8111-111111111111';
  const initial = reconcileTmdbSeries(seriesId, detail.series, undefined, []);
  expect(initial.kind).toBe('create');
  if (initial.kind !== 'create') throw new Error('expected create');
  expect(initial.entry.metadata.refreshedAt).toBeUndefined();
  const created = reconcileTmdbSeries(seriesId, detail.series, refreshedAt, []);
  expect(created.kind).toBe('create');
  if (created.kind !== 'create') throw new Error('expected create');
  expect(catalogEntrySchema.parse(created.entry)).toMatchObject({
    id: seriesId,
    format: 'series',
    metadata: { seriesStatus: 'ended', airDate: '2022-02-18', refreshedAt }
  });

  const existing = catalogEntrySchema.parse({
    ...created.entry,
    metadata: { seriesStatus: 'ongoing', refreshedAt: '2026-01-01T00:00:00.000Z' }
  });
  const converged = reconcileTmdbSeries(
    '22222222-2222-4222-8222-222222222222',
    detail.series,
    refreshedAt,
    [existing]
  );
  expect(converged.kind).toBe('update');
  if (converged.kind !== 'update') throw new Error('expected update');
  expect(converged.entry.id).toBe(seriesId);
  expect(converged.entry.metadata).toEqual({
    seriesStatus: 'ended',
    airDate: '2022-02-18',
    refreshedAt
  });
  const missingDate = reconcileTmdbSeries(
    seriesId,
    {
      ...detail.series,
      metadata: { ...detail.series.metadata, airDate: null }
    },
    undefined,
    [converged.entry]
  );
  expect(missingDate.kind === 'update' && missingDate.entry.metadata.airDate).toBe('2022-02-18');
  const partial = reconcileTmdbSeries(seriesId, detail.series, undefined, [existing]);
  expect(partial.kind === 'update' && partial.entry.metadata.refreshedAt).toBe(
    '2026-01-01T00:00:00.000Z'
  );

  // A different format claiming the same reference must conflict instead of mutating.
  const wrongFormat = catalogEntrySchema.parse({
    id: seriesId,
    format: 'movie',
    title: 'Severance',
    year: 2022,
    poster: null,
    overview: '',
    metadata: { runtime: null },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }]
  });
  expect(
    reconcileTmdbSeries('33333333-3333-4333-8333-333333333333', detail.series, refreshedAt, [
      wrongFormat
    ])
  ).toEqual({ kind: 'conflict' });
});

test('reconcileTmdbSeason converges by deterministic partId and refuses to move claimed references', async () => {
  const seriesId = '11111111-1111-4111-8111-111111111111';
  const season1Id = await partId(seriesId, 'season', 1);
  const season = {
    number: 1,
    title: 'Season 1',
    year: 2022,
    overview: 'Season one',
    poster: null,
    airDate: '2022-02-18',
    episodeCount: 9,
    references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }]
  };

  // New season
  const created = reconcileTmdbSeason(seriesId, season1Id, season, []);
  expect(created.kind).toBe('create');
  if (created.kind !== 'create') throw new Error('expected create');
  expect(catalogEntrySchema.parse(created.entry)).toMatchObject({
    id: season1Id,
    format: 'season',
    metadata: { parentId: seriesId, number: 1, airDate: '2022-02-18', episodeCount: 9 }
  });

  // Converge with existing manual season (no references yet) -> attaches unclaimed reference
  const manualSeason = catalogEntrySchema.parse({
    ...created.entry,
    references: [],
    metadata: { parentId: seriesId, number: 1 }
  });
  const attached = reconcileTmdbSeason(seriesId, season1Id, season, [manualSeason]);
  expect(attached.kind).toBe('update');
  if (attached.kind !== 'update') throw new Error('expected update');
  expect(attached.addedReferences).toEqual(season.references);
  expect(attached.entry.metadata).toEqual({
    parentId: seriesId,
    number: 1,
    airDate: '2022-02-18',
    episodeCount: 9
  });

  // Reference already claimed by another entry -> conflict (never move silently)
  const otherSeason = catalogEntrySchema.parse({
    ...created.entry,
    id: '99999999-9999-4999-8999-999999999999',
    metadata: { parentId: '88888888-8888-4888-8888-888888888888', number: 1 }
  });
  expect(reconcileTmdbSeason(seriesId, season1Id, season, [otherSeason])).toEqual({
    kind: 'conflict'
  });

  // Slot already has a different TMDB season reference -> conflict
  const conflictingSlot = catalogEntrySchema.parse({
    ...created.entry,
    references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '9999' }]
  });
  expect(reconcileTmdbSeason(seriesId, season1Id, season, [conflictingSlot])).toEqual({
    kind: 'conflict'
  });
});

test('tvSeasonDetail parses Specials episodes with airDate, runtime, still poster, and TMDB references', () => {
  const parsed = tvSeasonDetail.parse({
    id: 2000,
    season_number: 0,
    episodes: [
      {
        id: 3002,
        episode_number: 2,
        name: '  Half Loop  ',
        overview: 'Helly trains.',
        air_date: '2022-02-18',
        runtime: 55,
        still_path: '/ep2.jpg'
      },
      {
        id: 3000,
        episode_number: 0,
        name: 'Ignored zero',
        air_date: '2022-02-01',
        runtime: 10
      },
      {
        id: 3001,
        episode_number: 1,
        name: '   ',
        overview: null,
        air_date: 'bad-date',
        runtime: -5,
        still_path: '/../bad.jpg'
      },
      {
        id: 30029,
        episode_number: 2,
        name: 'Duplicate episode 2',
        air_date: '2022-02-18',
        runtime: 40
      }
    ]
  });

  expect(parsed).toEqual({
    seasonId: 2000,
    seasonNumber: 0,
    episodes: [
      {
        number: 1,
        title: 'Episode 1',
        year: null,
        overview: '',
        poster: null,
        runtime: null,
        airDate: null,
        references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3001' }]
      },
      {
        number: 2,
        title: 'Half Loop',
        year: 2022,
        overview: 'Helly trains.',
        poster: 'https://image.tmdb.org/t/p/w500/ep2.jpg',
        runtime: 55,
        airDate: '2022-02-18',
        references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3002' }]
      }
    ]
  });
});

test('rejects a TMDB season claiming the same episode in two slots', () => {
  expect(
    tvSeasonDetail.safeParse({
      id: 2001,
      season_number: 1,
      episodes: [
        { id: 3001, episode_number: 1 },
        { id: 3001, episode_number: 2 }
      ]
    }).success
  ).toBe(false);
});

test('reconcileTmdbEpisode converges by deterministic partId and rejects claimed reference conflicts', async () => {
  const seriesId = '11111111-1111-4111-8111-111111111111';
  const season1Id = await partId(seriesId, 'season', 1);
  const ep1Id = await partId(season1Id, 'episode', 1);
  const ep = {
    number: 1,
    title: 'Good News About Hell',
    year: 2022,
    overview: 'Mark gets promoted.',
    poster: 'https://image.tmdb.org/t/p/w500/ep1.jpg',
    runtime: 57,
    airDate: '2022-02-18',
    references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3001' }]
  };

  const created = reconcileTmdbEpisode(season1Id, ep1Id, ep, []);
  expect(created.kind).toBe('create');
  if (created.kind !== 'create') throw new Error('expected create');
  expect(catalogEntrySchema.parse(created.entry)).toMatchObject({
    id: ep1Id,
    format: 'episode',
    metadata: { parentId: season1Id, number: 1, runtime: 57, airDate: '2022-02-18' }
  });

  // Converge with manual episode (no references yet) -> attaches unclaimed reference and fills metadata.
  const manualEp = catalogEntrySchema.parse({
    ...created.entry,
    title: 'Ep 1',
    references: [],
    metadata: { parentId: season1Id, number: 1, runtime: null, airDate: null }
  });
  const attached = reconcileTmdbEpisode(season1Id, ep1Id, ep, [manualEp]);
  expect(attached.kind).toBe('update');
  if (attached.kind !== 'update') throw new Error('expected update');
  expect(attached.addedReferences).toEqual(ep.references);
  expect(attached.entry.metadata).toEqual({
    parentId: season1Id,
    number: 1,
    runtime: 57,
    airDate: '2022-02-18'
  });

  // Reference claimed by another episode -> conflict.
  const otherEp = catalogEntrySchema.parse({
    ...created.entry,
    id: '99999999-9999-4999-8999-999999999999',
    metadata: { parentId: '88888888-8888-4888-8888-888888888888', number: 1 }
  });
  expect(reconcileTmdbEpisode(season1Id, ep1Id, ep, [otherEp])).toEqual({ kind: 'conflict' });

  // Slot already has a different TMDB episode reference -> conflict.
  const conflictingSlot = catalogEntrySchema.parse({
    ...created.entry,
    references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '9999' }]
  });
  expect(reconcileTmdbEpisode(season1Id, ep1Id, ep, [conflictingSlot])).toEqual({
    kind: 'conflict'
  });
});
