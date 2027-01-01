<script module lang="ts">
  export type ChipSelectOption = {
    value: string;
    label: string;
    color?: string | null;
    disabled?: boolean;
  };
  export type ChipSelectVariant = 'badge' | 'dot' | 'text' | 'chip-color' | 'chip-neutral';
</script>

<script lang="ts">
  import { Check, ChevronDown, LoaderCircle } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import TagChip from './TagChip.svelte';
  import type { TableColumnAlign } from './explorer';

  let {
    options,
    value,
    ariaLabel,
    variant = 'badge',
    disabled = false,
    saving = false,
    openOnMount = true,
    disabledHint = '',
    align = 'left',
    onSelect,
    onCancel,
    onTab
  }: {
    options: readonly ChipSelectOption[];
    value: string;
    ariaLabel: string;
    variant?: ChipSelectVariant;
    disabled?: boolean;
    saving?: boolean;
    openOnMount?: boolean;
    disabledHint?: string;
    align?: TableColumnAlign;
    onSelect: (nextValue: string) => void;
    onCancel: (restoreFocus?: boolean) => void;
    onTab?: (direction: -1 | 1) => void;
  } = $props();

  const uid = $props.id();
  const listboxId = `${uid}-listbox`;

  let triggerEl = $state<HTMLButtonElement | null>(null);
  let menuEl = $state<HTMLDivElement | null>(null);
  let open = $state(false);
  let pos = $state({ top: 0, left: 0, minWidth: 152 });

  const selectedOption = $derived(options.find((opt) => opt.value === value) ?? options[0]);
  const initialIndex = $derived.by(() => {
    const idx = options.findIndex((opt) => opt.value === value && !opt.disabled);
    if (idx >= 0) return idx;
    const firstEnabled = options.findIndex((opt) => !opt.disabled);
    return firstEnabled >= 0 ? firstEnabled : 0;
  });
  let highlightedIndex = $state(0);

  const alignClass = $derived(
    align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'
  );

  function updatePosition() {
    if (!triggerEl || !triggerEl.isConnected) return;
    const rect = triggerEl.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const minWidth = Math.max(156, Math.round(rect.width));
    const width = Math.min(Math.max(menuEl?.offsetWidth || minWidth, minWidth), vw - 16);
    const height = Math.min(menuEl?.offsetHeight || 240, vh - 16);
    const left = Math.max(8, Math.min(rect.left, vw - width - 8));
    const belowTop = rect.bottom + 4;
    const aboveTop = rect.top - height - 4;
    const top =
      belowTop + height <= vh - 8
        ? belowTop
        : aboveTop >= 8
          ? aboveTop
          : Math.max(8, vh - height - 8);
    pos = { top, left, minWidth };
  }

  function moveHighlight(step: 1 | -1) {
    if (!options.length) return;
    const len = options.length;
    for (let i = 1; i <= len; i++) {
      const idx = (highlightedIndex + step * i + len) % len;
      if (!options[idx].disabled) {
        highlightedIndex = idx;
        return;
      }
    }
  }

  function jumpBoundary(first: boolean) {
    const idx = first
      ? options.findIndex((opt) => !opt.disabled)
      : options.findLastIndex((opt) => !opt.disabled);
    if (idx >= 0) highlightedIndex = idx;
  }

  function choose(option: ChipSelectOption | undefined) {
    if (!option || option.disabled || disabled || saving) return;
    open = false;
    onSelect(option.value);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled || saving) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      open = false;
      onCancel(true);
      return;
    }
    if (event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      open = false;
      if (onTab) onTab(event.shiftKey ? -1 : 1);
      else onCancel(false);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        open = true;
        highlightedIndex = initialIndex;
        void tick().then(updatePosition);
      } else {
        moveHighlight(1);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        open = true;
        highlightedIndex = initialIndex;
        void tick().then(updatePosition);
      } else {
        moveHighlight(-1);
      }
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      jumpBoundary(true);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      jumpBoundary(false);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (!open) {
        open = true;
        highlightedIndex = initialIndex;
        void tick().then(updatePosition);
      } else {
        choose(options[highlightedIndex]);
      }
      return;
    }
    if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const char = event.key.toLowerCase();
      const match = options.findIndex(
        (opt) => !opt.disabled && opt.label.toLowerCase().startsWith(char)
      );
      if (match >= 0) {
        event.preventDefault();
        highlightedIndex = match;
      }
    }
  }

  const portalMenu: Attachment<HTMLElement> = (node) => {
    if (typeof document !== 'undefined' && document.body && node.parentNode !== document.body) {
      document.body.appendChild(node);
    }
    updatePosition();
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!node.contains(event.target) && !triggerEl?.contains(event.target)) {
        open = false;
        onCancel(false);
      }
    };
    const onReposition = () => updatePosition();
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
      if (node.parentNode === document.body) node.remove();
    };
  };

  onMount(() => {
    highlightedIndex = initialIndex;
    triggerEl?.focus();
    if (openOnMount) {
      open = true;
      void tick().then(updatePosition);
    }
  });
