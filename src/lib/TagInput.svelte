<script lang="ts">
  import { onDestroy } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { SvelteSet } from 'svelte/reactivity';
  import TagChip from './TagChip.svelte';
  import { splitTagDraft } from './tag-colors';

  const ENTER_DURATION = 280;
  const BURN_DURATION = 340;
  const BURN_SPARKS = [
    { frac: 1, delay: 0, dx: 5, dy: -13, size: 3, color: '#f9e2af' },
    { frac: 0.92, delay: 20, dx: -4, dy: -16, size: 2.5, color: '#fab387' },
    { frac: 0.7, delay: 65, dx: 4, dy: -14, size: 2.5, color: '#ff6b4a' },
    { frac: 0.52, delay: 110, dx: -5, dy: -17, size: 3, color: '#f9e2af' },
    { frac: 0.3, delay: 155, dx: 3, dy: -13, size: 2, color: '#fab387' },
    { frac: 0.14, delay: 195, dx: -4, dy: -15, size: 2.5, color: '#f38ba8' }
  ] as const;

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    );
  }

  let {
    tags = $bindable<string[]>([]),
    draft = $bindable(''),
    ref = $bindable<HTMLInputElement | null>(null),
    id,
    'aria-label': ariaLabel,
    placeholder = 'Add tag, separate with comma',
    disabled = false,
    readonly = false,
    compact = false,
    commitOnEnter = true,
    onChange
  }: {
    tags?: string[];
    draft?: string;
    ref?: HTMLInputElement | null;
    id?: string;
    'aria-label'?: string;
    placeholder?: string;
    disabled?: boolean;
    readonly?: boolean;
    compact?: boolean;
    commitOnEnter?: boolean;
    onChange?: (tags: string[]) => void;
  } = $props();

  const locked = $derived(disabled || readonly);
  const enteringTags = new SvelteSet<string>();
  const enterTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const burnOrigins = new Map<string, { x: number; y: number }>();

  onDestroy(() => {
    for (const timer of enterTimers.values()) clearTimeout(timer);
    enterTimers.clear();
  });

  function markEntering(added: readonly string[]) {
    if (prefersReducedMotion()) return;
    for (const tag of added) {
      const prev = enterTimers.get(tag);
      if (prev !== undefined) clearTimeout(prev);
      enteringTags.add(tag);
      enterTimers.set(
        tag,
        setTimeout(() => {
          enteringTags.delete(tag);
          enterTimers.delete(tag);
        }, ENTER_DURATION)
      );
    }
  }

  function clearEntering(tag: string) {
    const prev = enterTimers.get(tag);
    if (prev !== undefined) {
      clearTimeout(prev);
      enterTimers.delete(tag);
    }
    enteringTags.delete(tag);
  }

  function clearBurnState(node: HTMLElement) {
    node.removeAttribute('data-burning');
    node.style.removeProperty('--tag-slot-width');
    node.style.removeProperty('--tag-slot-flex');
    node.style.removeProperty('--burn-x');
    node.style.removeProperty('--burn-y');
    node.style.removeProperty('--burn-start-right');
    node.querySelector('.tag-burn-fx')?.remove();
  }

  function createBurnOverlay(originX: number, originY: number): HTMLElement {
    const fx = document.createElement('span');
    fx.className = 'tag-burn-fx';
    fx.setAttribute('aria-hidden', 'true');

    const flare = document.createElement('span');
    flare.className = 'tag-burn-flare';
    fx.appendChild(flare);

    const front = document.createElement('span');
    front.className = 'tag-burn-front';
    for (let i = 0; i < 3; i += 1) {
      const tongue = document.createElement('span');
      tongue.className = `tag-burn-tongue tag-burn-tongue-${i + 1}`;
      front.appendChild(tongue);
    }
    fx.appendChild(front);

    for (const spark of BURN_SPARKS) {
      const dot = document.createElement('span');
      dot.className = 'tag-burn-spark';
      dot.style.left = `${Math.max(2, originX * spark.frac)}px`;
      dot.style.top = `${Math.max(2, originY - 2)}px`;
      dot.style.width = `${spark.size}px`;
      dot.style.height = `${spark.size}px`;
      dot.style.backgroundColor = spark.color;
      dot.style.setProperty('--spark-dx', `${spark.dx}px`);
      dot.style.setProperty('--spark-dy', `${spark.dy}px`);
      dot.style.animationDelay = `${spark.delay}ms`;
      fx.appendChild(dot);
    }

    return fx;
  }

  function burnOut(node: Element, { tag, gap }: { tag: string; gap: number }) {
    const origin = burnOrigins.get(tag);
    burnOrigins.delete(tag);
    if (prefersReducedMotion()) {
      return { duration: 0 };
    }
    const rect = node.getBoundingClientRect();
    const width = rect.width;
    if (width <= 0) {
      return { duration: 0 };
    }
    const computedGap =
      typeof getComputedStyle === 'function' && node.parentElement
        ? Number.parseFloat(getComputedStyle(node.parentElement).columnGap)
        : Number.NaN;
    const effectiveGap = Number.isFinite(computedGap) ? computedGap : gap;

    if (node instanceof HTMLElement) {
      const originX = origin
        ? Math.min(width, Math.max(0, origin.x))
        : Math.max(0, width - (compact ? 9 : 11));
      const originY = origin
        ? Math.min(rect.height, Math.max(0, origin.y))
        : Math.max(0, rect.height / 2);
      const startRightPct = Math.min(85, Math.max(8, ((width - originX) / width) * 100));

      clearBurnState(node);
      node.style.setProperty('--tag-slot-width', `${width}px`);
      node.style.setProperty('--tag-slot-flex', 'none');
      node.style.setProperty('--burn-x', `${originX}px`);
      node.style.setProperty('--burn-y', `${originY}px`);
      node.style.setProperty('--burn-start-right', `${startRightPct}%`);
      node.setAttribute('data-burning', '');
      node.appendChild(createBurnOverlay(originX, originY));
    }

    return {
      duration: BURN_DURATION,
      css: (_t: number, u: number) => {
        const collapse = u <= 0.42 ? 0 : cubicOut((u - 0.42) / 0.58);
        return `max-width: ${(1 - collapse) * width}px; margin-right: ${-collapse * effectiveGap}px;`;
      }
    };
  }

  function removeTag(target: string, event?: MouseEvent) {
    if (locked) return;
    if (
      event &&
      (event.clientX !== 0 || event.clientY !== 0) &&
      event.currentTarget instanceof Element
    ) {
      const slot =
        event.currentTarget.closest('.tag-slot') ?? event.currentTarget.closest('[data-tag-chip]');
      if (slot) {
        const rect = slot.getBoundingClientRect();
        burnOrigins.set(target, {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top
        });
      }
    }
    clearEntering(target);
    tags = tags.filter((tag) => tag !== target);
    onChange?.(tags);
    ref?.focus({ preventScroll: true });
  }

  function commitDraft() {
    if (locked) return false;
    const cleaned = draft.trim();
    if (!cleaned) {
      draft = '';
      return false;
    }
    if (!tags.includes(cleaned)) {
      markEntering([cleaned]);
      tags = [...tags, cleaned];
      onChange?.(tags);
    }
    draft = '';
    return true;
  }

  function handleInput(event: Event & { currentTarget: HTMLInputElement }) {
    const raw = event.currentTarget.value;
    if (raw.includes(',')) {
      const previous = new Set(tags);
      const split = splitTagDraft(tags, raw);
      const added = split.tags.filter((tag) => !previous.has(tag));
      if (added.length) markEntering(added);
      tags = split.tags;
      draft = split.draft;
      // Keep the DOM input immediately synchronized with the post-comma draft.
      event.currentTarget.value = split.draft;
      if (split.changed) onChange?.(tags);
    } else {
      draft = raw;
    }
  }

  function handleKeydown(event: KeyboardEvent & { currentTarget: HTMLInputElement }) {
    if (locked) return;
    if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
      event.preventDefault();
      const target = tags[tags.length - 1];
      clearEntering(target);
      tags = tags.slice(0, -1);
      onChange?.(tags);
    } else if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && commitOnEnter) {
      if (draft.trim()) {
        event.preventDefault();
        commitDraft();
      }
    }
  }
