// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest';
import { z } from 'zod';
import { TMDB_INTERACTIVE_TIMEOUT_MS, tmdbSafe } from '../../src/lib/server/tmdb';
import { upstreamLimiter } from '../../src/lib/server/upstream-limiter';

vi.mock('$app/env/private', () => ({ TMDB_TOKEN: 'test-token' }));

const path = 'search/multi?query=Severance';
const schema = z.string();
const now = Date.parse('2026-04-01T12:00:00Z');

afterEach(() => {
  upstreamLimiter.clearCooldown('tmdb');
  vi.unstubAllGlobals();
});

test('expires an interactive TMDB request during cooldown without sending it later', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const fetch = vi.fn().mockImplementation(async () => Response.json('late'));
  vi.stubGlobal('fetch', fetch);
  upstreamLimiter.setCooldown('tmdb', Date.now() + 60_000);

  const result = tmdbSafe(path, schema);
  await vi.waitFor(() => expect(upstreamLimiter.snapshot('tmdb').waitingInteractive).toBe(1));
  expect(timeout).toHaveBeenCalledWith(TMDB_INTERACTIVE_TIMEOUT_MS);
  deadline.abort(new DOMException('Timed out', 'TimeoutError'));

  await expect(result).resolves.toMatchObject({ ok: false, kind: 'upstream' });
  expect(upstreamLimiter.snapshot('tmdb').waitingInteractive).toBe(0);
  expect(upstreamLimiter.getCooldownUntil('tmdb')).toBeGreaterThan(Date.now());
  upstreamLimiter.clearCooldown('tmdb');
  expect(fetch).not.toHaveBeenCalled();
});

test('uses the same interactive deadline for limiter admission and the response body', async () => {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
  const reading = Promise.withResolvers<void>();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => ({
    ok: true,
    status: 200,
    json: () => {
      reading.resolve();
      const { promise, reject } = Promise.withResolvers<never>();
      const signal = init.signal!;
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      return promise;
    }
  }));
  vi.stubGlobal('fetch', fetch);
  upstreamLimiter.setCooldown('tmdb', Date.now() + 60_000);

  const result = tmdbSafe(path, schema);
  await vi.waitFor(() => expect(upstreamLimiter.snapshot('tmdb').waitingInteractive).toBe(1));
  expect(timeout).toHaveBeenCalledTimes(1);
  upstreamLimiter.clearCooldown('tmdb');
  await reading.promise;
  deadline.abort(new DOMException('Timed out', 'TimeoutError'));

  await expect(result).resolves.toMatchObject({ ok: false, kind: 'upstream' });
  expect(timeout).toHaveBeenCalledTimes(1);
});

test.each([
  { header: '15', retryAfterMs: 15_000, delayMs: 15_000 },
  { header: '0', retryAfterMs: 0, delayMs: 0 },
  { header: new Date(now + 20_000).toUTCString(), retryAfterMs: 20_000, delayMs: 20_000 },
  { header: new Date(now - 20_000).toUTCString(), retryAfterMs: 0, delayMs: 0 },
  { header: '1.5', retryAfterMs: undefined, delayMs: 10_000 },
  { header: null, retryAfterMs: undefined, delayMs: 10_000 }
])(
  'uses Retry-After $header for the shared provider cooldown',
  async ({ header, retryAfterMs, delayMs }) => {
    vi.spyOn(Date, 'now').mockReturnValue(now);
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(null, {
          status: 429,
          headers: header === null ? {} : { 'Retry-After': header }
        })
    );

    await expect(tmdbSafe(path, schema)).resolves.toMatchObject({
      ok: false,
      kind: 'rate_limited',
      retryAfterMs
    });
    expect(upstreamLimiter.getCooldownUntil('tmdb')).toBe(delayMs === 0 ? 0 : now + delayMs);
  }
);

test('a shorter concurrent Retry-After cannot shorten the shared provider cooldown', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const search = Promise.withResolvers<Response>();
  const season = Promise.withResolvers<Response>();
  const fetch = vi.fn().mockReturnValueOnce(search.promise).mockReturnValueOnce(season.promise);
  vi.stubGlobal('fetch', fetch);

  const interactive = tmdbSafe(path, schema);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const background = tmdbSafe('tv/95396/season/0', schema, { lane: 'background' });
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  search.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
  await interactive;
  season.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '5' } }));
  await background;

  expect(upstreamLimiter.getCooldownUntil('tmdb')).toBe(now + 60_000);
});
