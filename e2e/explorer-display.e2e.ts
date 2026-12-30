import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeEditor, getSessionUserId, seedMovies, signUp, uniqueUser } from './helpers';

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
  return panel;
}

async function openGlobalFields(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorer fields', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Explorer fields' });
  await expect(dialog).toBeVisible();
  return dialog;
}

function presetRow(dialog: Locator, kind: 'filter' | 'display', title: string) {
  return dialog
    .getByRole('list', { name: `Saved ${kind} presets` })
    .getByRole('listitem')
    .filter({
      has: dialog.page().getByRole('button', { name: `Actions for ${title}`, exact: true })
    });
}

async function presetAction(dialog: Locator, title: string, action: string) {
  await dialog.getByRole('button', { name: `Actions for ${title}`, exact: true }).click();
  await dialog
    .page()
    .getByRole('menu', { name: `${title} actions` })
    .getByRole('menuitem', { name: action, exact: true })
    .click();
}

test('empty and small results remain usable across display changes and reset', async ({ page }) => {
  await signUp(page, uniqueUser('display-small'));
  await seedMovies(page, [
    { title: 'Display Alpha', status: 'completed', rating: 8 },
    { title: 'Display Beta', status: 'completed' },
    { title: 'Other Movie' }
  ]);
  await page.getByLabel('Search library').fill('No matching title');
  await expect(page.getByRole('button', { name: 'Switch to table view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Switch to card view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fields', exact: true })).toHaveCount(0);
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await setLayout(page, 'Table');
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await setLayout(page, 'Cards');
  await page.getByLabel('Search library').clear();

  await page.getByLabel('Search library').fill('Display');
  await ensureFiltersOpen(page);
  await page.getByLabel('Filter by status').selectOption('completed');
  await page.getByLabel('Sort field').selectOption('title');
  await expect
    .poll(() => page.locator('section.cards h3').allTextContents())
    .toEqual(['Display Alpha', 'Display Beta']);

  await setLayout(page, 'Table');
  await expect(page.getByLabel('Search library')).toHaveValue('Display');
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Filter by status')).toHaveValue('completed');
  await expect(page.getByLabel('Sort field')).toHaveValue('title');
  await expect
    .poll(async () =>
      (await page.locator('table tbody tr td:first-child').allTextContents()).map((title) =>
        title.trim()
      )
    )
    .toEqual(['Display Alpha', 'Display Beta']);
  await expect(page.getByRole('columnheader', { name: 'Title' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Status' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Progress (min)' })).toBeHidden();
  const fieldsDialog = await openGlobalFields(page);
  await fieldsDialog.getByRole('checkbox', { name: 'Progress (min)', exact: true }).check();
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Progress (min)' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Rating' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Display Alpha' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await expect(editor.getByLabel('Status')).toHaveValue('completed');
  await closeEditor(editor);

  await setLayout(page, 'Cards');
  await expect
    .poll(() => page.locator('section.cards h3').allTextContents())
    .toEqual(['Display Alpha', 'Display Beta']);
  const displayPanel = await setLayout(page, 'Table');
  await displayPanel.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(displayPanel).toBeHidden();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByLabel('Search library')).toHaveValue('Display');
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Filter by status')).toHaveValue('completed');
  await expect(page.getByLabel('Sort field')).toHaveValue('title');
  await expect
    .poll(() => page.locator('section.cards h3').allTextContents())
    .toEqual(['Display Alpha', 'Display Beta']);
});

test('shows the Filters dot and Reset only while settings differ from the preset', async ({
  page
}) => {
  await signUp(page, uniqueUser('display-changes'));
  await seedMovies(page, [{ title: 'Change indicator' }]);
  const filters = page.getByRole('button', { name: 'Filters', exact: true });
  const dot = filters.locator('.filter-dot');
  const reset = page.getByRole('button', { name: 'Reset', exact: true });
  await filters.click();
  const tracked = page.getByLabel('Filter by tracked');
  await expect(tracked).toHaveValue('true');
  await expect(dot).toHaveCount(0);
  await expect(reset).toHaveCount(0);

  await tracked.selectOption('');
  await expect(dot).toBeVisible();
  await expect(reset).toBeVisible();
  await tracked.selectOption('true');
  await expect(dot).toHaveCount(0);
  await expect(reset).toHaveCount(0);

  await page.getByLabel('Sort field').selectOption('title');
  await expect(dot).toBeVisible();
  await reset.click();
  await expect(dot).toHaveCount(0);
  await filters.click();
  await expect(page.getByLabel('Sort field')).toHaveValue('recent');
  await expect(reset).toHaveCount(0);
});

test('uses favourite, tracked and runtime across rules, sorts and table columns', async ({
  page
}) => {
  await signUp(page, uniqueUser('display-fields'));
  const prefix = `Field ${crypto.randomUUID()}`;
  const alpha = `${prefix} Alpha`;
  const beta = `${prefix} Beta`;
  const gamma = `${prefix} Gamma`;
  await seedMovies(page, [
    { title: alpha, runtime: 90, favourite: true },
    { title: beta, runtime: 110 },
    { title: gamma, runtime: 100, track: false }
  ]);
  await page.getByLabel('Search library').fill(prefix);
  const fieldsDialog = await openGlobalFields(page);
  await fieldsDialog.getByRole('checkbox', { name: 'Runtime', exact: true }).check();
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Filter by tracked')).toHaveValue('true');
  await page.getByRole('button', { name: 'Remove rule' }).click();
  await expect(page.getByLabel('Filter by tracked')).toHaveValue('');
  const titles = page.locator('section.cards h3');
  await expect(titles).toHaveCount(3);
  await page.getByLabel('Filter by favourite').selectOption('true');
  await expect(titles).toHaveText([alpha]);
  const field = page.getByRole('combobox', { name: 'Field', exact: true });
  await field.selectOption('tracked');
  await expect(titles).toHaveText([gamma]);
  await page.getByLabel('Filter by tracked').selectOption('true');
  await page.getByLabel('Sort field').selectOption('catalog.metadata.runtime');
  await expect(titles).toHaveText([beta, alpha]);
  await field.selectOption('catalog.metadata.runtime');
  await page.getByLabel('Operator').selectOption('gte');
  await page.getByRole('spinbutton', { name: 'Value' }).fill('100');
  await expect(titles).toHaveText([beta, gamma]);
  await setLayout(page, 'Table');
  const table = page.getByRole('table');
  for (const name of ['Tracked', 'Favourite', 'Runtime']) {
    await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
  }
  await expect(
    table
      .getByRole('row')
      .filter({ hasText: gamma })
      .getByRole('cell', { name: '100 min', exact: true })
  ).toBeVisible();
});

