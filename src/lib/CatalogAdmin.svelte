<script lang="ts">
  import { Pencil, Trash2 } from '@lucide/svelte';
  import type { CatalogEntry } from './catalog';
  import type { Library } from './library.svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Alert from './components/ui/alert/index.js';

  let {
    entry,
    request,
    onupdated,
    onremoved,
    compact = false,
    disabled = false,
    editing = false,
    ontoggleedit,
    onerror,
    blocked = false
  }: {
    entry: CatalogEntry;
    request: Library['request'];
    onupdated: () => Promise<void>;
    onremoved: () => Promise<void>;
    compact?: boolean;
    disabled?: boolean;
    editing?: boolean;
    ontoggleedit?: () => void;
    onerror?: (message: string) => void;
    blocked?: boolean;
  } = $props();
  const uid = $props.id();
  let open = $state(false);
  let removing = $state(false);
  let pending = $state(false);
  let error = $state('');
  let overrides = $state<Record<string, unknown>>({});
  let title = $state('');
  let year = $state('');
  let poster = $state('');
  let overview = $state('');
  let classifications = $state('');
  let runtime = $state('');
  let pages = $state('');
  let airDate = $state('');
  let releaseDate = $state('');
  let seriesStatus = $state('');
  let episodeCount = $state('');
  let metadata = $derived(entry.metadata as Record<string, unknown>);

  async function show() {
    pending = true;
    error = '';
    onerror?.('');
    try {
      const response = await request(`admin/catalog/${entry.id}/correction`);
      if (!response.ok) throw new Error('Could not load Catalog corrections.');
      overrides = (await response.json()).overrides;
      title = entry.title;
      year = entry.year?.toString() ?? '';
      poster = entry.poster ?? '';
      overview = entry.overview;
      classifications = entry.classifications.join('\n');
      runtime = metadata.runtime?.toString() ?? '';
      pages = metadata.pages?.toString() ?? '';
      airDate = metadata.airDate?.toString() ?? '';
      releaseDate = metadata.releaseDate?.toString() ?? '';
      seriesStatus = metadata.seriesStatus?.toString() ?? 'unknown';
      episodeCount = metadata.episodeCount?.toString() ?? '';
      open = true;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not load Catalog corrections.';
      onerror?.(error);
    } finally {
      pending = false;
    }
  }

  async function update(method: 'PATCH' | 'DELETE') {
    const changes: Record<string, unknown> = {};
    const fields: Record<string, unknown> = {
      title: title.trim(),
      year: year ? Number(year) : null,
      poster: poster.trim() || null,
      overview,
      classifications: classifications
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    };
    for (const [key, value] of Object.entries(fields)) {
      if (JSON.stringify(value) !== JSON.stringify(entry[key as keyof CatalogEntry]))
        changes[key] = value;
    }
    const details: Record<string, unknown> = {};
    if (entry.format === 'movie' || entry.format === 'episode') {
      const value = runtime ? Number(runtime) : null;
      if (value !== (metadata.runtime ?? null)) details.runtime = value;
    }
    if (entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue') {
      const value = pages ? Number(pages) : null;
      if (value !== (metadata.pages ?? null)) details.pages = value;
    }
    if (entry.format === 'series' || entry.format === 'season' || entry.format === 'episode') {
      const value = airDate || null;
      if (value !== (metadata.airDate ?? null)) details.airDate = value;
    }
    if (entry.format === 'movie') {
      const value = releaseDate || null;
      if (value !== (metadata.releaseDate ?? null)) details.releaseDate = value;
    }
    if (entry.format === 'series' && seriesStatus !== (metadata.seriesStatus ?? 'unknown'))
      details.seriesStatus = seriesStatus;
    if (
      entry.format === 'season' &&
      episodeCount !== '' &&
      episodeCount !== (metadata.episodeCount?.toString() ?? '')
    )
      details.episodeCount = Number(episodeCount);
    if (Object.keys(details).length) changes.metadata = details;
    pending = true;
    error = '';
    try {
      const response = await request(`admin/catalog/${entry.id}/correction`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...(method === 'PATCH' ? { body: JSON.stringify(changes) } : {})
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? 'Could not update Catalog entry.');
      }
      await onupdated();
      open = false;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not update Catalog entry.';
    } finally {
      pending = false;
    }
  }

  async function setBlocked(value: boolean) {
    pending = true;
    error = '';
    try {
      const response = await request(`admin/catalog/${entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blocked: value })
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? 'Could not change Catalog block.');
      }
      removing = false;
      if (value) await onremoved();
      else await onupdated();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not change Catalog block.';
    } finally {
      pending = false;
    }
  }

  async function remove() {
    pending = true;
    error = '';
    try {
      const response = await request(`admin/catalog/${entry.id}`, { method: 'DELETE' });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? 'Could not remove Catalog entry.');
      }
      removing = false;
      await onremoved();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not remove Catalog entry.';
    } finally {
      pending = false;
    }
  }
</script>

{#if compact}
  <div role="group" aria-label="Catalog administration" class="flex items-center gap-1">
    <Button
      type="button"
      variant="ghost"
      size="icon"
      class="admin-remove text-muted-foreground"
      aria-label="Remove"
      title="Remove"
      disabled={pending || disabled}
      onclick={() => {
        error = '';
        onerror?.('');
        removing = true;
      }}
    >
      <Trash2 class="size-4.5" />
    </Button>
    <Button
      type="button"
      variant="ghost"
      size="icon"
      class={editing
        ? 'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary'
        : 'text-muted-foreground hover:text-foreground'}
      aria-label="Correct shared details"
      aria-pressed={ontoggleedit ? editing : undefined}
      title={editing ? 'Finish editing shared details' : 'Correct shared details'}
      disabled={pending || disabled}
      onclick={ontoggleedit ?? show}
    >
      <Pencil class="size-4" />
    </Button>
  </div>
{:else}
  <section aria-label="Catalog administration" class="flex flex-wrap gap-2">
    <Button
      type="button"
      variant="outline"
      disabled={pending || disabled || blocked}
      onclick={show}
    >
      Correct shared details
    </Button>
    {#if blocked}
      <Button
        type="button"
        variant="outline"
        disabled={pending || disabled}
        onclick={() => setBlocked(false)}
      >
        Unblock
      </Button>
    {/if}
    <Button
      type="button"
      variant="destructive"
      disabled={pending || disabled}
      onclick={() => {
        error = '';
        removing = true;
      }}
    >
      Remove
    </Button>
    {#if error && !open && !removing}<Alert.Root variant="destructive">
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>{/if}
  </section>
{/if}

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[92dvh] overflow-y-auto">
    <Dialog.Header>
      <Dialog.Title>Correct shared details</Dialog.Title><Dialog.Description>
        Changes affect everyone. Personal tracking, notes and annotations are unchanged. Corrections
        persist through provider refresh.
      </Dialog.Description>
    </Dialog.Header>
    {#if error}<Alert.Root variant="destructive">
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>{/if}
    <div class="grid gap-3">
      <label for="{uid}-title">Title</label><Input
        id="{uid}-title"
        bind:value={title}
        maxlength={500}
        disabled={pending}
      />
      <label for="{uid}-year">Year</label><Input
        id="{uid}-year"
        type="number"
        min="1800"
        max="9999"
        bind:value={year}
        disabled={pending}
      />
      <label for="{uid}-poster">Poster URL</label><Input
        id="{uid}-poster"
        bind:value={poster}
        disabled={pending}
      />
      <label for="{uid}-overview">Overview</label><Textarea
        id="{uid}-overview"
        bind:value={overview}
        maxlength={20000}
        disabled={pending}
      />
      <label for="{uid}-classifications">Classifications (one per line)</label><Textarea
        id="{uid}-classifications"
        bind:value={classifications}
        disabled={pending}
      />
      {#if entry.format === 'movie' || entry.format === 'episode'}<label for="{uid}-runtime">
          Runtime (minutes)
        </label><Input
          id="{uid}-runtime"
          type="number"
          min="1"
          bind:value={runtime}
          disabled={pending}
        />{/if}
      {#if entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue'}<label
          for="{uid}-pages"
        >
          Pages
        </label><Input
          id="{uid}-pages"
          type="number"
          min="1"
          bind:value={pages}
          disabled={pending}
        />{/if}
      {#if entry.format === 'movie'}<label for="{uid}-release-date"> Release date </label><Input
          id="{uid}-release-date"
          type="date"
          bind:value={releaseDate}
          disabled={pending}
        />{/if}
      {#if entry.format === 'series' || entry.format === 'season' || entry.format === 'episode'}<label
          for="{uid}-airdate"
        >
          Air date
        </label><Input
          id="{uid}-airdate"
          type="date"
          bind:value={airDate}
          disabled={pending}
        />{/if}
      {#if entry.format === 'series'}<label for="{uid}-status">Series status</label><select
          id="{uid}-status"
          bind:value={seriesStatus}
          disabled={pending}
        >
          <option value="unknown">Unknown</option><option value="ongoing">Ongoing</option><option
            value="ended"
          >
            Ended
          </option><option value="canceled">Canceled</option>
        </select>{/if}
      {#if entry.format === 'season'}<label for="{uid}-count">Episode count</label><Input
          id="{uid}-count"
          type="number"
          min="0"
          bind:value={episodeCount}
          disabled={pending}
        />{/if}
    </div>
    <div class="flex flex-wrap gap-2">
      <Button type="button" disabled={pending || !title.trim()} onclick={() => update('PATCH')}>
        Save corrections
      </Button>{#if Object.keys(overrides).length}<Button
          type="button"
          variant="outline"
          disabled={pending}
          onclick={() => update('DELETE')}
        >
          Revert all corrections
        </Button>{/if}
    </div>
  </Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={removing}>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Remove {entry.title}?</Dialog.Title><Dialog.Description>
        Block conceals this entry and its descendants, including from provider search, while
        preserving relationships. Delete removes the entry and its affected parts, all users'
        Library and Collection memberships, tracking, notes, annotations and ownership. Deletion
        cannot be undone and does not block future additions.
      </Dialog.Description>
    </Dialog.Header>
    {#if error}<Alert.Root variant="destructive">
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>{/if}
    <div class="flex gap-2">
      <Button type="button" variant="outline" disabled={pending} onclick={() => (removing = false)}>
        Cancel
      </Button>
      {#if !blocked}
        <Button type="button" variant="outline" disabled={pending} onclick={() => setBlocked(true)}>
          Block
        </Button>
      {/if}
      <Button type="button" variant="destructive" disabled={pending} onclick={remove}>
        Delete
      </Button>
    </div>
  </Dialog.Content>
</Dialog.Root>

<style>
  :global(.admin-remove:not(:disabled):is(:hover, :focus-visible)) {
    color: var(--destructive);
    background-color: color-mix(in oklab, var(--destructive) 10%, transparent);
  }

  :global(.admin-remove svg) {
    transition: transform 150ms ease;
  }

  :global(.admin-remove svg path:nth-child(4)),
  :global(.admin-remove svg path:nth-child(5)) {
    transform-box: view-box;
    transform-origin: 5px 6px;
    transition: transform 150ms ease;
  }

  :global(.admin-remove:not(:disabled):is(:hover, :focus-visible) svg path:nth-child(4)),
  :global(.admin-remove:not(:disabled):is(:hover, :focus-visible) svg path:nth-child(5)) {
    transform: rotate(-25deg);
  }

  :global(.admin-remove:not(:disabled):active svg) {
    transform: scale(0.9);
  }

  @media (prefers-reduced-motion: reduce) {
    :global(.admin-remove svg),
    :global(.admin-remove svg path) {
      transition: none;
    }

    :global(.admin-remove:not(:disabled):active svg) {
      transform: none;
    }
  }
</style>
