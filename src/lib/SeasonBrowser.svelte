<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import {
    CheckCheck,
    ChevronRight,
    Heart,
    ListChecks,
    LoaderCircle,
    Pencil,
    Plus,
    RotateCcw,
    Star
  } from '@lucide/svelte';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import * as Alert from './components/ui/alert/index.js';
  import { catalogEntrySchema, partId } from './catalog';
  import type { Library } from './library.svelte';
  import { prefersReducedMotion, safeSlide } from './motion';
  import { formatRatingStars, today } from './tracking';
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
  const justWatchedDelays = new SvelteMap<string, number>();
  const justWatchedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingCascadeDelays = new Map<string, number>();
  const seasonSheen = new SvelteSet<string>();
  const sheenTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let prevWatchedByEpisode: Map<string, boolean> | null = null;
  let prevCompleteBySeason: Map<string, boolean> | null = null;
  let pendingAction = $state<string>();
  let actionBusy = $derived(busy || pendingAction !== undefined);

  onDestroy(() => {
    for (const timer of justWatchedTimers.values()) clearTimeout(timer);
    for (const timer of sheenTimers.values()) clearTimeout(timer);
    justWatchedTimers.clear();
    sheenTimers.clear();
  });

  function triggerWatchedCheck(episodeId: string, delay = 0) {
    if (prefersReducedMotion()) return;
    const existing = justWatchedTimers.get(episodeId);
    if (existing !== undefined) clearTimeout(existing);
    justWatchedDelays.set(episodeId, delay);
    justWatchedTimers.set(
      episodeId,
      setTimeout(() => {
        justWatchedDelays.delete(episodeId);
        justWatchedTimers.delete(episodeId);
      }, 420 + delay)
    );
  }

  function triggerSeasonSheen(seasonId: string) {
    if (prefersReducedMotion()) return;
    const existing = sheenTimers.get(seasonId);
    if (existing !== undefined) clearTimeout(existing);
    seasonSheen.add(seasonId);
    sheenTimers.set(
      seasonId,
      setTimeout(() => {
        seasonSheen.delete(seasonId);
        sheenTimers.delete(seasonId);
      }, 560)
    );
  }

  function primeCascade(season: SeasonEntry, upToNumber?: number) {
    if (prefersReducedMotion()) return;
    const episodes = episodesBySeason.get(season.id) ?? [];
    let index = 0;
    for (const ep of episodes) {
      if (upToNumber !== undefined && ep.metadata.number > upToNumber) break;
      if (recordFor(ep.id)?.tracking.status === 'completed') continue;
      pendingCascadeDelays.set(ep.id, Math.min(index * 28, 280));
      index += 1;
    }
  }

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

  let seasonRows = $derived(
    seasons.map((season) => {
      const episodes = episodesBySeason.get(season.id) ?? [];
      const isExpanded = expanded.has(season.id);
      const isLoading = loadingSeasons.has(season.id);
      const seasonError = seasonErrors.get(season.id);
      const seasonTracking = recordFor(season.id)?.tracking;
      const watchedCount = episodes.filter(
        (ep) => recordFor(ep.id)?.tracking.status === 'completed'
      ).length;
      const totalCount = season.metadata.episodeCount ?? episodes.length;
      const complete = !isTmdbSeason(season) || seasonEpisodesLoaded(season, episodes);
      const episodeRows = isExpanded
        ? episodes.map((episode) => {
            const tracked = recordFor(episode.id);
            const watched = tracked?.tracking.status === 'completed';
            const released = isReleased(episode.metadata.airDate, currentDay);
            const viewCount = tracked?.tracking.history.length ?? 0;
            const partialMinutes =
              tracked?.tracking.status === 'in-progress' &&
              tracked.tracking.progress.format === 'episode' &&
              tracked.tracking.progress.minutes > 0
                ? tracked.tracking.progress.minutes
                : null;
            return {
              episode,
              tracked,
              watched,
              released,
              viewCount,
              partialMinutes
            };
          })
        : [];
      return {
        season,
        episodes,
        episodeRows,
        isExpanded,
        isLoading,
        seasonError,
        seasonTracking,
        watchedCount,
        totalCount,
        progressRatio: totalCount > 0 ? Math.min(1, watchedCount / totalCount) : 0,
        allWatched: totalCount > 0 && watchedCount >= totalCount,
        complete
      };
    })
  );

  $effect(() => {
    const nextEpisodes = new Map<string, boolean>();
    const nextSeasons = new Map<string, boolean>();
    for (const row of seasonRows) {
      nextSeasons.set(row.season.id, row.allWatched);
      for (const epRow of row.episodeRows) {
        nextEpisodes.set(epRow.episode.id, epRow.watched);
      }
    }
    untrack(() => {
      if (prevWatchedByEpisode !== null) {
        for (const [epId, watched] of nextEpisodes) {
          if (watched && !prevWatchedByEpisode.get(epId)) {
            const delay = pendingCascadeDelays.get(epId) ?? 0;
            pendingCascadeDelays.delete(epId);
            triggerWatchedCheck(epId, delay);
          } else if (!watched) {
            pendingCascadeDelays.delete(epId);
          }
        }
      }
      if (prevCompleteBySeason !== null) {
        for (const [seasonId, allWatched] of nextSeasons) {
          if (allWatched && prevCompleteBySeason.get(seasonId) === false) {
            triggerSeasonSheen(seasonId);
          }
        }
      }
      prevWatchedByEpisode = nextEpisodes;
      prevCompleteBySeason = nextSeasons;
    });
  });

  let seasonNumberDraft = $state<number | null | undefined>(undefined);
  let defaultSeasonNumber = $derived(
    seasons.reduce((max, s) => Math.max(max, s.metadata.number), 0) + 1
  );
  let seasonNumber = $derived(
    seasonNumberDraft === undefined ? defaultSeasonNumber : seasonNumberDraft
  );
  let seasonTitle = $state('');
  let seasonAirDate = $state('');
  let selectedEpisodeSeasonId = $state(untrack(() => seasons[0]?.id ?? ''));
  $effect(() => {
    if (!seasons.length) return;
    if (!seasons.some((season) => season.id === selectedEpisodeSeasonId)) {
      selectedEpisodeSeasonId = seasons[0].id;
    }
  });
  let episodeSeasonId = $derived(
    seasons.some((season) => season.id === selectedEpisodeSeasonId)
      ? selectedEpisodeSeasonId
      : (seasons[0]?.id ?? '')
  );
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
    primeCascade(season);
    void runAction(
      `season-watch:${season.id}`,
      async () => {
        await library.markSeasonWatched(season.id);
        seasonErrors.delete(season.id);
      },
      () => {
        pendingCascadeDelays.clear();
      }
    );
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
    primeCascade(season, episode.metadata.number);
    void runAction(
      `ep-upto:${episode.id}`,
      async () => {
        await library.markSeasonWatched(season.id, episode.metadata.number);
        seasonErrors.delete(season.id);
      },
      () => {
        pendingCascadeDelays.clear();
      }
    );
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
      await addPart(series.id, 'season', num, seasonTitle, seasonAirDate);
      seasonTitle = '';
      seasonAirDate = '';
      seasonNumberDraft = undefined;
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

