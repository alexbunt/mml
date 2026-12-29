<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { ArrowLeft, X, Plus, Trash2, RotateCcw, LoaderCircle, RefreshCw } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import { Toggle } from './components/ui/toggle/index.js';
  import FavouriteIcon from './FavouriteIcon.svelte';
  import RatingInput from './RatingInput.svelte';
  import ViewingHistoryEditor from './ViewingHistoryEditor.svelte';
  import CatalogSearchAdd from './CatalogSearchAdd.svelte';
  import SharedMetadata from './SharedMetadata.svelte';
  import CatalogAdmin from './CatalogAdmin.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Tabs from './components/ui/tabs/index.js';
  import type { CatalogEntry, SeriesStatus } from './catalog';
  import {
    isCustomFieldValueRecord,
    type CustomFieldValueRecord,
    type Library
  } from './library.svelte';
  import SeasonBrowser from './SeasonBrowser.svelte';
  import CustomFieldEditor, { type CustomFieldsState } from './CustomFieldEditor.svelte';
  import { slidingThumb } from './motion';
  import TagInput from './TagInput.svelte';
  import { collectTags } from './tag-colors';
  import {
    changeStatus,
    libraryEntrySchema,
    normalizeTrackingDraft,
    priorities,
    statusLabels,
    today,
    trackingStatusSchema,
    type LibraryEntry,
    type HistoryEntry,
    type MovieProgress,
    type Progress,
    type Tracking,
    type TrackingStatus
  } from './tracking';
  import {
    seasonEpisodesLoaded,
    isTmdbSeason,
    hasRefreshableReference,
    tmdbSeriesId,
    type EpisodeEntry,
    type SeasonEntry,
    type SeriesEntry
  } from './tv';

  type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
  type EditableEntry = MovieEntry | SeriesEntry | SeasonEntry | EpisodeEntry;
  type EpisodeProgress = Extract<Progress, { format: 'episode' }>;
  type SeasonProgress = Extract<Progress, { percentage: number }>;
  type MovieItem = {
    entry: MovieEntry;
    tracking: Tracking & { progress: MovieProgress };
  };
  type EpisodeItem = {
    entry: EpisodeEntry;
    tracking: Tracking & { progress: EpisodeProgress };
  };
  type SeasonItem = {
    entry: SeasonEntry;
    tracking: Tracking & { progress: SeasonProgress };
  };
  type SeriesItem = {
    entry: SeriesEntry;
    tracking: Tracking;
  };
  type EditableItem = MovieItem | SeriesItem | SeasonItem | EpisodeItem;

  const seriesStatusLabels: Record<SeriesStatus, string> = {
    ongoing: 'Ongoing',
    ended: 'Ended',
    canceled: 'Canceled',
    unknown: 'Unknown'
  };

  const formatMeta: Record<EditableEntry['format'], { heading: string; remove: string }> = {
    movie: { heading: 'Edit movie', remove: 'Remove movie' },
    series: { heading: 'Edit TV series', remove: 'Remove series' },
    season: { heading: 'Edit season', remove: 'Remove season' },
    episode: { heading: 'Edit episode', remove: 'Remove episode' }
  };

  function isMovieItem(data: LibraryEntry): data is MovieItem {
    return data.entry.format === 'movie' && data.tracking.progress.format === 'movie';
  }

  function isSeriesItem(data: LibraryEntry): data is SeriesItem {
    return data.entry.format === 'series' && data.tracking.progress.format === 'series';
  }

  function isSeasonItem(data: LibraryEntry): data is SeasonItem {
    return data.entry.format === 'season' && data.tracking.progress.format === 'season';
  }

  function isEpisodeItem(data: LibraryEntry): data is EpisodeItem {
    return data.entry.format === 'episode' && data.tracking.progress.format === 'episode';
  }

  function isEditableItem(data: LibraryEntry): data is EditableItem {
    return isMovieItem(data) || isSeriesItem(data) || isSeasonItem(data) || isEpisodeItem(data);
  }

  function hasMinuteProgress(data: LibraryEntry): data is MovieItem | EpisodeItem {
    return isMovieItem(data) || isEpisodeItem(data);
  }

  function progressValueOf(data: EditableItem): number | null {
    if (hasMinuteProgress(data)) return data.tracking.progress.minutes;
    if (isSeasonItem(data)) return data.tracking.progress.percentage;
    return null;
  }

  function setProgressValue(data: EditableItem, value: number) {
    if (hasMinuteProgress(data)) data.tracking.progress.minutes = value;
    else if (isSeasonItem(data)) data.tracking.progress.percentage = value;
  }

  function focus(element: Element) {
    if (element instanceof HTMLElement) element.focus();
  }

  type StashedSeries = {
    canonicalSeries: SeriesEntry;
    item: SeriesItem;
    sourceItem: SeriesItem;
    isUntracked: boolean;
    tags: string[];
    tagDraft: string;
    originalStatus: TrackingStatus | undefined;
    originalHistory: HistoryEntry[];
    autoHistory: boolean;
    historyOpen: boolean;
  };

  let {
    library,
    initial,
    untracked = null,
    close,
    openCustomFields,
    customFieldsOpen = false,
    administrator = false
  }: {
    library: Pick<
      Library,
      | 'catalog'
      | 'request'
      | 'retry'
      | 'retryableWrite'
      | 'refresh'
      | 'refreshMedia'
      | 'stale'
      | 'syncing'
      | 'draftFor'
      | 'isInLibrary'
      | 'itemFor'
      | 'add'
      | 'importTmdbSeries'
      | 'loadSeasonEpisodes'
      | 'setEpisodeWatched'
      | 'watchEpisodeAgain'
      | 'markSeasonWatched'
      | 'saveEntryTracking'
      | 'canonicalIdOf'
      | 'readEntryItem'
    > & {
      recordFor?: Library['recordFor'];
      customDefinitions?: Library['customDefinitions'];
      customValueRecords?: Library['customValueRecords'];
      applyCustomFieldValue?: Library['applyCustomFieldValue'];
    };
    initial: LibraryEntry | null;
    untracked?: EditableEntry | null;
    close: () => void;
    openCustomFields?: () => void;
    customFieldsOpen?: boolean;
    administrator?: boolean;
  } = $props();

  let dialogOpen = $state(false);
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let statusSelectEl = $state<HTMLSelectElement | null>(null);
  let item = $state<EditableItem>();
  let sourceItem = $state.raw<EditableItem>();
  let isUntracked = $state(false);
  let stashedSeries = $state.raw<StashedSeries | null>(null);
  const expandedSeasons = new SvelteSet<string>();
  let customEntry = $state<EditableEntry>();
  let customFieldEditor = $state<CustomFieldEditor>();
  let customState = $state<CustomFieldsState>({
    saving: false,
    status: '',
    hasBlockingError: false
  });
  let wasCustomFieldsOpen = false;
  $effect(() => {
    if (wasCustomFieldsOpen && !customFieldsOpen) {
      void customFieldEditor?.reload();
    }
    wasCustomFieldsOpen = customFieldsOpen;
  });

  const uid = $props.id();
  const tagsInputId = `${uid}-tags`;
  let tags = $state<string[]>([]);
  let tagDraft = $state('');
  let pending = $state<string>();
  let busy = $derived(pending !== undefined);
  let savingTracking = $state(false);
  let closing = false;
  let active = true;
  let lastSentDraft: Tracking | undefined;
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<TrackingStatus>();
  let originalHistory = $state<HistoryEntry[]>([]);
  let autoHistory = $state(false);
  let historyOpen = $state(false);
  let originalProgress = $state(0);
  let autoProgress = $state(false);
  let saveStatus = $state('');
  let saveError = $state('');
  let conflictDraft = $state('');
  let retryAction = $state<'save' | 'remove' | 'part'>();
  let copiedDraft = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<boolean> | undefined;

  let editorTab = $state<'details' | 'tracking' | 'reviews' | 'seasons'>('details');
  let refreshingCatalog = $state(false);
  let refreshError = $state('');

  let currentStatusLabels = $derived(item ? statusLabels(item.entry.format) : {});

  let canonicalSeries = $derived.by((): SeriesEntry | undefined => {
    if (!item || item.entry.format !== 'series') return undefined;
    const canonicalId = library.canonicalIdOf(item.entry.id);
    const resolved = library.catalog.find(
      (candidate): candidate is SeriesEntry =>
        candidate.format === 'series' && candidate.id === canonicalId
    );
    return resolved ?? { ...item.entry, id: canonicalId };
  });

  let refreshTarget = $derived(
    canonicalSeries ?? (item?.entry.format === 'movie' ? item.entry : undefined)
  );

  let seriesSeasonCount = $derived(
    canonicalSeries
      ? library.catalog.filter(
          (candidate) =>
            candidate.format === 'season' && candidate.metadata.parentId === canonicalSeries.id
        ).length
      : 0
  );

  let currentDraft = $derived.by((): Tracking | undefined => {
    if (!item) return undefined;
    const tracking = $state.snapshot(item.tracking);
    tracking.tags = [...tags];
    return tracking;
  });
  let baselineJson = $derived(sourceItem ? JSON.stringify(sourceItem.tracking) : '');
  let draftJson = $derived(currentDraft ? JSON.stringify(currentDraft) : '');
  let isDirty = $derived(Boolean(currentDraft && sourceItem && draftJson !== baselineJson));

  let validationError = $derived.by((): string => {
    if (!item || !sourceItem || !currentDraft || !isDirty) return '';
    const candidate = structuredClone(currentDraft);
    normalizeTrackingDraft(item.entry, candidate, sourceItem.tracking);
    const parsed = libraryEntrySchema.safeParse({ entry: item.entry, tracking: candidate });
    return parsed.success ? '' : parsed.error.issues[0].message;
  });

  let displayedError = $derived(saveError || validationError);
  let trackingStatus = $derived(
    savingTracking || pending === 'track' || pending === 'save'
      ? 'Saving…'
      : isDirty || displayedError
        ? ''
        : saveStatus
  );
  let footerStatus = $derived(
    trackingStatus === 'Saving…' || customState.saving
      ? 'Saving…'
      : trackingStatus || customState.status
  );

  let autosaveKey = $derived(
    isDirty && !validationError && !saveError && !conflictDraft ? draftJson : ''
  );

  $effect(() => {
    if (!autosaveKey) return;
    const timer = setTimeout(() => void flushChanges(), 250);
    saveTimer = timer;
    return () => {
      clearTimeout(timer);
      if (saveTimer === timer) saveTimer = undefined;
    };
  });

  function clearTransientState() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    clearTimeout(copiedTimer);
    copiedTimer = undefined;
    copiedDraft = false;
    confirmDelete = false;
    message = '';
    saveStatus = '';
    saveError = '';
    conflictDraft = '';
    retryAction = undefined;
    refreshError = '';
  }

  async function cacheSeason(season: SeasonEntry) {
    const id = library.canonicalIdOf(season.id);
    if (!isTmdbSeason(season)) return;
    const series = library.catalog.find((entry) => entry.id === season.metadata.parentId);
    if (!series || !tmdbSeriesId(series)) return;
    const cached = library.catalog.filter(
      (entry): entry is EpisodeEntry => entry.format === 'episode' && entry.metadata.parentId === id
    );
    if (seasonEpisodesLoaded(season, cached)) return;
    try {
      await library.loadSeasonEpisodes(series.id, season.metadata.number);
    } catch (error) {
      if (item?.entry.id === season.id && !message) message = (error as Error).message;
    }
  }

  function recordFor(id: string) {
    return library.recordFor ? library.recordFor(id) : library.itemFor(id);
  }

  function loadEditable(target: LibraryEntry, targetUntracked: boolean) {
    if (!isEditableItem(target)) return false;
    clearTransientState();
    sourceItem = structuredClone(target);
    item = structuredClone(target);
    isUntracked = targetUntracked;
    editorTab = 'details';
    tags = [...target.tracking.tags];
    tagDraft = '';
    originalStatus = target.tracking.status;
    originalProgress = progressValueOf(target) ?? 0;
    autoProgress = false;
    originalHistory = structuredClone(target.tracking.history);
    autoHistory = false;
    historyOpen = target.tracking.history.length === 1;
    if (target.entry.format === 'season') void cacheSeason(target.entry);
    return true;
  }

  function loadCatalogEntry(target: EditableEntry, existing?: LibraryEntry) {
    const isPartEntry = target.format === 'season' || target.format === 'episode';
    const loaded = existing ?? library.draftFor(target);
    const normalized =
      isPartEntry && (!existing || existing.tracking.deleted)
        ? { ...loaded, tracking: { ...loaded.tracking, deleted: true } }
        : { ...loaded, tracking: { ...loaded.tracking, deleted: false } };
    const untrackedTarget = !existing || existing.tracking.deleted;
    return loadEditable(normalized, untrackedTarget);
  }

  function syncAutoTrackedSeries() {
    if (!canonicalSeries || !item || !isSeriesItem(item) || !sourceItem || !isUntracked) return;
    const confirmed = library.itemFor(canonicalSeries.id);
    if (!confirmed || !isSeriesItem(confirmed)) return;
    if (!isDirty) {
      loadEditable(confirmed, false);
    } else {
      sourceItem = structuredClone(confirmed);
      item.tracking.version = confirmed.tracking.version;
      isUntracked = false;
    }
  }

  async function openPartEditor(part: SeasonEntry | EpisodeEntry) {
    if (
      busy ||
      !item ||
      !isSeriesItem(item) ||
      !sourceItem ||
      !isSeriesItem(sourceItem) ||
      !canonicalSeries
    )
      return;
    if (!(await flushAll(true))) return;
    pending = 'open';
    try {
      const existing = await library.readEntryItem(part.id);
      stashedSeries = {
        canonicalSeries,
        item: $state.snapshot(item) as SeriesItem,
        sourceItem: structuredClone(sourceItem),
        isUntracked,
        tags: [...tags],
        tagDraft,
        originalStatus,
        originalHistory: $state.snapshot(originalHistory),
        autoHistory,
        historyOpen
      };
      loadCatalogEntry(part, existing);
    } catch (error) {
      message = (error as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function backToSeries() {
    if (!stashedSeries || !(await flushAll(true))) return;
    const saved = stashedSeries;
    stashedSeries = null;
    const confirmed = library.itemFor(saved.canonicalSeries.id);
    if (saved.isUntracked && confirmed && isSeriesItem(confirmed)) {
      loadEditable(confirmed, false);
      editorTab = 'seasons';
      return;
    }
    clearTransientState();
    item = structuredClone(saved.item);
    sourceItem = structuredClone(saved.sourceItem);
    editorTab = 'seasons';
    isUntracked = saved.isUntracked;
    tags = [...saved.tags];
    tagDraft = saved.tagDraft;
    originalStatus = saved.originalStatus;
    originalHistory = structuredClone(saved.originalHistory);
    autoHistory = saved.autoHistory;
    historyOpen = saved.historyOpen;
    originalProgress = 0;
    autoProgress = false;
  }

  onMount(() => {
    if (initial) {
      if (!loadEditable(initial, initial.tracking.deleted)) {
        close();
        return;
      }
    } else if (untracked) {
      loadCatalogEntry(untracked, recordFor(untracked.id));
    }
    dialogOpen = true;
    if (refreshTarget && hasRefreshableReference(refreshTarget)) {
      void library.refreshMedia(refreshTarget).catch(() => {});
    }
    return () => {
      active = false;
      clearTimeout(saveTimer);
      clearTimeout(copiedTimer);
    };
  });

  function appendViewing() {
    if (!item) return;
    item.tracking.history.push({ started: null, finished: today() });
    autoHistory = false;
    historyOpen = true;
  }

  function removeViewing(index: number) {
    if (!item) return;
    item.tracking.history.splice(index, 1);
    autoHistory = false;
  }

  function setStatus(status: TrackingStatus) {
    if (!item || !originalStatus) return;
    const currentProgress = progressValueOf(item);
    if (currentProgress !== null) {
      // Undo only automatic changes from a previous selection in this dialog.
      if (autoProgress) setProgressValue(item, originalProgress);
      else originalProgress = currentProgress;
    }
    if (autoHistory) {
      item.tracking.history = $state.snapshot(originalHistory);
    } else {
      originalHistory = $state.snapshot(item.tracking.history);
    }
    item.tracking.status = originalStatus;
    const beforeProgress = progressValueOf(item);
    const beforeHistory = JSON.stringify(item.tracking.history);
    changeStatus(item, status, today());
    autoProgress = beforeProgress !== null && progressValueOf(item) !== beforeProgress;
    autoHistory = JSON.stringify(item.tracking.history) !== beforeHistory;
    if (item.tracking.history.length === 1 && beforeHistory === '[]') {
      historyOpen = true;
    }
  }

  function commitTagDraft() {
    if (!tagDraft.trim()) {
      tagDraft = '';
      return;
    }
    const next = collectTags(tags, tagDraft);
    if (next.length !== tags.length || next.some((tag, i) => tag !== tags[i])) {
      tags = next;
    }
    tagDraft = '';
  }

  async function flushChanges(commitPendingTags = false): Promise<boolean> {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (commitPendingTags) commitTagDraft();
    if (saving) {
      if (!(await saving)) return false;
      return flushChanges(commitPendingTags);
    }
    if (!item || !sourceItem) return true;
    if (saveError || conflictDraft || validationError) return false;
    if (!isDirty || !currentDraft) return true;

    const current = $state.snapshot(item);
    const sentDraft = structuredClone(currentDraft);
    const tracking = structuredClone(sentDraft);
    const baseline = structuredClone(sourceItem.tracking);
    const tracked = !isUntracked;
    lastSentDraft = sentDraft;
    const run = (async () => {
      try {
        message = '';
        normalizeTrackingDraft(current.entry, tracking, baseline);
        const parsed = libraryEntrySchema.safeParse({ entry: current.entry, tracking });
        if (!parsed.success) throw new Error(parsed.error.issues[0].message);
        savingTracking = true;
        const canonical = { ...parsed.data.entry, id: library.canonicalIdOf(parsed.data.entry.id) };
        const saved = await library.saveEntryTracking(canonical, parsed.data.tracking, {
          base: baseline,
          tracked
        });
        if (!active || !item) return false;
        acceptSaved(saved, sentDraft);
        return true;
      } catch (error) {
        if (!active) return false;
        saveError = (error instanceof Error && error.message) || 'Could not save changes.';
        if (error && typeof error === 'object' && 'status' in error && error.status === 409) {
          conflictDraft = JSON.stringify(tracking, null, 2);
        } else if (library.retryableWrite) {
          retryAction = 'save';
        }
        saveStatus = '';
        return false;
      } finally {
        savingTracking = false;
        saving = undefined;
      }
    })();
    saving = run;
    return run;
  }

  function acceptSaved(saved: Tracking, sentDraft?: Tracking) {
    if (!item || !active) return;
    const editedWhileSaving = sentDraft !== undefined && draftJson !== JSON.stringify(sentDraft);
    item.entry.id = saved.entryId;
    if (editedWhileSaving && sentDraft) {
      sourceItem = {
        ...$state.snapshot(item),
        tracking: structuredClone(saved)
      } as EditableItem;
      item.tracking.entryId = saved.entryId;
      item.tracking.version = saved.version;
      item.tracking.updatedAt = saved.updatedAt;
      if (
        item.tracking.status === sentDraft.status &&
        item.tracking.queueOrder === sentDraft.queueOrder
      ) {
        item.tracking.queueOrder = saved.queueOrder;
      }
      isUntracked = saved.deleted;
      if (item.tracking.status === sentDraft.status) {
        originalStatus = saved.status;
        if (JSON.stringify(item.tracking.history) === JSON.stringify(sentDraft.history)) {
          originalHistory = structuredClone(saved.history);
          autoHistory = false;
        }
        const sentProgress = progressValueOf({
          entry: item.entry,
          tracking: sentDraft
        } as EditableItem);
        if (progressValueOf(item) === sentProgress) {
          originalProgress = progressValueOf(item) ?? 0;
          autoProgress = false;
        }
      }
      saveError = '';
      conflictDraft = '';
      retryAction = undefined;
      saveStatus = '';
      return;
    }
    item.tracking = structuredClone(saved);
    sourceItem = $state.snapshot(item);
    if (tags.length !== saved.tags.length || tags.some((tag, i) => tag !== saved.tags[i])) {
      tags = [...saved.tags];
    }
    isUntracked = saved.deleted;
    originalStatus = saved.status;
    originalHistory = structuredClone(saved.history);
    originalProgress = progressValueOf(item) ?? 0;
    autoHistory = false;
    autoProgress = false;
    saveError = '';
    conflictDraft = '';
    retryAction = undefined;
    saveStatus = 'Changes saved';
  }

  async function retryWrite() {
    if (busy || !retryAction) return;
    const action = retryAction;
    pending = action;
    try {
      const result = await library.retry();
      if (action === 'save') acceptSaved(result as Tracking, lastSentDraft);
      else if (action === 'remove') {
        if (stashedSeries) await backToSeries();
        else close();
      } else {
        message = '';
        retryAction = undefined;
      }
    } catch (error) {
      const text = error instanceof Error ? error.message : 'Could not retry.';
      if (action === 'save') {
        saveError = text;
        if (error && typeof error === 'object' && 'status' in error && error.status === 409) {
          conflictDraft = JSON.stringify(currentDraft, null, 2);
          retryAction = undefined;
        }
      } else {
        message = text;
        if (!library.retryableWrite) retryAction = undefined;
      }
    } finally {
      pending = undefined;
    }
  }

  function startNewEdit() {
    if (!item) return;
    const current = recordFor(library.canonicalIdOf(item.entry.id));
    const previousTab = editorTab;
    loadCatalogEntry(item.entry, current);
    editorTab = previousTab;
  }

  function copyConflictDraft() {
    if (!conflictDraft) return;
    navigator.clipboard
      ?.writeText(conflictDraft)
      .then(() => {
        copiedDraft = true;
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          copiedDraft = false;
        }, 2000);
      })
      .catch(() => {});
  }

  function hasPendingTracking(): boolean {
    return Boolean(saving || isDirty || tagDraft.trim());
  }

  function flushAll(commitPendingTags = false): Promise<boolean> {
    if (!customFieldEditor?.needsFlush()) return flushChanges(commitPendingTags);
    return Promise.all([flushChanges(commitPendingTags), customFieldEditor.flush()]).then(
      ([trackingOk, customOk]) => trackingOk && customOk
    );
  }

  function handleCustomFieldChange(saved?: CustomFieldValueRecord) {
    if (isCustomFieldValueRecord(saved) && library.applyCustomFieldValue) {
      library.applyCustomFieldValue(saved);
      return;
    }
    return library.refresh(false);
  }

  function manageCustomFields() {
    if (!openCustomFields) return;
    if (!hasPendingTracking() && !customFieldEditor?.needsFlush()) {
      openCustomFields();
      return;
    }
    void flushAll(true).then((ok) => {
      if (ok) openCustomFields();
    });
  }

  async function requestClose() {
    if (busy || closing || customState.saving) return;
    closing = true;
    try {
      if (await flushAll(true)) close();
    } finally {
      closing = false;
    }
  }

  function discardAndClose() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    close();
  }

  async function trackNow() {
    if (busy || !item || !sourceItem || !isUntracked || !currentDraft) return;
    if (item.entry.format !== 'movie' && item.entry.format !== 'series') return;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (saving && !(await saving)) return;
    if (!item || !sourceItem || !isUntracked || !currentDraft) return;
    commitTagDraft();
    const sentDraft = structuredClone(currentDraft);
    const tracking = structuredClone(sentDraft);
    tracking.deleted = false;
    const baseline = structuredClone(sourceItem.tracking);
    lastSentDraft = sentDraft;
    pending = 'track';
    saveError = '';
    try {
      const canonical = { ...item.entry, id: library.canonicalIdOf(item.entry.id) };
      const parsed = libraryEntrySchema.safeParse({ entry: canonical, tracking });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const saved = await library.saveEntryTracking(canonical, parsed.data.tracking, {
        base: baseline,
        tracked: false
      });
      acceptSaved(saved, sentDraft);
    } catch (error) {
      saveError = (error instanceof Error && error.message) || 'Could not save changes.';
      if (library.retryableWrite) retryAction = 'save';
      saveStatus = '';
    } finally {
      pending = undefined;
    }
  }

  async function remove() {
    if (!(await flushAll()) || !item || !sourceItem) return;
    pending = 'remove';
    try {
      const canonical = { ...item.entry, id: library.canonicalIdOf(item.entry.id) };
      await library.saveEntryTracking(
        canonical,
        { ...sourceItem.tracking, deleted: true },
        {
          base: sourceItem.tracking,
          tracked: true
        }
      );
      if (stashedSeries) await backToSeries();
      else close();
    } catch (error) {
      message = error instanceof Error ? error.message : 'Could not remove entry.';
      if (library.retryableWrite) retryAction = 'remove';
    } finally {
      pending = undefined;
    }
  }
