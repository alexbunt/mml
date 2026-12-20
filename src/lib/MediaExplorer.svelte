<script lang="ts">
  import {
    Film,
    Tv,
    Heart,
    Star,
    Search,
    SlidersHorizontal,
    Grid2X2,
    List,
    Plus,
    ChevronUp,
    ChevronDown,
    X,
    RotateCcw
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
  import { groupLibrary } from './tracking';
  import ExplorerCatalogPicker from './ExplorerCatalogPicker.svelte';
  import ExplorerFilterGroupEditor from './ExplorerFilterGroup.svelte';
  import ExplorerFields from './ExplorerFields.svelte';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import { selectedPreset, type ExplorerPresets } from './explorer-presets.svelte';
  import {
    defaultExplorerConfig,
    queryExplorer,
    type ExplorerContext,
    type ExplorerField,
    type ExplorerFilterGroup,
    type ExplorerSortRule
  } from './explorer';
  import type { ExplorerController } from './explorer-store.svelte';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    context,
    controller,
    presets,
    fieldPreferences,
    openPresets,
    favourites = false,
    pending = false,
    sorts = $bindable<ExplorerSortRule[]>(defaultExplorerConfig().sorts),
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
    presets?: ExplorerPresets;
    fieldPreferences?: ExplorerFieldPreferences;
    openPresets?: (
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
    favourites?: boolean;
    pending?: boolean;
    sorts?: ExplorerSortRule[];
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
  let localQuery = $state('');
  let localFilter = $state.raw(defaultExplorerConfig(null).filter);
  let filters = $state(false);
  let fieldsOpen = $state(false);
  let managePresetsButton = $state<HTMLButtonElement>();
  let viewport: HTMLDivElement;
  let viewportWidth = $state(0);
  const query = $derived(controller ? controller.working.search : localQuery);
  const presetList = $derived(presets?.state?.presets ?? []);
  const activePreset = $derived(
    controller && presets?.state
      ? selectedPreset(presets.state, controller.working.appliedPresetId)
      : undefined
  );
  const presetBusy = $derived(Boolean(presets?.pending || presets?.retryable));
  const isEnabled = (field: ExplorerField) => fieldPreferences?.isEnabled(field) ?? true;
  const sortableFields = $derived(
    context.fields.filter((field) => field.sortable && isEnabled(field))
  );
  const tableFields = $derived.by(() => {
    const visible = context.fields.filter((field) =>
      fieldPreferences ? isEnabled(field) : field.present
    );
    const rank = (field: ExplorerField) => (field.id === 'title' ? 0 : field.quick ? 1 : 2);
    return visible.sort((a, b) => rank(a) - rank(b));
  });
  const activeFilter = $derived(controller?.working.filter ?? localFilter);
  const activeSorts = $derived(controller?.working.sorts ?? sorts);
  const canReset = $derived(
    controller
      ? controller.changedFromPreset
      : !!(localQuery || localFilter.children.length || localFilter.op !== 'all')
  );
  const quickFields = $derived(context.fields.filter((field) => field.quick && isEnabled(field)));
  function quickRules(field: ExplorerField) {
    return activeFilter.children.filter(
      (node) =>
        node.kind === 'predicate' &&
        node.fieldId === field.id &&
        node.operator === field.operators[0].id
    );
  }
  function defaultSort(field: ExplorerField): ExplorerSortRule {
    return {
      fieldId: field.id,
      direction: field.type === 'string' ? 'asc' : 'desc',
      missing: 'last'
    };
  }
  const isGrid = $derived(controller ? controller.working.layout === 'cards' : grid);
  const viewAction = $derived(isGrid ? 'Switch to list view' : 'Switch to card view');
  const rollups = $derived(context.rollups);
  const source = $derived(
    favourites ? context.active.filter((item) => item.tracking.favourite) : context.active
  );
  const scopeIds = $derived(favourites ? new Set(source.map((item) => item.entry.id)) : undefined);
  const trackedIds = $derived(new Set(context.active.map((item) => item.entry.id)));
  function itemStatus(item: LibraryEntry) {
    return trackedIds.has(item.entry.id) ? displayStatus(item) : 'Untracked';
  }
  const term = $derived(query.trim().toLowerCase());
  const groupingFilters = $derived(
    activeFilter.op === 'all'
      ? activeFilter.children.filter(
          (node) =>
            node.kind !== 'predicate' || (node.fieldId !== 'format' && node.fieldId !== 'tracked')
        )
      : [activeFilter]
  );
  const filtering = $derived(!!(term || groupingFilters.length));
  const onlyRollupStatus = $derived(
    !term &&
      groupingFilters.length === 1 &&
      groupingFilters[0].kind === 'predicate' &&
      groupingFilters[0].fieldId === 'status' &&
      groupingFilters[0].operator === 'eq' &&
      (groupingFilters[0].value === 'caught-up' || groupingFilters[0].value === 'in-progress')
  );
  const result = $derived(
    queryExplorer({
      context,
      scopeIds,
      filters: {
        term,
        filter: activeFilter,
        sorts: activeSorts,
        selectedIds: controller?.working.selectedIds ?? null
      },
      library: !favourites
    })
  );
  const hasNonMovies = $derived(
    (result.matches.length ? result.matches : source).some(({ entry }) => entry.format !== 'movie')
  );
  const filtered = $derived(
    result.matches.map(({ entry, tracking }) => (tracking ? { entry, tracking } : draftFor(entry)))
  );
  const groups = $derived(groupLibrary(filtered, context.catalog, context.aliases));
  function expandsTvParts(root: CatalogEntry, items: readonly LibraryEntry[]): boolean {
    return (
      items.some(({ entry }) => entry.id !== root.id) &&
      (Boolean(controller?.working.selectedIds) ||
        (filtering &&
          !(
            onlyRollupStatus &&
            (groupingFilters[0].kind === 'predicate' && groupingFilters[0].value === 'caught-up'
              ? true
              : !items.some(
                  ({ entry, tracking }) => entry.id !== root.id && tracking.status === 'in-progress'
                ))
          ) &&
          items.some(({ entry }) => entry.format === 'season' || entry.format === 'episode')))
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
  const columns = $derived<ColumnDef<ResultRow>[]>(
    tableFields.map((field) => ({ id: field.id, header: field.label }))
  );
  let tableState = $state.raw<TableState>({} as TableState);
  const table = createTable<ResultRow>({
    data: [],
    columns: [],
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => (row.expanded ? row.items[0].entry.id : row.root.id),
    state: {} as TableState,
    onStateChange: (updater) => (tableState = functionalUpdate(updater, tableState)),
    renderFallbackValue: null
  });
  tableState = table.initialState;
  const rows = $derived.by(() => {
    table.setOptions((options) => ({ ...options, columns, data: resultRows, state: tableState }));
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
  function hasTrackedChildren(row: ResultRow) {
    return (
      !row.favourite &&
      !row.expanded &&
      !trackedRoot(row) &&
      row.items.some((item) => item.entry.id !== row.root.id && trackedIds.has(item.entry.id))
    );
  }
  function fieldValue(field: ExplorerField, row: ResultRow, item: LibraryEntry | undefined) {
    const entry = item?.entry ?? row.root;
    const tracking = item && trackedIds.has(entry.id) ? item.tracking : null;
    const value = field.getValue({
      entry,
      tracking,
      rollups: context.rollups,
      childRollupStatus: context.childRollupStatus,
      library: !favourites
    });
    if (value === null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
    return (
      field.options?.find((option) => option.value === value)?.label ??
      `${value}${field.unit ?? ''}`
    );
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
  function updateFilter(filter: ExplorerFilterGroup) {
    if (controller) controller.updateWorking({ filter }, { immediate: true });
    else localFilter = filter;
  }
  function setQuick(field: ExplorerField, value: string) {
    const [existing] = quickRules(field);
    const children = [...activeFilter.children];
    const index = existing ? children.indexOf(existing) : children.length;
    if (value) {
      children[index] = {
        kind: 'predicate',
        fieldId: field.id,
        operator: field.operators[0].id,
        value: field.type === 'boolean' ? value === 'true' : value
      };
    } else children.splice(index, 1);
    updateFilter({ ...activeFilter, children });
  }
  function updateSorts(next: ExplorerSortRule[]) {
    if (controller) controller.updateWorking({ sorts: next }, { immediate: true });
    else sorts = next;
  }
  function moveSort(index: number, offset: number) {
    const sorts = [...activeSorts];
    const target = index + offset;
    if (target < 0 || target >= sorts.length) return;
    [sorts[index], sorts[target]] = [sorts[target], sorts[index]];
    updateSorts(sorts);
  }
  function setLayout(cards: boolean) {
    if (controller)
      controller.updateWorking({ layout: cards ? 'cards' : 'table' }, { immediate: true });
    else grid = cards;
  }
  async function reset() {
    if (controller) {
      if (!(await controller.resetFilters())) return;
    } else {
      localQuery = '';
      localFilter = defaultExplorerConfig(null).filter;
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

{#snippet itemLabel(item: LibraryEntry, title = item.entry.title, part = '', grouped = false)}
  <div class="grow min-w-0">
    <h3 class={part ? 'wrap-anywhere' : 'truncate'}>{title}</h3>
    <p>
      {#if part}{part} ·
      {/if}
      {#if item.entry.format === 'series' && !seriesWithNonTvParts.has(item.entry.id)}TV ·
      {/if}{item.entry.year ? item.entry.year + ' · ' : ''}{grouped
        ? displayStatus(item)
        : itemStatus(item)}
    </p>
    {#if item.entry.format === 'series' && rollups.has(item.entry.id) && (grouped || trackedIds.has(item.entry.id) || (rollups.get(item.entry.id)?.watched ?? 0) > 0)}
      {@const rollup = rollups.get(item.entry.id)!}
      <p>
        {rollup.watched} / {rollup.total} episodes watched{rollup.complete
          ? ''
          : ' · Incomplete episode data'}
      </p>
      {#if (grouped || trackedIds.has(item.entry.id)) && rollup.next && identifiableNext(item.entry, rollup.next)}<p>
          Next: {partLabel(rollup.next)} · {rollup.next.title}
        </p>{/if}
    {/if}
  </div>
  {#if trackedIds.has(item.entry.id) && (item.tracking.favourite || item.tracking.rating)}
    <div class="marks">
      {#if item.tracking.favourite}<Heart size={15} fill="var(--red)" color="var(--red)" />{/if}
      {#if item.tracking.rating}<Star size={14} color="#f9e2af" fill="#f9e2af" />{item.tracking
          .rating}{/if}
    </div>
  {/if}
{/snippet}

{#snippet itemCard(item: LibraryEntry, grouped = false)}
  {#if isEditableEntry(item.entry)}
    <button class={isGrid ? 'card' : 'row'} onclick={() => openEditor(item)}>
      {@render poster(item.entry)}
      {@render itemLabel(item, item.entry.title, '', grouped)}
    </button>
  {:else}
    <div class={isGrid ? 'card' : 'row'}>
      {@render poster(item.entry)}
      {@render itemLabel(item, item.entry.title, '', grouped)}
    </div>
  {/if}
{/snippet}

{#if controller?.error}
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
    type="button"
    class={['secondary', { selected: filters || canReset }]}
    aria-expanded={filters}
    onclick={() => (filters = !filters)}
  >
    <SlidersHorizontal size={16} aria-hidden="true" />Filters{#if canReset}<span
        class="filter-dot"
        aria-hidden="true"
      ></span>{/if}
  </button>
  {#if fieldPreferences}
    <button
      type="button"
      class="secondary"
      aria-expanded={fieldsOpen}
      onclick={() => (fieldsOpen = !fieldsOpen)}
    >
      Fields
    </button>
  {/if}
  <button
    type="button"
    class="secondary"
    aria-label={viewAction}
    title={viewAction}
    onclick={() => setLayout(!isGrid)}
  >
    <span class="view-icon" aria-hidden="true">
      <span class={{ current: isGrid }}><Grid2X2 size={18} /></span>
      <span class={{ current: !isGrid }}><List size={18} /></span>
    </span>
  </button>
</div>
{#if fieldsOpen && fieldPreferences}
  <ExplorerFields fields={context.fields} preferences={fieldPreferences} />
{/if}
{#if filters}
  <div class="filter-panel">
    {#if controller}
      <div class="filter-section">
        <span class="section-label" aria-hidden="true">Preset</span>
        <div class="quick-bar">
          <select
            aria-label="Preset"
            value={activePreset?.id ?? ''}
            disabled={!presetList.length}
            onchange={(event) => {
              const next = presetList.find((preset) => preset.id === event.currentTarget.value);
              if (next) controller.applyPreset(next);
            }}
          >
            {#if !presetList.length}
              <option value="">{presets?.loading ? 'Loading presets…' : 'No presets'}</option>
            {:else}
              {#each presetList as preset (preset.id)}
                <option value={preset.id}>
                  {preset.title}{preset.id === activePreset?.id && controller.changedFromPreset
                    ? ' (modified)'
                    : ''}
                </option>
              {/each}
            {/if}
          </select>
          {#if controller.changedFromPreset}
            {#if activePreset}
              <button
                type="button"
                class="chip-btn"
                disabled={presetBusy}
                onclick={(event) =>
                  openPresets?.(
                    { kind: 'overwrite', id: activePreset.id },
                    event.currentTarget,
                    managePresetsButton
                  )}
              >
                Update
              </button>
            {/if}
            <button
              type="button"
              class="chip-btn"
              disabled={presetBusy}
              onclick={(event) =>
                openPresets?.({ kind: 'new' }, event.currentTarget, managePresetsButton)}
            >
              Save as…
            </button>
          {/if}
          <button
            type="button"
            class="chip-btn"
            bind:this={managePresetsButton}
            onclick={(event) => openPresets?.({ kind: 'manage' }, event.currentTarget)}
          >
            Manage…
          </button>
          {#if canReset}
            <button type="button" class="reset-btn" onclick={reset} disabled={controller.resetting}>
              <RotateCcw size={13} aria-hidden="true" />{controller.resetting
                ? 'Resetting…'
                : 'Reset'}
            </button>
          {/if}
        </div>
      </div>
      {#if controller.resetError}<p role="alert">{controller.resetError}</p>{/if}
      <div class="filter-section divided">
        <span class="section-label" aria-hidden="true">Entries</span>
        <ExplorerCatalogPicker
          {context}
          selectedIds={controller.working.selectedIds}
          {partContext}
          onchange={(selectedIds) => controller.updateWorking({ selectedIds }, { immediate: true })}
        />
      </div>
    {/if}
    <div class={['filter-section', { divided: !!controller }]}>
      <span class="section-label" aria-hidden="true">Quick</span>
      <div class="quick-bar">
        {#each quickFields as field (field.id)}
          {@const rules = quickRules(field)}
          {@const rule = rules[0]}
          {@const disabled = activeFilter.op !== 'all' || rules.length > 1}
          {@const value = !disabled && rule?.kind === 'predicate' ? String(rule.value) : ''}
          <select
            aria-label="Filter by {field.label.toLowerCase()}"
            {value}
            {disabled}
            onchange={(event) => setQuick(field, event.currentTarget.value)}
          >
            <option value="">{field.label}: All</option>
            {#if value && !field.quick?.some((option) => option.value === value)}
              <option {value}>{value}</option>
            {/if}
            {#each field.quick ?? [] as option (option.value)}
              <option value={option.value}>{field.label}: {option.label}</option>
            {/each}
          </select>
        {/each}
        {#if !controller && canReset}
          <button type="button" class="reset-btn" onclick={reset}>
            <RotateCcw size={13} aria-hidden="true" />Reset
          </button>
        {/if}
      </div>
    </div>
    <div class="filter-section divided">
      <span class="section-label" aria-hidden="true">Rules</span>
      <ExplorerFilterGroupEditor
        group={activeFilter}
        fields={context.fields}
        {isEnabled}
        onchange={updateFilter}
      />
    </div>
    <fieldset class="sort-fieldset divided">
      <legend class="sr-only">Sort order</legend>
      <div class="filter-section">
        <span class="section-label" aria-hidden="true">Sort</span>
        <div class="sort-list">
          {#each activeSorts as rule, index (index)}
            {@const field = context.fields.find(
              (item) => item.id === rule.fieldId && item.sortable
            )}
            <div class="sort-item">
              {#if !field}<p role="alert" class="rule-error">
                  This sort cannot be applied: unknown or unsortable field {rule.fieldId}.
                </p>{/if}
              <div class="sort-rule">
                <select
                  aria-label="Sort field"
                  value={rule.fieldId}
                  onchange={(event) => {
                    const next = sortableFields.find(
                      (item) => item.id === event.currentTarget.value
                    );
                    if (next)
                      updateSorts(
                        activeSorts.map((item, i) =>
                          i === index ? { ...defaultSort(next), missing: item.missing } : item
                        )
                      );
                  }}
                >
                  {#if !field}<option value={rule.fieldId}>
                      Unknown field: {rule.fieldId}
                    </option>{/if}
                  {#if field && !isEnabled(field)}<option value={field.id}>
                      {field.label} (hidden)
                    </option>{/if}
                  {#each sortableFields as item (item.id)}<option value={item.id}>
                      {item.label}
                    </option>{/each}
                </select>
                <select
                  aria-label="Direction"
                  value={rule.direction}
                  onchange={(event) =>
                    updateSorts(
                      activeSorts.map((item, i) =>
                        i === index
                          ? { ...item, direction: event.currentTarget.value as 'asc' | 'desc' }
                          : item
                      )
                    )}
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
                <select
                  aria-label="Missing values"
                  value={rule.missing}
                  onchange={(event) =>
                    updateSorts(
                      activeSorts.map((item, i) =>
                        i === index
                          ? { ...item, missing: event.currentTarget.value as 'first' | 'last' }
                          : item
                      )
                    )}
                >
                  <option value="first">Missing first</option>
                  <option value="last">Missing last</option>
                </select>
                <div class="row-actions">
                  <button
                    type="button"
                    class="icon-btn"
                    disabled={index === 0}
                    onclick={() => moveSort(index, -1)}
                    aria-label="Move sort {index + 1} up"
                    title="Move up"
                  >
                    <ChevronUp size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn"
                    disabled={index === activeSorts.length - 1}
                    onclick={() => moveSort(index, 1)}
                    aria-label="Move sort {index + 1} down"
                    title="Move down"
                  >
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    class="icon-btn remove"
                    onclick={() => updateSorts(activeSorts.filter((_, i) => i !== index))}
                    aria-label="Remove sort {index + 1}"
                    title="Remove sort"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                </div>
                {#if index === 0}
                  <button
                    type="button"
                    class="chip-btn push-end"
                    disabled={activeSorts.length >= 20 || !sortableFields.length}
                    onclick={() => updateSorts([...activeSorts, defaultSort(sortableFields[0])])}
                  >
                    <Plus size={14} aria-hidden="true" />Add sort
                  </button>
                {/if}
              </div>
            </div>
          {:else}
            <div class="sort-rule">
              <span class="empty-hint">Default order</span>
              <button
                type="button"
                class="chip-btn push-end"
                disabled={!sortableFields.length}
                onclick={() => updateSorts([...activeSorts, defaultSort(sortableFields[0])])}
              >
                <Plus size={14} aria-hidden="true" />Add sort
              </button>
            </div>
          {/each}
        </div>
      </div>
    </fieldset>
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
          : `${item.entry.title} · ${partLabel(item.entry)} · ${itemStatus(item)}`}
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
      {@render itemCard(trackedRoot(result) ?? draftFor(root), hasTrackedChildren(result))}
      {#if (trackedIds.has(root.id) || hasTrackedChildren(result)) && rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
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
        {#if isEditableEntry(item.entry)}
          <button class="row" onclick={() => openEditor(item)}>
            {@render itemLabel(
              item,
              item.entry.format !== root.format
                ? item.entry.title
                : root.format === 'season'
                  ? 'Season'
                  : 'Series'
            )}
          </button>
        {:else}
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
        {/if}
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
            <span>{trackedIds.has(child.entry.id) ? progress(child) : '—'}</span>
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
            <span>{trackedIds.has(child.entry.id) ? progress(child) : '—'}</span>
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
    {#if !favourite && !expanded && root.format === 'series' && (trackedIds.has(root.id) || hasTrackedChildren(result)) && rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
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
      <button
        class="link"
        onclick={() => {
          setQuery('');
          updateFilter({ kind: 'group', op: 'all', children: [] });
        }}
      >
        Clear search and filters
      </button>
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
    <table
      role="table"
      aria-rowcount={rows.length + 1}
      style:--field-count={Math.max(0, tableFields.length - 1)}
    >
      <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
      <thead role="rowgroup">
        <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
        <tr role="row" aria-rowindex="1">
          {#each tableFields as field (field.id)}
            <th role="columnheader" scope="col">{field.label}</th>
          {/each}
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
              {#each tableFields as field (field.id)}
                <td role="cell">
                  {#if field.id === 'title'}
                    {@render tableTitle(row.original)}
                  {:else if field.id === 'status'}
                    {item
                      ? itemStatus(item)
                      : row.original.root.format === 'series' && hasTrackedChildren(row.original)
                        ? displayStatus(draftFor(row.original.root))
                        : trackedIds.has(row.original.root.id)
                          ? '—'
                          : 'Untracked'}
                  {:else}
                    {@const value = fieldValue(field, row.original, item)}
                    <span class="cell-value" title={value}>{value}</span>
                  {/if}
                </td>
              {/each}
            </tr>
          {/if}
        {/each}
      </tbody>
    </table>
  {/if}
</div>

<style>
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
  .filter-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 16px;
  }
  .search {
    position: relative;
    margin-right: auto;
    width: min(380px, 100%);
  }
  .search :global(svg) {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    left: 14px;
    color: var(--muted);
    pointer-events: none;
  }
  .search input {
    min-height: 40px;
    padding: 8px 13px 8px 42px;
  }
  .filter-panel {
    display: grid;
    gap: 10px;
    padding: 12px 14px;
    margin-bottom: 18px;
    border-radius: 12px;
    background: var(--base);
    border: 1px solid var(--line);
  }
  .filter-section {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    align-items: start;
    gap: 8px 12px;
  }
  .section-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
    line-height: 32px;
  }
  .quick-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .sort-fieldset {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .divided {
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }
  .sort-list {
    display: grid;
    gap: 8px;
    min-width: 0;
  }
  .sort-item {
    min-width: 0;
  }
  .sort-rule {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .rule-error {
    margin-bottom: 4px;
    font-size: 12.5px;
  }
  .empty-hint {
    font-size: 13px;
    color: var(--muted);
    line-height: 32px;
  }
  .filter-panel select {
    max-width: 100%;
    width: auto;
    min-height: 32px;
    padding: 4px 10px;
    font-size: 13px;
    line-height: 1.35;
    border-radius: 7px;
    background: var(--panel);
    border-color: var(--line);
  }
  .filter-panel select:hover:not(:disabled) {
    border-color: #45475a;
  }
  .filter-panel select:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .row-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .push-end {
    margin-left: auto;
  }
  .chip-btn {
    min-height: 30px;
    padding: 4px 10px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
  }
  .chip-btn:hover:enabled {
    background: #45475a;
  }
  .reset-btn {
    margin-left: auto;
    min-height: 30px;
    padding: 4px 9px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    color: var(--muted);
    background: transparent;
  }
  .reset-btn:hover:enabled {
    color: var(--text);
    background: var(--surface);
  }
  .icon-btn {
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: var(--muted);
    background: transparent;
    flex-shrink: 0;
  }
  .icon-btn:hover:enabled {
    background: var(--surface);
    color: var(--text);
  }
  .icon-btn.remove:hover:enabled {
    color: var(--red);
    background: #f38ba818;
  }
  .view-icon {
    display: grid;
  }
  .view-icon > span {
    grid-area: 1 / 1;
    opacity: 0;
    transform: translateY(4px) scale(0.75);
  }
  .view-icon > .current {
    opacity: 1;
    transform: none;
  }
  @media (prefers-reduced-motion: no-preference) {
    .filter-panel {
      animation: panel-enter 140ms ease-out;
    }
    .view-icon > span {
      transition:
        opacity 160ms ease,
        transform 160ms ease;
    }
  }
  @keyframes panel-enter {
    from {
      opacity: 0;
      translate: 0 -3px;
    }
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
    --field-width: 128px;
    min-width: calc(200px + var(--field-count) * var(--field-width));
    width: 100%;
    border-collapse: collapse;
  }
  thead {
    display: block;
  }
  thead tr,
  .table-row {
    display: grid;
    grid-template-columns: minmax(200px, 2fr) repeat(
        var(--field-count),
        minmax(var(--field-width), 1fr)
      );
  }
  th,
  td {
    min-width: 0;
    text-align: left;
    padding: 12px;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  .cell-value {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  th:first-child,
  td:first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--base);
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
  @media (max-width: 640px) {
    .filter-section {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .section-label {
      line-height: 1.2;
    }
    .push-end,
    .reset-btn {
      margin-left: 0;
    }
  }
  @media (max-width: 600px) {
    .filter-panel select {
      font-size: 16px;
    }
  }
</style>
