import { expect, test, type Locator, type Page } from '@playwright/test';
import { addManualMovie, closeEditor, getSessionUserId, signUp, uniqueUser } from './helpers';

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

async function ensureFieldsOpen(scope: Page | Locator) {
  const panel = await ensureDisplayOpen(scope);
  const button = panel.getByRole('button', { name: 'Configure fields', exact: true });
  if ((await button.getAttribute('aria-expanded')) !== 'true') {
    await button.click();
  }
  return panel;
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
    .getByRole('menu', { name: `${title} actions` })
    .getByRole('menuitem', { name: action, exact: true })
    .click();
}

test('empty and small results remain usable across display changes and reset', async ({ page }) => {
  await signUp(page, uniqueUser('display-small'));
  await addManualMovie(page, { title: 'Display Alpha', status: 'completed', rating: 8 });
  await page.getByLabel('Search library').fill('No matching title');
  await expect(page.getByRole('button', { name: 'Switch to table view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Switch to card view' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Fields', exact: true })).toHaveCount(0);
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await setLayout(page, 'Table');
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await setLayout(page, 'Cards');
  await page.getByLabel('Search library').clear();

  await addManualMovie(page, { title: 'Display Beta', status: 'completed' });
  await addManualMovie(page, { title: 'Other Movie' });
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
  await expect(page.getByRole('columnheader', { name: 'Progress minutes' })).toBeHidden();
  const fieldsPanel = await ensureFieldsOpen(page);
  await fieldsPanel.getByRole('checkbox', { name: 'Progress minutes', exact: true }).check();
  await expect(page.getByRole('columnheader', { name: 'Progress minutes' })).toBeVisible();
  await fieldsPanel.getByRole('button', { name: 'Configure fields', exact: true }).click();
  await expect(page.getByRole('columnheader', { name: 'Rating' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Display Alpha' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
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
  await addManualMovie(page, { title: 'Change indicator' });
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
  await addManualMovie(page, { title: alpha, runtime: 90, favourite: true });
  await addManualMovie(page, { title: beta, runtime: 110 });
  await addManualMovie(page, { title: gamma, runtime: 100 }, false);
  await page.getByLabel('Search library').fill(prefix);
  const fieldsPanel = await ensureFieldsOpen(page);
  await fieldsPanel.getByRole('checkbox', { name: 'Metadata runtime', exact: true }).check();
  await fieldsPanel.getByRole('button', { name: 'Configure fields', exact: true }).click();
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
  for (const name of ['Tracked', 'Favourite', 'Metadata runtime']) {
    await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
  }
  await expect(
    table
      .getByRole('row')
      .filter({ hasText: gamma })
      .getByRole('cell', { name: '100', exact: true })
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
  await addManualMovie(page, { title: 'Settings Alpha' });
  await addManualMovie(page, { title: 'Settings Beta' });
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
  await addManualMovie(page, { title: 'Independent Alpha', status: 'completed' });
  await addManualMovie(page, { title: 'Independent Beta', status: 'backlog' });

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
  await addManualMovie(page, { title: alpha });
  await addManualMovie(page, { title: beta }, false);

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
