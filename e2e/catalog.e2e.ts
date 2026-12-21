import { expect, test, type Page } from '@playwright/test';
import type { CatalogEntry } from '../src/lib/catalog';
import type { LibraryEntry } from '../src/lib/tracking';
import {
  addManualMovie,
  closeEditor,
  getSessionUserId,
  seedMovies,
  signIn,
  signUp,
  uniqueUser
} from './helpers';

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
  const aliceDialog = alice.getByRole('dialog', { name: 'Add media' });
  const search = aliceDialog.getByLabel('Search movies and TV');
  const searchProvider = async () => {
    await alice.getByRole('button', { name: 'Add', exact: true }).click();
    await search.fill(title);
    await aliceDialog
      .getByRole('button', { name: 'Show more — search TMDB beyond catalog', exact: true })
      .click();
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

  await searchProvider();
  await aliceDialog.getByRole('button', { name: /1984/ }).click();
  await expect(aliceDialog.getByText(original.overview)).toBeVisible();
  await aliceDialog.getByRole('button', { name: 'Add to catalog' }).click();
  await expect(aliceDialog).toBeHidden();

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

    await bob.getByRole('button', { name: 'Add', exact: true }).click();
    const bobDialog = bob.getByRole('dialog', { name: 'Add media' });
    await bobDialog.getByLabel('Search movies and TV').fill(title);
    await expect(bobDialog.getByRole('button', { name: /1984.*Add to library$/ })).toBeEnabled();
    const addRecent = bobDialog.getByRole('button', { name: /2021.*Add to library$/ });
    await expect(addRecent).toBeEnabled();

    await aliceNav.getByRole('button', { name: 'Library', exact: true }).click();
    await aliceCards.click();
    const aliceEdit = alice.getByRole('dialog', { name: 'Edit movie' });
    await aliceEdit.getByLabel('Status').selectOption('queued');
    await aliceEdit.getByLabel('Private notes').fill('Alice’s notes');
    await closeEditor(aliceEdit);
    const aliceTracking = await alice.request.get('/api/tracking', {
      headers: { 'X-MML-User': aliceId }
    });
    await expect(aliceTracking).toBeOK();
    expect(await aliceTracking.json()).toMatchObject([
      { entry: { title }, tracking: { status: 'queued', notes: 'Alice’s notes' } }
    ]);
    await aliceNav.getByRole('button', { name: 'Queue', exact: true }).click();
    await expect(alice.locator('main .row button > strong')).toHaveText([title]);

    await addRecent.click();
    await expect(bobDialog).toBeHidden();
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

test('keeps untracked catalog notes private through retry, tracking, and re-adding', async ({
  page: alice,
  browser
}) => {
  const user = uniqueUser('catalog-notes');
  const title = `Notes ${crypto.randomUUID()}`;
  const note = 'Private note saved before tracking';
  const editedNote = 'Private note edited while tracking';

  const search = async (page: Page) => {
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add media' });
    await dialog.getByLabel('Search movies and TV').fill(title);
    await expect(dialog.getByRole('button', { name: /In catalog · Add to library/ })).toBeVisible();
    return dialog;
  };

  await signUp(alice, user);
  await seedMovies(alice, [{ title, year: 2020, track: false }]);
  const headers = { 'X-MML-User': (await getSessionUserId(alice))! };
  const catalog = await alice.request.get('/api/catalog', { headers });
  await expect(catalog).toBeOK();
  const entry = ((await catalog.json()) as CatalogEntry[]).find((item) => item.title === title)!;
  expect(entry).toBeDefined();

  const dialog = await search(alice);
  await dialog.getByRole('button', { name: 'Edit notes' }).click();
  await expect(dialog.getByLabel('Private notes')).toHaveValue('');

  const keys: string[] = [];
  await alice.route('**/api/notes', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (keys.length === 1) {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      return route.abort('failed');
    }
    return route.continue();
  });
  await dialog.getByLabel('Private notes').fill(note);
  await dialog.getByRole('button', { name: 'Save notes' }).click();
  await expect(dialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Private notes')).toHaveValue(note);
  const retryResponse = alice.waitForResponse(
    (response) => response.url().endsWith('/api/notes') && response.request().method() === 'PUT'
  );
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  expect((await retryResponse).ok()).toBe(true);
  await expect(dialog.getByText('Notes saved')).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBeTruthy();
  expect(keys[1]).toBe(keys[0]);

  const notes = await alice.request.get(`/api/notes?entryId=${entry.id}`, { headers });
  await expect(notes).toBeOK();
  expect(await notes.json()).toEqual({ entryId: entry.id, notes: note, version: 1 });
  const tracking = await alice.request.get('/api/tracking', { headers });
  await expect(tracking).toBeOK();
  expect(await tracking.json()).toEqual([]);

  const freshContext = await browser.newContext();
  const bobContext = await browser.newContext();
  try {
    const fresh = await freshContext.newPage();
    const noteRequests: string[] = [];
    fresh.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/notes') noteRequests.push(request.url());
    });
    await signIn(fresh, user);
    expect(noteRequests).toEqual([]);
    await expect(fresh.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    const freshDialog = await search(fresh);
    await freshDialog.getByRole('button', { name: 'Edit notes' }).click();
    await expect(freshDialog.getByLabel('Private notes')).toHaveValue(note);
    await freshDialog.getByRole('button', { name: 'Back', exact: true }).click();

    const bob = await bobContext.newPage();
    await signUp(bob, uniqueUser('catalog-notes-bob'));
    const bobHeaders = { 'X-MML-User': (await getSessionUserId(bob))! };
    const bobDialog = await search(bob);
    await bobDialog.getByRole('button', { name: 'Edit notes' }).click();
    await expect(bobDialog.getByLabel('Private notes')).toHaveValue('');
    const bobNotes = await bob.request.get(`/api/notes?entryId=${entry.id}`, {
      headers: bobHeaders
    });
    await expect(bobNotes).toBeOK();
    expect(await bobNotes.json()).toEqual({ entryId: entry.id, notes: '', version: 0 });

    await freshDialog.getByRole('button', { name: /In catalog · Add to library/ }).click();
    await expect(freshDialog).toBeHidden();
    await fresh.locator('section.cards button.card', { hasText: title }).click();
    const editor = fresh.getByRole('dialog', { name: 'Edit movie' });
    await expect(editor.getByLabel('Private notes')).toHaveValue(note);
    await editor.getByLabel('Private notes').fill(editedNote);
    await closeEditor(editor);

    await fresh.locator('section.cards button.card', { hasText: title }).click();
    await expect(editor.getByLabel('Private notes')).toHaveValue(editedNote);
    await editor.getByRole('button', { name: 'Remove movie' }).click();
    await editor.getByRole('button', { name: 'Remove movie' }).click();
    await expect(editor).toBeHidden();
    await expect(fresh.getByRole('heading', { name: 'Start your library' })).toBeVisible();

    const reAddDialog = await search(fresh);
    await reAddDialog.getByRole('button', { name: 'Edit notes' }).click();
    await expect(reAddDialog.getByLabel('Private notes')).toHaveValue(editedNote);
    await reAddDialog.getByRole('button', { name: 'Back', exact: true }).click();
    await reAddDialog.getByRole('button', { name: /In catalog · Add to library/ }).click();
    await expect(reAddDialog).toBeHidden();
    await fresh.locator('section.cards button.card', { hasText: title }).click();
    await expect(editor.getByLabel('Private notes')).toHaveValue(editedNote);
    await expect(bobDialog.getByLabel('Private notes')).toHaveValue('');
    const bobAfterEdit = await bob.request.get(`/api/notes?entryId=${entry.id}`, {
      headers: bobHeaders
    });
    await expect(bobAfterEdit).toBeOK();
    expect(await bobAfterEdit.json()).toEqual({ entryId: entry.id, notes: '', version: 0 });
  } finally {
    await freshContext.close();
    await bobContext.close();
  }
});

