import { expect, test, type Locator, type Page } from '@playwright/test';
import postgres from 'postgres';
import { closeEditor, getSessionUserId, seedMovies, signIn, signUp, uniqueUser } from './helpers';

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

async function ensureFiltersOpen(scope: Page | Locator) {
  const button = scope.getByRole('button', { name: 'Filters', exact: true });
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
}

async function ensureDisplayOpen(scope: Page | Locator) {
  const button = scope.getByRole('button', { name: 'Display', exact: true });
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  const panel = scope.getByRole('region', { name: 'Display settings' });
  await expect(panel).toBeVisible();
  return panel;
}

async function setLayout(scope: Page | Locator, layout: 'Cards' | 'Table') {
  const panel = await ensureDisplayOpen(scope);
  await panel
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: layout, exact: true })
    .click();
}

async function presets(scope: Page | Locator, page: Page) {
  await ensureFiltersOpen(scope);
  await scope.getByRole('button', { name: 'Manage…', exact: true }).click();
  return page.getByRole('dialog', { name: 'Manage filter presets' });
}

function presetRow(dialog: Locator, title: string) {
  return dialog
    .getByRole('list', { name: 'Saved filter presets' })
    .getByRole('listitem')
    .filter({
      has: dialog.page().getByRole('button', { name: `Actions for ${title}`, exact: true })
    });
}

async function presetAction(dialog: Locator, title: string, action: string) {
  await dialog.getByRole('button', { name: `Actions for ${title}`, exact: true }).click();
  await dialog
    .getByRole('menu', { name: `${title} actions` })
    .getByRole('menuitem', { name: action, exact: true })
    .click();
}

async function savePreset(dialog: Locator, title: string) {
  await dialog.getByRole('button', { name: 'Save current filters as…' }).click();
  const form = dialog.getByRole('form', { name: 'Save new filter preset' });
  await form.getByRole('textbox', { name: 'Preset title' }).fill(title);
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog.getByText('Preset saved.')).toBeVisible();
}

async function applyPreset(scope: Page | Locator, title: string) {
  await ensureFiltersOpen(scope);
  await scope.getByLabel('Filter preset').selectOption({ label: title });
}

test('limits ordered results, reorders sorts, and persists the limit', async ({ page }) => {
  await signUp(page, uniqueUser('explorer-limit'));
  const movies = Array.from({ length: 12 }, (_, index) => ({
    title: `Limit ${String(index + 1).padStart(2, '0')}`,
    year: 2012 - index,
    rating: 7 - index / 2
  }));
  await seedMovies(page, movies);

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await ensureFiltersOpen(library);
  await library.getByLabel('Sort field').first().selectOption('title');
  await library.getByLabel('Direction').first().selectOption('asc');
  await library.getByRole('button', { name: 'Add sort' }).click();
  await library.getByLabel('Sort field').nth(1).selectOption('rating');
  await library.getByLabel('Direction').nth(1).selectOption('asc');
  await library.getByLabel('Result limit').fill('10');
  await expect.poll(() => titles(page)).toEqual(movies.slice(0, 10).map((movie) => movie.title));

  await library.getByRole('button', { name: 'Move sort 2 up' }).click();
  const reversed = movies.map((movie) => movie.title).reverse();
  await expect.poll(() => titles(page)).toEqual(reversed.slice(0, 10));

  await page.reload();
  await ensureFiltersOpen(library);
  await expect(library.getByLabel('Result limit')).toHaveValue('10');
  await expect.poll(() => titles(page)).toEqual(reversed.slice(0, 10));

  await library.getByLabel('Result limit').fill('');
  await expect.poll(() => titles(page)).toEqual(reversed);
});

test('copies generic filters and ordered sorts into independent preset views', async ({ page }) => {
  await signUp(page, uniqueUser('explorer-query'));
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };
  for (const [title, rating] of [
    ['Query Alpha', 8],
    ['Query Beta', 9],
    ['Query Backlog', null]
  ] as const) {
    const created = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title,
          year: null,
          poster: null,
          overview: '',
          classifications: [],
          references: [],
          metadata: { runtime: null }
        },
        track: true
      }
    });
    await expect(created).toBeOK();
    if (rating !== null) {
      const { library } = await created.json();
      const saved = await page.request.put('/api/tracking', {
        headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        data: { ...library.tracking, status: 'completed', rating }
      });
      await expect(saved).toBeOK();
    }
  }
  await page.reload();

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Filters' }).click();
  await library.getByRole('button', { name: 'Add rule' }).first().click();
  await library.getByRole('combobox', { name: 'Field', exact: true }).last().selectOption('status');
  await library
    .getByRole('combobox', { name: 'Value', exact: true })
    .last()
    .selectOption('completed');
  await library.getByRole('combobox', { name: 'Sort field' }).first().selectOption('rating');
  await library.getByRole('combobox', { name: 'Direction' }).first().selectOption('desc');
  await library.getByRole('button', { name: 'Add sort' }).click();
  await library.getByRole('combobox', { name: 'Sort field' }).nth(1).selectOption('title');
  await expect.poll(() => titles(page)).toEqual(['Query Beta', 'Query Alpha']);

  const dialog = await presets(library, page);
  await savePreset(dialog, 'Completed by rating');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  const copy = page.getByRole('region', { name: 'Explorer', exact: true });
  await applyPreset(copy, 'Completed by rating');
  await expect
    .poll(() => copy.locator('section.cards h3').allTextContents())
    .toEqual(['Query Beta', 'Query Alpha']);
  await copy.getByLabel('Search library').fill('Alpha');
  await expect
    .poll(() => copy.locator('section.cards h3').allTextContents())
    .toEqual(['Query Alpha']);
  await expect
    .poll(() => library.locator('section.cards h3').allTextContents())
    .toEqual(['Query Beta', 'Query Alpha']);
  await ensureFiltersOpen(copy);
  await copy.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(copy.getByLabel('Search library')).toHaveValue('');
  await expect
    .poll(() => copy.locator('section.cards h3').allTextContents())
    .toEqual(['Query Beta', 'Query Alpha']);
});

