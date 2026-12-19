<script lang="ts">
  import {
    Film,
    Tv,
    Heart,
    Star,
    Search,
    SlidersHorizontal,
    List,
    LayoutGrid
  } from '@lucide/svelte';
  import type { CatalogEntry } from './catalog';
  import type { SeriesEntry, EpisodeEntry } from './tv';
  import type { LibraryEntry } from './tracking';
  import { genericStatusLabels, movieStatusLabels, priorities } from './tracking';
  import { queryExplorer, type ExplorerContext } from './explorer';

  let {
    context,
    favourites = false,
    pending = false,
    sort = $bindable('Recent'),
    grid = $bindable(true),
    seriesWithNonTvParts,
    displayStatus,
    partLabel,
    partContext,
    isEditableEntry,
    identifiableNext,
    openEditor,
    draftFor,
    completeSeries
  }: {
    context: ExplorerContext;
    favourites?: boolean;
    pending?: boolean;
    sort?: string;
    grid?: boolean;
    seriesWithNonTvParts: Set<string>;
    displayStatus: (item: LibraryEntry) => string;
    partLabel: (entry: CatalogEntry) => string;
    partContext: (entry: CatalogEntry) => string;
    isEditableEntry: (entry: CatalogEntry) => boolean;
    identifiableNext: (series: SeriesEntry, next: EpisodeEntry) => boolean;
    openEditor: (item: LibraryEntry) => void;
    draftFor: (entry: CatalogEntry) => LibraryEntry;
    completeSeries: (series: SeriesEntry) => void;
  } = $props();
  let query = $state('');
  let priority = $state('');
  let status = $state('');
  let format = $state('');
  let tag = $state('');
  let filters = $state(false);
  const rollups = $derived(context.rollups);
  const source = $derived(
    favourites ? context.active.filter((item) => item.tracking.favourite) : context.active
  );
  const scopeIds = $derived(favourites ? new Set(source.map((item) => item.entry.id)) : undefined);
  const allTags = $derived([...new Set(source.flatMap((item) => item.tracking.tags))].sort());
  const hasNonMovies = $derived(source.some(({ entry }) => entry.format !== 'movie'));
  const term = $derived(query.trim().toLowerCase());
  const filtering = $derived(!!(term || status || priority || tag));
  const result = $derived(
    queryExplorer({
      context,
      scopeIds,
      filters: { term, status, priority, format, tag, sort },
      library: !favourites
    })
  );
  const filtered = $derived(result.items);
  const groups = $derived(result.groups);
  function expandsTvParts(root: CatalogEntry, items: readonly LibraryEntry[]): boolean {
    return (
      filtering &&
      (status !== 'caught-up' || Boolean(term || priority || tag)) &&
      items.some(
        ({ entry }) =>
          entry.format !== root.format && (entry.format === 'season' || entry.format === 'episode')
      )
    );
  }
  const visibleCount = $derived(
    !favourites
      ? groups.reduce(
          (count, { root, items }) => count + (expandsTvParts(root, items) ? items.length : 1),
          0
        )
      : filtered.length
  );
  function reset() {
    query = priority = status = format = tag = '';
    filters = false;
  }
</script>

