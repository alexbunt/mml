// Loaded only by the Playwright server. All application and database traffic remains real.
const nativeFetch = globalThis.fetch;
const calls = new Map<number, string[]>();
const changed = new Set<number>();
const paused = new Map<
  number,
  { gate: PromiseWithResolvers<void>; entered: PromiseWithResolvers<void> }
>();
const prefix = 'MML Journey ';

Bun.serve({
  hostname: '127.0.0.1',
  port: Number(process.env.PLAYWRIGHT_TMDB_CONTROL_PORT),
  async fetch(request) {
    const [idPart, action] = new URL(request.url).pathname.slice(1).split('/');
    const id = Number(idPart);
    if (request.method === 'POST') {
      if (action === 'pause') {
        paused.set(id, {
          gate: Promise.withResolvers<void>(),
          entered: Promise.withResolvers<void>()
        });
      } else if (action === 'release') {
        paused.get(id)?.gate.resolve();
        paused.delete(id);
      } else changed.add(id);
      return new Response(null, { status: 204 });
    }
    if (action === 'paused') {
      const state = paused.get(id);
      if (!state) return new Response(null, { status: 404 });
      await state.entered.promise;
      return new Response(null, { status: 204 });
    }
    return Response.json(calls.get(id) ?? []);
  }
});

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : input.toString());
  if (url.origin !== 'https://api.themoviedb.org') return nativeFetch(input, init);
  const path = url.pathname.replace(/^\/3\//, '');
  const query = url.searchParams.get('query') ?? '';
  const searchId = query.startsWith(prefix) ? Number(query.slice(prefix.length)) : 0;
  const match = /^(?:tv|movie)\/(\d+)(?:\/season\/(\d+))?$/.exec(path);
  const rawId = searchId || Number(match?.[1]);
  const id = rawId >= 1_600_000_000 ? rawId - 600_000_000 : rawId;
  if (!Number.isInteger(id) || id < 1_000_000_000 || id >= 1_500_000_000)
    return nativeFetch(input, init);
  const seen = calls.get(id) ?? [];
  seen.push(path);
  calls.set(id, seen);
  const pause = paused.get(id);
  if (pause) {
    pause.entered.resolve();
    await pause.gate.promise;
  }
  const title = `${prefix}${id}`;
  const movie = {
    id: id + 600_000_000,
    title: `${title} Movie`,
    release_date: '2020-01-01',
    runtime: 100,
    media_type: 'movie'
  };
  const series = {
    id,
    name: `${title} Series`,
    first_air_date: '2020-01-01',
    media_type: 'tv',
    status: id % 2 ? 'Ended' : 'Returning Series'
  };
  const episodes = [
    [
      {
        id: id * 10 + 1,
        episode_number: 1,
        name: 'Special Feature',
        air_date: '2020-01-01',
        runtime: 20
      }
    ],
    [1, 2, 3].map((n) => ({
      id: id * 10 + 10 + n,
      episode_number: n,
      name: changed.has(id) && n === 3 ? 'First 3 revised' : `First ${n}`,
      air_date: '2020-01-01',
      runtime: changed.has(id) && n === 3 ? 55 : 40
    })),
    [1, 2, 3].map((n) => ({
      id: id * 10 + 20 + n,
      episode_number: n,
      name: `Second ${n}`,
      air_date: n === 3 && id % 2 === 0 ? '2999-01-01' : '2020-01-01',
      runtime: 40
    }))
  ];
  const seasons = episodes.map((items, n) => ({
    id: id * 10 + 100 + n,
    season_number: n,
    name: n ? `Season ${n}` : 'Specials',
    air_date: '2020-01-01',
    episode_count: items.length
  }));
  if (path === 'search/movie' || path === 'search/tv' || path === 'search/multi') {
    const results =
      path === 'search/movie' ? [movie] : path === 'search/tv' ? [series] : [movie, series];
    return Promise.resolve(Response.json({ results }));
  }
  if (!match) return Promise.resolve(new Response(null, { status: 404 }));
  if (path.startsWith('movie/')) return Promise.resolve(Response.json(movie));
  if (match?.[2] !== undefined) {
    const number = Number(match[2]);
    const season = seasons[number];
    return Promise.resolve(
      season
        ? Response.json({ ...season, episodes: episodes[number] })
        : new Response(null, { status: 404 })
    );
  }
  return Promise.resolve(Response.json({ ...series, seasons }));
}) as typeof fetch;
