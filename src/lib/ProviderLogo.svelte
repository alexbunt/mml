<script lang="ts">
  import { Globe } from '@lucide/svelte';

  let {
    provider,
    height = 16
  }: {
    provider: string | null;
    height?: number;
  } = $props();

  const uid = $props.id();
  const normalized = $derived(provider?.toLowerCase() ?? '');
</script>

{#if normalized === 'tmdb'}
  <svg
    viewBox="0 0 112 24"
    height={height}
    class="block w-auto shrink-0"
    role="img"
    aria-hidden="true"
  >
    <defs>
      <linearGradient id="{uid}-tmdb" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="#90cea1" />
        <stop offset="100%" stop-color="#01b4e4" />
      </linearGradient>
    </defs>
    <text
      x="0"
      y="18.5"
      fill="url(#{uid}-tmdb)"
      font-family="system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif"
      font-size="20"
      font-weight="900"
      letter-spacing="0.04em"
    >
      TMDB
    </text>
    <rect x="74" y="4.5" width="38" height="15" rx="7.5" fill="url(#{uid}-tmdb)" />
  </svg>
{:else}
  <span class="inline-flex items-center gap-1 text-[11.5px] font-semibold uppercase">
    <Globe class="size-3.5 shrink-0" aria-hidden="true" />
    {#if provider}<span>{provider}</span>{/if}
  </span>
{/if}
