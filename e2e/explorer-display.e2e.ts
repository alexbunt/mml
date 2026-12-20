import { expect, test, type Locator } from '@playwright/test';
import { addManualMovie, closeEditor, getSessionUserId, signUp, uniqueUser } from './helpers';

test('empty and small results remain usable across display changes and reset', async ({ page }) => {
  await signUp(page, uniqueUser('display-small'));
  await addManualMovie(page, { title: 'Display Alpha', status: 'completed', rating: 8 });
  await page.getByLabel('Search library').fill('No matching title');
  const toList = page.getByRole('button', { name: 'Switch to list view' });
  const toCards = page.getByRole('button', { name: 'Switch to card view' });
  await expect(toList).toBeVisible();
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await toList.click();
  await expect(page.getByText('No matching movies.')).toBeVisible();
  await toCards.click();
  await page.getByLabel('Search library').clear();

  await addManualMovie(page, { title: 'Display Beta', status: 'completed' });
  await addManualMovie(page, { title: 'Other Movie' });
  await page.getByLabel('Search library').fill('Display');
  await page.getByRole('button', { name: 'Filters' }).click();
  await page.getByLabel('Filter by status').selectOption('completed');
  await page.getByLabel('Sort field').selectOption('title');
  await expect
    .poll(() => page.locator('section.cards h3').allTextContents())
    .toEqual(['Display Alpha', 'Display Beta']);

  await toList.click();
  await expect(page.getByLabel('Search library')).toHaveValue('Display');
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
  await expect(page.getByRole('columnheader', { name: 'Progress minutes' })).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Rating' })).toBeVisible();
  await page.getByRole('button', { name: 'Open Display Alpha' }).click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await expect(editor.getByLabel('Status')).toHaveValue('completed');
  await closeEditor(editor);

  await toCards.click();
  await expect
    .poll(() => page.locator('section.cards h3').allTextContents())
    .toEqual(['Display Alpha', 'Display Beta']);
  await toList.click();
  await page.getByRole('button', { name: 'Library options' }).click();
  await page.getByRole('button', { name: 'Reset display' }).click();
  await expect(toList).toBeVisible();
  await expect(page.getByLabel('Search library')).toHaveValue('Display');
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
  await addManualMovie(page, { title: 'Field Alpha', runtime: 90, favourite: true });
  await addManualMovie(page, { title: 'Field Beta', runtime: 110 });
  await addManualMovie(page, { title: 'Field Gamma', runtime: 100 }, false);
  await page.getByLabel('Search library').fill('Field ');
  await page.getByRole('button', { name: 'Filters' }).click();
  await expect(page.getByLabel('Filter by tracked')).toHaveValue('true');
  await page.getByRole('button', { name: 'Remove rule' }).click();
  await expect(page.getByLabel('Filter by tracked')).toHaveValue('');
  const titles = page.locator('section.cards h3');
  await expect(titles).toHaveCount(3);
  await page.getByLabel('Filter by favourite').selectOption('true');
  await expect(titles).toHaveText(['Field Alpha']);
  const field = page.getByRole('combobox', { name: 'Field', exact: true });
  await field.selectOption('tracked');
  await expect(titles).toHaveText(['Field Gamma']);
  await page.getByLabel('Filter by tracked').selectOption('true');
  await page.getByLabel('Sort field').selectOption('catalog.metadata.runtime');
  await expect(titles).toHaveText(['Field Beta', 'Field Alpha']);
  await field.selectOption('catalog.metadata.runtime');
  await page.getByLabel('Operator').selectOption('gte');
  await page.getByRole('spinbutton', { name: 'Value' }).fill('100');
  await expect(titles).toHaveText(['Field Beta', 'Field Gamma']);
  await page.getByRole('button', { name: 'Switch to list view' }).click();
  const table = page.getByRole('table');
  for (const name of ['Tracked', 'Favourite', 'Metadata runtime']) {
    await expect(table.getByRole('columnheader', { name, exact: true })).toBeVisible();
  }
  await expect(
    table
      .getByRole('row')
      .filter({ hasText: 'Field Gamma' })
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

  await page.getByRole('button', { name: 'Switch to list view' }).press('Enter');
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
  await page.getByRole('button', { name: 'Switch to card view' }).press('Space');
  await results.focus();
  await page.keyboard.press('End');
  await expect(last).toBeInViewport();
  await results.focus();
  await page.keyboard.press('Home');
  await expect(first).toBeInViewport();
});