</script>

{#snippet optionBadge(opt: ChipSelectOption)}
  {#if variant === 'chip-color' || variant === 'chip-neutral'}
    {#if opt.value === ''}
      <span class="text-xs text-muted-foreground">{opt.label}</span>
    {:else}
      <TagChip
        tag={opt.label}
        size="sm"
        variant={variant === 'chip-neutral' ? 'neutral' : 'color'}
      />
    {/if}
  {:else if variant === 'badge' && opt.color}
    <span
      data-semantic-pill
      style:--pill-color={opt.color}
      class="semantic-pill inline-flex h-5 max-w-full items-center truncate rounded-full border px-2 text-[11.5px] font-medium"
    >
      {opt.label}
    </span>
  {:else if variant === 'dot' && opt.color}
    <span class="inline-flex min-w-0 items-center gap-1.5">
      <span
        class="size-2 shrink-0 rounded-full"
        style:background-color={opt.color}
        aria-hidden="true"
      ></span>
      <span class="truncate text-[13px]">{opt.label}</span>
    </span>
  {:else}
    <span class={['truncate text-[13px]', opt.value === '' && 'text-muted-foreground']}>
      {opt.label}
    </span>
  {/if}
{/snippet}

<div class="relative flex w-full min-w-0 items-center">
  <button
    bind:this={triggerEl}
    type="button"
    role="combobox"
    aria-label={ariaLabel}
    aria-expanded={open}
    aria-haspopup="listbox"
    aria-controls={open ? listboxId : undefined}
    aria-activedescendant={open && options[highlightedIndex]
      ? `${listboxId}-opt-${highlightedIndex}`
      : undefined}
    {disabled}
    class={[
      'flex min-h-7.5 w-full min-w-0 items-center gap-1.5 rounded-md border border-primary/50 bg-secondary/75 px-1.5 py-1 text-left ring-2 ring-primary/20 outline-none',
      alignClass
    ]}
    onclick={() => {
      if (disabled || saving) return;
      open = !open;
      if (open) {
        highlightedIndex = initialIndex;
        void tick().then(updatePosition);
      }
    }}
    onkeydown={handleKeydown}
  >
    <span class="flex min-w-0 flex-1 items-center {alignClass}">
      {#if selectedOption}
        {@render optionBadge(selectedOption)}
      {/if}
    </span>
    {#if saving}
      <LoaderCircle
        size={13}
        class="shrink-0 text-muted-foreground motion-safe:animate-spin"
        aria-hidden="true"
      />
    {:else}
      <ChevronDown size={13} class="shrink-0 text-muted-foreground" aria-hidden="true" />
    {/if}
  </button>

  {#if open}
    <div
      bind:this={menuEl}
      id={listboxId}
      role="listbox"
      aria-label={ariaLabel}
      class="fixed z-50 grid max-h-[min(320px,calc(100vh-16px))] gap-0.5 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      style:top="{pos.top}px"
      style:left="{pos.left}px"
      style:min-width="{pos.minWidth}px"
      {@attach portalMenu}
    >
      {#each options as opt, index (opt.value)}
        {const isSelected = $derived(opt.value === value)}
        {const isHighlighted = $derived(index === highlightedIndex)}
        <button
          id="{listboxId}-opt-{index}"
          type="button"
          role="option"
          tabindex="-1"
          aria-selected={isSelected}
          aria-disabled={opt.disabled || undefined}
          disabled={opt.disabled}
          title={opt.disabled && disabledHint ? disabledHint : undefined}
          class={[
            'flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
            opt.disabled
              ? 'cursor-not-allowed opacity-40'
              : isHighlighted
                ? 'bg-secondary text-foreground'
                : 'hover:bg-secondary/70'
          ]}
          onpointerenter={() => {
            if (!opt.disabled) highlightedIndex = index;
          }}
          onpointerdown={(event) => {
            event.preventDefault();
          }}
          onclick={() => choose(opt)}
        >
          {@render optionBadge(opt)}
          {#if isSelected}
            <Check class="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          {/if}
        </button>
      {/each}
      {#if disabledHint}
        <p
          class="m-0 border-t border-border/60 px-2 pt-1.5 pb-1 text-[11px] leading-snug text-muted-foreground"
        >
          {disabledHint}
        </p>
      {/if}
    </div>
  {/if}
</div>

<style>
  .semantic-pill {
    color: var(--pill-color);
    background-color: color-mix(in srgb, var(--pill-color) 15%, transparent);
    border-color: color-mix(in srgb, var(--pill-color) 35%, transparent);
  }
</style>
