import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  addManualMovie,
  closeEditor,
  getSessionUserId,
  signIn,
  signUp,
  uniqueUser
} from './helpers';

const titles = async (page: Page) => {
  const table = page.getByRole('table');
  if (await table.isVisible()) {
    return (await table.locator('tbody tr td:first-child').allTextContents()).map((title) =>
      title.trim()
    );
  }
  return page.locator('main section h3').allTextContents();
};

const optionsFor = (scope: Page | Locator) => scope.getByRole('button', { name: / options$/ });

async function expectRestore(scope: Page, enabled: boolean) {
  const options = optionsFor(scope);
  await options.click();
  const restore = scope.getByRole('button', { name: 'Restore', exact: true });
  if (enabled) await expect(restore).toBeEnabled();
  else await expect(restore).toBeDisabled();
  await options.press('Escape');
}

test('arranges independent Explorers and recovers an empty stack after reload', async ({ page }) => {
  const user = uniqueUser('explorer-stack');
  await signUp(page, user);
  await expect(page.getByRole('button', { name: 'Add your first entry' })).toBeVisible();
  await expect(page.getByLabel('Search library')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add Explorer' })).toHaveCount(0);
  await addManualMovie(page, { title: 'Arrival', year: 2016 });
  await addManualMovie(page, { title: 'Dune', year: 2021 });

  const original = page.getByRole('region', { name: 'Library', exact: true });
  await expect(original.getByRole('heading', { name: 'Library', exact: true })).toHaveCount(1);
  const originalSearch = original.getByLabel('Search library');
  await expect(original.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  const originalOptions = optionsFor(original);
  await originalOptions.press('Enter');
  await expect(originalOptions).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(original.getByRole('button', { name: 'Save', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(originalOptions).toBeFocused();
  await expect(originalOptions).toHaveAttribute('aria-expanded', 'false');
  await originalSearch.fill('Arrival');
  await originalOptions.click();
  await expect(original.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await original.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(original.getByText('View saved')).toBeVisible();

  await originalSearch.fill('Dune');
  await optionsFor(original).click();
  await original.getByRole('button', { name: 'Duplicate Library' }).click();
  const copy = page.getByRole('region', { name: 'Library copy', exact: true });
  await expect(copy.getByLabel('Search library')).toHaveValue('Dune');
  await optionsFor(copy).click();
  await copy.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');
  await expect(originalSearch).toHaveValue('Dune');

  await optionsFor(copy).click();
  await copy.getByRole('button', { name: 'Rename Library copy' }).click();
  await copy.getByLabel('Explorer name').fill('Films');
  await copy.getByRole('button', { name: 'Rename', exact: true }).click();
  const films = page.getByRole('region', { name: 'Films', exact: true });
  await optionsFor(films).click();
  await films.getByRole('button', { name: 'Move Films up' }).click();
  const firstExplorer = page.locator('main > section[aria-label]').first();
  await expect(firstExplorer).toHaveAttribute('aria-label', 'Films');
  await page.reload();
  await expect(firstExplorer).toHaveAttribute('aria-label', 'Films');
  await expect(films.getByLabel('Search library')).toBeVisible();
  await expect(films.getByLabel('Search library')).toHaveValue('Arrival');
  await optionsFor(films).click();
  await expect(films.getByRole('button', { name: /^(Collapse|Expand) Films$/ })).toHaveCount(0);
  await films.getByRole('button', { name: 'Remove Films' }).click();
  await optionsFor(original).click();
  await original.getByRole('button', { name: 'Remove Library', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Add Explorer' })).toBeVisible();
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  await expect(page.getByRole('region', { name: 'Explorer', exact: true })).toBeVisible();
  await expect(page.getByText('2 movies')).toBeVisible();
});

test('confirmed tracking changes update every Explorer without changing their searches', async ({ page }) => {
  await signUp(page, uniqueUser('explorer-shared'));
  await addManualMovie(page, { title: 'Dune', year: 2021, status: 'backlog' });

  const backlog = page.getByRole('region', { name: 'Library', exact: true });
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  const completed = page.getByRole('region', { name: 'Explorer', exact: true });
  await backlog.getByLabel('Search library').fill('Dune');
  await completed.getByLabel('Search library').fill('Du');
  await backlog.getByRole('button', { name: 'Filters' }).click();
  await backlog.getByLabel('Filter by status').selectOption('backlog');
  await completed.getByRole('button', { name: 'Filters' }).click();
  await completed.getByLabel('Filter by status').selectOption('completed');

  const backlogMovie = backlog.locator('section.cards button.card', { hasText: 'Dune' });
  const completedMovie = completed.locator('section.cards button.card', { hasText: 'Dune' });
  await expect(backlogMovie).toBeVisible();
  await expect(completedMovie).toHaveCount(0);
  await backlogMovie.click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await editor.getByLabel('Status').selectOption('completed');
  await expect(editor.getByText('Changes saved')).toBeVisible();
  await closeEditor(editor);

  await expect(backlogMovie).toHaveCount(0);
  await expect(completedMovie).toBeVisible();
  await expect(backlog.getByLabel('Search library')).toHaveValue('Dune');
  await expect(completed.getByLabel('Search library')).toHaveValue('Du');
});

test.describe('Media Explorer persistence, Save and Restore', () => {
  test('Save -> edit -> reload -> fresh device -> Restore without undoing media edits', async ({
    page,
    browser
  }) => {
    const alice = uniqueUser('explorer-save');
    await signUp(page, alice);

    await addManualMovie(page, {
      title: 'Arrival',
      year: 2016,
      status: 'in-progress',
      priority: 'high',
      tags: ['sci-fi']
    });
    await addManualMovie(page, {
      title: 'Dune',
      year: 2021,
      status: 'backlog',
      priority: 'urgent',
      tags: ['sci-fi', 'epic']
    });
    await addManualMovie(page, {
      title: 'Moonlight',
      year: 2016,
      status: 'completed',
      priority: 'normal',
      tags: ['drama']
    });

    const restoreBtn = page.getByRole('button', { name: 'Restore', exact: true });
    const saveBtn = page.getByRole('button', { name: 'Save', exact: true });
    const searchInput = page.getByLabel('Search library');

    // Working and saved snapshots initialize equally: no Modified indicator, Restore disabled.
    await expectRestore(page, false);
    await expect(page.getByText('Modified', { exact: true })).toHaveCount(0);

    // Customize search, filters, sort, and table layout -> shows Modified and enables Restore.
    await page.getByRole('button', { name: 'Filters' }).click();
    const filterTagSave = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await page.getByLabel('Filter by tag').selectOption('sci-fi');
    expect((await filterTagSave).status()).toBe(200);

    const sortSave = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await page.getByLabel('Sort by').selectOption('Title');
    expect((await sortSave).status()).toBe(200);

    const layoutSave = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await page.getByRole('button', { name: 'Switch to list view' }).click();
    expect((await layoutSave).status()).toBe(200);

    await expect(page.getByText('Modified', { exact: true })).toBeVisible();
    await expectRestore(page, true);
    await expect.poll(() => titles(page)).toEqual(['Arrival', 'Dune']);

    // Save replaces the restore point.
    const saveRes = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await optionsFor(page).click();
    await saveBtn.click();
    expect((await saveRes).status()).toBe(200);
    await expect(page.getByText('Modified', { exact: true })).toHaveCount(0);
    await expectRestore(page, false);

    // Edit working view further (search + sort + layout) -> autosaves working view only.
    const workingSearchRes = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await searchInput.fill('Dune');
    expect((await workingSearchRes).status()).toBe(200);
    await expect.poll(() => titles(page)).toEqual(['Dune']);

    const workingLayoutRes = page.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await page.getByRole('button', { name: 'Switch to card view' }).click();
    expect((await workingLayoutRes).status()).toBe(200);
    await expect(page.getByText('Modified', { exact: true })).toBeVisible();
    await expectRestore(page, true);

    // Edit media while working view is modified, and leave editor open before reload to confirm
    // open editors and filters drawer remain transient.
    await page.locator('section.cards button.card', { hasText: 'Dune' }).click();
    const editor = page.getByRole('dialog', { name: 'Edit movie' });
    await expect(editor).toBeVisible();
    await editor.getByLabel('Status').selectOption('completed');
    await expect(editor.getByText('Changes saved')).toBeVisible();

    // Reload: shows latest confirmed working view (NOT saved view), editor and filters drawer are closed.
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Edit movie' })).toHaveCount(0);
    await expect(page.getByLabel('Filter by tag')).toHaveCount(0);
    await expect(searchInput).toHaveValue('Dune');
    await expect(page.getByLabel('Sort by')).toHaveValue('Title');
    await expect(page.locator('section.cards')).toHaveCount(1);
    await expect.poll(() => titles(page)).toEqual(['Dune']);
    await expect(page.getByText('Modified', { exact: true })).toBeVisible();
    await expectRestore(page, true);

    // Fresh device also receives the latest confirmed working view, not the saved view.
    const freshContext = await browser.newContext();
    try {
      const fresh = await freshContext.newPage();
      await signIn(fresh, alice);
      await expect(fresh.getByLabel('Search library')).toHaveValue('Dune');
      await expect(fresh.getByLabel('Sort by')).toHaveValue('Title');
      await expect(fresh.locator('section.cards')).toHaveCount(1);
      await expect(fresh.getByText('Modified', { exact: true })).toBeVisible();
      await expectRestore(fresh, true);

      // Restore persists a copy of the saved view without undoing the Dune media edit.
      const restoreRes = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await optionsFor(page).click();
      await restoreBtn.click();
      expect((await restoreRes).status()).toBe(200);
      await expect(searchInput).toHaveValue('');
      await expect(page.getByLabel('Sort by')).toHaveValue('Title');
      await expect(page.locator('section.cards')).toHaveCount(0);
      await expect(page.getByRole('table')).toBeVisible();
      await expect.poll(() => titles(page)).toEqual(['Arrival', 'Dune']);
      await expect(page.getByText('Modified', { exact: true })).toHaveCount(0);
      await expectRestore(page, false);

      // Reload confirms Restore persisted and Dune's status edit was NOT undone.
      await page.reload();
      await expect(searchInput).toHaveValue('');
      await expect(page.locator('section.cards')).toHaveCount(0);
      await expect.poll(() => titles(page)).toEqual(['Arrival', 'Dune']);
      await expect(page.getByText('Modified', { exact: true })).toHaveCount(0);

      await page.getByRole('button', { name: 'Open Dune' }).click();
      const restoredEditor = page.getByRole('dialog', { name: 'Edit movie' });
      await expect(restoredEditor.getByLabel('Status')).toHaveValue('completed');
      await closeEditor(restoredEditor);

      // Fresh device reloads and sees the restored view as well.
      await fresh.reload();
      await expect(fresh.getByLabel('Search library')).toHaveValue('');
      await expect(fresh.locator('section.cards')).toHaveCount(0);
      await expect.poll(() => titles(fresh)).toEqual(['Arrival', 'Dune']);
    } finally {
      await freshContext.close();
    }
  });

  test('handles pending saves, failed/lost saves with explicit retry, stale responses, and focus refresh with drafts', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('explorer-resilience');
    await signUp(page, user);
    await addManualMovie(page, { title: 'Arrival', year: 2016 });
    await addManualMovie(page, { title: 'Dune', year: 2021 });

    const otherContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await signIn(other, user);

      // 1. Pending state + lost response + explicit Retry with identical Idempotency-Key.
      const gate = Promise.withResolvers<void>();
      const received = Promise.withResolvers<void>();
      const keys: string[] = [];
      await page.route('**/api/explorers', async (route) => {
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

      const searchInput = page.getByLabel('Search library');
      await searchInput.fill('Dune');
      await received.promise;
      await expect(page.getByText('Saving view…')).toBeVisible();
      await optionsFor(page).click();
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
      await optionsFor(page).press('Escape');

      // Release with network abort after server committed -> failed state with Retry save and preserved draft.
      gate.resolve();
      const retryBtn = page.getByRole('button', { name: 'Retry save' });
      await expect(retryBtn).toBeVisible();
      await expect(searchInput).toHaveValue('Dune');

      // 2. Focus refresh while local failed draft is active: refreshes media without erasing draft!
      await addManualMovie(other, { title: 'Dune: Part Two', year: 2024 });
      const focusRefresh = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers/layout') && res.request().method() === 'GET'
      );
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await focusRefresh;
      await expect(searchInput).toHaveValue('Dune');
      await expect(retryBtn).toBeVisible();
      await expect.poll(() => titles(page)).toEqual(['Dune: Part Two', 'Dune']);

      // Explicit retry replays the original Idempotency-Key and confirms cleanly.
      const retryRes = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await retryBtn.click();
      expect((await retryRes).status()).toBe(200);
      await expect(retryBtn).toHaveCount(0);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
      await page.unroute('**/api/explorers');

      // 3. Stale GET response arriving after a newer PUT must NOT roll back the view!
      const staleGate = Promise.withResolvers<void>();
      const staleCaptured = Promise.withResolvers<void>();
      const staleDelivered = Promise.withResolvers<void>();
      let heldGet = false;
      await page.route('**/api/explorers/layout', async (route) => {
        if (route.request().method() === 'GET' && !heldGet) {
          heldGet = true;
          const response = await route.fetch();
          const body = await response.body();
          staleCaptured.resolve();
          await staleGate.promise;
          await route.fulfill({ response, body });
          staleDelivered.resolve();
          return;
        }
        return route.continue();
      });

      // Trigger focus refresh -> captures older version ('Dune') on GET and holds it.
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await staleCaptured.promise;

      // Save a newer working view ('Arrival') while older GET is still in flight.
      const newerPut = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await searchInput.fill('Arrival');
      expect((await newerPut).status()).toBe(200);
      await expect(searchInput).toHaveValue('Arrival');

      // Release the stale GET response -> must be ignored!
      staleGate.resolve();
      await staleDelivered.promise;
      await page.unroute('**/api/explorers/layout');
      await expect(searchInput).toHaveValue('Arrival');
      await expect.poll(() => titles(page)).toEqual(['Arrival']);

      // 4. Stale PUT conflict (409): another device saves ahead of this tab -> preserves draft!
      await other.reload();
      await expect(other.getByLabel('Search library')).toHaveValue('Arrival');
      const otherPut = other.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await other.getByLabel('Search library').fill('Dune: Part Two');
      expect((await otherPut).status()).toBe(200);

      const conflictRes = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await searchInput.fill('Local draft');
      expect((await conflictRes).status()).toBe(409);
      await expect(
        page.getByText('This view changed elsewhere. Your draft is preserved.')
      ).toBeVisible();
      await expect(searchInput).toHaveValue('Local draft');

      // User can explicitly load the latest confirmed view from the conflict banner.
      await page.getByRole('button', { name: 'Load latest' }).click();
      await expect(searchInput).toHaveValue('Dune: Part Two');
      await expect.poll(() => titles(page)).toEqual(['Dune: Part Two']);
    } finally {
      await otherContext.close();
    }
  });

  test('isolates explorer views between accounts and blocks mismatched user headers', async ({
    page: alicePage,
    browser
  }) => {
    const alice = uniqueUser('explorer-alice');
    const bob = uniqueUser('explorer-bob');
    await signUp(alicePage, alice);
    await addManualMovie(alicePage, { title: 'Alice Film', year: 2024 });

    const alicePut = alicePage.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await alicePage.getByLabel('Search library').fill('Alice Film');
    expect((await alicePut).status()).toBe(200);
    const aliceSave = alicePage.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await optionsFor(alicePage).click();
    await alicePage.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await aliceSave).status()).toBe(200);

    const aliceId = (await getSessionUserId(alicePage))!;
    const aliceExplorersRes = await alicePage.request.get('/api/explorers', {
      headers: { 'X-MML-User': aliceId }
    });
    expect(aliceExplorersRes.ok()).toBe(true);
    const [aliceExplorer] = await aliceExplorersRes.json();

    const bobContext = await browser.newContext();
    try {
      const bobPage = await bobContext.newPage();
      await signUp(bobPage, bob);
      await addManualMovie(bobPage, { title: 'Bob Film', year: 2025 });

      // Bob starts with an unmodified default Explorer, never sees Alice's search.
      await expect(bobPage.getByLabel('Search library')).toHaveValue('');
      await expectRestore(bobPage, false);

      const bobId = (await getSessionUserId(bobPage))!;
      // Mismatched X-MML-User header is rejected with 401.
      const mismatched = await bobPage.request.get('/api/explorers', {
        headers: { 'X-MML-User': aliceId }
      });
      expect(mismatched.status()).toBe(401);

      // Bob probing Alice's Explorer ID with his own valid session gets 404.
      const crossAccountPut = await bobPage.request.put('/api/explorers', {
        headers: {
          'X-MML-User': bobId,
          'Idempotency-Key': crypto.randomUUID()
        },
        data: {
          kind: 'restore',
          id: aliceExplorer.id,
          version: aliceExplorer.version
        }
      });
      expect(crossAccountPut.status()).toBe(404);

      // Alice's Explorer remains unchanged.
      await alicePage.reload();
      await expect(alicePage.getByLabel('Search library')).toHaveValue('Alice Film');
    } finally {
      await bobContext.close();
    }
  });
});
