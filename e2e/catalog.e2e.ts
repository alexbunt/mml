import { expect, test } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import { getSessionUserId, signUp, uniqueUser, waitForSynced } from './helpers';

test('separates shared Dune catalog entries from private collection and tracking', async ({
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
  await aliceDialog.getByRole('button', { name: 'Add & collect' }).click();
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
    await expect(bobDialog.getByRole('button', { name: /1984.*\bCollect$/ })).toBeEnabled();
    const collectRecent = bobDialog.getByRole('button', { name: /2021.*\bCollect$/ });
    await expect(collectRecent).toBeEnabled();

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

    await collectRecent.click();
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
