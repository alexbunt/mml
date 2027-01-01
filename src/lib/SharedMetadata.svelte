<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { Building2, Pencil, User } from '@lucide/svelte';
  import { z } from 'zod';
  import type { ChipStyle } from './explorer';
  import type { Library } from './library.svelte';
  import { tagColor } from './tag-colors';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';

  const identitySchema = z.object({
    id: z.string(),
    type: z.string(),
    name: z.string(),
    overrideName: z.string().nullable(),
    image: z.string().nullable().optional(),
    sources: z.array(
      z.object({
        id: z.string(),
        provider: z.string(),
        scope: z.string(),
        externalId: z.string(),
        name: z.string(),
        image: z.string().nullable().optional(),
        aliases: z.array(z.string())
      })
    ),
    relationships: z.array(z.object({ role: z.string(), detail: z.string() }))
  });
  const responseSchema = z.object({ identities: z.array(identitySchema) });
  type Identity = z.infer<typeof identitySchema>;

  let {
    entryId,
    request,
    administrator,
    editing = true,
    classifications,
    chipStyle = 'color',
    onupdated
  }: {
    entryId: string;
    request: Library['request'];
    administrator: boolean;
    editing?: boolean;
    classifications: string[];
    chipStyle?: ChipStyle;
    onupdated?: (type: string) => void;
  } = $props();
  let canManage = $derived(administrator && editing);
  const uid = $props.id();
  let open = $state(false);
  const groups = [
    ['classification', 'Classifications'],
    ['company', 'Companies'],
    ['person', 'People'],
    ['franchise', 'Franchises'],
    ['media_series', 'Series'],
    ['platform', 'Platforms'],
    ['game_mode', 'Game modes'],
    ['player_perspective', 'Player perspectives']
  ] as const;
  let identities = $state.raw<Identity[]>([]);
  const brokenImages = new SvelteSet<string>();
  let selected = $state<string>();
  let name = $state('');
  let query = $state('');
  let results = $state.raw<Identity[]>([]);
  let searched = $state(false);
  let mergeSource = $state<string>();
  let mergeName = $state('');
  let pending = $state(false);
  let error = $state('');
  let status = $state('');
  let generation = 0;
  let identity = $derived(identities.find((row) => row.id === selected));
  let candidate = $derived(results.find((row) => row.id === mergeSource));
  let conflicting = $derived(
    Boolean(
      identity?.overrideName &&
      candidate?.overrideName &&
      identity.overrideName !== candidate.overrideName
    )
  );
  let fallbackClassifications = $derived(
    classifications.filter(
      (value) =>
        !identities.some(
          (row) =>
            row.type === 'classification' &&
            row.name.toLocaleLowerCase() === value.toLocaleLowerCase()
        )
    )
  );

  onMount(() => {
    void show();
  });
  onDestroy(() => {
    generation++;
  });

  export function reload() {
    return show();
  }

  function imageFor(row: Identity): string | null {
    const src = row.image ?? row.sources.find((source) => source.image)?.image ?? null;
    return src && !brokenImages.has(src) ? src : null;
  }

  function formatRole(role: string): string {
    return role.replaceAll('_', ' ');
  }

  function relationSummary(row: Identity): string {
    return row.relationships
      .map((relation) =>
        relation.detail
          ? `${formatRole(relation.role)}: ${relation.detail}`
          : formatRole(relation.role)
      )
      .join(', ');
  }

  function personSubline(row: Identity): string {
    const parts = row.relationships
      .map((relation) => relation.detail.trim() || formatRole(relation.role))
      .filter(Boolean);
    return [...new Set(parts)].join(' · ');
  }

  function companyRoleLabel(row: Identity): string {
    const roles = row.relationships
      .map((relation) => relation.role)
      .filter((role) => role !== 'production_company')
      .map(formatRole);
    return [...new Set(roles)].join(', ');
  }

  function pillRoleLabel(row: Identity): string {
    const roles = row.relationships
      .map((relation) => relation.detail.trim() || formatRole(relation.role))
      .filter((label) => {
        const lower = label.toLocaleLowerCase();
        return (
          lower !== 'genre' &&
          lower !== row.type.replaceAll('_', ' ') &&
          !(row.type === 'media_series' && lower === 'series')
        );
      });
    return [...new Set(roles)].join(', ');
  }

  function sortPeople(rows: Identity[]): Identity[] {
    const rank = (row: Identity) =>
      row.relationships.some((relation) => relation.role === 'cast') ? 0 : 1;
    return [...rows].sort((a, b) => rank(a) - rank(b));
  }

  function initialsOf(fullName: string): string {
    const words = fullName.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return '';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  }

  async function load() {
    const response = await request(`metadata?entryId=${encodeURIComponent(entryId)}`);
    if (!response.ok) throw new Error('Could not load shared metadata.');
    return responseSchema.parse(await response.json()).identities;
  }

  async function show() {
    const current = ++generation;
    pending = true;
    error = '';
    try {
      const rows = await load();
      if (current === generation) identities = rows;
    } catch {
      if (current === generation) error = 'Could not load shared metadata.';
    } finally {
      if (current === generation) pending = false;
    }
  }

  function select(row: Identity, openDialog = true) {
    selected = row.id;
    if (openDialog) open = true;
    name = row.overrideName ?? row.name;
    query = '';
    results = [];
    searched = false;
    mergeSource = undefined;
    mergeName = '';
    error = '';
    status = '';
  }

  async function search() {
    if (!identity || !query.trim() || pending) return;
    const current = ++generation;
    pending = true;
    error = '';
    results = [];
    mergeSource = undefined;
    try {
      const response = await request(
        `metadata?type=${encodeURIComponent(identity.type)}&q=${encodeURIComponent(query.trim())}`
      );
      if (!response.ok) throw new Error();
      const rows = responseSchema.parse(await response.json()).identities;
      if (current === generation) {
        results = rows.filter((row) => row.id !== identity?.id);
        searched = true;
      }
    } catch {
      if (current === generation) error = 'Could not search shared metadata.';
    } finally {
      if (current === generation) pending = false;
    }
  }

  async function mutate(action: Record<string, unknown>) {
    if (pending) return;
    const mutatedType = identity?.type;
    const current = ++generation;
    pending = true;
    error = '';
    status = '';
    try {
      const response = await request('admin/metadata', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(action)
      });
      if (!response.ok) {
        if (response.status === 403) throw new Error('You no longer have administrator access.');
        if (response.status === 409)
          throw new Error(
            'Metadata changed or names conflict. Reload and choose the surviving name.'
          );
        throw new Error('Could not update shared metadata.');
      }
      let rows: Identity[];
      try {
        rows = await load();
      } catch {
        if (current === generation) {
          identities = [];
          selected = undefined;
          open = false;
        }
        throw new Error(
          'Shared metadata was updated, but could not be reloaded. Reload the page to refresh it.'
        );
      }
      if (current !== generation) return;
      identities = rows;
      const updated = rows.find((row) => row.id === selected);
      if (updated) select(updated, false);
      else {
        selected = undefined;
        open = false;
      }
      status = 'Shared metadata updated.';
      if (mutatedType) onupdated?.(mutatedType);
    } catch (cause) {
      if (current === generation)
        error = cause instanceof Error ? cause.message : 'Could not update shared metadata.';
    } finally {
      if (current === generation) pending = false;
    }
  }
