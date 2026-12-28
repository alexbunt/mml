<script lang="ts">
  import {
    Film,
    Tv,
    Heart,
    Star,
    SlidersHorizontal,
    Palette,
    Grid2X2,
    List,
    Plus,
    ChevronUp,
    ChevronDown,
    ChevronRight,
    Ellipsis,
    LoaderCircle,
    RotateCcw,
    X
  } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import { flushSync, onDestroy, tick, untrack } from 'svelte';
  import { constructTable, tableFeatures, type ColumnDef } from '@tanstack/table-core';
  import { storeReactivityBindings } from '@tanstack/table-core/store-reactivity-bindings';
  import { createVirtualizer, defaultRangeExtractor } from '@tanstack/svelte-virtual';
  import type { CatalogEntry } from './catalog';
  import type { SeriesEntry, EpisodeEntry } from './tv';
  import type { LibraryEntry, Tracking } from './tracking';
  import { groupLibrary } from './tracking';
  import ExplorerCatalogPicker from './ExplorerCatalogPicker.svelte';
  import ExplorerFilterGroupEditor from './ExplorerFilterGroup.svelte';
  import ExplorerFields from './ExplorerFields.svelte';
  import ExplorerCardSettings from './ExplorerCardSettings.svelte';
  import ExplorerSearchInput from './ExplorerSearchInput.svelte';
  import ExplorerStatusBar from './ExplorerStatusBar.svelte';
  import InlineEditor from './InlineEditor.svelte';
  import TagChip from './TagChip.svelte';
  import {
    flipSortDirection,
    removeFilterChip,
    removeSortRule,
    reorderSorts
  } from './explorer-status';
  import type { Library } from './library.svelte';
  import {
    customFieldApplies,
    customFieldValueSchema,
    type CustomFieldDefinition,
    type CustomFieldValue
  } from './custom-fields';
  import { currencyAffix, formatCurrencyValue } from './iso-currency';
  import ExplorerPresetBar from './ExplorerPresetBar.svelte';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import type { ExplorerPresets } from './explorer-presets.svelte';
  import {
    queryExplorer,
    validateExplorerFilter,
    type ExplorerContext,
    type ExplorerDisplayConfig,
    type ExplorerField,
    type ExplorerFilterGroup,
    type ExplorerFilterPredicate,
    type ExplorerGroupRule,
    type ExplorerPresetKind,
    type ExplorerQueryConfig,
    type ExplorerSortRule
  } from './explorer';
  import { mergeQuickFilterPredicates, parseQuickFilter } from './explorer-quick-filter';
  import type { ExplorerController } from './explorer-store.svelte';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    context,
    controller,
    library,
    filterPresets,
    displayPresets,
    fieldPreferences,
    openPresets,
    pending = false,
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
    controller: ExplorerController;
    library: Library;
    filterPresets: ExplorerPresets<'filter'>;
    displayPresets: ExplorerPresets<'display'>;
    fieldPreferences?: ExplorerFieldPreferences;
    openPresets: (
      presetKind: ExplorerPresetKind,
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
    pending?: boolean;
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
  type InlineField =
    'status' | 'rating' | 'favourite' | 'progress' | 'priority' | 'tags' | 'history' | 'notes';
  type EditorField = Exclude<InlineField, 'favourite' | 'rating'>;
  type RevertEntry = {
    entry: CatalogEntry;
    previous: Tracking;
    timer: ReturnType<typeof setTimeout>;
  };
  let editingCell = $state.raw<{
    rowId: string;
    fieldId: string;
    rowIndex?: number;
    openPicker?: boolean;
  }>();
  let reverts = $state.raw<Record<string, RevertEntry>>({});
  let cellBusy = $state.raw<Record<string, boolean>>({});
  let cellErrors = $state.raw<Record<string, string>>({});
  let hoverRating = $state.raw<{ key: string; score: number }>();
  type CustomDraft = {
    entry: CatalogEntry;
    fieldId: string;
    fieldLabel: string;
    value: CustomFieldValue;
    definitionVersion: number;
    expectedVersion: number | null;
    operationId: string;
    error?: string;
    conflict?: boolean;
    conflictReady?: boolean;
    busy?: boolean;
  };
  let customDrafts = $state<Record<string, CustomDraft>>({});
  function customKey(entryId: string, fieldId: string) {
    return `${entryId}:${fieldId}`;
  }
  function customRecord(entryId: string, fieldId: string) {
    return library.customValueRecords.find(
      (record) => record.entryId === entryId && record.fieldId === fieldId
    );
  }
  function editCustom(
    entry: CatalogEntry,
    definition: CustomFieldDefinition,
    rowId: string,
    rowIndex?: number
  ) {
    const key = customKey(entry.id, definition.id);
    if (!customDrafts[key]) {
      const record = customRecord(entry.id, definition.id);
      customDrafts[key] = {
        entry,
        fieldId: definition.id,
        fieldLabel: definition.label,
        value: structuredClone(record?.value ?? null),
        definitionVersion: definition.version,
        expectedVersion: record?.version ?? null,
        operationId: crypto.randomUUID()
      };
    }
    editingCell = { rowId, fieldId: `custom.${definition.id}`, rowIndex };
  }
  function changeCustom(draft: CustomDraft, value: CustomFieldValue) {
    draft.value = value;
    if (draft.error && !draft.conflict) {
      draft.operationId = crypto.randomUUID();
      draft.error = undefined;
    }
  }
  async function refreshCustomConflict(draft: CustomDraft) {
    draft.conflictReady = false;
    await library.refresh(false);
    draft.conflictReady = !library.stale && !library.syncing;
  }
  function customValueLabel(
    definition: CustomFieldDefinition,
    value: CustomFieldValue | undefined
  ) {
    if (value == null) return 'Unset';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (definition.type === 'single-choice' || definition.type === 'multiple-choice') {
      const label = (id: string) => {
        const option = definition.options.find((item) => item.id === id);
        if (!option) return `Unknown option: ${id}`;
        return definition.options.filter((item) => item.label === option.label).length > 1
          ? `${option.label} (${id})`
          : option.label;
      };
      return Array.isArray(value) ? value.map(label).join(', ') : label(String(value));
    }
    if (definition.type === 'currency') {
      return formatCurrencyValue(String(value), definition.currency);
    }
    return String(value);
  }
  async function saveCustom(
    entry: CatalogEntry,
    definition: CustomFieldDefinition,
    overwrite = false
  ) {
    const key = customKey(entry.id, definition.id);
    const draft = customDrafts[key];
    if (!draft || draft.busy) return;
    const parsed = customFieldValueSchema(definition).safeParse(draft.value);
    if (!parsed.success) {
      draft.error = parsed.error.issues[0]?.message ?? 'Invalid value.';
      return;
    }
    if (draft.conflict) {
      if (!overwrite || !draft.conflictReady || library.stale || library.syncing) return;
      const current = library.customDefinitions.find((field) => field.id === definition.id);
      if (!current || !customFieldApplies(current, entry.format)) {
        draft.error = 'This field no longer applies to this entry.';
        return;
      }
      draft.definitionVersion = current.version;
      draft.expectedVersion = customRecord(entry.id, definition.id)?.version ?? null;
      draft.operationId = crypto.randomUUID();
      draft.conflict = false;
    }
    draft.busy = true;
    draft.error = undefined;
    try {
      const response = await library.request('custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: draft.operationId,
          kind: 'set-value',
          entryId: entry.id,
          fieldId: definition.id,
          definitionVersion: draft.definitionVersion,
          expectedVersion: draft.expectedVersion,
          value: parsed.data
        })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        draft.error = data?.message || 'Could not save custom field.';
        if (response.status === 409) {
          draft.conflict = true;
          await refreshCustomConflict(draft);
          draft.error += !draft.conflictReady
            ? ' Could not load the current value. Refresh before resolving.'
            : ' Review the current value before resolving.';
        }
        return;
      }
      delete customDrafts[key];
      closeCell();
      await library.refresh(false);
    } catch (error) {
      draft.error = error instanceof Error ? error.message : 'Could not save custom field.';
    } finally {
      if (customDrafts[key]) customDrafts[key].busy = false;
    }
  }
  onDestroy(() => {
    for (const entry of Object.values(reverts)) clearTimeout(entry.timer);
  });
  function inlineField(id: string): InlineField | undefined {
    if (id === 'status' || id === 'rating' || id === 'favourite' || id === 'priority') return id;
    if (id === 'tag') return 'tags';
    if (id === 'tracking.notes') return 'notes';
    if (id.startsWith('tracking.history.')) return 'history';
    if (id.startsWith('tracking.progress.') && id !== 'tracking.progress.format') return 'progress';
    return undefined;
  }
  function cellKey(entryId: string, field: InlineField) {
    return `${library.canonicalIdOf(entryId.toLowerCase())}:${field}`;
  }
  function clearRevert(key: string) {
    const existing = reverts[key];
    if (!existing) return;
    clearTimeout(existing.timer);
    const next = { ...reverts };
    delete next[key];
    reverts = next;
  }
  function scheduleRevert(entry: CatalogEntry, field: InlineField, previous: Tracking) {
    const key = cellKey(entry.id, field);
    clearRevert(key);
    const timer = setTimeout(() => clearRevert(key), 6000);
    reverts = { ...reverts, [key]: { entry, previous: structuredClone(previous), timer } };
  }
  async function saveDirectField(
    entry: CatalogEntry,
    field: 'favourite' | 'rating',
    nextValue: boolean | number | null
  ) {
    const canonicalId = library.canonicalIdOf(entry.id);
    const key = cellKey(canonicalId, field);
    if (cellBusy[key]) return;
    const record = library.recordFor(canonicalId);
    const base = structuredClone(
      library.draftFor(entry, record?.tracking.deleted ?? false).tracking
    );
    const tracked = Boolean(record && !record.tracking.deleted);
    if (base[field] === nextValue) return;
    const targetEntry = library.catalog.find((candidate) => candidate.id === canonicalId) ?? {
      ...entry,
      id: canonicalId
    };
    const next = structuredClone(base);
    if (field === 'favourite') next.favourite = nextValue as boolean;
    else next.rating = nextValue as number | null;
    const isPart = targetEntry.format === 'season' || targetEntry.format === 'episode';
    next.deleted = isPart ? base.deleted : false;

    cellBusy = { ...cellBusy, [key]: true };
    if (cellErrors[key]) {
      const nextErrors = { ...cellErrors };
      delete nextErrors[key];
      cellErrors = nextErrors;
    }
    try {
      await library.saveEntryTracking(targetEntry, next, { base, tracked });
      scheduleRevert(targetEntry, field, {
        ...base,
        deleted: record ? record.tracking.deleted : true
      });
    } catch (cause) {
      cellErrors = {
        ...cellErrors,
        [key]: cause instanceof Error ? cause.message : 'Could not save changes.'
      };
    } finally {
      const nextBusy = { ...cellBusy };
      delete nextBusy[key];
      cellBusy = nextBusy;
    }
  }
  async function revertCell(entryId: string, field: InlineField) {
    const key = cellKey(entryId, field);
    const entry = reverts[key];
    if (!entry || cellBusy[key]) return;
    const canonicalId = library.canonicalIdOf(entry.entry.id);
    const record = library.recordFor(canonicalId);
    const current = structuredClone(
      library.draftFor(entry.entry, record?.tracking.deleted ?? false).tracking
    );
    const tracked = Boolean(record && !record.tracking.deleted);
    const targetEntry =
      library.catalog.find((candidate) => candidate.id === canonicalId) ?? entry.entry;
    const restored: Tracking = {
      ...structuredClone(entry.previous),
      entryId: canonicalId,
      version: current.version
    };
    cellBusy = { ...cellBusy, [key]: true };
    try {
      await library.saveEntryTracking(targetEntry, restored, { base: current, tracked });
      clearRevert(key);
      if (cellErrors[key]) {
        const nextErrors = { ...cellErrors };
        delete nextErrors[key];
        cellErrors = nextErrors;
      }
    } catch (cause) {
      cellErrors = {
        ...cellErrors,
        [key]: cause instanceof Error ? cause.message : 'Could not revert changes.'
      };
    } finally {
      const nextBusy = { ...cellBusy };
      delete nextBusy[key];
      cellBusy = nextBusy;
    }
  }
  function columnTrack(field: ExplorerField): { min: number; track: string } {
    if (field.id === 'title') return { min: 200, track: 'minmax(200px, 2fr)' };
    const kind = inlineField(field.id);
    if (kind === 'notes') return { min: 220, track: 'minmax(220px, 1.5fr)' };
    if (kind === 'history') return { min: 216, track: 'minmax(216px, 1.4fr)' };
    if (kind === 'tags') return { min: 192, track: 'minmax(192px, 1.3fr)' };
    if (kind === 'status') return { min: 156, track: 'minmax(156px, 1.05fr)' };
    if (kind === 'rating') return { min: 156, track: 'minmax(156px, 1.05fr)' };
    if (kind === 'priority') return { min: 140, track: 'minmax(140px, 0.9fr)' };
    if (kind === 'progress') return { min: 156, track: 'minmax(156px, 1fr)' };
    if (kind === 'favourite') return { min: 96, track: 'minmax(96px, 0.65fr)' };
    if (field.id === 'tracked' || field.id === 'format')
      return { min: 100, track: 'minmax(100px, 0.75fr)' };
    return { min: 128, track: 'minmax(128px, 1fr)' };
  }
  function starFill(star: number, rating: number | null): number {
    if (rating === null) return 0;
    return Math.max(0, Math.min(1, rating / 2 - (star - 1))) * 100;
  }
  function starLabel(score: number): string {
    const stars = score / 2;
    return `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  }
  function ratingCellKeyboard(event: KeyboardEvent, entry: CatalogEntry, rating: number | null) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let next: number | null | undefined;
    if (event.key >= '1' && event.key <= '5') next = Number(event.key) * 2;
    else if (event.key === '0' || event.key === 'Backspace' || event.key === 'Delete') next = null;
    if (next === undefined || next === rating) return;
    event.preventDefault();
    event.stopPropagation();
    void saveDirectField(entry, 'rating', next);
  }
  function focusCellControl(cell: HTMLElement | undefined) {
    const control =
      cell?.querySelector<HTMLElement>('button[tabindex="0"], button:not([tabindex="-1"])') ??
      cell?.querySelector<HTMLElement>('button') ??
      cell;
    control?.focus();
  }
  function closeCell(direction = 0, restoreFocus = true) {
    const current = editingCell;
    editingCell = undefined;
    if (!current || !restoreFocus) return;
    void tick().then(() => {
      const cells = Array.from(viewport.querySelectorAll<HTMLElement>('[data-inline-cell]'));
      const index = cells.findIndex(
        (cell) => cell.dataset.rowId === current.rowId && cell.dataset.fieldId === current.fieldId
      );
      if (index >= 0) {
        const target = cells[index + direction] ?? cells[index];
        focusCellControl(target);
        return;
      }
      if (current.rowIndex !== undefined && visibleRows.length) {
        const fallback = visibleRows[Math.min(current.rowIndex, visibleRows.length - 1)];
        const target = cells.find(
          (cell) => cell.dataset.rowId === fallback.id && cell.dataset.fieldId === current.fieldId
        );
        focusCellControl(target ?? viewport);
      }
    });
  }
  function navigateCell(event: KeyboardEvent, rowId: string, fieldId: string) {
    if (editingCell || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    const vertical = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!offset && !vertical) return;
    event.preventDefault();
    const rowIndex = visibleRows.findIndex((row) => row.id === rowId);
    const fieldIndex = tableFields.findIndex((field) => field.id === fieldId);
    const nextRow = visibleRows[rowIndex + vertical];
    const nextField = tableFields[fieldIndex + offset];
    if (!nextRow || !nextField) return;
    $virtualizer.scrollToIndex(virtualIndexForRow(nextRow.id));
    void tick().then(() => {
      const target = Array.from(viewport.querySelectorAll<HTMLElement>('[data-inline-cell]')).find(
        (cell) => cell.dataset.rowId === nextRow.id && cell.dataset.fieldId === nextField.id
      );
      focusCellControl(target);
    });
  }
  const id = $props.id();
  let activePanel = $state<'filters' | 'display' | null>(null);
  let viewport: HTMLDivElement;
  let viewportWidth = $state(0);
  let searchDraft = $state(untrack(() => controller.working.query.search));
  let lastSyncedSearch = untrack(() => controller.working.query.search);
  let lastController = untrack(() => controller);
  $effect(() => {
    const currentController = controller;
    const currentSearch = currentController.working.query.search;
    if (currentController !== lastController || currentSearch !== lastSyncedSearch) {
      lastController = currentController;
      lastSyncedSearch = currentSearch;
      searchDraft = currentSearch;
    }
  });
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
  const tableColumns = $derived(tableFields.map(columnTrack));
  const tableGridTemplate = $derived(tableColumns.map((col) => col.track).join(' '));
  const tableMinWidth = $derived(tableColumns.reduce((sum, col) => sum + col.min, 0));
  const activeFilter = $derived(controller.working.query.filter);
  const activeSorts = $derived(controller.working.query.sorts);
  const activeGroups = $derived(controller.working.query.groups ?? []);
  const groupFields = $derived(context.fields.filter(isEnabled));
  const unusedGroupFields = $derived(
    groupFields.filter((field) => !activeGroups.some((rule) => rule.fieldId === field.id))
  );
  let collapsedGroups = $state<Record<string, boolean>>({});
  function updateGroups(groups: ExplorerGroupRule[]) {
    collapsedGroups = {};
    controller.updateQuery({ groups }, { immediate: true });
  }
  function defaultGroup(field: ExplorerField): ExplorerGroupRule {
    return {
      fieldId: field.id,
      direction: 'asc',
      ...(field.id === 'title' ? { bucket: 'initial' as const } : {})
    };
  }
  function moveGroup(index: number, offset: number) {
    const next = [...activeGroups];
    const target = index + offset;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    updateGroups(next);
  }
  function hasInvalidCustomOption(group: ExplorerFilterGroup): boolean {
    return group.children.some((node) => {
      if (node.kind === 'group') return hasInvalidCustomOption(node);
      const field = context.fields.find((item) => item.id === node.fieldId);
      if (field?.category !== 'custom' || !field.options) return false;
      if (typeof node.value === 'string')
        return !field.options.some((option) => option.value === node.value);
      return (
        Array.isArray(node.value) &&
        node.value.some((value) => !field.options?.some((option) => option.value === value))
      );
    });
  }
  const filtersModified = $derived(controller.changedFromFilterPreset);
  const displayModified = $derived(controller.changedFromDisplayPreset);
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
  const isGrid = $derived(controller.working.display.layout === 'cards');
  const showStatusBar = $derived(controller.working.display.statusBar);
  const moveLeadingThe = $derived(controller.working.display.moveLeadingThe);
  const cardSettings = $derived(controller.working.display.cardSettings);
  const cardLayout = $derived(cardSettings.layout);
  const isShelf = $derived(isGrid && cardLayout === 'shelf');
  const isList = $derived(isGrid && cardLayout === 'list');
  let failedPosters = $state<Record<string, boolean>>({});
  const rollups = $derived(context.rollups);
  const source = $derived(context.active);
  const trackedIds = $derived(new Set(context.active.map((item) => item.entry.id)));
  function itemStatus(item: LibraryEntry) {
    return trackedIds.has(item.entry.id) ? displayStatus(item) : 'Untracked';
  }
  const parsedSearch = $derived(parseQuickFilter(searchDraft, context.fields));
  const groupingFilters = $derived.by(() => {
    const base =
      activeFilter.op === 'all'
        ? activeFilter.children.filter(
            (node) =>
              node.kind !== 'predicate' || (node.fieldId !== 'format' && node.fieldId !== 'tracked')
          )
        : [activeFilter];
    const quick = parsedSearch.predicates.filter(
      (node) => node.fieldId !== 'format' && node.fieldId !== 'tracked'
    );
    return quick.length ? [...base, ...quick] : base;
  });
  const filtering = $derived(!!(parsedSearch.textTerm || groupingFilters.length));
  const onlyRollupStatus = $derived(
    !parsedSearch.textTerm &&
      groupingFilters.length === 1 &&
      groupingFilters[0].kind === 'predicate' &&
      groupingFilters[0].fieldId === 'status' &&
      groupingFilters[0].operator === 'eq' &&
      (groupingFilters[0].value === 'caught-up' || groupingFilters[0].value === 'in-progress')
  );
  const result = $derived(
    queryExplorer({
      context,
      moveLeadingThe,
      filters: {
        term: searchDraft,
        filter: activeFilter,
        sorts: activeSorts,
        groups: activeGroups,
        limit: activeGroups.length ? controller.working.query.limit : undefined,
        selectedIds: controller.working.query.selectedIds
      },
      library: true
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
      (Boolean(controller.working.query.selectedIds) ||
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
    expanded?: boolean;
    groupHeading?: boolean;
  };
  const resultRows = $derived.by<ResultRow[]>(() => {
    const rows: ResultRow[] = groups.flatMap(({ root, items }) =>
      expandsTvParts(root, items)
        ? items.map((item, index) => ({
            root,
            items: [item],
            expanded: true,
            groupHeading: index === 0 && !items.some(({ entry }) => entry.id === root.id)
          }))
        : [{ root, items }]
    );
    if (!isGrid && activeSorts.some((sort) => sort.fieldId.startsWith('custom.'))) {
      const ids = new Set(rows.map((row) => (row.expanded ? row.items[0].entry.id : row.root.id)));
      const ranked = queryExplorer({
        context,
        moveLeadingThe,
        scopeIds: ids,
        filters: { sorts: activeSorts },
        library: true
      }).matches;
      const rank = new Map(ranked.map((match, index) => [match.entry.id, index]));
      rows.sort(
        (a, b) =>
          (rank.get(a.expanded ? a.items[0].entry.id : a.root.id) ?? Infinity) -
          (rank.get(b.expanded ? b.items[0].entry.id : b.root.id) ?? Infinity)
      );
    }
    const limit = controller.working.query.limit;
    return limit == null || activeGroups.length ? rows : rows.slice(0, limit);
  });
  const visibleCount = $derived(activeGroups.length ? result.matches.length : resultRows.length);
  const countText = $derived(
    `${visibleCount} ${
      hasNonMovies
        ? visibleCount === 1
          ? 'entry'
          : 'entries'
        : visibleCount === 1
          ? 'movie'
          : 'movies'
    }`
  );
  let openGroups = $state<Record<string, boolean>>({});
  const explorerTableFeatures = tableFeatures({
    coreReactivityFeature: storeReactivityBindings()
  });
  const columns = $derived<ColumnDef<typeof explorerTableFeatures, ResultRow>[]>(
    tableFields.map((field) => ({ id: field.id, header: field.label }))
  );
  const table = constructTable<typeof explorerTableFeatures, ResultRow>({
    features: explorerTableFeatures,
    data: [],
    columns: [],
    getRowId: (row) => (row.expanded ? row.items[0].entry.id : row.root.id),
    renderFallbackValue: null
  });
  const rows = $derived.by(() => {
    table.setOptions((options) => ({ ...options, columns, data: resultRows }));
    return table.getRowModel().rows;
  });
  let previousRowIds: string[] = [];
  $effect.pre(() => {
    const ids = rows.map((row) => row.id);
    const previous = previousRowIds;
    previousRowIds = ids;
    untrack(() => {
      if (isGrid || !viewport) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !viewport.contains(active)) return;
      const cell = active.closest<HTMLElement>('[data-inline-cell]');
      const rowId = cell?.dataset.rowId;
      const fieldId = cell?.dataset.fieldId;
      if (!rowId || !previous.includes(rowId)) return;
      const nextIndex = ids.indexOf(rowId);
      if (nextIndex === previous.indexOf(rowId)) return;
      const destination =
        nextIndex >= 0 ? rowId : ids[Math.min(previous.indexOf(rowId), ids.length - 1)];
      void tick().then(() => {
        if (document.activeElement !== active && document.activeElement !== document.body) return;
        const currentCell = active.closest<HTMLElement>('[data-inline-cell]');
        if (
          active.isConnected &&
          currentCell?.dataset.rowId === destination &&
          currentCell.dataset.fieldId === fieldId
        )
          return;
        const target = Array.from(
          viewport.querySelectorAll<HTMLElement>('[data-inline-cell]')
        ).find((node) => node.dataset.rowId === destination && node.dataset.fieldId === fieldId);
        (target?.querySelector<HTMLElement>('button') ?? target ?? viewport).focus();
      });
    });
  });
  type GroupNode = (typeof result.resultGroups)[number];
  type GroupVirtualItem = (
    | { kind: 'heading'; group: GroupNode; depth: number; key: string }
    | { kind: 'header'; key: string }
    | { kind: 'rows'; rows: ResultRow[]; key: string }
  ) & { path: GroupNode[] };
  const groupedItems = $derived.by(() => {
    if (!activeGroups.length) return [];
    const byEntry = new Map<string, ResultRow[]>();
    const rowOrder = new Map(resultRows.map((row, index) => [row, index]));
    for (const row of resultRows) {
      for (const item of row.items) {
        const found = byEntry.get(item.entry.id);
        if (found) found.push(row);
        else byEntry.set(item.entry.id, [row]);
      }
    }
    const items: GroupVirtualItem[] = [];
    function visit(nodes: typeof result.resultGroups, path: GroupNode[]) {
      for (const group of nodes) {
        const groupPath = [...path, group];
        const depth = path.length;
        items.push({ kind: 'heading', group, depth, key: `heading:${group.key}`, path: groupPath });
        if (collapsedGroups[group.key]) continue;
        if (group.children.length) {
          visit(group.children, groupPath);
          continue;
        }
        const ids = new Set(group.matches.map((match) => match.entry.id));
        const matching = new Set<ResultRow>();
        for (const id of ids) for (const row of byEntry.get(id) ?? []) matching.add(row);
        const groupRows = Array.from(matching).sort(
          (a, b) => rowOrder.get(a)! - rowOrder.get(b)!
        ).map((row) => ({
          ...row,
          items: row.items.filter((item) => ids.has(item.entry.id))
        }));
        if (!isGrid) items.push({ kind: 'header', key: `header:${group.key}`, path: groupPath });
        const size = isGrid ? columnCount : 1;
        for (let i = 0; i < groupRows.length; i += size) {
          const chunk = groupRows.slice(i, i + size);
          const first = chunk[0];
          items.push({
            kind: 'rows',
            rows: chunk,
            key: `rows:${group.key}:${first.expanded ? first.items[0].entry.id : first.root.id}`,
            path: groupPath
          });
        }
      }
    }
    visit(result.resultGroups, []);
    return items;
  });
  const visibleRows = $derived(
    activeGroups.length
      ? groupedItems.flatMap((item) =>
          item.kind === 'rows'
            ? item.rows.map((row) => ({
                id: row.expanded ? row.items[0].entry.id : row.root.id,
                original: row
              }))
            : []
        )
      : rows
  );
  function virtualIndexForRow(id: string) {
    return activeGroups.length
      ? groupedItems.findIndex(
          (item) =>
            item.kind === 'rows' &&
            item.rows.some((row) => (row.expanded ? row.items[0].entry.id : row.root.id) === id)
        )
      : Math.floor(rows.findIndex((row) => row.id === id) / columnCount);
  }
  const columnCount = $derived(
    isShelf
      ? cardSettings.shelfRows
      : isGrid && !isList
        ? Math.max(
            1,
            Math.floor(
              (Math.max(0, viewportWidth - 8) + cardSettings.spacing) /
                (cardSettings.width + cardSettings.spacing)
            )
          )
        : 1
  );
  const virtualizer = createVirtualizer<HTMLDivElement, HTMLElement>({
    count: 0,
    getScrollElement: () => viewport,
    estimateSize: () => 320,
    overscan: 10,
    anchorTo: 'end'
  });
  const groupedItemsByKey = $derived(new Map(groupedItems.map((item) => [item.key, item])));
  type GroupVirtualNode = {
    group: GroupNode;
    children: GroupVirtualNode[];
    entries: { item: GroupVirtualItem; virtualRow: ReturnType<typeof $virtualizer.getVirtualItems>[number] }[];
  };
  const virtualGroups = $derived.by(() => {
    const roots: GroupVirtualNode[] = [];
    const nodes = new Map<string, GroupVirtualNode>();
    for (const virtualRow of $virtualizer.getVirtualItems()) {
      const item = groupedItemsByKey.get(String(virtualRow.key));
      if (!item) continue;
      let children = roots;
      let node: GroupVirtualNode | undefined;
      for (const group of item.path) {
        node = nodes.get(group.key);
        if (!node) {
          node = { group, children: [], entries: [] };
          nodes.set(group.key, node);
          children.push(node);
        }
        children = node.children;
      }
      node?.entries.push({ item, virtualRow });
    }
    return roots;
  });
  let focusedResult = $state<string>();
  let focusedGroup = $state<string>();
  $effect(() => {
    const currentRows = rows;
    const columns = columnCount;
    const grouped = activeGroups.length > 0;
    const items = groupedItems;
    const focusedIndex = focusedResult
      ? virtualIndexForRow(focusedResult)
      : grouped && focusedGroup
        ? items.findIndex((item) => item.kind === 'heading' && item.group.key === focusedGroup)
        : -1;
    const count = grouped ? items.length : Math.ceil(currentRows.length / columns);
    const cards = isGrid;
    const shelf = isShelf;
    const list = isList;
    const { width, spacing, artwork } = cardSettings;
    untrack(() => {
      $virtualizer.setOptions({
        count,
        horizontal: shelf,
        getItemKey: (index) => (grouped ? items[index].key : index),
        estimateSize: (index) =>
          grouped && items[index].kind !== 'rows'
            ? shelf ? width + spacing : 48
            : shelf
            ? width + spacing
            : cards && !list
              ? (artwork ? width * 1.5 : 0) + 80 + spacing
              : 64 + (cards ? spacing : 0),
        rangeExtractor: (range) => {
          const indexes = defaultRangeExtractor(range);
          const pinned = focusedIndex;
          if (focusedIndex >= 0 && !indexes.includes(pinned)) {
            indexes.push(pinned);
            indexes.sort((a, b) => a - b);
          }
          return indexes;
        }
      });
    });
  });
  let measurementVersion = 0;
  $effect(() => {
    void columnCount;
    void isGrid;
    const shelf = isShelf;
    void isList;
    void cardSettings.width;
    void cardSettings.spacing;
    void cardSettings.artwork;
    void viewportWidth;
    const version = ++measurementVersion;
    untrack(() => {
      $virtualizer.measure();
      void tick().then(() => {
        if (version !== measurementVersion) return;
        viewport?.querySelectorAll<HTMLElement>('.virtual-row[data-index]').forEach((node) => {
          $virtualizer.resizeItem(
            Number(node.dataset.index),
            shelf ? node.offsetWidth : node.offsetHeight
          );
        });
      });
    });
  });
  let previousColumns = 0;
  let previousCardLayout = '';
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
    const layout = cardLayout;
    if (
      cards &&
      previousColumns &&
      (columns !== previousColumns || layout !== previousCardLayout)
    ) {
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
            const index = virtualIndexForRow(pending.id);
            if (index < 0) pendingFocus = undefined;
            else $virtualizer.scrollToIndex(index);
          }
        });
      });
    } else if (!cards) {
      pendingFocus = undefined;
    }
    previousColumns = cards ? columns : 0;
    previousCardLayout = layout;
  });
  function fitResults(node: HTMLElement) {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = node.getBoundingClientRect().top;
        if (top >= 0 && top < window.innerHeight) {
          node.style.maxHeight = `${Math.max(120, Math.min(window.innerHeight * 0.7, window.innerHeight - top - 8))}px`;
        }
      });
    };
    const observer = new ResizeObserver(update);
    observer.observe(document.body);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, { passive: true });
    update();
    return {
      destroy() {
        cancelAnimationFrame(frame);
        observer.disconnect();
        window.removeEventListener('resize', update);
        window.removeEventListener('scroll', update);
      }
    };
  }
  function measureRow(node: HTMLElement) {
    $virtualizer.measureElement(node);
    return { destroy: () => $virtualizer.measureElement(null) };
  }
  function trackedRoot(row: ResultRow) {
    return row.items.find((item) => item.entry.id === row.root.id);
  }
  function hasTrackedChildren(row: ResultRow) {
    return (
      !row.expanded &&
      !trackedRoot(row) &&
      row.items.some((item) => item.entry.id !== row.root.id && trackedIds.has(item.entry.id))
    );
  }
  function fieldValue(field: ExplorerField, row: ResultRow, item: LibraryEntry | undefined) {
    const entry = item?.entry ?? row.root;
    if (field.id.startsWith('custom.')) {
      const definition = library.customDefinitions.find(
        (candidate) => `custom.${candidate.id}` === field.id
      );
      if (!definition || !customFieldApplies(definition, entry.format)) return 'Inapplicable';
      return customValueLabel(definition, customRecord(entry.id, definition.id)?.value);
    }
    const tracking = item && trackedIds.has(entry.id) ? item.tracking : null;
    const value = field.getValue({
      entry,
      tracking,
      rollups: context.rollups,
      childRollupStatus: context.childRollupStatus,
      library: true,
      ownedEditionIds: context.ownedEditionIds
    });
    if (value === null || value === '') return '—';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (Array.isArray(value)) return value.length ? value.join(', ') : '—';
    return (
      field.options?.find((option) => option.value === value)?.label ??
      (field.currency
        ? formatCurrencyValue(String(value), field.currency)
        : `${value}${field.unit ?? ''}`)
    );
  }
  function progress(item: LibraryEntry) {
    const value = item.tracking.progress;
    if ('minutes' in value) return `${value.minutes} min`;
    if ('pages' in value) return `${value.pages} pages`;
    return `${value.percentage}%`;
  }
  function setQuery(value: string) {
    controller.updateQuery({ search: value });
  }
  function handleSearchChange(nextRaw: string) {
    searchDraft = nextRaw;
    const nextText = parseQuickFilter(nextRaw, context.fields).textTerm.slice(0, 200);
    lastSyncedSearch = nextText;
    setQuery(nextText);
  }
  function handleSearchCommit(
    predicates: ExplorerFilterPredicate[],
    remainingRaw: string
  ): string | void {
    const nextFilter = mergeQuickFilterPredicates(activeFilter, predicates);
    const filterError = validateExplorerFilter(nextFilter);
    if (filterError) return filterError;
    searchDraft = remainingRaw;
    const nextText = parseQuickFilter(remainingRaw, context.fields).textTerm.slice(0, 200);
    lastSyncedSearch = nextText;
    controller.updateQuery({ search: nextText, filter: nextFilter }, { immediate: true });
  }
  function updateFilter(filter: ExplorerFilterGroup) {
    controller.updateQuery({ filter }, { immediate: true });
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
    controller.updateQuery({ sorts: next }, { immediate: true });
  }
  function moveSort(index: number, offset: number) {
    const sorts = [...activeSorts];
    const target = index + offset;
    if (target < 0 || target >= sorts.length) return;
    [sorts[index], sorts[target]] = [sorts[target], sorts[index]];
    updateSorts(sorts);
  }
  function setLayout(cards: boolean) {
    controller.updateDisplay({ layout: cards ? 'cards' : 'table' }, { immediate: true });
  }
  async function resetFilters() {
    if (!(await controller.resetFilters())) return;
    lastSyncedSearch = controller.working.query.search;
    searchDraft = controller.working.query.search;
    activePanel = null;
  }
  async function resetDisplay() {
    if (!(await controller.resetDisplay())) return;
    activePanel = null;
  }
</script>

{#snippet poster(entry: CatalogEntry)}
  {#if cardSettings.artwork}
    <div class="poster">
      {#if entry.poster && !failedPosters[entry.poster]}
        <img
          src={entry.poster}
          loading="lazy"
          alt=""
          onerror={() => {
            if (entry.poster) failedPosters[entry.poster] = true;
          }}
        />
      {:else}
        {#if entry.format === 'series'}<Tv size={26} />{:else}<Film size={26} />{/if}
        <strong>{entry.title}</strong>
      {/if}
    </div>
  {/if}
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
    <Badge
      variant="secondary"
      class="marks h-auto gap-1.5 rounded-md border-border/50 px-1.75 py-1 text-xs font-medium text-foreground"
    >
      {#if item.tracking.favourite}<Heart
          size={15}
          fill="var(--destructive)"
          color="var(--destructive)"
          aria-hidden="true"
        />{/if}
      {#if item.tracking.rating}<Star
          size={14}
          color="#f9e2af"
          fill="#f9e2af"
          aria-hidden="true"
        />{item.tracking.rating}{/if}
    </Badge>
  {/if}
{/snippet}

{#snippet itemCard(item: LibraryEntry, grouped = false)}
  {#if isEditableEntry(item.entry)}
    <button type="button" class={isList ? 'row' : 'card'} onclick={() => openEditor(item)}>
      {@render poster(item.entry)}
      {@render itemLabel(item, item.entry.title, '', grouped)}
    </button>
  {:else}
    <div class={isList ? 'row' : 'card'}>
      {@render poster(item.entry)}
      {@render itemLabel(item, item.entry.title, '', grouped)}
    </div>
  {/if}
{/snippet}

{#each Object.entries(customDrafts) as [key, draft] (key)}
  {@const definition = library.customDefinitions.find((field) => field.id === draft.fieldId)}
  {#if draft.error || !definition}
    <div role="alert" class="mb-2 grid gap-1 text-sm text-destructive">
      <span>
        {draft.entry.title} · {draft.fieldLabel}: {draft.error ?? 'This custom field was deleted.'}
      </span>
      <label>
        Unsaved draft
        <textarea
          readonly
          value={typeof draft.value === 'string' ? draft.value : JSON.stringify(draft.value)}
        ></textarea>
      </label>
      {#if draft.conflict && definition}
        {#if !draft.conflictReady || library.stale || library.syncing}
          <Button
            size="sm"
            variant="secondary"
            disabled={draft.busy || library.syncing}
            onclick={() => void refreshCustomConflict(draft)}
          >
            Refresh current value
          </Button>
        {:else}
          <span>
            Current confirmed value: {customValueLabel(
              definition,
              customRecord(draft.entry.id, draft.fieldId)?.value
            )}
          </span>
          <Button
            size="sm"
            disabled={draft.busy}
            onclick={() => void saveCustom(draft.entry, definition, true)}
          >
            Overwrite current value with draft
          </Button>
        {/if}
      {:else if definition}
        <Button
          size="sm"
          disabled={draft.busy}
          onclick={() => void saveCustom(draft.entry, definition)}
        >
          Retry draft
        </Button>
      {/if}
      <Button
        size="sm"
        variant="secondary"
        disabled={draft.busy}
        onclick={() => {
          delete customDrafts[key];
        }}
      >
        Discard draft
      </Button>
    </div>
  {/if}
{/each}
{#if activePanel !== 'filters' && hasInvalidCustomOption(activeFilter)}
  <p role="alert" class="mb-2 text-sm text-destructive">
    A filter references a deleted option. Open Filters to select a valid value.
  </p>
{/if}

{#if controller?.error}
  <Alert.Root
    variant="destructive"
    class="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3.5 py-2.5"
  >
    <Alert.Description class="text-destructive">{controller.error}</Alert.Description>
    <div class="flex flex-wrap items-center gap-1">
      {#if controller.retryable}
        <Button
          variant="link"
          size="xs"
          class="h-auto px-1"
          disabled={controller.pending}
          onclick={() => void controller.retry()}
        >
          Retry save
        </Button>
      {:else if controller.conflict}
        <Button
          variant="link"
          size="xs"
          class="h-auto px-1"
          disabled={controller.pending}
          onclick={() => void controller.applyDraft()}
        >
          Keep my draft
        </Button>
        <Button
          variant="link"
          size="xs"
          class="h-auto px-1"
          disabled={controller.pending}
          onclick={() => {
            controller.loadLatest();
            lastSyncedSearch = controller.working.query.search;
            searchDraft = controller.working.query.search;
          }}
        >
          Load latest
        </Button>
      {:else}
        <Button
          variant="link"
          size="xs"
          class="h-auto px-1"
          onclick={() => controller.dismissError()}
        >
          Dismiss
        </Button>
      {/if}
    </div>
  </Alert.Root>
{/if}

<div class="mb-4 flex flex-wrap items-start gap-2.5">
  <div
    class="mr-auto w-full min-w-0 min-[821px]:w-auto min-[821px]:max-w-[560px] min-[821px]:flex-1"
  >
    <ExplorerSearchInput
      value={searchDraft}
      fields={context.fields}
      {isEnabled}
      onchange={handleSearchChange}
      oncommit={handleSearchCommit}
    />
  </div>
  <Button
    variant="secondary"
    size="lg"
    class={[
      'h-10 gap-2 px-4 font-semibold',
      (activePanel === 'filters' || filtersModified) &&
        'bg-primary/10 text-primary hover:bg-primary/15 aria-expanded:bg-primary/10 aria-expanded:text-primary'
    ]}
    aria-expanded={activePanel === 'filters'}
    onclick={() => (activePanel = activePanel === 'filters' ? null : 'filters')}
  >
    <SlidersHorizontal size={16} aria-hidden="true" />Filters{#if filtersModified}<span
        class="filter-dot size-1.5 rounded-full bg-primary"
        aria-hidden="true"
      ></span>{/if}
  </Button>
  <Button
    variant="secondary"
    size="lg"
    class={[
      'h-10 gap-2 px-4 font-semibold',
      (activePanel === 'display' || displayModified) &&
        'bg-primary/10 text-primary hover:bg-primary/15 aria-expanded:bg-primary/10 aria-expanded:text-primary'
    ]}
    aria-expanded={activePanel === 'display'}
    onclick={() => (activePanel = activePanel === 'display' ? null : 'display')}
  >
    <Palette size={16} aria-hidden="true" />Display{#if displayModified}<span
        class="filter-dot size-1.5 rounded-full bg-primary"
        aria-hidden="true"
      ></span>{/if}
  </Button>
</div>
{#if result.groupingError}
  <p role="alert" class="mb-2 text-sm text-destructive">
    {result.groupingError} Open Filters to repair or remove the rule.
  </p>
{/if}
{#if activePanel === 'display'}
  <Card.Root
    class="filter-panel display-panel mb-4.5 grid gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 shadow-none ring-0"
    role="region"
    aria-label="Display settings"
  >
    <ExplorerPresetBar
      kind="display"
      presets={displayPresets}
      appliedPresetId={controller.working.appliedDisplayPresetId}
      changed={displayModified}
      resetting={controller.resettingDisplay}
      resetError={controller.resetDisplayError}
      onApply={(preset) =>
        controller.applyDisplayPreset(preset as { id: string; config: ExplorerDisplayConfig })}
      onReset={resetDisplay}
      onOpenDialog={(mode, trigger, fallback) => openPresets('display', mode, trigger, fallback)}
    />
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Layout</span>
      <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Layout">
        <Button
          variant="secondary"
          size="sm"
          class={[
            'h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold',
            isGrid &&
              'bg-primary/15 text-primary ring-1 ring-inset ring-primary hover:bg-primary/20'
          ]}
          aria-pressed={isGrid}
          onclick={() => setLayout(true)}
        >
          <Grid2X2 class="size-3.5" aria-hidden="true" />Cards
        </Button>
        <Button
          variant="secondary"
          size="sm"
          class={[
            'h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold',
            !isGrid &&
              'bg-primary/15 text-primary ring-1 ring-inset ring-primary hover:bg-primary/20'
          ]}
          aria-pressed={!isGrid}
          onclick={() => setLayout(false)}
        >
          <List class="size-3.5" aria-hidden="true" />Table
        </Button>
      </div>
    </div>
    {#if isGrid}
      <Separator />
      <ExplorerCardSettings
        settings={controller.working.display.cardSettings}
        onchange={(cardSettings) => controller.updateDisplay({ cardSettings }, { immediate: true })}
      />
    {/if}
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Status</span>
      <div class="flex min-h-8 items-center gap-2">
        <Checkbox
          id="{id}-status-bar"
          checked={showStatusBar}
          onCheckedChange={(checked) =>
            controller.updateDisplay({ statusBar: Boolean(checked) }, { immediate: true })}
        />
        <Label for="{id}-status-bar" class="cursor-pointer text-[13px] font-normal text-foreground">
          Show status bar
        </Label>
      </div>
    </div>
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Titles</span>
      <div class="flex min-h-8 items-center gap-2">
        <Checkbox
          id="{id}-move-leading-the"
          checked={moveLeadingThe}
          onCheckedChange={(checked) =>
            controller.updateDisplay({ moveLeadingThe: Boolean(checked) }, { immediate: true })}
        />
        <Label
          for="{id}-move-leading-the"
          class="cursor-pointer text-[13px] font-normal text-foreground"
        >
          Sort, filter, and group "The Title" as "Title, The"
        </Label>
      </div>
    </div>
    {#if fieldPreferences}
      <Separator />
      <div class="filter-section">
        <span class="section-label" aria-hidden="true">Fields</span>
        <ExplorerFields fields={context.fields} preferences={fieldPreferences} />
      </div>
    {/if}
    <!-- Downstream display sections (#98 card details & renderers,
         #99 table columns/density, #102 quick actions, #105 hierarchy, #108 formatting)
         plug in here, showing active-layout sections followed by shared sections. -->
  </Card.Root>
{/if}
{#if activePanel === 'filters'}
  <Card.Root
    class="filter-panel mb-4.5 grid gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 shadow-none ring-0"
  >
    <ExplorerPresetBar
      kind="filter"
      presets={filterPresets}
      appliedPresetId={controller.working.appliedPresetId}
      changed={filtersModified}
      resetting={controller.resetting}
      resetError={controller.resetError}
      onApply={(preset) => {
        controller.applyFilterPreset(preset as { id: string; config: ExplorerQueryConfig });
        lastSyncedSearch = controller.working.query.search;
        searchDraft = controller.working.query.search;
      }}
      onReset={resetFilters}
      onOpenDialog={(mode, trigger, fallback) => openPresets('filter', mode, trigger, fallback)}
    />
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Entries</span>
      <ExplorerCatalogPicker
        {context}
        selectedIds={controller.working.query.selectedIds}
        {partContext}
        onchange={(selectedIds) => controller.updateQuery({ selectedIds }, { immediate: true })}
      />
    </div>
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Quick</span>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        {#each quickFields as field (field.id)}
          {@const rules = quickRules(field)}
          {@const rule = rules[0]}
          {@const disabled = activeFilter.op !== 'all' || rules.length > 1}
          {@const value = !disabled && rule?.kind === 'predicate' ? String(rule.value) : ''}
          <NativeSelect
            size="sm"
            class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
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
          </NativeSelect>
        {/each}
      </div>
    </div>
    <Separator />
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Rules</span>
      <ExplorerFilterGroupEditor
        group={activeFilter}
        fields={context.fields}
        {isEnabled}
        onchange={updateFilter}
      />
    </div>
    <Separator />
    <div class="filter-section">
      <Label for="{id}-limit" class="section-label">Result limit</Label>
      <Input
        id="{id}-limit"
        type="number"
        min={1}
        step={1}
        placeholder="No limit"
        class="w-32"
        value={controller.working.query.limit ?? ''}
        oninput={(event) => {
          const input = event.currentTarget;
          if (input.validity.badInput) return;
          if (input.value === '') controller.updateQuery({ limit: undefined });
          else if (Number.isSafeInteger(input.valueAsNumber) && input.valueAsNumber > 0)
            controller.updateQuery({ limit: input.valueAsNumber });
        }}
      />
    </div>
    <Separator />
    <fieldset class="m-0 min-w-0 border-0 p-0">
      <legend class="sr-only">Sort order</legend>
      <div class="filter-section">
        <span class="section-label" aria-hidden="true">Sort</span>
        <div class="grid min-w-0 gap-2">
          {#each activeSorts as rule, index (index)}
            {@const field = context.fields.find(
              (item) => item.id === rule.fieldId && item.sortable
            )}
            <div class="min-w-0">
              {#if !field}<Alert.Root
                  variant="destructive"
                  class="mb-1 px-2.5 py-1.5 text-[12.5px]"
                >
                  <Alert.Description class="text-destructive">
                    This sort cannot be applied: unknown or unsortable field {rule.fieldId}.
                  </Alert.Description>
                </Alert.Root>{/if}
              <div class="flex flex-wrap items-center gap-1.5">
                <NativeSelect
                  size="sm"
                  class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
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
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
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
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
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
                </NativeSelect>
                <div class="inline-flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    disabled={index === 0}
                    onclick={() => moveSort(index, -1)}
                    aria-label="Move sort {index + 1} up"
                    title="Move up"
                  >
                    <ChevronUp class="size-3.75" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    disabled={index === activeSorts.length - 1}
                    onclick={() => moveSort(index, 1)}
                    aria-label="Move sort {index + 1} down"
                    title="Move down"
                  >
                    <ChevronDown class="size-3.75" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    class="size-7 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                    onclick={() => updateSorts(activeSorts.filter((_, i) => i !== index))}
                    aria-label="Remove sort {index + 1}"
                    title="Remove sort"
                  >
                    <X class="size-3.75" aria-hidden="true" />
                  </Button>
                </div>
                {#if index === 0}
                  <Button
                    variant="secondary"
                    size="sm"
                    class="ml-auto h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold max-sm:ml-0"
                    disabled={activeSorts.length >= 20 || !sortableFields.length}
                    onclick={() => updateSorts([...activeSorts, defaultSort(sortableFields[0])])}
                  >
                    <Plus class="size-3.5" aria-hidden="true" />Add sort
                  </Button>
                {/if}
              </div>
            </div>
          {:else}
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-[13px] leading-8 text-muted-foreground">Default order</span>
              <Button
                variant="secondary"
                size="sm"
                class="ml-auto h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold max-sm:ml-0"
                disabled={!sortableFields.length}
                onclick={() => updateSorts([...activeSorts, defaultSort(sortableFields[0])])}
              >
                <Plus class="size-3.5" aria-hidden="true" />Add sort
              </Button>
            </div>
          {/each}
        </div>
      </div>
    </fieldset>
    <Separator />
    <fieldset class="m-0 min-w-0 border-0 p-0">
      <legend class="sr-only">Grouping</legend>
      <div class="filter-section">
        <span class="section-label" aria-hidden="true">Groups</span>
        <div class="grid min-w-0 gap-2">
          {#each activeGroups as rule, index (index)}
            {@const field = context.fields.find((item) => item.id === rule.fieldId)}
            <div class="flex flex-wrap items-center gap-1.5">
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Group field"
                value={rule.fieldId}
                onchange={(event) => {
                  const next = context.fields.find((item) => item.id === event.currentTarget.value);
                  if (next)
                    updateGroups(
                      activeGroups.map((item, i) => (i === index ? defaultGroup(next) : item))
                    );
                }}
              >
                {#if !field}<option value={rule.fieldId}>
                    Unknown field: {rule.fieldId}
                  </option>{/if}
                {#if field && !isEnabled(field)}<option value={field.id}>
                    {field.label} (hidden)
                  </option>{/if}
                {#each groupFields as item (item.id)}<option value={item.id}>
                    {item.label}
                  </option>{/each}
              </NativeSelect>
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Group direction"
                value={rule.direction}
                onchange={(event) =>
                  updateGroups(
                    activeGroups.map((item, i) =>
                      i === index
                        ? { ...item, direction: event.currentTarget.value as 'asc' | 'desc' }
                        : item
                    )
                  )}
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </NativeSelect>
              {#if field}
                <NativeSelect
                  size="sm"
                  class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                  aria-label="Group bucket"
                  value={rule.width != null ? 'width' : (rule.bucket ?? 'exact')}
                  onchange={(event) => {
                    const value = event.currentTarget.value;
                    const base: ExplorerGroupRule = {
                      fieldId: rule.fieldId,
                      direction: rule.direction
                    };
                    const next: ExplorerGroupRule =
                      value === 'width'
                        ? { ...base, width: 10 }
                        : value === 'exact'
                          ? base
                          : {
                              ...base,
                              bucket: value as 'initial' | 'year' | 'month' | 'decade'
                            };
                    updateGroups(activeGroups.map((item, i) => (i === index ? next : item)));
                  }}
                >
                  <option value="exact">Exact values</option>
                  {#if field.type === 'string'}<option value="initial">Initial</option>{/if}
                  {#if field.type === 'date'}<option value="year">Year</option><option
                      value="month"
                    >
                      Month
                    </option>{/if}
                  {#if field.type === 'date' || field.type === 'number'}<option value="decade">
                      Decade
                    </option>{/if}
                  {#if field.type === 'number'}<option value="width">Numeric bands</option>{/if}
                  {#if rule.bucket && !((rule.bucket === 'initial' && field.type === 'string') || ((rule.bucket === 'year' || rule.bucket === 'month') && field.type === 'date') || (rule.bucket === 'decade' && (field.type === 'date' || field.type === 'number')))}<option
                      value={rule.bucket}
                    >
                      Invalid: {rule.bucket}
                    </option>{/if}
                  {#if rule.width != null && field.type !== 'number'}<option value="width">
                      Invalid numeric bands
                    </option>{/if}
                </NativeSelect>
                {#if rule.width != null && field.type === 'number'}
                  <Input
                    type="number"
                    aria-label="Band width"
                    min="0.000001"
                    step="any"
                    class="h-8 w-24 bg-background px-2.5 text-[13px] max-[600px]:text-base"
                    value={rule.width}
                    onchange={(event) => {
                      const width = event.currentTarget.valueAsNumber;
                      if (Number.isFinite(width) && width > 0)
                        updateGroups(
                          activeGroups.map((item, i) => (i === index ? { ...item, width } : item))
                        );
                    }}
                  />
                {/if}
              {/if}
              <div class="inline-flex items-center gap-0.5">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  aria-label="Move group {index + 1} up"
                  title="Move up"
                  disabled={index === 0}
                  onclick={() => moveGroup(index, -1)}
                >
                  <ChevronUp class="size-3.75" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
                  aria-label="Move group {index + 1} down"
                  title="Move down"
                  disabled={index === activeGroups.length - 1}
                  onclick={() => moveGroup(index, 1)}
                >
                  <ChevronDown class="size-3.75" aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  class="size-7 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                  aria-label="Remove group {index + 1}"
                  title="Remove group"
                  onclick={() => updateGroups(activeGroups.filter((_, i) => i !== index))}
                >
                  <X class="size-3.75" aria-hidden="true" />
                </Button>
              </div>
              {#if index === 0}
                <Button
                  variant="secondary"
                  size="sm"
                  class="ml-auto h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold max-sm:ml-0"
                  disabled={!unusedGroupFields.length || activeGroups.length >= 20}
                  onclick={() =>
                    updateGroups([...activeGroups, defaultGroup(unusedGroupFields[0])])}
                >
                  <Plus class="size-3.5" aria-hidden="true" />Add grouping
                </Button>
              {/if}
            </div>
          {:else}
            <div class="flex flex-wrap items-center gap-1.5">
              <span class="text-[13px] leading-8 text-muted-foreground">No grouping</span>
              <Button
                variant="secondary"
                size="sm"
                class="ml-auto h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold max-sm:ml-0"
                disabled={!unusedGroupFields.length}
                onclick={() => updateGroups([...activeGroups, defaultGroup(unusedGroupFields[0])])}
              >
                <Plus class="size-3.5" aria-hidden="true" />Add grouping
              </Button>
            </div>
          {/each}
        </div>
      </div>
    </fieldset>
  </Card.Root>
{/if}
{#snippet statusBar(variant: 'table' | 'cards')}
  <ExplorerStatusBar
    {variant}
    {countText}
    {context}
    query={controller.working.query}
    baseline={controller.filterPresetBaseline}
    onOpenFilters={() => (activePanel = 'filters')}
    onClearSelection={() => controller.updateQuery({ selectedIds: null }, { immediate: true })}
    onRemoveFilter={(index) => updateFilter(removeFilterChip(activeFilter, index))}
    onFlipSort={(index) => updateSorts(flipSortDirection(activeSorts, index))}
    onRemoveSort={(index) => updateSorts(removeSortRule(activeSorts, index))}
    onReorderSorts={(from, to) => updateSorts(reorderSorts(activeSorts, from, to))}
  />
{/snippet}

{#if !showStatusBar}
  <p class="mb-4">{countText}</p>
{:else if isGrid}
  {@render statusBar('cards')}
{/if}
{#snippet cardResult(result: ResultRow)}
  {@const { root, items, expanded, groupHeading } = result}
  {#if expanded}
    {@const item = items[0]}
    {#if groupHeading}<h2 class="group-title">{root.title}</h2>{/if}
    {#if isEditableEntry(item.entry)}
      <button
        type="button"
        class={isList ? 'row' : 'card'}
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
      <div class={isList ? 'row' : 'card'}>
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
        <Button
          variant="secondary"
          class="mt-2 w-full"
          disabled={pending}
          aria-busy={pending}
          onclick={() => completeSeries(root)}
        >
          Mark series completed
        </Button>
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
          <button type="button" class="row" onclick={() => openEditor(item)}>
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

{#snippet customFieldControl(
  field: ExplorerField,
  entry: CatalogEntry,
  rowId: string,
  rowIndex?: number
)}
  {@const definition = library.customDefinitions.find(
    (candidate) => `custom.${candidate.id}` === field.id
  )}
  {#if definition}
    {@const key = customKey(entry.id, definition.id)}
    {@const draft = customDrafts[key]}
    {#if editingCell?.rowId === rowId && editingCell.fieldId === field.id && draft}
      <div class="grid min-w-0 gap-1">
        {#if definition.type === 'checkbox'}
          <div class="flex min-h-8 items-center">
            <Checkbox
              aria-label="{field.label} for {entry.title}"
              title={draft.value === null ? 'Unset' : draft.value ? 'Checked' : 'Unchecked'}
              disabled={draft.busy}
              bind:checked={
                () => draft.value === true,
                () =>
                  changeCustom(
                    draft,
                    draft.value === null ? true : draft.value === true ? false : null
                  )
              }
              bind:indeterminate={() => draft.value === null, () => {}}
            />
          </div>
        {:else if definition.type === 'single-choice'}
          <select
            aria-label="{field.label} for {entry.title}"
            value={typeof draft.value === 'string' ? draft.value : ''}
            disabled={draft.busy}
            onchange={(event) => changeCustom(draft, event.currentTarget.value || null)}
          >
            <option value="">Unset</option>
            {#if typeof draft.value === 'string' && !definition.options.some((option) => option.id === draft.value)}
              <option value={draft.value}>Unknown option: {draft.value}</option>
            {/if}
            {#each definition.options as option (option.id)}<option value={option.id}>
                {option.label}{definition.options.filter((item) => item.label === option.label)
                  .length > 1
                  ? ` (${option.id})`
                  : ''}
              </option>{/each}
          </select>
        {:else if definition.type === 'multiple-choice'}
          <fieldset disabled={draft.busy}>
            <legend>{field.label} for {entry.title}</legend>
            {#each definition.options as option (option.id)}
              <label>
                <input
                  type="checkbox"
                  checked={Array.isArray(draft.value) && draft.value.includes(option.id)}
                  onchange={(event) => {
                    const values = Array.isArray(draft.value) ? draft.value : [];
                    changeCustom(
                      draft,
                      event.currentTarget.checked
                        ? [...values, option.id]
                        : values.filter((id) => id !== option.id)
                    );
                  }}
                />
                {option.label}{definition.options.filter((item) => item.label === option.label)
                  .length > 1
                  ? ` (${option.id})`
                  : ''}
              </label>
            {/each}
            {#each Array.isArray(draft.value) ? draft.value.filter((id) => !definition.options.some((option) => option.id === id)) : [] as unknown (unknown)}
              <button
                type="button"
                onclick={() =>
                  changeCustom(
                    draft,
                    (draft.value as string[]).filter((id) => id !== unknown)
                  )}
              >
                Remove unknown option: {unknown}
              </button>
            {/each}
          </fieldset>
        {:else if definition.type === 'long-text'}
          <textarea
            aria-label="{field.label} for {entry.title}"
            value={typeof draft.value === 'string' ? draft.value : ''}
            disabled={draft.busy}
            oninput={(event) => changeCustom(draft, event.currentTarget.value)}></textarea>
        {:else if definition.type === 'currency'}
          {@const affix = currencyAffix(definition.currency)}
          <div
            class="flex h-8 w-full min-w-0 items-center rounded-md border border-input bg-background px-2 text-sm focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50"
          >
            {#if affix.position === 'prefix'}
              <span
                class="shrink-0 select-none pr-1 text-muted-foreground"
                title={definition.currency}
              >
                {affix.symbol}
              </span>
            {/if}
            <input
              aria-label="{field.label} for {entry.title}"
              type="text"
              inputmode="decimal"
              class="h-full min-w-0 flex-1 bg-transparent outline-none"
              value={draft.value === null ? '' : String(draft.value)}
              disabled={draft.busy}
              oninput={(event) => changeCustom(draft, event.currentTarget.value)}
            />
            {#if affix.position === 'suffix'}
              <span
                class="shrink-0 select-none pl-1 text-muted-foreground"
                title={definition.currency}
              >
                {affix.symbol}
              </span>
            {/if}
          </div>
        {:else}
          <input
            aria-label="{field.label} for {entry.title}"
            type={definition.type === 'number'
              ? 'number'
              : definition.type === 'date'
                ? 'date'
                : 'text'}
            step={definition.type === 'number' ? 'any' : undefined}
            value={draft.value === null ? '' : String(draft.value)}
            disabled={draft.busy}
            oninput={(event) =>
              changeCustom(
                draft,
                definition.type === 'number'
                  ? event.currentTarget.value === ''
                    ? null
                    : event.currentTarget.valueAsNumber
                  : event.currentTarget.value
              )}
          />
        {/if}
        {#if draft.error}<span role="alert" class="text-xs text-destructive">
            {draft.error}
          </span>{/if}
        <div class="flex flex-wrap gap-1">
          <Button
            size="sm"
            disabled={draft.busy || draft.conflict}
            onclick={() => void saveCustom(entry, definition)}
          >
            {draft.error ? 'Retry' : 'Save'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={draft.busy}
            onclick={() => changeCustom(draft, null)}
          >
            Clear
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={draft.busy}
            onclick={() => {
              delete customDrafts[key];
              closeCell();
            }}
          >
            Cancel
          </Button>
        </div>
      </div>
    {:else if !customFieldApplies(definition, entry.format)}
      <span class="text-muted-foreground">Inapplicable</span>
    {:else}
      {@const value = fieldValue(field, { root: entry, items: [] }, undefined)}
      <Button
        variant="ghost"
        class="inline-cell h-auto min-h-7.5 w-full justify-start"
        aria-label="Edit {field.label} for {entry.title}"
        onclick={() => editCustom(entry, definition, rowId, rowIndex)}
      >
        {value}
      </Button>
    {/if}
  {/if}
{/snippet}

{#snippet inlineFieldControl(
  kind: InlineField,
  field: ExplorerField,
  rowId: string,
  target: LibraryEntry,
  item: LibraryEntry | undefined,
  value: string,
  rowIndex?: number
)}
  {@const tracked = item && trackedIds.has(item.entry.id) ? item.tracking : null}
  {@const key = cellKey(target.entry.id, kind)}
  {@const busy = !!cellBusy[key]}
  {@const revertable = !!reverts[key]}
  {@const cellError = cellErrors[key]}
  {#if kind === 'favourite'}
    {@const loved = !!tracked?.favourite}
    <div class="flex w-full min-w-0 items-center gap-1">
      <Button
        variant="ghost"
        size="icon-xs"
        class={[
          'heart-toggle size-7.5 shrink-0 rounded-md border border-transparent hover:border-input hover:bg-secondary',
          loved && 'hover:border-destructive/35 hover:bg-destructive/10'
        ]}
        aria-label="Edit {field.label} for {target.entry.title}"
        aria-pressed={loved}
        aria-busy={busy}
        disabled={busy}
        title={loved ? 'Favourite' : 'Not favourite'}
        onclick={() => void saveDirectField(target.entry, 'favourite', !loved)}
      >
        {#if busy}
          <LoaderCircle
            class="size-3.5 text-muted-foreground motion-safe:animate-spin"
            aria-hidden="true"
          />
        {:else}
          <Heart
            class="size-3.75"
            fill={loved ? 'var(--destructive)' : 'none'}
            color={loved ? 'var(--destructive)' : '#585b70'}
            aria-hidden="true"
          />
        {/if}
        <span class="sr-only">{loved ? 'Yes' : 'No'}</span>
      </Button>
      {#if revertable}
        <Button
          variant="secondary"
          size="icon-xs"
          class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-input hover:text-foreground"
          aria-label="Revert {field.label} for {target.entry.title}"
          title="Revert"
          disabled={busy}
          onclick={() => void revertCell(target.entry.id, kind)}
        >
          <RotateCcw class="size-3.25" aria-hidden="true" />
        </Button>
      {/if}
    </div>
    {#if cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {cellError}
      </span>{/if}
  {:else if kind === 'rating'}
    {@const rating = tracked?.rating ?? null}
    {@const preview = hoverRating?.key === key ? hoverRating.score : rating}
    {@const activeScore =
      typeof rating === 'number' ? Math.max(1, Math.min(10, Math.round(rating))) : 1}
    <div class="flex w-full min-w-0 items-center gap-1">
      <div
        class="table-stars"
        role="radiogroup"
        tabindex="-1"
        aria-label="{field.label} for {target.entry.title}"
        onmouseleave={() => {
          if (hoverRating?.key === key) hoverRating = undefined;
        }}
        onkeydown={(event) => ratingCellKeyboard(event, target.entry, rating)}
      >
        {#each [1, 2, 3, 4, 5] as star (star)}
          {@const fill = starFill(star, preview)}
          {@const halfScore = star * 2 - 1}
          {@const fullScore = star * 2}
          <span class="table-star">
            <span class="table-star-empty" aria-hidden="true">
              <Star size={15} />
            </span>
            {#if fill > 0}
              <span
                class="table-star-fill"
                style:clip-path={`inset(0 ${100 - fill}% 0 0)`}
                aria-hidden="true"
              >
                <Star size={15} fill="currentColor" />
              </span>
            {/if}
            <button
              type="button"
              role="radio"
              class="table-star-half left"
              tabindex={activeScore === halfScore ? 0 : -1}
              aria-label={starLabel(halfScore)}
              title={starLabel(halfScore)}
              aria-checked={rating === halfScore}
              disabled={busy}
              onmouseenter={() => (hoverRating = { key, score: halfScore })}
              onclick={() =>
                void saveDirectField(
                  target.entry,
                  'rating',
                  rating === halfScore ? null : halfScore
                )}
            ></button>
            <button
              type="button"
              role="radio"
              class="table-star-half right"
              tabindex={activeScore === fullScore ? 0 : -1}
              aria-label={starLabel(fullScore)}
              title={starLabel(fullScore)}
              aria-checked={rating === fullScore}
              disabled={busy}
              onmouseenter={() => (hoverRating = { key, score: fullScore })}
              onclick={() =>
                void saveDirectField(
                  target.entry,
                  'rating',
                  rating === fullScore ? null : fullScore
                )}
            ></button>
          </span>
        {/each}
        <span class="sr-only">{rating !== null ? `${rating / 2} / 5` : 'Unrated'}</span>
      </div>
      {#if revertable}
        <Button
          variant="secondary"
          size="icon-xs"
          class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-input hover:text-foreground"
          aria-label="Revert {field.label} for {target.entry.title}"
          title="Revert"
          disabled={busy}
          onclick={() => void revertCell(target.entry.id, kind)}
        >
          <RotateCcw class="size-3.25" aria-hidden="true" />
        </Button>
      {/if}
    </div>
    {#if cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {cellError}
      </span>{/if}
  {:else if editingCell?.rowId === rowId && editingCell.fieldId === field.id}
    <InlineEditor
      item={target}
      field={kind as EditorField}
      label={field.label}
      {library}
      openPicker={editingCell.openPicker}
      close={(direction = 0, restoreFocus = true) => closeCell(direction, restoreFocus)}
      onSaved={kind === 'status' || kind === 'priority'
        ? (previous) => scheduleRevert(target.entry, kind, previous)
        : undefined}
    />
  {:else}
    <div class="flex w-full min-w-0 items-center gap-1">
      <Button
        variant="ghost"
        class={[
          'inline-cell h-auto min-h-7.5 w-full min-w-0 flex-1 justify-start rounded-md border border-transparent px-1.5 py-1 text-left text-[13.5px] font-normal hover:border-input hover:bg-secondary focus-visible:bg-secondary',
          value === '—' || kind === 'notes' ? 'text-muted-foreground' : 'text-foreground'
        ]}
        aria-label="Edit {field.label} for {target.entry.title}"
        onclick={(event) => {
          clearRevert(key);
          const openPicker = (kind === 'status' || kind === 'priority') && event.detail !== 0;
          flushSync(() => {
            editingCell = { rowId, fieldId: field.id, rowIndex, openPicker };
          });
        }}
      >
        {#if kind === 'tags' && tracked?.tags.length}
          <span class="flex min-w-0 flex-wrap items-center gap-1">
            {#each tracked.tags as tag (tag)}
              <TagChip {tag} size="sm" />
            {/each}
          </span>
        {:else}
          <span class="cell-value" title={value}>{value}</span>
        {/if}
      </Button>
      {#if revertable}
        <Button
          variant="secondary"
          size="icon-xs"
          class="size-6 shrink-0 rounded-md text-muted-foreground hover:bg-input hover:text-foreground"
          aria-label="Revert {field.label} for {target.entry.title}"
          title="Revert"
          disabled={busy}
          onclick={() => void revertCell(target.entry.id, kind)}
        >
          <RotateCcw class="size-3.25" aria-hidden="true" />
        </Button>
      {/if}
    </div>
    {#if cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {cellError}
      </span>{/if}
  {/if}
{/snippet}

{#snippet tableTitle(result: ResultRow)}
  {@const { root, items, expanded } = result}
  {@const item = expanded ? items[0] : trackedRoot(result)}
  {#if !expanded && !(root.format === 'series' && !seriesWithNonTvParts.has(root.id)) && !(items.length === 1 && items[0].entry.format === root.format && root.format !== 'series')}
    <details
      class="group"
      open={!!openGroups[root.id]}
      ontoggle={(event) => (openGroups[root.id] = event.currentTarget.open)}
    >
      <summary>{root.title}</summary>
      {#each items as child (child.entry.id)}
        {#if isEditableEntry(child.entry)}
          <button
            type="button"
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
        <div class="grid gap-1.5 p-2" aria-label="Edit fields for {child.entry.title}">
          {#each tableFields as childField (childField.id)}
            {@const kind = inlineField(childField.id)}
            {#if childField.category === 'custom'}
              <div
                class="grid gap-0.5"
                data-inline-cell
                data-row-id={child.entry.id}
                data-field-id={childField.id}
              >
                <span class="text-[11.5px] font-semibold text-muted-foreground">
                  {childField.label}
                </span>
                {@render customFieldControl(childField, child.entry, child.entry.id)}
              </div>
            {:else if kind}
              {@const partValue =
                kind === 'notes' ? 'Edit notes' : fieldValue(childField, result, child)}
              <div
                class="grid gap-0.5"
                data-inline-cell
                data-row-id={child.entry.id}
                data-field-id={childField.id}
              >
                <span class="text-[11.5px] font-semibold text-muted-foreground">
                  {childField.label}
                </span>
                {@render inlineFieldControl(
                  kind,
                  childField,
                  child.entry.id,
                  child,
                  child,
                  partValue
                )}
              </div>
            {/if}
          {/each}
        </div>
      {/each}
    </details>
  {:else}
    {@const target = item ?? draftFor(root)}
    {#if isEditableEntry(target.entry)}
      <Button
        variant="link"
        class="h-auto justify-start px-0 py-1 text-left whitespace-normal font-medium"
        aria-label="Open {target.entry.title}{expanded && target.entry.id !== root.id
          ? ` · ${root.title} · ${partLabel(target.entry)}`
          : ''}"
        onclick={() => openEditor(target)}
      >
        {target.entry.title}
      </Button>
    {:else}
      {target.entry.title}
    {/if}
    {#if expanded && target.entry.id !== root.id}<div class="text-xs text-muted-foreground">
        {root.title} · {partLabel(target.entry)}
      </div>{/if}
    {#if !expanded && root.format === 'series' && (trackedIds.has(root.id) || hasTrackedChildren(result)) && rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
      <Button
        variant="secondary"
        size="sm"
        class="mt-1.5"
        disabled={pending}
        aria-busy={pending}
        onclick={() => completeSeries(root)}
      >
        Mark series completed
      </Button>
    {/if}
  {/if}
{/snippet}

{#snippet groupedHeading(group: GroupNode, depth: number)}
    <div class="group-section" style:--group-depth={depth}>
      <div class="group-heading">
        <div class="group-heading-bar">
          <button
            type="button"
            class="group-toggle"
            aria-expanded={!collapsedGroups[group.key]}
            aria-label="{collapsedGroups[group.key]
              ? 'Expand'
              : 'Collapse'} {group.label}, {group.count} entries"
            onclick={() => (collapsedGroups[group.key] = !collapsedGroups[group.key])}
          >
            {#if collapsedGroups[group.key]}
              <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {:else}
              <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {/if}
            <span>{group.label}</span>
            <span class="group-count">{group.count}</span>
          </button>
          <details class="group-menu">
            <summary aria-label="Group options for {group.label}" title="Group options">
              <Ellipsis class="size-4" aria-hidden="true" />
            </summary>
            <div>
              <button
                type="button"
                onclick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  updateGroups(
                    activeGroups.map((rule, i) =>
                      i === depth
                        ? { ...rule, direction: rule.direction === 'asc' ? 'desc' : 'asc' }
                        : rule
                    )
                  );
                }}
              >
                Reverse direction
              </button>
              <button
                type="button"
                onclick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  activePanel = 'filters';
                }}
              >
                Edit groups
              </button>
              <button
                type="button"
                onclick={(event) => {
                  event.currentTarget.closest('details')?.removeAttribute('open');
                  updateGroups(activeGroups.filter((_, i) => i !== depth));
                }}
              >
                Remove group
              </button>
            </div>
          </details>
        </div>
      </div>
    </div>
{/snippet}

{#snippet groupedTable(matchingRows: ResultRow[], header: boolean)}
            <!-- svelte-ignore a11y_no_redundant_roles -->
            <table
              role="table"
              style:--table-columns={tableGridTemplate}
              style:--table-min-width="{tableMinWidth}px"
            >
              <!-- svelte-ignore a11y_no_redundant_roles -->
              {#if header}
              <thead role="rowgroup">
                <!-- svelte-ignore a11y_no_redundant_roles -->
                <tr role="row">
                  {#each tableFields as field (field.id)}<th role="columnheader" scope="col">
                      {field.label}
                    </th>{/each}
                </tr>
              </thead>
              {/if}
              <!-- svelte-ignore a11y_no_redundant_roles -->
              <tbody role="rowgroup">
                {#each matchingRows as row (row.expanded ? row.items[0].entry.id : row.root.id)}
                  {@const rowId = row.expanded ? row.items[0].entry.id : row.root.id}
                  {@const item = row.expanded ? row.items[0] : trackedRoot(row)}
                  <!-- svelte-ignore a11y_no_redundant_roles -->
                  <tr class="group-table-row" role="row" data-result-id={rowId} use:restoreMountedResult>
                    {#each tableFields as field (field.id)}
                      {@const isEditing =
                        editingCell?.rowId === rowId && editingCell.fieldId === field.id}
                      {@const isReadOnly =
                        field.id !== 'title' &&
                        !inlineField(field.id) &&
                        field.category !== 'custom'}
                      <td
                        role="cell"
                        class={{ editing: isEditing, 'cell-readonly': isReadOnly }}
                        tabindex="-1"
                        data-inline-cell
                        data-row-id={rowId}
                        data-field-id={field.id}
                        onkeydown={(event) => navigateCell(event, rowId, field.id)}
                      >
                        {#if field.id === 'title'}
                          {@render tableTitle(row)}
                        {:else if field.category === 'custom'}
                          {@render customFieldControl(field, item?.entry ?? row.root, rowId, visibleRows.findIndex((entry) => entry.id === rowId))}
                        {:else if inlineField(field.id)}
                          {@const target = item ?? draftFor(row.root)}
                          {@const kind = inlineField(field.id)!}
                          {@const value =
                            kind === 'notes'
                              ? 'Edit notes'
                              : field.id === 'status'
                                ? item
                                  ? itemStatus(item)
                                  : 'Untracked'
                                : fieldValue(field, row, item)}
                          {@render inlineFieldControl(kind, field, rowId, target, item, value, visibleRows.findIndex((entry) => entry.id === rowId))}
                        {:else}
                          {@const value = fieldValue(field, row, item)}
                          <span
                            class={['cell-value', value === '—' && 'text-muted-foreground']}
                            title={value}
                          >
                            {value}
                          </span>
                        {/if}
                      </td>
                    {/each}
                  </tr>
                {/each}
              </tbody>
            </table>
{/snippet}

{#snippet virtualGroupedResults(nodes: GroupVirtualNode[])}
  {#each nodes as node (node.group.key)}
    <section aria-label="{node.group.label}, {node.group.count} entries" data-group-key={node.group.key}>
      {#each node.entries as entry (entry.item.key)}
        {@const item = entry.item}
        {@const virtualRow = entry.virtualRow}
        <div
          class={['virtual-row', { 'shelf-column': isShelf, 'card-grid': isGrid && item.kind === 'rows' }]}
          data-index={virtualRow.index}
          use:measureRow
          style:transform={isShelf ? `translateX(${virtualRow.start}px)` : `translateY(${virtualRow.start}px)`}
          style:--columns={isShelf ? 1 : columnCount}
        >
          {#if item.kind === 'heading'}
            {@render groupedHeading(item.group, item.depth)}
          {:else if item.kind === 'header'}
            {@render groupedTable([], true)}
          {:else if isGrid}
            {#each item.rows as row (row.expanded ? row.items[0].entry.id : row.root.id)}
              <div data-result-id={row.expanded ? row.items[0].entry.id : row.root.id} use:restoreMountedResult>
                {@render cardResult(row)}
              </div>
            {/each}
          {:else}
            {@render groupedTable(item.rows, false)}
          {/if}
        </div>
      {/each}
      {@render virtualGroupedResults(node.children)}
    </section>
  {/each}
{/snippet}

<svelte:document
  onfocusin={(event) => {
    if (pendingFocus && event.target !== pendingFocus.active) pendingFocus = undefined;
    focusedResult = (event.target as HTMLElement).closest<HTMLElement>('[data-result-id]')?.dataset
      .resultId;
    focusedGroup = (event.target as HTMLElement).closest<HTMLElement>('[data-group-key]')?.dataset
      .groupKey;
  }}
  onpointerdown={() => (pendingFocus = undefined)}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<div class={{ 'table-frame': !isGrid && showStatusBar }}>
  <div
    class={[
      'results',
      {
        shelf: isShelf,
        'cards-view': isGrid,
        'table-view': !isGrid && !showStatusBar && rows.length > 0,
        'table-grouped':
          !isGrid && activeGroups.length > 0 && rows.length > 0 && !result.groupingError
      }
    ]}
    style:--card-width="{cardSettings.width}px"
    style:--card-spacing="{cardSettings.spacing}px"
    style:--card-radius="{cardSettings.radius}px"
    style:--card-fit={cardSettings.fit}
    style:--table-min-width={!isGrid ? `${tableMinWidth}px` : undefined}
    role="region"
    aria-label="Results"
    tabindex="0"
    bind:this={viewport}
    bind:clientWidth={viewportWidth}
    use:fitResults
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
        const index = event.key === 'Home' ? 0 : visibleRows.length - 1;
        const row = visibleRows[index];
        pendingFocus = row
          ? { id: row.id, controlIndex: 0, active: viewport, endpoint: true }
          : undefined;
        if (row) $virtualizer.scrollToIndex(virtualIndexForRow(row.id));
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
    {#if result.groupingError}
      <p class="p-4">Results unavailable until grouping is repaired.</p>
    {:else if !rows.length}
      <div class={{ 'p-4': !isGrid && showStatusBar }}>
        <p>{hasNonMovies ? 'No matching entries.' : 'No matching movies.'}</p>
        <Button
          variant="link"
          class="h-auto px-0"
          onclick={() => {
            searchDraft = '';
            lastSyncedSearch = '';
            setQuery('');
            updateFilter({ kind: 'group', op: 'all', children: [] });
          }}
        >
          Clear search and filters
        </Button>
      </div>
    {:else if activeGroups.length && !result.groupingError}
      <section
        class={['virtual-space', 'grouped-space', { shelf: isShelf }]}
        style:height={isShelf ? undefined : `${$virtualizer.getTotalSize()}px`}
        style:width={isShelf ? `${$virtualizer.getTotalSize()}px` : undefined}
        style:min-height={isShelf
          ? `${cardSettings.shelfRows * ((cardSettings.artwork ? cardSettings.width * 1.5 : 0) + 80 + cardSettings.spacing)}px`
          : undefined}
        aria-label="Grouped results"
      >
        {@render virtualGroupedResults(virtualGroups)}
      </section>
    {:else if isGrid}
      <section
        class={['virtual-space', 'cards', { shelf: isShelf }]}
        style:height={isShelf ? undefined : `${$virtualizer.getTotalSize()}px`}
        style:width={isShelf ? `${$virtualizer.getTotalSize()}px` : undefined}
        aria-label="Cards"
      >
        {#each $virtualizer.getVirtualItems() as virtualRow (virtualRow.key)}
          <div
            class={['virtual-row', 'card-grid', { 'shelf-column': isShelf }]}
            data-index={virtualRow.index}
            use:measureRow
            style:transform={isShelf
              ? `translateX(${virtualRow.start}px)`
              : `translateY(${virtualRow.start}px)`}
            style:--columns={isShelf ? 1 : columnCount}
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
        style:--table-columns={tableGridTemplate}
        style:--table-min-width="{tableMinWidth}px"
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
              {@const item = row.original.expanded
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
                  {@const isEditing =
                    editingCell?.rowId === row.id && editingCell.fieldId === field.id}
                  {@const isReadOnly =
                    field.id !== 'title' && !inlineField(field.id) && field.category !== 'custom'}
                  <td
                    role="cell"
                    class={{ editing: isEditing, 'cell-readonly': isReadOnly }}
                    tabindex="-1"
                    data-inline-cell
                    data-row-id={row.id}
                    data-field-id={field.id}
                    onkeydown={(event) => navigateCell(event, row.id, field.id)}
                  >
                    {#if field.id === 'title'}
                      {@render tableTitle(row.original)}
                    {:else if field.category === 'custom'}
                      {@render customFieldControl(
                        field,
                        item?.entry ?? row.original.root,
                        row.id,
                        virtualRow.index
                      )}
                    {:else if inlineField(field.id)}
                      {@const target = item ?? draftFor(row.original.root)}
                      {@const kind = inlineField(field.id)!}
                      {@const value =
                        kind === 'notes'
                          ? 'Edit notes'
                          : field.id === 'status'
                            ? item
                              ? itemStatus(item)
                              : 'Untracked'
                            : fieldValue(field, row.original, item)}
                      {@render inlineFieldControl(
                        kind,
                        field,
                        row.id,
                        target,
                        item,
                        value,
                        virtualRow.index
                      )}
                    {:else}
                      {@const value = fieldValue(field, row.original, item)}
                      <span
                        class={['cell-value', value === '—' && 'text-muted-foreground']}
                        title={value}
                      >
                        {value}
                      </span>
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
  {#if !isGrid && showStatusBar}
    {@render statusBar('table')}
  {/if}
</div>

<style>
  .group-section {
    min-width: 0;
    margin-bottom: 1.25rem;
    padding-left: calc(var(--group-depth, 0) * 1.75rem);
  }
  .group-section:last-child {
    margin-bottom: 0;
  }
  .group-heading {
    margin-bottom: 0.625rem;
  }
  .group-heading-bar {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
  }
  .group-toggle {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    padding: 0.25rem 0.5rem 0.25rem 0.25rem;
    border-radius: 6px;
    font-size: 13.5px;
    font-weight: 600;
    text-align: left;
    transition: background-color 120ms;
  }
  .group-toggle:hover {
    background: var(--secondary);
  }
  .group-count {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.25rem;
    height: 1.25rem;
    padding: 0 0.375rem;
    border-radius: 999px;
    background: var(--secondary);
    color: var(--muted-foreground);
    font-size: 11.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .group-menu {
    position: relative;
  }
  .group-menu summary {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 26px;
    height: 26px;
    border-radius: 6px;
    color: var(--muted-foreground);
    cursor: pointer;
    list-style: none;
    transition:
      background-color 120ms,
      color 120ms;
  }
  .group-menu summary::-webkit-details-marker {
    display: none;
  }
  .group-menu summary:hover,
  .group-menu[open] summary {
    background: var(--secondary);
    color: var(--foreground);
  }
  .group-menu > div {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    display: grid;
    gap: 2px;
    min-width: 11rem;
    padding: 4px;
    background: var(--popover);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  }
  .group-menu button {
    padding: 6px 10px;
    border-radius: 5px;
    font-size: 13px;
    text-align: left;
    color: var(--popover-foreground);
    transition: background-color 120ms;
  }
  .group-menu button:hover {
    background: var(--ui-accent);
    color: var(--accent-foreground);
  }
  .results.table-grouped .group-section {
    min-width: var(--table-min-width);
    margin-bottom: 0;
  }
  .results.cards-view .group-toggle {
    margin-left: -4px;
  }
  .results.table-grouped .group-section {
    padding-left: 0;
  }
  .results.table-grouped .group-heading {
    margin-bottom: 0;
    padding: 6px 12px 6px calc(8px + var(--group-depth, 0) * 18px);
    background: var(--ui-muted);
    border-bottom: 1px solid var(--border);
  }
  .results.table-grouped .group-heading:has(.group-menu[open]) {
    position: relative;
    z-index: 10;
  }
  .results.table-grouped .group-heading-bar {
    position: sticky;
    left: 8px;
  }
  .group-table-row {
    display: grid;
    grid-template-columns: var(--table-columns);
    min-width: var(--table-min-width);
  }
  .table-stars {
    display: inline-flex;
    align-items: center;
    gap: 1px;
    min-height: 30px;
    padding: 0 5px;
    border-radius: 7px;
    border: 1px solid transparent;
  }
  .table-stars:hover {
    background: var(--secondary);
    border-color: var(--input);
  }
  .table-star {
    position: relative;
    width: 17px;
    height: 17px;
    flex-shrink: 0;
  }
  .table-star-empty,
  .table-star-fill {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }
  .table-star-empty {
    color: var(--input);
  }
  .table-stars:hover .table-star-empty {
    color: #585b70;
  }
  .table-star-fill {
    color: #f9e2af;
  }
  .table-star-half {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 50%;
    padding: 0;
    border-radius: 0;
    background: transparent;
  }
  .table-star-half:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 0;
  }
  .table-star-half.left {
    left: 0;
    border-radius: 3px 0 0 3px;
  }
  .table-star-half.right {
    right: 0;
    border-radius: 0 3px 3px 0;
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
    color: var(--muted-foreground);
    line-height: 32px;
  }
  @media (prefers-reduced-motion: no-preference) {
    :global(.filter-panel) {
      animation: panel-enter 140ms ease-out;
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
  .results.cards-view {
    padding: 4px;
    margin: -4px -4px 0;
  }
  .virtual-space {
    display: block;
    position: relative;
    width: 100%;
  }
  .virtual-row:has(.group-menu[open]) {
    z-index: 10;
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
    gap: var(--card-spacing);
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    padding-bottom: var(--card-spacing);
  }
  .results.shelf {
    overflow: auto;
  }
  .virtual-space.shelf {
    display: flex;
    align-items: start;
    height: auto;
    min-height: 1px;
    padding-right: 4px;
    box-sizing: content-box;
  }
  .grouped-space.shelf .shelf-column {
    position: absolute;
    margin-right: 0;
  }
  .shelf-column {
    position: relative;
    box-sizing: border-box;
    flex: none;
    width: calc(var(--card-width) + var(--card-spacing));
    padding-right: var(--card-spacing);
    padding-bottom: 0;
    top: 0;
    margin-right: calc(-1 * (var(--card-width) + var(--card-spacing)));
  }
  .table-frame,
  .results.table-view {
    border: 1px solid var(--border);
    border-radius: 12px;
    background: var(--card);
  }
  .table-frame {
    overflow: hidden;
  }
  table {
    display: block;
    min-width: var(--table-min-width);
    width: 100%;
    border-collapse: collapse;
  }
  thead {
    display: block;
    position: sticky;
    top: 0;
    z-index: 2;
  }
  thead tr,
  .table-row {
    display: grid;
    grid-template-columns: var(--table-columns);
  }
  th {
    display: flex;
    align-items: center;
    min-width: 0;
    text-align: left;
    padding: 10px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--background);
    color: var(--muted-foreground);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
  }
  td {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    min-height: 46px;
    text-align: left;
    padding: 6px;
    border-bottom: 1px solid var(--border);
    background: var(--card);
    overflow-wrap: anywhere;
  }
  td.cell-readonly {
    padding: 6px 12px;
  }
  .table-row:hover td,
  .group-table-row:hover td {
    background: var(--ui-muted);
  }
  td.editing,
  .table-row:hover td.editing,
  .group-table-row:hover td.editing {
    background: #25263b;
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 22%, transparent);
  }
  td:first-child {
    align-items: flex-start;
    padding: 6px 12px;
  }
  td:first-child:has(.group) {
    align-items: stretch;
  }
  .cell-value {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13.5px;
  }
  th:first-child,
  td:first-child {
    position: sticky;
    left: 0;
    z-index: 1;
    box-shadow: 1px 0 0 var(--border);
  }
  th:first-child {
    z-index: 3;
    background: var(--background);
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
    border-radius: var(--card-radius);
  }
  .poster img {
    width: 100%;
    height: 100%;
    object-fit: var(--card-fit);
  }
  .poster strong {
    text-align: center;
    font: 800 19px/1.2 var(--display);
    padding: 0 10%;
    overflow-wrap: anywhere;
  }
  .card:hover,
  .card:focus-visible {
    z-index: 1;
  }
  .card:hover .poster {
    outline: 2px solid var(--primary);
  }
  .card h3 {
    margin: 12px 0 4px;
  }
  .card p,
  .row p {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .group {
    min-width: 0;
    align-self: start;
  }
  .group-title,
  .group summary {
    padding: 12px;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  .group summary {
    cursor: pointer;
  }
  .card :global(.marks) {
    position: absolute;
    top: 8px;
    right: 8px;
    background: #11111be8;
    border-color: transparent;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 16px;
    text-align: left;
    width: 100%;
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }
  .row .poster {
    width: 46px;
    border-radius: var(--card-radius);
  }
  .row .poster strong {
    font-size: 7px;
  }
  .row strong {
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button.row:hover {
    background: var(--secondary);
  }
  @media (max-width: 820px) {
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
  }
</style>
