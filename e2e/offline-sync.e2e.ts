import { expect, test } from '@playwright/test';
import type { LibraryEntry } from '../src/lib/tracking';
import {
  addManualMovie,
  getSessionUserId,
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

    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add media' });
    await addDialog.getByLabel('Search movies and TV').fill(savedTitle);
    await expect(addDialog.getByRole('button', { name: 'Search', exact: true })).toBeDisabled();
    await addDialog.getByRole('button', { name: /2000.*Add to library$/ }).click();
    await expect(addDialog).toBeHidden();

    await addManualMovie(page, { title: duneTitle, year: 1984 }, false);
    await addManualMovie(page, { title: duneTitle, year: 2021, tags: ['offline'] });

    await page.locator('section.cards button.card', { hasText: 'Online Base' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('radio', { name: '4.5 stars' }).click();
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
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await addDialog.getByLabel('Search movies and TV').fill(duneTitle);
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

      await secondPage.getByRole('button', { name: 'Add', exact: true }).click();
      const secondAdd = secondPage.getByRole('dialog', { name: 'Add media' });
      await secondAdd.getByLabel('Search movies and TV').fill(duneTitle);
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
      await expect(secondDialog.getByRole('radio', { name: '4.5 stars' })).toBeChecked();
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
        ['Conflict Keep Local', 'Server edit A1', '4 stars'],
        ['Conflict Use Server', 'Server edit A2', '4.5 stars']
      ] as const) {
        await pageA.locator('section.cards button.card', { hasText: title }).click();
        const dialogA = pageA.getByRole('dialog', { name: 'Edit movie' });
        await dialogA.getByLabel('Private notes').fill(notes);
        await dialogA.getByRole('radio', { name: rating }).click();
        await dialogA.getByRole('button', { name: 'Save changes' }).click();
        await expect(dialogA).toBeHidden();
      }
      await waitForSynced(pageA);

      // Device B goes offline and edits those stale copies.
      await contextB.setOffline(true);
      await expect(pageB.locator('header').getByText('Offline')).toBeVisible();

      for (const [title, notes, rating] of [
        ['Conflict Keep Local', 'Local edit B1', '3 stars'],
        ['Conflict Use Server', 'Local edit B2', '2.5 stars']
      ] as const) {
        await pageB.locator('section.cards button.card', { hasText: title }).click();
        const dialogB = pageB.getByRole('dialog', { name: 'Edit movie' });
        await dialogB.getByLabel('Private notes').fill(notes);
        await dialogB.getByRole('radio', { name: rating }).click();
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
      await expect(dialogA.getByRole('radio', { name: '3 stars' })).toBeChecked();
      await dialogA.getByRole('button', { name: 'Close' }).click();
      await expect(dialogA).toBeHidden();

      await pageA.locator('section.cards button.card', { hasText: 'Conflict Use Server' }).click();
      await expect(dialogA.getByLabel('Private notes')).toHaveValue('Server edit A2');
      await expect(dialogA.getByRole('radio', { name: '4.5 stars' })).toBeChecked();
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
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const addDialog = page.getByRole('dialog', { name: 'Add media' });
    const search = addDialog.getByLabel('Search movies and TV');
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
    await page.getByRole('button', { name: 'Add', exact: true }).click();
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
    await page.getByRole('button', { name: 'Add', exact: true }).click();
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

  test('upgrades populated #37 IndexedDB v2 with lost acknowledgement, retained conflict, and offline queue reorder, syncing to a fresh device', async ({
    page: pageA,
    browser
  }) => {
    const user = uniqueUser('v2-upgrade');
    await signUp(pageA, user);
    const userId = (await getSessionUserId(pageA))!;
    const headers = { 'X-MML-User': userId };

    // Seed server state: Perfect Blue (will have committed PUT A at version 2), Conflict Film, and two queued films.
    await addManualMovie(pageA, { title: 'Perfect Blue', year: 1997, runtime: 81 });
    await addManualMovie(pageA, {
      title: 'Retained Conflict Film',
      year: 2019,
      notes: 'Server v1'
    });
    await addManualMovie(pageA, { title: 'Queue Alpha', status: 'queued' });
    await addManualMovie(pageA, { title: 'Queue Beta', status: 'queued' });
    await waitForSynced(pageA);

    const items: LibraryEntry[] = await (
      await pageA.request.get('/api/tracking', { headers })
    ).json();
    const perfectBlue = items.find((item) => item.entry.title === 'Perfect Blue')!;
    const conflictFilm = items.find((item) => item.entry.title === 'Retained Conflict Film')!;
    const queueAlpha = items.find((item) => item.entry.title === 'Queue Alpha')!;
    const queueBeta = items.find((item) => item.entry.title === 'Queue Beta')!;

    // Server already committed PUT A (version 1 -> 2) with Idempotency-Key keyA,
    // while Device B's #37 Dexie v2 client lost the acknowledgement and also made newer edit B.
    const keyA = crypto.randomUUID();
    const keyB = crypto.randomUUID();
    const putATimestamp = '2026-04-02T10:00:00.000Z';
    const putBTimestamp = '2026-04-02T11:00:00.000Z';
    const committedA = await pageA.request.put('/api/tracking', {
      headers: { ...headers, 'Idempotency-Key': keyA },
      data: {
        ...perfectBlue.tracking,
        status: 'in-progress',
        progress: { format: 'movie', minutes: 35 },
        history: [{ started: '2026-04-02', finished: null }],
        notes: 'edit A',
        updatedAt: putATimestamp
      }
    });
    await expect(committedA).toBeOK();

    // Device B signs in so it has session cookies & SW cached, then replaces its IndexedDB with a #37 Dexie v2 store.
    const contextB = await browser.newContext();
    try {
      const pageB = await contextB.newPage();
      await signIn(pageB, user);
      await waitForServiceWorkerReady(pageB);

      // Navigate to a static asset on the same origin so the SPA's Dexie connection is closed.
      await pageB.goto('/mark.svg');
      await pageB.evaluate(
        async ({
          dbName,
          perfectBlue,
          conflictFilm,
          queueAlpha,
          queueBeta,
          keyA,
          keyB,
          putATimestamp,
          putBTimestamp
        }) => {
          await new Promise<void>((resolve, reject) => {
            const del = indexedDB.deleteDatabase(dbName);
            del.onsuccess = () => resolve();
            del.onerror = () => reject(del.error);
            del.onblocked = () => reject(new Error('deleteDatabase blocked'));
          });

          const toLegacyMovie = (item: LibraryEntry, overrides: Record<string, unknown> = {}) => ({
            id: item.entry.id,
            title: item.entry.title,
            year: item.entry.year,
            tmdbId: null,
            poster: item.entry.poster,
            overview: item.entry.overview,
            runtime: item.entry.format === 'movie' ? (item.entry.metadata.runtime ?? null) : null,
            version: item.tracking.version,
            deleted: item.tracking.deleted,
            status: item.tracking.status === 'in-progress' ? 'watching' : item.tracking.status,
            priority: item.tracking.priority,
            rating: item.tracking.rating,
            favourite: item.tracking.favourite,
            notes: item.tracking.notes,
            tags: item.tracking.tags,
            progress: 'minutes' in item.tracking.progress ? item.tracking.progress.minutes : 0,
            queueOrder: item.tracking.queueOrder,
            history: item.tracking.history,
            updatedAt: item.tracking.updatedAt,
            ...overrides
          });
          const toLegacyCatalog = (item: LibraryEntry) => ({
            id: item.entry.id,
            title: item.entry.title,
            year: item.entry.year,
            tmdbId: null,
            poster: item.entry.poster,
            overview: item.entry.overview,
            runtime: item.entry.format === 'movie' ? (item.entry.metadata.runtime ?? null) : null
          });

          const baseA = toLegacyMovie(perfectBlue);
          const snapshotA = toLegacyMovie(perfectBlue, {
            status: 'watching',
            progress: 35,
            history: [{ started: '2026-04-02', finished: null }],
            notes: 'edit A',
            updatedAt: putATimestamp
          });
          const draftB = {
            ...snapshotA,
            rating: 9.5,
            favourite: true,
            tags: ['anime'],
            updatedAt: putBTimestamp
          };

          const conflictServer = toLegacyMovie(conflictFilm, {
            version: 2,
            notes: 'Server conflict copy'
          });
          const conflictLocal = toLegacyMovie(conflictFilm, {
            version: 1,
            notes: 'Local conflict copy'
          });

          // Dexie version(2) maps to raw IndexedDB version 20.
          await new Promise<void>((resolve, reject) => {
            const open = indexedDB.open(dbName, 20);
            open.onupgradeneeded = () => {
              const db = open.result;
              const movies = db.createObjectStore('movies', { keyPath: 'movie.id' });
              movies.createIndex('movie.tmdbId', 'movie.tmdbId', { unique: false });
              const catalog = db.createObjectStore('catalog', { keyPath: 'id' });
              catalog.createIndex('tmdbId', 'tmdbId', { unique: false });
              const ops = db.createObjectStore('catalogOps', { keyPath: 'key' });
              ops.createIndex('after', 'after', { unique: false });
            };
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const db = open.result;
              const tx = db.transaction(['movies', 'catalog'], 'readwrite');
              const cat = tx.objectStore('catalog');
              for (const item of [perfectBlue, conflictFilm, queueAlpha, queueBeta]) {
                cat.put(toLegacyCatalog(item));
              }
              const movies = tx.objectStore('movies');
              movies.put({
                movie: draftB,
                base: baseA,
                pending: keyB,
                sending: { key: keyA, movie: snapshotA }
              });
              movies.put({
                movie: conflictLocal,
                base: toLegacyMovie(conflictFilm),
                pending: crypto.randomUUID(),
                conflict: conflictServer
              });
              movies.put({ movie: toLegacyMovie(queueAlpha) });
              movies.put({ movie: toLegacyMovie(queueBeta) });
              tx.oncomplete = () => {
                db.close();
                resolve();
              };
              tx.onerror = () => {
                db.close();
                reject(tx.error);
              };
            };
          });
        },
        {
          dbName: 'mml-' + userId,
          perfectBlue,
          conflictFilm,
          queueAlpha,
          queueBeta,
          keyA,
          keyB,
          putATimestamp,
          putBTimestamp
        }
      );

      // Boot offline so Dexie upgrades v2 -> v5 in place without network.
      await contextB.setOffline(true);
      await pageB.goto('/');
      await expect(pageB.getByRole('heading', { name: 'My library' })).toBeVisible();
      await expect(pageB.locator('header').getByText('Offline')).toBeVisible();

      // Upgraded Perfect Blue displays "Watching" and 35 / 81 min; retained conflict is visible.
      await expect(
        pageB.locator('section.cards button.card', { hasText: 'Perfect Blue' })
      ).toContainText('1997 · Watching');
      await expect(pageB.locator('.watching button', { hasText: 'Perfect Blue' })).toContainText(
        '35 / 81 min'
      );
      const conflictNotice = pageB.locator('section.notice', { hasText: 'Retained Conflict Film' });
      await expect(conflictNotice).toContainText('Edited on another device.');

      // Reorder Queue while offline and confirm everything survives a second offline reload.
      const navB = pageB.getByRole('navigation', { name: 'Library views' });
      await navB.getByRole('button', { name: 'Queue', exact: true }).click();
      const queueTitlesB = () => pageB.locator('main .row button > strong').allTextContents();
      await expect.poll(queueTitlesB).toEqual(['Queue Alpha', 'Queue Beta']);
      await pageB.getByRole('button', { name: 'Move Queue Beta up' }).click();
      await expect.poll(queueTitlesB).toEqual(['Queue Beta', 'Queue Alpha']);

      await pageB.reload();
      await expect(pageB.locator('header').getByText('Offline')).toBeVisible();
      await expect(conflictNotice).toContainText('Edited on another device.');
      await navB.getByRole('button', { name: 'Queue', exact: true }).click();
      await expect.poll(queueTitlesB).toEqual(['Queue Beta', 'Queue Alpha']);

      // Reconnect: lost ACK PUT A replays cleanly, newer edit B rebases onto v2 -> v3 with no 409,
      // and we resolve the retained conflict with Use server.
      await contextB.setOffline(false);
      await expect(pageB.locator('header').getByText('Offline')).toBeHidden();
      await conflictNotice.getByRole('button', { name: 'Use server' }).click();
      await expect(conflictNotice).toBeHidden();
      await waitForSynced(pageB);
      await expect(pageB.locator('section.notice')).toHaveCount(0);

      // Verify restored & rebased data on a fresh device (Context C).
      const contextC = await browser.newContext();
      try {
        const pageC = await contextC.newPage();
        await signIn(pageC, user);

        await expect(
          pageC.locator('section.cards button.card', { hasText: 'Perfect Blue' })
        ).toContainText('1997 · Watching');
        await expect(pageC.locator('.watching button', { hasText: 'Perfect Blue' })).toContainText(
          '35 / 81 min'
        );

        await pageC.locator('section.cards button.card', { hasText: 'Perfect Blue' }).click();
        const dialogC = pageC.getByRole('dialog', { name: 'Edit movie' });
        await expect(dialogC.getByLabel('Progress (min)')).toHaveValue('35');
        await expect(dialogC.getByText('4.75 / 5')).toBeVisible();
        await expect(dialogC.getByLabel('Tags')).toHaveValue('anime');
        await expect(dialogC.getByLabel('Private notes')).toHaveValue('edit A');
        await expect(dialogC.getByText('Viewing history (1)')).toBeVisible();
        await dialogC.getByRole('button', { name: 'Close' }).click();

        const navC = pageC.getByRole('navigation', { name: 'Library views' });
        await navC.getByRole('button', { name: 'Queue', exact: true }).click();
        await expect
          .poll(() => pageC.locator('main .row button > strong').allTextContents())
          .toEqual(['Queue Beta', 'Queue Alpha']);
      } finally {
        await contextC.close();
      }
    } finally {
      await contextB.close();
    }
  });

  test('completes movie flows offline (progress, complete, rewatch, rate, favourite, tag, filter, reorder) with Watching label and history surviving reload and sync', async ({
    page,
    context,
    browser
  }) => {
    const user = uniqueUser('offline-flows');
    await signUp(page, user);
    await waitForServiceWorkerReady(page);

    await addManualMovie(page, { title: 'Offline Hero', year: 2020, runtime: 120 });
    await addManualMovie(page, { title: 'Offline Queue First', year: 2021, status: 'queued' });
    await waitForSynced(page);

    await context.setOffline(true);
    await expect(page.locator('header').getByText('Offline')).toBeVisible();

    // Edit progress, rate, favourite, tag -> confirm "Watching" label is visible.
    const heroCard = page.locator('section.cards button.card', { hasText: 'Offline Hero' });
    await heroCard.click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await editDialog.getByLabel('Status').selectOption('in-progress');
    await editDialog.getByLabel('Progress (min)').fill('45');
    await editDialog.getByRole('radio', { name: '4.5 stars' }).click();
    await editDialog.getByRole('button', { name: 'Favourite' }).click();
    await editDialog.getByLabel('Tags').fill('neo-noir');
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();

    await expect(heroCard).toContainText('2020 · Watching');
    await expect(page.locator('.watching button', { hasText: 'Offline Hero' })).toContainText(
      '45 / 120 min'
    );

    // Filter offline by status and tag.
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Filter by status').selectOption('in-progress');
    await page.getByLabel('Filter by tag').selectOption('neo-noir');
    await expect(page.locator('section.cards button.card')).toHaveCount(1);
    await expect(heroCard).toBeVisible();
    await page.getByRole('button', { name: 'Reset' }).click();

    // Complete offline -> auto-fills progress to 120, then Rewatch -> status in-progress, progress 0, 2 viewings.
    await heroCard.click();
    await editDialog.getByLabel('Status').selectOption('completed');
    await expect(editDialog.getByLabel('Progress (min)')).toHaveValue('120');
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();

    const nav = page.getByRole('navigation', { name: 'Library views' });
    await nav.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.locator('main > button.row')).toHaveCount(1);
    await page.locator('main > button.row').first().click();
    await editDialog.getByRole('button', { name: 'Rewatch' }).click();
    await expect(editDialog.getByLabel('Status')).toHaveValue('in-progress');
    await expect(editDialog.getByLabel('Progress (min)')).toHaveValue('0');
    await expect(editDialog.getByText('Viewing history (2)')).toBeVisible();
    await editDialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(editDialog).toBeHidden();
    await expect(page.locator('main > button.row')).toHaveCount(2);

    // Add a second queued movie offline and reorder in Queue.
    await nav.getByRole('button', { name: 'Library', exact: true }).click();
    await addManualMovie(page, { title: 'Offline Queue Second', year: 2022, status: 'queued' });
    await nav.getByRole('button', { name: 'Queue', exact: true }).click();
    const queueTitles = () => page.locator('main .row button > strong').allTextContents();
    await expect.poll(queueTitles).toEqual(['Offline Queue First', 'Offline Queue Second']);
    await page.getByRole('button', { name: 'Move Offline Queue Second up' }).click();
    await expect.poll(queueTitles).toEqual(['Offline Queue Second', 'Offline Queue First']);

    // Reload offline and confirm Watching label, history, and Queue order survive.
    await page.reload();
    await expect(page.locator('header').getByText('Offline')).toBeVisible();
    await expect(heroCard).toContainText('2020 · Watching');
    await expect(page.locator('.watching button', { hasText: 'Offline Hero' })).toContainText(
      '0 / 120 min'
    );
    await nav.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.locator('main > button.row')).toHaveCount(2);
    await nav.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect.poll(queueTitles).toEqual(['Offline Queue Second', 'Offline Queue First']);

    // Reconnect and sync, then verify in a fresh browser context.
    await context.setOffline(false);
    await expect(page.locator('header').getByText('Offline')).toBeHidden();
    await waitForSynced(page);

    const freshContext = await browser.newContext();
    try {
      const freshPage = await freshContext.newPage();
      await signIn(freshPage, user);

      const freshHero = freshPage.locator('section.cards button.card', { hasText: 'Offline Hero' });
      await expect(freshHero).toContainText('2020 · Watching');
      await expect(
        freshPage.locator('.watching button', { hasText: 'Offline Hero' })
      ).toContainText('0 / 120 min');

      const freshNav = freshPage.getByRole('navigation', { name: 'Library views' });
      await freshNav.getByRole('button', { name: 'Favourites', exact: true }).click();
      await expect(freshHero).toBeVisible();

      await freshNav.getByRole('button', { name: 'History', exact: true }).click();
      await expect(freshPage.locator('main > button.row')).toHaveCount(2);
      await expect(freshPage.locator('main')).toContainText('Started');
      await expect(freshPage.locator('main')).toContainText('Watched');

      await freshNav.getByRole('button', { name: 'Queue', exact: true }).click();
      await expect
        .poll(() => freshPage.locator('main .row button > strong').allTextContents())
        .toEqual(['Offline Queue Second', 'Offline Queue First']);
    } finally {
      await freshContext.close();
    }
  });
});