test('groups tracked episodes and chapters without tracking parents through browsing', async ({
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
  const tv = page.getByRole('button', { name: new RegExp(television.title) });
  await expect(tv).toHaveCount(1);
  await tv.click();
  const editor = page.getByRole('dialog', { name: 'Edit TV series' });
  await editor.getByRole('tab', { name: /^Seasons/ }).click();
  await editor.getByRole('button', { name: new RegExp(`^${season.title}`) }).click();
  const watched = editor.getByRole('checkbox', { name: `Mark ${episode.title} watched` });
  await expect(watched).not.toBeChecked();
  const beforeWatch = await page.request.get('/api/tracking', { headers });
  await expect(beforeWatch).toBeOK();
  const beforeItems: LibraryEntry[] = await beforeWatch.json();
  expect(beforeItems.map(({ tracking }) => tracking.entryId).sort()).toEqual(
    [episode.id, chapter.id].sort()
  );
  await watched.click();
  await expect(watched).toBeChecked();
  await editor.getByRole('button', { name: `Watch ${episode.title} again` }).click();
  await expect(editor.getByText(/2x/)).toBeVisible();
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('main h3').filter({ hasText: episode.title })).toHaveCount(0);

  const summary = page.locator('main details > summary');
  await expect(summary).toHaveText(print.title);
  await summary.click();
  await expect(page.getByRole('heading', { name: chapter.title, exact: true })).toBeVisible();

  const response = await page.request.get('/api/tracking', { headers });
  await expect(response).toBeOK();
  const items: LibraryEntry[] = await response.json();
  const trackedIds = items.map(({ tracking }) => tracking.entryId).sort();
  expect(trackedIds).toEqual([television.id, episode.id, chapter.id].sort());
  expect(items.find(({ entry }) => entry.id === television.id)?.tracking.deleted).toBe(false);
  expect(items.some(({ entry }) => entry.id === season.id)).toBe(false);
  expect(items.find(({ entry }) => entry.id === episode.id)?.tracking.history).toHaveLength(2);
});