</script>

<!-- Clicking anywhere on the chip field focuses the inline text input -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class={[
    'flex w-full min-w-0 flex-wrap items-center rounded-md border border-input bg-card shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30',
    compact
      ? 'min-h-7 gap-1 bg-background px-1.5 py-0.5 dark:bg-background'
      : 'min-h-9 gap-1.5 px-2.5 py-1.5',
    disabled && 'cursor-not-allowed opacity-50'
  ]}
  onclick={(event) => {
    if (event.target === event.currentTarget) ref?.focus();
  }}
>
  {#each tags as tag (tag)}
    <span
      class="tag-slot relative inline-flex max-w-full shrink-0 items-center"
      out:burnOut={{ tag, gap: compact ? 4 : 6 }}
      onintrostart={(event) => {
        const node = event.currentTarget;
        node.removeAttribute('inert');
        node.removeAttribute('aria-hidden');
        node.style.pointerEvents = '';
        clearBurnState(node);
      }}
      onoutrostart={(event) => {
        const node = event.currentTarget;
        node.setAttribute('inert', '');
        node.setAttribute('aria-hidden', 'true');
        node.style.pointerEvents = 'none';
      }}
      onoutroend={(event) => clearBurnState(event.currentTarget)}
    >
      <TagChip
        {tag}
        size={compact ? 'sm' : 'default'}
        removable
        entering={enteringTags.has(tag)}
        disabled={locked}
        onRemove={removeTag}
      />
    </span>
  {/each}
  <input
    bind:this={ref}
    {id}
    type="text"
    value={draft}
    aria-label={ariaLabel}
    placeholder={tags.length ? '' : placeholder}
    {disabled}
    {readonly}
    class={[
      'min-w-14 flex-1 border-0 bg-transparent p-0 text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed',
      compact ? 'h-5.5 text-xs md:text-xs max-[600px]:text-base' : 'h-6 text-base md:text-sm'
    ]}
    oninput={handleInput}
    onkeydown={handleKeydown}
  />
</div>

<style>
  .tag-slot > :global([data-tag-chip]) {
    width: var(--tag-slot-width, auto);
    flex: var(--tag-slot-flex, 0 1 auto);
  }

  .tag-slot:global([data-burning]) > :global([data-tag-chip]) {
    animation: tag-burn-consume 260ms cubic-bezier(0.35, 0, 0.7, 0.95) forwards;
  }

  .tag-slot :global(.tag-burn-fx) {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: visible;
    z-index: 2;
  }

  .tag-slot :global(.tag-burn-flare) {
    position: absolute;
    left: var(--burn-x, calc(100% - 10px));
    top: var(--burn-y, 50%);
    width: 18px;
    height: 18px;
    border-radius: 9999px;
    background: radial-gradient(
      circle,
      #fff7d6 0%,
      #f9e2af 28%,
      #fab387 56%,
      #ff5e3a 80%,
      transparent 100%
    );
    transform: translate(-50%, -50%) scale(0.2);
    animation: tag-burn-flare 130ms ease-out forwards;
  }

  .tag-slot :global(.tag-burn-front) {
    position: absolute;
    left: var(--burn-x, calc(100% - 10px));
    top: -4px;
    bottom: -2px;
    width: 14px;
    transform: translateX(-50%);
    background: linear-gradient(
      to left,
      transparent 0%,
      color-mix(in srgb, #11111b 85%, transparent) 18%,
      #ff5e3a 44%,
      #fab387 68%,
      #f9e2af 84%,
      transparent 100%
    );
    filter: drop-shadow(0 0 5px #ff6b3d) drop-shadow(0 0 2px #f9e2af);
    border-radius: 9999px;
    animation: tag-burn-sweep 265ms cubic-bezier(0.35, 0, 0.7, 0.95) forwards;
  }

  .tag-slot :global(.tag-burn-tongue) {
    position: absolute;
    bottom: 58%;
    border-radius: 55% 45% 45% 45% / 75% 75% 25% 25%;
    background: radial-gradient(
      ellipse at 50% 80%,
      #fff7d6 0%,
      #f9e2af 35%,
      #fab387 65%,
      #ff5e3a 95%,
      transparent 100%
    );
    transform-origin: bottom center;
    animation: tag-flame-flicker 75ms ease-in-out infinite alternate;
  }

  .tag-slot :global(.tag-burn-tongue-1) {
    left: 2px;
    width: 6px;
    height: 11px;
    animation-duration: 68ms;
  }

  .tag-slot :global(.tag-burn-tongue-2) {
    left: 5px;
    width: 7px;
    height: 14px;
    animation-duration: 82ms;
    animation-delay: -30ms;
  }

  .tag-slot :global(.tag-burn-tongue-3) {
    left: 8px;
    width: 5px;
    height: 9px;
    animation-duration: 60ms;
    animation-delay: -15ms;
  }

  .tag-slot :global(.tag-burn-spark) {
    position: absolute;
    border-radius: 9999px;
    box-shadow: 0 0 4px currentColor;
    opacity: 0;
    animation: tag-spark-rise 220ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }

  @keyframes tag-burn-consume {
    0% {
      clip-path: inset(0 0% 0 0);
      filter: brightness(1);
    }
    14% {
      clip-path: inset(0 var(--burn-start-right, 12%) 0 0);
      filter: brightness(1.18) saturate(1.2);
    }
    82% {
      clip-path: inset(0 92% 0 0);
      filter: brightness(1.25) saturate(1.3);
    }
    100% {
      clip-path: inset(0 100% 0 0);
      filter: brightness(1.1);
    }
  }

  @keyframes tag-burn-flare {
    0% {
      opacity: 0.95;
      transform: translate(-50%, -50%) scale(0.25);
    }
    45% {
      opacity: 1;
      transform: translate(-50%, -50%) scale(1.25);
    }
    100% {
      opacity: 0;
      transform: translate(-50%, -50%) scale(0.4);
    }
  }

  @keyframes tag-burn-sweep {
    0% {
      left: var(--burn-x, calc(100% - 10px));
      opacity: 0;
      transform: translateX(-50%) scaleY(0.45);
    }
    12% {
      opacity: 1;
      transform: translateX(-50%) scaleY(1.05);
    }
    85% {
      opacity: 1;
      transform: translateX(-50%) scaleY(0.92);
    }
    100% {
      left: -4px;
      opacity: 0;
      transform: translateX(-50%) scaleY(0.25);
    }
  }

  @keyframes tag-flame-flicker {
    0% {
      transform: scaleY(0.82) skewX(-6deg);
    }
    100% {
      transform: scaleY(1.18) skewX(6deg);
    }
  }

  @keyframes tag-spark-rise {
    0% {
      opacity: 0;
      transform: translate(0, 0) scale(0.6);
    }
    20% {
      opacity: 1;
      transform: translate(calc(var(--spark-dx) * 0.25), calc(var(--spark-dy) * 0.25)) scale(1.1);
    }
    100% {
      opacity: 0;
      transform: translate(var(--spark-dx), var(--spark-dy)) scale(0.2);
    }
  }
</style>
