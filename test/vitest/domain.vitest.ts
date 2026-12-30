import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import type { CatalogEntry } from '../../src/lib/catalog';
import { changeLegacyMovieStatus, movieSchema, newMovie } from '../../src/lib/movie';
import { groupLibrary, trackEntry } from '../../src/lib/tracking';

const envState: { TMDB_TOKEN?: string } = { TMDB_TOKEN: undefined };

vi.mock('$app/env/private', () => ({
  get TMDB_TOKEN() {
    return envState.TMDB_TOKEN;
  }
}));

vi.mock('../../src/lib/server/candidate-blocks', () => ({
  filterBlockedCandidates: async (_db: unknown, candidates: unknown[]) => candidates,
  isReferenceBlocked: async () => false
}));

import { GET as searchMovies } from '../../src/routes/api/search/+server';
import { GET as getMovieDetails } from '../../src/routes/api/search/[id]/+server';
import {
  registerMediaProvider,
  unregisterMediaProvider
} from '../../src/lib/server/media-providers';

const makeMovie = (overrides: Partial<ReturnType<typeof newMovie>> = {}) => ({
  ...newMovie(
    {
      title: 'Blade Runner',
      year: 1982,
      tmdbId: 78,
      poster: 'https://image.tmdb.org/t/p/w500/blade-runner_1982.jpg',
      overview: 'A blade runner must pursue and terminate four replicants.',
      runtime: 117
    },
    1024
  ),
  ...overrides
});

function expectHttpError(err: unknown, status: number, messagePart?: string) {
  expect(err).toMatchObject({ status });
  if (messagePart) {
    const body = (err as { body?: { message?: string } }).body;
    expect(body?.message).toContain(messagePart);
  }
}

describe('changeStatus edge cases', () => {
  it('completing directly from backlog records { started: null, finished } and fills progress', () => {
    const movie = makeMovie({ status: 'backlog', progress: 0, runtime: 117, history: [] });
    changeLegacyMovieStatus(movie, 'completed', '2026-04-10');

    expect(movie.status).toBe('completed');
    expect(movie.progress).toBe(117);
    expect(movie.history).toEqual([{ started: null, finished: '2026-04-10' }]);
  });

  it('completing when runtime is null preserves existing progress', () => {
    const movie = makeMovie({
      status: 'watching',
      runtime: null,
      progress: 42,
      history: [{ started: '2026-04-09', finished: null }]
    });
    changeLegacyMovieStatus(movie, 'completed', '2026-04-10');

    expect(movie.status).toBe('completed');
    expect(movie.progress).toBe(42);
    expect(movie.history).toEqual([{ started: '2026-04-09', finished: '2026-04-10' }]);
  });

  it('completing directly from backlog when runtime is null preserves progress and adds undated start', () => {
    const movie = makeMovie({ status: 'backlog', runtime: null, progress: 15, history: [] });
    changeLegacyMovieStatus(movie, 'completed', '2026-04-10');

    expect(movie.status).toBe('completed');
    expect(movie.progress).toBe(15);
    expect(movie.history).toEqual([{ started: null, finished: '2026-04-10' }]);
  });

  it('is a no-op when transitioning to the same status', () => {
    const movie = makeMovie({
      status: 'completed',
      progress: 50,
      history: [{ started: '2026-01-01', finished: '2026-01-02' }]
    });
    const snapshot = structuredClone(movie);

    changeLegacyMovieStatus(movie, 'completed', '2026-05-01');
    expect(movie).toEqual(snapshot);

    const watching = makeMovie({ status: 'watching', progress: 30, history: [] });
    const watchingSnapshot = structuredClone(watching);
    changeLegacyMovieStatus(watching, 'watching', '2026-05-01');
    expect(watching).toEqual(watchingSnapshot);
  });
});

