import { expect, test } from '@playwright/test';
import { seedMovies, signUp, uniqueUser } from './helpers';

test.beforeEach(async ({ page }) => {
  await signUp(page, uniqueUser('inline-keyboard-edge'));
});

test('inline controls stay inside their table cells', async ({ page }) => {
  await page.setViewportSize({ width: 1007, height: 700 });
  await seedMovies(page, [{ title: 'Cell bounds' }]);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorer fields', exact: true }).click();
  const fieldsDialog = page.getByRole('dialog', { name: 'Explorer fields' });
  for (const field of ['Progress (min)', 'Started']) {
    await fieldsDialog.getByRole('checkbox', { name: field, exact: true }).check();
  }
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();

  for (const field of ['Status', 'Priority', 'Tags', 'Progress (min)', 'Started']) {
    const button = library.getByRole('button', { name: `Edit ${field} for Cell bounds` });
    await button.click();
    const editor = library.getByRole('group', { name: `Edit ${field} for Cell bounds` });
    if (field === 'Started') await editor.getByRole('button', { name: 'Add date' }).click();
    const cell = editor.locator('xpath=ancestor::td');
    const bounds = await cell.boundingBox();
    const controls = editor.locator('input, select, textarea, button');
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      expect(box).not.toBeNull();
      expect(bounds).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(bounds!.x);
      expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
    }
    await editor.locator('input, select, textarea, [role="combobox"]').first().press('Escape');
  }

  for (const locator of [
    library.getByRole('button', { name: 'Edit Favourite for Cell bounds' }),
    library.getByRole('radiogroup', { name: 'Rating for Cell bounds' })
  ]) {
    const cell = locator.locator('xpath=ancestor::td');
    const bounds = await cell.boundingBox();
    const box = await locator.boundingBox();
    expect(box).not.toBeNull();
    expect(bounds).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(bounds!.x);
    expect(box!.x + box!.width).toBeLessThanOrEqual(bounds!.x + bounds!.width);
  }
});

test('Tab and Shift+Tab leave editors at cell boundaries, but invalid values stay open', async ({
  page
}) => {
  await seedMovies(page, [{ title: 'Boundary movie', runtime: 90 }]);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorer fields', exact: true }).click();
  const fieldsDialog = page.getByRole('dialog', { name: 'Explorer fields' });
  await fieldsDialog.getByRole('checkbox', { name: 'Progress (min)', exact: true }).check();
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const progressButton = library.getByRole('button', {
    name: 'Edit Progress (min) for Boundary movie'
  });
  const progressCell = progressButton.locator('xpath=ancestor::td');
  const previousCell = progressCell.locator('xpath=preceding-sibling::td[1]');
  const nextCell = progressCell.locator('xpath=following-sibling::td[1]');
  await progressButton.click();
  const progress = library.getByLabel('Progress (min) for Boundary movie', { exact: true });
  await progress.fill('91');
  await progress.press('Tab');
  await expect(progress).toBeFocused();
  await expect(progress).toHaveValue('91');
  await expect(library.getByRole('alert')).toContainText(/progress exceeds runtime/i);
  await progress.fill('20');
  await progress.press('Shift+Tab');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('td')?.cellIndex))
    .toBe(await previousCell.evaluate((cell) => (cell as HTMLTableCellElement).cellIndex));
  await expect(progressButton).toContainText('20');
  await progressButton.click();
  await progress.fill('30');
  await progress.press('Tab');
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.closest('td')?.cellIndex))
    .toBe(await nextCell.evaluate((cell) => (cell as HTMLTableCellElement).cellIndex));
  await expect(progressButton).toContainText('30');

  const tagButton = library.getByRole('button', { name: 'Edit Tags for Boundary movie' });
  await tagButton.click();
  const tagInput = library.getByLabel('Tags for Boundary movie', { exact: true });
  await tagInput.fill('Boundary tag');
  await tagInput.press('Tab');
  const save = library
    .getByRole('group', { name: 'Edit Tags for Boundary movie' })
    .getByRole('button', { name: 'Save' });
  await expect(save).toBeFocused();
  await save.press('Shift+Tab');
  await expect(tagInput).toBeFocused();
  await tagInput.press('Shift+Tab');
  await expect(tagInput).toHaveCount(0);
});

test('arrow keys edit text and multiline Tags require Ctrl+Enter to save', async ({ page }) => {
  await seedMovies(page, [{ title: 'Keyboard tags' }]);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  const button = library.getByRole('button', { name: 'Edit Tags for Keyboard tags' });
  await button.click();
  const tags = library.getByLabel('Tags for Keyboard tags', { exact: true });
  await tags.fill('first tag');
  await tags.press('End');
  await tags.press('ArrowLeft');
  await tags.press('ArrowRight');
  await expect(tags).toBeFocused();
  await tags.press('Enter');
  await expect(tags).toHaveValue('');
  await tags.pressSequentially('second tag');
  await expect(tags).toHaveValue('second tag');
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/api/tracking') &&
      response.request().method() === 'PUT' &&
      response.ok()
  );
  await tags.press('Control+Enter');
  await saved;
  await expect(button).toBeFocused();
  await page.reload();
  await expect(button).toContainText('first tag');
  await expect(button).toContainText('second tag');
});

test('focus follows the edited cell when a row moves and its nearest neighbour when removed', async ({
  page
}) => {
  await seedMovies(page, [
    { title: 'Focus Alpha' },
    { title: 'Focus Beta' },
    { title: 'Focus Gamma' }
  ]);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  await library.getByLabel('Sort field').selectOption('status');
  await library.getByLabel('Direction').first().selectOption('asc');
  const alpha = library.getByRole('button', { name: 'Edit Status for Focus Alpha' });
  await alpha.click();
  await page
    .getByRole('listbox', { name: 'Status for Focus Alpha', exact: true })
    .getByRole('option', { name: 'Queued' })
    .click();
  await expect(alpha).toContainText('Queued');
  await expect(alpha).toBeFocused();

  await library.getByLabel('Filter by status').selectOption('backlog');
  const beta = library.getByRole('button', { name: 'Edit Status for Focus Beta' });
  const gamma = library.getByRole('button', { name: 'Edit Status for Focus Gamma' });
  await beta.click();
  await page
    .getByRole('listbox', { name: 'Status for Focus Beta', exact: true })
    .getByRole('option', { name: 'Queued' })
    .click();
  await expect(beta).toHaveCount(0);
  await expect(gamma).toBeFocused();
});
