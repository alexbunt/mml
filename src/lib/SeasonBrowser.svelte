<script lang="ts">
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import {
    CheckCheck,
    ChevronDown,
    ChevronRight,
    Heart,
    ListChecks,
    LoaderCircle,
    Pencil,
    Plus,
    RotateCcw,
    Star
  } from '@lucide/svelte';
  import { catalogEntrySchema, partId } from './catalog';
  import type { Library } from './library.svelte';
  import { today } from './tracking';
  import {
    seasonEpisodesLoaded,
    isReleased,
    isTmdbSeason,
    sortParts,
    tmdbSeriesId,
    type EpisodeEntry,
    type SeasonEntry,
    type SeriesEntry
  } from './tv';

  let {
    library,
    series,
    busy = false,
    expanded = new SvelteSet<string>(),
    onEditEntry,
    onError
  }: {
    library: Pick<
      Library,
      | 'catalog'
      | 'itemFor'
      | 'add'
      | 'loadSeasonEpisodes'
      | 'setEpisodeWatched'
      | 'watchEpisodeAgain'
      | 'markSeasonWatched'
    > & { recordFor?: Library['recordFor'] };
    series: SeriesEntry;
    busy?: boolean;
    expanded?: SvelteSet<string>;
    onEditEntry: (entry: SeasonEntry | EpisodeEntry) => void;
    onError?: (message: string) => void;
  } = $props();

  function recordFor(id: string) {
    return library.recordFor ? library.recordFor(id) : library.itemFor(id);
  }

  const loadingSeasons = new SvelteSet<string>();
  const seasonErrors = new SvelteMap<string, string>();
  let pendingAction = $state<string>();
  let actionBusy = $derived(busy || pendingAction !== undefined);

  let seasons = $derived(
    sortParts(
      library.catalog.filter(
        (candidate): candidate is SeasonEntry =>
          candidate.format === 'season' && candidate.metadata.parentId === series.id
      )
    )
  );
  let episodesBySeason = $derived.by(() => {
    const map = new Map<string, EpisodeEntry[]>();
    if (!seasons.length) return map;
    const seasonIds = new Set(seasons.map((season) => season.id));
    for (const candidate of library.catalog) {
      if (candidate.format !== 'episode' || !seasonIds.has(candidate.metadata.parentId)) continue;
      const list = map.get(candidate.metadata.parentId) ?? [];
      list.push(candidate);
      map.set(candidate.metadata.parentId, list);
    }
    for (const [seasonId, list] of map) {
      map.set(seasonId, sortParts(list));
    }
    return map;
  });
  let isTmdb = $derived(tmdbSeriesId(series) !== null);
  const currentDay = today();

  let seasonNumberDraft = $state<number | null | undefined>(undefined);
  let defaultSeasonNumber = $derived(
    seasons.reduce((max, s) => Math.max(max, s.metadata.number), 0) + 1
  );
  let seasonNumber = $derived(
    seasonNumberDraft === undefined ? defaultSeasonNumber : seasonNumberDraft
  );
  let seasonTitle = $state('');
  let seasonAirDate = $state('');
  let selectedEpisodeSeasonId = $state('');
  let episodeSeasonId = $derived(
    seasons.some((season) => season.id === selectedEpisodeSeasonId)
      ? selectedEpisodeSeasonId
      : (seasons[0]?.id ?? '')
  );
  $effect(() => {
    if (!selectedEpisodeSeasonId && seasons.length) selectedEpisodeSeasonId = seasons[0].id;
  });
  let episodeNumberDraft = $state<number | null | undefined>(undefined);
  let defaultEpisodeNumber = $derived.by(() => {
    const eps = episodesBySeason.get(episodeSeasonId) ?? [];
    return eps.reduce((max, ep) => Math.max(max, ep.metadata.number), 0) + 1;
  });
  let episodeNumber = $derived(
    episodeNumberDraft === undefined ? defaultEpisodeNumber : episodeNumberDraft
  );
  let episodeTitle = $state('');
  let episodeRuntime = $state<number | null>(null);
  let episodeAirDate = $state('');

  function reportError(err: unknown) {
    const msg = err instanceof Error ? err.message : 'Action failed.';
    onError?.(msg);
  }

  async function loadSeason(season: SeasonEntry) {
    if (loadingSeasons.has(season.id)) return;
    seasonErrors.delete(season.id);
    loadingSeasons.add(season.id);
    try {
      await library.loadSeasonEpisodes(series.id, season.metadata.number);
    } catch (e) {
      seasonErrors.set(season.id, e instanceof Error ? e.message : 'Could not load episodes.');
    } finally {
      loadingSeasons.delete(season.id);
    }
  }

  function toggleSeason(season: SeasonEntry) {
    if (expanded.has(season.id)) {
      expanded.delete(season.id);
      return;
    }
    expanded.add(season.id);
    const cached = episodesBySeason.get(season.id) ?? [];
    if (isTmdb && isTmdbSeason(season) && !seasonEpisodesLoaded(season, cached)) {
      void loadSeason(season);
    }
  }

  async function runAction(key: string, fn: () => Promise<unknown>, onFailure?: () => void) {
    if (actionBusy) return;
    onError?.('');
    pendingAction = key;
    try {
      await fn();
    } catch (e) {
      onFailure?.();
      reportError(e);
    } finally {
      pendingAction = undefined;
    }
  }

  function handleMarkSeasonWatched(season: SeasonEntry) {
    void runAction(`season-watch:${season.id}`, async () => {
      await library.markSeasonWatched(season.id);
      seasonErrors.delete(season.id);
    });
  }

  function handleToggleEpisode(
    episode: EpisodeEntry,
    checkbox: HTMLInputElement,
    previousWatched: boolean
  ) {
    const watched = checkbox.checked;
    checkbox.checked = previousWatched;
    void runAction(
      `ep-toggle:${episode.id}`,
      () => library.setEpisodeWatched(episode.id, watched),
      () => {
        checkbox.checked = previousWatched;
      }
    );
  }

  function handleWatchAgain(episode: EpisodeEntry) {
    void runAction(`ep-rewatch:${episode.id}`, () => library.watchEpisodeAgain(episode.id));
  }

  function handleMarkUpToHere(season: SeasonEntry, episode: EpisodeEntry) {
    void runAction(`ep-upto:${episode.id}`, async () => {
      await library.markSeasonWatched(season.id, episode.metadata.number);
      seasonErrors.delete(season.id);
    });
  }

  async function addPart(
    parentId: string,
    format: 'season' | 'episode',
    number: number,
    title: string,
    date: string
  ) {
    const id = await partId(parentId, format, number);
    const year = Number(date.slice(0, 4));
    await library.add(
      catalogEntrySchema.parse({
        id,
        format,
        title: title.trim() || `${format === 'season' ? 'Season' : 'Episode'} ${number}`,
        year: year >= 1800 && year <= 9999 ? year : null,
        poster: null,
        overview: '',
        classifications: [],
        references: [],
        metadata: {
          parentId,
          number,
          airDate: date || null,
          ...(format === 'episode' && { runtime: episodeRuntime ?? null })
        }
      }),
      false
    );
    return id;
  }

  function addManualSeason() {
    void runAction('add-season', async () => {
      const num = Number(seasonNumber);
      if (!Number.isInteger(num) || num < 1) throw new Error('Season number must be at least 1.');
      if (seasons.some((season) => season.metadata.number === num)) {
        throw new Error(`Season ${num} already exists.`);
      }
      const id = await addPart(series.id, 'season', num, seasonTitle, seasonAirDate);
      seasonTitle = '';
      seasonAirDate = '';
      seasonNumberDraft = undefined;
      if (!selectedEpisodeSeasonId) selectedEpisodeSeasonId = id;
    });
  }

  function addManualEpisode() {
    void runAction('add-episode', async () => {
      if (!episodeSeasonId) throw new Error('Select a season first.');
      const num = Number(episodeNumber);
      if (!Number.isInteger(num) || num < 1) throw new Error('Episode number must be at least 1.');
      if ((episodesBySeason.get(episodeSeasonId) ?? []).some((ep) => ep.metadata.number === num)) {
        throw new Error(`Episode ${num} already exists in this season.`);
      }
      await addPart(episodeSeasonId, 'episode', num, episodeTitle, episodeAirDate);
      episodeTitle = '';
      episodeRuntime = null;
      episodeAirDate = '';
      episodeNumberDraft = undefined;
    });
  }
