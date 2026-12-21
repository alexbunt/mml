/// <reference types="bun" />

import { expect, test, type Page } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import type { LibraryEntry } from '../src/lib/tracking';
import { closeEditor, getSessionUserId, signUp, uniqueUser } from './helpers';

const fixtureId = (ended = false) =>
  1_000_000_000 +
  (crypto.getRandomValues(new Uint32Array(1))[0]! % 200_000_000) * 2 +
  Number(ended);
const titleFor = (id: number) => `MML Journey ${id}`;
const controlPort = Number(
  process.env.PLAYWRIGHT_TMDB_CONTROL_PORT || Number(process.env.PLAYWRIGHT_PORT || 4173) + 1000
);

test.beforeEach(() => {
  if (
    process.env.MML_TV_DISPOSABLE_DATABASE !== 'true' ||
    (!process.env.DATABASE_URL && !process.env.PGDATABASE) ||
    process.env.PLAYWRIGHT_REUSE_SERVER ||
    process.env.PLAYWRIGHT_BASE_URL
  ) {
    throw new Error(
      'TV tests require MML_TV_DISPOSABLE_DATABASE=true, an explicitly configured disposable database, and Playwright’s own fixture server'
    );
  }
});

async function catalog(page: Page, userId: string): Promise<CatalogEntry[]> {
  const response = await page.request.get('/api/catalog', { headers: { 'X-MML-User': userId } });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function tracking(page: Page, userId: string): Promise<LibraryEntry[]> {
  const response = await page.request.get('/api/tracking', { headers: { 'X-MML-User': userId } });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function importSeries(page: Page, id: number) {
  const title = titleFor(id);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Add media' });
  await dialog.getByLabel('Search movies and TV').fill(title);
  await dialog
    .getByRole('button', { name: 'Show more — search TMDB beyond catalog', exact: true })
    .click();
  await expect(
    dialog.getByRole('button', { name: new RegExp(`${title} Movie.*Movie`) })
  ).toBeVisible();
  await dialog.getByRole('button', { name: new RegExp(`${title} Series.*TV`) }).click();
  await dialog.getByRole('button', { name: 'Add to catalog' }).click();
  await expect(dialog).toBeHidden();
}

async function seedSeries(page: Page, id: number) {
  const response = await page.request.post('/api/catalog/tv', {
    headers: {
      'X-MML-User': (await getSessionUserId(page))!,
      'Idempotency-Key': crypto.randomUUID()
    },
    data: { tmdbId: id, track: true }
  });
  await expect(response).toBeOK();
  await page.reload();
}

async function openSeasons(page: Page, title: string) {
  await page
    .locator('section.cards button.card')
    .filter({ has: page.getByRole('heading', { name: title, exact: true }) })
    .click();
  const editor = page.getByRole('dialog', { name: 'Edit TV series' });
  await editor.getByRole('tab', { name: /^Seasons/ }).click();
  return editor;
}

test('imports an untracked TV hierarchy, then records connected viewing and bulk progress', async ({
  page
}) => {
  const id = fixtureId();
  const title = titleFor(id);
  await signUp(page, uniqueUser('tv-journey'));
  const userId = (await getSessionUserId(page))!;
  await importSeries(page, id);

  // Import success must mean the entire hierarchy is already persisted, not merely queued.
  const entries = await catalog(page, userId);
  const series = entries.find((entry) => entry.title === `${title} Series`)!;
  expect(series?.format).toBe('series');
  const seasons = entries.filter(
    (entry): entry is Extract<CatalogEntry, { format: 'season' }> =>
      entry.format === 'season' && entry.metadata.parentId === series.id
  );
  expect(seasons.map((season) => season.metadata.number).sort()).toEqual([0, 1, 2]);
  const parts = entries.filter(
    (entry) =>
      entry.format === 'episode' && seasons.some((season) => season.id === entry.metadata.parentId)
  );
  expect(parts.map((entry) => entry.title).sort()).toEqual([
    'First 1',
    'First 2',
    'First 3',
    'Second 1',
    'Second 2',
    'Second 3',
    'Special Feature'
  ]);
  expect((await tracking(page, userId)).some(({ entry }) => entry.id === series.id)).toBe(false);

  await page.reload();
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const catalogSearch = page.getByRole('dialog', { name: 'Add media' });
  await catalogSearch.getByLabel('Search movies and TV').fill(title);
  const beforeBrowse = (await (
    await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)
  ).json()) as string[];
  await catalogSearch.getByRole('button', { name: `Browse seasons for ${title} Series` }).click();
  const catalogEditor = page.getByRole('dialog', { name: 'Edit TV series' });
  await catalogEditor.getByRole('tab', { name: /^Seasons/ }).click();
  await catalogEditor.getByRole('button', { name: /^Season 2/ }).click();
  await expect(catalogEditor.getByRole('button', { name: /E1: Second 1/ })).toBeVisible();
  await expect(catalogEditor.getByRole('button', { name: /E3: Second 3/ })).toBeVisible();
  await catalogEditor.getByRole('button', { name: /^Specials/ }).click();
  await expect(catalogEditor.getByText('E1: Special Feature')).toBeVisible();
  expect(await (await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)).json()).toEqual(
    beforeBrowse
  );
  expect(await tracking(page, userId)).toEqual([]);
  await closeEditor(catalogEditor);

  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const movieSearch = page.getByRole('dialog', { name: 'Add media' });
  await movieSearch.getByLabel('Search movies and TV').fill(title);
  await movieSearch
    .getByRole('button', { name: 'Show more — search TMDB beyond catalog', exact: true })
    .click();
  await movieSearch.getByRole('button', { name: new RegExp(`${title} Movie.*Movie`) }).click();
  await movieSearch.getByRole('button', { name: 'Add to library' }).click();
  await expect(movieSearch).toBeHidden();
  await expect(page.locator('section.cards')).toContainText(`${title} Movie`);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add media' });
  await add.getByLabel('Search movies and TV').fill(title);
  await add.getByRole('button', { name: new RegExp(`${title} Series.*Add to library`) }).click();
  let editor = await openSeasons(page, `${title} Series`);
  const before = (await (
    await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)
  ).json()) as string[];
  await editor.getByRole('button', { name: /^Season 2/ }).click();
  await expect(editor.getByRole('button', { name: /E1: Second 1/ })).toBeVisible();
  expect(await (await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)).json()).toEqual(
    before
  );
  await editor.getByRole('button', { name: /^Specials/ }).click();
  await expect(editor.getByText('E1: Special Feature')).toBeVisible();
  await editor.getByRole('button', { name: /^Season 1/ }).click();
  const keys: string[] = [];
  const firstSeason = seasons.find((season) => season.metadata.number === 1)!;
  const thirdEpisode = parts.find((entry) => entry.title === 'First 3')!;
  await page.route('**/api/tracking', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const operation = route.request().postDataJSON();
    expect(operation).toMatchObject({
      kind: 'season',
      seasonId: firstSeason.id,
      episodeId: thirdEpisode.id,
      items: [{ entryId: thirdEpisode.id, deleted: true }]
    });
    expect(operation).not.toHaveProperty('seasonTracking');
    expect(operation).not.toHaveProperty('seriesTracking');
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) return route.abort('failed');
    return route.continue();
  });
  const third = editor.getByRole('checkbox', { name: 'Mark First 3 watched' });
  await third.click();
  await expect(editor.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(third).not.toBeChecked();
  const failed = await tracking(page, userId);
  expect(failed.some(({ entry }) => entry.id === thirdEpisode.id)).toBe(false);
  expect(failed.some(({ entry }) => entry.id === firstSeason.id)).toBe(false);
  await editor.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(third).toBeChecked();
  const confirmed = await tracking(page, userId);
  expect(confirmed.find(({ entry }) => entry.id === thirdEpisode.id)?.tracking).toMatchObject({
    status: 'completed',
    deleted: true
  });
  expect(confirmed.some(({ entry }) => entry.id === firstSeason.id)).toBe(false);
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await page.unroute('**/api/tracking');
  await expect(editor.getByRole('checkbox', { name: 'Mark First 3 watched' })).toBeChecked();
  await editor.getByRole('button', { name: 'Watch First 3 again' }).click();
  await expect(editor.getByText(/2x/)).toBeVisible();
  await closeEditor(editor);
  await expect(page.locator('section.cards')).toContainText('1 / 5 episodes watched');
  await expect(page.locator('.watching')).toContainText('First 1');
  await page.locator('.watching').getByRole('button', { name: 'Mark watched' }).click();
  await expect
    .poll(
      async () =>
        (await tracking(page, userId)).find(({ entry }) => entry.title === 'First 1')?.tracking
          .status
    )
    .toBe('completed');
  editor = await openSeasons(page, `${title} Series`);
  await editor.getByRole('button', { name: /^Season 1/ }).click();
  await editor.getByRole('button', { name: 'Mark up to First 2 watched' }).click();
  await expect(editor.getByRole('checkbox', { name: 'Mark First 1 watched' })).toBeChecked();
  await expect(editor.getByRole('checkbox', { name: 'Mark First 2 watched' })).toBeChecked();
  await editor.getByRole('button', { name: 'Mark Season 2 watched' }).click();
  await editor.getByRole('button', { name: /^Season 2/ }).click();
  await expect(editor.getByRole('checkbox', { name: 'Mark Second 2 watched' })).toBeChecked();
  await expect(editor.getByRole('checkbox', { name: 'Mark Second 3 watched' })).not.toBeChecked();
  await closeEditor(editor);
  await expect(page.locator('section.cards').getByText('Caught up')).toBeVisible();
  await expect(page.locator('.watching')).toHaveCount(0);
  const saved = await tracking(page, userId);
  expect(saved.find(({ entry }) => entry.title === 'First 3')?.tracking.history).toHaveLength(2);
  expect(saved.find(({ entry }) => entry.id === series.id)?.tracking.status).not.toBe('completed');
  expect(
    saved.some(({ entry }) => entry.title === 'Special Feature' || entry.title === 'Second 3')
  ).toBe(false);
  await page.reload();
  await expect(page.locator('section.cards').getByText('Caught up')).toBeVisible();

  editor = await openSeasons(page, `${title} Series`);
  await editor.getByRole('button', { name: /^Season 1/ }).click();
  await editor.getByRole('checkbox', { name: 'Mark First 3 watched' }).click();
  await expect
    .poll(async () => {
      const item = (await tracking(page, userId)).find(({ entry }) => entry.title === 'First 3');
      return (
        item && {
          status: item.tracking.status,
          progress: item.tracking.progress,
          history: item.tracking.history
        }
      );
    })
    .toEqual({
      status: 'backlog',
      progress: { format: 'episode', minutes: 0 },
      history: saved.find(({ entry }) => entry.title === 'First 3')!.tracking.history
    });
  await expect(editor.getByRole('checkbox', { name: 'Mark First 3 watched' })).not.toBeChecked();
});

