import { test, expect } from 'bun:test';
import { catalogCandidateSchema, type CatalogEntry } from '../src/lib/catalog';
import {
  changeStatus,
  queuePosition,
  reorderQueue,
  reorderLibraryQueue,
  selectQueue,
  sortQueue,
  trackEntry,
  trackingSchema,
  libraryEntrySchema,
  validateProgress,
  statusLabels,
  progressEquals,
  groupLibrary,
  markEpisodeUnwatched,
  markEpisodeWatched,
  watchEpisodeAgain,
  type LibraryEntry,
  type Progress,
  type TrackingStatus
} from '../src/lib/tracking';
import {
  changeLegacyMovieStatus,
  fromMovie,
  fromMovieEntry,
  movieSchema,
  newMovie
} from '../src/lib/movie';
import { film } from '../src/lib/server/tmdb';
import {
  hasActiveChildren,
  seasonEpisodesLoaded,
  seriesRollup,
  isReleased,
  isTmdbSeason,
  releasedSeasonEpisodes,
  sortParts,
  tmdbSeriesId
} from '../src/lib/tv';

const create = (position = 1) =>
  newMovie(
    { title: 'Alien', year: 1979, tmdbId: null, poster: null, overview: '', runtime: 117 },
    position
  );

const catalogMovie = (overrides: Partial<Parameters<typeof fromMovieEntry>[0]> = {}) =>
  fromMovieEntry({
    id: '86f00a57-c672-4cf2-85b3-4b2f14651e6c',
    title: 'Perfect Blue',
    year: 1997,
    tmdbId: 42,
    poster: 'https://image.tmdb.org/t/p/w500/perfect_blue.jpg',
    overview: 'A singer becomes an actor.',
    runtime: 81,
    ...overrides
  });

