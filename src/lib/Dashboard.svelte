<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    LibraryBig,
    ListOrdered,
    Heart,
    History,
    Plus,
    Search,
    Star,
    X,
    ChevronUp,
    ChevronDown,
    LayoutGrid,
    List,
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
    SlidersHorizontal
  } from '@lucide/svelte';
  import { authClient, loginProvider, type Session } from './auth-client';
  import type { CatalogEntry } from './catalog';
  import {
    isReleased,
    isTmdbSeason,
    seasonEpisodesLoaded,
    seriesRollup,
    type EpisodeEntry,
    type SeriesEntry
  } from './tv';
  import { Library } from './library.svelte';
  import Administrators from './Administrators.svelte';
  import AdminPanel from './AdminPanel.svelte';
  import Editor from './Editor.svelte';
  import {
    changeStatus,
    genericStatusLabels,
    movieStatusLabels,
    priorities,
    selectQueue,
    statusLabels,
    today,
    type LibraryEntry
  } from './tracking';

  let { session, user }: { session: Session; user: NonNullable<Session['user']> } = $props();
  const library = new Library(untrack(() => user.id));
  onMount(() => library.start());
  const tabs = [
    ['Library', LibraryBig],
    ['Queue', ListOrdered],
    ['Favourites', Heart],
    ['History', History]
  ] as const;
  let tab = $state('Library');
  let query = $state('');
  let priority = $state('');
  let status = $state('');
  let format = $state('');
  let tag = $state('');
  let sort = $state('Recent');
  let filters = $state(false);
  let grid = $state(true);
  let editing = $state.raw<LibraryEntry | null | undefined>();
  let editingUntracked = $state.raw<SeriesEntry | null>(null);
  let account: HTMLDialogElement;
  let closeAccount: HTMLButtonElement;
  let userMenuOpen = $state(false);
  let userMenuEl: HTMLDivElement | undefined;
  let message = $state('');
  let accountError = $state('');
  let signingOut = $state(false);
  let linkingProvider = $state('');
  let moving = $state.raw<{ id: string; step: -1 | 1 }>();
  const watching = $derived(
    library.items.filter(
      (item) => item.entry.format === 'movie' && item.tracking.status === 'in-progress'
    )
  );
  const watchingSeries = $derived(
    library.groups.flatMap(({ root }) => {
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
  const favourites = $derived(library.items.filter((item) => item.tracking.favourite));
  const views = $derived(
    library.items
      .flatMap((item) =>
        item.tracking.history.map((h) => ({
          item,
          day: h.finished || h.started,
          finished: !!h.finished
        }))
      )
      .sort((a, b) => (b.day ?? '').localeCompare(a.day ?? ''))
  );
  const allTags = $derived(
    [...new Set(library.items.flatMap((item) => item.tracking.tags))].sort()
  );
  const source = $derived(tab === 'Favourites' ? favourites : library.items);
  const hasNonMovies = $derived(source.some(({ entry }) => entry.format !== 'movie'));
  const term = $derived(query.trim().toLowerCase());
  const filtering = $derived(!!(term || status || priority || tag));
  const rollups = $derived.by(() => {
    const result = new Map<string, ReturnType<typeof seriesRollup>>();
    for (const { root } of library.groups) {
      if (root.format === 'series' && !seriesWithNonTvParts.has(root.id)) {
        result.set(root.id, seriesRollup(root, library.catalog, library.items));
      }
    }
    return result;
  });
  const filtered = $derived.by(() => {
    const caughtUpChildren = new Set<string>();
    if (tab === 'Library' && status === 'caught-up') {
      for (const { root, items } of library.groups) {
        if (
          root.format === 'series' &&
          rollups.get(root.id)?.status === 'caught-up' &&
          !library.itemFor(root.id)
        ) {
          for (const item of items) caughtUpChildren.add(item.entry.id);
        }
      }
    }
    const rows = source.filter(
      (item) =>
        (!format ||
          (format === 'movie'
            ? item.entry.format === 'movie'
            : item.entry.format === 'season' ||
              item.entry.format === 'episode' ||
              item.entry.format === 'series')) &&
        (!status ||
          (rollups.get(item.entry.id)?.status ?? item.tracking.status) === status ||
          caughtUpChildren.has(item.entry.id)) &&
        (!priority || item.tracking.priority === priority) &&
        (!tag || item.tracking.tags.includes(tag)) &&
        item.entry.title.toLowerCase().includes(term)
    );
    if (sort === 'Title') rows.sort((a, b) => a.entry.title.localeCompare(b.entry.title));
    if (sort === 'Rating') rows.sort((a, b) => (b.tracking.rating ?? 0) - (a.tracking.rating ?? 0));
    if (sort === 'Priority')
      rows.sort(
        (a, b) =>
          Object.keys(priorities).indexOf(a.tracking.priority) -
          Object.keys(priorities).indexOf(b.tracking.priority)
      );
    return rows;
  });
  const groups = $derived(library.group(filtered));
  function expandsTvParts(root: CatalogEntry, items: readonly LibraryEntry[]): boolean {
    return (
      filtering &&
      (status !== 'caught-up' || Boolean(term || priority || tag)) &&
      items.some(
        ({ entry }) =>
          entry.format !== root.format && (entry.format === 'season' || entry.format === 'episode')
      )
    );
  }
  const visibleCount = $derived(
    tab === 'Library'
      ? groups.reduce(
          (count, { root, items }) => count + (expandsTvParts(root, items) ? items.length : 1),
          0
        )
      : filtered.length
  );
  const seriesWithNonTvParts = $derived.by(() => {
    const ids = new Set<string>();
    for (const entry of library.catalog) {
      if (entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue') {
        ids.add(entry.metadata.parentId);
      }
    }
    return ids;
  });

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
    if (target?.entry.format === 'series' && !library.itemFor(target.entry.id)) {
      openSeriesGroup(target.entry);
      return;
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

  function reset() {
    query = priority = status = format = tag = '';
    filters = false;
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
    account.showModal();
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

{#snippet itemLabel(item: LibraryEntry, title = item.entry.title, part = '')}
  <div class="grow min-w-0">
    <h3 class={part ? 'wrap-anywhere' : 'truncate'}>{title}</h3>
    <p>
      {#if part}{part} ·
      {/if}
      {#if item.entry.format === 'series' && !seriesWithNonTvParts.has(item.entry.id)}TV ·
      {/if}{item.entry.year ? item.entry.year + ' · ' : ''}{displayStatus(item)}
    </p>
    {#if item.entry.format === 'series' && rollups.has(item.entry.id)}
      {@const rollup = rollups.get(item.entry.id)!}
      <p>
        {rollup.watched} / {rollup.total} episodes watched{rollup.complete
          ? ''
          : ' · Incomplete episode data'}
      </p>
      {#if rollup.next && identifiableNext(item.entry, rollup.next)}<p>
          Next: {partLabel(rollup.next)} · {rollup.next.title}
        </p>{/if}
    {/if}
  </div>
  {#if item.tracking.favourite || item.tracking.rating}
    <div class="marks">
      {#if item.tracking.favourite}<Heart size={15} fill="var(--red)" color="var(--red)" />{/if}
      {#if item.tracking.rating}<Star size={14} color="#f9e2af" fill="#f9e2af" />{item.tracking
          .rating}{/if}
    </div>
  {/if}
{/snippet}

{#snippet itemCard(item: LibraryEntry)}
  {#if isEditableEntry(item.entry)}
    <button class:row={!grid} class:card={grid} onclick={() => openEditor(item)}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </button>
  {:else}
    <div class:row={!grid} class:card={grid}>
      {@render poster(item.entry)}
      {@render itemLabel(item)}
    </div>
  {/if}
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
    if (e.key === 'Escape' && userMenuOpen) userMenuOpen = false;
  }}
  onclick={(e) => {
    if (userMenuOpen && userMenuEl && !userMenuEl.contains(e.target as Node)) {
      userMenuOpen = false;
    }
  }}
/>

<header>
  <div class="wrap between">
    <div class="brand"><img src="/mark.svg" width="34" alt="" />mml</div>
    <nav aria-label="Library views">
      {#each tabs as [name, Icon] (name)}
        <button
          class:active={tab === name}
          onclick={() => {
            tab = name;
            reset();
          }}
        >
          <Icon size={18} />{name}
        </button>
      {/each}
    </nav>
    <div class="line">
      <button
        class="icon"
        aria-label="Refresh library"
        aria-busy={library.syncing}
        disabled={library.syncing || library.pending}
        onclick={() => void act(library.refresh())}
      >
        <RefreshCw class={library.syncing ? 'motion-safe:animate-spin' : ''} size={17} />
      </button>
      <div class="user-menu" bind:this={userMenuEl}>
        <button
          class="avatar"
          aria-label="Account menu"
          aria-haspopup="menu"
          aria-expanded={userMenuOpen}
          onclick={() => (userMenuOpen = !userMenuOpen)}
        >
          {user.name.slice(0, 1).toUpperCase()}
        </button>
        {#if userMenuOpen}
          <div class="dropdown" role="menu" aria-label="Account menu">
            <div class="dropdown-header">
              <strong class="truncate">{user.name}</strong>
              <small class="truncate">{user.email}</small>
            </div>
            <button
              type="button"
              role="menuitem"
              class="dropdown-item"
              onclick={() => {
                userMenuOpen = false;
                openAccount();
              }}
            >
              <Settings size={15} />Account settings
            </button>
            {#if user.admin === true}
              <button
                type="button"
                role="menuitem"
                class={['dropdown-item', { active: tab === 'Admin' }]}
                onclick={() => {
                  userMenuOpen = false;
                  tab = 'Admin';
                  reset();
                }}
              >
                <Shield size={15} />Admin panel
              </button>
            {/if}
          </div>
        {/if}
      </div>
    </div>
  </div>
</header>
<main class="wrap">
  {#if message}<p role="alert" class="mb-4">
      {message} <button class="link" onclick={() => (message = '')}>Dismiss</button>
    </p>{/if}
  {#if library.warning || library.stale}<p role="alert" class="mb-4">
      {#if library.stale}Data may be stale.
      {/if}{library.warning}
      {#if editing === undefined && editingUntracked === null}
        <button
          class="link"
          aria-busy={library.syncing || library.pending}
          disabled={library.syncing || library.pending}
          onclick={sync}
        >
          {library.syncing || library.pending ? 'Retrying…' : 'Retry'}
        </button>
      {/if}
    </p>{/if}
  <div class="between mb-7">
    <h1>{tab === 'Library' ? 'My library' : tab === 'Admin' ? 'Admin panel' : tab}</h1>
    {#if tab !== 'Admin'}
      <button class="primary" onclick={() => openEditor(null)}><Plus size={19} />Add</button>
    {/if}
  </div>
  {#if tab === 'Admin' && user.admin === true}
    <AdminPanel {library} onRevoked={() => (tab = 'Library')} />
  {:else if library.loading}
    <p class="line" role="status">
      <LoaderCircle class="motion-safe:animate-spin" size={18} />Loading library…
    </p>
  {:else if library.stale && !library.items.length && !library.catalog.length}
    <p>Could not load library. Retry when the instance is available.</p>
  {:else if tab === 'Library' && !library.items.length}
    <section class="empty">
      <h2>Start your library</h2>
      <p>
        Save movies and TV for later, pick what to watch next and keep a record of every viewing.
      </p>
      <button class="primary" onclick={() => openEditor(null)}>
        <Plus size={18} />Add your first entry
      </button>
    </section>
  {:else if tab === 'History'}
    {#each views as view, i (`${view.item.entry.id}-${i}`)}
      {#if isEditableEntry(view.item.entry)}
        <button class="row" onclick={() => openEditor(view.item)}>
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
          <button class="grow min-w-0 justify-start!" onclick={() => openEditor(item)}>
            {@render poster(item.entry)}<strong>
              {item.entry.title}
            </strong>{#if partContext(item.entry)}<span>{partContext(item.entry)}</span>{/if}
          </button>
        {:else}
          <div class="line grow min-w-0">
            {@render poster(item.entry)}<strong>
              {item.entry.title}
            </strong>{#if partContext(item.entry)}<span>{partContext(item.entry)}</span>{/if}
          </div>
        {/if}
        <span>{priorities[item.tracking.priority]}</span>
        <button
          class="icon"
          aria-label={moveUp ? `Moving ${item.entry.title} up…` : `Move ${item.entry.title} up`}
          aria-busy={moveUp}
          disabled={!!moving || i === 0}
          onclick={() => move(item, -1)}
        >
          {#if moveUp}<LoaderCircle class="motion-safe:animate-spin" size={18} />
          {:else}<ChevronUp size={18} />{/if}
        </button>
        <button
          class="icon"
          aria-label={moveDown
            ? `Moving ${item.entry.title} down…`
            : `Move ${item.entry.title} down`}
          aria-busy={moveDown}
          disabled={!!moving || i === queue.length - 1}
          onclick={() => move(item, 1)}
        >
          {#if moveDown}<LoaderCircle class="motion-safe:animate-spin" size={18} />
          {:else}<ChevronDown size={18} />{/if}
        </button>
      </div>
    {:else}<p>Set a movie’s status to Queued to plan what to watch next.</p>{/each}
  {:else}
    {#if tab === 'Library' && (watching.length || watchingSeries.length)}
      <h2 class="mb-4">Continue watching</h2>
      <div class="watching">
        {#each watching as item (item.entry.id)}
          {#if item.entry.format === 'movie' && item.tracking.progress.format === 'movie'}
            {@const runtime = item.entry.metadata.runtime}
            {@const minutes = item.tracking.progress.minutes}
            <button class="watching-card watching-movie" onclick={() => openEditor(item)}>
              {@render poster(item.entry)}
              <div class="min-w-0 grow">
                <h3 class="truncate">{item.entry.title}</h3>
                <p>{minutes}{runtime ? ' / ' + runtime : ''} min</p>
                {#if runtime}<progress value={minutes} max={runtime}></progress>{/if}
              </div>
              <Play size={19} class="shrink-0 text-[var(--muted)]" />
            </button>
          {/if}
        {/each}
        {#each watchingSeries as { root, next, rollup } (root.id)}
          {@const nextText = `Next: ${partLabel(next)} · ${next.title}`}
          <div class="watching-card watching-series">
            <button class="watching-main" onclick={() => openSeriesGroup(root)}>
              {@render poster(root)}
              <div class="min-w-0 grow">
                <h3 class="truncate">{root.title}</h3>
                <p class="truncate" title={nextText}>{nextText}</p>
                {#if rollup.total}<progress value={rollup.watched} max={rollup.total}
                  ></progress>{/if}
              </div>
            </button>
            <button
              class="watching-action"
              disabled={library.pending}
              aria-busy={library.pending}
              onclick={() => act(library.setEpisodeWatched(next.id, true))}
            >
              <Check size={15} />Mark watched
            </button>
          </div>
        {/each}
      </div>
    {/if}
    <div class="toolbar">
      <label class="search">
        <Search size={17} /><input
          type="search"
          placeholder="Search library"
          aria-label="Search library"
          bind:value={query}
        />
      </label>
      <button
        class="secondary"
        class:selected={filters || status || format || priority || tag}
        onclick={() => (filters = !filters)}
      >
        <SlidersHorizontal size={16} />Filters
      </button>
      <select aria-label="Sort by" bind:value={sort}>
        {#each ['Recent', 'Rating', 'Priority', 'Title'] as key (key)}<option>{key}</option>{/each}
      </select>
      <button
        class="icon"
        aria-label={grid ? 'Show list' : 'Show grid'}
        onclick={() => (grid = !grid)}
      >
        {#if grid}<List size={20} />{:else}<LayoutGrid size={19} />{/if}
      </button>
    </div>
    {#if filters}
      <div class="toolbar">
        <select bind:value={format} aria-label="Filter by format">
          <option value="">All</option>
          <option value="movie">Movies</option>
          <option value="tv">TV</option>
        </select>
        <select bind:value={status} aria-label="Filter by status">
          <option value=""> All statuses </option>{#if hasNonMovies}<option value="caught-up">
              Caught up
            </option>{/if}{#each Object.entries(hasNonMovies ? genericStatusLabels : movieStatusLabels) as [id, text] (id)}<option
              value={id}
            >
              {text}
            </option>{/each}
        </select>
        <select bind:value={priority} aria-label="Filter by priority">
          <option value="">
            All priorities
          </option>{#each Object.entries(priorities) as [id, text] (id)}<option value={id}>
              {text}
            </option>{/each}
        </select>
        <select bind:value={tag} aria-label="Filter by tag">
          <option value="">All tags</option>{#each allTags as t (t)}<option>{t}</option>{/each}
        </select>
        <button class="link" onclick={reset}>Reset</button>
      </div>
    {/if}
    <p class="mb-4">
      {visibleCount}
      {hasNonMovies
        ? visibleCount === 1
          ? 'entry'
          : 'entries'
        : visibleCount === 1
          ? 'movie'
          : 'movies'}
    </p>
    <section class:cards={grid}>
      {#if !filtered.length}
        <p>{hasNonMovies ? 'No matching entries.' : 'No matching movies.'}</p>
      {:else if tab === 'Library'}
        {#each groups as { root, items } (root.id)}
          {#if expandsTvParts(root, items)}
            <div class="group">
              <h2 class="group-title">{root.title}</h2>
              {#each items as item (item.entry.id)}
                {#if isEditableEntry(item.entry)}
                  <button class="row" onclick={() => openEditor(item)}>
                    {@render itemLabel(item, item.entry.title, partLabel(item.entry))}
                  </button>
                {:else}
                  <div class="row">
                    {@render itemLabel(item)}
                  </div>
                {/if}
              {/each}
            </div>
          {:else if root.format === 'series' && !seriesWithNonTvParts.has(root.id)}
            {@const seriesItem = items.find(
              (item) => library.canonicalIdOf(item.entry.id) === root.id
            )}
            <div class="min-w-0">
              {@render itemCard(seriesItem ?? library.draftFor(root))}
              {#if rollups.get(root.id)?.allWatched && rollups.get(root.id)?.status !== 'completed'}
                <button
                  class={['secondary mt-2', { 'w-full': grid }]}
                  disabled={library.pending}
                  aria-busy={library.pending}
                  onclick={() => completeSeries(root)}
                >
                  Mark series completed
                </button>
              {/if}
            </div>
          {:else if items.length === 1 && items[0].entry.format === root.format && root.format !== 'series'}
            {@render itemCard(items[0])}
          {:else}
            <details class="group">
              <summary>{root.title}</summary>
              {#each items as item (item.entry.id)}
                <div class="row">
                  {@render itemLabel(
                    item,
                    item.entry.format !== root.format
                      ? item.entry.title
                      : root.format === 'season'
                        ? 'Season'
                        : 'Series'
                  )}
                </div>
              {/each}
            </details>
          {/if}
        {/each}
      {:else}
        {#each filtered as item (item.entry.id)}
          {#if partContext(item.entry)}
            <button class:row={!grid} class:card={grid} onclick={() => openEditor(item)}>
              {@render poster(item.entry)}
              {@render itemLabel(item, item.entry.title, partContext(item.entry))}
            </button>
          {:else}
            {@render itemCard(item)}
          {/if}
        {/each}
      {/if}
    </section>
  {/if}
</main>
{#if editing !== undefined || editingUntracked !== null}<Editor
    {library}
    initial={editing ?? null}
    untracked={editingUntracked}
    close={closeEditor}
  />{/if}
<dialog
  bind:this={account}
  onclose={() => {
    accountError = '';
  }}
  aria-label="Account settings"
>
  <div class="between mb-4">
    <h2>{user.name}</h2>
    <button
      bind:this={closeAccount}
      class="icon"
      onclick={() => account.close()}
      aria-label="Close"
    >
      <X size={20} />
    </button>
  </div>
  <p>{user.email}</p>
  {#if user.admin === true}
    {#key user.id}
      <Administrators
        {library}
        userId={user.id}
        visible={true}
        disabled={signingOut || !!linkingProvider}
        focusAccount={() => closeAccount.focus()}
      />
    {/key}
  {/if}
  {#each session.providers as provider (provider.id)}
    <button
      class="secondary mt-4 w-full"
      aria-busy={linkingProvider === provider.id}
      disabled={!!linkingProvider || signingOut || session.linked.includes(provider.id)}
      onclick={() => linkProvider(provider.id)}
    >
      {#if linkingProvider === provider.id}
        <LoaderCircle class="motion-safe:animate-spin" size={16} />{provider.name} · Linking…
      {:else}
        {provider.name} · {session.linked.includes(provider.id) ? 'Linked' : 'Link account'}
      {/if}
    </button>
  {/each}
  <div class="between my-6">
    <button class="secondary" disabled={library.loading} onclick={download}>
      <Download size={16} />Export JSON
    </button>
    <button
      class="link"
      aria-busy={signingOut}
      disabled={signingOut || !!linkingProvider || library.pending}
      onclick={() => signOut()}
    >
      {#if signingOut}<LoaderCircle class="motion-safe:animate-spin" size={16} />Signing out…
      {:else}<LogOut size={16} />Sign out{/if}
    </button>
  </div>
  {#if accountError}<p role="alert">{accountError}</p>{/if}
  <small>This product uses the TMDB API but is not endorsed or certified by TMDB.</small>
</dialog>

<style>
  .wrap {
    width: min(1160px, 92%);
    margin: auto;
  }
  header {
    border-bottom: 1px solid var(--line);
    background: var(--base);
  }
  header .wrap {
    min-height: 76px;
  }
  nav {
    display: flex;
    gap: 5px;
  }
  nav button {
    padding: 11px 16px;
    color: var(--muted);
  }
  nav button:hover,
  .active,
  .selected {
    color: var(--accent);
    background: #b4befe16;
  }
  .avatar {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    color: var(--panel);
    background: #cba6f7;
  }
  .user-menu {
    position: relative;
  }
  .dropdown {
    position: absolute;
    right: 0;
    top: calc(100% + 8px);
    min-width: 210px;
    padding: 6px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: 0 12px 28px #00000055;
    display: grid;
    gap: 2px;
    z-index: 30;
  }
  .dropdown-header {
    display: grid;
    padding: 8px 10px;
    border-bottom: 1px solid var(--line);
    margin-bottom: 4px;
  }
  .dropdown-item {
    width: 100%;
    justify-content: flex-start;
    padding: 9px 10px;
    border-radius: 8px;
    color: var(--text);
  }
  .dropdown-item:hover {
    background: var(--surface);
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
    color: var(--text);
    font-size: 16px;
  }
  .empty h2 {
    font-size: 30px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-bottom: 20px;
  }
  .toolbar select {
    width: auto;
  }
  .search {
    position: relative;
    margin-right: auto;
    width: min(380px, 100%);
  }
  .search :global(svg) {
    position: absolute;
    top: 13px;
    left: 14px;
    color: var(--muted);
  }
  .search input {
    padding-left: 42px;
  }
  .cards {
    display: grid;
    align-items: start;
    gap: 30px 20px;
    grid-template-columns: repeat(auto-fill, minmax(165px, 1fr));
  }
  .card {
    display: block;
    width: 100%;
    text-align: left;
    min-width: 0;
    position: relative;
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
  .card:hover .poster {
    outline: 2px solid var(--accent);
  }
  .card h3 {
    margin: 12px 0 4px;
  }
  .card p,
  .row p,
  .row span {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted);
  }
  .group {
    min-width: 0;
    align-self: start;
  }
  .group-title,
  .group summary {
    padding: 12px;
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  .group summary {
    cursor: pointer;
  }
  .marks {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .card .marks {
    position: absolute;
    top: 8px;
    right: 8px;
    background: #11111be8;
    border-radius: 6px;
    padding: 4px 7px;
    font-size: 12px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 16px;
    text-align: left;
    width: 100%;
    padding: 12px;
    border-bottom: 1px solid var(--line);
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
    background: var(--base);
    border: 1px solid var(--line);
    border-radius: 12px;
    overflow: hidden;
  }
  .watching-card:hover {
    border-color: #45475a;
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
    padding: 9px 14px;
    border-radius: 0;
    border-top: 1px solid var(--line);
    background: #ffffff05;
    color: var(--text);
    font-size: 13px;
    gap: 6px;
  }
  .watching-card p {
    margin-top: 4px;
    font-weight: 400;
    font-size: 13px;
    color: var(--muted);
  }
  .watching-movie:focus-visible,
  .watching-card > button:focus-visible {
    outline-offset: -2px;
  }
  .watching-card > button:enabled:active {
    translate: none;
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
    background: #45475a;
  }
  progress::-webkit-progress-bar {
    background: #45475a;
  }
  progress::-webkit-progress-value {
    background: var(--accent);
  }
  progress::-moz-progress-bar {
    background: var(--accent);
  }
  button.row:hover,
  .watching-movie:hover,
  .watching-main:hover {
    background: var(--surface);
  }
  .watching-action:hover:not(:disabled) {
    background: var(--surface);
    color: var(--accent);
  }
  @media (max-width: 820px) {
    nav {
      position: fixed;
      z-index: 2;
      inset: auto 0 0;
      padding: 10px 4px calc(10px + env(safe-area-inset-bottom));
      background: var(--base);
      border-top: 1px solid var(--line);
    }
    nav button {
      flex: 1;
      flex-direction: column;
      padding: 6px 0;
      font-size: 12px;
      gap: 4px;
    }
    .search {
      width: 100%;
    }
    .cards {
      grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
      gap: 22px 14px;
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