test('first and last results remain reachable by keyboard after resizing and switching layouts', async ({
  page
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await signUp(page, uniqueUser('display-scroll'));
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };
  for (let index = 0; index < 36; index++) {
    const response = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title: `Scroll Movie ${String(index).padStart(2, '0')}`,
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
    await expect(response).toBeOK();
  }
  await page.reload();
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByLabel('Sort field').selectOption('title');
  await page.getByRole('button', { name: 'Filters' }).click();
  const results = page.getByRole('region', { name: 'Results' });
  const first = results.getByText('Scroll Movie 00', { exact: true }).first();
  const last = results.getByText('Scroll Movie 35', { exact: true }).first();
  const tabTo = async (target: Locator) => {
    for (
      let index = 0;
      index < 36 &&
      !(
        (await target.count()) &&
        (await target.evaluate((element) => element === document.activeElement))
      );
      index++
    ) {
      await page.keyboard.press('Tab');
    }
    await expect(target).toBeFocused();
  };

  await expect(first).toBeInViewport();
  await results.focus();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();
  const lastCard = results.getByRole('button').filter({ hasText: 'Scroll Movie 35' });
  await tabTo(lastCard);
  await page.setViewportSize({ width: 550, height: 600 });
  await expect(lastCard).toBeFocused();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(first).toBeInViewport();
  await results.focus();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();

  const displayBtn = page.getByRole('button', { name: 'Display', exact: true });
  const displayPanel = await ensureDisplayOpen(page);
  await displayPanel
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: 'Table', exact: true })
    .press('Enter');
  await expect(page.getByRole('table')).toBeVisible();
  await displayBtn.click();
  await expect(displayPanel).toBeHidden();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(first).toBeInViewport();
  await results.focus();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();
  await tabTo(results.getByRole('button', { name: 'Open Scroll Movie 35' }));
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await expect(editor).toBeVisible();
  await closeEditor(editor);
  await ensureDisplayOpen(page);
  await displayPanel
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: 'Cards', exact: true })
    .press('Space');
  await expect(page.getByRole('table')).toHaveCount(0);
  await displayBtn.click();
  await expect(displayPanel).toBeHidden();
  await results.focus();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(first).toBeInViewport();
});

