import { expect, test } from 'bun:test';
import { UpstreamLimiter } from '../src/lib/server/upstream-limiter';

test('prioritizes interactive requests ahead of queued background requests', async () => {
  const limiter = new UpstreamLimiter({
    tmdb: {
      maxConcurrent: 1,
      backgroundConcurrent: 1,
      requestsPerSecond: 100,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    }
  });

  const order: string[] = [];
  const first = Promise.withResolvers<void>();

  const p1 = limiter.schedule('tmdb', 'tv-season', 'background', async () => {
    order.push('bg-1');
    await first.promise;
  });
  const p2 = limiter.schedule('tmdb', 'tv-season', 'background', async () => {
    order.push('bg-2');
  });
  const p3 = limiter.schedule('tmdb', 'search', 'interactive', async () => {
    order.push('interactive-1');
  });

  expect(limiter.snapshot('tmdb')).toMatchObject({
    activeBackground: 1,
    waitingInteractive: 1,
    waitingBackground: 1
  });

  first.resolve();
  await Promise.all([p1, p2, p3]);
  expect(order).toEqual(['bg-1', 'interactive-1', 'bg-2']);
});

test('promotes a queued background request into an available interactive slot', async () => {
  const limiter = new UpstreamLimiter({
    tmdb: {
      maxConcurrent: 2,
      backgroundConcurrent: 1,
      requestsPerSecond: 100,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    }
  });
  const blocker = Promise.withResolvers<void>();
  const first = limiter.schedule('tmdb', 'tv-season', 'background', () => blocker.promise);
  const promote = new AbortController();
  const season = limiter.schedule('tmdb', 'tv-season', 'background', async () => 'episodes', {
    promote: promote.signal
  });

  try {
    expect(limiter.snapshot('tmdb').waitingBackground).toBe(1);
    promote.abort();
    expect(limiter.snapshot('tmdb')).toMatchObject({ activeInteractive: 1, waitingBackground: 0 });
    expect(await season).toBe('episodes');
  } finally {
    blocker.resolve();
    await Promise.all([first, season]);
  }
  expect(limiter.snapshot('tmdb').activeInteractive).toBe(0);
});

test('isolates providers so a cooldown on one provider does not block another', async () => {
  const limiter = new UpstreamLimiter({
    tmdb: {
      maxConcurrent: 2,
      backgroundConcurrent: 1,
      requestsPerSecond: 10,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    },
    anilist: {
      maxConcurrent: 2,
      backgroundConcurrent: 1,
      requestsPerSecond: 10,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    }
  });

  limiter.setCooldown('tmdb', Date.now() + 60_000);
  expect(limiter.getCooldownUntil('tmdb')).toBeGreaterThan(Date.now());

  const result = await limiter.schedule('anilist', 'detail', 'interactive', async () => 'ok');
  expect(result).toBe('ok');
});

test('cancels an aborted waiter without leaking concurrency slots', async () => {
  const limiter = new UpstreamLimiter({
    tmdb: {
      maxConcurrent: 1,
      backgroundConcurrent: 1,
      requestsPerSecond: 100,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    }
  });

  const blocker = Promise.withResolvers<void>();
  const p1 = limiter.schedule('tmdb', 'search', 'interactive', () => blocker.promise);

  const ac = new AbortController();
  const p2 = limiter.schedule('tmdb', 'search', 'interactive', async () => 'never', {
    signal: ac.signal
  });
  ac.abort(new Error('cancelled'));
  await expect(p2).rejects.toThrow('cancelled');

  blocker.resolve();
  await p1;
  expect(limiter.snapshot('tmdb')).toMatchObject({
    activeInteractive: 0,
    waitingInteractive: 0
  });
});

test('does not execute a waiter cancelled between admission and callback', async () => {
  const limiter = new UpstreamLimiter({
    tmdb: {
      maxConcurrent: 1,
      backgroundConcurrent: 1,
      requestsPerSecond: 100,
      burst: 10,
      interactiveReserveTokens: 0,
      minBackgroundIntervalMs: 0
    }
  });
  limiter.setCooldown('tmdb', Date.now() + 60_000);
  const abort = new AbortController();
  const waiting = limiter.schedule('tmdb', 'search', 'interactive', async () => 'executed', {
    signal: abort.signal
  });

  limiter.clearCooldown('tmdb');
  abort.abort(new Error('cancelled after admission'));
  await expect(waiting).rejects.toThrow('cancelled after admission');
  expect(await limiter.schedule('tmdb', 'search', 'interactive', async () => 'next')).toBe('next');
});

test('reserves burst tokens for interactive requests while throttling background jobs', async () => {
  let clock = 1_000_000;
  const limiter = new UpstreamLimiter(
    {
      tmdb: {
        maxConcurrent: 4,
        backgroundConcurrent: 2,
        requestsPerSecond: 1,
        burst: 3,
        interactiveReserveTokens: 2,
        minBackgroundIntervalMs: 0
      }
    },
    () => clock
  );

  // First background request consumes 1 token (leaving 2 = reserve).
  await limiter.schedule('tmdb', 'tv-season', 'background', async () => 'bg-1');

  // Second background request must wait because only the 2 interactive reserve tokens remain.
  let bg2Started = false;
  const bg2 = limiter.schedule('tmdb', 'tv-season', 'background', async () => {
    bg2Started = true;
    return 'bg-2';
  });
  await Promise.resolve();
  expect(bg2Started).toBe(false);

  // Interactive requests can still immediately use the reserved tokens.
  expect(await limiter.schedule('tmdb', 'search', 'interactive', async () => 'i-1')).toBe('i-1');
  expect(await limiter.schedule('tmdb', 'search', 'interactive', async () => 'i-2')).toBe('i-2');

  // Advancing clock refills tokens above the reserve so bg2 can finish.
  clock += 5_000;
  limiter.clearCooldown('tmdb');
  expect(await bg2).toBe('bg-2');
});
