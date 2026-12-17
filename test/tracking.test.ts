import { test, expect } from 'bun:test';
import { catalogCandidateSchema, fromMovieEntry } from '../src/lib/catalog';
import {
  newMovie,
  changeStatus,
  queuePosition,
  reorderQueue,
  reorderCollectionQueue,
  selectQueue,
  sortQueue,
  comparePending,
  collectEntry,
  fromMovie,
  trackingSchema,
  collectionEntrySchema,
  validateProgress,
  statusLabels,
  progressEquals,
  type CollectionEntry,
  type QueueEntry,
  type TrackingStatus
} from '../src/lib/tracking';
import { movieSchema } from '../src/lib/movie';
import { film } from '../src/lib/server/tmdb';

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

test('resuming preserves progress, rewatching preserves completed history', () => {
  const movie = create();
  movie.progress = 22;
  changeStatus(movie, 'watching', '2026-01-01');
  changeStatus(movie, 'on-hold', '2026-01-01');
  changeStatus(movie, 'watching', '2026-01-02');
  expect(movie.progress).toBe(22);
  changeStatus(movie, 'completed', '2026-01-03');
  expect(movie.progress).toBe(117);
  changeStatus(movie, 'watching', '2026-01-04');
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

test('comparePending pushes soft-deletes before active mutations', () => {
  const active = { deleted: false, updatedAt: '2026-01-01T00:00:00.000Z' };
  const removed = { deleted: true, updatedAt: '2026-01-02T00:00:00.000Z' };
  expect([active, removed].sort(comparePending)).toEqual([removed, active]);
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
    metadata: { runtime: null },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '550' }],
    poster: null
  });
  expect(catalogCandidateSchema.safeParse(candidate).success).toBe(true);
  expect(
    collectionEntrySchema.safeParse(collectEntry({ ...candidate, id: crypto.randomUUID() }, 1))
      .success
  ).toBe(true);
});

