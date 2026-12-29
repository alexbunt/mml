import { expect, test } from '@playwright/test';
import { getSessionUserId, seedMovies, signIn, signUp, uniqueUser } from './helpers';

test.describe('Auth & session lifecycle', () => {
  test('sign up persists across reload and sign out ends the session', async ({ page }) => {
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
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    expect(await getSessionUserId(page)).toBeTruthy();

    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await expect(accountDialog.getByText(user.name)).toBeVisible();
    await expect(accountDialog.getByText(user.email)).toBeVisible();
    await accountDialog.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    expect(await getSessionUserId(page)).toBeNull();

    await email.fill(user.email);
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
  });

  test('requires a server session and allows retry after a connection failure', async ({
    page
  }) => {
    await page.route('**/api/session', (route) => route.abort('failed'), { times: 1 });
    await page.goto('/');
    await expect(page.getByRole('alert')).toHaveText('Connect to the server to sign in.');
    await expect(page.getByRole('heading', { name: 'My library' })).toBeHidden();
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  });

  test('rejects stale account writes and isolates private tracking', async ({
    page,
    context,
    browser
  }) => {
    const alice = uniqueUser('stale-alice');
    const bob = uniqueUser('stale-bob');
    const title = `Alice's film ${crypto.randomUUID()}`;
    await signUp(page, alice);
    const aliceId = (await getSessionUserId(page))!;
    await seedMovies(page, [{ title, review: 'Alice private review' }]);

    const headers = { origin: new URL(page.url()).origin };
    expect((await context.request.post('/api/auth/sign-out', { headers, data: {} })).ok()).toBe(
      true
    );
    const signup = await context.request.post('/api/auth/sign-up/email', { headers, data: bob });
    expect(signup.ok()).toBe(true);
    const {
      user: { id: bobId }
    } = await signup.json();

    const stale = await context.request.put('/api/tracking', {
      headers: { 'X-MML-User': aliceId },
      data: {}
    });
    expect(stale.status()).toBe(401);
    const tracking = await context.request.get('/api/tracking', {
      headers: { 'X-MML-User': bobId }
    });
    expect(tracking.ok()).toBe(true);
    expect(await tracking.json()).toEqual([]);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    await expect(page.getByText('Alice private review')).toBeHidden();

    const freshContext = await browser.newContext();
    try {
      const freshPage = await freshContext.newPage();
      await signIn(freshPage, alice);
      await expect(
        freshPage.locator('section.cards button.card', { hasText: title })
      ).toBeVisible();
      await freshPage.locator('section.cards button.card', { hasText: title }).click();
      await freshPage
        .getByRole('dialog', { name: 'Edit movie' })
        .getByRole('tab', { name: 'Reviews' })
        .click();
      await expect(freshPage.getByLabel('Review', { exact: true })).toHaveValue(
        'Alice private review'
      );
    } finally {
      await freshContext.close();
    }
  });
});
