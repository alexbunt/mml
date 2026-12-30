import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../src/lib/auth-client';
import { partId, type CatalogEntry } from '../../src/lib/catalog';
import { trackEntry, type LibraryEntry, type Tracking } from '../../src/lib/tracking';
import { makeLibraryEntry } from './fixtures';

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
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  type ExplorerInstance
} from '../../src/lib/explorer';
import { playTableColumnTransition, snapshotTableColumns } from '../../src/lib/motion';
import Page from '../../src/routes/+page.svelte';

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

async function setLayout(layout: 'Cards' | 'Table') {
  const display = screen.getByRole('button', { name: 'Display' });
  if (display.getAttribute('aria-expanded') !== 'true') await fireEvent.click(display);
  const group = within(screen.getByRole('group', { name: 'Layout' }));
  await fireEvent.click(group.getByRole('button', { name: layout }));
}

async function openFields() {
  await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
  await fireEvent.click(screen.getByRole('menuitem', { name: 'Explorer fields' }));
  return within(await screen.findByRole('dialog', { name: 'Explorer fields' }));
}

describe('Dashboard.svelte', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    localStorage.clear();
    signOutMock.mockReset().mockResolvedValue({ error: null });
    fetchSpy = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function renderDashboard(
    items: LibraryEntry[],
    loadTracking: () => Response | Promise<Response> = () => Response.json(items),
    catalog: () => CatalogEntry[] = () => items.map((item) => item.entry),
    extra?: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined
  ) {
    const userId = `dash-${crypto.randomUUID()}`;
    const session = makeSession(userId);
    const byId = new Map(items.map((item) => [item.entry.id, item]));
    const filterPresetId = crypto.randomUUID();
    const displayPresetId = crypto.randomUUID();
    const tablePresetId = crypto.randomUUID();
    let explorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Library',
      position: 1024,
      working: {
        ...defaultExplorerConfig(),
        appliedPresetId: filterPresetId,
        appliedDisplayPresetId: displayPresetId
      },
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };
    fetchSpy.mockImplementation(async (input, init) => {
      const path = String(input);
      const custom = extra?.(path, init);
      if (custom) return custom;
      if (path === '/api/explorers/presets?kind=filter')
        return Response.json({
          kind: 'filter',
          revision: 1,
          defaultId: filterPresetId,
          presets: [{ id: filterPresetId, title: 'Tracked', config: defaultExplorerQueryConfig() }]
        });
      if (path === '/api/explorers/presets?kind=display')
        return Response.json({
          kind: 'display',
          revision: 1,
          defaultId: displayPresetId,
          presets: [
            { id: displayPresetId, title: 'Cards', config: defaultExplorerDisplayConfig('cards') },
            { id: tablePresetId, title: 'Table', config: defaultExplorerDisplayConfig('table') }
          ]
        });
      if (path === '/api/explorers/layout')
        return Response.json({ revision: 1, explorers: [explorer] });
      if (path === '/api/explorers' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        explorer = {
          ...explorer,
          working: body.working,
          version: explorer.version + 1
        };
        return Response.json(explorer);
      }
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

  it('reports manual refresh failure and recovery', async () => {
    const item = makeLibraryEntry({ title: 'Arrival' });
    let failed = false;
    renderDashboard([item], () =>
      failed ? new Response(null, { status: 503 }) : Response.json([item])
    );
    await screen.findAllByText('Arrival');
    const refresh = screen.getByRole('button', { name: 'Refresh library' });
    failed = true;
    await fireEvent.click(refresh);
    await screen.findByText('Library refresh failed');
    failed = false;
    await fireEvent.click(refresh);
    await screen.findByText('Library refreshed');
  });

  it('hides and unhides a tracked row, and excludes it after refresh', async () => {
    const item = makeLibraryEntry({ title: 'Arrival' });
    let tracking = structuredClone(item.tracking);
    renderDashboard(
      [item],
      () => Response.json([{ entry: item.entry, tracking }]),
      undefined,
      (path, init) => {
        if (path === '/api/tracking' && init?.method === 'PUT') {
          const next = JSON.parse(String(init.body)) as Tracking;
          tracking = { ...next, version: next.version + 1 };
          return Response.json({ entry: item.entry, tracking });
        }
      }
    );
    await screen.findAllByText('Arrival');
    await setLayout('Table');
    await fireEvent.click(screen.getByRole('button', { name: 'Hide Arrival' }));
    const unhide = await screen.findByRole<HTMLButtonElement>('button', { name: 'Unhide Arrival' });
    expect(unhide.closest('tr')?.classList.contains('hidden-row')).toBe(true);
    await vi.waitFor(() => expect(unhide.disabled).toBe(false));
    await fireEvent.click(unhide);
    const hide = await screen.findByRole<HTMLButtonElement>('button', { name: 'Hide Arrival' });
    await vi.waitFor(() => expect(hide.disabled).toBe(false));
    await fireEvent.click(hide);
    const unhideAgain = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Unhide Arrival'
    });
    await vi.waitFor(() => expect(unhideAgain.disabled).toBe(false));
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh library' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Unhide Arrival' })).toBeNull()
    );
    expect(tracking.deleted).toBe(false);
    expect(tracking.hidden).toBe(true);
  });

  it('hides an untracked catalog entry without adding it to the library', async () => {
    const tracked = makeLibraryEntry({ title: 'Tracked Film' });
    const untracked = makeLibraryEntry({ title: 'Catalog Film' });
    let saved: Tracking | undefined;
    renderDashboard(
      [tracked],
      undefined,
      () => [tracked.entry, untracked.entry],
      (path, init) => {
        if (path === '/api/tracking' && init?.method === 'PUT') {
          const next = JSON.parse(String(init.body)) as Tracking;
          saved = { ...next, version: next.version + 1 };
          return Response.json({ entry: untracked.entry, tracking: saved });
        }
      }
    );
    await screen.findAllByText('Tracked Film');
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by tracked'), { target: { value: '' } });
    await setLayout('Table');
    expect(screen.queryByRole('button', { name: 'Edit Catalog Film' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit Tracked Film' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Hide Catalog Film' }));
    const unhide = await screen.findByRole('button', { name: 'Unhide Catalog Film' });
    expect(unhide.closest('tr')?.classList.contains('hidden-row')).toBe(true);
    expect(saved?.hidden).toBe(true);
    expect(saved?.deleted).toBe(true);
    expect(screen.getByRole('button', { name: 'Add Catalog Film to library' })).toBeTruthy();
  });

  it('pins actions and removes an entry from the library', async () => {
    const item = makeLibraryEntry({ title: 'Arrival' });
    renderDashboard([item]);
    await screen.findAllByText('Arrival');
    await setLayout('Table');
    const table = screen.getByRole('table');
    const pin = within(table).getByRole('button', { name: 'Pin actions column' });
    await fireEvent.click(pin);
    expect(
      within(table)
        .getByRole('button', { name: 'Unpin actions column' })
        .getAttribute('aria-pressed')
    ).toBe('true');
    await fireEvent.click(
      within(table).getByRole('button', { name: 'Remove Arrival from library' })
    );
    await screen.findByText('Start your library');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('hides catalog and candidate administration from ordinary users', async () => {
    renderDashboard([]);
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Manage Catalog' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Admin panel' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Block$/ })).toBeNull();
  });

  it.each(['populated', 'empty'])('shows loading before a %s library settles', async (result) => {
    const item = makeLibraryEntry({ title: 'Arrival' });
    const items = result === 'populated' ? [item] : [];
    let release: ((response: Response) => void) | undefined;
    const loadTracking = vi.fn(() => new Promise<Response>((resolve) => (release = resolve)));
    const syncButton = () =>
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh library' });

    renderDashboard(items, loadTracking);
    try {
      await vi.waitFor(() => expect(loadTracking).toHaveBeenCalledTimes(1));
      expect(screen.getByText('Loading library…').closest('[role="status"]')).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Start your library' })).toBeNull();
      expect(syncButton().disabled).toBe(true);
      expect(syncButton().getAttribute('aria-busy')).toBe('true');

      release!(Response.json(items));
      await screen.findByRole('heading', {
        name: items.length ? item.entry.title : 'Start your library'
      });
      await vi.waitFor(() => expect(syncButton().disabled).toBe(false));
      expect(screen.queryByText('Loading library…')).toBeNull();
      if (!items.length) {
        expect(screen.getByRole('button', { name: 'Add your first entry' })).toBeTruthy();
        expect(screen.queryByRole('combobox', { name: 'Search library' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Add Explorer' })).toBeNull();
        return;
      }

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

  it('supports search, status/priority/tag filters, reset, sorting, and cards/table display', async () => {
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
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const sortSelect = screen.getByLabelText('Sort field');
    await fireEvent.change(sortSelect, { target: { value: 'rating' } });
    expect(getCardTitles(container)).toEqual(['Blade Runner', 'Zodiac', 'Alien']);

    // Sort by Priority (urgent -> high -> normal -> low).
    await fireEvent.change(sortSelect, { target: { value: 'priority' } });
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);

    // Sort by Title (alphabetical).
    await fireEvent.change(sortSelect, { target: { value: 'title' } });
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);

    // Search filter (case-insensitive, trimmed).
    const searchInput = screen.getByLabelText('Search library') as HTMLInputElement;
    await fireEvent.input(searchInput, { target: { value: '  blade  ' } });
    expect(screen.getByText('1 movie')).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Blade Runner']);

    await fireEvent.input(searchInput, { target: { value: '' } });
    expect(screen.getByText('3 movies')).toBeTruthy();

    // Filter by status, priority, and tag.
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'sci-fi' }
    });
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

    // Reset restores the applied preset, including its sort order.
    await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await screen.findByText('3 movies');
    expect(screen.queryByLabelText('Filter by status')).toBeNull();

    // Display layout switch preserves results and ordering.
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);
    await setLayout('Table');
    const table = screen.getByRole('table');
    expect(
      within(table)
        .getAllByRole('button', { name: /^Open / })
        .map((button) => button.getAttribute('aria-label'))
    ).toEqual(['Open Alien', 'Open Blade Runner', 'Open Zodiac']);

    await setLayout('Cards');
    expect(screen.queryByRole('table')).toBeNull();
    expect(getCardTitles(container)).toEqual(['Alien', 'Blade Runner', 'Zodiac']);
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

      await setLayout('Table');
      await fireEvent.input(screen.getByRole('combobox', { name: 'Search library' }), {
        target: { value: first.title }
      });
      const tableSummary = screen.getByText(series.title);
      const tableGroup = tableSummary.closest('details')!;
      if (!tableGroup.open) await fireEvent.click(tableSummary);
      expect(within(tableGroup).getByRole('heading', { name: first.title })).toBeTruthy();
      expect(screen.queryByText(second.title)).toBeNull();
      expect(within(tableGroup).queryByRole('heading', { name: 'Series' })).toBeNull();
      expect(screen.getByText('1 entry')).toBeTruthy();

      if (tracked) {
        await fireEvent.input(screen.getByRole('combobox', { name: 'Search library' }), {
          target: { value: series.title }
        });
        expect(screen.getByText(series.title).closest('summary')).toBeTruthy();
        expect(screen.queryByText(first.title)).toBeNull();
      }

      for (const tab of ['Queue', 'History']) {
        await fireEvent.click(screen.getByRole('button', { name: tab }));
        const title = screen.getByText(first.title);
        expect(title.closest('button')).toBeNull();
        await fireEvent.click(title);
        expect(screen.queryByRole('dialog', { name: 'Edit movie' })).toBeNull();
      }
    }
  );

  async function tvFixture() {
    const { entry: movie } = makeLibraryEntry();
    const series: Extract<CatalogEntry, { format: 'series' }> = {
      ...movie,
      format: 'series',
      title: 'Example Show',
      metadata: { seriesStatus: 'ongoing' }
    };
    const season: Extract<CatalogEntry, { format: 'season' }> = {
      ...series,
      id: await partId(series.id, 'season', 1),
      format: 'season',
      title: 'First season',
      metadata: { parentId: series.id, number: 1, episodeCount: 2 }
    };
    const first: Extract<CatalogEntry, { format: 'episode' }> = {
      ...series,
      id: await partId(season.id, 'episode', 1),
      format: 'episode',
      title: 'Pilot',
      metadata: { parentId: season.id, number: 1, airDate: '2020-01-01' }
    };
    const second: Extract<CatalogEntry, { format: 'episode' }> = {
      ...first,
      id: await partId(season.id, 'episode', 2),
      title: 'Next episode',
      metadata: { parentId: season.id, number: 2, airDate: '2020-01-08' }
    };
    return { series, season, first, second };
  }

  it('opens catalog-only TV seasons from search without creating library membership', async () => {
    const { series, season, first, second } = await tvFixture();
    renderDashboard([], undefined, () => [series, season, first, second]);
    await screen.findByRole('heading', { name: 'Start your library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await fireEvent.input(await screen.findByLabelText('Search movies and TV'), {
      target: { value: series.title }
    });
    await fireEvent.click(
      screen.getByRole('button', { name: `Browse seasons for ${series.title}` })
    );
    await fireEvent.click(await screen.findByRole('button', { name: /^First season/ }));
    expect(await screen.findByText('E1: Pilot')).toBeTruthy();
    expect(screen.getByText('E2: Next episode')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('heading', { name: 'Start your library' })).toBeTruthy();
    expect(
      fetchSpy.mock.calls.some(([, init]) => init?.method === 'PUT' || init?.method === 'POST')
    ).toBe(false);
  });

  it('composes format with status, priority, tags, search and sorting without tracking a root', async () => {
    const { series, season, first, second } = await tvFixture();
    const firstItem = trackEntry(first, 1024);
    firstItem.tracking.priority = 'high';
    firstItem.tracking.tags = ['drama'];
    const secondItem = trackEntry(second, 2048);
    secondItem.tracking.priority = 'high';
    secondItem.tracking.tags = ['drama'];
    const movie = makeLibraryEntry({ title: 'Pilot movie' }, { priority: 'high', tags: ['drama'] });
    const { container } = renderDashboard([firstItem, secondItem, movie], undefined, () => [
      movie.entry,
      series,
      season,
      first,
      second
    ]);
    await screen.findByRole('heading', { name: series.title });
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by format'), { target: { value: 'tv' } });
    expect(screen.queryByRole('heading', { name: movie.entry.title })).toBeNull();
    expect(screen.getAllByRole('heading', { name: series.title })).toHaveLength(1);
    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'backlog' }
    });
    await fireEvent.change(screen.getByLabelText('Filter by priority'), {
      target: { value: 'high' }
    });
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: 'drama' } });
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'title' } });
    expect(getCardTitles(container)).toEqual(['Next episode', 'Pilot']);
    await fireEvent.input(screen.getByLabelText('Search library'), { target: { value: 'pilot' } });
    expect(getCardTitles(container)).toEqual(['Pilot']);
    await fireEvent.change(screen.getByLabelText('Filter by format'), {
      target: { value: 'movie' }
    });
    expect(getCardTitles(container)).toEqual(['Pilot movie']);
    expect(
      fetchSpy.mock.calls.some(
        ([path, init]) => path !== '/api/explorers' && init?.method === 'PUT'
      )
    ).toBe(false);
  });

  it('keeps hidden filter and sort rules effective and editable without offering them to new rules', async () => {
    const items = [
      makeLibraryEntry({ title: 'Alpha' }, { tags: ['selected'], priority: 'high' }),
      makeLibraryEntry({ title: 'Beta' }, { tags: ['selected'], priority: 'urgent' }),
      makeLibraryEntry({ title: 'Gamma' }, { tags: ['other'], priority: 'normal' })
    ];
    renderDashboard(items);
    await screen.findByText('3 movies');
    await setLayout('Table');
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'selected' }
    });
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'priority' } });

    const table = screen.getByRole('table');
    const titles = () =>
      within(table)
        .getAllByRole('button', { name: /^Open / })
        .map((button) => button.getAttribute('aria-label'));
    expect(titles()).toEqual(['Open Beta', 'Open Alpha']);
    expect(within(table).getByRole('columnheader', { name: 'Tags' })).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'Priority' })).toBeTruthy();

    const fieldsDialog = await openFields();
    await fireEvent.click(fieldsDialog.getByRole('checkbox', { name: 'Tags' }));
    await fireEvent.click(fieldsDialog.getByRole('checkbox', { name: 'Priority' }));
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));
    expect(within(table).queryByRole('columnheader', { name: 'Tags' })).toBeNull();
    expect(within(table).queryByRole('columnheader', { name: 'Priority' })).toBeNull();
    expect(screen.queryByLabelText('Filter by tags')).toBeNull();
    expect(screen.queryByLabelText('Filter by priority')).toBeNull();
    expect(titles()).toEqual(['Open Beta', 'Open Alpha']);

    const tagField = screen
      .getAllByLabelText('Field')
      .find((element) => (element as HTMLSelectElement).value === 'tag')!;
    expect(within(tagField).getByRole('option', { name: 'Tags (hidden)' })).toBeTruthy();
    const prioritySort = screen.getByLabelText('Sort field');
    expect(within(prioritySort).getByRole('option', { name: 'Priority (hidden)' })).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
    const newField = screen.getAllByLabelText('Field').at(-1)!;
    expect(within(newField).queryByRole('option', { name: /^Tags/ })).toBeNull();
    expect(within(newField).queryByRole('option', { name: /^Priority/ })).toBeNull();
    await fireEvent.click(screen.getAllByRole('button', { name: 'Remove rule' }).at(-1)!);
    await fireEvent.click(screen.getByRole('button', { name: 'Add sort' }));
    const newSort = screen.getAllByLabelText('Sort field').at(-1)!;
    expect(within(newSort).queryByRole('option', { name: /^Tags/ })).toBeNull();
    expect(within(newSort).queryByRole('option', { name: /^Priority/ })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Remove sort 2' }));

    await fireEvent.change(screen.getByLabelText('Direction'), { target: { value: 'desc' } });
    expect(titles()).toEqual(['Open Alpha', 'Open Beta']);
    const tagRule = tagField.parentElement!;
    await fireEvent.input(within(tagRule).getByLabelText('Value'), { target: { value: 'other' } });
    expect(titles()).toEqual(['Open Gamma']);
    await fireEvent.click(within(tagRule).getByRole('button', { name: 'Remove rule' }));
    expect(titles()).toHaveLength(3);
    await fireEvent.click(screen.getByRole('button', { name: 'Remove sort 1' }));
    expect(screen.queryByText('Priority (hidden)')).toBeNull();
  });

  it('shows filtered TV parts as independent table rows with their own tracking and actions', async () => {
    const { series, season, first, second } = await tvFixture();
    const firstItem = trackEntry(first, 1024);
    const secondItem = trackEntry(second, 2048);
    firstItem.tracking.status = 'in-progress';
    firstItem.tracking.progress = { format: 'episode', minutes: 12 };
    firstItem.tracking.rating = 7;
    firstItem.tracking.tags = ['selected'];
    secondItem.tracking.status = 'completed';
    secondItem.tracking.progress = { format: 'episode', minutes: 42 };
    secondItem.tracking.rating = 9;
    secondItem.tracking.tags = ['selected'];
    renderDashboard([firstItem, secondItem], undefined, () => [series, season, first, second]);

    const results = await screen.findByRole('region', { name: 'Results' });
    await within(results).findByRole('heading', { name: series.title });
    await setLayout('Table');
    const fieldsDialog = await openFields();
    await fireEvent.click(fieldsDialog.getByRole('checkbox', { name: 'Progress (min)' }));
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'selected' }
    });

    const table = screen.getByRole('table');
    const firstRow = within(table).getByText(first.title).closest('tr')!;
    const secondRow = within(table).getByText(second.title).closest('tr')!;
    expect(firstRow).not.toBe(secondRow);
    expect(table.getAttribute('aria-rowcount')).toBe('3');
    expect(
      within(table)
        .getByRole('columnheader', { name: 'Title' })
        .closest('tr')
        ?.getAttribute('aria-rowindex')
    ).toBe('1');
    expect(
      [firstRow.getAttribute('aria-rowindex'), secondRow.getAttribute('aria-rowindex')].sort()
    ).toEqual(['2', '3']);
    expect(within(firstRow).getByRole('cell', { name: 'In progress' })).toBeTruthy();
    expect(within(firstRow).getByRole('cell', { name: '12 min' })).toBeTruthy();
    expect(within(firstRow).getByRole('radio', { name: '3.5 stars', checked: true })).toBeTruthy();
    expect(within(secondRow).getByRole('cell', { name: 'Completed' })).toBeTruthy();
    expect(within(secondRow).getByRole('cell', { name: '42 min' })).toBeTruthy();
    expect(within(secondRow).getByRole('radio', { name: '4.5 stars', checked: true })).toBeTruthy();

    for (const [row, title, position] of [
      [firstRow, first.title, 'S1E1'],
      [secondRow, second.title, 'S1E2']
    ] as const) {
      await fireEvent.click(
        within(row).getByRole('button', { name: `Open ${title} · ${series.title} · ${position}` })
      );
      const editor = within(await screen.findByRole('dialog', { name: 'Edit episode' }));
      expect(editor.getByRole('heading', { name: (name) => name.startsWith(title) })).toBeTruthy();
      await fireEvent.click(editor.getByRole('button', { name: 'Close' }));
    }
    await fireEvent.input(screen.getByLabelText('Search library'), {
      target: { value: first.title }
    });
    expect(table.getAttribute('aria-rowcount')).toBe('2');
    expect(within(table).getByText(first.title).closest('tr')?.getAttribute('aria-rowindex')).toBe(
      '2'
    );
    expect(
      fetchSpy.mock.calls.some(
        ([path, init]) =>
          path !== '/api/explorers' &&
          path !== '/api/explorers/fields' &&
          (init?.method === 'PUT' || init?.method === 'POST')
      )
    ).toBe(false);
  });

  it('composes caught-up with tracked child priority and tags without creating a parent', async () => {
    const { series, season, first, second } = await tvFixture();
    const watchedFirst = trackEntry(first, 1024);
    watchedFirst.tracking.status = 'completed';
    watchedFirst.tracking.priority = 'high';
    watchedFirst.tracking.tags = ['drama'];
    const watchedSecond = trackEntry(second, 2048);
    watchedSecond.tracking.status = 'completed';
    const { container } = renderDashboard([watchedFirst, watchedSecond], undefined, () => [
      series,
      season,
      first,
      second
    ]);
    await screen.findByRole('button', { name: /Example Show.*Caught up/ });
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'caught-up' }
    });
    expect(screen.getByRole('button', { name: /Example Show.*Caught up/ })).toBeTruthy();
    await fireEvent.change(screen.getByLabelText('Filter by priority'), {
      target: { value: 'high' }
    });
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: 'drama' } });
    expect(getCardTitles(container)).toEqual(['Pilot']);
    await fireEvent.change(screen.getByLabelText('Filter by priority'), {
      target: { value: 'low' }
    });
    expect(screen.getByText('No matching entries.')).toBeTruthy();
    expect(
      fetchSpy.mock.calls.some(
        ([path, init]) => path !== '/api/explorers' && init?.method === 'PUT'
      )
    ).toBe(false);
  });

  it('counts grouped titles in Library and expanded items when parts are shown', async () => {
    const { series, season, first, second } = await tvFixture();
    const movie = makeLibraryEntry({ title: 'Solo movie' });
    const seasonItem = trackEntry(season, 1024);
    seasonItem.tracking.status = 'completed';
    seasonItem.tracking.favourite = true;
    const firstItem = trackEntry(first, 2048);
    firstItem.tracking.status = 'completed';
    firstItem.tracking.favourite = true;
    firstItem.tracking.tags = ['finale-week'];
    const secondItem = trackEntry(second, 3072);
    secondItem.tracking.status = 'completed';
    secondItem.tracking.tags = ['finale-week'];

    renderDashboard([movie, seasonItem, firstItem, secondItem], undefined, () => [
      movie.entry,
      series,
      season,
      first,
      second
    ]);

    // 4 tracked rows (movie + season + 2 episodes), displayed as 2 cards (movie + series).
    await screen.findByRole('button', { name: /Example Show.*Caught up/ });
    expect(screen.getByText('2 entries')).toBeTruthy();

    // Format and caught-up filters still render grouped series cards.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by format'), { target: { value: 'tv' } });
    expect(screen.getByText('1 entry')).toBeTruthy();
    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'caught-up' }
    });
    expect(screen.getByText('1 entry')).toBeTruthy();

    // Tag filter expands matching episodes individually.
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'finale-week' }
    });
    expect(screen.getByText('2 entries')).toBeTruthy();

    // Favourite filter expands matching favourite parts individually.
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: '' } });
    await fireEvent.change(screen.getByLabelText('Filter by favourite'), {
      target: { value: 'true' }
    });
    expect(screen.getByText('2 entries')).toBeTruthy();
  });

  it('preserves an explicit parent status when filtering caught-up children', async () => {
    const { series, season, first, second } = await tvFixture();
    const parent = trackEntry(series, 1024);
    parent.tracking.status = 'on-hold';
    const watchedFirst = trackEntry(first, 2048);
    const watchedSecond = trackEntry(second, 3072);
    watchedFirst.tracking.status = watchedSecond.tracking.status = 'completed';
    renderDashboard([parent, watchedFirst, watchedSecond], undefined, () => [
      series,
      season,
      first,
      second
    ]);
    await screen.findByRole('button', { name: /Example Show.*On hold/ });
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'caught-up' }
    });
    expect(screen.getByText('No matching entries.')).toBeTruthy();
    await fireEvent.change(screen.getByLabelText('Filter by status'), {
      target: { value: 'on-hold' }
    });
    expect(screen.getByRole('button', { name: /Example Show.*On hold/ })).toBeTruthy();
  });

  it('includes a tracked series with non-TV parts in the TV format filter', async () => {
    const { series } = await tvFixture();
    const chapter: CatalogEntry = {
      ...series,
      id: await partId(series.id, 'chapter', 1),
      format: 'chapter',
      title: 'Chapter one',
      metadata: { parentId: series.id, number: 1 }
    };
    renderDashboard([trackEntry(series, 1024), trackEntry(chapter, 2048)], undefined, () => [
      series,
      chapter
    ]);
    await screen.findByText(series.title);
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by format'), { target: { value: 'tv' } });
    expect(screen.getByText('1 entry')).toBeTruthy();
    const summary = screen.getByText(series.title);
    expect(summary.tagName).toBe('SUMMARY');
    await fireEvent.click(summary);
    expect(screen.getByRole('heading', { name: 'Series' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: chapter.title })).toBeNull();
  });

  it('confirms the next episode, auto-tracks the series, and retries a failed write without creating season tracking', async () => {
    const { series, season, first, second } = await tvFixture();
    const watched = trackEntry(first, 1024);
    watched.tracking.status = 'completed';
    const saved: {
      kind: string;
      seasonId: string;
      episodeId: string;
      items: Tracking[];
      seriesTracking?: Tracking;
    }[] = [];
    const keys: string[] = [];
    let attempts = 0;
    let confirmed: LibraryEntry[] = [];
    renderDashboard(
      [watched],
      () => Response.json([watched, ...confirmed]),
      () => [series, season, first, second],
      (path, init) => {
        if (path === '/api/tracking' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as (typeof saved)[number];
          saved.push(body);
          keys.push(new Headers(init.headers).get('Idempotency-Key')!);
          if (++attempts === 1) return Response.json({ error: 'Unavailable' }, { status: 503 });
          const entries = [second, series];
          const written = [...body.items, ...(body.seriesTracking ? [body.seriesTracking] : [])];
          confirmed = written.map((tracking) => ({
            entry: entries.find((entry) => entry.id === tracking.entryId)!,
            tracking: { ...tracking, version: tracking.version + 1 }
          }));
          return Response.json(confirmed);
        }
      }
    );
    await screen.findAllByText('Next: S1E2 · Next episode');
    await fireEvent.click(screen.getByRole('button', { name: 'Mark watched' }));
    await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('button', { name: 'Mark watched' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull()
    );
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual(saved[1]);
    expect(saved[0]).toMatchObject({
      kind: 'season',
      seasonId: season.id,
      episodeId: second.id,
      items: [{ entryId: second.id, status: 'completed', deleted: true }],
      seriesTracking: { entryId: series.id, deleted: false }
    });
    expect(saved[0]).not.toHaveProperty('seasonTracking');
    expect(saved[0].items).toHaveLength(1);
    expect(keys[0]).toBeTruthy();
    expect(keys[0]).toBe(keys[1]);
    expect(confirmed.map(({ entry }) => entry.id)).toEqual([second.id, series.id]);
    expect(confirmed.some(({ entry }) => entry.id === season.id)).toBe(false);
    expect(
      (await screen.findAllByRole('button', { name: /Example Show.*Caught up/ })).length
    ).toBeGreaterThan(0);
    expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
  });

  it('keeps Explorer All and Untracked at top-level works and preserves History after untracking', async () => {
    const { series, season, first, second } = await tvFixture();
    const otherSeries: Extract<CatalogEntry, { format: 'series' }> = {
      ...series,
      id: crypto.randomUUID(),
      title: 'Untracked Show'
    };
    const otherSeason: Extract<CatalogEntry, { format: 'season' }> = {
      ...season,
      id: await partId(otherSeries.id, 'season', 1),
      metadata: { parentId: otherSeries.id, number: 1, episodeCount: 1 }
    };
    const otherEpisode: Extract<CatalogEntry, { format: 'episode' }> = {
      ...first,
      id: await partId(otherSeason.id, 'episode', 1),
      title: 'Hidden Episode',
      metadata: { parentId: otherSeason.id, number: 1, airDate: '2020-01-01' }
    };
    const trackedSeries = trackEntry(series, 1024);
    const watchedEp = trackEntry(first, 2048);
    watchedEp.tracking.status = 'completed';
    watchedEp.tracking.deleted = true;
    watchedEp.tracking.history = [{ started: null, finished: '2026-05-01' }];
    const untrackedMovie = makeLibraryEntry({ title: 'Untracked Film' });
    untrackedMovie.tracking.deleted = true;
    untrackedMovie.tracking.history = [{ started: null, finished: '2026-04-15' }];

    const { container } = renderDashboard(
      [trackedSeries, watchedEp, untrackedMovie],
      undefined,
      () => [
        series,
        season,
        first,
        second,
        otherSeries,
        otherSeason,
        otherEpisode,
        untrackedMovie.entry
      ]
    );

    await screen.findByRole('button', { name: /Example Show.*In progress/ });
    expect(getCardTitles(container)).toEqual(['Example Show']);

    // Switching to All shows top-level works only — no seasons or episodes.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const trackingSelect = screen.getByLabelText('Filter by tracked');
    await fireEvent.change(trackingSelect, { target: { value: '' } });
    expect(getCardTitles(container).sort()).toEqual([
      'Example Show',
      'Untracked Film',
      'Untracked Show'
    ]);
    expect(screen.queryByText(first.title)).toBeNull();
    expect(screen.queryByText(second.title)).toBeNull();
    expect(screen.queryByText(otherEpisode.title)).toBeNull();

    // Switching to Untracked shows only untracked top-level works (zero overlap with tracked series).
    await fireEvent.change(trackingSelect, { target: { value: 'false' } });
    expect(getCardTitles(container).sort()).toEqual(['Untracked Film', 'Untracked Show']);
    expect(
      within(screen.getByRole('region', { name: 'Library' })).queryByText(series.title)
    ).toBeNull();

    // Table view also displays Untracked status cleanly instead of a dash.
    await setLayout('Table');
    const table = screen.getByRole('table');
    expect(within(table).getAllByText('Untracked')).toHaveLength(2);

    // History retains consumption dates for both untracked movies and consumption-only episodes.
    await fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(
      screen.getByRole('button', { name: new RegExp(`${first.title}.*2026-05-01`) })
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: /Untracked Film.*2026-04-15/ })).toBeTruthy();
  });

  it('omits caught-up series with only unreleased episodes from Watching', async () => {
    const { series, season, first, second } = await tvFixture();
    const watched = trackEntry(first, 1024);
    watched.tracking.status = 'completed';
    second.metadata.airDate = '9999-01-01';
    renderDashboard([watched], undefined, () => [series, season, first, second]);
    await screen.findByRole('button', { name: /Example Show.*TV/ });
    expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
  });

  it('offers an identifiable next episode despite a later same-season metadata gap', async () => {
    const { series, season, first, second } = await tvFixture();
    const watched = trackEntry(first, 1024);
    watched.tracking.status = 'completed';
    season.metadata.episodeCount = 3;
    renderDashboard([watched], undefined, () => [series, season, first, second]);
    await screen.findByRole('button', { name: /Example Show.*TV/ });
    expect(screen.getByRole('button', { name: 'Mark watched' })).toBeTruthy();
    expect(screen.getAllByText('Next: S1E2 · Next episode')).toHaveLength(2);
  });

  it.each(['earlier', 'later'] as const)(
    'only offers a known next episode when an incomplete season is %s',
    async (position) => {
      const { series, season, first, second } = await tvFixture();
      const laterSeason: Extract<CatalogEntry, { format: 'season' }> = {
        ...season,
        id: await partId(series.id, 'season', 2),
        title: 'Second season',
        metadata: { parentId: series.id, number: 2, episodeCount: position === 'later' ? 2 : 1 }
      };
      const laterEpisode: Extract<CatalogEntry, { format: 'episode' }> = {
        ...first,
        id: await partId(laterSeason.id, 'episode', 1),
        title: 'Later episode',
        metadata: { parentId: laterSeason.id, number: 1, airDate: '2020-01-01' }
      };
      const watched = trackEntry(first, 1024);
      watched.tracking.status = 'completed';
      const items = [watched];
      if (position === 'earlier') {
        season.metadata.episodeCount = 3;
        const watchedSecond = trackEntry(second, 2048);
        watchedSecond.tracking.status = 'completed';
        items.push(watchedSecond);
      }
      renderDashboard(items, undefined, () => [
        series,
        season,
        first,
        second,
        laterSeason,
        laterEpisode
      ]);
      await screen.findByRole('button', { name: /Example Show.*TV/ });
      if (position === 'later') {
        expect(screen.getByRole('button', { name: 'Mark watched' })).toBeTruthy();
        expect(screen.getAllByText('Next: S1E2 · Next episode').length).toBeGreaterThan(0);
      } else {
        expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
        expect(screen.queryByText('Next: S2E1 · Later episode')).toBeNull();
      }
    }
  );

  it.each([true, false])(
    'only offers a noncontiguous next episode when its season is complete: %s',
    async (complete) => {
      const { series, season, first, second } = await tvFixture();
      season.metadata.episodeCount = complete ? 2 : 3;
      second.id = await partId(season.id, 'episode', 3);
      second.metadata.number = 3;
      const watched = trackEntry(first, 1024);
      watched.tracking.status = 'completed';
      renderDashboard([watched], undefined, () => [series, season, first, second]);
      await screen.findByRole('button', { name: /Example Show.*TV/ });
      if (complete) {
        expect(screen.getByRole('button', { name: 'Mark watched' })).toBeTruthy();
        expect(screen.getAllByText('Next: S1E3 · Next episode').length).toBeGreaterThan(0);
      } else {
        expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
      }
    }
  );

  it.each([true, false])(
    'only advances past a noncontiguous earlier season when it is complete: %s',
    async (complete) => {
      const { series, season, first, second } = await tvFixture();
      season.metadata.episodeCount = complete ? 2 : 3;
      second.id = await partId(season.id, 'episode', 3);
      second.metadata.number = 3;
      const laterSeason: Extract<CatalogEntry, { format: 'season' }> = {
        ...season,
        id: await partId(series.id, 'season', 2),
        metadata: { parentId: series.id, number: 2, episodeCount: 1 }
      };
      const laterEpisode: Extract<CatalogEntry, { format: 'episode' }> = {
        ...first,
        id: await partId(laterSeason.id, 'episode', 1),
        title: 'Later episode',
        metadata: { parentId: laterSeason.id, number: 1, airDate: '2020-01-01' }
      };
      const watchedFirst = trackEntry(first, 1024);
      const watchedSecond = trackEntry(second, 2048);
      watchedFirst.tracking.status = 'completed';
      watchedSecond.tracking.status = 'completed';
      renderDashboard([watchedFirst, watchedSecond], undefined, () => [
        series,
        season,
        first,
        second,
        laterSeason,
        laterEpisode
      ]);
      await screen.findByRole('button', { name: /Example Show.*TV/ });
      if (complete) {
        expect(screen.getByRole('button', { name: 'Mark watched' })).toBeTruthy();
        expect(screen.getAllByText('Next: S2E1 · Later episode').length).toBeGreaterThan(0);
      } else {
        expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
      }
    }
  );

  it('does not suggest an episode after a missing earlier number in the same season', async () => {
    const { series, season, second } = await tvFixture();
    season.metadata.episodeCount = 3;
    const third: Extract<CatalogEntry, { format: 'episode' }> = {
      ...second,
      id: await partId(season.id, 'episode', 3),
      title: 'Third episode',
      metadata: { parentId: season.id, number: 3, airDate: '2020-01-15' }
    };
    const watched = trackEntry(third, 1024);
    watched.tracking.status = 'completed';
    renderDashboard([watched], undefined, () => [series, season, second, third]);
    await screen.findByRole('button', { name: /Example Show.*TV/ });
    expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
    expect(screen.queryByText('Next: S1E2 · Next episode')).toBeNull();
  });

  it('shows TV part context in shared views and exports flat tracked entries', async () => {
    const { series, season, first, second } = await tvFixture();
    const episode = trackEntry(first, 1024);
    episode.tracking.status = 'queued';
    episode.tracking.queueOrder = 1024;
    episode.tracking.favourite = true;
    episode.tracking.history = [
      { started: null, finished: '2024-01-01' },
      { started: null, finished: '2025-01-01' }
    ];
    const seasonItem = trackEntry(season, 2048);
    seasonItem.tracking.status = 'queued';
    seasonItem.tracking.queueOrder = 2048;
    seasonItem.tracking.favourite = true;
    const parent = trackEntry(series, 3072);
    const movie = makeLibraryEntry({ title: 'A movie' });
    const items = [episode, seasonItem, parent, movie];
    const createUrl = vi.fn<typeof URL.createObjectURL>(() => 'blob:test');
    const NativeURL = URL;
    vi.stubGlobal(
      'URL',
      class extends NativeURL {
        static createObjectURL = createUrl;
        static revokeObjectURL = vi.fn();
      }
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderDashboard(items, undefined, () => [series, season, first, second, movie.entry]);
    await screen.findByRole('button', { name: /Example Show.*TV/ });
    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    expect(screen.getByRole('button', { name: /Pilot.*Example Show.*S1E1/ })).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /First season.*Example Show.*Season 1/ })
    ).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const history = screen.getAllByRole('button', { name: /Pilot.*Example Show.*S1E1/ });
    expect(history).toHaveLength(2);
    expect(history.map((row) => row.textContent)).toEqual([
      expect.stringContaining('2025-01-01'),
      expect.stringContaining('2024-01-01')
    ]);
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Account settings' }));
    await fireEvent.click(await screen.findByRole('button', { name: /Export JSON/ }));
    const blob = createUrl.mock.calls[0][0] as Blob;
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
    const text = await promise;
    expect(JSON.parse(text)).toEqual(expect.arrayContaining(items));
    expect(JSON.parse(text)).toHaveLength(4);
    click.mockRestore();
  });

  it('reorders TV parts with movies in the shared Queue', async () => {
    const { series, season, first } = await tvFixture();
    const episode = trackEntry(first, 1024);
    episode.tracking.status = 'queued';
    episode.tracking.queueOrder = 1024;
    const movie = makeLibraryEntry({ title: 'Movie' }, { status: 'queued', queueOrder: 2048 });
    let order: string[] = [];
    renderDashboard(
      [episode, movie],
      undefined,
      () => [series, season, first, movie.entry],
      (path, init) => {
        if (path === '/api/tracking' && init?.method === 'POST') {
          const body = JSON.parse(String(init.body)) as { order: string[] };
          order = body.order;
          return Response.json([
            { ...episode, tracking: { ...episode.tracking, queueOrder: 3072, version: 1 } }
          ]);
        }
      }
    );
    await screen.findByRole('button', { name: /Example Show.*TV/ });
    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Move Pilot down' }));
    await vi.waitFor(() => expect(order).toEqual([movie.entry.id, first.id]));
    await vi.waitFor(() => {
      const rows = screen
        .getByRole('button', { name: 'Move Pilot up' })
        .closest('main')!
        .querySelectorAll('.row');
      expect(rows[0].textContent).toContain('Movie');
      expect(rows[1].textContent).toContain('Example Show');
    });
  });

  it('filters favourites in Library and orders History timeline chronologically', async () => {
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

    // Favourites nav tab is removed; filtering by Favourite in Library shows only favourite movies.
    expect(
      within(screen.getByRole('navigation', { name: 'Library views' })).queryByRole('button', {
        name: 'Favourites'
      })
    ).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Filter by favourite'), {
      target: { value: 'true' }
    });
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
    const queueBodies: Array<{
      kind: string;
      observed: Array<{ entryId: string; queueOrder: number | null }>;
      order: string[];
    }> = [];
    const userId = `queue-${crypto.randomUUID()}`;
    const session = makeSession(userId);
    const explorerId = crypto.randomUUID();

    fetchSpy.mockImplementation(async (input, init) => {
      if (String(input) === '/api/tracking' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as (typeof queueBodies)[number];
        queueBodies.push(body);
        const saved: LibraryEntry = {
          ...first,
          tracking: { ...first.tracking, queueOrder: 2560, version: first.tracking.version + 1 }
        };
        serverItems.set(saved.entry.id, saved);
        return Response.json([saved]);
      }
      if (String(input) === '/api/explorers/layout') {
        return Response.json({
          revision: 1,
          explorers: [
            {
              id: explorerId,
              name: 'Library',
              position: 1024,
              working: defaultExplorerConfig(),
              version: 1,
              updatedAt: '2026-12-19T00:00:00.000Z'
            }
          ]
        });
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
    await vi.waitFor(() =>
      expect(queueBodies).toEqual([
        {
          kind: 'queue',
          observed: [
            { entryId: first.entry.id, queueOrder: 1024 },
            { entryId: second.entry.id, queueOrder: 2048 },
            { entryId: third.entry.id, queueOrder: 3072 }
          ],
          order: [second.entry.id, first.entry.id, third.entry.id]
        }
      ])
    );
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh library' }));
    await vi.waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Refresh library' }).getAttribute('aria-busy')
      ).toBe('false')
    );
    expect(queueTitles()).toEqual(['Moon', 'Dune', 'Solaris']);
  });

  it('signs out and returns to the welcome page', async () => {
    const replace = vi.fn();
    vi.stubGlobal('location', { ...window.location, replace });
    renderDashboard([]);

    await screen.findByRole('heading', { name: 'Start your library' });
    await fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.click(screen.getByRole('menuitem', { name: 'Account settings' }));
    const account = within(await screen.findByRole('dialog', { name: 'Account settings' }));
    await fireEvent.click(account.getByRole('button', { name: 'Sign out' }));

    await vi.waitFor(() => expect(signOutMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith('/'));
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
      expect(screen.queryByRole('heading', { name: episode.title })).toBeNull();

      await fireEvent.input(screen.getByRole('combobox', { name: 'Search library' }), {
        target: { value: '  cobel  ' }
      });
      expect(screen.getByRole('heading', { name: series.title })).toBeTruthy();
      expect(screen.getByText('1 entry')).toBeTruthy();
      const episodeMatch = screen.getByRole('button', { name: /Hello, Ms\. Cobel.*S2E1/ });
      expect(screen.queryByText(sibling.title)).toBeNull();
      await fireEvent.click(episodeMatch);
      const episodeEditor = within(await screen.findByRole('dialog', { name: 'Edit episode' }));
      expect(episodeEditor.getByRole('heading', { name: episode.title })).toBeTruthy();
      await fireEvent.click(episodeEditor.getByRole('button', { name: 'Close' }));

      await setLayout('Table');
      await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
      await fireEvent.input(screen.getByRole('combobox', { name: 'Search library' }), {
        target: { value: '' }
      });
      await fireEvent.change(screen.getByLabelText('Filter by tags'), {
        target: { value: 'rewatch' }
      });
      const seasonMatch = screen.getByRole('button', { name: /Open Season 2/ });
      expect(screen.getByText('1 entry')).toBeTruthy();
      expect(screen.queryByText(episode.title)).toBeNull();
      await fireEvent.click(seasonMatch);
      const seasonEditor = within(await screen.findByRole('dialog', { name: 'Edit season' }));
      expect(seasonEditor.getByRole('heading', { name: season.title })).toBeTruthy();
      await fireEvent.click(seasonEditor.getByRole('button', { name: 'Close' }));

      await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
      const restored = await screen.findByRole('button', { name: 'Open Severance' });
      expect(screen.getByRole('table')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /Season 2/ })).toBeNull();
      await fireEvent.click(restored);
      expect(await screen.findByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();
    }
  );

  it.each([false, true])(
    'derives series status and filters from episodes (parent tracked: %s)',
    async (tracked) => {
      const { entry: movie } = makeLibraryEntry();
      const series: CatalogEntry = {
        ...movie,
        format: 'series',
        title: 'Rollup series',
        metadata: { seriesStatus: 'ongoing' }
      };
      const season: CatalogEntry = {
        ...series,
        id: await partId(series.id, 'season', 1),
        format: 'season',
        title: 'Season 1',
        metadata: { parentId: series.id, number: 1, episodeCount: 1 }
      };
      const episode: CatalogEntry = {
        ...series,
        id: await partId(season.id, 'episode', 1),
        format: 'episode',
        title: 'Episode one',
        metadata: { parentId: season.id, number: 1, airDate: '2020-01-01' }
      };
      const watched = trackEntry(episode, 1024);
      watched.tracking.status = 'completed';
      const items = [watched, ...(tracked ? [trackEntry(series, 2048)] : [])];
      renderDashboard(items, undefined, () => [series, season, episode]);

      const card = await screen.findByRole('button', { name: /Rollup series.*Caught up/ });
      expect(card.textContent).toContain('1 / 1 episodes watched');
      expect(screen.queryByRole('button', { name: 'Mark series completed' })).toBeNull();
      await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
      await fireEvent.change(screen.getByLabelText('Filter by status'), {
        target: { value: 'caught-up' }
      });
      expect(screen.getByRole('button', { name: /Rollup series.*Caught up/ })).toBeTruthy();
      expect(
        fetchSpy.mock.calls.some(
          ([path, init]) => path !== '/api/explorers' && init?.method === 'PUT'
        )
      ).toBe(false);
    }
  );

  it.each(['on-hold', 'dropped', 'completed'] as const)(
    'respects explicit %s parent status',
    async (status) => {
      const { entry: movie } = makeLibraryEntry();
      const series: CatalogEntry = {
        ...movie,
        format: 'series',
        title: 'Paused series',
        metadata: { seriesStatus: 'ongoing' }
      };
      const season: CatalogEntry = {
        ...series,
        id: await partId(series.id, 'season', 1),
        format: 'season',
        title: 'Season 1',
        metadata: { parentId: series.id, number: 1, episodeCount: 2 }
      };
      const first: CatalogEntry = {
        ...series,
        id: await partId(season.id, 'episode', 1),
        format: 'episode',
        title: 'First',
        metadata: { parentId: season.id, number: 1, airDate: '2020-01-01' }
      };
      const second: CatalogEntry = {
        ...first,
        id: await partId(season.id, 'episode', 2),
        title: 'Second',
        metadata: { parentId: season.id, number: 2, airDate: '2020-01-08' }
      };
      const parent = trackEntry(series, 1024);
      parent.tracking.status = status;
      const watched = trackEntry(first, 2048);
      watched.tracking.status = 'completed';
      renderDashboard([parent, watched], undefined, () => [series, season, first, second]);

      const label = { 'on-hold': 'On hold', dropped: 'Dropped', completed: 'Completed' }[status];
      const card = await screen.findByRole('button', {
        name: new RegExp(`Paused series.*${label}`)
      });
      expect(card.textContent).toContain('1 / 2 episodes watched');
      expect(card.textContent).toContain('Next: S1E2 · Second');
      await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
      await fireEvent.change(screen.getByLabelText('Filter by status'), {
        target: { value: 'in-progress' }
      });
      expect(screen.queryByRole('button', { name: /Paused series/ })).toBeNull();
      await fireEvent.change(screen.getByLabelText('Filter by status'), {
        target: { value: status }
      });
      expect(
        screen.getByRole('button', {
          name: new RegExp(`Paused series.*${label}.*1 / 2 episodes watched`)
        })
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Mark watched' })).toBeNull();
    }
  );

  it('completes an ended series only after an explicit, confirmed save', async () => {
    const { entry: movie } = makeLibraryEntry();
    const series: CatalogEntry = {
      ...movie,
      format: 'series',
      title: 'Ended series',
      metadata: { seriesStatus: 'ended' }
    };
    const season: CatalogEntry = {
      ...series,
      id: await partId(series.id, 'season', 1),
      format: 'season',
      title: 'Season 1',
      metadata: { parentId: series.id, number: 1, episodeCount: 1 }
    };
    const episode: CatalogEntry = {
      ...series,
      id: await partId(season.id, 'episode', 1),
      format: 'episode',
      title: 'Finale',
      metadata: { parentId: season.id, number: 1, airDate: '2020-01-01' }
    };
    const parent = trackEntry(series, 1024);
    const watched = trackEntry(episode, 2048);
    watched.tracking.status = 'completed';
    const { promise, resolve } = Promise.withResolvers<Response>();
    let saved: Tracking | undefined;
    renderDashboard(
      [parent, watched],
      undefined,
      () => [series, season, episode],
      (path, init) => {
        if (path === '/api/tracking' && init?.method === 'PUT') {
          saved = JSON.parse(String(init.body)) as Tracking;
          return promise;
        }
      }
    );
    try {
      const complete = await screen.findByRole<HTMLButtonElement>('button', {
        name: 'Mark series completed'
      });
      await fireEvent.click(complete);
      expect(complete.disabled).toBe(true);
      expect(screen.getByRole('button', { name: /Ended series/ }).textContent).not.toContain(
        'Completed'
      );
      expect(saved?.status).toBe('completed');
      resolve(Response.json({ entry: series, tracking: { ...saved!, version: 1 } }));
      await vi.waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Mark series completed' })).toBeNull()
      );
      expect(screen.getByRole('button', { name: /Ended series/ }).textContent).toContain(
        'Completed'
      );
    } finally {
      if (saved) resolve(Response.json({ entry: series, tracking: { ...saved, version: 1 } }));
    }
  });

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
    expect(await screen.findByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();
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
    expect(await screen.findByRole('dialog', { name: 'Edit TV series' })).toBeTruthy();

    // Expanding unloaded Season 2 lazily fetches and renders S2E1.
    await fireEvent.click(await screen.findByRole('tab', { name: 'Seasons (2)' }));
    await fireEvent.click(await screen.findByRole('button', { name: /^Season 2/ }));
    expect(await screen.findByText(/Hello, Ms\. Cobel/)).toBeTruthy();

    // Close dialog, switch to Queue tab, and click queued Episode 1 to open full episode editor.
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Queue' }));
    await fireEvent.click(
      await screen.findByRole('button', { name: /Good News About Hell.*Severance.*S1E1/ })
    );
    expect(await screen.findByRole('dialog', { name: 'Edit episode' })).toBeTruthy();
  });

  it('hides account data when administrator requests return invalid data or reject access', async () => {
    const userId = `roles-${crypto.randomUUID()}`;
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
    const account = within(await screen.findByRole('dialog', { name: 'Account settings' }));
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
    expect(await screen.findByRole('tab', { name: 'Queue', selected: true })).toBeTruthy();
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

  it('autosaves explorer changes and retries failures', async () => {
    const items = [
      makeLibraryEntry({ title: 'Arrival', year: 2016 }, { favourite: true }),
      makeLibraryEntry({ title: 'Dune', year: 2021 }, { favourite: false })
    ];
    let serverExplorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Library',
      position: 1024,
      working: defaultExplorerConfig(),
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };
    let failNextSave = false;

    renderDashboard(items, undefined, undefined, (path, init) => {
      if (path === '/api/explorers/layout' && (!init?.method || init.method === 'GET')) {
        return Response.json({ revision: 1, explorers: [serverExplorer] });
      }
      if (path === '/api/explorers' && init?.method === 'PUT') {
        if (failNextSave) {
          failNextSave = false;
          return Response.json({ message: 'Server busy' }, { status: 503 });
        }
        const body = JSON.parse(String(init.body)) as {
          kind: 'working';
          working: ExplorerInstance['working'];
        };
        serverExplorer = {
          ...serverExplorer,
          working: body.working,
          version: serverExplorer.version + 1
        };
        return Response.json(serverExplorer);
      }
      return undefined;
    });

    await screen.findByText('2 movies');
    await setLayout('Table');
    await vi.waitFor(() => expect(serverExplorer.working.display.layout).toBe('table'));

    // Failed sort save preserves draft and offers Retry save.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    failNextSave = true;
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'title' } });
    await screen.findByRole('button', { name: 'Retry save' });
    expect((screen.getByLabelText('Sort field') as HTMLSelectElement).value).toBe('title');

    await fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await vi.waitFor(() =>
      expect(serverExplorer.working.query.sorts).toEqual([
        { fieldId: 'title', direction: 'asc', missing: 'last' }
      ])
    );
  });

  it('hosts Preset switcher, contextual save actions, and Entries picker inside the Filters panel', async () => {
    const trackedMovie = makeLibraryEntry({ title: 'Arrival', year: 2016 });
    const untrackedMovie = makeLibraryEntry({ title: 'Untracked Film', year: 2024 });
    const trackedPresetId = crypto.randomUUID();
    const allPresetId = crypto.randomUUID();
    let presetState = {
      kind: 'filter' as const,
      revision: 1,
      defaultId: trackedPresetId as string | null,
      presets: [
        { id: trackedPresetId, title: 'Tracked', config: defaultExplorerQueryConfig() },
        { id: allPresetId, title: 'All', config: defaultExplorerQueryConfig(null) }
      ]
    };
    let serverExplorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Library',
      position: 1024,
      working: { ...defaultExplorerConfig(), appliedPresetId: trackedPresetId },
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };

    renderDashboard(
      [trackedMovie],
      () => Response.json([trackedMovie]),
      () => [trackedMovie.entry, untrackedMovie.entry],
      (path, init) => {
        if (path === '/api/explorers/layout') {
          return Response.json({ revision: 1, explorers: [serverExplorer] });
        }
        if (path === '/api/explorers' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body)) as { working: ExplorerInstance['working'] };
          serverExplorer = {
            ...serverExplorer,
            working: body.working,
            version: serverExplorer.version + 1
          };
          return Response.json(serverExplorer);
        }
        if (
          path === '/api/explorers/presets?kind=filter' &&
          (!init?.method || init.method === 'GET')
        ) {
          return Response.json(presetState);
        }
        if (path === '/api/explorers/presets' && init?.method === 'PUT') {
          const body = JSON.parse(String(init.body));
          if (body.kind === 'create') {
            presetState = {
              ...presetState,
              revision: presetState.revision + 1,
              presets: [
                ...presetState.presets,
                { id: body.id, title: body.title, config: body.config }
              ]
            };
          } else if (body.kind === 'overwrite') {
            presetState = {
              ...presetState,
              revision: presetState.revision + 1,
              presets: presetState.presets.map((p) =>
                p.id === body.id ? { ...p, config: body.config } : p
              )
            };
          } else if (body.kind === 'rename') {
            presetState = {
              ...presetState,
              revision: presetState.revision + 1,
              presets: presetState.presets.map((p) =>
                p.id === body.id ? { ...p, title: body.title } : p
              )
            };
          } else if (body.kind === 'default') {
            presetState = {
              ...presetState,
              revision: presetState.revision + 1,
              defaultId: body.id
            };
          } else if (body.kind === 'remove') {
            presetState = {
              ...presetState,
              revision: presetState.revision + 1,
              presets: presetState.presets.filter((p) => p.id !== body.id)
            };
          }
          return Response.json(presetState);
        }
        return undefined;
      }
    );

    await screen.findByText('1 movie');
    // Neither Select Catalog entries nor Presets… appears outside the Filters panel.
    expect(screen.queryByRole('button', { name: 'Select Catalog entries' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Library options' }));
    expect(screen.queryByRole('button', { name: 'Presets…' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Library options' }));

    // Opening Filters exposes Preset and Entries rows cleanly at rest.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const presetSelect = screen.getByLabelText('Filter preset') as HTMLSelectElement;
    expect(presetSelect.value).toBe(trackedPresetId);
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save as…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(screen.getByText('All permitted entries')).toBeTruthy();

    // Switching presets inline applies the selected preset immediately.
    await fireEvent.change(presetSelect, { target: { value: allPresetId } });
    await screen.findByText('2 movies');
    expect(presetSelect.value).toBe(allPresetId);

    // Selecting Catalog entries updates inline summary and reveals Clear + contextual preset save actions.
    await fireEvent.click(screen.getByRole('button', { name: 'Select Catalog entries' }));
    const picker = within(screen.getByRole('dialog', { name: 'Select Catalog entries' }));
    await fireEvent.click(picker.getByRole('checkbox', { name: /Untracked Film/ }));
    await fireEvent.click(picker.getByRole('button', { name: 'Close' }));
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save as…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
    expect(presetSelect.selectedOptions[0].textContent).toBe('All (modified)');

    // Inline Save as… opens standalone Save filter preset dialog.
    await fireEvent.click(screen.getByRole('button', { name: 'Save as…' }));
    const saveDialog = within(screen.getByRole('dialog', { name: 'Save filter preset' }));
    await fireEvent.input(saveDialog.getByLabelText('Preset title'), {
      target: { value: 'Only untracked' }
    });
    await fireEvent.click(saveDialog.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Save filter preset' })).toBeNull()
    );
    expect(Array.from(presetSelect.options).map((o) => o.textContent)).toContain('Only untracked');

    // Inline Update opens standalone Update filter preset diff dialog and clears modified state on confirm.
    await fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const updateDialog = within(screen.getByRole('dialog', { name: 'Update filter preset' }));
    expect(updateDialog.getByRole('heading', { name: 'Overwrite All?' })).toBeTruthy();
    await fireEvent.click(updateDialog.getByRole('button', { name: 'Overwrite' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Update filter preset' })).toBeNull()
    );
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save as…' })).toBeNull();

    // Inline Clear resets selected Catalog entries back to All permitted entries.
    await fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('All permitted entries')).toBeTruthy();

    // Manage… opens slimmed-down Manage filter presets dialog with per-row ⋯ menu.
    await fireEvent.click(screen.getByRole('button', { name: 'Manage…' }));
    const manageDialog = within(screen.getByRole('dialog', { name: 'Manage filter presets' }));
    expect(manageDialog.queryByRole('button', { name: /^Apply / })).toBeNull();
    const onlyUntrackedActions = manageDialog.getByRole('button', {
      name: 'Actions for Only untracked'
    });
    await fireEvent.click(onlyUntrackedActions);
    await fireEvent.click(
      within(screen.getByRole('menu', { name: 'Only untracked actions' })).getByRole('menuitem', {
        name: 'Rename'
      })
    );
    const renameInput = manageDialog.getByRole('textbox', { name: 'Preset title' });
    await fireEvent.keyDown(renameInput, { key: 'Escape' });
    await vi.waitFor(() => expect(document.activeElement).toBe(onlyUntrackedActions));
    await fireEvent.click(onlyUntrackedActions);
    const rowMenu = within(screen.getByRole('menu', { name: 'Only untracked actions' }));
    await fireEvent.click(rowMenu.getByRole('menuitem', { name: 'Delete' }));
    await vi.waitFor(() =>
      expect(manageDialog.queryByRole('button', { name: 'Actions for Only untracked' })).toBeNull()
    );
    await fireEvent.click(manageDialog.getByRole('button', { name: 'Close' }));
  });

  it('supports Display panel, segmented layout toggle, and Display preset management', async () => {
    const items = [
      makeLibraryEntry({ title: 'Arrival', year: 2016 }),
      makeLibraryEntry({ title: 'Dune', year: 2021 })
    ];
    const cardsPresetId = crypto.randomUUID();
    const tablePresetId = crypto.randomUUID();
    const filterPresetId = crypto.randomUUID();
    let displayPresetState = {
      kind: 'display' as const,
      revision: 1,
      defaultId: cardsPresetId as string | null,
      presets: [
        { id: cardsPresetId, title: 'Cards', config: defaultExplorerDisplayConfig('cards') },
        { id: tablePresetId, title: 'Table', config: defaultExplorerDisplayConfig('table') }
      ]
    };
    let serverExplorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Library',
      position: 1024,
      working: {
        ...defaultExplorerConfig(),
        appliedPresetId: filterPresetId,
        appliedDisplayPresetId: cardsPresetId
      },
      version: 1,
      updatedAt: '2026-12-19T00:00:00.000Z'
    };
    const presetMutations: Array<Record<string, unknown>> = [];

    renderDashboard(items, undefined, undefined, (path, init) => {
      if (path === '/api/explorers/layout') {
        return Response.json({ revision: 1, explorers: [serverExplorer] });
      }
      if (path === '/api/explorers' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { working: ExplorerInstance['working'] };
        serverExplorer = {
          ...serverExplorer,
          working: body.working,
          version: serverExplorer.version + 1
        };
        return Response.json(serverExplorer);
      }
      if (
        path === '/api/explorers/presets?kind=filter' &&
        (!init?.method || init.method === 'GET')
      ) {
        return Response.json({
          kind: 'filter',
          revision: 1,
          defaultId: filterPresetId,
          presets: [{ id: filterPresetId, title: 'Tracked', config: defaultExplorerQueryConfig() }]
        });
      }
      if (
        path === '/api/explorers/presets?kind=display' &&
        (!init?.method || init.method === 'GET')
      ) {
        return Response.json(displayPresetState);
      }
      if (path === '/api/explorers/presets' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        presetMutations.push(body);
        if (body.kind === 'create') {
          displayPresetState = {
            ...displayPresetState,
            revision: displayPresetState.revision + 1,
            presets: [
              ...displayPresetState.presets,
              { id: body.id, title: body.title, config: body.config }
            ]
          };
        } else if (body.kind === 'overwrite') {
          displayPresetState = {
            ...displayPresetState,
            revision: displayPresetState.revision + 1,
            presets: displayPresetState.presets.map((p) =>
              p.id === body.id ? { ...p, config: body.config } : p
            )
          };
        } else if (body.kind === 'rename') {
          displayPresetState = {
            ...displayPresetState,
            revision: displayPresetState.revision + 1,
            presets: displayPresetState.presets.map((p) =>
              p.id === body.id ? { ...p, title: body.title } : p
            )
          };
        } else if (body.kind === 'default') {
          displayPresetState = {
            ...displayPresetState,
            revision: displayPresetState.revision + 1,
            defaultId: body.id
          };
        } else if (body.kind === 'remove') {
          displayPresetState = {
            ...displayPresetState,
            revision: displayPresetState.revision + 1,
            presets: displayPresetState.presets.filter((p) => p.id !== body.id)
          };
        }
        return Response.json(displayPresetState);
      }
      return undefined;
    });

    await screen.findByText('2 movies');
    const filtersButton = screen.getByRole('button', { name: 'Filters' });
    const displayButton = screen.getByRole('button', { name: 'Display' });
    expect(filtersButton.getAttribute('aria-expanded')).toBe('false');
    expect(displayButton.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Display settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Switch to table view' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Fields' })).toBeNull();

    // Filters and Display panels are mutually exclusive.
    await fireEvent.click(filtersButton);
    expect(filtersButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Filter preset')).toBeTruthy();

    await fireEvent.click(displayButton);
    expect(filtersButton.getAttribute('aria-expanded')).toBe('false');
    expect(displayButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.queryByLabelText('Filter preset')).toBeNull();

    const displayPanel = within(screen.getByRole('region', { name: 'Display settings' }));
    const displaySelect = displayPanel.getByLabelText('Display preset') as HTMLSelectElement;
    await vi.waitFor(() => expect(displaySelect.value).toBe(cardsPresetId));
    expect(displayPanel.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(displayPanel.queryByRole('button', { name: 'Save as…' })).toBeNull();
    expect(displayPanel.queryByRole('button', { name: 'Reset' })).toBeNull();
    expect(displayPanel.getByRole('button', { name: 'Manage…' })).toBeTruthy();
    expect(displayPanel.queryByRole('button', { name: 'Configure fields' })).toBeNull();
    expect(displayPanel.getByRole('button', { name: 'Add field' })).toBeTruthy();

    // Segmented Cards | Table layout buttons toggle layout and reveal preset actions.
    const layoutGroup = within(displayPanel.getByRole('group', { name: 'Layout' }));
    const cardsLayout = layoutGroup.getByRole('button', { name: 'Cards' });
    const tableLayout = layoutGroup.getByRole('button', { name: 'Table' });
    expect(cardsLayout.getAttribute('aria-pressed')).toBe('true');
    expect(tableLayout.getAttribute('aria-pressed')).toBe('false');

    await fireEvent.click(tableLayout);
    expect(cardsLayout.getAttribute('aria-pressed')).toBe('false');
    expect(tableLayout.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('table')).toBeTruthy();
    expect(displaySelect.selectedOptions[0].textContent).toBe('Cards (modified)');
    expect(displayPanel.getByRole('button', { name: 'Update' })).toBeTruthy();
    expect(displayPanel.getByRole('button', { name: 'Save as…' })).toBeTruthy();
    expect(displayPanel.getByRole('button', { name: 'Reset' })).toBeTruthy();

    // Save as… opens Save display preset dialog and creates a display preset.
    await fireEvent.click(displayPanel.getByRole('button', { name: 'Save as…' }));
    const saveDialog = within(screen.getByRole('dialog', { name: 'Save display preset' }));
    await fireEvent.input(saveDialog.getByLabelText('Preset title'), {
      target: { value: 'Compact table' }
    });
    await fireEvent.click(saveDialog.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Save display preset' })).toBeNull()
    );
    expect(presetMutations[0]).toMatchObject({
      presetKind: 'display',
      kind: 'create',
      title: 'Compact table',
      config: { layout: 'table' }
    });
    expect(Array.from(displaySelect.options).map((o) => o.textContent)).toContain('Compact table');

    // Update opens Update display preset diff dialog and overwrites the active preset.
    await fireEvent.click(displayPanel.getByRole('button', { name: 'Update' }));
    const updateDialog = within(screen.getByRole('dialog', { name: 'Update display preset' }));
    expect(await updateDialog.findByRole('heading', { name: 'Overwrite Cards?' })).toBeTruthy();
    const diffTable = updateDialog.getByRole('table', { name: 'Changed settings' });
    expect(within(diffTable).getByRole('rowheader', { name: 'Layout' })).toBeTruthy();
    await fireEvent.click(updateDialog.getByRole('button', { name: 'Overwrite' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Update display preset' })).toBeNull()
    );
    expect(displayPanel.queryByRole('button', { name: 'Update' })).toBeNull();
    expect(displayPanel.queryByRole('button', { name: 'Save as…' })).toBeNull();

    // Switching preset to Table, changing to Cards, and Reset restores Table and closes panel.
    await fireEvent.change(displaySelect, { target: { value: tablePresetId } });
    await fireEvent.click(cardsLayout);
    expect(screen.queryByRole('table')).toBeNull();
    expect(displaySelect.selectedOptions[0].textContent).toBe('Table (modified)');
    await fireEvent.click(displayPanel.getByRole('button', { name: 'Reset' }));
    await vi.waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Display settings' })).toBeNull()
    );
    expect(screen.getByRole('table')).toBeTruthy();

    // Manage… opens Manage display presets dialog with View settings and Delete.
    await fireEvent.click(displayButton);
    await fireEvent.click(
      within(screen.getByRole('region', { name: 'Display settings' })).getByRole('button', {
        name: 'Manage…'
      })
    );
    const manageDialog = within(screen.getByRole('dialog', { name: 'Manage display presets' }));
    await fireEvent.click(manageDialog.getByRole('button', { name: 'Actions for Compact table' }));
    await fireEvent.click(
      within(screen.getByRole('menu', { name: 'Compact table actions' })).getByRole('menuitem', {
        name: 'View settings'
      })
    );
    expect(manageDialog.getByRole('heading', { name: 'Settings for Compact table' })).toBeTruthy();
    await fireEvent.click(manageDialog.getByRole('button', { name: 'Back to display presets' }));
    await fireEvent.click(manageDialog.getByRole('button', { name: 'Actions for Compact table' }));
    await fireEvent.click(
      within(screen.getByRole('menu', { name: 'Compact table actions' })).getByRole('menuitem', {
        name: 'Delete'
      })
    );
    await vi.waitFor(() =>
      expect(manageDialog.queryByRole('button', { name: 'Actions for Compact table' })).toBeNull()
    );
    await fireEvent.click(manageDialog.getByRole('button', { name: 'Close' }));
  });

  it('keeps Filter and Display modified indicators and resets independent', async () => {
    const items = [
      makeLibraryEntry({ title: 'Arrival', year: 2016 }),
      makeLibraryEntry({ title: 'Dune', year: 2021 })
    ];

    renderDashboard(items);
    await screen.findByText('2 movies');

    const filtersButton = screen.getByRole('button', { name: 'Filters' });
    const displayButton = screen.getByRole('button', { name: 'Display' });
    expect(filtersButton.querySelector('.filter-dot')).toBeNull();
    expect(displayButton.querySelector('.filter-dot')).toBeNull();

    // Modifying a filter shows only the Filters dot.
    await fireEvent.click(filtersButton);
    await vi.waitFor(() =>
      expect((screen.getByLabelText('Filter preset') as HTMLSelectElement).disabled).toBe(false)
    );
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'title' } });
    await vi.waitFor(() => expect(filtersButton.querySelector('.filter-dot')).not.toBeNull());
    expect(displayButton.querySelector('.filter-dot')).toBeNull();

    // Modifying display layout shows the Display dot too while keeping Filters dot.
    await fireEvent.click(displayButton);
    await vi.waitFor(() =>
      expect((screen.getByLabelText('Display preset') as HTMLSelectElement).disabled).toBe(false)
    );
    await fireEvent.click(
      within(screen.getByRole('group', { name: 'Layout' })).getByRole('button', { name: 'Table' })
    );
    await vi.waitFor(() => expect(displayButton.querySelector('.filter-dot')).not.toBeNull());
    expect(filtersButton.querySelector('.filter-dot')).not.toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();

    // Resetting Filters clears only the Filters dot and preserves Table layout.
    await fireEvent.click(filtersButton);
    await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await vi.waitFor(() => expect(filtersButton.querySelector('.filter-dot')).toBeNull());
    expect(displayButton.querySelector('.filter-dot')).not.toBeNull();
    expect(screen.getByRole('table')).toBeTruthy();

    // Modifying search and resetting Display clears only the Display dot and preserves search.
    await fireEvent.input(screen.getByLabelText('Search library'), {
      target: { value: 'Arrival' }
    });
    expect(screen.getByText('1 movie')).toBeTruthy();
    await vi.waitFor(() => expect(filtersButton.querySelector('.filter-dot')).not.toBeNull());

    await fireEvent.click(displayButton);
    await fireEvent.click(
      within(screen.getByRole('region', { name: 'Display settings' })).getByRole('button', {
        name: 'Reset'
      })
    );
    await vi.waitFor(() => expect(displayButton.querySelector('.filter-dot')).toBeNull());
    expect(filtersButton.querySelector('.filter-dot')).not.toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText('1 movie')).toBeTruthy();
  });

  it('divides Filters and Display sections, opens inline dropdowns on one click, and renders tag chips', async () => {
    const movie = makeLibraryEntry({ title: 'Chip Movie' }, { tags: ['sci-fi', 'noir'] });
    renderDashboard([movie]);
    await screen.findByRole('heading', { name: 'Chip Movie' });

    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByLabelText('Result limit')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const displayPanel = screen.getByRole('region', { name: 'Display settings' });
    expect(displayPanel.querySelectorAll('[data-slot="separator"]').length).toBe(6);

    await setLayout('Table');
    const tagsButton = screen.getByRole('button', { name: 'Edit Tags for Chip Movie' });
    const cellChips = tagsButton.querySelectorAll('[data-tag-chip]');
    expect(cellChips.length).toBe(2);
    expect(cellChips[0].textContent).toContain('sci-fi');
    expect(cellChips[1].textContent).toContain('noir');

    const statusButton = screen.getByRole('button', { name: 'Edit Status for Chip Movie' });
    await fireEvent.click(statusButton, { detail: 1 });
    const statusListbox = screen.getByRole('listbox', { name: 'Status for Chip Movie' });
    expect(statusListbox).toBeTruthy();
    expect(statusListbox.querySelectorAll('[data-semantic-pill]').length).toBeGreaterThan(0);

    await fireEvent.click(tagsButton);
    const tagInput = screen.getByLabelText<HTMLInputElement>('Tags for Chip Movie');
    expect(screen.getByRole('button', { name: 'Remove tag sci-fi' })).toBeTruthy();
    await fireEvent.input(tagInput, { target: { value: 'classic,' } });
    expect(tagInput.value).toBe('');
    const classicChip = screen
      .getByRole('button', { name: 'Remove tag classic' })
      .closest('[data-tag-chip]') as HTMLElement;
    expect(classicChip.hasAttribute('data-entering')).toBe(true);
    expect(classicChip.querySelector('.tag-outline-svg')).toBeTruthy();
    const removeNoir = screen.getByRole('button', { name: 'Remove tag noir' });
    const noirSlot = removeNoir.closest('.tag-slot') as HTMLElement;
    await fireEvent.click(removeNoir, { clientX: 54, clientY: 10 });
    expect(screen.queryByRole('button', { name: 'Remove tag noir' })).toBeNull();
    expect(noirSlot.hasAttribute('inert')).toBe(true);
    expect(noirSlot.hasAttribute('data-burning')).toBe(true);
    expect(noirSlot.querySelector('.tag-burn-fx')).toBeTruthy();
    // User can keep typing and deleting other tags immediately while the chip burns out.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove tag sci-fi' }));
    await fireEvent.input(tagInput, { target: { value: 'drama,' } });
    expect(screen.getByRole('button', { name: 'Remove tag drama' })).toBeTruthy();
  });

  it('shows interactive status bar in card and table views, supports sort drag-reorder, and toggles in Display', async () => {
    const items = [
      makeLibraryEntry(
        { title: 'Arrival', year: 2016 },
        {
          status: 'completed',
          priority: 'high',
          rating: 9,
          tags: ['sci-fi'],
          updatedAt: '2026-01-01T00:00:00.000Z'
        }
      ),
      makeLibraryEntry(
        { title: 'Dune', year: 2021 },
        {
          status: 'completed',
          priority: 'high',
          rating: 8,
          tags: ['sci-fi'],
          updatedAt: '2026-02-01T00:00:00.000Z'
        }
      ),
      makeLibraryEntry(
        { title: 'Zodiac', year: 2007 },
        {
          status: 'backlog',
          priority: 'low',
          rating: 9,
          tags: ['thriller'],
          updatedAt: '2026-03-01T00:00:00.000Z'
        }
      )
    ];

    const savedDisplays: Array<Record<string, unknown>> = [];
    const { container } = renderDashboard(items, undefined, undefined, (path, init) => {
      if (path === '/api/explorers' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          working: { display: Record<string, unknown> };
        };
        savedDisplays.push(body.working.display);
      }
      return undefined;
    });

    await screen.findByText('3 movies');

    // Card view shows inline status bar above cards, including active chips from the applied preset.
    const cardsBar = screen.getByRole('region', { name: 'Explorer status' });
    expect(cardsBar.getAttribute('data-status-bar')).toBe('cards');
    const resultsRegion = screen.getByRole('region', { name: 'Results' });
    expect(
      Boolean(cardsBar.compareDocumentPosition(resultsRegion) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
    expect(within(cardsBar).getByText('3 movies')).toBeTruthy();
    expect(within(cardsBar).getByRole('list', { name: 'Active filters' })).toBeTruthy();
    expect(within(cardsBar).getByRole('button', { name: 'Tracked: Yes' })).toBeTruthy();
    expect(within(cardsBar).getByRole('list', { name: 'Active sorts' })).toBeTruthy();
    expect(
      within(cardsBar).getByRole('button', {
        name: 'Sort by Last updated descending, flip direction'
      })
    ).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Zodiac', 'Dune', 'Arrival']);

    // Modifying filters adds chips alongside the preset rules, aligned on the right.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await vi.waitFor(() =>
      expect((screen.getByLabelText('Filter preset') as HTMLSelectElement).disabled).toBe(false)
    );
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'sci-fi' }
    });
    expect(within(cardsBar).getByText('2 movies')).toBeTruthy();
    expect(within(cardsBar).getByRole('button', { name: 'Tags: sci-fi' })).toBeTruthy();
    expect(within(cardsBar).getByRole('button', { name: 'Tracked: Yes' })).toBeTruthy();
    const chipsContainer = cardsBar.querySelector('[data-status-chips]');
    expect(chipsContainer?.className).toContain('ml-auto');
    expect(chipsContainer?.className).toContain('justify-end');

    // Close Filters panel, then click the filter chip to reopen it.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('button', { name: 'Filters' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
    await fireEvent.click(within(cardsBar).getByRole('button', { name: 'Tags: sci-fi' }));
    expect(screen.getByRole('button', { name: 'Filters' }).getAttribute('aria-expanded')).toBe(
      'true'
    );

    // Change first sort to Priority (asc) and add Title (asc) as second sort — both appear since sorts differ from preset.
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'priority' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add sort' }));
    const sortFields = screen.getAllByLabelText('Sort field');
    await fireEvent.change(sortFields[1], { target: { value: 'title' } });

    // Both filter and sort chip lists live inside the right-aligned chips container.
    expect(
      chipsContainer?.contains(within(cardsBar).getByRole('list', { name: 'Active filters' }))
    ).toBe(true);
    expect(
      chipsContainer?.contains(within(cardsBar).getByRole('list', { name: 'Active sorts' }))
    ).toBe(true);

    // Remove tag filter via chip × so all 3 movies are visible (Tracked: Yes remains active).
    await fireEvent.click(
      within(cardsBar).getByRole('button', { name: 'Remove filter Tags: sci-fi' })
    );
    expect(within(cardsBar).getByText('3 movies')).toBeTruthy();
    expect(within(cardsBar).queryByRole('button', { name: 'Tags: sci-fi' })).toBeNull();
    expect(within(cardsBar).getByRole('button', { name: 'Tracked: Yes' })).toBeTruthy();

    // Flip Title sort direction via chip click: Priority asc, then Title desc => Dune, Arrival, Zodiac.
    await fireEvent.click(
      within(cardsBar).getByRole('button', { name: 'Sort by Title ascending, flip direction' })
    );
    expect(
      within(cardsBar).getByRole('button', { name: 'Sort by Title descending, flip direction' })
    ).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Dune', 'Arrival', 'Zodiac']);

    // Drag Title chip (index 1) onto Priority chip (index 0) to promote Title ahead of Priority.
    const sortChipEls = cardsBar.querySelectorAll<HTMLElement>(
      '.chip-slot:not([inert]) > [data-status-chip="sort"]'
    );
    expect(sortChipEls.length).toBe(2);
    expect(sortChipEls[0].getAttribute('draggable')).toBe('true');
    const dataTransfer = {
      effectAllowed: '',
      dropEffect: '',
      store: new Map<string, string>(),
      setData(type: string, value: string) {
        this.store.set(type, value);
      },
      getData(type: string) {
        return this.store.get(type) ?? '';
      }
    };
    await fireEvent.dragStart(sortChipEls[1], { dataTransfer });
    await fireEvent.dragOver(sortChipEls[0], { dataTransfer });
    await fireEvent.drop(sortChipEls[0], { dataTransfer });
    await fireEvent.dragEnd(sortChipEls[1], { dataTransfer });

    // Title desc is now first => Zodiac, Dune, Arrival.
    expect(getCardTitles(container)).toEqual(['Zodiac', 'Dune', 'Arrival']);

    // Removing the first sort chip leaves only Priority.
    await fireEvent.click(within(cardsBar).getByRole('button', { name: 'Remove sort Title' }));
    expect(within(cardsBar).queryByRole('button', { name: /Sort by Title/ })).toBeNull();

    // Selecting catalog entries shows a removable selection chip.
    await fireEvent.click(screen.getByRole('button', { name: 'Select Catalog entries' }));
    const pickerDialog = within(screen.getByRole('dialog', { name: 'Select Catalog entries' }));
    await fireEvent.click(pickerDialog.getByLabelText(/Arrival/));
    await fireEvent.click(pickerDialog.getByRole('button', { name: 'Close' }));
    expect(within(cardsBar).getByRole('button', { name: 'Selection: 1 entry' })).toBeTruthy();
    expect(within(cardsBar).getByText('1 movie')).toBeTruthy();

    await fireEvent.click(
      within(cardsBar).getByRole('button', { name: 'Clear catalog selection' })
    );
    expect(within(cardsBar).queryByRole('button', { name: /Selection:/ })).toBeNull();
    expect(within(cardsBar).getByText('3 movies')).toBeTruthy();

    // Switching to Table view docks the tmux-like status bar below the table viewport, with chips on the right.
    await setLayout('Table');
    const tableBar = screen.getByRole('region', { name: 'Explorer status' });
    expect(tableBar.getAttribute('data-status-bar')).toBe('table');
    const tableResults = screen.getByRole('region', { name: 'Results' });
    expect(
      Boolean(tableResults.compareDocumentPosition(tableBar) & Node.DOCUMENT_POSITION_FOLLOWING)
    ).toBe(true);
    expect(within(tableBar).getByText('3 movies')).toBeTruthy();
    expect(
      within(tableBar).getByRole('button', { name: 'Sort by Priority ascending, flip direction' })
    ).toBeTruthy();
    expect(tableBar.querySelector('[data-status-chips]')?.className).toContain('ml-auto');

    // Resetting Filters restores the preset's active filter and sort chips.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await vi.waitFor(() =>
      expect(
        within(tableBar).getByRole('button', {
          name: 'Sort by Last updated descending, flip direction'
        })
      ).toBeTruthy()
    );
    expect(within(tableBar).getByRole('button', { name: 'Tracked: Yes' })).toBeTruthy();

    // Toggling Show status bar off in Display hides the bar, keeps plain count, and persists.
    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const displayPanel = within(screen.getByRole('region', { name: 'Display settings' }));
    const toggle = displayPanel.getByRole('checkbox', { name: 'Show status bar' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Explorer status' })).toBeNull();
    expect(screen.getByText('3 movies')).toBeTruthy();
    await vi.waitFor(() =>
      expect(savedDisplays.some((display) => display.statusBar === false)).toBe(true)
    );

    // Toggling back on restores the status bar.
    await fireEvent.click(toggle);
    expect(screen.getByRole('region', { name: 'Explorer status' })).toBeTruthy();
  });

  it('hosts Grouping and leading "The" title handling inside Filters', async () => {
    const items = [
      makeLibraryEntry({ title: 'Arrival', year: 2016 }),
      makeLibraryEntry({ title: 'The Matrix', year: 1999 }),
      makeLibraryEntry({ title: 'Zodiac', year: 2007 })
    ];

    const savedQueries: Array<Record<string, unknown>> = [];
    renderDashboard(items, undefined, undefined, (path, init) => {
      if (path === '/api/explorers' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          working: { query: Record<string, unknown> };
        };
        savedQueries.push(body.working.query);
      }
      return undefined;
    });

    await screen.findByText('3 movies');

    // No standalone Groups button in the Explorer toolbar; grouping controls live inside Filters.
    expect(screen.queryByRole('button', { name: /^Groups/ })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add grouping' }));

    const results = screen.getByRole('region', { name: 'Results' });
    // Default grouping field is Title with Initial bucket, and leading "The" moves to suffix by default.
    expect(within(results).getByRole('button', { name: 'Collapse M, 1 entries' })).toBeTruthy();
    expect(within(results).queryByRole('button', { name: 'Collapse T, 1 entries' })).toBeNull();

    // Toggling the Filters Sort option off restores raw "T" grouping and persists.
    const leadingTheToggle = screen.getByRole('checkbox', {
      name: 'Ignore leading "The" (treat "The Title" as "Title, The")'
    });
    expect(leadingTheToggle.getAttribute('aria-checked')).toBe('true');

    await fireEvent.click(leadingTheToggle);
    expect(leadingTheToggle.getAttribute('aria-checked')).toBe('false');
    expect(within(results).getByRole('button', { name: 'Collapse T, 1 entries' })).toBeTruthy();
    expect(within(results).queryByRole('button', { name: 'Collapse M, 1 entries' })).toBeNull();
    await vi.waitFor(() =>
      expect(savedQueries.some((query) => query.moveLeadingThe === false)).toBe(true)
    );
  });

  it('manages display-level table columns and card fields separately from global field availability', async () => {
    const alpha = makeLibraryEntry(
      {
        title: 'Arrival',
        year: 2016,
        metadata: { runtime: 116 }
      },
      {
        status: 'completed',
        rating: 9,
        tags: ['sci-fi']
      }
    );
    const beta = makeLibraryEntry(
      {
        title: 'Blade Runner',
        year: 1982,
        metadata: { runtime: 117 }
      },
      {
        status: 'backlog',
        rating: 6,
        tags: ['noir']
      }
    );
    renderDashboard([alpha, beta]);

    await screen.findByText('2 movies');
    await setLayout('Table');
    const displayPanel = within(screen.getByRole('region', { name: 'Display settings' }));
    expect(displayPanel.queryByRole('button', { name: 'Configure fields' })).toBeNull();

    const columnHeaders = () =>
      within(screen.getByRole('table'))
        .getAllByRole('columnheader')
        .map((header) => header.getAttribute('aria-label') ?? header.textContent?.trim() ?? '');
    const rowTitles = () =>
      within(screen.getByRole('table'))
        .getAllByRole('button', { name: /^Open / })
        .map((button) => button.getAttribute('aria-label'));

    expect(columnHeaders()[0]).toBe('Title');
    expect(columnHeaders()).toContain('Status');
    expect(columnHeaders()).toContain('Rating');
    expect(columnHeaders()).not.toContain('Runtime');

    // Removing columns in the Display panel hides them for this Display without disabling them globally.
    const visibleColumns = within(displayPanel.getByRole('list', { name: 'Visible columns' }));
    await fireEvent.click(visibleColumns.getByRole('button', { name: 'Remove Tags' }));
    expect(columnHeaders()).not.toContain('Tags');

    // Reordering moves Status down in the rendered table while keeping Title pinned first.
    const statusIndexBefore = columnHeaders().indexOf('Status');
    await fireEvent.click(visibleColumns.getByRole('button', { name: 'Move Status down' }));
    expect(columnHeaders().indexOf('Status')).toBe(statusIndexBefore + 1);

    // Table headers do not expose legacy <details> menus; removing Rating hides only the column.
    const ratingHeader = within(screen.getByRole('table')).getByRole('columnheader', {
      name: 'Rating'
    });
    expect(ratingHeader.querySelector('details')).toBeNull();
    await fireEvent.click(visibleColumns.getByRole('button', { name: 'Remove Rating' }));
    expect(columnHeaders()).not.toContain('Rating');
    expect(
      fetchSpy.mock.calls.some(
        ([path, init]) => path === '/api/explorers/fields' && init?.method === 'PUT'
      )
    ).toBe(false);

    // Non-displayed fields that remain globally enabled can still be sorted and filtered by.
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'rating' } });
    expect(rowTitles()).toEqual(['Open Arrival', 'Open Blade Runner']);
    await fireEvent.change(screen.getByLabelText('Direction'), { target: { value: 'asc' } });
    expect(rowTitles()).toEqual(['Open Blade Runner', 'Open Arrival']);
    await fireEvent.change(screen.getByLabelText('Filter by tags'), {
      target: { value: 'sci-fi' }
    });
    expect(rowTitles()).toEqual(['Open Arrival']);
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: '' } });

    // Display picker is strictly scoped to globally enabled fields (no Enable & add mutation).
    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const reopenedDisplay = within(screen.getByRole('region', { name: 'Display settings' }));
    await fireEvent.click(reopenedDisplay.getByRole('button', { name: 'Add column' }));
    const addPopover = within(reopenedDisplay.getByRole('group', { name: 'Add column' }));
    await fireEvent.input(addPopover.getByLabelText('Search columns'), {
      target: { value: 'Runtime' }
    });
    expect(addPopover.queryByRole('button', { name: /Runtime/ })).toBeNull();
    expect(addPopover.getByText('No matching fields.')).toBeTruthy();

    // Enabling a field in global Explorer fields adds it to the scope of Filters and Display pickers.
    await fireEvent.click(addPopover.getByRole('button', { name: 'Manage available fields…' }));
    let globalDialog = within(await screen.findByRole('dialog', { name: 'Explorer fields' }));
    await fireEvent.click(globalDialog.getByRole('checkbox', { name: 'Runtime' }));
    await fireEvent.click(globalDialog.getByRole('button', { name: 'Close' }));

    // Custom table columns stay unchanged, while the newly enabled field is immediately sortable/filterable.
    expect(columnHeaders()).not.toContain('Runtime');
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Sort field'), {
      target: { value: 'catalog.metadata.runtime' }
    });
    expect(rowTitles()).toEqual(['Open Blade Runner', 'Open Arrival']);

    // The globally enabled field is now available in the Display panel's Add column picker.
    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const displayAfterGlobal = within(screen.getByRole('region', { name: 'Display settings' }));
    await fireEvent.click(displayAfterGlobal.getByRole('button', { name: 'Add column' }));
    const enabledPopover = within(displayAfterGlobal.getByRole('group', { name: 'Add column' }));
    await fireEvent.input(enabledPopover.getByLabelText('Search columns'), {
      target: { value: 'Runtime' }
    });
    await fireEvent.click(enabledPopover.getByRole('button', { name: 'Runtime' }));
    expect(columnHeaders()).toContain('Runtime');
    expect(within(screen.getByRole('table')).getByRole('cell', { name: '116 min' })).toBeTruthy();

    // Disabling a field globally hides it at render time without deleting it or exposing global enable inside Display.
    globalDialog = await openFields();
    await fireEvent.click(globalDialog.getByRole('checkbox', { name: 'Runtime' }));
    await fireEvent.click(globalDialog.getByRole('button', { name: 'Close' }));

    expect(columnHeaders()).not.toContain('Runtime');
    const updatedList = within(displayAfterGlobal.getByRole('list', { name: 'Visible columns' }));
    expect(updatedList.getByText('Disabled globally')).toBeTruthy();
    expect(updatedList.queryByRole('button', { name: 'Enable Runtime globally' })).toBeNull();

    // Re-enabling globally restores the column in its original position.
    globalDialog = await openFields();
    await fireEvent.click(globalDialog.getByRole('checkbox', { name: 'Runtime' }));
    await fireEvent.click(globalDialog.getByRole('button', { name: 'Close' }));
    expect(columnHeaders()).toContain('Runtime');

    // Switching to Cards uses independent card field settings; Title only still sorts & filters by non-displayed fields.
    await setLayout('Cards');
    const cardsDisplay = within(screen.getByRole('region', { name: 'Display settings' }));
    await fireEvent.click(cardsDisplay.getByRole('button', { name: 'Title only' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Sort field'), { target: { value: 'rating' } });
    expect(
      within(screen.getByRole('region', { name: 'Results' }))
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent?.trim())
    ).toEqual(['Arrival', 'Blade Runner']);
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: 'noir' } });
    expect(
      within(screen.getByRole('region', { name: 'Results' }))
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent?.trim())
    ).toEqual(['Blade Runner']);
    await fireEvent.change(screen.getByLabelText('Filter by tags'), { target: { value: '' } });

    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const cardsDisplayAgain = within(screen.getByRole('region', { name: 'Display settings' }));
    await fireEvent.click(cardsDisplayAgain.getByRole('button', { name: 'Add field' }));
    const cardPopover = within(cardsDisplayAgain.getByRole('group', { name: 'Add field' }));
    await fireEvent.click(cardPopover.getByRole('button', { name: 'Tags' }));
    const results = within(screen.getByRole('region', { name: 'Results' }));
    expect(results.getByText('sci-fi')).toBeTruthy();

    // Switching back to Table preserves the curated Table column list.
    await setLayout('Table');
    expect(columnHeaders()).toContain('Runtime');
    expect(columnHeaders()).not.toContain('Tags');

    // Resetting columns returns to automatic defaults.
    await fireEvent.click(
      within(screen.getByRole('region', { name: 'Display settings' })).getByRole('button', {
        name: 'Use default'
      })
    );
    expect(columnHeaders()).toContain('Tags');
    expect(columnHeaders()).toContain('Rating');
  });

  it('exposes derived TV series counts and completion fields in global Explorer fields, table, and sorting', async () => {
    const { series, season, first, second } = await tvFixture();
    const watchedFirst = trackEntry(first, 1024);
    watchedFirst.tracking.status = 'completed';
    const movie = makeLibraryEntry(
      { title: 'Feature Film', metadata: { runtime: 100 } },
      {
        status: 'in-progress',
        progress: { format: 'movie', minutes: 80 },
        review: 'Great pacing',
        tags: ['action', 'drama'],
        history: [{ started: '2026-01-01', finished: '2026-01-02' }]
      }
    );

    renderDashboard([watchedFirst, movie], undefined, () => [
      series,
      season,
      first,
      second,
      movie.entry
    ]);

    await screen.findByText('2 entries');
    await setLayout('Table');

    // Enable Seasons, Episodes, Completion, and Has review globally.
    const fieldsDialog = await openFields();
    for (const label of ['Seasons', 'Episodes', 'Completion', 'Has review']) {
      await fireEvent.click(fieldsDialog.getByRole('checkbox', { name: label }));
    }
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));

    const table = screen.getByRole('table');
    const seriesRow = within(table).getByText(series.title).closest('tr')!;
    const movieRow = within(table).getByText(movie.entry.title).closest('tr')!;

    expect(seriesRow.querySelector('td[data-field-id="seasonCount"]')?.textContent?.trim()).toBe(
      '1'
    );
    expect(seriesRow.querySelector('td[data-field-id="episodeCount"]')?.textContent?.trim()).toBe(
      '2'
    );
    expect(seriesRow.querySelector('td[data-field-id="completion"]')?.textContent?.trim()).toBe(
      '50%'
    );
    expect(movieRow.querySelector('td[data-field-id="seasonCount"]')?.textContent?.trim()).toBe(
      '—'
    );
    expect(movieRow.querySelector('td[data-field-id="completion"]')?.textContent?.trim()).toBe(
      '80%'
    );
    expect(movieRow.querySelector('td[data-field-id="hasReview"]')?.textContent?.trim()).toBe(
      'Yes'
    );

    // Sort by Completion descending puts Movie (80%) ahead of Episode-only Series (50%).
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.change(screen.getByLabelText('Sort field'), {
      target: { value: 'completion' }
    });
    const ordered = within(screen.getByRole('table'))
      .getAllByRole('button', { name: /^Open / })
      .map((button) => button.getAttribute('aria-label'));
    expect(ordered).toEqual(['Open Feature Film', `Open ${series.title}`]);
  });

  it('supports resizing, drag-reordering, sorting, and filtering directly from table headers', async () => {
    const items = [
      makeLibraryEntry({ title: 'Zulu', year: 2010 }, { status: 'completed', rating: 6 }),
      makeLibraryEntry({ title: 'Alpha', year: 2020 }, { status: 'backlog', rating: 10 }),
      makeLibraryEntry({ title: 'Middle', year: 2015 }, { status: 'completed', rating: 10 })
    ];
    renderDashboard(items);

    await screen.findByText('3 movies');
    await setLayout('Table');

    const table = screen.getByRole('table');
    const rowTitles = () =>
      within(table)
        .getAllByRole('button', { name: /^Open / })
        .map((button) => button.getAttribute('aria-label'));
    const headers = () =>
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.getAttribute('aria-label') ?? header.textContent?.trim() ?? '');

    // 1. Click header cycles sort (default -> flipped -> cleared); Shift+click adds secondary sort.
    await fireEvent.click(within(table).getByRole('button', { name: 'Sort by Title' }));
    expect(rowTitles()).toEqual(['Open Alpha', 'Open Middle', 'Open Zulu']);
    expect(
      within(table).getByRole('columnheader', { name: 'Title' }).getAttribute('aria-sort')
    ).toBe('ascending');

    await fireEvent.click(
      within(table).getByRole('button', { name: 'Sort by Title, currently ascending' })
    );
    expect(rowTitles()).toEqual(['Open Zulu', 'Open Middle', 'Open Alpha']);
    expect(
      within(table).getByRole('columnheader', { name: 'Title' }).getAttribute('aria-sort')
    ).toBe('descending');

    await fireEvent.click(within(table).getByRole('button', { name: 'Sort by Rating' }));
    await fireEvent.click(within(table).getByRole('button', { name: 'Sort by Title' }), {
      shiftKey: true
    });
    expect(rowTitles()).toEqual(['Open Alpha', 'Open Middle', 'Open Zulu']);

    // 2. Column three-dot menu filters and clears directly from the column header.
    await fireEvent.click(within(table).getByRole('button', { name: 'Column options for Status' }));
    const filterDialog = within(screen.getByRole('dialog', { name: 'Column options for Status' }));
    await fireEvent.change(filterDialog.getByLabelText('Value'), {
      target: { value: 'completed' }
    });
    await fireEvent.click(filterDialog.getByRole('button', { name: 'Apply filter' }));
    expect(rowTitles()).toEqual(['Open Middle', 'Open Zulu']);

    await fireEvent.click(within(table).getByRole('button', { name: 'Column options for Status' }));
    const clearDialog = within(screen.getByRole('dialog', { name: 'Column options for Status' }));
    await fireEvent.click(clearDialog.getByRole('button', { name: 'Clear filter' }));
    expect(rowTitles()).toHaveLength(3);

    // 3. Edge resize handle resizes column width, double-click fits to contents, and menu resets width.
    const titleHeader = within(table).getByRole('columnheader', { name: 'Title' });
    vi.spyOn(titleHeader, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 200,
      width: 200,
      top: 0,
      bottom: 40,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({})
    } as DOMRect);
    const titleResize = within(table).getByRole('separator', { name: 'Resize Title column' });
    await fireEvent.pointerDown(titleResize, { button: 0, clientX: 200 });
    await fireEvent.pointerMove(window, { clientX: 320 });
    await fireEvent.pointerUp(window, { clientX: 320 });
    expect(table.style.getPropertyValue('--table-columns')).toContain('320px');
    expect(
      within(screen.getByRole('region', { name: 'Display settings' })).getByRole('button', {
        name: 'Reset column widths (1)'
      })
    ).toBeTruthy();

    await fireEvent.dblClick(titleResize);
    expect(table.style.getPropertyValue('--table-columns')).toMatch(/^\d+px /);

    await fireEvent.click(within(table).getByRole('button', { name: 'Column options for Title' }));
    const titleMenu = within(screen.getByRole('dialog', { name: 'Column options for Title' }));
    await fireEvent.click(titleMenu.getByRole('button', { name: 'Reset width' }));
    expect(table.style.getPropertyValue('--table-columns')).toContain('minmax(200px, 2fr)');

    // 4. Dragging a non-title column header reorders in both directions even while translated with the pointer.
    const spyHeaderRects = () => {
      const nodes = within(table).getAllByRole('columnheader');
      nodes.forEach((node, index) => {
        vi.spyOn(node, 'getBoundingClientRect').mockImplementation(() => {
          const dx = Number.parseFloat(node.style.translate || '0') || 0;
          return {
            left: index * 150 + dx,
            right: (index + 1) * 150 + dx,
            width: 150,
            top: 0,
            bottom: 40,
            height: 40,
            x: index * 150 + dx,
            y: 0,
            toJSON: () => ({})
          } as DOMRect;
        });
      });
    };
    spyHeaderRects();
    const beforeOrder = headers();
    const statusHeader = within(table).getByRole('columnheader', { name: 'Status' });
    const statusIdx = beforeOrder.indexOf('Status');
    const targetIdx = beforeOrder.indexOf('Rating');
    expect(statusIdx).toBeGreaterThan(0);
    expect(targetIdx).toBeGreaterThan(statusIdx);

    // Drag right (Status past Rating)
    await fireEvent.pointerDown(statusHeader, { button: 0, clientX: statusIdx * 150 + 50 });
    await fireEvent.pointerMove(window, { clientX: targetIdx * 150 + 120 });
    await fireEvent.pointerUp(window, { clientX: targetIdx * 150 + 120 });

    const afterRight = headers();
    expect(afterRight[0]).toBe('Title');
    expect(afterRight.indexOf('Status')).toBe(afterRight.indexOf('Rating') + 1);

    // Drag left (Status back before Rating)
    spyHeaderRects();
    const statusMovedHeader = within(table).getByRole('columnheader', { name: 'Status' });
    const movedStatusIdx = afterRight.indexOf('Status');
    const ratingIdx = afterRight.indexOf('Rating');
    await fireEvent.pointerDown(statusMovedHeader, {
      button: 0,
      clientX: movedStatusIdx * 150 + 50
    });
    await fireEvent.pointerMove(window, { clientX: ratingIdx * 150 + 20 });
    await fireEvent.pointerUp(window, { clientX: ratingIdx * 150 + 20 });

    const afterLeft = headers();
    expect(afterLeft.indexOf('Status')).toBe(afterLeft.indexOf('Rating') - 1);
  });

  it('supports global field aliases, heading menus, presentation controls, pinning, density, thumbnails, and table reset', async () => {
    const movie = makeLibraryEntry(
      {
        title: 'Pinning Feature Film With A Long Title',
        year: 2024,
        poster: 'https://image.tmdb.org/t/p/w500/pinning.jpg'
      },
      { status: 'completed', rating: 8, priority: 'high', tags: ['sci-fi', 'classic'] }
    );
    renderDashboard([movie]);

    await screen.findByText('1 movie');
    await setLayout('Table');
    const displayRegion = screen.getByRole('region', { name: 'Display settings' });
    const displayPanel = within(displayRegion);
    const table = screen.getByRole('table');

    // Columns <details> starts collapsed with a live visible/pinned summary.
    const columnsDetails = displayRegion.querySelector('details');
    expect(columnsDetails).not.toBeNull();
    expect(columnsDetails?.open).toBe(false);
    expect(columnsDetails?.querySelector('summary')?.textContent).toContain('Columns ·');
    expect(columnsDetails?.querySelector('summary')?.textContent).toContain('1 pinned');

    // Density and thumbnails update table attributes and render posters without changing card settings.
    expect(table.getAttribute('data-density')).toBe('comfortable');
    expect(table.querySelector('.table-thumb')).toBeNull();
    const densityGroup = within(displayPanel.getByRole('group', { name: 'Table density' }));
    await fireEvent.click(densityGroup.getByRole('button', { name: 'Compact' }));
    expect(table.getAttribute('data-density')).toBe('compact');
    await fireEvent.click(displayPanel.getByLabelText('Show thumbnails'));
    expect(table.querySelector('.table-thumb .poster')).not.toBeNull();

    // Edit global alias in Explorer fields modal (not per-Explorer column menu).
    let fieldsDialog = await openFields();
    const ratingAliasInput = fieldsDialog.getByLabelText('Alias for Rating');
    await fireEvent.input(ratingAliasInput, { target: { value: 'Score' } });
    await fireEvent.blur(ratingAliasInput);
    expect(fieldsDialog.getByText(/1 aliased/)).toBeTruthy();
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));

    // Rating heading menu hides incompatible text-overflow controls and per-column alias input, while exposing alignment and pinning.
    await fireEvent.click(within(table).getByRole('button', { name: 'Column options for Score' }));
    let menu = within(screen.getByRole('dialog', { name: 'Column options for Score' }));
    expect(menu.queryByLabelText('Heading alias')).toBeNull();
    expect(menu.queryByLabelText('Wrap text')).toBeNull();
    expect(menu.queryByLabelText('Truncate')).toBeNull();
    expect(menu.getByText('Field: Rating')).toBeTruthy();
    await fireEvent.click(
      within(menu.getByRole('group', { name: 'Text alignment' })).getByRole('button', {
        name: 'Right'
      })
    );
    await fireEvent.click(
      within(menu.getByRole('group', { name: 'Pin column' })).getByRole('button', {
        name: 'Right'
      })
    );
    await fireEvent.click(menu.getByRole('button', { name: 'Close column options' }));

    // Global alias updates the table heading, alignment, and pin.
    const currentTable = () => screen.getByRole('table');
    const headers = () =>
      within(currentTable())
        .getAllByRole('columnheader')
        .map((h) => h.getAttribute('aria-label'));
    expect(headers()).toContain('Score');
    expect(headers()).not.toContain('Rating');
    expect(headers().at(-2)).toBe('Score');
    expect(headers().at(-1)).toBe('Actions');
    const scoreHeader = within(currentTable()).getByRole('columnheader', { name: 'Score' });
    expect(scoreHeader.getAttribute('data-align')).toBe('right');
    expect(scoreHeader.getAttribute('data-pin')).toBe('right');

    // Text column heading menu exposes wrap & truncate toggles and pin-left.
    await fireEvent.click(
      within(currentTable()).getByRole('button', { name: 'Column options for Status' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Status' }));
    await fireEvent.click(menu.getByLabelText('Wrap text'));
    await fireEvent.click(menu.getByLabelText('Truncate'));
    await fireEvent.click(
      within(menu.getByRole('group', { name: 'Pin column' })).getByRole('button', {
        name: 'Left'
      })
    );
    await fireEvent.click(menu.getByRole('button', { name: 'Close column options' }));

    expect(headers().slice(0, 2)).toEqual(['Title', 'Status']);
    const statusCell = currentTable().querySelector<HTMLElement>('td[data-field-id="status"]');
    expect(statusCell?.classList.contains('cell-flow-wrap')).toBe(true);
    expect(statusCell?.getAttribute('data-pin')).toBe('left');
    expect(columnsDetails?.querySelector('summary')?.textContent).toContain('3 pinned');

    // Title heading menu does not expose Hide column or Pin column buttons.
    await fireEvent.click(
      within(currentTable()).getByRole('button', { name: 'Column options for Title' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Title' }));
    expect(menu.queryByRole('button', { name: 'Hide column' })).toBeNull();
    expect(menu.queryByRole('group', { name: 'Pin column' })).toBeNull();
    await fireEvent.click(menu.getByRole('button', { name: 'Close column options' }));

    // Global alias also applies in Cards picker & Filters.
    await setLayout('Cards');
    const cardsDisplay = within(screen.getByRole('region', { name: 'Display settings' }));
    expect(cardsDisplay.queryByRole('group', { name: 'Table density' })).toBeNull();
    await fireEvent.click(cardsDisplay.getByRole('button', { name: 'Add field' }));
    const cardPicker = within(cardsDisplay.getByRole('group', { name: 'Add field' }));
    expect(cardPicker.getByRole('button', { name: 'Score' })).toBeTruthy();
    await setLayout('Table');
    expect(currentTable().getAttribute('data-density')).toBe('compact');
    expect(headers()).toContain('Score');

    // Reset table defaults clears density, thumbnails, and pins, while preserving global aliases.
    await fireEvent.click(
      within(screen.getByRole('region', { name: 'Display settings' })).getByRole('button', {
        name: 'Reset table defaults'
      })
    );
    expect(currentTable().getAttribute('data-density')).toBe('comfortable');
    expect(currentTable().querySelector('.table-thumb')).toBeNull();
    expect(headers()).toContain('Score');

    // Clearing the alias in Explorer fields restores the default field label.
    fieldsDialog = await openFields();
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Clear alias for Rating' }));
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));
    expect(headers()).toContain('Rating');
    expect(headers()).not.toContain('Score');
  });

  it('applies global field aliases across multiple Explorers and exposes default labels without blacklisted reference fields', async () => {
    const movie = makeLibraryEntry(
      {
        title: 'Global Alias Film',
        year: 2024,
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '550' }]
      },
      { status: 'completed', rating: 9 }
    );
    const firstExplorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'First Table',
      position: 1024,
      working: defaultExplorerConfig(true, 'table'),
      version: 1,
      updatedAt: '2026-12-20T00:00:00.000Z'
    };
    const secondExplorer: ExplorerInstance = {
      id: crypto.randomUUID(),
      name: 'Second Table',
      position: 2048,
      working: defaultExplorerConfig(true, 'table'),
      version: 1,
      updatedAt: '2026-12-20T00:00:00.000Z'
    };
    renderDashboard([movie], undefined, undefined, (path) => {
      if (path === '/api/explorers/layout') {
        return Response.json({ revision: 1, explorers: [firstExplorer, secondExplorer] });
      }
      return undefined;
    });

    await screen.findAllByRole('table');

    // Explorer fields modal shows sane default labels and omits blacklisted reference fields.
    const fieldsDialog = await openFields();
    expect(fieldsDialog.queryByRole('checkbox', { name: /References provider/i })).toBeNull();
    expect(fieldsDialog.queryByRole('checkbox', { name: /References media/i })).toBeNull();
    expect(fieldsDialog.getByRole('checkbox', { name: 'Upstream reference' })).toBeTruthy();
    await fireEvent.click(fieldsDialog.getByRole('checkbox', { name: 'Upstream reference' }));

    // Setting an alias updates both Explorers at once.
    const priorityAlias = fieldsDialog.getByLabelText('Alias for Priority');
    await fireEvent.input(priorityAlias, { target: { value: 'Urgency' } });
    await fireEvent.keyDown(priorityAlias, { key: 'Enter' });
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));

    const tables = screen.getAllByRole('table');
    expect(tables).toHaveLength(2);
    for (const t of tables) {
      const colNames = within(t)
        .getAllByRole('columnheader')
        .map((h) => h.getAttribute('aria-label'));
      expect(colNames).toContain('Urgency');
      expect(colNames).not.toContain('Priority');
      expect(colNames).toContain('Upstream reference');
    }

    // Reset fields in Explorer fields restores both visibility and aliases across all Explorers.
    const resetDialog = await openFields();
    await fireEvent.click(resetDialog.getByRole('button', { name: 'Reset fields' }));
    await fireEvent.click(resetDialog.getByRole('button', { name: 'Close' }));
    for (const t of screen.getAllByRole('table')) {
      const colNames = within(t)
        .getAllByRole('columnheader')
        .map((h) => h.getAttribute('aria-label'));
      expect(colNames).toContain('Priority');
      expect(colNames).not.toContain('Urgency');
      expect(colNames).not.toContain('Upstream reference');
    }
  });

  it('keeps inapplicable progress columns read-only per entry format and completed runtime bound', async () => {
    const activeMovie = makeLibraryEntry(
      { title: 'Fellowship', metadata: { runtime: 178 } },
      { status: 'in-progress', progress: { format: 'movie', minutes: 45 } }
    );
    const doneMovie = makeLibraryEntry(
      { title: 'Dune', metadata: { runtime: 155 } },
      { status: 'completed', progress: { format: 'movie', minutes: 155 } }
    );
    const seriesEntry: CatalogEntry = {
      id: crypto.randomUUID(),
      title: 'Andor',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      format: 'series',
      metadata: {}
    };
    const seriesItem = trackEntry(seriesEntry, 1024);
    const volumeEntry: CatalogEntry = {
      id: crypto.randomUUID(),
      title: 'Volume 1',
      year: 2020,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      format: 'volume',
      metadata: { parentId: seriesEntry.id, number: 1, pages: 240 }
    };
    const volumeItem = trackEntry(volumeEntry, 2048);

    renderDashboard([activeMovie, doneMovie, seriesItem, volumeItem], undefined, () => [
      activeMovie.entry,
      doneMovie.entry,
      seriesEntry,
      volumeEntry
    ]);

    await screen.findByText('3 entries');
    await setLayout('Table');

    const fieldsDialog = await openFields();
    for (const name of ['Progress (min)', 'Progress (pages)', 'Progress (%)']) {
      await fireEvent.click(fieldsDialog.getByRole('checkbox', { name }));
    }
    await fireEvent.click(fieldsDialog.getByRole('button', { name: 'Close' }));

    const table = screen.getByRole('table');
    const activeMovieRow = within(table).getByText('Fellowship').closest('tr')!;
    const doneMovieRow = within(table).getByText('Dune').closest('tr')!;
    const seriesRow = within(table).getByText('Andor').closest('tr')!;

    // In-progress movie: minutes editable; pages and % read-only.
    expect(
      within(activeMovieRow).getByRole('button', { name: 'Edit Progress (min) for Fellowship' })
    ).toBeTruthy();
    expect(within(activeMovieRow).queryByRole('button', { name: /Progress \(pages\)/ })).toBeNull();
    expect(within(activeMovieRow).queryByRole('button', { name: /Progress \(%\)/ })).toBeNull();
    expect(
      activeMovieRow
        .querySelector('td[data-field-id="tracking.progress.pages"]')
        ?.classList.contains('cell-readonly')
    ).toBe(true);
    expect(
      activeMovieRow
        .querySelector('td[data-field-id="tracking.progress.percentage"]')
        ?.classList.contains('cell-readonly')
    ).toBe(true);

    // Completed movie with known runtime: all progress columns read-only.
    expect(within(doneMovieRow).queryByRole('button', { name: /Progress/ })).toBeNull();
    expect(
      doneMovieRow
        .querySelector('td[data-field-id="tracking.progress.minutes"]')
        ?.classList.contains('cell-readonly')
    ).toBe(true);

    // Series table cells: % editable; minutes and pages read-only.
    expect(
      within(
        seriesRow.querySelector<HTMLElement>('td[data-field-id="tracking.progress.percentage"]')!
      ).getByRole('button', { name: 'Edit Progress (%) for Andor' })
    ).toBeTruthy();
    expect(
      within(
        seriesRow.querySelector<HTMLElement>('td[data-field-id="tracking.progress.minutes"]')!
      ).queryByRole('button')
    ).toBeNull();
    expect(
      within(
        seriesRow.querySelector<HTMLElement>('td[data-field-id="tracking.progress.pages"]')!
      ).queryByRole('button')
    ).toBeNull();

    // Grouped child Volume 1: pages editable inside details, minutes/% omitted.
    const volumeControls = within(
      within(seriesRow).getByRole('group', { name: 'Edit fields for Volume 1' })
    );
    expect(
      volumeControls.getByRole('button', { name: 'Edit Progress (pages) for Volume 1' })
    ).toBeTruthy();
    expect(volumeControls.queryByRole('button', { name: /Progress \(min\)/ })).toBeNull();
    expect(volumeControls.queryByRole('button', { name: /Progress \(%\)/ })).toBeNull();
  });

  it('groups from table column heading menus with compatible buckets and restores keyboard focus', async () => {
    const movies = [
      makeLibraryEntry(
        { title: 'Alpha Film', year: 2024 },
        { status: 'completed', rating: 9, favourite: true }
      ),
      makeLibraryEntry({ title: 'Beta Film', year: 2023 }, { status: 'completed', rating: 4 }),
      makeLibraryEntry({ title: 'Gamma Film', year: 2022 }, { status: 'backlog', rating: 8 })
    ];
    renderDashboard(movies);

    await screen.findByText('3 movies');
    await setLayout('Table');

    const getTable = () => screen.getAllByRole('table')[0];

    // Right-click on column header opens the menu and Escape restores focus to its trigger button.
    const statusHeader = within(getTable()).getByRole('columnheader', { name: 'Status' });
    await fireEvent.contextMenu(statusHeader);
    const menuEl = screen.getByRole('dialog', { name: 'Column options for Status' });
    expect(menuEl.contains(document.activeElement)).toBe(true);
    await fireEvent.keyDown(menuEl, { key: 'Escape' });
    await vi.waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Column options for Status' })).toBeNull();
      expect(document.activeElement).toBe(
        within(getTable()).getByRole('button', { name: 'Column options for Status' })
      );
    });

    // Primary grouping from Status heading menu transitions to grouped tables and restores focus.
    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Status' })
    );
    let menu = within(screen.getByRole('dialog', { name: 'Column options for Status' }));
    await fireEvent.click(menu.getByRole('button', { name: 'Group by Status' }));
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Collapse Watched, 2 entries' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Collapse Backlog, 1 entries' })).toBeTruthy();
      expect(document.activeElement).toBe(
        within(getTable()).getByRole('button', { name: 'Column options for Status' })
      );
    });
    expect(getTable().querySelector('th[data-col-id="status"] .th-group-icon')).not.toBeNull();

    // Subgroup on numeric Rating column exposes numeric buckets and band width without string/date buckets.
    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Rating' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Rating' }));
    await fireEvent.click(menu.getByRole('button', { name: 'Add as subgroup' }));
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(
        within(getTable()).getByRole('button', { name: 'Column options for Rating' })
      );
    });

    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Rating' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Rating' }));
    expect(menu.getByText('Level 2')).toBeTruthy();
    const bucketSelect = menu.getByLabelText('Group by') as HTMLSelectElement;
    expect(Array.from(bucketSelect.options).map((opt) => opt.value)).toEqual([
      'exact',
      'decade',
      'width'
    ]);
    await fireEvent.change(bucketSelect, { target: { value: 'width' } });
    const widthInput = menu.getByLabelText('Band width') as HTMLInputElement;
    await fireEvent.input(widthInput, { target: { value: '5' } });
    await fireEvent.change(widthInput, { target: { value: '5' } });
    await fireEvent.click(
      within(menu.getByRole('group', { name: 'Group direction' })).getByRole('button', {
        name: 'Descending'
      })
    );
    await fireEvent.click(menu.getByRole('button', { name: 'Clear grouping' }));

    // Clear Status grouping returns to flat table, and boolean Favourite hides bucket options.
    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Status' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Status' }));
    await fireEvent.click(menu.getByRole('button', { name: 'Clear grouping' }));
    await vi.waitFor(() => {
      expect(screen.queryByRole('button', { name: /Collapse Watched/ })).toBeNull();
    });

    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Favourite' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Favourite' }));
    await fireEvent.click(menu.getByRole('button', { name: 'Group by Favourite' }));
    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Favourite' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Favourite' }));
    expect(menu.queryByLabelText('Group by')).toBeNull();
    await fireEvent.click(menu.getByRole('button', { name: 'Clear grouping' }));

    // Hiding a column moves keyboard focus to the adjacent column menu button.
    const visibleBefore = within(getTable())
      .getAllByRole('columnheader')
      .map((header) => header.getAttribute('data-col-id'));
    const ratingIndex = visibleBefore.indexOf('rating');
    const expectedNextId =
      visibleBefore[ratingIndex + 1] ?? visibleBefore[ratingIndex - 1] ?? 'title';
    await fireEvent.click(
      within(getTable()).getByRole('button', { name: 'Column options for Rating' })
    );
    menu = within(screen.getByRole('dialog', { name: 'Column options for Rating' }));
    await fireEvent.click(menu.getByRole('button', { name: 'Hide column' }));
    await vi.waitFor(() => {
      expect(within(getTable()).queryByRole('columnheader', { name: 'Rating' })).toBeNull();
      expect(document.activeElement).toBe(
        getTable().querySelector(`th[data-col-id="${expectedNextId}"] .th-menu`)
      );
    });
  });

  it('animates moved, added, and hidden table columns and skips animation when reduced motion is enabled', () => {
    const viewport = document.createElement('div');
    const table = document.createElement('table');
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    const headerRow = document.createElement('tr');
    const bodyRow = document.createElement('tr');
    thead.append(headerRow);
    tbody.append(bodyRow);
    table.append(thead, tbody);
    viewport.append(table);

    const mockRect = (left: number, width = 120, height = 40): DOMRect =>
      ({
        left,
        right: left + width,
        width,
        top: 0,
        bottom: height,
        height,
        x: left,
        y: 0,
        toJSON: () => ({})
      }) as DOMRect;
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(mockRect(0, 800, 300));
    vi.spyOn(table, 'getBoundingClientRect').mockReturnValue(mockRect(0, 800, 200));

    const makeCol = (id: string, left: number) => {
      const th = document.createElement('th');
      th.dataset.colId = id;
      const td = document.createElement('td');
      td.dataset.fieldId = id;
      const thAnimate = vi.fn(() => ({ onfinish: null, oncancel: null }) as unknown as Animation);
      const tdAnimate = vi.fn(() => ({ onfinish: null, oncancel: null }) as unknown as Animation);
      th.animate = thAnimate;
      td.animate = tdAnimate;
      vi.spyOn(th, 'getBoundingClientRect').mockReturnValue(mockRect(left, 120, 36));
      headerRow.append(th);
      bodyRow.append(td);
      return { th, td, thAnimate, tdAnimate };
    };

    const title = makeCol('title', 0);
    const status = makeCol('status', 120);
    const tag = makeCol('tag', 240);

    const snapshot = snapshotTableColumns(
      viewport,
      ['title', 'status', 'tag'],
      ['title', 'rating', 'status']
    );
    expect(snapshot?.ghosts).toHaveLength(1);

    // Simulate DOM after removing `tag`, shifting `status` right, and adding `rating`.
    tag.th.remove();
    tag.td.remove();
    const rating = makeCol('rating', 120);
    vi.spyOn(status.th, 'getBoundingClientRect').mockReturnValue(mockRect(240, 120, 36));

    playTableColumnTransition(viewport, snapshot);
    expect(title.thAnimate).not.toHaveBeenCalled();
    expect(status.thAnimate).toHaveBeenCalledWith(
      [{ translate: '-120px 0px' }, { translate: '0px 0px' }],
      expect.objectContaining({ duration: 175 })
    );
    expect(status.tdAnimate).toHaveBeenCalledWith(
      [{ translate: '-120px 0px' }, { translate: '0px 0px' }],
      expect.objectContaining({ duration: 175 })
    );
    expect(rating.thAnimate).toHaveBeenCalledWith(
      [
        { opacity: 0, translate: '8px 0px' },
        { opacity: 1, translate: '0px 0px' }
      ],
      expect.objectContaining({ duration: 155 })
    );

    const originalMatchMedia = window.matchMedia;
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    expect(snapshotTableColumns(viewport, ['title'], ['title', 'status'])).toBeNull();
    vi.stubGlobal('matchMedia', originalMatchMedia);
  });
});

describe('+page.svelte session recovery', () => {
  let fetchSpy: ReturnType<typeof vi.fn<typeof fetch>>;

  beforeEach(() => {
    fetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchSpy);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('recovers from an unreachable session service on Retry', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('Offline'));

    render(Page);

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('Connect to the server to sign in.');
    expect(screen.queryByRole('heading', { name: 'My library' })).toBeNull();

    const freshSession = makeSession(`recovered-${crypto.randomUUID()}`);
    fetchSpy.mockImplementation(async (input) => {
      if (String(input) === '/api/session') return Response.json(freshSession);
      return Response.json([]);
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'My library' })).toBeTruthy();
    await vi.waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith('/api/tracking', expect.anything())
    );
  });
});
