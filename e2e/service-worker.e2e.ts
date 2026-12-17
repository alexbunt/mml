import { expect, test } from '@playwright/test';
import {
  addManualMovie,
  signUp,
  uniqueUser,
  waitForServiceWorkerReady,
  waitForSynced
} from './helpers';

test.describe('Service Worker caching invariant', () => {
  test('caches app shell under mml-shell-*, serves / offline, and never caches /api/*', async ({
    page,
    context
  }) => {
    const apiCacheHeaders = new Map<string, string | null>();
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (path === '/api/session' || path === '/api/tracking') {
        apiCacheHeaders.set(path, response.headers()['cache-control'] ?? null);
      }
    });

    const user = uniqueUser('sw-cache');
    await signUp(page, user);
    await waitForServiceWorkerReady(page);

    await addManualMovie(page, { title: 'Cached Shell Movie', year: 2023 });
    await waitForSynced(page);

    // Verify API responses carry cache-control: private, no-store.
    expect(apiCacheHeaders.get('/api/session')).toBe('private, no-store');
    expect(apiCacheHeaders.get('/api/tracking')).toBe('private, no-store');

    // Inspect Cache Storage: shell cache exists with / and static/immutable assets, and zero /api/* entries.
    const cacheAudit = await page.evaluate(async () => {
      const keys = await caches.keys();
      const entries: Record<string, string[]> = {};
      for (const key of keys) {
        const cache = await caches.open(key);
        const requests = await cache.keys();
        entries[key] = requests.map((req) => new URL(req.url).pathname);
      }
      return { keys, entries };
    });

    const shellKey = cacheAudit.keys.find((key) => key.startsWith('mml-shell-'));
    expect(shellKey).toBeTruthy();

    const shellPaths = cacheAudit.entries[shellKey!];
    expect(shellPaths).toContain('/');
    expect(shellPaths.some((path) => path.startsWith('/_app/immutable/'))).toBe(true);
    expect(shellPaths).toContain('/mark.svg');

    const allCachedPaths = Object.values(cacheAudit.entries).flat();
    expect(allCachedPaths.filter((path) => path.startsWith('/api/'))).toEqual([]);

    // Offline reload must serve / from Service Worker cache while /api/* fails (not cached).
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.locator('header').getByText('Offline')).toBeVisible();
    await expect(
      page.locator('section.cards button.card', { hasText: 'Cached Shell Movie' })
    ).toBeVisible();

    const apiOfflineResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/api/tracking');
        return { ok: true, status: res.status };
      } catch {
        return { ok: false, status: 0 };
      }
    });
    expect(apiOfflineResult.ok).toBe(false);

    await context.setOffline(false);
  });
});
