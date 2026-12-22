<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    LibraryBig,
    ListOrdered,
    History,
    Plus,
    X,
    ChevronUp,
    ChevronDown,
    RefreshCw,
    LoaderCircle,
    Download,
    LogOut,
    Film,
    Tv,
    Play,
    Check,
    Settings,
    Shield,
    SlidersHorizontal,
    Ellipsis
  } from '@lucide/svelte';
  import { authClient, loginProvider, type Session } from './auth-client';
  import type { CatalogEntry } from './catalog';
  import {
    isReleased,
    isTmdbSeason,
    seasonEpisodesLoaded,
    type EpisodeEntry,
    type SeriesEntry
  } from './tv';
  import { Library } from './library.svelte';
  import Administrators from './Administrators.svelte';
  import AdminPanel from './AdminPanel.svelte';
  import Editor from './Editor.svelte';
  import CustomFieldSettings from './CustomFieldSettings.svelte';
  import MediaExplorer from './MediaExplorer.svelte';
  import ExplorerPresets, { type PresetDialogMode } from './ExplorerPresets.svelte';
  import { prepareExplorer, type ExplorerPresetKind } from './explorer';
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
  import * as Dialog from './components/ui/dialog/index.js';
  import * as DropdownMenu from './components/ui/dropdown-menu/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { Separator } from './components/ui/separator/index.js';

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
  let accountOpen = $state(false);
  let customSettingsOpen = $state(false);
  let closeAccount = $state<HTMLButtonElement | null>(null);
  let userMenuOpen = $state(false);
  let explorerMenu = $state.raw<{ id: string; trigger: HTMLElement }>();
  let presetDialog = $state.raw<{
    controller: ExplorerController;
    presetKind: ExplorerPresetKind;
    mode: PresetDialogMode;
    trigger: HTMLButtonElement;
    fallback?: HTMLElement;
  }>();
  function closeExplorerMenu() {
    explorerMenu?.trigger.focus();
    explorerMenu = undefined;
  }
  let message = $state('');
  let accountError = $state('');
  let signingOut = $state(false);
  let linkingProvider = $state('');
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
  const explorer = $derived(
    prepareExplorer({
      catalog: library.catalog,
      items: library.items,
      records: library.records,
      ownedEditionIds: library.ownedEditionIds,
      customDefinitions: library.customDefinitions,
      customValues: library.customValues
    })
  );
  const libraryExplorer = $derived.by(() => {
    const hidden = new Set(library.explorerScope?.hiddenIds ?? []);
    const aliases = new Map(Object.entries(library.explorerScope?.aliases ?? {}));
    const visible = (id: string) => !hidden.has(id) && !hidden.has(aliases.get(id) ?? id);
    const catalog = library.catalog.filter((entry) => visible(entry.id));
    const permitted = new Set(catalog.map((entry) => entry.id));
    return prepareExplorer({
      catalog,
      items: library.items.filter((item) => visible(item.entry.id) && permitted.has(item.entry.id)),
      records: library.records.filter(
        (item) => visible(item.entry.id) && permitted.has(item.entry.id)
      ),
      aliases,
      ownedEditionIds: library.ownedEditionIds,
      customDefinitions: library.customDefinitions,
      customValues: library.customValues
    });
  });
  const rollups = $derived(explorer.rollups);
  const seriesWithNonTvParts = $derived(explorer.nonTvSeries);
  const watching = $derived(
    library.items.filter(
      (item) => item.entry.format === 'movie' && item.tracking.status === 'in-progress'
    )
  );
  const watchingSeries = $derived(
    explorer.groups.flatMap(({ root }) => {
      const rollup = rollups.get(root.id);
      return root.format === 'series' &&
        rollup?.status === 'in-progress' &&
        rollup.next &&
        identifiableNext(root, rollup.next)
        ? [{ root, next: rollup.next, rollup }]
        : [];
    })
  );
  const queue = $derived(selectQueue(library.items));
  const views = $derived(
    library.records
      .flatMap((item) =>
        item.tracking.history.map((h) => ({
          item,
          day: h.finished || h.started,
          finished: !!h.finished
        }))
      )
      .sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''))
  );
  const seasonNumbers = $derived(
    new Map(
      library.catalog
        .filter((entry) => entry.format === 'season')
        .map((entry) => [entry.id, entry.metadata.number] as const)
    )
  );

  function identifiableNext(series: SeriesEntry, next: EpisodeEntry) {
    const nextSeason = seasonNumbers.get(next.metadata.parentId);
    if (nextSeason === undefined) return false;
    return library.catalog.every((season) => {
      if (
        season.format !== 'season' ||
        season.metadata.parentId !== series.id ||
        season.metadata.number === 0 ||
        season.metadata.number > nextSeason ||
        !isReleased(season.metadata.airDate)
      )
        return true;
      const episodes = library.catalog.filter(
        (entry): entry is EpisodeEntry =>
          entry.format === 'episode' && entry.metadata.parentId === season.id
      );
      const complete =
        (season.metadata.loadedEpisodeNumbers !== undefined
          ? seasonEpisodesLoaded(season, episodes)
          : !isTmdbSeason(season) && season.metadata.episodeCount !== undefined) &&
        (season.metadata.episodeCount === undefined ||
          episodes.length >= season.metadata.episodeCount);
      if (complete) return true;
      if (season.metadata.number !== nextSeason) return false;
      const numbers = new Set(episodes.map((episode) => episode.metadata.number));
      for (let number = 1; number <= next.metadata.number; number++) {
        if (!numbers.has(number)) return false;
      }
      return true;
    });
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
      const season = seasonNumbers.get(entry.metadata.parentId);
      return season === undefined
        ? `Episode ${entry.metadata.number}`
        : `S${season}E${entry.metadata.number}`;
    }
    return '';
  }

  function partContext(entry: CatalogEntry) {
    if (entry.format !== 'season' && entry.format !== 'episode') return '';
    const season =
      entry.format === 'season'
        ? entry
        : library.catalog.find(
            (candidate) => candidate.id === entry.metadata.parentId && candidate.format === 'season'
          );
    if (!season || season.format !== 'season') return partLabel(entry);
    const series = library.catalog.find((candidate) => candidate.id === season.metadata.parentId);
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
    const tracked = library.itemFor(root.id);
    editingUntracked = tracked ? null : root;
    editing = tracked ?? null;
  }
  function openEditor(target: LibraryEntry | null) {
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
  function download() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(library.items, null, 2)], { type: 'application/json' })
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'mml-library.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function openAccount() {
    accountError = '';
    accountOpen = true;
  }
  async function linkProvider(provider: string) {
    if (linkingProvider || signingOut) return;
    accountError = '';
    linkingProvider = provider;
    try {
      await loginProvider(provider, true);
    } catch (e) {
      accountError = e instanceof Error ? e.message : 'Could not connect to provider.';
    } finally {
      linkingProvider = '';
    }
  }
  async function signOut() {
    if (signingOut || linkingProvider || library.pending) return;
    accountError = '';
    signingOut = true;
    try {
      const result = await authClient.signOut();
      if (result.error) throw new Error();
      await library.destroy().catch(() => {});
      location.replace('/');
    } catch {
      accountError = 'Connect to the server to sign out.';
    } finally {
      signingOut = false;
    }
  }