function catalogFields(id: number, title: string) {
  return {
    id: `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title,
    year: null,
    poster: null,
    overview: '',
    classifications: [],
    references: []
  };
}

const anime = {
  ...catalogFields(1, 'Anime'),
  format: 'series',
  metadata: {},
  classifications: ['anime']
} satisfies CatalogEntry;
const season = {
  ...catalogFields(2, 'Season'),
  format: 'season',
  metadata: { parentId: anime.id, number: 1 }
} satisfies CatalogEntry;
const episode = {
  ...catalogFields(3, 'Episode'),
  format: 'episode',
  metadata: { parentId: season.id, number: 1, runtime: 24 }
} satisfies CatalogEntry;
const comics = {
  ...catalogFields(4, 'Comics'),
  format: 'series',
  metadata: {}
} satisfies CatalogEntry;
const volume = {
  ...catalogFields(5, 'Volume'),
  format: 'volume',
  metadata: { parentId: comics.id, number: 1, pages: 80 }
} satisfies CatalogEntry;
const chapter = {
  ...catalogFields(6, 'Chapter'),
  format: 'chapter',
  metadata: { parentId: comics.id, number: 1, volumeId: volume.id, pages: 25 }
} satisfies CatalogEntry;
const issue = {
  ...catalogFields(7, 'Issue'),
  format: 'issue',
  metadata: { parentId: comics.id, number: 1, volumeId: volume.id, pages: null }
} satisfies CatalogEntry;

test('series roll-up orders released regular episodes and excludes specials and unrelated entries', () => {
  const show = { ...anime, metadata: { seriesStatus: 'ongoing' as const } };
  const s1 = { ...season, metadata: { ...season.metadata, episodeCount: 2 } };
  const s2 = {
    ...season,
    id: catalogFields(10, '').id,
    metadata: { parentId: show.id, number: 2, episodeCount: 2 }
  };
  const specials = {
    ...season,
    id: catalogFields(11, '').id,
    metadata: { parentId: show.id, number: 0, episodeCount: 1 }
  };
  const ep = (id: number, parentId: string, number: number, airDate?: string | null) => ({
    ...episode,
    id: catalogFields(id, '').id,
    metadata: { parentId, number, airDate }
  });
  const first = ep(12, s1.id, 1, null);
  const second = ep(13, s1.id, 2, '2026-01-01');
  const third = ep(14, s2.id, 1, '2026-01-02');
  const future = ep(15, s2.id, 2, '2026-02-01');
  const special = ep(16, specials.id, 1);
  const watched = (entry: CatalogEntry) => {
    const item = trackEntry(entry, 1);
    item.tracking.status = 'completed';
    return item;
  };
  const catalog = [show, s2, third, future, specials, special, s1, second, first];
  const later = watched(third);
  expect(seriesRollup(show, catalog, [later, watched(special)], '2026-01-02')).toEqual({
    watched: 1,
    total: 3,
    next: first,
    status: 'in-progress',
    allWatched: false,
    complete: true
  });
  const all = [watched(first), watched(second), later];
  expect(seriesRollup(show, catalog, all, '2026-01-02')).toEqual({
    watched: 3,
    total: 3,
    next: null,
    status: 'caught-up',
    allWatched: false,
    complete: true
  });
  expect(seriesRollup(show, catalog, all, '2026-02-01')).toMatchObject({
    watched: 3,
    total: 4,
    next: future,
    status: 'in-progress'
  });
  expect(
    seriesRollup({ ...show, metadata: { seriesStatus: 'ended' } }, catalog, all, '2026-01-02')
      .allWatched
  ).toBe(false);
});

test('series roll-up requires complete released metadata and respects explicit parent status', () => {
  const show = { ...anime, metadata: { seriesStatus: 'ended' as const } };
  const s = { ...season, metadata: { ...season.metadata, episodeCount: 2 } };
  const first = { ...episode, metadata: { ...episode.metadata, airDate: null } };
  const item = trackEntry(first, 1);
  item.tracking.status = 'completed';
  const parent = trackEntry(show, 2);
  const catalog = [show, s, first];
  expect(seriesRollup(show, catalog, [item], '2026-01-01')).toEqual({
    watched: 1,
    total: 2,
    next: null,
    status: 'in-progress',
    allWatched: false,
    complete: false
  });
  const second = {
    ...first,
    id: catalogFields(20, '').id,
    metadata: { ...first.metadata, number: 2 }
  };
  const other = trackEntry(second, 1);
  other.tracking.status = 'completed';
  for (const status of ['on-hold', 'dropped', 'completed'] as const) {
    parent.tracking.status = status;
    expect(
      seriesRollup(show, [...catalog, second], [item, other, parent], '2026-01-01')
    ).toMatchObject({
      status,
      allWatched: true,
      complete: true
    });
  }
  expect(
    seriesRollup(
      { ...show, metadata: { seriesStatus: 'canceled' } },
      [...catalog, second],
      [item, other],
      '2026-01-01'
    ).allWatched
  ).toBe(true);
  expect(seriesRollup(show, [show], [], '2026-01-01')).toMatchObject({
    total: 0,
    status: null,
    complete: false,
    allWatched: false
  });
});

test('series roll-up handles partial imports, future seasons, and in-progress tracking', () => {
  const show = { ...anime, metadata: { seriesStatus: 'ongoing' as const } };
  const s = {
    ...season,
    references: [{ provider: 'tmdb' as const, mediaType: 'tv-season' as const, externalId: '1' }],
    metadata: { ...season.metadata, episodeCount: 2, loadedEpisodeNumbers: [1, 2] }
  };
  const first = {
    ...episode,
    references: [{ provider: 'tmdb' as const, mediaType: 'tv-episode' as const, externalId: '1' }]
  };
  const futureSeason = {
    ...season,
    id: catalogFields(21, '').id,
    metadata: { parentId: show.id, number: 2, airDate: '2026-02-01', episodeCount: 10 }
  };
  const item = trackEntry(first, 1);
  item.tracking.status = 'in-progress';
  const parent = trackEntry(show, 2);
  parent.tracking.status = 'queued';
  expect(
    seriesRollup(show, [show, s, first, futureSeason], [item, parent], '2026-01-01')
  ).toMatchObject({
    watched: 0,
    total: 2,
    next: first,
    status: 'in-progress',
    complete: false
  });
  // Untracking an episode (deleted: true) keeps its consumption in series roll-up;
  // unwatching it reverts the derived status back to the parent's explicit status.
  item.tracking.deleted = true;
  expect(
    seriesRollup(show, [show, s, first, futureSeason], [item, parent], '2026-01-01').status
  ).toBe('in-progress');
  item.tracking.status = 'backlog';
  expect(
    seriesRollup(show, [show, s, first, futureSeason], [item, parent], '2026-01-01').status
  ).toBe('queued');
  // Untracking the parent series drops its explicit status override while preserving episode counts.
  item.tracking.status = 'completed';
  const untrackedParent = {
    ...parent,
    tracking: { ...parent.tracking, status: 'on-hold' as const, deleted: true }
  };
  expect(
    seriesRollup(show, [show, s, first, futureSeason], [item, untrackedParent], '2026-01-01')
  ).toMatchObject({ watched: 1, total: 2, status: 'in-progress' });

  const missingMarker = {
    ...s,
    metadata: { ...s.metadata, episodeCount: 1, loadedEpisodeNumbers: undefined }
  };
  expect(seriesRollup(show, [show, missingMarker, first], [], '2026-01-01').complete).toBe(false);
  const imported = {
    ...s,
    metadata: { ...s.metadata, episodeCount: 1, loadedEpisodeNumbers: [1] }
  };
  item.tracking.deleted = false;
  item.tracking.status = 'completed';
  expect(
    seriesRollup(show, [show, imported, first, futureSeason], [item], '2026-01-01')
  ).toMatchObject({
    watched: 1,
    total: 1,
    status: 'caught-up',
    complete: true
  });
  const futureSeasonEpisode = {
    ...first,
    id: catalogFields(22, '').id,
    metadata: { parentId: futureSeason.id, number: 1, airDate: null }
  };
  expect(
    seriesRollup(
      show,
      [show, imported, first, futureSeason, futureSeasonEpisode],
      [item],
      '2026-01-01'
    )
  ).toMatchObject({
    watched: 1,
    total: 2,
    next: futureSeasonEpisode,
    status: 'in-progress',
    complete: true
  });
});

test('hasActiveChildren detects completed or in-progress parts across series, seasons, and volumes', () => {
  const specials = {
    ...season,
    id: catalogFields(30, 'Specials').id,
    metadata: { parentId: anime.id, number: 0 }
  };
  const specialEp = {
    ...episode,
    id: catalogFields(31, 'Special 1').id,
    metadata: { parentId: specials.id, number: 1 }
  };
  const catalog = [anime, season, episode, specials, specialEp, comics, volume, chapter, issue];
  const statuses = new Map<string, TrackingStatus>();
  const statusOf = (id: string) => statuses.get(id);

  expect(hasActiveChildren(anime, catalog, statusOf)).toBe(false);
  expect(hasActiveChildren(season, catalog, statusOf)).toBe(false);
  expect(hasActiveChildren(comics, catalog, statusOf)).toBe(false);
  expect(hasActiveChildren(volume, catalog, statusOf)).toBe(false);

  // Specials do not mark a TV series active.
  statuses.set(specialEp.id, 'completed');
  expect(hasActiveChildren(anime, catalog, statusOf)).toBe(false);
  expect(hasActiveChildren(specials, catalog, statusOf)).toBe(true);

  // Regular episode marks both its season and parent series active.
  statuses.set(episode.id, 'in-progress');
  expect(hasActiveChildren(season, catalog, statusOf)).toBe(true);
  expect(hasActiveChildren(anime, catalog, statusOf)).toBe(true);

  // Unmarking returns to false.
  statuses.set(episode.id, 'backlog');
  expect(hasActiveChildren(anime, catalog, statusOf)).toBe(false);

  // Non-TV child chapter marks both volume and parent series active.
  statuses.set(chapter.id, 'completed');
  expect(hasActiveChildren(volume, catalog, statusOf)).toBe(true);
  expect(hasActiveChildren(comics, catalog, statusOf)).toBe(true);
});

test('unknown series status is caught up when all released episodes are watched', () => {
  const s = { ...season, metadata: { ...season.metadata, episodeCount: 1 } };
  const watched = trackEntry(episode, 1);
  watched.tracking.status = 'completed';
  for (const metadata of [{ seriesStatus: 'unknown' as const }, {}]) {
    const show = { ...anime, metadata };
    expect(seriesRollup(show, [show, s, episode], [watched], '2026-01-01').status).toBe(
      'caught-up'
    );
  }
});

test('incomplete released seasons block uncertain next episodes in canonical order', () => {
  const show = { ...anime, metadata: { seriesStatus: 'ongoing' as const } };
  const incomplete = { ...season, metadata: { ...season.metadata, episodeCount: 2 } };
  const laterSeason = {
    ...season,
    id: catalogFields(30, '').id,
    metadata: { parentId: show.id, number: 2, episodeCount: 1 }
  };
  const laterEpisode = {
    ...episode,
    id: catalogFields(31, '').id,
    metadata: { ...episode.metadata, parentId: laterSeason.id }
  };
  const catalog = [show, laterSeason, laterEpisode, incomplete, episode];
  const watched = trackEntry(episode, 1);
  watched.tracking.status = 'completed';
  expect(seriesRollup(show, catalog, [watched], '2026-01-01').next).toBeNull();
  expect(seriesRollup(show, catalog, [], '2026-01-01').next).toEqual(episode);
  const third = { ...episode, metadata: { ...episode.metadata, number: 3 } };
  expect(seriesRollup(show, [show, incomplete, third], [], '2026-01-01').next).toBeNull();

  const completeFirst = { ...incomplete, metadata: { ...incomplete.metadata, episodeCount: 1 } };
  const incompleteLater = {
    ...laterSeason,
    metadata: { ...laterSeason.metadata, episodeCount: 2 }
  };
  expect(
    seriesRollup(
      show,
      [show, incompleteLater, laterEpisode, completeFirst, episode],
      [],
      '2026-01-01'
    ).next
  ).toEqual(episode);

  const futureFirst = {
    ...incomplete,
    metadata: { ...incomplete.metadata, airDate: '2026-02-01' }
  };
  expect(
    seriesRollup(show, [show, futureFirst, laterSeason, laterEpisode], [], '2026-01-01').next
  ).toEqual(laterEpisode);
});

test('resuming preserves progress, rewatching preserves completed history', () => {
  const movie = create();
  movie.progress = 22;
  changeLegacyMovieStatus(movie, 'watching', '2026-01-01');
  changeLegacyMovieStatus(movie, 'on-hold', '2026-01-01');
  changeLegacyMovieStatus(movie, 'watching', '2026-01-02');
  expect(movie.progress).toBe(22);
  changeLegacyMovieStatus(movie, 'completed', '2026-01-03');
  expect(movie.progress).toBe(117);
  changeLegacyMovieStatus(movie, 'watching', '2026-01-04');
  expect(movie.progress).toBe(0);
  expect(movie.history).toEqual([
    { started: '2026-01-01', finished: '2026-01-03' },
    { started: '2026-01-04', finished: null }
  ]);
});

test('only half-step ratings in range and chronological viewings are accepted', () => {
  for (const rating of [null, 1, 5.5, 10])
    expect(movieSchema.safeParse({ ...create(), rating }).success).toBe(true);
  for (const rating of [0.5, 4.3, 10.5])
    expect(movieSchema.safeParse({ ...create(), rating }).success).toBe(false);
  expect(
    movieSchema.safeParse({
      ...create(),
      history: [{ started: '2026-03-01', finished: '2026-02-01' }]
    }).success
  ).toBe(false);
});

test('schema enforces progress <= runtime, bounded history, and UTC updatedAt', () => {
  expect(movieSchema.safeParse({ ...create(), progress: 118 }).success).toBe(false);
  expect(movieSchema.safeParse({ ...create(), progress: 117 }).success).toBe(true);
  expect(movieSchema.safeParse({ ...create(), runtime: null, progress: 500 }).success).toBe(true);
  expect(
    movieSchema.safeParse({ ...create(), updatedAt: '2026-01-01T00:00:00+02:00' }).success
  ).toBe(false);
  const tooMany = Array.from({ length: 1001 }, () => ({
    started: '2026-01-01',
    finished: '2026-01-01'
  }));
  expect(movieSchema.safeParse({ ...create(), history: tooMany }).success).toBe(false);
});

test('moving through a queue inserts between neighbours or beyond the ends', () => {
  const queue = [1, 3, 5].map(create);
  expect(queuePosition(queue, 0, 1)).toBe(4);
  expect(queuePosition(queue, 2, -1)).toBe(2);
  expect(queuePosition(queue, 1, -1)).toBeLessThan(1);
  expect(queuePosition(queue, 1, 1)).toBeGreaterThan(5);
});

test('reorderQueue rebalances tied or precision-exhausted queue orders', () => {
  const tied = [1, 1, 1].map(create);
  const updates = reorderQueue(tied, 0, 1);
  expect(updates.length).toBe(3);
  const map = new Map(updates.map((m) => [m.id, m]));
  const after = sortQueue(tied.map((m) => map.get(m.id) ?? m));
  expect(after.map((m) => m.id)).toEqual([tied[1].id, tied[0].id, tied[2].id]);

  const tight = [1, 1 + Number.EPSILON, 1 + 2 * Number.EPSILON].map(create);
  const tightUpdates = reorderQueue(tight, 0, 1);
  const tightMap = new Map(tightUpdates.map((m) => [m.id, m]));
  const tightAfter = sortQueue(tight.map((m) => tightMap.get(m.id) ?? m));
  expect(tightAfter.map((m) => m.id)).toEqual([tight[1].id, tight[0].id, tight[2].id]);
});

test('TMDB film schema sanitizes malformed metadata into a valid catalog candidate', () => {
  const candidate = film.parse({
    id: 550,
    title: '  Fight Club  ',
    release_date: '1700-01-01',
    overview: 'Rule one',
    poster_path: '/bad path with spaces.jpg',
    runtime: -10
  });
  expect(candidate).toEqual({
    format: 'movie',
    title: 'Fight Club',
    year: null,
    overview: 'Rule one',
    metadata: { runtime: null, releaseDate: '1700-01-01' },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '550' }],
    poster: null
  });
  expect(catalogCandidateSchema.safeParse(candidate).success).toBe(true);
  expect(
    libraryEntrySchema.safeParse(trackEntry({ ...candidate, id: crypto.randomUUID() }, 1)).success
  ).toBe(true);
});

test('adding to the Catalog creates no Tracking and users track the same UUID independently', () => {
  const shared = catalogMovie();
  expect('status' in shared).toBe(false);
  expect('progress' in shared).toBe(false);
  expect('queueOrder' in shared).toBe(false);

  const first = trackEntry(shared, 100, '2026-01-01T00:00:00.000Z');
  const second = trackEntry(shared, 200, '2026-01-02T00:00:00.000Z');
  expect(first.tracking).toEqual({
    entryId: shared.id,
    version: 0,
    deleted: false,
    hidden: false,
    status: 'backlog',
    priority: 'normal',
    rating: null,
    favourite: false,
    review: '',
    tags: [],
    progress: { format: 'movie', minutes: 0 },
    queueOrder: 100,
    history: [],
    updatedAt: '2026-01-01T00:00:00.000Z'
  });

  changeStatus(first, 'in-progress', '2026-01-03');
  first.tracking.progress = { format: 'movie', minutes: 35 };
  first.tracking.priority = 'urgent';
  first.tracking.rating = 9.5;
  first.tracking.favourite = true;
  first.tracking.review = 'Unsettling';
  first.tracking.tags.push('thriller');
  first.tracking.queueOrder = 50;

  changeStatus(second, 'queued', '2026-01-04');
  second.tracking.priority = 'low';
  second.tracking.rating = 7;
  second.tracking.review = 'Watch soon';
  second.tracking.tags.push('anime');
  second.tracking.queueOrder = 500;

  expect(libraryEntrySchema.safeParse(first).success).toBe(true);
  expect(libraryEntrySchema.safeParse(second).success).toBe(true);
  expect(first.entry.id).toBe(shared.id);
  expect(second.entry.id).toBe(shared.id);
  expect(second.tracking).toMatchObject({
    status: 'queued',
    progress: { format: 'movie', minutes: 0 },
    history: [],
    priority: 'low',
    rating: 7,
    favourite: false,
    review: 'Watch soon',
    tags: ['anime'],
    queueOrder: 500
  });
  expect(first.tracking.tags).toEqual(['thriller']);
  expect(shared.classifications).toEqual([]);
});

test('generalized statuses map #37 watching to in-progress without changing history or timestamps', () => {
  const legacyStatuses: TrackingStatus[] = [
    'backlog',
    'queued',
    'in-progress',
    'on-hold',
    'dropped',
    'completed'
  ];
  const base = trackEntry(catalogMovie(), 10, '2026-01-01T00:00:00.000Z').tracking;
  for (const status of legacyStatuses) {
    expect(trackingSchema.safeParse({ ...base, status }).success).toBe(true);
  }
  expect(trackingSchema.safeParse({ ...base, status: 'watching' }).success).toBe(false);
  expect(statusLabels('movie')).toMatchObject({
    backlog: 'Backlog',
    queued: 'Queued',
    'in-progress': 'Watching',
    'on-hold': 'On hold',
    dropped: 'Dropped',
    completed: 'Watched'
  });

  const legacy = {
    ...create(512),
    id: '86f00a57-c672-4cf2-85b3-4b2f14651e6c',
    tmdbId: 42,
    version: 3,
    status: 'watching' as const,
    priority: 'high' as const,
    rating: 8.5,
    favourite: true,
    notes: 'Halfway through',
    tags: ['sci-fi', 'classic'],
    progress: 45,
    history: [{ started: '2026-01-10', finished: null }],
    updatedAt: '2026-01-10T12:34:56.000Z'
  };

  const converted = fromMovie(legacy);
  expect(converted.tracking.review).toBe('');
  expect(converted).toEqual({
    entry: fromMovieEntry({
      id: legacy.id,
      title: legacy.title,
      year: legacy.year,
      tmdbId: legacy.tmdbId,
      poster: legacy.poster,
      overview: legacy.overview,
      runtime: legacy.runtime
    }),
    tracking: {
      entryId: legacy.id,
      version: 3,
      deleted: false,
      hidden: false,
      status: 'in-progress',
      priority: 'high',
      rating: 8.5,
      favourite: true,
      review: '',
      tags: ['sci-fi', 'classic'],
      progress: { format: 'movie', minutes: 45 },
      queueOrder: 512,
      history: [{ started: '2026-01-10', finished: null }],
      updatedAt: '2026-01-10T12:34:56.000Z'
    }
  });

  converted.tracking.tags.push('mutated');
  converted.tracking.history[0].finished = '2026-01-11';
  expect(legacy.tags).toEqual(['sci-fi', 'classic']);
  expect(legacy.history).toEqual([{ started: '2026-01-10', finished: null }]);

  const deleted = fromMovie({ ...legacy, deleted: true });
  expect(deleted.tracking.deleted).toBe(true);
  expect(deleted.tracking.updatedAt).toBe(legacy.updatedAt);
});

test('LibraryEntry status transitions preserve movie completion, rewatch resets and history', () => {
  const item = trackEntry(catalogMovie({ runtime: 117 }), 1, '2026-01-01T00:00:00.000Z');
  item.tracking.progress = { format: 'movie', minutes: 22 };

  changeStatus(item, 'in-progress', '2026-01-01');
  changeStatus(item, 'on-hold', '2026-01-01');
  changeStatus(item, 'in-progress', '2026-01-02');
  expect(item.tracking.progress).toEqual({ format: 'movie', minutes: 22 });

  changeStatus(item, 'completed', '2026-01-03');
  expect(item.tracking.progress).toEqual({ format: 'movie', minutes: 117 });

  const snapshot = structuredClone(item);
  changeStatus(item, 'completed', '2026-01-04');
  expect(item).toEqual(snapshot);

  changeStatus(item, 'in-progress', '2026-01-05');
  expect(item.tracking.progress).toEqual({ format: 'movie', minutes: 0 });
  expect(item.tracking.history).toEqual([
    { started: '2026-01-01', finished: '2026-01-03' },
    { started: '2026-01-05', finished: null }
  ]);

  const unknownRuntime = trackEntry(
    catalogMovie({ id: '916102e9-21f4-4a49-a026-6a61bf6d0402', runtime: null }),
    2,
    '2026-01-01T00:00:00.000Z'
  );
  unknownRuntime.tracking.progress = { format: 'movie', minutes: 42 };
  changeStatus(unknownRuntime, 'completed', '2026-01-06');
  expect(unknownRuntime.tracking.progress).toEqual({ format: 'movie', minutes: 42 });
  expect(unknownRuntime.tracking.history).toEqual([{ started: null, finished: '2026-01-06' }]);
});

test('validates movie progress against authoritative runtime and rejects invalid or wrong-format payloads', () => {
  const item = trackEntry(catalogMovie({ runtime: 81 }), 1, '2026-01-01T00:00:00.000Z');
  const unknownRuntime = trackEntry(
    catalogMovie({ id: '916102e9-21f4-4a49-a026-6a61bf6d0402', runtime: null }),
    2,
    '2026-01-01T00:00:00.000Z'
  );

  expect(
    libraryEntrySchema.safeParse({
      ...item,
      tracking: { ...item.tracking, progress: { format: 'movie', minutes: 81 } }
    }).success
  ).toBe(true);
  expect(
    libraryEntrySchema.safeParse({
      ...item,
      tracking: { ...item.tracking, progress: { format: 'movie', minutes: 82 } }
    }).success
  ).toBe(false);
  expect(
    libraryEntrySchema.safeParse({
      ...unknownRuntime,
      tracking: { ...unknownRuntime.tracking, progress: { format: 'movie', minutes: 500 } }
    }).success
  ).toBe(true);

  for (const rating of [null, 1, 5.5, 10]) {
    expect(
      libraryEntrySchema.safeParse({
        ...item,
        tracking: { ...item.tracking, rating }
      }).success
    ).toBe(true);
  }
  for (const trackingOverrides of [
    { entryId: 'aa5eb213-29c4-418a-9581-40872010b33a' },
    { rating: 0.5 },
    { rating: 4.3 },
    { rating: 10.5 },
    { history: [{ started: '2026-03-01', finished: '2026-02-01' }] },
    {
      history: Array.from({ length: 1001 }, () => ({
        started: '2026-01-01',
        finished: '2026-01-01'
      }))
    },
    { updatedAt: '2026-01-01T00:00:00+02:00' },
    { progress: 40 },
    { progress: { minutes: 40 } },
    { progress: { format: 'movie', minutes: -1 } },
    { progress: { format: 'movie', minutes: 12.5 } },
    { progress: { format: 'movie', minutes: 2147483648 } },
    { progress: { format: 'movie', minutes: 40, episodes: 1 } },
    { progress: { format: 'tv', episodes: 3 } },
    { extra: true }
  ]) {
    expect(
      libraryEntrySchema.safeParse({
        ...item,
        tracking: { ...item.tracking, ...trackingOverrides }
      }).success
    ).toBe(false);
  }

  expect(validateProgress({ format: 'movie', minutes: 10 }, anime)).toBe(
    'Progress format does not match Catalog entry format.'
  );
  expect(validateProgress({ format: 'tv', episodes: 3 }, item.entry)).toBe(
    'Progress format does not match Catalog entry format.'
  );
  expect(validateProgress({ format: 'series', episodes: 3 }, anime)).not.toBeNull();
  expect(validateProgress({ format: 'movie', minutes: 82 }, item.entry)).toBe(
    'Progress exceeds runtime.'
  );
  expect(validateProgress({ format: 'movie', minutes: 81 }, item.entry)).toBeNull();
  const upperId = item.entry.id.toUpperCase();
  expect(
    libraryEntrySchema.parse({
      entry: { ...item.entry, id: upperId },
      tracking: { ...item.tracking, entryId: upperId }
    })
  ).toEqual(item);

  expect(progressEquals({ format: 'movie', minutes: 20 }, { format: 'movie', minutes: 20 })).toBe(
    true
  );
  expect(progressEquals({ format: 'movie', minutes: 20 }, { format: 'movie', minutes: 21 })).toBe(
    false
  );
});

test('part progress uses strict per-format units and Catalog bounds only', () => {
  const unknownRuntime = { ...episode, metadata: { parentId: season.id, number: 2 } };
  const cases: [CatalogEntry, unknown, boolean][] = [
    [episode, { format: 'episode', minutes: 24 }, true],
    [episode, { format: 'episode', minutes: 25 }, false],
    [episode, { format: 'episode', minutes: 3.5 }, false],
    [episode, { format: 'movie', minutes: 12 }, false],
    [unknownRuntime, { format: 'episode', minutes: 50 }, true],
    [volume, { format: 'volume', pages: 80 }, true],
    [volume, { format: 'volume', pages: 81 }, false],
    [chapter, { format: 'chapter', pages: 26 }, false],
    [chapter, { format: 'chapter', pages: -1 }, false],
    [chapter, { format: 'chapter', pages: 4, minutes: 4 }, false],
    [issue, { format: 'issue', pages: 100 }, true],
    [issue, { format: 'issue', pages: 0.5 }, false],
    [anime, { format: 'series', percentage: 0.5 }, true],
    [anime, { format: 'series', percentage: -0.5 }, false],
    [season, { format: 'season', percentage: 100 }, true],
    [season, { format: 'season', percentage: 100.5 }, false],
    [season, { format: 'season', pages: 4 }, false]
  ];

  for (const [entry, progress, valid] of cases) {
    expect(validateProgress(progress, entry) === null).toBe(valid);
    const item = trackEntry(entry, 1);
    expect(
      libraryEntrySchema.safeParse({ ...item, tracking: { ...item.tracking, progress } }).success
    ).toBe(valid);
  }

  expect(progressEquals({ format: 'episode', minutes: 24 }, { format: 'movie', minutes: 24 })).toBe(
    false
  );
  expect(progressEquals({ format: 'chapter', pages: 4 }, { format: 'chapter', pages: 4 })).toBe(
    true
  );
  expect(progressEquals({ format: 'chapter', pages: 4 }, { format: 'chapter', pages: 5 })).toBe(
    false
  );
  expect(
    progressEquals({ format: 'series', percentage: 30 }, { format: 'series', percentage: 31 })
  ).toBe(false);
});

test('each part completes at its own known bound and restarting resets its progress', () => {
  const cases: [CatalogEntry, Progress, Progress, Progress][] = [
    [
      anime,
      { format: 'series', percentage: 0 },
      { format: 'series', percentage: 10 },
      { format: 'series', percentage: 100 }
    ],
    [
      season,
      { format: 'season', percentage: 0 },
      { format: 'season', percentage: 25 },
      { format: 'season', percentage: 100 }
    ],
    [
      episode,
      { format: 'episode', minutes: 0 },
      { format: 'episode', minutes: 10 },
      { format: 'episode', minutes: 24 }
    ],
    [
      volume,
      { format: 'volume', pages: 0 },
      { format: 'volume', pages: 10 },
      { format: 'volume', pages: 80 }
    ],
    [
      chapter,
      { format: 'chapter', pages: 0 },
      { format: 'chapter', pages: 10 },
      { format: 'chapter', pages: 25 }
    ],
    [
      issue,
      { format: 'issue', pages: 0 },
      { format: 'issue', pages: 10 },
      { format: 'issue', pages: 10 }
    ]
  ];

  for (const [entry, initial, current, completed] of cases) {
    const item = trackEntry(entry, 1);
    expect(item.tracking.progress).toEqual(initial);
    changeStatus(item, 'in-progress', '2026-02-01');
    item.tracking.progress = current;
    changeStatus(item, 'on-hold', '2026-02-02');
    changeStatus(item, 'in-progress', '2026-02-03');
    expect(item.tracking.progress).toEqual(current);
    changeStatus(item, 'completed', '2026-02-04');
    expect(item.tracking.status).toBe('completed');
    expect(item.tracking.progress).toEqual(completed);
    changeStatus(item, 'in-progress', '2026-02-05');
    expect(item.tracking.progress).toEqual(initial);
    expect(item.tracking.history).toEqual([
      { started: '2026-02-01', finished: '2026-02-04' },
      { started: '2026-02-05', finished: null }
    ]);
  }
});

test('Library groups an episode under its untracked series even when its season is untracked', () => {
  const watched = trackEntry(episode, 1);
  expect(groupLibrary([watched], [season, anime])).toEqual([{ root: anime, items: [watched] }]);
  expect(groupLibrary([watched], [season])).toEqual([{ root: season, items: [watched] }]);
});

test('Library groups with a catalog map and aliases without including deleted entries', () => {
  const watched = trackEntry(episode, 1);
  const removed = trackEntry(season, 2);
  removed.tracking.deleted = true;
  const catalog = new Map([anime, season, episode].map((entry) => [entry.id, entry]));
  const aliases = new Map([[episode.id, season.id]]);
  expect(groupLibrary([watched, removed, watched], catalog, aliases)).toEqual([
    { root: anime, items: [watched] }
  ]);
});

test('Queue ties use UUID order and preserve identical IDs', () => {
  const first = { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', queueOrder: 1, label: 'first' };
  const second = { ...first, label: 'second' };
  const earlier = { id: '11111111-1111-4111-8111-111111111111', queueOrder: 1, label: 'earlier' };
  expect(sortQueue([first, second, earlier])).toEqual([earlier, first, second]);
});

test('Library groups both hierarchies in input order without changing or duplicating Tracking', () => {
  const watched = trackEntry(episode, 1);
  const collected = trackEntry(chapter, 2);
  const movie = trackEntry(catalogMovie(), 3);
  const trackedSeason = trackEntry(season, 4);
  const trackedVolume = trackEntry(volume, 5);
  const trackedSeries = trackEntry(anime, 6);
  const removed = trackEntry(issue, 7);

  trackedSeason.tracking.status = 'on-hold';
  trackedSeason.tracking.progress = { format: 'season', percentage: 42.5 };
  trackedVolume.tracking.status = 'in-progress';
  trackedVolume.tracking.progress = { format: 'volume', pages: 50 };
  trackedSeries.tracking.rating = 9;
  removed.tracking.deleted = true;

  const parents = [trackedSeason, trackedVolume, trackedSeries];
  const original = structuredClone(parents);
  changeStatus(watched, 'completed', '2026-02-04');
  changeStatus(collected, 'completed', '2026-02-04');
  const groups = groupLibrary(
    [watched, collected, movie, trackedSeason, collected, trackedVolume, trackedSeries, removed],
    [comics, volume, chapter, anime, season, episode]
  );
  expect(groups).toEqual([
    { root: anime, items: [watched, trackedSeason, trackedSeries] },
    { root: comics, items: [collected, trackedVolume] },
    { root: movie.entry, items: [movie] }
  ]);
  expect(groups[0].items[1]).toBe(trackedSeason);
  expect(groups[1].items[1]).toBe(trackedVolume);
  expect(parents).toEqual(original);
});

test('Library keeps standalone parts without inventing parents or following supplemental volumes', () => {
  const watched = trackEntry(episode, 1);
  const collected = trackEntry(chapter, 2);
  expect(groupLibrary([watched, collected], [anime, volume])).toEqual([
    { root: watched.entry, items: [watched] },
    { root: collected.entry, items: [collected] }
  ]);
});

test('one manual Queue handles mixed formats, active-only participation, filtering and overlapping classifications', () => {
  const animeMovie: LibraryEntry = {
    entry: {
      ...catalogMovie({ id: '11111111-1111-4111-8111-111111111111' }),
      classifications: ['anime', 'award-winner']
    },
    tracking: {
      ...trackEntry(
        catalogMovie({ id: '11111111-1111-4111-8111-111111111111' }),
        10,
        '2026-01-01T00:00:00.000Z'
      ).tracking,
      status: 'queued'
    }
  };
  const animeSeries = trackEntry(anime, 20, '2026-01-01T00:00:00.000Z');
  animeSeries.tracking.status = 'queued';
  const comicIssue = trackEntry(issue, 30, '2026-01-01T00:00:00.000Z');
  comicIssue.tracking.status = 'queued';
  const deletedQueued: LibraryEntry = {
    entry: catalogMovie({ id: '44444444-4444-4444-8444-444444444444' }),
    tracking: {
      ...trackEntry(
        catalogMovie({ id: '44444444-4444-4444-8444-444444444444' }),
        1,
        '2026-01-01T00:00:00.000Z'
      ).tracking,
      status: 'queued',
      deleted: true
    }
  };
  const backlogMovie: LibraryEntry = trackEntry(
    catalogMovie({ id: '55555555-5555-4555-8555-555555555555' }),
    2,
    '2026-01-01T00:00:00.000Z'
  );

  const combined = [comicIssue, deletedQueued, animeMovie, backlogMovie, animeSeries, animeMovie];

  // Active, queued, deduplicated, single manual order across formats.
  const queue = selectQueue(combined);
  expect(queue.map((item) => item.entry.id)).toEqual([
    animeMovie.entry.id,
    animeSeries.entry.id,
    comicIssue.entry.id
  ]);

  // Filtering by overlapping classifications neither duplicates entries nor resets positions.
  const animeSlice = selectQueue([...queue, animeMovie, animeSeries], (item) =>
    item.entry.classifications.includes('anime')
  );
  expect(animeSlice.map((item) => [item.entry.id, item.tracking.queueOrder])).toEqual([
    [animeMovie.entry.id, 10],
    [animeSeries.entry.id, 20]
  ]);
  const moviesSlice = selectQueue(combined, (item) => item.entry.format === 'movie');
  expect(moviesSlice.map((item) => [item.entry.id, item.tracking.queueOrder])).toEqual([
    [animeMovie.entry.id, 10]
  ]);

  // Reorder across formats using the shared Queue helpers.
  const movedDown = reorderLibraryQueue(combined, animeMovie.entry.id, 1);
  expect(movedDown).toHaveLength(1);
  expect(movedDown[0].entry.id).toBe(animeMovie.entry.id);
  expect(movedDown[0].tracking.queueOrder).toBe(25);
  expect(animeMovie.tracking.queueOrder).toBe(10);

  const updated = combined.map((item) =>
    item.entry.id === movedDown[0].entry.id ? movedDown[0] : item
  );
  expect(selectQueue(updated).map((item) => item.entry.id)).toEqual([
    animeSeries.entry.id,
    animeMovie.entry.id,
    comicIssue.entry.id
  ]);
  expect(
    selectQueue(updated, (item) => item.entry.classifications.includes('anime')).map((item) => [
      item.entry.id,
      item.tracking.queueOrder
    ])
  ).toEqual([
    [animeSeries.entry.id, 20],
    [animeMovie.entry.id, 25]
  ]);

  // Non-queued and soft-deleted entries cannot be reordered and are untouched.
  expect(reorderLibraryQueue(combined, deletedQueued.entry.id, 1)).toEqual([]);
  expect(reorderLibraryQueue(combined, backlogMovie.entry.id, 1)).toEqual([]);

  // Tied queue orders rebalance across formats without touching non-queued or deleted entries.
  const tied = [
    { ...animeMovie, tracking: { ...animeMovie.tracking, queueOrder: 1 } },
    { ...animeSeries, tracking: { ...animeSeries.tracking, queueOrder: 1 } },
    { ...comicIssue, tracking: { ...comicIssue.tracking, queueOrder: 1 } },
    deletedQueued,
    backlogMovie
  ];
  const rebalanced = reorderLibraryQueue(tied, animeMovie.entry.id, 1);
  expect(rebalanced.map((item) => item.entry.id)).toEqual([
    animeSeries.entry.id,
    animeMovie.entry.id,
    comicIssue.entry.id
  ]);
  expect(rebalanced.map((item) => item.tracking.queueOrder)).toEqual([1024, 2048, 3072]);
});

test('TV episode transitions handle mark watched, unwatch preserving history, and 1-click watch again', () => {
  const item = trackEntry(episode, 1024, '2026-04-01T00:00:00.000Z');
  changeStatus(item, 'in-progress', '2026-04-01');
  item.tracking.progress = { format: 'episode', minutes: 12 };

  // Mark watched closes open viewing and fills runtime progress.
  markEpisodeWatched(item, '2026-04-02');
  expect(item.tracking.status).toBe('completed');
  expect(item.tracking.progress).toEqual({ format: 'episode', minutes: 24 });
  expect(item.tracking.history).toEqual([{ started: '2026-04-01', finished: '2026-04-02' }]);

  // Re-calling markEpisodeWatched on an already-completed episode is a no-op.
  markEpisodeWatched(item, '2026-04-03');
  expect(item.tracking.history).toEqual([{ started: '2026-04-01', finished: '2026-04-02' }]);

  // Watch again keeps status completed and appends a new finished viewing entry.
  watchEpisodeAgain(item, '2026-04-05');
  expect(item.tracking.status).toBe('completed');
  expect(item.tracking.progress).toEqual({ format: 'episode', minutes: 24 });
  expect(item.tracking.history).toEqual([
    { started: '2026-04-01', finished: '2026-04-02' },
    { started: null, finished: '2026-04-05' }
  ]);

  // Toggling back to unwatched resets status to backlog and progress to 0 while preserving history.
  markEpisodeUnwatched(item);
  expect(item.tracking.status).toBe('backlog');
  expect(item.tracking.progress).toEqual({ format: 'episode', minutes: 0 });
  expect(item.tracking.history).toEqual([
    { started: '2026-04-01', finished: '2026-04-02' },
    { started: null, finished: '2026-04-05' }
  ]);
});

test('TV release filtering and canonical season/episode sorting skip upcoming episodes and keep undated ones', () => {
  expect(isReleased(null, '2026-04-10')).toBe(true);
  expect(isReleased(undefined, '2026-04-10')).toBe(true);
  expect(isReleased('2026-04-10', '2026-04-10')).toBe(true);
  expect(isReleased('2026-04-09', '2026-04-10')).toBe(true);
  expect(isReleased('2026-04-11', '2026-04-10')).toBe(false);

  const s2 = {
    ...season,
    id: catalogFields(12, 'Season 2').id,
    title: 'Season 2',
    metadata: { parentId: anime.id, number: 2 }
  };
  expect(sortParts([s2, season]).map((s) => s.metadata.number)).toEqual([1, 2]);
  expect(isTmdbSeason(season)).toBe(false);
  expect(
    isTmdbSeason({
      ...season,
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }]
    })
  ).toBe(true);

  const ep1 = {
    ...episode,
    id: catalogFields(21, 'Ep 1').id,
    title: 'Ep 1',
    metadata: { parentId: season.id, number: 1, runtime: 24, airDate: '2026-04-01' }
  };
  const ep2 = {
    ...episode,
    id: catalogFields(22, 'Ep 2').id,
    title: 'Ep 2',
    metadata: { parentId: season.id, number: 2, runtime: 24, airDate: null }
  };
  const ep3 = {
    ...episode,
    id: catalogFields(23, 'Ep 3').id,
    title: 'Ep 3',
    metadata: { parentId: season.id, number: 3, runtime: 24, airDate: '2026-04-10' }
  };
  const ep4 = {
    ...episode,
    id: catalogFields(24, 'Ep 4').id,
    title: 'Ep 4',
    metadata: { parentId: season.id, number: 4, runtime: 24, airDate: '2026-04-20' }
  };

  expect(sortParts([ep4, ep2, ep3, ep1]).map((e) => e.metadata.number)).toEqual([1, 2, 3, 4]);
  const imported = {
    ...ep2,
    references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3002' }]
  };
  expect(seasonEpisodesLoaded(season, [imported])).toBe(false);
  const loaded = { ...season, metadata: { ...season.metadata, loadedEpisodeNumbers: [2] } };
  expect(seasonEpisodesLoaded(loaded, [ep1])).toBe(false);
  expect(seasonEpisodesLoaded(loaded, [ep1, imported])).toBe(true);
  expect(
    seasonEpisodesLoaded(
      { ...season, metadata: { ...season.metadata, loadedEpisodeNumbers: [] } },
      []
    )
  ).toBe(true);
  expect(
    releasedSeasonEpisodes([ep4, ep2, ep3, ep1], '2026-04-10').map((e) => e.metadata.number)
  ).toEqual([1, 2, 3]);
  expect(
    releasedSeasonEpisodes([ep4, ep2, ep3, ep1], '2026-04-10', 2).map((e) => e.metadata.number)
  ).toEqual([1, 2]);

  expect(
    tmdbSeriesId({
      ...anime,
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }]
    })
  ).toBe(95396);
  expect(tmdbSeriesId(anime)).toBeNull();
});
