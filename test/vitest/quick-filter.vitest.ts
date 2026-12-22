import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  prepareExplorer,
  type ExplorerField,
  type ExplorerFilterPredicate,
  type ExplorerInstance,
  type ExplorerQueryConfig
} from '../../src/lib/explorer';
import { ExplorerPresets } from '../../src/lib/explorer-presets.svelte';
import ExplorerSearchInput from '../../src/lib/ExplorerSearchInput.svelte';
import { ExplorerController } from '../../src/lib/explorer-store.svelte';
import type { Library } from '../../src/lib/library.svelte';
import MediaExplorer from '../../src/lib/MediaExplorer.svelte';
import { trackEntry, type LibraryEntry, type Tracking } from '../../src/lib/tracking';

type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;

function makeLibraryEntry(
  entryOverrides: Partial<MovieEntry> = {},
  trackingOverrides: Partial<Tracking> = {}
): LibraryEntry {
  const entry: MovieEntry = {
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

function buildSampleFields(): readonly ExplorerField[] {
  const ownedEditionId = 'c0000000-0000-4000-8000-000000000001';
  const movie = makeLibraryEntry(
    {
      title: 'The Matrix',
      year: 1999,
      overview: 'A hacker discovers reality is simulated.',
      classifications: ['Sci-Fi', 'Action'],
      editions: [{ id: ownedEditionId, title: '4K Blu-ray' }]
    },
    {
      status: 'completed',
      priority: 'high',
      rating: 9.5,
      favourite: true,
      tags: ['sci-fi', 'must watch', 'classic'],
      notes: 'Great cinematography'
    }
  );
  return prepareExplorer({
    catalog: [movie.entry],
    items: [movie],
    ownedEditionIds: new Set([ownedEditionId])
  }).fields;
}

function renderControlledSearchInput(options: {
  initialValue?: string;
  fields?: readonly ExplorerField[];
  isEnabled?: (field: ExplorerField) => boolean;
  syncOnCommit?: boolean;
}) {
  const fields = options.fields ?? buildSampleFields();
  let currentValue = options.initialValue ?? '';
  const onchangeSpy = vi.fn<(value: string) => void>();
  const oncommitSpy = vi.fn<(predicates: ExplorerFilterPredicate[], remaining: string) => void>();

  const buildProps = () => ({
    value: currentValue,
    fields,
    ...(options.isEnabled ? { isEnabled: options.isEnabled } : {}),
    onchange: (next: string) => {
      currentValue = next;
      onchangeSpy(next);
      void rendered.rerender(buildProps());
    },
    oncommit: (predicates: ExplorerFilterPredicate[], remaining: string) => {
      oncommitSpy(predicates, remaining);
      if (options.syncOnCommit ?? true) {
        currentValue = remaining;
        void rendered.rerender(buildProps());
      }
    }
  });

  const rendered = render(ExplorerSearchInput, buildProps());
  const input = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search library' });

  async function typeValue(next: string, cursorPos = next.length) {
    input.focus();
    await fireEvent.focus(input);
    input.value = next;
    input.setSelectionRange(cursorPos, cursorPos);
    await fireEvent.input(input, { target: { value: next } });
    await tick();
  }

  return {
    ...rendered,
    input,
    fields,
    onchangeSpy,
    oncommitSpy,
    getValue: () => currentValue,
    typeValue
  };
}

function getCardTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('section.cards h3')).map(
    (el) => el.textContent?.trim() ?? ''
  );
}