describe('Library grouping', () => {
  it('keeps first-seen root order and only includes supplied Tracking, once per part', () => {
    const series = {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Comics',
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: {}
    } satisfies CatalogEntry;
    const otherSeries = { ...series, id: crypto.randomUUID(), title: 'TV' };
    const season = {
      ...otherSeries,
      id: crypto.randomUUID(),
      format: 'season',
      metadata: { parentId: otherSeries.id, number: 1 }
    } satisfies CatalogEntry;
    const episode = {
      ...season,
      id: crypto.randomUUID(),
      format: 'episode',
      metadata: { parentId: season.id, number: 4 }
    } satisfies CatalogEntry;
    const volume = {
      ...series,
      id: crypto.randomUUID(),
      format: 'volume',
      metadata: { parentId: series.id, number: 2 }
    } satisfies CatalogEntry;
    const chapter = {
      ...series,
      id: crypto.randomUUID(),
      format: 'chapter',
      metadata: { parentId: series.id, volumeId: volume.id, number: 3 }
    } satisfies CatalogEntry;
    const episodeItem = trackEntry(episode, 1);
    const chapterItem = trackEntry(chapter, 2);
    const seriesItem = trackEntry(series, 3);
    const volumeItem = trackEntry(volume, 4);

    seriesItem.tracking.progress = { format: 'series', percentage: 37 };
    chapterItem.tracking.status = 'completed';
    const deletedSeason = trackEntry(season, 5);
    deletedSeason.tracking.deleted = true;
    const expected = structuredClone([
      { root: otherSeries, items: [episodeItem] },
      { root: series, items: [chapterItem, seriesItem, volumeItem] }
    ]);

    expect(
      groupLibrary(
        [deletedSeason, episodeItem, chapterItem, seriesItem, volumeItem, chapterItem],
        [series, otherSeries, season, episode, volume, chapter]
      )
    ).toEqual(expected);
  });
});

describe('movieSchema validation', () => {
  it('rejects unknown keys on the movie object and inside history entries (z.strictObject)', () => {
    const withExtra = { ...makeMovie(), extraField: 'nope' };
    expect(movieSchema.safeParse(withExtra).success).toBe(false);

    const withHistoryExtra = makeMovie({
      history: [
        { started: '2026-01-01', finished: '2026-01-02', extra: true } as unknown as {
          started: string;
          finished: string;
        }
      ]
    });
    expect(movieSchema.safeParse(withHistoryExtra).success).toBe(false);
  });

  it('validates poster URLs strictly against TMDB w500 pattern', () => {
    expect(movieSchema.safeParse(makeMovie({ poster: null })).success).toBe(true);
    expect(
      movieSchema.safeParse(
        makeMovie({ poster: 'https://image.tmdb.org/t/p/w500/abc_123-XYZ.png' })
      ).success
    ).toBe(true);

    const invalidPosters = [
      'http://image.tmdb.org/t/p/w500/abc.jpg',
      'https://image.tmdb.org/t/p/w300/abc.jpg',
      'https://evil.example.com/t/p/w500/abc.jpg',
      'https://image.tmdb.org/t/p/w500/bad path.jpg',
      'https://image.tmdb.org/t/p/w500/abc.jpg?foo=1',
      'https://image.tmdb.org/t/p/w500/noext',
      ''
    ];
    for (const poster of invalidPosters) {
      expect(movieSchema.safeParse(makeMovie({ poster })).success).toBe(false);
    }
  });

  it('rejects out-of-range or non-integer years', () => {
    expect(movieSchema.safeParse(makeMovie({ year: 1800 })).success).toBe(true);
    expect(movieSchema.safeParse(makeMovie({ year: 9999 })).success).toBe(true);
    expect(movieSchema.safeParse(makeMovie({ year: null })).success).toBe(true);

    for (const year of [1799, 10000, -1982, 2020.5]) {
      expect(movieSchema.safeParse(makeMovie({ year })).success).toBe(false);
    }
  });

  it('rejects empty, whitespace-only, overlong, or too many tags', () => {
    const parsed = movieSchema.safeParse(makeMovie({ tags: ['  sci-fi  ', 'noir'] }));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.tags).toEqual(['sci-fi', 'noir']);

    expect(movieSchema.safeParse(makeMovie({ tags: [''] })).success).toBe(false);
    expect(movieSchema.safeParse(makeMovie({ tags: ['   '] })).success).toBe(false);
    expect(movieSchema.safeParse(makeMovie({ tags: ['a'.repeat(81)] })).success).toBe(false);
    expect(movieSchema.safeParse(makeMovie({ tags: ['a'.repeat(80)] })).success).toBe(true);
    expect(
      movieSchema.safeParse(makeMovie({ tags: Array.from({ length: 101 }, (_, i) => `tag-${i}`) }))
        .success
    ).toBe(false);
  });

  it('rejects non-positive or non-integer tmdbId', () => {
    expect(movieSchema.safeParse(makeMovie({ tmdbId: 1 })).success).toBe(true);
    expect(movieSchema.safeParse(makeMovie({ tmdbId: null })).success).toBe(true);

    for (const tmdbId of [0, -1, -550, 1.5]) {
      expect(movieSchema.safeParse(makeMovie({ tmdbId })).success).toBe(false);
    }
  });
});