test('refreshes changed provider metadata without changing episode tracking', async ({ page }) => {
  const id = fixtureId();
  const title = titleFor(id);
  await signUp(page, uniqueUser('tv-refresh'));
  const userId = (await getSessionUserId(page))!;
  await seedSeries(page, id);
  const editor = await openSeasons(page, `${title} Series`);
  await editor.getByRole('button', { name: /^Season 1/ }).click();
  await editor.getByRole('checkbox', { name: 'Mark First 3 watched' }).click();
  await expect
    .poll(
      async () =>
        (await tracking(page, userId)).find(({ entry }) => entry.title === 'First 3')?.tracking
          .status
    )
    .toBe('completed');
  await expect(editor.getByRole('checkbox', { name: 'Mark First 3 watched' })).toBeChecked();
  const original = (await tracking(page, userId)).find(({ entry }) => entry.title === 'First 3')!;
  expect(original.tracking.progress).toEqual({ format: 'episode', minutes: 40 });

  const control = await page.request.post(`http://127.0.0.1:${controlPort}/${id}`);
  expect(control.ok()).toBe(true);
  const before = (await (
    await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)
  ).json()) as string[];
  await editor.getByRole('button', { name: 'Refresh from TMDB' }).click();
  await expect(editor.getByRole('button', { name: /E3: First 3 revised/ })).toBeVisible();
  await expect(
    editor.getByRole('checkbox', { name: 'Mark First 3 revised watched' })
  ).toBeChecked();
  const after = (await (
    await page.request.get(`http://127.0.0.1:${controlPort}/${id}`)
  ).json()) as string[];
  expect(after.slice(before.length)).toContain(`tv/${id}/season/1`);
  const refreshed = (await catalog(page, userId)).find((entry) => entry.id === original.entry.id)!;
  expect(refreshed.title).toBe('First 3 revised');
  expect(refreshed.format === 'episode' && refreshed.metadata.runtime).toBe(55);
  expect(
    (await tracking(page, userId)).find(({ entry }) => entry.id === original.entry.id)?.tracking
  ).toEqual(original.tracking);
  await page.reload();
  const reopened = await openSeasons(page, `${title} Series`);
  await reopened.getByRole('button', { name: /^Season 1/ }).click();
  await expect(
    reopened.getByRole('checkbox', { name: 'Mark First 3 revised watched' })
  ).toBeChecked();
});