async function renderMediaExplorer(options: {
  items: LibraryEntry[];
  catalog?: CatalogEntry[];
  ownedEditionIds?: ReadonlySet<string>;
  initialQuery?: ExplorerQueryConfig;
}) {
  const catalog = options.catalog ?? options.items.map((item) => item.entry);
  const context = prepareExplorer({
    catalog,
    items: options.items,
    ownedEditionIds: options.ownedEditionIds
  });

  const filterPresetId = crypto.randomUUID();
  const displayPresetId = crypto.randomUUID();
  const baselineQuery = defaultExplorerQueryConfig();
  let instance: ExplorerInstance = {
    id: crypto.randomUUID(),
    name: 'Library',
    position: 1024,
    working: {
      ...defaultExplorerConfig(),
      query: options.initialQuery ?? baselineQuery,
      appliedPresetId: filterPresetId,
      appliedDisplayPresetId: displayPresetId
    },
    version: 1,
    updatedAt: '2026-12-21T00:00:00.000Z'
  };

  const requester = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === 'explorers/presets?kind=filter') {
      return Response.json({
        kind: 'filter',
        revision: 1,
        defaultId: filterPresetId,
        presets: [{ id: filterPresetId, title: 'Tracked', config: baselineQuery }]
      });
    }
    if (path === 'explorers/presets?kind=display') {
      return Response.json({
        kind: 'display',
        revision: 1,
        defaultId: displayPresetId,
        presets: [
          { id: displayPresetId, title: 'Cards', config: defaultExplorerDisplayConfig('cards') }
        ]
      });
    }
    if (path === 'explorers' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body));
      instance = { ...instance, working: body.working, version: instance.version + 1 };
      return Response.json(instance);
    }
    return Response.json({});
  });

  const filterPresets = new ExplorerPresets(requester, 'filter');
  const displayPresets = new ExplorerPresets(requester, 'display');
  await Promise.all([filterPresets.refresh(), displayPresets.refresh()]);

  const controller = new ExplorerController(instance, requester, filterPresets, displayPresets);
  activeControllers.push(controller);
  const library = {
    catalog,
    canonicalIdOf: (id: string) => id,
    recordFor: () => undefined,
    draftFor: (entry: CatalogEntry) => trackEntry(entry, 0),
    saveEntryTracking: vi.fn()
  } as unknown as Library;

  const rendered = render(MediaExplorer, {
    props: {
      context,
      controller,
      library,
      filterPresets,
      displayPresets,
      openPresets: vi.fn(),
      seriesWithNonTvParts: new Set<string>(),
      displayStatus: (item) => item.tracking.status,
      partLabel: () => '',
      partContext: () => '',
      isEditableEntry: () => true,
      identifiableNext: () => false,
      openEditor: vi.fn(),
      draftFor: (entry) => trackEntry(entry, 0),
      completeSeries: vi.fn()
    }
  });

  const input = screen.getByRole<HTMLInputElement>('combobox', { name: 'Search library' });

  async function typeSearch(next: string, cursorPos = next.length) {
    input.focus();
    await fireEvent.focus(input);
    input.value = next;
    input.setSelectionRange(cursorPos, cursorPos);
    await fireEvent.input(input, { target: { value: next } });
    await tick();
  }

  return {
    ...rendered,
    input,
    context,
    controller,
    filterPresets,
    displayPresets,
    filterPresetId,
    typeSearch
  };
}

const activeControllers: ExplorerController[] = [];

afterEach(() => {
  while (activeControllers.length) activeControllers.pop()?.destroy();
  cleanup();
});

