<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { z } from 'zod';
  import type { Library } from './library.svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';

  const identitySchema = z.object({
    id: z.string(),
    type: z.string(),
    name: z.string(),
    overrideName: z.string().nullable(),
    sources: z.array(
      z.object({
        id: z.string(),
        provider: z.string(),
        scope: z.string(),
        externalId: z.string(),
        name: z.string(),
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
    classifications
  }: {
    entryId: string;
    request: Library['request'];
    administrator: boolean;
    classifications: string[];
  } = $props();
  const uid = $props.id();
  let open = $state(false);
  const groups = [
    ['classification', 'Classifications'],
    ['company', 'Companies'],
    ['franchise', 'Franchises'],
    ['person', 'People'],
    ['media_series', 'Series'],
    ['platform', 'Platforms'],
    ['game_mode', 'Game modes'],
    ['player_perspective', 'Player perspectives']
  ] as const;
  let identities = $state.raw<Identity[]>([]);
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
    } catch (cause) {
      if (current === generation)
        error = cause instanceof Error ? cause.message : 'Could not update shared metadata.';
    } finally {
      if (current === generation) pending = false;
    }
  }
</script>

<section aria-label="Shared metadata" class="grid gap-3">
  {#if pending && !open}<p role="status">Loading metadata…</p>{/if}
  {#if error && !open}<Alert.Root variant="destructive">
      <Alert.Description>{error}</Alert.Description>
    </Alert.Root>{/if}
  {#if status && !open}<p role="status" class="text-sm">{status}</p>{/if}
  {#if !pending && identities.length === 0 && classifications.length === 0 && !error}<p
      class="text-sm text-muted-foreground"
    >
      No shared metadata linked to this entry.
    </p>{/if}
  {#each groups as [type, label] (type)}
    {const rows = $derived(identities.filter((row) => row.type === type))}
    {#if rows.length || (type === 'classification' && fallbackClassifications.length)}
      <div class="grid gap-1">
        <h3 class="text-sm font-medium">{label}</h3>
        <ul class="grid gap-1 text-sm">
          {#if type === 'classification'}
            {#each fallbackClassifications as value (value)}<li>{value}</li>{/each}
          {/if}
          {#each rows as row (row.id)}
            <li>
              {#if administrator}
                <Button
                  type="button"
                  variant="link"
                  class="h-auto whitespace-normal p-0 text-left"
                  disabled={pending}
                  onclick={() => select(row)}
                  aria-label="Manage {row.name}"
                >
                  {row.name}
                </Button>
              {:else}
                {row.name}
              {/if}
              {#if row.relationships.length}
                <span class="text-muted-foreground">
                  · {row.relationships
                    .map((relation) =>
                      relation.detail
                        ? `${relation.role.replaceAll('_', ' ')}: ${relation.detail}`
                        : relation.role.replaceAll('_', ' ')
                    )
                    .join(', ')}
                </span>
              {/if}
            </li>
          {/each}
        </ul>
      </div>
    {/if}
  {/each}
</section>

<Dialog.Root bind:open>
  {#if identity && administrator}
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