test('ended series requires explicit completion after all episodes are watched', async ({
  page
}) => {
  const id = fixtureId(true);
  const title = titleFor(id);
  await signUp(page, uniqueUser('tv-ended'));
  const userId = (await getSessionUserId(page))!;
  await seedSeries(page, id);
  const entries = await catalog(page, userId);
  const series = entries.find((entry) => entry.title === `${title} Series`)!;
  const seasons = entries.filter(
    (entry): entry is Extract<CatalogEntry, { format: 'season' }> =>
      entry.format === 'season' && entry.metadata.parentId === series.id
  );
  expect(
    entries.filter(
      (entry) =>
        entry.format === 'episode' &&
        seasons.some((season) => season.id === entry.metadata.parentId)
    )
  ).toHaveLength(7);
  await page.reload();
  const editor = await openSeasons(page, `${title} Series`);
  await editor.getByRole('button', { name: 'Mark Season 1 watched' }).click();
  await editor.getByRole('button', { name: 'Mark Season 2 watched' }).click();
  await closeEditor(editor);
  await expect(page.getByRole('button', { name: 'Mark series completed' })).toBeVisible();
  expect(
    (await tracking(page, userId)).find(({ entry }) => entry.id === series.id)?.tracking.status
  ).not.toBe('completed');
  await page.getByRole('button', { name: 'Mark series completed' }).click();
  await expect
    .poll(
      async () =>
        (await tracking(page, userId)).find(({ entry }) => entry.id === series.id)?.tracking.status
    )
    .toBe('completed');
});

