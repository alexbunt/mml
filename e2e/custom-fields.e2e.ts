import { expect, test, type Page } from '@playwright/test';
import { closeEditor, seedMovies, signUp, uniqueUser } from './helpers';

async function openCustomFieldsSettings(page: Page) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Custom fields', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Custom fields' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function createField(page: Page, name: string, type: string) {
  const dialog = page.getByRole('dialog', { name: 'Custom fields' });
  await dialog.getByRole('button', { name: 'Add field' }).click();
  await dialog.getByLabel('Field name').fill(name);
  await dialog.getByLabel('Field type').selectOption(type);
  await dialog.getByRole('button', { name: 'Save field' }).click();
  await expect(dialog.getByRole('button', { name: `Delete ${name}` })).toBeVisible();
}

async function openMovie(page: Page, title: string) {
  await page.getByRole('button', { name: `Open ${title}`, exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Edit movie' });
  await expect(editor).toBeVisible();
  return editor;
}

test('manages custom fields and retains entry values without tracking', async ({ page }) => {
  test.setTimeout(60_000);
  await signUp(page, uniqueUser('custom-details'));
  const prefix = `Custom ${crypto.randomUUID()}`;
  const tracked = `${prefix} tracked`;
  const untracked = `${prefix} untracked`;
  await seedMovies(page, [
    { title: tracked, review: 'Built-in review' },
    { title: `${prefix} keeper` },
    { title: untracked, track: false }
  ]);

  const settingsDialog = await openCustomFieldsSettings(page);
  await createField(page, 'Personal score', 'number');
  await createField(page, 'Personal remark', 'short-text');
  await createField(page, 'Personal flag', 'checkbox');
  await settingsDialog.getByRole('button', { name: 'Close', exact: true }).click();

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByLabel('Search library').fill(prefix);
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: 'Table' })
    .click();

  let editor = await openMovie(page, tracked);
  await editor.getByRole('tab', { name: 'Reviews' }).click();
  await expect(editor.getByLabel('Review', { exact: true })).toHaveValue('Built-in review');
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await editor.getByLabel('Personal score', { exact: true }).fill('0');
  await editor.getByLabel('Personal remark', { exact: true }).fill('Keep after untracking');
  const flagCheckbox = editor.getByRole('checkbox', { name: 'Personal flag', exact: true });
  await expect(flagCheckbox).toHaveAttribute('aria-checked', 'mixed');
  await flagCheckbox.click();
  await expect(flagCheckbox).toHaveAttribute('aria-checked', 'true');
  await flagCheckbox.click();
  await expect(flagCheckbox).toHaveAttribute('aria-checked', 'false');
  await expect(editor.getByRole('status')).toHaveText('Changes saved');
  await closeEditor(editor);

  await page.reload();
  editor = await openMovie(page, tracked);
  await editor.getByRole('tab', { name: 'Reviews' }).click();
  await expect(editor.getByLabel('Review', { exact: true })).toHaveValue('Built-in review');
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await expect(editor.getByLabel('Personal score', { exact: true })).toHaveValue('0');
  await expect(editor.getByLabel('Personal remark', { exact: true })).toHaveValue(
    'Keep after untracking'
  );
  await expect(
    editor.getByRole('checkbox', { name: 'Personal flag', exact: true })
  ).toHaveAttribute('aria-checked', 'false');
  await editor.getByRole('button', { name: 'Remove movie' }).click();
  await editor.getByRole('button', { name: 'Remove movie' }).click();
  await expect(editor).toBeHidden();

  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  await library.getByLabel('Filter by tracked').selectOption('false');
  await expect(library.getByText(tracked, { exact: true })).toBeVisible();
  await expect(library.getByText(untracked, { exact: true })).toBeVisible();
  editor = await openMovie(page, tracked);
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await expect(editor.getByLabel('Personal score', { exact: true })).toHaveValue('0');
  await expect(editor.getByLabel('Personal remark', { exact: true })).toHaveValue(
    'Keep after untracking'
  );
  await closeEditor(editor);

  const trackingWrites: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/tracking' && request.method() === 'PUT') {
      trackingWrites.push(request.url());
    }
  });
  editor = await openMovie(page, untracked);
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await editor.getByLabel('Personal remark', { exact: true }).fill('Never tracked');
  await expect(editor.getByRole('status')).toHaveText('Changes saved');
  await closeEditor(editor);
  await page.reload();
  expect(trackingWrites).toEqual([]);
  const filters = library.getByRole('button', { name: 'Filters', exact: true });
  if ((await filters.getAttribute('aria-expanded')) !== 'true') await filters.click();
  await library.getByLabel('Filter by tracked').selectOption('false');
  await expect(library.getByText(untracked, { exact: true })).toBeVisible();
  editor = await openMovie(page, untracked);
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await expect(editor.getByLabel('Personal remark', { exact: true })).toHaveValue('Never tracked');
  await editor.getByRole('button', { name: 'Manage custom fields', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Custom fields' });
  await expect(settings).toBeVisible();
  const score = settings.getByRole('button', { name: 'Delete Personal score' }).locator('..');
  await score.getByRole('button', { name: 'Edit', exact: true }).click();
  await settings.getByLabel('Field name').fill('Renamed score');
  await settings.getByRole('button', { name: 'Save field' }).click();
  await expect(settings.getByRole('button', { name: 'Delete Renamed score' })).toBeVisible();
  page.once('dialog', async (confirmation) => {
    expect(confirmation.message()).toContain('2 entries');
    expect(confirmation.message()).toContain('saved Explorer references');
    await confirmation.accept();
  });
  await settings.getByRole('button', { name: 'Delete Personal remark' }).click();
  await expect(settings.getByRole('button', { name: 'Delete Personal remark' })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(editor.getByLabel('Renamed score', { exact: true })).toBeVisible();
  await closeEditor(editor);
  if ((await filters.getAttribute('aria-expanded')) !== 'true') await filters.click();
  await library.getByLabel('Filter by tracked').selectOption('true');
  await expect(library.getByText(untracked, { exact: true })).toHaveCount(0);
});

test('edits, filters and sorts custom columns in an Explorer', async ({ page }) => {
  await signUp(page, uniqueUser('custom-explorer'));
  const prefix = `Score ${crypto.randomUUID()}`;
  const alpha = `${prefix} Alpha`;
  const beta = `${prefix} Beta`;
  await seedMovies(page, [{ title: alpha }, { title: beta }]);
  const settings = await openCustomFieldsSettings(page);
  await createField(page, 'Personal score', 'number');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByLabel('Search library').fill(prefix);
  await library.getByRole('button', { name: 'Display', exact: true }).click();
  await library
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: 'Table' })
    .click();
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Explorer fields', exact: true }).click();
  const fieldsDialog = page.getByRole('dialog', { name: 'Explorer fields' });
  await fieldsDialog.getByRole('checkbox', { name: 'Personal score', exact: true }).check();
  await fieldsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  for (const [title, value] of [
    [alpha, '0'],
    [beta, '5']
  ]) {
    await library.getByRole('button', { name: `Edit Personal score for ${title}` }).click();
    await library.getByLabel(`Personal score for ${title}`, { exact: true }).fill(value);
    await library.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      library.getByRole('button', { name: `Edit Personal score for ${title}` })
    ).toContainText(value);
  }
  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  const customFieldId = await library
    .getByRole('combobox', { name: 'Sort field' })
    .first()
    .locator('option')
    .filter({ hasText: 'Personal score' })
    .getAttribute('value');
  if (!customFieldId) throw new Error('Custom field option not found');
  await library.getByRole('combobox', { name: 'Sort field' }).first().selectOption(customFieldId);
  await library.getByRole('combobox', { name: 'Direction' }).first().selectOption('asc');
  const titles = library.locator('tbody tr td:first-child');
  await expect(titles).toHaveText([alpha, beta]);
  await library.getByRole('button', { name: 'Add rule' }).first().click();
  await library
    .getByRole('combobox', { name: 'Field', exact: true })
    .last()
    .selectOption(customFieldId);
  await library.getByRole('combobox', { name: 'Operator' }).last().selectOption('gte');
  await library.getByRole('spinbutton', { name: 'Value' }).last().fill('5');
  await expect(titles).toHaveText([beta]);
  await library.getByRole('button', { name: 'Save as…', exact: true }).click();
  const saveDialog = page.getByRole('dialog', { name: 'Save filter preset' });
  await saveDialog.getByRole('textbox', { name: 'Preset title' }).fill('Custom score filter');
  await saveDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(saveDialog).toBeHidden();
  await page.reload();
  const filters = library.getByRole('button', { name: 'Filters', exact: true });
  if ((await filters.getAttribute('aria-expanded')) !== 'true') await filters.click();
  await library.getByLabel('Filter preset').selectOption({ label: 'Custom score filter' });
  await expect(titles).toHaveText([beta]);
  await expect(
    library.getByRole('button', { name: `Edit Personal score for ${beta}` })
  ).toContainText('5');
});
