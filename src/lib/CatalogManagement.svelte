<script lang="ts">
  import type { CatalogEntry } from './catalog';
  import type { Library } from './library.svelte';
  import CatalogAdmin from './CatalogAdmin.svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as Alert from './components/ui/alert/index.js';

  let { open = $bindable(false), library }: { open: boolean; library: Library } = $props();
  let rows = $state.raw<{ entry: CatalogEntry; blocked: boolean }[]>([]);
  let selected = $state<string>();
  let query = $state('');
  let error = $state('');
  let loading = $state(false);
  let current = $derived(rows.find((row) => row.entry.id === selected));
  let matches = $derived(
    rows.filter((row) => row.entry.title.toLowerCase().includes(query.trim().toLowerCase()))
  );

  $effect(() => {
    if (open) void load();
  });

  async function load() {
    loading = true;
    error = '';
    try {
      const response = await library.request('admin/catalog');
      if (!response.ok) throw new Error('Could not load Catalog management.');
      rows = await response.json();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not load Catalog management.';
    } finally {
      loading = false;
    }
  }

  async function refresh() {
    await Promise.all([load(), library.refresh(false)]);
    if (library.stale) throw new Error('Change saved, but library refresh failed. Retry refresh.');
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-h-[92dvh] overflow-y-auto">
    <Dialog.Header>
      <Dialog.Title>Manage Catalog</Dialog.Title><Dialog.Description>
        Correct shared details, block or permanently remove entries. Blocked entries are included;
        personal records are not shown.
      </Dialog.Description>
    </Dialog.Header>
    {#if error}<Alert.Root variant="destructive">
        <Alert.Description>{error}</Alert.Description>
      </Alert.Root>{/if}
    {#if loading}<p role="status">Loading Catalog…</p>{/if}
    {#if current}
      <div class="grid gap-3">
        <Button type="button" variant="outline" onclick={() => (selected = undefined)}>
          Back to Catalog
        </Button>
        <h3 class="font-semibold">{current.entry.title}{current.blocked ? ' · Blocked' : ''}</h3>
        <CatalogAdmin
          entry={current.entry}
          blocked={current.blocked}
          request={(path, init) => library.request(path, init)}
          onupdated={refresh}
          onremoved={async () => {
            selected = undefined;
            await refresh();
          }}
        />
      </div>
    {:else}
      <label for="catalog-management-search">Search Catalog</label>
      <Input id="catalog-management-search" bind:value={query} />
      <ul class="grid gap-1">
        {#each matches as row (row.entry.id)}<li>
            <Button type="button" variant="ghost" onclick={() => (selected = row.entry.id)}>
              {row.entry.title}
              {row.entry.year ?? ''} · {row.entry.format}{row.blocked ? ' · Blocked' : ''}
            </Button>
          </li>{/each}
      </ul>
    {/if}
  </Dialog.Content>
</Dialog.Root>
