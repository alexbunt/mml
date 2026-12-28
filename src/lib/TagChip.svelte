<script lang="ts">
  import { X } from '@lucide/svelte';
  import { badgeVariants } from './components/ui/badge/index.js';
  import { tagColor } from './tag-colors';
  import { cn } from './utils';

  let {
    tag,
    removable = false,
    disabled = false,
    size = 'default',
    onRemove
  }: {
    tag: string;
    removable?: boolean;
    disabled?: boolean;
    size?: 'sm' | 'default';
    onRemove?: (tag: string) => void;
  } = $props();

  const color = $derived(tagColor(tag));
</script>

<span
  data-slot="badge"
  data-tag-chip
  style:--tag-color={color}
  class={cn(
    badgeVariants({ variant: 'outline' }),
    'tag-chip max-w-full rounded-full font-medium',
    size === 'sm' ? 'h-5 gap-1 px-1.5 py-0 text-[11.5px]' : 'h-6 gap-1 px-2 py-0.5 text-xs',
    removable && 'pr-1'
  )}
>
  <span class="truncate">{tag}</span>
  {#if removable}
    <button
      type="button"
      class="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-current opacity-75 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-1 disabled:cursor-not-allowed disabled:opacity-40"
      aria-label="Remove tag {tag}"
      {disabled}
      onclick={(event) => {
        event.stopPropagation();
        onRemove?.(tag);
      }}
    >
      <X class="size-2.5" aria-hidden="true" />
    </button>
  {/if}
</span>

<style>
  .tag-chip {
    color: var(--tag-color);
    background-color: color-mix(in srgb, var(--tag-color) 16%, transparent);
    border-color: color-mix(in srgb, var(--tag-color) 36%, transparent);
  }
</style>