test('TV edits retry after a lost connection and preserve stale drafts across focus refresh', async ({
  page
}) => {
  await signUp(page, uniqueUser('tv-conflict'));
  const userId = (await getSessionUserId(page))!;
  const title = `Manual TV ${crypto.randomUUID()}`;
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const add = page.getByRole('dialog', { name: 'Add media' });
  await add.getByRole('button', { name: 'Add manually' }).click();
  await add.getByLabel('Format').selectOption('series');
  await add.getByLabel('Title').fill(title);
  await add.getByLabel('Airing status').selectOption('ongoing');
  const keys: string[] = [];
  await page.route('**/api/catalog', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    keys.push(route.request().headers()['idempotency-key']);
    if (keys.length === 1) return route.abort('failed');
    return route.continue();
  });
  await add.getByRole('button', { name: 'Add to library' }).click();
  await expect(add.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  expect((await catalog(page, userId)).some((entry) => entry.title === title)).toBe(false);
  expect((await tracking(page, userId)).some(({ entry }) => entry.title === title)).toBe(false);
  await add.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(add).toBeHidden();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);
  await page.unroute('**/api/catalog');
  expect((await catalog(page, userId)).filter((entry) => entry.title === title)).toHaveLength(1);
  expect((await tracking(page, userId)).filter(({ entry }) => entry.title === title)).toHaveLength(
    1
  );
  const editor = await openSeasons(page, title);
  await editor.getByLabel('Season title').fill('Manual season');
  await editor.getByRole('button', { name: 'Add season', exact: true }).click();
  await expect(editor.getByRole('button', { name: /^Manual season/ })).toBeVisible();
  const manualParts = editor.locator('details.manual-parts');
  if (!(await manualParts.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await manualParts.locator('summary').click();
  }
  await editor.getByLabel('Episode title').fill('Manual episode');
  await editor.getByRole('button', { name: 'Add episode', exact: true }).click();
  await expect(editor.getByLabel('Episode title')).toHaveValue('');
  await editor.getByRole('button', { name: /^Manual season/ }).click();
  await editor.getByRole('button', { name: /E1: Manual episode/ }).click();
  const episode = page.getByRole('dialog', { name: 'Edit episode' });
  await episode.getByRole('button', { name: 'Edit notes' }).click();
  await episode.getByLabel('Private notes').fill('Retry this episode edit');
  await episode.getByRole('button', { name: 'Save notes' }).click();
  await expect(episode.getByText('Notes saved')).toBeVisible();
  expect(
    (await tracking(page, userId)).find(({ entry }) => entry.title === 'Manual episode')
  ).toBeUndefined();
  await episode.getByRole('button', { name: 'Back', exact: true }).click();

  await page.route('**/api/tracking', async (route) => {
    if (route.request().method() === 'PUT') await route.abort('failed');
    else await route.continue();
  });
  await episode.getByLabel('Tags').fill('retry');
  await expect(episode.getByRole('button', { name: 'Retry save' })).toBeVisible();
  expect(
    (await tracking(page, userId)).find(({ entry }) => entry.title === 'Manual episode')
  ).toBeUndefined();
  await page.unroute('**/api/tracking');
  await episode.getByRole('button', { name: 'Retry save' }).click();
  await expect(episode.getByText('Changes saved')).toBeVisible();
  const saved = (await tracking(page, userId)).find(
    ({ entry }) => entry.title === 'Manual episode'
  )!;
  expect(saved.tracking.notes).toBe('Retry this episode edit');

  const saveHeld = Promise.withResolvers<void>();
  const savePending = Promise.withResolvers<void>();
  await page.route('**/api/tracking', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    savePending.resolve();
    await saveHeld.promise;
    await route.continue();
  });
  try {
    await episode.getByLabel('Private notes').fill('My stale draft');
    await savePending.promise;

    const response = await page.request.put('/api/tracking', {
      headers: { 'X-MML-User': userId, 'Idempotency-Key': crypto.randomUUID() },
      data: { ...saved.tracking, notes: 'Other device confirmed' }
    });
    expect(response.ok()).toBe(true);
    const refreshed = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/tracking') && response.request().method() === 'GET'
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const refreshResponse = await refreshed;
    expect(refreshResponse.ok()).toBe(true);
    const rows = (await refreshResponse.json()) as LibraryEntry[];
    expect(rows.find(({ entry }) => entry.id === saved.entry.id)?.tracking.notes).toBe(
      'Other device confirmed'
    );
    await expect(
      page.getByRole('button', { name: 'Refresh library', includeHidden: true })
    ).toHaveAttribute('aria-busy', 'false');
    await expect(episode.getByLabel('Private notes')).toHaveValue('My stale draft');
  } finally {
    saveHeld.resolve();
  }
  await expect(episode.getByLabel('Conflict draft')).toHaveValue(/My stale draft/);
  await page.unroute('**/api/tracking');
  expect(
    (await tracking(page, userId)).find(({ entry }) => entry.id === saved.entry.id)?.tracking.notes
  ).toBe('Other device confirmed');
  await episode.getByRole('button', { name: 'Start new edit' }).click();
  await expect(episode.getByLabel('Private notes')).toHaveValue('Other device confirmed');
});
