<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    ArrowUp,
    ArrowUpDown,
    GripVertical,
    ListChecks,
    SlidersHorizontal,
    X
  } from '@lucide/svelte';
  import type { ExplorerContext, ExplorerQueryConfig } from './explorer';
  import { buildFilterChips, buildSelectionChip, buildSortChips } from './explorer-status';
  import {
    CHIP_ENTER_DURATION,
    chipSmolderOut,
    clearSmolderState,
    measurePillOutline,
    prefersReducedMotion
  } from './motion';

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
  const filterChips = $derived.by(() => {
    const built = buildFilterChips(query.filter, context.fields, baseline ? baseline.filter : null);
    const seen = new Map<string, number>();
    return built.map((chip) => {
      const sig = `${chip.label}|${chip.title}|${chip.invalid ? 1 : 0}`;
      const count = seen.get(sig) ?? 0;
      seen.set(sig, count + 1);
      return { ...chip, key: `${sig}#${count}` };
    });
  });
  const sortChips = $derived.by(() => {
    const built = buildSortChips(query.sorts, context.fields, baseline ? baseline.sorts : null);
    const seen = new Map<string, number>();
    return built.map((chip) => {
      const count = seen.get(chip.fieldId) ?? 0;
      seen.set(chip.fieldId, count + 1);
      return { ...chip, key: `${chip.fieldId}-${count}` };
    });
  });
  const hasFilters = $derived(Boolean(selectionChip || filterChips.length));
  const hasSorts = $derived(sortChips.length > 0);
  const canReorderSorts = $derived(sortChips.length > 1);

  let draggingSort = $state<number | null>(null);
  let dropTarget = $state<{ index: number; position: 'before' | 'after' } | null>(null);

  const enteringChips = new SvelteSet<string>();
  const enterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const removeOrigins = new Map<string, { x: number; y: number }>();
  let knownChipKeys: Set<string> | null = null;

  onDestroy(() => {
    for (const timer of enterTimers.values()) clearTimeout(timer);
    enterTimers.clear();
  });

  function clearEnteringChip(key: string) {
    const prev = enterTimers.get(key);
    if (prev !== undefined) {
      clearTimeout(prev);
      enterTimers.delete(key);
    }
    enteringChips.delete(key);
  }

  $effect(() => {
    const current = new Set<string>();
    if (selectionChip) current.add('selection');
    for (const chip of filterChips) current.add(`filter:${chip.key}`);
    for (const chip of sortChips) current.add(`sort:${chip.key}`);
    untrack(() => {
      if (knownChipKeys === null) {
        knownChipKeys = current;
        return;
      }
      if (!prefersReducedMotion()) {
        for (const key of current) {
          if (!knownChipKeys.has(key)) {
            clearEnteringChip(key);
            enteringChips.add(key);
            enterTimers.set(
              key,
              setTimeout(() => {
                enteringChips.delete(key);
                enterTimers.delete(key);
              }, CHIP_ENTER_DURATION)
            );
          }
        }
      }
      for (const key of knownChipKeys) {
        if (!current.has(key)) clearEnteringChip(key);
      }
      knownChipKeys = current;
    });
  });

  function captureOrigin(key: string, event: MouseEvent) {
    if ((event.clientX !== 0 || event.clientY !== 0) && event.currentTarget instanceof Element) {
      const slot =
        event.currentTarget.closest('.chip-slot') ??
        event.currentTarget.closest('[data-status-chip]');
      if (slot) {
        const rect = slot.getBoundingClientRect();
        removeOrigins.set(key, { x: event.clientX - rect.left, y: event.clientY - rect.top });
      }
    }
    clearEnteringChip(key);
  }

  function statusChipOut(node: Element, { key }: { key: string }) {
    const origin = removeOrigins.get(key);
    removeOrigins.delete(key);
    return chipSmolderOut(node, {
      gap: 6,
      origin,
      defaultRightInset: 10,
      radius: isTable ? '5px' : '9999px'
    });
  }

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

