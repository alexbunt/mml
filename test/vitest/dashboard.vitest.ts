import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/lib/auth-client';
import { partId, type CatalogEntry } from '../../src/lib/catalog';
import { trackEntry, type LibraryEntry, type Tracking } from '../../src/lib/tracking';

const signOutMock = vi.fn<() => Promise<{ error?: { message?: string } | null }>>();

vi.mock('../../src/lib/auth-client', () => ({
  authClient: {
    signOut: (...args: []) => signOutMock(...args),
    signIn: { email: vi.fn(), social: vi.fn() },
    signUp: { email: vi.fn() },
    linkSocial: vi.fn()
  },
  loginProvider: vi.fn()
}));

import Dashboard from '../../src/lib/Dashboard.svelte';
import Page from '../../src/routes/+page.svelte';

function makeLibraryEntry(
  entryOverrides: Partial<Extract<CatalogEntry, { format: 'movie' }>> = {},
  trackingOverrides: Partial<Tracking> = {}
): LibraryEntry {
  const entry: CatalogEntry = {
    id: crypto.randomUUID(),
    format: 'movie',
    title: 'Untitled',
    year: 2020,
    poster: null,
    overview: '',
    metadata: { runtime: 100 },
    classifications: [],
    references: [],
    ...entryOverrides
  };
  const base = trackEntry(entry, 1024);
  return {
    entry,
    tracking: { ...base.tracking, version: 1, ...trackingOverrides }
  };
}

function makeSession(userId: string, overrides: Partial<Session> = {}): Session {
  return {
    user: {
      id: userId,
      name: 'Alice',
      email: 'alice@example.test'
    } as NonNullable<Session['user']>,
    providers: [{ id: 'github', name: 'GitHub' }],
    password: true,
    registration: true,
    linked: [],
    ...overrides
  };
}

function getCardTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('main section h3')).map(
    (el) => el.textContent?.trim() ?? ''
  );
}