test('keeps multi-reference Anime movie unified, mixed-format Queue unified, and namespace/manual collisions distinct', async ({
  page: alice,
  browser
}) => {
  await signUp(alice, uniqueUser('identity-alice'));
  const aliceHeaders = { 'X-MML-User': (await getSessionUserId(alice))! };
  const sharedExternalId = String(
    1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 500_000_000)
  );
  const anilistExternalId = String(Number(sharedExternalId) + 1);
  const animeTitle = `Paprika ${crypto.randomUUID().slice(0, 8)}`;

  const animeProposal = {
    id: crypto.randomUUID(),
    format: 'movie' as const,
    title: animeTitle,
    year: 2006,
    poster: null,
    overview: 'A dream detective investigates a stolen device.',
    classifications: ['Anime'],
    references: [
      { provider: 'tmdb', mediaType: 'movie', externalId: sharedExternalId },
      { provider: 'anilist', mediaType: 'anime', externalId: anilistExternalId }
    ],
    metadata: { runtime: 90 }
  };

  const createdAnime = await alice.request.post('/api/catalog', {
    headers: { ...aliceHeaders, 'Idempotency-Key': crypto.randomUUID() },
    data: { entry: animeProposal, track: true }
  });
  await expect(createdAnime).toBeOK();
  const animeResult: { entry: CatalogEntry; library: LibraryEntry } = await createdAnime.json();
  expect(animeResult.entry.classifications).toEqual(['Anime']);
  expect(animeResult.entry.references).toHaveLength(2);

  // Equal externalId in a different namespace stays distinct.
  const differentNamespace = await alice.request.post('/api/catalog', {
    headers: { ...aliceHeaders, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      entry: {
        id: crypto.randomUUID(),
        format: 'series',
        title: `Series ${sharedExternalId}`,
        year: 2006,
        poster: null,
        overview: '',
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'series', externalId: sharedExternalId }],
        metadata: {}
      },
      track: true
    }
  });
  await expect(differentNamespace).toBeOK();
  const seriesResult: { entry: CatalogEntry; library: LibraryEntry } =
    await differentNamespace.json();
  expect(seriesResult.entry.id).not.toBe(animeResult.entry.id);

  // Add a volume so the Queue holds three distinct formats (movie, series, volume).
  const volumeRes = await alice.request.post('/api/catalog', {
    headers: { ...aliceHeaders, 'Idempotency-Key': crypto.randomUUID() },
    data: {
      entry: {
        id: crypto.randomUUID(),
        format: 'volume',
        title: `Volume ${sharedExternalId}`,
        year: 2007,
        poster: null,
        overview: '',
        classifications: [],
        references: [],
        metadata: { parentId: seriesResult.entry.id, number: 1, pages: 180 }
      },
      track: true
    }
  });
  await expect(volumeRes).toBeOK();
  const volumeResult: { entry: CatalogEntry; library: LibraryEntry } = await volumeRes.json();

  // Queue all three mixed-format entries with distinct queueOrder values.
  for (const [index, item] of [animeResult, seriesResult, volumeResult].entries()) {
    const queued = await alice.request.put('/api/tracking', {
      headers: { ...aliceHeaders, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        ...item.library.tracking,
        status: 'queued',
        queueOrder: (index + 1) * 1000
      }
    });
    await expect(queued).toBeOK();
  }

  // Manual title/year collisions stay distinct with separate UUIDs.
  const collisionTitle = `Collision ${crypto.randomUUID().slice(0, 8)}`;
  await addManualMovie(alice, { title: collisionTitle, year: 2020 });
  await addManualMovie(alice, { title: collisionTitle, year: 2020 });

  await alice.reload();
  await expect(alice.locator('section.cards button.card', { hasText: collisionTitle })).toHaveCount(
    2
  );
  await expect(alice.locator('section.cards button.card', { hasText: animeTitle })).toHaveCount(1);

  const trackingRes = await alice.request.get('/api/tracking', { headers: aliceHeaders });
  await expect(trackingRes).toBeOK();
  const aliceTracking: LibraryEntry[] = await trackingRes.json();
  const collisionIds = aliceTracking
    .filter(({ entry }) => entry.title === collisionTitle)
    .map(({ entry }) => entry.id);
  expect(new Set(collisionIds).size).toBe(2);
  expect(aliceTracking.filter(({ entry }) => entry.id === animeResult.entry.id)).toHaveLength(1);

  // Reorder mixed-format fixtures in one Queue without format-specific UI and verify persistence.
  const nav = alice.getByRole('navigation', { name: 'Library views' });
  await nav.getByRole('button', { name: 'Queue', exact: true }).click();
  const queueTitles = () =>
    alice.locator('main .row > :is(button, .line) > strong').allTextContents();
  await expect
    .poll(queueTitles)
    .toEqual([animeTitle, seriesResult.entry.title, volumeResult.entry.title]);

  await alice.getByRole('button', { name: `Move ${volumeResult.entry.title} up` }).click();
  await expect
    .poll(queueTitles)
    .toEqual([animeTitle, volumeResult.entry.title, seriesResult.entry.title]);
  await alice.getByRole('button', { name: `Move ${animeTitle} down` }).click();
  await expect
    .poll(queueTitles)
    .toEqual([volumeResult.entry.title, animeTitle, seriesResult.entry.title]);

  await alice.reload();
  await nav.getByRole('button', { name: 'Queue', exact: true }).click();
  await expect
    .poll(queueTitles)
    .toEqual([volumeResult.entry.title, animeTitle, seriesResult.entry.title]);

  // A second user matching one of the Anime movie's verified references gets the same Catalog UUID
  // with their own independent Tracking record.
  const bobContext = await browser.newContext();
  try {
    const bob = await bobContext.newPage();
    await signUp(bob, uniqueUser('identity-bob'));
    const bobHeaders = { 'X-MML-User': (await getSessionUserId(bob))! };
    const bobAdd = await bob.request.post('/api/catalog', {
      headers: { ...bobHeaders, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          ...animeProposal,
          id: crypto.randomUUID(),
          references: [{ provider: 'anilist', mediaType: 'anime', externalId: anilistExternalId }]
        },
        track: true
      }
    });
    await expect(bobAdd).toBeOK();
    const bobResult: { entry: CatalogEntry; library: LibraryEntry } = await bobAdd.json();
    expect(bobResult.entry.id).toBe(animeResult.entry.id);
    expect(bobResult.library.tracking.entryId).toBe(animeResult.entry.id);
    expect(bobResult.library.tracking.status).toBe('backlog');
  } finally {
    await bobContext.close();
  }
});

