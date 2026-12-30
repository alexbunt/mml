<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import {
    LibraryBig,
    ListOrdered,
    History,
    Plus,
    ChevronUp,
    ChevronDown,
    LoaderCircle,
    Play,
    Check,
    Settings,
    Shield,
    SlidersHorizontal,
    Columns3,
    Ellipsis
  } from '@lucide/svelte';
  import type { Session } from './auth-client';
  import type { CatalogEntry } from './catalog';
  import {
    buildCatalogIndex,
    isReleased,
    isTmdbSeason,
    seasonEpisodesLoaded,
    type EpisodeEntry,
    type SeriesEntry
  } from './tv';
  import { Library } from './library.svelte';
  import DashboardList from './DashboardList.svelte';
  import ExplorerFields from './ExplorerFields.svelte';
  import CatalogManagement from './CatalogManagement.svelte';
  import MediaExplorer from './MediaExplorer.svelte';
  import MediaPoster from './MediaPoster.svelte';
  import RefreshIcon from './RefreshIcon.svelte';
  import ExplorerPresets, { type PresetDialogMode } from './ExplorerPresets.svelte';
  import {
    prepareExplorer,
    prepareExplorerMedia,
    scopeExplorerMedia,
    type ExplorerFormatting,
    type ExplorerPresetKind
  } from './explorer';
  import { formatEntryPreviewDate, mergeExplorerFormatting } from './explorer-formatting';
  import { applyExplorerFieldAliases } from './explorer-field-preferences.svelte';
  import type { ExplorerController } from './explorer-store.svelte';
  import {
    changeStatus,
    priorities,
    selectQueue,
    statusLabels,
    today,
    type LibraryEntry
  } from './tracking';
  import * as Alert from './components/ui/alert/index.js';
  import * as Avatar from './components/ui/avatar/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import * as DropdownMenu from './components/ui/dropdown-menu/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';

  let { session, user }: { session: Session; user: NonNullable<Session['user']> } = $props();
  const idPrefix = $props.id();
  const library = new Library(untrack(() => user.id));
  onMount(() => library.start());
  const tabs = [
    ['Library', LibraryBig],
    ['Queue', ListOrdered],
    ['History', History]
  ] as const;
  let tab = $state('Library');
  let editing = $state.raw<LibraryEntry | null | undefined>();
  let editingUntracked = $state.raw<Extract<
    CatalogEntry,
    { format: 'movie' | 'series' | 'season' | 'episode' }
  > | null>(null);
  let editingFormatting = $state.raw<ExplorerFormatting | undefined>();
  let accountOpen = $state(false);
  let catalogManagementOpen = $state(false);
  let editorTrigger: HTMLElement | null = null;
  let customSettingsOpen = $state(false);
  let fieldAvailabilityOpen = $state(false);
  let userMenuOpen = $state(false);
  let explorerMenu = $state.raw<{ id: string; trigger: HTMLElement }>();
  let explorerMenuEl = $state<HTMLDivElement | null>(null);
  function closeExplorerMenu(restoreFocus = true) {
    if (restoreFocus) explorerMenu?.trigger.focus();
    explorerMenu = undefined;
  }
  function explorerMenuKeydown(event: KeyboardEvent) {
    if (!explorerMenuEl) return;
    const buttons = Array.from(
      explorerMenuEl.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    );
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      buttons[(current + 1) % buttons.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      buttons[(current - 1 + buttons.length) % buttons.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      buttons[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      buttons.at(-1)?.focus();
    }
  }
  let presetDialog = $state.raw<{
    controller: ExplorerController;
    presetKind: ExplorerPresetKind;
    mode: PresetDialogMode;
    trigger: HTMLButtonElement;
    fallback?: HTMLElement;
  }>();
  let message = $state('');
  let refreshResult = $state<'success' | 'error'>();
  let moving = $state.raw<{ id: string; step: -1 | 1 }>();
  let renaming = $state<string>();
  let explorerName = $state('');

  function moveExplorer(index: number, step: -1 | 1) {
    const ids = library.explorers.map((item) => item.id);
    const target = index + step;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void library.changeExplorerLayout({ kind: 'reorder', ids });
  }
  async function renameExplorer(id: string) {
    const name = explorerName.trim();
    if (!name) return;
    await library.changeExplorerLayout({ kind: 'rename', id, name });
    if (!library.layoutError) renaming = undefined;
  }

  const catalogIndex = $derived(buildCatalogIndex(library.catalog));
  const media = $derived(
    prepareExplorerMedia({
      catalog: library.catalog,
      catalogIndex,
      items: library.items,
      records: library.records
    })
  );
  const scopeAliases = $derived(new Map(Object.entries(library.explorerScope?.aliases ?? {})));
  const scopedMedia = $derived(
    scopeExplorerMedia(media, library.explorerScope?.hiddenIds ?? [], scopeAliases)
  );
  const libraryExplorer = $derived(
    prepareExplorer({
      media: scopedMedia,
      ownedEditionIds: library.ownedEditionIds,
      customDefinitions: library.customDefinitions,
      customValues: library.customValues,
      sharedMetadata: library.sharedMetadata
    })
  );
  const aliasedExplorer = $derived(
    applyExplorerFieldAliases(libraryExplorer, library.fieldPreferences)
  );
  const rollups = $derived(media.rollups);
  const seriesWithNonTvParts = $derived(media.nonTvSeries);
  const layoutBusy = $derived(library.layoutPending || library.layoutRetryable);

  const watching = $derived(
    library.items.flatMap((item) =>
      item.entry.format === 'movie' &&
      item.tracking.status === 'in-progress' &&
      item.tracking.progress.format === 'movie'
        ? [{ item, runtime: item.entry.metadata.runtime, minutes: item.tracking.progress.minutes }]
        : []
    )
  );
  const watchingSeries = $derived(
    media.groups.flatMap(({ root }) => {
      const rollup = rollups.get(root.id);
      return root.format === 'series' &&
        rollup?.status === 'in-progress' &&
        rollup.next &&
        identifiableNext(root, rollup.next)
        ? [
            {
              root,
              next: rollup.next,
              rollup,
              nextText: `Next: ${partLabel(rollup.next)} · ${rollup.next.title}`
            }
          ]
        : [];
    })
  );
  const queue = $derived(
    selectQueue(library.items).map((item) => ({ item, context: partContext(item.entry) }))
  );
  const views = $derived(
    library.records
      .flatMap((item) =>
        item.tracking.history.map((h, occurrence) => ({
          key: `${item.entry.id}:${h.started ?? ''}:${h.finished ?? ''}:${occurrence}`,
          item,
          context: partContext(item.entry),
          day: h.finished || h.started,
          finished: !!h.finished
        }))
      )
      .sort((a, b) => {
        const left = a.day ?? '';
        const right = b.day ?? '';
        return left < right ? 1 : left > right ? -1 : 0;
      })
  );

  function identifiableNext(series: SeriesEntry, next: EpisodeEntry) {
    const nextSeasonEntry = catalogIndex.byId.get(next.metadata.parentId);
    if (nextSeasonEntry?.format !== 'season') return false;
    const nextSeason = nextSeasonEntry.metadata.number;
    const seasons = catalogIndex.seasonsBySeries.get(series.id) ?? [];
    for (const season of seasons) {
      if (
        season.metadata.number === 0 ||
        season.metadata.number > nextSeason ||
        !isReleased(season.metadata.airDate)
      )
        continue;
      const episodes = catalogIndex.episodesBySeason.get(season.id) ?? [];
      const complete =
        (season.metadata.loadedEpisodeNumbers !== undefined
          ? seasonEpisodesLoaded(season, episodes)
          : !isTmdbSeason(season) && season.metadata.episodeCount !== undefined) &&
        (season.metadata.episodeCount === undefined ||
          episodes.length >= season.metadata.episodeCount);
      if (complete) continue;
      if (season.metadata.number !== nextSeason) return false;
      const numbers = new Set(episodes.map((episode) => episode.metadata.number));
      for (let number = 1; number <= next.metadata.number; number++) {
        if (!numbers.has(number)) return false;
      }
    }
    return true;
  }

  function displayStatus(item: LibraryEntry) {
    const rollup = rollups.get(item.entry.id);
    if (rollup?.status === 'caught-up') return 'Caught up';
    const value = rollup ? rollup.status : item.tracking.status;
    return value ? statusLabels(item.entry.format)[value] : '';
  }

  function partLabel(entry: CatalogEntry) {
    if (entry.format === 'season') return `Season ${entry.metadata.number}`;
    if (entry.format === 'episode') {
      const season = catalogIndex.byId.get(entry.metadata.parentId);
      return season?.format === 'season'
        ? `S${season.metadata.number}E${entry.metadata.number}`
        : `Episode ${entry.metadata.number}`;
    }
    return '';
  }

  function partContext(entry: CatalogEntry) {
    if (entry.format !== 'season' && entry.format !== 'episode') return '';
    const season =
      entry.format === 'season' ? entry : catalogIndex.byId.get(entry.metadata.parentId);
    if (season?.format !== 'season') return partLabel(entry);
    const series = catalogIndex.byId.get(season.metadata.parentId);
    return [series?.title, partLabel(entry)].filter(Boolean).join(' · ');
  }

  function isEditableEntry(entry: CatalogEntry) {
    return (
      entry.format === 'movie' ||
      entry.format === 'season' ||
      entry.format === 'episode' ||
      (entry.format === 'series' && !seriesWithNonTvParts.has(entry.id))
    );
  }
  function openSeriesGroup(root: SeriesEntry) {
    editorTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const tracked = library.itemFor(root.id);
    editingUntracked = tracked ? null : root;
    editing = tracked ?? null;
  }
  function openEditor(target: LibraryEntry | null, formatting?: ExplorerFormatting) {
    editorTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    editingFormatting = formatting;
    if (target && !library.itemFor(target.entry.id)) {
      if (target.entry.format === 'series') {
        openSeriesGroup(target.entry);
        return;
      }
      if (
        target.entry.format === 'movie' ||
        target.entry.format === 'season' ||
        target.entry.format === 'episode'
      ) {
        editingUntracked = target.entry;
        editing = null;
        return;
      }
    }
    editingUntracked = null;
    editing = target;
  }
  async function completeSeries(series: SeriesEntry) {
    if (library.pending) return;
    const existing = library.itemFor(series.id);
    const item = library.draftFor(series);
    const base = structuredClone(item.tracking);
    changeStatus(item, 'completed', today());
    await act(library.saveEntryTracking(series, item.tracking, { base, tracked: !!existing }));
  }
  function closeEditor() {
    editing = undefined;
    editingUntracked = null;
    editingFormatting = undefined;
    const trigger = editorTrigger;
    editorTrigger = null;
    void tick().then(() => {
      if (trigger?.isConnected) trigger.focus();
    });
  }

  async function act(action: Promise<unknown>) {
    message = '';
    try {
      await action;
    } catch (e) {
      message = (e as Error).message;
    }
  }
  async function sync() {
    if (library.syncing || library.pending) return;
    await act(library.retryableWrite ? library.retry() : library.refresh());
  }
  async function move(item: LibraryEntry, step: -1 | 1) {
    if (moving) return;
    moving = { id: item.entry.id, step };
    try {
      await act(library.moveQueue(item.entry.id, step));
    } finally {
      moving = undefined;
    }
  }
</script>

{#snippet historyLabel(view: (typeof views)[number])}
  <MediaPoster entry={view.item.entry} compact />
  <strong>{view.item.entry.title}</strong>
  {#if view.context}<span>{view.context}</span>{/if}
  <span>
    {view.finished ? (view.item.entry.format === 'movie' ? 'Watched' : 'Finished') : 'Started'}
  </span>
  <span>
    {view.day
      ? library.displayFormatting?.dateStyle
        ? formatEntryPreviewDate(view.day, library.displayFormatting)
        : view.day
      : 'Undated'}
  </span>
{/snippet}

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && explorerMenu) closeExplorerMenu();
  }}
  onclick={(e) => {
    if (explorerMenu && !explorerMenu.trigger.parentElement?.contains(e.target as Node)) {
      explorerMenu = undefined;
    }
  }}
/>

<header class="border-b border-border bg-card">
  <div class="wrap between min-h-[76px]">
    <div class="brand"><img src="/mark.svg" width="34" alt="" />mml</div>
    <nav aria-label="Library views">
      {#each tabs as [name, Icon] (name)}
        <Button
          variant="ghost"
          aria-current={tab === name ? 'page' : undefined}
          class={[
            'nav-tab h-auto rounded-lg px-4 py-2.5 text-sm font-semibold',
            tab === name
              ? 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
              : 'text-muted-foreground hover:bg-primary/10 hover:text-primary'
          ]}
          onclick={() => {
            tab = name;
          }}
        >
          <Icon size={18} />{name}
        </Button>
      {/each}
    </nav>
    <div class="line">
      <Button
        variant="ghost"
        size="icon"
        class="text-muted-foreground hover:text-foreground"
        aria-label="Refresh library"
        aria-busy={library.syncing}
        disabled={library.syncing || library.pending}
        onclick={async () => {
          refreshResult = undefined;
          await library.refresh();
          refreshResult = library.stale ? 'error' : 'success';
        }}
      >
        <RefreshIcon loading={library.syncing} result={refreshResult} size={17} />
      </Button>
      <span class="sr-only" role="status" aria-live="polite">
        {refreshResult === 'success'
          ? 'Library refreshed'
          : refreshResult === 'error'
            ? 'Library refresh failed'
            : ''}
      </span>
      <DropdownMenu.Root bind:open={userMenuOpen}>
        <DropdownMenu.Trigger aria-label="Account menu">
          {#snippet child({ props })}
            <button
              {...props}
              type="button"
              aria-label="Account menu"
              class="avatar inline-flex size-9 shrink-0 items-center justify-center rounded-full focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <Avatar.Root class="size-9">
                <Avatar.Fallback class="bg-[var(--accent-purple)] font-semibold text-background">
                  {user.name.slice(0, 1).toUpperCase()}
                </Avatar.Fallback>
              </Avatar.Root>
            </button>
          {/snippet}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content align="end" aria-label="Account menu" class="w-auto min-w-52">
          <DropdownMenu.Label class="grid gap-0.5 font-normal">
            <strong class="truncate text-sm font-semibold text-foreground">{user.name}</strong>
            <small class="truncate text-xs text-muted-foreground">{user.email}</small>
          </DropdownMenu.Label>
          <DropdownMenu.Separator />
          <DropdownMenu.Item onSelect={() => (accountOpen = true)}>
            <Settings size={15} />Account settings
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => (customSettingsOpen = true)}>
            <SlidersHorizontal size={15} />Custom fields
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => (fieldAvailabilityOpen = true)}>
            <Columns3 size={15} />Explorer fields
          </DropdownMenu.Item>
          {#if user.admin === true}
            <DropdownMenu.Item onSelect={() => (catalogManagementOpen = true)}>
              <LibraryBig size={15} />Manage Catalog
            </DropdownMenu.Item>
            <DropdownMenu.Item
              class={tab === 'Admin' ? 'bg-primary/10 text-primary' : ''}
              onSelect={() => {
                tab = 'Admin';
              }}
            >
              <Shield size={15} />Admin panel
            </DropdownMenu.Item>
          {/if}
        </DropdownMenu.Content>
      </DropdownMenu.Root>
    </div>
  </div>
</header>
<main class="wrap">
  {#if message}
    <Alert.Root variant="destructive" class="mb-4 flex items-center justify-between gap-3">
      <Alert.Description>{message}</Alert.Description>
      <Button variant="link" size="sm" class="h-auto p-0" onclick={() => (message = '')}>
        Dismiss
      </Button>
    </Alert.Root>
  {/if}
  {#if library.warning || library.stale}
    <Alert.Root
      variant="destructive"
      class="mb-4 flex flex-wrap items-center justify-between gap-3"
    >
      <Alert.Description>
        {#if library.stale}Data may be stale.
        {/if}{library.warning}
      </Alert.Description>
      {#if editing === undefined && editingUntracked === null}
        <Button
          variant="link"
          size="sm"
          class="h-auto p-0"
          aria-busy={library.syncing || library.pending}
          disabled={library.syncing || library.pending}
          onclick={sync}
        >
          {library.syncing || library.pending ? 'Retrying…' : 'Retry'}
        </Button>
      {/if}
    </Alert.Root>
  {/if}
  <div class="between mb-7">
    <h1>{tab === 'Library' ? 'My library' : tab === 'Admin' ? 'Admin panel' : tab}</h1>
    {#if tab !== 'Admin'}
      <Button size="lg" class="font-bold" onclick={() => openEditor(null)}>
        <Plus size={19} />Add
      </Button>
    {/if}
  </div>
  {#if tab === 'Admin' && user.admin === true}
    {#await import('./AdminPanel.svelte')}
      <p role="status">Loading admin panel…</p>
    {:then { default: AdminPanel }}
      <AdminPanel {library} onRevoked={() => (tab = 'Library')} />
    {:catch}
      <p role="alert">
        Could not load admin panel. <Button onclick={() => location.reload()}>Reload page</Button>
      </p>
    {/await}
  {:else if library.loading}
    <p class="line text-muted-foreground" role="status">
      <LoaderCircle class="motion-safe:animate-spin" size={18} />Loading library…
    </p>
  {:else if library.stale && !library.items.length && !library.catalog.length}
    <p>Could not load library. Retry when the instance is available.</p>
  {:else if tab === 'History'}
    {#if views.length}
      <DashboardList
        items={views}
        getKey={(view) => view.key}
        isFocusable={(view) => isEditableEntry(view.item.entry)}
        label="History"
      >
        {#snippet children(view)}
          {#if isEditableEntry(view.item.entry)}
            <button
              type="button"
              class="row transition-colors hover:bg-secondary/60"
              onclick={() => openEditor(view.item)}
            >
              {@render historyLabel(view)}
            </button>
          {:else}
            <div class="row">{@render historyLabel(view)}</div>
          {/if}
        {/snippet}
      </DashboardList>
    {:else}<p>Start watching a movie to record your first viewing.</p>{/if}
  {:else if tab === 'Queue'}
    {#if queue.length}
      <DashboardList items={queue} getKey={({ item }) => item.entry.id} label="Queue">
        {#snippet children({ item, context }, i)}
          {@render queueRow(item, context, i)}
        {/snippet}
      </DashboardList>
    {:else}<p>Set a movie’s status to Queued to plan what to watch next.</p>{/if}
  {:else if tab === 'Library' && !library.items.length}
    <section class="empty">
      <h2>Start your library</h2>
      <p>
        Save movies and TV for later, pick what to watch next and keep a record of every viewing.
      </p>
      <Button size="lg" class="font-bold" onclick={() => openEditor(null)}>
        <Plus size={18} />Add your first entry
      </Button>
    </section>
  {:else}
    {#if tab === 'Library' && (watching.length || watchingSeries.length)}
      <h2 class="mb-4">Continue watching</h2>
      <div class="watching">
        {#each watching as { item, runtime, minutes } (item.entry.id)}
          <button
            type="button"
            class="watching-card watching-movie w-[min(340px,88%)] min-w-0 shrink-0 grow-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground transition-colors hover:border-input hover:bg-secondary/50"
            onclick={() => openEditor(item)}
          >
            <MediaPoster entry={item.entry} compact />
            <div class="min-w-0 grow">
              <h3 class="truncate">{item.entry.title}</h3>
              <p class="truncate">{minutes}{runtime ? ' / ' + runtime : ''} min</p>
              {#if runtime}
                <div class="watching-progress">
                  <progress value={minutes} max={runtime} class="sr-only"></progress>
                  <span
                    class="watching-progress-fill"
                    aria-hidden="true"
                    style:transform={`scaleX(${Math.min(1, Math.max(0, minutes / runtime))})`}
                  ></span>
                </div>
              {/if}
            </div>
            <Play size={19} class="shrink-0 text-muted-foreground" />
          </button>
        {/each}
        {#each watchingSeries as { root, next, rollup, nextText } (root.id)}
          <Card.Root
            class="watching-card watching-series w-[min(340px,88%)] min-w-0 shrink-0 grow-0 gap-0 overflow-hidden rounded-xl border border-border py-0 ring-0 transition-colors hover:border-input"
          >
            <button
              type="button"
              class="watching-main transition-colors hover:bg-secondary/50"
              onclick={() => openSeriesGroup(root)}
            >
              <MediaPoster entry={root} compact />
              <div class="min-w-0 grow">
                <h3 class="truncate">{root.title}</h3>
                {#key nextText}
                  <p class="watching-next truncate" title={nextText}>{nextText}</p>
                {/key}
                {#if rollup.total}
                  <div class="watching-progress">
                    <progress value={rollup.watched} max={rollup.total} class="sr-only"></progress>
                    <span
                      class="watching-progress-fill"
                      aria-hidden="true"
                      style:transform={`scaleX(${Math.min(1, Math.max(0, rollup.watched / rollup.total))})`}
                    ></span>
                  </div>
                {/if}
              </div>
            </button>
            <Button
              variant="ghost"
              class="watching-action h-auto rounded-none border-t border-border bg-white/[0.02] py-2.5 text-[13px] font-medium text-foreground hover:bg-secondary/60 hover:text-primary"
              disabled={library.pending}
              aria-busy={library.pending}
              onclick={() => act(library.setEpisodeWatched(next.id, true))}
            >
              <Check size={15} />Mark watched
            </Button>
          </Card.Root>
        {/each}
      </div>
    {/if}
    {#snippet explorerView(controller: ExplorerController)}
      <MediaExplorer
        context={aliasedExplorer}
        {controller}
        {library}
        fieldPreferences={library.fieldPreferences}
        filterPresets={library.filterPresets}
        displayPresets={library.displayPresets}
        openPresets={(presetKind, mode, trigger, fallback) => {
          presetDialog = { controller, presetKind, mode, trigger, fallback };
        }}
        openFieldAvailability={() => (fieldAvailabilityOpen = true)}
        openAccountSettings={() => (accountOpen = true)}
        pending={library.pending}
        {seriesWithNonTvParts}
        {displayStatus}
        {partLabel}
        {partContext}
        {isEditableEntry}
        {identifiableNext}
        openEditor={(target) => openEditor(target, controller.working.display.formatting)}
        draftFor={(entry) => library.draftFor(entry)}
        {completeSeries}
      />
    {/snippet}
    {#if tab === 'Library'}
      {#if library.layoutPending}
        <p class="mb-3 text-sm text-muted-foreground" role="status">Saving Explorers…</p>
      {/if}
      {#if library.layoutError}
        <Alert.Root
          variant="destructive"
          class="mb-4 flex flex-wrap items-center justify-between gap-3"
        >
          <Alert.Description>{library.layoutError}</Alert.Description>
          {#if library.layoutRetryable}
            <Button
              variant="secondary"
              size="sm"
              disabled={library.layoutPending}
              onclick={() => void library.retryExplorerLayout()}
            >
              Retry Explorers
            </Button>
          {/if}
        </Alert.Root>
      {/if}
      {#each library.explorers as controller, index (controller.id)}
        <section aria-label={controller.name} class="mb-6">
          <div class="between mb-4">
            <div class="flex flex-wrap items-center gap-2.5">
              <h2>{controller.name}</h2>
              {#if controller.pendingAction === 'working'}
                <span
                  class="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground"
                  role="status"
                >
                  <LoaderCircle class="motion-safe:animate-spin" size={14} />
                  Saving view…
                </span>
              {:else if controller.statusMessage}
                <span
                  class="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground"
                  role="status"
                >
                  {controller.statusMessage}
                </span>
              {/if}
            </div>
            <div class="relative">
              <Button
                variant="secondary"
                size="icon-sm"
                aria-label={`${controller.name} options`}
                title="Explorer options"
                aria-haspopup="true"
                aria-expanded={explorerMenu?.id === controller.id}
                onclick={(event) => {
                  explorerMenu =
                    explorerMenu?.id === controller.id
                      ? undefined
                      : { id: controller.id, trigger: event.currentTarget };
                }}
              >
                <Ellipsis size={18} />
              </Button>
              {#if explorerMenu?.id === controller.id}
                <div
                  bind:this={explorerMenuEl}
                  role="group"
                  aria-label={`${controller.name} actions`}
                  class="absolute top-[calc(100%+0.5rem)] right-0 z-30 grid min-w-44 gap-0.5 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
                >
                  <Button
                    variant="ghost"
                    size="sm"
                    class="w-full justify-start px-2.5 font-normal text-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Rename ${controller.name}`}
                    disabled={layoutBusy}
                    onkeydown={explorerMenuKeydown}
                    onclick={() => {
                      closeExplorerMenu(false);
                      renaming = controller.id;
                      explorerName = controller.name;
                    }}
                  >
                    Rename
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    class="w-full justify-start px-2.5 font-normal text-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Move ${controller.name} up`}
                    disabled={layoutBusy || index === 0}
                    onkeydown={explorerMenuKeydown}
                    onclick={() => {
                      closeExplorerMenu();
                      moveExplorer(index, -1);
                    }}
                  >
                    Move up
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    class="w-full justify-start px-2.5 font-normal text-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Move ${controller.name} down`}
                    disabled={layoutBusy || index === library.explorers.length - 1}
                    onkeydown={explorerMenuKeydown}
                    onclick={() => {
                      closeExplorerMenu();
                      moveExplorer(index, 1);
                    }}
                  >
                    Move down
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    class="w-full justify-start px-2.5 font-normal text-foreground hover:bg-accent hover:text-accent-foreground"
                    aria-label={`Remove ${controller.name}`}
                    disabled={layoutBusy}
                    onkeydown={explorerMenuKeydown}
                    onclick={() => {
                      closeExplorerMenu(false);
                      void library.changeExplorerLayout({ kind: 'remove', id: controller.id });
                    }}
                  >
                    Remove
                  </Button>
                </div>
              {/if}
            </div>
          </div>
          {#if renaming === controller.id}
            <form
              class="mb-4 flex flex-wrap items-end gap-2"
              onsubmit={(event) => {
                event.preventDefault();
                void renameExplorer(controller.id);
              }}
            >
              <div class="grid min-w-0 flex-1 gap-1.5">
                <Label for={`${idPrefix}-rename-${controller.id}`}>Explorer name</Label>
                <Input
                  id={`${idPrefix}-rename-${controller.id}`}
                  class="bg-card"
                  required
                  maxlength={120}
                  bind:value={explorerName}
                />
              </div>
              <Button
                type="submit"
                variant="secondary"
                disabled={layoutBusy || !explorerName.trim()}
              >
                Rename
              </Button>
              <Button variant="outline" onclick={() => (renaming = undefined)}>Cancel</Button>
            </form>
          {/if}
          {@render explorerView(controller)}
        </section>
      {/each}
      <Button variant="secondary" disabled={layoutBusy} onclick={() => void library.addExplorer()}>
        <Plus size={16} />Add Explorer
      </Button>
    {/if}
  {/if}
</main>

{#snippet queueRow(item: LibraryEntry, context: string, i: number)}
  <div class="row">
    <span>{i + 1}</span>
    {#if isEditableEntry(item.entry)}
      <button
        type="button"
        class="flex min-w-0 grow items-center justify-start gap-3 rounded-md py-1 text-left transition-colors hover:text-primary"
        onclick={() => openEditor(item)}
      >
        <MediaPoster entry={item.entry} compact />
        <strong>{item.entry.title}</strong>
        {#if context}<span>{context}</span>{/if}
      </button>
    {:else}
      <div class="line min-w-0 grow">
        <MediaPoster entry={item.entry} compact />
        <strong>{item.entry.title}</strong>
        {#if context}<span>{context}</span>{/if}
      </div>
    {/if}
    <span>{priorities[item.tracking.priority]}</span>
    <Button
      variant="ghost"
      size="icon-sm"
      class="text-muted-foreground hover:text-foreground"
      aria-label={moving?.id === item.entry.id && moving.step === -1
        ? `Moving ${item.entry.title} up…`
        : `Move ${item.entry.title} up`}
      aria-busy={moving?.id === item.entry.id && moving.step === -1}
      disabled={!!moving || i === 0}
      onclick={() => move(item, -1)}
    >
      {#if moving?.id === item.entry.id && moving.step === -1}
        <LoaderCircle class="motion-safe:animate-spin" size={18} />
      {:else}
        <ChevronUp size={18} />
      {/if}
    </Button>
    <Button
      variant="ghost"
      size="icon-sm"
      class="text-muted-foreground hover:text-foreground"
      aria-label={moving?.id === item.entry.id && moving.step === 1
        ? `Moving ${item.entry.title} down…`
        : `Move ${item.entry.title} down`}
      aria-busy={moving?.id === item.entry.id && moving.step === 1}
      disabled={!!moving || i === queue.length - 1}
      onclick={() => move(item, 1)}
    >
      {#if moving?.id === item.entry.id && moving.step === 1}
        <LoaderCircle class="motion-safe:animate-spin" size={18} />
      {:else}
        <ChevronDown size={18} />
      {/if}
    </Button>
  </div>
{/snippet}

{#if user.admin === true}
  <CatalogManagement bind:open={catalogManagementOpen} {library} />
{/if}

{#if presetDialog}
  <ExplorerPresets
    {library}
    context={aliasedExplorer}
    controller={presetDialog.controller}
    presetKind={presetDialog.presetKind}
    initial={presetDialog.mode}
    close={() => {
      const target = presetDialog?.trigger.isConnected
        ? presetDialog.trigger
        : presetDialog?.fallback;
      presetDialog = undefined;
      target?.focus();
    }}
  />
{/if}
{#if editing !== undefined || editingUntracked !== null}
  {#await import('./Editor.svelte')}
    <p role="status">Loading editor… <Button onclick={closeEditor}>Cancel</Button></p>
  {:then { default: Editor }}
    <Editor
      {library}
      administrator={user.admin === true}
      initial={editing ?? null}
      untracked={editingUntracked}
      formatting={mergeExplorerFormatting(library.displayFormatting, editingFormatting)}
      close={closeEditor}
      openCustomFields={() => (customSettingsOpen = true)}
      customFieldsOpen={customSettingsOpen}
    />
  {:catch}
    <p role="alert">
      Could not load editor. <Button onclick={() => location.reload()}>Reload page</Button>
      <Button onclick={closeEditor}>Cancel</Button>
    </p>
  {/await}
{/if}
{#snippet customFieldsLoading(failed: boolean)}
  <Dialog.Root
    open={true}
    onOpenChange={(open) => {
      if (!open) customSettingsOpen = false;
    }}
  >
    <Dialog.Content showCloseButton={false}>
      <Dialog.Header>
        <Dialog.Title>Custom fields</Dialog.Title>
        <Dialog.Description>
          {failed ? 'Could not load custom fields.' : 'Loading custom fields…'}
        </Dialog.Description>
      </Dialog.Header>
      {#if failed}<Button onclick={() => location.reload()}>Reload page</Button>{/if}
      <Button onclick={() => (customSettingsOpen = false)}>Cancel</Button>
    </Dialog.Content>
  </Dialog.Root>
{/snippet}
{#if customSettingsOpen}
  {#await import('./CustomFieldSettings.svelte')}
    {@render customFieldsLoading(false)}
  {:then { default: CustomFieldSettings }}
    <CustomFieldSettings {library} close={() => (customSettingsOpen = false)} />
  {:catch}
    {@render customFieldsLoading(true)}
  {/await}
{/if}
{#if fieldAvailabilityOpen}
  <ExplorerFields
    bind:open={fieldAvailabilityOpen}
    fields={libraryExplorer.fields}
    preferences={library.fieldPreferences}
  />
{/if}
{#if accountOpen}
  {#await import('./AccountDialog.svelte')}
    <p role="status">
      Loading account settings… <Button onclick={() => (accountOpen = false)}>Cancel</Button>
    </p>
  {:then { default: AccountDialog }}
    <AccountDialog bind:open={accountOpen} {session} {user} {library} />
  {:catch}
    <p role="alert">
      Could not load account settings. <Button onclick={() => location.reload()}>
        Reload page
      </Button>
      <Button onclick={() => (accountOpen = false)}>Cancel</Button>
    </p>
  {/await}
{/if}

<style>
  .wrap {
    width: min(1160px, 92%);
    margin: auto;
  }
  nav {
    display: flex;
    gap: 5px;
  }
  main.wrap {
    padding: 44px 0 100px;
  }
  .empty {
    border-radius: 18px;
    padding: clamp(28px, 6vw, 90px);
    background:
      linear-gradient(90deg, #21213ef7 0%, #21213ecc 35%, transparent 85%),
      url('/night.svg') right 49% / 81% auto no-repeat,
      #21213e;
  }
  .empty p {
    margin: 12px 0 28px;
    max-width: 320px;
    color: var(--foreground);
    font-size: 16px;
  }
  .empty h2 {
    font-size: 30px;
  }
  .row span {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted-foreground);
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
  .row strong {
    flex: 1;
    text-align: left;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .watching {
    display: flex;
    align-items: stretch;
    overflow-x: auto;
    gap: 14px;
    margin-bottom: 36px;
    padding-bottom: 4px;
  }
  .watching-card {
    flex: 0 0 min(340px, 88%);
    min-width: 0;
    border-radius: 12px;
    overflow: hidden;
  }
  .watching-movie,
  .watching-main {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 14px;
    padding: 14px;
    text-align: left;
  }
  .watching-series {
    display: flex;
    flex-direction: column;
  }
  .watching-main {
    width: 100%;
    flex: 1;
    border-radius: 0;
  }
  .watching-action {
    width: 100%;
    gap: 6px;
  }
  .watching-card p {
    margin-top: 4px;
    font-weight: 400;
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .watching-movie:focus-visible,
  .watching-card > :global(button:focus-visible) {
    outline-offset: -2px;
  }
  .watching-progress {
    display: block;
    width: 100%;
    height: 5px;
    margin-top: 8px;
    border-radius: 4px;
    overflow: hidden;
    background: var(--input);
  }
  .watching-progress-fill {
    display: block;
    width: 100%;
    height: 100%;
    border-radius: 4px;
    background: var(--primary);
    transform-origin: left center;
  }
  @media (prefers-reduced-motion: no-preference) {
    .watching-progress-fill {
      transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .watching-next {
      animation: watching-next-in 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }
  }
  @keyframes watching-next-in {
    from {
      opacity: 0;
      transform: translateY(2px);
    }
  }
  @media (max-width: 820px) {
    nav {
      position: fixed;
      z-index: 2;
      inset: auto 0 0;
      padding: 10px 4px calc(10px + env(safe-area-inset-bottom));
      background: var(--card);
      border-top: 1px solid var(--border);
    }
    nav :global(.nav-tab) {
      flex: 1;
      flex-direction: column;
      padding: 6px 0;
      font-size: 12px;
      gap: 4px;
    }
    .row {
      gap: 8px;
      padding: 10px 2px;
    }
    .empty {
      background-size: cover;
    }
    h1 {
      font-size: 26px;
    }
    main.wrap {
      padding-top: 26px;
    }
  }
</style>
