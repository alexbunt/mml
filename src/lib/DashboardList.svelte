<script lang="ts" generics="T">
  import { tick, untrack, type Snippet } from 'svelte';
  import { createVirtualizer, defaultRangeExtractor } from '@tanstack/svelte-virtual';
  import type { Attachment } from 'svelte/attachments';

  let {
    items,
    getKey,
    label,
    children,
    isFocusable = () => true
  }: {
    items: T[];
    getKey: (item: T) => string;
    label: string;
    children: Snippet<[T, number]>;
    isFocusable?: (item: T) => boolean;
  } = $props();
  let viewport = $state<HTMLDivElement>();
  let focusedKey = $state<string>();
  let pendingKey = $state<string>();
  const virtualizer = createVirtualizer<HTMLDivElement, HTMLElement>({
    count: 0,
    getScrollElement: () => viewport ?? null,
    estimateSize: () => 72,
    initialRect: { width: 0, height: 600 },
    overscan: 5
  });
  $effect(() => {
    const current = items;
    const focused = focusedKey ? current.findIndex((item) => getKey(item) === focusedKey) : -1;
    const pending = pendingKey ? current.findIndex((item) => getKey(item) === pendingKey) : -1;
    untrack(() =>
      $virtualizer.setOptions({
        count: current.length,
        getItemKey: (index) => getKey(current[index]),
        rangeExtractor: (range) => {
          const indexes = defaultRangeExtractor(range);
          const count = indexes.length;
          if (focused >= 0 && !indexes.includes(focused)) indexes.push(focused);
          if (pending >= 0 && !indexes.includes(pending)) indexes.push(pending);
          if (indexes.length !== count) indexes.sort((a, b) => a - b);
          return indexes;
        }
      })
    );
  });
  const measureRow: Attachment<HTMLElement> = (node) => {
    untrack(() => $virtualizer.measureElement(node));
    return () => untrack(() => $virtualizer.measureElement(null));
  };
  async function navigate(event: KeyboardEvent) {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const row = target.closest<HTMLElement>('[data-index]');
    if (!row) return;
    const buttons = Array.from(row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    const backwards = event.shiftKey;
    if (target !== (backwards ? buttons[0] : buttons.at(-1))) return;
    const step = backwards ? -1 : 1;
    let next = Number(row.dataset.index) + step;
    while (next >= 0 && next < items.length && !isFocusable(items[next])) next += step;
    if (next < 0 || next >= items.length) return;
    const mounted = viewport?.querySelector<HTMLElement>(`[data-index="${next}"]`);
    if (mounted?.querySelector('button:not(:disabled)')) return;
    event.preventDefault();
    // Mount the destination before transferring focus; scroll events may arrive after tick().
    const key = getKey(items[next]);
    pendingKey = key;
    await tick();
    if (pendingKey !== key) return;
    const index = items.findIndex((item) => getKey(item) === key);
    if (document.activeElement === target && index >= 0) {
      const nextRow = viewport?.querySelector<HTMLElement>(`[data-index="${index}"]`);
      const nextButtons = nextRow?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      (backwards ? nextButtons?.[nextButtons.length - 1] : nextButtons?.[0])?.focus();
    }
    pendingKey = undefined;
  }
</script>

<svelte:document
  onfocusin={(event) => {
    const target = event.target;
    const row =
      target instanceof Element && viewport?.contains(target)
        ? target.closest<HTMLElement>('[data-index]')
        : null;
    focusedKey = row ? getKey(items[Number(row.dataset.index)]) : undefined;
  }}
/>
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="viewport"
  bind:this={viewport}
  role="region"
  aria-label={label}
  tabindex="0"
  onkeydown={navigate}
>
  <div class="space" style:height={`${$virtualizer.getTotalSize()}px`}>
    {#each $virtualizer.getVirtualItems() as row (row.key)}
      <div
        class="virtual-row"
        data-index={row.index}
        {@attach measureRow}
        style:transform={`translateY(${row.start}px)`}
      >
        {@render children(items[row.index], row.index)}
      </div>
    {/each}
  </div>
</div>

<style>
  .viewport {
    max-height: min(70vh, 800px);
    overflow-y: auto;
  }
  .space {
    position: relative;
    width: 100%;
  }
  .virtual-row {
    position: absolute;
    top: 0;
    left: 0;
    width: 100%;
  }
</style>