test('adding to the Catalog creates no Tracking and users track the same UUID independently', () => {
  const shared = catalogMovie();
  expect('status' in shared).toBe(false);
  expect('progress' in shared).toBe(false);
  expect('queueOrder' in shared).toBe(false);

  const first = collectEntry(shared, 100, '2026-01-01T00:00:00.000Z');
  const second = collectEntry(shared, 200, '2026-01-02T00:00:00.000Z');
  expect(first.tracking).toEqual({
    entryId: shared.id,
    version: 0,
    deleted: false,
    status: 'backlog',
    priority: 'normal',
    rating: null,
    favourite: false,
    notes: '',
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
  first.tracking.notes = 'Unsettling';
  first.tracking.tags.push('thriller');
  first.tracking.queueOrder = 50;

  changeStatus(second, 'queued', '2026-01-04');
  second.tracking.priority = 'low';
  second.tracking.rating = 7;
  second.tracking.notes = 'Watch soon';
  second.tracking.tags.push('anime');
  second.tracking.queueOrder = 500;

  expect(collectionEntrySchema.safeParse(first).success).toBe(true);
  expect(collectionEntrySchema.safeParse(second).success).toBe(true);
  expect(first.entry.id).toBe(shared.id);
  expect(second.entry.id).toBe(shared.id);
  expect(second.tracking).toMatchObject({
    status: 'queued',
    progress: { format: 'movie', minutes: 0 },
    history: [],
    priority: 'low',
    rating: 7,
    favourite: false,
    notes: 'Watch soon',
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
  const base = collectEntry(catalogMovie(), 10, '2026-01-01T00:00:00.000Z').tracking;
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
      status: 'in-progress',
      priority: 'high',
      rating: 8.5,
      favourite: true,
      notes: 'Halfway through',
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

test('CollectionEntry status transitions preserve movie completion, rewatch resets and history', () => {
  const item = collectEntry(catalogMovie({ runtime: 117 }), 1, '2026-01-01T00:00:00.000Z');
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

  const unknownRuntime = collectEntry(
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
  const item = collectEntry(catalogMovie({ runtime: 81 }), 1, '2026-01-01T00:00:00.000Z');
  const unknownRuntime = collectEntry(
    catalogMovie({ id: '916102e9-21f4-4a49-a026-6a61bf6d0402', runtime: null }),
    2,
    '2026-01-01T00:00:00.000Z'
  );

  expect(
    collectionEntrySchema.safeParse({
      ...item,
      tracking: { ...item.tracking, progress: { format: 'movie', minutes: 81 } }
    }).success
  ).toBe(true);
  expect(
    collectionEntrySchema.safeParse({
      ...item,
      tracking: { ...item.tracking, progress: { format: 'movie', minutes: 82 } }
    }).success
  ).toBe(false);
  expect(
    collectionEntrySchema.safeParse({
      ...unknownRuntime,
      tracking: { ...unknownRuntime.tracking, progress: { format: 'movie', minutes: 500 } }
    }).success
  ).toBe(true);

  for (const rating of [null, 1, 5.5, 10]) {
    expect(
      collectionEntrySchema.safeParse({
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
      collectionEntrySchema.safeParse({
        ...item,
        tracking: { ...item.tracking, ...trackingOverrides }
      }).success
    ).toBe(false);
  }

  const tvFixture = { format: 'tv', metadata: { episodes: 12 } };
  expect(validateProgress({ format: 'movie', minutes: 10 }, tvFixture)).toBe(
    'Progress format does not match Catalog entry format.'
  );
  expect(validateProgress({ format: 'tv', episodes: 3 }, item.entry)).toBe(
    'Progress format does not match Catalog entry format.'
  );
  expect(validateProgress({ format: 'tv', episodes: 3 }, tvFixture)).not.toBeNull();
  expect(validateProgress({ format: 'movie', minutes: 82 }, item.entry)).toBe(
    'Progress exceeds runtime.'
  );
  expect(validateProgress({ format: 'movie', minutes: 81 }, item.entry)).toBeNull();

  expect(progressEquals({ format: 'movie', minutes: 20 }, { format: 'movie', minutes: 20 })).toBe(
    true
  );
  expect(progressEquals({ format: 'movie', minutes: 20 }, { format: 'movie', minutes: 21 })).toBe(
    false
  );
});

test('one manual Queue handles mixed formats, active-only participation, filtering and overlapping classifications', () => {
  type MixedEntry = QueueEntry & {
    entry: { id: string; format: string; classifications: string[]; metadata?: unknown };
    tracking: {
      entryId: string;
      deleted: boolean;
      status: TrackingStatus;
      queueOrder: number;
      history: { started: string | null; finished: string | null }[];
      progress: unknown;
    };
  };

  const animeMovie: CollectionEntry = {
    entry: {
      ...catalogMovie({ id: '11111111-1111-4111-8111-111111111111' }),
      classifications: ['anime', 'award-winner']
    },
    tracking: {
      ...collectEntry(
        catalogMovie({ id: '11111111-1111-4111-8111-111111111111' }),
        10,
        '2026-01-01T00:00:00.000Z'
      ).tracking,
      status: 'queued'
    }
  };
  const tvFixture: MixedEntry = {
    entry: {
      id: '22222222-2222-4222-8222-222222222222',
      format: 'tv',
      classifications: ['anime'],
      metadata: { episodes: 26 }
    },
    tracking: {
      entryId: '22222222-2222-4222-8222-222222222222',
      deleted: false,
      status: 'queued',
      queueOrder: 20,
      history: [],
      progress: { format: 'tv', episodes: 0 }
    }
  };
  const gameFixture: MixedEntry = {
    entry: {
      id: '33333333-3333-4333-8333-333333333333',
      format: 'game',
      classifications: []
    },
    tracking: {
      entryId: '33333333-3333-4333-8333-333333333333',
      deleted: false,
      status: 'queued',
      queueOrder: 30,
      history: [],
      progress: { format: 'game', hours: 0 }
    }
  };
  const deletedQueued: CollectionEntry = {
    entry: catalogMovie({ id: '44444444-4444-4444-8444-444444444444' }),
    tracking: {
      ...collectEntry(
        catalogMovie({ id: '44444444-4444-4444-8444-444444444444' }),
        1,
        '2026-01-01T00:00:00.000Z'
      ).tracking,
      status: 'queued',
      deleted: true
    }
  };
  const backlogMovie: CollectionEntry = collectEntry(
    catalogMovie({ id: '55555555-5555-4555-8555-555555555555' }),
    2,
    '2026-01-01T00:00:00.000Z'
  );

  const combined: MixedEntry[] = [
    gameFixture,
    deletedQueued,
    animeMovie,
    backlogMovie,
    tvFixture,
    animeMovie
  ];

  // Active, queued, deduplicated, single manual order across formats.
  const queue = selectQueue(combined);
  expect(queue.map((item) => item.entry.id)).toEqual([
    animeMovie.entry.id,
    tvFixture.entry.id,
    gameFixture.entry.id
  ]);

  // Filtering by overlapping classifications neither duplicates entries nor resets positions.
  const animeSlice = selectQueue([...queue, animeMovie, tvFixture], (item) =>
    item.entry.classifications.includes('anime')
  );
  expect(animeSlice.map((item) => [item.entry.id, item.tracking.queueOrder])).toEqual([
    [animeMovie.entry.id, 10],
    [tvFixture.entry.id, 20]
  ]);
  const moviesSlice = selectQueue(combined, (item) => item.entry.format === 'movie');
  expect(moviesSlice.map((item) => [item.entry.id, item.tracking.queueOrder])).toEqual([
    [animeMovie.entry.id, 10]
  ]);

  // Reorder across formats using the shared Queue helpers.
  const movedDown = reorderCollectionQueue(combined, animeMovie.entry.id, 1);
  expect(movedDown).toHaveLength(1);
  expect(movedDown[0].entry.id).toBe(animeMovie.entry.id);
  expect(movedDown[0].tracking.queueOrder).toBe(25);
  expect(animeMovie.tracking.queueOrder).toBe(10);

  const updated = combined.map((item) =>
    item.entry.id === movedDown[0].entry.id ? movedDown[0] : item
  );
  expect(selectQueue(updated).map((item) => item.entry.id)).toEqual([
    tvFixture.entry.id,
    animeMovie.entry.id,
    gameFixture.entry.id
  ]);
  expect(
    selectQueue(updated, (item) => item.entry.classifications.includes('anime')).map((item) => [
      item.entry.id,
      item.tracking.queueOrder
    ])
  ).toEqual([
    [tvFixture.entry.id, 20],
    [animeMovie.entry.id, 25]
  ]);

  // Non-queued and soft-deleted entries cannot be reordered and are untouched.
  expect(reorderCollectionQueue(combined, deletedQueued.entry.id, 1)).toEqual([]);
  expect(reorderCollectionQueue(combined, backlogMovie.entry.id, 1)).toEqual([]);

  // Tied queue orders rebalance across formats without touching non-queued or deleted entries.
  const tied: MixedEntry[] = [
    { ...animeMovie, tracking: { ...animeMovie.tracking, queueOrder: 1 } },
    { ...tvFixture, tracking: { ...tvFixture.tracking, queueOrder: 1 } },
    { ...gameFixture, tracking: { ...gameFixture.tracking, queueOrder: 1 } },
    deletedQueued,
    backlogMovie
  ];
  const rebalanced = reorderCollectionQueue(tied, animeMovie.entry.id, 1);
  expect(rebalanced.map((item) => item.entry.id)).toEqual([
    tvFixture.entry.id,
    animeMovie.entry.id,
    gameFixture.entry.id
  ]);
  expect(rebalanced.map((item) => item.tracking.queueOrder)).toEqual([1024, 2048, 3072]);

  // Non-movie fixtures share status/history transitions without movie progress assumptions.
  const tvProgress = structuredClone(tvFixture.tracking.progress);
  changeStatus(tvFixture, 'in-progress', '2026-02-01');
  changeStatus(tvFixture, 'completed', '2026-02-02');
  expect(tvFixture.tracking.status).toBe('completed');
  expect(tvFixture.tracking.history).toEqual([{ started: '2026-02-01', finished: '2026-02-02' }]);
  expect(tvFixture.tracking.progress).toEqual(tvProgress);
});