</script>

{#snippet poster(entry: CatalogEntry)}
  <div class="poster">
    {#if entry.poster}<img src={entry.poster} loading="lazy" alt="" />
    {:else if entry.format === 'series'}
      <Tv size={26} />
      <strong>{entry.title}</strong>
    {:else}<Film size={26} />
      {#if entry.format === 'movie'}<strong>{entry.title}</strong>{/if}
    {/if}
  </div>
{/snippet}

{#snippet historyLabel(view: (typeof views)[number])}
  {@render poster(view.item.entry)}<strong>
    {view.item.entry.title}
  </strong>{#if partContext(view.item.entry)}<span>{partContext(view.item.entry)}</span>{/if}<span>
    {view.finished ? (view.item.entry.format === 'movie' ? 'Watched' : 'Finished') : 'Started'}
  </span><span>{view.day ?? 'Undated'}</span>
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
        onclick={() => void act(library.refresh())}
      >
        <RefreshCw class={library.syncing ? 'motion-safe:animate-spin' : ''} size={17} />
      </Button>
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
                <Avatar.Fallback class="bg-[#cba6f7] font-semibold text-background">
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
          <DropdownMenu.Item onSelect={openAccount}>
            <Settings size={15} />Account settings
          </DropdownMenu.Item>
          <DropdownMenu.Item onSelect={() => (customSettingsOpen = true)}>
            <SlidersHorizontal size={15} />Custom fields
          </DropdownMenu.Item>
          {#if user.admin === true}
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
    <AdminPanel {library} onRevoked={() => (tab = 'Library')} />
  {:else if library.loading}
    <p class="line text-muted-foreground" role="status">
      <LoaderCircle class="motion-safe:animate-spin" size={18} />Loading library…
    </p>
  {:else if library.stale && !library.items.length && !library.catalog.length}
    <p>Could not load library. Retry when the instance is available.</p>
  {:else if tab === 'History'}
    {#each views as view, i (`${view.item.entry.id}-${i}`)}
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
    {:else}<p>Start watching a movie to record your first viewing.</p>{/each}
  {:else if tab === 'Queue'}
    {#each queue as item, i (item.entry.id)}
      {@const moveUp = moving?.id === item.entry.id && moving.step === -1}
      {@const moveDown = moving?.id === item.entry.id && moving.step === 1}
      <div class="row">
        <span>{i + 1}</span>
        {#if isEditableEntry(item.entry)}
          <button
            type="button"
            class="flex min-w-0 grow items-center justify-start gap-3 rounded-md py-1 text-left transition-colors hover:text-primary"
            onclick={() => openEditor(item)}
          >
            {@render poster(item.entry)}<strong>
              {item.entry.title}
            </strong>{#if partContext(item.entry)}<span>{partContext(item.entry)}</span>{/if}
          </button>
        {:else}
          <div class="line min-w-0 grow">
            {@render poster(item.entry)}<strong>
              {item.entry.title}
            </strong>{#if partContext(item.entry)}<span>{partContext(item.entry)}</span>{/if}
          </div>
        {/if}
        <span>{priorities[item.tracking.priority]}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-foreground"
          aria-label={moveUp ? `Moving ${item.entry.title} up…` : `Move ${item.entry.title} up`}
          aria-busy={moveUp}
          disabled={!!moving || i === 0}
          onclick={() => move(item, -1)}
        >
          {#if moveUp}<LoaderCircle class="motion-safe:animate-spin" size={18} />
          {:else}<ChevronUp size={18} />{/if}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          class="text-muted-foreground hover:text-foreground"
          aria-label={moveDown
            ? `Moving ${item.entry.title} down…`
            : `Move ${item.entry.title} down`}
          aria-busy={moveDown}
          disabled={!!moving || i === queue.length - 1}
          onclick={() => move(item, 1)}
        >
          {#if moveDown}<LoaderCircle class="motion-safe:animate-spin" size={18} />
          {:else}<ChevronDown size={18} />{/if}
        </Button>
      </div>
    {:else}<p>Set a movie’s status to Queued to plan what to watch next.</p>{/each}
  {:else if tab === 'Library' && !library.items.length && !library.catalog.length}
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
        {#each watching as item (item.entry.id)}
          {#if item.entry.format === 'movie' && item.tracking.progress.format === 'movie'}
            {@const runtime = item.entry.metadata.runtime}
            {@const minutes = item.tracking.progress.minutes}
            <button
              type="button"
              class="watching-card watching-movie border border-border bg-card text-card-foreground transition-colors hover:border-input hover:bg-secondary/50"
              onclick={() => openEditor(item)}
            >
              {@render poster(item.entry)}
              <div class="min-w-0 grow">
                <h3 class="truncate">{item.entry.title}</h3>
                <p>{minutes}{runtime ? ' / ' + runtime : ''} min</p>
                {#if runtime}<progress value={minutes} max={runtime}></progress>{/if}
              </div>
              <Play size={19} class="shrink-0 text-muted-foreground" />
            </button>
          {/if}
        {/each}
        {#each watchingSeries as { root, next, rollup } (root.id)}
          {@const nextText = `Next: ${partLabel(next)} · ${next.title}`}
          <Card.Root
            class="watching-card watching-series gap-0 border border-border py-0 ring-0 transition-colors hover:border-input"
          >
            <button
              type="button"
              class="watching-main transition-colors hover:bg-secondary/50"
              onclick={() => openSeriesGroup(root)}
            >
              {@render poster(root)}
              <div class="min-w-0 grow">
                <h3 class="truncate">{root.title}</h3>
                <p class="truncate" title={nextText}>{nextText}</p>
                {#if rollup.total}<progress value={rollup.watched} max={rollup.total}
                  ></progress>{/if}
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
        context={libraryExplorer}
        {controller}
        {library}
        fieldPreferences={library.fieldPreferences}
        filterPresets={library.filterPresets}
        displayPresets={library.displayPresets}
        openPresets={(presetKind, mode, trigger, fallback) => {
          presetDialog = { controller, presetKind, mode, trigger, fallback };
        }}
        pending={library.pending}
        {seriesWithNonTvParts}
        {displayStatus}
        {partLabel}
        {partContext}
        {isEditableEntry}
        {identifiableNext}
        {openEditor}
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
      {#snippet explorerAction(label: string, action: () => void, disabled: boolean, name = label)}
        <Button
          variant="ghost"
          size="sm"
          class="w-full justify-start px-2.5 font-normal text-foreground hover:bg-accent hover:text-accent-foreground"
          aria-label={name}
          {disabled}
          onclick={() => {
            closeExplorerMenu();
            action();
          }}
        >
          {label}
        </Button>
      {/snippet}
      {#each library.explorers as controller, index (controller.id)}
        {@const layoutBusy = library.layoutPending || library.layoutRetryable}
        {@const expanded = explorerMenu?.id === controller.id}
        {@const renameInputId = `${idPrefix}-rename-${controller.id}`}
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
                aria-expanded={expanded}
                onclick={(event) => {
                  explorerMenu = expanded
                    ? undefined
                    : { id: controller.id, trigger: event.currentTarget };
                }}
              >
                <Ellipsis size={18} />
              </Button>
              {#if expanded}
                <div
                  class="absolute top-[calc(100%+0.5rem)] right-0 z-30 grid min-w-44 gap-0.5 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
                >
                  {@render explorerAction(
                    'Rename',
                    () => {
                      renaming = controller.id;
                      explorerName = controller.name;
                    },
                    layoutBusy,
                    `Rename ${controller.name}`
                  )}
                  {@render explorerAction(
                    'Move up',
                    () => moveExplorer(index, -1),
                    layoutBusy || index === 0,
                    `Move ${controller.name} up`
                  )}
                  {@render explorerAction(
                    'Move down',
                    () => moveExplorer(index, 1),
                    layoutBusy || index === library.explorers.length - 1,
                    `Move ${controller.name} down`
                  )}
                  {@render explorerAction(
                    'Remove',
                    () => void library.changeExplorerLayout({ kind: 'remove', id: controller.id }),
                    layoutBusy,
                    `Remove ${controller.name}`
                  )}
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
                <Label for={renameInputId}>Explorer name</Label>
                <Input
                  id={renameInputId}
                  class="bg-card"
                  required
                  maxlength={120}
                  bind:value={explorerName}
                />
              </div>
              <Button
                type="submit"
                variant="secondary"
                disabled={library.layoutPending || library.layoutRetryable || !explorerName.trim()}
              >
                Rename
              </Button>
              <Button variant="outline" onclick={() => (renaming = undefined)}>Cancel</Button>
            </form>
          {/if}
          {@render explorerView(controller)}
        </section>
      {/each}
      <Button
        variant="secondary"
        disabled={library.layoutPending || library.layoutRetryable}
        onclick={() => void library.addExplorer()}
      >
        <Plus size={16} />Add Explorer
      </Button>
    {/if}
  {/if}
</main>
{#if presetDialog}
  <ExplorerPresets
    {library}
    context={libraryExplorer}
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
{#if editing !== undefined || editingUntracked !== null}<Editor
    {library}
    initial={editing ?? null}
    untracked={editingUntracked}
    close={closeEditor}
    openCustomFields={() => (customSettingsOpen = true)}
    customFieldsOpen={customSettingsOpen}
  />{/if}
{#if customSettingsOpen}
  <CustomFieldSettings {library} close={() => (customSettingsOpen = false)} />
{/if}
<Dialog.Root
  bind:open={accountOpen}
  onOpenChange={(next) => {
    if (!next) accountError = '';
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[92dvh] gap-4 overflow-y-auto sm:max-w-[520px]"
  >
    <Dialog.Header class="flex flex-row items-start justify-between gap-3 space-y-0">
      <div class="grid min-w-0 gap-1">
        <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
          Account settings
        </Dialog.Title>
        <Dialog.Description class="truncate text-sm font-medium text-foreground">
          {user.name}
        </Dialog.Description>
        <p class="truncate text-xs text-muted-foreground">{user.email}</p>
      </div>
      <Button
        bind:ref={closeAccount}
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        onclick={() => {
          accountOpen = false;
          accountError = '';
        }}
        aria-label="Close"
      >
        <X size={20} />
      </Button>
    </Dialog.Header>
    {#if user.admin === true}
      {#key user.id}
        <Administrators
          {library}
          userId={user.id}
          visible={true}
          disabled={signingOut || !!linkingProvider}
          focusAccount={() => closeAccount?.focus()}
        />
      {/key}
    {/if}
    {#if session.providers.length}
      <div class="grid gap-2">
        {#each session.providers as provider (provider.id)}
          <Button
            variant="secondary"
            class="w-full"
            aria-busy={linkingProvider === provider.id}
            disabled={!!linkingProvider || signingOut || session.linked.includes(provider.id)}
            onclick={() => linkProvider(provider.id)}
          >
            {#if linkingProvider === provider.id}
              <LoaderCircle class="motion-safe:animate-spin" size={16} />{provider.name} · Linking…
            {:else}
              {provider.name} · {session.linked.includes(provider.id) ? 'Linked' : 'Link account'}
            {/if}
          </Button>
        {/each}
      </div>
    {/if}
    <Separator />
    <div class="between">
      <Button variant="secondary" disabled={library.loading} onclick={download}>
        <Download size={16} />Export JSON
      </Button>
      <Button
        variant="link"
        class="h-auto px-1"
        aria-busy={signingOut}
        disabled={signingOut || !!linkingProvider || library.pending}
        onclick={() => signOut()}
      >
        {#if signingOut}<LoaderCircle class="motion-safe:animate-spin" size={16} />Signing out…
        {:else}<LogOut size={16} />Sign out{/if}
      </Button>
    </div>
    {#if accountError}
      <Alert.Root variant="destructive">
        <Alert.Description>{accountError}</Alert.Description>
      </Alert.Root>
    {/if}
    <small class="text-xs text-muted-foreground">
      This product uses the TMDB API but is not endorsed or certified by TMDB.
    </small>
  </Dialog.Content>
</Dialog.Root>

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
    border-radius: 10px;
  }
  .poster img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .poster strong {
    text-align: center;
    font: 800 19px/1.2 var(--display);
    padding: 0 10%;
    overflow-wrap: anywhere;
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
  .row .poster,
  .watching .poster {
    width: 46px;
    border-radius: 5px;
  }
  .row .poster strong,
  .watching .poster strong {
    display: none;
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
  progress {
    appearance: none;
    display: block;
    width: 100%;
    height: 5px;
    margin-top: 8px;
    border: 0;
    border-radius: 4px;
    overflow: hidden;
    background: var(--input);
  }
  progress::-webkit-progress-bar {
    background: var(--input);
  }
  progress::-webkit-progress-value {
    background: var(--primary);
  }
  progress::-moz-progress-bar {
    background: var(--primary);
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