describe('Dashboard.svelte', () => {
  const dbNames: string[] = [];
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  function setOnline(online: boolean) {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: online });
  }

  beforeEach(() => {
    setOnline(true);
    localStorage.clear();
    signOutMock.mockReset().mockResolvedValue({ error: null });
    fetchSpy = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    cleanup();
    // Allow any pending microtasks from unmount/sync to settle before deleting IndexedDBs.
    await new Promise((r) => setTimeout(r, 20));
    while (dbNames.length) {
      await Dexie.delete(dbNames.pop()!).catch(() => undefined);
    }
    vi.unstubAllGlobals();
    setOnline(true);
    localStorage.clear();
  });

  function renderDashboard(
    items: LibraryEntry[],
    loadTracking: () => Response | Promise<Response> = () => Response.json(items),
    catalog: () => CatalogEntry[] = () => items.map((item) => item.entry),
    extra?: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined
  ) {
    const userId = `dash-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);
    const byId = new Map(items.map((item) => [item.entry.id, item]));
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      const custom = extra?.(path, init);
      if (custom) return custom;
      if (path === '/api/tracking' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Tracking;
        const entry = byId.get(body.entryId)!.entry;
        return Response.json({ entry, tracking: { ...body, version: body.version + 1 } });
      }
      if (path === '/api/tracking') return loadTracking();
      if (path === '/api/catalog') return Response.json(catalog());
      return Response.json([]);
    });
    const rendered = render(Dashboard, { session, user: session.user! });
    return { ...rendered, userId, session };
  }

  it.each(['populated', 'empty'])('shows loading before a %s library settles', async (result) => {
    const item = makeLibraryEntry({ title: 'Arrival' });
    const items = result === 'populated' ? [item] : [];
    let release: ((response: Response) => void) | undefined;
    const loadTracking = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
    const syncButton = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Sync library' });

    renderDashboard(items, loadTracking);
    try {
      await vi.waitFor(() => expect(loadTracking).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('status').textContent).toContain('Loading library…');
      expect(screen.queryByRole('heading', { name: 'Start your library' })).toBeNull();
      expect(syncButton().disabled).toBe(true);
      expect(syncButton().getAttribute('aria-busy')).toBe('true');

      release!(Response.json(items));
      await screen.findByRole('heading', {
        name: items.length ? item.entry.title : 'Start your library'
      });
      await vi.waitFor(() => expect(syncButton().disabled).toBe(false));
      expect(screen.queryByText('Loading library…')).toBeNull();
      if (!items.length) return;

      await fireEvent.click(syncButton());
      await vi.waitFor(() => expect(loadTracking).toHaveBeenCalledTimes(2));
      expect(screen.getByRole('heading', { name: item.entry.title })).toBeTruthy();
      expect(screen.queryByText('Loading library…')).toBeNull();
      expect(syncButton().disabled).toBe(true);
      expect(syncButton().getAttribute('aria-busy')).toBe('true');

      const updated: LibraryEntry = {
        entry: { ...item.entry, title: 'Arrival (updated)' },
        tracking: { ...item.tracking, version: item.tracking.version + 1 }
      };
      items[0] = updated;
      release!(Response.json([updated]));
      await screen.findByRole('heading', { name: 'Arrival (updated)' });
      await vi.waitFor(() => expect(syncButton().disabled).toBe(false));
    } finally {
      release?.(Response.json(items));
    }
  });

  it('supports search, status/priority/tag filters, reset, sorting, and grid/list toggle', async () => {
    const items = [
      makeLibraryEntry(
        { title: 'Zodiac', year: 2007 },
        {
          status: 'completed',
          priority: 'normal',
          rating: 9,
          tags: ['thriller', 'crime'],
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ),
      makeLibraryEntry(
        { title: 'Alien', year: 1979 },
        {
          status: 'queued',
          priority: 'urgent',
          rating: null,
          tags: ['sci-fi', 'horror'],
          updatedAt: '2026-03-01T00:00:00.000Z'
        }
      ),
      makeLibraryEntry(
        { title: 'Blade Runner', year: 1982 },
        {
          status: 'backlog',
          priority: 'high',
          rating: 9.5,
          tags: ['sci-fi', 'noir'],
          updatedAt: '2026-02-01T00:00:00.000Z'
        }
      )
    ];

    const { container } = renderDashboard(items);
    await vi.waitFor(() => expect(screen.getByText('3 movies')).toBeTruthy());

    // Default sort: Recent (updatedAt descending).
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);

    // Sort by Rating (highest first, unrated last).
    const sortSelect = screen.getByLabelText('Sort by') as HTMLSelectElement;
    await fireEvent.change(sortSelect, { target: { value: 'Rating' } });
    expect(getCardTitles(container)).toEqual(['Blade Runner', 'Zodiac', 'Alien']);

    // Sort by Priority (urgent -> high -> normal -> low).
    await fireEvent.change(sortSelect, { target: { value: 'Priority' } });
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);

    // Sort by Title (alphabetical).
    await fireEvent.change(sortSelect, { target: { value: 'Title' } });
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);

    // Search filter (case-insensitive, trimmed).
    const searchInput = screen.getByLabelText('Search library') as HTMLInputElement;
    await fireEvent.input(searchInput, { target: { value: '  blade  ' } });
    expect(screen.getByText('1 movie')).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Blade Runner']);

    await fireEvent.input(searchInput, { target: { value: '' } });
    expect(screen.getByText('3 movies')).toBeTruthy();

    // Open Filters toolbar and filter by status, priority, and tag.
    await fireEvent.click(screen.getByRole('button', { name: /Filters/i }));
    await fireEvent.change(screen.getByLabelText('Filter by tag'), { target: { value: 'sci-fi' } });
    expect(screen.getByText('2 movies')).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner']);

    await fireEvent.change(screen.getByLabelText('Filter by priority'), {
      target: { value: 'urgent' }
    });
    expect(screen.getByText('1 movie')).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Alien']);

    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'completed' }
    });
    expect(screen.getByText('0 movies')).toBeTruthy();
    expect(screen.getByText('No matching movies.')).toBeTruthy();

    // Reset clears all filters and closes filter panel.
    await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(screen.getByText('3 movies')).toBeTruthy();
    expect(screen.queryByLabelText('Filter by status')).toBeNull();

    // Grid / List toggle.
    const gridSection = container.querySelector('main section')!;
    expect(gridSection.classList.contains('cards')).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
    expect(gridSection.classList.contains('cards')).toBe(false);
    expect(gridSection.querySelector('button.row')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Show grid' }));
    expect(gridSection.classList.contains('cards')).toBe(true);
    expect(gridSection.querySelector('button.card')).toBeTruthy();
  });

  it.each([false, true])(
    'groups filtered chapters in both layouts (series tracked: %s)',
    async (tracked) => {
      const { entry: movie } = makeLibraryEntry();
      const series: CatalogEntry = {
        ...movie,
        format: 'series',
        title: 'Collected Stories',
        metadata: {}
      };
      const volume: CatalogEntry = {
        ...series,
        id: await partId(series.id, 'volume', 1),
        format: 'volume',
        title: 'First Collection',
        metadata: { parentId: series.id, number: 1 }
      };
      const first: CatalogEntry = {
        ...series,
        id: await partId(series.id, 'chapter', 1),
        format: 'chapter',
        title: 'The First Story',
        metadata: { parentId: series.id, number: 1, volumeId: volume.id }
      };
      const second: CatalogEntry = {
        ...first,
        id: await partId(series.id, 'chapter', 2),
        title: 'The Second Story',
        metadata: { parentId: series.id, number: 2 }
      };
      const items = [
        trackEntry(first, 1024),
        trackEntry(second, 2048),
        ...(tracked ? [trackEntry(series, 3072)] : [])
      ];
      items[0].tracking.status = 'queued';
      items[0].tracking.favourite = true;
      items[0].tracking.history = [{ started: '2026-04-01', finished: null }];
      renderDashboard(items, undefined, () => [series, volume, first, second]);

      const gridSummary = await screen.findByText(series.title);
      expect(gridSummary.tagName).toBe('SUMMARY');
      const gridGroup = gridSummary.closest('details')!;
      expect(gridGroup.open).toBe(false);
      await fireEvent.click(gridSummary);
      expect(gridGroup.open).toBe(true);
      expect(
        within(gridGroup)
          .getAllByRole('heading', { level: 3 })
          .map((heading) => heading.textContent)
      ).toEqual(expect.arrayContaining([first.title, second.title]));
      expect(within(gridGroup).getAllByRole('heading')).toHaveLength(tracked ? 3 : 2);
      expect(within(gridGroup).queryByRole('heading', { name: 'Series' }) !== null).toBe(tracked);
      expect(gridGroup.querySelector('progress')).toBeNull();
      expect(screen.getAllByText(first.title)).toHaveLength(1);
      expect(screen.queryByText(volume.title)).toBeNull();
      expect(within(gridGroup).queryByRole('button')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
      await fireEvent.input(screen.getByRole('searchbox', { name: 'Search library' }), {
        target: { value: first.title }
      });
      const listSummary = screen.getByText(series.title);
      const listGroup = listSummary.closest('details')!;
      if (!listGroup.open) await fireEvent.click(listSummary);
      expect(within(listGroup).getByRole('heading', { name: first.title })).toBeTruthy();
      expect(screen.queryByText(second.title)).toBeNull();
      expect(within(listGroup).queryByRole('heading', { name: 'Series' })).toBeNull();
      expect(screen.getByText('1 entry')).toBeTruthy();

      if (tracked) {
        await fireEvent.input(screen.getByRole('searchbox', { name: 'Search library' }), {
          target: { value: series.title }
        });
        expect(screen.getByText(series.title).tagName).toBe('SUMMARY');
        expect(screen.queryByText(first.title)).toBeNull();
      }

      for (const tab of ['Queue', 'History', 'Favourites']) {
        await fireEvent.click(screen.getByRole('button', { name: tab }));
        const title = screen.getByText(first.title);
        expect(title.closest('button')).toBeNull();
        await fireEvent.click(title);
        expect(screen.queryByRole('dialog', { name: 'Edit movie' })).toBeNull();
      }
    }
  );

  it('shows Favourites tab and orders History timeline chronologically', async () => {
    const items = [
      makeLibraryEntry(
        { title: 'Arrival' },
        {
          favourite: true,
          status: 'completed',
          history: [
            { started: '2025-12-01', finished: '2025-12-02' },
            { started: '2026-04-01', finished: null }
          ]
        }
      ),
      makeLibraryEntry(
        { title: 'Heat' },
        {
          favourite: false,
          status: 'completed',
          history: [
            { started: '2026-02-10', finished: '2026-02-11' },
            { started: null, finished: null }
          ]
        }
      )
    ];

    const { container } = renderDashboard(items);
    await vi.waitFor(() => expect(screen.getByText('2 movies')).toBeTruthy());

    // Favourites tab shows only favourite movies.
    await fireEvent.click(screen.getByRole('button', { name: 'Favourites' }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Favourites');
    expect(screen.getByText('1 movie')).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Arrival']);

    // History tab orders all viewing entries by finished || started descending, undated last.
    await fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const rows = Array.from(container.querySelectorAll('main button.row'));
    expect(rows).toHaveLength(4);
    expect(
      rows.map((r) => {
        const title = r.querySelector(':scope > strong')?.textContent?.trim();
        const spans = Array.from(r.querySelectorAll(':scope > span')).map((s) =>
          s.textContent?.trim()
        );
        return [title, ...spans];
      })
    ).toEqual([
      ['Arrival', 'Started', '2026-04-01'],
      ['Heat', 'Watched', '2026-02-11'],
      ['Arrival', 'Watched', '2025-12-02'],
      ['Heat', 'Started', 'Undated']
    ]);
  });

  it('reorders movies in Queue tab and persists updated queueOrder', async () => {
    const first = makeLibraryEntry(
      { title: 'Dune' },
      { status: 'queued', queueOrder: 1024, priority: 'high' }
    );
    const second = makeLibraryEntry(
      { title: 'Moon' },
      { status: 'queued', queueOrder: 2048, priority: 'normal' }
    );
    const third = makeLibraryEntry(
      { title: 'Solaris' },
      { status: 'queued', queueOrder: 3072, priority: 'low' }
    );

    const serverItems = new Map([first, second, third].map((item) => [item.entry.id, item]));
    const putBodies: Tracking[] = [];
    const userId = `queue-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);

    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/tracking' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Tracking;
        putBodies.push(body);
        const entry = serverItems.get(body.entryId)!.entry;
        const saved: LibraryEntry = { entry, tracking: { ...body, version: body.version + 1 } };
        serverItems.set(saved.entry.id, saved);
        return Response.json(saved);
      }
      if (String(input) === '/api/tracking') return Response.json([...serverItems.values()]);
      if (String(input) === '/api/catalog')
        return Response.json([...serverItems.values()].map((item) => item.entry));
      return Response.json([]);
    });

    const { container } = render(Dashboard, { session, user: session.user! });
    await vi.waitFor(() => expect(screen.getByText('3 movies')).toBeTruthy());

    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    const queueTitles = () =>
      Array.from(container.querySelectorAll('main .row button > strong')).map((el) =>
        el.textContent?.trim()
      );

    expect(queueTitles()).toEqual(['Dune', 'Moon', 'Solaris']);
    expect(
      (screen.getByRole('button', { name: 'Move Dune up' }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Move Solaris down' }) as HTMLButtonElement).disabled
    ).toBe(true);

    // Move Dune down -> should move between Moon (2048) and Solaris (3072) at queueOrder 2560.
    await fireEvent.click(screen.getByRole('button', { name: 'Move Dune down' }));
    await vi.waitFor(() => expect(queueTitles()).toEqual(['Moon', 'Dune', 'Solaris']));
    await vi.waitFor(() => expect(putBodies).toHaveLength(1));
    expect(putBodies[0].entryId).toBe(first.entry.id);
    expect(putBodies[0].queueOrder).toBe(2560);
  });

  it('warns before signing out when there are unsynced pending edits, and allows forcing sign-out', async () => {
    const first = makeLibraryEntry({ title: 'Dune' }, { status: 'queued', queueOrder: 1024 });
    const second = makeLibraryEntry({ title: 'Moon' }, { status: 'queued', queueOrder: 2048 });
    const userId = `signout-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);
    localStorage.setItem('mml-session', JSON.stringify(session));

    const replaceSpy = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace: replaceSpy });

    fetchSpy.mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return new Response('Offline', { status: 503 });
      if (String(input) === '/api/tracking') return Response.json([first, second]);
      if (String(input) === '/api/catalog') return Response.json([first.entry, second.entry]);
      return Response.json([]);
    });

    render(Dashboard, { session, user: session.user! });
    await vi.waitFor(() => expect(screen.getByText('2 movies')).toBeTruthy());

    // Trigger an unsynced local edit via Queue reorder while offline so pending.length === 1.
    setOnline(false);
    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Move Dune down' }));
    await vi.waitFor(() => expect(screen.getByText('1 pending')).toBeTruthy());

    // Open Account menu -> Account settings dialog and click Sign out -> should show confirmSignOut warning.
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Account settings' }));
    const dialog = screen.getByRole('dialog', { name: 'Account settings' });
    await fireEvent.click(within(dialog).getByRole('button', { name: /Sign out/i }));

    expect(
      within(dialog).getByText(
        /You have 1 unsynced local edit\. Signing out removes this device’s local copy\./i
      )
    ).toBeTruthy();
    expect(signOutMock).not.toHaveBeenCalled();

    // Cancel returns to standard account actions.
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(within(dialog).queryByText(/unsynced local edit/i)).toBeNull();

    // Confirm "Sign out anyway" executes signOut, clears cache, and navigates to '/'.
    await fireEvent.click(within(dialog).getByRole('button', { name: /Sign out/i }));
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Sign out anyway' }));

    await vi.waitFor(() => expect(signOutMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(replaceSpy).toHaveBeenCalledWith('/'));
    expect(localStorage.getItem('mml-session')).toBeNull();
  });

  it('counts an offline catalog-only add before sign-out and lets the user discard it if rejected', async () => {
    setOnline(false);
    const userId = `catalog-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);
    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/catalog' && init?.method === 'POST') {
        return Response.json({ message: 'Catalog entry rejected.' }, { status: 422 });
      }
      return Response.json([]);
    });

    render(Dashboard, { session, user: session.user! });
    await screen.findByRole('heading', { name: 'Start your library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
    await fireEvent.input(screen.getByRole('textbox', { name: 'Title' }), {
      target: { value: 'Uncollected movie' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Add to catalog' }));

    await screen.findByText('1 pending');
    expect(screen.getByRole('heading', { name: 'Start your library' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Account settings' }));
    const account = within(screen.getByRole('dialog', { name: 'Account settings' }));
    await fireEvent.click(account.getByRole('button', { name: 'Sign out' }));
    expect(account.getByText(/1 unsynced local edit/)).toBeTruthy();
    expect(signOutMock).not.toHaveBeenCalled();
    await fireEvent.click(account.getByRole('button', { name: 'Close' }));

    setOnline(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Sync library' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Uncollected movie · Catalog entry rejected.'
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Discard catalog change' }));
    await vi.waitFor(() => {
      expect(screen.queryByText('1 pending')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it.each([false, true])(
    'shows and edits matching TV parts in grid and list (series tracked: %s)',
    async (tracked) => {
      const { entry: movie } = makeLibraryEntry();
      const series: CatalogEntry = {
        ...movie,
        format: 'series',
        title: 'Severance',
        metadata: {}
      };
      const season: CatalogEntry = {
        ...series,
        id: await partId(series.id, 'season', 2),
        format: 'season',
        title: 'Season 2',
        year: null,
        metadata: { parentId: series.id, number: 2 }
      };
      const episode: CatalogEntry = {
        ...series,
        id: await partId(season.id, 'episode', 1),
        format: 'episode',
        title: 'Hello, Ms. Cobel',
        year: null,
        metadata: { parentId: season.id, number: 1 }
      };
      const sibling: CatalogEntry = {
        ...episode,
        id: await partId(season.id, 'episode', 2),
        title: 'Goodbye, Mrs. Selvig',
        metadata: { parentId: season.id, number: 2 }
      };
      const seasonItem = trackEntry(season, 1024);
      seasonItem.tracking.tags = ['rewatch'];
      renderDashboard(
        [
          seasonItem,
          trackEntry(episode, 2048),
          trackEntry(sibling, 3072),
          ...(tracked ? [trackEntry(series, 4096)] : [])
        ],
        undefined,
        () => [series, season, episode, sibling]
      );

      await screen.findByRole('button', { name: /Severance.*TV/ });
      expect(screen.queryByRole('button', { name: /Hello, Ms\. Cobel/ })).toBeNull();

      await fireEvent.input(screen.getByRole('searchbox', { name: 'Search library' }), {
        target: { value: '  cobel  ' }
      });
      expect(screen.getByRole('heading', { name: series.title })).toBeTruthy();
      expect(screen.getByText('1 entry')).toBeTruthy();
      const episodeMatch = screen.getByRole('button', { name: /Hello, Ms\. Cobel.*S2E1/ });
      expect(screen.queryByText(sibling.title)).toBeNull();
      await fireEvent.click(episodeMatch);
      const episodeEditor = within(screen.getByRole('dialog', { name: 'Edit episode' }));
      expect(episodeEditor.getByRole('heading', { name: episode.title })).toBeTruthy();
      await fireEvent.click(episodeEditor.getByRole('button', { name: 'Close' }));

      await fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
      await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
      await fireEvent.input(screen.getByRole('searchbox', { name: 'Search library' }), {
        target: { value: '' }
      });
      await fireEvent.change(screen.getByLabelText('Filter by tag'), {
        target: { value: 'rewatch' }
      });
      const seasonMatch = screen.getByRole('button', { name: /Season 2/ });
      expect(screen.getByText('1 entry')).toBeTruthy();
      expect(screen.queryByText(episode.title)).toBeNull();
      await fireEvent.click(seasonMatch);
      const seasonEditor = within(screen.getByRole('dialog', { name: 'Edit season' }));
      expect(seasonEditor.getByRole('heading', { name: season.title })).toBeTruthy();
      await fireEvent.click(seasonEditor.getByRole('button', { name: 'Close' }));

      await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
      expect(screen.queryByRole('button', { name: /Season 2/ })).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: /Severance.*TV/ }));
      expect(screen.getByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();
    }
  );

  it('displays TV series alongside movies in the Library and opens the TV series editor', async () => {
    const movie = makeLibraryEntry({ title: 'Dune', year: 2021 });
    const tvSeries: CatalogEntry = {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: 'Office mystery',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: await partId(tvSeries.id, 'season', 1),
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: { parentId: tvSeries.id, number: 1, airDate: '2022-02-18', episodeCount: 9 }
    };
    const tvItem = trackEntry(tvSeries, 2048);

    renderDashboard([movie, tvItem], undefined, () => [movie.entry, tvSeries, season1]);

    const duneCard = await screen.findByRole('button', { name: /Dune/ });
    const tvCard = screen.getByRole('button', { name: /Severance.*TV/ });
    expect(duneCard).toBeTruthy();
    expect(tvCard).toBeTruthy();

    await fireEvent.click(tvCard);
    expect(screen.getByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();
    expect(await screen.findByText('Seasons (1)')).toBeTruthy();
  });

  it('opens a TV series with tracked episodes, lazily loads TMDB season episodes, and opens queued episodes in the full editor', async () => {
    const tvSeries: CatalogEntry = {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: 'Office mystery',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: await partId(tvSeries.id, 'season', 1),
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: { parentId: tvSeries.id, number: 1, airDate: '2022-02-18', episodeCount: 2 }
    };
    const season2: CatalogEntry = {
      id: await partId(tvSeries.id, 'season', 2),
      format: 'season',
      title: 'Season 2',
      year: 2025,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2002' }],
      metadata: { parentId: tvSeries.id, number: 2, airDate: '2025-01-17', episodeCount: 1 }
    };
    const ep1: CatalogEntry = {
      id: await partId(season1.id, 'episode', 1),
      format: 'episode',
      title: 'Good News About Hell',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3001' }],
      metadata: { parentId: season1.id, number: 1, runtime: 57, airDate: '2022-02-18' }
    };
    const s2ep1: CatalogEntry = {
      id: await partId(season2.id, 'episode', 1),
      format: 'episode',
      title: 'Hello, Ms. Cobel',
      year: 2025,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3101' }],
      metadata: { parentId: season2.id, number: 1, runtime: 52, airDate: '2025-01-17' }
    };

    const ep1Tracked = trackEntry(ep1, 1024);
    ep1Tracked.tracking.status = 'queued';
    const tvItem = trackEntry(tvSeries, 2048);

    const serverCatalog = [tvSeries, season1, season2, ep1];
    renderDashboard(
      [tvItem, ep1Tracked],
      undefined,
      () => serverCatalog,
      (path, init) => {
        if (path === `/api/catalog/tv/${tvSeries.id}/seasons/2` && init?.method === 'POST') {
          return Response.json({ season: season2, episodes: [s2ep1] });
        }
        return undefined;
      }
    );

    // Even with a tracked episode, Severance renders as a clickable TV series card.
    const tvCard = await screen.findByRole('button', { name: /Severance.*TV/ });
    await fireEvent.click(tvCard);
    expect(screen.getByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();

    // Expanding unloaded Season 2 lazily fetches and renders S2E1.
    await fireEvent.click(await screen.findByRole('tab', { name: 'Seasons (2)' }));
    await fireEvent.click(await screen.findByRole('button', { name: /^Season 2/ }));
    expect(await screen.findByText(/Hello, Ms\. Cobel/)).toBeTruthy();

    // Close dialog, switch to Queue tab, and click queued Episode 1 to open full episode editor.
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Good News About Hell' }));
    expect(screen.getByRole('dialog', { name: 'Edit episode' })).toBeTruthy();
  });

  it('hides account data when administrator requests return invalid data or reject access', async () => {
    const userId = `roles-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);
    const admin = { ...session.user!, admin: true };
    const accountRow = { id: admin.id, name: admin.name, email: admin.email, admin: true };
    const list = vi
      .fn()
      .mockImplementationOnce(() => Response.json([{ ...accountRow, admin: 'true' }]))
      .mockImplementation(() => Response.json([accountRow]));
    const change = vi
      .fn()
      .mockImplementationOnce(() => Response.json({}, { status: 409 }))
      .mockImplementation(() => Response.json({}, { status: 403 }));
    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/admin/users') return init?.method === 'PUT' ? change() : list();
      return Response.json([]);
    });

    const { rerender } = render(Dashboard, { session, user: session.user! });
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Admin panel' })).toBeNull();
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Account settings' }));
    const account = within(screen.getByRole('dialog', { name: 'Account settings' }));
    expect(account.queryByRole('button', { name: 'Manage administrators' })).toBeNull();

    await rerender({ session: { ...session, user: admin }, user: admin });
    await fireEvent.click(account.getByRole('button', { name: 'Manage administrators' }));
    const administrators = within(screen.getByRole('dialog', { name: 'Manage administrators' }));
    expect((await administrators.findByRole('alert')).textContent).toBe('Could not load accounts.');
    expect(administrators.queryByText(admin.email)).toBeNull();

    await fireEvent.click(administrators.getByRole('button', { name: 'Reload accounts' }));
    await fireEvent.click(await administrators.findByRole('button', { name: 'Demote' }));
    expect((await administrators.findByRole('alert')).textContent).toBe(
      'The last administrator cannot be demoted.'
    );
    expect(administrators.queryByText(admin.email)).toBeNull();

    await fireEvent.click(administrators.getByRole('button', { name: 'Reload accounts' }));
    await fireEvent.click(await administrators.findByRole('button', { name: 'Demote' }));
    expect((await administrators.findByRole('alert')).textContent).toBe(
      'You no longer have administrator access.'
    );
    expect(administrators.queryByText(admin.email)).toBeNull();
    await fireEvent.click(administrators.getByRole('button', { name: 'Close' }));
    expect(account.queryByRole('button', { name: 'Manage administrators' })).toBeNull();
  });

  it('opens Admin panel from the user dropdown with Queue controls and Manage users sub-page', async () => {
    const userId = `admin-queue-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const session = makeSession(userId);
    const admin = { ...session.user!, admin: true };
    const jobId = crypto.randomUUID();
    const failedJobId = crypto.randomUUID();
    let paused = false;
    let jobs = [
      {
        id: jobId,
        dedupeKey: `tmdb:tv-season:${crypto.randomUUID()}`,
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        label: 'Severance · Season 1',
        priority: 50,
        status: 'queued' as const,
        attempts: 0,
        maxAttempts: 5,
        nextAttemptAt: '2026-12-18T13:00:00.000Z',
        leasedUntil: null,
        lastError: null,
        createdAt: '2026-12-18T12:59:00.000Z',
        updatedAt: '2026-12-18T12:59:00.000Z'
      },
      {
        id: failedJobId,
        dedupeKey: `tmdb:tv-season:${crypto.randomUUID()}`,
        provider: 'tmdb',
        endpoint: 'tv-season',
        kind: 'tmdb.tv_season',
        label: 'Severance · Season 2',
        priority: 50,
        status: 'failed' as const,
        attempts: 5,
        maxAttempts: 5,
        nextAttemptAt: '2026-12-18T13:00:00.000Z',
        leasedUntil: null,
        lastError: 'TMDB unavailable',
        createdAt: '2026-12-18T12:58:00.000Z',
        updatedAt: '2026-12-18T12:59:00.000Z'
      }
    ];
    const snapshotResponse = () => {
      const counts = {
        queued: jobs.filter((j) => j.status === 'queued').length,
        running: 0,
        failed: jobs.filter((j) => j.status === 'failed').length
      };
      return Response.json({
        counts,
        providers: [
          {
            provider: 'tmdb',
            paused,
            cooldownUntil: null,
            lastError: null,
            counts,
            limiter: {
              provider: 'tmdb',
              activeInteractive: 0,
              activeBackground: 0,
              waitingInteractive: 0,
              waitingBackground: 0,
              cooldownUntil: null,
              policy: {
                maxConcurrent: 16,
                backgroundConcurrent: 8,
                requestsPerSecond: 40,
                burst: 40,
                interactiveReserveTokens: 10,
                minBackgroundIntervalMs: 0
              }
            }
          }
        ],
        jobs
      });
    };

    const posted: Array<Record<string, unknown>> = [];
    fetchSpy.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.startsWith('/api/admin/queue')) {
        if (init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as Record<string, unknown>;
          posted.push(body);
          if (body.action === 'pause_provider') paused = true;
          if (body.action === 'resume_provider') paused = false;
          if (body.action === 'retry_job') {
            jobs = jobs.map((j) =>
              j.id === body.id
                ? { ...j, status: 'queued' as const, attempts: 0, lastError: null }
                : j
            );
          }
          if (body.action === 'cancel_job') {
            jobs = jobs.filter((j) => j.id !== body.id);
          }
        }
        return snapshotResponse();
      }
      return Response.json([]);
    });

    render(Dashboard, { session: { ...session, user: admin }, user: admin });
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Admin panel' }));

    expect(screen.getByRole('heading', { name: 'Admin panel' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Queue', selected: true })).toBeTruthy();
    expect(await screen.findByText('Severance · Season 1')).toBeTruthy();
    expect(screen.getByText('TMDB unavailable')).toBeTruthy();

    // Pause TMDB provider.
    await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(await screen.findByText('Paused')).toBeTruthy();
    expect(posted[0]).toEqual({ action: 'pause_provider', provider: 'tmdb' });

    // Retry failed job.
    await fireEvent.click(screen.getByRole('button', { name: 'Retry Severance · Season 2' }));
    await vi.waitFor(() => expect(screen.queryByText('TMDB unavailable')).toBeNull());
    expect(posted[1]).toEqual({ action: 'retry_job', id: failedJobId });

    // Switch to Manage users sub-page.
    await fireEvent.click(screen.getByRole('tab', { name: 'Manage users' }));
    expect(screen.getByRole('heading', { name: 'Manage users' })).toBeTruthy();
  });
});

describe('+page.svelte offline session cache & recovery', () => {
  const dbNames: string[] = [];
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    localStorage.clear();
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(async () => {
    cleanup();
    await new Promise((r) => setTimeout(r, 20));
    while (dbNames.length) {
      await Dexie.delete(dbNames.pop()!).catch(() => undefined);
    }
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('falls back to a valid cached session in localStorage when /api/session is unreachable', async () => {
    const userId = `offline-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const cached = makeSession(userId);
    localStorage.setItem('mml-session', JSON.stringify(cached));

    fetchSpy.mockImplementation(async (input) => {
      if (String(input) === '/api/session') throw new TypeError('Network unreachable');
      return Response.json([]);
    });

    render(Page);

    expect(await screen.findByRole('heading', { name: 'My library' })).toBeTruthy();
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith('/api/tracking', expect.anything())
    );
    expect(localStorage.getItem('mml-session')).toBe(JSON.stringify(cached));
  });

  it('clears corrupt JSON in localStorage mml-session and recovers on Retry', async () => {
    localStorage.setItem('mml-session', '{corrupt-json');
    fetchSpy.mockRejectedValueOnce(new TypeError('Offline'));

    render(Page);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Connect to the server to sign in.');
    expect(localStorage.getItem('mml-session')).toBeNull();

    // Server becomes reachable -> Retry fetches fresh session and mounts Dashboard.
    const userId = `recovered-${crypto.randomUUID()}`;
    dbNames.push('mml-' + userId);
    const freshSession = makeSession(userId);

    fetchSpy.mockImplementation(async (input) => {
      if (String(input) === '/api/session') return Response.json(freshSession);
      return Response.json([]);
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'My library' })).toBeTruthy();
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith('/api/tracking', expect.anything())
    );
    expect(localStorage.getItem('mml-session')).toBe(JSON.stringify(freshSession));
  });

  it.each([
    ['missing user.id', JSON.stringify({ user: { name: 'Alice' }, providers: [], linked: [] })],
    [
      'non-array providers',
      JSON.stringify({ user: { id: 'u1', name: 'Alice' }, providers: 'github', linked: [] })
    ],
    [
      'non-array linked',
      JSON.stringify({ user: { id: 'u1', name: 'Alice' }, providers: [], linked: null })
    ],
    ['primitive JSON', JSON.stringify('hello')]
  ])(
    'clears invalid cached session shape (%s) and shows offline sign-in message',
    async (_label, raw) => {
      localStorage.setItem('mml-session', raw);
      fetchSpy.mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }));

      render(Page);

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toBe('Connect to the server to sign in.');
      expect(localStorage.getItem('mml-session')).toBeNull();
    }
  );
});
