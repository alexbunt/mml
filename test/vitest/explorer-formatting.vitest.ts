import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AccountDialog from '../../src/lib/AccountDialog.svelte';
import Editor from '../../src/lib/Editor.svelte';
import MediaExplorer from '../../src/lib/MediaExplorer.svelte';
import SharedMetadata from '../../src/lib/SharedMetadata.svelte';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  prepareExplorer,
  type ExplorerFormatting,
  type ExplorerInstance
} from '../../src/lib/explorer';
import { ExplorerController } from '../../src/lib/explorer-store.svelte';
import { ExplorerPresets } from '../../src/lib/explorer-presets.svelte';
import type { CustomFieldDefinition } from '../../src/lib/custom-fields';
import { Library } from '../../src/lib/library.svelte';
import { tagColor } from '../../src/lib/tag-colors';
import { makeLibraryEntry } from './fixtures';

const activeControllers: ExplorerController[] = [];

afterEach(() => {
  for (const controller of activeControllers.splice(0)) controller.destroy();
  cleanup();
  vi.restoreAllMocks();
});

const checkboxField: Extract<CustomFieldDefinition, { type: 'checkbox' }> = {
  id: '00000000-0000-4000-8000-000000000101',
  label: 'Watched in IMAX',
  type: 'checkbox',
  mediaTypes: ['movie'],
  version: 0
};

const choiceField: Extract<CustomFieldDefinition, { type: 'single-choice' }> = {
  id: '00000000-0000-4000-8000-000000000102',
  label: 'Mood',
  type: 'single-choice',
  options: [
    { id: '00000000-0000-4000-8000-000000000201', label: 'Cozy' },
    { id: '00000000-0000-4000-8000-000000000202', label: 'Intense' }
  ],
  mediaTypes: ['movie'],
  version: 0
};