{#snippet poster(entry: CatalogEntry)}
  <div class="poster">
    {#if entry.poster}<img src={entry.poster} loading="lazy" alt="" />
    {:else if entry.format === 'series'}
      <Tv size={26} />
      <strong>{entry.title}</strong>
    {:else}<Film size={26} />
      {#if entry.format === 'movie'}<strong>{entry.title}</strong>{/if}
    {/if}
  </div>
{/snippet}

{#snippet itemLabel(item: LibraryEntry, title = item.entry.title, part = '')}
  <div class="grow min-w-0">
    <h3 class={part ? 'wrap-anywhere' : 'truncate'}>{title}</h3>
    <p>
      {#if part}{part} ·
      {/if}
      {#if item.entry.format === 'series' && !seriesWithNonTvParts.has(item.entry.id)}TV ·
      {/if}{item.entry.year ? item.entry.year + ' · ' : ''}{displayStatus(item)}
    </p>
    {#if item.entry.format === 'series' && rollups.has(item.entry.id)}
      {@const rollup = rollups.get(item.entry.id)!}
      <p>
        {rollup.watched} / {rollup.total} episodes watched{rollup.complete
          ? ''
          : ' · Incomplete episode data'}
      </p>
      {#if rollup.next && identifiableNext(item.entry, rollup.next)}<p>
          Next: {partLabel(rollup.next)} · {rollup.next.title}
        </p>{/if}
    {/if}
  </div>
  {#if item.tracking.favourite || item.tracking.rating}
    <div class="marks">
      {#if item.tracking.favourite}<Heart size={15} fill="var(--red)" color="var(--red)" />{/if}
      {#if item.tracking.rating}<Star size={14} color="#f9e2af" fill="#f9e2af" />{item.tracking
          .rating}{/if}
    </div>
  {/if}
{/snippet}

{#snippet itemCard(item: LibraryEntry)}
  {#if isEditableEntry(item.entry)}
    <button class:row={!grid} class:card={grid} onclick={() => openEditor(item)}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </button>
  {:else}
    <div class:row={!grid} class:card={grid}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </div>
  {/if}
{/snippet}

<div class="toolbar">
  <label class="search">
    <Search size={17} /><input
      type="search"
      placeholder="Search library"
      aria-label="Search library"
      bind:value={query}
    />
  </label>
  <button
    class="secondary"
    class:selected={filters || status || format || priority || tag}
    onclick={() => (filters = !filters)}
  >
    <SlidersHorizontal size={16} />Filters
  </button>
  <select aria-label="Sort by" bind:value={sort}>
    {#each ['Recent', 'Rating', 'Priority', 'Title'] as key (key)}<option>{key}</option>{/each}
  </select>
  <button class="icon" aria-label={grid ? 'Show list' : 'Show grid'} onclick={() => (grid = !grid)}>
    {#if grid}<List size={20} />{:else}<LayoutGrid size={19} />{/if}
  </button>
</div>
{#if filters}
  <div class="toolbar">
    <select bind:value={format} aria-label="Filter by format">
      <option value="">All</option>
      <option value="movie">Movies</option>
      <option value="tv">TV</option>
    </select>
    <select bind:value={status} aria-label="Filter by status">
      <option value=""> All statuses </option>{#if hasNonMovies}<option value="caught-up">
          Caught up
        </option>{/if}{#each Object.entries(hasNonMovies ? genericStatusLabels : movieStatusLabels) as [id, text] (id)}<option
          value={id}
        >
          {text}
        </option>{/each}
    </select>
    <select bind:value={priority} aria-label="Filter by priority">
      <option value="">
        All priorities
      </option>{#each Object.entries(priorities) as [id, text] (id)}<option value={id}>
          {text}
        </option>{/each}
    </select>
    <select bind:value={tag} aria-label="Filter by tag">
      <option value="">All tags</option>{#each allTags as t (t)}<option>{t}</option>{/each}
    </select>
    <button class="link" onclick={reset}>Reset</button>
  </div>
{/if}
<p class="mb-4">
  {visibleCount}
  {hasNonMovies
    ? visibleCount === 1
      ? 'entry'
      : 'entries'
    : visibleCount === 1
      ? 'movie'
      : 'movies'}
</p>
<section class:cards={grid}>
  {#if !filtered.length}
    <div>
      <p>{hasNonMovies ? 'No matching entries.' : 'No matching movies.'}</p>
      <button class="link" onclick={reset}>Clear search and filters</button>
    </div>
  {:else if !favourites}
    {#each groups as { root, items } (root.id)}
      {#if expandsTvParts(root, items)}
        <div class="group">
          <h2 class="group-title">{root.title}</h2>
          {#each items as item (item.entry.id)}
            {#if isEditableEntry(item.entry)}
              <button class="row" onclick={() => openEditor(item)}>
                {@render itemLabel(item, item.entry.title, partLabel(item.entry))}
              </button>
            {:else}
              <div class="row">
                {@render itemLabel(item)}
              </div>
            {/if}
          {/each}
        </div>
      {:else if root.format === 'series' && !seriesWithNonTvParts.has(root.id)}
        {@const seriesItem = items.find((item) => item.entry.id === root.id)}
        <div class="min-w-0">
          {@render itemCard(seriesItem ?? draftFor(root))}
          {#if rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
            <button
              class={['secondary mt-2', { 'w-full': grid }]}
              disabled={pending}
              aria-busy={pending}
              onclick={() => completeSeries(root)}
            >
              Mark series completed
            </button>
          {/if}
        </div>
      {:else if items.length === 1 && items[0].entry.format === root.format && root.format !== 'series'}
        {@render itemCard(items[0])}
      {:else}
        <details class="group">
          <summary>{root.title}</summary>
          {#each items as item (item.entry.id)}
            <div class="row">
              {@render itemLabel(
                item,
                item.entry.format !== root.format
                  ? item.entry.title
                  : root.format === 'season'
                    ? 'Season'
                    : 'Series'
              )}
            </div>
          {/each}
        </details>
      {/if}
    {/each}
  {:else}
    {#each filtered as item (item.entry.id)}
      {#if partContext(item.entry)}
        <button class:row={!grid} class:card={grid} onclick={() => openEditor(item)}>
          {@render poster(item.entry)}
          {@render itemLabel(item, item.entry.title, partContext(item.entry))}
        </button>
      {:else}
        {@render itemCard(item)}
      {/if}
    {/each}
  {/if}
</section>

<style>
  .selected {
    color: var(--accent);
    background: #b4befe16;
  }
  .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 20px;
  }
  .toolbar select {
    width: auto;
  }
  .search {
    position: relative;
    margin-right: auto;
    width: min(380px, 100%);
  }
  .search :global(svg) {
    position: absolute;
    top: 13px;
    left: 14px;
    color: var(--muted);
  }
  .search input {
    padding-left: 42px;
  }
  .cards {
    display: grid;
    align-items: start;
    gap: 30px 20px;
    grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));
  }
  .card {
    display: block;
    width: 100%;
    text-align: left;
    min-width: 0;
    position: relative;
  }
  .poster {
    width: 100%;
    aspect-ratio: 2/3;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    align-items: center;
    justify-content: center;
    color: #e3e6ff;
    background:
      linear-gradient(#18182577, #18182599),
      url('/night.svg') center/cover;
    overflow: hidden;
    border-radius: 10px;
  }
  .poster img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .poster strong {
    text-align: center;
    font: 800 19px/1.2 var(--display);
    padding: 0 10%;
    overflow-wrap: anywhere;
  }
  .card:hover .poster {
    outline: 2px solid var(--accent);
  }
  .card h3 {
    margin: 12px 0 4px;
  }
  .card p,
  .row p {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted);
  }
  .group {
    min-width: 0;
    align-self: start;
  }
  .group-title,
  .group summary {
    padding: 12px;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  .group summary {
    cursor: pointer;
  }
  .marks {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .card .marks {
    position: absolute;
    top: 8px;
    right: 8px;
    background: #11111be8;
    border-radius: 6px;
    padding: 4px 7px;
    font-size: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 16px;
    text-align: left;
    width: 100%;
    padding: 12px;
    border-bottom: 1px solid var(--line);
  }
  .row .poster {
    width: 46px;
    border-radius: 5px;
  }
  .row .poster strong {
    display: none;
  }
  .row strong {
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.row:hover {
    background: var(--surface);
  }
  @media (max-width: 820px) {
    .search {
      width: 100%;
    }
    .cards {
      grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
      gap: 22px 14px;
    }
    .row {
      gap: 8px;
      padding: 10px 2px;
    }
  }
</style>