</script>

<div class="season-browser">
  {#if seasons.length}
    <ul class="grid gap-2">
      {#each seasons as season (season.id)}
        {@const episodes = episodesBySeason.get(season.id) ?? []}
        {@const isExpanded = expanded.has(season.id)}
        {@const isLoading = loadingSeasons.has(season.id)}
        {@const seasonError = seasonErrors.get(season.id)}
        {@const seasonTracking = recordFor(season.id)?.tracking}
        {@const watchedCount = episodes.filter(
          (ep) => recordFor(ep.id)?.tracking.status === 'completed'
        ).length}
        {@const totalCount = season.metadata.episodeCount ?? episodes.length}
        {@const complete = !isTmdbSeason(season) || seasonEpisodesLoaded(season, episodes)}
        <li class="season-row">
          <div class="season-head">
            <button
              type="button"
              class="season-toggle"
              aria-expanded={isExpanded}
              onclick={() => toggleSeason(season)}
            >
              {#if isExpanded}<ChevronDown size={16} />{:else}<ChevronRight size={16} />{/if}
              <span class="min-w-0 grow text-left truncate">
                <strong>{season.title}</strong>
                <small class="ml-2 text-[var(--muted)]">
                  {#if episodes.length}
                    {watchedCount}/{totalCount}{#if !complete}
                      (incomplete){/if}
                  {:else if totalCount !== undefined}
                    {totalCount} {totalCount === 1 ? 'ep' : 'eps'}
                  {/if}
                  {#if season.year}· {season.year}{/if}
                </small>
              </span>
              {#if seasonTracking?.favourite}
                <Heart size={13} fill="var(--red)" color="var(--red)" />
              {/if}
              {#if seasonTracking?.rating}
                <small class="inline-flex items-center gap-0.5 text-[var(--muted)]">
                  <Star size={12} color="#f9e2af" fill="#f9e2af" />{seasonTracking.rating}
                </small>
              {/if}
            </button>
            <div class="season-actions">
              <button
                type="button"
                class="icon subtle"
                title={`Edit ${season.title}`}
                aria-label={`Edit ${season.title}`}
                disabled={actionBusy}
                onclick={() => onEditEntry(season)}
              >
                <Pencil size={15} />
              </button>
              <button
                type="button"
                class="icon subtle"
                title="Mark season watched"
                aria-label={`Mark ${season.title} watched`}
                aria-busy={pendingAction === `season-watch:${season.id}`}
                disabled={actionBusy || isLoading}
                onclick={() => handleMarkSeasonWatched(season)}
              >
                {#if pendingAction === `season-watch:${season.id}`}
                  <LoaderCircle size={15} class="motion-safe:animate-spin" />
                {:else}
                  <CheckCheck size={16} />
                {/if}
              </button>
            </div>
          </div>

          {#if isExpanded}
            <div class="season-body">
              {#if isLoading}
                <p class="line text-sm py-2" role="status">
                  <LoaderCircle size={15} class="motion-safe:animate-spin" />Loading episodes…
                </p>
              {:else if seasonError}
                <p class="text-sm py-2" role="alert">
                  {seasonError}
                  <button type="button" class="link ml-2" onclick={() => loadSeason(season)}>
                    Retry
                  </button>
                </p>
              {/if}
              {#if episodes.length}
                <ul class="episode-list">
                  {#each episodes as episode (episode.id)}
                    {@const epTracked = recordFor(episode.id)}
                    {@const watched = epTracked?.tracking.status === 'completed'}
                    {@const released = isReleased(episode.metadata.airDate, currentDay)}
                    {@const viewCount = epTracked?.tracking.history.length ?? 0}
                    {@const partialMinutes =
                      epTracked?.tracking.status === 'in-progress' &&
                      epTracked.tracking.progress.format === 'episode' &&
                      epTracked.tracking.progress.minutes > 0
                        ? epTracked.tracking.progress.minutes
                        : null}
                    <li class="episode-row">
                      <input
                        type="checkbox"
                        checked={watched}
                        disabled={actionBusy}
                        aria-label={`Mark ${episode.title} watched`}
                        onchange={(e) => handleToggleEpisode(episode, e.currentTarget, watched)}
                      />
                      <button
                        type="button"
                        class="episode-open"
                        disabled={actionBusy}
                        onclick={() => onEditEntry(episode)}
                      >
                        <span class="episode-title">
                          E{episode.metadata.number}: {episode.title}
                        </span>
                        <small class="episode-meta">
                          {#if episode.metadata.runtime}{episode.metadata.runtime} min{/if}
                          {#if episode.metadata.airDate}
                            {#if episode.metadata.runtime}
                              ·
                            {/if}{episode.metadata.airDate}
                          {/if}
                          {#if !released}
                            <span class="upcoming-badge">Upcoming</span>
                          {/if}
                          {#if partialMinutes !== null}
                            · {partialMinutes}{episode.metadata.runtime
                              ? `/${episode.metadata.runtime}`
                              : ''} min
                          {/if}
                          {#if viewCount > 1}
                            · {viewCount}x
                          {/if}
                          {#if epTracked?.tracking.rating}
                            · ★ {epTracked.tracking.rating}
                          {/if}
                        </small>
                      </button>
                      <div class="episode-actions">
                        {#if watched}
                          <button
                            type="button"
                            class="icon subtle"
                            title="Watch again"
                            aria-label={`Watch ${episode.title} again`}
                            disabled={actionBusy}
                            onclick={() => handleWatchAgain(episode)}
                          >
                            <RotateCcw size={14} />
                          </button>
                        {/if}
                        <button
                          type="button"
                          class="icon subtle"
                          title="Mark up to here"
                          aria-label={`Mark up to ${episode.title} watched`}
                          disabled={actionBusy || isLoading}
                          onclick={() => handleMarkUpToHere(season, episode)}
                        >
                          <ListChecks size={15} />
                        </button>
                      </div>
                    </li>
                  {/each}
                </ul>
              {:else if !isLoading && !seasonError}
                <p class="text-sm py-2 text-[var(--muted)]">No episodes yet.</p>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-[var(--muted)]">No seasons yet.</p>
  {/if}

  <details class="manual-parts mt-4" open={!isTmdb && seasons.length === 0}>
    <summary>Add season or episode manually</summary>
    <div class="grid gap-3 mt-3">
      <div class="grid grid-cols-3 gap-2">
        <label>
          Season #<input
            type="number"
            min="1"
            bind:value={() => seasonNumber, (value) => (seasonNumberDraft = value)}
            readonly={actionBusy}
          />
        </label>
        <label>
          Season title<input
            bind:value={seasonTitle}
            placeholder={`Season ${seasonNumber ?? defaultSeasonNumber}`}
            readonly={actionBusy}
          />
        </label>
        <label>
          Air date<input type="date" bind:value={seasonAirDate} readonly={actionBusy} />
        </label>
      </div>
      <button
        type="button"
        class="secondary"
        disabled={actionBusy}
        aria-busy={pendingAction === 'add-season'}
        onclick={addManualSeason}
      >
        <Plus size={16} />Add season
      </button>
    </div>

    {#if seasons.length}
      <div class="grid gap-3 mt-3 pt-3 border-t border-[var(--line)]">
        <div class="grid grid-cols-2 gap-2">
          <label>
            Season<select
              value={episodeSeasonId}
              disabled={actionBusy}
              onchange={(e) => {
                selectedEpisodeSeasonId = e.currentTarget.value;
                episodeNumberDraft = undefined;
              }}
            >
              {#each seasons as season (season.id)}
                <option value={season.id}>{season.title}</option>
              {/each}
            </select>
          </label>
          <label>
            Episode #<input
              type="number"
              min="1"
              bind:value={() => episodeNumber, (value) => (episodeNumberDraft = value)}
              readonly={actionBusy}
            />
          </label>
          <label>
            Episode title<input
              bind:value={episodeTitle}
              placeholder={`Episode ${episodeNumber ?? defaultEpisodeNumber}`}
              readonly={actionBusy}
            />
          </label>
          <label>
            Episode runtime (min)<input
              type="number"
              min="1"
              bind:value={episodeRuntime}
              readonly={actionBusy}
            />
          </label>
          <label>
            Episode air date<input type="date" bind:value={episodeAirDate} readonly={actionBusy} />
          </label>
        </div>
        <button
          type="button"
          class="secondary"
          disabled={actionBusy}
          aria-busy={pendingAction === 'add-episode'}
          onclick={addManualEpisode}
        >
          <Plus size={16} />Add episode
        </button>
      </div>
    {/if}
  </details>
</div>

<style>
  .season-row {
    padding: 8px 10px;
    border-radius: 6px;
    background: var(--surface);
  }
  .season-head {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .season-toggle {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 180px;
    min-width: 0;
    padding: 4px 2px;
    text-align: left;
  }
  .season-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .season-body {
    margin-top: 8px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .episode-list {
    display: grid;
    gap: 2px;
  }
  .episode-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 5px 4px;
    border-radius: 6px;
  }
  .episode-row:hover {
    background: var(--panel);
  }
  .episode-row input[type='checkbox'] {
    width: auto;
    flex-shrink: 0;
  }
  .episode-open {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    min-width: 0;
    flex: 1 1 auto;
    padding: 2px 4px;
    text-align: left;
    gap: 2px;
  }
  .episode-open:hover {
    color: var(--accent);
  }
  .episode-title {
    font-size: 0.9rem;
    font-weight: 500;
  }
  .episode-meta {
    font-size: 0.78rem;
    color: var(--muted);
  }
  .episode-actions {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }
  .subtle {
    color: var(--muted);
    padding: 5px;
  }
  .subtle:hover,
  .subtle:focus-visible {
    color: var(--text);
  }
  .upcoming-badge {
    display: inline-block;
    margin-left: 4px;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 0.7rem;
    background: var(--panel);
    color: var(--muted);
  }
  .manual-parts {
    padding-top: 10px;
    border-top: 1px solid var(--line);
  }
  summary {
    cursor: pointer;
    font-size: 0.85rem;
    color: var(--muted);
  }
</style>
