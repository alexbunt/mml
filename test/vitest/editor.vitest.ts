import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Editor from '../../src/lib/Editor.svelte';
import type { Library } from '../../src/lib/library.svelte';
import type { Candidate, Movie } from '../../src/lib/movie';
import { newMovie, today } from '../../src/lib/tracking';

function makeMovie(overrides: Partial<Movie> = {}): Movie {
  return {
    ...newMovie(
      {
        title: 'Arrival',
        year: 2016,
        tmdbId: 329865,
        poster: null,
        overview: 'Linguistics meets first contact.',
        runtime: 116
      },
      1024
    ),
    ...overrides
  };
}

function makeLibrary(
  overrides: Partial<{
    offline: boolean;
    movies: Movie[];
    request: Library['request'];
    save: Library['save'];
  }> = {}
) {
  const request = vi.fn<Library['request']>();
  const save = vi.fn<Library['save']>().mockResolvedValue(undefined);
  const library = {
    offline: false,
    movies: [] as Movie[],
    request,
    save,
    ...overrides
  } as unknown as Library;
  return {
    library,
    request: library.request as ReturnType<typeof vi.fn>,
    save: library.save as ReturnType<typeof vi.fn>
  };
}

describe('Editor.svelte', () => {
  afterEach(() => {
    cleanup();
  });

  it('reversibly switches statuses without clobbering manual progress edits', async () => {
    const initial = makeMovie({
      status: 'watching',
      runtime: 120,
      progress: 20,
      history: [{ started: '2026-03-01', finished: null }]
    });
    const { library, save } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    const statusSelect = screen.getByLabelText('Status') as HTMLSelectElement;
    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;

    // Manual progress edit should be preserved across reversible status switches.
    await fireEvent.input(progressInput, { target: { value: '55' } });
    expect(progressInput.value).toBe('55');

    // Switch to completed -> auto-fills progress to runtime (120) and disables input.
    await fireEvent.change(statusSelect, { target: { value: 'completed' } });
    expect(progressInput.value).toBe('120');
    expect(progressInput.disabled).toBe(true);

    // Switch back to watching -> restores manual progress (55) and unfinished history.
    await fireEvent.change(statusSelect, { target: { value: 'watching' } });
    expect(progressInput.value).toBe('55');
    expect(progressInput.disabled).toBe(false);

    // Submit and verify saved history wasn't polluted by the temporary completed switch.
    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));

    const saved = save.mock.calls[0][0] as Movie;
    expect(saved.status).toBe('watching');
    expect(saved.progress).toBe(55);
    expect(saved.history).toEqual([{ started: '2026-03-01', finished: null }]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('undoes automatic history & progress changes when switching from backlog -> completed -> backlog', async () => {
    const initial = makeMovie({ status: 'backlog', runtime: 116, progress: 10, history: [] });
    const { library, save } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    const statusSelect = screen.getByLabelText('Status') as HTMLSelectElement;
    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;

    await fireEvent.change(statusSelect, { target: { value: 'completed' } });
    expect(progressInput.value).toBe('116');
    expect(screen.getByText('Viewing history (1)')).toBeTruthy();

    await fireEvent.change(statusSelect, { target: { value: 'backlog' } });
    expect(progressInput.value).toBe('10');
    expect(screen.queryByText(/Viewing history/)).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0][0] as Movie).history).toEqual([]);
    expect((save.mock.calls[0][0] as Movie).progress).toBe(10);
  });

  it('parses comma-separated tags with trimming and deduplication', async () => {
    const initial = makeMovie({ tags: ['old'] });
    const { library, save } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    const tagsInput = screen.getByLabelText('Tags') as HTMLInputElement;
    await fireEvent.input(tagsInput, {
      target: { value: '  sci-fi , noir, sci-fi , , classic  ' }
    });
    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0][0] as Movie).tags).toEqual(['sci-fi', 'noir', 'classic']);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('shows validation errors for progress exceeding runtime and inverted history dates', async () => {
    const initial = makeMovie({
      status: 'watching',
      runtime: 90,
      progress: 30,
      history: [{ started: '2026-04-01', finished: null }]
    });
    const { library, save } = makeLibrary();
    render(Editor, { library, initial, close: vi.fn() });

    const progressInput = screen.getByLabelText('Progress (min)') as HTMLInputElement;
    await fireEvent.input(progressInput, { target: { value: '95' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Progress exceeds runtime.'
    );
    expect(save).not.toHaveBeenCalled();

    // Fix progress, then set finish date before start date.
    await fireEvent.input(progressInput, { target: { value: '45' } });
    const startedInput = screen.getByLabelText('Started') as HTMLInputElement;
    const finishedInput = screen.getByLabelText('Finished') as HTMLInputElement;
    await fireEvent.change(startedInput, { target: { value: '2026-05-10' } });
    await fireEvent.change(finishedInput, { target: { value: '2026-05-01' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Finish date must not precede start date.'
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('shows Rewatch button only when movie.status and originalStatus are both completed', async () => {
    // 1. Opened as backlog -> switched to completed -> Rewatch must NOT appear.
    const backlogMovie = makeMovie({ status: 'backlog', runtime: 100 });
    const { library: lib1 } = makeLibrary();
    render(Editor, { library: lib1, initial: backlogMovie, close: vi.fn() });

    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    cleanup();

    // 2. Opened as completed -> Rewatch IS shown; clicking it starts a rewatch and hides Rewatch.
    const completedMovie = makeMovie({
      status: 'completed',
      runtime: 100,
      progress: 100,
      history: [{ started: '2026-01-01', finished: '2026-01-02' }]
    });
    const { library: lib2, save } = makeLibrary();
    render(Editor, { library: lib2, initial: completedMovie, close: vi.fn() });

    const rewatchBtn = screen.getByRole('button', { name: /Rewatch/i });
    expect(rewatchBtn).toBeTruthy();

    await fireEvent.click(rewatchBtn);
    expect(screen.queryByRole('button', { name: /Rewatch/i })).toBeNull();
    expect((screen.getByLabelText('Status') as HTMLSelectElement).value).toBe('watching');
    expect((screen.getByLabelText('Progress (min)') as HTMLInputElement).value).toBe('0');

    // Switching back to completed reverses the rewatch cleanly.
    await fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'completed' } });
    expect(screen.getByRole('button', { name: /Rewatch/i })).toBeTruthy();
    expect((screen.getByLabelText('Progress (min)') as HTMLInputElement).value).toBe('100');

    // Rewatch again and save.
    await fireEvent.click(screen.getByRole('button', { name: /Rewatch/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0][0] as Movie).history).toEqual([
      { started: '2026-01-01', finished: '2026-01-02' },
      { started: today(), finished: null }
    ]);
  });

  it('disables TMDB search offline and shows connection message', () => {
    const { library } = makeLibrary({ offline: true });
    render(Editor, { library, initial: null, close: vi.fn() });

    const searchBtn = screen.getByRole('button', { name: /Search/i }) as HTMLButtonElement;
    expect(searchBtn.disabled).toBe(true);
    expect(screen.getByText('TMDB search requires a connection.')).toBeTruthy();
  });

  it('marks duplicates as "In library" and loads editor form when selecting a new TMDB result', async () => {
    const existingMovie = makeMovie({ title: 'Alien', tmdbId: 348 });
    const searchResults: Candidate[] = [
      {
        title: 'Alien',
        year: 1979,
        tmdbId: 348,
        poster: null,
        overview: 'Classic.',
        runtime: null
      },
      {
        title: 'Aliens',
        year: 1986,
        tmdbId: 679,
        poster: null,
        overview: 'This time it is war.',
        runtime: null
      }
    ];
    const detailCandidate: Candidate = {
      title: 'Aliens',
      year: 1986,
      tmdbId: 679,
      poster: 'https://image.tmdb.org/t/p/w500/aliens.jpg',
      overview: 'This time it is war.',
      runtime: 137
    };

    const { library, request, save } = makeLibrary({ movies: [existingMovie] });
    request
      .mockResolvedValueOnce(Response.json(searchResults))
      .mockResolvedValueOnce(Response.json(detailCandidate));

    const close = vi.fn();
    render(Editor, { library, initial: null, close });

    await fireEvent.input(screen.getByLabelText('Movie title'), { target: { value: 'Alien' } });
    await fireEvent.click(screen.getByRole('button', { name: /Search/i }));

    const dupBtn = (await screen.findByRole('button', {
      name: /Alien 1979 In library/i
    })) as HTMLButtonElement;
    const newBtn = screen.getByRole('button', { name: /Aliens 1986/i }) as HTMLButtonElement;
    expect(dupBtn.disabled).toBe(true);
    expect(newBtn.disabled).toBe(false);

    // Select the non-duplicate result -> fetches details and opens editor form.
    await fireEvent.click(newBtn);
    await vi.waitFor(() => expect(screen.getByText('Aliens 1986')).toBeTruthy());

    expect(request).toHaveBeenNthCalledWith(1, 'search?q=Alien');
    expect(request).toHaveBeenNthCalledWith(2, 'search/679');
    expect((screen.getByLabelText('Runtime (min)') as HTMLInputElement).value).toBe('137');

    await fireEvent.click(screen.getByRole('button', { name: 'Add to library' }));
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect((save.mock.calls[0][0] as Movie).tmdbId).toBe(679);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('soft-deletes movie through the delete confirmation flow', async () => {
    const initial = makeMovie({ title: 'Solaris', version: 3 });
    const { library, save } = makeLibrary();
    const close = vi.fn();

    render(Editor, { library, initial, close });

    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));
    expect(
      screen.getByText('Remove Solaris and its viewing history from your library?')
    ).toBeTruthy();

    // Cancel returns to the edit form without saving.
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Remove Solaris and its viewing history/)).toBeNull();
    expect(save).not.toHaveBeenCalled();

    // Confirm delete soft-deletes initial movie and closes dialog.
    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove movie' }));

    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenCalledWith({ ...initial, deleted: true });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
