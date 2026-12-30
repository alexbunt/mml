<script>
  import ImpeccableLiveRoot from '../lib/impeccable/ImpeccableLiveRoot.svelte?impeccable-live=598ee60a';
  let { children } = $props();
</script>

<!-- impeccable-live-svelte-start -->
<ImpeccableLiveRoot />
<!-- impeccable-live-svelte-end -->
{@render children?.()}
