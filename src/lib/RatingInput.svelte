<script lang="ts">
  import { Star, X } from '@lucide/svelte';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import RatingStar from './RatingStar.svelte';
  import type { RatingStarStep, RatingStyle } from './explorer';
  import { formatRatingNumber } from './explorer-formatting';

  const stars = [1, 2, 3, 4, 5].map((star) => ({
    star,
    half: star * 2 - 1,
    full: star * 2,
    quarters: [Math.max(1, star * 2 - 1.5), star * 2 - 1, star * 2 - 0.5, star * 2] as const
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
    style = 'stars',
    starStep = 'half',
    locale = '',
    precision = null,
    resetKey
  }: {
    value: number | null;
    onchange: (next: number | null) => void;
    disabled?: boolean;
    label?: string;
    compact?: boolean;
    style?: RatingStyle;
    starStep?: RatingStarStep;
    locale?: string;
    precision?: number | null;
    resetKey?: unknown;
  } = $props();

  const uid = $props.id();
  const labelId = `${uid}-rating-label`;
  const inputId = `${uid}-rating-input`;
  const radioRefs = new Map<number, HTMLButtonElement>();

  function bindRadio(score: number) {
    return (element: Element) => {
      if (element instanceof HTMLButtonElement) radioRefs.set(score, element);
      return () => {
        if (radioRefs.get(score) === element) radioRefs.delete(score);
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
  const isNumericMode = $derived(
    style === 'numeric-10' || style === 'numeric-5' || style === 'badge'
  );
  const isFiveScale = $derived(style === 'numeric-5');
  const isQuarter = $derived(starStep === 'quarter');
  const readoutText = $derived.by(() => {
    if (value === null) return 'Unrated';
    if (style === 'stars') return `${value / 2} / 5`;
    return formatRatingNumber(value, style === 'stars-numeric' ? 'numeric-10' : style, {
      locale,
      precision
    });
  });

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

  function handleNumericInput(raw: string) {
    if (disabled) return;
    const trimmed = raw.trim();
    if (trimmed === '') {
      onchange(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const scaled = isFiveScale ? parsed * 2 : parsed;
    const snapped = Math.round(scaled * 2) / 2;
    if (snapped >= 1 && snapped <= 10) {
      onchange(snapped);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (disabled) return;
    const step = isQuarter ? 0.5 : 1;
    let next: number | null | undefined;
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowUp':
        next = value === null ? 1 : Math.min(10, value + step);
        break;
      case 'ArrowLeft':
      case 'ArrowDown':
        next = value === null ? 1 : Math.max(1, value - step);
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
    radioRefs.get(next ?? 1)?.focus();
  }
</script>

<div class="grid min-w-0 gap-1.5">
  {#if !compact}
    <span class="text-sm font-medium text-foreground" id={labelId}>{label}</span>
  {/if}
  <div class={['flex flex-wrap items-center gap-2', compact ? 'min-h-7' : 'min-h-9']}>
    {#if isNumericMode}
      <Input
        id={inputId}
        type="number"
        min={isFiveScale ? 0.5 : 1}
        max={isFiveScale ? 5 : 10}
        step={isFiveScale ? 0.25 : 0.5}
        placeholder={isFiveScale ? '0.5–5' : '1–10'}
        aria-labelledby={compact ? undefined : labelId}
        aria-label={compact ? label : undefined}
        class="h-8 w-24 bg-background tabular-nums"
        {disabled}
        value={value === null ? '' : String(isFiveScale ? value / 2 : value)}
        oninput={(event) => handleNumericInput(event.currentTarget.value)}
      />
      {#if style === 'badge' && value !== null}
        <Badge
          variant="secondary"
          class="h-6 gap-1 rounded-full px-2 text-xs font-semibold tabular-nums"
        >
          <Star
            class="size-3 fill-[var(--rating,#f9e2af)] text-[var(--rating,#f9e2af)]"
            aria-hidden="true"
          />
          {readoutText}
        </Badge>
      {:else}
        <span class="text-xs text-muted-foreground tabular-nums">{readoutText}</span>
      {/if}
    {:else}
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
            {#if isQuarter}
              {#each item.quarters as qScore, qi (`${item.star}-${qi}`)}
                {#if item.star > 1 || qi > 0}
                  <button
                    {@attach bindRadio(qScore)}
                    type="button"
                    role="radio"
                    class="absolute inset-y-0 w-1/4 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-ring"
                    style:left="{qi * 25}%"
                    aria-label={starLabel(qScore)}
                    aria-checked={value === qScore}
                    tabindex={activeTabScore === qScore ? 0 : -1}
                    {disabled}
                    onmouseenter={() => (hoverRating = qScore)}
                    onclick={() => selectScore(qScore)}
                    onkeydown={handleKeydown}
                  ></button>
                {/if}
              {/each}
            {:else}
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
            {/if}
          </span>
        {/each}
      </div>
      <span class="text-xs text-muted-foreground tabular-nums">{readoutText}</span>
    {/if}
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
