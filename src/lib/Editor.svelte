<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Heart, Search, X, Plus, Trash2, RotateCcw, Film, LoaderCircle } from '@lucide/svelte';
  import type { Library } from './library.svelte';
  import {
    catalogEntrySchema,
    movieSchema,
    type Candidate,
    type CatalogEntry,
    type Movie,
    type Status
  } from './movie';
  import { changeStatus, priorities, statuses, today } from './tracking';

  let { library, initial, close }: { library: Library; initial: Movie | null; close: () => void } =
    $props();
  let dialog: HTMLDialogElement;
  let movie = $state<Movie>();
  let entry = $state<CatalogEntry>();
  let query = $state('');
  let tags = $state('');
  let results = $state.raw<Candidate[]>([]);
  let searchedQuery = $state('');
  let pending = $state<string | number>();
  let busy = $derived(pending !== undefined);
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<Status>();
  let history = $state<Movie['history']>([]);
  let originalProgress = $state(0);
  let autoProgress = $state(false);
  let collected = $derived.by(() => {
    const ids = new Set<string | number>();
    for (const movie of library.movies) {
      ids.add(movie.id);
      if (movie.tmdbId !== null) ids.add(movie.tmdbId);
    }
    return ids;
  });
  let matches = $derived.by(() => {
    const term = normalize(query);
    if (!term) return { local: [], remote: [] };
    const remote = new Map<number, Candidate>();
    if (query.trim() === searchedQuery) {
      for (const result of results) {
        if (result.tmdbId !== null && !remote.has(result.tmdbId)) remote.set(result.tmdbId, result);
      }
    }
    const local = library.catalog.filter((item) => {
      const providerMatch = item.tmdbId !== null && remote.delete(item.tmdbId);
      return providerMatch || normalize(`${item.title} ${item.year ?? ''}`).includes(term);
    });
    return { local, remote: [...remote.values()] };
  });
  let manualMatch = $derived.by(() => {
    if (!entry || entry.tmdbId !== null) return;
    const title = normalize(entry.title);
    const year = entry.year ?? null;
    if (!title) return;
    return library.catalog.find((item) => item.year === year && normalize(item.title) === title);
  });

  onMount(() => {
    if (initial) {
      movie = structuredClone(initial);
      tags = initial.tags.join(', ');
      originalStatus = initial.status;
      originalProgress = initial.progress;
      history = structuredClone(initial.history);
    }
    dialog.showModal();
  });

  function normalize(text: string) {
    return text.trim().toLowerCase();
  }

  function startEntry(data: Candidate) {
    entry = { ...data, id: crypto.randomUUID() };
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

  function setStatus(status: Status) {
    if (!movie || !originalStatus) return;
    // Undo only automatic changes from a previous selection in this dialog.
    if (autoProgress) movie.progress = originalProgress;
    else originalProgress = movie.progress;
    if (movie.status === originalStatus) history = $state.snapshot(movie.history);
    movie.history = $state.snapshot(history);
    movie.status = originalStatus;
    const before = movie.progress;
    changeStatus(movie, status, today());
    autoProgress = movie.progress !== before;
  }

  async function search(id?: number) {
    if (busy || library.offline) return;
    const title = query.trim();
    if (id === undefined && !title) return;
    message = '';
    pending = id ?? 'search';
    try {
      const res = await library.request(
        id === undefined ? 'search?q=' + encodeURIComponent(title) : 'search/' + id
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Search failed.');
      if (id !== undefined) startEntry(data);
      else {
        results = data;
        searchedQuery = title;
      }
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function add(data: CatalogEntry, collect: boolean, action: string) {
    if (busy) return;
    message = '';
    try {
      const parsed = catalogEntrySchema.safeParse({
        ...data,
        year: data.year ?? null,
        runtime: data.runtime ?? null
      });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      pending = action;
      await library.add(parsed.data, collect);
      close();
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function save(deleted = false) {
    if (!movie || !initial || busy) return;
    message = '';
    try {
      const draft = deleted ? { ...initial, deleted: true } : $state.snapshot(movie);
      if (!deleted) {
        draft.tags = [
          ...new Set(
            tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          )
        ];
        if (draft.runtime && draft.status === 'completed') draft.progress = draft.runtime;
        if (draft.runtime && draft.progress > draft.runtime)
          throw new Error('Progress exceeds runtime.');
        if (draft.status === 'queued' && originalStatus !== 'queued') draft.queueOrder = Date.now();
      }
      const parsed = movieSchema.safeParse(draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      pending = deleted ? 'remove' : 'save';
      await library.save(parsed.data);
      close();
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }
</script>

{#snippet preview(data: Candidate, focusHeading = false)}
  <div class="line">
    {#if data.poster}<img src={data.poster} alt="" width="92" />{/if}
    <div>
      <h3 tabindex="-1" {@attach focusHeading && focus}>
        {data.title}
        {data.year ?? ''}
      </h3>
      {#if data.runtime !== null}<p class="text-sm">{data.runtime} min</p>{/if}
      {#if data.overview}<p class="mt-2 text-sm line-clamp-4">{data.overview}</p>{/if}
    </div>
  </div>
{/snippet}

{#snippet resultLabel(data: Candidate)}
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
          title: query.trim(),
          year: null,
          runtime: null,
          tmdbId: null,
          poster: null,
          overview: ''
        })}
    >
      <Plus size={17} />Add manually
    </button>
    {#if library.offline}<p>TMDB search requires a connection.</p>{/if}
    {#if matches.local.length}
      <h3 class="my-2">Catalog</h3>
      {#each matches.local as item (item.id)}
        {@const inLibrary =
          collected.has(item.id) || (item.tmdbId !== null && collected.has(item.tmdbId))}
        <button
          type="button"
          class="result"
          disabled={inLibrary || busy}
          aria-busy={pending === item.id}
          onclick={() => add(item, true, item.id)}
        >
          {@render resultLabel(item)}
          {#if pending === item.id}<LoaderCircle size={16} class="motion-safe:animate-spin" />{/if}
          <small>{inLibrary ? 'Collected' : 'Collect'}</small>
        </button>
      {/each}
    {/if}
    {#if matches.remote.length}
      <h3 class="my-2">TMDB</h3>
      {#each matches.remote as result (result.tmdbId)}
        <button
          type="button"
          class="result"
          disabled={busy || library.offline}
          aria-busy={pending === result.tmdbId}
          onclick={() => search(result.tmdbId!)}
        >
          {@render resultLabel(result)}
          {#if pending === result.tmdbId}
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
        const collect = event.submitter?.getAttribute('value') === 'collect';
        if (entry) void add(entry, collect, collect ? 'collect' : 'catalog');
      }}
    >
      {#if entry.tmdbId === null}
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
            Runtime (min)<input type="number" min="1" bind:value={entry.runtime} readonly={busy} />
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
            value="collect"
            class="primary"
            disabled={busy}
            aria-busy={pending === 'collect'}
          >
            {#if pending === 'collect'}<LoaderCircle
                size={18}
                class="motion-safe:animate-spin"
              />{/if}
            Add &amp; collect
          </button>
        </div>
      </div>
    </form>
  {:else if movie && confirmDelete}
    <p>Remove {movie.title} and its viewing history from your library?</p>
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
  {:else if movie}
    <form
      class="grid gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {@render preview(movie)}
      <div class="grid grid-cols-2 gap-4">
        <label>
          Status<select
            {@attach focus}
            disabled={busy}
            value={movie.status}
            onchange={(e) => setStatus(e.currentTarget.value as Status)}
          >
            {#each Object.entries(statuses) as [key, label] (key)}<option value={key}>
                {label}
              </option>{/each}
          </select>
        </label>
        <label>
          Priority<select bind:value={movie.priority} disabled={busy}>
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
            disabled={busy || (movie.status === 'completed' && !!movie.runtime)}
            bind:value={movie.progress}
            oninput={() => (autoProgress = false)}
          />
        </label>
        <label>
          Rating<select bind:value={movie.rating} disabled={busy}>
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
          class:loved={movie.favourite}
          disabled={busy}
          aria-pressed={movie.favourite}
          onclick={() => {
            if (movie) movie.favourite = !movie.favourite;
          }}
        >
          <Heart size={16} fill={movie.favourite ? 'currentColor' : 'none'} />Favourite
        </button>
        {#if movie.status === 'completed' && originalStatus === 'completed'}<button
            type="button"
            class="link"
            disabled={busy}
            onclick={() => setStatus('watching')}
          >
            <RotateCcw size={15} />Rewatch
          </button>{/if}
      </div>
      {#if movie.history.length}
        <details open={movie.history.length === 1}>
          <summary>Viewing history ({movie.history.length})</summary>
          {#each movie.history as entry, i (i)}
            <div class="grid grid-cols-2 gap-3 mt-3">
              <label>
                Started<input
                  type="date"
                  value={entry.started ?? ''}
                  readonly={busy}
                  onchange={(e) => (entry.started = e.currentTarget.value || null)}
                />
              </label>
              <label>
                Finished<input
                  type="date"
                  value={entry.finished ?? ''}
                  readonly={busy}
                  onchange={(e) => (entry.finished = e.currentTarget.value || null)}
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
        Private notes<textarea bind:value={movie.notes} maxlength="20000" rows="2" readonly={busy}
        ></textarea>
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