describe('ExplorerSearchInput.svelte', () => {
  it('renders syntax highlight spans covering all token kinds with exact character parity', () => {
    const sample = 'matrix --year>2020 --title="The Matrix" --badflag=1';
    const { container } = renderControlledSearchInput({ initialValue: sample });

    const backdrop = container.querySelector<HTMLElement>('[data-search-highlight]');
    expect(backdrop).toBeTruthy();
    expect(backdrop?.getAttribute('aria-hidden')).toBe('true');

    const spans = Array.from(backdrop!.querySelectorAll<HTMLElement>('[data-token-kind]'));
    expect(spans.map((span) => span.textContent).join('')).toBe(sample);
    expect(spans.map((span) => [span.dataset.tokenKind, span.textContent])).toEqual([
      ['text', 'matrix'],
      ['whitespace', ' '],
      ['flag', '--year'],
      ['operator', '>'],
      ['value', '2020'],
      ['whitespace', ' '],
      ['flag', '--title'],
      ['operator', '='],
      ['value', '"The Matrix"'],
      ['whitespace', ' '],
      ['invalid', '--badflag=1']
    ]);
  });

  it('opens Stage 1 completions grouped by category with enabled fields first and supports keyboard selection into Stage 2 & 3', async () => {
    const enabledIds = new Set(['title', 'status', 'favourite']);
    const { input, typeValue } = renderControlledSearchInput({
      isEnabled: (field) => enabledIds.has(field.id)
    });

    await typeValue('--');
    expect(input.getAttribute('aria-expanded')).toBe('true');

    const listbox = screen.getByRole('listbox', { name: 'Quick filter suggestions' });
    const groupLabels = Array.from(
      listbox.querySelectorAll('[role="group"] > div:first-child')
    ).map((el) => el.textContent?.trim());
    expect(groupLabels).toEqual(['Frequent', 'Catalog', 'Tracking', 'Ownership', 'Derived']);

    const frequentGroup = within(listbox).getByRole('group', { name: 'Frequent' });
    const frequentFlags = within(frequentGroup)
      .getAllByRole('option')
      .map((el) => el.querySelector('span > span')?.textContent?.trim());
    expect(frequentFlags).toEqual(['--title', '--status', '--favourite']);

    const allOptions = within(listbox).getAllByRole('option');
    expect(allOptions[0].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(allOptions[0].id);

    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(allOptions[0].getAttribute('aria-selected')).toBe('false');
    expect(allOptions[1].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(allOptions[1].id);

    await fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(allOptions[0].getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(allOptions[0].id);

    // Accepting an ordered field (year) inserts --year and opens Stage 2 (Operators).
    await typeValue('--yea');
    await fireEvent.keyDown(input, { key: 'Tab' });
    await tick();
    expect(input.value).toBe('--year');
    const stage2Options = screen.getAllByRole('option');
    expect(
      stage2Options.every((el) => el.getAttribute('data-completion-stage') === 'operator')
    ).toBe(true);

    // Accepting enum / boolean / tag fields inserts '=' and opens Stage 3 (Values).
    for (const [typed, expected, key] of [
      ['--sta', '--status=', 'Enter'],
      ['--fav', '--favourite=', 'Tab'],
      ['--tag', '--tag=', 'Enter']
    ] as const) {
      await typeValue(typed);
      await fireEvent.keyDown(input, { key });
      await tick();
      expect(input.value).toBe(expected);
      const valueOptions = screen.getAllByRole('option');
      expect(valueOptions.length).toBeGreaterThan(0);
      expect(valueOptions.every((el) => el.getAttribute('data-completion-stage') === 'value')).toBe(
        true
      );
    }
  });

  it('shows only valid operators for ordered fields in Stage 2', async () => {
    const { input, typeValue } = renderControlledSearchInput({});

    await typeValue('--year');
    const listbox = screen.getByRole('listbox', { name: 'Quick filter suggestions' });
    const operatorSymbols = within(listbox)
      .getAllByRole('option')
      .map((el) => el.querySelector('span > span')?.textContent?.trim());

    expect(operatorSymbols).toEqual(['=', '!=', '>', '>=', '<', '<=']);

    // Accept '>' (3rd option) via keyboard.
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'ArrowDown' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(input.value).toBe('--year>');
  });

  it('filters Stage 3 values case-insensitively and auto-quotes values containing spaces', async () => {
    const { input, typeValue } = renderControlledSearchInput({});

    await typeValue('--tag=MUST');
    const listbox = screen.getByRole('listbox', { name: 'Quick filter suggestions' });
    const options = within(listbox).getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0].textContent).toContain('must watch');
    expect(options[0].getAttribute('data-completion-stage')).toBe('value');

    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(input.value).toBe('--tag="must watch" ');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('closes suggestions on Escape without clearing input and re-opens on Ctrl+Space', async () => {
    const { input, typeValue } = renderControlledSearchInput({});

    await typeValue('--');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox')).toBeTruthy();

    await fireEvent.keyDown(input, { key: 'Escape' });
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input.value).toBe('--');

    await fireEvent.keyDown(input, { key: ' ', code: 'Space', ctrlKey: true });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('listbox')).toBeTruthy();
  });

  it('accepts an option via mouse (mousedown + click) without losing focus', async () => {
    const { input, typeValue } = renderControlledSearchInput({});

    await typeValue('--sta');
    const option = screen.getByRole('option', { name: /--status/ });

    const mousedownNotCancelled = await fireEvent.mouseDown(option);
    expect(mousedownNotCancelled).toBe(false);
    await fireEvent.click(option);
    await tick();

    expect(input.value).toBe('--status=');
    expect(document.activeElement).toBe(input);
    expect(screen.getAllByRole('option')[0].getAttribute('data-completion-stage')).toBe('value');
  });

  it('commits valid flags on Enter when popover is closed, shows an inline alert for invalid flags, and clears alert on edit', async () => {
    const { input, oncommitSpy, typeValue } = renderControlledSearchInput({});

    await typeValue('--year>2020 --badflag=1');
    expect(screen.queryByRole('listbox')).toBeNull();

    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();

    expect(oncommitSpy).toHaveBeenCalledTimes(1);
    expect(oncommitSpy).toHaveBeenCalledWith(
      [{ kind: 'predicate', fieldId: 'catalog.year', operator: 'gt', value: 2020 }],
      '--badflag=1'
    );
    expect(input.value).toBe('--badflag=1');

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Unknown field "--badflag"');
    expect(input.getAttribute('aria-invalid')).toBe('true');

    // Editing the input clears the inline validation alert immediately.
    await typeValue('--badflag=2');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('clears the input via the Clear button without committing', async () => {
    const { input, onchangeSpy, oncommitSpy } = renderControlledSearchInput({
      initialValue: '--year>2020'
    });

    const clearBtn = screen.getByRole('button', { name: 'Clear search' });
    const mousedownNotCancelled = await fireEvent.mouseDown(clearBtn);
    expect(mousedownNotCancelled).toBe(false);
    await fireEvent.click(clearBtn);
    await tick();

    expect(onchangeSpy).toHaveBeenCalledWith('');
    expect(oncommitSpy).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
  });
});

describe('MediaExplorer.svelte quick filter integration', () => {
  it('filters by title only for plain text and updates controller.working.query.search', async () => {
    const items = [
      makeLibraryEntry({
        title: 'The Matrix',
        year: 1999,
        overview: 'Simulated reality'
      }),
      makeLibraryEntry({
        title: 'Inception',
        year: 2010,
        overview: 'A dream matrix inside dreams'
      })
    ];

    const { container, controller, typeSearch } = await renderMediaExplorer({ items });
    expect(getCardTitles(container)).toHaveLength(2);

    await typeSearch('matrix');
    expect(getCardTitles(container)).toEqual(['The Matrix']);
    expect(controller.working.query.search).toBe('matrix');
  });

  it('live-previews --year>2020 without storing CLI flags in query.search, then commits into query.filter with a removable chip', async () => {
    const items = [
      makeLibraryEntry({ title: 'The Matrix', year: 1999 }),
      makeLibraryEntry({ title: 'Arrival', year: 2016 }),
      makeLibraryEntry({ title: 'Dune', year: 2021 }),
      makeLibraryEntry({ title: 'Dune: Part Two', year: 2024 })
    ];

    const { container, input, controller, typeSearch } = await renderMediaExplorer({ items });
    expect(getCardTitles(container)).toHaveLength(4);

    // Live preview narrows results immediately without persisting CLI flags in query.search or query.filter.
    await typeSearch('--year>2020');
    expect(getCardTitles(container).sort()).toEqual(['Dune', 'Dune: Part Two']);
    expect(controller.working.query.search).toBe('');
    expect(
      controller.working.query.filter.children.some(
        (node) => node.kind === 'predicate' && node.fieldId === 'catalog.year'
      )
    ).toBe(false);
    expect(screen.queryByRole('button', { name: 'Remove filter Year > 2020' })).toBeNull();

    // Pressing Enter commits the predicate into query.filter, clears the search box, and renders a status bar chip.
    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();

    expect(input.value).toBe('');
    expect(controller.working.query.search).toBe('');
    expect(controller.working.query.filter.children).toContainEqual({
      kind: 'predicate',
      fieldId: 'catalog.year',
      operator: 'gt',
      value: 2020
    });
    expect(getCardTitles(container).sort()).toEqual(['Dune', 'Dune: Part Two']);

    const statusBar = screen.getByRole('region', { name: 'Explorer status' });
    const removeChip = within(statusBar).getByRole('button', {
      name: 'Remove filter Year > 2020'
    });
    expect(removeChip).toBeTruthy();

    // Clicking the chip remove button removes the committed filter and restores all results.
    await fireEvent.click(removeChip);
    await tick();

    expect(
      controller.working.query.filter.children.some(
        (node) => node.kind === 'predicate' && node.fieldId === 'catalog.year'
      )
    ).toBe(false);
    expect(getCardTitles(container)).toHaveLength(4);
  });

  it('handles mixed valid, plain-text, and invalid tokens across live preview and commit', async () => {
    const items = [
      makeLibraryEntry({ title: 'Matrix Prototype', year: 1990 }),
      makeLibraryEntry({ title: 'The Matrix', year: 1999 }),
      makeLibraryEntry({ title: 'Inception', year: 2010 })
    ];

    const { container, input, controller, typeSearch } = await renderMediaExplorer({ items });

    await typeSearch('matrix --year>1995 --badflag=1');
    expect(getCardTitles(container)).toEqual([]);
    expect(controller.working.query.search).toBe('matrix');
    expect(
      controller.working.query.filter.children.some(
        (node) => node.kind === 'predicate' && node.fieldId === 'catalog.year'
      )
    ).toBe(false);

    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();

    expect(controller.working.query.filter.children).toContainEqual({
      kind: 'predicate',
      fieldId: 'catalog.year',
      operator: 'gt',
      value: 1995
    });
    expect(input.value).toBe('matrix --badflag=1');
    expect(controller.working.query.search).toBe('matrix');
    expect(screen.getByRole('alert').textContent).toContain('Unknown field "--badflag"');
    expect(screen.getByRole('button', { name: 'Remove filter Year > 1995' })).toBeTruthy();
    expect(getCardTitles(container)).toEqual([]);

    await typeSearch('matrix');
    expect(getCardTitles(container)).toEqual(['The Matrix']);
  });

  it('filters accurately with ownership quick filters when ownedEditionIds is supplied', async () => {
    const ownedEditionId = 'c0000000-0000-4000-8000-000000000101';
    const unownedEditionId = 'c0000000-0000-4000-8000-000000000102';
    const items = [
      makeLibraryEntry({
        title: 'Owned Collector Film',
        editions: [{ id: ownedEditionId, title: '4K Steelbook' }]
      }),
      makeLibraryEntry({
        title: 'Digital Only Film',
        editions: [{ id: unownedEditionId, title: 'Standard Blu-ray' }]
      })
    ];

    const { container, input, controller, typeSearch } = await renderMediaExplorer({
      items,
      ownedEditionIds: new Set([ownedEditionId])
    });

    await typeSearch('--owned=true');
    expect(getCardTitles(container)).toEqual(['Owned Collector Film']);

    await typeSearch('--owned');
    expect(getCardTitles(container)).toEqual(['Owned Collector Film']);

    await typeSearch('--no-owned');
    expect(getCardTitles(container)).toEqual(['Digital Only Film']);

    // Commit --owned shorthand and confirm chip appears.
    await typeSearch('--owned');
    // Escape closes the Stage 2 operator popover for bare --owned so Enter commits the shorthand.
    await fireEvent.keyDown(input, { key: 'Escape' });
    await fireEvent.keyDown(input, { key: 'Enter' });
    await tick();

    expect(input.value).toBe('');
    expect(controller.working.query.filter.children).toContainEqual({
      kind: 'predicate',
      fieldId: 'owned',
      operator: 'eq',
      value: true
    });
    expect(screen.getByRole('button', { name: 'Remove filter Owned: Yes' })).toBeTruthy();
    expect(getCardTitles(container)).toEqual(['Owned Collector Film']);
  });

  it('resets the search draft cleanly on external query.search updates such as preset apply or reset', async () => {
    const items = [
      makeLibraryEntry({ title: 'Arrival', year: 2016 }),
      makeLibraryEntry({ title: 'Dune', year: 2021 })
    ];

    const { container, input, controller, typeSearch } = await renderMediaExplorer({ items });

    await typeSearch('dune --year>2020');
    expect(input.value).toBe('dune --year>2020');
    expect(getCardTitles(container)).toEqual(['Dune']);

    // Applying a filter preset replaces query.search externally and resets the raw draft cleanly.
    controller.applyFilterPreset({
      id: crypto.randomUUID(),
      config: { ...defaultExplorerQueryConfig(), search: 'Arrival' }
    });
    await tick();
    expect(input.value).toBe('Arrival');
    expect(getCardTitles(container)).toEqual(['Arrival']);

    // Add a local CLI flag draft again, then reset via the Filters panel Reset button.
    await typeSearch('Arrival --year>2020');
    expect(input.value).toBe('Arrival --year>2020');
    await fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await vi.waitFor(() => expect(input.value).toBe(''));
    expect(getCardTitles(container)).toHaveLength(2);
  });
});