</script>

{#snippet entryPreview(data: EditableEntry)}
  <div class="flex items-start gap-3">
    {#if data.poster}<img src={data.poster} alt="" width="92" class="rounded-md" />{/if}
    <div class="min-w-0">
      <h3 class="text-base font-bold text-foreground">
        {data.title}{data.format !== 'series' && data.year ? ` ${data.year}` : ''}
      </h3>
      {#if data.format === 'movie' && data.metadata.runtime !== null}
        <p class="text-sm text-muted-foreground">{data.metadata.runtime} min</p>
      {:else if data.format === 'series'}
        <p class="text-sm text-muted-foreground">
          {[
            'TV series',
            data.year,
            data.metadata.seriesStatus && seriesStatusLabels[data.metadata.seriesStatus]
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      {:else if data.format === 'season'}
        <p class="text-sm text-muted-foreground">
          {[
            `Season ${data.metadata.number}`,
            data.metadata.airDate,
            data.metadata.episodeCount !== undefined &&
              `${data.metadata.episodeCount} ${data.metadata.episodeCount === 1 ? 'episode' : 'episodes'}`
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      {:else if data.format === 'episode'}
        <p class="text-sm text-muted-foreground">
          {[
            `Episode ${data.metadata.number}`,
            data.metadata.runtime != null && `${data.metadata.runtime} min`,
            data.metadata.airDate
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      {/if}
      {#if data.overview}<p class="mt-2 line-clamp-4 text-sm text-muted-foreground">
          {data.overview}
        </p>{/if}
    </div>
  </div>
{/snippet}

{#snippet trackingPanel()}
  {#if item}
    <div class="grid grid-cols-2 gap-4">
      <Label class="grid gap-1.5 text-sm font-medium text-foreground">
        Status
        <NativeSelect
          bind:ref={statusSelectEl}
          disabled={busy}
          bind:value={
            () => item?.tracking.status ?? 'backlog',
            (value) => setStatus(trackingStatusSchema.parse(value))
          }
        >
          {#each Object.entries(currentStatusLabels) as [key, label] (key)}<option value={key}>
              {label}
            </option>{/each}
        </NativeSelect>
      </Label>
      <Label class="grid gap-1.5 text-sm font-medium text-foreground">
        Priority
        <NativeSelect bind:value={item.tracking.priority} disabled={busy}>
          {#each Object.entries(priorities) as [key, label] (key)}<option value={key}>
              {label}
            </option>{/each}
        </NativeSelect>
      </Label>
      {#if hasMinuteProgress(item)}
        <Label class="grid gap-1.5 text-sm font-medium text-foreground">
          Progress (min)
          <Input
            type="number"
            required
            min={0}
            disabled={busy ||
              (item.tracking.status === 'completed' && !!item.entry.metadata.runtime)}
            bind:value={item.tracking.progress.minutes}
            oninput={() => (autoProgress = false)}
          />
        </Label>
      {:else if isSeasonItem(item)}
        <Label class="grid gap-1.5 text-sm font-medium text-foreground">
          Progress (%)
          <Input
            type="number"
            required
            min={0}
            max={100}
            step={1}
            disabled={busy}
            bind:value={item.tracking.progress.percentage}
            oninput={() => (autoProgress = false)}
          />
        </Label>
      {/if}
    </div>
    {#if (item.entry.format === 'movie' && item.tracking.status === 'completed' && originalStatus === 'completed') || (item.entry.format === 'episode' && item.tracking.status === 'completed')}
      <div class="flex items-center justify-between gap-3">
        {#if item.entry.format === 'movie' && item.tracking.status === 'completed' && originalStatus === 'completed'}
          <Button
            variant="link"
            class="h-auto px-0"
            disabled={busy}
            onclick={() => setStatus('in-progress')}
          >
            <RotateCcw class="size-4" />Rewatch
          </Button>
        {:else}
          <Button variant="link" class="h-auto px-0" disabled={busy} onclick={appendViewing}>
            <RotateCcw class="size-4" />Watch again
          </Button>
        {/if}
      </div>
    {/if}
    <ViewingHistoryEditor
      history={item.tracking.history}
      disabled={busy}
      bind:open={historyOpen}
      onchange={(index, field, value) => {
        if (!item) return;
        item.tracking.history[index][field] = value;
        autoHistory = false;
      }}
      onadd={appendViewing}
      onremove={removeViewing}
    />
    <div class="grid gap-1.5">
      <Label for={tagsInputId} class="text-sm font-medium text-foreground">Tags</Label>
      <TagInput
        id={tagsInputId}
        bind:tags
        bind:draft={tagDraft}
        placeholder="Add tag, separate with comma"
        readonly={busy}
      />
    </div>
    <CustomFieldEditor
      bind:this={customFieldEditor}
      entryId={library.canonicalIdOf(item.entry.id)}
      format={item.entry.format}
      {library}
      disabled={busy}
      onchange={handleCustomFieldChange}
      onstate={(state) => (customState = state)}
      onmanage={openCustomFields ? () => void manageCustomFields() : undefined}
    />
  {/if}
{/snippet}

{#snippet reviewsPanel()}
  {#if item}
    <section class="grid gap-3" aria-label="Rating and review">
      <RatingInput
        value={item.tracking.rating}
        disabled={busy}
        resetKey={item.entry.id}
        onchange={(next) => {
          if (item) item.tracking.rating = next;
        }}
      />
      <div class="grid gap-1.5">
        <Label for={`${uid}-review`}>Review</Label>
        <Textarea
          id={`${uid}-review`}
          bind:value={item.tracking.review}
          disabled={busy || isUntracked}
        />
        {#if isUntracked}<p class="text-xs text-muted-foreground">
            Add to your library to write a review.
          </p>{/if}
      </div>
    </section>
  {/if}
{/snippet}

{#snippet editorFooter()}
  {#if item}
    <div
      class="sticky -bottom-4.5 -mb-3 flex min-h-15 items-center justify-between gap-3 border-t border-border bg-popover py-3 sm:-bottom-6"
    >
      {#if !isUntracked}
        <Button
          variant="ghost"
          size="icon"
          class="text-destructive hover:bg-destructive/10 hover:text-destructive"
          aria-label={formatMeta[item.entry.format].remove}
          disabled={busy}
          onclick={() => {
            confirmDelete = true;
            message = '';
          }}
        >
          <Trash2 class="size-4.5" />
        </Button>
      {:else if item.entry.format === 'movie' || item.entry.format === 'series'}
        <Button variant="secondary" disabled={busy} onclick={() => void trackNow()}>
          <Plus class="size-4" />Add to library
        </Button>
      {:else}
        <span></span>
      {/if}
      {#if footerStatus}
        {#key footerStatus}
          <span
            role="status"
            class="footer-status inline-flex items-center gap-1.5 text-sm text-muted-foreground"
          >
            {#if footerStatus === 'Changes saved'}
              <svg
                viewBox="0 0 14 14"
                class="size-3.5 shrink-0 text-[var(--success)]"
                aria-hidden="true"
              >
                <path
                  class="footer-saved-check"
                  d="M2.5 7.4 5.5 10.4 11.5 3.8"
                  pathLength="1"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.8"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            {/if}
            {footerStatus}
          </span>
        {/key}
      {/if}
    </div>
  {/if}
{/snippet}

<Dialog.Root
  open={dialogOpen}
  onOpenChange={(next) => {
    if (!next && !customFieldsOpen) void requestClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class={[
      'max-h-[92dvh] content-start gap-0 overflow-y-auto rounded-[18px] border border-border p-4.5 [scrollbar-gutter:stable] sm:max-w-[560px] sm:p-6',
      canonicalSeries && !confirmDelete && !customEntry && 'h-[min(760px,88dvh)]'
    ]}
    onEscapeKeydown={(e) => {
      e.preventDefault();
      if (!customFieldsOpen) void requestClose();
    }}
    onInteractOutside={(e) => {
      e.preventDefault();
      if (!customFieldsOpen) void requestClose();
    }}
    onOpenAutoFocus={(e) => {
      const target = searchInputEl ?? statusSelectEl;
      if (target) {
        e.preventDefault();
        target.focus();
      }
    }}
  >
    <div class="mb-6 flex items-center justify-between gap-3">
      <Dialog.Title
        class="font-display text-[22px] leading-[1.2] font-extrabold tracking-[-0.035em] text-foreground"
      >
        {item ? formatMeta[item.entry.format].heading : 'Add media'}
      </Dialog.Title>
      <div class="flex items-center gap-2">
        {#if item && !confirmDelete && !customEntry}
          <Toggle
            size="sm"
            aria-label="Favourite"
            class={[
              'size-9 rounded-md bg-transparent p-0 aria-pressed:bg-transparent',
              item.tracking.favourite
                ? 'text-destructive hover:bg-destructive/10 hover:text-destructive'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground'
            ]}
            disabled={busy}
            pressed={item.tracking.favourite}
            onPressedChange={(pressed) => {
              if (item) item.tracking.favourite = pressed;
            }}
          >
            <FavouriteIcon active={item.tracking.favourite} size={18} />
          </Toggle>
        {/if}
        <Button
          variant="ghost"
          size="icon"
          class="text-muted-foreground hover:text-foreground"
          aria-label="Close"
          disabled={busy}
          onclick={() => void requestClose()}
        >
          <X class="size-5" />
        </Button>
      </div>
    </div>

    {#if customEntry}
      <Button
        type="button"
        variant="link"
        class="mb-2 justify-self-start px-0"
        disabled={busy || customState.saving}
        onclick={async () => {
          if (!customFieldEditor || (await customFieldEditor.flush())) customEntry = undefined;
        }}
      >
        Back
      </Button>
      <CustomFieldEditor
        bind:this={customFieldEditor}
        entryId={customEntry.id}
        format={customEntry.format}
        {library}
        standalone={true}
        onchange={handleCustomFieldChange}
        onstate={(state) => (customState = state)}
        onmanage={openCustomFields ? () => void manageCustomFields() : undefined}
      />
    {/if}
    {#if !item}
      <div class={customEntry ? 'hidden' : 'contents'} hidden={Boolean(customEntry)}>
        <CatalogSearchAdd
          {library}
          bind:searchInputRef={searchInputEl}
          onOpenEntry={(candidate) => {
            loadCatalogEntry(candidate);
            if (candidate.format === 'series') editorTab = 'seasons';
            if (hasRefreshableReference(candidate)) {
              void library.refreshMedia(candidate).catch(() => {});
            }
          }}
          onEditCustomFields={(candidate) => (customEntry = candidate)}
          onClose={close}
          onBusy={(value) => (pending = value ? 'search-add' : undefined)}
        />
      </div>
    {:else if !customEntry && confirmDelete}
      <p class="text-sm text-muted-foreground">
        Remove {item.entry.title} from your library? Its tracking and viewing history will be retained.
      </p>
      <div class="mt-5 flex items-center gap-3">
        <Button
          {@attach focus}
          variant="secondary"
          disabled={busy}
          onclick={() => {
            confirmDelete = false;
            message = '';
          }}
        >
          Cancel
        </Button>
        <Button
          variant="destructive"
          disabled={busy}
          aria-busy={pending === 'remove'}
          onclick={() => void remove()}
        >
          {#if pending === 'remove'}
            <LoaderCircle class="size-4 motion-safe:animate-spin" />Removing…
          {:else}
            {formatMeta[item.entry.format].remove}
          {/if}
        </Button>
      </div>
    {:else if !customEntry}
      <form class="grid gap-5" onsubmit={(e) => e.preventDefault()}>
        <fieldset disabled={!!saveError} class="grid min-w-0 gap-5">
          {#if stashedSeries}
            <Button
              variant="link"
              class="h-auto justify-self-start px-0"
              disabled={busy}
              onclick={() => void backToSeries()}
            >
              <ArrowLeft class="size-4" />Back to {stashedSeries.canonicalSeries.title}
            </Button>
          {/if}
          {@render entryPreview(item.entry)}
          <Tabs.Root
            value={editorTab}
            activationMode="manual"
            onValueChange={(value) => {
              if (
                value !== 'details' &&
                value !== 'tracking' &&
                value !== 'reviews' &&
                value !== 'seasons'
              )
                return;
              if (value === 'seasons' && !canonicalSeries) return;
              if (editorTab === 'seasons') syncAutoTrackedSeries();
              editorTab = value;
            }}
            class="grid min-w-0 gap-5"
          >
            <div
              class="w-fit max-w-full overflow-x-auto"
              {@attach slidingThumb(
                '[data-state="active"], [aria-selected="true"]',
                `${editorTab}:${seriesSeasonCount}`
              )}
            >
              <Tabs.List aria-label="Media sections" class="relative w-fit bg-secondary">
                <span
                  data-seg-thumb
                  aria-hidden="true"
                  class="seg-thumb pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-background opacity-0 shadow-sm"
                ></span>
                {#each ['details', 'tracking', 'reviews'] as tab (tab)}
                  <Tabs.Trigger
                    id={`${uid}-tab-${tab}`}
                    aria-controls={`${uid}-panel-${tab}`}
                    value={tab}
                    disabled={busy}
                    class="relative z-10 data-active:bg-transparent group-data-[variant=default]/tabs-list:data-active:shadow-none data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"
                  >
                    {tab === 'details' ? 'Details' : tab === 'tracking' ? 'Tracking' : 'Reviews'}
                  </Tabs.Trigger>
                {/each}
                {#if canonicalSeries}
                  <Tabs.Trigger
                    id={`${uid}-tab-seasons`}
                    aria-controls={`${uid}-panel-seasons`}
                    value="seasons"
                    disabled={busy}
                    class="relative z-10 data-active:bg-transparent group-data-[variant=default]/tabs-list:data-active:shadow-none data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-active:border-transparent dark:data-active:bg-transparent"
                  >
                    Seasons ({seriesSeasonCount})
                  </Tabs.Trigger>
                {/if}
              </Tabs.List>
            </div>
            <div
              id={`${uid}-panel-details`}
              role="tabpanel"
              aria-labelledby={`${uid}-tab-details`}
              hidden={editorTab !== 'details'}
              style:display={editorTab === 'details' ? undefined : 'none'}
              class="grid min-w-0 gap-5"
            >
              {#key item.entry.id}
                <SharedMetadata
                  entryId={item.entry.id}
                  request={(path, init) => library.request(path, init)}
                  {administrator}
                  classifications={item.entry.classifications}
                />
              {/key}
              {#if administrator}
                <CatalogAdmin
                  entry={item.entry}
                  request={(path, init) => library.request(path, init)}
                  onupdated={async () => {
                    await library.refresh(false);
                    if (library.stale)
                      throw new Error('Correction saved, but refresh failed. Retry refresh.');
                    const updated = library.catalog.find((entry) => entry.id === item?.entry.id);
                    if (updated && item && sourceItem && updated.format === item.entry.format) {
                      item.entry = updated as never;
                      sourceItem.entry = updated as never;
                    }
                  }}
                  onremoved={async () => {
                    discardAndClose();
                    await library.refresh(false);
                  }}
                />
              {/if}
              {#if refreshTarget && hasRefreshableReference(refreshTarget)}
                <Button
                  variant="link"
                  class="h-auto justify-self-start px-0"
                  disabled={refreshingCatalog}
                  aria-busy={refreshingCatalog}
                  onclick={async () => {
                    refreshingCatalog = true;
                    refreshError = '';
                    try {
                      if (refreshTarget) await library.refreshMedia(refreshTarget, true);
                    } catch (error) {
                      refreshError =
                        error instanceof Error ? error.message : 'Could not refresh metadata.';
                    } finally {
                      refreshingCatalog = false;
                    }
                  }}
                >
                  <RefreshCw
                    class={['size-4', { 'motion-safe:animate-spin': refreshingCatalog }]}
                  />
                  {refreshingCatalog ? 'Refreshing from TMDB…' : 'Refresh from TMDB'}
                </Button>
                {#if refreshError}
                  <Alert.Root variant="destructive">
                    <Alert.Description>{refreshError}</Alert.Description>
                  </Alert.Root>
                {/if}
              {/if}
            </div>
            <div
              id={`${uid}-panel-tracking`}
              role="tabpanel"
              aria-labelledby={`${uid}-tab-tracking`}
              hidden={editorTab !== 'tracking'}
              style:display={editorTab === 'tracking' ? undefined : 'none'}
              class="grid min-w-0 gap-5"
            >
              {@render trackingPanel()}
            </div>
            <div
              id={`${uid}-panel-reviews`}
              role="tabpanel"
              aria-labelledby={`${uid}-tab-reviews`}
              hidden={editorTab !== 'reviews'}
              style:display={editorTab === 'reviews' ? undefined : 'none'}
              class="grid min-w-0 gap-5"
            >
              {@render reviewsPanel()}
            </div>
            {#if canonicalSeries && editorTab === 'seasons'}
              <div
                id={`${uid}-panel-seasons`}
                role="tabpanel"
                aria-labelledby={`${uid}-tab-seasons`}
              >
                <SeasonBrowser
                  {library}
                  series={canonicalSeries}
                  {busy}
                  expanded={expandedSeasons}
                  onEditEntry={(part) => void openPartEditor(part)}
                  onError={(err) => {
                    message = err;
                    retryAction = err && library.retryableWrite ? 'part' : undefined;
                  }}
                />
              </div>
            {/if}
          </Tabs.Root>
          {@render editorFooter()}
        </fieldset>
      </form>
    {/if}

    {#if library.stale}
      <Alert.Root variant="destructive" class="mt-3 flex items-center justify-between gap-2">
        <Alert.Description>Data may be stale.</Alert.Description>
        <Button
          variant="link"
          size="sm"
          class="h-auto px-0"
          disabled={library.syncing}
          onclick={() => void library.refresh().catch(() => {})}
        >
          {library.syncing ? 'Refreshing…' : 'Retry read'}
        </Button>
      </Alert.Root>
    {/if}

    {#if message}
      <Alert.Root variant="destructive" class="mt-3">
        <Alert.Description>{message}</Alert.Description>
      </Alert.Root>
      {#if retryAction && retryAction !== 'save'}
        <div class="mt-2">
          <Button
            variant="secondary"
            disabled={busy}
            aria-busy={busy}
            onclick={() => void retryWrite()}
          >
            {busy ? 'Retrying…' : 'Retry'}
          </Button>
        </div>
      {/if}
    {/if}

    {#if !displayedError && customState.hasBlockingError}
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <Button
          variant="destructive"
          disabled={busy || customState.saving}
          onclick={discardAndClose}
        >
          Discard changes and close
        </Button>
      </div>
    {/if}

    {#if displayedError}
      <Alert.Root variant="destructive" class="mt-3">
        <Alert.Description>{displayedError}</Alert.Description>
      </Alert.Root>
      {#if conflictDraft}
        <p class="mt-2 text-sm text-muted-foreground">
          Your draft is preserved for copying. Review the confirmed data before starting a new edit.
        </p>
        <Textarea
          class="mt-2 font-mono text-xs"
          aria-label="Conflict draft"
          readonly
          rows={8}
          value={conflictDraft}
        />
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="secondary" onclick={copyConflictDraft}>
            {copiedDraft ? 'Copied' : 'Copy draft'}
          </Button>
          <Button
            variant="secondary"
            disabled={library.stale || library.syncing}
            onclick={startNewEdit}
          >
            Start new edit
          </Button>
          <Button variant="destructive" onclick={discardAndClose}>Discard draft and close</Button>
        </div>
      {:else}
        <div class="mt-3 flex flex-wrap items-center gap-2">
          {#if retryAction === 'save'}
            <Button
              variant="secondary"
              disabled={busy}
              aria-busy={busy}
              onclick={() => void retryWrite()}
            >
              {busy ? 'Retrying…' : 'Retry save'}
            </Button>
          {:else if saveError}
            <Button
              variant="secondary"
              disabled={busy}
              onclick={() => {
                saveError = '';
                void flushChanges();
              }}
            >
              Try again
            </Button>
          {/if}
          <Button variant="destructive" disabled={busy} onclick={discardAndClose}>
            Discard changes and close
          </Button>
        </div>
      {/if}
    {/if}
  </Dialog.Content>
</Dialog.Root>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .footer-status {
      animation: footer-status-in 150ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .footer-saved-check {
      stroke-dasharray: 1;
      stroke-dashoffset: 1;
      animation: footer-check-draw 220ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
  }

  @keyframes footer-status-in {
    from {
      opacity: 0;
      transform: translateY(2px);
    }
  }

  @keyframes footer-check-draw {
    to {
      stroke-dashoffset: 0;
    }
  }
</style>
