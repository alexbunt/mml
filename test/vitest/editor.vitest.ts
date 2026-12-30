import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  partId,
  providerReferenceKey,
  type CatalogCandidate,
  type CatalogEntry
} from '../../src/lib/catalog';
import type { CustomFieldDefinition } from '../../src/lib/custom-fields';
import Editor from '../../src/lib/Editor.svelte';
import { CATPPUCCIN_MOCHA_TAG_COLORS, tagColor } from '../../src/lib/tag-colors';
import type { Library } from '../../src/lib/library.svelte';
import { trackEntry, today, type LibraryEntry, type Tracking } from '../../src/lib/tracking';

const arrival = {
  format: 'movie',
  title: 'Arrival',
  year: 2016,
  poster: null,
  overview: 'Linguistics meets first contact.',
  metadata: { runtime: 116 },
  classifications: [],
  references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '329865' }]
} satisfies CatalogCandidate;

type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;

function makeEntry(overrides: Partial<MovieEntry> = {}): MovieEntry {
  return { ...structuredClone(arrival), id: crypto.randomUUID(), ...overrides };
}

function makeLibraryEntry(
  entryOverrides: Partial<MovieEntry> = {},
  trackingOverrides: Partial<Tracking> = {}
): LibraryEntry {
  const entry = makeEntry(entryOverrides);
  const base = trackEntry(entry, 1024);
  return {
    entry,
    tracking: { ...base.tracking, ...trackingOverrides }
  };
}

function makeLibrary(
  overrides: Partial<{
    items: LibraryEntry[];
    catalog: CatalogEntry[];
  }> = {}
) {
  const request = vi
    .fn<Library['request']>()
    .mockImplementation(async (path) =>
      path.startsWith('metadata?') ? Response.json({ identities: [] }) : Response.json([])
    );
  const add = vi
    .fn<Library['add']>()
    .mockImplementation(async (entry) => ({ entry, library: null }));
  const importTmdbSeries = vi.fn<Library['importTmdbSeries']>().mockResolvedValue({
    entry: {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { seriesStatus: 'ongoing' }
    },
    seasons: [],
    episodes: [],
    library: null
  });
  const items = overrides.items ?? [];
  const loadSeasonEpisodes = vi.fn<Library['loadSeasonEpisodes']>().mockResolvedValue([]);
  const setEpisodeWatched = vi.fn<Library['setEpisodeWatched']>().mockResolvedValue(undefined);
  const watchEpisodeAgain = vi.fn<Library['watchEpisodeAgain']>().mockResolvedValue(undefined);
  const markSeasonWatched = vi.fn<Library['markSeasonWatched']>().mockResolvedValue(0);
  const saveEntryTracking = vi.fn(
    async (
      _entry: CatalogEntry,
      tracking: Tracking,
      _draft?: { base: Tracking; tracked: boolean }
    ) => {
      void _draft;
      return {
        ...tracking,
        updatedAt: new Date(Date.parse(tracking.updatedAt) + 1).toISOString()
      };
    }
  );
  const itemFor = (catalogId: string) => items.find((item) => item.entry.id === catalogId);
  const isInLibrary = (candidate: Pick<CatalogEntry, 'id' | 'references'>) => {
    const keys = new Set(candidate.references.map(providerReferenceKey));
    return items.some(
      (item) =>
        item.entry.id === candidate.id ||
        item.entry.references.some((ref) => keys.has(providerReferenceKey(ref)))
    );
  };
  const library = {
    catalog: overrides.catalog ?? [],
    stale: false,
    syncing: false,
    retryableWrite: false,
    retry: vi.fn<Library['retry']>(),
    refresh: vi.fn<Library['refresh']>(),
    refreshMedia: vi.fn<Library['refreshMedia']>().mockResolvedValue(undefined),
    draftFor: (entry: CatalogEntry) => trackEntry(entry, 1024),
    isInLibrary,
    itemFor,
    canonicalIdOf: (id: string) => id,
    readEntryItem: async (id: string) => itemFor(id),
    request,
    add,
    importTmdbSeries,
    loadSeasonEpisodes,
    setEpisodeWatched,
    watchEpisodeAgain,
    markSeasonWatched,
    applyCustomFieldValue: vi.fn<Library['applyCustomFieldValue']>(() => true),
    saveEntryTracking: saveEntryTracking as unknown as Library['saveEntryTracking']
  };
  return {
    library,
    request,
    add,
    importTmdbSeries,
    loadSeasonEpisodes,
    setEpisodeWatched,
    watchEpisodeAgain,
    markSeasonWatched,
    saveEntryTracking
  };
}

