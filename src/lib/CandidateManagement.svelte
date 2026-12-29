<script lang="ts">
  import {
    catalogCandidateSchema,
    providerReferenceKey,
    type CatalogCandidate,
    type ProviderReference
  } from './catalog';
  import type { Library } from './library.svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import * as Alert from './components/ui/alert/index.js';
  import * as Dialog from './components/ui/dialog/index.js';

  type Block = ProviderReference & { title: string; year: number | null; allowManual: boolean };
  let { library }: { library: Pick<Library, 'request'> } = $props();
  let query = $state('');
  let results = $state.raw<CatalogCandidate[]>([]);
  let blocks = $state.raw<Block[]>([]);
  let selected = $state<{ candidate: CatalogCandidate; reference: ProviderReference }>();
  let busy = $state(false);
  let error = $state('');
  let loaded = $state(false);

  async function load() {
    const response = await library.request('admin/candidate-blocks');
    if (!response.ok) throw new Error('Could not load blocked candidates.');
    blocks = await response.json();
    loaded = true;
  }

  async function search(event: SubmitEvent) {
    event.preventDefault();
    if (!query.trim() || busy) return;
    busy = true;
    error = '';
    try {
      const response = await library.request(
        `search?q=${encodeURIComponent(query.trim())}&includeBlocked=true`
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data?.message ?? 'Could not search providers.');
      results = catalogCandidateSchema
        .array()
        .parse(data)
        .filter((candidate) => candidate.references.length > 0);
      await load();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not search providers.';
    } finally {
      busy = false;
    }
  }

  async function change(method: 'POST' | 'PATCH' | 'DELETE', data: object) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const response = await library.request('admin/candidate-blocks', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.message ?? 'Could not change candidate block.');
      }
      selected = undefined;
      await load();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not change candidate block.';
    } finally {
      busy = false;
    }
  }

  async function showBlocks() {
    busy = true;
    error = '';
    try {
      await load();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not load blocked candidates.';
    } finally {
      busy = false;
    }
  }
</script>

<section aria-label="Candidate management" class="grid gap-4">
  <h2 class="font-semibold">Provider candidates</h2>
  <p>
    Find a provider candidate to block before it enters the Catalog. Blocking preserves the provider
    identity without adding an entry.
  </p>
  <form class="flex gap-2" onsubmit={search}>
    <label class="sr-only" for="candidate-search">Search provider candidates</label>
    <Input id="candidate-search" bind:value={query} placeholder="Search provider candidates" />
    <Button type="submit" disabled={busy || !query.trim()}>Search</Button>
  </form>
  {#if error}<Alert.Root variant="destructive">
      <Alert.Description>{error}</Alert.Description>
    </Alert.Root>{/if}
  <ul class="grid gap-2">
    {#each results as candidate (candidate)}
      {#each candidate.references as reference (providerReferenceKey(reference))}
        <li class="flex flex-wrap items-center gap-2">
          <span>
            {candidate.title}
            {candidate.year ?? ''} · {reference.provider} · {reference.mediaType} · {reference.externalId}
          </span>
          {#if blocks.some((block) => providerReferenceKey(block) === providerReferenceKey(reference))}
            <span>Blocked</span>
          {:else}
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onclick={() => (selected = { candidate, reference })}
            >
              Block
            </Button>
          {/if}
        </li>
      {/each}
    {/each}
  </ul>
  <div>
    <Button type="button" variant="outline" disabled={busy} onclick={showBlocks}>
      {loaded ? 'Refresh blocked candidates' : 'Show blocked candidates'}
    </Button>
  </div>
  {#if loaded}
    <h3 class="font-semibold">Blocked candidates</h3>
    {#if !blocks.length}<p>No blocked candidates.</p>{/if}
    <ul class="grid gap-2">
      {#each blocks as block (providerReferenceKey(block))}
        <li class="flex flex-wrap items-center gap-2">
          <span>
            {block.title}
            {block.year ?? ''} · {block.provider} · {block.mediaType} · {block.externalId}
          </span>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onclick={() =>
              change('PATCH', {
                provider: block.provider,
                mediaType: block.mediaType,
                externalId: block.externalId,
                allowManual: !block.allowManual
              })}
          >
            {block.allowManual ? 'Revoke manual exception' : 'Allow manual title/year'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onclick={() =>
              change('DELETE', {
                provider: block.provider,
                mediaType: block.mediaType,
                externalId: block.externalId
              })}
          >
            Unblock
          </Button>
        </li>
      {/each}
    </ul>
  {/if}
</section>

<Dialog.Root
  open={!!selected}
  onOpenChange={(open) => {
    if (!open && !busy) selected = undefined;
  }}
>
  <Dialog.Content>
    <Dialog.Header>
      <Dialog.Title>Block {selected?.candidate.title}?</Dialog.Title>
      <Dialog.Description>
        Block this provider identity and matching manual title and year. No Catalog entry will be
        created. You can unblock it later.
      </Dialog.Description>
    </Dialog.Header>
    {#if error}<Alert.Root variant="destructive">
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>{/if}
    <div class="flex gap-2">
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onclick={() => (selected = undefined)}
      >
        Cancel
      </Button>
      <Button
        type="button"
        variant="destructive"
        disabled={busy}
        onclick={() =>
          selected &&
          change('POST', {
            ...selected.reference,
            title: selected.candidate.title,
            year: selected.candidate.year
          })}
      >
        Block
      </Button>
    </div>
  </Dialog.Content>
</Dialog.Root>