{#snippet filterChipItem(
  chipKey: string,
  kind: 'selection' | 'filter',
  label: string,
  title: string,
  danger: boolean,
  removeLabel: string,
  removeTitle: string,
  onremove: () => void,
  withSelectionIcon = false
)}
  <span
    class="chip-slot relative inline-flex max-w-full min-w-0 shrink-0 items-center"
    out:statusChipOut={{ key: chipKey }}
    onintrostart={(event) => {
      const node = event.currentTarget;
      node.removeAttribute('inert');
      node.removeAttribute('aria-hidden');
      node.style.pointerEvents = '';
      clearSmolderState(node);
    }}
    onoutrostart={(event) => {
      const node = event.currentTarget;
      node.setAttribute('inert', '');
      node.setAttribute('aria-hidden', 'true');
      node.style.pointerEvents = 'none';
    }}
    onoutroend={(event) => clearSmolderState(event.currentTarget)}
  >
    <div
      role="listitem"
      data-status-chip={kind}
      data-entering={enteringChips.has(chipKey) || undefined}
      class={[
        'status-chip relative inline-flex max-w-full min-w-0 items-center border transition-colors',
        isTable ? 'h-5.5 rounded-[5px] text-[11.5px]' : 'h-6 rounded-full text-xs',
        danger
          ? 'border-destructive/40 bg-destructive/10 text-destructive'
          : 'border-border bg-card text-foreground hover:border-input'
      ]}
    >
      <button
        type="button"
        class={[
          'inline-flex h-full min-w-0 items-center font-medium transition-colors hover:bg-secondary/60',
          withSelectionIcon && 'gap-1',
          isTable ? 'rounded-l-[4px] px-1.75' : 'rounded-l-full pr-1.5 pl-2.5'
        ]}
        title="{title} — click to open Filters"
        onclick={onOpenFilters}
      >
        {#if withSelectionIcon}
          <ListChecks class="size-3 shrink-0 opacity-75" aria-hidden="true" />
        {/if}
        <span class="max-w-[220px] truncate">{label}</span>
      </button>
      <button
        type="button"
        class={[
          'inline-flex h-full shrink-0 items-center justify-center opacity-70 transition-colors hover:bg-destructive/15 hover:text-destructive hover:opacity-100',
          isTable ? 'rounded-r-[4px] border-l border-border/60 px-1' : 'rounded-r-full pr-2 pl-1'
        ]}
        aria-label={removeLabel}
        title={removeTitle}
        onclick={(event) => {
          captureOrigin(chipKey, event);
          onremove();
        }}
      >
        <X class="size-2.75" aria-hidden="true" />
      </button>
      {#if enteringChips.has(chipKey)}
        <svg
          {@attach measurePillOutline}
          class="status-outline-svg pointer-events-none absolute -inset-px overflow-visible"
          aria-hidden="true"
        >
          <rect
            class="status-outline-path"
            x="0.5"
            y="0.5"
            width="1"
            height="1"
            rx="10"
            ry="10"
            pathLength="1"
            fill="none"
            stroke="currentColor"
            stroke-width="1.25"
            stroke-linecap="round"
          />
        </svg>
      {/if}
    </div>
  </span>
{/snippet}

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

  <div
    class="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1.5 empty:hidden"
    data-status-chips
  >
    <div
      class="flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden"
      role={hasFilters ? 'list' : undefined}
      aria-label={hasFilters ? 'Active filters' : undefined}
      aria-hidden={!hasFilters || undefined}
    >
      {#if hasFilters}
        <SlidersHorizontal class="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/if}
      {#if selectionChip}
        {@render filterChipItem(
          'selection',
          'selection',
          selectionChip.label,
          selectionChip.title,
          selectionChip.hasUnavailable,
          'Clear catalog selection',
          'Clear catalog selection',
          onClearSelection,
          true
        )}
      {/if}

      {#each filterChips as chip (chip.key)}
        {@render filterChipItem(
          `filter:${chip.key}`,
          'filter',
          chip.label,
          chip.title,
          chip.invalid,
          `Remove filter ${chip.label}`,
          'Remove filter',
          () => onRemoveFilter(chip.index)
        )}
      {/each}
    </div>

    {#if hasFilters && hasSorts}
      <span class="h-3.5 w-px shrink-0 bg-border" aria-hidden="true"></span>
    {/if}

    <div
      class="flex min-w-0 flex-wrap items-center justify-end gap-1.5 empty:hidden"
      role={hasSorts ? 'list' : undefined}
      aria-label={hasSorts ? 'Active sorts' : undefined}
      aria-hidden={!hasSorts || undefined}
    >
      {#if hasSorts}
        <ArrowUpDown class="size-3 shrink-0 text-primary/80" aria-hidden="true" />
      {/if}
      {#each sortChips as chip (chip.key)}
        <span
          class="chip-slot relative inline-flex max-w-full min-w-0 shrink-0 items-center"
          out:statusChipOut={{ key: `sort:${chip.key}` }}
          onintrostart={(event) => {
            const node = event.currentTarget;
            node.removeAttribute('inert');
            node.removeAttribute('aria-hidden');
            node.style.pointerEvents = '';
            clearSmolderState(node);
          }}
          onoutrostart={(event) => {
            const node = event.currentTarget;
            node.setAttribute('inert', '');
            node.setAttribute('aria-hidden', 'true');
            node.style.pointerEvents = 'none';
          }}
          onoutroend={(event) => clearSmolderState(event.currentTarget)}
        >
          <div
            role="listitem"
            data-status-chip="sort"
            data-entering={enteringChips.has(`sort:${chip.key}`) || undefined}
            data-sort-index={chip.index}
            data-drop-position={dropTarget?.index === chip.index && draggingSort !== chip.index
              ? dropTarget.position
              : undefined}
            draggable={canReorderSorts}
            class={[
              'status-chip sort-chip relative inline-flex max-w-full min-w-0 items-center border transition-all',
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
                    ? 'rounded-l-[4px] pr-1.5 pl-1'
                    : 'rounded-l-[4px] px-1.75'
                  : canReorderSorts
                    ? 'rounded-l-full pr-1.5 pl-1.5'
                    : 'rounded-l-full pr-1.5 pl-2.5'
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
              <ArrowUp
                class={[
                  'size-3 shrink-0 transition-transform duration-180 ease-out motion-reduce:transition-none',
                  chip.direction === 'desc' && 'rotate-180'
                ]}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              class={[
                'inline-flex h-full shrink-0 items-center justify-center opacity-75 transition-colors hover:bg-destructive/20 hover:text-destructive hover:opacity-100',
                isTable
                  ? 'rounded-r-[4px] border-l border-primary/25 px-1'
                  : 'rounded-r-full pr-2 pl-1'
              ]}
              aria-label="Remove sort {chip.label}"
              title="Remove sort"
              onclick={(event) => {
                captureOrigin(`sort:${chip.key}`, event);
                onRemoveSort(chip.index);
              }}
            >
              <X class="size-2.75" aria-hidden="true" />
            </button>
            {#if enteringChips.has(`sort:${chip.key}`)}
              <svg
                {@attach measurePillOutline}
                class="status-outline-svg pointer-events-none absolute -inset-px overflow-visible"
                aria-hidden="true"
              >
                <rect
                  class="status-outline-path"
                  x="0.5"
                  y="0.5"
                  width="1"
                  height="1"
                  rx="10"
                  ry="10"
                  pathLength="1"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.25"
                  stroke-linecap="round"
                />
              </svg>
            {/if}
          </div>
        </span>
      {/each}
    </div>
  </div>
</div>

<style>
  .sort-chip.drop-before {
    box-shadow: -2px 0 0 0 var(--primary);
  }
  .sort-chip.drop-after {
    box-shadow: 2px 0 0 0 var(--primary);
  }

  @media (prefers-reduced-motion: no-preference) {
    .status-chip[data-entering] {
      animation: status-chip-fade 260ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }

    .status-outline-path {
      color: color-mix(in srgb, currentColor 65%, transparent);
      stroke-dasharray: 1;
      stroke-dashoffset: 1;
      animation: status-outline-draw 260ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .status-outline-svg {
      display: none;
    }
  }

  @keyframes status-outline-draw {
    0% {
      stroke-dashoffset: 1;
      opacity: 0.9;
    }
    65% {
      stroke-dashoffset: 0;
      opacity: 0.9;
    }
    100% {
      stroke-dashoffset: 0;
      opacity: 0;
    }
  }

  @keyframes status-chip-fade {
    0%,
    40% {
      background-color: transparent;
      border-color: transparent;
    }
  }
</style>
