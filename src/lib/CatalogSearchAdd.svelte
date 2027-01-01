<script lang="ts">
  import { untrack } from 'svelte';
  import { ChevronDown, Film, LoaderCircle, Plus, Tv } from '@lucide/svelte';
  import { z } from 'zod';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import {
    catalogCandidateSchema,
    catalogEntrySchema,
    combineCatalogResults,
    providerReferenceKey,
    seriesStatusSchema,
    type CatalogCandidate,
    type SeriesStatus
  } from './catalog';
  import type { Library } from './library.svelte';
  import { formatEntryPreviewDate } from './explorer-formatting';
  import { slidingThumb } from './motion';
  import type { MediaEntry } from './tv';

  type MediaCandidate = Extract<CatalogCandidate, { format: 'movie' | 'series' }>;
  type SearchFormat = 'all' | 'movie' | 'tv';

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
        number: z.int().nonnegative(),
        title: z.string(),
        episodeCount: z.int().nonnegative().optional()
      })
    )
  });

  function isMediaCandidate(candidate: CatalogCandidate): candidate is MediaCandidate {
    return candidate.format === 'movie' || candidate.format === 'series';
  }

  function matchesSearchFormat(format: 'movie' | 'series', filter: SearchFormat) {
    return filter === 'all' || (filter === 'movie' ? format === 'movie' : format === 'series');
  }

  function normalize(text: string) {
    return text.trim().toLowerCase();
  }

  function focus(element: Element) {
    if (element instanceof HTMLElement) element.focus();
  }

  function focusAndSelect(element: Element) {
    if (element instanceof HTMLInputElement) {
      element.focus();
      element.select();
    }
  }

  let {
    library,
    onOpenEntry,
    onEditCustomFields,
    onClose,
    onBusy,
    initialMode = 'search',
    searchInputRef = $bindable<HTMLInputElement | null>(null)
  }: {
    library: Pick<
      Library,
      | 'catalog'
      | 'request'
      | 'retry'
      | 'retryableWrite'
      | 'isInLibrary'
      | 'add'
      | 'importTmdbSeries'
    >;
    onOpenEntry: (entry: MediaEntry) => void;
    onEditCustomFields: (entry: MediaEntry) => void;
    onClose: () => void;
    onBusy?: (busy: boolean) => void;
    initialMode?: 'search' | 'manual';
    searchInputRef?: HTMLInputElement | null;
  } = $props();

  const uid = $props.id();
  const searchFormId = `${uid}-catalog-search`;

  let entry = $state<MediaEntry>();
  let previewSeasonCount = $state<number | null>(null);
  let query = $state('');
  let searchFormat = $state<SearchFormat>('all');
  let results = $state.raw<MediaCandidate[]>([]);
  let searchedQuery = $state('');
  let searchedFormat = $state<SearchFormat>('all');
  let pending = $state<string>();
  let busy = $derived(pending !== undefined);
  let searchError = $state('');
  let canRetryAdd = $state(false);

  untrack(() => {
    if (initialMode === 'manual') startManual();
  });

  let searchableCatalog = $derived(
    library.catalog.filter(
      (candidate): candidate is MediaEntry =>
        (candidate.format === 'movie' || candidate.format === 'series') &&
        matchesSearchFormat(candidate.format, searchFormat)
    )
  );

  let matches = $derived.by(() => {
    const term = normalize(query);
    if (!term) return { local: [] as MediaEntry[], remote: [] as MediaCandidate[] };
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

  let localRows = $derived(
    matches.local.map((candidate) => ({
      candidate,
      inLibrary: library.isInLibrary(candidate)
    }))
  );

  let remoteRows = $derived(
    matches.remote.map((candidate) => {
      const ref = candidate.references[0];
      return {
        candidate,
        key: providerReferenceKey(ref),
        provider: ref.provider,
        externalId: ref.externalId,
        reqKey: `${ref.provider}:${candidate.format}:${ref.externalId}`
      };
    })
  );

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

  function startEntry(data: MediaCandidate, seasonCount: number | null = null) {
    entry = { ...structuredClone(data), id: crypto.randomUUID() };
    previewSeasonCount = seasonCount;
    searchError = '';
    canRetryAdd = false;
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
    searchError = '';
    canRetryAdd = false;
  }

  async function search(target?: {
    externalId: string;
    format: 'movie' | 'series';
    provider?: string;
  }) {
    if (busy) return;
    const title = query.trim();
    if (target === undefined && !title) return;
    searchError = '';
    canRetryAdd = false;
    const requestKey = target
      ? `${target.provider ?? 'tmdb'}:${target.format}:${target.externalId}`
      : 'search';
    pending = requestKey;
    onBusy?.(true);
    try {
      let path: string;
      if (target === undefined) {
        path =
          'search?q=' +
          encodeURIComponent(title) +
          (searchFormat === 'all' ? '' : '&format=' + searchFormat);
      } else {
        const params = new URLSearchParams();
        if (target.format === 'series') params.set('format', 'tv');
        if (target.provider) params.set('provider', target.provider);
        const qs = params.toString();
        path = 'search/' + encodeURIComponent(target.externalId) + (qs ? '?' + qs : '');
      }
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
      searchError = (e as Error).message;
    } finally {
      pending = undefined;
      onBusy?.(false);
    }
  }

  async function add(data: MediaEntry, track: boolean, action: string, fromCatalog = false) {
    if (busy) return;
    searchError = '';
    canRetryAdd = false;
    try {
      const tmdbTvRef =
        data.format === 'series'
          ? data.references.find((ref) => ref.provider === 'tmdb' && ref.mediaType === 'tv')
          : undefined;
      if (tmdbTvRef && !fromCatalog) {
        const tmdbId = Number(tmdbTvRef.externalId);
        if (!Number.isInteger(tmdbId) || tmdbId <= 0) throw new Error('Invalid TMDB series ID.');
        pending = action;
        onBusy?.(true);
        await library.importTmdbSeries(tmdbId, track);
        onClose();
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
      onBusy?.(true);
      await library.add(parsed.data, track);
      onClose();
    } catch (e) {
      searchError = (e as Error).message;
      canRetryAdd = library.retryableWrite;
    } finally {
      pending = undefined;
      onBusy?.(false);
    }
  }

  async function retryAdd() {
    if (busy || !canRetryAdd) return;
    pending = 'add';
    onBusy?.(true);
    try {
      await library.retry();
      canRetryAdd = false;
      searchError = '';
      onClose();
    } catch (error) {
      searchError = error instanceof Error ? error.message : 'Could not retry.';
      if (!library.retryableWrite) canRetryAdd = false;
    } finally {
      pending = undefined;
      onBusy?.(false);
    }
  }
</script>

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

{#if !entry}
  <div
    class="relative mb-3 inline-flex w-fit gap-1 rounded-lg bg-secondary p-1"
    role="group"
    aria-label="Search format"
    {@attach slidingThumb('[aria-pressed="true"]', searchFormat)}
  >
    <span
      data-seg-thumb
      aria-hidden="true"
      class="seg-thumb pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-background opacity-0 shadow-xs"
    ></span>
    {#each [['all', 'All'], ['movie', 'Movies'], ['tv', 'TV']] as [value, label] (value)}
      <Button
        variant="ghost"
        size="sm"
        class={[
          'relative z-10 h-7 rounded-md px-3 text-sm hover:bg-transparent',
          searchFormat === value
            ? 'font-semibold text-foreground hover:text-foreground'
            : 'text-muted-foreground hover:text-foreground'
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
    id={searchFormId}
    class="flex items-center gap-3"
    onsubmit={(e) => {
      e.preventDefault();
      void search();
    }}
  >
    <Input
      bind:ref={searchInputRef}
      type="search"
      aria-label="Search movies and TV"
      placeholder="Search catalog and TMDB"
      bind:value={query}
      maxlength={200}
      readonly={busy}
      oninput={() => {
        searchError = '';
        canRetryAdd = false;
      }}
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
  {#if localRows.length}
    <h3 class="my-2 text-sm font-bold text-foreground">Catalog</h3>
    <div class="grid gap-1">
      {#each localRows as row (row.candidate.id)}
        <button
          type="button"
          class="flex w-full items-center gap-3.5 rounded-lg p-2 text-left transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-60"
          disabled={row.inLibrary || busy}
          aria-busy={pending === row.candidate.id}
          onclick={() => void add(row.candidate, true, row.candidate.id, true)}
        >
          {@render resultLabel(row.candidate)}
          {#if pending === row.candidate.id}<LoaderCircle
              class="size-4 shrink-0 motion-safe:animate-spin"
            />{/if}
          <small class="shrink-0 text-xs text-muted-foreground">
            {row.inLibrary ? 'In library' : 'In catalog · Add to library'}
          </small>
        </button>
        {#if !row.inLibrary}
          <div class="flex flex-wrap items-center gap-3 px-2 pb-1">
            <Button
              variant="link"
              size="sm"
              class="h-auto px-0 py-0.5"
              disabled={busy}
              onclick={() => onEditCustomFields(row.candidate)}
            >
              Edit custom fields
            </Button>
            {#if row.candidate.format === 'series'}
              <Button
                variant="link"
                size="sm"
                class="h-auto px-0 py-0.5"
                disabled={busy}
                aria-label={`Browse seasons for ${row.candidate.title}`}
                onclick={() => onOpenEntry(row.candidate)}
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
    form={searchFormId}
    disabled={busy || !query.trim()}
    aria-busy={pending === 'search'}
  >
    {#if pending === 'search'}
      <LoaderCircle class="size-4 motion-safe:animate-spin" />Searching TMDB…
    {:else}
      <ChevronDown class="size-4" />Show more — search TMDB beyond catalog
    {/if}
  </Button>
  {#if remoteRows.length}
    <h3 class="my-2 text-sm font-bold text-foreground">TMDB</h3>
    <div class="grid gap-1">
      {#each remoteRows as row (row.key)}
        <button
          type="button"
          class="flex w-full items-center gap-3.5 rounded-lg p-2 text-left transition-colors hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-60"
          disabled={busy}
          aria-busy={pending === row.reqKey}
          onclick={() =>
            void search({
              externalId: row.externalId,
              format: row.candidate.format,
              provider: row.provider
            })}
        >
          {@render resultLabel(row.candidate)}
          {#if pending === row.reqKey}
            <LoaderCircle class="size-4 shrink-0 motion-safe:animate-spin" />
            <small class="shrink-0 text-xs text-muted-foreground">Loading…</small>
          {:else}
            <Plus class="size-4 shrink-0 text-muted-foreground" />
          {/if}
        </button>
      {/each}
    </div>
  {:else if !busy && !localRows.length && query.trim() && query.trim() === searchedQuery && searchedFormat === searchFormat}
    <p role="status" class="text-sm text-muted-foreground">
      No results found. Try a different title.
    </p>
  {/if}
{:else}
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
          {@attach focusAndSelect}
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
      {#if entry.format === 'movie'}
        <Label class="grid gap-1.5 text-sm font-medium text-foreground">
          Release date
          <Input
            type="date"
            readonly={busy}
            bind:value={
              () => (entry?.format === 'movie' ? (entry.metadata.releaseDate ?? '') : ''),
              (value) => {
                if (entry?.format === 'movie') entry.metadata.releaseDate = value || null;
              }
            }
          />
        </Label>
      {:else}
        <Label class="grid gap-1.5 text-sm font-medium text-foreground">
          Air date
          <Input
            type="date"
            readonly={busy}
            bind:value={
              () => (entry?.format === 'series' ? (entry.metadata.airDate ?? '') : ''),
              (value) => {
                if (entry?.format === 'series') entry.metadata.airDate = value || null;
              }
            }
          />
        </Label>
      {/if}
      {#if manualMatch}
        <p role="status" class="text-sm text-muted-foreground">
          Matches {manualMatch.title}{manualMatch.year ? ` (${manualMatch.year})` : ''} in the catalog.
          You can still add a separate entry.
        </p>
      {/if}
    {:else}
      <div class="flex items-start gap-3">
        {#if entry.poster}<img src={entry.poster} alt="" width="92" class="rounded-md" />{/if}
        <div class="min-w-0">
          <h3 class="text-base font-bold text-foreground" tabindex="-1" {@attach focus}>
            {entry.title}{entry.format !== 'series' && entry.year ? ` ${entry.year}` : ''}
          </h3>
          {#if entry.format === 'movie' && (entry.metadata.runtime !== null || entry.metadata.releaseDate)}
            <p class="text-sm text-muted-foreground">
              {[
                entry.metadata.runtime !== null && `${entry.metadata.runtime} min`,
                entry.metadata.releaseDate &&
                  formatEntryPreviewDate(
                    entry.metadata.releaseDate,
                    undefined,
                    undefined,
                    'catalog.metadata.releaseDate'
                  )
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          {:else if entry.format === 'series'}
            <p class="text-sm text-muted-foreground">
              {[
                'TV series',
                entry.year,
                entry.metadata.airDate && formatEntryPreviewDate(entry.metadata.airDate),
                entry.metadata.seriesStatus && seriesStatusLabels[entry.metadata.seriesStatus],
                previewSeasonCount !== null &&
                  `${previewSeasonCount} ${previewSeasonCount === 1 ? 'season' : 'seasons'}`
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          {/if}
          {#if entry.overview}<p class="mt-2 line-clamp-4 text-sm text-muted-foreground">
              {entry.overview}
            </p>{/if}
        </div>
      </div>
    {/if}
    <div
      class="sticky -bottom-4.5 -mb-3 flex items-center justify-between gap-3 border-t border-border bg-popover py-3 sm:-bottom-6"
    >
      <Button variant="link" class="h-auto px-0" disabled={busy} onclick={backToSearch}>
        Back
      </Button>
      <div class="flex flex-wrap justify-end gap-2">
        <Button type="submit" variant="secondary" disabled={busy} aria-busy={pending === 'catalog'}>
          {#if pending === 'catalog'}<LoaderCircle class="size-4 motion-safe:animate-spin" />{/if}
          Add to catalog
        </Button>
        <Button type="submit" value="library" disabled={busy} aria-busy={pending === 'library'}>
          {#if pending === 'library'}<LoaderCircle class="size-4 motion-safe:animate-spin" />{/if}
          Add to library
        </Button>
      </div>
    </div>
  </form>
{/if}

{#if searchError}
  <Alert.Root variant="destructive" class="mt-3">
    <Alert.Description>{searchError}</Alert.Description>
  </Alert.Root>
  {#if canRetryAdd}
    <div class="mt-2">
      <Button variant="secondary" disabled={busy} aria-busy={busy} onclick={() => void retryAdd()}>
        {busy ? 'Retrying…' : 'Retry'}
      </Button>
    </div>
  {/if}
{/if}
