<script lang="ts">
  import { Film, Tv } from '@lucide/svelte';
  import type { CatalogEntry } from './catalog';

  let {
    entry,
    compact = false,
    fit = 'cover',
    radius,
    showTitle = true
  }: {
    entry: CatalogEntry;
    compact?: boolean;
    fit?: 'cover' | 'contain';
    radius?: number;
    showTitle?: boolean;
  } = $props();

  let brokenUrl = $state<string | null>(null);
  const src = $derived(entry.poster && entry.poster !== brokenUrl ? entry.poster : null);
</script>

<div
  class={['poster', compact && 'poster-compact']}
  style:border-radius={radius !== undefined ? `${radius}px` : undefined}
>
  {#if src}
    <img
      {src}
      loading="lazy"
      alt=""
      style:object-fit={fit}
      onerror={() => {
        brokenUrl = entry.poster;
      }}
    />
  {:else if entry.format === 'series'}
    <Tv size={26} aria-hidden="true" />
    {#if showTitle && !compact}<strong>{entry.title}</strong>{/if}
  {:else}
    <Film size={26} aria-hidden="true" />
    {#if showTitle && !compact && entry.format === 'movie'}<strong>{entry.title}</strong>{/if}
  {/if}
</div>

<style>
  .poster {
    width: 100%;
    aspect-ratio: 2/3;
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 12px;
    align-items: center;
    justify-content: center;
    color: #e3e6ff;
    background:
      linear-gradient(#18182577, #18182599),
      url('/night.svg') center/cover;
    overflow: hidden;
    border-radius: 10px;
  }
  .poster-compact {
    width: 46px;
    border-radius: 5px;
  }
  .poster img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  .poster strong {
    text-align: center;
    font: 800 19px/1.2 var(--display);
    padding: 0 10%;
    overflow-wrap: anywhere;
  }
</style>
