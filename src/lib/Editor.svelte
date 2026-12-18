<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Heart, Search, X, Plus, Trash2, RotateCcw, Film, Tv, LoaderCircle } from '@lucide/svelte';
  import { z } from 'zod';
  import {
    catalogCandidateSchema,
    catalogEntrySchema,
    combineCatalogResults,
    partId,
    providerReferenceKey,
    seriesStatusSchema,
    type CatalogCandidate,
    type CatalogEntry,
    type SeriesStatus
  } from './catalog';
  import type { Library } from './library.svelte';
  import {
    changeStatus,
    libraryEntrySchema,
    movieStatusLabels,
    priorities,
    statusLabels,
    today,
    trackingStatusSchema,
    type LibraryEntry,
    type HistoryEntry,
    type MovieProgress,
    type Tracking,
    type TrackingStatus
  } from './tracking';

  type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
  type SeriesEntry = Extract<CatalogEntry, { format: 'series' }>;
  type SeasonEntry = Extract<CatalogEntry, { format: 'season' }>;
  type EpisodeEntry = Extract<CatalogEntry, { format: 'episode' }>;
  type MediaEntry = MovieEntry | SeriesEntry;
  type MediaCandidate = Extract<CatalogCandidate, { format: 'movie' | 'series' }>;
  type SearchFormat = 'all' | 'movie' | 'tv';
  type MovieItem = {
    entry: MovieEntry;
    tracking: Tracking & { progress: MovieProgress };
  };
  type SeriesItem = {
    entry: SeriesEntry;
    tracking: Tracking;
  };
  type EditableItem = MovieItem | SeriesItem;

  const seriesStatusLabels: Record<SeriesStatus, string> = {
    ongoing: 'Ongoing',
    ended: 'Ended',
    canceled: 'Canceled',
    unknown: 'Unknown'
  };

  const searchResultsSchema = catalogCandidateSchema.array();
  const tvDetailSchema = z.object({
    series: catalogCandidateSchema.refine(
      (candidate): candidate is Extract<CatalogCandidate, { format: 'series' }> =>
        candidate.format === 'series'
    ),
    seasons: z.array(
      z.object({
        number: z.int().positive(),
        title: z.string(),
        episodeCount: z.int().nonnegative().optional()
      })
    )
  });

  function isMovieItem(data: LibraryEntry): data is MovieItem {
    return data.entry.format === 'movie' && data.tracking.progress.format === 'movie';
  }

  function isSeriesItem(data: LibraryEntry): data is SeriesItem {
    return data.entry.format === 'series' && data.tracking.progress.format === 'series';
  }

  function isEditableItem(data: LibraryEntry): data is EditableItem {
    return isMovieItem(data) || isSeriesItem(data);
  }

  function isMediaCandidate(candidate: CatalogCandidate): candidate is MediaCandidate {
    return candidate.format === 'movie' || candidate.format === 'series';
  }

  function matchesSearchFormat(format: 'movie' | 'series', filter: SearchFormat) {
    return filter === 'all' || (filter === 'movie' ? format === 'movie' : format === 'series');
  }

  let {
    library,
    initial,
    close
  }: {
    library: Pick<
      Library,
      'catalog' | 'offline' | 'request' | 'isInLibrary' | 'add' | 'save' | 'importTmdbSeries'
    >;
    initial: LibraryEntry | null;
    close: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let item = $state<EditableItem>();
  let entry = $state<MediaEntry>();
  let previewSeasonCount = $state<number | null>(null);
  let query = $state('');
  let searchFormat = $state<SearchFormat>('all');
  let tags = $state('');
  let results = $state.raw<MediaCandidate[]>([]);
  let searchedQuery = $state('');
  let searchedFormat = $state<SearchFormat>('all');
  let pending = $state<string>();
  let busy = $derived(pending !== undefined);
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<TrackingStatus>();
  let history = $state<HistoryEntry[]>([]);
  let originalProgress = $state(0);
  let autoProgress = $state(false);

  // Manual TV season / episode creation state (when editing a series)
  let seasonNumber = $state(1);
  let seasonTitle = $state('');
  let seasonAirDate = $state('');
  let episodeSeasonId = $state('');
  let episodeNumber = $state(1);
  let episodeTitle = $state('');
  let episodeRuntime = $state<number | null>(null);
  let episodeAirDate = $state('');

  let searchableCatalog = $derived(
    library.catalog.filter(
      (candidate): candidate is MediaEntry =>
        (candidate.format === 'movie' || candidate.format === 'series') &&
        matchesSearchFormat(candidate.format, searchFormat)
    )
  );
  let matches = $derived.by(() => {
    const term = normalize(query);
    if (!term) return { local: [], remote: [] };
    const remote =
      query.trim() === searchedQuery &&
      (searchedFormat === 'all' || searchedFormat === searchFormat)
        ? results.filter((candidate) => matchesSearchFormat(candidate.format, searchFormat))
        : [];
    return combineCatalogResults(
      searchableCatalog,
      remote,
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
    return library.catalog.find(
      (candidate) =>
        candidate.format === entry!.format &&
        candidate.year === year &&
        normalize(candidate.title) === title
    );
  });
  let seriesSeasons = $derived.by((): SeasonEntry[] => {
    if (!item || item.entry.format !== 'series') return [];
    const seriesId = item.entry.id;
    return library.catalog
      .filter(
        (candidate): candidate is SeasonEntry =>
          candidate.format === 'season' && candidate.metadata.parentId === seriesId
      )
      .sort((a, b) => a.metadata.number - b.metadata.number);
  });
  let episodesBySeason = $derived.by(() => {
    const map = new Map<string, EpisodeEntry[]>();
    if (!seriesSeasons.length) return map;
    const seasonIds = new Set(seriesSeasons.map((season) => season.id));
    for (const candidate of library.catalog) {
      if (candidate.format !== 'episode' || !seasonIds.has(candidate.metadata.parentId)) continue;
      const list = map.get(candidate.metadata.parentId) ?? [];
      list.push(candidate);
      map.set(candidate.metadata.parentId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.metadata.number - b.metadata.number);
    }
    return map;
  });

  onMount(() => {
    if (initial) {
      if (!isEditableItem(initial)) {
        close();
        return;
      }
      item = structuredClone(initial);
      tags = initial.tracking.tags.join(', ');
      originalStatus = initial.tracking.status;
      if (isMovieItem(initial)) {
        originalProgress = initial.tracking.progress.minutes;
      }
      history = structuredClone(initial.tracking.history);
      if (initial.entry.format === 'series') {
        syncNextPartDefaults();
      }
    }
    dialog.showModal();
  });

  function syncNextPartDefaults() {
    const nextSeason = seriesSeasons.reduce((max, s) => Math.max(max, s.metadata.number), 0) + 1;
    seasonNumber = nextSeason;
    if (!episodeSeasonId || !seriesSeasons.some((s) => s.id === episodeSeasonId)) {
      episodeSeasonId = seriesSeasons[0]?.id ?? '';
    }
    if (episodeSeasonId) {
      const eps = episodesBySeason.get(episodeSeasonId) ?? [];
      episodeNumber = eps.reduce((max, e) => Math.max(max, e.metadata.number), 0) + 1;
    } else {
      episodeNumber = 1;
    }
  }

  function normalize(text: string) {
    return text.trim().toLowerCase();
  }

  function startEntry(data: MediaCandidate, seasonCount: number | null = null) {
    entry = { ...structuredClone(data), id: crypto.randomUUID() };
    previewSeasonCount = seasonCount;
    message = '';
  }

  function startManual(format: 'movie' | 'series' = searchFormat === 'tv' ? 'series' : 'movie') {
    const title = entry ? entry.title : query.trim();
    const year = entry ? entry.year : null;
    if (format === 'series') {
      startEntry({
        format: 'series',
        title,
        year,
        poster: null,
        overview: '',
        metadata: { seriesStatus: 'ongoing' },
        classifications: [],
        references: []
      });
    } else {
      startEntry({
        format: 'movie',
        title,
        year,
        poster: null,
        overview: '',
        metadata: { runtime: null },
        classifications: [],
        references: []
      });
    }
  }

  function backToSearch() {
    entry = undefined;
    previewSeasonCount = null;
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
    if (item.entry.format === 'movie' && item.tracking.progress.format === 'movie') {
      // Undo only automatic changes from a previous selection in this dialog.
      if (autoProgress) item.tracking.progress.minutes = originalProgress;
      else originalProgress = item.tracking.progress.minutes;
    }
    if (item.tracking.status === originalStatus) history = $state.snapshot(item.tracking.history);
    item.tracking.history = $state.snapshot(history);
    item.tracking.status = originalStatus;
    const before =
      item.tracking.progress.format === 'movie' ? item.tracking.progress.minutes : 0;
    changeStatus(item, status, today());
    autoProgress =
      item.tracking.progress.format === 'movie' && item.tracking.progress.minutes !== before;
  }

  async function search(target?: { externalId: string; format: 'movie' | 'series' }) {
    if (busy || library.offline) return;
    const title = query.trim();
    if (target === undefined && !title) return;
    message = '';
    const requestKey = target ? `${target.format}:${target.externalId}` : 'search';
    pending = requestKey;
    try {
      const path =
        target === undefined
          ? 'search?q=' +
            encodeURIComponent(title) +
            (searchFormat === 'all' ? '' : '&format=' + searchFormat)
          : 'search/' +
            encodeURIComponent(target.externalId) +
            (target.format === 'series' ? '?format=tv' : '');
      const res = await library.request(path);
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.message || 'Search failed.');
      if (target !== undefined) {
        if (target.format === 'series') {
          const detail = tvDetailSchema.safeParse(data);
          if (!detail.success) throw new Error('Search failed.');
          startEntry(detail.data.series, detail.data.seasons.length);
        } else {
          const candidate = catalogCandidateSchema.safeParse(data);
          if (!candidate.success || candidate.data.format !== 'movie')
            throw new Error('Search failed.');
          startEntry(candidate.data);
        }
      } else {
        const candidates = searchResultsSchema.safeParse(data);
        if (!candidates.success) throw new Error('Search failed.');
        results = candidates.data.filter(isMediaCandidate);
        searchedQuery = title;
        searchedFormat = searchFormat;
      }
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function add(data: MediaEntry, track: boolean, action: string, fromCatalog = false) {
    if (busy) return;
    message = '';
    try {
      const tmdbTvRef =
        data.format === 'series'
          ? data.references.find((ref) => ref.provider === 'tmdb' && ref.mediaType === 'tv')
          : undefined;
      if (tmdbTvRef && !library.offline && !fromCatalog) {
        const tmdbId = Number(tmdbTvRef.externalId);
        if (!Number.isInteger(tmdbId) || tmdbId <= 0) throw new Error('Invalid TMDB series ID.');
        pending = action;
        await library.importTmdbSeries(tmdbId, track);
        close();
        return;
      }
      const normalized =
        data.format === 'movie'
          ? {
              ...data,
              year: data.year ?? null,
              metadata: { ...data.metadata, runtime: data.metadata.runtime ?? null }
            }
          : {
              ...data,
              year: data.year ?? null
            };
      const parsed = catalogEntrySchema.safeParse(normalized);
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

  async function addManualSeason() {
    if (!item || item.entry.format !== 'series' || busy) return;
    message = '';
    try {
      const num = Number(seasonNumber);
      if (!Number.isInteger(num) || num < 1) throw new Error('Season number must be at least 1.');
      if (seriesSeasons.some((season) => season.metadata.number === num)) {
        throw new Error(`Season ${num} already exists.`);
      }
      const id = await partId(item.entry.id, 'season', num);
      const airDate = seasonAirDate || null;
      const year = airDate ? Number(airDate.slice(0, 4)) : null;
      const parsed = catalogEntrySchema.parse({
        id,
        format: 'season',
        title: seasonTitle.trim() || `Season ${num}`,
        year: Number.isInteger(year) && year! >= 1800 && year! <= 9999 ? year : null,
        poster: null,
        overview: '',
        classifications: [],
        references: [],
        metadata: {
          parentId: item.entry.id,
          number: num,
          airDate
        }
      });
      pending = 'add-season';
      await library.add(parsed, false);
      seasonTitle = '';
      seasonAirDate = '';
      seasonNumber = num + 1;
      if (!episodeSeasonId) episodeSeasonId = id;
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function addManualEpisode() {
    if (!item || item.entry.format !== 'series' || busy) return;
    message = '';
    try {
      if (!episodeSeasonId) throw new Error('Select a season first.');
      const num = Number(episodeNumber);
      if (!Number.isInteger(num) || num < 1) throw new Error('Episode number must be at least 1.');
      if ((episodesBySeason.get(episodeSeasonId) ?? []).some((ep) => ep.metadata.number === num)) {
        throw new Error(`Episode ${num} already exists in this season.`);
      }
      const id = await partId(episodeSeasonId, 'episode', num);
      const airDate = episodeAirDate || null;
      const year = airDate ? Number(airDate.slice(0, 4)) : null;
      const parsed = catalogEntrySchema.parse({
        id,
        format: 'episode',
        title: episodeTitle.trim() || `Episode ${num}`,
        year: Number.isInteger(year) && year! >= 1800 && year! <= 9999 ? year : null,
        poster: null,
        overview: '',
        classifications: [],
        references: [],
        metadata: {
          parentId: episodeSeasonId,
          number: num,
          runtime: episodeRuntime ?? null,
          airDate
        }
      });
      pending = 'add-episode';
      await library.add(parsed, false);
      episodeTitle = '';
      episodeRuntime = null;
      episodeAirDate = '';
      episodeNumber = num + 1;
    } catch (e) {
      message = (e as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function save(deleted = false) {
    if (!item || !initial || !isEditableItem(initial) || busy) return;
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
        if (draft.entry.format === 'movie' && draft.tracking.progress.format === 'movie') {
          const runtime = draft.entry.metadata.runtime;
          if (runtime && draft.tracking.status === 'completed')
            draft.tracking.progress.minutes = runtime;
          if (runtime && draft.tracking.progress.minutes > runtime)
            throw new Error('Progress exceeds runtime.');
        }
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

{#snippet preview(data: MediaCandidate, focusHeading = false)}
  <div class="line">
    {#if data.poster}<img src={data.poster} alt="" width="92" />{/if}
    <div>
      <h3 tabindex="-1" {@attach focusHeading && focus}>
        {data.title}
        {data.year ?? ''}
      </h3>
      {#if data.format === 'movie' && data.metadata.runtime !== null}
        <p class="text-sm">{data.metadata.runtime} min</p>
      {:else if data.format === 'series'}
        <p class="text-sm">
          {[
            'TV series',
            data.metadata.seriesStatus && seriesStatusLabels[data.metadata.seriesStatus],
            previewSeasonCount !== null &&
              `${previewSeasonCount} ${previewSeasonCount === 1 ? 'season' : 'seasons'}`
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      {/if}
      {#if data.overview}<p class="mt-2 text-sm line-clamp-4">{data.overview}</p>{/if}
    </div>
  </div>
{/snippet}

{#snippet resultLabel(data: MediaCandidate)}
  {#if data.poster}
    <img width="44" src={data.poster} alt="" />
  {:else if data.format === 'series'}
    <Tv size={22} />
  {:else}
    <Film size={22} />
  {/if}
  <span class="grow">
    {data.title}
    <small>{data.year ?? ''}</small>
    <span class="badge">{data.format === 'series' ? 'TV' : 'Movie'}</span>
  </span>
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
    <h2 id="editor-title">
      {initial ? (initial.entry.format === 'series' ? 'Edit TV series' : 'Edit movie') : 'Add media'}
    </h2>
    <button class="icon" aria-label="Close" disabled={busy} onclick={close}><X size={20} /></button>
  </div>
  {#if !initial && !entry}
    <div class="format-toggle mb-3" role="group" aria-label="Search format">
      {#each [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV']] as [value, label] (value)}
        <button
          type="button"
          class={{ active: searchFormat === value }}
          aria-pressed={searchFormat === value}
          disabled={busy}
          onclick={() => (searchFormat = value as SearchFormat)}
        >
          {label}
        </button>
      {/each}
    </div>
    <form
      class="line"
      onsubmit={(e) => {
        e.preventDefault();
        void search();
      }}
    >
      <input
        type="search"
        aria-label="Search movies and TV"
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
    <button class="link my-4" disabled={busy} onclick={() => startManual()}>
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
          onclick={() => add(candidate, true, candidate.id, true)}
        >
          {@render resultLabel(candidate)}
          {#if pending === candidate.id}<LoaderCircle
              size={16}
              class="motion-safe:animate-spin"
            />{/if}
          <small>{inLibrary ? 'In library' : 'In catalog · Add to library'}</small>
        </button>
      {/each}
    {/if}
    {#if matches.remote.length}
      <h3 class="my-2">TMDB</h3>
      {#each matches.remote as result (providerReferenceKey(result.references[0]))}
        {@const externalId = result.references[0].externalId}
        {@const reqKey = `${result.format}:${externalId}`}
        <button
          type="button"
          class="result"
          disabled={busy || library.offline}
          aria-busy={pending === reqKey}
          onclick={() => search({ externalId, format: result.format })}
        >
          {@render resultLabel(result)}
          {#if pending === reqKey}
            <LoaderCircle size={16} class="motion-safe:animate-spin" />
            <small>Loading…</small>
          {:else}
            <Plus size={16} />
          {/if}
        </button>
      {/each}
    {:else if !busy && !matches.local.length && query.trim() && query.trim() === searchedQuery && searchedFormat === searchFormat}
      <p role="status">No results found. Try a different title.</p>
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
          Format<select
            value={entry.format}
            disabled={busy}
            onchange={(e) => startManual(e.currentTarget.value as 'movie' | 'series')}
          >
            <option value="movie">Movie</option>
            <option value="series">TV series</option>
          </select>
        </label>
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
          {#if entry.format === 'movie'}
            <label>
              Runtime (min)<input
                type="number"
                min="1"
                bind:value={entry.metadata.runtime}
                readonly={busy}
              />
            </label>
          {:else}
            <label>
              Airing status<select
                value={entry.metadata.seriesStatus ?? 'unknown'}
                disabled={busy}
                onchange={(e) => {
                  if (entry?.format === 'series') {
                    entry.metadata.seriesStatus = seriesStatusSchema.parse(e.currentTarget.value);
                  }
                }}
              >
                {#each Object.entries(seriesStatusLabels) as [key, label] (key)}
                  <option value={key}>{label}</option>
                {/each}
              </select>
            </label>
          {/if}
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
          {item.entry.format === 'series' ? 'Remove series' : 'Remove movie'}
        {/if}
      </button>
    </div>
  {:else if item}
    {@const labels = item.entry.format === 'movie' ? movieStatusLabels : statusLabels('series')}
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
            {#each Object.entries(labels) as [key, label] (key)}<option value={key}>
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
        {#if item.entry.format === 'movie' && item.tracking.progress.format === 'movie'}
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
        {/if}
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
        {#if item.entry.format === 'movie' && item.tracking.status === 'completed' && originalStatus === 'completed'}<button
            type="button"
            class="link"
            disabled={busy}
            onclick={() => setStatus('in-progress')}
          >
            <RotateCcw size={15} />Rewatch
          </button>{/if}
      </div>
      {#if item.entry.format === 'series'}
        <details open={seriesSeasons.length > 0}>
          <summary>Seasons ({seriesSeasons.length})</summary>
          {#if seriesSeasons.length}
            <ul class="mt-2 grid gap-2">
              {#each seriesSeasons as season (season.id)}
                {@const episodes = episodesBySeason.get(season.id) ?? []}
                <li class="season-row">
                  <strong>{season.title}</strong>
                  <small>
                    {#if season.metadata.episodeCount !== undefined}
                      {season.metadata.episodeCount} episodes
                    {:else if episodes.length}
                      {episodes.length} {episodes.length === 1 ? 'episode' : 'episodes'}
                    {/if}
                    {#if season.metadata.airDate}· {season.metadata.airDate}{/if}
                  </small>
                  {#if episodes.length}
                    <ul class="mt-1 pl-3 text-sm">
                      {#each episodes as episode (episode.id)}
                        <li>E{episode.metadata.number}: {episode.title}</li>
                      {/each}
                    </ul>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
          <div class="grid gap-3 mt-3 pt-3 border-t border-[var(--line)]">
            <div class="grid grid-cols-3 gap-2">
              <label>
                Season #<input type="number" min="1" bind:value={seasonNumber} readonly={busy} />
              </label>
              <label>
                Season title<input
                  bind:value={seasonTitle}
                  placeholder={`Season ${seasonNumber}`}
                  readonly={busy}
                />
              </label>
              <label>
                Air date<input type="date" bind:value={seasonAirDate} readonly={busy} />
              </label>
            </div>
            <button
              type="button"
              class="secondary"
              disabled={busy}
              aria-busy={pending === 'add-season'}
              onclick={addManualSeason}
            >
              <Plus size={16} />Add season
            </button>
          </div>
          {#if seriesSeasons.length}
            <div class="grid gap-3 mt-3 pt-3 border-t border-[var(--line)]">
              <div class="grid grid-cols-2 gap-2">
                <label>
                  Season<select
                    bind:value={episodeSeasonId}
                    disabled={busy}
                    onchange={() => {
                      const eps = episodesBySeason.get(episodeSeasonId) ?? [];
                      episodeNumber =
                        eps.reduce((max, ep) => Math.max(max, ep.metadata.number), 0) + 1;
                    }}
                  >
                    {#each seriesSeasons as season (season.id)}
                      <option value={season.id}>{season.title}</option>
                    {/each}
                  </select>
                </label>
                <label>
                  Episode #<input
                    type="number"
                    min="1"
                    bind:value={episodeNumber}
                    readonly={busy}
                  />
                </label>
                <label>
                  Episode title<input
                    bind:value={episodeTitle}
                    placeholder={`Episode ${episodeNumber}`}
                    readonly={busy}
                  />
                </label>
                <label>
                  Episode runtime (min)<input
                    type="number"
                    min="1"
                    bind:value={episodeRuntime}
                    readonly={busy}
                  />
                </label>
                <label>
                  Episode air date<input type="date" bind:value={episodeAirDate} readonly={busy} />
                </label>
              </div>
              <button
                type="button"
                class="secondary"
                disabled={busy}
                aria-busy={pending === 'add-episode'}
                onclick={addManualEpisode}
              >
                <Plus size={16} />Add episode
              </button>
            </div>
          {/if}
        </details>
      {/if}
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
          aria-label={item.entry.format === 'series' ? 'Remove series' : 'Remove movie'}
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
  .format-toggle {
    display: inline-flex;
    gap: 4px;
    padding: 3px;
    border-radius: 8px;
    background: var(--surface);
  }
  .format-toggle button {
    padding: 4px 12px;
    border-radius: 6px;
    font-size: 0.875rem;
  }
  .format-toggle button.active {
    background: var(--panel);
    font-weight: 600;
  }
  .badge {
    display: inline-block;
    margin-left: 6px;
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 600;
    background: var(--surface);
    color: var(--muted);
  }
  .season-row {
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--surface);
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
