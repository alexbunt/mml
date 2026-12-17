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
  test('queues offline create/edit/delete across offline reload and syncs to a fresh context', async ({
    page,
    context,
    browser
  }) => {
    const user = uniqueUser('offline-sync');
    await signUp(page, user);
    await waitForServiceWorkerReady(page);

    await addManualMovie(page, { title: 'Online Base', year: 2015, notes: 'Original notes' });
    await addManualMovie(page, { title: 'Delete While Offline', year: 2016 });
    await waitForSynced(page);

    // Go offline and perform create, edit, and soft-delete.
    await context.setOffline(true);
    await expect(page.locator('header').getByText('Offline')).toBeVisible();

    await addManualMovie(page, { title: 'Created Offline', year: 2024, tags: ['offline'] });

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

    await expect(page.locator('header').getByText('3 pending')).toBeVisible();

    // Reload while still offline: SW shell + cached session + IndexedDB preserve everything.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.locator('header').getByText('Offline')).toBeVisible();
    await expect(page.locator('header').getByText('3 pending')).toBeVisible();
    await expect(
      page.locator('section.cards button.card', { hasText: 'Created Offline' })
    ).toBeVisible();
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

      await expect(
        secondPage.locator('section.cards button.card', { hasText: 'Created Offline' })
      ).toBeVisible();
      await expect(
        secondPage.locator('section.cards button.card', { hasText: 'Delete While Offline' })
      ).toHaveCount(0);

      const syncedBase = secondPage.locator('section.cards button.card', {
        hasText: 'Online Base'
      });
      await expect(syncedBase).toBeVisible();
      await syncedBase.click();
      const secondDialog = secondPage.getByRole('dialog', { name: 'Edit movie' });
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

      // Device A edits and syncs both movies to version 2.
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

      // Device B goes offline and edits the same movies from stale version 1.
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

    const matrix = {
      title: 'The Matrix',
      year: 1999,
      tmdbId: 603,
      poster: 'https://image.tmdb.org/t/p/w500/matrix-poster.jpg',
      overview: 'A computer hacker learns about the true nature of reality.',
      runtime: 136
    };
    const reloaded = {
      title: 'The Matrix Reloaded',
      year: 2003,
      tmdbId: 604,
      poster: null,
      overview: 'Neo and the rebel leaders estimate they have 72 hours.',
      runtime: 138
    };

    await page.route('https://image.tmdb.org/**', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: TINY_PNG })
    );
    await page.route(/\/api\/search(\/|\?|$)/, async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/search/603') {
        await route.fulfill({ json: matrix });
        return;
      }
      await route.fulfill({ json: [matrix, reloaded] });
    });

    // Search and add The Matrix via TMDB.
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add movie' });
    await addDialog.getByLabel('Movie title').fill('Matrix');
    await addDialog.getByRole('button', { name: 'Search' }).click();

    await expect(addDialog.getByRole('button', { name: /The Matrix 1999/ })).toBeVisible();
    await expect(addDialog.getByRole('button', { name: /The Matrix Reloaded 2003/ })).toBeVisible();

    await addDialog.getByRole('button', { name: /The Matrix 1999/ }).click();
    await expect(addDialog.getByRole('heading', { name: 'The Matrix 1999' })).toBeVisible();
    await expect(addDialog.getByText(matrix.overview)).toBeVisible();
    await expect(addDialog.getByLabel('Runtime (min)')).toHaveValue('136');

    await addDialog.getByRole('button', { name: 'Add to library' }).click();
    await expect(addDialog).toBeHidden();
    await waitForSynced(page);

    // Reopening search marks The Matrix as disabled "In library".
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    await addDialog.getByLabel('Movie title').fill('Matrix');
    await addDialog.getByRole('button', { name: 'Search' }).click();

    const duplicateBtn = addDialog.getByRole('button', { name: /The Matrix 1999/ });
    await expect(duplicateBtn).toBeDisabled();
    await expect(duplicateBtn).toContainText('In library');
    await expect(addDialog.getByRole('button', { name: /The Matrix Reloaded 2003/ })).toBeEnabled();
    await addDialog.getByRole('button', { name: 'Close' }).click();
    await expect(addDialog).toBeHidden();

    // Simulate sync outage while deleting and re-adding the same TMDB movie.
    await page.route('**/api/movies', (route) => route.abort('failed'));

    await page.locator('section.cards button.card', { hasText: 'The Matrix' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.locator('header').getByText('1 pending')).toBeVisible();

    // Re-add the same tmdbId while the delete is still pending locally.
    await page.getByRole('button', { name: 'Add movie', exact: true }).click();
    await addDialog.getByLabel('Movie title').fill('Matrix');
    await addDialog.getByRole('button', { name: 'Search' }).click();
    await addDialog.getByRole('button', { name: /The Matrix 1999/ }).click();
    await addDialog.getByRole('button', { name: 'Add to library' }).click();
    await expect(addDialog).toBeHidden();
    await expect(page.locator('header').getByText('2 pending')).toBeVisible();

    // Restore /api/movies and capture PUT ordering and statuses to verify delete-before-insert.
    const putOutcomes: Array<{ deleted: boolean; status: number }> = [];
    page.on('response', (res) => {
      if (new URL(res.url()).pathname === '/api/movies' && res.request().method() === 'PUT') {
        const body = res.request().postDataJSON() as { deleted: boolean };
        putOutcomes.push({ deleted: body.deleted, status: res.status() });
      }
    });
    await page.unroute('**/api/movies');

    await page.getByRole('button', { name: 'Sync library' }).click();
    await waitForSynced(page);

    expect(putOutcomes).toEqual([
      { deleted: true, status: 200 },
      { deleted: false, status: 200 }
    ]);
    await expect(page.locator('section.notice')).toHaveCount(0);
    await expect(
      page.locator('section.cards button.card', { hasText: 'The Matrix' })
    ).toBeVisible();

    await page.reload();
    await expect(
      page.locator('section.cards button.card', { hasText: 'The Matrix' })
    ).toBeVisible();
  });
});
