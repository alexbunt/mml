import { expect, test, type Locator, type Page } from '@playwright/test';
import { closeEditor, seedMovies, signUp, uniqueUser } from './helpers';

async function setLayout(library: Locator, layout: 'Cards' | 'Table') {
  const display = library.getByRole('button', { name: 'Display', exact: true });
  if ((await display.getAttribute('aria-expanded')) !== 'true') await display.click();
  await library
    .getByRole('region', { name: 'Display settings' })
    .getByRole('group', { name: 'Layout' })
    .getByRole('button', { name: layout, exact: true })
    .click();
}

async function openEntry(page: Page, results: Locator, layout: 'Cards' | 'Table', title: string) {
  if (layout === 'Cards') {
    await results
      .getByRole('button')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
      .first()
      .click();
  } else {
    await results
      .getByRole('button', { name: `Open ${title}`, exact: true })
      .first()
      .click();
  }
  return page.getByRole('dialog', { name: 'Edit movie' });
}

test('nested groups collapse and reopen in cards and table without changing entry actions', async ({
  page
}) => {
  await signUp(page, uniqueUser('explorer-groups'));
  await seedMovies(page, [
    { title: 'Alpha grouping', status: 'completed', tags: ['Drama', 'Fantasy'] },
    { title: 'Beta grouping', status: 'queued', tags: ['Fantasy'] },
    { title: 'Charlie grouping', tags: ['Drama'] }
  ]);

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  await library.getByRole('button', { name: 'Add grouping', exact: true }).click();
  await library.getByLabel('Group field').first().selectOption({ label: 'Tag' });
  await library.getByRole('button', { name: 'Add grouping', exact: true }).click();
  await library.getByLabel('Group field').nth(1).selectOption({ label: 'Title' });
  await library.getByLabel('Group bucket').nth(1).selectOption({ label: 'Initial' });

  await library.getByRole('button', { name: 'Manage…', exact: true }).click();
  const presets = page.getByRole('dialog', { name: 'Manage filter presets' });
  await presets.getByRole('button', { name: 'Save current filters as…' }).click();
  const form = presets.getByRole('form', { name: 'Save new filter preset' });
  await form.getByRole('textbox', { name: 'Preset title' }).fill('Grouped movies');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(presets.getByText('Preset saved.')).toBeVisible();
  await presets.getByRole('button', { name: 'Close', exact: true }).click();

  const results = library.getByRole('region', { name: 'Results' });
  for (const layout of ['Cards', 'Table'] as const) {
    await setLayout(library, layout);
    await expect(library.getByText('3 movies', { exact: true })).toBeVisible();
    await expect(results.getByRole('button', { name: 'Collapse Drama, 2 entries' })).toBeVisible();
    await expect(
      results.getByRole('button', { name: 'Collapse Fantasy, 2 entries' })
    ).toBeVisible();
    await expect(results.getByRole('button', { name: 'Collapse A, 1 entries' })).toHaveCount(2);

    await results.getByRole('button', { name: 'Collapse Fantasy, 2 entries' }).click();
    await expect(results.getByRole('button', { name: 'Expand Fantasy, 2 entries' })).toBeVisible();
    await expect(results.getByRole('button', { name: 'Collapse A, 1 entries' })).toHaveCount(1);
    await expect(results.getByText('Beta grouping', { exact: true })).toHaveCount(0);
    await expect(library.getByText('3 movies', { exact: true })).toBeVisible();
    await results.getByRole('button', { name: 'Expand Fantasy, 2 entries' }).click();
    await expect(results.getByRole('button', { name: 'Collapse A, 1 entries' })).toHaveCount(2);

    const firstInitial = results.getByRole('region', { name: 'A, 1 entries' }).first();
    await firstInitial.getByRole('button', { name: 'Collapse A, 1 entries' }).click();
    await expect(firstInitial.getByRole('button', { name: 'Expand A, 1 entries' })).toBeVisible();
    await expect(firstInitial.getByText('Alpha grouping', { exact: true })).toHaveCount(0);
    await firstInitial.getByRole('button', { name: 'Expand A, 1 entries' }).click();
    await expect(firstInitial.getByText('Alpha grouping', { exact: true }).first()).toBeVisible();

    const alpha = await openEntry(page, results, layout, 'Alpha grouping');
    await expect(alpha.getByLabel('Status')).toHaveValue('completed');
    await closeEditor(alpha);
    const beta = await openEntry(page, results, layout, 'Beta grouping');
    await expect(beta.getByLabel('Status')).toHaveValue('queued');
    await closeEditor(beta);
  }

  await page.reload();
  await expect(results.getByRole('button', { name: 'Collapse Fantasy, 2 entries' })).toBeVisible();
  await expect(results.getByRole('button', { name: 'Collapse A, 1 entries' })).toHaveCount(2);

  await page.getByRole('button', { name: 'Add Explorer' }).click();
  const copy = page.getByRole('region', { name: 'Explorer', exact: true });
  await copy.getByRole('button', { name: 'Filters', exact: true }).click();
  await copy.getByLabel('Filter preset').selectOption({ label: 'Grouped movies' });
  const copyResults = copy.getByRole('region', { name: 'Results' });
  await expect(
    copyResults.getByRole('button', { name: 'Collapse Fantasy, 2 entries' })
  ).toBeVisible();
  await expect(copyResults.getByRole('button', { name: 'Collapse A, 1 entries' })).toHaveCount(2);
});
