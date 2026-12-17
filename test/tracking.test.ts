import { test, expect } from 'bun:test';
import {
  newMovie,
  changeStatus,
  queuePosition,
  reorderQueue,
  sortQueue,
  comparePending
} from '../src/lib/tracking';
import { movieSchema } from '../src/lib/movie';
import { film } from '../src/lib/server/tmdb';

const create = (position = 1) =>
  newMovie(
    { title: 'Alien', year: 1979, tmdbId: null, poster: null, overview: '', runtime: 117 },
    position
  );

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

test('TMDB film schema sanitizes malformed metadata into a valid movie candidate', () => {
  const candidate = film.parse({
    id: 550,
    title: '  Fight Club  ',
    release_date: '1700-01-01',
    overview: 'Rule one',
    poster_path: '/bad path with spaces.jpg',
    runtime: -10
  });
  expect(candidate).toEqual({
    title: 'Fight Club',
    year: null,
    overview: 'Rule one',
    runtime: null,
    tmdbId: 550,
    poster: null
  });
  expect(movieSchema.safeParse(newMovie(candidate, 1)).success).toBe(true);
});
