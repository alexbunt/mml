<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    ArrowLeft,
    Heart,
    ChevronDown,
    Star,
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
    tags: string;
    originalStatus: TrackingStatus | undefined;
    originalHistory: HistoryEntry[];
    autoHistory: boolean;
    historyOpen: boolean;
  };

  let {
    library,
    initial,
    untracked = null,
    close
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
    > & { recordFor?: Library['recordFor'] };
    initial: LibraryEntry | null;
    untracked?: EditableEntry | null;
    close: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let item = $state<EditableItem>();
  let sourceItem = $state.raw<EditableItem>();
  let isUntracked = $state(false);
  let hasSavedRecord = $state(false);
  let stashedSeries = $state.raw<StashedSeries | null>(null);
  const expandedSeasons = new SvelteSet<string>();
  let entry = $state<MediaEntry>();
  let notesEntry = $state<EditableEntry>();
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
  let originalHistory = $state<HistoryEntry[]>([]);
  let autoHistory = $state(false);
  let historyOpen = $state(false);
  let originalProgress = $state(0);
  let autoProgress = $state(false);
  let hoverRating = $state<number | null>(null);
  let displayRating = $derived(hoverRating ?? item?.tracking.rating ?? null);

  function starFill(star: number, rating: number | null): number {
    if (rating === null) return 0;
    return Math.max(0, Math.min(1, rating / 2 - (star - 1))) * 100;
  }

  function starLabel(score: number): string {
    const stars = score / 2;
    return `${stars} ${stars === 1 ? 'star' : 'stars'}`;
  }
  let saveStatus = $state('');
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
    tags = target.tracking.tags.join(', ');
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
    if (!(await flushChanges())) return;
    pending = 'open';
    try {
      const existing = await library.readEntryItem(part.id);
      stashedSeries = {
        canonicalSeries,
        item: $state.snapshot(item) as SeriesItem,
        sourceItem: structuredClone(sourceItem),
        isUntracked,
        hasSavedRecord,
        tags,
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
    if (!stashedSeries || !(await flushChanges())) return;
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
    tags = saved.tags;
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
    dialog.showModal();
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

  function focusSearch(input: HTMLInputElement) {
    // The search field can mount before the dialog opens.
    void tick().then(() => input.focus());
  }

  function focusTitle(input: HTMLInputElement) {
    input.focus();
    input.select();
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
    tracking.tags = [
      ...new Set(
        tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean)
      )
    ];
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

  async function requestClose() {
    if (!busy && (await flushChanges())) close();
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
    if (!(await flushChanges()) || !item || !sourceItem) return;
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
  <div class="line">
    {#if data.poster}<img src={data.poster} alt="" width="92" />{/if}
    <div>
      <h3 tabindex="-1" {@attach focusHeading && focus}>
        {data.title}{data.format !== 'series' && data.year ? ` ${data.year}` : ''}
      </h3>
      {#if data.format === 'movie' && data.metadata.runtime !== null}
        <p class="text-sm">{data.metadata.runtime} min</p>
      {:else if data.format === 'series'}
        <p class="text-sm">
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
        <p class="text-sm">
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
        <p class="text-sm">
          {[
            `Episode ${data.metadata.number}`,
            data.metadata.runtime != null && `${data.metadata.runtime} min`,
            data.metadata.airDate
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
    event.preventDefault();
    void requestClose();
  }}
  aria-labelledby="editor-title"
>
  <div class="between mb-6">
    <h2 id="editor-title">{item ? formatMeta[item.entry.format].heading : 'Add media'}</h2>
    <div class="header-actions">
      {#if item && !confirmDelete && !notesEntry}
        <button
          type="button"
          class={['fav-badge', { loved: item.tracking.favourite }]}
          disabled={busy}
          aria-pressed={item.tracking.favourite}
          onclick={() => {
            if (item) item.tracking.favourite = !item.tracking.favourite;
          }}
        >
          <Heart size={15} fill={item.tracking.favourite ? 'currentColor' : 'none'} />Favourite
        </button>
      {/if}
      <button class="icon" aria-label="Close" disabled={busy} onclick={() => void requestClose()}>
        <X size={20} />
      </button>
    </div>
  </div>
  {#if notesEntry}
    <PrivateNotes
      {library}
      entry={notesEntry}
      close={() => (notesEntry = undefined)}
      onBusy={(value) => (pending = value ? 'notes' : undefined)}
    />
  {:else if !item && !entry}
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
      id="catalog-search"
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
    </form>
    <button class="link my-4" disabled={busy} onclick={() => startManual()}>
      <Plus size={17} />Add manually
    </button>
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
        {#if !inLibrary}
          <button
            type="button"
            class="link"
            disabled={busy}
            onclick={() => (notesEntry = candidate)}
          >
            Edit notes
          </button>
        {/if}
        {#if candidate.format === 'series' && !inLibrary}
          <button
            type="button"
            class="link"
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
          </button>
        {/if}
      {/each}
    {/if}
    <button
      class="link my-4"
      type="submit"
      form="catalog-search"
      disabled={busy || !query.trim()}
      aria-busy={pending === 'search'}
    >
      {#if pending === 'search'}
        <LoaderCircle size={18} class="motion-safe:animate-spin" />Searching TMDB…
      {:else}
        <ChevronDown size={18} />Show more — search TMDB beyond catalog
      {/if}
    </button>
    {#if matches.remote.length}
      <h3 class="my-2">TMDB</h3>
      {#each matches.remote as result (providerReferenceKey(result.references[0]))}
        {@const externalId = result.references[0].externalId}
        {@const reqKey = `${result.format}:${externalId}`}
        <button
          type="button"
          class="result"
          disabled={busy}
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
    <p>
      Remove {item.entry.title} from your library? Its tracking and viewing history will be retained.
    </p>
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
        onclick={() => void remove()}
      >
        {#if pending === 'remove'}
          <LoaderCircle size={18} class="motion-safe:animate-spin" />Removing…
        {:else}
          {formatMeta[item.entry.format].remove}
        {/if}
      </button>
    </div>
  {:else if item}
    {@const labels = statusLabels(item.entry.format)}
    <form class="grid gap-5" onsubmit={(e) => e.preventDefault()}>
      <fieldset disabled={!!saveError && !validationDraft} class="grid gap-5">
        {#if stashedSeries}
          <button
            type="button"
            class="link justify-self-start"
            disabled={busy}
            onclick={() => void backToSeries()}
          >
            <ArrowLeft size={15} />Back to {stashedSeries.canonicalSeries.title}
          </button>
        {/if}
        {@render preview(item.entry)}
        {#if refreshTarget && hasTmdbMediaReference(refreshTarget)}
          <button
            type="button"
            class="link justify-self-start"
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
            <RefreshCw size={15} class={refreshingCatalog ? 'motion-safe:animate-spin' : ''} />
            {refreshingCatalog ? 'Refreshing from TMDB…' : 'Refresh from TMDB'}
          </button>
          {#if refreshError}<p role="alert">{refreshError}</p>{/if}
        {/if}
        {#if canonicalSeries}
          <div
            class="format-toggle justify-self-start"
            role="tablist"
            aria-label="TV series sections"
          >
            <button
              type="button"
              role="tab"
              class={{ active: seriesTab === 'details' }}
              aria-selected={seriesTab === 'details'}
              disabled={busy}
              onclick={() => {
                syncAutoTrackedSeries();
                seriesTab = 'details';
              }}
            >
              Details
            </button>
            <button
              type="button"
              role="tab"
              class={{ active: seriesTab === 'seasons' }}
              aria-selected={seriesTab === 'seasons'}
              disabled={busy}
              onclick={() => (seriesTab = 'seasons')}
            >
              Seasons ({seriesSeasonCount})
            </button>
          </div>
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
            {#if hasMinuteProgress(item)}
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
            {:else if isSeasonItem(item)}
              <label>
                Progress (%)<input
                  type="number"
                  required
                  min="0"
                  max="100"
                  step="1"
                  disabled={busy}
                  bind:value={item.tracking.progress.percentage}
                  oninput={() => (autoProgress = false)}
                />
              </label>
            {/if}
            <div class="rating-field">
              <span class="field-label" id="rating-label">Rating</span>
              <div class="rating-control">
                <div
                  class="stars"
                  role="radiogroup"
                  tabindex="-1"
                  aria-labelledby="rating-label"
                  onmouseleave={() => (hoverRating = null)}
                >
                  {#each [1, 2, 3, 4, 5] as star (star)}
                    {@const fill = starFill(star, displayRating)}
                    {@const halfScore = star * 2 - 1}
                    {@const fullScore = star * 2}
                    <span class="star-slot">
                      <span class="star-empty" aria-hidden="true">
                        <Star size={22} />
                      </span>
                      {#if fill > 0}
                        <span
                          class="star-fill"
                          style:clip-path={`inset(0 ${100 - fill}% 0 0)`}
                          aria-hidden="true"
                        >
                          <Star size={22} fill="currentColor" />
                        </span>
                      {/if}
                      <button
                        type="button"
                        role="radio"
                        class="star-half left"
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
                        class="star-half right"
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
                <span class="rating-value">
                  {displayRating !== null ? `${displayRating / 2} / 5` : 'Unrated'}
                </span>
                {#if item.tracking.rating !== null}
                  <button
                    type="button"
                    class="rating-clear"
                    aria-label="Clear rating"
                    disabled={busy}
                    onclick={() => {
                      if (item) item.tracking.rating = null;
                      hoverRating = null;
                    }}
                  >
                    <X size={14} />
                  </button>
                {/if}
              </div>
            </div>
          </div>
          {#if (item.entry.format === 'movie' && item.tracking.status === 'completed' && originalStatus === 'completed') || (item.entry.format === 'episode' && item.tracking.status === 'completed')}
            <div class="between">
              {#if item.entry.format === 'movie' && item.tracking.status === 'completed' && originalStatus === 'completed'}<button
                  type="button"
                  class="link"
                  disabled={busy}
                  onclick={() => setStatus('in-progress')}
                >
                  <RotateCcw size={15} />Rewatch
                </button>{:else}<button
                  type="button"
                  class="link"
                  disabled={busy}
                  onclick={appendViewing}
                >
                  <RotateCcw size={15} />Watch again
                </button>{/if}
            </div>
          {/if}
          {#if item.tracking.history.length}
            <details bind:open={historyOpen}>
              <summary>Viewing history ({item.tracking.history.length})</summary>
              {#each item.tracking.history as view, i (view)}
                <div class="history-row mt-3">
                  <label>
                    Started<input
                      type="date"
                      value={view.started ?? ''}
                      readonly={busy}
                      onchange={(e) => {
                        view.started = e.currentTarget.value || null;
                        autoHistory = false;
                      }}
                    />
                  </label>
                  <label>
                    Finished<input
                      type="date"
                      value={view.finished ?? ''}
                      readonly={busy}
                      onchange={(e) => {
                        view.finished = e.currentTarget.value || null;
                        autoHistory = false;
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    class="icon danger self-end mb-1"
                    aria-label={`Remove viewing ${i + 1}`}
                    disabled={busy}
                    onclick={() => removeViewing(i)}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              {/each}
              <button type="button" class="link mt-2" disabled={busy} onclick={appendViewing}>
                <Plus size={15} />Add viewing
              </button>
            </details>
          {:else}
            <div>
              <button type="button" class="link" disabled={busy} onclick={appendViewing}>
                <Plus size={15} />Add viewing
              </button>
            </div>
          {/if}
          <label>
            Tags<input bind:value={tags} placeholder="Separate tags with commas" readonly={busy} />
          </label>
          {#if !hasSavedRecord}
            <button
              type="button"
              class="link justify-self-start"
              disabled={busy}
              onclick={() => {
                if (item) notesEntry = { ...item.entry, id: library.canonicalIdOf(item.entry.id) };
              }}
            >
              Edit notes
            </button>
          {:else}
            <label>
              Private notes<textarea
                bind:value={item.tracking.notes}
                maxlength="20000"
                rows="2"
                readonly={busy}></textarea>
            </label>
          {/if}
          <div class="between actions">
            {#if !isUntracked}
              <button
                type="button"
                class="icon danger"
                aria-label={formatMeta[item.entry.format].remove}
                disabled={busy}
                onclick={() => {
                  confirmDelete = true;
                  message = '';
                }}
              >
                <Trash2 size={18} />
              </button>
            {:else if item.entry.format === 'movie' || item.entry.format === 'series'}
              <button
                type="button"
                class="secondary"
                disabled={busy}
                onclick={() => void trackNow()}
              >
                <Plus size={16} />Add to library
              </button>
            {:else}
              <span></span>
            {/if}
            {#if saveStatus}<span role="status">{saveStatus}</span>{/if}
          </div>
        {/if}
      </fieldset>
    </form>
  {/if}
  {#if library.stale}
    <p role="alert" class="mt-3">
      Data may be stale.
      <button
        type="button"
        class="link"
        disabled={library.syncing}
        onclick={() => void library.refresh().catch(() => {})}
      >
        {library.syncing ? 'Refreshing…' : 'Retry read'}
      </button>
    </p>
  {/if}
  {#if message}
    <p role="alert" class="mt-3">{message}</p>
    {#if retryAction && retryAction !== 'save'}
      <button
        type="button"
        class="secondary"
        disabled={busy}
        aria-busy={busy}
        onclick={() => void retryWrite()}
      >
        {busy ? 'Retrying…' : 'Retry'}
      </button>
    {/if}
  {/if}
  {#if saveError}
    <p role="alert" class="mt-3">{saveError}</p>
    {#if conflictDraft}
      <p>
        Your draft is preserved for copying. Review the confirmed data before starting a new edit.
      </p>
      <textarea aria-label="Conflict draft" readonly rows="8" value={conflictDraft}></textarea>
      <div class="line mt-3">
        <button
          type="button"
          class="secondary"
          onclick={() => navigator.clipboard.writeText(conflictDraft)}
        >
          Copy draft
        </button>
        <button
          type="button"
          class="secondary"
          disabled={library.stale || library.syncing}
          onclick={startNewEdit}
        >
          Start new edit
        </button>
        <button type="button" class="danger" onclick={discardAndClose}>
          Discard draft and close
        </button>
      </div>
    {:else}
      <div class="line mt-3">
        {#if retryAction === 'save'}
          <button
            type="button"
            class="secondary"
            disabled={busy}
            aria-busy={busy}
            onclick={() => void retryWrite()}
          >
            {busy ? 'Retrying…' : 'Retry save'}
          </button>
        {:else if !validationDraft}
          <button
            type="button"
            class="secondary"
            disabled={busy}
            onclick={() => {
              saveError = '';
              void flushChanges();
            }}
          >
            Try again
          </button>
        {/if}
        <button type="button" class="danger" disabled={busy} onclick={discardAndClose}>
          Discard changes and close
        </button>
      </div>
    {/if}
  {/if}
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
  .history-row {
    display: grid;
    grid-template-columns: 1fr 1fr auto;
    gap: 8px;
    align-items: end;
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
  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .fav-badge {
    padding: 5px 12px;
    border-radius: 999px;
    font-size: 0.8rem;
    background: var(--surface);
    color: var(--muted);
    gap: 6px;
  }
  .fav-badge:hover {
    background: #45475a;
    color: var(--text);
  }
  .fav-badge.loved {
    color: var(--red);
    background: color-mix(in srgb, var(--red) 15%, var(--surface));
  }
  .rating-field {
    display: grid;
    gap: 7px;
    min-width: 0;
  }
  .field-label {
    font-size: 13px;
    font-weight: 600;
  }
  .rating-control {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    min-height: 40px;
  }
  .stars {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .star-slot {
    position: relative;
    width: 24px;
    height: 24px;
    flex-shrink: 0;
  }
  .star-empty,
  .star-fill {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }
  .star-empty {
    color: #45475a;
  }
  .star-fill {
    color: #f9e2af;
  }
  .star-half {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 50%;
    padding: 0;
    border-radius: 0;
    background: transparent;
  }
  .star-half.left {
    left: 0;
    border-radius: 4px 0 0 4px;
  }
  .star-half.right {
    right: 0;
    border-radius: 0 4px 4px 0;
  }
  .rating-value {
    font-size: 0.8rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .rating-clear {
    width: 22px;
    height: 22px;
    padding: 0;
    border-radius: 999px;
    color: var(--muted);
  }
  .rating-clear:hover {
    background: var(--surface);
    color: var(--text);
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