<div class="grid gap-2">
  {#if seasonRows.length}
    <ul class="grid gap-2">
      {#each seasonRows as row (row.season.id)}
        <li class="rounded-lg border border-border bg-secondary/60 px-2.5 py-2">
          <div class="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              class="h-auto min-w-0 flex-[1_1_180px] justify-start gap-1.5 px-1 py-1 text-left font-normal whitespace-normal"
              aria-expanded={row.isExpanded}
              onclick={() => toggleSeason(row.season)}
            >
              <ChevronRight
                class={[
                  'size-4 shrink-0 transition-transform duration-180 ease-out motion-reduce:transition-none',
                  row.isExpanded && 'rotate-90'
                ]}
              />
              <span class="min-w-0 grow truncate text-left">
                <strong class="font-semibold text-foreground">{row.season.title}</strong>
                <small class="ml-2 text-muted-foreground">
                  {#if row.episodes.length}
                    {row.watchedCount}/{row.totalCount}{#if !row.complete}
                      (incomplete){/if}
                  {:else if row.season.metadata.episodeCount !== undefined}
                    {row.season.metadata.episodeCount}
                    {row.season.metadata.episodeCount === 1 ? 'ep' : 'eps'}
                  {/if}
                  {#if row.season.year}· {row.season.year}{/if}
                </small>
              </span>
              {#if row.seasonTracking?.favourite}
                <Heart class="size-3.5 shrink-0 fill-destructive text-destructive" />
              {/if}
              {#if row.seasonTracking?.rating}
                <small class="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground">
                  <Star
                    class="size-3 fill-[var(--rating,#f9e2af)] text-[var(--rating,#f9e2af)]"
                  />{formatRatingStars(row.seasonTracking.rating)}
                </small>
              {/if}
            </Button>
            <div class="flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground hover:text-foreground"
                title={`Edit ${row.season.title}`}
                aria-label={`Edit ${row.season.title}`}
                disabled={actionBusy}
                onclick={() => onEditEntry(row.season)}
              >
                <Pencil class="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                class="text-muted-foreground hover:text-foreground"
                title="Mark season watched"
                aria-label={`Mark ${row.season.title} watched`}
                aria-busy={pendingAction === `season-watch:${row.season.id}`}
                disabled={actionBusy || row.isLoading}
                onclick={() => handleMarkSeasonWatched(row.season)}
              >
                {#if pendingAction === `season-watch:${row.season.id}`}
                  <LoaderCircle class="size-4 motion-safe:animate-spin" />
                {:else}
                  <CheckCheck class="size-4" />
                {/if}
              </Button>
            </div>
          </div>
          {#if row.episodes.length && row.totalCount > 0}
            <div
              class="season-progress relative mt-1.5 h-0.5 w-full overflow-hidden rounded-full bg-border/60"
              aria-hidden="true"
            >
              <span
                class={[
                  'season-progress-fill block h-full w-full origin-left rounded-full',
                  row.allWatched ? 'bg-[var(--success)]' : 'bg-primary'
                ]}
                style:transform={`scaleX(${row.progressRatio})`}
              ></span>
              {#if seasonSheen.has(row.season.id)}
                <span class="season-progress-sheen"></span>
              {/if}
            </div>
          {/if}

          {#if row.isExpanded}
            <div
              class="mt-2 border-t border-border pt-2"
              transition:safeSlide
              onintrostart={(event) => {
                event.currentTarget.removeAttribute('inert');
                event.currentTarget.removeAttribute('aria-hidden');
              }}
              onoutrostart={(event) => {
                event.currentTarget.setAttribute('inert', '');
                event.currentTarget.setAttribute('aria-hidden', 'true');
              }}
            >
              {#if row.isLoading}
                <p class="flex items-center gap-2 py-2 text-sm text-muted-foreground" role="status">
                  <LoaderCircle class="size-4 motion-safe:animate-spin" />Loading episodes…
                </p>
              {:else if row.seasonError}
                <Alert.Root
                  variant="destructive"
                  class="my-1 flex items-center justify-between gap-2 px-3 py-2"
                >
                  <Alert.Description>{row.seasonError}</Alert.Description>
                  <Button
                    variant="link"
                    size="xs"
                    class="h-auto px-1"
                    onclick={() => loadSeason(row.season)}
                  >
                    Retry
                  </Button>
                </Alert.Root>
              {/if}
              {#if row.episodeRows.length}
                <ul class="grid gap-0.5">
                  {#each row.episodeRows as epRow (epRow.episode.id)}
                    <li
                      class={[
                        'ep-row flex items-center gap-2 rounded-md px-1.5 py-1.5 transition-colors hover:bg-background/80',
                        justWatchedDelays.has(epRow.episode.id) && 'ep-just-watched'
                      ]}
                      style:--check-delay={justWatchedDelays.has(epRow.episode.id)
                        ? `${justWatchedDelays.get(epRow.episode.id)}ms`
                        : undefined}
                    >
                      <span
                        class="relative inline-flex size-4 shrink-0 items-center justify-center"
                      >
                        <input
                          type="checkbox"
                          class="ep-check-input absolute inset-0 m-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
                          checked={epRow.watched}
                          disabled={actionBusy}
                          aria-label={`Mark ${epRow.episode.title} watched`}
                          onchange={(e) =>
                            handleToggleEpisode(epRow.episode, e.currentTarget, epRow.watched)}
                        />
                        <span
                          class={[
                            'ep-check-box pointer-events-none inline-flex size-4 items-center justify-center rounded-[4px] border transition-colors duration-150',
                            epRow.watched
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-input bg-card/80 text-transparent',
                            actionBusy && 'opacity-50'
                          ]}
                          aria-hidden="true"
                        >
                          <svg viewBox="0 0 12 12" class="size-3 overflow-visible">
                            <path
                              class={[
                                'ep-check-path',
                                justWatchedDelays.has(epRow.episode.id) && 'ep-check-draw'
                              ]}
                              d="M2.2 6.3 4.8 8.9 9.8 3.4"
                              pathLength="1"
                              fill="none"
                              stroke="currentColor"
                              stroke-width="1.9"
                              stroke-linecap="round"
                              stroke-linejoin="round"
                            />
                          </svg>
                        </span>
                      </span>
                      <button
                        type="button"
                        class="group flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded px-1 py-0.5 text-left transition-colors disabled:pointer-events-none disabled:opacity-50"
                        disabled={actionBusy}
                        onclick={() => onEditEntry(epRow.episode)}
                      >
                        <span
                          class="text-sm font-medium text-foreground transition-colors group-hover:text-primary"
                        >
                          E{epRow.episode.metadata.number}: {epRow.episode.title}
                        </span>
                        <small
                          class="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
                        >
                          {#if epRow.episode.metadata.runtime}{epRow.episode.metadata.runtime} min{/if}
                          {#if epRow.episode.metadata.airDate}
                            {#if epRow.episode.metadata.runtime}
                              ·
                            {/if}{epRow.episode.metadata.airDate}
                          {/if}
                          {#if !epRow.released}
                            <Badge variant="secondary" class="ml-1 h-4 px-1.5 text-[0.7rem]">
                              Upcoming
                            </Badge>
                          {/if}
                          {#if epRow.partialMinutes !== null}
                            · {epRow.partialMinutes}{epRow.episode.metadata.runtime
                              ? `/${epRow.episode.metadata.runtime}`
                              : ''} min
                          {/if}
                          {#if epRow.viewCount > 1}
                            · {epRow.viewCount}x
                          {/if}
                          {#if epRow.tracked?.tracking.rating}
                            · ★ {formatRatingStars(epRow.tracked.tracking.rating)}
                          {/if}
                        </small>
                      </button>
                      <div class="flex shrink-0 items-center gap-0.5">
                        {#if epRow.watched}
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            class="text-muted-foreground hover:text-foreground"
                            title="Watch again"
                            aria-label={`Watch ${epRow.episode.title} again`}
                            disabled={actionBusy}
                            onclick={() => handleWatchAgain(epRow.episode)}
                          >
                            <RotateCcw class="size-3.5" />
                          </Button>
                        {/if}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          class="text-muted-foreground hover:text-foreground"
                          title="Mark up to here"
                          aria-label={`Mark up to ${epRow.episode.title} watched`}
                          disabled={actionBusy || row.isLoading}
                          onclick={() => handleMarkUpToHere(row.season, epRow.episode)}
                        >
                          <ListChecks class="size-3.5" />
                        </Button>
                      </div>
                    </li>
                  {/each}
                </ul>
              {:else if !row.isLoading && !row.seasonError}
                <p class="py-2 text-sm text-muted-foreground">No episodes yet.</p>
              {/if}
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {:else}
    <p class="text-sm text-muted-foreground">No seasons yet.</p>
  {/if}

  <details
    class="manual-parts mt-2 border-t border-border pt-3"
    open={!isTmdb && seasons.length === 0}
  >
    <summary class="cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground">
      Add season or episode manually
    </summary>
    <div class="mt-3 grid gap-3">
      <div class="grid grid-cols-3 gap-2">
        <Label class="grid gap-1.5 text-xs font-medium text-foreground">
          Season #
          <Input
            type="number"
            min={1}
            bind:value={() => seasonNumber, (value) => (seasonNumberDraft = value)}
            readonly={actionBusy}
          />
        </Label>
        <Label class="grid gap-1.5 text-xs font-medium text-foreground">
          Season title
          <Input
            bind:value={seasonTitle}
            placeholder={`Season ${seasonNumber ?? defaultSeasonNumber}`}
            readonly={actionBusy}
          />
        </Label>
        <Label class="grid gap-1.5 text-xs font-medium text-foreground">
          Air date
          <Input type="date" bind:value={seasonAirDate} readonly={actionBusy} />
        </Label>
      </div>
      <Button
        variant="secondary"
        disabled={actionBusy}
        aria-busy={pendingAction === 'add-season'}
        onclick={addManualSeason}
      >
        <Plus class="size-4" />Add season
      </Button>
    </div>

    {#if seasons.length}
      <Separator class="my-3" />
      <div class="grid gap-3">
        <div class="grid grid-cols-2 gap-2">
          <Label class="grid gap-1.5 text-xs font-medium text-foreground">
            Season
            <NativeSelect
              bind:value={
                () => episodeSeasonId,
                (value) => {
                  selectedEpisodeSeasonId = value;
                  episodeNumberDraft = undefined;
                }
              }
              disabled={actionBusy}
            >
              {#each seasons as season (season.id)}
                <option value={season.id}>{season.title}</option>
              {/each}
            </NativeSelect>
          </Label>
          <Label class="grid gap-1.5 text-xs font-medium text-foreground">
            Episode #
            <Input
              type="number"
              min={1}
              bind:value={() => episodeNumber, (value) => (episodeNumberDraft = value)}
              readonly={actionBusy}
            />
          </Label>
          <Label class="grid gap-1.5 text-xs font-medium text-foreground">
            Episode title
            <Input
              bind:value={episodeTitle}
              placeholder={`Episode ${episodeNumber ?? defaultEpisodeNumber}`}
              readonly={actionBusy}
            />
          </Label>
          <Label class="grid gap-1.5 text-xs font-medium text-foreground">
            Episode runtime (min)
            <Input type="number" min={1} bind:value={episodeRuntime} readonly={actionBusy} />
          </Label>
          <Label class="grid gap-1.5 text-xs font-medium text-foreground">
            Episode air date
            <Input type="date" bind:value={episodeAirDate} readonly={actionBusy} />
          </Label>
        </div>
        <Button
          variant="secondary"
          disabled={actionBusy}
          aria-busy={pendingAction === 'add-episode'}
          onclick={addManualEpisode}
        >
          <Plus class="size-4" />Add episode
        </Button>
      </div>
    {/if}
  </details>
</div>

<style>
  .ep-check-input:focus-visible + .ep-check-box {
    outline: 2px solid var(--ring);
    outline-offset: 2px;
  }

  .ep-check-input:hover:enabled + .ep-check-box {
    border-color: var(--primary);
  }

  .ep-check-path {
    stroke-dasharray: 1;
    stroke-dashoffset: 0;
  }

  @media (prefers-reduced-motion: no-preference) {
    .ep-check-path.ep-check-draw {
      stroke-dashoffset: 1;
      animation: ep-check-stroke 200ms cubic-bezier(0.22, 1, 0.36, 1) var(--check-delay, 0ms)
        forwards;
    }

    .ep-row.ep-just-watched {
      animation: ep-row-wash 340ms ease-out var(--check-delay, 0ms);
    }

    .season-progress-fill {
      transition:
        transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
        background-color 220ms ease-out;
    }

    .season-progress-sheen {
      position: absolute;
      inset: 0;
      background: linear-gradient(
        90deg,
        transparent 0%,
        color-mix(in srgb, #ffffff 55%, var(--success)) 50%,
        transparent 100%
      );
      transform: translateX(-100%);
      animation: season-sheen 480ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
  }

  @keyframes ep-check-stroke {
    to {
      stroke-dashoffset: 0;
    }
  }

  @keyframes ep-row-wash {
    0% {
      background-color: transparent;
    }
    30% {
      background-color: color-mix(in srgb, var(--primary) 13%, transparent);
    }
    100% {
      background-color: transparent;
    }
  }

  @keyframes season-sheen {
    to {
      transform: translateX(100%);
    }
  }
</style>
