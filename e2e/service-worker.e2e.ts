import { expect, test, type Page } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import type { LibraryEntry } from '../src/lib/tracking';
import { addManualMovie, getSessionUserId, seedMovies, signUp, uniqueUser } from './helpers';

async function importedSeason(page: Page) {
  const headers = { 'X-MML-User': (await getSessionUserId(page))! };
  const externalId = crypto.randomUUID();

  async function add(
    format: CatalogEntry['format'],
    metadata: CatalogEntry['metadata'],
    mediaType: string,
    track = false
  ): Promise<CatalogEntry> {
    const id = crypto.randomUUID();
    const response = await page.request.post('/api/catalog', {
      headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id,
          format,
          title: `${format} ${id}`,
          year: null,
          poster: null,
          overview: '',
          classifications: [],
          references: [{ provider: 'tmdb', mediaType, externalId: `${externalId}-${id}` }],
          metadata
        },
        track
      }
    });
    await expect(response).toBeOK();
    return (await response.json()).entry;
  }

  const tmdbId = 1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 500_000_000);
  const seriesId = crypto.randomUUID();
  const response = await page.request.post('/api/catalog', {
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      entry: {
        id: seriesId,
        format: 'series',
        title: `series ${seriesId}`,
        year: null,
        poster: null,
        overview: '',
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'tv', externalId: String(tmdbId) }],
        metadata: {}
      },
      track: true
    }
  });
  await expect(response).toBeOK();
  const series: CatalogEntry = (await response.json()).entry;
  const season = await add(
    'season',
    { parentId: series.id, number: 1, episodeCount: 3 },
    'tv-season'
  );
  const episode = await add('episode', { parentId: season.id, number: 1 }, 'tv-episode');
  const anotherEpisode = await add('episode', { parentId: season.id, number: 2 }, 'tv-episode');

  await page.route(`**/api/catalog/tv/${series.id}/seasons/1`, (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"message":"TMDB unavailable"}'
    })
  );
  await page.reload();
  await page.getByRole('button', { name: new RegExp(series.title) }).click();
  const editor = page.getByRole('dialog', { name: 'Edit TV series' });
  await editor.getByRole('tab', { name: /^Seasons/ }).click();
  return { headers, series, season, episode, anotherEpisode, editor };
}

test('a fresh load cannot present cached library data when the instance is unreachable', async ({
  page,
  context
}) => {
  await signUp(page, uniqueUser('unreachable-instance'));
  const title = `Online only ${crypto.randomUUID()}`;
  await seedMovies(page, [{ title }]);
  await expect(page.locator('section.cards button.card', { hasText: title })).toBeVisible();

  // Firefox can still reach localhost while offline. Abort requests to the instance
  // so the navigation cannot succeed through the network in any browser.
  const url = page.url();
  const origin = new URL(url).origin;
  await context.route(
    (url) => url.origin === origin,
    (route) => route.abort('internetdisconnected')
  );
  await context.setOffline(true);
  const freshPage = await context.newPage();
  await page.close();
  await expect(freshPage.goto(url)).rejects.toThrow();
  await expect(freshPage.locator('section.cards button.card', { hasText: title })).toHaveCount(0);
});

test('an imported episode can be watched and confirmed during a TMDB outage', async ({ page }) => {
  await signUp(page, uniqueUser('outage-episode'));
  const { headers, series, season, episode, editor } = await importedSeason(page);
  await editor.getByRole('button', { name: new RegExp(`^${season.title}`) }).click();
  await expect(editor.getByText('TMDB unavailable')).toBeVisible();

  const watched = editor.getByRole('checkbox', { name: `Mark ${episode.title} watched` });
  await expect(watched).not.toBeChecked();
  await watched.click();
  await expect(watched).toBeChecked();

  const response = await page.request.get('/api/tracking', { headers });
  await expect(response).toBeOK();
  const items: LibraryEntry[] = await response.json();
  const tracking = items.find(({ entry }) => entry.id === episode.id)?.tracking;
  expect(tracking?.status).toBe('completed');
  expect(tracking?.history).toHaveLength(1);

  await page.reload();
  await page.locator('section.cards button.card', { hasText: series.title }).click();
  const reloaded = page.getByRole('dialog', { name: 'Edit TV series' });
  await reloaded.getByRole('tab', { name: /^Seasons/ }).click();
  await reloaded.getByRole('button', { name: new RegExp(`^${season.title}`) }).click();
  await expect(
    reloaded.getByRole('checkbox', { name: `Mark ${episode.title} watched` })
  ).toBeChecked();
});

test('an incomplete season rejects a watch during a TMDB outage without partial tracking', async ({
  page
}) => {
  await signUp(page, uniqueUser('outage-season'));
  const { headers, season, episode, anotherEpisode, editor } = await importedSeason(page);

  await editor.getByRole('button', { name: `Mark ${season.title} watched` }).click();
  await expect(
    editor.getByText(
      'Cannot mark this season watched: its episode list is incomplete and could not be loaded.'
    )
  ).toBeVisible();

  const response = await page.request.get('/api/tracking', { headers });
  await expect(response).toBeOK();
  const items: LibraryEntry[] = await response.json();
  expect(items.some(({ entry }) => [episode.id, anotherEpisode.id].includes(entry.id))).toBe(false);

  await page.reload();
  const afterReload = await page.request.get('/api/tracking', { headers });
  await expect(afterReload).toBeOK();
  const reloaded: LibraryEntry[] = await afterReload.json();
  expect(reloaded.some(({ entry }) => [episode.id, anotherEpisode.id].includes(entry.id))).toBe(
    false
  );
});

test('manual entries and existing catalog remain usable during a TMDB outage', async ({ page }) => {
  await signUp(page, uniqueUser('provider-outage'));
  const existing = `Existing ${crypto.randomUUID()}`;
  await seedMovies(page, [{ title: existing }]);
  await page.route('**/api/search**', (route) =>
    route.fulfill({ status: 503, body: 'Unavailable' })
  );
  await page.route('**/api/search/**', (route) =>
    route.fulfill({ status: 503, body: 'Unavailable' })
  );

  const manual = `Manual ${crypto.randomUUID()}`;
  await addManualMovie(page, { title: manual });
  await expect(page.locator('section.cards button.card', { hasText: existing })).toBeVisible();
  await expect(page.locator('section.cards button.card', { hasText: manual })).toBeVisible();
  await page.reload();
  await expect(page.locator('section.cards button.card', { hasText: existing })).toBeVisible();
  await expect(page.locator('section.cards button.card', { hasText: manual })).toBeVisible();
});
