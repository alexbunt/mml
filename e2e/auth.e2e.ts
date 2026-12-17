import { expect, test } from '@playwright/test';
import { addManualMovie, getSessionUserId, signUp, uniqueUser } from './helpers';

test.describe('Auth & session lifecycle', () => {
  test('sign up lands on empty library, persists across reload, and sign out clears local state', async ({
    page
  }) => {
    const user = uniqueUser('auth-lifecycle');
    await signUp(page, user);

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
    await page.getByRole('button', { name: 'Account settings' }).click();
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

    await page.getByRole('button', { name: 'Account settings' }).click();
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
    await page.getByRole('button', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await accountDialog.getByRole('button', { name: 'Sign out' }).click();

    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(secondTab.getByRole('heading', { name: 'Welcome back' })).toBeVisible();

    await secondTab.close();
  });
});
