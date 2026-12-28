<script lang="ts">
  import { onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    ArrowLeft,
    ChevronDown,
    X,
    Plus,
    Trash2,
    RotateCcw,
    Film,
    Tv,
    LoaderCircle,
    RefreshCw
  } from '@lucide/svelte';
  import { z } from 'zod';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import { Toggle } from './components/ui/toggle/index.js';
  import FavouriteIcon from './FavouriteIcon.svelte';
  import RatingStar from './RatingStar.svelte';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Tabs from './components/ui/tabs/index.js';
  import {
    catalogCandidateSchema,
    catalogEntrySchema,
    combineCatalogResults,
    providerReferenceKey,
    seriesStatusSchema,
    type CatalogCandidate,
    type CatalogEntry,
    type SeriesStatus
  } from './catalog';
  import type { Library } from './library.svelte';
  import SeasonBrowser from './SeasonBrowser.svelte';
  import PrivateNotes from './PrivateNotes.svelte';
  import CustomFieldEditor, { type CustomFieldsState } from './CustomFieldEditor.svelte';
  import TagInput from './TagInput.svelte';
  import { collectTags } from './tag-colors';
  import {
    changeStatus,
    libraryEntrySchema,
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
    hasTmdbMediaReference,
    tmdbSeriesId,
    type EpisodeEntry,
    type MediaEntry,
    type SeasonEntry,
    type SeriesEntry
  } from './tv';

  type MovieEntry = Extract<CatalogEntry, { format: 'movie' }>;
  type EditableEntry = MovieEntry | SeriesEntry | SeasonEntry | EpisodeEntry;
  type MediaCandidate = Extract<CatalogCandidate, { format: 'movie' | 'series' }>;
  type SearchFormat = 'all' | 'movie' | 'tv';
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

  const searchResultsSchema = catalogCandidateSchema.array();
  const tvDetailSchema = z.object({
    series: catalogCandidateSchema.refine(
      (candidate): candidate is Extract<CatalogCandidate, { format: 'series' }> =>
        candidate.format === 'series'
    ),
    seasons: z.array(
      z.object({
        number: z.int().nonnegative(),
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

  function isMediaCandidate(candidate: CatalogCandidate): candidate is MediaCandidate {
    return candidate.format === 'movie' || candidate.format === 'series';
  }

  function matchesSearchFormat(format: 'movie' | 'series', filter: SearchFormat) {
    return filter === 'all' || (filter === 'movie' ? format === 'movie' : format === 'series');
  }

  type StashedSeries = {
    canonicalSeries: SeriesEntry;
    item: SeriesItem;
    sourceItem: SeriesItem;
    isUntracked: boolean;
    hasSavedRecord: boolean;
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
    customFieldsOpen = false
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
      | 'readNotes'
      | 'saveNotes'
      | 'retryNotes'
    > & {
      recordFor?: Library['recordFor'];
      customDefinitions?: Library['customDefinitions'];
      customValueRecords?: Library['customValueRecords'];
    };
    initial: LibraryEntry | null;
    untracked?: EditableEntry | null;
    close: () => void;
    openCustomFields?: () => void;
    customFieldsOpen?: boolean;
  } = $props();

  let dialogOpen = $state(false);
  let searchInputEl = $state<HTMLInputElement | null>(null);
  let titleInputEl = $state<HTMLInputElement | null>(null);
  let statusSelectEl = $state<HTMLSelectElement | null>(null);
  let cancelDeleteBtn = $state<HTMLElement | null>(null);
  let item = $state<EditableItem>();
  let sourceItem = $state.raw<EditableItem>();
  let isUntracked = $state(false);
  let hasSavedRecord = $state(false);
  let stashedSeries = $state.raw<StashedSeries | null>(null);
  const expandedSeasons = new SvelteSet<string>();
  let entry = $state<MediaEntry>();
  let notesEntry = $state<EditableEntry>();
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
  let previewSeasonCount = $state<number | null>(null);
  const uid = $props.id();
  const tagsInputId = `${uid}-tags`;
  let query = $state('');
  let searchFormat = $state<SearchFormat>('all');
  let tags = $state<string[]>([]);
  let tagDraft = $state('');
  let results = $state.raw<MediaCandidate[]>([]);
  let searchedQuery = $state('');
  let searchedFormat = $state<SearchFormat>('all');
  let pending = $state<string>();
  let busy = $derived(pending !== undefined);
  let message = $state('');
  let confirmDelete = $state(false);
  let originalStatus = $state<TrackingStatus>();
  let originalHistory = $state<HistoryEntry[]>([]);
  let autoHistory = $state(false);
  let historyOpen = $state(false);
  let originalProgress = $state(0);
  let autoProgress = $state(false);
  let hoverRating = $state<number | null>(null);
  let displayRating = $derived(hoverRating ?? item?.tracking.rating ?? null);

  function starLabel(score: number): string {
    const stars = score / 2;
    return `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  }
  let saveStatus = $state('');
  let footerStatus = $derived(
    saveStatus === 'Saving…' || customState.saving ? 'Saving…' : saveStatus || customState.status
  );
  let saveError = $state('');
  let validationDraft = $state('');
  let conflictDraft = $state('');
  let retryAction = $state<'save' | 'add' | 'remove' | 'part'>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<boolean> | undefined;

  let seriesTab = $state<'details' | 'seasons'>('seasons');
  let refreshingCatalog = $state(false);
  let refreshError = $state('');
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

  $effect(() => {
    if (titleInputEl) {
      titleInputEl.focus();
      titleInputEl.select();
    }
  });

  $effect(() => {
    if (cancelDeleteBtn) cancelDeleteBtn.focus();
  });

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

  function loadEditable(target: LibraryEntry, targetUntracked: boolean, savedRecord: boolean) {
    if (!isEditableItem(target)) return false;
    sourceItem = structuredClone(target);
    item = structuredClone(target);
    isUntracked = targetUntracked;
    hasSavedRecord = savedRecord;
    tags = [...target.tracking.tags];
    tagDraft = '';
    originalStatus = target.tracking.status;
    originalProgress = progressValueOf(target) ?? 0;
    autoProgress = false;
    originalHistory = structuredClone(target.tracking.history);
    autoHistory = false;
    historyOpen = target.tracking.history.length === 1;
    confirmDelete = false;
    message = '';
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
    return loadEditable(normalized, untrackedTarget, Boolean(existing));
  }

  function syncAutoTrackedSeries() {
    if (!canonicalSeries || !item || !isSeriesItem(item) || !sourceItem || !isUntracked) return;
    const confirmed = library.itemFor(canonicalSeries.id);
    if (!confirmed || !isSeriesItem(confirmed)) return;
    const currentDraft = draftTracking();
    if (currentDraft && JSON.stringify(currentDraft) === JSON.stringify(sourceItem.tracking)) {
      loadEditable(confirmed, false, true);
    } else {
      sourceItem = structuredClone(confirmed);
      item.tracking.version = confirmed.tracking.version;
      isUntracked = false;
      hasSavedRecord = true;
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
    if (!(await flushAll())) return;
    pending = 'open';
    try {
      const existing = await library.readEntryItem(part.id);
      stashedSeries = {
        canonicalSeries,
        item: $state.snapshot(item) as SeriesItem,
        sourceItem: structuredClone(sourceItem),
        isUntracked,
        hasSavedRecord,
        tags: [...tags],
        tagDraft,
        originalStatus,
        originalHistory: $state.snapshot(originalHistory),
        autoHistory,
        historyOpen
      };
      await loadCatalogEntry(part, existing);
    } catch (error) {
      message = (error as Error).message;
    } finally {
      pending = undefined;
    }
  }

  async function backToSeries() {
    if (!stashedSeries || !(await flushAll())) return;
    const saved = stashedSeries;
    stashedSeries = null;
    const confirmed = library.itemFor(saved.canonicalSeries.id);
    if (saved.isUntracked && confirmed && isSeriesItem(confirmed)) {
      loadEditable(confirmed, false, true);
      return;
    }
    item = structuredClone(saved.item);
    sourceItem = structuredClone(saved.sourceItem);
    isUntracked = saved.isUntracked;
    hasSavedRecord = saved.hasSavedRecord;
    tags = [...saved.tags];
    tagDraft = saved.tagDraft;
    originalStatus = saved.originalStatus;
    originalHistory = structuredClone(saved.originalHistory);
    autoHistory = saved.autoHistory;
    historyOpen = saved.historyOpen;
    originalProgress = 0;
    autoProgress = false;
    confirmDelete = false;
    message = '';
  }

  onMount(() => {
    if (initial) {
      if (!loadEditable(initial, initial.tracking.deleted, true)) {
        close();
        return;
      }
    } else if (untracked) {
      void loadCatalogEntry(untracked, recordFor(untracked.id));
    }
    dialogOpen = true;
    if (refreshTarget && hasTmdbMediaReference(refreshTarget)) {
      void library.refreshMedia(refreshTarget).catch(() => {});
    }
  });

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

  async function search(target?: { externalId: string; format: 'movie' | 'series' }) {
    if (busy) return;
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
      if (tmdbTvRef && !fromCatalog) {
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
      if (library.retryableWrite) retryAction = 'add';
    } finally {
      pending = undefined;
    }
  }

  function draftTracking() {
    if (!item) return undefined;
    const tracking = $state.snapshot(item.tracking);
    tracking.tags = collectTags(tags, tagDraft);
    return tracking;
  }

  $effect(() => {
    const tracking = draftTracking();
    const baseline = sourceItem?.tracking;
    clearTimeout(saveTimer);
    if (validationDraft && JSON.stringify(tracking) !== validationDraft) {
      validationDraft = '';
      saveError = '';
    }
    if (!tracking || !baseline || JSON.stringify(tracking) === JSON.stringify(baseline)) return;
    if (saveError || conflictDraft) return;
    saveStatus = '';
    saveTimer = setTimeout(() => void flushChanges(), 250);
    return () => clearTimeout(saveTimer);
  });

  async function flushChanges(): Promise<boolean> {
    clearTimeout(saveTimer);
    if (saving) {
      if (!(await saving)) return false;
      return flushChanges();
    }
    if (!item || !sourceItem) return true;
    if (saveError || conflictDraft) return false;
    const tracking = draftTracking()!;
    if (JSON.stringify(tracking) === JSON.stringify(sourceItem.tracking)) return true;

    const current = $state.snapshot(item);
    const baseline = structuredClone(sourceItem.tracking);
    const tracked = !isUntracked;
    let validating = true;
    saving = (async () => {
      try {
        message = '';
        if (
          hasMinuteProgress(current) &&
          (tracking.progress.format === 'movie' || tracking.progress.format === 'episode')
        ) {
          const runtime = current.entry.metadata.runtime;
          if (runtime && tracking.status === 'completed') tracking.progress.minutes = runtime;
          if (runtime && tracking.progress.minutes > runtime)
            throw new Error('Progress exceeds runtime.');
        }
        if (tracking.status === 'queued' && baseline.status !== 'queued')
          tracking.queueOrder = Date.now();
        const isPartEntry = current.entry.format === 'season' || current.entry.format === 'episode';
        tracking.deleted = isPartEntry
          ? tracking.status === 'queued'
            ? false
            : baseline.deleted
          : false;
        const parsed = libraryEntrySchema.safeParse({ entry: current.entry, tracking });
        if (!parsed.success) throw new Error(parsed.error.issues[0].message);
        validating = false;
        pending = 'save';
        saveStatus = 'Saving…';
        const canonical = { ...parsed.data.entry, id: library.canonicalIdOf(parsed.data.entry.id) };
        const saved = await library.saveEntryTracking(canonical, parsed.data.tracking, {
          base: baseline,
          tracked
        });
        if (!item) return false;
        acceptSaved(saved);
        return true;
      } catch (error) {
        saveError = (error instanceof Error && error.message) || 'Could not save changes.';
        if (validating) validationDraft = JSON.stringify(draftTracking());
        if (error && typeof error === 'object' && 'status' in error && error.status === 409) {
          conflictDraft = JSON.stringify(tracking, null, 2);
        } else if (library.retryableWrite) {
          retryAction = 'save';
        }
        saveStatus = '';
        return false;
      } finally {
        pending = undefined;
      }
    })();
    const result = await saving;
    saving = undefined;
    return result;
  }

  function acceptSaved(saved: Tracking) {
    if (!item) return;
    item.entry.id = saved.entryId;
    item.tracking = structuredClone(saved);
    sourceItem = $state.snapshot(item);
    isUntracked = saved.deleted;
    hasSavedRecord = true;
    originalStatus = saved.status;
    originalHistory = structuredClone(saved.history);
    originalProgress = progressValueOf(item) ?? 0;
    autoHistory = false;
    autoProgress = false;
    saveError = '';
    retryAction = undefined;
    saveStatus = 'Changes saved';
  }

  async function retryWrite() {
    if (busy || !retryAction) return;
    const action = retryAction;
    pending = action;
    try {
      const result = await library.retry();
      if (action === 'save') acceptSaved(result as Tracking);
      else if (action === 'add') close();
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
          conflictDraft = JSON.stringify(draftTracking(), null, 2);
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
    const target = item.entry;
    conflictDraft = '';
    saveError = '';
    retryAction = undefined;
    void loadCatalogEntry(target, current);
  }

  function hasPendingTracking(): boolean {
    if (saving) return true;
    const tracking = draftTracking();
    return Boolean(
      tracking && sourceItem && JSON.stringify(tracking) !== JSON.stringify(sourceItem.tracking)
    );
  }

  function flushAll(): Promise<boolean> {
    if (!customFieldEditor?.needsFlush()) return flushChanges();
    return Promise.all([flushChanges(), customFieldEditor.flush()]).then(
      ([trackingOk, customOk]) => trackingOk && customOk
    );
  }

  function manageCustomFields() {
    if (!openCustomFields) return;
    if (!hasPendingTracking() && !customFieldEditor?.needsFlush()) {
      openCustomFields();
      return;
    }
    void flushAll().then((ok) => {
      if (ok) openCustomFields();
    });
  }

  async function requestClose() {
    if (busy || customState.saving) return;
    if (await flushAll()) close();
  }

  function discardAndClose() {
    clearTimeout(saveTimer);
    close();
  }

  async function trackNow() {
    if (busy || !item || !sourceItem || !isUntracked) return;
    if (item.entry.format !== 'movie' && item.entry.format !== 'series') return;
    clearTimeout(saveTimer);
    if (saving && !(await saving)) return;
    const tracking = draftTracking()!;
    tracking.deleted = false;
    const baseline = structuredClone(sourceItem.tracking);
    pending = 'save';
    saveStatus = 'Saving…';
    saveError = '';
    try {
      const canonical = { ...item.entry, id: library.canonicalIdOf(item.entry.id) };
      const parsed = libraryEntrySchema.safeParse({ entry: canonical, tracking });
      if (!parsed.success) throw new Error(parsed.error.issues[0].message);
      const saved = await library.saveEntryTracking(canonical, parsed.data.tracking, {
        base: baseline,
        tracked: false
      });
      acceptSaved(saved);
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

{#snippet preview(data: CatalogCandidate, focusHeading = false)}
  <div class="flex items-start gap-3">
    {#if data.poster}<img src={data.poster} alt="" width="92" class="rounded-md" />{/if}
    <div class="min-w-0">
      <h3 class="text-base font-bold text-foreground" tabindex="-1" {@attach focusHeading && focus}>
        {data.title}{data.format !== 'series' && data.year ? ` ${data.year}` : ''}
      </h3>
      {#if data.format === 'movie' && data.metadata.runtime !== null}
        <p class="text-sm text-muted-foreground">{data.metadata.runtime} min</p>
      {:else if data.format === 'series'}
        <p class="text-sm text-muted-foreground">
          {[
            'TV series',
            data.year,
            data.metadata.seriesStatus && seriesStatusLabels[data.metadata.seriesStatus],
            previewSeasonCount !== null &&
              `${previewSeasonCount} ${previewSeasonCount === 1 ? 'season' : 'seasons'}`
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

{#snippet resultLabel(data: MediaCandidate)}
  {#if data.poster}
    <img width="44" src={data.poster} alt="" class="rounded-md" />
  {:else if data.format === 'series'}
    <Tv class="size-5 shrink-0 text-muted-foreground" />
  {:else}
    <Film class="size-5 shrink-0 text-muted-foreground" />
  {/if}
  <span class="min-w-0 grow">
    {data.title}
    <small class="text-muted-foreground">{data.year ?? ''}</small>
    <Badge
      variant="secondary"
      class="ml-1.5 h-5 px-1.5 text-[0.72rem] font-semibold text-muted-foreground"
    >
      {data.format === 'series' ? 'TV' : 'Movie'}
    </Badge>
  </span>
{/snippet}

<Dialog.Root
  open={dialogOpen}
  onOpenChange={(next) => {
    if (!next && !customFieldsOpen) void requestClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[92dvh] gap-0 overflow-y-auto rounded-[18px] border border-border p-4.5 sm:max-w-[560px] sm:p-6"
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
        {#if item && !confirmDelete && !notesEntry && !customEntry}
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
        onchange={() => library.refresh(false)}
        onstate={(state) => (customState = state)}
        onmanage={openCustomFields ? () => void manageCustomFields() : undefined}
      />
    {:else if notesEntry}
      <PrivateNotes
        {library}
        entry={notesEntry}
        close={() => (notesEntry = undefined)}
        onBusy={(value) => (pending = value ? 'notes' : undefined)}
      />
    {:else if !item && !entry}
      <div
        class="mb-3 inline-flex w-fit gap-1 rounded-lg bg-secondary p-1"
        role="group"
        aria-label="Search format"
      >
        {#each [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV']] as [value, label] (value)}
          <Button
            variant="ghost"
            size="sm"
            class={[
              'h-7 rounded-md px-3 text-sm',
              searchFormat === value
                ? 'bg-background font-semibold text-foreground hover:bg-background'
                : 'text-muted-foreground hover:bg-transparent hover:text-foreground'
            ]}
            aria-pressed={searchFormat === value}
            disabled={busy}
            onclick={() => (searchFormat = value as SearchFormat)}
          >
            {label}
          </Button>
        {/each}
      </div>
      <form
        id="catalog-search"
        class="flex items-center gap-3"
        onsubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <Input
          bind:ref={searchInputEl}
          type="search"
          aria-label="Search movies and TV"
          placeholder="Search catalog and TMDB"
          bind:value={query}
          maxlength={200}
          readonly={busy}
          oninput={() => (message = '')}
          required
        />
      </form>
      <Button
        variant="link"
        class="my-2 h-auto justify-self-start px-0"
        disabled={busy}
        onclick={() => startManual()}
      >
        <Plus class="size-4" />Add manually
      </Button>
      {#if matches.local.length}
        <h3 class="my-2 text-sm font-bold text-foreground">Catalog</h3>
        <div class="grid gap-1">
          {#each matches.local as candidate (candidate.id)}
            {@const inLibrary = library.isInLibrary(candidate)}
            <button
              type="button"
              class="flex w-full items-center gap-3.5 rounded-lg p-2 text-left transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-60"
              disabled={inLibrary || busy}
              aria-busy={pending === candidate.id}
              onclick={() => add(candidate, true, candidate.id, true)}
            >
              {@render resultLabel(candidate)}
              {#if pending === candidate.id}<LoaderCircle
                  class="size-4 shrink-0 motion-safe:animate-spin"
                />{/if}
              <small class="shrink-0 text-xs text-muted-foreground">
                {inLibrary ? 'In library' : 'In catalog · Add to library'}
              </small>
            </button>
            {#if !inLibrary}
              <div class="flex flex-wrap items-center gap-3 px-2 pb-1">
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto px-0 py-0.5"
                  disabled={busy}
                  onclick={() => (notesEntry = candidate)}
                >
                  Edit notes
                </Button>
                <Button
                  variant="link"
                  size="sm"
                  class="h-auto px-0 py-0.5"
                  disabled={busy}
                  onclick={() => (customEntry = candidate)}
                >
                  Edit custom fields
                </Button>
                {#if candidate.format === 'series'}
                  <Button
                    variant="link"
                    size="sm"
                    class="h-auto px-0 py-0.5"
                    disabled={busy}
                    aria-label={`Browse seasons for ${candidate.title}`}
                    onclick={() => {
                      void loadCatalogEntry(candidate);
                      if (hasTmdbMediaReference(candidate)) {
                        void library.refreshMedia(candidate).catch(() => {});
                      }
                    }}
                  >
                    Browse seasons
                  </Button>
                {/if}
              </div>
            {/if}
          {/each}
        </div>
      {/if}
      <Button
        variant="link"
        class="my-2 h-auto justify-self-start px-0"
        type="submit"
        form="catalog-search"
        disabled={busy || !query.trim()}
        aria-busy={pending === 'search'}
      >
        {#if pending === 'search'}
          <LoaderCircle class="size-4 motion-safe:animate-spin" />Searching TMDB…
        {:else}
          <ChevronDown class="size-4" />Show more — search TMDB beyond catalog
        {/if}
      </Button>
      {#if matches.remote.length}
        <h3 class="my-2 text-sm font-bold text-foreground">TMDB</h3>
        <div class="grid gap-1">
          {#each matches.remote as result (providerReferenceKey(result.references[0]))}
            {@const externalId = result.references[0].externalId}
            {@const reqKey = `${result.format}:${externalId}`}
            <button
              type="button"
              class="flex w-full items-center gap-3.5 rounded-lg p-2 text-left transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-60"
              disabled={busy}
              aria-busy={pending === reqKey}
              onclick={() => search({ externalId, format: result.format })}
            >
              {@render resultLabel(result)}
              {#if pending === reqKey}
                <LoaderCircle class="size-4 shrink-0 motion-safe:animate-spin" />
                <small class="shrink-0 text-xs text-muted-foreground">Loading…</small>
              {:else}
                <Plus class="size-4 shrink-0 text-muted-foreground" />
              {/if}
            </button>
          {/each}
        </div>
      {:else if !busy && !matches.local.length && query.trim() && query.trim() === searchedQuery && searchedFormat === searchFormat}
        <p role="status" class="text-sm text-muted-foreground">
          No results found. Try a different title.
        </p>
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
          <Label class="grid gap-1.5 text-sm font-medium text-foreground">
            Format
            <NativeSelect
              disabled={busy}
              bind:value={
                () => entry?.format ?? 'movie', (value) => startManual(value as 'movie' | 'series')
              }
            >
              <option value="movie">Movie</option>
              <option value="series">TV series</option>
            </NativeSelect>
          </Label>
          <Label class="grid gap-1.5 text-sm font-medium text-foreground">
            Title
            <Input
              bind:ref={titleInputEl}
              bind:value={entry.title}
              maxlength={500}
              required
              readonly={busy}
            />
          </Label>
          <div class="grid grid-cols-2 gap-4">
            <Label class="grid gap-1.5 text-sm font-medium text-foreground">
              Year
              <Input type="number" bind:value={entry.year} min={1800} max={9999} readonly={busy} />
            </Label>
            {#if entry.format === 'movie'}
              <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                Runtime (min)
                <Input type="number" min={1} bind:value={entry.metadata.runtime} readonly={busy} />
              </Label>
            {:else}
              <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                Airing status
                <NativeSelect
                  disabled={busy}
                  bind:value={
                    () =>
                      entry?.format === 'series'
                        ? (entry.metadata.seriesStatus ?? 'unknown')
                        : 'unknown',
                    (value) => {
                      if (entry?.format === 'series') {
                        entry.metadata.seriesStatus = seriesStatusSchema.parse(value);
                      }
                    }
                  }
                >
                  {#each Object.entries(seriesStatusLabels) as [key, label] (key)}
                    <option value={key}>{label}</option>
                  {/each}
                </NativeSelect>
              </Label>
            {/if}
          </div>
          {#if manualMatch}
            <p role="status" class="text-sm text-muted-foreground">
              Matches {manualMatch.title}{manualMatch.year ? ` (${manualMatch.year})` : ''} in the catalog.
              You can still add a separate entry.
            </p>
          {/if}
        {:else}
          {@render preview(entry, true)}
        {/if}
        <div
          class="sticky -bottom-4.5 -mb-3 flex items-center justify-between gap-3 border-t border-border bg-popover py-3 sm:-bottom-6"
        >
          <Button variant="link" class="h-auto px-0" disabled={busy} onclick={backToSearch}>
            Back
          </Button>
          <div class="flex flex-wrap justify-end gap-2">
            <Button
              type="submit"
              variant="secondary"
              disabled={busy}
              aria-busy={pending === 'catalog'}
            >
              {#if pending === 'catalog'}<LoaderCircle
                  class="size-4 motion-safe:animate-spin"
                />{/if}
              Add to catalog
            </Button>
            <Button type="submit" value="library" disabled={busy} aria-busy={pending === 'library'}>
              {#if pending === 'library'}<LoaderCircle
                  class="size-4 motion-safe:animate-spin"
                />{/if}
              Add to library
            </Button>
          </div>
        </div>
      </form>
    {:else if item && confirmDelete}
      <p class="text-sm text-muted-foreground">
        Remove {item.entry.title} from your library? Its tracking and viewing history will be retained.
      </p>
      <div class="mt-5 flex items-center gap-3">
        <Button
          bind:ref={cancelDeleteBtn}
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
    {:else if item}
      {@const labels = statusLabels(item.entry.format)}
      <form class="grid gap-5" onsubmit={(e) => e.preventDefault()}>
        <fieldset disabled={!!saveError && !validationDraft} class="grid min-w-0 gap-5">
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
          {@render preview(item.entry)}
          {#if refreshTarget && hasTmdbMediaReference(refreshTarget)}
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
                    error instanceof Error ? error.message : 'Could not refresh from TMDB.';
                } finally {
                  refreshingCatalog = false;
                }
              }}
            >
              <RefreshCw class={['size-4', { 'motion-safe:animate-spin': refreshingCatalog }]} />
              {refreshingCatalog ? 'Refreshing from TMDB…' : 'Refresh from TMDB'}
            </Button>
            {#if refreshError}
              <Alert.Root variant="destructive">
                <Alert.Description>{refreshError}</Alert.Description>
              </Alert.Root>
            {/if}
          {/if}
          {#if canonicalSeries}
            <Tabs.Root
              value={seriesTab}
              activationMode="manual"
              onValueChange={(value) => {
                if (value !== 'details' && value !== 'seasons') return;
                if (
                  seriesTab === 'details' &&
                  value === 'seasons' &&
                  customFieldEditor?.needsFlush()
                ) {
                  void customFieldEditor.flush().then((ok) => {
                    if (ok) seriesTab = value;
                  });
                  return;
                }
                if (value === 'details') syncAutoTrackedSeries();
                seriesTab = value;
              }}
              class="justify-self-start"
            >
              <Tabs.List aria-label="TV series sections" class="bg-secondary">
                <Tabs.Trigger
                  value="details"
                  disabled={busy}
                  class="data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
                >
                  Details
                </Tabs.Trigger>
                <Tabs.Trigger
                  value="seasons"
                  disabled={busy}
                  class="data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm"
                >
                  Seasons ({seriesSeasonCount})
                </Tabs.Trigger>
              </Tabs.List>
            </Tabs.Root>
          {/if}
          {#if canonicalSeries && seriesTab === 'seasons'}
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
          {:else}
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
                  {#each Object.entries(labels) as [key, label] (key)}<option value={key}>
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
            <section class="grid gap-3" aria-label="Rating and review">
              <div class="grid min-w-0 gap-1.5">
                <span class="text-sm font-medium text-foreground" id="rating-label">Rating</span>
                <div class="flex min-h-9 flex-wrap items-center gap-2">
                  <div
                    class="inline-flex items-center gap-0.5"
                    role="radiogroup"
                    tabindex="-1"
                    aria-labelledby="rating-label"
                    onmouseleave={() => (hoverRating = null)}
                  >
                    {#each [1, 2, 3, 4, 5] as star (star)}
                      {@const halfScore = star * 2 - 1}
                      {@const fullScore = star * 2}
                      <span class="relative size-6 shrink-0">
                        <span
                          class="pointer-events-none absolute inset-0 flex items-center justify-center"
                        >
                          <RatingStar {star} rating={displayRating} size={22} />
                        </span>
                        <button
                          type="button"
                          role="radio"
                          class="absolute inset-y-0 left-0 w-1/2 rounded-l bg-transparent p-0"
                          aria-label={starLabel(halfScore)}
                          aria-checked={item.tracking.rating === halfScore}
                          disabled={busy}
                          onmouseenter={() => (hoverRating = halfScore)}
                          onclick={() => {
                            if (item) {
                              item.tracking.rating =
                                item.tracking.rating === halfScore ? null : halfScore;
                            }
                          }}
                        ></button>
                        <button
                          type="button"
                          role="radio"
                          class="absolute inset-y-0 right-0 w-1/2 rounded-r bg-transparent p-0"
                          aria-label={starLabel(fullScore)}
                          aria-checked={item.tracking.rating === fullScore}
                          disabled={busy}
                          onmouseenter={() => (hoverRating = fullScore)}
                          onclick={() => {
                            if (item) {
                              item.tracking.rating =
                                item.tracking.rating === fullScore ? null : fullScore;
                            }
                          }}
                        ></button>
                      </span>
                    {/each}
                  </div>
                  <span class="text-xs text-muted-foreground tabular-nums">
                    {item.tracking.rating !== null ? `${item.tracking.rating / 2} / 5` : 'Unrated'}
                  </span>
                  {#if item.tracking.rating !== null}
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      class="size-5.5 rounded-full text-muted-foreground hover:text-foreground"
                      aria-label="Clear rating"
                      disabled={busy}
                      onclick={() => {
                        if (item) item.tracking.rating = null;
                        hoverRating = null;
                      }}
                    >
                      <X class="size-3.5" />
                    </Button>
                  {/if}
                </div>
              </div>
              <div class="grid gap-1.5">
                <Label for={`${uid}-review`}>Review</Label>
                <p class="text-xs text-muted-foreground">
                  Your review may be shared on your profile in the future. Private notes remain
                  separate.
                </p>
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
                  <Button
                    variant="link"
                    class="h-auto px-0"
                    disabled={busy}
                    onclick={appendViewing}
                  >
                    <RotateCcw class="size-4" />Watch again
                  </Button>
                {/if}
              </div>
            {/if}
            {#if item.tracking.history.length}
              <details bind:open={historyOpen}>
                <summary
                  class="cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground"
                >
                  Viewing history ({item.tracking.history.length})
                </summary>
                {#each item.tracking.history as view, i (view)}
                  <div class="mt-3 grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                    <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                      Started
                      <Input
                        type="date"
                        value={view.started ?? ''}
                        readonly={busy}
                        onchange={(e) => {
                          view.started = e.currentTarget.value || null;
                          autoHistory = false;
                        }}
                      />
                    </Label>
                    <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                      Finished
                      <Input
                        type="date"
                        value={view.finished ?? ''}
                        readonly={busy}
                        onchange={(e) => {
                          view.finished = e.currentTarget.value || null;
                          autoHistory = false;
                        }}
                      />
                    </Label>
                    <Button
                      variant="ghost"
                      size="icon"
                      class="self-end text-destructive hover:bg-destructive/10 hover:text-destructive"
                      aria-label={`Remove viewing ${i + 1}`}
                      disabled={busy}
                      onclick={() => removeViewing(i)}
                    >
                      <Trash2 class="size-4" />
                    </Button>
                  </div>
                {/each}
                <Button
                  variant="link"
                  class="mt-2 h-auto px-0"
                  disabled={busy}
                  onclick={appendViewing}
                >
                  <Plus class="size-4" />Add viewing
                </Button>
              </details>
            {:else}
              <div>
                <Button variant="link" class="h-auto px-0" disabled={busy} onclick={appendViewing}>
                  <Plus class="size-4" />Add viewing
                </Button>
              </div>
            {/if}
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
            {#if !hasSavedRecord}
              <Button
                variant="link"
                class="h-auto justify-self-start px-0"
                disabled={busy}
                onclick={() => {
                  if (item)
                    notesEntry = { ...item.entry, id: library.canonicalIdOf(item.entry.id) };
                }}
              >
                Edit notes
              </Button>
            {:else}
              <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                Private notes
                <Textarea
                  bind:value={item.tracking.notes}
                  maxlength={20000}
                  rows={2}
                  readonly={busy}
                />
              </Label>
            {/if}
            <CustomFieldEditor
              bind:this={customFieldEditor}
              entryId={library.canonicalIdOf(item.entry.id)}
              format={item.entry.format}
              {library}
              disabled={busy}
              onchange={() => library.refresh(false)}
              onstate={(state) => (customState = state)}
              onmanage={openCustomFields ? () => void manageCustomFields() : undefined}
            />
            <div
              class="sticky -bottom-4.5 -mb-3 flex items-center justify-between gap-3 border-t border-border bg-popover py-3 sm:-bottom-6"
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
              {#if footerStatus}<span role="status" class="text-sm text-muted-foreground">
                  {footerStatus}
                </span>{/if}
            </div>
          {/if}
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

    {#if !saveError && customState.hasBlockingError}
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

    {#if saveError}
      <Alert.Root variant="destructive" class="mt-3">
        <Alert.Description>{saveError}</Alert.Description>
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
          <Button variant="secondary" onclick={() => navigator.clipboard.writeText(conflictDraft)}>
            Copy draft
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
          {:else if !validationDraft}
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