test('arranges independent Explorers and recovers an empty stack after reload', async ({
  page
}) => {
  await signUp(page, uniqueUser('explorer-stack'));
  await expect(page.getByRole('button', { name: 'Add your first entry' })).toBeVisible();
  await expect(page.getByLabel('Search library')).toHaveCount(0);
  await seedMovies(page, [
    { title: 'Arrival', year: 2016 },
    { title: 'Dune', year: 2021 }
  ]);

  const original = page.getByRole('region', { name: 'Library', exact: true });
  const originalOptions = optionsFor(original);
  await originalOptions.press('Enter');
  await expect(originalOptions).toHaveAttribute('aria-expanded', 'true');
  await expect(original.getByRole('button', { name: 'Presets…' })).toHaveCount(0);
  await expect(original.getByRole('button', { name: 'Reset display' })).toHaveCount(0);
  await expect(original.getByRole('button', { name: 'Restore', exact: true })).toHaveCount(0);
  await expect(original.getByRole('button', { name: 'Duplicate Library' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(originalOptions).toBeFocused();
  await original.getByLabel('Search library').fill('Arrival');
  const dialog = await presets(original, page);
  await savePreset(dialog, 'Arrival view');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await original.getByLabel('Search library').fill('Dune');
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  const copy = page.getByRole('region', { name: 'Explorer', exact: true });
  await applyPreset(copy, 'Arrival view');
  await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');
  await expect(original.getByLabel('Search library')).toHaveValue('Dune');

  await optionsFor(copy).click();
  await copy.getByRole('button', { name: 'Rename Explorer' }).click();
  await copy.getByLabel('Explorer name').fill('Films');
  await copy.getByRole('button', { name: 'Rename', exact: true }).click();
  const films = page.getByRole('region', { name: 'Films', exact: true });
  await optionsFor(films).click();
  await films.getByRole('button', { name: 'Move Films up' }).click();
  const firstExplorer = page.locator('main > section[aria-label]').first();
  await expect(firstExplorer).toHaveAttribute('aria-label', 'Films');
  await page.reload();
  await expect(firstExplorer).toHaveAttribute('aria-label', 'Films');
  await expect(films.getByLabel('Search library')).toHaveValue('Arrival');
  await optionsFor(films).click();
  await films.getByRole('button', { name: 'Remove Films' }).click();
  await optionsFor(original).click();
  await original.getByRole('button', { name: 'Remove Library', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  await expect(page.getByRole('region', { name: 'Explorer', exact: true })).toBeVisible();
  await expect(page.getByText('2 movies')).toBeVisible();
});

test('confirmed tracking changes update every Explorer without changing their searches', async ({
  page
}) => {
  await signUp(page, uniqueUser('explorer-shared'));
  await seedMovies(page, [{ title: 'Dune', year: 2021 }]);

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

test.describe('Inline table editing', () => {
  test('navigates with the keyboard, cancels dropdowns, toggles favourite, and reverts changes', async ({
    page
  }) => {
    await signUp(page, uniqueUser('inline-keys'));
    await seedMovies(page, [{ title: 'Keyboard Alpha' }, { title: 'Keyboard Beta' }]);

    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');
    await ensureFiltersOpen(library);
    await library.getByLabel('Sort field').selectOption('title');
    await library.getByLabel('Direction').first().selectOption('asc');
    const alphaStatus = library.getByRole('button', { name: 'Edit Status for Keyboard Alpha' });
    const betaStatus = library.getByRole('button', { name: 'Edit Status for Keyboard Beta' });
    await alphaStatus.focus();
    await page.keyboard.press('ArrowDown');
    await expect(betaStatus).toBeFocused();
    await page.keyboard.press('Enter');
    const status = library.getByLabel('Status for Keyboard Beta', { exact: true });
    await status.press('Escape');
    await expect(betaStatus).toBeFocused();
    await expect(betaStatus).toContainText('Backlog');

    await betaStatus.press('Enter');
    await library.getByLabel('Status for Keyboard Beta', { exact: true }).selectOption('queued');
    await expect(betaStatus).toContainText('Queued');
    const revertStatus = library.getByRole('button', { name: 'Revert Status for Keyboard Beta' });
    await expect(revertStatus).toBeVisible();
    await revertStatus.click();
    await expect(betaStatus).toContainText('Backlog');
    await expect(revertStatus).toHaveCount(0);

    const favourite = library.getByRole('button', { name: 'Edit Favourite for Keyboard Alpha' });
    await favourite.press('Space');
    await expect(favourite).toHaveAttribute('aria-pressed', 'true');
    await expect(favourite).toContainText('Yes');
    await expect(
      library.getByRole('button', { name: 'Revert Favourite for Keyboard Alpha' })
    ).toBeVisible();
    await page.reload();
    await expect(favourite).toHaveAttribute('aria-pressed', 'true');
    await expect(betaStatus).toContainText('Backlog');
  });

  test('saves rating, priority, and tags inline', async ({ page }) => {
    await signUp(page, uniqueUser('inline-fields'));
    await seedMovies(page, [{ title: 'Inline fields' }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');

    const rating = library.getByRole('radiogroup', {
      name: 'Rating for Inline fields',
      exact: true
    });
    const fourStars = rating.getByRole('radio', { name: '4 stars', exact: true });
    await fourStars.click();
    await expect(fourStars).toHaveAttribute('aria-checked', 'true');
    const revertRating = library.getByRole('button', { name: 'Revert Rating for Inline fields' });
    await expect(revertRating).toBeVisible();
    await revertRating.click();
    await expect(fourStars).toHaveAttribute('aria-checked', 'false');
    await fourStars.click();
    await expect(fourStars).toHaveAttribute('aria-checked', 'true');

    const priorityButton = library.getByRole('button', { name: 'Edit Priority for Inline fields' });
    await priorityButton.click();
    const priority = library.getByLabel('Priority for Inline fields', { exact: true });
    await priority.selectOption('high');
    await expect(priorityButton).toContainText('High');
    await expect(
      library.getByRole('button', { name: 'Revert Priority for Inline fields' })
    ).toBeVisible();

    const tagsButton = library.getByRole('button', { name: 'Edit Tag for Inline fields' });
    await tagsButton.click();
    const tags = library.getByLabel('Tag for Inline fields', { exact: true });
    await tags.fill('drama, mystery');
    await tags.press('Control+Enter');
    await expect(tagsButton).toContainText('drama');
    await expect(tagsButton).toContainText('mystery');
    await page.reload();
    await expect(fourStars).toHaveAttribute('aria-checked', 'true');
    await expect(priorityButton).toContainText('High');
    await expect(tagsButton).toContainText('mystery');
  });

  test('rejects progress beyond runtime and applies status side effects after confirmation', async ({
    page
  }) => {
    await signUp(page, uniqueUser('inline-progress'));
    await seedMovies(page, [{ title: 'Inline runtime', runtime: 90 }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');
    await library.getByRole('button', { name: 'Configure fields' }).click();
    await library.getByRole('checkbox', { name: 'Progress minutes', exact: true }).check();
    const progressButton = library.getByRole('button', {
      name: 'Edit Progress minutes for Inline runtime'
    });
    await progressButton.click();
    const progress = library.getByLabel('Progress minutes for Inline runtime', { exact: true });
    await progress.fill('91');
    await progress.press('Enter');
    await expect(library.getByText(/progress exceeds runtime/i)).toBeVisible();
    await expect(progress).toHaveValue('91');
    await progress.press('Escape');
    await expect(progressButton).toContainText('0');

    const statusButton = library.getByRole('button', { name: 'Edit Status for Inline runtime' });
    await statusButton.click();
    const status = library.getByLabel('Status for Inline runtime', { exact: true });
    await status.selectOption('completed');
    await expect(statusButton).toContainText('Watched');
    await expect(progressButton).toContainText('90');
    await page.reload();
    await expect(progressButton).toContainText('90');
  });

  test('propagates confirmed status changes to another Explorer and Queue', async ({ page }) => {
    await signUp(page, uniqueUser('inline-views'));
    await seedMovies(page, [{ title: 'Inline queue', status: 'backlog' }]);
    const backlog = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(backlog, 'Table');
    await ensureFiltersOpen(backlog);
    await backlog.getByLabel('Filter by status').selectOption('backlog');
    await page.getByRole('button', { name: 'Add Explorer' }).click();
    const queued = page.getByRole('region', { name: 'Explorer', exact: true });
    await ensureFiltersOpen(queued);
    await queued.getByLabel('Filter by status').selectOption('queued');
    await expect(queued.getByText('Inline queue')).toHaveCount(0);

    const received = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    await page.route('**/api/tracking', async (route) => {
      if (route.request().method() !== 'PUT') return route.continue();
      received.resolve();
      await gate.promise;
      return route.continue();
    });
    await backlog.getByRole('button', { name: 'Edit Status for Inline queue' }).click();
    const status = backlog.getByLabel('Status for Inline queue', { exact: true });
    await status.selectOption('queued');
    await received.promise;
    await expect(backlog.locator('tbody tr', { hasText: 'Inline queue' })).toBeVisible();
    await expect(queued.getByText('Inline queue')).toHaveCount(0);
    gate.resolve();
    await expect(backlog.locator('tbody tr', { hasText: 'Inline queue' })).toHaveCount(0);
    await expect(
      queued.locator('section.cards button.card', { hasText: 'Inline queue' })
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Library views' })
      .getByRole('button', { name: 'Queue' })
      .click();
    await expect(page.locator('main .row button', { hasText: 'Inline queue' })).toBeVisible();
  });

  test('edits an untracked part without changing the wrong entry', async ({ page }) => {
    await signUp(page, uniqueUser('inline-part'));
    await seedMovies(page, [{ title: 'Inline part anchor' }]);
    const headers = { 'X-MML-User': (await getSessionUserId(page))! };
    const seriesId = crypto.randomUUID();
    const seriesTitle = `Inline part series ${seriesId}`;
    const chapterTitle = `Inline untracked chapter ${seriesId}`;
    let chapterId = crypto.randomUUID();
    for (const entry of [
      {
        id: seriesId,
        format: 'series',
        title: seriesTitle,
        metadata: {}
      },
      {
        id: chapterId,
        format: 'chapter',
        title: chapterTitle,
        metadata: { parentId: seriesId, number: 1 }
      }
    ]) {
      const response = await page.request.post('/api/catalog', {
        headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        data: {
          entry: {
            ...entry,
            year: null,
            poster: null,
            overview: '',
            classifications: [],
            references: []
          },
          track: false
        }
      });
      await expect(response).toBeOK();
      if (entry.format === 'chapter') chapterId = (await response.json()).entry.id;
    }
    await page.reload();
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');
    await ensureFiltersOpen(library);
    await library.getByLabel('Filter by tracked').selectOption('false');
    await library.getByRole('button', { name: 'Select Catalog entries' }).click();
    const picker = page.getByRole('dialog', { name: 'Select Catalog entries' });
    await picker.getByLabel('Search Catalog').fill(chapterTitle);
    await picker.getByRole('checkbox', { name: chapterTitle }).check();
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await library.getByLabel('Search library').fill(chapterTitle);
    await expect(library.getByRole('row').filter({ hasText: chapterTitle })).toContainText(
      seriesTitle
    );
    const statusButton = library.getByRole('button', { name: `Edit Status for ${chapterTitle}` });
    await statusButton.click();
    const status = library.getByLabel(`Status for ${chapterTitle}`, { exact: true });
    await status.selectOption('queued');
    await expect(statusButton).toHaveCount(0);
    await library.getByLabel('Filter by tracked').selectOption('true');
    await expect(library.getByText(chapterTitle)).toBeVisible();
    const response = await page.request.get('/api/tracking', { headers });
    await expect(response).toBeOK();
    const entries: { entry: { id: string }; tracking: { status: string } }[] =
      await response.json();
    expect(entries.find(({ entry }) => entry.id === chapterId)?.tracking.status).toBe('queued');
    expect(entries.some(({ entry }) => entry.id === seriesId)).toBe(false);
  });

  test('rejects a conflicting private note without overwriting the remote note', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('inline-conflict');
    await signUp(page, user);
    await seedMovies(page, [{ title: 'Inline conflict', notes: 'Original' }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');
    await library.getByRole('button', { name: 'Configure fields' }).click();
    await library.getByRole('checkbox', { name: 'Notes', exact: true }).check();

    const context = await browser.newContext();
    try {
      const other = await context.newPage();
      await signIn(other, user);
      await library.getByRole('button', { name: 'Edit Notes for Inline conflict' }).click();
      const notes = library.getByLabel('Notes for Inline conflict', { exact: true });
      await notes.fill('Local private draft');

      await other.getByRole('button', { name: 'Open Inline conflict' }).click();
      const editor = other.getByRole('dialog', { name: 'Edit movie' });
      await editor.getByLabel('Private notes').fill('Remote confirmed note');
      await expect(editor.getByText('Changes saved')).toBeVisible();

      await notes.press('Control+Enter');
      await expect(
        library.getByRole('group', { name: 'Edit Notes for Inline conflict' }).getByRole('alert')
      ).toBeVisible();
      await expect(notes).toHaveValue('Local private draft');
      await other.reload();
      await other.getByRole('button', { name: 'Open Inline conflict' }).click();
      await expect(
        other.getByRole('dialog', { name: 'Edit movie' }).getByLabel('Private notes')
      ).toHaveValue('Remote confirmed note');
    } finally {
      await context.close();
    }
  });

  test('rejects an invalid viewing history without saving it', async ({ page }) => {
    await signUp(page, uniqueUser('inline-history'));
    await seedMovies(page, [{ title: 'Inline dates' }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await setLayout(library, 'Table');
    await library.getByRole('button', { name: 'Configure fields' }).click();
    await library.getByRole('checkbox', { name: 'History started', exact: true }).check();
    const button = library.getByRole('button', { name: 'Edit History started for Inline dates' });
    await button.click();
    const editor = library.getByRole('group', { name: 'Edit History started for Inline dates' });
    await editor.getByRole('button', { name: 'Add date' }).click();
    await editor.getByLabel('Start date').fill('2025-02-02');
    await editor.getByLabel('Finish date').fill('2025-02-01');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(editor.getByRole('alert')).toContainText('finish must not precede start');
    await editor.getByLabel('Finish date').fill('2025-02-03');
    await editor.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(button).toContainText('2025-02-02');
    await page.reload();
    await expect(button).toContainText('2025-02-02');
  });
});

test.describe('Media Explorer persistence and presets', () => {
  test('copies a filter preset across Explorers and devices without altering display layout', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('explorer-preset');
    await signUp(page, user);
    await seedMovies(page, [
      { title: 'Arrival', year: 2016, tags: ['sci-fi'] },
      { title: 'Dune', year: 2021, tags: ['sci-fi'] },
      { title: 'Moonlight', year: 2016, tags: ['drama'] }
    ]);

    const library = page.getByRole('region', { name: 'Library', exact: true });
    await library.getByRole('button', { name: 'Filters' }).click();
    await library.getByLabel('Filter by tag').selectOption('sci-fi');
    await library.getByLabel('Sort field').selectOption('title');
    await setLayout(library, 'Table');
    await expect.poll(() => titles(page)).toEqual(['Arrival', 'Dune']);
    let dialog = await presets(library, page);
    await savePreset(dialog, 'Science fiction');
    const row = presetRow(dialog, 'Science fiction');
    await expect(row).toHaveCount(1);
    await expect(presetRow(dialog, 'Tracked').filter({ hasText: 'Selected' })).toHaveCount(1);
    await expect(row.getByText('Selected', { exact: true })).toHaveCount(0);
    await presetAction(dialog, 'Science fiction', 'View settings');
    const settings = dialog.getByRole('region', { name: 'Settings for Science fiction' });
    await expect(settings).toContainText('Tag');
    await expect(settings).toContainText('sci-fi');
    await expect(settings).toContainText('Sort');
    await expect(settings).toContainText('Title');
    await expect(settings).not.toContainText('Layout');
    await expect(settings).toContainText('Search');
    await expect(dialog.getByRole('list', { name: 'Saved filter presets' })).toBeHidden();
    await dialog.getByRole('button', { name: 'Back to filter presets' }).click();
    await expect(
      dialog.getByRole('button', { name: 'Actions for Science fiction', exact: true })
    ).toBeFocused();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await applyPreset(library, 'Science fiction');
    await expect(library.getByRole('table')).toBeVisible();
    await library.getByLabel('Search library').fill('Dune');
    await setLayout(library, 'Cards');
    dialog = await presets(library, page);
    await expect(
      presetRow(dialog, 'Science fiction').getByText('Selected', { exact: true })
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    await page.getByRole('button', { name: 'Add Explorer' }).click();
    const copy = page.getByRole('region', { name: 'Explorer', exact: true });
    await applyPreset(copy, 'Science fiction');
    await expect(copy.getByLabel('Search library')).toHaveValue('');
    await expect(copy.getByRole('table')).toHaveCount(0);
    await expect
      .poll(() => copy.locator('section.cards h3').allTextContents())
      .toEqual(['Arrival', 'Dune']);
    await ensureFiltersOpen(copy);
    await expect(copy.getByLabel('Sort field')).toHaveValue('title');
    await expect(copy.getByLabel('Filter by tracked')).toHaveValue('true');
    await expect(copy.locator('.filter-dot')).toHaveCount(0);
    await expect(copy.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
    await copy.getByLabel('Filter by tracked').selectOption('false');
    await expect(copy.locator('.filter-dot')).toBeVisible();
    await copy.getByLabel('Filter by tracked').selectOption('true');
    await expect(copy.locator('.filter-dot')).toHaveCount(0);
    await expect(library.getByLabel('Search library')).toHaveValue('Dune');
    const copySave = page.waitForResponse(
      (res) =>
        res.url().endsWith('/api/explorers') &&
        res.request().method() === 'PUT' &&
        res.request().postDataJSON().kind === 'working' &&
        res.request().postDataJSON().working.query.search === 'Arrival'
    );
    await copy.getByLabel('Search library').fill('Arrival');
    expect((await copySave).status()).toBe(200);
    await page.reload();
    await expect(library.getByLabel('Search library')).toHaveValue('Dune');
    await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');

    const freshContext = await browser.newContext();
    try {
      const fresh = await freshContext.newPage();
      await signIn(fresh, user);
      const freshCopy = fresh.getByRole('region', { name: 'Explorer', exact: true });
      await expect(freshCopy.getByLabel('Search library')).toHaveValue('Arrival');
      await expect(freshCopy.locator('.filter-dot')).toBeVisible();
      await freshCopy.getByRole('button', { name: 'Filters' }).click();
      await freshCopy.getByLabel('Filter by tag').selectOption('drama');
      await freshCopy.getByRole('button', { name: 'Reset' }).click();
      await expect(freshCopy.getByLabel('Search library')).toHaveValue('');
      await expect(freshCopy.locator('.filter-dot')).toHaveCount(0);
      await expect(freshCopy.getByRole('table')).toHaveCount(0);
      await expect
        .poll(() => freshCopy.locator('section.cards h3').allTextContents())
        .toEqual(['Arrival', 'Dune']);
      await expect(
        fresh.getByRole('region', { name: 'Library', exact: true }).getByLabel('Search library')
      ).toHaveValue('Dune');
    } finally {
      await freshContext.close();
    }
  });

  test('confirms overwrites and keeps already applied views independent', async ({ page }) => {
    await signUp(page, uniqueUser('preset-overwrite'));
    await seedMovies(page, [{ title: 'Arrival' }, { title: 'Dune' }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    const search = library.getByLabel('Search library');
    await search.fill('Arrival');
    await ensureFiltersOpen(library);
    await library.getByRole('button', { name: 'Save as…', exact: true }).click();
    const saveDialog = page.getByRole('dialog', { name: 'Save filter preset' });
    await saveDialog.getByRole('textbox', { name: 'Preset title' }).fill('Films');
    await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(saveDialog).toBeHidden();

    await page.getByRole('button', { name: 'Add Explorer' }).click();
    const copy = page.getByRole('region', { name: 'Explorer', exact: true });
    await applyPreset(copy, 'Films');
    await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');
    await search.fill('Dune');
    let dialog = await presets(library, page);
    await dialog.getByRole('button', { name: 'Save current filters as…' }).click();
    await dialog.getByLabel('Preset title').fill('  fIlMs  ');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog.getByText('A preset with that title already exists.')).toBeVisible();
    await expect(dialog.getByRole('region', { name: 'Overwrite Films?' })).toHaveCount(0);
    await presetAction(dialog, 'Films', 'Update with current filters');
    const confirmation = dialog.getByRole('region', { name: 'Overwrite Films?' });
    const diff = confirmation.getByRole('table');
    await expect(diff.getByRole('columnheader')).toHaveText(['Setting', 'Before', 'After']);
    await expect(diff.getByRole('row')).toHaveCount(2);
    const searchChange = diff
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: 'Search', exact: true }) });
    await expect(searchChange.getByRole('cell')).toHaveText(['Arrival', 'Dune']);
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(search).toHaveValue('Dune');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await applyPreset(library, 'Films');
    await expect(search).toHaveValue('Arrival');

    await search.fill('Dune');
    await ensureFiltersOpen(library);
    await library.getByRole('button', { name: 'Update', exact: true }).click();
    const updateDialog = page.getByRole('dialog', { name: 'Update filter preset' });
    await updateDialog
      .getByRole('region', { name: 'Overwrite Films?' })
      .getByRole('button', { name: 'Overwrite', exact: true })
      .click();
    await expect(updateDialog).toBeHidden();
    await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');
    await search.fill('Arrival');
    await ensureFiltersOpen(library);
    await library.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(search).toHaveValue('Dune');
    await expect(copy.getByLabel('Search library')).toHaveValue('Arrival');

    dialog = await presets(library, page);
    await presetAction(dialog, 'Films', 'Rename');
    const renameTitle = dialog.getByRole('textbox', { name: 'Preset title' });
    await expect(renameTitle).toBeFocused();
    await renameTitle.fill('Discard this');
    await renameTitle.press('Escape');
    await expect(
      dialog.getByRole('button', { name: 'Actions for Films', exact: true })
    ).toBeFocused();
    await presetAction(dialog, 'Films', 'Rename');
    await renameTitle.fill('Cinema');
    await renameTitle.press('Enter');
    await expect(presetRow(dialog, 'Cinema')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await ensureFiltersOpen(copy);
    await copy.getByRole('button', { name: 'Reset' }).click();
    await expect(copy.getByLabel('Search library')).toHaveValue('Dune');
    dialog = await presets(library, page);
    await presetAction(dialog, 'Cinema', 'Delete');
    await expect(presetRow(dialog, 'Cinema')).toHaveCount(0);
    await expect(copy.getByLabel('Search library')).toHaveValue('Dune');
    await expect(search).toHaveValue('Dune');
  });

  test('default persists on another device and falls back after deleting starter presets', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('preset-default');
    await signUp(page, user);
    await seedMovies(page, [{ title: 'Tracked film' }, { title: 'Catalog film', track: false }]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    let dialog = await presets(library, page);
    for (const title of ['Tracked', 'All', 'Untracked']) {
      await expect(presetRow(dialog, title)).toHaveCount(1);
    }
    await expect(
      dialog.getByRole('list', { name: 'Saved filter presets' }).getByRole('listitem')
    ).toHaveCount(3);
    await presetAction(dialog, 'All', 'Set as default');
    await expect(dialog.getByText('Default preset updated.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await ensureFiltersOpen(library);
    await expect(library.getByLabel('Filter by tracked')).toHaveValue('true');

    const freshContext = await browser.newContext();
    try {
      const fresh = await freshContext.newPage();
      await signIn(fresh, user);
      await fresh.getByRole('button', { name: 'Add Explorer' }).click();
      const added = fresh.getByRole('region', { name: 'Explorer', exact: true });
      await added.getByRole('button', { name: 'Filters' }).click();
      await expect(added.getByLabel('Filter by tracked')).toHaveValue('');
      const original = fresh.getByRole('region', { name: 'Library', exact: true });
      await original.getByRole('button', { name: 'Filters' }).click();
      await expect(original.getByLabel('Filter by tracked')).toHaveValue('true');
      await applyPreset(added, 'Untracked');
      await expect(added.getByLabel('Filter by tracked')).toHaveValue('false');
      await expect(added.getByRole('combobox', { name: 'Field', exact: true })).toHaveValue(
        'tracked'
      );

      dialog = await presets(added, fresh);
      await presetAction(dialog, 'All', 'Delete');
      await expect(presetRow(dialog, 'All')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await optionsFor(added).click();
      await added.getByRole('button', { name: 'Remove Explorer' }).click();
      await fresh.getByRole('button', { name: 'Add Explorer' }).click();
      await added.getByRole('button', { name: 'Filters' }).click();
      await expect(added.getByLabel('Filter by tracked')).toHaveValue('true');

      dialog = await presets(added, fresh);
      await presetAction(dialog, 'Tracked', 'Delete');
      await expect(presetRow(dialog, 'Tracked')).toHaveCount(0);
      await presetAction(dialog, 'Untracked', 'Set as default');
      await expect(dialog.getByText('Default preset updated.')).toBeVisible();
      await presetAction(dialog, 'Untracked', 'Delete');
      await expect(presetRow(dialog, 'Untracked')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close', exact: true }).click();
      await added.getByRole('button', { name: 'Reset' }).click();
      await expect(added.getByLabel('Filter by tracked')).toBeHidden();
      await added.getByRole('button', { name: 'Filters' }).click();
      await expect(added.getByLabel('Filter by tracked')).toHaveValue('');
      await optionsFor(added).click();
      await added.getByRole('button', { name: 'Remove Explorer' }).click();
      await fresh.getByRole('button', { name: 'Add Explorer' }).click();
      await added.getByRole('button', { name: 'Filters' }).click();
      await expect(added.getByLabel('Filter by tracked')).toHaveValue('');
      await expect(added.locator('.filter-dot')).toHaveCount(0);
      await expect(added.getByRole('button', { name: 'Reset', exact: true })).toHaveCount(0);
      dialog = await presets(added, fresh);
      await expect(presetRow(dialog, 'Tracked')).toHaveCount(0);
    } finally {
      await freshContext.close();
    }
  });

  test('exact Catalog selection intersects tracking and filters without adding membership', async ({
    page
  }) => {
    await signUp(page, uniqueUser('explorer-selection'));
    const prefix = `Selection ${crypto.randomUUID().slice(0, 8)}`;
    const tracked = `${prefix} A`;
    const untracked = `${prefix} B`;
    const similar = `${prefix} C`;
    await seedMovies(page, [
      { title: tracked, status: 'backlog', priority: 'urgent', rating: 8 },
      { title: similar, status: 'completed', priority: 'low' },
      { title: untracked, track: false }
    ]);
    const library = page.getByRole('region', { name: 'Library', exact: true });
    await library.getByRole('button', { name: 'Filters' }).click();
    await library.getByLabel('Filter by tracked').selectOption('');
    await library.getByLabel('Search library').fill(prefix);
    await library.getByRole('button', { name: 'Select Catalog entries' }).focus();
    await page.keyboard.press('Enter');
    const picker = page.getByRole('dialog', { name: 'Select Catalog entries' });
    await picker.getByLabel('Search Catalog').fill(prefix);
    await picker.getByRole('checkbox', { name: `${tracked} · movie` }).check();
    await picker.getByRole('checkbox', { name: `${untracked} · movie` }).check();
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(library.getByLabel('Search library')).toHaveValue(prefix);
    await library.getByLabel('Sort field').selectOption('rating');
    await expect.poll(() => titles(page)).toEqual([tracked, untracked]);
    await library.getByLabel('Sort field').selectOption('priority');
    await expect.poll(() => titles(page)).toEqual([tracked, untracked]);
    await library.getByLabel('Filter by tracked').selectOption('false');
    await expect.poll(() => titles(page)).toEqual([untracked]);
    await library.getByLabel('Filter by status').selectOption('backlog');
    await expect.poll(() => titles(page)).toEqual([]);
    await library.getByLabel('Filter by tracked').selectOption('');
    await expect.poll(() => titles(page)).toEqual([tracked]);
    await library.getByLabel('Filter by status').selectOption('');
    const dialog = await presets(library, page);
    await savePreset(dialog, 'Selected Dune');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await library.getByRole('button', { name: 'Select Catalog entries' }).click();
    await picker.getByRole('checkbox', { name: `${tracked} · movie` }).uncheck();
    await picker.getByRole('checkbox', { name: `${untracked} · movie` }).uncheck();
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => titles(page)).toEqual([]);
    await library.getByRole('button', { name: 'Select Catalog entries' }).click();
    await picker.getByRole('button', { name: 'Clear selection' }).click();
    await picker.getByRole('button', { name: 'Close', exact: true }).click();
    await library.getByLabel('Sort field').selectOption('title');
    await expect.poll(() => titles(page)).toEqual([tracked, untracked, similar]);
    await applyPreset(library, 'Selected Dune');
    await expect.poll(() => titles(page)).toEqual([tracked, untracked]);
    const userId = (await getSessionUserId(page))!;
    const tracking = await page.request.get('/api/tracking', { headers: { 'X-MML-User': userId } });
    expect(tracking.ok()).toBe(true);
    const entries = await tracking.json();
    expect(
      entries.some((item: { entry: { title: string } }) => item.entry.title === untracked)
    ).toBe(false);
  });

  test('selected Catalog entries follow merges and remain restricted after hide, block and removal', async ({
    page
  }) => {
    await signUp(page, uniqueUser('explorer-lifecycle'));
    const prefix = `Lifecycle ${crypto.randomUUID().slice(0, 8)}`;
    const sourceTitle = `${prefix} source`;
    const survivorTitle = `${prefix} survivor`;
    await seedMovies(page, [
      { title: `${prefix} anchor` },
      { title: sourceTitle, track: false },
      { title: survivorTitle, track: false }
    ]);
    const userId = (await getSessionUserId(page))!;
    const catalogResponse = await page.request.get('/api/catalog', {
      headers: { 'X-MML-User': userId }
    });
    expect(catalogResponse.ok()).toBe(true);
    const catalog: { id: string; title: string }[] = await catalogResponse.json();
    const source = catalog.find((entry) => entry.title === sourceTitle)!.id;
    const survivor = catalog.find((entry) => entry.title === survivorTitle)!.id;
    const sql = process.env.DATABASE_URL ? postgres(process.env.DATABASE_URL) : postgres();
    try {
      const library = page.getByRole('region', { name: 'Library', exact: true });
      await library.getByRole('button', { name: 'Filters' }).click();
      await library.getByLabel('Filter by tracked').selectOption('');
      await library.getByLabel('Search library').fill(prefix);
      await library.getByRole('button', { name: 'Select Catalog entries' }).click();
      const picker = page.getByRole('dialog', { name: 'Select Catalog entries' });
      await picker.getByLabel('Search Catalog').fill(prefix);
      const firstSaved = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await picker.getByRole('checkbox', { name: `${sourceTitle} · movie` }).check();
      expect((await firstSaved).status()).toBe(200);
      const saved = page.waitForResponse(
        (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
      );
      await picker.getByRole('checkbox', { name: `${survivorTitle} · movie` }).check();
      expect((await saved).status()).toBe(200);
      await picker.getByRole('button', { name: 'Close', exact: true }).click();

      await sql.begin(async (tx) => {
        await tx`delete from catalog_mutations where entry_id = ${source}`;
        await tx`delete from catalog_references where catalog_id = ${source}`;
        await tx`delete from catalog where id = ${source}`;
        await tx`insert into catalog_merge_aliases (alias_id, entry_id) values (${source}, ${survivor})`;
      });
      await page.reload();
      await expect.poll(() => titles(page)).toEqual([survivorTitle]);

      await sql`insert into hidden_catalog_entries (user_id, entry_id) values (${userId}, ${survivor})`;
      await page.reload();
      await expect.poll(() => titles(page)).toEqual([]);
      await ensureFiltersOpen(library);
      await expect(
        library.getByText(/^\d+ unavailable selections?$/, { selector: 'span' })
      ).toBeVisible();
      await library.getByRole('button', { name: 'Select Catalog entries' }).click();
      await expect(picker.getByText(survivorTitle)).toHaveCount(0);
      await picker.getByRole('button', { name: 'Close', exact: true }).click();

      await sql`delete from hidden_catalog_entries where user_id = ${userId} and entry_id = ${survivor}`;
      await sql`update catalog set blocked = true where id = ${survivor}`;
      await page.reload();
      await expect.poll(() => titles(page)).toEqual([]);
      await ensureFiltersOpen(library);
      await expect(
        library.getByText(/^\d+ unavailable selections?$/, { selector: 'span' })
      ).toBeVisible();
      await library.getByRole('button', { name: 'Select Catalog entries' }).click();
      await expect(picker.getByText(survivorTitle)).toHaveCount(0);
      await sql.begin(async (tx) => {
        await tx`delete from catalog_mutations where entry_id = ${survivor}`;
        await tx`delete from catalog_references where catalog_id = ${survivor}`;
        await tx`delete from catalog where id = ${survivor}`;
      });
      await page.reload();
      await ensureFiltersOpen(library);
      await expect(library.getByText('1 unavailable selection', { exact: true })).toBeVisible();
      await expect.poll(() => titles(page)).toEqual([]);
      await library.getByRole('button', { name: 'Select Catalog entries' }).click();
      await picker.getByRole('button', { name: 'Clear selection' }).click();
      await picker.getByRole('button', { name: 'Close', exact: true }).click();
      await expect.poll(() => titles(page)).toEqual([`${prefix} anchor`]);
    } finally {
      await sql`update catalog set blocked = false where id = ${survivor}`;
      await sql`delete from hidden_catalog_entries where user_id = ${userId} and entry_id = ${survivor}`;
      await sql`delete from catalog_merge_aliases where alias_id = ${source}`;
      await sql.end();
    }
  });

  test('handles pending saves, failed/lost saves with explicit retry, stale responses, and focus refresh with drafts', async ({
    page,
    browser
  }) => {
    const user = uniqueUser('explorer-resilience');
    await signUp(page, user);
    await seedMovies(page, [
      { title: 'Arrival', year: 2016 },
      { title: 'Dune', year: 2021 }
    ]);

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

      // Release with network abort after server committed -> failed state with Retry save and preserved draft.
      gate.resolve();
      const retryBtn = page.getByRole('button', { name: 'Retry save' });
      await expect(retryBtn).toBeVisible();
      await expect(searchInput).toHaveValue('Dune');

      // 2. Focus refresh while local failed draft is active: refreshes media without erasing draft!
      await seedMovies(other, [{ title: 'Dune: Part Two', year: 2024 }]);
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
    await seedMovies(alicePage, [{ title: 'Alice Film', year: 2024 }]);

    const alicePut = alicePage.waitForResponse(
      (res) => res.url().endsWith('/api/explorers') && res.request().method() === 'PUT'
    );
    await alicePage.getByLabel('Search library').fill('Alice Film');
    expect((await alicePut).status()).toBe(200);
    const aliceDialog = await presets(alicePage, alicePage);
    await savePreset(aliceDialog, 'Alice private view');
    await aliceDialog.getByRole('button', { name: 'Close', exact: true }).click();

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
      await seedMovies(bobPage, [{ title: 'Bob Film', year: 2025 }]);

      await expect(bobPage.getByLabel('Search library')).toHaveValue('');
      const bobDialog = await presets(bobPage, bobPage);
      await expect(presetRow(bobDialog, 'Alice private view')).toHaveCount(0);
      await bobDialog.getByRole('button', { name: 'Close', exact: true }).click();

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
          kind: 'working',
          id: aliceExplorer.id,
          version: aliceExplorer.version,
          working: aliceExplorer.working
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

test('discovers fields via quick filter intellisense, live-previews, commits to filter chips, and persists across reload', async ({
  page
}) => {
  await signUp(page, uniqueUser('explorer-quick-filter'));
  await seedMovies(page, [
    { title: 'Arrival', year: 2016, status: 'backlog' },
    { title: 'Blade Runner 2049', year: 2017, status: 'queued' },
    { title: 'Dune', year: 2021, status: 'completed' }
  ]);

  const library = page.getByRole('region', { name: 'Library', exact: true });
  const search = library.getByRole('combobox', { name: 'Search library' });
  const statusBar = library.getByRole('region', { name: 'Explorer status' });
  const listbox = library.getByRole('listbox', { name: 'Quick filter suggestions' });

  await expect
    .poll(async () => (await titles(page)).sort())
    .toEqual(['Arrival', 'Blade Runner 2049', 'Dune']);

  // Stage 1 (Field) -> Stage 2 (Operator) via keyboard intellisense.
  await search.click();
  await search.pressSequentially('--yea');
  await expect(listbox).toBeVisible();
  await expect(listbox.getByRole('option', { name: /--year/ })).toBeVisible();
  await search.press('Tab');
  await expect(search).toHaveValue('--year');
  await expect(listbox.locator('[data-completion-stage="operator"]').first()).toBeVisible();

  // Select '>' operator (=, !=, >) via keyboard and type value for live preview before committing.
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(search).toHaveValue('--year>');
  await search.pressSequentially('2016');
  await expect(search).toHaveValue('--year>2016');
  await expect.poll(async () => (await titles(page)).sort()).toEqual(['Blade Runner 2049', 'Dune']);
  await expect(statusBar.getByRole('button', { name: 'Remove filter Year > 2016' })).toHaveCount(0);

  // Press Enter to commit --year>2016 into query.filter and clear the search box.
  const yearCommit = page.waitForResponse(
    (res) =>
      res.url().endsWith('/api/explorers') &&
      res.request().method() === 'PUT' &&
      res.request().postDataJSON().kind === 'working' &&
      res.request().postDataJSON().working.query.search === '' &&
      res
        .request()
        .postDataJSON()
        .working.query.filter.children.some(
          (node: { kind: string; fieldId?: string; operator?: string; value?: unknown }) =>
            node.kind === 'predicate' &&
            node.fieldId === 'catalog.year' &&
            node.operator === 'gt' &&
            node.value === 2016
        )
  );
  await search.press('Enter');
  expect((await yearCommit).status()).toBe(200);

  await expect(search).toHaveValue('');
  await expect(statusBar.getByRole('button', { name: 'Remove filter Year > 2016' })).toBeVisible();
  await expect.poll(async () => (await titles(page)).sort()).toEqual(['Blade Runner 2049', 'Dune']);

  // Stage 1 (Field) -> Stage 3 (Value) via keyboard intellisense, live preview, then commit.
  await search.pressSequentially('--sta');
  await expect(listbox.getByRole('option', { name: /--status/ })).toBeVisible();
  await search.press('Enter');
  await expect(search).toHaveValue('--status=');
  await expect(listbox.locator('[data-completion-stage="value"]').first()).toBeVisible();
  await search.pressSequentially('que');
  await expect(listbox.getByRole('option', { name: /Queued/ })).toBeVisible();
  await search.press('Enter');
  await expect(search).toHaveValue('--status=queued ');
  await expect(listbox).toBeHidden();
  await expect.poll(() => titles(page)).toEqual(['Blade Runner 2049']);

  const statusCommit = page.waitForResponse(
    (res) =>
      res.url().endsWith('/api/explorers') &&
      res.request().method() === 'PUT' &&
      res.request().postDataJSON().kind === 'working' &&
      res
        .request()
        .postDataJSON()
        .working.query.filter.children.some(
          (node: { kind: string; fieldId?: string; operator?: string; value?: unknown }) =>
            node.kind === 'predicate' &&
            node.fieldId === 'status' &&
            node.operator === 'eq' &&
            node.value === 'queued'
        )
  );
  await search.press('Enter');
  expect((await statusCommit).status()).toBe(200);
  await expect(search).toHaveValue('');
  await expect(
    statusBar.getByRole('button', { name: 'Remove filter Status: Queued' })
  ).toBeVisible();

  // Reload confirms committed filters persist in query.filter while the search input stays empty.
  await page.reload();
  await expect(search).toHaveValue('');
  await expect(statusBar.getByRole('button', { name: 'Remove filter Year > 2016' })).toBeVisible();
  await expect(
    statusBar.getByRole('button', { name: 'Remove filter Status: Queued' })
  ).toBeVisible();
  await expect.poll(() => titles(page)).toEqual(['Blade Runner 2049']);

  // Removing committed filter chips restores the broader results.
  await statusBar.getByRole('button', { name: 'Remove filter Status: Queued' }).click();
  await expect.poll(async () => (await titles(page)).sort()).toEqual(['Blade Runner 2049', 'Dune']);
  await statusBar.getByRole('button', { name: 'Remove filter Year > 2016' }).click();
  await expect
    .poll(async () => (await titles(page)).sort())
    .toEqual(['Arrival', 'Blade Runner 2049', 'Dune']);
});
