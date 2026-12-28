<script lang="ts">
  import { X } from '@lucide/svelte';
  import { badgeVariants } from './components/ui/badge/index.js';
  import { tagColor } from './tag-colors';
  import { cn } from './utils';

  let {
    tag,
    removable = false,
    disabled = false,
    entering = false,
    size = 'default',
    onRemove
  }: {
    tag: string;
    removable?: boolean;
    disabled?: boolean;
    entering?: boolean;
    size?: 'sm' | 'default';
    onRemove?: (tag: string, event?: MouseEvent) => void;
  } = $props();

  const color = $derived(tagColor(tag));

  function measureOutline(svg: SVGSVGElement) {
    const parent = svg.parentElement;
    const rect = svg.querySelector('rect');
    if (!parent || !rect) return;
    const w = Math.max(2, parent.offsetWidth);
    const h = Math.max(2, parent.offsetHeight);
    const r = (h - 1) / 2;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.style.width = `${w}px`;
    svg.style.height = `${h}px`;
    rect.setAttribute('width', String(w - 1));
    rect.setAttribute('height', String(h - 1));
    rect.setAttribute('rx', String(r));
    rect.setAttribute('ry', String(r));
  }
</script>

<span
  data-slot="badge"
  data-tag-chip
  data-entering={entering || undefined}
  style:--tag-color={color}
  class={cn(
    badgeVariants({ variant: 'outline' }),
    'tag-chip relative max-w-full rounded-full font-medium',
    size === 'sm' ? 'h-5 gap-1 px-1.5 py-0 text-[11.5px]' : 'h-6 gap-1 px-2 py-0.5 text-xs',
    removable && 'pr-1'
  )}
>
  <span class="truncate">{tag}</span>
  {#if removable}
    <button
      type="button"
      class="tag-remove-btn inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-current opacity-75 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-1 disabled:cursor-not-allowed disabled:opacity-40"
      aria-label="Remove tag {tag}"
      {disabled}
      onclick={(event) => {
        event.stopPropagation();
        onRemove?.(tag, event);
      }}
    >
      <X class="size-2.5" aria-hidden="true" />
    </button>
  {/if}
  {#if entering}
    <svg
      {@attach measureOutline}
      class="tag-outline-svg pointer-events-none absolute -inset-px overflow-visible"
      aria-hidden="true"
    >
      <rect
        class="tag-outline-path"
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
</span>

<style>
  .tag-chip {
    color: var(--tag-color);
    background-color: color-mix(in srgb, var(--tag-color) 16%, transparent);
    border-color: color-mix(in srgb, var(--tag-color) 36%, transparent);
  }

  @media (prefers-reduced-motion: no-preference) {
    .tag-chip[data-entering] {
      animation: tag-fill-in 260ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }

    .tag-chip[data-entering] .tag-remove-btn {
      animation: tag-remove-fade 240ms ease-out forwards;
    }

    .tag-outline-path {
      color: color-mix(in srgb, var(--tag-color) 70%, transparent);
      stroke-dasharray: 1;
      stroke-dashoffset: 1;
      animation: tag-outline-draw 260ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .tag-outline-svg {
      display: none;
    }
  }

  @keyframes tag-outline-draw {
    0% {
      stroke-dashoffset: 1;
      opacity: 0.95;
    }
    65% {
      stroke-dashoffset: 0;
      opacity: 0.95;
    }
    100% {
      stroke-dashoffset: 0;
      opacity: 0;
    }
  }

  @keyframes tag-fill-in {
    0% {
      color: var(--foreground);
      background-color: transparent;
      border-color: transparent;
    }
    44% {
      color: var(--tag-color);
      background-color: transparent;
      border-color: transparent;
    }
    100% {
      color: var(--tag-color);
      background-color: color-mix(in srgb, var(--tag-color) 16%, transparent);
      border-color: color-mix(in srgb, var(--tag-color) 36%, transparent);
    }
  }

  @keyframes tag-remove-fade {
    0%,
    45% {
      opacity: 0;
    }
    100% {
      opacity: 0.75;
    }
  }
</style>
