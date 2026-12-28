<script lang="ts">
  import { untrack } from 'svelte';
  import { Star } from '@lucide/svelte';

  let {
    star,
    rating,
    size = 15
  }: { star: number; rating: number | null; size?: number } = $props();
  let fill = $derived(
    rating === null ? 0 : Math.max(0, Math.min(1, rating / 2 - (star - 1))) * 100
  );
  let prev = untrack(() => rating ?? 0);
  let delay = $state(0);
  $effect.pre(() => {
    const next = rating ?? 0;
    if (next !== prev) {
      const from = Math.ceil(prev / 2);
      const to = Math.ceil(next / 2);
      const step = next > prev ? star - from - 1 : from - star;
      delay = Math.abs(to - from) > 1 && step > 0 ? step * 15 : 0;
      prev = next;
    }
  });
</script>

<span
  class="icon"
  aria-hidden="true"
  style:--size={`${size}px`}
  style:--fill={`${fill}%`}
  style:--delay={`${delay}ms`}
>
  <span class="empty"><Star {size} class="size-full" /></span>
  <span class="fill"><Star {size} class="size-full" fill="currentColor" /></span>
</span>

<style>
  .icon {
    position: relative;
    display: block;
    width: var(--size);
    height: var(--size);
  }
  .empty,
  .fill {
    position: absolute;
    inset: 0;
  }
  .empty {
    color: var(--input);
  }
  .fill {
    color: var(--rating, #f9e2af);
    clip-path: inset(0 calc(100% - var(--fill)) 0 0);
  }
  @media (prefers-reduced-motion: no-preference) {
    .fill {
      transition: clip-path 90ms ease-out var(--delay);
    }
  }
</style>
