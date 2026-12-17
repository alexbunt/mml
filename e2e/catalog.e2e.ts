import { expect, test } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import type { LibraryEntry } from '../src/lib/tracking';
import { getSessionUserId, signUp, uniqueUser, waitForSynced } from './helpers';

test('separates shared Dune catalog entries from private library and tracking', async ({
  page: alice,
  browser
}) => {
  const title = `Dune ${crypto.randomUUID()}`;
  const tmdbId = 1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 500_000_000);
  const recent = {
    format: 'movie',
    title,
    year: 2021,
    poster: null,
    overview: 'Paul Atreides travels to Arrakis.',
    metadata: { runtime: 155 },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId) }]
  };
  const original = {
    format: 'movie',
    title,
    year: 1984,
    poster: null,
    overview: 'A duke’s son leads the people of Arrakis.',
    metadata: { runtime: 137 },
    classifications: [],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(tmdbId + 500_000_000) }]
  };
  await alice.route(/\/api\/search(\/|\?|$)/, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/search') return route.fulfill({ json: [recent, original] });
    if (path === `/api/search/${tmdbId}`) return route.fulfill({ json: recent });
    if (path === `/api/search/${tmdbId + 500_000_000}`) return route.fulfill({ json: original });
    return route.fulfill({ status: 404 });
  });
  await signUp(alice, uniqueUser('catalog-alice'));
  const aliceId = (await getSessionUserId(alice))!;
  const aliceDialog = alice.getByRole('dialog', { name: 'Add movie' });
  const search = aliceDialog.getByLabel('Search movies');
  const searchProvider = async () => {
    await alice.getByRole('button', { name: 'Add movie', exact: true }).click();
    await search.fill(title);
    await aliceDialog.getByRole('button', { name: 'Search', exact: true }).click();
  };

  await searchProvider();
  await expect(aliceDialog.getByRole('button', { name: /1984/ })).toBeVisible();
  await aliceDialog.getByRole('button', { name: /2021/ }).click();
  await expect(aliceDialog.getByText(recent.overview)).toBeVisible();
  await expect(aliceDialog.getByLabel('Status', { exact: true })).toHaveCount(0);
  await expect(aliceDialog.getByLabel('Private notes')).toHaveCount(0);

  const unsaved = await alice.request.get('/api/catalog', { headers: { 'X-MML-User': aliceId } });
  expect(unsaved.ok()).toBe(true);
  const entries: CatalogEntry[] = await unsaved.json();
  expect(entries.filter((entry) => entry.title === title)).toEqual([]);
  await aliceDialog.getByRole('button', { name: 'Close' }).click();
  await expect(alice.getByRole('heading', { name: 'Start your library' })).toBeVisible();

  await searchProvider();
  await aliceDialog.getByRole('button', { name: /2021/ }).click();
  await aliceDialog.getByRole('button', { name: 'Add to library' }).click();
  await expect(aliceDialog).toBeHidden();
  await waitForSynced(alice);

  await searchProvider();
  await aliceDialog.getByRole('button', { name: /1984/ }).click();
  await expect(aliceDialog.getByText(original.overview)).toBeVisible();
  await aliceDialog.getByRole('button', { name: 'Add to catalog' }).click();
  await expect(aliceDialog).toBeHidden();
  await waitForSynced(alice);

  const aliceCards = alice.locator('section.cards button.card');
  await expect(aliceCards).toHaveCount(1);
  await expect(aliceCards).toContainText(title);
  await expect(aliceCards).toContainText('2021 · Backlog');
  const aliceNav = alice.getByRole('navigation', { name: 'Library views' });
  await aliceNav.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect(alice.locator('main .row')).toHaveCount(0);

  const bobContext = await browser.newContext();
  try {
    const bob = await bobContext.newPage();
    await signUp(bob, uniqueUser('catalog-bob'));
    await expect(bob.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    const bobNav = bob.getByRole('navigation', { name: 'Library views' });
    await bobNav.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect(bob.locator('main .row')).toHaveCount(0);
    await bobNav.getByRole('button', { name: 'Library', exact: true }).click();

    await bob.getByRole('button', { name: 'Add movie', exact: true }).click();
    const bobDialog = bob.getByRole('dialog', { name: 'Add movie' });
    await bobDialog.getByLabel('Search movies').fill(title);
    await expect(bobDialog.getByRole('button', { name: /1984.*Add to library$/ })).toBeEnabled();
    const addRecent = bobDialog.getByRole('button', { name: /2021.*Add to library$/ });
    await expect(addRecent).toBeEnabled();

    await aliceNav.getByRole('button', { name: 'Library', exact: true }).click();
    await aliceCards.click();
    const aliceEdit = alice.getByRole('dialog', { name: 'Edit movie' });
    await aliceEdit.getByLabel('Status').selectOption('queued');
    await aliceEdit.getByLabel('Private notes').fill('Alice’s notes');
    await aliceEdit.getByRole('button', { name: 'Save changes' }).click();
    await expect(aliceEdit).toBeHidden();
    await waitForSynced(alice);
    await aliceNav.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect(alice.locator('main .row button > strong')).toHaveText([title]);

    await addRecent.click();
    await expect(bobDialog).toBeHidden();
    await waitForSynced(bob);
    await bob.reload();
    const bobCard = bob.locator('section.cards button.card');
    await expect(bobCard).toHaveCount(1);
    await expect(bobCard).toContainText(title);
    await expect(bobCard).toContainText('2021 · Backlog');
    await bobCard.click();
    const bobEdit = bob.getByRole('dialog', { name: 'Edit movie' });
    await expect(bobEdit.getByLabel('Private notes')).toHaveValue('');
    await bobEdit.getByRole('button', { name: 'Close' }).click();
    await bobNav.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect(bob.locator('main .row')).toHaveCount(0);
  } finally {
    await bobContext.close();
  }
});

