<script lang="ts">
  import { RefreshCw } from '@lucide/svelte';

  let {
    loading,
    result,
    size
  }: {
    loading: boolean;
    result: 'success' | 'error' | undefined;
    size: number;
  } = $props();
</script>

<span class={['refresh-icon', result]}>
  <RefreshCw {size} class={loading ? 'motion-safe:animate-spin' : ''} />
</span>

<style>
  .refresh-icon {
    display: inline-flex;
  }
  .success {
    color: var(--success);
  }
  .error {
    color: var(--destructive);
  }
  @media (prefers-reduced-motion: no-preference) {
    .success,
    .error {
      animation: feedback 240ms ease-out;
    }
  }
  @keyframes feedback {
    50% {
      transform: scale(1.3);
    }
  }
</style>
