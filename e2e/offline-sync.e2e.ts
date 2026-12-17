import { expect, test } from '@playwright/test';
import {
  addManualMovie,
  signIn,
  signUp,
  uniqueUser,
  waitForServiceWorkerReady,
  waitForSynced
} from './helpers';

// 1x1 transparent PNG to avoid external network requests when rendering mocked TMDB posters.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
);

test.describe('Offline-first sync, conflict resolution & TMDB search', () => {
  test('adds saved titles to library and adds manual entries across offline reload and reconnect', async ({
    page,
    context,
    browser
  }) => {
    const user = uniqueUser('offline-sync');
    await signUp(page, user);
    await waitForServiceWorkerReady(page);

    const savedTitle = `Previously saved ${crypto.randomUUID()}`;
    const duneTitle = `Dune ${crypto.randomUUID()}`;
    await addManualMovie(page, { title: savedTitle, year: 2000 }, false);
    await addManualMovie(page, { title: 'Online Base', year: 2015, notes: 'Original notes' });
    await addManualMovie(page, { title: 'Delete While Offline', year: 2016 });
    await waitForSynced(page);
    await expect(page.locator('section.cards button.card', { hasText: savedTitle })).toHaveCount(0);

    // Reload disconnected to ensure the catalog entry came from the local cache.
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.locator('header').getByText('Offline')).toBeVisible();

    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add movie' });
    await addDialog.getByLabel('Search movies').fill(savedTitle);
    await expect(addDialog.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
    await addDialog.getByRole('button', { name: /2000.*Add to library$/ }).click();
    await expect(addDialog).toBeHidden();

    await addManualMovie(page, { title: duneTitle, year: 1984 }, false);
    await addManualMovie(page, { title: duneTitle, year: 2021, tags: ['offline'] });

    await page.locator('section.cards button.card', { hasText: 'Online Base' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel('Rating').selectOption({ label: '9 / 10' });
    await editDialog.getByLabel('Private notes').fill('Edited while offline');
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();

    await page.locator('section.cards button.card', { hasText: 'Delete While Offline' }).click();
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await expect(editDialog).toBeHidden();

    await expect(page.locator('header').getByText('5 pending', { exact: true })).toBeVisible();

    // Both types of pending catalog writes must survive a second offline reload.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.locator('header').getByText('Offline')).toBeVisible();
    await expect(page.locator('header').getByText('5 pending', { exact: true })).toBeVisible();
    const cards = page.locator('section.cards button.card');
    await expect(cards.filter({ hasText: savedTitle })).toContainText('2000 · Backlog');
    await expect(cards.filter({ hasText: duneTitle })).toHaveCount(1);
    await expect(cards.filter({ hasText: duneTitle })).toContainText('2021 · Backlog');
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    await addDialog.getByLabel('Search movies').fill(duneTitle);
    await expect(addDialog.getByRole('button', { name: /1984.*Add to library$/ })).toBeEnabled();
    await expect(addDialog.getByRole('button', { name: /2021.*In library$/ })).toBeDisabled();
    await addDialog.getByRole('button', { name: 'Close' }).click();
    await expect(
      page.locator('section.cards button.card', { hasText: 'Online Base' })
    ).toBeVisible();
    await expect(
      page.locator('section.cards button.card', { hasText: 'Delete While Offline' })
    ).toHaveCount(0);

    // Come back online and wait for all pending edits to flush.
    await context.setOffline(false);
    await expect(page.locator('header').getByText('Offline')).toBeHidden();
    await waitForSynced(page);

    // Verify synced server state in a fresh browser context.
    const secondContext = await browser.newContext();
    try {
      const secondPage = await secondContext.newPage();
      await signIn(secondPage, user);

      const secondCards = secondPage.locator('section.cards button.card');
      await expect(secondCards.filter({ hasText: savedTitle })).toContainText('2000 · Backlog');
      const syncedDune = secondCards.filter({ hasText: duneTitle });
      await expect(syncedDune).toHaveCount(1);
      await expect(syncedDune).toContainText('2021 · Backlog');
      await syncedDune.click();
      const secondDialog = secondPage.getByRole('dialog', { name: 'Edit movie' });
      await expect(secondDialog.getByLabel('Tags')).toHaveValue('offline');
      await secondDialog.getByRole('button', { name: 'Close' }).click();

      await secondPage.getByRole('button', { name: 'Add movie', exact: true }).click();
      const secondAdd = secondPage.getByRole('dialog', { name: 'Add movie' });
      await secondAdd.getByLabel('Search movies').fill(duneTitle);
      await expect(secondAdd.getByRole('button', { name: /1984.*Add to library$/ })).toBeEnabled();
      await expect(secondAdd.getByRole('button', { name: /2021.*In library$/ })).toBeDisabled();
      await secondAdd.getByRole('button', { name: 'Close' }).click();
      await expect(
        secondPage.locator('section.cards button.card', { hasText: 'Delete While Offline' })
      ).toHaveCount(0);

      const syncedBase = secondPage.locator('section.cards button.card', {
        hasText: 'Online Base'
      });
      await expect(syncedBase).toBeVisible();
      await syncedBase.click();
      await expect(secondDialog.getByLabel('Private notes')).toHaveValue('Edited while offline');
      await expect(secondDialog.getByLabel('Rating')).toHaveValue('9');
    } finally {
      await secondContext.close();
    }
  });

  test('resolves two-device conflicts with both Keep local and Use server', async ({
    page: pageA,
    browser
  }) => {
    const user = uniqueUser('conflict');
    await signUp(pageA, user);

    await addManualMovie(pageA, { title: 'Conflict Keep Local', year: 2020, notes: 'v1' });
    await addManualMovie(pageA, { title: 'Conflict Use Server', year: 2021, notes: 'v1' });
    await waitForSynced(pageA);

    const contextB = await browser.newContext();
    try {
      const pageB = await contextB.newPage();
      await signIn(pageB, user);
      await expect(
        pageB.locator('section.cards button.card', { hasText: 'Conflict Keep Local' })
      ).toBeVisible();
      await expect(
        pageB.locator('section.cards button.card', { hasText: 'Conflict Use Server' })
      ).toBeVisible();

      // Device A syncs newer changes while Device B still has the original notes.
      for (const [title, notes, rating] of [
        ['Conflict Keep Local', 'Server edit A1', '8 / 10'],
        ['Conflict Use Server', 'Server edit A2', '9 / 10']
      ] as const) {
        await pageA.locator('section.cards button.card', { hasText: title }).click();
        const dialogA = pageA.getByRole('dialog', { name: 'Edit movie' });
        await dialogA.getByLabel('Private notes').fill(notes);
        await dialogA.getByLabel('Rating').selectOption({ label: rating });
        await dialogA.getByRole('button', { name: 'Save changes' }).click();
        await expect(dialogA).toBeHidden();
      }
      await waitForSynced(pageA);

      // Device B goes offline and edits those stale copies.
      await contextB.setOffline(true);
      await expect(pageB.locator('header').getByText('Offline')).toBeVisible();

      for (const [title, notes, rating] of [
        ['Conflict Keep Local', 'Local edit B1', '6 / 10'],
        ['Conflict Use Server', 'Local edit B2', '5 / 10']
      ] as const) {
        await pageB.locator('section.cards button.card', { hasText: title }).click();
        const dialogB = pageB.getByRole('dialog', { name: 'Edit movie' });
        await dialogB.getByLabel('Private notes').fill(notes);
        await dialogB.getByLabel('Rating').selectOption({ label: rating });
        await dialogB.getByRole('button', { name: 'Save changes' }).click();
        await expect(dialogB).toBeHidden();
      }
      await expect(pageB.locator('header').getByText('2 pending')).toBeVisible();

      // Reconnect Device B -> server returns 409 conflicts.
      await contextB.setOffline(false);
      const keepNotice = pageB.locator('section.notice', { hasText: 'Conflict Keep Local' });
      const serverNotice = pageB.locator('section.notice', { hasText: 'Conflict Use Server' });
      await expect(keepNotice).toContainText('Edited on another device.');
      await expect(serverNotice).toContainText('Edited on another device.');

      // Inspect Compare edits diff details.
      await keepNotice.locator('summary', { hasText: 'Compare edits' }).click();
      await expect(keepNotice).toContainText('This device');
      await expect(keepNotice).toContainText('Local edit B1');
      await expect(keepNotice).toContainText('Server');
      await expect(keepNotice).toContainText('Server edit A1');

      // Resolve first conflict with Keep local, second with Use server.
      await keepNotice.getByRole('button', { name: 'Keep local' }).click();
      await expect(keepNotice).toBeHidden();

      await serverNotice.getByRole('button', { name: 'Use server' }).click();
      await expect(serverNotice).toBeHidden();
      await waitForSynced(pageB);

      // Verify Device A pulls the final server state for both movies.
      await pageA.getByRole('button', { name: 'Sync library' }).click();
      await waitForSynced(pageA);

      await pageA.locator('section.cards button.card', { hasText: 'Conflict Keep Local' }).click();
      const dialogA = pageA.getByRole('dialog', { name: 'Edit movie' });
      await expect(dialogA.getByLabel('Private notes')).toHaveValue('Local edit B1');
      await expect(dialogA.getByLabel('Rating')).toHaveValue('6');
      await dialogA.getByRole('button', { name: 'Close' }).click();
      await expect(dialogA).toBeHidden();

      await pageA.locator('section.cards button.card', { hasText: 'Conflict Use Server' }).click();
      await expect(dialogA.getByLabel('Private notes')).toHaveValue('Server edit A2');
      await expect(dialogA.getByLabel('Rating')).toHaveValue('9');
    } finally {
      await contextB.close();
    }
  });

  test('supports mocked TMDB search, duplicate protection, and disconnected delete + re-add without 422', async ({
    page
  }) => {
    const user = uniqueUser('tmdb-mock');
    await signUp(page, user);

    const suffix = crypto.randomUUID();
    const tmdbId = 1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 500_000_000);
    const matrix = {
      format: 'movie',
      title: `The Matrix ${suffix}`,
      year: 1999,
      poster: 'https://image.tmdb.org/t/p/w500/matrix-poster.jpg',
      overview: 'A computer hacker learns about the true nature of reality.',
      metadata: { runtime: 136 },
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) }]
    };
    const reloaded = {
      format: 'movie',
      title: `The Matrix Reloaded ${suffix}`,
      year: 2003,
      poster: null,
      overview: 'Neo and the rebel leaders estimate they have 72 hours.',
      metadata: { runtime: 138 },
      classifications: [],
      references: [
        { provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId + 500_000_000) }
      ]
    };

    await page.route('https://image.tmdb.org/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
    );
    await page.route(/\/api\/search(\/|\?|$)/, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/search/${tmdbId}`) {
        await route.fulfill({ json: matrix });
        return;
      }
      await route.fulfill({ json: [matrix, reloaded] });
    });

    // Browse manual entry, then return to search and add The Matrix via TMDB.
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add movie' });
    const search = addDialog.getByLabel('Search movies');
    const matrixResult = addDialog.getByRole('button', {
      name: new RegExp(`${matrix.title}.*1999`)
    });
    const reloadedResult = addDialog.getByRole('button', {
      name: new RegExp(`${reloaded.title}.*2003`)
    });
    await expect(search).toBeFocused();
    await addDialog.getByRole('button', { name: 'Add manually' }).click();
    await expect(addDialog.getByLabel('Title', { exact: true })).toBeFocused();
    await addDialog.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(search).toBeFocused();
    await search.fill(suffix);
    await addDialog.getByRole('button', { name: 'Search', exact: true }).click();

    await expect(matrixResult).toBeVisible();
    await expect(reloadedResult).toBeVisible();

    await matrixResult.click();
    await expect(addDialog.getByLabel('Status', { exact: true })).toHaveCount(0);
    await expect(addDialog.getByRole('heading', { name: `${matrix.title} 1999` })).toBeFocused();
    await expect(addDialog.getByText(matrix.overview)).toBeVisible();
    await expect(addDialog.getByText(/\b136\s+min\b/)).toBeVisible();
    await expect(addDialog.getByLabel(/^(Year|Runtime\b)/)).toHaveCount(0);

    await addDialog.getByRole('button', { name: 'Add to library' }).click();
    await expect(addDialog).toBeHidden();
    await waitForSynced(page);

    // An existing title appears only as the shared catalog result, marked In library.
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    await search.fill(suffix);
    await addDialog.getByRole('button', { name: 'Search', exact: true }).click();

    await expect(reloadedResult).toBeEnabled();
    await expect(matrixResult).toHaveCount(1);
    await expect(matrixResult).toBeDisabled();
    await expect(matrixResult).toContainText('In library');
    await addDialog.getByRole('button', { name: 'Close' }).click();
    await expect(addDialog).toBeHidden();

    // Simulate sync outage while deleting and re-collecting the same catalog entry.
    const syncRoutes = /\/api\/(tracking|catalog)$/;
    await page.route(syncRoutes, (route) => route.abort('failed'));

    const card = page.locator('section.cards button.card', { hasText: matrix.title });
    await card.click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.locator('header').getByText('1 pending')).toBeVisible();

    // Collect again while the delete is still pending locally.
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    await search.fill(suffix);
    await matrixResult.click();
    await expect(addDialog).toBeHidden();
    await expect(page.locator('header').getByText('2 pending')).toBeVisible();

    // Re-collection must follow deletion, so it restores the membership.
    const writes: Array<{ action: string; status: number }> = [];
    page.on('response', (res) => {
      const path = new URL(res.url()).pathname;
      const req = res.request();
      if (path === '/api/tracking' && req.method() === 'PUT' && req.postDataJSON().deleted) {
        writes.push({ action: 'delete', status: res.status() });
      }
      if (path === '/api/catalog' && req.method() === 'POST' && req.postDataJSON().track) {
        writes.push({ action: 'track', status: res.status() });
      }
    });
    await page.unroute(syncRoutes);

    await page.getByRole('button', { name: 'Sync library' }).click();
    await waitForSynced(page);

    expect(writes).toEqual([
      { action: 'delete', status: 200 },
      { action: 'track', status: 200 }
    ]);
    await expect(page.locator('section.notice')).toHaveCount(0);
    await expect(card).toHaveCount(1);
    await expect(card).toBeVisible();

    await page.reload();
    await expect(card).toHaveCount(1);
    await expect(card).toBeVisible();
  });
});
