<script lang="ts">
  import { untrack } from 'svelte';
  import { Heart } from '@lucide/svelte';

  let { active, size = 15 }: { active: boolean; size?: number } = $props();
  let previous = untrack(() => active);
  let animation = $state<'on' | 'off' | null>(null);
  $effect.pre(() => {
    if (active !== previous) {
      animation = active ? 'on' : 'off';
      previous = active;
    }
  });
</script>

<span
  class={['heart', { active, on: animation === 'on', off: animation === 'off' }]}
  aria-hidden="true"
  style:--size={`${size}px`}
  onanimationend={() => (animation = null)}
>
  <span class="whole">
    <span class="filled"><Heart {size} class="size-full" fill="currentColor" /></span>
    <Heart {size} class="size-full" />
  </span>
  {#if animation === 'off'}
    <span class="fragment left"><Heart {size} class="size-full" fill="currentColor" /></span>
    <span class="fragment right"><Heart {size} class="size-full" fill="currentColor" /></span>
  {/if}
</span>

<style>
  .heart {
    position: relative;
    display: inline-flex;
    width: var(--size);
    height: var(--size);
    color: var(--surface-2, #585b70);
  }
  .heart.active {
    color: var(--destructive);
  }
  .whole,
  .fragment,
  .filled {
    position: absolute;
    inset: 0;
  }
  .filled {
    color: var(--destructive);
    clip-path: inset(100% 0 0);
  }
  .active .filled {
    clip-path: inset(0);
  }
  .fragment {
    color: var(--destructive);
    opacity: 0;
    pointer-events: none;
  }
  .left {
    clip-path: polygon(0 0, 55% 0, 40% 35%, 60% 55%, 40% 100%, 0 100%);
  }
  .right {
    clip-path: polygon(55% 0, 100% 0, 100% 100%, 40% 100%, 60% 55%, 40% 35%);
  }
  @media (prefers-reduced-motion: no-preference) {
    .heart {
      transition: transform 180ms ease-out;
    }
    :global(button:not(:disabled):is(:hover, :focus-visible)) > .heart:not(.active) {
      transform: scale(1.12) rotate(-8deg);
    }
    :global(button:not(:disabled):is(:hover, :focus-visible)) > .heart.active {
      transform: scale(1.1) rotate(8deg);
    }
    .filled {
      transition: clip-path 250ms ease-out;
    }
    .on .whole {
      animation: beat 400ms ease-out;
    }
    .off .fragment {
      animation: fall 450ms ease-in both;
    }
    .off .right {
      animation-name: fall-right;
    }
    @keyframes beat {
      35% {
        transform: scale(1.3);
      }
      65% {
        transform: scale(0.9);
      }
    }
    @keyframes fall {
      0% {
        opacity: 1;
        transform: translate(0, 0) rotate(0);
      }
      100% {
        opacity: 0;
        transform: translate(-4px, 8px) rotate(-25deg);
      }
    }
    @keyframes fall-right {
      0% {
        opacity: 1;
        transform: translate(0, 0) rotate(0);
      }
      100% {
        opacity: 0;
        transform: translate(4px, 8px) rotate(25deg);
      }
    }
  }
</style>
