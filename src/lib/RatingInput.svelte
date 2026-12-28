<script lang="ts">
  import { X } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import RatingStar from './RatingStar.svelte';

  const stars = [1, 2, 3, 4, 5].map((star) => ({
    star,
    half: star * 2 - 1,
    full: star * 2
  }));

  function starLabel(score: number): string {
    const count = score / 2;
    return `${count} ${count === 1 ? 'star' : 'stars'}`;
  }

  let {
    value,
    onchange,
    disabled = false,
    label = 'Rating',
    compact = false,
    resetKey
  }: {
    value: number | null;
    onchange: (next: number | null) => void;
    disabled?: boolean;
    label?: string;
    compact?: boolean;
    resetKey?: unknown;
  } = $props();

  const uid = $props.id();
  const labelId = `${uid}-rating-label`;
  const radioRefs: (HTMLButtonElement | null)[] = [];

  function bindRadio(score: number) {
    return (element: Element) => {
      radioRefs[score] = element instanceof HTMLButtonElement ? element : null;
      return () => {
        if (radioRefs[score] === element) radioRefs[score] = null;
      };
    };
  }

  let hoverRating = $derived.by((): number | null => {
    void value;
    void resetKey;
    return null;
  });
  let displayRating = $derived(hoverRating ?? value);
  let activeTabScore = $derived(value ?? 1);

  function selectScore(score: number) {
    if (disabled) return;
    hoverRating = null;
    onchange(value === score ? null : score);
  }

  function clear() {
    if (disabled) return;
    hoverRating = null;
    onchange(null);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled) return;
    let next: number | null | undefined;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = value === null ? 1 : Math.min(10, value + 1);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = value === null ? 1 : Math.max(1, value - 1);
        break;
      case 'Home':
        next = 1;
        break;
      case 'End':
        next = 10;
        break;
      case 'Delete':
      case 'Backspace':
      case '0':
        next = null;
        break;
      default:
        return;
    }
    event.preventDefault();
    hoverRating = null;
    if (next !== value) onchange(next);
    radioRefs[next ?? 1]?.focus();
  }
</script>

<div class="grid min-w-0 gap-1.5">
  {#if !compact}
    <span class="text-sm font-medium text-foreground" id={labelId}>{label}</span>
  {/if}
  <div class={['flex flex-wrap items-center gap-2', compact ? 'min-h-7' : 'min-h-9']}>
    <div
      class="inline-flex items-center gap-0.5"
      role="radiogroup"
      tabindex="-1"
      aria-labelledby={compact ? undefined : labelId}
      aria-label={compact ? label : undefined}
      onmouseleave={() => (hoverRating = null)}
    >
      {#each stars as item (item.star)}
        <span class={['relative shrink-0', compact ? 'size-5' : 'size-6']}>
          <span class="pointer-events-none absolute inset-0 flex items-center justify-center">
            <RatingStar star={item.star} rating={displayRating} size={compact ? 16 : 22} />
          </span>
          <button
            {@attach bindRadio(item.half)}
            type="button"
            role="radio"
            class="absolute inset-y-0 left-0 w-1/2 rounded-l bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={starLabel(item.half)}
            aria-checked={value === item.half}
            tabindex={activeTabScore === item.half ? 0 : -1}
            {disabled}
            onmouseenter={() => (hoverRating = item.half)}
            onclick={() => selectScore(item.half)}
            onkeydown={handleKeydown}
          ></button>
          <button
            {@attach bindRadio(item.full)}
            type="button"
            role="radio"
            class="absolute inset-y-0 right-0 w-1/2 rounded-r bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-ring"
            aria-label={starLabel(item.full)}
            aria-checked={value === item.full}
            tabindex={activeTabScore === item.full ? 0 : -1}
            {disabled}
            onmouseenter={() => (hoverRating = item.full)}
            onclick={() => selectScore(item.full)}
            onkeydown={handleKeydown}
          ></button>
        </span>
      {/each}
    </div>
    <span class="text-xs text-muted-foreground tabular-nums">
      {value !== null ? `${value / 2} / 5` : 'Unrated'}
    </span>
    {#if value !== null}
      <Button
        variant="ghost"
        size="icon-xs"
        class="size-5.5 rounded-full text-muted-foreground hover:text-foreground"
        aria-label="Clear rating"
        {disabled}
        onclick={clear}
      >
        <X class="size-3.5" />
      </Button>
    {/if}
  </div>
</div>