describe('Editor.svelte', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('separates details, tracking and reviews while preserving drafts across tabs', async () => {
    vi.useFakeTimers();
    const initial = makeLibraryEntry();
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    expect(screen.getByRole('tab', { name: 'Details', selected: true })).toBeTruthy();
    expect(screen.getByText('Linguistics meets first contact.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /Seasons/ })).toBeNull();
    expect(screen.getByRole('tabpanel', { name: 'Details' })).toBeTruthy();

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    expect(
      screen.getByText('Linguistics meets first contact.').closest('[role="tabpanel"]')
    ).toBeNull();
    const tags = screen.getByLabelText<HTMLInputElement>('Tags');
    await fireEvent.input(tags, { target: { value: 'unfinished tag' } });
    await fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'high' } });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect(
      screen.getByText('Linguistics meets first contact.').closest('[role="tabpanel"]')
    ).toBeNull();
    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: 'My draft' } });
    await fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking.mock.lastCall?.[1]).toMatchObject({
      priority: 'high',
      review: 'My draft',
      tags: []
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    expect(screen.getByLabelText<HTMLInputElement>('Tags').value).toBe('unfinished tag');
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review').value).toBe('My draft');
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(saveEntryTracking.mock.lastCall?.[1].tags).toEqual(['unfinished tag']);
  });

  it('revalidates a TMDB movie on open and offers manual retry after an outage', async () => {
    const movie = makeLibraryEntry();
    const { library } = makeLibrary({ catalog: [movie.entry] });
    render(Editor, { library, initial: movie, close: vi.fn() });
    expect(library.refreshMedia).toHaveBeenCalledWith(movie.entry);
    library.refreshMedia.mockRejectedValueOnce(new Error('TMDB unavailable'));
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh from TMDB' }));
    expect((await screen.findByRole('alert')).textContent).toContain('TMDB unavailable');
    expect(screen.getByText('Metadata refresh failed')).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh from TMDB' }));
    expect(library.refreshMedia).toHaveBeenLastCalledWith(movie.entry, true);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Metadata refreshed')).toBeTruthy();
  });

  it('does not offer TMDB refresh for a manual movie', () => {
    const movie = makeLibraryEntry({ references: [] });
    const { library } = makeLibrary({ catalog: [movie.entry] });
    render(Editor, { library, initial: movie, close: vi.fn() });
    expect(library.refreshMedia).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Refresh from TMDB' })).toBeNull();
  });

  it('revalidates a TMDB series on open and offers manual retry after an outage', async () => {
    const series: Extract<CatalogEntry, { format: 'series' }> = {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Test series',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '42' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const { library } = makeLibrary({ catalog: [series] });
    render(Editor, { library, initial: trackEntry(series, 1024), close: vi.fn() });
    expect(library.refreshMedia).toHaveBeenCalledWith(series);
    library.refreshMedia.mockRejectedValueOnce(new Error('TMDB unavailable'));
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh from TMDB' }));
    expect((await screen.findByRole('alert')).textContent).toContain('TMDB unavailable');
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh from TMDB' }));
    expect(library.refreshMedia).toHaveBeenLastCalledWith(series, true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not offer TMDB refresh for a manually created series', () => {
    const series: Extract<CatalogEntry, { format: 'series' }> = {
      id: crypto.randomUUID(),
      format: 'series',
      title: 'Manual series',
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: {}
    };
    const { library } = makeLibrary({ catalog: [series] });
    render(Editor, { library, initial: trackEntry(series, 1024), close: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Refresh from TMDB' })).toBeNull();
    expect(library.refreshMedia).not.toHaveBeenCalled();
  });

  it.each([
    { runtime: 120, minutes: 30, expected: 120 },
    { runtime: 120, minutes: 150, expected: 120 },
    { runtime: null, minutes: 30, expected: 30 }
  ])(
    'saves completed movie progress with runtime $runtime and existing progress $minutes',
    async ({ runtime, minutes, expected }) => {
      const initial = makeLibraryEntry(
        { metadata: { runtime } },
        { status: 'completed', progress: { format: 'movie', minutes } }
      );
      const { library, saveEntryTracking } = makeLibrary();
      render(Editor, { library, initial, close: vi.fn() });
      await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));

      await fireEvent.input(screen.getByLabelText('Review'), {
        target: { value: 'Updated review' }
      });
      await screen.findByText('Changes saved');

      expect(saveEntryTracking).toHaveBeenCalledOnce();
      const [entry, tracking] = saveEntryTracking.mock.calls[0];
      expect(entry.metadata).toMatchObject({ runtime });
      expect(tracking).toMatchObject({
        status: 'completed',
        review: 'Updated review',
        progress: { format: 'movie', minutes: expected }
      });
    }
  );

  it('reversibly switches statuses without clobbering manual progress edits', async () => {
    const initial = makeLibraryEntry(
      { metadata: { runtime: 120 } },
      {
        status: 'in-progress',
        progress: { format: 'movie', minutes: 20 },
        history: [{ started: '2026-03-01', finished: null }]
      }
    );
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const statusSelect = screen.getByLabelText('Status') as HTMLSelectElement;
    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;

    // Movie-facing label for in-progress must still read "Watching".
    expect(statusSelect.options[statusSelect.selectedIndex].textContent?.trim()).toBe('Watching');

    // Manual progress edit should be preserved across reversible status switches.
    await fireEvent.input(progressInput, { target: { value: '55' } });
    expect(progressInput.value).toBe('55');

    // Switch to completed -> auto-fills progress to runtime (120) and disables input.
    await fireEvent.change(statusSelect, { target: { value: 'completed' } });
    expect(progressInput.value).toBe('120');
    expect(progressInput.disabled).toBe(true);

    // Switch back to in-progress -> restores manual progress (55) and unfinished history.
    await fireEvent.change(statusSelect, { target: { value: 'in-progress' } });
    expect(progressInput.value).toBe('55');
    expect(progressInput.disabled).toBe(false);

    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    const [, saved] = saveEntryTracking.mock.calls[0];
    expect(saved.status).toBe('in-progress');
    expect(saved.progress).toEqual({ format: 'movie', minutes: 55 });
    expect(saved.history).toEqual([{ started: '2026-03-01', finished: null }]);
    expect(close).not.toHaveBeenCalled();
  });

  it('undoes automatic history & progress changes when switching from backlog -> completed -> backlog', async () => {
    const initial = makeLibraryEntry(
      { metadata: { runtime: 116 } },
      { status: 'backlog', progress: { format: 'movie', minutes: 10 }, history: [] }
    );
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const statusSelect = screen.getByLabelText('Status') as HTMLSelectElement;
    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;

    await fireEvent.change(statusSelect, { target: { value: 'completed' } });
    expect(progressInput.value).toBe('116');
    expect(screen.getByText('Viewing history (1)')).toBeTruthy();

    await fireEvent.change(statusSelect, { target: { value: 'backlog' } });
    expect(progressInput.value).toBe('10');
    expect(screen.queryByText(/Viewing history/)).toBeNull();

    // Persist a real change alongside the reverted fields.
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), {
      target: { value: 'Keep for later' }
    });
    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1]).toMatchObject({
      status: 'backlog',
      review: 'Keep for later',
      history: [],
      progress: { format: 'movie', minutes: 10 }
    });
  });

  it('saves and clears review', async () => {
    const initial = makeLibraryEntry({}, { review: 'Original review' });
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: 'New review' } });
    await screen.findByText('Changes saved');
    expect(saveEntryTracking.mock.lastCall?.[1]).toMatchObject({
      review: 'New review'
    });

    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: '' } });
    await screen.findByText('Changes saved');
    expect(saveEntryTracking.mock.lastCall?.[1]).toMatchObject({ review: '' });
  });

  it('automatically saves trimmed, deduplicated tags without a Save button', async () => {
    const initial = makeLibraryEntry({}, { tags: ['old'] });
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove tag old' }));
    const tagsInput = screen.getByLabelText('Tags');
    await fireEvent.input(tagsInput, {
      target: { value: '  sci-fi , noir, sci-fi , , classic  ' }
    });
    await fireEvent.keyDown(tagsInput, { key: 'Enter' });

    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1].tags).toEqual(['sci-fi', 'noir', 'classic']);
    expect(screen.getByRole('dialog', { name: 'Edit movie' })).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
  });

  it('does not autosubmit uncommitted tag text on autosave and commits it only on Enter, comma, or close', async () => {
    vi.useFakeTimers();
    const initial = makeLibraryEntry({}, { tags: ['existing'] });
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();
    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const tags = screen.getByLabelText<HTMLInputElement>('Tags');
    await fireEvent.input(tags, { target: { value: 's' } });
    await vi.advanceTimersByTimeAsync(500);
    expect(saveEntryTracking).not.toHaveBeenCalled();
    expect(tags.value).toBe('s');

    // Autosaving another field must not commit or wipe the in-progress tag draft.
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: 'Draft review' } });
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1].tags).toEqual(['existing']);
    expect(tags.value).toBe('s');

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    await fireEvent.input(tags, { target: { value: 'sci-fi' } });
    await vi.advanceTimersByTimeAsync(500);
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(tags.value).toBe('sci-fi');

    // Explicit close commits any remaining tag draft before saving.
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(saveEntryTracking).toHaveBeenCalledTimes(2);
    expect(saveEntryTracking.mock.calls[1][1].tags).toEqual(['existing', 'sci-fi']);
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps modal controls interactive during autosave and preserves concurrent tag edits', async () => {
    vi.useFakeTimers();
    const initial = makeLibraryEntry({}, { tags: ['alpha', 'beta'] });
    const { library, saveEntryTracking } = makeLibrary();
    const firstWrite = Promise.withResolvers<Tracking>();
    saveEntryTracking.mockReturnValueOnce(firstWrite.promise);

    render(Editor, { library, initial, close: vi.fn() });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const status = screen.getByLabelText<HTMLSelectElement>('Status');
    const review = screen.getByLabelText<HTMLTextAreaElement>('Review');
    const tags = screen.getByLabelText<HTMLInputElement>('Tags');

    await fireEvent.input(tags, { target: { value: 'gamma,' } });
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saving…')).toBeTruthy();

    // Background autosave must not disable inputs or lock the tag field (no modal flash).
    expect(status.disabled).toBe(false);
    expect(review.disabled).toBe(false);
    expect(tags.readOnly).toBe(false);
    expect(tags.disabled).toBe(false);

    // User can continue deleting and adding tags while the first save is still in flight.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove tag alpha' }));
    await fireEvent.input(tags, { target: { value: 'delta' } });

    const [, firstPayload] = saveEntryTracking.mock.calls[0];
    firstWrite.resolve({
      ...firstPayload,
      version: initial.tracking.version + 1,
      updatedAt: new Date(Date.parse(firstPayload.updatedAt) + 1).toISOString()
    });
    await vi.advanceTimersByTimeAsync(0);

    // Uncommitted draft and concurrent deletion survive the in-flight save completing.
    expect(tags.value).toBe('delta');
    expect(screen.queryByRole('button', { name: 'Remove tag alpha' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove tag gamma' })).toBeTruthy();

    await fireEvent.keyDown(tags, { key: 'Enter' });
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking).toHaveBeenCalledTimes(2);
    expect(saveEntryTracking.mock.calls[1][1].tags).toEqual(['beta', 'gamma', 'delta']);
    expect(saveEntryTracking.mock.calls[1][2]?.base.version).toBe(initial.tracking.version + 1);
  });

  it('draws the outline on add and burns from the clicked x on delete without blocking', async () => {
    vi.useFakeTimers();
    const { library } = makeLibrary();
    render(Editor, {
      library,
      initial: makeLibraryEntry({}, { tags: ['alpha', 'beta'] }),
      close: vi.fn()
    });

    const tags = screen.getByLabelText<HTMLInputElement>('Tags');
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const removeAlpha = screen.getByRole('button', { name: 'Remove tag alpha' });
    const alphaSlot = removeAlpha.closest('.tag-slot') as HTMLElement;
    // Pre-existing tags do not play the enter outline-draw animation.
    expect(alphaSlot.querySelector('.tag-outline-svg')).toBeNull();

    await fireEvent.click(removeAlpha, { clientX: 68, clientY: 12 });
    // Mid-burn (before 340ms completes): exiting chip is burning from click origin and inert.
    await vi.advanceTimersByTimeAsync(100);
    expect(alphaSlot.hasAttribute('data-burning')).toBe(true);
    expect(alphaSlot.style.getPropertyValue('--burn-x')).toBe('68px');
    expect(alphaSlot.style.getPropertyValue('--burn-y')).toBe('12px');
    expect(alphaSlot.querySelector('.tag-burn-fx')).toBeTruthy();
    expect(alphaSlot.hasAttribute('inert')).toBe(true);
    expect(alphaSlot.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('button', { name: 'Remove tag alpha' })).toBeNull();

    // User can immediately delete another tag and add a new tag while the first is still burning.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove tag beta' }));
    await fireEvent.input(tags, { target: { value: 'gamma,' } });
    const gammaChip = screen
      .getByRole('button', { name: 'Remove tag gamma' })
      .closest('[data-tag-chip]') as HTMLElement;
    expect(gammaChip.hasAttribute('data-entering')).toBe(true);
    expect(gammaChip.querySelector('.tag-outline-svg')).toBeTruthy();

    // Once transitions finish, burned nodes unmount and enter overlay cleans up.
    await vi.advanceTimersByTimeAsync(360);
    expect(alphaSlot.isConnected).toBe(false);
    expect(gammaChip.hasAttribute('data-entering')).toBe(false);
    expect(gammaChip.querySelector('.tag-outline-svg')).toBeNull();
  });

  it('turns typed comma-delimited tags into removable Catppuccin Mocha chips and autosaves', async () => {
    vi.useFakeTimers();
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial: makeLibraryEntry(), close: vi.fn() });
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const tags = screen.getByLabelText<HTMLInputElement>('Tags');

    await fireEvent.input(tags, { target: { value: 'sci-fi,' } });
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking.mock.calls[0][1].tags).toEqual(['sci-fi']);
    expect(tags.value).toBe('');
    const sciFiRemove = screen.getByRole('button', { name: 'Remove tag sci-fi' });
    const sciFiChip = sciFiRemove.closest('[data-tag-chip]') as HTMLElement;
    expect(sciFiChip).toBeTruthy();
    const expectedColor = tagColor('sci-fi');
    expect(CATPPUCCIN_MOCHA_TAG_COLORS).toContain(expectedColor);
    expect(tagColor('  SCI-FI ')).toBe(expectedColor);
    expect(sciFiChip.getAttribute('style')).toContain(`--tag-color: ${expectedColor}`);

    await fireEvent.input(tags, { target: { value: 'noir,' } });
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking.mock.calls[1][1].tags).toEqual(['sci-fi', 'noir']);
    expect(tags.value).toBe('');

    await fireEvent.click(sciFiRemove);
    await vi.advanceTimersByTimeAsync(250);
    expect(saveEntryTracking.mock.calls[2][1].tags).toEqual(['noir']);
    expect(screen.queryByRole('button', { name: 'Remove tag sci-fi' })).toBeNull();
  });

  it('flushes the latest draft on close without waiting for the debounce', async () => {
    vi.useFakeTimers();
    const initial = makeLibraryEntry();
    const { library, saveEntryTracking } = makeLibrary();
    const write = Promise.withResolvers<Tracking>();
    saveEntryTracking.mockReturnValueOnce(write.promise);
    const close = vi.fn();
    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    const review = screen.getByLabelText('Review');
    await fireEvent.input(review, { target: { value: 'First draft' } });
    await fireEvent.input(review, { target: { value: 'Latest draft' } });
    expect(saveEntryTracking).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    const [, saved] = saveEntryTracking.mock.calls[0];
    expect(saved.review).toBe('Latest draft');
    expect(close).not.toHaveBeenCalled();

    write.resolve({ ...saved, updatedAt: new Date(Date.parse(saved.updatedAt) + 1).toISOString() });
    await vi.advanceTimersByTimeAsync(0);
    expect(close).toHaveBeenCalledOnce();
  });

  it('keeps the draft after a failed close and lets the user retry saving it', async () => {
    const { library, saveEntryTracking } = makeLibrary();
    saveEntryTracking.mockRejectedValueOnce(new Error('Could not reach the server.'));
    library.retryableWrite = true;
    library.retry.mockImplementation(async () => {
      const [entry, tracking, draft] = saveEntryTracking.mock.calls[0];
      return saveEntryTracking(entry, tracking, draft);
    });
    const close = vi.fn();
    render(Editor, { library, initial: makeLibraryEntry(), close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    const review = screen.getByLabelText<HTMLTextAreaElement>('Review');
    await fireEvent.input(review, { target: { value: 'Keep this draft' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Could not reach the server.'
    );
    expect(review.value).toBe('Keep this draft');
    expect(close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    expect(await screen.findByText('Changes saved')).toBeTruthy();
    expect(saveEntryTracking.mock.calls[1][1].review).toBe('Keep this draft');
    expect(close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledOnce();
  });

  it('lets the user discard a conflicting draft and reopen the saved version', async () => {
    const initial = makeLibraryEntry({}, { review: 'Original review' });
    const { library, saveEntryTracking } = makeLibrary();
    const conflict = 'Resolve the sync conflict before editing this entry.';
    saveEntryTracking.mockRejectedValue(new Error(conflict));
    const close = vi.fn();
    const { unmount } = render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    const review = screen.getByLabelText<HTMLTextAreaElement>('Review');
    await fireEvent.input(review, { target: { value: 'Local draft' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(await screen.findByRole('alert')).toHaveProperty('textContent', conflict);
    expect(review.value).toBe('Local draft');
    expect(close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Discard changes and close' }));
    expect(close).toHaveBeenCalledOnce();
    expect(saveEntryTracking).toHaveBeenCalledOnce();
    unmount();

    render(Editor, {
      library,
      initial: { entry: initial.entry, tracking: { ...initial.tracking, review: 'Server review' } },
      close: vi.fn()
    });
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Review').value).toBe('Server review');
  });

  it('rejects invalid progress and history dates without closing the editor', async () => {
    const initial = makeLibraryEntry(
      { metadata: { runtime: 90 } },
      {
        status: 'in-progress',
        progress: { format: 'movie', minutes: 30 },
        history: [{ started: '2026-04-01', finished: null }]
      }
    );
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();
    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;
    await fireEvent.input(progressInput, { target: { value: '95' } });

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Progress exceeds runtime.'
    );
    expect(saveEntryTracking).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).not.toHaveBeenCalled();
    expect(progressInput.value).toBe('95');

    // Fix progress, then set finish date before start date.
    await fireEvent.input(progressInput, { target: { value: '45' } });
    const startedInput = screen.getByLabelText('Started') as HTMLInputElement;
    const finishedInput = screen.getByLabelText('Finished') as HTMLInputElement;
    await fireEvent.change(startedInput, { target: { value: '2026-05-10' } });
    await fireEvent.change(finishedInput, { target: { value: '2026-05-01' } });

    expect(await screen.findByText('Finish date must not precede start date.')).toBeTruthy();
    expect(saveEntryTracking).not.toHaveBeenCalled();
  });

  it('shows Rewatch button only when status and originalStatus are both completed', async () => {
    // 1. Opened as backlog -> switched to completed -> Rewatch must NOT appear.
    const backlogMovie = makeLibraryEntry({ metadata: { runtime: 100 } }, { status: 'backlog' });
    const { library: lib1 } = makeLibrary();
    render(Editor, { library: lib1, initial: backlogMovie, close: vi.fn() });
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));

    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    cleanup();

    // 2. Opened as completed -> Rewatch IS shown; clicking it starts a rewatch and hides Rewatch.
    const completedMovie = makeLibraryEntry(
      { metadata: { runtime: 100 } },
      {
        status: 'completed',
        progress: { format: 'movie', minutes: 100 },
        history: [{ started: '2026-01-01', finished: '2026-01-02' }]
      }
    );
    const { library: lib2, saveEntryTracking } = makeLibrary();
    render(Editor, { library: lib2, initial: completedMovie, close: vi.fn() });
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));

    const rewatchBtn = screen.getByRole('button', { name: /Rewatch/i });
    expect(rewatchBtn).toBeTruthy();

    await fireEvent.click(rewatchBtn);
    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('in-progress');
    expect((screen.getByLabelText('Progress (min)') as HTMLInputElement).value).toBe('0');

    // Switching back to completed reverses the rewatch cleanly.
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
    expect(screen.getByRole('button', { name: /Rewatch/i })).toBeTruthy();
    expect((screen.getByLabelText('Progress (min)') as HTMLInputElement).value).toBe('100');

    await fireEvent.click(screen.getByRole('button', { name: /Rewatch/i }));
    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1].history).toEqual([
      { started: '2026-01-01', finished: '2026-01-02' },
      { started: today(), finished: null }
    ]);
  });

  it('browses catalog-only series and acts on episodes without adding the series', async () => {
    const series: Extract<CatalogEntry, { format: 'series' }> = {
      ...makeEntry({ title: 'Example Show', references: [] }),
      format: 'series',
      metadata: { seriesStatus: 'ongoing' }
    };
    const season: Extract<CatalogEntry, { format: 'season' }> = {
      ...series,
      id: await partId(series.id, 'season', 1),
      format: 'season',
      title: 'Season 1',
      metadata: { parentId: series.id, number: 1 }
    };
    const episode: Extract<CatalogEntry, { format: 'episode' }> = {
      ...season,
      id: await partId(season.id, 'episode', 1),
      format: 'episode',
      title: 'Pilot',
      metadata: { parentId: season.id, number: 1 }
    };
    const { library, add, saveEntryTracking, setEpisodeWatched } = makeLibrary({
      catalog: [series, season, episode]
    });
    render(Editor, { library, initial: null, close: vi.fn() });

    await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
      target: { value: 'Example Show' }
    });
    expect(screen.getByRole('button', { name: /Example Show.*Add to library/ })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Browse seasons for Example Show' }));
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (1)' }));
    await fireEvent.click(screen.getByRole('button', { name: /^Season 1/ }));
    expect(screen.getByText('E1: Pilot')).toBeTruthy();
    await fireEvent.click(screen.getByRole('checkbox', { name: 'Mark Pilot watched' }));
    expect(setEpisodeWatched).toHaveBeenCalledExactlyOnceWith(episode.id, true);
    expect(add).not.toHaveBeenCalled();
    expect(saveEntryTracking).not.toHaveBeenCalled();
  });

  it('adds a catalog-only series explicitly from search', async () => {
    const series: Extract<CatalogEntry, { format: 'series' }> = {
      ...makeEntry({ title: 'Example Show', references: [] }),
      format: 'series',
      metadata: { seriesStatus: 'ongoing' }
    };
    const { library, add } = makeLibrary({ catalog: [series] });
    render(Editor, { library, initial: null, close: vi.fn() });
    await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
      target: { value: 'Example Show' }
    });
    await fireEvent.click(screen.getByRole('button', { name: /Example Show.*Add to library/ }));
    expect(add).toHaveBeenCalledExactlyOnceWith(series, true);
  });

  it.each([true, false])(
    'searches TMDB for a short query with local match: %s',
    async (hasMatch) => {
      const local = makeEntry({ title: 'Dune', references: [] });
      const { library, request } = makeLibrary({ catalog: hasMatch ? [local] : [] });
      request.mockResolvedValue(Response.json([arrival]));
      render(Editor, { library, initial: null, close: vi.fn() });

      const input = screen.getByLabelText('Search movies and TV');
      await fireEvent.input(input, { target: { value: 'D' } });
      expect(!!screen.queryByRole('button', { name: /Dune.*Add to library/ })).toBe(hasMatch);
      const showMore = screen.getByRole<HTMLButtonElement>('button', {
        name: 'Show more — search TMDB beyond catalog'
      });
      expect(showMore.disabled).toBe(false);
      expect(request).not.toHaveBeenCalled();

      if (hasMatch) await fireEvent.click(showMore);
      else await fireEvent.submit(input.closest('form')!);

      expect(request).toHaveBeenCalledExactlyOnceWith('search?q=D');
      expect(await screen.findByRole('button', { name: 'Arrival 2016 Movie' })).toBeTruthy();
    }
  );

  it('adds matching catalog entries without duplicate membership', async () => {
    const tracked = makeEntry();
    const available = makeEntry({ title: 'The First Arrival', year: 1996, references: [] });
    const { library, request, add, saveEntryTracking } = makeLibrary({
      catalog: [
        tracked,
        available,
        makeEntry({
          title: 'Alien',
          references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '348' }]
        })
      ],
      items: [trackEntry(tracked, 1024)]
    });
    const close = vi.fn();
    render(Editor, { library, initial: null, close });

    await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
      target: { value: ' ARRIVAL ' }
    });
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /Arrival 2016 Movie In library/ })
        .disabled
    ).toBe(true);
    expect(screen.queryByRole('button', { name: /Alien/ })).toBeNull();

    await fireEvent.click(
      screen.getByRole('button', {
        name: /The First Arrival 1996 Movie In catalog · Add to library/
      })
    );
    expect(add).toHaveBeenCalledExactlyOnceWith(available, true);
    expect(saveEntryTracking).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('does not open the editor for unsupported formats like chapters while opening episodes in the episode editor', async () => {
    const seriesId = crypto.randomUUID();
    const chapter: CatalogEntry = {
      ...makeEntry(),
      id: await partId(seriesId, 'chapter', 1),
      format: 'chapter',
      metadata: { parentId: seriesId, number: 1, pages: 24 }
    };
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();
    render(Editor, { library, initial: trackEntry(chapter, 1024), close });

    expect(close).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveEntryTracking).not.toHaveBeenCalled();
    cleanup();

    const seasonId = crypto.randomUUID();
    const episode: CatalogEntry = {
      ...makeEntry(),
      id: await partId(seasonId, 'episode', 1),
      format: 'episode',
      metadata: { parentId: seasonId, number: 1, runtime: 45 }
    };
    const closeEp = vi.fn();
    render(Editor, { library, initial: trackEntry(episode, 1024), close: closeEp });
    expect(closeEp).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Edit episode' })).toBeTruthy();
  });

  it('filters unified catalog search by All / Movies / TV and scopes manual match warnings by format', async () => {
    const movie = makeEntry({ title: 'Arrival Again', references: [] });
    const series: CatalogEntry = {
      ...makeEntry({ year: null, references: [] }),
      format: 'series',
      metadata: { seriesStatus: 'ongoing' }
    };
    const { library, add } = makeLibrary({ catalog: [series, movie] });
    render(Editor, { library, initial: null, close: vi.fn() });

    await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
      target: { value: 'Arrival' }
    });
    // All shows both Movie and TV with format badges.
    expect(
      screen.getByRole('button', { name: /Arrival Again 2016 Movie In catalog · Add to library/ })
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: /Arrival TV In catalog · Add to library/ })
    ).toBeTruthy();

    // Movies filter hides TV series.
    await fireEvent.click(screen.getByRole('button', { name: 'Movies' }));
    expect(screen.getByRole('button', { name: /Arrival Again 2016 Movie/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Arrival TV/ })).toBeNull();

    // TV filter hides movies.
    await fireEvent.click(screen.getByRole('button', { name: 'TV' }));
    expect(screen.queryByRole('button', { name: /Arrival Again/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Arrival TV/ })).toBeTruthy();

    // Back to Movies: manual movie does not warn against same-title TV series.
    await fireEvent.click(screen.getByRole('button', { name: 'Movies' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
    expect(screen.queryByText(/Matches Arrival/)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Add to library' }));
    expect(add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ format: 'movie', title: 'Arrival' }),
      true
    );
  });

  it.each([
    { label: 'Add to catalog', track: false },
    { label: 'Add to library', track: true }
  ])(
    'imports TMDB metadata with $label after deduping search and retrying details',
    async ({ label, track }) => {
      const knownTitle: CatalogCandidate = {
        format: 'movie',
        title: 'Alien',
        year: 1979,
        poster: null,
        overview: 'Classic.',
        metadata: { runtime: null },
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '348' }]
      };
      const detailCandidate: CatalogCandidate = {
        format: 'movie',
        title: 'Aliens',
        year: 1986,
        poster: 'https://image.tmdb.org/t/p/w500/aliens.jpg',
        overview: 'This time it is war.',
        metadata: { runtime: 137 },
        classifications: [],
        references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '679' }]
      };

      const { library, request, add, saveEntryTracking } = makeLibrary({
        catalog: [
          makeEntry({ ...knownTitle, title: 'Xenomorph' }),
          makeEntry({ ...detailCandidate, references: [] })
        ]
      });
      const searchCandidate: CatalogCandidate = {
        ...detailCandidate,
        metadata: { runtime: null }
      };
      const series: CatalogCandidate = {
        ...searchCandidate,
        format: 'series',
        title: 'Alien Series',
        metadata: {},
        references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '679' }]
      };
      const details = Promise.withResolvers<Response>();
      request
        .mockResolvedValueOnce(
          Response.json([knownTitle, series, searchCandidate, searchCandidate])
        )
        .mockReturnValueOnce(details.promise)
        .mockResolvedValueOnce(Response.json(detailCandidate));

      const close = vi.fn();
      render(Editor, { library, initial: null, close });

      await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
        target: { value: 'Alien' }
      });
      await fireEvent.click(
        screen.getByRole('button', { name: 'Show more — search TMDB beyond catalog' })
      );

      const newBtn = await screen.findByRole<HTMLButtonElement>('button', {
        name: 'Aliens 1986 Movie'
      });
      expect(
        screen.getByRole('button', { name: /Aliens 1986 Movie In catalog · Add to library/ })
      ).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Alien 1979 Movie' })).toBeNull();
      // Unified search includes TV series results alongside movies with a TV badge.
      expect(screen.getByRole('button', { name: 'Alien Series 1986 TV' })).toBeTruthy();
      expect(add).not.toHaveBeenCalled();
      expect(saveEntryTracking).not.toHaveBeenCalled();
      const existing = screen.getByRole<HTMLButtonElement>('button', {
        name: /Xenomorph 1979 Movie In catalog · Add to library/
      });
      expect(existing.disabled).toBe(false);

      await fireEvent.click(newBtn);
      const manual = screen.getByRole<HTMLButtonElement>('button', { name: 'Add manually' });
      expect(newBtn.disabled).toBe(true);
      expect(manual.disabled).toBe(true);
      expect(existing.disabled).toBe(true);

      details.reject(new Error('Details unavailable.'));
      expect(await screen.findByRole('alert')).toHaveProperty(
        'textContent',
        'Details unavailable.'
      );
      expect(newBtn.disabled).toBe(false);
      expect(manual.disabled).toBe(false);
      expect(existing.disabled).toBe(false);

      await fireEvent.click(newBtn);
      expect(await screen.findByRole('heading', { name: 'Aliens 1986' })).toBeTruthy();
      expect(screen.getByText('137 min')).toBeTruthy();
      for (const field of ['Title', 'Year', 'Runtime (min)', 'Status', 'Review']) {
        expect(screen.queryByLabelText(field)).toBeNull();
      }
      expect(request).toHaveBeenNthCalledWith(1, 'search?q=Alien');
      expect(request).toHaveBeenNthCalledWith(2, 'search/679?provider=tmdb');
      expect(request).toHaveBeenNthCalledWith(3, 'search/679?provider=tmdb');

      await fireEvent.click(screen.getByRole('button', { name: label }));
      expect(add).toHaveBeenCalledExactlyOnceWith(
        { ...detailCandidate, id: expect.any(String) },
        track
      );
      expect(saveEntryTracking).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    }
  );

  it('preserves read-only TMDB metadata without a runtime while autosaving review', async () => {
    const initial = makeLibraryEntry({
      title: 'Arrival',
      year: 2016,
      poster: 'https://image.tmdb.org/t/p/w500/arrival.jpg',
      overview: 'Linguistics meets first contact.',
      metadata: { runtime: null }
    });
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    expect(screen.getByRole('heading', { name: 'Arrival 2016' })).toBeTruthy();
    expect(screen.queryByText(/^\S+ min$/)).toBeNull();
    for (const label of ['Title', 'Year', 'Runtime (min)']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: 'Revisit' } });
    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][0]).toEqual(initial.entry);
    expect(saveEntryTracking.mock.calls[0][1].review).toBe('Revisit');
  });

  it('keeps a failed autosave draft and retries it before closing', async () => {
    const initial = makeLibraryEntry();
    const { library, saveEntryTracking } = makeLibrary();
    library.retryableWrite = true;
    library.retry.mockImplementation(async () => {
      const [entry, tracking, draft] = saveEntryTracking.mock.calls[0];
      return saveEntryTracking(entry, tracking, draft);
    });
    const write = Promise.withResolvers<Tracking>();
    saveEntryTracking.mockReturnValueOnce(write.promise);
    const close = vi.fn();
    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    const review = screen.getByLabelText<HTMLTextAreaElement>('Review');
    await fireEvent.input(review, { target: { value: 'Revisit' } });
    await screen.findByText('Saving…');
    expect(screen.queryByText('Changes saved')).toBeNull();

    write.reject(new Error('Save unavailable.'));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Save unavailable.');
    expect(screen.queryByText('Changes saved')).toBeNull();
    expect(review.value).toBe('Revisit');
    expect(close).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('button', { name: 'Retry save' }));
    await screen.findByText('Changes saved');
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saveEntryTracking).toHaveBeenCalledTimes(2);
    expect(saveEntryTracking.mock.calls[1][1]).toMatchObject({
      entryId: initial.entry.id,
      review: 'Revisit'
    });
  });

  it('automatically persists star and half-star ratings', async () => {
    const initial = makeLibraryEntry({}, { rating: 7 });
    const { library, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect(screen.getByRole('radio', { name: '3.5 stars' }).getAttribute('aria-checked')).toBe(
      'true'
    );
    expect(screen.getByText('3.5 / 5')).toBeTruthy();

    await fireEvent.click(screen.getByRole('radio', { name: '4.5 stars' }));
    expect(screen.getByText('4.5 / 5')).toBeTruthy();
    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1].rating).toBe(9);
  });

  it.each([
    { label: 'Add to catalog', track: false },
    { label: 'Add to library', track: true }
  ])(
    'lets $label create a distinct manual entry despite a title and year match',
    async ({ label, track }) => {
      const match = makeEntry({ title: 'Solaris', year: 1972, references: [] });
      const { library, add, saveEntryTracking } = makeLibrary({ catalog: [match] });
      const attempt = Promise.withResolvers<Awaited<ReturnType<Library['add']>>>();
      add.mockReturnValueOnce(attempt.promise);
      const close = vi.fn();
      render(Editor, { library, initial: null, close });

      await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
        target: { value: 'solaris' }
      });
      await fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
      const title = screen.getByLabelText<HTMLInputElement>('Title');
      const year = screen.getByLabelText<HTMLInputElement>('Year');
      expect(title.value).toBe('solaris');
      expect(screen.queryByLabelText('Status')).toBeNull();
      expect(screen.queryByLabelText('Review')).toBeNull();
      await fireEvent.input(title, { target: { value: '  SOLARIS ' } });
      await fireEvent.input(year, { target: { value: '2002' } });
      expect(screen.queryByRole('status')).toBeNull();
      await fireEvent.input(year, { target: { value: '1972' } });
      expect(screen.getByRole('status').textContent).toContain(
        'You can still add a separate entry.'
      );

      const submit = screen.getByRole<HTMLButtonElement>('button', { name: label });
      await fireEvent.click(submit);
      const [firstAttempt] = add.mock.calls[0];
      expect(firstAttempt).toEqual({
        id: expect.any(String),
        format: 'movie',
        title: 'SOLARIS',
        year: 1972,
        poster: null,
        overview: '',
        metadata: { runtime: null },
        classifications: [],
        references: []
      });
      expect(firstAttempt.id).not.toBe(match.id);
      expect(add).toHaveBeenCalledWith(firstAttempt, track);
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Add to catalog' }).disabled
      ).toBe(true);
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Add to library' }).disabled
      ).toBe(true);
      expect(close).not.toHaveBeenCalled();

      attempt.reject(new Error('Cannot add right now.'));
      expect(await screen.findByRole('alert')).toHaveProperty(
        'textContent',
        'Cannot add right now.'
      );
      expect(title.value).toBe('  SOLARIS ');
      expect(year.value).toBe('1972');
      await fireEvent.click(submit);
      expect(add).toHaveBeenNthCalledWith(2, firstAttempt, track);
      expect(saveEntryTracking).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
    }
  );

  it('keeps existing manual metadata read-only while saving personal edits', async () => {
    const initial = makeLibraryEntry({
      title: 'Solaris',
      year: 1972,
      metadata: { runtime: 167 },
      references: []
    });
    const { library, add, saveEntryTracking } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    expect(screen.getByRole('heading', { name: 'Solaris 1972' })).toBeTruthy();
    expect(screen.getByText('167 min')).toBeTruthy();
    for (const field of ['Title', 'Year', 'Runtime (min)']) {
      expect(screen.queryByLabelText(field)).toBeNull();
    }

    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), { target: { value: 'Revisit' } });
    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1]).toEqual({ ...initial.tracking, review: 'Revisit' });
    expect(add).not.toHaveBeenCalled();
  });

  it('soft-deletes movie through the delete confirmation flow', async () => {
    const initial = makeLibraryEntry({ title: 'Solaris' }, { version: 3 });
    const { library, saveEntryTracking } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));
    expect(
      screen.getByText(
        'Remove Solaris from your library? Its tracking and viewing history will be retained.'
      )
    ).toBeTruthy();

    // Cancel returns to the edit form without saving.
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Remove Solaris from your library/)).toBeNull();
    expect(saveEntryTracking).not.toHaveBeenCalled();

    // Confirm delete soft-deletes initial movie and closes dialog.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));

    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][1]).toEqual({ ...initial.tracking, deleted: true });
  });

  it('imports a TMDB TV series via unified search and calls importTmdbSeries', async () => {
    const tvCandidate: CatalogCandidate = {
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: 'Office mystery.',
      metadata: {},
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }]
    };
    const { library, request, importTmdbSeries, add } = makeLibrary();
    request.mockResolvedValueOnce(Response.json([tvCandidate])).mockResolvedValueOnce(
      Response.json({
        series: { ...tvCandidate, metadata: { seriesStatus: 'ongoing' } },
        seasons: [
          { number: 1, title: 'Season 1', episodeCount: 9 },
          { number: 2, title: 'Season 2', episodeCount: 10 }
        ]
      })
    );
    const close = vi.fn();
    render(Editor, { library, initial: null, close });

    await fireEvent.click(screen.getByRole('button', { name: 'TV' }));
    await fireEvent.input(screen.getByLabelText('Search movies and TV'), {
      target: { value: 'Severance' }
    });
    await fireEvent.click(
      screen.getByRole('button', { name: 'Show more — search TMDB beyond catalog' })
    );

    const resultBtn = await screen.findByRole('button', { name: 'Severance 2022 TV' });
    await fireEvent.click(resultBtn);

    expect(await screen.findByRole('heading', { name: 'Severance' })).toBeTruthy();
    expect(screen.getByText(/TV series · 2022 · Ongoing · 2 seasons/)).toBeTruthy();
    expect(request).toHaveBeenNthCalledWith(1, 'search?q=Severance&format=tv');
    expect(request).toHaveBeenNthCalledWith(2, 'search/95396?format=tv&provider=tmdb');

    await fireEvent.click(screen.getByRole('button', { name: 'Add to library' }));
    await vi.waitFor(() => expect(importTmdbSeries).toHaveBeenCalledExactlyOnceWith(95396, true));
    expect(add).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('creates a manual TV series with airing status and adds manual seasons and episodes', async () => {
    const { library, add } = makeLibrary();
    const close = vi.fn();
    render(Editor, { library, initial: null, close });

    await fireEvent.click(screen.getByRole('button', { name: 'Add manually' }));
    await fireEvent.change(screen.getByLabelText('Format'), { target: { value: 'series' } });
    await fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'Indie Anthology' } });
    await fireEvent.input(screen.getByLabelText('Year'), { target: { value: '2026' } });
    await fireEvent.change(screen.getByLabelText('Airing status'), { target: { value: 'ended' } });
    await fireEvent.input(screen.getByLabelText('Air date'), { target: { value: '2026-01-10' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Add to library' }));

    await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    const createdSeries = add.mock.calls[0][0] as CatalogEntry;
    expect(createdSeries).toEqual({
      id: expect.any(String),
      format: 'series',
      title: 'Indie Anthology',
      year: 2026,
      poster: null,
      overview: '',
      metadata: { seriesStatus: 'ended', airDate: '2026-01-10' },
      classifications: [],
      references: []
    });
    expect(add.mock.calls[0][1]).toBe(true);
    cleanup();

    // Open the series in Editor and add a manual season and episode.
    const season1Id = await partId(createdSeries.id, 'season', 1);
    const existingSeason: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: createdSeries.id, number: 1, airDate: '2026-01-10' }
    };
    const { library: editLib, add: editAdd } = makeLibrary({
      catalog: [createdSeries, existingSeason]
    });
    render(Editor, {
      library: editLib,
      initial: trackEntry(createdSeries, 1024),
      close: vi.fn()
    });

    // Add Season 2 from the Seasons tab.
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (1)' }));
    await fireEvent.input(screen.getByLabelText('Season title'), {
      target: { value: 'Season Two' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Add season' }));
    await vi.waitFor(() => expect(editAdd).toHaveBeenCalledTimes(1));
    expect(editAdd.mock.calls[0][0]).toEqual({
      id: await partId(createdSeries.id, 'season', 2),
      format: 'season',
      title: 'Season Two',
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: createdSeries.id, number: 2, airDate: null }
    });

    // Add Episode 1 to Season 1
    await fireEvent.input(screen.getByLabelText('Episode title'), { target: { value: 'Pilot' } });
    await fireEvent.input(screen.getByLabelText('Episode runtime (min)'), {
      target: { value: '45' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Add episode' }));
    await vi.waitFor(() => expect(editAdd).toHaveBeenCalledTimes(2));
    expect(editAdd.mock.calls[1][0]).toEqual({
      id: await partId(season1Id, 'episode', 1),
      format: 'episode',
      title: 'Pilot',
      year: null,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: season1Id, number: 1, runtime: 45, airDate: null }
    });
  });

  it('browses seasons in order, lazily loads TMDB episodes on expand, toggles watched/watch-again, and runs bulk actions', async () => {
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const season2Id = await partId(seriesId, 'season', 2);
    const ep1Id = await partId(season1Id, 'episode', 1);
    const ep2Id = await partId(season1Id, 'episode', 2);
    const ep3Id = await partId(season1Id, 'episode', 3);

    const series: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: {
        parentId: seriesId,
        number: 1,
        airDate: '2022-02-18',
        episodeCount: 3,
        loadedEpisodeNumbers: [1, 2, 3]
      }
    };
    const season2: CatalogEntry = {
      id: season2Id,
      format: 'season',
      title: 'Season 2',
      year: 2025,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2002' }],
      metadata: { parentId: seriesId, number: 2, airDate: '2025-01-17', episodeCount: 10 }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Good News About Hell',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3001' }],
      metadata: { parentId: season1Id, number: 1, runtime: 57, airDate: '2022-02-18' }
    };
    const ep2: CatalogEntry = {
      id: ep2Id,
      format: 'episode',
      title: 'Half Loop',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3002' }],
      metadata: { parentId: season1Id, number: 2, runtime: 55, airDate: '2022-02-18' }
    };
    const ep3: CatalogEntry = {
      id: ep3Id,
      format: 'episode',
      title: 'Future Episode',
      year: 2099,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-episode', externalId: '3003' }],
      metadata: { parentId: season1Id, number: 3, runtime: 50, airDate: '2099-01-01' }
    };

    const ep2Tracked = trackEntry(ep2, 1024);
    ep2Tracked.tracking.status = 'completed';
    ep2Tracked.tracking.progress = { format: 'episode', minutes: 55 };
    ep2Tracked.tracking.history = [{ started: null, finished: '2026-04-01' }];

    // Pass seasons intentionally out of order to verify canonical ordering.
    const { library, loadSeasonEpisodes, setEpisodeWatched, watchEpisodeAgain, markSeasonWatched } =
      makeLibrary({
        catalog: [series, season2, season1, ep1, ep2, ep3],
        items: [trackEntry(series, 1024), ep2Tracked]
      });

    render(Editor, { library, initial: trackEntry(series, 1024), close: vi.fn() });
    expect(screen.getByRole('tab', { name: 'Details', selected: true })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (2)' }));

    // Seasons appear in canonical season-number order (Season 1 before Season 2).
    const seasonButtons = screen.getAllByRole('button', { name: /^Season [12]/ });
    expect(seasonButtons[0].textContent).toContain('Season 1');
    expect(seasonButtons[1].textContent).toContain('Season 2');

    // Expanding unloaded TMDB Season 2 triggers lazy fetch.
    await fireEvent.click(seasonButtons[1]);
    await vi.waitFor(() => expect(loadSeasonEpisodes).toHaveBeenCalledExactlyOnceWith(seriesId, 2));

    // Expanding already-cached Season 1 displays episodes without refetching.
    await fireEvent.click(seasonButtons[0]);
    expect(loadSeasonEpisodes).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Good News About Hell/)).toBeTruthy();
    expect(screen.getByText(/Upcoming/)).toBeTruthy();

    // Toggle Episode 1 watched.
    await fireEvent.click(screen.getByRole('checkbox', { name: /Good News About Hell/ }));
    await vi.waitFor(() => expect(setEpisodeWatched).toHaveBeenCalledExactlyOnceWith(ep1Id, true));

    // Already-watched Episode 2 offers 1-click Watch again.
    await fireEvent.click(screen.getByRole('button', { name: /Watch Half Loop again/ }));
    await vi.waitFor(() => expect(watchEpisodeAgain).toHaveBeenCalledExactlyOnceWith(ep2Id));

    // Mark up to here on Episode 2.
    await fireEvent.click(screen.getByRole('button', { name: /Mark up to Half Loop watched/ }));
    await vi.waitFor(() => expect(markSeasonWatched).toHaveBeenCalledWith(season1Id, 2));

    await fireEvent.click(
      screen.getByRole('button', { name: /Mark up to Future Episode watched/ })
    );
    await vi.waitFor(() => expect(markSeasonWatched).toHaveBeenCalledWith(season1Id, 3));

    // Mark season watched on Season 2.
    await fireEvent.click(screen.getByRole('button', { name: 'Mark Season 2 watched' }));
    await vi.waitFor(() => expect(markSeasonWatched).toHaveBeenCalledWith(season2Id));
  });

  it('opens an episode and a season in the full editor with runtime validation, queue, review, tags, and manual history edits', async () => {
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const ep1Id = await partId(season1Id, 'episode', 1);

    const series: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesId, number: 1, airDate: '2022-02-18' }
    };
    const ep1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Good News About Hell',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: season1Id, number: 1, runtime: 57, airDate: '2022-02-18' }
    };

    const { library, saveEntryTracking } = makeLibrary({
      catalog: [series, season1, ep1],
      items: [trackEntry(series, 1024), trackEntry(season1, 1024), trackEntry(ep1, 1024)]
    });

    render(Editor, { library, initial: trackEntry(series, 1024), close: vi.fn() });

    // Series modal shows year in the metadata line (not the title) and keeps Favourite visible across tabs.
    expect(screen.getByRole('heading', { name: 'Severance' })).toBeTruthy();
    expect(screen.getByText('TV series · 2022 · Ongoing')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Favourite' })).toBeTruthy();

    await fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByRole('button', { name: 'Favourite' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (1)' }));
    await fireEvent.click(screen.getByRole('button', { name: /^Season 1/ }));
    await fireEvent.click(screen.getByRole('button', { name: /E1: Good News About Hell/ }));

    expect(await screen.findByRole('heading', { name: 'Edit episode' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));

    // Runtime validation rejects minutes > 57.
    await fireEvent.input(screen.getByLabelText('Progress (min)'), { target: { value: '60' } });
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Progress exceeds runtime.'
    );
    expect(saveEntryTracking).not.toHaveBeenCalled();

    // Fix progress and edit the episode's tracking fields.
    await fireEvent.input(screen.getByLabelText('Progress (min)'), { target: { value: '30' } });
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'queued' } });
    await fireEvent.change(screen.getByLabelText('Priority'), { target: { value: 'high' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Favourite' }));
    const episodeTags = screen.getByLabelText('Tags');
    await fireEvent.input(episodeTags, { target: { value: 'pilot, thriller' } });
    await fireEvent.keyDown(episodeTags, { key: 'Enter' });
    await fireEvent.click(screen.getByRole('button', { name: 'Add viewing' }));
    await fireEvent.change(screen.getByLabelText('Started'), { target: { value: '2026-04-01' } });
    await fireEvent.change(screen.getByLabelText('Finished'), { target: { value: '2026-04-02' } });
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.click(screen.getByRole('radio', { name: '4.5 stars' }));
    expect(screen.getByText('4.5 / 5')).toBeTruthy();
    await fireEvent.input(screen.getByLabelText('Review'), {
      target: { value: 'Great opening scene' }
    });

    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(1);
    expect(saveEntryTracking.mock.calls[0][0]).toEqual(ep1);
    expect(saveEntryTracking.mock.calls[0][1]).toMatchObject({
      status: 'queued',
      priority: 'high',
      rating: 9,
      favourite: true,
      tags: ['pilot', 'thriller'],
      review: 'Great opening scene',
      progress: { format: 'episode', minutes: 30 },
      history: [{ started: '2026-04-01', finished: '2026-04-02' }]
    });

    // Autosave keeps the episode open; navigate back to open Season 1.
    expect(screen.getByRole('heading', { name: 'Edit episode' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Back to Severance' }));
    expect(await screen.findByRole('heading', { name: 'Edit TV series' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Season 1' }));
    expect(await screen.findByRole('heading', { name: 'Edit season' })).toBeTruthy();
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));

    await fireEvent.click(screen.getByRole('radio', { name: '3.5 stars' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Clear rating' }));
    expect(screen.getByText('Unrated')).toBeTruthy();
    await fireEvent.click(screen.getByRole('radio', { name: '4.5 stars' }));
    await fireEvent.input(screen.getByLabelText('Review'), {
      target: { value: 'Best season' }
    });

    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(2);
    expect(saveEntryTracking.mock.calls[1][0]).toEqual(season1);
    expect(saveEntryTracking.mock.calls[1][1]).toMatchObject({
      rating: 9,
      review: 'Best season',
      progress: { format: 'season', percentage: 0 }
    });
  });

  it('preserves manual history edits across status changes, rolls back season progress, and restores failed checkboxes', async () => {
    const seriesId = crypto.randomUUID();
    const season1Id = await partId(seriesId, 'season', 1);
    const manualSeasonId = await partId(seriesId, 'season', 2);
    const ep1Id = await partId(season1Id, 'episode', 1);

    const series: CatalogEntry = {
      id: seriesId,
      format: 'series',
      title: 'Severance',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv', externalId: '95396' }],
      metadata: { seriesStatus: 'ongoing' }
    };
    const season1: CatalogEntry = {
      id: season1Id,
      format: 'season',
      title: 'Season 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [{ provider: 'tmdb', mediaType: 'tv-season', externalId: '2001' }],
      metadata: { parentId: seriesId, number: 1 }
    };
    const manualSeason: CatalogEntry = {
      id: manualSeasonId,
      format: 'season',
      title: 'Manual Season',
      year: 2026,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: seriesId, number: 2 }
    };
    const manualEp1: CatalogEntry = {
      id: ep1Id,
      format: 'episode',
      title: 'Manual Ep 1',
      year: 2022,
      poster: null,
      overview: '',
      classifications: [],
      references: [],
      metadata: { parentId: season1Id, number: 1, runtime: 50, airDate: '2022-02-18' }
    };

    const { library, loadSeasonEpisodes, setEpisodeWatched, saveEntryTracking } = makeLibrary({
      catalog: [series, season1, manualSeason, manualEp1],
      items: [trackEntry(series, 1024)]
    });
    setEpisodeWatched.mockRejectedValueOnce(
      new Error('Resolve the sync conflict before editing this entry.')
    );

    render(Editor, { library, initial: trackEntry(series, 1024), close: vi.fn() });

    // Expanding manual season on a TMDB series does NOT hit TMDB.
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (2)' }));
    await fireEvent.click(screen.getByRole('button', { name: /^Manual Season/ }));
    expect(loadSeasonEpisodes).not.toHaveBeenCalled();

    // Expanding TMDB season with only a manual episode DOES lazily fetch TMDB.
    loadSeasonEpisodes.mockRejectedValueOnce(new Error('Offline'));
    await fireEvent.click(screen.getByRole('button', { name: /^Season 1/ }));
    await vi.waitFor(() => expect(loadSeasonEpisodes).toHaveBeenCalledExactlyOnceWith(seriesId, 1));

    expect(await screen.findByText('Offline')).toBeTruthy();

    // Failed checkbox toggle reverts the DOM checkbox back to unchecked.
    const checkbox = screen.getByRole('checkbox', { name: /Manual Ep 1/ }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    await fireEvent.click(checkbox);
    expect(
      await screen.findByText('Resolve the sync conflict before editing this entry.')
    ).toBeTruthy();
    expect(checkbox.checked).toBe(false);

    // Series review flushes when drilling into Season 1 and survives returning.
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    await fireEvent.input(screen.getByLabelText('Review'), {
      target: { value: 'Series draft' }
    });
    await fireEvent.click(screen.getByRole('tab', { name: 'Seasons (2)' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Edit Season 1' }));

    // Opening an unloaded season retries the fetch even without expanding it again.
    await vi.waitFor(() => expect(loadSeasonEpisodes).toHaveBeenCalledTimes(2));
    expect(saveEntryTracking.mock.calls[0][0]).toEqual(series);
    expect(saveEntryTracking.mock.calls[0][1].review).toBe('Series draft');

    // Season progress reverts from 100 when switching Completed -> Backlog.
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    const progressPct = screen.getByLabelText('Progress (%)') as HTMLInputElement;
    await fireEvent.input(progressPct, { target: { value: '40' } });
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
    expect(progressPct.value).toBe('100');
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'backlog' } });
    expect(progressPct.value).toBe('40');

    // Manual history edits survive subsequent status changes and details stays open on 2nd viewing.
    await fireEvent.click(screen.getByRole('button', { name: 'Add viewing' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add viewing' }));
    const detailsEl = screen.getByText('Viewing history (2)').closest('details')!;
    expect(detailsEl.open).toBe(true);
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'queued' } });
    expect(screen.getByText('Viewing history (2)')).toBeTruthy();

    await screen.findByText('Changes saved');
    expect(saveEntryTracking).toHaveBeenCalledTimes(2);
    expect(saveEntryTracking.mock.calls[1][0]).toEqual(season1);
    expect(saveEntryTracking.mock.calls[1][1].history).toHaveLength(2);

    // Returning to series keeps Season 1 expanded and preserves series review.
    await fireEvent.click(screen.getByRole('button', { name: 'Back to Severance' }));
    expect(
      (await screen.findByRole('button', { name: /^Season 1/ })).getAttribute('aria-expanded')
    ).toBe('true');
    await fireEvent.click(screen.getByRole('tab', { name: 'Reviews' }));
    expect((screen.getByLabelText('Review') as HTMLTextAreaElement).value).toBe('Series draft');
  });

  it('shows and auto-saves custom fields inline in Tracking without creating Tracking, and resolves conflicts', async () => {
    const entry = makeEntry({ title: 'Dune' });
    const scoreField: CustomFieldDefinition = {
      id: crypto.randomUUID(),
      label: 'Personal score',
      type: 'number',
      mediaTypes: null,
      version: 0
    };
    const remarkField: CustomFieldDefinition = {
      id: crypto.randomUUID(),
      label: 'Personal remark',
      type: 'short-text',
      mediaTypes: ['movie'],
      version: 0
    };
    const episodeOnlyField: CustomFieldDefinition = {
      id: crypto.randomUUID(),
      label: 'Episode note',
      type: 'short-text',
      mediaTypes: ['episode'],
      version: 0
    };
    const flagField: CustomFieldDefinition = {
      id: crypto.randomUUID(),
      label: 'Personal flag',
      type: 'checkbox',
      mediaTypes: null,
      version: 0
    };
    const priceField: CustomFieldDefinition = {
      id: crypto.randomUUID(),
      label: 'Ticket price',
      type: 'currency',
      currency: 'GBP',
      mediaTypes: null,
      version: 0
    };

    const definitions = [scoreField, remarkField, episodeOnlyField, flagField, priceField];
    const stored = new Map<string, { value: unknown; version: number }>();
    let triggerConflictOnNextScoreSave = false;

    const { library, request, saveEntryTracking } = makeLibrary({ catalog: [entry] });
    request.mockImplementation(async (path, init) => {
      if (path.startsWith('metadata?')) return Response.json({ identities: [] });
      if (path.startsWith('custom-fields') && (!init?.method || init.method === 'GET')) {
        return Response.json({
          definitions,
          values: [...stored.entries()].map(([fieldId, rec]) => ({
            entryId: entry.id,
            fieldId,
            value: rec.value,
            version: rec.version
          }))
        });
      }
      if (path === 'custom-fields' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        if (body.kind === 'set-value') {
          if (body.fieldId === scoreField.id && triggerConflictOnNextScoreSave) {
            triggerConflictOnNextScoreSave = false;
            stored.set(scoreField.id, { value: 9, version: 5 });
            return Response.json({ message: 'Value changed.' }, { status: 409 });
          }
          const current = stored.get(body.fieldId);
          const next = {
            entryId: entry.id,
            fieldId: body.fieldId,
            value: body.value,
            version: current ? current.version + 1 : 0
          };
          stored.set(body.fieldId, { value: next.value, version: next.version });
          return Response.json({ value: next });
        }
      }
      return Response.json([]);
    });

    const close = vi.fn();
    const openCustomFields = vi.fn();
    render(Editor, {
      library,
      initial: null,
      untracked: entry,
      close,
      openCustomFields
    });

    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    // Applicable fields appear inline in Tracking; inapplicable media-type fields do not.
    const scoreInput = (await screen.findByLabelText('Personal score')) as HTMLInputElement;
    const remarkInput = screen.getByLabelText('Personal remark') as HTMLInputElement;
    const flagCheckbox = screen.getByRole('checkbox', { name: 'Personal flag' });
    const priceInput = screen.getByLabelText('Ticket price') as HTMLInputElement;
    const priceSymbol = priceInput.parentElement?.querySelector('[data-currency-symbol="GBP"]');
    expect(priceSymbol?.textContent?.trim()).toBe('£');
    expect(screen.queryByLabelText('Episode note')).toBeNull();
    expect(screen.getByRole('button', { name: 'Manage custom fields' })).toBeTruthy();

    // No undo button is shown on initial open before any edits.
    expect(screen.queryByRole('button', { name: /^Undo / })).toBeNull();

    // Checkbox starts indeterminate (Unset) and cycles Unset -> Checked -> Unchecked -> Unset on click.
    expect(flagCheckbox.getAttribute('aria-checked')).toBe('mixed');
    await fireEvent.click(flagCheckbox);
    await vi.waitFor(() => expect(stored.get(flagField.id)?.value).toBe(true));
    expect(flagCheckbox.getAttribute('aria-checked')).toBe('true');

    await fireEvent.click(flagCheckbox);
    await vi.waitFor(() => expect(stored.get(flagField.id)?.value).toBe(false));
    expect(flagCheckbox.getAttribute('aria-checked')).toBe('false');
    expect(saveEntryTracking).not.toHaveBeenCalled();

    await fireEvent.click(flagCheckbox);
    await vi.waitFor(() => expect(stored.get(flagField.id)?.value).toBeNull());
    expect(flagCheckbox.getAttribute('aria-checked')).toBe('mixed');

    // Auto-saves text, number, and currency fields after debounce.
    await fireEvent.input(priceInput, { target: { value: '12.50' } });
    await fireEvent.input(remarkInput, { target: { value: 'Great cinematography' } });
    await fireEvent.input(scoreInput, { target: { value: '0' } });
    await vi.waitFor(() => {
      expect(stored.get(priceField.id)?.value).toBe('12.50');
      expect(stored.get(remarkField.id)?.value).toBe('Great cinematography');
      expect(stored.get(scoreField.id)?.value).toBe(0);
    });
    expect(saveEntryTracking).not.toHaveBeenCalled();

    // Temporary Undo button reverts the field to its previous value and disappears.
    const undoRemark = await screen.findByRole('button', { name: 'Undo Personal remark' });
    await fireEvent.click(undoRemark);
    await vi.waitFor(() => expect(stored.get(remarkField.id)?.value).toBeNull());
    expect(remarkInput.value).toBe('');
    expect(screen.queryByRole('button', { name: 'Undo Personal remark' })).toBeNull();

    // Conflict (409) preserves draft, blocks silent close, and supports Reload + Save draft.
    triggerConflictOnNextScoreSave = true;
    await fireEvent.input(scoreInput, { target: { value: '7' } });
    expect(await screen.findByText(/Value changed\./)).toBeTruthy();
    expect(scoreInput.value).toBe('7');
    await fireEvent.click(screen.getByRole('tab', { name: 'Details' }));
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    expect(scoreInput.value).toBe('7');
    expect(screen.getByText(/Value changed\./)).toBeTruthy();

    // Close stays open while conflict is unresolved.
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(close).not.toHaveBeenCalled();

    // Reload shows confirmed value and keeps draft until user explicitly clicks Save draft.
    await fireEvent.click(screen.getByRole('button', { name: 'Reload and review draft' }));
    expect(await screen.findByText(/Current saved value: 9/)).toBeTruthy();
    expect(scoreInput.value).toBe('7');

    await fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await vi.waitFor(() => expect(stored.get(scoreField.id)?.value).toBe(7));
    await screen.findByText('Changes saved');

    // Clicking Manage custom fields calls openCustomFields.
    await fireEvent.click(screen.getByRole('button', { name: 'Manage custom fields' }));
    await vi.waitFor(() => expect(openCustomFields).toHaveBeenCalledTimes(1));

    // Now closing succeeds cleanly without touching Tracking or forcing full refreshes.
    await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(saveEntryTracking).not.toHaveBeenCalled();
    expect(library.applyCustomFieldValue).toHaveBeenCalled();
    expect(library.refresh).not.toHaveBeenCalled();

    // Reopening the modal with saved values shows no Undo buttons.
    cleanup();
    render(Editor, {
      library,
      initial: null,
      untracked: entry,
      close: vi.fn(),
      openCustomFields
    });
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    expect(((await screen.findByLabelText('Personal score')) as HTMLInputElement).value).toBe('7');
    expect(screen.queryByRole('button', { name: /^Undo / })).toBeNull();
  });

  it('places admin and refresh actions on the left and untrack on the right of the actions bar', async () => {
    const movie = makeLibraryEntry();
    const { library, request } = makeLibrary({ catalog: [movie.entry] });
    render(Editor, { library, initial: movie, administrator: true, close: vi.fn() });

    const permRemove = screen.getByRole('button', { name: 'Remove' });
    const correct = screen.getByRole('button', { name: 'Correct shared details' });
    const refresh = screen.getByRole('button', { name: 'Refresh from TMDB' });
    const untrack = screen.getByRole('button', { name: 'Remove movie' });

    // Admin actions + refresh appear before untrack in DOM order (left -> right).
    expect(
      permRemove.compareDocumentPosition(untrack) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      correct.compareDocumentPosition(untrack) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      refresh.compareDocumentPosition(untrack) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    // Actions bar stays available across tabs (e.g., Tracking).
    await fireEvent.click(screen.getByRole('tab', { name: 'Tracking' }));
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh from TMDB' })).toBeTruthy();

    // Refreshing from upstream also reloads shared metadata.
    const metadataCallsBefore = request.mock.calls.filter(([path]) =>
      path.startsWith('metadata?')
    ).length;
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh from TMDB' }));
    await vi.waitFor(() => {
      const metadataCallsAfter = request.mock.calls.filter(([path]) =>
        path.startsWith('metadata?')
      ).length;
      expect(metadataCallsAfter).toBeGreaterThan(metadataCallsBefore);
    });

    // Non-admins do not see admin actions but still see Refresh and Untrack.
    cleanup();
    render(Editor, { library, initial: movie, administrator: false, close: vi.fn() });
    expect(screen.queryByRole('button', { name: /^Remove$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Block$/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Correct shared details' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Refresh from TMDB' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove movie' })).toBeTruthy();
  });

  it('toggles inline catalog editing with the pencil button and gates metadata management', async () => {
    const movie = makeLibraryEntry();
    const personIdentity = {
      id: 'person-1',
      type: 'person',
      name: 'Amy Adams',
      overrideName: null,
      image: null,
      sources: [
        {
          id: 'src-1',
          provider: 'tmdb',
          scope: 'person',
          externalId: '9273',
          name: 'Amy Adams',
          image: null,
          aliases: []
        }
      ],
      relationships: [{ role: 'cast', detail: 'Louise Banks' }]
    };
    const { library, request } = makeLibrary({ catalog: [movie.entry] });
    request.mockImplementation(async (path, init) => {
      if (path.startsWith('metadata?')) return Response.json({ identities: [personIdentity] });
      if (path === `admin/catalog/${movie.entry.id}/correction` && !init) {
        return Response.json({ overrides: {} });
      }
      if (path === `admin/catalog/${movie.entry.id}/correction` && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { title?: string; year?: number };
        const updated = { ...movie.entry, ...body };
        library.catalog = [updated];
        return Response.json({ entry: updated, overrides: body });
      }
      return Response.json([]);
    });

    render(Editor, { library, initial: movie, administrator: true, close: vi.fn() });

    // Outside edit mode, metadata is visible but NOT a manage button (reserved for future entity pages).
    expect(await screen.findByText('Amy Adams')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage Amy Adams' })).toBeNull();
    expect(screen.queryByLabelText('Title')).toBeNull();

    // Clicking the edit pencil switches into inline edit mode without opening a second dialog.
    const editToggle = screen.getByRole('button', { name: 'Correct shared details' });
    expect(editToggle.getAttribute('aria-pressed')).toBe('false');
    await fireEvent.click(editToggle);

    const titleInput = (await screen.findByLabelText('Title')) as HTMLInputElement;
    expect(editToggle.getAttribute('aria-pressed')).toBe('true');
    expect(titleInput.value).toBe('Arrival');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    // Edit mode enables clicking metadata items to open the identity management modal.
    expect(screen.getByRole('button', { name: 'Manage Amy Adams' })).toBeTruthy();

    // Saving inline edits sends only changed fields and returns to read-only view.
    await fireEvent.input(titleInput, { target: { value: 'Arrival (Corrected)' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save corrections' }));

    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        `admin/catalog/${movie.entry.id}/correction`,
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ title: 'Arrival (Corrected)' })
        })
      )
    );
    await vi.waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull());
    expect(screen.getByText('Arrival (Corrected) 2016')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage Amy Adams' })).toBeNull();
  });
});
