import { expect, test } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import {
  addManualMovie,
  closeEditor,
  getSessionUserId,
  signIn,
  signUp,
  uniqueUser,
  waitForSynced
} from './helpers';

test.describe('Auth & session lifecycle', () => {
  test('sign up lands on empty library, persists across reload, and sign out clears local state', async ({
    page
  }) => {
    const user = uniqueUser('auth-lifecycle');
    const sessionUrl = '**/api/session';
    const session = Promise.withResolvers<void>();
    await page.route(
      sessionUrl,
      async (route) => {
        await session.promise;
        await route.continue();
      },
      { times: 1 }
    );
    try {
      await Promise.all([page.waitForRequest(sessionUrl), page.goto('/')]);
      await expect(page.getByRole('status')).toBeVisible();
    } finally {
      session.resolve();
    }

    const email = page.getByLabel('Email address');
    const displayName = page.getByLabel('Display name');
    const createAccount = page.getByRole('button', { name: 'Create account', exact: true });
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(email).toBeFocused();
    await createAccount.click();
    await expect(displayName).toBeFocused();
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(email).toBeFocused();
    await createAccount.click();
    await displayName.fill(user.name);
    await email.fill(user.email);
    await page.getByLabel('Password').fill(user.password);

    const signUpUrl = '**/api/auth/sign-up/email';
    const signUpRequest = Promise.withResolvers<void>();
    await page.route(
      signUpUrl,
      async (route) => {
        await signUpRequest.promise;
        await route.continue();
      },
      { times: 1 }
    );
    try {
      await Promise.all([page.waitForRequest(signUpUrl), createAccount.click()]);
      const submitting = page.getByRole('button', { name: /^Creat/ });
      await expect(submitting).toBeDisabled();
      await expect(submitting).toHaveAttribute('aria-busy', 'true');
    } finally {
      signUpRequest.resolve();
    }

    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await waitForSynced(page);
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add your first movie' })).toBeVisible();

    const userId = await getSessionUserId(page);
    expect(userId).toBeTruthy();

    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const dbs = await indexedDB.databases();
          return dbs.some((db) => db.name === 'mml-' + id);
        }, userId!)
      )
      .toBe(true);

    // Reload should keep the user signed in.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    // Sign out from Account settings.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await expect(accountDialog).toBeVisible();
    await expect(accountDialog.getByText(user.name)).toBeVisible();
    await expect(accountDialog.getByText(user.email)).toBeVisible();

    await accountDialog.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    // Cached session and per-user IndexedDB must be cleared.
    expect(await getSessionUserId(page)).toBeNull();
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const dbs = await indexedDB.databases();
          return dbs.some((db) => db.name === 'mml-' + id);
        }, userId!)
      )
      .toBe(false);
  });

  test('warns before signing out with unsynced local edits and keeps user signed in on cancel', async ({
    page,
    context
  }) => {
    const user = uniqueUser('auth-unsynced');
    await signUp(page, user);

    await context.setOffline(true);
    await expect(page.locator('header').getByText('Offline')).toBeVisible();

    await addManualMovie(page, { title: 'Unsynced Guard Movie', year: 2024 });
    await expect(page.locator('header').getByText('1 pending')).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await expect(accountDialog).toBeVisible();

    await accountDialog.getByRole('button', { name: 'Sign out' }).click();
    await expect(
      accountDialog.getByText(
        /You have 1 unsynced local edit\. Signing out removes this device’s local copy\./
      )
    ).toBeVisible();
    await expect(accountDialog.getByRole('button', { name: 'Sign out anyway' })).toBeVisible();

    await accountDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(
      accountDialog.getByRole('button', { name: 'Sign out', exact: true })
    ).toBeVisible();
    await accountDialog.getByRole('button', { name: 'Close' }).click();
    await expect(accountDialog).toBeHidden();

    // User remains signed in with the local movie intact.
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(
      page.locator('main section button', { hasText: 'Unsynced Guard Movie' })
    ).toBeVisible();

    await context.setOffline(false);
  });

  test('signing out in one tab reloads a second tab back to sign-in', async ({ page, context }) => {
    const user = uniqueUser('auth-multitab');
    await signUp(page, user);

    const secondTab = await context.newPage();
    await secondTab.goto('/');
    await expect(secondTab.getByRole('heading', { name: 'My library' })).toBeVisible();

    // Sign out from Tab 1.
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await accountDialog.getByRole('button', { name: 'Sign out' }).click();

    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(secondTab.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    await secondTab.close();
  });

  test('rejects a stale tab’s pending catalog write after switching accounts', async ({
    page,
    context,
    browser
  }) => {
    const alice = uniqueUser('stale-alice');
    const bob = uniqueUser('stale-bob');
    const syncedTitle = `Alice's film ${crypto.randomUUID()}`;
    const pendingTitle = `Pending film ${crypto.randomUUID()}`;
    await signUp(page, alice);
    const aliceId = (await getSessionUserId(page))!;
    await addManualMovie(page, { title: syncedTitle });
    await waitForSynced(page);

    const catalogUrl = '**/api/catalog';
    await page.route(catalogUrl, (route) =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue()
    );
    await addManualMovie(page, { title: pendingTitle });
    await expect(page.locator('header').getByText('1 pending', { exact: true })).toBeVisible();

    // Replace the browser's cookie without a storage event: the tab still has Alice's library.
    const headers = { origin: new URL(page.url()).origin };
    const logout = await context.request.post('/api/auth/sign-out', { headers, data: {} });
    expect(logout.ok()).toBe(true);
    const signup = await context.request.post('/api/auth/sign-up/email', { headers, data: bob });
    expect(signup.ok()).toBe(true);
    const {
      user: { id: bobId }
    } = await signup.json();
    expect(await getSessionUserId(page)).toBe(aliceId);
    await expect(
      page.locator('section.cards button.card', { hasText: pendingTitle })
    ).toBeVisible();

    const rejected = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/catalog') && response.request().method() === 'POST'
    );
    await page.unroute(catalogUrl);
    await page.getByRole('button', { name: 'Sync library' }).click();
    const response = await rejected;
    expect(await response.request().headerValue('X-MML-User')).toBe(aliceId);
    expect(response.status()).toBe(401);

    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    expect(await getSessionUserId(page)).toBe(bobId);
    await expect(page.locator('section.cards button.card')).toHaveCount(0);
    const catalog = await page.request.get('/api/catalog', { headers: { 'X-MML-User': bobId } });
    expect(catalog.ok()).toBe(true);
    const entries: CatalogEntry[] = await catalog.json();
    expect(entries.some(({ title }) => title === pendingTitle)).toBe(false);

    const freshContext = await browser.newContext();
    try {
      const freshPage = await freshContext.newPage();
      await signIn(freshPage, alice);
      await expect(freshPage.locator('section.cards button.card h3')).toHaveText([syncedTitle]);
    } finally {
      await freshContext.close();
    }
  });

  test('rejects a stale tab’s pending tracking write and isolates cache, membership, notes and tracking across accounts', async ({
    page,
    context,
    browser
  }) => {
    const alice = uniqueUser('stale-track-alice');
    const bob = uniqueUser('stale-track-bob');
    const sharedTitle = `Shared Isolation Film ${crypto.randomUUID().slice(0, 8)}`;
    await signUp(page, alice);
    const aliceId = (await getSessionUserId(page))!;
    await addManualMovie(page, { title: sharedTitle, notes: 'Alice synced secret' });
    await waitForSynced(page);

    // Block PUT /api/tracking so Alice has a pending tracking edit with private notes.
    const trackingUrl = '**/api/tracking';
    await page.route(trackingUrl, (route) =>
      route.request().method() === 'PUT' ? route.abort('failed') : route.continue()
    );
    await page.locator('section.cards button.card', { hasText: sharedTitle }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await editDialog.getByLabel('Private notes').fill('Alice unsynced stale secret');
    await closeEditor(editDialog);
    await expect(page.locator('header').getByText('1 pending', { exact: true })).toBeVisible();

    // Switch cookie session to Bob without notifying the stale tab.
    const headers = { origin: new URL(page.url()).origin };
    expect((await context.request.post('/api/auth/sign-out', { headers, data: {} })).ok()).toBe(
      true
    );
    const signup = await context.request.post('/api/auth/sign-up/email', { headers, data: bob });
    expect(signup.ok()).toBe(true);
    const {
      user: { id: bobId }
    } = await signup.json();

    // Stale tab attempts to push Alice's pending tracking write -> rejected with 401.
    const rejected = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/tracking') && response.request().method() === 'PUT'
    );
    await page.unroute(trackingUrl);
    await page.getByRole('button', { name: 'Sync library' }).click();
    const response = await rejected;
    expect(await response.request().headerValue('X-MML-User')).toBe(aliceId);
    expect(response.status()).toBe(401);

    // Tab reloads into Bob's clean library without Alice's membership or cache.
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    expect(await getSessionUserId(page)).toBe(bobId);
    await expect(page.locator('section.cards button.card')).toHaveCount(0);

    // Verify neither /api/catalog nor /api/tracking exposes Alice's notes, membership, or tracking to Bob.
    const bobCatalogText = await (
      await page.request.get('/api/catalog', { headers: { 'X-MML-User': bobId } })
    ).text();
    expect(bobCatalogText).not.toContain('Alice synced secret');
    expect(bobCatalogText).not.toContain('Alice unsynced stale secret');
    const bobTracking = await (
      await page.request.get('/api/tracking', { headers: { 'X-MML-User': bobId } })
    ).json();
    expect(bobTracking).toEqual([]);

    // Bob adds his own private movie and notes; verify Alice cannot see Bob's data.
    const bobTitle = `Bob Private Film ${crypto.randomUUID().slice(0, 8)}`;
    await addManualMovie(page, { title: bobTitle, notes: 'Bob private secret' });
    await waitForSynced(page);

    const aliceContext = await browser.newContext();
    try {
      const alicePage = await aliceContext.newPage();
      await signIn(alicePage, alice);
      const aliceCard = alicePage.locator('section.cards button.card', { hasText: sharedTitle });
      await expect(aliceCard).toHaveCount(1);
      await expect(
        alicePage.locator('section.cards button.card', { hasText: bobTitle })
      ).toHaveCount(0);

      await aliceCard.click();
      const aliceEdit = alicePage.getByRole('dialog', { name: 'Edit movie' });
      await expect(aliceEdit.getByLabel('Private notes')).toHaveValue('Alice synced secret');
      await aliceEdit.getByRole('button', { name: 'Close' }).click();

      const aliceCatalogText = await (
        await alicePage.request.get('/api/catalog', { headers: { 'X-MML-User': aliceId } })
      ).text();
      expect(aliceCatalogText).not.toContain('Bob private secret');
      const aliceTrackingText = await (
        await alicePage.request.get('/api/tracking', { headers: { 'X-MML-User': aliceId } })
      ).text();
      expect(aliceTrackingText).not.toContain('Bob private secret');
      expect(aliceTrackingText).not.toContain(bobTitle);
    } finally {
      await aliceContext.close();
    }
  });
});
