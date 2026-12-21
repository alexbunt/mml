import { expect, test } from '@playwright/test';
import { addManualMovie, signUp, uniqueUser } from './helpers';

test.beforeEach(async ({ page }) => {
  await signUp(page, uniqueUser('inline-keyboard-edge'));
});

test('inline controls stay inside their table cells', async ({ page }) => {
  await page.setViewportSize({ width: 1007, height: 700 });
  await addManualMovie(page, { title: 'Cell bounds' });
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await library.getByRole('button', { name: 'Configure fields' }).click();
  for (const field of ['Progress minutes', 'Notes', 'History started']) {
    await library.getByRole('checkbox', { name: field, exact: true }).check();
  }

  for (const field of [
    'Status',
    'Priority',
    'Tag',
    'Progress minutes',
    'Notes',
    'History started'
  ]) {
    const button = library.getByRole('button', { name: `Edit ${field} for Cell bounds` });
    await button.click();
    const editor = library.getByRole('group', { name: `Edit ${field} for Cell bounds` });
    if (field === 'History started') await editor.getByRole('button', { name: 'Add date' }).click();
    if (field === 'Notes') await expect(editor.getByRole('textbox')).toBeVisible();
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
    await editor.locator('input, select, textarea').first().press('Escape');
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
  await addManualMovie(page, { title: 'Boundary movie', runtime: 90 });
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await library.getByRole('button', { name: 'Configure fields' }).click();
  await library.getByRole('checkbox', { name: 'Progress minutes', exact: true }).check();
  await library.getByRole('checkbox', { name: 'Notes', exact: true }).check();

  const progressButton = library.getByRole('button', {
    name: 'Edit Progress minutes for Boundary movie'
  });
  const progressCell = progressButton.locator('xpath=ancestor::td');
  const previousCell = progressCell.locator('xpath=preceding-sibling::td[1]');
  const nextCell = progressCell.locator('xpath=following-sibling::td[1]');
  await progressButton.click();
  const progress = library.getByLabel('Progress minutes for Boundary movie', { exact: true });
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

  const notesButton = library.getByRole('button', { name: 'Edit Notes for Boundary movie' });
  await notesButton.click();
  const notes = library.getByLabel('Notes for Boundary movie', { exact: true });
  await notes.fill('Boundary note');
  await notes.press('Tab');
  const save = library
    .getByRole('group', { name: 'Edit Notes for Boundary movie' })
    .getByRole('button', { name: 'Save' });
  await expect(save).toBeFocused();
  await save.press('Shift+Tab');
  await expect(notes).toBeFocused();
  await notes.press('Shift+Tab');
  await expect(notes).toHaveCount(0);
});

test('arrow keys edit text and multiline Notes require Ctrl+Enter to save', async ({ page }) => {
  await addManualMovie(page, { title: 'Keyboard notes', notes: 'Original' });
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('button', { name: 'Table', exact: true })
    .click();
  await library.getByRole('button', { name: 'Configure fields' }).click();
  await library.getByRole('checkbox', { name: 'Notes', exact: true }).check();
  const button = library.getByRole('button', { name: 'Edit Notes for Keyboard notes' });
  await button.click();
  const notes = library.getByLabel('Notes for Keyboard notes', { exact: true });
  await notes.fill('First line');
  await notes.press('End');
  await notes.press('ArrowLeft');
  await notes.press('ArrowRight');
  await expect(notes).toBeFocused();
  await notes.press('Enter');
  await notes.pressSequentially('Second line');
  await expect(notes).toHaveValue('First line\nSecond line');
  const saved = page.waitForResponse(
    (response) =>
      response.url().includes('/api/notes') &&
      response.request().method() === 'PUT' &&
      response.ok()
  );
  await notes.press('Control+Enter');
  await saved;
  await expect(button).toBeFocused();
  await page.reload();
  await button.click();
  await expect(notes).toHaveValue('First line\nSecond line');
});

test('focus follows the edited cell when a row moves and its nearest neighbour when removed', async ({
  page
}) => {
  await addManualMovie(page, { title: 'Focus Alpha', status: 'backlog' });
  await addManualMovie(page, { title: 'Focus Beta', status: 'backlog' });
  await addManualMovie(page, { title: 'Focus Gamma', status: 'backlog' });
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
  const alphaEditor = library.getByLabel('Status for Focus Alpha', { exact: true });
  await alphaEditor.selectOption('queued');
  await expect(alpha).toContainText('Queued');
  await expect(alpha).toBeFocused();

  await library.getByLabel('Filter by status').selectOption('backlog');
  const beta = library.getByRole('button', { name: 'Edit Status for Focus Beta' });
  const gamma = library.getByRole('button', { name: 'Edit Status for Focus Gamma' });
  await beta.click();
  const betaEditor = library.getByLabel('Status for Focus Beta', { exact: true });
  await betaEditor.selectOption('queued');
  await expect(beta).toHaveCount(0);
  await expect(gamma).toBeFocused();
});
