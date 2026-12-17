<script lang="ts">
  import { onMount } from 'svelte';
  import { Heart, Search, X, Plus, Trash2, RotateCcw, Film } from '@lucide/svelte';
  import type { Library } from './library.svelte';
  import { movieSchema, type Movie, type Candidate, type Status } from './movie';
  import { changeStatus, newMovie, priorities, statuses, today } from './tracking';

  let { library, initial, close }: { library: Library; initial: Movie | null; close: () => void } =
    $props();
  let dialog: HTMLDialogElement;
  let movie = $state<Movie>();
  let query = $state('');
  let tags = $state('');
  let results = $state<Candidate[]>([]);
  let busy = $state(false);
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<Status>();
  let history = $state<Movie['history']>([]);
  let originalProgress = $state(0);
  let autoProgress = $state(false);

  onMount(() => {
    if (initial) edit(initial);
    dialog.showModal();
  });

  function edit(data: Movie) {
    movie = structuredClone(data);
    tags = movie.tags.join(', ');
    message = '';
    originalStatus = movie.status;
    originalProgress = movie.progress;
    autoProgress = false;
    history = structuredClone(data.history);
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
    message = '';
    busy = true;
    try {
      const res = await library.request(
        id ? 'search/' + id : 'search?q=' + encodeURIComponent(query.trim())
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Search failed.');
      if (id) edit(newMovie(data, Date.now()));
      else {
        results = data;
        if (!results.length) message = 'No movies found. Try a different title.';
      }
    } catch (e) {
      message = (e as Error).message;
    } finally {
      busy = false;
    }
  }

  async function save(deleted = false) {
    if (!movie) return;
    busy = true;
    try {
      const draft = deleted && initial ? { ...initial, deleted: true } : $state.snapshot(movie);
      if (!deleted) {
        draft.tags = [
          ...new Set(
            tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
          )
        ];
        draft.year ||= null;
        draft.runtime ||= null;
        if (draft.runtime && draft.status === 'completed') draft.progress = draft.runtime;
        if (draft.runtime && draft.progress > draft.runtime)
          throw new Error('Progress exceeds runtime.');
        if (draft.status === 'queued' && originalStatus !== 'queued') draft.queueOrder = Date.now();
      }
      const parsed = movieSchema.safeParse(draft);
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      await library.save(parsed.data);
      close();
    } catch (e) {
      message = (e as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<dialog bind:this={dialog} onclose={close} aria-labelledby="editor-title">
  <div class="between mb-6">
    <h2 id="editor-title">{initial ? 'Edit movie' : 'Add movie'}</h2>
    <button class="icon" aria-label="Close" onclick={close}><X size={20} /></button>
  </div>
  {#if !movie}
    <form
      class="line"
      onsubmit={(e) => {
        e.preventDefault();
        void search();
      }}
    >
      <input
        type="search"
        aria-label="Movie title"
        placeholder="Search TMDB by title"
        bind:value={query}
        maxlength="200"
        required
      />
      <button class="primary" disabled={busy || library.offline}><Search size={18} />Search</button>
    </form>
    <button
      class="link my-4"
      disabled={busy}
      onclick={() =>
        edit(
          newMovie(
            {
              title: query.trim(),
              year: null,
              runtime: null,
              tmdbId: null,
              poster: null,
              overview: ''
            },
            Date.now()
          )
        )}
    >
      <Plus size={17} />Add manually
    </button>
    {#if library.offline}<p>TMDB search requires a connection.</p>{/if}
    {#each results as result (result.tmdbId)}
      {@const existing = library.movies.some((m) => m.tmdbId === result.tmdbId)}
      <button class="result" disabled={existing || busy} onclick={() => search(result.tmdbId!)}>
        {#if result.poster}<img width="44" src={result.poster} alt="" />{:else}<Film
            size={22}
          />{/if}
        <span class="grow">{result.title} <small>{result.year ?? ''}</small></span>
        {#if existing}<small>In library</small>{:else}<Plus size={16} />{/if}
      </button>
    {/each}
  {:else if confirmDelete}
    <p>Remove {movie.title} and its viewing history from your library?</p>
    <div class="line mt-5">
      <button class="secondary" onclick={() => (confirmDelete = false)}>Cancel</button><button
        class="danger"
        disabled={busy}
        onclick={() => save(true)}
      >
        Remove movie
      </button>
    </div>
  {:else}
    <form
      class="grid gap-5"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {#if movie.tmdbId}
        <div class="line">
          {#if movie.poster}<img src={movie.poster} alt="" width="92" />{/if}
          <div>
            <h3>{movie.title} {movie.year ?? ''}</h3>
            <p class="mt-2 text-sm line-clamp-4">{movie.overview}</p>
          </div>
        </div>
      {:else}
        <label>Title<input bind:value={movie.title} maxlength="500" required /></label>
      {/if}
      <div class="grid grid-cols-2 gap-4">
        <label>Year<input type="number" bind:value={movie.year} min="1800" max="9999" /></label>
        <label>Runtime (min)<input type="number" min="1" bind:value={movie.runtime} /></label>
        <label>
          Status<select
            value={movie.status}
            onchange={(e) => setStatus(e.currentTarget.value as Status)}
          >
            {#each Object.entries(statuses) as [key, label] (key)}<option value={key}>
                {label}
              </option>{/each}
          </select>
        </label>
        <label>
          Priority<select bind:value={movie.priority}>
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
            disabled={movie.status === 'completed' && !!movie.runtime}
            bind:value={movie.progress}
            oninput={() => (autoProgress = false)}
          />
        </label>
        <label>
          Rating<select bind:value={movie.rating}>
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
                  onchange={(e) => (entry.started = e.currentTarget.value || null)}
                />
              </label>
              <label>
                Finished<input
                  type="date"
                  value={entry.finished ?? ''}
                  onchange={(e) => (entry.finished = e.currentTarget.value || null)}
                />
              </label>
            </div>
          {/each}
        </details>
      {/if}
      <label>Tags<input bind:value={tags} placeholder="Separate tags with commas" /></label>
      <label>
        Private notes<textarea bind:value={movie.notes} maxlength="20000" rows="2"></textarea>
      </label>
      <div class="between actions">
        {#if initial}<button
            type="button"
            class="icon danger"
            aria-label="Remove movie"
            onclick={() => (confirmDelete = true)}
          >
            <Trash2 size={18} />
          </button>
        {:else}<button
            class="link"
            type="button"
            onclick={() => {
              movie = undefined;
              message = '';
            }}
          >
            Back
          </button>{/if}
        <button disabled={busy} class="primary">
          {initial ? 'Save changes' : 'Add to library'}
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