async function makeExplorerHarness(options?: {
  formatting?: ExplorerFormatting;
  layout?: 'table' | 'cards';
  columns?: string[];
  cardFields?: string[];
  customDefinitions?: CustomFieldDefinition[];
  people?: string[];
}) {
  const movie = makeLibraryEntry(
    {
      title: 'Dune',
      year: 2021,
      classifications: ['Sci-Fi', 'Adventure', 'Drama', 'Epic'],
      references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '438631' }],
      metadata: { runtime: 155 }
    },
    {
      status: 'in-progress',
      priority: 'high',
      rating: 7.5,
      favourite: true,
      review: 'Monumental scale and sound.',
      tags: ['desert', 'imax'],
      progress: { format: 'movie', minutes: 78 },
      updatedAt: '2026-12-27T10:00:00.000Z'
    }
  );

  const customDefs = options?.customDefinitions ?? [checkboxField, choiceField];
  const filterPresetId = crypto.randomUUID();
  const displayPresetId = crypto.randomUUID();
  const displayConfig = defaultExplorerDisplayConfig(options?.layout ?? 'table');
  if (options?.columns) displayConfig.tableSettings.columns = options.columns;
  if (options?.cardFields) displayConfig.cardSettings.fields = options.cardFields;
  if (options?.formatting) displayConfig.formatting = options.formatting;

  const instance: ExplorerInstance = {
    id: crypto.randomUUID(),
    name: 'Library',
    position: 1024,
    working: {
      ...defaultExplorerConfig(true, options?.layout ?? 'table'),
      display: displayConfig,
      appliedPresetId: filterPresetId,
      appliedDisplayPresetId: displayPresetId
    },
    version: 1,
    updatedAt: '2026-12-30T10:00:00.000Z'
  };

  const library = new Library('user-fmt');
  library.catalog = [movie.entry];
  library.sharedMetadata = {
    [movie.entry.id]: { people: options?.people ?? [], companies: [], franchises: [] }
  };
  library.rows = [{ entryId: movie.entry.id, tracking: movie.tracking }];
  library.customDefinitions = customDefs;
  library.customValueRecords = [
    {
      entryId: movie.entry.id,
      fieldId: choiceField.id,
      value: choiceField.options[0].id,
      version: 0
    }
  ];

  vi.spyOn(library, 'refresh').mockResolvedValue(undefined);
  const requestSpy = vi.spyOn(library, 'request').mockImplementation(async (path, init) => {
    if (path === 'tracking' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      return Response.json({
        entry: movie.entry,
        tracking: { ...body, version: body.version + 1 }
      });
    }
    if (path === 'custom-fields' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body));
      return Response.json({
        value: {
          entryId: body.entryId,
          fieldId: body.fieldId,
          value: body.value,
          version: (body.expectedVersion ?? -1) + 1
        }
      });
    }
    if (path === 'explorers/presets?kind=filter') {
      return Response.json({
        kind: 'filter',
        revision: 1,
        defaultId: filterPresetId,
        presets: [{ id: filterPresetId, title: 'Tracked', config: defaultExplorerQueryConfig() }]
      });
    }
    if (path === 'explorers/presets?kind=display') {
      return Response.json({
        kind: 'display',
        revision: 1,
        defaultId: displayPresetId,
        presets: [{ id: displayPresetId, title: 'Table', config: displayConfig }]
      });
    }
    if (path === 'explorers' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      return Response.json({
        ...instance,
        working: body.working,
        version: body.version + 1
      });
    }
    return Response.json({});
  });

  const requester = (path: string, init?: RequestInit) => library.request(path, init);
  const filterPresets = new ExplorerPresets(requester, 'filter');
  const displayPresets = new ExplorerPresets(requester, 'display');
  await Promise.all([filterPresets.refresh(), displayPresets.refresh()]);
  const controller = new ExplorerController(instance, requester, filterPresets, displayPresets);
  activeControllers.push(controller);

  const context = prepareExplorer({
    catalog: library.catalog,
    items: library.items,
    customDefinitions: library.customDefinitions,
    customValues: library.customValues,
    sharedMetadata: library.sharedMetadata
  });

  const openEditor = vi.fn();
  render(MediaExplorer, {
    props: {
      context,
      controller,
      library,
      filterPresets,
      displayPresets,
      openPresets: vi.fn(),
      seriesWithNonTvParts: new Set<string>(),
      displayStatus: () => 'In progress',
      partLabel: () => '',
      partContext: () => '',
      isEditableEntry: () => true,
      identifiableNext: () => false,
      openEditor,
      draftFor: () => movie,
      completeSeries: vi.fn()
    }
  });

  return { movie, library, controller, openEditor, request: requestSpy };
}