test('groups tracked episodes and chapters once without tracking their parents', async ({
  page
}) => {
  await signUp(page, uniqueUser('catalog-parts'));
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };

  async function add(
    format: CatalogEntry['format'],
    metadata: CatalogEntry['metadata'],
    track = false
  ): Promise<CatalogEntry> {
    const id = crypto.randomUUID();
    const entry = {
      id,
      format,
      title: `${format} ${id}`,
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata
    };
    const response = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: { entry, track }
    });
    await expect(response).toBeOK();
    return (await response.json()).entry;
  }

  const television = await add('series', {});
  const season = await add('season', { parentId: television.id, number: 1 });
  const episode = await add('episode', { parentId: season.id, number: 1 }, true);
  const print = await add('series', {});
  const volume = await add('volume', { parentId: print.id, number: 1 });
  const chapter = await add(
    'chapter',
    { parentId: print.id, volumeId: volume.id, number: 1 },
    true
  );

  await page.reload();
  const summaries = page.locator('main details > summary');
  await expect(summaries).toHaveCount(2);
  for (const [root, leaf] of [
    [television, episode],
    [print, chapter]
  ] as const) {
    const summary = summaries.filter({ hasText: root.title });
    await expect(summary).toHaveText(root.title);
    await summary.click();
    const group = page
      .locator('details')
      .filter({ has: page.getByText(root.title, { exact: true }) });
    await expect(
      group.getByRole('heading', { level: 3, name: leaf.title, exact: true })
    ).toBeVisible();
    await expect(page.locator('main h3').filter({ hasText: leaf.title })).toHaveCount(1);
  }

  const response = await page.request.get('/api/tracking', { headers });
  await expect(response).toBeOK();
  const items: LibraryEntry[] = await response.json();
  const trackedIds = items.map(({ tracking }) => tracking.entryId).sort();
  expect(trackedIds).toEqual([episode.id, chapter.id].sort());
});
