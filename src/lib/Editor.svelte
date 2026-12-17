<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Heart, Search, X, Plus, Trash2, RotateCcw, Film, LoaderCircle } from '@lucide/svelte';
  import {
    catalogCandidateSchema,
    catalogEntrySchema,
    combineCatalogResults,
    providerReferenceKey,
    type CatalogCandidate,
    type CatalogEntry
  } from './catalog';
  import type { Library } from './library.svelte';
  import {
    changeStatus,
    libraryEntrySchema,
    movieStatusLabels,
    priorities,
    today,
    trackingStatusSchema,
    type LibraryEntry,
    type HistoryEntry,
    type MovieProgress,
    type Tracking,
    type TrackingStatus
  } from './tracking';

  type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
  type MovieCandidate = Extract<CatalogCandidate, { format: 'movie' }>;
  type MovieItem = {
    entry: MovieEntry;
    tracking: Tracking & { progress: MovieProgress };
  };

  const searchResultsSchema = catalogCandidateSchema.array();

  function isMovieItem(data: LibraryEntry): data is MovieItem {
    return data.entry.format === 'movie' && data.tracking.progress.format === 'movie';
  }

  let {
    library,
    initial,
    close
  }: {
    library: Pick<Library, 'catalog' | 'offline' | 'request' | 'isInLibrary' | 'add' | 'save'>;
    initial: LibraryEntry | null;
    close: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let item = $state<MovieItem>();
  let entry = $state<MovieEntry>();
  let query = $state('');
  let tags = $state('');
  let results = $state.raw<MovieCandidate[]>([]);
  let searchedQuery = $state('');
  let pending = $state<string>();
  let busy = $derived(pending !== undefined);
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<TrackingStatus>();
  let history = $state<HistoryEntry[]>([]);
  let originalProgress = $state(0);
  let autoProgress = $state(false);
  let movies = $derived(library.catalog.filter((entry) => entry.format === 'movie'));
  let matches = $derived.by(() => {
    const term = normalize(query);
    if (!term) return { local: [], remote: [] };
    return combineCatalogResults(
      movies,
      query.trim() === searchedQuery ? results : [],
      (catalogEntry) => catalogEntry.references,
      (candidate) => candidate.references[0] ?? null,
      (catalogEntry) => normalize(`${catalogEntry.title} ${catalogEntry.year ?? ''}`).includes(term)
    );
  });
  let manualMatch = $derived.by(() => {
    if (!entry || entry.references.length > 0) return;
    const title = normalize(entry.title);
    const year = entry.year ?? null;
    if (!title) return;
    return movies.find(
      (candidate) => candidate.year === year && normalize(candidate.title) === title
    );
  });

  onMount(() => {
    if (initial) {
      if (!isMovieItem(initial)) {
        close();
        return;
      }
      item = structuredClone(initial);
      tags = initial.tracking.tags.join(', ');
      originalStatus = initial.tracking.status;
      originalProgress = initial.tracking.progress.minutes;
      history = structuredClone(initial.tracking.history);
    }
    dialog.showModal();
  });

  function normalize(text: string) {
    return text.trim().toLowerCase();
  }

  function startEntry(data: MovieCandidate) {
    entry = { ...structuredClone(data), id: crypto.randomUUID() };
    message = '';
  }

  function backToSearch() {
    entry = undefined;
    message = '';
  }

  function focus(element: HTMLElement) {
    element.focus();
  }

  function focusSearch(input: HTMLInputElement) {
    // The search field can mount before the dialog opens.
    void tick().then(() => input.focus());
  }

  function focusTitle(input: HTMLInputElement) {
    input.focus();
    input.select();
  }

  function setStatus(status: TrackingStatus) {
    if (!item || !originalStatus) return;
    // Undo only automatic changes from a previous selection in this dialog.
    if (autoProgress) item.tracking.progress.minutes = originalProgress;
    else originalProgress = item.tracking.progress.minutes;
    if (item.tracking.status === originalStatus) history = $state.snapshot(item.tracking.history);
    item.tracking.history = $state.snapshot(history);
    item.tracking.status = originalStatus;
    const before = item.tracking.progress.minutes;
    changeStatus(item, status, today());
    autoProgress = item.tracking.progress.minutes !== before;
  }

  async function search(externalId?: string) {
    if (busy || library.offline) return;
    const title = query.trim();
    if (externalId === undefined && !title) return;
    message = '';
    pending = externalId ?? 'search';
    try {
      const res = await library.request(
        externalId === undefined
          ? 'search?q=' + encodeURIComponent(title)
          : 'search/' + encodeURIComponent(externalId)
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Search failed.');
      if (externalId !== undefined) {
        const candidate = catalogCandidateSchema.safeParse(data);
        if (!candidate.success || candidate.data.format !== 'movie')
          throw new Error('Search failed.');
        startEntry(candidate.data);
      } else {
        const candidates = searchResultsSchema.safeParse(data);
        if (!candidates.success) throw new Error('Search failed.');
        results = candidates.data.filter((candidate) => candidate.format === 'movie');
        searchedQuery = title;
      }
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function add(data: MovieEntry, track: boolean, action: string) {
    if (busy) return;
    message = '';
    try {
      const parsed = catalogEntrySchema.safeParse({
        ...data,
        year: data.year ?? null,
        metadata: {
          ...data.metadata,
          runtime: data.metadata.runtime ?? null
        }
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      pending = action;
      await library.add(parsed.data, track);
      close();
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function save(deleted = false) {
    if (!item || !initial || !isMovieItem(initial) || busy) return;
    message = '';
    try {
      const draft = deleted
        ? { entry: initial.entry, tracking: { ...initial.tracking, deleted: true } }
        : $state.snapshot(item);
      if (!deleted) {
        draft.tracking.tags = [
          ...new Set(
            tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          )
        ];
        const runtime = draft.entry.metadata.runtime;
        if (runtime && draft.tracking.status === 'completed')
          draft.tracking.progress.minutes = runtime;
        if (runtime && draft.tracking.progress.minutes > runtime)
          throw new Error('Progress exceeds runtime.');
        if (draft.tracking.status === 'queued' && originalStatus !== 'queued')
          draft.tracking.queueOrder = Date.now();
      }
      const parsed = libraryEntrySchema.safeParse(draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      pending = deleted ? 'remove' : 'save';
      await library.save(parsed.data.tracking);
      close();
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }
</script>

{#snippet preview(data: MovieCandidate, focusHeading = false)}
  <div class="line">
    {#if data.poster}<img src={data.poster} alt="" width="92" />{/if}
    <div>
      <h3 tabindex="-1" {@attach focusHeading && focus}>
        {data.title}
        {data.year ?? ''}
      </h3>
      {#if data.metadata.runtime !== null}<p class="text-sm">{data.metadata.runtime} min</p>{/if}
      {#if data.overview}<p class="mt-2 text-sm line-clamp-4">{data.overview}</p>{/if}
    </div>
  </div>
{/snippet}

{#snippet resultLabel(data: MovieCandidate)}
  {#if data.poster}<img width="44" src={data.poster} alt="" />{:else}<Film size={22} />{/if}
  <span class="grow">{data.title} <small>{data.year ?? ''}</small></span>
{/snippet}

<dialog
  bind:this={dialog}
  onclose={close}
  oncancel={(event) => {
    if (busy) event.preventDefault();
  }}
  aria-labelledby="editor-title"
>
  <div class="between mb-6">
    <h2 id="editor-title">{initial ? 'Edit movie' : 'Add movie'}</h2>
    <button class="icon" aria-label="Close" disabled={busy} onclick={close}><X size={20} /></button>
  </div>
  {#if !initial && !entry}
    <form
      class="line"
      onsubmit={(e) => {
        e.preventDefault();
        void search();
      }}
    >
      <input
        type="search"
        aria-label="Search movies"
        placeholder="Search catalog and TMDB"
        {@attach focusSearch}
        bind:value={query}
        maxlength="200"
        readonly={busy}
        oninput={() => (message = '')}
        required
      />
      <button class="primary" disabled={busy || library.offline} aria-busy={pending === 'search'}>
        {#if pending === 'search'}
          <LoaderCircle size={18} class="motion-safe:animate-spin" />Searching…
        {:else}
          <Search size={18} />Search
        {/if}
      </button>
    </form>
    <button
      class="link my-4"
      disabled={busy}
      onclick={() =>
        startEntry({
          format: 'movie',
          title: query.trim(),
          year: null,
          poster: null,
          overview: '',
          metadata: { runtime: null },
          classifications: [],
          references: []
        })}
    >
      <Plus size={17} />Add manually
    </button>
    {#if library.offline}<p>TMDB search requires a connection.</p>{/if}
    {#if matches.local.length}
      <h3 class="my-2">Catalog</h3>
      {#each matches.local as candidate (candidate.id)}
        {@const inLibrary = library.isInLibrary(candidate)}
        <button
          type="button"
          class="result"
          disabled={inLibrary || busy}
          aria-busy={pending === candidate.id}
          onclick={() => add(candidate, true, candidate.id)}
        >
          {@render resultLabel(candidate)}
          {#if pending === candidate.id}<LoaderCircle
              size={16}
              class="motion-safe:animate-spin"
            />{/if}
          <small>{inLibrary ? 'In library' : 'Add to library'}</small>
        </button>
      {/each}
    {/if}
    {#if matches.remote.length}
      <h3 class="my-2">TMDB</h3>
      {#each matches.remote as result (providerReferenceKey(result.references[0]))}
        {@const externalId = result.references[0].externalId}
        <button
          type="button"
          class="result"
          disabled={busy || library.offline}
          aria-busy={pending === externalId}
          onclick={() => search(externalId)}
        >
          {@render resultLabel(result)}
          {#if pending === externalId}
            <LoaderCircle size={16} class="motion-safe:animate-spin" />
            <small>Loading…</small>
          {:else}
            <Plus size={16} />
          {/if}
        </button>
      {/each}
    {:else if !busy && !matches.local.length && query.trim() && query.trim() === searchedQuery}
      <p role="status">No movies found. Try a different title.</p>
    {/if}
  {:else if entry}
    <form
      class="grid gap-5"
      onsubmit={(event) => {
        event.preventDefault();
        const track = event.submitter?.getAttribute('value') === 'library';
        if (entry) void add(entry, track, track ? 'library' : 'catalog');
      }}
    >
      {#if entry.references.length === 0}
        <label>
          Title<input
            bind:value={entry.title}
            {@attach focusTitle}
            maxlength="500"
            required
            readonly={busy}
          />
        </label>
        <div class="grid grid-cols-2 gap-4">
          <label>
            Year<input
              type="number"
              bind:value={entry.year}
              min="1800"
              max="9999"
              readonly={busy}
            />
          </label>
          <label>
            Runtime (min)<input
              type="number"
              min="1"
              bind:value={entry.metadata.runtime}
              readonly={busy}
            />
          </label>
        </div>
        {#if manualMatch}
          <p role="status">
            Matches {manualMatch.title}{manualMatch.year ? ` (${manualMatch.year})` : ''} in the catalog.
            You can still add a separate entry.
          </p>
        {/if}
      {:else}
        {@render preview(entry, true)}
      {/if}
      <div class="between actions">
        <button class="link" type="button" disabled={busy} onclick={backToSearch}>Back</button>
        <div class="add-actions">
          <button type="submit" class="secondary" disabled={busy} aria-busy={pending === 'catalog'}>
            {#if pending === 'catalog'}<LoaderCircle
                size={18}
                class="motion-safe:animate-spin"
              />{/if}
            Add to catalog
          </button>
          <button
            type="submit"
            value="library"
            class="primary"
            disabled={busy}
            aria-busy={pending === 'library'}
          >
            {#if pending === 'library'}<LoaderCircle
                size={18}
                class="motion-safe:animate-spin"
              />{/if}
            Add to library
          </button>
        </div>
      </div>
    </form>
  {:else if item && confirmDelete}
    <p>Remove {item.entry.title} and its viewing history from your library?</p>
    <div class="line mt-5">
      <button
        class="secondary"
        {@attach focus}
        disabled={busy}
        onclick={() => {
          confirmDelete = false;
          message = '';
        }}
      >
        Cancel
      </button>
      <button
        class="danger"
        disabled={busy}
        aria-busy={pending === 'remove'}
        onclick={() => save(true)}
      >
        {#if pending === 'remove'}
          <LoaderCircle size={18} class="motion-safe:animate-spin" />Removing…
        {:else}
          Remove movie
        {/if}
      </button>
    </div>
  {:else if item}
    <form
      class="grid gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {@render preview(item.entry)}
      <div class="grid grid-cols-2 gap-4">
        <label>
          Status<select
            {@attach focus}
            disabled={busy}
            value={item.tracking.status}
            onchange={(e) => setStatus(trackingStatusSchema.parse(e.currentTarget.value))}
          >
            {#each Object.entries(movieStatusLabels) as [key, label] (key)}<option value={key}>
                {label}
              </option>{/each}
          </select>
        </label>
        <label>
          Priority<select bind:value={item.tracking.priority} disabled={busy}>
            {#each Object.entries(priorities) as [key, label] (key)}<option value={key}>
                {label}
              </option>{/each}
          </select>
        </label>
        <label>
          Progress (min)<input
            type="number"
            required
            min="0"
            disabled={busy ||
              (item.tracking.status === 'completed' && !!item.entry.metadata.runtime)}
            bind:value={item.tracking.progress.minutes}
            oninput={() => (autoProgress = false)}
          />
        </label>
        <label>
          Rating<select bind:value={item.tracking.rating} disabled={busy}>
            <option value={null}>Unrated</option>
            {#each Array.from({ length: 19 }, (_, i) => 10 - i / 2) as score (score)}<option
                value={score}
              >
                {score} / 10
              </option>{/each}
          </select>
        </label>
      </div>
      <div class="between">
        <button
          type="button"
          class="secondary"
          class:loved={item.tracking.favourite}
          disabled={busy}
          aria-pressed={item.tracking.favourite}
          onclick={() => {
            if (item) item.tracking.favourite = !item.tracking.favourite;
          }}
        >
          <Heart size={16} fill={item.tracking.favourite ? 'currentColor' : 'none'} />Favourite
        </button>
        {#if item.tracking.status === 'completed' && originalStatus === 'completed'}<button
            type="button"
            class="link"
            disabled={busy}
            onclick={() => setStatus('in-progress')}
          >
            <RotateCcw size={15} />Rewatch
          </button>{/if}
      </div>
      {#if item.tracking.history.length}
        <details open={item.tracking.history.length === 1}>
          <summary>Viewing history ({item.tracking.history.length})</summary>
          {#each item.tracking.history as view, i (i)}
            <div class="grid grid-cols-2 gap-3 mt-3">
              <label>
                Started<input
                  type="date"
                  value={view.started ?? ''}
                  readonly={busy}
                  onchange={(e) => (view.started = e.currentTarget.value || null)}
                />
              </label>
              <label>
                Finished<input
                  type="date"
                  value={view.finished ?? ''}
                  readonly={busy}
                  onchange={(e) => (view.finished = e.currentTarget.value || null)}
                />
              </label>
            </div>
          {/each}
        </details>
      {/if}
      <label>
        Tags<input bind:value={tags} placeholder="Separate tags with commas" readonly={busy} />
      </label>
      <label>
        Private notes<textarea
          bind:value={item.tracking.notes}
          maxlength="20000"
          rows="2"
          readonly={busy}></textarea>
      </label>
      <div class="between actions">
        <button
          type="button"
          class="icon danger"
          aria-label="Remove movie"
          disabled={busy}
          onclick={() => {
            confirmDelete = true;
            message = '';
          }}
        >
          <Trash2 size={18} />
        </button>
        <button disabled={busy} class="primary" aria-busy={pending === 'save'}>
          {#if pending === 'save'}
            <LoaderCircle size={18} class="motion-safe:animate-spin" />Saving…
          {:else}
            Save changes
          {/if}
        </button>
      </div>
    </form>
  {/if}
  {#if message}<p role="alert" class="mt-3">{message}</p>{/if}
</dialog>

<style>
  img {
    border-radius: 6px;
  }
  .actions {
    position: sticky;
    bottom: -24px;
    padding: 12px 0;
    margin-bottom: -12px;
    border-top: 1px solid var(--line);
    background: var(--panel);
  }
  @media (max-width: 600px) {
    .actions {
      bottom: -18px;
    }
  }
  .add-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
  }
  .loved {
    color: var(--red);
  }
  summary {
    cursor: pointer;
    color: var(--muted);
  }
  .result {
    width: 100%;
    text-align: left;
    padding: 9px;
    gap: 14px;
  }
  .result:hover {
    background: var(--surface);
  }
</style>