test('card layouts retain ordering, navigation and actions while resizing', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await signUp(page, uniqueUser('card-layouts'));
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };
  for (let index = 0; index < 36; index++) {
    const response = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title: `Layout Movie ${String(index).padStart(2, '0')}`,
          year: null,
          poster: index === 1 ? 'https://image.tmdb.org/t/p/w500/failed.jpg' : null,
          overview: '',
          classifications: [],
          references: [],
          metadata: { runtime: null }
        },
        track: true
      }
    });
    await expect(response).toBeOK();
  }
  await page.route('https://image.tmdb.org/t/p/w500/failed.jpg', (route) => route.abort());
  await page.reload();
  await ensureFiltersOpen(page);
  await page.getByLabel('Sort field').selectOption('title');
  const panel = await ensureDisplayOpen(page);
  const layouts = panel.getByRole('group', { name: 'Card layout' });
  const results = page.getByRole('region', { name: 'Results' });
  const title = (index: number) =>
    results.getByRole('heading', { name: `Layout Movie ${String(index).padStart(2, '0')}` });
  await expect(layouts.getByRole('button', { name: 'Grid', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(title(0)).toBeVisible();
  await expect(results.locator('.poster').filter({ hasText: 'Layout Movie 00' })).toBeVisible();
  await expect(results.locator('.poster').filter({ hasText: 'Layout Movie 01' })).toBeVisible();

  await layouts.getByRole('button', { name: 'Shelf', exact: true }).click();
  await panel.locator('summary').filter({ hasText: 'Artwork' }).click();
  await panel.getByRole('slider', { name: 'Shelf rows' }).fill('2');
  await expect(title(2)).toBeVisible();
  const first = (await title(0).boundingBox())!;
  const second = (await title(1).boundingBox())!;
  const third = (await title(2).boundingBox())!;
  expect(second.y).toBeGreaterThan(first.y);
  expect(Math.abs(second.x - first.x)).toBeLessThan(2);
  expect(third.x).toBeGreaterThan(first.x);
  expect(Math.abs(third.y - first.y)).toBeLessThan(2);
  await expect(results.locator('[data-result-id]')).not.toHaveCount(36);
  await results.focus();
  await page.keyboard.press('End');
  await expect(title(35)).toBeInViewport();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await expect(editor).toBeVisible();
  await closeEditor(editor);

  await page.setViewportSize({ width: 550, height: 600 });
  await results.focus();
  await page.keyboard.press('Home');
  await expect(title(0)).toBeInViewport();
  await results.focus();
  await page.keyboard.press('End');
  await expect(title(35)).toBeInViewport();

  await layouts.getByRole('button', { name: 'List', exact: true }).click();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(title(0)).toBeInViewport();
  await results.focus();
  await page.keyboard.press('End');
  await expect(title(35)).toBeInViewport();
  await layouts.getByRole('button', { name: 'Grid', exact: true }).click();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(title(0)).toBeInViewport();
});

test('card settings apply live and survive presets, table switching and reload independently of query', async ({
  page
}) => {
  await signUp(page, uniqueUser('card-settings'));
  await seedMovies(page, [{ title: 'Settings Alpha' }, { title: 'Settings Beta' }]);
  await page.getByLabel('Search library').fill('Alpha');
  const panel = await ensureDisplayOpen(page);
  const layouts = panel.getByRole('group', { name: 'Card layout' });
  await layouts.getByRole('button', { name: 'Shelf', exact: true }).click();
  await panel.locator('summary').filter({ hasText: 'Artwork' }).click();
  await panel.getByRole('slider', { name: 'Width' }).fill('220');
  await panel.getByRole('slider', { name: 'Spacing' }).fill('12');
  await panel.getByRole('slider', { name: 'Shelf rows' }).fill('2');
  await panel.getByRole('slider', { name: 'Radius' }).fill('16');
  await panel
    .getByRole('group', { name: 'Artwork fit' })
    .getByRole('button', { name: 'Contain' })
    .click();
  await panel.getByLabel('Show artwork').uncheck();
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results.getByRole('heading', { name: 'Settings Alpha' })).toBeVisible();
  await expect(results.locator('.poster')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Save as…', exact: true }).click();
  const save = page.getByRole('dialog', { name: 'Save display preset' });
  await save.getByRole('textbox', { name: 'Preset title' }).fill('Compact shelf');
  await save.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(save).toBeHidden();

  await setLayout(page, 'Table');
  await expect(page.getByRole('table')).toBeVisible();
  await setLayout(page, 'Cards');
  await expect(layouts.getByRole('button', { name: 'Shelf', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(results.locator('.poster')).toHaveCount(0);
  await layouts.getByRole('button', { name: 'List', exact: true }).click();
  await panel.locator('summary').filter({ hasText: 'Artwork' }).click();
  await panel.getByLabel('Show artwork').check();
  await expect(results.locator('.poster').first()).toBeVisible();
  await page.getByLabel('Search library').fill('Beta');
  await panel.getByLabel('Display preset').selectOption({ label: 'Compact shelf' });
  await expect(page.getByLabel('Search library')).toHaveValue('Beta');
  await expect(results.getByRole('heading', { name: 'Settings Beta' })).toBeVisible();
  await expect(results.locator('.poster')).toHaveCount(0);
  await expect(layouts.getByRole('button', { name: 'Shelf', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(panel.getByRole('slider', { name: 'Width' })).toHaveValue('220');
  await expect(panel.getByRole('slider', { name: 'Spacing' })).toHaveValue('12');
  await expect(panel.getByRole('slider', { name: 'Shelf rows' })).toHaveValue('2');
  await expect(panel.getByRole('slider', { name: 'Radius' })).toHaveValue('16');
  await expect(
    panel.getByRole('group', { name: 'Artwork fit' }).getByRole('button', { name: 'Contain' })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.getByLabel('Show artwork')).not.toBeChecked();

  await expect(page.getByText('Saving view…')).toHaveCount(0);
  await page.reload();
  const reloaded = await ensureDisplayOpen(page);
  await reloaded.locator('summary').filter({ hasText: 'Artwork' }).click();
  await expect(page.getByLabel('Search library')).toHaveValue('Beta');
  await expect(reloaded.getByLabel('Display preset').locator('option:checked')).toHaveText(
    'Compact shelf'
  );
  await expect(reloaded.getByRole('slider', { name: 'Width' })).toHaveValue('220');
  await expect(reloaded.getByRole('slider', { name: 'Spacing' })).toHaveValue('12');
  await expect(reloaded.getByRole('slider', { name: 'Shelf rows' })).toHaveValue('2');
  await expect(reloaded.getByRole('slider', { name: 'Radius' })).toHaveValue('16');
  await expect(
    reloaded.getByRole('group', { name: 'Artwork fit' }).getByRole('button', { name: 'Contain' })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(reloaded.getByLabel('Show artwork')).not.toBeChecked();
  await expect(results.getByRole('heading', { name: 'Settings Beta' })).toBeVisible();
  await expect(results.locator('.poster')).toHaveCount(0);
});

test('keeps Filters and Display independent with mutually exclusive panels', async ({ page }) => {
  await signUp(page, uniqueUser('display-independence'));
  await seedMovies(page, [
    { title: 'Independent Alpha', status: 'completed' },
    { title: 'Independent Beta', status: 'backlog' }
  ]);

  const filtersBtn = page.getByRole('button', { name: 'Filters', exact: true });
  const displayBtn = page.getByRole('button', { name: 'Display', exact: true });
  const filtersDot = filtersBtn.locator('.filter-dot');
  const displayDot = displayBtn.locator('.filter-dot');
  const displayPanel = page.getByRole('region', { name: 'Display settings' });

  await expect(page.getByRole('button', { name: 'Switch to table view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Switch to card view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fields', exact: true })).toHaveCount(0);
  await expect(filtersDot).toHaveCount(0);
  await expect(displayDot).toHaveCount(0);

  // Switching Cards <-> Table lights up only Display's modified dot.
  await setLayout(page, 'Table');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(displayDot).toBeVisible();
  await expect(filtersDot).toHaveCount(0);
  await setLayout(page, 'Cards');
  await expect(displayDot).toHaveCount(0);
  await expect(filtersDot).toHaveCount(0);

  // Opening Display closes Filters and vice versa.
  await filtersBtn.click();
  await expect(filtersBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(displayBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Filter by status')).toBeVisible();
  await expect(displayPanel).toBeHidden();

  await displayBtn.click();
  await expect(displayBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(filtersBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(displayPanel).toBeVisible();
  await expect(page.getByLabel('Filter by status')).toBeHidden();

  await filtersBtn.click();
  await expect(filtersBtn).toHaveAttribute('aria-expanded', 'true');
  await expect(displayBtn).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Filter by status')).toBeVisible();
  await expect(displayPanel).toBeHidden();

  // Filter Reset preserves Table layout.
  await page.getByLabel('Search library').fill('Alpha');
  await page.getByLabel('Filter by status').selectOption('completed');
  await page.getByLabel('Sort field').selectOption('title');
  await expect(filtersDot).toBeVisible();
  await expect(displayDot).toHaveCount(0);

  await setLayout(page, 'Table');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(displayDot).toBeVisible();
  await ensureFiltersOpen(page);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(filtersDot).toHaveCount(0);
  await expect(page.getByLabel('Search library')).toHaveValue('');
  await expect(page.getByRole('table')).toBeVisible();
  await expect(displayDot).toBeVisible();
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Filter by status')).toHaveValue('');
  await expect(page.getByLabel('Sort field')).toHaveValue('recent');

  // Display Reset preserves Search, Filters, and Sort.
  await page.getByLabel('Search library').fill('Alpha');
  await page.getByLabel('Filter by status').selectOption('completed');
  await page.getByLabel('Sort field').selectOption('title');
  await expect(filtersDot).toBeVisible();
  await expect(displayDot).toBeVisible();

  await ensureDisplayOpen(page);
  await displayPanel.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(displayPanel).toBeHidden();
  await expect(displayDot).toHaveCount(0);
  await expect(filtersDot).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.locator('section.cards h3')).toHaveText(['Independent Alpha']);
  await expect(page.getByLabel('Search library')).toHaveValue('Alpha');
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Filter by status')).toHaveValue('completed');
  await expect(page.getByLabel('Sort field')).toHaveValue('title');
});

test('manages Display presets, defaults, fallback, and reload persistence', async ({ page }) => {
  await signUp(page, uniqueUser('display-presets'));
  const prefix = `DisplayPreset ${crypto.randomUUID().slice(0, 8)}`;
  const alpha = `${prefix} Alpha`;
  const beta = `${prefix} Beta`;
  await seedMovies(page, [{ title: alpha }, { title: beta, track: false }]);

  const library = page.getByRole('region', { name: 'Library', exact: true });
  const displayDot = library
    .getByRole('button', { name: 'Display', exact: true })
    .locator('.filter-dot');
  const displayPanel = await ensureDisplayOpen(library);
  const presetSelect = displayPanel.getByLabel('Display preset');

  // Starter Cards (default) and Table presets + segmented Layout buttons.
  await expect(presetSelect.locator('option')).toHaveText(['Cards', 'Table']);
  await expect(presetSelect.locator('option:checked')).toHaveText('Cards');
  const layoutGroup = displayPanel.getByRole('group', { name: 'Layout' });
  const cardsBtn = layoutGroup.getByRole('button', { name: 'Cards', exact: true });
  const tableBtn = layoutGroup.getByRole('button', { name: 'Table', exact: true });
  await expect(cardsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(tableBtn).toHaveAttribute('aria-pressed', 'false');

  await displayPanel.getByRole('button', { name: 'Manage…', exact: true }).click();
  let manageDisplay = page.getByRole('dialog', { name: 'Manage display presets' });
  await expect(manageDisplay).toBeVisible();
  await expect(
    manageDisplay.getByRole('list', { name: 'Saved display presets' }).getByRole('listitem')
  ).toHaveCount(2);
  await expect(
    presetRow(manageDisplay, 'display', 'Cards').getByText('Default', { exact: true })
  ).toBeVisible();
  await expect(
    presetRow(manageDisplay, 'display', 'Cards').getByText('Selected', { exact: true })
  ).toBeVisible();
  await expect(presetRow(manageDisplay, 'display', 'Table')).toHaveCount(1);
  await manageDisplay.getByRole('button', { name: 'Close', exact: true }).click();

  // Switch layout with segmented Table button and save a new Display preset.
  await tableBtn.click();
  await expect(tableBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(cardsBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(library.getByRole('table')).toBeVisible();
  await expect(displayDot).toBeVisible();
  await expect(presetSelect.locator('option:checked')).toHaveText('Cards (modified)');

  await displayPanel.getByRole('button', { name: 'Save as…', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save display preset' });
  await expect(saveDialog).toBeVisible();
  await saveDialog.getByRole('textbox', { name: 'Preset title' }).fill('Dense table');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();

  await presetSelect.selectOption({ label: 'Dense table' });
  await expect(library.getByRole('table')).toBeVisible();
  await expect(displayDot).toHaveCount(0);

  // Update Display preset with diff preview.
  await cardsBtn.click();
  await expect(cardsBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(library.locator('section.cards')).toBeVisible();
  await expect(displayDot).toBeVisible();
  await expect(presetSelect.locator('option:checked')).toHaveText('Dense table (modified)');

  await displayPanel.getByRole('button', { name: 'Update', exact: true }).click();
  const updateDialog = page.getByRole('dialog', { name: 'Update display preset' });
  const overwrite = updateDialog.getByRole('region', { name: 'Overwrite Dense table?' });
  const diff = overwrite.getByRole('table', { name: 'Changed settings' });
  await expect(diff.getByRole('columnheader')).toHaveText(['Setting', 'Before', 'After']);
  const layoutChange = diff
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name: 'Layout', exact: true }) });
  await expect(layoutChange.getByRole('cell')).toHaveText(['Table', 'Cards']);
  await overwrite.getByRole('button', { name: 'Overwrite', exact: true }).click();
  await expect(updateDialog).toBeHidden();
  await expect(displayDot).toHaveCount(0);

  // Inspect settings and rename Display preset.
  await displayPanel.getByRole('button', { name: 'Manage…', exact: true }).click();
  manageDisplay = page.getByRole('dialog', { name: 'Manage display presets' });
  await presetAction(manageDisplay, 'Dense table', 'View settings');
  const details = manageDisplay.getByRole('region', { name: 'Settings for Dense table' });
  await expect(details).toContainText('Layout');
  await expect(details).toContainText('Cards');
  await manageDisplay.getByRole('button', { name: 'Back to display presets' }).click();

  await presetAction(manageDisplay, 'Dense table', 'Rename');
  const renameInput = manageDisplay.getByRole('textbox', { name: 'Preset title' });
  await expect(renameInput).toBeFocused();
  await renameInput.fill('Poster cards');
  await renameInput.press('Enter');
  await expect(presetRow(manageDisplay, 'display', 'Poster cards')).toBeVisible();
  await expect(manageDisplay.getByText('Preset renamed.')).toBeVisible();

  // Set default Display preset to Table and default Filter preset to All.
  await presetAction(manageDisplay, 'Table', 'Set as default');
  await expect(manageDisplay.getByText('Default preset updated.')).toBeVisible();
  await manageDisplay.getByRole('button', { name: 'Close', exact: true }).click();

  await ensureFiltersOpen(library);
  await library.getByRole('button', { name: 'Manage…', exact: true }).click();
  const manageFilter = page.getByRole('dialog', { name: 'Manage filter presets' });
  await presetAction(manageFilter, 'All', 'Set as default');
  await expect(manageFilter.getByText('Default preset updated.')).toBeVisible();
  await manageFilter.getByRole('button', { name: 'Close', exact: true }).click();

  // Newly added Explorer inherits both default Filter (All) and default Display (Table) presets.
  await expect(library.locator('section.cards')).toBeVisible();
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  const added = page.getByRole('region', { name: 'Explorer', exact: true });
  await expect(added.getByRole('table')).toBeVisible();
  const addedDisplay = await ensureDisplayOpen(added);
  await expect(addedDisplay.getByLabel('Display preset').locator('option:checked')).toHaveText(
    'Table'
  );
  await expect(
    addedDisplay.getByRole('group', { name: 'Layout' }).getByRole('button', {
      name: 'Table',
      exact: true
    })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(added.locator('.filter-dot')).toHaveCount(0);
  await ensureFiltersOpen(added);
  await expect(added.getByLabel('Filter preset').locator('option:checked')).toHaveText('All');
  await expect(added.getByLabel('Filter by tracked')).toHaveValue('');
  const searchSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/explorers') &&
      response.request().method() === 'PUT' &&
      response.ok()
  );
  await added.getByLabel('Search library').fill(prefix);
  await expect(added.getByRole('table')).toContainText(alpha);
  await expect(added.getByRole('table')).toContainText(beta);
  await searchSaved;

  // Reload persistence of Display presets and Explorer working display/filter state.
  await expect(page.getByText('Saving view…')).toHaveCount(0);
  await page.reload();
  await expect(library.locator('section.cards')).toBeVisible();
  await expect(added.getByRole('table')).toBeVisible();
  await expect(added.getByRole('table')).toContainText(beta);

  const reloadedLibraryDisplay = await ensureDisplayOpen(library);
  await expect(
    reloadedLibraryDisplay.getByLabel('Display preset').locator('option:checked')
  ).toHaveText('Poster cards');
  const reloadedAddedDisplay = await ensureDisplayOpen(added);
  await expect(
    reloadedAddedDisplay.getByLabel('Display preset').locator('option:checked')
  ).toHaveText('Table');

  // Deleting default Display preset (Table) falls back to starter Cards default.
  await reloadedAddedDisplay.getByRole('button', { name: 'Manage…', exact: true }).click();
  manageDisplay = page.getByRole('dialog', { name: 'Manage display presets' });
  await expect(presetRow(manageDisplay, 'display', 'Poster cards')).toBeVisible();
  await expect(
    presetRow(manageDisplay, 'display', 'Table').getByText('Default', { exact: true })
  ).toBeVisible();
  await presetAction(manageDisplay, 'Table', 'Delete');
  await expect(presetRow(manageDisplay, 'display', 'Table')).toHaveCount(0);
  await expect(
    presetRow(manageDisplay, 'display', 'Cards').getByText('Default', { exact: true })
  ).toBeVisible();
  await manageDisplay.getByRole('button', { name: 'Close', exact: true }).click();

  await added.getByRole('button', { name: 'Explorer options' }).click();
  await added.getByRole('button', { name: 'Remove Explorer' }).click();
  await page.getByRole('button', { name: 'Add Explorer' }).click();
  await expect(added.locator('section.cards')).toBeVisible();
  await expect(added.getByRole('table')).toHaveCount(0);
  const fallbackDisplay = await ensureDisplayOpen(added);
  await expect(fallbackDisplay.getByLabel('Display preset').locator('option:checked')).toHaveText(
    'Cards'
  );
  await expect(
    fallbackDisplay.getByRole('group', { name: 'Layout' }).getByRole('button', {
      name: 'Cards',
      exact: true
    })
  ).toHaveAttribute('aria-pressed', 'true');
});

test('customizes table pinning while scrolling, aliases, fit-to-contents, density, thumbnails, reset, and reload round-trips', async ({
  page
}) => {
  await page.setViewportSize({ width: 720, height: 700 });
  await signUp(page, uniqueUser('table-customize'));
  await seedMovies(page, [
    {
      title: 'A Very Long Feature Title For Fitting Widths Accurately',
      status: 'completed',
      rating: 9,
      priority: 'high',
      tags: ['sci-fi', 'space-opera']
    },
    {
      title: 'Short Film',
      status: 'backlog',
      rating: 6,
      priority: 'low',
      tags: ['indie']
    }
  ]);

  const panel = await setLayout(page, 'Table');
  const table = page.getByRole('table');
  await expect(table).toBeVisible();

  // Status bar shows active preset filter & sort chips even before modifying the preset.
  const statusBar = page.getByRole('region', { name: 'Explorer status' });
  await expect(statusBar.getByRole('button', { name: 'Tracked: Yes', exact: true })).toBeVisible();
  await expect(
    statusBar.getByRole('button', {
      name: 'Sort by Last updated descending, flip direction',
      exact: true
    })
  ).toBeVisible();

  // Columns <details> starts collapsed with a live visible/pinned summary.
  const columnsDetails = panel.locator('details').filter({ hasText: 'Columns ·' });
  await expect(columnsDetails).not.toHaveAttribute('open', '');
  await expect(columnsDetails.locator('summary')).toContainText('1 pinned');

  // Density & thumbnails controls live in Display panel and update row height & posters.
  const densityGroup = panel.getByRole('group', { name: 'Table density' });
  await densityGroup.getByRole('button', { name: 'Spacious', exact: true }).click();
  await expect(table).toHaveAttribute('data-density', 'spacious');
  const spaciousHeight = (await table.locator('tbody tr').first().boundingBox())!.height;

  await densityGroup.getByRole('button', { name: 'Compact', exact: true }).click();
  await expect(table).toHaveAttribute('data-density', 'compact');
  const compactHeight = (await table.locator('tbody tr').first().boundingBox())!.height;
  expect(spaciousHeight).toBeGreaterThan(compactHeight);

  await expect(table.locator('.table-thumb')).toHaveCount(0);
  await panel.getByLabel('Show thumbnails').check();
  await expect(table.locator('.table-thumb .poster').first()).toBeVisible();

  // Open Status three-dot menu: filter at top, then pin left + wrap text.
  const statusHeader = table.getByRole('columnheader', { name: 'Status', exact: true });
  await statusHeader.hover();
  await table.getByRole('button', { name: 'Column options for Status', exact: true }).click();
  let menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
  await expect(menu).toBeVisible();
  await menu.getByLabel('Value', { exact: true }).selectOption('completed');
  await menu.getByRole('button', { name: 'Apply filter', exact: true }).click();
  await expect(menu).toBeHidden();
  await expect(table.locator('tbody tr')).toHaveCount(1);

  // Clear filter, enable wrap, disable truncate, and pin Status to the left.
  await statusHeader.hover();
  await table.getByRole('button', { name: 'Column options for Status', exact: true }).click();
  menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
  await menu.getByRole('button', { name: 'Clear filter', exact: true }).click();
  await expect(table.locator('tbody tr')).toHaveCount(2);

  await statusHeader.hover();
  await table.getByRole('button', { name: 'Column options for Status', exact: true }).click();
  menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
  await menu.getByLabel('Wrap text').check();
  await menu.getByLabel('Truncate').uncheck();
  await menu
    .getByRole('group', { name: 'Pin column' })
    .getByRole('button', { name: 'Left', exact: true })
    .click();
  await menu.getByRole('button', { name: 'Close column options', exact: true }).click();
  await expect(table.locator('td[data-field-id="status"]').first()).toHaveClass(/cell-flow-wrap/);

  // Set global alias Rating -> Score via Explorer fields modal, then align right and pin right.
  const fieldsDialog = await openGlobalFields(page);
  const ratingAliasInput = fieldsDialog.getByLabel('Alias for Rating', { exact: true });
  await ratingAliasInput.fill('Score');
  await ratingAliasInput.press('Enter');
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const scoreHeader = table.getByRole('columnheader', { name: 'Score', exact: true });
  await expect(scoreHeader).toBeVisible();
  await scoreHeader.hover();
  await table.getByRole('button', { name: 'Column options for Score', exact: true }).click();
  menu = page.getByRole('dialog', { name: 'Column options for Score', exact: true });
  await expect(menu.getByLabel('Heading alias')).toHaveCount(0);
  await expect(menu.getByLabel('Wrap text')).toHaveCount(0);
  await expect(menu.getByLabel('Truncate')).toHaveCount(0);
  await menu
    .getByRole('group', { name: 'Text alignment' })
    .getByRole('button', { name: 'Right', exact: true })
    .click();
  await menu
    .getByRole('group', { name: 'Pin column' })
    .getByRole('button', { name: 'Right', exact: true })
    .click();
  await menu.getByRole('button', { name: 'Close column options', exact: true }).click();

  await expect(scoreHeader).toHaveAttribute('data-align', 'right');
  await expect(scoreHeader).toHaveAttribute('data-pin', 'right');
  await expect(columnsDetails.locator('summary')).toContainText('3 pinned');

  // Double-click Title resize seam fits width tightly to contents.
  const titleHeader = table.getByRole('columnheader', { name: 'Title', exact: true });
  const titleWidthBefore = (await titleHeader.boundingBox())!.width;
  await table.getByRole('separator', { name: 'Resize Title column', exact: true }).dblclick();
  await expect
    .poll(async () => (await titleHeader.boundingBox())!.width)
    .toBeGreaterThan(titleWidthBefore + 20);
  const fittedTitleWidth = (await titleHeader.boundingBox())!.width;

  // Verify sticky pinning while horizontally scrolling a narrow viewport.
  const results = page.getByRole('region', { name: 'Results' });
  const resultsBox = (await results.boundingBox())!;
  const pinnedTitleBefore = (await titleHeader.boundingBox())!;
  const pinnedStatusBefore = (await statusHeader.boundingBox())!;
  const pinnedScoreBefore = (await scoreHeader.boundingBox())!;
  const unpinnedPriority = table.getByRole('columnheader', { name: 'Priority', exact: true });
  const priorityBefore = (await unpinnedPriority.boundingBox())!;

  const scrolled = await results.evaluate((el) => {
    el.scrollLeft = el.scrollWidth - el.clientWidth;
    return el.scrollLeft;
  });
  expect(scrolled).toBeGreaterThan(40);

  const pinnedTitleAfter = (await titleHeader.boundingBox())!;
  const pinnedStatusAfter = (await statusHeader.boundingBox())!;
  const pinnedScoreAfter = (await scoreHeader.boundingBox())!;
  const priorityAfter = (await unpinnedPriority.boundingBox())!;

  expect(Math.abs(pinnedTitleAfter.x - pinnedTitleBefore.x)).toBeLessThan(2);
  expect(Math.abs(pinnedStatusAfter.x - pinnedStatusBefore.x)).toBeLessThan(2);
  expect(pinnedStatusAfter.x).toBeGreaterThanOrEqual(
    pinnedTitleAfter.x + pinnedTitleAfter.width - 2
  );
  const actionsAfter = (await table.getByRole('columnheader', { name: 'Actions' }).boundingBox())!;
  expect(Math.abs(pinnedScoreAfter.x + pinnedScoreAfter.width - actionsAfter.x)).toBeLessThan(2);
  expect(
    Math.abs(actionsAfter.x + actionsAfter.width - (resultsBox.x + resultsBox.width))
  ).toBeLessThan(18);
  expect(
    Math.abs(pinnedScoreBefore.x + pinnedScoreBefore.width - (resultsBox.x + resultsBox.width))
  ).toBeLessThan(18);
  expect(priorityBefore.x - priorityAfter.x).toBeGreaterThan(40);

  // Global alias applies across Filters and Table/Cards too.
  await ensureFiltersOpen(page);
  await expect(page.getByLabel('Sort field').locator('option', { hasText: 'Score' })).toHaveCount(
    1
  );
  await expect(page.getByLabel('Sort field').locator('option', { hasText: 'Rating' })).toHaveCount(
    0
  );

  // Switching Cards <-> Table keeps card settings independent and preserves table customization.
  await setLayout(page, 'Cards');
  await expect(page.locator('section.cards')).toBeVisible();
  await setLayout(page, 'Table');
  await expect(table).toHaveAttribute('data-density', 'compact');
  await expect(table.locator('.table-thumb .poster').first()).toBeVisible();
  await expect(scoreHeader).toBeVisible();

  // Persist across Display preset save and full page reload.
  const displayPanel = await ensureDisplayOpen(page);
  await displayPanel.getByRole('button', { name: 'Save as…', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save display preset' });
  await saveDialog.getByRole('textbox', { name: 'Preset title' }).fill('Pinned compact');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();
  await expect(page.getByText('Saving view…')).toHaveCount(0);

  await page.reload();
  const reloadedTable = page.getByRole('table');
  await expect(reloadedTable).toBeVisible();
  await expect(reloadedTable).toHaveAttribute('data-density', 'compact');
  await expect(reloadedTable.locator('.table-thumb .poster').first()).toBeVisible();
  await expect(
    reloadedTable.getByRole('columnheader', { name: 'Score', exact: true })
  ).toHaveAttribute('data-pin', 'right');
  await expect(
    reloadedTable.getByRole('columnheader', { name: 'Status', exact: true })
  ).toHaveAttribute('data-pin', 'left');
  expect(
    Math.abs(
      (await reloadedTable.getByRole('columnheader', { name: 'Title', exact: true }).boundingBox())!
        .width - fittedTitleWidth
    )
  ).toBeLessThan(4);

  // Reset table defaults clears pins, density, thumbnails, and fitted widths while preserving global aliases.
  const reloadedPanel = await ensureDisplayOpen(page);
  await reloadedPanel.getByRole('button', { name: 'Reset table defaults', exact: true }).click();
  await expect(reloadedTable).toHaveAttribute('data-density', 'comfortable');
  await expect(reloadedTable.locator('.table-thumb')).toHaveCount(0);
  await expect(
    reloadedTable.getByRole('columnheader', { name: 'Score', exact: true })
  ).toBeVisible();
  await expect(
    reloadedPanel.locator('details').filter({ hasText: 'Columns ·' }).locator('summary')
  ).toContainText('1 pinned');

  // Clearing the global alias in Explorer fields restores Rating.
  const resetFieldsDialog = await openGlobalFields(page);
  await resetFieldsDialog
    .getByRole('button', { name: 'Clear alias for Rating', exact: true })
    .click();
  await resetFieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(
    reloadedTable.getByRole('columnheader', { name: 'Rating', exact: true })
  ).toBeVisible();
  await expect(reloadedTable.getByRole('columnheader', { name: 'Score', exact: true })).toHaveCount(
    0
  );
});

test('heading menu supports sort, grouping, column sizing/reset/hide, keyboard focus, and reload persistence', async ({
  page
}) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await signUp(page, uniqueUser('heading-menu-actions'));
  await seedMovies(page, [
    {
      title: 'A Very Long Feature Title For Heading Menu Sizing Tests',
      status: 'completed',
      rating: 9,
      priority: 'high'
    },
    {
      title: 'Middle Feature',
      status: 'completed',
      rating: 4,
      priority: 'normal'
    },
    {
      title: 'Zulu Feature',
      status: 'backlog',
      rating: 7,
      priority: 'low'
    }
  ]);

  await setLayout(page, 'Table');
  const firstTable = () => page.getByRole('table').first();
  await expect(firstTable()).toBeVisible();

  // Keyboard open via Enter and dismiss via Escape returns focus to the heading trigger.
  const statusTrigger = firstTable().getByRole('button', {
    name: 'Column options for Status',
    exact: true
  });
  await statusTrigger.focus();
  await page.keyboard.press('Enter');
  let menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(statusTrigger).toBeFocused();

  // Sort from heading menu (Descending -> Clear sort -> Rating Ascending) with focus restoration.
  const titleTrigger = firstTable().getByRole('button', {
    name: 'Column options for Title',
    exact: true
  });
  await titleTrigger.focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Title', exact: true });
  await menu
    .getByRole('group', { name: 'Sort direction' })
    .getByRole('button', { name: 'Descending', exact: true })
    .click();
  await expect(menu).toBeHidden();
  await expect(titleTrigger).toBeFocused();
  await expect
    .poll(async () =>
      (await firstTable().locator('tbody tr td:first-child').allTextContents()).map((t) => t.trim())
    )
    .toEqual([
      'Zulu Feature',
      'Middle Feature',
      'A Very Long Feature Title For Heading Menu Sizing Tests'
    ]);

  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Title', exact: true });
  await menu.getByRole('button', { name: 'Clear sort', exact: true }).click();
  await expect(titleTrigger).toBeFocused();

  const ratingTrigger = firstTable().getByRole('button', {
    name: 'Column options for Rating',
    exact: true
  });
  await ratingTrigger.focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Rating', exact: true });
  await menu
    .getByRole('group', { name: 'Sort direction' })
    .getByRole('button', { name: 'Ascending', exact: true })
    .click();
  await expect(
    firstTable().getByRole('columnheader', { name: 'Rating', exact: true })
  ).toHaveAttribute('aria-sort', 'ascending');

  // Group by Status (primary) and add Rating as a numeric-band subgroup from heading menus.
  await statusTrigger.focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
  await menu.getByRole('button', { name: 'Group by Status', exact: true }).click();
  const results = page.getByRole('region', { name: 'Results' });
  await expect(results.getByRole('button', { name: 'Collapse Backlog, 1 entries' })).toBeVisible();
  await expect(
    results.getByRole('button', { name: /^Collapse (?:Completed|Watched), 2 entries$/ })
  ).toBeVisible();
  await expect(
    firstTable().getByRole('button', { name: 'Column options for Status', exact: true })
  ).toBeFocused();

  await firstTable()
    .getByRole('button', { name: 'Column options for Rating', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Rating', exact: true });
  await menu.getByRole('button', { name: 'Add as subgroup', exact: true }).click();
  await expect(
    firstTable().getByRole('button', { name: 'Column options for Rating', exact: true })
  ).toBeFocused();

  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Rating', exact: true });
  await expect(menu.getByText('Level 2', { exact: true })).toBeVisible();
  await menu.getByLabel('Group by').selectOption('width');
  const bandWidth = menu.getByLabel('Band width');
  await bandWidth.fill('5');
  await bandWidth.press('Enter');
  await menu.getByRole('button', { name: 'Close column options', exact: true }).click();
  await expect(results.getByRole('button', { name: /Collapse 5 – <10, 1 entries/ })).toHaveCount(2);
  await expect(results.getByRole('button', { name: /Collapse 0 – <5, 1 entries/ })).toHaveCount(1);

  // Menu-driven Fit to contents, Reset column, and Hide column.
  const titleHeader = firstTable().getByRole('columnheader', { name: 'Title', exact: true });
  const titleWidthBefore = (await titleHeader.boundingBox())!.width;
  await firstTable().getByRole('button', { name: 'Column options for Title', exact: true }).focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Title', exact: true });
  await menu.getByRole('button', { name: 'Fit to contents', exact: true }).click();
  await expect
    .poll(async () => (await titleHeader.boundingBox())!.width)
    .toBeGreaterThan(titleWidthBefore + 20);

  await firstTable().getByRole('button', { name: 'Column options for Title', exact: true }).focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Title', exact: true });
  await menu.getByRole('button', { name: 'Reset width', exact: true }).click();
  await expect
    .poll(async () => Math.abs((await titleHeader.boundingBox())!.width - titleWidthBefore))
    .toBeLessThan(8);

  // Right-align Priority, reset column back to defaults, then hide Priority.
  await firstTable()
    .getByRole('button', { name: 'Column options for Priority', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Priority', exact: true });
  await menu
    .getByRole('group', { name: 'Text alignment' })
    .getByRole('button', { name: 'Right', exact: true })
    .click();
  await expect(
    firstTable().getByRole('columnheader', { name: 'Priority', exact: true })
  ).toHaveAttribute('data-align', 'right');
  await menu.getByRole('button', { name: 'Reset column', exact: true }).click();
  await expect(
    firstTable().getByRole('columnheader', { name: 'Priority', exact: true })
  ).toHaveAttribute('data-align', 'left');

  await firstTable()
    .getByRole('button', { name: 'Column options for Priority', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  menu = page.getByRole('dialog', { name: 'Column options for Priority', exact: true });
  await menu.getByRole('button', { name: 'Hide column', exact: true }).click();
  await expect(
    firstTable().getByRole('columnheader', { name: 'Priority', exact: true })
  ).toHaveCount(0);

  // Sort, grouping (with numeric bands), and hidden column persist across a full page reload.
  await expect(page.getByText('Saving view…')).toHaveCount(0);
  await page.reload();
  await expect(firstTable()).toBeVisible();
  await expect(
    firstTable().getByRole('columnheader', { name: 'Rating', exact: true })
  ).toHaveAttribute('aria-sort', 'ascending');
  await expect(
    firstTable().getByRole('columnheader', { name: 'Priority', exact: true })
  ).toHaveCount(0);
  const reloadedResults = page.getByRole('region', { name: 'Results' });
  await expect(
    reloadedResults.getByRole('button', { name: /^Collapse (?:Completed|Watched), 2 entries$/ })
  ).toBeVisible();
  await expect(
    reloadedResults.getByRole('button', { name: /Collapse 5 – <10, 1 entries/ })
  ).toHaveCount(2);

  // Clear both grouping rules from heading menus to return to a flat table.
  await firstTable()
    .getByRole('button', { name: 'Column options for Rating', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  await page
    .getByRole('dialog', { name: 'Column options for Rating', exact: true })
    .getByRole('button', { name: 'Clear grouping', exact: true })
    .click();
  await firstTable()
    .getByRole('button', { name: 'Column options for Status', exact: true })
    .focus();
  await page.keyboard.press('Enter');
  await page
    .getByRole('dialog', { name: 'Column options for Status', exact: true })
    .getByRole('button', { name: 'Clear grouping', exact: true })
    .click();
  await expect(
    reloadedResults.getByRole('button', { name: /^Collapse (?:Completed|Watched),/ })
  ).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveCount(1);
});

test('heading menu trigger stays visible and tappable on touch devices without hover', async ({
  browser
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 430, height: 844 }
  });
  const page = await context.newPage();
  try {
    await signUp(page, uniqueUser('heading-menu-touch'));
    await seedMovies(page, [
      { title: 'Touch Alpha', status: 'completed', rating: 8 },
      { title: 'Touch Beta', status: 'backlog', rating: 6 }
    ]);

    await setLayout(page, 'Table');
    const table = page.getByRole('table').first();
    await expect(table).toBeVisible();

    const statusTrigger = table.getByRole('button', {
      name: 'Column options for Status',
      exact: true
    });
    await expect(statusTrigger).toBeVisible();
    await expect.poll(() => statusTrigger.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    const triggerBox = (await statusTrigger.boundingBox())!;
    expect(triggerBox.width).toBeGreaterThanOrEqual(28);
    expect(triggerBox.height).toBeGreaterThanOrEqual(28);

    await statusTrigger.tap();
    const menu = page.getByRole('dialog', { name: 'Column options for Status', exact: true });
    await expect(menu).toBeVisible();
    const menuBox = (await menu.boundingBox())!;
    expect(menuBox.x).toBeGreaterThanOrEqual(0);
    expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(430);

    await menu.getByRole('button', { name: 'Group by Status', exact: true }).tap();
    await expect(menu).toBeHidden();
    const results = page.getByRole('region', { name: 'Results' });
    await expect(
      results.getByRole('button', { name: /^Collapse (?:Completed|Watched), 1 entries$/ })
    ).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'Collapse Backlog, 1 entries' })
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