</script>

{#snippet companyChipContent(row: Identity)}
  {const img = $derived(imageFor(row))}
  {const roleLabel = $derived(companyRoleLabel(row))}
  <span
    class={[
      'flex h-6 w-9 shrink-0 items-center justify-center overflow-hidden rounded-[5px]',
      img ? 'bg-white/95 p-0.5' : 'bg-secondary/80 text-muted-foreground'
    ]}
  >
    {#if img}
      <img
        src={img}
        alt=""
        loading="lazy"
        class="max-h-full max-w-full object-contain"
        onerror={() => brokenImages.add(img)}
      />
    {:else}
      <Building2 class="size-3.5" aria-hidden="true" />
    {/if}
  </span>
  <span class="min-w-0 truncate text-xs font-medium text-foreground">{row.name}</span>
  {#if roleLabel}
    <span class="shrink-0 text-[11px] text-muted-foreground">{roleLabel}</span>
  {/if}
  {#if canManage}
    <Pencil class="size-3 shrink-0 text-primary/75" aria-hidden="true" />
  {/if}
{/snippet}

{#snippet personCardContent(row: Identity)}
  {const img = $derived(imageFor(row))}
  {const subline = $derived(personSubline(row))}
  {const initials = $derived(initialsOf(row.name))}
  <div
    class="relative flex aspect-[2/3] w-full items-center justify-center overflow-hidden bg-gradient-to-b from-secondary/80 to-muted"
  >
    {#if img}
      <img
        src={img}
        alt=""
        loading="lazy"
        class="size-full object-cover object-top"
        onerror={() => brokenImages.add(img)}
      />
    {:else if initials}
      <span class="font-display text-sm font-bold tracking-tight text-muted-foreground/80">
        {initials}
      </span>
    {:else}
      <User class="size-5 text-muted-foreground/70" aria-hidden="true" />
    {/if}
    {#if canManage}
      <span
        class="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-popover/85 text-primary shadow-xs ring-1 ring-primary/40"
        aria-hidden="true"
      >
        <Pencil class="size-2.5" />
      </span>
    {/if}
  </div>
  <div class="grid gap-0.5 px-2 py-1.5 text-left">
    <span class="truncate text-xs font-medium text-foreground">{row.name}</span>
    {#if subline}
      <span class="truncate text-[11px] leading-tight text-muted-foreground">{subline}</span>
    {/if}
  </div>
{/snippet}

<section aria-label="Shared metadata" class="grid min-w-0 gap-4">
  {#if pending && !open}<p role="status" class="text-xs text-muted-foreground">
      Loading metadata…
    </p>{/if}
  {#if error && !open}<Alert.Root variant="destructive">
      <Alert.Description>{error}</Alert.Description>
    </Alert.Root>{/if}
  {#if status && !open}<p role="status" class="text-xs text-muted-foreground">{status}</p>{/if}
  {#if !pending && identities.length === 0 && classifications.length === 0 && !error}<p
      class="text-sm text-muted-foreground"
    >
      No shared metadata linked to this entry.
    </p>{/if}

  {#each groups as [type, label] (type)}
    {const rawRows = $derived(identities.filter((row) => row.type === type))}
    {const rows = $derived(type === 'person' ? sortPeople(rawRows) : rawRows)}
    {const count = $derived(
      rows.length + (type === 'classification' ? fallbackClassifications.length : 0)
    )}
    {#if count > 0}
      <div class="grid min-w-0 gap-2">
        <div class="flex items-center justify-between gap-2">
          <h3
            class="font-sans text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
          >
            {label}
          </h3>
          {#if (type === 'person' || type === 'company') && count > 1}
            <span class="text-[11px] text-muted-foreground/75">{count}</span>
          {/if}
        </div>

        {#if type === 'company'}
          <ul class="flex flex-wrap gap-1.5">
            {#each rows as row (row.id)}
              {const summary = $derived(relationSummary(row))}
              <li class="max-w-full">
                {#if canManage}
                  <button
                    type="button"
                    disabled={pending}
                    onclick={() => select(row)}
                    aria-label="Manage {row.name}"
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    class="inline-flex max-w-full items-center gap-2 rounded-lg border border-dashed border-primary/45 bg-card/90 py-1 pr-2.5 pl-1.5 transition-colors hover:border-primary hover:bg-secondary/70"
                  >
                    {@render companyChipContent(row)}
                  </button>
                {:else}
                  <div
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    class="inline-flex max-w-full items-center gap-2 rounded-lg border border-border/80 bg-card/90 py-1 pr-2.5 pl-1.5"
                  >
                    {@render companyChipContent(row)}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {:else if type === 'person'}
          <ul class="people-rail -mx-0.5 flex gap-2 overflow-x-auto px-0.5 pb-1.5">
            {#each rows as row (row.id)}
              {const summary = $derived(relationSummary(row))}
              <li class="w-[88px] shrink-0">
                {#if canManage}
                  <button
                    type="button"
                    disabled={pending}
                    onclick={() => select(row)}
                    aria-label="Manage {row.name}"
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    class="flex w-full flex-col overflow-hidden rounded-lg border border-dashed border-primary/45 bg-card/90 transition-colors hover:border-primary hover:bg-secondary/70"
                  >
                    {@render personCardContent(row)}
                  </button>
                {:else}
                  <div
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    class="flex w-full flex-col overflow-hidden rounded-lg border border-border/80 bg-card/90"
                  >
                    {@render personCardContent(row)}
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}
          <ul class="flex flex-wrap gap-1.5">
            {#if type === 'classification'}
              {#each fallbackClassifications as value (value)}
                {const genreColor = $derived(chipStyle === 'color' ? tagColor(value) : undefined)}
                <li
                  data-genre-chip
                  style:--genre-color={genreColor}
                  class={[
                    'inline-flex items-center rounded-full px-2.5 py-1 text-xs font-medium',
                    chipStyle === 'color'
                      ? 'genre-chip border'
                      : chipStyle === 'text'
                        ? 'px-0 py-0 text-foreground'
                        : 'border border-border/80 bg-card/90 text-foreground'
                  ]}
                >
                  {value}
                </li>
              {/each}
            {/if}
            {#each rows as row (row.id)}
              {const roleLabel = $derived(pillRoleLabel(row))}
              {const summary = $derived(relationSummary(row))}
              {const isGenre = $derived(type === 'classification')}
              {const genreColor = $derived(
                isGenre && chipStyle === 'color' ? tagColor(row.name) : undefined
              )}
              <li>
                {#if canManage}
                  <button
                    type="button"
                    disabled={pending}
                    onclick={() => select(row)}
                    aria-label="Manage {row.name}"
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    data-genre-chip={isGenre || undefined}
                    style:--genre-color={genreColor}
                    class={[
                      'inline-flex items-center gap-1.5 rounded-full border border-dashed px-2.5 py-1 text-xs font-medium transition-colors',
                      isGenre && chipStyle === 'color'
                        ? 'genre-chip hover:brightness-110'
                        : 'border-primary/45 bg-card/90 text-foreground hover:border-primary hover:bg-secondary/70 hover:text-primary'
                    ]}
                  >
                    <span>{row.name}</span>
                    {#if roleLabel}
                      <span class="text-[11px] font-normal opacity-80">{roleLabel}</span>
                    {/if}
                    <Pencil class="size-2.5 shrink-0 opacity-75" aria-hidden="true" />
                  </button>
                {:else}
                  <span
                    title={summary ? `${row.name} · ${summary}` : row.name}
                    data-genre-chip={isGenre || undefined}
                    style:--genre-color={genreColor}
                    class={[
                      'inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium',
                      isGenre && chipStyle === 'color'
                        ? 'genre-chip border'
                        : isGenre && chipStyle === 'text'
                          ? 'px-0 py-0 text-foreground'
                          : 'border border-border/80 bg-card/90 text-foreground'
                    ]}
                  >
                    <span>{row.name}</span>
                    {#if roleLabel}
                      <span class="text-[11px] font-normal opacity-80">{roleLabel}</span>
                    {/if}
                  </span>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  {/each}
</section>

<Dialog.Root bind:open>
  {#if identity && canManage}
    <Dialog.Content class="max-h-[92dvh] overflow-y-auto">
      <Dialog.Header>
        <Dialog.Title>Manage {identity.name}</Dialog.Title>
        <Dialog.Description>
          Changes affect every catalog entry using this identity, not just this entry. Franchises
          are shared metadata, not your private collections. Tracking is unchanged.
        </Dialog.Description>
      </Dialog.Header>
      {#if pending}<p role="status">Loading…</p>{/if}
      {#if error}<Alert.Root variant="destructive">
          <Alert.Description>{error}</Alert.Description>
        </Alert.Root>{/if}
      {#if status}<p role="status" class="text-sm">{status}</p>{/if}
      <div class="grid gap-3">
        <label for="{uid}-name" class="text-sm font-medium">Shared display name</label>
        <Input id="{uid}-name" bind:value={name} maxlength={500} disabled={pending} />
        <div class="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={pending || !name.trim() || name.trim() === identity.overrideName}
            onclick={() => mutate({ action: 'rename', id: identity?.id, name: name.trim() })}
          >
            Save shared name
          </Button>
          {#if identity.overrideName !== null}<Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending}
              onclick={() => mutate({ action: 'rename', id: identity?.id, name: null })}
            >
              Revert to provider name
            </Button>{/if}
        </div>
        <h4 class="text-sm font-medium">Provider sources</h4>
        {#each identity.sources as source (source.id)}
          <div class="grid gap-1 text-sm">
            <span>{source.provider} · {source.scope} · {source.externalId}: {source.name}</span>
            {#if source.aliases.length}<span class="text-muted-foreground">
                Aliases: {source.aliases.join(', ')}
              </span>{/if}
            {#if identity.sources.length > 1}
              <Button
                type="button"
                size="sm"
                variant="outline"
                class="justify-self-start"
                disabled={pending}
                onclick={() => {
                  if (
                    confirm(
                      `Detach ${source.name} from ${identity?.name}? Its provider relationships will move with it and this link will not be recreated automatically.`
                    )
                  )
                    void mutate({ action: 'detach', id: identity?.id, sourceId: source.id });
                }}
              >
                Detach source
              </Button>
            {/if}
          </div>
        {/each}
        <label for="{uid}-search" class="text-sm font-medium">
          Find another {identity.type.replaceAll('_', ' ')} to merge into this identity
        </label>
        <div class="flex gap-2">
          <Input id="{uid}-search" bind:value={query} disabled={pending} /><Button
            type="button"
            variant="secondary"
            disabled={pending || !query.trim()}
            onclick={search}
          >
            Search
          </Button>
        </div>
        {#if searched && results.length === 0 && !pending}<p class="text-sm">
            No matching identities.
          </p>{/if}
        {#each results as row (row.id)}
          <Button
            type="button"
            variant={mergeSource === row.id ? 'secondary' : 'ghost'}
            class="h-auto justify-start whitespace-normal text-left"
            disabled={pending}
            onclick={() => {
              mergeSource = row.id;
              mergeName = '';
            }}
          >
            {row.name} · {row.sources
              .map((source) => `${source.provider}: ${source.name}`)
              .join(', ')}
          </Button>
        {/each}
        {#if candidate}
          <p class="text-sm text-muted-foreground">
            Merge {candidate.name} into {identity.name}? Provider sources and relationships will be
            combined across all catalog entries.
          </p>
          {#if conflicting}
            <label for="{uid}-merge-name" class="text-sm font-medium">
              Choose the surviving name
            </label>
            <select
              id="{uid}-merge-name"
              bind:value={mergeName}
              disabled={pending}
              class="rounded-md border bg-background p-2 text-sm"
            >
              <option value="">Choose a name</option>
              <option value={identity.overrideName ?? ''}>{identity.overrideName}</option>
              <option value={candidate.overrideName ?? ''}>{candidate.overrideName}</option>
            </select>
          {/if}
          <Button
            type="button"
            variant="destructive"
            size="sm"
            class="justify-self-start"
            disabled={pending || (conflicting && !mergeName)}
            onclick={() => {
              if (
                confirm(
                  `Merge ${candidate?.name} into ${identity?.name}? This affects all catalog entries using either identity.`
                )
              )
                void mutate({
                  action: 'merge',
                  targetId: identity?.id,
                  sourceId: candidate?.id,
                  ...(conflicting ? { name: mergeName } : {})
                });
            }}
          >
            Merge identities
          </Button>
        {/if}
      </div>
    </Dialog.Content>
  {/if}
</Dialog.Root>

<style>
  .people-rail {
    scrollbar-width: thin;
    scrollbar-color: var(--surface-2) transparent;
  }
  .genre-chip {
    color: var(--genre-color);
    background-color: color-mix(in srgb, var(--genre-color) 16%, transparent);
    border-color: color-mix(in srgb, var(--genre-color) 36%, transparent);
  }
</style>
