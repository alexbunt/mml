import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import type { CustomFieldDefinition } from '../../src/lib/custom-fields';
import {
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  prepareExplorer,
  type ExplorerInstance
} from '../../src/lib/explorer';
import { ExplorerPresets } from '../../src/lib/explorer-presets.svelte';
import { ExplorerController } from '../../src/lib/explorer-store.svelte';
import { Library } from '../../src/lib/library.svelte';
import MediaExplorer from '../../src/lib/MediaExplorer.svelte';
import { newTracking, type LibraryEntry } from '../../src/lib/tracking';

const activeControllers: ExplorerController[] = [];

afterEach(() => {
  for (const controller of activeControllers.splice(0)) controller.destroy();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const movie: CatalogEntry = {
  id: '11111111-1111-4111-8111-111111111111',
  format: 'movie',
  title: 'Dune',
  year: 2021,
  poster: null,
  overview: '',
  metadata: { runtime: 155 },
  classifications: [],
  references: [],
  editions: []
};

const noteField: CustomFieldDefinition = {
  id: '22222222-2222-4222-8222-222222222222',
  label: 'Source',
  type: 'short-text',
  mediaTypes: null,
  version: 0
};

async function mountTableWithCustomField(
  onCustomPost: (body: Record<string, unknown>) => Response | Promise<Response>
) {
  const filterPresetId = crypto.randomUUID();
  const displayPresetId = crypto.randomUUID();
  const displayConfig = {
    ...defaultExplorerDisplayConfig('table'),
    visibleFields: ['title', `custom.${noteField.id}`],
    fieldOrder: ['title', `custom.${noteField.id}`]
  };
  const instance: ExplorerInstance = {
    id: crypto.randomUUID(),
    name: 'Library',
    position: 1024,
    working: {
      ...defaultExplorerConfig(),
      display: displayConfig,
      appliedPresetId: filterPresetId,
      appliedDisplayPresetId: displayPresetId
    },
    version: 1,
    updatedAt: '2026-12-21T00:00:00.000Z'
  };

  const item: LibraryEntry = {
    entry: movie,
    tracking: newTracking(movie, Date.parse('2026-12-21T00:00:00.000Z'))
  };

  const library = new Library('user-a');
  library.catalog = [movie];
  library.rows = [{ entryId: movie.id, tracking: item.tracking }];
  library.customDefinitions = [noteField];
  library.customValueRecords = [];

  const refreshSpy = vi.spyOn(library, 'refresh').mockResolvedValue(undefined);
  vi.spyOn(library, 'request').mockImplementation(async (path, init) => {
    if (path === 'custom-fields' && init?.method === 'POST') {
      return onCustomPost(JSON.parse(String(init.body)) as Record<string, unknown>);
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
    customValues: library.customValues
  });

  render(MediaExplorer, {
    props: {
      context,
      controller,
      library,
      filterPresets,
      displayPresets,
      openPresets: vi.fn(),
      seriesWithNonTvParts: new Set<string>(),
      displayStatus: (entryItem) => entryItem.tracking.status,
      partLabel: () => '',
      partContext: () => '',
      isEditableEntry: () => true,
      identifiableNext: () => false,
      openEditor: vi.fn(),
      draftFor: (entry) => ({ entry, tracking: item.tracking }),
      completeSeries: vi.fn()
    }
  });

  return { library, refreshSpy };
}

describe('MediaExplorer incremental custom-field set-value update', () => {
  it('applies confirmed value directly to Library without triggering a full library.refresh(false)', async () => {
    const { library, refreshSpy } = await mountTableWithCustomField((body) =>
      Response.json({
        value: {
          entryId: body.entryId,
          fieldId: body.fieldId,
          value: body.value,
          version: 0
        }
      })
    );

    await fireEvent.click(screen.getByRole('button', { name: 'Edit Source for Dune' }));
    const input = screen.getByRole('textbox', { name: 'Source for Dune' });
    await fireEvent.input(input, { target: { value: 'Blu-ray' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await vi.waitFor(() =>
      expect(library.customValueRecords).toEqual([
        { entryId: movie.id, fieldId: noteField.id, value: 'Blu-ray', version: 0 }
      ])
    );
    expect(library.customValues.get(movie.id)?.get(noteField.id)).toBe('Blu-ray');
    expect(refreshSpy).not.toHaveBeenCalled();
  });

  it('falls back to library.refresh(false) if the response omits the saved value record', async () => {
    const { refreshSpy } = await mountTableWithCustomField(() => Response.json({}));

    await fireEvent.click(screen.getByRole('button', { name: 'Edit Source for Dune' }));
    await fireEvent.input(screen.getByRole('textbox', { name: 'Source for Dune' }), {
      target: { value: 'Cinema' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await vi.waitFor(() => expect(refreshSpy).toHaveBeenCalledWith(false));
  });

  it('still refreshes on 409 conflict and surfaces the conflict error', async () => {
    const { library, refreshSpy } = await mountTableWithCustomField(() =>
      Response.json({ message: 'Value changed.' }, { status: 409 })
    );

    await fireEvent.click(screen.getByRole('button', { name: 'Edit Source for Dune' }));
    await fireEvent.input(screen.getByRole('textbox', { name: 'Source for Dune' }), {
      target: { value: 'Stale' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await vi.waitFor(() => expect(refreshSpy).toHaveBeenCalledWith(false));
    expect(library.customValueRecords).toEqual([]);
    expect((await screen.findAllByText(/Value changed\./)).length).toBeGreaterThan(0);
  });
});
