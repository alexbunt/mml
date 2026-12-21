<script lang="ts">
  import {
    ArrowDown,
    ArrowUp,
    ArrowUpDown,
    GripVertical,
    ListChecks,
    SlidersHorizontal,
    X
  } from '@lucide/svelte';
  import type { ExplorerContext, ExplorerQueryConfig } from './explorer';
  import { buildFilterChips, buildSelectionChip, buildSortChips } from './explorer-status';

  let {
    variant,
    countText,
    context,
    query,
    baseline,
    onOpenFilters,
    onClearSelection,
    onRemoveFilter,
    onFlipSort,
    onRemoveSort,
    onReorderSorts
  }: {
    variant: 'table' | 'cards';
    countText: string;
    context: ExplorerContext;
    query: ExplorerQueryConfig;
    baseline: ExplorerQueryConfig | null;
    onOpenFilters: () => void;
    onClearSelection: () => void;
    onRemoveFilter: (index: number | null) => void;
    onFlipSort: (index: number) => void;
    onRemoveSort: (index: number) => void;
    onReorderSorts: (from: number, to: number) => void;
  } = $props();

  const isTable = $derived(variant === 'table');
  const selectionChip = $derived(
    baseline ? buildSelectionChip(query.selectedIds, context, baseline.selectedIds) : null
  );
  const filterChips = $derived(
    buildFilterChips(query.filter, context.fields, baseline ? baseline.filter : null)
  );
  const sortChips = $derived(
    buildSortChips(query.sorts, context.fields, baseline ? baseline.sorts : null)
  );
  const hasFilters = $derived(Boolean(selectionChip || filterChips.length));
  const hasSorts = $derived(sortChips.length > 0);
  const canReorderSorts = $derived(sortChips.length > 1);

  let draggingSort = $state<number | null>(null);
  let dropTarget = $state<{ index: number; position: 'before' | 'after' } | null>(null);

  function parseDragIndex(event: DragEvent): number | null {
    if (draggingSort !== null) return draggingSort;
    const raw = event.dataTransfer?.getData('text/plain');
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 && parsed < sortChips.length ? parsed : null;
  }

  function handleSortDragStart(event: DragEvent, index: number) {
    if (!canReorderSorts) return;
    draggingSort = index;
    dropTarget = null;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
    }
  }

  function handleSortDragOver(event: DragEvent, index: number) {
    const from = parseDragIndex(event);
    if (from === null) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const position: 'before' | 'after' =
      rect.width > 0
        ? event.clientX > rect.left + rect.width / 2
          ? 'after'
          : 'before'
        : from < index
          ? 'after'
          : 'before';
    if (dropTarget?.index !== index || dropTarget.position !== position) {
      dropTarget = { index, position };
    }
  }

  function handleSortDragLeave(event: DragEvent, index: number) {
    const current = event.currentTarget as HTMLElement;
    const related = event.relatedTarget as Node | null;
    if (related && current.contains(related)) return;
    if (dropTarget?.index === index) dropTarget = null;
  }

  function handleSortDrop(event: DragEvent, index: number) {
    event.preventDefault();
    const from = parseDragIndex(event);
    const currentDrop = dropTarget;
    draggingSort = null;
    dropTarget = null;
    if (from === null) return;
    let to = index;
    if (currentDrop && currentDrop.index === index) {
      const slot = currentDrop.position === 'after' ? index + 1 : index;
      to = from < slot ? slot - 1 : slot;
    }
    if (from !== to) onReorderSorts(from, to);
  }

  function handleSortDragEnd() {
    draggingSort = null;
    dropTarget = null;
  }

  function handleSortKeydown(event: KeyboardEvent, index: number) {
    if (!canReorderSorts || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
      return;
    }
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      onReorderSorts(index, index - 1);
    } else if (event.key === 'ArrowRight' && index < sortChips.length - 1) {
      event.preventDefault();
      onReorderSorts(index, index + 1);
    }
  }
