import { expect, test, type Page } from '@playwright/test';
import { seedMovies, signIn, signUp, uniqueUser } from './helpers';

const card = (page: Page, title: string) =>
  page.locator('section.cards button.card', { hasText: title });

async function editMovie(page: Page, title: string) {
  await card(page, title).click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await expect(editor).toBeVisible();
  return editor;
}

test.describe('Server-confirmed library', () => {
  test('shows confirmed data on a fresh device and isolates personal tracking', async ({
    page,
    browser
  }) => {
    const alice = uniqueUser('confirmed-alice');
    await signUp(page, alice);
    const title = `Private tracking ${crypto.randomUUID()}`;
    await seedMovies(page, [
      { title, year: 2024, review: 'Alice private review', favourite: true }
    ]);

    const fresh = await browser.newContext();
    const aliceDevice = await fresh.newPage();
    await signIn(aliceDevice, alice);
    await expect(card(aliceDevice, title)).toBeVisible();
    const editor = await editMovie(aliceDevice, title);
    await editor.getByRole('tab', { name: 'Reviews' }).click();
    await expect(editor.getByLabel('Review', { exact: true })).toHaveValue('Alice private review');
    await expect(editor.getByRole('button', { name: 'Favourite' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    const other = await browser.newContext();
    const bobPage = await other.newPage();
    await signUp(bobPage, uniqueUser('confirmed-bob'));
    await expect(card(bobPage, title)).toHaveCount(0);
    await bobPage.getByRole('button', { name: 'Add', exact: true }).click();
    const add = bobPage.getByRole('dialog', { name: 'Add media' });
    await add.getByLabel('Search movies and TV').fill(title);
    await add.getByRole('button', { name: /2024.*Add to library$/ }).click();
    await expect(add).toBeHidden();
    const bobEditor = await editMovie(bobPage, title);
    await bobEditor.getByRole('tab', { name: 'Reviews' }).click();
    await expect(bobEditor.getByLabel('Review', { exact: true })).toHaveValue('');
    await bobEditor.getByLabel('Review', { exact: true }).fill('Bob private review');
    await expect(bobEditor.getByText('Changes saved')).toBeVisible();
    await aliceDevice.reload();
    const aliceEditor = await editMovie(aliceDevice, title);
    await aliceEditor.getByRole('tab', { name: 'Reviews' }).click();
    await expect(aliceEditor.getByLabel('Review', { exact: true })).toHaveValue(
      'Alice private review'
    );
    await fresh.close();
    await other.close();
  });

  test('waits for acknowledgement and explicitly retries a lost response without repeating the write', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('lost-response');
    await signUp(page, user);
    const title = `Retry ${crypto.randomUUID()}`;
    await seedMovies(page, [{ title }]);
    const editor = await editMovie(page, title);
    const gate = Promise.withResolvers<void>();
    const received = Promise.withResolvers<void>();
    const keys: string[] = [];
    await page.route('**/api/tracking', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      keys.push(route.request().headers()['idempotency-key']);
      if (keys.length === 1) {
        received.resolve();
        await gate.promise;
        await route.fetch();
        return route.abort('failed');
      }
      return route.continue();
    });

    await editor.getByRole('tab', { name: 'Reviews' }).click();
    await editor.getByLabel('Review', { exact: true }).fill('Saved once');
    await received.promise;
    await expect(editor.getByText('Saving…')).toBeVisible();
    await expect(editor.getByText('Changes saved')).toHaveCount(0);
    gate.resolve();
    await expect(editor.getByRole('button', { name: 'Retry save' })).toBeVisible();
    await expect(editor.getByLabel('Review', { exact: true })).toHaveValue('Saved once');
    await editor.getByRole('button', { name: 'Retry save' }).click();
    await expect(editor.getByText('Changes saved')).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);

    const fresh = await browser.newContext();
    const device = await fresh.newPage();
    await signIn(device, user);
    const confirmed = await editMovie(device, title);
    await confirmed.getByRole('tab', { name: 'Reviews' }).click();
    await expect(confirmed.getByLabel('Review', { exact: true })).toHaveValue('Saved once');
    await fresh.close();
  });

  test('retains last confirmed data after a read failure and recovers only on retry', async ({
    page
  }) => {
    await signUp(page, uniqueUser('read-retry'));
    const title = `Last confirmed ${crypto.randomUUID()}`;
    await seedMovies(page, [{ title }]);
    await expect(card(page, title)).toBeVisible();
    await page.route('**/api/tracking', (route) =>
      route.request().method() === 'GET' ? route.abort('failed') : route.continue()
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText('Data may be stale')).toBeVisible();
    await expect(card(page, title)).toBeVisible();
    await page.unroute('**/api/tracking');
    await expect(page.getByText('Data may be stale')).toBeVisible();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByText('Data may be stale')).toBeHidden();
    await expect(card(page, title)).toBeVisible();
  });

  test('focus refresh preserves a draft while showing another device’s confirmed edit', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('focus-draft');
    await signUp(page, user);
    const title = `Focus ${crypto.randomUUID()}`;
    await seedMovies(page, [{ title }]);
    const fresh = await browser.newContext();
    const other = await fresh.newPage();
    await signIn(other, user);
    const draft = await editMovie(page, title);
    const gate = Promise.withResolvers<void>();
    const received = Promise.withResolvers<void>();
    await page.route('**/api/tracking', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      received.resolve();
      await gate.promise;
      return route.abort('failed');
    });
    await draft.getByRole('tab', { name: 'Reviews' }).click();
    await draft.getByLabel('Review', { exact: true }).fill('Unsent draft');
    await received.promise;
    const remote = await editMovie(other, title);
    await remote.getByRole('tab', { name: 'Tracking' }).click();
    await remote.getByLabel('Status').selectOption('in-progress');
    await expect(remote.getByText('Changes saved')).toBeVisible();

    const refreshed = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/tracking') && response.request().method() === 'GET'
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await refreshed;
    await expect(draft.getByLabel('Review', { exact: true })).toHaveValue('Unsent draft');
    await expect(page.locator('.watching button', { hasText: title })).toHaveCount(1);
    gate.resolve();
    await fresh.close();
  });

  test('rejects a stale Queue move without partially reordering', async ({ page, browser }) => {
    const user = uniqueUser('queue-conflict');
    await signUp(page, user);
    const id = crypto.randomUUID();
    const first = `Queue first ${id}`;
    const second = `Queue second ${id}`;
    const third = `Queue third ${id}`;
    await seedMovies(
      page,
      [first, second, third].map((title) => ({ title, status: 'queued' }))
    );

    const queue = (device: Page) => device.locator('main .row button > strong').allTextContents();
    const openQueue = (device: Page) =>
      device
        .getByRole('navigation', { name: 'Library views' })
        .getByRole('button', { name: 'Queue' })
        .click();
    await openQueue(page);
    await expect.poll(() => queue(page)).toEqual([first, second, third]);

    const context = await browser.newContext();
    const other = await context.newPage();
    await signIn(other, user);
    await openQueue(other);
    await expect.poll(() => queue(other)).toEqual([first, second, third]);
    await other.getByRole('button', { name: `Move ${third} up` }).click();
    await expect.poll(() => queue(other)).toEqual([first, third, second]);

    await expect.poll(() => queue(page)).toEqual([first, second, third]);
    const conflict = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/tracking') && response.request().method() === 'POST'
    );
    await page.getByRole('button', { name: `Move ${first} down` }).click();
    expect((await conflict).status()).toBe(409);
    await expect(page.getByRole('alert').first()).toContainText('Queue changed. Reload and retry.');
    await expect.poll(() => queue(page)).toEqual([first, third, second]);

    await page.reload();
    await openQueue(page);
    await expect.poll(() => queue(page)).toEqual([first, third, second]);
    await context.close();
  });

  test('rejects stale tracking and preserves the conflicting draft for copying', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('tracking-conflict');
    await signUp(page, user);
    const title = `Conflict ${crypto.randomUUID()}`;
    await seedMovies(page, [{ title }]);
    const fresh = await browser.newContext();
    const other = await fresh.newPage();
    await signIn(other, user);
    const draft = await editMovie(page, title);
    const gate = Promise.withResolvers<void>();
    const received = Promise.withResolvers<void>();
    await page.route('**/api/tracking', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      received.resolve();
      await gate.promise;
      return route.continue();
    });
    await draft.getByRole('tab', { name: 'Reviews' }).click();
    await draft.getByLabel('Review', { exact: true }).fill('My conflicting draft');
    await received.promise;
    const remote = await editMovie(other, title);
    await remote.getByRole('tab', { name: 'Reviews' }).click();
    await remote.getByLabel('Review', { exact: true }).fill('Newer confirmed edit');
    await expect(remote.getByText('Changes saved')).toBeVisible();
    gate.resolve();
    await expect(draft.getByText('Your draft is preserved for copying')).toBeVisible();
    await expect(draft.getByLabel('Conflict draft')).toHaveValue(/My conflicting draft/);
    await expect(draft.getByLabel('Review', { exact: true })).toHaveValue('My conflicting draft');
    await draft.getByRole('button', { name: 'Start new edit' }).click();
    await expect(draft.getByLabel('Review', { exact: true })).toHaveValue('Newer confirmed edit');
    await fresh.close();
  });
});