describe('Explorer customizable display & inline editing', () => {
  it('caps people and opens the entry from the overflow button', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 50
    } as DOMRect);
    const { movie, openEditor } = await makeExplorerHarness({
      columns: ['title', 'catalog.people'],
      people: ['Alice', 'Bob', 'Cleo', 'Dana', 'Eli'],
      formatting: { fields: { 'catalog.people': { chipOverflow: 'cap', chipLimit: 3 } } }
    });
    const cell = screen
      .getByRole('table')
      .querySelector<HTMLElement>('td[data-field-id="catalog.people"]')!;
    await waitFor(() =>
      expect(
        within(cell).getByRole('button', { name: 'Open Dune to see 2 more People' })
      ).toBeTruthy()
    );
    await fireEvent.click(
      within(cell).getByRole('button', { name: 'Open Dune to see 2 more People' })
    );
    expect(openEditor).toHaveBeenCalledWith(movie);
  });

  it('renders genres as Catppuccin Mocha chips, booleans as checkboxes, progress bars, and numeric ratings', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      width: 50
    } as DOMRect);
    const { request } = await makeExplorerHarness({
      columns: [
        'title',
        'rating',
        'catalog.classifications',
        'tracking.progress.minutes',
        'catalog.metadata.runtime',
        'tracked',
        'catalog.references.externalId',
        `custom.${checkboxField.id}`,
        `custom.${choiceField.id}`
      ],
      formatting: {
        locale: 'en-US',
        ratingStyle: 'numeric-10',
        progressStyle: 'bar-text',
        progressShowBound: true,
        durationStyle: 'hours-minutes',
        chipOverflow: 'cap',
        chipLimit: 2
      }
    });

    const table = screen.getByRole('table');

    // Numeric /10 rating.
    expect(within(table).getByText('7.5/10')).toBeTruthy();

    // Genres rendered as Catppuccin Mocha colored chips with +2 cap overflow.
    const genreCell = table.querySelector('td[data-field-id="catalog.classifications"]')!;
    await waitFor(() => expect(genreCell.textContent).toContain('+2'));
    const genreChips = [...genreCell.querySelectorAll<HTMLElement>('[data-tag-chip]')].filter(
      (chip) => !chip.closest('[aria-hidden="true"]')
    );
    expect(genreChips).toHaveLength(2);
    expect(genreChips[0].textContent?.trim()).toBe('Sci-Fi');
    expect(genreChips[0].style.getPropertyValue('--tag-color')).toBe(tagColor('Sci-Fi'));

    // Progress bar + hours-minutes bound text.
    const progressbar = within(table).getByRole('progressbar', { name: 'Progress (min)' });
    expect(progressbar.getAttribute('aria-valuenow')).toBe('50');
    expect(table.textContent).toContain('1h 18m / 2h 35m');

    // Duration formatted as hours-minutes.
    expect(
      table.querySelector('td[data-field-id="catalog.metadata.runtime"]')?.textContent?.trim()
    ).toBe('2h 35m');

    // Upstream reference rendered as clickable TMDB SVG logo link.
    const refLink = within(table).getByRole('link', { name: 'TMDB #438631' });
    expect(refLink.getAttribute('href')).toBe('https://www.themoviedb.org/movie/438631');
    expect(refLink.querySelector('svg')).toBeTruthy();

    // Built-in boolean (Tracked) renders as checkbox.
    const trackedCell = table.querySelector('td[data-field-id="tracked"]')!;
    expect(within(trackedCell as HTMLElement).getByRole('checkbox')).toBeTruthy();

    // Custom single-choice renders as a colored chip.
    const choiceCell = table.querySelector(`td[data-field-id="custom.${choiceField.id}"]`)!;
    expect(choiceCell.querySelector('[data-tag-chip]')?.textContent?.trim()).toBe('Cozy');

    // Custom checkbox saves directly in one click without entering Save/Cancel mode.
    const customCheckbox = within(table).getByRole('checkbox', {
      name: 'Edit Watched in IMAX for Dune'
    });
    await fireEvent.click(customCheckbox);
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith('custom-fields', expect.anything())
    );
  });

  it('respects read-only edit lock and renders semantic pills and badge ratings', async () => {
    await makeExplorerHarness({
      columns: ['title', 'status', 'rating'],
      formatting: { editTrigger: 'readonly', ratingStyle: 'badge' }
    });

    const table = screen.getByRole('table');
    expect(within(table).queryByRole('button', { name: 'Edit Status for Dune' })).toBeNull();
    expect(table.querySelector('[data-semantic-pill]')?.textContent?.trim()).toBe('In progress');
    expect(within(table).getByText('7.5')).toBeTruthy();
  });

  it('supports Display panel formatting controls and per-column formatting overrides', async () => {
    const { controller } = await makeExplorerHarness({
      columns: ['title', 'rating', 'recent']
    });

    await fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const displayRegion = screen.getByRole('region', { name: 'Display settings' });
    await fireEvent.change(within(displayRegion).getByLabelText('Rating style'), {
      target: { value: 'badge' }
    });
    expect(controller.working.display.formatting?.ratingStyle).toBe('badge');

    // Override per-column date style via column menu.
    await fireEvent.click(
      within(screen.getByRole('table')).getByRole('button', {
        name: 'Column options for Last updated'
      })
    );
    const colMenu = within(screen.getByRole('dialog', { name: 'Column options for Last updated' }));
    await fireEvent.change(colMenu.getByLabelText('Date style'), { target: { value: 'iso' } });
    expect(controller.working.display.formatting?.fields?.recent?.dateStyle).toBe('iso');
    expect(
      screen.getByRole('table').querySelector('td[data-field-id="recent"]')?.textContent?.trim()
    ).toBe('2026-12-27');
  });

  it('renders rich field values in Card view when custom card fields are selected', async () => {
    await makeExplorerHarness({
      layout: 'cards',
      cardFields: ['catalog.classifications', 'tracking.progress.minutes'],
      formatting: { progressStyle: 'bar-text', progressShowBound: true }
    });

    expect(screen.getByRole('progressbar', { name: 'Progress (min)' })).toBeTruthy();
    const sciFiChips = document.querySelectorAll('[data-tag-chip]');
    expect(sciFiChips.length).toBeGreaterThanOrEqual(4);
  });

  it('renders genres in SharedMetadata with Catppuccin Mocha colors', async () => {
    render(SharedMetadata, {
      entryId: 'entry-1',
      request: vi.fn(async () => Response.json({ identities: [] })),
      administrator: false,
      classifications: ['Sci-Fi', 'Noir']
    });

    const sciFi = await screen.findByText('Sci-Fi');
    expect(sciFi.style.getPropertyValue('--genre-color')).toBe(tagColor('Sci-Fi'));
  });

  it('respects Explorer formatting inside Editor modal (duration and numeric rating input)', async () => {
    const movie = makeLibraryEntry(
      { title: 'Arrival', metadata: { runtime: 116 } },
      { rating: 7.5 }
    );
    const library = new Library('user-editor-fmt');
    library.catalog = [movie.entry];
    library.rows = [{ entryId: movie.entry.id, tracking: movie.tracking }];
    vi.spyOn(library, 'request').mockResolvedValue(
      Response.json({ identities: [], definitions: [], values: [] })
    );

    render(Editor, {
      props: {
        library,
        initial: movie,
        formatting: { durationStyle: 'hours-minutes', ratingStyle: 'numeric-10' },
        close: vi.fn()
      }
    });

    expect(await screen.findByText('1h 56m')).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    const numericInput = screen.getByRole('spinbutton', { name: 'Rating' }) as HTMLInputElement;
    expect(numericInput.value).toBe('7.5');
  });

  it('disables Backlog and Queued options in Editor for a series with watched episodes', async () => {
    const seriesEntry = {
      id: '00000000-0000-4000-8000-000000000301',
      format: 'series' as const,
      title: 'Andor',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { seriesStatus: 'ongoing' as const }
    };
    const seasonEntry = {
      id: '00000000-0000-4000-8000-000000000302',
      format: 'season' as const,
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesEntry.id, number: 1, episodeCount: 1 }
    };
    const epEntry = {
      id: '00000000-0000-4000-8000-000000000303',
      format: 'episode' as const,
      title: 'Kassa',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seasonEntry.id, number: 1, runtime: 40 }
    };
    const seriesTracking = {
      entryId: seriesEntry.id,
      version: 1,
      deleted: false,
      hidden: false,
      status: 'backlog' as const,
      priority: 'normal' as const,
      rating: null,
      favourite: false,
      review: '',
      tags: [],
      progress: { format: 'series' as const, percentage: 0 },
      queueOrder: 1024,
      history: [],
      updatedAt: '2026-12-30T10:00:00.000Z'
    };
    const epTracking = {
      ...seriesTracking,
      entryId: epEntry.id,
      deleted: true,
      status: 'completed' as const,
      progress: { format: 'episode' as const, minutes: 40 }
    };
    const library = new Library('user-series-block');
    library.catalog = [seriesEntry, seasonEntry, epEntry];
    library.rows = [
      { entryId: seriesEntry.id, tracking: seriesTracking },
      { entryId: epEntry.id, tracking: epTracking }
    ];
    vi.spyOn(library, 'request').mockResolvedValue(
      Response.json({ identities: [], definitions: [], values: [] })
    );

    render(Editor, {
      props: {
        library,
        initial: { entry: seriesEntry, tracking: seriesTracking },
        close: vi.fn()
      }
    });

    await fireEvent.click(await screen.findByRole('tab', { name: 'Tracking' }));
    const select = screen.getByLabelText('Status') as HTMLSelectElement;
    expect(select.value).toBe('in-progress');
    expect((select.querySelector('option[value="backlog"]') as HTMLOptionElement).disabled).toBe(
      true
    );
    expect((select.querySelector('option[value="queued"]') as HTMLOptionElement).disabled).toBe(
      true
    );
    expect((select.querySelector('option[value="on-hold"]') as HTMLOptionElement).disabled).toBe(
      false
    );
    expect(
      screen.getByText('Unmark watched or in-progress parts to return to Backlog or Queued.')
    ).toBeTruthy();
  });

  it('keeps coloured pills and chips open in table dropdowns for status and custom single-choice', async () => {
    const { library } = await makeExplorerHarness({
      columns: ['title', 'status', 'priority', `custom.${choiceField.id}`]
    });

    const table = screen.getByRole('table');
    await fireEvent.click(within(table).getByRole('button', { name: 'Edit Status for Dune' }));
    const statusListbox = screen.getByRole('listbox', { name: 'Status for Dune' });
    expect(statusListbox.querySelectorAll('[data-semantic-pill]').length).toBe(6);
    await fireEvent.click(within(statusListbox).getByRole('option', { name: 'Queued' }));
    await vi.waitFor(() =>
      expect(library.itemFor(library.catalog[0].id)?.tracking.status).toBe('queued')
    );

    await fireEvent.click(within(table).getByRole('button', { name: 'Edit Mood for Dune' }));
    const moodListbox = screen.getByRole('listbox', { name: 'Mood for Dune' });
    const chips = moodListbox.querySelectorAll<HTMLElement>('[data-tag-chip]');
    expect(chips.length).toBe(2);
    expect(chips[0].textContent?.trim()).toBe('Cozy');
    expect(chips[1].textContent?.trim()).toBe('Intense');
  });

  it('persists site-wide display preferences in Account settings and inherits them in Explorers', async () => {
    const library = new Library('user-prefs');
    const savedBodies: unknown[] = [];
    vi.spyOn(library, 'request').mockImplementation(async (path, init) => {
      if (path === 'preferences' && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        savedBodies.push(body);
        return Response.json(body);
      }
      return Response.json({ formatting: null });
    });

    render(AccountDialog, {
      props: {
        open: true,
        session: {
          user: { id: 'user-prefs', name: 'Test', email: 'test@example.com', admin: false },
          providers: [],
          linked: [],
          emailPassword: true
        } as never,
        user: { id: 'user-prefs', name: 'Test', email: 'test@example.com', admin: false } as never,
        library
      }
    });

    const section = screen.getByRole('region', { name: 'Display and formatting' });
    await fireEvent.change(within(section).getByLabelText('Locale'), {
      target: { value: 'de-DE' }
    });
    await fireEvent.change(within(section).getByLabelText('Duration' + 's'), {
      target: { value: 'hours-minutes' }
    });

    await vi.waitFor(() =>
      expect(library.displayFormatting).toEqual({
        locale: 'de-DE',
        durationStyle: 'hours-minutes'
      })
    );
    expect(savedBodies.at(-1)).toEqual({
      formatting: { locale: 'de-DE', durationStyle: 'hours-minutes' }
    });
  });
});
