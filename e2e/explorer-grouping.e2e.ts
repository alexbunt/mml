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
  await library.getByLabel('Group field').first().selectOption({ label: 'Tags' });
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
    await alpha.getByRole('tab', { name: 'Tracking' }).click();
    await expect(alpha.getByLabel('Status')).toHaveValue('completed');
    await closeEditor(alpha);
    const beta = await openEntry(page, results, layout, 'Beta grouping');
    await beta.getByRole('tab', { name: 'Tracking' }).click();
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

test('grouped shelf results remain usable while scrolling and collapsing', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 900, height: 600 });
  await signUp(page, uniqueUser('grouped-shelf'));
  await seedMovies(
    page,
    ['Alpha', 'Zulu'].flatMap((group) =>
      Array.from({ length: 40 }, (_, index) => ({
        title: `${group} shelf ${String(index).padStart(2, '0')}`,
        ...(group === 'Zulu' && index === 39 ? { status: 'queued' as const } : {})
      }))
    )
  );

  const library = page.getByRole('region', { name: 'Library', exact: true });
  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  await library.getByLabel('Sort field').selectOption('title');
  await library.getByRole('button', { name: 'Add grouping', exact: true }).click();
  await library.getByLabel('Group field').first().selectOption({ label: 'Title' });
  await library.getByLabel('Group bucket').first().selectOption({ label: 'Initial' });
  await library.getByRole('button', { name: 'Filters', exact: true }).click();
  await setLayout(library, 'Cards');
  const display = library.getByRole('region', { name: 'Display settings' });
  await display
    .getByRole('group', { name: 'Card layout' })
    .getByRole('button', { name: 'Shelf', exact: true })
    .click();
  await library.getByRole('button', { name: 'Display', exact: true }).click();

  const results = library.getByRole('region', { name: 'Results', exact: true });
  const first = results.getByRole('heading', { name: 'Alpha shelf 00', exact: true });
  const last = results.getByRole('heading', { name: 'Zulu shelf 39', exact: true });
  await expect(first).toBeInViewport();
  await expect(last).toHaveCount(0);
  await results.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect(last).toBeInViewport();
  const editor = await openEntry(page, results, 'Cards', 'Zulu shelf 39');
  await editor.getByRole('tab', { name: 'Tracking' }).click();
  await expect(editor.getByLabel('Status')).toHaveValue('queued');
  await closeEditor(editor);

  await results.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await expect(first).toBeInViewport();
  await results.getByRole('button', { name: 'Collapse A, 40 entries' }).click();
  await expect(results.getByRole('button', { name: 'Expand A, 40 entries' })).toBeVisible();
  await expect(first).toHaveCount(0);
  await expect(
    results.getByRole('heading', { name: 'Zulu shelf 00', exact: true })
  ).toBeInViewport();
  await results.getByRole('button', { name: 'Expand A, 40 entries' }).click();
  await expect(first).toBeInViewport();
  await results.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  await expect(last).toBeInViewport();
});

for (const layout of ['Cards', 'Table'] as const) {
  test(`large grouped ${layout.toLowerCase()} results remain usable while scrolling and collapsing`, async ({
    page
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 900, height: 600 });
    await signUp(page, uniqueUser(`grouped-scroll-${layout.toLowerCase()}`));
    await seedMovies(
      page,
      ['Alpha', 'Zulu'].flatMap((group) =>
        Array.from({ length: 60 }, (_, index) => ({
          title: `${group} movie ${String(index).padStart(2, '0')}`
        }))
      )
    );

    const library = page.getByRole('region', { name: 'Library', exact: true });
    await library.getByRole('button', { name: 'Filters', exact: true }).click();
    await library.getByLabel('Sort field').selectOption('title');
    await library.getByRole('button', { name: 'Add grouping', exact: true }).click();
    await library.getByLabel('Group field').first().selectOption({ label: 'Title' });
    await library.getByLabel('Group bucket').first().selectOption({ label: 'Initial' });
    await library.getByRole('button', { name: 'Filters', exact: true }).click();
    await setLayout(library, layout);
    await library.getByRole('button', { name: 'Display', exact: true }).click();

    const results = library.getByRole('region', { name: 'Results', exact: true });
    await results.scrollIntoViewIfNeeded();
    const first = results.getByText('Alpha movie 00', { exact: true }).first();
    const last = results.getByText('Zulu movie 59', { exact: true }).first();
    await expect(first).toBeInViewport();
    await expect(last).toHaveCount(0);

    await results.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(last).toBeInViewport();
    const editor = await openEntry(page, results, layout, 'Zulu movie 59');
    await expect(editor).toBeVisible();
    await closeEditor(editor);

    await results.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect(first).toBeInViewport();
    await results.getByRole('button', { name: 'Collapse A, 60 entries' }).click();
    await expect(results.getByRole('button', { name: 'Expand A, 60 entries' })).toBeVisible();
    await expect(first).toHaveCount(0);
    await expect(results.getByText('Zulu movie 00', { exact: true }).first()).toBeInViewport();
    await results.getByRole('button', { name: 'Expand A, 60 entries' }).click();
    await expect(first).toBeInViewport();

    await results.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect(last).toBeInViewport();
    const reopenedEditor = await openEntry(page, results, layout, 'Zulu movie 59');
    await expect(reopenedEditor).toBeVisible();
    await closeEditor(reopenedEditor);
  });
}
