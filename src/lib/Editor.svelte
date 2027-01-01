<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    ArrowLeft,
    BookmarkMinus,
    BookmarkPlus,
    LoaderCircle,
    RotateCcw,
    X
  } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import { Toggle } from './components/ui/toggle/index.js';
  import FavouriteIcon from './FavouriteIcon.svelte';
  import RefreshIcon from './RefreshIcon.svelte';
  import RatingInput from './RatingInput.svelte';
  import ViewingHistoryEditor from './ViewingHistoryEditor.svelte';
  import CatalogSearchAdd from './CatalogSearchAdd.svelte';
  import SharedMetadata from './SharedMetadata.svelte';
  import CatalogAdmin from './CatalogAdmin.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Tabs from './components/ui/tabs/index.js';
  import { isAllowedPosterUrl, type CatalogEntry, type SeriesStatus } from './catalog';
  import type { ExplorerFormatting } from './explorer';
  import {
    formatEntryPreviewDate,
    formatEntryPreviewRuntime,
    resolveFieldFormatting
  } from './explorer-formatting';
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
    hasActiveChildren,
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
    formatting,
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
    formatting?: ExplorerFormatting;
    close: () => void;
    openCustomFields?: () => void;
    customFieldsOpen?: boolean;
    administrator?: boolean;
  } = $props();

  const ratingFormat = $derived(resolveFieldFormatting(formatting, 'rating'));
  const genreChipStyle = $derived(
    resolveFieldFormatting(formatting, 'catalog.classifications').chipStyle
  );
  const progressFormat = $derived(resolveFieldFormatting(formatting, 'tracking.progress.minutes'));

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
  let refreshResult = $state<'success' | 'error'>();
  let refreshError = $state('');
  let adminError = $state('');
  let sharedMetadata = $state<SharedMetadata>();
  let editingCatalog = $state(false);
  let catalogLoading = $state(false);
  let catalogSaving = $state(false);
  let catalogOverrides = $state.raw<Record<string, unknown>>({});
  let draftTitle = $state('');
  let draftYear = $state('');
  let draftPoster = $state('');
  let draftOverview = $state('');
  let draftClassifications = $state<string[]>([]);
  let draftClassificationText = $state('');
  let draftRuntime = $state('');
  let draftAirDate = $state('');
  let draftReleaseDate = $state('');
  let draftSeriesStatus = $state<SeriesStatus>('unknown');
  let draftEpisodeCount = $state('');
  let catalogBusy = $derived(catalogLoading || catalogSaving);

  let currentStatusLabels = $derived(item ? statusLabels(item.entry.format) : {});
  let blockedPreWatchStatuses = $derived(
    item
      ? hasActiveChildren(
          item.entry,
          library.catalog,
          (id) => (library.recordFor?.(id) ?? library.itemFor(id))?.tracking.status
        )
      : false
  );
  let displayedStatusValue = $derived(
    item
      ? blockedPreWatchStatuses &&
        (item.tracking.status === 'backlog' || item.tracking.status === 'queued')
        ? 'in-progress'
        : item.tracking.status
      : 'backlog'
  );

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
    adminError = '';
    editingCatalog = false;
    catalogOverrides = {};
  }

  function populateCatalogDraft(entry: EditableEntry) {
    const metadata = entry.metadata as Record<string, unknown>;
    draftTitle = entry.title;
    draftYear = entry.year?.toString() ?? '';
    draftPoster = entry.poster ?? '';
    draftOverview = entry.overview;
    draftClassifications = [...entry.classifications];
    draftClassificationText = '';
    draftRuntime = metadata.runtime?.toString() ?? '';
    draftAirDate = metadata.airDate?.toString() ?? '';
    draftReleaseDate = metadata.releaseDate?.toString() ?? '';
    draftSeriesStatus = (metadata.seriesStatus as SeriesStatus | undefined) ?? 'unknown';
    draftEpisodeCount = metadata.episodeCount?.toString() ?? '';
  }

  async function toggleCatalogEdit() {
    if (!item || !administrator || catalogBusy) return;
    if (editingCatalog) {
      editingCatalog = false;
      adminError = '';
      return;
    }
    const targetId = item.entry.id;
    catalogLoading = true;
    adminError = '';
    try {
      const response = await library.request(`admin/catalog/${targetId}/correction`);
      if (!response.ok) throw new Error('Could not load Catalog corrections.');
      const body = (await response.json()) as { overrides?: Record<string, unknown> };
      if (!active || item?.entry.id !== targetId) return;
      catalogOverrides = body.overrides ?? {};
      populateCatalogDraft(item.entry);
      editingCatalog = true;
      editorTab = 'details';
    } catch (cause) {
      if (active)
        adminError = cause instanceof Error ? cause.message : 'Could not load Catalog corrections.';
    } finally {
      catalogLoading = false;
    }
  }

  async function syncSharedClassifications() {
    if (!item || !sourceItem) return;
    const entryId = item.entry.id;
    const previousClassifications = item.entry.classifications;
    await library.refresh(false);
    if (!active || item?.entry.id !== entryId || !sourceItem) return;
    const updated = library.catalog.find((candidate) => candidate.id === entryId);
    if (!updated || updated.format !== item.entry.format) return;
    if (
      editingCatalog &&
      JSON.stringify(draftClassifications) === JSON.stringify(previousClassifications)
    ) {
      draftClassifications = [...updated.classifications];
    }
    item.entry = updated as never;
    sourceItem.entry = updated as never;
  }

  async function saveCatalogCorrection(method: 'PATCH' | 'DELETE') {
    if (!item || !sourceItem || !administrator || catalogBusy) return;
    const entry = item.entry;
    const metadata = entry.metadata as Record<string, unknown>;
    const changes: Record<string, unknown> = {};
    if (method === 'PATCH') {
      const nextClassifications = draftClassificationText.trim()
        ? collectTags(draftClassifications, draftClassificationText)
        : draftClassifications;
      draftClassifications = nextClassifications;
      draftClassificationText = '';
      const fields: Record<string, unknown> = {
        title: draftTitle.trim(),
        year: draftYear.trim() ? Number(draftYear) : null,
        poster: draftPoster.trim() || null,
        overview: draftOverview,
        classifications: nextClassifications
      };
      for (const [key, value] of Object.entries(fields)) {
        if (JSON.stringify(value) !== JSON.stringify(entry[key as keyof CatalogEntry]))
          changes[key] = value;
      }
      const details: Record<string, unknown> = {};
      if (entry.format === 'movie' || entry.format === 'episode') {
        const value = draftRuntime.trim() ? Number(draftRuntime) : null;
        if (value !== (metadata.runtime ?? null)) details.runtime = value;
      }
      if (entry.format === 'series' || entry.format === 'season' || entry.format === 'episode') {
        const value = draftAirDate || null;
        if (value !== (metadata.airDate ?? null)) details.airDate = value;
      }
      if (entry.format === 'movie') {
        const value = draftReleaseDate || null;
        if (value !== (metadata.releaseDate ?? null)) details.releaseDate = value;
      }
      if (entry.format === 'series' && draftSeriesStatus !== (metadata.seriesStatus ?? 'unknown')) {
        details.seriesStatus = draftSeriesStatus;
      }
      if (
        entry.format === 'season' &&
        draftEpisodeCount !== '' &&
        draftEpisodeCount !== (metadata.episodeCount?.toString() ?? '')
      ) {
        details.episodeCount = Number(draftEpisodeCount);
      }
      if (Object.keys(details).length) changes.metadata = details;
    }
    catalogSaving = true;
    adminError = '';
    try {
      const response = await library.request(`admin/catalog/${entry.id}/correction`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'PATCH' ? { body: JSON.stringify(changes) } : {})
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? 'Could not update Catalog entry.');
      }
      const body = (await response.json().catch(() => null)) as {
        entry?: CatalogEntry;
        overrides?: Record<string, unknown>;
      } | null;
      await library.refresh(false);
      if (library.stale) throw new Error('Correction saved, but refresh failed. Retry refresh.');
      const updated = library.catalog.find((candidate) => candidate.id === entry.id) ?? body?.entry;
      if (updated && item && sourceItem && updated.format === item.entry.format) {
        item.entry = updated as never;
        sourceItem.entry = updated as never;
      }
      catalogOverrides = body?.overrides ?? {};
      editingCatalog = false;
    } catch (cause) {
      if (active)
        adminError = cause instanceof Error ? cause.message : 'Could not update Catalog entry.';
    } finally {
      catalogSaving = false;
    }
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
    if (!canonicalSeries || !item || !isSeriesItem(item) || !sourceItem) return;
    const confirmed = library.itemFor(canonicalSeries.id);
    if (!confirmed || !isSeriesItem(confirmed)) return;
    if (!isUntracked && confirmed.tracking.version === sourceItem.tracking.version) return;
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
    const savedDirty =
      JSON.stringify({ ...saved.item.tracking, tags: saved.tags }) !==
      JSON.stringify(saved.sourceItem.tracking);
    if (
      confirmed &&
      isSeriesItem(confirmed) &&
      (saved.isUntracked ||
        (!savedDirty && confirmed.tracking.version !== saved.sourceItem.tracking.version))
    ) {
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
    if (busy || closing || customState.saving || catalogSaving) return;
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
  {#if editingCatalog}
    {const previewPoster = $derived(
      draftPoster.trim()
        ? isAllowedPosterUrl(draftPoster.trim())
          ? draftPoster.trim()
          : data.poster
        : null
    )}
    <div class="grid gap-3 rounded-xl border border-primary/35 bg-card/60 p-3.5">
      <div class="flex items-start gap-3.5">
        {#if previewPoster}
          <img
            src={previewPoster}
            alt=""
            width="84"
            class="w-[84px] shrink-0 rounded-lg border border-border/60 shadow-sm"
          />
        {/if}
        <div class="grid min-w-0 flex-1 gap-2.5">
          <div class="grid gap-1">
            <Label for="{uid}-edit-title" class="text-xs font-medium text-muted-foreground">
              Title
            </Label>
            <Input
              id="{uid}-edit-title"
              bind:value={draftTitle}
              maxlength={500}
              disabled={catalogBusy}
              class="h-8 text-sm font-semibold"
            />
          </div>
          <div class="grid grid-cols-2 gap-2.5">
            <div class="grid gap-1">
              <Label for="{uid}-edit-year" class="text-xs font-medium text-muted-foreground">
                Year
              </Label>
              <Input
                id="{uid}-edit-year"
                type="number"
                min={1800}
                max={9999}
                bind:value={draftYear}
                disabled={catalogBusy}
                class="h-8 text-sm"
              />
            </div>
            {#if data.format === 'movie' || data.format === 'episode'}
              <div class="grid gap-1">
                <Label for="{uid}-edit-runtime" class="text-xs font-medium text-muted-foreground">
                  Runtime (min)
                </Label>
                <Input
                  id="{uid}-edit-runtime"
                  type="number"
                  min={1}
                  bind:value={draftRuntime}
                  disabled={catalogBusy}
                  class="h-8 text-sm"
                />
              </div>
            {/if}
            {#if data.format === 'series'}
              <div class="grid gap-1">
                <Label for="{uid}-edit-status" class="text-xs font-medium text-muted-foreground">
                  Series status
                </Label>
                <NativeSelect
                  id="{uid}-edit-status"
                  bind:value={draftSeriesStatus}
                  disabled={catalogBusy}
                  class="h-8 text-sm"
                >
                  <option value="unknown">Unknown</option>
                  <option value="ongoing">Ongoing</option>
                  <option value="ended">Ended</option>
                  <option value="canceled">Canceled</option>
                </NativeSelect>
              </div>
            {/if}
            {#if data.format === 'movie'}
              <div class="grid gap-1">
                <Label
                  for="{uid}-edit-release-date"
                  class="text-xs font-medium text-muted-foreground"
                >
                  Release date
                </Label>
                <Input
                  id="{uid}-edit-release-date"
                  type="date"
                  bind:value={draftReleaseDate}
                  disabled={catalogBusy}
                  class="h-8 text-sm"
                />
              </div>
            {/if}
            {#if data.format === 'series' || data.format === 'season' || data.format === 'episode'}
              <div class="grid gap-1">
                <Label for="{uid}-edit-airdate" class="text-xs font-medium text-muted-foreground">
                  Air date
                </Label>
                <Input
                  id="{uid}-edit-airdate"
                  type="date"
                  bind:value={draftAirDate}
                  disabled={catalogBusy}
                  class="h-8 text-sm"
                />
              </div>
            {/if}
            {#if data.format === 'season'}
              <div class="grid gap-1">
                <Label for="{uid}-edit-count" class="text-xs font-medium text-muted-foreground">
                  Episode count
                </Label>
                <Input
                  id="{uid}-edit-count"
                  type="number"
                  min={0}
                  bind:value={draftEpisodeCount}
                  disabled={catalogBusy}
                  class="h-8 text-sm"
                />
              </div>
            {/if}
          </div>
        </div>
      </div>
      <div class="grid gap-1">
        <Label for="{uid}-edit-overview" class="text-xs font-medium text-muted-foreground">
          Overview
        </Label>
        <Textarea
          id="{uid}-edit-overview"
          bind:value={draftOverview}
          maxlength={20000}
          rows={3}
          disabled={catalogBusy}
          class="text-xs leading-relaxed"
        />
      </div>
      <div class="grid gap-2.5 sm:grid-cols-2">
        <div class="grid gap-1">
          <Label for="{uid}-edit-poster" class="text-xs font-medium text-muted-foreground">
            Poster URL
          </Label>
          <Input
            id="{uid}-edit-poster"
            bind:value={draftPoster}
            disabled={catalogBusy}
            placeholder="https://image.tmdb.org/t/p/w500/…"
            class="h-8 text-xs"
          />
        </div>
        <div class="grid gap-1">
          <Label for="{uid}-edit-classifications" class="text-xs font-medium text-muted-foreground">
            Classifications
          </Label>
          <TagInput
            id="{uid}-edit-classifications"
            compact
            bind:tags={draftClassifications}
            bind:draft={draftClassificationText}
            placeholder="Add classification, comma to separate"
            readonly={catalogBusy}
          />
        </div>
      </div>
      <div
        class="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-2.5"
      >
        <p class="text-[11px] text-muted-foreground">
          Shared details · click items below to rename or merge.
        </p>
        <div class="flex flex-wrap items-center gap-1.5">
          {#if Object.keys(catalogOverrides).length}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={catalogBusy}
              onclick={() => void saveCatalogCorrection('DELETE')}
            >
              Revert all corrections
            </Button>
          {/if}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={catalogBusy}
            onclick={() => {
              editingCatalog = false;
              adminError = '';
            }}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={catalogBusy || !draftTitle.trim()}
            onclick={() => void saveCatalogCorrection('PATCH')}
          >
            {#if catalogSaving}
              <LoaderCircle class="size-3.5 motion-safe:animate-spin" />Saving…
            {:else}
              Save corrections
            {/if}
          </Button>
        </div>
      </div>
    </div>
  {:else}
    <div class="flex items-start gap-3.5">
      {#if data.poster}<img
          src={data.poster}
          alt=""
          width="84"
          class="w-[84px] shrink-0 rounded-lg border border-border/60 shadow-sm"
        />{/if}
      <div class="min-w-0">
        <h3 class="text-base font-bold text-foreground">
          {data.title}{data.format !== 'series' && data.year ? ` ${data.year}` : ''}
        </h3>
        {#if data.format === 'movie' && (data.metadata.runtime !== null || data.metadata.releaseDate)}
          <p class="mt-0.5 text-xs font-medium text-muted-foreground">
            {[
              data.metadata.runtime !== null &&
                formatEntryPreviewRuntime(data.metadata.runtime, formatting),
              data.metadata.releaseDate &&
                formatEntryPreviewDate(
                  data.metadata.releaseDate,
                  formatting,
                  undefined,
                  'catalog.metadata.releaseDate'
                )
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        {:else if data.format === 'series'}
          <p class="mt-0.5 text-xs font-medium text-muted-foreground">
            {[
              'TV series',
              data.year,
              data.metadata.airDate && formatEntryPreviewDate(data.metadata.airDate, formatting),
              data.metadata.seriesStatus && seriesStatusLabels[data.metadata.seriesStatus]
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        {:else if data.format === 'season'}
          <p class="mt-0.5 text-xs font-medium text-muted-foreground">
            {[
              `Season ${data.metadata.number}`,
              data.metadata.airDate && formatEntryPreviewDate(data.metadata.airDate, formatting),
              data.metadata.episodeCount !== undefined &&
                `${data.metadata.episodeCount} ${data.metadata.episodeCount === 1 ? 'episode' : 'episodes'}`
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        {:else if data.format === 'episode'}
          <p class="mt-0.5 text-xs font-medium text-muted-foreground">
            {[
              `Episode ${data.metadata.number}`,
              data.metadata.runtime != null &&
                formatEntryPreviewRuntime(data.metadata.runtime, formatting),
              data.metadata.airDate && formatEntryPreviewDate(data.metadata.airDate, formatting)
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        {/if}
        {#if data.overview}<p
            class="mt-2 line-clamp-4 text-[13px] leading-relaxed text-muted-foreground"
          >
            {data.overview}
          </p>{/if}
      </div>
    </div>
  {/if}
{/snippet}

{#snippet trackingPanel()}
  {#if item}
    <div class="grid grid-cols-2 gap-4">
      <div class="grid gap-1.5">
        <Label class="grid gap-1.5 text-sm font-medium text-foreground">
          Status
          <NativeSelect
            bind:ref={statusSelectEl}
            disabled={busy}
            bind:value={
              () => displayedStatusValue,
              (value) => {
                const parsed = trackingStatusSchema.parse(value);
                if (blockedPreWatchStatuses && (parsed === 'backlog' || parsed === 'queued'))
                  return;
                setStatus(parsed);
              }
            }
          >
            {#each Object.entries(currentStatusLabels) as [key, label] (key)}<option
                value={key}
                disabled={blockedPreWatchStatuses && (key === 'backlog' || key === 'queued')}
              >
                {label}
              </option>{/each}
          </NativeSelect>
        </Label>
        {#if blockedPreWatchStatuses}
          <p class="m-0 text-xs font-normal text-muted-foreground">
            Unmark watched or in-progress parts to return to Backlog or Queued.
          </p>
        {/if}
      </div>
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
          {#if item.entry.metadata.runtime && (progressFormat.progressStyle === 'bar' || progressFormat.progressStyle === 'bar-text' || progressFormat.progressShowBound)}
            {const pct = $derived(
              Math.min(
                100,
                Math.round((item.tracking.progress.minutes / item.entry.metadata.runtime) * 100)
              )
            )}
            <span
              class="flex items-center gap-2 text-xs font-normal text-muted-foreground tabular-nums"
            >
              <span class="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                <span
                  class="block h-full rounded-full bg-primary transition-[width] duration-150"
                  style:width="{pct}%"
                ></span>
              </span>
              <span>{pct}%</span>
            </span>
          {/if}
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
        style={ratingFormat.ratingStyle}
        starStep={ratingFormat.ratingStarStep}
        locale={ratingFormat.locale}
        precision={ratingFormat.decimalPrecision}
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
      class="sticky -bottom-4.5 mt-auto -mb-4.5 flex min-h-14 items-center justify-between gap-3 border-t border-border bg-popover py-2.5 sm:-bottom-6 sm:-mb-6"
    >
      <div class="flex items-center gap-1">
        {#if administrator}
          <CatalogAdmin
            compact={true}
            disabled={busy || catalogBusy}
            editing={editingCatalog}
            ontoggleedit={() => void toggleCatalogEdit()}
            entry={item.entry}
            request={(path, init) => library.request(path, init)}
            onerror={(err) => (adminError = err)}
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
            type="button"
            variant="ghost"
            size="icon"
            class="text-muted-foreground hover:text-foreground"
            aria-label={refreshingCatalog ? 'Refreshing from TMDB…' : 'Refresh from TMDB'}
            title={refreshingCatalog ? 'Refreshing from TMDB…' : 'Refresh from TMDB'}
            disabled={refreshingCatalog || busy}
            aria-busy={refreshingCatalog}
            onclick={async () => {
              refreshingCatalog = true;
              refreshResult = undefined;
              refreshError = '';
              try {
                if (refreshTarget) {
                  await library.refreshMedia(refreshTarget, true);
                  refreshResult = 'success';
                  void sharedMetadata?.reload();
                }
              } catch (error) {
                refreshResult = 'error';
                refreshError =
                  error instanceof Error ? error.message : 'Could not refresh metadata.';
              } finally {
                refreshingCatalog = false;
              }
            }}
          >
            <RefreshIcon loading={refreshingCatalog} result={refreshResult} size={16} />
          </Button>
          <span class="sr-only" role="status" aria-live="polite">
            {refreshResult === 'success'
              ? 'Metadata refreshed'
              : refreshResult === 'error'
                ? 'Metadata refresh failed'
                : ''}
          </span>
        {/if}
      </div>

      <div class="flex min-w-0 flex-1 justify-center">
        {#if footerStatus}
          {#key footerStatus}
            <span
              role="status"
              class="footer-status inline-flex items-center gap-1.5 truncate text-xs text-muted-foreground"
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

      <div class="flex items-center gap-1">
        {#if !isUntracked}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            class="text-muted-foreground hover:bg-destructive/15 hover:text-destructive focus-visible:bg-destructive/15 focus-visible:text-destructive"
            aria-label={formatMeta[item.entry.format].remove}
            title="Untrack ({formatMeta[item.entry.format].remove})"
            disabled={busy || !!saveError}
            onclick={() => {
              confirmDelete = true;
              message = '';
            }}
          >
            <BookmarkMinus class="size-5" aria-hidden="true" />
          </Button>
        {:else if item.entry.format === 'movie' || item.entry.format === 'series'}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="hover:bg-[var(--success)]/15 hover:text-[var(--success)] focus-visible:bg-[var(--success)]/15 focus-visible:text-[var(--success)]"
            disabled={busy || !!saveError}
            onclick={() => void trackNow()}
          >
            <BookmarkPlus class="size-5" aria-hidden="true" />Add to library
          </Button>
        {/if}
      </div>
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
      'flex max-h-[92dvh] flex-col gap-0 overflow-y-auto rounded-[18px] border border-border p-4.5 [scrollbar-gutter:stable] sm:max-w-[560px] sm:p-6',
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
        class="mb-2 self-start px-0"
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
      <form class="flex shrink-0 grow flex-col gap-5" onsubmit={(e) => e.preventDefault()}>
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
                  bind:this={sharedMetadata}
                  entryId={item.entry.id}
                  request={(path, init) => library.request(path, init)}
                  {administrator}
                  editing={editingCatalog}
                  classifications={item.entry.classifications}
                  chipStyle={genreChipStyle}
                  onupdated={(type) => {
                    if (type === 'classification') void syncSharedClassifications();
                    else void library.refresh(false);
                  }}
                />
              {/key}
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
        </fieldset>
        {#if refreshError}
          <Alert.Root variant="destructive">
            <Alert.Description>{refreshError}</Alert.Description>
          </Alert.Root>
        {/if}
        {#if adminError}
          <Alert.Root variant="destructive">
            <Alert.Description>{adminError}</Alert.Description>
          </Alert.Root>
        {/if}
        {@render editorFooter()}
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
