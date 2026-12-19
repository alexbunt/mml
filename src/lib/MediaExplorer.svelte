<script lang="ts">
  import {
    Film,
    Tv,
    Heart,
    Star,
    Search,
    SlidersHorizontal,
    LoaderCircle,
    RotateCcw,
    Save
  } from '@lucide/svelte';
  import { tick, untrack } from 'svelte';
  import {
    createTable,
    functionalUpdate,
    getCoreRowModel,
    type ColumnDef,
    type TableState
  } from '@tanstack/table-core';
  import { createVirtualizer, defaultRangeExtractor } from '@tanstack/svelte-virtual';
  import type { CatalogEntry } from './catalog';
  import type { SeriesEntry, EpisodeEntry } from './tv';
  import type { LibraryEntry } from './tracking';
  import { genericStatusLabels, movieStatusLabels, priorities } from './tracking';
  import {
    explorerSortValues,
    queryExplorer,
    type ExplorerContext,
    type ExplorerFormat,
    type ExplorerPriority,
    type ExplorerSort,
    type ExplorerStatus
  } from './explorer';
  import type { ExplorerController } from './explorer-store.svelte';

  let {
    context,
    controller,
    favourites = false,
    pending = false,
    sort = $bindable<ExplorerSort>('Recent'),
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
    controller?: ExplorerController;
    favourites?: boolean;
    pending?: boolean;
    sort?: ExplorerSort;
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
  const instanceId = $props.id();
  let localQuery = $state('');
  let localPriority = $state<ExplorerPriority>('');
  let localStatus = $state<ExplorerStatus>('');
  let localFormat = $state<ExplorerFormat>('');
  let localTag = $state('');
  let filters = $state(false);
  let display = $state(false);
  let viewport: HTMLDivElement;
  let viewportWidth = $state(0);
  const query = $derived(controller ? controller.working.search : localQuery);
  const priority = $derived(controller ? controller.working.priority : localPriority);
  const status = $derived(controller ? controller.working.status : localStatus);
  const format = $derived(controller ? controller.working.format : localFormat);
  const tag = $derived(controller ? controller.working.tag : localTag);
  const currentSort = $derived(controller ? controller.working.sort : sort);
  const isGrid = $derived(controller ? controller.working.layout === 'cards' : grid);
  const rollups = $derived(context.rollups);
  const source = $derived(
    favourites ? context.active.filter((item) => item.tracking.favourite) : context.active
  );
  const scopeIds = $derived(favourites ? new Set(source.map((item) => item.entry.id)) : undefined);
  const allTags = $derived([...new Set(source.flatMap((item) => item.tracking.tags))].sort());
  const tagOptions = $derived(tag && !allTags.includes(tag) ? [tag, ...allTags] : allTags);
  const hasNonMovies = $derived(source.some(({ entry }) => entry.format !== 'movie'));
  const term = $derived(query.trim().toLowerCase());
  const filtering = $derived(!!(term || status || priority || tag));
  const result = $derived(
    queryExplorer({
      context,
      scopeIds,
      filters: { term, status, priority, format, tag, sort: currentSort },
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
  type ResultRow = {
    root: CatalogEntry;
    items: LibraryEntry[];
    favourite: boolean;
    expanded?: boolean;
    groupHeading?: boolean;
  };
  const resultRows = $derived<ResultRow[]>(
    favourites
      ? filtered.map((item) => ({ root: item.entry, items: [item], favourite: true }))
      : groups.flatMap(({ root, items }) =>
          expandsTvParts(root, items)
            ? items.map((item, index) => ({
                root,
                items: [item],
                favourite: false,
                expanded: true,
                groupHeading: index === 0 && !items.some(({ entry }) => entry.id === root.id)
              }))
            : [{ root, items, favourite: false }]
        )
  );
  const visibleCount = $derived(resultRows.length);
  let openGroups = $state<Record<string, boolean>>({});
  const columns: ColumnDef<ResultRow>[] = [
    { id: 'title', header: 'Title' },
    { id: 'status', header: 'Status' },
    { id: 'progress', header: 'Progress' },
    { id: 'rating', header: 'Rating' }
  ];
  let tableState = $state.raw<TableState>({} as TableState);
  const table = createTable<ResultRow>({
    data: [],
    columns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => (row.expanded ? row.items[0].entry.id : row.root.id),
    state: {} as TableState,
    onStateChange: (updater) => (tableState = functionalUpdate(updater, tableState)),
    renderFallbackValue: null
  });
  tableState = table.initialState;
  const rows = $derived.by(() => {
    table.setOptions((options) => ({ ...options, data: resultRows, state: tableState }));
    return table.getRowModel().rows;
  });
  const columnCount = $derived(isGrid ? Math.max(1, Math.floor((viewportWidth + 20) / 185)) : 1);
  const virtualizer = createVirtualizer<HTMLDivElement, HTMLElement>({
    count: 0,
    getScrollElement: () => viewport,
    estimateSize: () => 320,
    overscan: 3
  });
  let focusedResult = $state<string>();
  let measurementVersion = 0;
  $effect(() => {
    const currentRows = rows;
    const columns = columnCount;
    const focusedIndex = currentRows.findIndex((row) => row.id === focusedResult);
    const count = Math.ceil(currentRows.length / columns);
    const cards = isGrid;
    void viewportWidth;
    const version = ++measurementVersion;
    untrack(() => {
      $virtualizer.setOptions({
        count,
        estimateSize: () => (cards ? 320 : 64),
        rangeExtractor: (range) => {
          const indexes = defaultRangeExtractor(range);
          const pinned = Math.floor(focusedIndex / columns);
          if (focusedIndex >= 0 && !indexes.includes(pinned)) {
            indexes.push(pinned);
            indexes.sort((a, b) => a - b);
          }
          return indexes;
        }
      });
      $virtualizer.measure();
      void tick().then(() => {
        if (version !== measurementVersion) return;
        viewport?.querySelectorAll<HTMLElement>('.virtual-row[data-index]').forEach((node) => {
          $virtualizer.resizeItem(Number(node.dataset.index), node.offsetHeight);
        });
      });
    });
  });
  let previousColumns = 0;
  let pendingFocus:
    { id: string; controlIndex: number; active: HTMLElement; endpoint?: boolean } | undefined;
  function restoreFocus(node: HTMLElement) {
    const pending = pendingFocus;
    if (!pending || node.dataset.resultId !== pending.id) return;
    if (document.activeElement !== document.body && document.activeElement !== pending.active) {
      pendingFocus = undefined;
      return;
    }
    const controls = node.querySelectorAll<HTMLElement>('button, summary, input, select, a[href]');
    const control = pending.endpoint
      ? Array.from(controls).find(
          (element) => !element.matches(':disabled') && element.getClientRects().length > 0
        )
      : controls[pending.controlIndex];
    pendingFocus = undefined;
    control?.focus();
  }
  function restoreMountedResult(node: HTMLElement) {
    if (pendingFocus?.id === node.dataset.resultId) {
      void tick().then(() => {
        if (node.isConnected) restoreFocus(node);
      });
    }
  }
  $effect.pre(() => {
    const columns = columnCount;
    const cards = isGrid;
    if (cards && previousColumns && columns !== previousColumns) {
      untrack(() => {
        const active = document.activeElement;
        let pending = pendingFocus;
        if (active instanceof HTMLElement && viewport?.contains(active)) {
          const result = active.closest<HTMLElement>('[data-result-id]');
          const id = result?.dataset.resultId;
          const controlIndex = result
            ? Array.from(
                result.querySelectorAll<HTMLElement>('button, summary, input, select, a[href]')
              ).indexOf(active)
            : -1;
          pending = id && controlIndex >= 0 ? { id, controlIndex, active } : undefined;
        } else if (active !== document.body) {
          pending = undefined;
        }
        pendingFocus = pending = pending && { ...pending };
        if (!pending) return;
        void tick().then(() => {
          if (pendingFocus !== pending) return;
          if (
            document.activeElement !== document.body &&
            document.activeElement !== pending.active
          ) {
            pendingFocus = undefined;
            return;
          }
          const target = Array.from(
            viewport.querySelectorAll<HTMLElement>('[data-result-id]')
          ).find((node) => node.dataset.resultId === pending.id);
          if (target) {
            restoreFocus(target);
          } else {
            const index = rows.findIndex((row) => row.id === pending.id);
            if (index < 0) pendingFocus = undefined;
            else $virtualizer.scrollToIndex(Math.floor(index / columns));
          }
        });
      });
    } else if (!cards) {
      pendingFocus = undefined;
    }
    previousColumns = cards ? columns : 0;
  });
  function measureRow(node: HTMLElement) {
    $virtualizer.measureElement(node);
    return { destroy: () => $virtualizer.measureElement(null) };
  }
  function trackedRoot(row: ResultRow) {
    return row.items.find((item) => item.entry.id === row.root.id);
  }
  function progress(item: LibraryEntry) {
    const value = item.tracking.progress;
    if ('minutes' in value) return `${value.minutes} min`;
    if ('pages' in value) return `${value.pages} pages`;
    return `${value.percentage}%`;
  }
  function setQuery(value: string) {
    if (controller) controller.updateWorking({ search: value });
    else localQuery = value;
  }
  function setFormat(value: ExplorerFormat) {
    if (controller) controller.updateWorking({ format: value }, { immediate: true });
    else localFormat = value;
  }
  function setStatus(value: ExplorerStatus) {
    if (controller) controller.updateWorking({ status: value }, { immediate: true });
    else localStatus = value;
  }
  function setPriority(value: ExplorerPriority) {
    if (controller) controller.updateWorking({ priority: value }, { immediate: true });
    else localPriority = value;
  }
  function setTag(value: string) {
    if (controller) controller.updateWorking({ tag: value }, { immediate: true });
    else localTag = value;
  }
  function setSort(value: ExplorerSort) {
    if (controller) controller.updateWorking({ sort: value }, { immediate: true });
    else sort = value;
  }
  function setLayout(cards: boolean) {
    if (controller)
      controller.updateWorking({ layout: cards ? 'cards' : 'table' }, { immediate: true });
    else grid = cards;
  }
  function resetDisplay() {
    if (controller)
      controller.updateWorking(
        { layout: 'cards', cardSettings: {}, tableSettings: {} },
        { immediate: true }
      );
    else grid = true;
  }
  function reset() {
    if (controller) controller.resetFilters();
    else {
      localQuery = '';
      localPriority = '';
      localStatus = '';
      localFormat = '';
      localTag = '';
    }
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
    <button class={isGrid ? 'card' : 'row'} onclick={() => openEditor(item)}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </button>
  {:else}
    <div class={isGrid ? 'card' : 'row'}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </div>
  {/if}
{/snippet}

{#if controller}
  <div class="explorer-head">
    <div class="explorer-meta">
      <h2>{controller.name}</h2>
      {#if controller.modified}
        <span class="badge">Modified</span>
      {/if}
      {#if controller.pendingAction === 'working'}
        <span class="status" role="status">
          <LoaderCircle class="motion-safe:animate-spin" size={14} />Saving view…
        </span>
      {:else if controller.pendingAction === 'save'}
        <span class="status" role="status">
          <LoaderCircle class="motion-safe:animate-spin" size={14} />Saving…
        </span>
      {:else if controller.pendingAction === 'restore'}
        <span class="status" role="status">
          <LoaderCircle class="motion-safe:animate-spin" size={14} />Restoring…
        </span>
      {:else if controller.statusMessage}
        <span class="status" role="status">{controller.statusMessage}</span>
      {/if}
    </div>
    <div class="explorer-actions">
      <button
        type="button"
        class="secondary"
        disabled={!controller.modified || controller.pending}
        aria-busy={controller.pendingAction === 'restore'}
        onclick={() => void controller.restore()}
      >
        <RotateCcw size={15} />Restore
      </button>
      <button
        type="button"
        class="secondary"
        disabled={controller.pending}
        aria-busy={controller.pendingAction === 'save'}
        onclick={() => void controller.save()}
      >
        <Save size={15} />Save
      </button>
    </div>
  </div>
  {#if controller.error}
    <p role="alert" class="explorer-alert mb-4">
      {controller.error}
      {#if controller.retryable}
        <button
          type="button"
          class="link"
          disabled={controller.pending}
          onclick={() => void controller.retry()}
        >
          Retry save
        </button>
      {:else if controller.conflict}
        <button
          type="button"
          class="link"
          disabled={controller.pending}
          onclick={() => void controller.applyDraft()}
        >
          Keep my draft
        </button>
        <button
          type="button"
          class="link"
          disabled={controller.pending}
          onclick={() => controller.loadLatest()}
        >
          Load latest
        </button>
      {:else}
        <button type="button" class="link" onclick={() => controller.dismissError()}>
          Dismiss
        </button>
      {/if}
    </p>
  {/if}
{/if}

<div class="toolbar">
  <label class="search">
    <Search size={17} /><input
      type="search"
      placeholder="Search library"
      aria-label="Search library"
      value={query}
      oninput={(e) => setQuery(e.currentTarget.value)}
    />
  </label>
  <button
    class={['secondary', { selected: !!(filters || status || format || priority || tag) }]}
    onclick={() => (filters = !filters)}
  >
    <SlidersHorizontal size={16} />Filters
  </button>
  <select
    aria-label="Sort by"
    value={currentSort}
    onchange={(e) => setSort(e.currentTarget.value as ExplorerSort)}
  >
    {#each explorerSortValues as key (key)}<option value={key}>{key}</option>{/each}
  </select>
  <button
    class={['secondary', { selected: display }]}
    aria-expanded={display}
    onclick={() => (display = !display)}
  >
    Display
  </button>
</div>
{#if display}
  <div class="toolbar" role="region" aria-label="Display settings">
    <fieldset class="layout-options">
      <legend>Layout</legend>
      <label>
        <input
          type="radio"
          name="layout-{instanceId}"
          checked={isGrid}
          onchange={() => setLayout(true)}
        /> Cards
      </label>
      <label>
        <input
          type="radio"
          name="layout-{instanceId}"
          checked={!isGrid}
          onchange={() => setLayout(false)}
        /> Table
      </label>
    </fieldset>
    <button class="link" disabled={controller?.pendingAction === 'restore'} onclick={resetDisplay}>
      Reset display
    </button>
  </div>
{/if}
{#if filters}
  <div class="toolbar">
    <select
      value={format}
      onchange={(e) => setFormat(e.currentTarget.value as ExplorerFormat)}
      aria-label="Filter by format"
    >
      <option value="">All</option>
      <option value="movie">Movies</option>
      <option value="tv">TV</option>
    </select>
    <select
      value={status}
      onchange={(e) => setStatus(e.currentTarget.value as ExplorerStatus)}
      aria-label="Filter by status"
    >
      <option value=""> All statuses </option>{#if hasNonMovies}<option value="caught-up">
          Caught up
        </option>{/if}{#each Object.entries(hasNonMovies ? genericStatusLabels : movieStatusLabels) as [id, text] (id)}<option
          value={id}
        >
          {text}
        </option>{/each}
    </select>
    <select
      value={priority}
      onchange={(e) => setPriority(e.currentTarget.value as ExplorerPriority)}
      aria-label="Filter by priority"
    >
      <option value="">
        All priorities
      </option>{#each Object.entries(priorities) as [id, text] (id)}<option value={id}>
          {text}
        </option>{/each}
    </select>
    <select value={tag} onchange={(e) => setTag(e.currentTarget.value)} aria-label="Filter by tag">
      <option value="">All tags</option>{#each tagOptions as t (t)}<option value={t}>
          {t}
        </option>{/each}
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
{#snippet cardResult(result: ResultRow)}
  {@const { root, items, favourite, expanded, groupHeading } = result}
  {#if favourite}
    {@const item = items[0]}
    {#if partContext(item.entry)}
      <button class="card" onclick={() => openEditor(item)}>
        {@render poster(item.entry)}
        {@render itemLabel(item, item.entry.title, partContext(item.entry))}
      </button>
    {:else}
      {@render itemCard(item)}
    {/if}
  {:else if expanded}
    {@const item = items[0]}
    {#if groupHeading}<h2 class="group-title">{root.title}</h2>{/if}
    {#if isEditableEntry(item.entry)}
      <button
        class="card"
        aria-label={item.entry.id === root.id
          ? undefined
          : `${item.entry.title} · ${partLabel(item.entry)} · ${displayStatus(item)}`}
        onclick={() => openEditor(item)}
      >
        {@render poster(item.entry)}
        {@render itemLabel(
          item,
          item.entry.title,
          item.entry.id === root.id ? '' : `${root.title} · ${partLabel(item.entry)}`
        )}
      </button>
    {:else}
      <div class="card">
        {@render poster(item.entry)}
        {@render itemLabel(
          item,
          item.entry.title,
          item.entry.id === root.id ? '' : `${root.title} · ${partLabel(item.entry)}`
        )}
      </div>
    {/if}
  {:else if root.format === 'series' && !seriesWithNonTvParts.has(root.id)}
    <div class="min-w-0">
      {@render itemCard(trackedRoot(result) ?? draftFor(root))}
      {#if rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
        <button
          class="secondary mt-2 w-full"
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
    <details
      class="group"
      open={!!openGroups[root.id]}
      ontoggle={(event) => (openGroups[root.id] = event.currentTarget.open)}
    >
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
{/snippet}

{#snippet tableTitle(result: ResultRow)}
  {@const { root, items, favourite, expanded } = result}
  {@const item = favourite || expanded ? items[0] : trackedRoot(result)}
  {#if !favourite && !expanded && !(root.format === 'series' && !seriesWithNonTvParts.has(root.id)) && !(items.length === 1 && items[0].entry.format === root.format && root.format !== 'series')}
    <details
      class="group"
      open={!!openGroups[root.id]}
      ontoggle={(event) => (openGroups[root.id] = event.currentTarget.open)}
    >
      <summary>{root.title}</summary>
      {#each items as child (child.entry.id)}
        {#if isEditableEntry(child.entry)}
          <button
            class="row"
            aria-label="Open {child.entry.title} · {root.title}{partLabel(child.entry)
              ? ` · ${partLabel(child.entry)}`
              : ''}"
            onclick={() => openEditor(child)}
          >
            {@render itemLabel(
              child,
              child.entry.format !== root.format
                ? child.entry.title
                : root.format === 'season'
                  ? 'Season'
                  : 'Series'
            )}
            <span>{progress(child)}</span>
          </button>
        {:else}
          <div class="row">
            {@render itemLabel(
              child,
              child.entry.format !== root.format
                ? child.entry.title
                : root.format === 'season'
                  ? 'Season'
                  : 'Series'
            )}
            <span>{progress(child)}</span>
          </div>
        {/if}
      {/each}
    </details>
  {:else}
    {@const target = item ?? draftFor(root)}
    {#if isEditableEntry(target.entry)}
      <button
        class="link"
        aria-label="Open {target.entry.title}{expanded && target.entry.id !== root.id
          ? ` · ${root.title} · ${partLabel(target.entry)}`
          : favourite && partContext(target.entry)
            ? ` · ${partContext(target.entry)}`
            : ''}"
        onclick={() => openEditor(target)}
      >
        {target.entry.title}
      </button>
    {:else}
      {target.entry.title}
    {/if}
    {#if favourite && partContext(target.entry)}<div>{partContext(target.entry)}</div>{/if}
    {#if expanded && target.entry.id !== root.id}<div>
        {root.title} · {partLabel(target.entry)}
      </div>{/if}
    {#if !favourite && !expanded && root.format === 'series' && rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
      <button
        class="secondary"
        disabled={pending}
        aria-busy={pending}
        onclick={() => completeSeries(root)}
      >
        Mark series completed
      </button>
    {/if}
  {/if}
{/snippet}

<svelte:document
  onfocusin={(event) => {
    if (pendingFocus && event.target !== pendingFocus.active) pendingFocus = undefined;
    focusedResult = (event.target as HTMLElement).closest<HTMLElement>('[data-result-id]')?.dataset
      .resultId;
  }}
  onpointerdown={() => (pendingFocus = undefined)}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<div
  class="results"
  role="region"
  aria-label="Results"
  tabindex="0"
  bind:this={viewport}
  bind:clientWidth={viewportWidth}
  onkeydown={(event) => {
    if (
      event.target !== viewport ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const index = event.key === 'Home' ? 0 : rows.length - 1;
      const row = rows[index];
      pendingFocus = row
        ? { id: row.id, controlIndex: 0, active: viewport, endpoint: true }
        : undefined;
      if (event.key === 'Home') $virtualizer.scrollToOffset(0);
      else $virtualizer.scrollToEnd();
      if (row) {
        void tick().then(() => {
          const target = Array.from(
            viewport.querySelectorAll<HTMLElement>('[data-result-id]')
          ).find((node) => node.dataset.resultId === row.id);
          if (target) restoreFocus(target);
        });
      }
    }
  }}
>
  {#if !rows.length}
    <div>
      <p>{hasNonMovies ? 'No matching entries.' : 'No matching movies.'}</p>
      <button class="link" onclick={reset}>Clear search and filters</button>
    </div>
  {:else if isGrid}
    <section
      class="virtual-space cards"
      style:height="{$virtualizer.getTotalSize()}px"
      aria-label="Cards"
    >
      {#each $virtualizer.getVirtualItems() as virtualRow (virtualRow.key)}
        <div
          class="virtual-row card-grid"
          data-index={virtualRow.index}
          use:measureRow
          style:transform="translateY({virtualRow.start}px)"
          style:--columns={columnCount}
        >
          {#each rows.slice(virtualRow.index * columnCount, (virtualRow.index + 1) * columnCount) as row (row.id)}
            <div data-result-id={row.id} use:restoreMountedResult>
              {@render cardResult(row.original)}
            </div>
          {/each}
        </div>
      {/each}
    </section>
  {:else}
    <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
    <table role="table" aria-rowcount={rows.length + 1}>
      <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
      <thead role="rowgroup">
        <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
        <tr role="row" aria-rowindex="1">
          <th role="columnheader" scope="col">Title</th><th role="columnheader" scope="col">
            Status
          </th><th role="columnheader" scope="col">Progress</th><th role="columnheader" scope="col">
            Rating
          </th>
        </tr>
      </thead>
      <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
      <tbody role="rowgroup" class="virtual-space" style:height="{$virtualizer.getTotalSize()}px">
        {#each $virtualizer.getVirtualItems() as virtualRow (virtualRow.key)}
          {@const row = rows[virtualRow.index]}
          {#if row}
            {@const item =
              row.original.favourite || row.original.expanded
                ? row.original.items[0]
                : trackedRoot(row.original)}
            <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
            <tr
              class="virtual-row table-row"
              role="row"
              aria-rowindex={virtualRow.index + 2}
              data-result-id={row.id}
              data-index={virtualRow.index}
              use:measureRow
              use:restoreMountedResult
              style:transform="translateY({virtualRow.start}px)"
            >
              <td role="cell">{@render tableTitle(row.original)}</td>
              <td role="cell">
                {item
                  ? displayStatus(item)
                  : row.original.root.format === 'series' && rollups.has(row.original.root.id)
                    ? displayStatus(draftFor(row.original.root))
                    : '—'}
              </td>
              <td role="cell">
                {#if (!row.original.expanded || item?.entry.id === row.original.root.id) && rollups.has(row.original.root.id) && row.original.root.format === 'series'}{@const rollup =
                    rollups.get(row.original.root.id)!}{rollup.watched} / {rollup.total} episodes{:else}{item
                    ? progress(item)
                    : '—'}{/if}
              </td>
              <td role="cell">{item?.tracking.rating ?? '—'}</td>
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
  .explorer-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 12px;
    margin-bottom: 14px;
  }
  .explorer-meta,
  .explorer-actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
  .badge {
    font-size: 12px;
    font-weight: 600;
    color: var(--accent);
    background: #b4befe1a;
    border: 1px solid #b4befe3d;
    border-radius: 999px;
    padding: 2px 9px;
  }
  .status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--muted);
  }
  .explorer-alert {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
  }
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
  .layout-options {
    display: flex;
    gap: 12px;
    align-items: center;
    border: 0;
    padding: 0;
  }
  .layout-options legend {
    float: left;
    margin-right: 12px;
  }
  .results {
    max-height: 70vh;
    min-height: 120px;
    overflow: auto;
    scroll-behavior: auto;
  }
  .virtual-space {
    display: block;
    position: relative;
    width: 100%;
  }
  .virtual-row {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
  }
  .card-grid > div {
    min-width: 0;
  }
  .card-grid {
    display: grid;
    align-items: start;
    gap: 20px;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    padding-bottom: 30px;
  }
  table {
    display: block;
    min-width: 600px;
    width: 100%;
    border-collapse: collapse;
  }
  thead {
    display: block;
  }
  thead tr,
  .table-row {
    display: grid;
    grid-template-columns: minmax(200px, 3fr) repeat(3, minmax(90px, 1fr));
  }
  th,
  td {
    min-width: 0;
    text-align: left;
    padding: 12px;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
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
    .card-grid {
      gap: 14px;
      padding-bottom: 22px;
    }
    .row {
      gap: 8px;
      padding: 10px 2px;
    }
  }
</style>