describe('server search handlers & TMDB error handling', () => {
  const fetchSpy = vi.fn<typeof fetch>();

  beforeEach(() => {
    envState.TMDB_TOKEN = 'test-tmdb-token';
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('GET /api/search returns 400 on missing, empty, whitespace, or >200 char queries', async () => {
    for (const urlStr of [
      'http://localhost/api/search',
      'http://localhost/api/search?q=',
      'http://localhost/api/search?q=%20%20%20',
      `http://localhost/api/search?q=${'a'.repeat(201)}`
    ]) {
      const res = await searchMovies({ url: new URL(urlStr) } as RequestEvent);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ message: 'Enter a title.' });
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('GET /api/search returns mapped candidates for valid query across all, movie, and tv formats', async () => {
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        results: [
          {
            media_type: 'movie',
            id: 78,
            title: 'Blade Runner',
            release_date: '1982-06-25',
            overview: 'Neo-noir sci-fi.',
            poster_path: '/blade.jpg',
            runtime: null
          },
          {
            media_type: 'person',
            id: 99,
            name: 'Ridley Scott'
          },
          {
            media_type: 'tv',
            id: 1396,
            name: 'Breaking Bad',
            first_air_date: '2008-01-20',
            overview: 'Chemistry teacher.',
            poster_path: '/bb.jpg'
          }
        ]
      })
    );

    const res = await searchMovies({
      url: new URL('http://localhost/api/search?q=Blade%20Runner')
    } as RequestEvent);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      {
        format: 'movie',
        title: 'Blade Runner',
        year: 1982,
        overview: 'Neo-noir sci-fi.',
        metadata: { runtime: null, releaseDate: '1982-06-25' },
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '78' }],
        poster: 'https://image.tmdb.org/t/p/w500/blade.jpg'
      },
      {
        format: 'series',
        title: 'Breaking Bad',
        year: 2008,
        overview: 'Chemistry teacher.',
        metadata: { airDate: '2008-01-20' },
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '1396' }],
        poster: 'https://image.tmdb.org/t/p/w500/bb.jpg'
      }
    ]);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.themoviedb.org/3/search/multi?query=Blade%20Runner',
      expect.objectContaining({
        headers: { Authorization: 'Bearer test-tmdb-token' }
      })
    );

    fetchSpy.mockResolvedValueOnce(
      Response.json({
        results: [{ id: 1396, name: 'Breaking Bad', first_air_date: '2008-01-20' }]
      })
    );
    const tvRes = await searchMovies({
      url: new URL('http://localhost/api/search?q=Breaking&format=tv')
    } as RequestEvent);
    expect(tvRes.status).toBe(200);
    expect(fetchSpy).toHaveBeenLastCalledWith(
      'https://api.themoviedb.org/3/search/tv?query=Breaking',
      expect.anything()
    );

    const badFormat = await searchMovies({
      url: new URL('http://localhost/api/search?q=Alien&format=book')
    } as RequestEvent);
    expect(badFormat.status).toBe(400);
  });

  it('GET /api/search/[id] throws 400 on missing or non-numeric IDs', async () => {
    for (const id of [undefined, '', 'abc', '12a', '-5', '1.5', ' 42']) {
      let caught: unknown;
      try {
        await getMovieDetails({ params: { id } } as unknown as RequestEvent);
      } catch (e) {
        caught = e;
      }
      expectHttpError(caught, 400, 'Invalid TMDB ID.');
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('GET /api/search/[id] returns movie and TV series details for numeric ID', async () => {
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        id: 550,
        title: 'Fight Club',
        release_date: '1999-10-15',
        overview: 'An insomniac office worker...',
        poster_path: '/fc.jpg',
        runtime: 139
      })
    );

    const res = await getMovieDetails({ params: { id: '550' } } as unknown as RequestEvent);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      format: 'movie',
      title: 'Fight Club',
      year: 1999,
      overview: 'An insomniac office worker...',
      metadata: { runtime: 139, releaseDate: '1999-10-15' },
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '550' }],
      poster: 'https://image.tmdb.org/t/p/w500/fc.jpg'
    });

    fetchSpy.mockResolvedValueOnce(
      Response.json({
        id: 95396,
        name: 'Severance',
        first_air_date: '2022-02-18',
        overview: 'Office mystery',
        poster_path: null,
        status: 'Returning Series',
        seasons: [
          { id: 1, season_number: 0, name: 'Specials', episode_count: 2 },
          { id: 2, season_number: 1, name: 'Season 1', air_date: '2022-02-18', episode_count: 9 }
        ]
      })
    );

    const tvRes = await getMovieDetails({
      params: { id: '95396' },
      url: new URL('http://localhost/api/search/95396?format=tv')
    } as unknown as RequestEvent);
    expect(tvRes.status).toBe(200);
    expect(await tvRes.json()).toMatchObject({
      series: {
        format: 'series',
        title: 'Severance',
        metadata: { seriesStatus: 'ongoing' }
      },
      seasons: [
        { number: 0, title: 'Specials', episodeCount: 2 },
        { number: 1, title: 'Season 1', episodeCount: 9 }
      ]
    });
  });

  it('throws 503 when TMDB_TOKEN is unconfigured', async () => {
    envState.TMDB_TOKEN = '';
    let caught: unknown;
    try {
      await searchMovies({ url: new URL('http://localhost/api/search?q=Alien') } as RequestEvent);
    } catch (e) {
      caught = e;
    }
    expectHttpError(caught, 503, 'TMDB search is not configured');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('throws 502 on upstream HTTP error or network rejection', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
    let caughtHttp: unknown;
    try {
      await searchMovies({ url: new URL('http://localhost/api/search?q=Alien') } as RequestEvent);
    } catch (e) {
      caughtHttp = e;
    }
    expectHttpError(caughtHttp, 502, 'TMDB is unavailable');

    fetchSpy.mockRejectedValueOnce(new TypeError('network down'));
    let caughtNet: unknown;
    try {
      await getMovieDetails({ params: { id: '348' } } as unknown as RequestEvent);
    } catch (e) {
      caughtNet = e;
    }
    expectHttpError(caughtNet, 502, 'TMDB is unavailable');
  });

  it('throws 502 on invalid JSON or unexpected TMDB payload shape', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('not-json', { status: 200 }));
    let caughtJson: unknown;
    try {
      await searchMovies({ url: new URL('http://localhost/api/search?q=Alien') } as RequestEvent);
    } catch (e) {
      caughtJson = e;
    }
    expectHttpError(caughtJson, 502, 'Unexpected TMDB data.');

    fetchSpy.mockResolvedValueOnce(Response.json({ results: [{ id: -1, title: 123 }] }));
    let caughtShape: unknown;
    try {
      await searchMovies({ url: new URL('http://localhost/api/search?q=Alien') } as RequestEvent);
    } catch (e) {
      caughtShape = e;
    }
    expectHttpError(caughtShape, 502, 'Unexpected TMDB data.');
  });

  it('dispatches /api/search and /api/search/[id] to additional registered providers and tolerates partial failures', async () => {
    registerMediaProvider({
      id: 'openlibrary',
      supportedFormats: ['book'],
      async search(query) {
        return [
          {
            format: 'volume',
            title: `${query} (Book)`,
            year: 1965,
            poster: null,
            overview: '',
            classifications: [],
            references: [{ provider: 'openlibrary', mediaType: 'work', externalId: 'OL123W' }],
            metadata: { parentId: '11111111-1111-4111-8111-111111111111', number: 1 }
          }
        ];
      },
      async fetchDetail(externalId) {
        return { externalId, title: 'Dune' };
      }
    });
    try {
      const bookRes = await searchMovies({
        url: new URL('http://localhost/api/search?q=Dune&format=book')
      } as RequestEvent);
      expect(bookRes.status).toBe(200);
      expect(await bookRes.json()).toMatchObject([{ title: 'Dune (Book)' }]);
      expect(fetchSpy).not.toHaveBeenCalled();

      // When TMDB is unconfigured during format=all, openlibrary results still return.
      envState.TMDB_TOKEN = '';
      const allRes = await searchMovies({
        url: new URL('http://localhost/api/search?q=Dune')
      } as RequestEvent);
      expect(allRes.status).toBe(200);
      expect(await allRes.json()).toMatchObject([{ title: 'Dune (Book)' }]);

      const detailRes = await getMovieDetails({
        params: { id: 'OL123W' },
        url: new URL('http://localhost/api/search/OL123W?format=book')
      } as unknown as RequestEvent);
      expect(detailRes.status).toBe(200);
      expect(await detailRes.json()).toEqual({ externalId: 'OL123W', title: 'Dune' });

      const unknownProvider = await searchMovies({
        url: new URL('http://localhost/api/search?q=Dune&provider=unknown')
      } as RequestEvent);
      expect(unknownProvider.status).toBe(400);
    } finally {
      unregisterMediaProvider('openlibrary');
    }
  });
});
