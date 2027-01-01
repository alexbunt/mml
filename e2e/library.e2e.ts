import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { closeEditor, getSessionUserId, seedMovies, signUp, uniqueUser } from './helpers';

test.describe('Library CRUD, tracking, queue, filtering & export', () => {
  test('tracks a movie from Backlog to Watching, Watched, History, and Rewatch', async ({
    page
  }) => {
    const user = uniqueUser('lib-tracking');
    await signUp(page, user);

    await seedMovies(page, [{ title: 'Inception', year: 2010, runtime: 148 }]);

    const libraryCard = page.locator('section.cards button.card', { hasText: 'Inception' });
    await expect(libraryCard).toBeVisible();
    await expect(libraryCard).toContainText('2010 · Backlog');

    // Transition to Watching with partial progress.
    await libraryCard.click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByRole('heading', { name: /Inception/ })).toBeVisible();
    await expect(editDialog.getByLabel('Title', { exact: true })).toHaveCount(0);
    await expect(editDialog.getByLabel('Year', { exact: true })).toHaveCount(0);
    await expect(editDialog.getByLabel('Runtime (min)', { exact: true })).toHaveCount(0);
    await editDialog.getByRole('tab', { name: 'Tracking' }).click();
    await editDialog.getByLabel('Status').selectOption('in-progress');
    await editDialog.getByLabel('Progress (min)').fill('60');
    const watchingCard = page.locator('.watching button', { hasText: 'Inception' });
    await closeEditor(editDialog);
    await expect(watchingCard).toContainText('60 / 148 min');

    // Appears in Continue watching with progress bar.
    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeVisible();
    const progress = watchingCard.locator('progress');
    await expect(progress).toHaveAttribute('value', '60');
    await expect(progress).toHaveAttribute('max', '148');

    // Mark as Watched -> auto-fills progress to runtime and disables progress field.
    await watchingCard.click();
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('tab', { name: 'Tracking' }).click();
    await editDialog.getByLabel('Status').selectOption('completed');
    const progressInput = editDialog.getByLabel('Progress (min)');
    await expect(progressInput).toHaveValue('148');
    await expect(progressInput).toBeDisabled();
    await closeEditor(editDialog);

    await expect(page.getByRole('heading', { name: 'Continue watching' })).toBeHidden();

    // Appears in History tab as Watched.
    await page
      .getByRole('navigation', { name: 'Library views' })
      .getByRole('button', { name: 'History' })
      .click();
    const history = page.getByRole('region', { name: 'History', exact: true });
    const historyRows = history.getByRole('button');
    await expect(historyRows).toHaveCount(1);
    await expect(historyRows.first()).toContainText('Inception');
    await expect(historyRows.first()).toContainText('Watched');

    // Click Rewatch -> resets progress to 0 and adds a second viewing entry.
    await historyRows.first().click();
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('tab', { name: 'Tracking' }).click();
    await expect(editDialog.getByText('Viewing history (1)')).toBeVisible();
    await editDialog.getByRole('button', { name: 'Rewatch' }).click();

    await expect(editDialog.getByLabel('Status')).toHaveValue('in-progress');
    await expect(editDialog.getByLabel('Progress (min)')).toHaveValue('0');
    await expect(editDialog.getByText('Viewing history (2)')).toBeVisible();
    await closeEditor(editDialog);
    await page.reload();
    await page
      .getByRole('navigation', { name: 'Library views' })
      .getByRole('button', { name: 'History' })
      .click();

    // History retains both viewings, and Continue watching shows 0 / 148 min.
    await expect(historyRows).toHaveCount(2);
    await expect(history).toContainText('Started');
    await expect(history).toContainText('Watched');

    await page
      .getByRole('navigation', { name: 'Library views' })
      .getByRole('button', { name: 'Library' })
      .click();
    await expect(page.locator('.watching button', { hasText: 'Inception' })).toContainText(
      '0 / 148 min'
    );
  });

  test('supports search, filters, sorting, and cards/table display without a Favourites tab', async ({
    page
  }) => {
    const user = uniqueUser('lib-filters');
    await signUp(page, user);

    // Add 3 movies with distinct Recent, Title, Rating, and Priority orders.
    await seedMovies(page, [
      {
        title: 'Middle Ground',
        year: 2022,
        status: 'in-progress',
        priority: 'urgent',
        rating: 8,
        tags: ['sci-fi', 'drama']
      },
      {
        title: 'Zeta Horizon',
        year: 2021,
        status: 'backlog',
        priority: 'low',
        rating: 9,
        tags: ['sci-fi', 'space']
      },
      {
        title: 'Alpha Drift',
        year: 2019,
        status: 'completed',
        priority: 'high',
        rating: 7,
        favourite: true,
        tags: ['action']
      }
    ]);

    const cardTitles = () => page.locator('section.cards button.card h3').allTextContents();
    await expect(page.getByText('3 movies')).toBeVisible();

    // Default sort is Recent (most recently updated first).
    await expect.poll(cardTitles).toEqual(['Alpha Drift', 'Zeta Horizon', 'Middle Ground']);

    // Search filter.
    const searchInput = page.getByLabel('Search library');
    await searchInput.fill('Alpha');
    await expect(page.getByText('1 movie')).toBeVisible();
    await expect.poll(cardTitles).toEqual(['Alpha Drift']);
    await searchInput.fill('');
    await expect(page.getByText('3 movies')).toBeVisible();

    // Filters panel: status, priority, tag, and Reset.
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Filter by status').selectOption('completed');
    await expect(page.getByText('1 movie')).toBeVisible();
    await expect.poll(cardTitles).toEqual(['Alpha Drift']);
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByLabel('Filter by status')).toBeHidden();
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(page.getByLabel('Filter by tracked')).toHaveValue('true');
    await expect(page.getByLabel('Filter by status')).toHaveValue('');
    await expect(page.getByText('3 movies')).toBeVisible();
    await page.getByLabel('Filter by priority').selectOption('urgent');
    await expect.poll(cardTitles).toEqual(['Middle Ground']);
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByLabel('Filter by priority')).toBeHidden();

    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Filter by tags').selectOption('sci-fi');
    await expect(page.getByText('2 movies')).toBeVisible();
    await expect.poll(cardTitles).toEqual(['Zeta Horizon', 'Middle Ground']);
    await page.getByRole('button', { name: 'Reset' }).click();
    await expect(page.getByLabel('Filter by tags')).toBeHidden();
    await page.getByRole('button', { name: 'Filters' }).click();
    await expect(page.getByLabel('Filter by tracked')).toHaveValue('true');
    await expect(page.getByText('3 movies')).toBeVisible();

    // Sorting: Title, Rating, Priority, Recent.
    const sortSelect = page.getByLabel('Sort field');
    await sortSelect.selectOption('title');
    await expect.poll(cardTitles).toEqual(['Alpha Drift', 'Middle Ground', 'Zeta Horizon']);

    await sortSelect.selectOption('rating');
    await expect.poll(cardTitles).toEqual(['Zeta Horizon', 'Middle Ground', 'Alpha Drift']);

    await sortSelect.selectOption('priority');
    await expect.poll(cardTitles).toEqual(['Middle Ground', 'Alpha Drift', 'Zeta Horizon']);

    await sortSelect.selectOption('recent');
    await expect.poll(cardTitles).toEqual(['Alpha Drift', 'Zeta Horizon', 'Middle Ground']);

    // Cards / table display.
    await page.getByRole('button', { name: 'Display', exact: true }).click();
    const layoutGroup = page
      .getByRole('region', { name: 'Display settings' })
      .getByRole('group', { name: 'Layout' });
    await layoutGroup.getByRole('button', { name: 'Table', exact: true }).click();
    const table = page.getByRole('table');
    await expect(table).toBeVisible();
    await expect(table).toContainText('Alpha Drift');
    await expect(table).toContainText('Zeta Horizon');
    await expect(table).toContainText('Middle Ground');
    await expect(page.locator('section.cards')).toHaveCount(0);

    await layoutGroup.getByRole('button', { name: 'Cards', exact: true }).click();
    await expect.poll(cardTitles).toEqual(['Alpha Drift', 'Zeta Horizon', 'Middle Ground']);

    // Favourites nav tab is removed; the favourite Tracking field filters directly in the Explorer.
    await expect(
      page
        .getByRole('navigation', { name: 'Library views' })
        .getByRole('button', { name: 'Favourites' })
    ).toHaveCount(0);
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    await page.getByLabel('Filter by favourite').selectOption('true');
    await expect(page.getByText('1 movie')).toBeVisible();
    await expect.poll(cardTitles).toEqual(['Alpha Drift']);
  });

  test('reorders queued movies and persists order from server after reload', async ({ page }) => {
    const user = uniqueUser('lib-queue');
    await signUp(page, user);

    await seedMovies(page, [
      { title: 'Queue First', status: 'queued' },
      { title: 'Queue Second', status: 'queued' },
      { title: 'Queue Third', status: 'queued' }
    ]);

    const nav = page.getByRole('navigation', { name: 'Library views' });
    await nav.getByRole('button', { name: 'Queue' }).click();

    const queueTitles = () => page.locator('main .row button > strong').allTextContents();
    await expect.poll(queueTitles).toEqual(['Queue First', 'Queue Second', 'Queue Third']);
    await expect(page.getByRole('button', { name: 'Move Queue First up' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Move Queue Third down' })).toBeDisabled();

    await page.getByRole('button', { name: 'Move Queue Third up' }).click();
    await expect.poll(queueTitles).toEqual(['Queue First', 'Queue Third', 'Queue Second']);

    await page.getByRole('button', { name: 'Move Queue First down' }).click();
    await expect.poll(queueTitles).toEqual(['Queue Third', 'Queue First', 'Queue Second']);

    // Reload and verify the server-persisted queue order.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'My library' })).toBeVisible();
    await nav.getByRole('button', { name: 'Queue' }).click();
    await expect.poll(queueTitles).toEqual(['Queue Third', 'Queue First', 'Queue Second']);
  });

  test('scrolls large Queue and History lists without mounting every row', async ({ page }) => {
    test.setTimeout(120_000);
    await signUp(page, uniqueUser('virtual-lists'));
    await seedMovies(
      page,
      Array.from({ length: 80 }, (_, index) => ({
        title: `Virtual movie ${String(index + 1).padStart(3, '0')}`,
        status: 'queued' as const
      }))
    );
    const headers = { 'X-MML-User': (await getSessionUserId(page))! };
    const response = await page.request.get('/api/tracking', { headers });
    expect(response.ok()).toBe(true);
    const items = await response.json();
    const first = items.find(
      (item: { entry: { title: string } }) => item.entry.title === 'Virtual movie 001'
    );
    const history = Array.from({ length: 90 }, (_, index) => ({
      started: null,
      finished: new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10)
    }));
    const saved = await page.request.put('/api/tracking', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: { ...first.tracking, history }
    });
    expect(saved.ok()).toBe(true);
    await page.reload();

    const nav = page.getByRole('navigation', { name: 'Library views' });
    await nav.getByRole('button', { name: 'Queue' }).click();
    const queue = page.getByRole('region', { name: 'Queue' });
    await expect(queue.getByText('Virtual movie 001')).toBeVisible();
    expect(await queue.locator('[data-index]').count()).toBeLessThan(40);
    const boundary = queue.locator('[data-index]').last();
    const nextIndex = Number(await boundary.getAttribute('data-index')) + 1;
    await boundary
      .locator('button:not(:disabled)')
      .last()
      .evaluate((button: HTMLButtonElement) => button.focus({ preventScroll: true }));
    await page.keyboard.press('Tab');
    await expect(queue.locator(`[data-index="${nextIndex}"] button`).first()).toBeFocused();
    await queue.evaluate((element) => {
      element.scrollTop = 0;
    });
    const firstMove = queue.getByRole('button', { name: 'Move Virtual movie 001 down' });
    await firstMove.focus();
    await queue.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(queue.getByText('Virtual movie 080')).toBeVisible();
    await expect(firstMove).toBeFocused();
    expect(await queue.locator('[data-index]').count()).toBeLessThan(40);
    await expect(queue.getByRole('button', { name: 'Move Virtual movie 080 down' })).toBeDisabled();
    await queue.getByRole('button', { name: 'Move Virtual movie 080 up' }).click();
    await expect(
      queue
        .locator('.row')
        .filter({ hasText: 'Virtual movie 080' })
        .getByText('79', { exact: true })
    ).toBeVisible();
    const queueEntry = queue.getByRole('button', { name: /^Virtual movie 080/ });
    await queueEntry.click();
    await expect(page.getByRole('dialog', { name: 'Edit movie' })).toBeVisible();
    await closeEditor(page.getByRole('dialog', { name: 'Edit movie' }));
    await expect(queueEntry).toBeFocused();

    await nav.getByRole('button', { name: 'History' }).click();
    const list = page.getByRole('region', { name: 'History' });
    await expect(list.getByText('2024-03-30')).toBeVisible();
    expect(await list.locator('[data-index]').count()).toBeLessThan(40);
    await list.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(list.getByText('2024-01-01')).toBeVisible();
    expect(await list.locator('[data-index]').count()).toBeLessThan(40);
    const historyEntry = list.getByRole('button', { name: /2024-01-01/ });
    await historyEntry.click();
    await expect(page.getByRole('dialog', { name: 'Edit movie' })).toBeVisible();
    await closeEditor(page.getByRole('dialog', { name: 'Edit movie' }));
    await expect(historyEntry).toBeFocused();
  });

  test('exports library as valid mml-library.json', async ({ page }) => {
    const user = uniqueUser('lib-export');
    await signUp(page, user);

    await seedMovies(page, [
      { title: 'Export One', year: 2020, rating: 8 },
      { title: 'Export Two', year: 2024, favourite: true }
    ]);

    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Account settings' }).click();
    const accountDialog = page.getByRole('dialog', { name: 'Account settings' });
    await expect(accountDialog).toBeVisible();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      accountDialog.getByRole('button', { name: 'Export JSON' }).click()
    ]);

    expect(download.suggestedFilename()).toBe('mml-library.json');
    const filePath = await download.path();
    expect(filePath).toBeTruthy();

    const parsed = JSON.parse(await readFile(filePath!, 'utf8')) as Array<{
      entry: { title: string; year: number | null };
      tracking: { favourite: boolean };
    }>;
    expect(parsed).toHaveLength(2);
    expect(parsed.map((item) => item.entry.title).sort()).toEqual(['Export One', 'Export Two']);
    expect(parsed.find((item) => item.entry.title === 'Export Two')?.tracking.favourite).toBe(true);
  });

  test('removes a movie from the library while retaining its tracking history', async ({
    page
  }) => {
    const user = uniqueUser('lib-delete');
    await signUp(page, user);

    await seedMovies(page, [{ title: 'Disposable Film', year: 2018 }]);

    await page.locator('section.cards button.card', { hasText: 'Disposable Film' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit movie' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByRole('tab', { name: 'Tracking' }).click();
    await editDialog.getByLabel('Status').selectOption('completed');
    await expect(editDialog.getByText('Changes saved')).toBeVisible();

    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await expect(
      editDialog.getByText(
        'Remove Disposable Film from your library? Its tracking and viewing history will be retained.'
      )
    ).toBeVisible();

    // Cancel returns to editing without deleting.
    await editDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(editDialog.getByLabel('Status')).toHaveValue('completed');

    // Confirm deletion.
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await editDialog.getByRole('button', { name: 'Remove movie' }).click();
    await expect(editDialog).toBeHidden();

    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    // Reload confirms soft-delete persisted on the server.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    const response = await page.request.get('/api/tracking', {
      headers: { 'X-MML-User': (await getSessionUserId(page))! }
    });
    await expect(response).toBeOK();
    const items = await response.json();
    const removed = items.find(
      (item: { entry: { title: string } }) => item.entry.title === 'Disposable Film'
    );
    expect(removed.tracking.deleted).toBe(true);
    expect(removed.tracking.status).toBe('completed');
    expect(removed.tracking.history).toHaveLength(1);
  });
});
