<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    Heart,
    Star,
    SlidersHorizontal,
    Palette,
    ChevronDown,
    ChevronRight,
    Ellipsis,
    EllipsisVertical,
    Layers,
    Pin,
    RotateCcw,
    BookmarkPlus,
    BookmarkMinus,
    Pencil
  } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { flushSync, onDestroy, tick, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import type { Attachment } from 'svelte/attachments';
  import { createVirtualizer, defaultRangeExtractor } from '@tanstack/svelte-virtual';
  import type { CatalogEntry } from './catalog';
  import type { SeriesEntry, EpisodeEntry, SeriesRollup } from './tv';
  import type { LibraryEntry, Tracking } from './tracking';
  import { groupLibrary, progressBound } from './tracking';
  import ExplorerCardItem, { type ExplorerResultRow } from './ExplorerCardItem.svelte';
  import ExplorerColumnMenu from './ExplorerColumnMenu.svelte';
  import ExplorerCustomFieldCell, { type CustomDraft } from './ExplorerCustomFieldCell.svelte';
  import ExplorerDisplayPanel from './ExplorerDisplayPanel.svelte';
  import ExplorerFieldValue from './ExplorerFieldValue.svelte';
  import ExplorerFilterPanel from './ExplorerFilterPanel.svelte';
  import ExplorerSearchInput from './ExplorerSearchInput.svelte';
  import ExplorerStatusBar from './ExplorerStatusBar.svelte';
  import InlineEditor from './InlineEditor.svelte';
  import FavouriteIcon from './FavouriteIcon.svelte';
  import MediaPoster from './MediaPoster.svelte';
  import RatingStar from './RatingStar.svelte';
  import {
    playResultTransition,
    playTableColumnTransition,
    prefersReducedMotion,
    snapshotResultPositions,
    snapshotTableColumns
  } from './motion';
  import {
    flipSortDirection,
    removeFilterChip,
    removeSortRule,
    reorderSorts
  } from './explorer-status';
  import {
    MAX_GROUP_RULES,
    MIN_COLUMN_WIDTH,
    addColumnSubgroup,
    clampColumnWidth,
    clearColumnFilter,
    computeStickyOffsets,
    cycleHeaderSort,
    effectiveTableDensity,
    hasColumnFilter,
    measureColumnFitWidth,
    normalizeTableSettings,
    orderPinnedTableFields,
    patchColumnOption,
    removeColumnGroup,
    reorderTableColumn,
    resetColumnCustomization,
    resolveColumnPresentation,
    setColumnGroup,
    updateColumnGroup,
    upsertColumnFilter,
    type ColumnOptionPatch
  } from './explorer-table-header';
  import { isCustomFieldValueRecord, type Library } from './library.svelte';
  import {
    customFieldApplies,
    customFieldValueSchema,
    customOptionLabels,
    type CustomFieldDefinition,
    type CustomFieldValue
  } from './custom-fields';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import type { ExplorerPresets } from './explorer-presets.svelte';
  import {
    effectiveEditTrigger,
    formatCustomFieldText,
    formatRatingNumber,
    formatScalarFieldText,
    formatSummaryForItem,
    hasFieldFormattingOverride,
    mergeExplorerFormatting,
    patchFieldFormatting,
    resetFieldFormatting,
    resolveFieldFormatting
  } from './explorer-formatting';
  import {
    queryExplorer,
    resolveCardFields,
    resolveTableFields,
    sortExplorerRows,
    validateExplorerFilter,
    type ExplorerContext,
    type ExplorerField,
    type ExplorerFieldContext,
    type ExplorerFilterGroup,
    type ExplorerFilterPredicate,
    type ExplorerGroupRule,
    type ExplorerPresetKind,
    type ExplorerQueryConfig,
    type ExplorerSortRule,
    type FieldFormattingOverride,
    type TableColumnAlign,
    type TableSettings
  } from './explorer';
  import { mergeQuickFilterPredicates, parseQuickFilter } from './explorer-quick-filter';
  import type { ExplorerController } from './explorer-store.svelte';
  import {
    applyExplorerFieldAliases,
    type ExplorerFieldPreferences
  } from './explorer-field-preferences.svelte';

  let {
    context,
    controller,
    library,
    filterPresets,
    displayPresets,
    fieldPreferences,
    openPresets,
    openFieldAvailability,
    openAccountSettings,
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
    openFieldAvailability?: () => void;
    openAccountSettings?: () => void;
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
    'status' | 'rating' | 'favourite' | 'progress' | 'priority' | 'tags' | 'history' | 'review';
  type EditorField = Exclude<InlineField, 'favourite'>;
  type RevertEntry = {
    entry: CatalogEntry;
    previous: Tracking;
    timer: ReturnType<typeof setTimeout>;
  };
  type CustomRevertEntry = {
    entry: CatalogEntry;
    definition: CustomFieldDefinition;
    previous: CustomFieldValue;
    timer: ReturnType<typeof setTimeout>;
  };
  type ResultRow = ExplorerResultRow;

  const starSlots = [1, 2, 3, 4, 5].map((star) => ({
    star,
    halfScore: star * 2 - 1,
    fullScore: star * 2,
    quarterScores: [Math.max(1, star * 2 - 1.5), star * 2 - 1, star * 2 - 0.5, star * 2] as const
  }));

  let editingCell = $state.raw<{
    rowId: string;
    fieldId: string;
    rowIndex?: number;
    openPicker?: boolean;
  }>();
  let reverts = $state.raw<Record<string, RevertEntry>>({});
  let actionBusy = $state(false);
  let actionMessage = $state('');
  const temporarilyVisibleHiddenIds = new SvelteSet<string>();
  $effect(() => {
    if (library.syncing) temporarilyVisibleHiddenIds.clear();
  });
  let highlightedRow = $state.raw<{ id: string; action: 'added' | 'removed' } | null>(null);
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;
  async function setMembership(entry: CatalogEntry, deleted: boolean, rowId: string) {
    if (actionBusy) return;
    const id = library.canonicalIdOf(entry.id);
    const target = library.catalog.find((candidate) => candidate.id === id) ?? { ...entry, id };
    const record = library.recordFor(id);
    const base = structuredClone(
      library.draftFor(target, record?.tracking.deleted ?? false).tracking
    );
    actionBusy = true;
    actionMessage = '';
    try {
      await library.saveEntryTracking(
        target,
        { ...base, deleted },
        {
          base,
          tracked: Boolean(record && !record.tracking.deleted)
        }
      );
      clearTimeout(highlightTimer);
      highlightedRow = { id: rowId, action: deleted ? 'removed' : 'added' };
      highlightTimer = setTimeout(() => (highlightedRow = null), 1200);
    } catch (error) {
      actionMessage =
        error instanceof Error ? error.message : 'Could not change library membership.';
    } finally {
      actionBusy = false;
    }
  }
  async function setHidden(entry: CatalogEntry, hidden: boolean) {
    if (actionBusy) return;
    const id = library.canonicalIdOf(entry.id);
    const target = library.catalog.find((candidate) => candidate.id === id) ?? { ...entry, id };
    const record = library.recordFor(id);
    const base = structuredClone(
      library.draftFor(target, record?.tracking.deleted ?? true).tracking
    );
    actionBusy = true;
    actionMessage = '';
    if (hidden) temporarilyVisibleHiddenIds.add(id);
    try {
      await library.saveEntryTracking(
        target,
        { ...base, hidden },
        {
          base,
          tracked: Boolean(record && !record.tracking.deleted)
        }
      );
      if (!hidden) temporarilyVisibleHiddenIds.delete(id);
    } catch (error) {
      if (hidden) temporarilyVisibleHiddenIds.delete(id);
      actionMessage = error instanceof Error ? error.message : 'Could not change visibility.';
    } finally {
      actionBusy = false;
    }
  }

  function rowHidden(row: ResultRow) {
    const entry = row.expanded ? (row.items[0]?.entry ?? row.root) : row.root;
    return library.recordFor(library.canonicalIdOf(entry.id))?.tracking.hidden ?? false;
  }

  let cellBusy = $state.raw<Record<string, boolean>>({});
  let cellErrors = $state.raw<Record<string, string>>({});
  let customDirectBusy = $state.raw<Record<string, boolean>>({});
  let customDirectErrors = $state.raw<Record<string, string>>({});
  let customDirectReverts = $state.raw<Record<string, CustomRevertEntry>>({});
  let hoverRating = $state.raw<{ key: string; score: number }>();
  class Draft implements CustomDraft {
    value = $state<CustomFieldValue>(null);
    entry: CatalogEntry;
    fieldId: string;
    fieldLabel: string;
    definitionVersion: number;
    expectedVersion: number | null;
    operationId = $state(crypto.randomUUID());
    error = $state<string>();
    conflict = $state(false);
    conflictReady = $state(false);
    busy = $state(false);

    constructor(
      entry: CatalogEntry,
      fieldId: string,
      fieldLabel: string,
      value: CustomFieldValue,
      definitionVersion: number,
      expectedVersion: number | null
    ) {
      this.entry = entry;
      this.fieldId = fieldId;
      this.fieldLabel = fieldLabel;
      this.value = value;
      this.definitionVersion = definitionVersion;
      this.expectedVersion = expectedVersion;
    }
  }
  const customDrafts = new SvelteMap<string, CustomDraft>();

  const effectiveContext = $derived(applyExplorerFieldAliases(context, fieldPreferences));
  const fieldById = $derived(new Map(effectiveContext.fields.map((field) => [field.id, field])));
  const customDefById = $derived(
    new Map((library.customDefinitions ?? []).map((definition) => [definition.id, definition]))
  );
  const customRecordByKey = $derived(
    new Map(
      (library.customValueRecords ?? []).map((record) => [
        `${record.entryId}:${record.fieldId}`,
        record
      ])
    )
  );
  const customOptionLabelsByDefId = $derived(
    new Map(
      (library.customDefinitions ?? [])
        .filter((def) => def.type === 'single-choice' || def.type === 'multiple-choice')
        .map((def) => [def.id, customOptionLabels(def.options)])
    )
  );
  const customDraftAlerts = $derived(
    Array.from(customDrafts.entries())
      .map(([key, draft]) => ({
        key,
        draft,
        definition: customDefById.get(draft.fieldId)
      }))
      .filter(({ draft, definition }) => Boolean(draft.error || !definition))
  );

  function customKey(entryId: string, fieldId: string) {
    return `${entryId}:${fieldId}`;
  }
  function customRecord(entryId: string, fieldId: string) {
    return customRecordByKey.get(customKey(entryId, fieldId));
  }
  function customDefinitionForField(fieldId: string) {
    return fieldId.startsWith('custom.') ? customDefById.get(fieldId.slice(7)) : undefined;
  }
  function editCustom(
    entry: CatalogEntry,
    definition: CustomFieldDefinition,
    rowId: string,
    rowIndex?: number
  ) {
    const key = customKey(entry.id, definition.id);
    if (!customDrafts.has(key)) {
      const record = customRecord(entry.id, definition.id);
      customDrafts.set(
        key,
        new Draft(
          entry,
          definition.id,
          definition.label,
          structuredClone(record?.value ?? null),
          definition.version,
          record?.version ?? null
        )
      );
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
    const opts = resolveFieldFormatting(formatting, `custom.${definition.id}`);
    const labels =
      definition.type === 'single-choice' || definition.type === 'multiple-choice'
        ? (customOptionLabelsByDefId.get(definition.id) ?? customOptionLabels(definition.options))
        : undefined;
    return formatCustomFieldText(definition, value, opts, labels);
  }
  function clearCustomDirectRevert(key: string) {
    const existing = customDirectReverts[key];
    if (!existing) return;
    clearTimeout(existing.timer);
    const next = { ...customDirectReverts };
    delete next[key];
    customDirectReverts = next;
  }
  async function saveDirectCustomField(
    entry: CatalogEntry,
    definition: CustomFieldDefinition,
    nextValue: CustomFieldValue,
    recordRevert = true
  ) {
    const key = customKey(entry.id, definition.id);
    if (customDirectBusy[key]) return;
    const record = customRecord(entry.id, definition.id);
    const previousValue = structuredClone(record?.value ?? null);
    if (JSON.stringify(previousValue) === JSON.stringify(nextValue)) return;
    const parsed = customFieldValueSchema(definition).safeParse(nextValue);
    if (!parsed.success) {
      customDirectErrors = {
        ...customDirectErrors,
        [key]: parsed.error.issues[0]?.message ?? 'Invalid value.'
      };
      return;
    }
    customDirectBusy = { ...customDirectBusy, [key]: true };
    if (customDirectErrors[key]) {
      const nextErr = { ...customDirectErrors };
      delete nextErr[key];
      customDirectErrors = nextErr;
    }
    try {
      const response = await library.request('custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          kind: 'set-value',
          entryId: entry.id,
          fieldId: definition.id,
          definitionVersion: definition.version,
          expectedVersion: record?.version ?? null,
          value: parsed.data
        })
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        customDirectErrors = {
          ...customDirectErrors,
          [key]: data?.message || 'Could not save custom field.'
        };
        if (response.status === 409) await library.refresh(false);
        return;
      }
      if (isCustomFieldValueRecord(data?.value) && library.applyCustomFieldValue) {
        library.applyCustomFieldValue(data.value);
      } else {
        await library.refresh(false);
      }
      if (recordRevert) {
        clearCustomDirectRevert(key);
        const timer = setTimeout(() => clearCustomDirectRevert(key), 6000);
        customDirectReverts = {
          ...customDirectReverts,
          [key]: { entry, definition, previous: previousValue, timer }
        };
      } else {
        clearCustomDirectRevert(key);
      }
    } catch (error) {
      customDirectErrors = {
        ...customDirectErrors,
        [key]: error instanceof Error ? error.message : 'Could not save custom field.'
      };
    } finally {
      const nextBusy = { ...customDirectBusy };
      delete nextBusy[key];
      customDirectBusy = nextBusy;
    }
  }
  async function revertDirectCustomField(entry: CatalogEntry, definition: CustomFieldDefinition) {
    const key = customKey(entry.id, definition.id);
    const rev = customDirectReverts[key];
    if (!rev) return;
    await saveDirectCustomField(entry, definition, rev.previous, false);
  }
  async function saveCustom(
    entry: CatalogEntry,
    definition: CustomFieldDefinition,
    overwrite = false
  ) {
    const key = customKey(entry.id, definition.id);
    const draft = customDrafts.get(key);
    if (!draft || draft.busy) return;
    const parsed = customFieldValueSchema(definition).safeParse(draft.value);
    if (!parsed.success) {
      draft.error = parsed.error.issues[0]?.message ?? 'Invalid value.';
      return;
    }
    if (draft.conflict) {
      if (!overwrite || !draft.conflictReady || library.stale || library.syncing) return;
      const current = customDefById.get(definition.id);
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
      customDrafts.delete(key);
      closeCell();
      if (isCustomFieldValueRecord(data?.value) && library.applyCustomFieldValue) {
        library.applyCustomFieldValue(data.value);
      } else {
        await library.refresh(false);
      }
    } catch (error) {
      draft.error = error instanceof Error ? error.message : 'Could not save custom field.';
    } finally {
      if (customDrafts.has(key)) draft.busy = false;
    }
  }
  let cellPulses = $state.raw<Record<string, 'saved' | 'reverted'>>({});
  const pulseTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function cellPulseFor(kind: InlineField | undefined, entryId: string) {
    return kind ? cellPulses[cellKey(entryId, kind)] : undefined;
  }

  function pulseCell(key: string, kind: 'saved' | 'reverted') {
    if (prefersReducedMotion()) return;
    const prev = pulseTimers.get(key);
    if (prev !== undefined) clearTimeout(prev);
    cellPulses = { ...cellPulses, [key]: kind };
    pulseTimers.set(
      key,
      setTimeout(() => {
        pulseTimers.delete(key);
        const next = { ...cellPulses };
        delete next[key];
        cellPulses = next;
      }, 480)
    );
  }

  let cleanupHeaderGesture: (() => void) | null = null;

  onDestroy(() => {
    cleanupHeaderGesture?.();
    cleanupHeaderGesture = null;
    clearTimeout(highlightTimer);
    for (const entry of Object.values(reverts)) clearTimeout(entry.timer);
    for (const entry of Object.values(customDirectReverts)) clearTimeout(entry.timer);
    for (const timer of pulseTimers.values()) clearTimeout(timer);
    pulseTimers.clear();
  });

  function inlineField(id: string): InlineField | undefined {
    if (id === 'status' || id === 'rating' || id === 'favourite' || id === 'priority') return id;
    if (id === 'tag') return 'tags';
    if (id === 'tracking.review') return 'review';
    if (id.startsWith('tracking.history.')) return 'history';
    if (id.startsWith('tracking.progress.') && id !== 'tracking.progress.format') return 'progress';
    return undefined;
  }
  function progressFieldMatchesFormat(fieldId: string, format: CatalogEntry['format']): boolean {
    switch (fieldId) {
      case 'tracking.progress.minutes':
        return format === 'movie' || format === 'episode';
      case 'tracking.progress.pages':
        return format === 'volume' || format === 'chapter' || format === 'issue';
      case 'tracking.progress.percentage':
        return format === 'series' || format === 'season';
      default:
        return false;
    }
  }
  function inlineFieldForEntry(
    fieldId: string,
    entry: CatalogEntry,
    tracked: Tracking | null
  ): InlineField | undefined {
    const kind = inlineField(fieldId);
    if (kind !== 'progress') return kind;
    if (!progressFieldMatchesFormat(fieldId, entry.format)) return undefined;
    if (
      tracked?.status === 'completed' &&
      entry.format !== 'series' &&
      entry.format !== 'season' &&
      progressBound(entry) !== null
    ) {
      return undefined;
    }
    return kind;
  }
  function rowCellMode(field: ExplorerField, entry: CatalogEntry, item: LibraryEntry | undefined) {
    const tracked = item && trackedIds.has(item.entry.id) ? item.tracking : null;
    const cellKind = inlineFieldForEntry(field.id, entry, tracked);
    if (field.id === 'title') return { cellKind: undefined, cellReadOnly: false };
    if (field.category === 'custom') {
      const def = customDefinitionForField(field.id);
      const applies = Boolean(def && customFieldApplies(def, entry.format));
      return { cellKind: undefined, cellReadOnly: !applies };
    }
    return { cellKind, cellReadOnly: !cellKind };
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
      pulseCell(key, 'saved');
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
      pulseCell(key, 'reverted');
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
  function minResizeWidth(field: ExplorerField): number {
    return inlineField(field.id) === 'rating' ? 116 : MIN_COLUMN_WIDTH;
  }
  function starLabel(score: number): string {
    const stars = score / 2;
    return `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  }
  function ratingCellKeyboard(
    event: KeyboardEvent,
    entry: CatalogEntry,
    rating: number | null,
    quarter = false
  ) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const group = event.currentTarget as HTMLElement;
    const step = quarter ? 0.5 : 1;
    const current =
      typeof rating === 'number'
        ? Math.max(1, Math.min(10, quarter ? Math.round(rating * 2) / 2 : Math.round(rating)))
        : null;
    let next: number | null | undefined;
    let handled = false;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      handled = true;
      next = current === null ? 1 : Math.max(1, current - step);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      handled = true;
      next = current === null ? 1 : Math.min(10, current + step);
    } else if (event.key === 'Home') {
      handled = true;
      next = 1;
    } else if (event.key === 'End') {
      handled = true;
      next = 10;
    } else if (event.key >= '1' && event.key <= '5') {
      handled = true;
      next = Number(event.key) * 2;
    } else if (event.key === '0' || event.key === 'Backspace' || event.key === 'Delete') {
      handled = true;
      next = null;
    }
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
    if (next === undefined || next === rating) return;
    const targetScore = next ?? 1;
    void saveDirectField(entry, 'rating', next).then(() => {
      group.querySelector<HTMLButtonElement>(`button[data-star-score="${targetScore}"]`)?.focus();
    });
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
    const rowIndex = visibleRowIndexById.get(rowId) ?? -1;
    const fieldIndex = tableFieldIndexById.get(fieldId) ?? -1;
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

  let activePanel = $state<'filters' | 'display' | null>(null);
  let viewport: HTMLDivElement;
  let viewportWidth = $state(0);

  let searchOverride = $state.raw<{
    controller: ExplorerController;
    baseSearch: string;
    raw: string;
  } | null>(null);
  const searchDraft = $derived(
    searchOverride &&
      searchOverride.controller === controller &&
      searchOverride.baseSearch === controller.working.query.search
      ? searchOverride.raw
      : controller.working.query.search
  );

  const isEnabled = (field: ExplorerField) => fieldPreferences?.isEnabled(field) ?? true;
  const defaultTableInclude = (field: ExplorerField) =>
    fieldPreferences ? isEnabled(field) : Boolean(field.present);
  const formatting = $derived(
    mergeExplorerFormatting(library.displayFormatting, controller.working.display.formatting)
  );
  const editTrigger = $derived(effectiveEditTrigger(formatting));
  const tableSettings = $derived(controller.working.display.tableSettings);
  const tableDensity = $derived(effectiveTableDensity(tableSettings));
  const chipRows = $derived(tableDensity === 'compact' ? 1 : tableDensity === 'spacious' ? 3 : 2);
  const showTableThumbnails = $derived(Boolean(tableSettings.thumbnails));
  const tableFields = $derived(
    orderPinnedTableFields(
      resolveTableFields(
        effectiveContext.fields,
        tableSettings.columns,
        isEnabled,
        defaultTableInclude
      ),
      tableSettings.columnOptions
    )
  );
  const cardFields = $derived(
    resolveCardFields(
      effectiveContext.fields,
      controller.working.display.cardSettings.fields,
      isEnabled
    )
  );
  const tableFieldIndexById = $derived(
    new Map(tableFields.map((field, index) => [field.id, index]))
  );
  let measuredColWidths = $state.raw<Record<string, number>>({});
  let resizingColumn = $state.raw<{ fieldId: string; width: number } | null>(null);
  let draggingColumn = $state<string | null>(null);
  let dragOffsetX = $state(0);
  let columnDropTarget = $state.raw<{ fieldId: string; position: 'before' | 'after' } | null>(null);
  let columnMenuPopover = $state.raw<{ fieldId: string; anchor: HTMLElement } | null>(null);
  let suppressHeaderClick = false;
  let previousTableFieldIds: string[] | null = null;
  let columnAnimVersion = 0;

  const activeColumnWidths = $derived.by(() => {
    const saved = tableSettings.widths;
    if (!resizingColumn) return saved;
    return { ...saved, [resizingColumn.fieldId]: resizingColumn.width };
  });
  const tableColumns = $derived(
    tableFields.map((field) => {
      const base = columnTrack(field);
      const custom = activeColumnWidths?.[field.id];
      if (custom === undefined) return base;
      const clamped = clampColumnWidth(custom, minResizeWidth(field));
      return { min: clamped, track: `${clamped}px` };
    })
  );
  const actionsPinned = $derived(tableSettings.columnOptions?.['quick-actions']?.pin === 'right');
  const tableGridTemplate = $derived(`${tableColumns.map((col) => col.track).join(' ')} 152px`);
  const tableMinWidth = $derived(tableColumns.reduce((sum, col) => sum + col.min, 152));
  const activeFilter = $derived(controller.working.query.filter);
  const activeSorts = $derived(controller.working.query.sorts);
  const activeGroups = $derived(controller.working.query.groups ?? []);
  const sortInfoByField = $derived(
    new Map(
      activeSorts.map((rule, index) => [
        rule.fieldId,
        { direction: rule.direction, rank: index + 1 }
      ])
    )
  );
  const groupInfoByField = $derived(
    new Map(activeGroups.map((rule, index) => [rule.fieldId, { rule, rank: index + 1 }]))
  );
  const activeFilterFields = $derived(
    new Set(
      tableFields
        .filter((field) => hasColumnFilter(activeFilter, field.id))
        .map((field) => field.id)
    )
  );
  const tablePresentations = $derived(
    tableFields.map((field) =>
      resolveColumnPresentation(field, tableSettings.columnOptions?.[field.id])
    )
  );
  const stickyOffsets = $derived(
    computeStickyOffsets([
      ...tableFields.map((field, index) => {
        const baseMin = columnTrack(field).min;
        const custom = activeColumnWidths?.[field.id];
        const liveWidth =
          resizingColumn?.fieldId === field.id
            ? resizingColumn.width
            : (measuredColWidths[field.id] ??
              (custom !== undefined ? clampColumnWidth(custom, minResizeWidth(field)) : baseMin));
        return {
          id: field.id,
          effectivePin: tablePresentations[index].effectivePin,
          width: liveWidth
        };
      }),
      ...(actionsPinned
        ? [{ id: 'quick-actions', effectivePin: 'right' as const, width: 152 }]
        : [])
    ])
  );
  const tableColumnsMeta = $derived(
    tableFields.map((field, colIndex) => {
      const kind = inlineField(field.id);
      const presentation = tablePresentations[colIndex];
      const titleFlowOverride =
        field.id === 'title' &&
        (tableSettings.columnOptions?.title?.wrap !== undefined ||
          tableSettings.columnOptions?.title?.truncate !== undefined);
      const textFlowClass =
        !presentation.supportsTextFlow || (field.id === 'title' && !titleFlowOverride)
          ? undefined
          : presentation.wrap
            ? presentation.truncate
              ? 'cell-flow-clamp'
              : 'cell-flow-wrap'
            : presentation.truncate
              ? 'cell-flow-truncate'
              : 'cell-flow-clip';
      return {
        field,
        colIndex,
        kind,
        presentation,
        sticky: stickyOffsets.get(field.id),
        textFlowClass,
        sortInfo: sortInfoByField.get(field.id),
        groupInfo: groupInfoByField.get(field.id),
        grouped: groupInfoByField.has(field.id),
        filtered: activeFilterFields.has(field.id),
        hasFormatOverride: hasFieldFormattingOverride(
          controller.working.display.formatting,
          field.id
        ),
        baseMin: columnTrack(field).min,
        currentWidth: activeColumnWidths?.[field.id]
      };
    })
  );
  const activeColumnMenu = $derived.by(() => {
    if (isGrid || !columnMenuPopover) return null;
    const col = tableColumnsMeta.find((item) => item.field.id === columnMenuPopover?.fieldId);
    return col ? { col, anchor: columnMenuPopover.anchor } : null;
  });

  function observeHeaderRowWidths(key: unknown): Attachment<HTMLElement> {
    void key;
    return (row) => {
      const sync = () => {
        const next: Record<string, number> = {};
        let changed = false;
        const ths = row.querySelectorAll<HTMLElement>('th[data-col-id]');
        for (const th of ths) {
          const id = th.dataset.colId;
          if (!id) continue;
          const width = Math.round(th.getBoundingClientRect().width);
          if (width > 0) {
            next[id] = width;
            if (measuredColWidths[id] !== width) changed = true;
          }
        }
        const nextKeys = Object.keys(next);
        const prevKeys = Object.keys(measuredColWidths);
        if (changed || nextKeys.length !== prevKeys.length) {
          measuredColWidths = next;
        }
      };
      sync();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(() => sync());
      observer.observe(row);
      for (const th of row.querySelectorAll<HTMLElement>('th[data-col-id]')) {
        observer.observe(th);
      }
      return () => observer.disconnect();
    };
  }

  function commitTableSettings(next: TableSettings) {
    controller.updateDisplay({ tableSettings: normalizeTableSettings(next) }, { immediate: true });
  }

  function updateTableSettings(patch: Partial<TableSettings>) {
    commitTableSettings({ ...controller.working.display.tableSettings, ...patch });
  }

  function updateColumnOption(fieldId: string, patch: ColumnOptionPatch) {
    commitTableSettings(
      patchColumnOption(controller.working.display.tableSettings, fieldId, patch)
    );
  }

  function updateColumnFormat(fieldId: string, patch: Partial<FieldFormattingOverride>) {
    const next = patchFieldFormatting(controller.working.display.formatting, fieldId, patch);
    if (next === undefined) {
      const display = { ...controller.working.display };
      delete display.formatting;
      controller.updateDisplay(display, { immediate: true });
    } else {
      controller.updateDisplay({ formatting: next }, { immediate: true });
    }
  }

  function resetColumnSettings(fieldId: string) {
    const nextTable = resetColumnCustomization(controller.working.display.tableSettings, fieldId);
    const nextFormatting = resetFieldFormatting(controller.working.display.formatting, fieldId);
    const display = {
      ...controller.working.display,
      tableSettings: normalizeTableSettings(nextTable)
    };
    if (nextFormatting === undefined) delete display.formatting;
    else display.formatting = nextFormatting;
    controller.updateDisplay(display, { immediate: true });
  }

  function focusColumnMenuTrigger(fieldId: string, preferred?: HTMLElement | null) {
    void tick().then(() => {
      if (preferred?.isConnected) {
        preferred.focus();
        return;
      }
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(fieldId) : fieldId;
      viewport?.querySelector<HTMLElement>(`th[data-col-id="${escaped}"] .th-menu`)?.focus();
    });
  }

  function hideTableColumn(fieldId: string) {
    if (fieldId === 'title') return;
    const currentIndex = tableFields.findIndex((item) => item.id === fieldId);
    const fallbackId =
      tableFields[currentIndex + 1]?.id ?? tableFields[currentIndex - 1]?.id ?? 'title';
    const current =
      controller.working.display.tableSettings.columns ?? tableFields.map((item) => item.id);
    updateTableSettings({ columns: current.filter((id) => id !== fieldId) });
    focusColumnMenuTrigger(fallbackId);
  }

  function handleColumnSort(field: ExplorerField, multi: boolean) {
    if (!field.sortable) return;
    updateSorts(cycleHeaderSort(activeSorts, field, multi));
  }

  function setColumnSort(field: ExplorerField, direction: 'asc' | 'desc' | null) {
    if (!field.sortable) return;
    if (direction === null) {
      updateSorts(activeSorts.filter((rule) => rule.fieldId !== field.id));
      return;
    }
    updateSorts([{ fieldId: field.id, direction, missing: 'last' }]);
  }

  function toggleColumnMenu(fieldId: string, anchor: HTMLElement) {
    if (columnMenuPopover?.fieldId === fieldId) {
      columnMenuPopover = null;
      return;
    }
    columnMenuPopover = { fieldId, anchor };
  }

  function fitColumnToContents(field: ExplorerField) {
    const width = measureColumnFitWidth(
      viewport,
      field.id,
      minResizeWidth(field),
      showTableThumbnails
    );
    updateTableSettings({
      widths: {
        ...(controller.working.display.tableSettings.widths ?? {}),
        [field.id]: width
      }
    });
  }

  function resetColumnWidth(fieldId: string) {
    const saved = controller.working.display.tableSettings.widths;
    if (!saved || !(fieldId in saved)) return;
    const next = { ...saved };
    delete next[fieldId];
    updateTableSettings({ widths: next });
  }

  function startColumnResize(event: PointerEvent, field: ExplorerField) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    cleanupHeaderGesture?.();
    const th = (event.currentTarget as HTMLElement | null)?.closest('th');
    const minW = minResizeWidth(field);
    const measured = th?.getBoundingClientRect().width ?? 0;
    const startWidth =
      measured > 0 ? measured : (activeColumnWidths?.[field.id] ?? columnTrack(field).min);
    const startX = event.clientX;
    let latestWidth = clampColumnWidth(startWidth, minW);
    let moved = false;

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (Math.abs(dx) > 0) moved = true;
      latestWidth = clampColumnWidth(startWidth + dx, minW);
      resizingColumn = { fieldId: field.id, width: latestWidth };
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cleanupHeaderGesture = null;
    };
    const onUp = () => {
      cleanup();
      resizingColumn = null;
      if (moved) {
        updateTableSettings({
          widths: {
            ...(controller.working.display.tableSettings.widths ?? {}),
            [field.id]: latestWidth
          }
        });
      }
    };
    const onCancel = () => {
      cleanup();
      resizingColumn = null;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    cleanupHeaderGesture = cleanup;
  }

  function startColumnDrag(event: PointerEvent, field: ExplorerField) {
    if (field.id === 'title' || event.button !== 0 || event.pointerType === 'touch') return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (targetEl?.closest('.th-resize, .th-menu')) return;
    const th = event.currentTarget as HTMLElement;
    const thead = th.closest('thead');
    if (!thead) return;
    cleanupHeaderGesture?.();
    const columnOptions = controller.working.display.tableSettings.columnOptions;
    const dragZone = columnOptions?.[field.id]?.pin ?? 'center';
    const startX = event.clientX;
    const startScrollLeft = viewport?.scrollLeft ?? 0;
    const initialHeaders = Array.from(thead.querySelectorAll<HTMLElement>('th[data-col-id]'))
      .filter((node) => {
        const colId = node.dataset.colId;
        if (!colId || colId === 'title') return false;
        return (columnOptions?.[colId]?.pin ?? 'center') === dragZone;
      })
      .map((node) => {
        const rect = node.getBoundingClientRect();
        return {
          id: node.dataset.colId!,
          left: rect.left,
          right: rect.right,
          width: rect.width
        };
      });
    let active = false;

    const hitTarget = (
      clientX: number
    ): { fieldId: string; position: 'before' | 'after' } | null => {
      if (!initialHeaders.length) return null;
      const x = clientX + ((viewport?.scrollLeft ?? 0) - startScrollLeft);
      for (const col of initialHeaders) {
        if (x >= col.left && x <= col.right) {
          if (col.id === field.id) return null;
          return { fieldId: col.id, position: x < col.left + col.width / 2 ? 'before' : 'after' };
        }
      }
      const first = initialHeaders[0];
      const last = initialHeaders[initialHeaders.length - 1];
      if (x < first.left) {
        return first.id === field.id ? null : { fieldId: first.id, position: 'before' };
      }
      if (x > last.right) {
        return last.id === field.id ? null : { fieldId: last.id, position: 'after' };
      }
      return null;
    };

    const onMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      if (!active && Math.abs(dx) < 5) return;
      if (!active) {
        active = true;
        draggingColumn = field.id;
        suppressHeaderClick = true;
      }
      dragOffsetX = dx;
      columnDropTarget = hitTarget(moveEvent.clientX);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cleanupHeaderGesture = null;
    };
    const finish = (commit: boolean) => {
      cleanup();
      const fromId = draggingColumn;
      const drop = columnDropTarget;
      const releasedOffset = dragOffsetX;
      const next =
        commit && fromId && drop
          ? reorderTableColumn(
              controller.working.display.tableSettings.columns ??
                tableFields.map((item) => item.id),
              fromId,
              drop.fieldId,
              drop.position,
              fieldById.has('title'),
              controller.working.display.tableSettings.columnOptions
            )
          : null;
      draggingColumn = null;
      dragOffsetX = 0;
      columnDropTarget = null;
      if (active) {
        setTimeout(() => {
          suppressHeaderClick = false;
        }, 0);
      }
      if (next) {
        updateTableSettings({ columns: next });
      } else if (active && fromId && Math.abs(releasedOffset) > 1 && !prefersReducedMotion()) {
        const selector = `th[data-col-id="${CSS.escape(fromId)}"], td[data-field-id="${CSS.escape(fromId)}"]`;
        for (const el of viewport?.querySelectorAll<HTMLElement>(selector) ?? []) {
          if (typeof el.animate === 'function') {
            el.animate([{ translate: `${releasedOffset}px 0px` }, { translate: '0px 0px' }], {
              duration: 150,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
            });
          }
        }
      }
    };
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    cleanupHeaderGesture = cleanup;
  }
  const collapsedGroups = new SvelteMap<string, boolean>();
  function updateGroups(groups: ExplorerGroupRule[]) {
    collapsedGroups.clear();
    controller.updateQuery({ groups }, { immediate: true });
  }
  function hasInvalidCustomOption(group: ExplorerFilterGroup): boolean {
    return group.children.some((node) => {
      if (node.kind === 'group') return hasInvalidCustomOption(node);
      const field = fieldById.get(node.fieldId);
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
  const isGrid = $derived(controller.working.display.layout === 'cards');
  $effect.pre(() => {
    const nextIds = isGrid ? null : tableFields.map((field) => field.id);
    const prevIds = previousTableFieldIds;
    previousTableFieldIds = nextIds;
    if (!nextIds || !prevIds) return;
    if (nextIds.length === prevIds.length && nextIds.every((id, i) => id === prevIds[i])) return;
    untrack(() => {
      const snapshot = snapshotTableColumns(viewport, prevIds, nextIds);
      if (!snapshot) return;
      const version = ++columnAnimVersion;
      void tick().then(() => {
        if (version === columnAnimVersion && !isGrid) {
          playTableColumnTransition(viewport, snapshot);
        }
      });
    });
  });
  const showStatusBar = $derived(controller.working.display.statusBar);
  const moveLeadingThe = $derived(controller.working.query.moveLeadingThe);
  const cardSettings = $derived(controller.working.display.cardSettings);
  const cardLayout = $derived(cardSettings.layout);
  const isShelf = $derived(isGrid && cardLayout === 'shelf');
  const isList = $derived(isGrid && cardLayout === 'list');
  const rollups = $derived(context.rollups);
  const source = $derived(context.active);
  const trackedIds = $derived(context.activeById);
  function itemStatus(item: LibraryEntry) {
    return trackedIds.has(item.entry.id) ? displayStatus(item) : 'Untracked';
  }
  const parsedSearch = $derived(parseQuickFilter(searchDraft, effectiveContext.fields));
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
      context: effectiveContext,
      moveLeadingThe,
      temporarilyVisibleHiddenIds,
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
  const groups = $derived(groupLibrary(filtered, context.catalogIndex.byId, context.aliases));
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
  function rowEntry(row: ResultRow): CatalogEntry {
    return row.expanded ? row.items[0].entry : row.root;
  }
  function rowIdOf(row: ResultRow): string {
    return rowEntry(row).id;
  }
  const seriesDerivedFieldIds = new Set([
    'seasonCount',
    'episodeCount',
    'watchedEpisodes',
    'remainingEpisodes',
    'nextEpisode',
    'completion'
  ]);
  const resultRows = $derived.by<ResultRow[]>(() => {
    const nextRows: ResultRow[] = groups.flatMap(({ root, items }) =>
      expandsTvParts(root, items)
        ? items.map((item, index) => ({
            root,
            items: [item],
            expanded: true,
            groupHeading: index === 0 && !items.some(({ entry }) => entry.id === root.id)
          }))
        : [{ root, items }]
    );
    if (
      (!isGrid && activeSorts.some((sort) => sort.fieldId.startsWith('custom.'))) ||
      activeSorts.some((sort) => seriesDerivedFieldIds.has(sort.fieldId))
    ) {
      sortExplorerRows(effectiveContext, nextRows, activeSorts, rowEntry, moveLeadingThe);
    }
    const limit = controller.working.query.limit;
    return limit == null || activeGroups.length ? nextRows : nextRows.slice(0, limit);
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
  const openGroups = new SvelteMap<string, boolean>();
  const rows = $derived(resultRows.map((row) => ({ id: rowIdOf(row), original: row })));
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
        if (collapsedGroups.get(group.key)) continue;
        if (group.children.length) {
          visit(group.children, groupPath);
          continue;
        }
        const ids = new Set(group.matches.map((match) => match.entry.id));
        const matching = new Set<ResultRow>();
        for (const id of ids) for (const row of byEntry.get(id) ?? []) matching.add(row);
        const groupRows = Array.from(matching)
          .sort((a, b) => rowOrder.get(a)! - rowOrder.get(b)!)
          .map((row) => ({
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
            key: `rows:${group.key}:${rowIdOf(first)}`,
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
          item.kind === 'rows' ? item.rows.map((row) => ({ id: rowIdOf(row), original: row })) : []
        )
      : rows
  );
  const visibleRowIndexById = $derived(new Map(visibleRows.map((row, idx) => [row.id, idx])));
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
  const virtualIndexByRowId = $derived.by(() => {
    const map = new Map<string, number>();
    if (activeGroups.length) {
      groupedItems.forEach((item, index) => {
        if (item.kind !== 'rows') return;
        for (const row of item.rows) {
          const id = rowIdOf(row);
          if (!map.has(id)) map.set(id, index);
        }
      });
    } else {
      rows.forEach((row, index) => {
        map.set(row.id, Math.floor(index / columnCount));
      });
    }
    return map;
  });
  function virtualIndexForRow(id: string) {
    return virtualIndexByRowId.get(id) ?? -1;
  }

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
    entries: {
      item: GroupVirtualItem;
      virtualRow: ReturnType<typeof $virtualizer.getVirtualItems>[number];
    }[];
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
  const virtualTableRows = $derived.by(() => {
    if (isGrid || activeGroups.length) return [];
    const list: {
      virtualRow: ReturnType<typeof $virtualizer.getVirtualItems>[number];
      row: (typeof rows)[number];
    }[] = [];
    for (const virtualRow of $virtualizer.getVirtualItems()) {
      const row = rows[virtualRow.index];
      if (row) list.push({ virtualRow, row });
    }
    return list;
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
    const tableRowEstimate =
      tableDensity === 'compact'
        ? showTableThumbnails
          ? 48
          : 38
        : tableDensity === 'spacious'
          ? showTableThumbnails
            ? 82
            : 68
          : showTableThumbnails
            ? 64
            : 52;
    untrack(() => {
      $virtualizer.setOptions({
        count,
        horizontal: shelf,
        getItemKey: (index) => (grouped ? items[index].key : index),
        estimateSize: (index) =>
          grouped && items[index].kind !== 'rows'
            ? shelf
              ? width + spacing
              : 48
            : shelf
              ? width + spacing
              : cards && !list
                ? (artwork ? width * 1.5 : 0) + 80 + spacing
                : cards
                  ? 64 + spacing
                  : tableRowEstimate,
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
  const resultLayoutKey = $derived(
    `${isGrid ? (isShelf ? 'shelf' : 'cards') : 'table'}:${activeGroups.length}`
  );
  let resultAnimVersion = 0;
  let measurementVersion = 0;

  $effect(() => {
    void columnCount;
    void isGrid;
    void isShelf;
    void isList;
    void cardSettings.width;
    void cardSettings.spacing;
    void cardSettings.artwork;
    void cardSettings.fields;
    void tableDensity;
    void showTableThumbnails;
    void tableSettings.columnOptions;
    void tableSettings.widths;
    void viewportWidth;
    const shelf = isShelf;
    const version = ++measurementVersion;
    const frame = requestAnimationFrame(() => {
      untrack(() => $virtualizer.measure());
      void tick().then(() => {
        if (version !== measurementVersion || !viewport) return;
        const sizes = Array.from(
          viewport.querySelectorAll<HTMLElement>('.virtual-row[data-index]'),
          (node) =>
            [Number(node.dataset.index), shelf ? node.offsetWidth : node.offsetHeight] as const
        );
        untrack(() => {
          for (const [index, size] of sizes) $virtualizer.resizeItem(index, size);
        });
      });
    });
    return () => {
      ++measurementVersion;
      cancelAnimationFrame(frame);
    };
  });

  let previousColumns = 0;
  let previousCardLayout = '';
  let pendingFocus:
    { id: string; controlIndex: number; active: HTMLElement; endpoint?: boolean } | undefined;
  function restoreFocus(node: HTMLElement) {
    const pendingItem = pendingFocus;
    if (!pendingItem || node.dataset.resultId !== pendingItem.id) return;
    if (document.activeElement !== document.body && document.activeElement !== pendingItem.active) {
      pendingFocus = undefined;
      return;
    }
    const controls = node.querySelectorAll<HTMLElement>('button, summary, input, select, a[href]');
    const control = pendingItem.endpoint
      ? Array.from(controls).find(
          (element) => !element.matches(':disabled') && element.getClientRects().length > 0
        )
      : controls[pendingItem.controlIndex];
    pendingFocus = undefined;
    control?.focus();
    if (control && pendingItem.endpoint)
      node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const restoreMountedResult: Attachment<HTMLElement> = (node) => {
    if (pendingFocus?.id === node.dataset.resultId) {
      void tick().then(() => {
        if (node.isConnected) restoreFocus(node);
      });
    }
  };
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
        let nextPending = pendingFocus;
        if (active instanceof HTMLElement && viewport?.contains(active)) {
          const resultEl = active.closest<HTMLElement>('[data-result-id]');
          const resultId = resultEl?.dataset.resultId;
          const controlIndex = resultEl
            ? Array.from(
                resultEl.querySelectorAll<HTMLElement>('button, summary, input, select, a[href]')
              ).indexOf(active)
            : -1;
          nextPending =
            resultId && controlIndex >= 0 ? { id: resultId, controlIndex, active } : undefined;
        } else if (active !== document.body) {
          nextPending = undefined;
        }
        pendingFocus = nextPending = nextPending && { ...nextPending };
        if (!nextPending) return;
        void tick().then(() => {
          if (pendingFocus !== nextPending) return;
          if (
            document.activeElement !== document.body &&
            document.activeElement !== nextPending.active
          ) {
            pendingFocus = undefined;
            return;
          }
          const target = Array.from(
            viewport.querySelectorAll<HTMLElement>('[data-result-id]')
          ).find((node) => node.dataset.resultId === nextPending.id);
          if (target) {
            restoreFocus(target);
          } else {
            const index = virtualIndexForRow(nextPending.id);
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

  const measureRow: Attachment<HTMLElement> = (node) => {
    untrack(() => $virtualizer.measureElement(node));
    return () => untrack(() => $virtualizer.measureElement(null));
  };
  const dismissableDetails: Attachment<HTMLDetailsElement> = (details) => {
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !details.open) return;
      event.preventDefault();
      event.stopPropagation();
      details.open = false;
      details.querySelector<HTMLElement>('summary')?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!details.open) return;
      if (event.target instanceof Node && !details.contains(event.target)) {
        details.open = false;
      }
    };
    details.addEventListener('keydown', onKeydown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      details.removeEventListener('keydown', onKeydown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  };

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
  function fieldContextFor(
    entry: CatalogEntry,
    item: LibraryEntry | undefined
  ): ExplorerFieldContext {
    const tracking = item && trackedIds.has(entry.id) ? item.tracking : null;
    return {
      entry,
      tracking,
      consumption: context.consumption,
      rollups: context.rollups,
      childRollupStatus: context.childRollupStatus,
      library: true,
      ownedEditionIds: context.ownedEditionIds,
      catalogIndex: context.catalogIndex,
      currentDay: context.currentDay
    };
  }
  function fieldValue(field: ExplorerField, row: ResultRow, item: LibraryEntry | undefined) {
    const entry = item?.entry ?? row.root;
    const fieldCtx = fieldContextFor(entry, item);
    if (field.id.startsWith('custom.')) {
      const definition = customDefinitionForField(field.id);
      if (!definition) return '—';
      const labels =
        definition.type === 'single-choice' || definition.type === 'multiple-choice'
          ? (customOptionLabelsByDefId.get(definition.id) ?? customOptionLabels(definition.options))
          : undefined;
      return formatScalarFieldText(field, fieldCtx, formatting, {
        customDef: definition,
        customOptionLabels: labels,
        customValue: customRecord(entry.id, definition.id)?.value ?? null
      });
    }
    return formatScalarFieldText(field, fieldCtx, formatting);
  }
  function inlineCellState(
    kind: InlineField,
    target: LibraryEntry,
    item: LibraryEntry | undefined
  ) {
    const tracked = item && trackedIds.has(item.entry.id) ? item.tracking : null;
    const key = cellKey(target.entry.id, kind);
    const rating = tracked?.rating ?? null;
    return {
      tracked,
      key,
      busy: !!cellBusy[key],
      revertable: !!reverts[key],
      cellError: cellErrors[key],
      loved: !!tracked?.favourite,
      rating,
      preview: hoverRating?.key === key ? hoverRating.score : rating,
      activeScore: typeof rating === 'number' ? Math.max(1, Math.min(10, Math.round(rating))) : 1
    };
  }
  function inlineCellValue(
    field: ExplorerField,
    _kind: InlineField,
    row: ResultRow,
    item: LibraryEntry | undefined
  ): string {
    if (field.id === 'status') return item ? itemStatus(item) : 'Untracked';
    return fieldValue(field, row, item);
  }
  function formatCardField(field: ExplorerField, item: LibraryEntry, grouped: boolean): string {
    if (field.id === 'status') return grouped ? displayStatus(item) : itemStatus(item);
    return fieldValue(field, { root: item.entry, items: [item] }, item);
  }
  function describeTableTitle(row: ResultRow) {
    const { root, items, expanded } = row;
    const item = expanded ? items[0] : trackedRoot(row);
    const groupedDetails =
      !expanded &&
      !(root.format === 'series' && !seriesWithNonTvParts.has(root.id)) &&
      !(items.length === 1 && items[0].entry.format === root.format && root.format !== 'series');
    const target = item ?? draftFor(root);
    const completeSeriesTarget: SeriesEntry | null =
      !expanded &&
      root.format === 'series' &&
      (trackedIds.has(root.id) || hasTrackedChildren(row)) &&
      Boolean(rollups.get(root.id)?.allWatched) &&
      rollups.get(root.id)?.status !== 'completed'
        ? root
        : null;
    return { root, items, expanded, groupedDetails, target, completeSeriesTarget };
  }
  function seriesRollupFor(item: LibraryEntry): SeriesRollup | undefined {
    if (item.entry.format !== 'series') return undefined;
    const rollup = rollups.get(item.entry.id);
    if (!rollup) return undefined;
    return trackedIds.has(item.entry.id) || rollup.watched > 0 ? rollup : undefined;
  }
  function progress(item: LibraryEntry) {
    return formatSummaryForItem(item, formatting);
  }
  function setQuery(value: string) {
    controller.updateQuery({ search: value });
  }
  function handleSearchChange(nextRaw: string) {
    const nextText = parseQuickFilter(nextRaw, effectiveContext.fields).textTerm.slice(0, 200);
    searchOverride =
      nextRaw === nextText ? null : { controller, baseSearch: nextText, raw: nextRaw };
    setQuery(nextText);
  }
  function handleSearchCommit(
    predicates: ExplorerFilterPredicate[],
    remainingRaw: string
  ): string | void {
    const nextFilter = mergeQuickFilterPredicates(activeFilter, predicates);
    const filterError = validateExplorerFilter(nextFilter);
    if (filterError) return filterError;
    const nextText = parseQuickFilter(remainingRaw, effectiveContext.fields).textTerm.slice(0, 200);
    searchOverride =
      remainingRaw === nextText ? null : { controller, baseSearch: nextText, raw: remainingRaw };
    controller.updateQuery({ search: nextText, filter: nextFilter }, { immediate: true });
  }
  function updateFilter(filter: ExplorerFilterGroup) {
    controller.updateQuery({ filter }, { immediate: true });
  }
  function updateSorts(next: ExplorerSortRule[]) {
    const layoutKey = resultLayoutKey;
    const ids = prefersReducedMotion() ? null : new Set(rows.map((row) => row.id));
    const snapshot = ids ? snapshotResultPositions(viewport, layoutKey, ids, ids) : null;
    const version = ++resultAnimVersion;
    controller.updateQuery({ sorts: next }, { immediate: true });
    if (snapshot)
      void tick().then(() => {
        if (version === resultAnimVersion)
          playResultTransition(viewport, snapshot, resultLayoutKey);
      });
  }
  async function resetFilters() {
    if (!(await controller.resetFilters())) return;
    searchOverride = null;
    activePanel = null;
  }
  async function resetDisplay() {
    if (!(await controller.resetDisplay())) return;
    activePanel = null;
  }
</script>

{#snippet tableItemLabel(item: LibraryEntry, title: string, rollup: SeriesRollup | undefined)}
  <div class="grow min-w-0">
    <h3 class="truncate">{title}</h3>
    <p>
      {#if item.entry.format === 'series' && !seriesWithNonTvParts.has(item.entry.id)}TV ·
      {/if}{item.entry.year ? item.entry.year + ' · ' : ''}{itemStatus(item)}
    </p>
    {#if rollup && item.entry.format === 'series'}
      <p>
        {rollup.watched} / {rollup.total} episodes watched{rollup.complete
          ? ''
          : ' · Incomplete episode data'}
      </p>
      {#if trackedIds.has(item.entry.id) && rollup.next && identifiableNext(item.entry, rollup.next)}<p>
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
          color="var(--rating)"
          fill="var(--rating)"
          aria-hidden="true"
        />{item.tracking.rating}{/if}
    </Badge>
  {/if}
{/snippet}

{#snippet customFieldCell(
  field: ExplorerField,
  entry: CatalogEntry,
  rowId: string,
  rowIndex?: number,
  align: TableColumnAlign = 'left',
  item?: LibraryEntry
)}
  {#if customDefinitionForField(field.id)}
    {@render renderCustomFieldCell(
      field,
      customDefinitionForField(field.id)!,
      entry,
      rowId,
      rowIndex,
      align,
      item
    )}
  {/if}
{/snippet}

{#snippet renderCustomFieldCell(
  field: ExplorerField,
  definition: CustomFieldDefinition,
  entry: CatalogEntry,
  rowId: string,
  rowIndex?: number,
  align: TableColumnAlign = 'left',
  item?: LibraryEntry
)}
  {const key = $derived(customKey(entry.id, definition.id))}
  <ExplorerCustomFieldCell
    {field}
    {definition}
    {entry}
    fieldContext={fieldContextFor(entry, item)}
    value={customRecord(entry.id, definition.id)?.value}
    {formatting}
    {editTrigger}
    {align}
    {chipRows}
    draft={customDrafts.get(key)}
    editing={editingCell?.rowId === rowId && editingCell.fieldId === field.id}
    directBusy={Boolean(customDirectBusy[key])}
    directError={customDirectErrors[key] ?? ''}
    directRevertable={Boolean(customDirectReverts[key])}
    onoverflow={isEditableEntry(entry) ? () => openEditor(item ?? draftFor(entry)) : undefined}
    onEdit={() => editCustom(entry, definition, rowId, rowIndex)}
    onChange={changeCustom}
    onSave={(savedEntry, savedDef) => void saveCustom(savedEntry, savedDef)}
    onCancel={() => {
      customDrafts.delete(key);
      closeCell();
    }}
    onDirectSave={(nextValue) => void saveDirectCustomField(entry, definition, nextValue)}
    onDirectRevert={() => void revertDirectCustomField(entry, definition)}
  />
{/snippet}

{#snippet revertButton(
  kind: InlineField,
  field: ExplorerField,
  target: LibraryEntry,
  busy: boolean
)}
  <Button
    variant="ghost"
    size="icon-xs"
    class="size-6 shrink-0 rounded-full text-muted-foreground/75 hover:bg-secondary hover:text-foreground motion-safe:animate-in motion-safe:fade-in-0 duration-150"
    aria-label="Revert {field.label} for {target.entry.title}"
    title="Revert"
    disabled={busy}
    onclick={() => void revertCell(target.entry.id, kind)}
  >
    <RotateCcw class="size-3.5" aria-hidden="true" />
  </Button>
{/snippet}

{#snippet inlineFieldControl(
  kind: InlineField,
  field: ExplorerField,
  rowId: string,
  target: LibraryEntry,
  state: ReturnType<typeof inlineCellState>,
  value: string,
  rowIndex?: number,
  align: TableColumnAlign = 'left',
  item?: LibraryEntry
)}
  {const fieldCtx = $derived(fieldContextFor(target.entry, item))}
  {const fieldFmt = $derived(resolveFieldFormatting(formatting, field.id))}
  {const statusOverride = $derived(field.id === 'status' ? value : undefined)}
  {const rawStatus = $derived(
    field.id === 'status'
      ? state.tracked
        ? (rollups.get(target.entry.id)?.status ?? state.tracked.status)
        : 'untracked'
      : undefined
  )}
  {#if editTrigger === 'readonly'}
    <ExplorerFieldValue
      {field}
      context={fieldCtx}
      {formatting}
      statusLabelOverride={statusOverride}
      rawStatusValue={rawStatus}
      {align}
      {chipRows}
      onoverflow={isEditableEntry(target.entry) ? () => openEditor(target) : undefined}
    />
  {:else if kind === 'favourite'}
    <div
      class={[
        'table-inline-row flex w-full min-w-0 items-center gap-0.5',
        align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'
      ]}
    >
      {#if fieldFmt.booleanStyle === 'checkbox'}
        <Checkbox
          aria-label="Edit {field.label} for {target.entry.title}"
          checked={state.loved}
          disabled={state.busy}
          title={state.loved ? 'Favourite' : 'Not favourite'}
          onCheckedChange={() => void saveDirectField(target.entry, 'favourite', !state.loved)}
        />
        <span class="sr-only">{state.loved ? 'Yes' : 'No'}</span>
      {:else if fieldFmt.booleanStyle === 'text'}
        <Button
          variant="ghost"
          class={[
            'inline-cell h-auto min-h-7.5 w-full min-w-0 flex-1 rounded-md border border-transparent px-1.5 py-1 text-[length:var(--table-font-size,13.5px)] font-normal hover:border-input hover:bg-secondary',
            align === 'center'
              ? 'justify-center text-center'
              : align === 'right'
                ? 'justify-end text-right'
                : 'justify-start text-left'
          ]}
          aria-label="Edit {field.label} for {target.entry.title}"
          aria-pressed={state.loved}
          aria-busy={state.busy}
          disabled={state.busy}
          onclick={() => void saveDirectField(target.entry, 'favourite', !state.loved)}
        >
          <span class="cell-value">{state.loved ? 'Yes' : 'No'}</span>
        </Button>
      {:else}
        <Button
          variant="ghost"
          size="icon-sm"
          class={[
            'heart-toggle size-7.5 shrink-0 rounded-md border border-transparent hover:border-input hover:bg-secondary',
            state.loved && 'hover:border-destructive/35 hover:bg-destructive/10'
          ]}
          aria-label="Edit {field.label} for {target.entry.title}"
          aria-pressed={state.loved}
          aria-busy={state.busy}
          disabled={state.busy}
          title={state.loved ? 'Favourite' : 'Not favourite'}
          onclick={() => void saveDirectField(target.entry, 'favourite', !state.loved)}
        >
          <FavouriteIcon active={state.loved} size={18} />
          <span class="sr-only">{state.loved ? 'Yes' : 'No'}</span>
        </Button>
      {/if}
      {#if state.revertable}
        {@render revertButton(kind, field, target, state.busy)}
      {/if}
    </div>
    {#if state.cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {state.cellError}
      </span>{/if}
  {:else if kind === 'rating' && (fieldFmt.ratingStyle === 'stars' || fieldFmt.ratingStyle === 'stars-numeric')}
    {const isQuarter = $derived(fieldFmt.ratingStarStep === 'quarter')}
    <div
      class={[
        'table-inline-row flex w-full min-w-0 items-center gap-1',
        align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'
      ]}
    >
      <div
        class="table-stars"
        role="radiogroup"
        tabindex="-1"
        aria-label="{field.label} for {target.entry.title}"
        onmouseleave={() => {
          if (hoverRating?.key === state.key) hoverRating = undefined;
        }}
        onkeydown={(event) => ratingCellKeyboard(event, target.entry, state.rating, isQuarter)}
      >
        {#each starSlots as { star, halfScore, fullScore, quarterScores } (star)}
          <span class="table-star">
            <RatingStar {star} rating={state.preview} />
            {#if isQuarter}
              {#each quarterScores as qScore, qi (`${star}-${qi}`)}
                {#if star > 1 || qi > 0}
                  <button
                    type="button"
                    role="radio"
                    class="table-star-quarter"
                    style:left="{qi * 25}%"
                    data-star-score={qScore}
                    tabindex={state.rating === qScore || (state.rating === null && qScore === 1)
                      ? 0
                      : -1}
                    aria-label={starLabel(qScore)}
                    title={`${qScore}/10 (${starLabel(qScore)})`}
                    aria-checked={state.rating === qScore}
                    disabled={state.busy}
                    onmouseenter={() => (hoverRating = { key: state.key, score: qScore })}
                    onclick={() =>
                      void saveDirectField(
                        target.entry,
                        'rating',
                        state.rating === qScore ? null : qScore
                      )}
                  ></button>
                {/if}
              {/each}
            {:else}
              <button
                type="button"
                role="radio"
                class="table-star-half left"
                data-star-score={halfScore}
                tabindex={state.activeScore === halfScore ? 0 : -1}
                aria-label={starLabel(halfScore)}
                title={starLabel(halfScore)}
                aria-checked={state.rating === halfScore}
                disabled={state.busy}
                onmouseenter={() => (hoverRating = { key: state.key, score: halfScore })}
                onclick={() =>
                  void saveDirectField(
                    target.entry,
                    'rating',
                    state.rating === halfScore ? null : halfScore
                  )}
              ></button>
              <button
                type="button"
                role="radio"
                class="table-star-half right"
                data-star-score={fullScore}
                tabindex={state.activeScore === fullScore ? 0 : -1}
                aria-label={starLabel(fullScore)}
                title={starLabel(fullScore)}
                aria-checked={state.rating === fullScore}
                disabled={state.busy}
                onmouseenter={() => (hoverRating = { key: state.key, score: fullScore })}
                onclick={() =>
                  void saveDirectField(
                    target.entry,
                    'rating',
                    state.rating === fullScore ? null : fullScore
                  )}
              ></button>
            {/if}
          </span>
        {/each}
        <span class="sr-only">
          {state.rating !== null ? `${state.rating / 2} / 5` : 'Unrated'}
        </span>
      </div>
      {#if fieldFmt.ratingStyle === 'stars-numeric' && state.rating !== null}
        <span
          class={[
            'shrink-0 text-xs text-muted-foreground',
            fieldFmt.tabularNumbers && 'tabular-nums'
          ]}
        >
          {formatRatingNumber(state.rating, 'numeric-10', {
            locale: fieldFmt.locale,
            precision: fieldFmt.decimalPrecision
          })}
        </span>
      {/if}
      {#if state.revertable}
        {@render revertButton(kind, field, target, state.busy)}
      {/if}
    </div>
    {#if state.cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {state.cellError}
      </span>{/if}
  {:else if editingCell?.rowId === rowId && editingCell.fieldId === field.id}
    <InlineEditor
      item={target}
      field={kind as EditorField}
      label={field.label}
      {library}
      openPicker={editingCell.openPicker}
      ratingStyle={fieldFmt.ratingStyle}
      pillStyle={fieldFmt.pillStyle}
      {align}
      close={(direction = 0, restoreFocus = true) => closeCell(direction, restoreFocus)}
      onSaved={(previous) => {
        pulseCell(state.key, 'saved');
        if (kind === 'status' || kind === 'priority' || kind === 'rating') {
          scheduleRevert(target.entry, kind, previous);
        }
      }}
    />
  {:else}
    <div class="flex w-full min-w-0 items-center gap-1">
      <Button
        variant="ghost"
        class={[
          'inline-cell h-auto min-h-7.5 w-full min-w-0 flex-1 rounded-md border border-transparent px-1.5 py-1 text-[length:var(--table-font-size,13.5px)] font-normal hover:border-input hover:bg-secondary focus-visible:bg-secondary',
          align === 'center'
            ? 'justify-center text-center'
            : align === 'right'
              ? 'justify-end text-right'
              : 'justify-start text-left',
          value === '—' ? 'text-muted-foreground' : 'text-foreground'
        ]}
        aria-label="Edit {field.label} for {target.entry.title}"
        onclick={(event) => {
          if (editTrigger === 'dblclick' && event.detail !== 0) return;
          clearRevert(state.key);
          const openPicker = (kind === 'status' || kind === 'priority') && event.detail !== 0;
          flushSync(() => {
            editingCell = { rowId, fieldId: field.id, rowIndex, openPicker };
          });
        }}
        ondblclick={(event) => {
          if (editTrigger !== 'dblclick') return;
          clearRevert(state.key);
          const openPicker = (kind === 'status' || kind === 'priority') && event.detail !== 0;
          flushSync(() => {
            editingCell = { rowId, fieldId: field.id, rowIndex, openPicker };
          });
        }}
      >
        <ExplorerFieldValue
          {field}
          context={fieldCtx}
          {formatting}
          statusLabelOverride={statusOverride}
          rawStatusValue={rawStatus}
          {align}
          {chipRows}
          interactiveLinks={false}
        />
      </Button>
      {#if state.revertable}
        {@render revertButton(kind, field, target, state.busy)}
      {/if}
    </div>
    {#if state.cellError}<span class="mt-0.5 text-xs leading-snug text-destructive" role="alert">
        {state.cellError}
      </span>{/if}
  {/if}
{/snippet}

{#snippet readonlyCell(
  field: ExplorerField,
  row: ResultRow,
  item: LibraryEntry | undefined,
  align: TableColumnAlign = 'left'
)}
  <ExplorerFieldValue
    {field}
    context={fieldContextFor(item?.entry ?? row.root, item)}
    {formatting}
    {align}
    {chipRows}
    onoverflow={isEditableEntry(item?.entry ?? row.root)
      ? () => openEditor(item ?? draftFor(row.root))
      : undefined}
  />
{/snippet}

{#snippet tableTitle(
  row: ResultRow,
  info: ReturnType<typeof describeTableTitle>,
  align: TableColumnAlign = 'left'
)}
  {#if info.groupedDetails}
    <details
      class="group"
      open={!!openGroups.get(info.root.id)}
      ontoggle={(event) => openGroups.set(info.root.id, event.currentTarget.open)}
    >
      <summary>
        {#if showTableThumbnails}
          <span class="table-title-row">
            <span class="table-thumb">
              <MediaPoster entry={info.root} compact showTitle={false} radius={4} />
            </span>
            <span class="table-title-text" title={info.root.title}>{info.root.title}</span>
          </span>
        {:else}
          <span class="table-title-text" title={info.root.title}>{info.root.title}</span>
        {/if}
      </summary>
      {#each info.items as child (child.entry.id)}
        {#if isEditableEntry(child.entry)}
          <button
            type="button"
            class="row"
            aria-label="Open {child.entry.title} · {info.root.title}{partLabel(child.entry)
              ? ` · ${partLabel(child.entry)}`
              : ''}"
            onclick={() => openEditor(child)}
          >
            {@render tableItemLabel(
              child,
              child.entry.format !== info.root.format
                ? child.entry.title
                : info.root.format === 'season'
                  ? 'Season'
                  : 'Series',
              seriesRollupFor(child)
            )}
            <span>{trackedIds.has(child.entry.id) ? progress(child) : '—'}</span>
          </button>
        {:else}
          <div class="row">
            {@render tableItemLabel(
              child,
              child.entry.format !== info.root.format
                ? child.entry.title
                : info.root.format === 'season'
                  ? 'Season'
                  : 'Series',
              seriesRollupFor(child)
            )}
            <span>{trackedIds.has(child.entry.id) ? progress(child) : '—'}</span>
          </div>
        {/if}
        <div class="grid gap-1.5 p-2" role="group" aria-label="Edit fields for {child.entry.title}">
          {#each tableColumnsMeta as { field: childField, kind } (childField.id)}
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
                {@render customFieldCell(
                  childField,
                  child.entry,
                  child.entry.id,
                  undefined,
                  'left',
                  child
                )}
              </div>
            {:else if kind && inlineFieldForEntry(childField.id, child.entry, trackedIds.has(child.entry.id) ? child.tracking : null)}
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
                  inlineCellState(kind, child, child),
                  fieldValue(childField, row, child),
                  undefined,
                  'left',
                  child
                )}
              </div>
            {/if}
          {/each}
        </div>
      {/each}
    </details>
  {:else}
    <div
      class={[
        'table-title-row w-full min-w-0',
        align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'
      ]}
    >
      {#if showTableThumbnails}
        <div class="table-thumb">
          <MediaPoster entry={info.target.entry} compact showTitle={false} radius={4} />
        </div>
      {/if}
      <div class="min-w-0 flex-1">
        {#if isEditableEntry(info.target.entry)}
          <Button
            variant="link"
            class={[
              'table-title-link h-auto max-w-full min-w-0 px-0 py-0.5 text-[length:var(--table-font-size,13.5px)] font-medium whitespace-normal',
              align === 'center'
                ? 'justify-center text-center'
                : align === 'right'
                  ? 'justify-end text-right'
                  : 'justify-start text-left'
            ]}
            aria-label="Open {info.target.entry.title}{info.expanded &&
            info.target.entry.id !== info.root.id
              ? ` · ${info.root.title} · ${partLabel(info.target.entry)}`
              : ''}"
            onclick={() => openEditor(info.target)}
          >
            <span class="table-title-text" title={info.target.entry.title}>
              {info.target.entry.title}
            </span>
          </Button>
        {:else}
          <span class="table-title-text" title={info.target.entry.title}>
            {info.target.entry.title}
          </span>
        {/if}
        {#if info.expanded && info.target.entry.id !== info.root.id}<div
            class="text-xs text-muted-foreground"
          >
            {info.root.title} · {partLabel(info.target.entry)}
          </div>{/if}
        {#if info.completeSeriesTarget}
          <Button
            variant="secondary"
            size="sm"
            class="mt-1.5"
            disabled={pending}
            aria-busy={pending}
            onclick={() => {
              if (info.completeSeriesTarget) completeSeries(info.completeSeriesTarget);
            }}
          >
            Mark series completed
          </Button>
        {/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet groupedHeading(group: GroupNode, depth: number)}
  <div class="group-section" style:--group-depth={depth}>
    <div class="group-heading">
      <div class="group-heading-bar">
        <button
          type="button"
          class="group-toggle"
          aria-expanded={!collapsedGroups.get(group.key)}
          aria-label="{collapsedGroups.get(group.key)
            ? 'Expand'
            : 'Collapse'} {group.label}, {group.count} entries"
          onclick={() => collapsedGroups.set(group.key, !collapsedGroups.get(group.key))}
        >
          {#if collapsedGroups.get(group.key)}
            <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {:else}
            <ChevronDown class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          {/if}
          <span>{group.label}</span>
          <span class="group-count">{group.count}</span>
        </button>
        <details class="group-menu" {@attach dismissableDetails}>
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

{#snippet tableCell(
  col: (typeof tableColumnsMeta)[number],
  row: ResultRow,
  rowId: string,
  rowIndex: number,
  item: LibraryEntry | undefined,
  mode: ReturnType<typeof rowCellMode>
)}
  <td
    role="cell"
    aria-colindex={col.colIndex + 1}
    data-align={col.presentation.align}
    data-pin={col.sticky?.side}
    class={[
      col.textFlowClass,
      {
        editing:
          Boolean(mode.cellKind || col.field.category === 'custom') &&
          editingCell?.rowId === rowId &&
          editingCell.fieldId === col.field.id,
        'cell-readonly': mode.cellReadOnly,
        'cell-col-dragging': draggingColumn === col.field.id,
        'col-pinned-left': col.sticky?.side === 'left',
        'col-pinned-right': col.sticky?.side === 'right',
        'col-pinned-left-edge': col.sticky?.side === 'left' && col.sticky.edge,
        'col-pinned-right-edge': col.sticky?.side === 'right' && col.sticky.edge,
        'cell-pulse-saved':
          cellPulseFor(mode.cellKind, (item ?? draftFor(row.root)).entry.id) === 'saved',
        'cell-pulse-reverted':
          cellPulseFor(mode.cellKind, (item ?? draftFor(row.root)).entry.id) === 'reverted'
      }
    ]}
    style:left={col.sticky?.side === 'left' ? `${col.sticky.offset}px` : undefined}
    style:right={col.sticky?.side === 'right' ? `${col.sticky.offset}px` : undefined}
    style:translate={draggingColumn === col.field.id ? `${dragOffsetX}px 0px` : undefined}
    tabindex="-1"
    data-inline-cell
    data-row-id={rowId}
    data-field-id={col.field.id}
    onkeydown={(event) => navigateCell(event, rowId, col.field.id)}
  >
    {#if col.field.id === 'title'}
      {@render tableTitle(row, describeTableTitle(row), col.presentation.align)}
    {:else if col.field.category === 'custom'}
      {@render customFieldCell(
        col.field,
        item?.entry ?? row.root,
        rowId,
        rowIndex,
        col.presentation.align,
        item
      )}
    {:else if mode.cellKind}
      {@render inlineFieldControl(
        mode.cellKind,
        col.field,
        rowId,
        item ?? draftFor(row.root),
        inlineCellState(mode.cellKind, item ?? draftFor(row.root), item),
        inlineCellValue(col.field, mode.cellKind, row, item),
        rowIndex,
        col.presentation.align,
        item
      )}
    {:else}
      {@render readonlyCell(col.field, row, item, col.presentation.align)}
    {/if}
  </td>
{/snippet}

{#snippet tableCells(
  row: ResultRow,
  rowId: string,
  rowIndex: number,
  item: LibraryEntry | undefined
)}
  {#each tableColumnsMeta as col (col.field.id)}
    {@render tableCell(
      col,
      row,
      rowId,
      rowIndex,
      item,
      rowCellMode(col.field, item?.entry ?? row.root, item)
    )}
  {/each}
  {const target = $derived(item?.entry ?? row.root)}
  {const tracked = $derived(trackedIds.has(target.id))}
  {const hidden = $derived(
    library.recordFor(library.canonicalIdOf(target.id))?.tracking.hidden ?? false
  )}
  <td
    role="cell"
    aria-colindex={tableFields.length + 1}
    class={{ 'col-pinned-right': actionsPinned }}
    style:right={actionsPinned ? '0px' : undefined}
  >
    <div class="flex items-center justify-end gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        class="overflow-hidden hover:bg-primary/15 hover:text-primary focus-visible:bg-primary/15 focus-visible:text-primary"
        aria-label="{hidden ? 'Unhide' : 'Hide'} {target.title}"
        title={hidden ? 'Unhide' : 'Hide'}
        aria-pressed={hidden}
        disabled={actionBusy}
        onclick={() => void setHidden(target, !hidden)}
      >
        <span class="ghost-shell">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="lucide lucide-ghost size-5"
            aria-hidden="true"
          >
            <path d="M15 10v1" />
            <path
              d="M17.586 21.586a1.4 1.4 0 0 0 2.414-1V10a8 8 0 0 0-16 0v10.586a1.4 1.4 0 0 0 2.414 1"
            />
            <svg x="6.414" y="18" width="11.172" height="6" viewBox="6.414 18 11.172 6">
              <path
                class="ghost-hem"
                d="M-12.473 20.472a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056a1.6 1.6 0 0 1 2.277 0l1.057 1.056a1.6 1.6 0 0 0 2.276 0l1.057-1.056"
              />
            </svg>
            <path d="M9 10v1" />
          </svg>
        </span>
      </Button>
      {#if tracked && isEditableEntry(target)}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="hover:bg-primary/15 hover:text-primary focus-visible:bg-primary/15 focus-visible:text-primary"
          aria-label="Edit {target.title}"
          title="Edit"
          onclick={() => openEditor(item ?? draftFor(target))}
        >
          <Pencil class="size-5" aria-hidden="true" />
        </Button>
      {/if}
      {#if tracked}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="hover:bg-destructive/15 hover:text-destructive focus-visible:bg-destructive/15 focus-visible:text-destructive"
          aria-label="Remove {target.title} from library"
          title="Remove from library"
          disabled={actionBusy}
          onclick={() => void setMembership(target, true, rowId)}
        >
          <BookmarkMinus class="size-5" aria-hidden="true" />
        </Button>
      {:else if target.format === 'movie' || target.format === 'series'}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="hover:bg-[var(--success)]/15 hover:text-[var(--success)] focus-visible:bg-[var(--success)]/15 focus-visible:text-[var(--success)]"
          aria-label="Add {target.title} to library"
          title="Add to library"
          disabled={actionBusy}
          onclick={() => void setMembership(target, false, rowId)}
        >
          <BookmarkPlus class="size-5" aria-hidden="true" />
        </Button>
      {/if}
    </div>
  </td>
{/snippet}

{#snippet groupedTableRow(row: ResultRow, rowId: string)}
  <!-- svelte-ignore a11y_no_redundant_roles -->
  <tr
    class={['group-table-row', { 'hidden-row': rowHidden(row) }]}
    data-membership-highlight={highlightedRow?.id === rowId ? highlightedRow.action : undefined}
    role="row"
    data-result-id={rowId}
    {@attach restoreMountedResult}
  >
    {@render tableCells(
      row,
      rowId,
      visibleRowIndexById.get(rowId) ?? -1,
      row.expanded ? row.items[0] : trackedRoot(row)
    )}
  </tr>
{/snippet}

{#snippet tableHeaderCell(col: (typeof tableColumnsMeta)[number])}
  <th
    role="columnheader"
    scope="col"
    aria-colindex={col.colIndex + 1}
    aria-label={col.presentation.label}
    aria-sort={col.sortInfo && col.sortInfo.rank === 1
      ? col.sortInfo.direction === 'asc'
        ? 'ascending'
        : 'descending'
      : undefined}
    data-col-id={col.field.id}
    data-align={col.presentation.align}
    data-pin={col.sticky?.side}
    class={{
      'th-dragging': draggingColumn === col.field.id,
      'th-drop-before':
        columnDropTarget?.fieldId === col.field.id && columnDropTarget.position === 'before',
      'th-drop-after':
        columnDropTarget?.fieldId === col.field.id && columnDropTarget.position === 'after',
      'th-reorderable': col.field.id !== 'title',
      'col-pinned-left': col.sticky?.side === 'left',
      'col-pinned-right': col.sticky?.side === 'right',
      'col-pinned-left-edge': col.sticky?.side === 'left' && col.sticky.edge,
      'col-pinned-right-edge': col.sticky?.side === 'right' && col.sticky.edge
    }}
    style:left={col.sticky?.side === 'left' ? `${col.sticky.offset}px` : undefined}
    style:right={col.sticky?.side === 'right' ? `${col.sticky.offset}px` : undefined}
    style:translate={draggingColumn === col.field.id ? `${dragOffsetX}px 0px` : undefined}
    onpointerdown={(event) => startColumnDrag(event, col.field)}
    oncontextmenu={(event) => {
      event.preventDefault();
      const trigger =
        event.currentTarget.querySelector<HTMLElement>('.th-menu') ?? event.currentTarget;
      toggleColumnMenu(col.field.id, trigger);
    }}
  >
    {#if col.field.sortable}
      <button
        type="button"
        class={['th-sort', col.sortInfo && 'active']}
        aria-label={col.sortInfo
          ? `Sort by ${col.presentation.label}, currently ${col.sortInfo.direction === 'asc' ? 'ascending' : 'descending'}`
          : `Sort by ${col.presentation.label}`}
        title={col.sortInfo
          ? `Sorted ${col.sortInfo.direction === 'asc' ? 'ascending' : 'descending'} · Click to change, Shift+click to multi-sort`
          : col.presentation.hasAlias
            ? `${col.presentation.defaultLabel} · Click to sort · Shift+click to multi-sort`
            : 'Click to sort · Shift+click to multi-sort'}
        onclick={(event) => {
          if (suppressHeaderClick) {
            suppressHeaderClick = false;
            return;
          }
          handleColumnSort(col.field, event.shiftKey);
        }}
      >
        {#if col.presentation.pin}
          <Pin class="th-pin-icon size-3 shrink-0 text-primary/75" aria-hidden="true" />
        {/if}
        {#if col.grouped}
          <Layers class="th-group-icon size-3 shrink-0 text-primary/75" aria-hidden="true" />
        {/if}
        <span class="th-label-text truncate">{col.presentation.label}</span>
        {#if col.filtered}
          <span class="th-filter-dot" aria-hidden="true"></span>
        {/if}
        {#if col.sortInfo}
          {#if col.sortInfo.direction === 'asc'}
            <ArrowUp class="size-3.5 shrink-0" aria-hidden="true" />
          {:else}
            <ArrowDown class="size-3.5 shrink-0" aria-hidden="true" />
          {/if}
          {#if activeSorts.length > 1}
            <span class="th-sort-rank" aria-hidden="true">{col.sortInfo.rank}</span>
          {/if}
        {/if}
      </button>
    {:else}
      <span class="th-label truncate">
        {#if col.presentation.pin}
          <Pin class="th-pin-icon size-3 shrink-0 text-primary/75" aria-hidden="true" />
        {/if}
        {#if col.grouped}
          <Layers class="th-group-icon size-3 shrink-0 text-primary/75" aria-hidden="true" />
        {/if}
        <span class="th-label-text truncate">{col.presentation.label}</span>
        {#if col.filtered}
          <span class="th-filter-dot" aria-hidden="true"></span>
        {/if}
      </span>
    {/if}
    <button
      type="button"
      class={[
        'th-menu',
        columnMenuPopover?.fieldId === col.field.id && 'open',
        (col.filtered || col.grouped || col.presentation.customized || col.hasFormatOverride) &&
          'has-active'
      ]}
      aria-label="Column options for {col.presentation.label}"
      aria-haspopup="dialog"
      aria-expanded={columnMenuPopover?.fieldId === col.field.id}
      title={col.filtered || col.grouped
        ? `Column options (${[col.filtered && 'filter', col.grouped && 'grouping'].filter(Boolean).join(' & ')} active on ${col.presentation.label})`
        : 'Column options'}
      onpointerdown={(event) => event.stopPropagation()}
      onclick={(event) => {
        event.stopPropagation();
        toggleColumnMenu(col.field.id, event.currentTarget);
      }}
    >
      <EllipsisVertical class="size-3.5" aria-hidden="true" />
    </button>
    <div
      class={['th-resize', resizingColumn?.fieldId === col.field.id && 'active']}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize {col.presentation.label} column"
      aria-valuemin={minResizeWidth(col.field)}
      aria-valuemax={800}
      aria-valuenow={col.currentWidth ?? col.baseMin}
      title="Drag to resize · Double-click to fit contents"
      onpointerdown={(event) => startColumnResize(event, col.field)}
      ondblclick={(event) => {
        event.stopPropagation();
        fitColumnToContents(col.field);
      }}
    ></div>
  </th>
{/snippet}

{#snippet actionsHeader()}
  <th
    role="columnheader"
    scope="col"
    aria-label="Actions"
    aria-colindex={tableFields.length + 1}
    class={{ 'col-pinned-right': actionsPinned }}
    style:right={actionsPinned ? '0px' : undefined}
  >
    <span>Actions</span>
    <button
      type="button"
      class="th-menu"
      aria-label={actionsPinned ? 'Unpin actions column' : 'Pin actions column'}
      aria-pressed={actionsPinned}
      title={actionsPinned ? 'Unpin actions column' : 'Pin actions column'}
      onclick={() =>
        updateColumnOption('quick-actions', { pin: actionsPinned ? undefined : 'right' })}
    >
      <Pin class="size-3.5" aria-hidden="true" />
    </button>
  </th>
{/snippet}

{#snippet groupedTable(matchingRows: ResultRow[], header: boolean)}
  <!-- svelte-ignore a11y_no_redundant_roles -->
  <table
    role="table"
    data-density={tableDensity}
    aria-colcount={tableFields.length + 1}
    style:--table-columns={tableGridTemplate}
    style:--table-min-width="{tableMinWidth}px"
  >
    <!-- svelte-ignore a11y_no_redundant_roles -->
    {#if header}
      <thead role="rowgroup">
        <!-- svelte-ignore a11y_no_redundant_roles -->
        <tr role="row" {@attach observeHeaderRowWidths(tableGridTemplate)}>
          {#each tableColumnsMeta as col (col.field.id)}
            {@render tableHeaderCell(col)}
          {/each}
          {@render actionsHeader()}
        </tr>
      </thead>
    {/if}
    <!-- svelte-ignore a11y_no_redundant_roles -->
    <tbody role="rowgroup">
      {#each matchingRows as row (rowIdOf(row))}
        {@render groupedTableRow(row, rowIdOf(row))}
      {/each}
    </tbody>
  </table>
{/snippet}

{#snippet cardItem(row: ResultRow)}
  <ExplorerCardItem
    {row}
    {isList}
    artwork={cardSettings.artwork}
    fit={cardSettings.fit}
    radius={cardSettings.radius}
    {cardFields}
    {formatCardField}
    {formatting}
    {fieldContextFor}
    {customDefinitionForField}
    customValueFor={(entryId, defId) => customRecord(entryId, defId)?.value}
    customOptionLabelsFor={(def) =>
      def.type === 'single-choice' || def.type === 'multiple-choice'
        ? (customOptionLabelsByDefId.get(def.id) ?? customOptionLabels(def.options))
        : undefined}
    {pending}
    openGroup={!!openGroups.get(row.root.id)}
    {trackedIds}
    {rollups}
    {seriesWithNonTvParts}
    {displayStatus}
    {itemStatus}
    {partLabel}
    {isEditableEntry}
    {identifiableNext}
    {openEditor}
    {draftFor}
    {completeSeries}
    onToggleGroup={(rootId, open) => openGroups.set(rootId, open)}
  />
{/snippet}

{#snippet virtualGroupedResults(nodes: GroupVirtualNode[])}
  {#each nodes as node (node.group.key)}
    <section
      aria-label="{node.group.label}, {node.group.count} entries"
      data-group-key={node.group.key}
    >
      {#each node.entries as { item, virtualRow } (item.key)}
        <div
          class={[
            'virtual-row',
            { 'shelf-column': isShelf, 'card-grid': isGrid && item.kind === 'rows' }
          ]}
          data-index={virtualRow.index}
          {@attach measureRow}
          style:transform={isShelf
            ? `translateX(${virtualRow.start}px)`
            : `translateY(${virtualRow.start}px)`}
          style:--columns={isShelf ? 1 : columnCount}
        >
          {#if item.kind === 'heading'}
            {@render groupedHeading(item.group, item.depth)}
          {:else if item.kind === 'header'}
            {@render groupedTable([], true)}
          {:else if isGrid}
            {#each item.rows as row (rowIdOf(row))}
              <div data-result-id={rowIdOf(row)} {@attach restoreMountedResult}>
                {@render cardItem(row)}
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

{#snippet statusBar(variant: 'table' | 'cards')}
  <ExplorerStatusBar
    {variant}
    {countText}
    context={effectiveContext}
    query={controller.working.query}
    onOpenFilters={() => (activePanel = 'filters')}
    onClearSelection={() => controller.updateQuery({ selectedIds: null }, { immediate: true })}
    onRemoveFilter={(index) => updateFilter(removeFilterChip(activeFilter, index))}
    onFlipSort={(index) => updateSorts(flipSortDirection(activeSorts, index))}
    onRemoveSort={(index) => updateSorts(removeSortRule(activeSorts, index))}
    onReorderSorts={(from, to) => updateSorts(reorderSorts(activeSorts, from, to))}
  />
{/snippet}

{#each customDraftAlerts as { key, draft, definition } (key)}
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
          onclick={() => {
            if (definition) void saveCustom(draft.entry, definition, true);
          }}
        >
          Overwrite current value with draft
        </Button>
      {/if}
    {:else if definition}
      <Button
        size="sm"
        disabled={draft.busy}
        onclick={() => {
          if (definition) void saveCustom(draft.entry, definition);
        }}
      >
        Retry draft
      </Button>
    {/if}
    <Button
      size="sm"
      variant="secondary"
      disabled={draft.busy}
      onclick={() => {
        customDrafts.delete(key);
      }}
    >
      Discard draft
    </Button>
  </div>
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
            searchOverride = null;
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
      fields={effectiveContext.fields}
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
    <span class="filters-icon">
      <SlidersHorizontal size={16} aria-hidden="true" />
    </span>Filters{#if filtersModified}<span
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
    <span class="palette-icon">
      <Palette size={16} aria-hidden="true" />
    </span>Display{#if displayModified}<span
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
  <ExplorerDisplayPanel
    {controller}
    context={effectiveContext}
    {displayPresets}
    siteFormatting={library.displayFormatting}
    {isEnabled}
    defaultColumnInclude={defaultTableInclude}
    {displayModified}
    onReset={resetDisplay}
    onOpenPresets={(mode, trigger, fallback) => openPresets('display', mode, trigger, fallback)}
    onOpenFieldAvailability={openFieldAvailability}
    onOpenAccountSettings={openAccountSettings}
  />
{/if}
{#if activePanel === 'filters'}
  <ExplorerFilterPanel
    {controller}
    context={effectiveContext}
    {filterPresets}
    {filtersModified}
    {isEnabled}
    {partContext}
    onApplyPreset={(preset) => {
      controller.applyFilterPreset(preset as { id: string; config: ExplorerQueryConfig });
      searchOverride = null;
    }}
    onReset={resetFilters}
    onOpenPresets={(mode, trigger, fallback) => openPresets('filter', mode, trigger, fallback)}
    onUpdateFilter={updateFilter}
    onUpdateSorts={updateSorts}
    onUpdateGroups={updateGroups}
  />
{/if}

{#if !showStatusBar}
  <p class="mb-4">{countText}</p>
{:else if isGrid}
  {@render statusBar('cards')}
{/if}

<svelte:document
  onfocusin={(event) => {
    if (pendingFocus && event.target !== pendingFocus.active) pendingFocus = undefined;
    const target = event.target;
    if (!(target instanceof Element) || !viewport?.contains(target)) {
      focusedResult = undefined;
      focusedGroup = undefined;
      return;
    }
    focusedResult = target.closest<HTMLElement>('[data-result-id]')?.dataset.resultId;
    focusedGroup = target.closest<HTMLElement>('[data-group-key]')?.dataset.groupKey;
  }}
  onpointerdown={() => (pendingFocus = undefined)}
/>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex -->
<div class={{ 'table-frame': !isGrid && showStatusBar }}>
  <div
    class={[
      'results relative',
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
    style:--table-min-width={!isGrid ? `${tableMinWidth}px` : undefined}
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
            searchOverride = null;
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
            {@attach measureRow}
            style:transform={isShelf
              ? `translateX(${virtualRow.start}px)`
              : `translateY(${virtualRow.start}px)`}
            style:--columns={isShelf ? 1 : columnCount}
          >
            {#each rows.slice(virtualRow.index * columnCount, (virtualRow.index + 1) * columnCount) as row (row.id)}
              <div data-result-id={row.id} {@attach restoreMountedResult}>
                {@render cardItem(row.original)}
              </div>
            {/each}
          </div>
        {/each}
      </section>
    {:else}
      <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
      <table
        role="table"
        data-density={tableDensity}
        aria-rowcount={rows.length + 1}
        aria-colcount={tableFields.length + 1}
        style:--table-columns={tableGridTemplate}
        style:--table-min-width="{tableMinWidth}px"
      >
        <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
        <thead role="rowgroup">
          <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
          <tr role="row" aria-rowindex="1" {@attach observeHeaderRowWidths(tableGridTemplate)}>
            {#each tableColumnsMeta as col (col.field.id)}
              {@render tableHeaderCell(col)}
            {/each}
            {@render actionsHeader()}
          </tr>
        </thead>
        <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
        <tbody role="rowgroup" class="virtual-space" style:height="{$virtualizer.getTotalSize()}px">
          {#each virtualTableRows as { virtualRow, row } (virtualRow.key)}
            <!-- svelte-ignore a11y_no_redundant_roles (Safari needs explicit roles when table display is changed.) -->
            <tr
              class={['virtual-row', 'table-row', { 'hidden-row': rowHidden(row.original) }]}
              data-membership-highlight={highlightedRow?.id === row.id
                ? highlightedRow.action
                : undefined}
              role="row"
              aria-rowindex={virtualRow.index + 2}
              data-result-id={row.id}
              data-index={virtualRow.index}
              {@attach measureRow}
              {@attach restoreMountedResult}
              style:transform="translateY({virtualRow.start}px)"
            >
              {@render tableCells(
                row.original,
                row.id,
                virtualRow.index,
                row.original.expanded ? row.original.items[0] : trackedRoot(row.original)
              )}
            </tr>
          {/each}
        </tbody>
      </table>
    {/if}
  </div>
  {#if actionMessage}
    <div role="alert" class="px-3 py-2 text-sm text-destructive">{actionMessage}</div>
  {/if}
  {#if !isGrid && showStatusBar}
    {@render statusBar('table')}
  {/if}
</div>

{#if activeColumnMenu}
  {#key activeColumnMenu.col.field.id}
    <ExplorerColumnMenu
      field={activeColumnMenu.col.field}
      presentation={activeColumnMenu.col.presentation}
      filter={activeFilter}
      sortInfo={activeColumnMenu.col.sortInfo}
      groupInfo={activeColumnMenu.col.groupInfo}
      hasAnyGroups={activeGroups.length > 0}
      canAddSubgroup={activeGroups.length < MAX_GROUP_RULES && !activeColumnMenu.col.grouped}
      hasCustomWidth={activeColumnMenu.col.currentWidth !== undefined}
      formatting={controller.working.display.formatting}
      customDef={customDefinitionForField(activeColumnMenu.col.field.id)}
      anchor={activeColumnMenu.anchor}
      onSort={(direction) => setColumnSort(activeColumnMenu.col.field, direction)}
      onGroupPrimary={() => updateGroups(setColumnGroup(activeColumnMenu.col.field))}
      onAddSubgroup={() =>
        updateGroups(addColumnSubgroup(activeGroups, activeColumnMenu.col.field))}
      onUpdateGroup={(rule) => updateGroups(updateColumnGroup(activeGroups, rule))}
      onRemoveGroup={() =>
        updateGroups(removeColumnGroup(activeGroups, activeColumnMenu.col.field.id))}
      onApplyFilter={(predicate) => {
        const next = upsertColumnFilter(activeFilter, predicate);
        const err = validateExplorerFilter(next);
        if (err) return err;
        updateFilter(next);
        return null;
      }}
      onClearFilter={() =>
        updateFilter(clearColumnFilter(activeFilter, activeColumnMenu.col.field.id))}
      onOpenFilters={() => (activePanel = 'filters')}
      onChangeOption={(patch) => updateColumnOption(activeColumnMenu.col.field.id, patch)}
      onChangeFormat={(patch) => updateColumnFormat(activeColumnMenu.col.field.id, patch)}
      onFitToContents={() => fitColumnToContents(activeColumnMenu.col.field)}
      onResetWidth={() => resetColumnWidth(activeColumnMenu.col.field.id)}
      onResetColumn={() => resetColumnSettings(activeColumnMenu.col.field.id)}
      onHideColumn={() => hideTableColumn(activeColumnMenu.col.field.id)}
      onClose={(restoreFocus = false) => {
        const fieldId = activeColumnMenu?.col.field.id ?? columnMenuPopover?.fieldId;
        const anchor = activeColumnMenu?.anchor ?? columnMenuPopover?.anchor;
        columnMenuPopover = null;
        if (restoreFocus && fieldId) focusColumnMenuTrigger(fieldId, anchor);
      }}
    />
  {/key}
{/if}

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
    padding-left: 0;
  }
  .results.cards-view .group-toggle {
    margin-left: -4px;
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
  .table-star-quarter {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 25%;
    padding: 0;
    border-radius: 0;
    background: transparent;
  }
  .table-star-quarter:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 0;
  }
  .filters-icon,
  .palette-icon {
    display: inline-flex;
  }
  .palette-icon :global(circle:nth-of-type(1)) {
    color: #f38ba8;
  }
  .palette-icon :global(circle:nth-of-type(2)) {
    color: #f9e2af;
  }
  .palette-icon :global(circle:nth-of-type(3)) {
    color: #a6e3a1;
  }
  .palette-icon :global(circle:nth-of-type(4)) {
    color: #89b4fa;
  }
  @media (prefers-reduced-motion: no-preference) {
    .palette-icon :global(circle:nth-of-type(2)) {
      animation-delay: 200ms;
    }
    .palette-icon :global(circle:nth-of-type(3)) {
      animation-delay: 400ms;
    }
    .palette-icon :global(circle:nth-of-type(4)) {
      animation-delay: 600ms;
    }
    :global(button[aria-expanded='true']) .palette-icon :global(circle) {
      animation-name: paint-mix;
      animation-duration: 1.6s;
      animation-timing-function: ease-in-out;
      animation-iteration-count: infinite;
    }
    .filters-icon :global(path) {
      --slide: 2px;
    }
    .filters-icon :global(path:nth-child(8)) {
      --slide: -2px;
    }
    :global(button[aria-expanded='true'])
      .filters-icon
      :global(path:is(:nth-child(3), :nth-child(4), :nth-child(8))) {
      animation: filter-slide 1.2s ease-in-out infinite alternate;
    }
    @media (hover: hover) {
      :global(button:hover)
        .filters-icon
        :global(path:is(:nth-child(3), :nth-child(4), :nth-child(8))) {
        animation: filter-slide 1.2s ease-in-out infinite alternate;
      }
      :global(button:hover) .palette-icon :global(circle) {
        animation-name: paint-mix;
        animation-duration: 1.6s;
        animation-timing-function: ease-in-out;
        animation-iteration-count: infinite;
      }
    }
    :global(.filter-panel) {
      animation: panel-enter 140ms ease-out;
    }
  }
  @keyframes filter-slide {
    to {
      transform: translateX(var(--slide));
    }
  }
  @keyframes paint-mix {
    50% {
      opacity: 0.3;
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
    --table-row-min-h: 46px;
    --table-cell-py: 6px;
    --table-cell-px: 12px;
    --table-th-py: 6px;
    --table-font-size: 13.5px;
    --table-thumb-w: 30px;
    --table-title-lines: 2;
  }
  table[data-density='compact'] {
    --table-row-min-h: 34px;
    --table-cell-py: 3px;
    --table-cell-px: 8px;
    --table-th-py: 4px;
    --table-font-size: 12.5px;
    --table-thumb-w: 22px;
    --table-title-lines: 1;
  }
  table[data-density='spacious'] {
    --table-row-min-h: 62px;
    --table-cell-py: 10px;
    --table-cell-px: 14px;
    --table-th-py: 9px;
    --table-font-size: 14px;
    --table-thumb-w: 40px;
    --table-title-lines: 3;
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
    position: relative;
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    text-align: left;
    padding: var(--table-th-py) 10px var(--table-th-py) var(--table-cell-px);
    border-bottom: 1px solid var(--border);
    background: var(--background);
    color: var(--muted-foreground);
    font-size: 12px;
    font-weight: 700;
    letter-spacing: 0.03em;
    text-transform: uppercase;
    user-select: none;
  }
  th[data-align='center'] .th-sort,
  th[data-align='center'] .th-label {
    justify-content: center;
    text-align: center;
  }
  th[data-align='right'] .th-sort,
  th[data-align='right'] .th-label {
    justify-content: flex-end;
    text-align: right;
  }
  th.th-reorderable {
    cursor: grab;
  }
  th.th-dragging {
    z-index: 6;
    opacity: 0.9;
    cursor: grabbing;
    background: var(--secondary);
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
  }
  th.th-drop-before {
    box-shadow: inset 2px 0 0 var(--primary);
  }
  th.th-drop-after {
    box-shadow: inset -2px 0 0 var(--primary);
  }
  td.cell-col-dragging {
    position: relative;
    z-index: 3;
    opacity: 0.78;
    background: var(--ui-muted);
  }
  .th-sort,
  .th-label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1 1 auto;
    padding: 3px 4px 3px 0;
    border-radius: 5px;
    text-align: left;
    font: inherit;
    letter-spacing: inherit;
    text-transform: inherit;
    color: inherit;
  }
  .th-sort {
    cursor: pointer;
    transition: color 120ms;
  }
  .th-sort:hover,
  .th-sort.active {
    color: var(--foreground);
  }
  .th-sort.active :global(svg) {
    color: var(--primary);
  }
  .th-sort-rank {
    font-size: 10px;
    font-weight: 700;
    line-height: 1;
    color: var(--primary);
    font-variant-numeric: tabular-nums;
  }
  .th-filter-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    flex-shrink: 0;
    background: var(--primary);
  }
  .th-menu {
    position: absolute;
    top: 50%;
    right: 8px;
    transform: translateY(-50%);
    z-index: 2;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 5px;
    background: transparent;
    color: var(--muted-foreground);
    opacity: 0;
    transition:
      opacity 120ms,
      background-color 120ms,
      color 120ms,
      box-shadow 120ms;
  }
  th:hover .th-menu,
  th:focus-within .th-menu,
  .th-menu.open {
    opacity: 1;
    background: var(--background);
    box-shadow: -8px 0 10px 2px var(--background);
  }
  .th-menu:hover {
    background: var(--secondary);
    color: var(--foreground);
    box-shadow: -8px 0 10px 2px var(--background);
  }
  .th-menu.open,
  th:hover .th-menu.has-active,
  th:focus-within .th-menu.has-active {
    color: var(--primary);
  }
  .th-menu.open {
    background: color-mix(in srgb, var(--primary) 12%, var(--background));
  }
  @media (hover: none), (pointer: coarse) {
    th {
      padding-right: 40px;
    }
    .th-menu {
      opacity: 1;
      right: 8px;
      width: 28px;
      height: 28px;
      background: var(--background);
      box-shadow: -6px 0 8px 2px var(--background);
    }
    .th-menu.has-active {
      color: var(--primary);
    }
  }
  .th-resize {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 8px;
    z-index: 4;
    cursor: col-resize;
    touch-action: none;
  }
  .th-resize::after {
    content: '';
    position: absolute;
    top: 6px;
    bottom: 6px;
    right: 2px;
    width: 2px;
    border-radius: 999px;
    background: transparent;
    transition: background-color 120ms;
  }
  .th-resize:hover::after,
  .th-resize.active::after {
    background: var(--primary);
  }
  td {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    min-height: var(--table-row-min-h);
    text-align: left;
    padding: var(--table-cell-py) 6px;
    border-bottom: 1px solid var(--border);
    background: var(--card);
    font-size: var(--table-font-size);
    overflow-wrap: anywhere;
  }
  td.cell-readonly {
    padding: var(--table-cell-py) var(--table-cell-px);
  }
  td[data-field-id='title'] {
    align-items: flex-start;
    padding: var(--table-cell-py) var(--table-cell-px);
  }
  td[data-field-id='title']:has(.group) {
    align-items: stretch;
  }
  td[data-align='center'] {
    align-items: center;
    text-align: center;
  }
  td[data-align='right'] {
    align-items: flex-end;
    text-align: right;
  }
  .hidden-row {
    opacity: 0.55;
  }
  @media (prefers-reduced-motion: no-preference) {
    .table-row,
    .group-table-row {
      transition: opacity 180ms ease;
    }
  }
  tr[data-membership-highlight] td {
    position: relative;
  }
  tr[data-membership-highlight] td.col-pinned-left,
  tr[data-membership-highlight] td.col-pinned-right {
    position: sticky;
  }
  tr[data-membership-highlight]:not(.hidden-row) td::after {
    content: '';
    position: absolute;
    inset: 0;
    z-index: 5;
    pointer-events: none;
    border-block: 1px solid var(--membership-color);
  }
  tr[data-membership-highlight]:not(.hidden-row) td:first-child::after {
    border-left: 1px solid var(--membership-color);
  }
  tr[data-membership-highlight]:not(.hidden-row) td:last-child::after {
    border-right: 1px solid var(--membership-color);
  }
  tr[data-membership-highlight='added'] {
    --membership-color: var(--success);
  }
  tr[data-membership-highlight='removed'] {
    --membership-color: var(--destructive);
  }
  @media (prefers-reduced-motion: no-preference) {
    tr[data-membership-highlight]:not(.hidden-row) td::after {
      animation: membership-highlight 1200ms ease-out forwards;
    }
  }
  @keyframes membership-highlight {
    0%,
    45% {
      opacity: 0.7;
    }
    100% {
      opacity: 0;
    }
  }
  .table-row:hover td,
  .group-table-row:hover td {
    background: var(--ui-muted);
  }
  td.editing,
  .table-row:hover td.editing,
  .group-table-row:hover td.editing {
    background: var(--surface-hover);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 22%, transparent);
  }
  @media (prefers-reduced-motion: no-preference) {
    td.cell-pulse-saved {
      animation: cell-save-pulse 460ms ease-out;
    }
    td.cell-pulse-reverted {
      animation: cell-revert-pulse 460ms ease-out;
    }
  }
  @keyframes cell-save-pulse {
    0% {
      background: color-mix(in srgb, var(--success) 16%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--success) 48%, transparent);
    }
    100% {
      background: transparent;
      box-shadow: inset 0 0 0 1px transparent;
    }
  }
  @keyframes cell-revert-pulse {
    0% {
      background: color-mix(in srgb, var(--primary) 16%, transparent);
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 45%, transparent);
    }
    100% {
      background: transparent;
      box-shadow: inset 0 0 0 1px transparent;
    }
  }
  .table-title-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .table-thumb {
    width: var(--table-thumb-w);
    flex-shrink: 0;
  }
  .table-thumb :global(.poster) {
    width: 100%;
    border-radius: 4px;
  }
  .table-thumb :global(.poster svg) {
    width: 14px;
    height: 14px;
  }
  .table-title-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: var(--table-title-lines);
    line-clamp: var(--table-title-lines);
    min-width: 0;
    max-width: 100%;
    overflow: hidden;
    overflow-wrap: anywhere;
    text-overflow: ellipsis;
  }
  .cell-value {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--table-font-size);
  }
  td.cell-flow-truncate :global(.cell-value),
  td.cell-flow-truncate .table-title-text {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  td.cell-flow-clip :global(.cell-value),
  td.cell-flow-clip .table-title-text {
    display: block;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: clip;
  }
  td.cell-flow-wrap :global(.cell-value),
  td.cell-flow-wrap .table-title-text {
    display: block;
    white-space: normal;
    overflow: visible;
    text-overflow: clip;
    overflow-wrap: anywhere;
  }
  td.cell-flow-clamp :global(.cell-value),
  td.cell-flow-clamp .table-title-text {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: normal;
    overflow: hidden;
    text-overflow: ellipsis;
    overflow-wrap: anywhere;
  }
  td.cell-flow-clamp .table-title-text {
    -webkit-line-clamp: var(--table-title-lines);
    line-clamp: var(--table-title-lines);
  }
  td.cell-flow-truncate .table-tag-list,
  td.cell-flow-clip .table-tag-list {
    flex-wrap: nowrap;
    overflow: hidden;
  }
  td.cell-flow-wrap .table-tag-list,
  td.cell-flow-clamp .table-tag-list {
    flex-wrap: wrap;
  }
  th.col-pinned-left,
  th.col-pinned-right {
    position: sticky;
    z-index: 3;
    background: var(--background);
  }
  td.col-pinned-left,
  td.col-pinned-right {
    position: sticky;
    z-index: 1;
    background: var(--card);
  }
  .table-row:hover td.col-pinned-left,
  .table-row:hover td.col-pinned-right,
  .group-table-row:hover td.col-pinned-left,
  .group-table-row:hover td.col-pinned-right {
    background: var(--ui-muted);
  }
  td.editing.col-pinned-left,
  td.editing.col-pinned-right,
  .table-row:hover td.editing.col-pinned-left,
  .table-row:hover td.editing.col-pinned-right,
  .group-table-row:hover td.editing.col-pinned-left,
  .group-table-row:hover td.editing.col-pinned-right {
    background: var(--surface-hover);
  }
  th.col-pinned-left-edge,
  td.col-pinned-left-edge {
    box-shadow:
      1px 0 0 var(--border),
      4px 0 8px -4px rgba(0, 0, 0, 0.22);
  }
  th.col-pinned-right-edge,
  td.col-pinned-right-edge {
    box-shadow:
      -1px 0 0 var(--border),
      -4px 0 8px -4px rgba(0, 0, 0, 0.22);
  }
  .group {
    min-width: 0;
    align-self: start;
  }
  .group summary {
    padding: 12px;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
    cursor: pointer;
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
  .row p {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted-foreground);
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
</style>