test('converges concurrent exact-reference adds after a lost response and signals merge conflicts without corrupting data', async ({
  page: alice,
  browser
}) => {
  const title = `Akira ${crypto.randomUUID().slice(0, 8)}`;
  const refAId = String(
    1_000_000_000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 500_000_000)
  );
  const refBId = String(Number(refAId) + 250_000_000);
  const candidate = {
    format: 'movie',
    title,
    year: 1988,
    poster: null,
    overview: 'Neo-Tokyo psychic thriller.',
    metadata: { runtime: 124 },
    classifications: ['Anime'],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: refAId }]
  };

  const mockSearch = async (page: typeof alice) => {
    await page.route(/\/api\/search(\/|\?|$)/, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/search') return route.fulfill({ json: [candidate] });
      if (path === `/api/search/${refAId}`) return route.fulfill({ json: candidate });
      return route.fulfill({ status: 404 });
    });
  };

  await mockSearch(alice);
  await signUp(alice, uniqueUser('race-alice'));
  const aliceId = (await getSessionUserId(alice))!;

  const bobContext = await browser.newContext();
  try {
    const bob = await bobContext.newPage();
    await mockSearch(bob);
    await signUp(bob, uniqueUser('race-bob'));
    const bobId = (await getSessionUserId(bob))!;

    // Both users open the same search candidate before either commits it to the catalog.
    for (const userPage of [alice, bob]) {
      await userPage.getByRole('button', { name: 'Add', exact: true }).click();
      const dialog = userPage.getByRole('dialog', { name: 'Add media' });
      await dialog.getByLabel('Search movies and TV').fill(title);
      await dialog
        .getByRole('button', { name: 'Show more — search TMDB beyond catalog', exact: true })
        .click();
      await dialog.getByRole('button', { name: /1988/ }).click();
    }

    // Lose Alice's first POST /api/catalog response after the server commits it.
    let lostAliceKey = '';
    await alice.route(
      '**/api/catalog',
      async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        lostAliceKey = route.request().headers()['idempotency-key'] ?? '';
        const res = await route.fetch();
        expect(res.status()).toBe(200);
        await route.abort('failed');
      },
      { times: 1 }
    );

    const aliceDialog = alice.getByRole('dialog', { name: 'Add media' });
    const bobDialog = bob.getByRole('dialog', { name: 'Add media' });

    // Concurrently: Alice chooses Add to library (lost response); Bob chooses Add to catalog.
    await Promise.all([
      aliceDialog.getByRole('button', { name: 'Add to library' }).click(),
      bobDialog.getByRole('button', { name: 'Add to catalog' }).click()
    ]);
    await expect(bobDialog).toBeHidden();
    await expect(aliceDialog.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await expect.poll(() => lostAliceKey).not.toBe('');

    // Alice retries her lost write using the same Idempotency-Key and converges cleanly.
    let replayedKey = '';
    alice.on('request', (req) => {
      if (req.url().endsWith('/api/catalog') && req.method() === 'POST') {
        replayedKey = req.headers()['idempotency-key'] ?? '';
      }
    });
    await aliceDialog.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(aliceDialog).toBeHidden();
    expect(replayedKey).toBe(lostAliceKey);

    // Only one Catalog UUID exists for refA; only Alice has a Library membership.
    const catalogRes = await bob.request.get('/api/catalog', { headers: { 'X-MML-User': bobId } });
    await expect(catalogRes).toBeOK();
    const entries: CatalogEntry[] = await catalogRes.json();
    const matched = entries.filter((entry) =>
      entry.references.some((ref) => ref.externalId === refAId)
    );
    expect(matched).toHaveLength(1);
    const canonicalId = matched[0]!.id;

    await expect(alice.locator('section.cards button.card', { hasText: title })).toHaveCount(1);
    await expect(bob.getByRole('heading', { name: 'Start your library' })).toBeVisible();
    const bobTrackingRes = await bob.request.get('/api/tracking', {
      headers: { 'X-MML-User': bobId }
    });
    expect(await bobTrackingRes.json()).toEqual([]);

    // Save private notes for Alice on entry A, and create a separate entry B for Bob with private notes.
    await alice.locator('section.cards button.card', { hasText: title }).click();
    const aliceEdit = alice.getByRole('dialog', { name: 'Edit movie' });
    await aliceEdit.getByLabel('Private notes').fill('Alice keeps this');
    await closeEditor(aliceEdit);

    const bobEntryRes = await bob.request.post('/api/catalog', {
      headers: { 'X-MML-User': bobId, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title: `Second ${title}`,
          year: 1995,
          poster: null,
          overview: '',
          classifications: [],
          references: [{ provider: 'tmdb', mediaType: 'movie', externalId: refBId }],
          metadata: { runtime: 100 }
        },
        track: true
      }
    });
    await expect(bobEntryRes).toBeOK();
    const bobEntry: { entry: CatalogEntry; library: LibraryEntry } = await bobEntryRes.json();
    const bobNoteRes = await bob.request.put('/api/tracking', {
      headers: { 'X-MML-User': bobId, 'Idempotency-Key': crypto.randomUUID() },
      data: { ...bobEntry.library.tracking, notes: 'Bob keeps this' }
    });
    await expect(bobNoteRes).toBeOK();

    // Attempting to link refA and refB (already attached to different UUIDs) signals a Merge conflict.
    const mergeConflict = await bob.request.post('/api/catalog', {
      headers: { 'X-MML-User': bobId, 'Idempotency-Key': crypto.randomUUID() },
      data: {
        entry: {
          id: crypto.randomUUID(),
          format: 'movie',
          title,
          year: 1988,
          poster: null,
          overview: '',
          classifications: [],
          references: [
            { provider: 'tmdb', mediaType: 'movie', externalId: refAId },
            { provider: 'tmdb', mediaType: 'movie', externalId: refBId }
          ],
          metadata: { runtime: 124 }
        },
        track: true
      }
    });
    expect(mergeConflict.status()).toBe(409);
    const conflictBody = (await mergeConflict.json()) as { message: string };
    expect(conflictBody.message).toContain('Merge conflict');

    // Both users' data and Catalog UUIDs remain completely intact after reload.
    await alice.reload();
    await alice.locator('section.cards button.card', { hasText: title }).click();
    await expect(aliceEdit.getByLabel('Private notes')).toHaveValue('Alice keeps this');
    await aliceEdit.getByRole('button', { name: 'Close' }).click();

    await bob.reload();
    await bob.locator('section.cards button.card', { hasText: `Second ${title}` }).click();
    const bobEdit = bob.getByRole('dialog', { name: 'Edit movie' });
    await expect(bobEdit.getByLabel('Private notes')).toHaveValue('Bob keeps this');
    await bobEdit.getByRole('button', { name: 'Close' }).click();

    const afterAliceTracking: LibraryEntry[] = await (
      await alice.request.get('/api/tracking', { headers: { 'X-MML-User': aliceId } })
    ).json();
    expect(afterAliceTracking).toMatchObject([
      { entry: { id: canonicalId }, tracking: { notes: 'Alice keeps this' } }
    ]);
    const afterBobTracking: LibraryEntry[] = await (
      await bob.request.get('/api/tracking', { headers: { 'X-MML-User': bobId } })
    ).json();
    expect(afterBobTracking.map((item) => item.entry.id)).toEqual([bobEntry.entry.id]);
  } finally {
    await bobContext.close();
  }
});
