<script lang="ts">
  import { isPart, type CatalogEntry } from './catalog';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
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

  const id = $props.id();
  let open = $state(false);
  let search = $state('');

  const selection = $derived.by(() => {
    const ids = selectedIds;
    return ids === null ? null : resolveExplorerSelection(ids, context.catalog, context.aliases);
  });
  const catalogById = $derived(new Map(context.catalog.map((entry) => [entry.id, entry])));
  const unavailableIds = $derived(
    (selectedIds ?? []).filter((entryId) => {
      let current = entryId;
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

<div class="flex min-w-0 flex-wrap items-center gap-2">
  <Button
    variant="secondary"
    size="sm"
    class="h-[30px] text-[12.5px] font-semibold"
    onclick={() => (open = true)}
  >
    Select Catalog entries
  </Button>
  <span class="text-[13px] text-muted-foreground">
    {selection === null ? 'All permitted entries' : `${selection.ids.size} selected`}
  </span>
  {#if selection?.unavailableCount}
    <span class="text-[13px] text-destructive">
      {selection.unavailableCount} unavailable selection{selection.unavailableCount === 1
        ? ''
        : 's'}
    </span>
  {/if}
  {#if selectedIds !== null}
    <Button
      variant="ghost"
      size="sm"
      class="h-[30px] text-[12.5px] font-semibold text-muted-foreground hover:text-foreground sm:ml-auto"
      onclick={() => onchange(null)}
    >
      Clear
    </Button>
  {/if}
</div>

<Dialog.Root bind:open>
  {#if open}
    <Dialog.Content
      showCloseButton={false}
      class="flex max-h-[90dvh] flex-col gap-4 sm:max-w-[40rem]"
    >
      <Dialog.Header class="flex-row items-center justify-between gap-3">
        <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
          Select Catalog entries
        </Dialog.Title>
        <Button variant="secondary" size="sm" onclick={() => (open = false)}>Close</Button>
      </Dialog.Header>

      <div class="grid gap-1.5">
        <Label for="{id}-search">Search Catalog</Label>
        <Input id="{id}-search" type="search" aria-label="Search Catalog" bind:value={search} />
      </div>

      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <p class="m-0">
          {selection === null ? 'All permitted entries' : `${selection.ids.size} selected`}
        </p>
        {#if selection?.unavailableCount}
          <p class="m-0 text-destructive">
            {selection.unavailableCount} unavailable selection{selection.unavailableCount === 1
              ? ''
              : 's'}
          </p>
          <Button
            variant="secondary"
            size="xs"
            onclick={() => onchange([...(selection?.ids ?? [])])}
          >
            Remove unavailable selections
          </Button>
        {/if}
        <Button variant="secondary" size="xs" class="ml-auto" onclick={() => onchange(null)}>
          Clear selection
        </Button>
      </div>

      <div
        class="grid max-h-[50vh] overflow-y-auto rounded-lg border border-border/70 bg-card/40 p-1"
      >
        {#each entries as entry (entry.id)}
          {@const entryId = `${id}-entry-${entry.id}`}
          <div
            class="flex items-center gap-3 rounded-md px-2 py-2 transition-colors hover:bg-muted/50"
          >
            <Checkbox
              id={entryId}
              checked={selection?.ids.has(entry.id) ?? false}
              onCheckedChange={(checked) => {
                const ids = new Set(selection?.ids);
                if (checked) ids.add(entry.id);
                else ids.delete(entry.id);
                onchange([...ids, ...unavailableIds]);
              }}
            />
            <Label
              for={entryId}
              class="min-w-0 flex-1 cursor-pointer text-sm leading-snug font-normal text-foreground"
            >
              {entry.title}{entry.year ? ` · ${entry.year}` : ''}{entryContext(entry)
                ? ` · ${entryContext(entry)}`
                : ''} · {entry.format}
            </Label>
          </div>
        {/each}
      </div>
    </Dialog.Content>
  {/if}
</Dialog.Root>
