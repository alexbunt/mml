<script lang="ts">
  import { tick } from 'svelte';
  import { isPart, type CatalogEntry } from './catalog';
  import { resolveExplorerSelection, type ExplorerContext } from './explorer';

  let {
    context,
    selectedIds,
    onchange,
    partContext
  }: {
    context: ExplorerContext;
    selectedIds: string[] | null;
    onchange: (ids: string[] | null) => void;
    partContext: (entry: CatalogEntry) => string;
  } = $props();
  let dialog: HTMLDialogElement;
  let open = $state(false);
  let search = $state('');
  async function openPicker() {
    if (open) return;
    open = true;
    await tick();
    dialog.showModal();
  }
  const selection = $derived.by(() => {
    const ids = selectedIds;
    return ids === null ? null : resolveExplorerSelection(ids, context.catalog, context.aliases);
  });
  const catalogById = $derived(new Map(context.catalog.map((entry) => [entry.id, entry])));
  const unavailableIds = $derived(
    (selectedIds ?? []).filter((id) => {
      let current = id;
      const visited = new Set<string>();
      while (context.aliases?.has(current) && !visited.has(current)) {
        visited.add(current);
        current = context.aliases.get(current)!;
      }
      return visited.has(current) || !catalogById.has(current);
    })
  );
  function entryContext(entry: CatalogEntry) {
    if (!('parentId' in entry.metadata)) return '';
    const parent = catalogById.get(entry.metadata.parentId);
    return [parent?.title, partContext(entry) || `${entry.format} ${entry.metadata.number}`]
      .filter(Boolean)
      .join(' · ');
  }
  const entries = $derived.by(() => {
    const term = search.trim().toLowerCase();
    return context.catalog
      .filter((entry) =>
        [entry.title, entry.year?.toString(), entryContext(entry)].some((value) =>
          value?.toLowerCase().includes(term)
        )
      )
      .sort((a, b) => Number(isPart(a)) - Number(isPart(b)));
  });
</script>

<div class="entries-bar">
  <button class="chip-btn" type="button" onclick={openPicker}>Select Catalog entries</button>
  <span class="summary">
    {selection === null ? 'All permitted entries' : `${selection.ids.size} selected`}
  </span>
  {#if selection?.unavailableCount}
    <span class="unavailable">
      {selection.unavailableCount} unavailable selection{selection.unavailableCount === 1
        ? ''
        : 's'}
    </span>
  {/if}
  {#if selectedIds !== null}
    <button type="button" class="clear-btn" onclick={() => onchange(null)}>Clear</button>
  {/if}
</div>
<dialog
  bind:this={dialog}
  aria-label="Select Catalog entries"
  onclose={() => {
    if (!dialog.open) open = false;
  }}
>
  {#if open}
    <div class="between mb-4">
      <h2>Select Catalog entries</h2>
      <button class="secondary" type="button" onclick={() => dialog.close()}>Close</button>
    </div>
    <label>
      Search Catalog
      <input type="search" aria-label="Search Catalog" bind:value={search} />
    </label>
    <p>{selection === null ? 'All permitted entries' : `${selection.ids.size} selected`}</p>
    {#if selection?.unavailableCount}
      <p>
        {selection.unavailableCount} unavailable selection{selection.unavailableCount === 1
          ? ''
          : 's'}
      </p>
      <button type="button" class="secondary" onclick={() => onchange([...(selection?.ids ?? [])])}>
        Remove unavailable selections
      </button>
    {/if}
    <button type="button" class="secondary" onclick={() => onchange(null)}>Clear selection</button>
    <div class="entries">
      {#each entries as entry (entry.id)}
        <label class="entry">
          <input
            type="checkbox"
            checked={selection?.ids.has(entry.id) ?? false}
            onchange={(event) => {
              const ids = new Set(selection?.ids);
              if (event.currentTarget.checked) ids.add(entry.id);
              else ids.delete(entry.id);
              onchange([...ids, ...unavailableIds]);
            }}
          />
          <span>
            {entry.title}{entry.year ? ` · ${entry.year}` : ''}{entryContext(entry)
              ? ` · ${entryContext(entry)}`
              : ''} · {entry.format}
          </span>
        </label>
      {/each}
    </div>
  {/if}
</dialog>

<style>
  .entries-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .chip-btn {
    min-height: 30px;
    padding: 4px 10px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
  }
  .chip-btn:hover:enabled {
    background: #45475a;
  }
  .summary {
    font-size: 13px;
    color: var(--muted);
  }
  .unavailable {
    font-size: 13px;
    color: var(--red);
  }
  .clear-btn {
    margin-left: auto;
    min-height: 30px;
    padding: 4px 9px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    color: var(--muted);
    background: transparent;
  }
  .clear-btn:hover:enabled {
    color: var(--text);
    background: var(--surface);
  }
  @media (max-width: 640px) {
    .clear-btn {
      margin-left: 0;
    }
  }
  dialog {
    max-width: 40rem;
    width: calc(100% - 2rem);
  }
  .entries {
    display: grid;
    max-height: 50vh;
    overflow: auto;
    margin-top: 1rem;
  }
  .entry {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem;
  }
  .entry input {
    width: auto;
  }
</style>