</script>

<div
  class={[
    'explorer-status-bar flex flex-wrap items-center gap-x-2 gap-y-1.5',
    isTable
      ? 'status-bar-table border-t border-border bg-background px-2.5 py-1.5 text-xs'
      : 'status-bar-cards mb-4 text-xs'
  ]}
  role="region"
  aria-label="Explorer status"
  data-status-bar={variant}
>
  <span
    class={isTable
      ? 'inline-flex h-5.5 shrink-0 items-center rounded-[5px] bg-secondary px-2 font-mono text-[11.5px] font-semibold text-foreground tabular-nums'
      : 'shrink-0 text-sm text-muted-foreground tabular-nums'}
  >
    {countText}
  </span>

  {#if hasFilters || hasSorts}
    <div
      class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5"
      data-status-chips
    >
      {#if hasFilters}
        <div
          class="flex min-w-0 flex-wrap items-center justify-end gap-1.5"
          role="list"
          aria-label="Active filters"
        >
          <SlidersHorizontal class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
          {#if selectionChip}
            <div
              role="listitem"
              data-status-chip="selection"
              class={[
                'inline-flex max-w-full min-w-0 items-center overflow-hidden border transition-colors',
                isTable ? 'h-5.5 rounded-[5px] text-[11.5px]' : 'h-6 rounded-full text-xs',
                selectionChip.hasUnavailable
                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                  : 'border-border bg-card text-foreground hover:border-input'
              ]}
            >
              <button
                type="button"
                class={[
                  'inline-flex h-full min-w-0 items-center gap-1 font-medium transition-colors hover:bg-secondary/60',
                  isTable ? 'px-1.75' : 'pr-1.5 pl-2.5'
                ]}
                title="{selectionChip.title} — click to open Filters"
                onclick={onOpenFilters}
              >
                <ListChecks class="size-3 shrink-0 opacity-75" aria-hidden="true" />
                <span class="max-w-[220px] truncate">{selectionChip.label}</span>
              </button>
              <button
                type="button"
                class={[
                  'inline-flex h-full shrink-0 items-center justify-center opacity-70 transition-colors hover:bg-destructive/15 hover:text-destructive hover:opacity-100',
                  isTable ? 'border-l border-border/60 px-1' : 'pr-2 pl-1'
                ]}
                aria-label="Clear catalog selection"
                title="Clear catalog selection"
                onclick={onClearSelection}
              >
                <X class="size-2.75" aria-hidden="true" />
              </button>
            </div>
          {/if}

          {#each filterChips as chip (chip.key)}
            <div
              role="listitem"
              data-status-chip="filter"
              class={[
                'inline-flex max-w-full min-w-0 items-center overflow-hidden border transition-colors',
                isTable ? 'h-5.5 rounded-[5px] text-[11.5px]' : 'h-6 rounded-full text-xs',
                chip.invalid
                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                  : 'border-border bg-card text-foreground hover:border-input'
              ]}
            >
              <button
                type="button"
                class={[
                  'inline-flex h-full min-w-0 items-center font-medium transition-colors hover:bg-secondary/60',
                  isTable ? 'px-1.75' : 'pr-1.5 pl-2.5'
                ]}
                title="{chip.title} — click to open Filters"
                onclick={onOpenFilters}
              >
                <span class="max-w-[220px] truncate">{chip.label}</span>
              </button>
              <button
                type="button"
                class={[
                  'inline-flex h-full shrink-0 items-center justify-center opacity-70 transition-colors hover:bg-destructive/15 hover:text-destructive hover:opacity-100',
                  isTable ? 'border-l border-border/60 px-1' : 'pr-2 pl-1'
                ]}
                aria-label="Remove filter {chip.label}"
                title="Remove filter"
                onclick={() => onRemoveFilter(chip.index)}
              >
                <X class="size-2.75" aria-hidden="true" />
              </button>
            </div>
          {/each}
        </div>
      {/if}

      {#if hasFilters && hasSorts}
        <span class="h-3.5 w-px shrink-0 bg-border" aria-hidden="true"></span>
      {/if}

      {#if hasSorts}
        <div
          class="flex min-w-0 flex-wrap items-center justify-end gap-1.5"
          role="list"
          aria-label="Active sorts"
        >
          <ArrowUpDown class="size-3 shrink-0 text-primary/80" aria-hidden="true" />
          {#each sortChips as chip (`${chip.index}-${chip.fieldId}`)}
            <div
              role="listitem"
              data-status-chip="sort"
              data-sort-index={chip.index}
              data-drop-position={dropTarget?.index === chip.index && draggingSort !== chip.index
                ? dropTarget.position
                : undefined}
              draggable={canReorderSorts}
              class={[
                'sort-chip relative inline-flex max-w-full min-w-0 items-center overflow-hidden border transition-all',
                isTable ? 'h-5.5 rounded-[5px] text-[11.5px]' : 'h-6 rounded-full text-xs',
                chip.invalid
                  ? 'border-destructive/40 bg-destructive/10 text-destructive'
                  : 'border-primary/30 bg-primary/10 text-primary hover:border-primary/50',
                canReorderSorts && 'cursor-grab active:cursor-grabbing',
                draggingSort === chip.index && 'opacity-45',
                dropTarget?.index === chip.index &&
                  dropTarget.position === 'before' &&
                  draggingSort !== chip.index &&
                  'drop-before',
                dropTarget?.index === chip.index &&
                  dropTarget.position === 'after' &&
                  draggingSort !== chip.index &&
                  'drop-after'
              ]}
              ondragstart={(event) => handleSortDragStart(event, chip.index)}
              ondragover={(event) => handleSortDragOver(event, chip.index)}
              ondragleave={(event) => handleSortDragLeave(event, chip.index)}
              ondrop={(event) => handleSortDrop(event, chip.index)}
              ondragend={handleSortDragEnd}
            >
              <button
                type="button"
                class={[
                  'inline-flex h-full min-w-0 items-center gap-1 font-medium transition-colors hover:bg-primary/15',
                  isTable
                    ? canReorderSorts
                      ? 'pr-1.5 pl-1'
                      : 'px-1.75'
                    : canReorderSorts
                      ? 'pr-1.5 pl-1.5'
                      : 'pr-1.5 pl-2.5'
                ]}
                aria-label="Sort by {chip.label} {chip.direction === 'asc'
                  ? 'ascending'
                  : 'descending'}, flip direction"
                title="{chip.title} — click to flip direction{canReorderSorts
                  ? ', drag to reorder'
                  : ''}"
                onclick={() => onFlipSort(chip.index)}
                onkeydown={(event) => handleSortKeydown(event, chip.index)}
              >
                {#if canReorderSorts}
                  <GripVertical class="size-3 shrink-0 opacity-60" aria-hidden="true" />
                {/if}
                <span class="max-w-[160px] truncate">{chip.label}</span>
                {#if chip.direction === 'asc'}
                  <ArrowUp class="size-3 shrink-0" aria-hidden="true" />
                {:else}
                  <ArrowDown class="size-3 shrink-0" aria-hidden="true" />
                {/if}
              </button>
              <button
                type="button"
                class={[
                  'inline-flex h-full shrink-0 items-center justify-center opacity-75 transition-colors hover:bg-destructive/20 hover:text-destructive hover:opacity-100',
                  isTable ? 'border-l border-primary/25 px-1' : 'pr-2 pl-1'
                ]}
                aria-label="Remove sort {chip.label}"
                title="Remove sort"
                onclick={() => onRemoveSort(chip.index)}
              >
                <X class="size-2.75" aria-hidden="true" />
              </button>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .sort-chip.drop-before {
    box-shadow: -2px 0 0 0 var(--primary);
  }
  .sort-chip.drop-after {
    box-shadow: 2px 0 0 0 var(--primary);
  }
</style>
