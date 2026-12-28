<script lang="ts">
  import { onDestroy } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { SvelteSet } from 'svelte/reactivity';
  import TagChip from './TagChip.svelte';
  import { splitTagDraft } from './tag-colors';

  const ENTER_DURATION = 280;
  const BURN_DURATION = 340;
  const BURN_ASH = [
    { frac: 0.9, top: 0.45, delay: 0, dx: 4, dy: -8, size: 2, color: '#fab387', ember: true },
    { frac: 0.82, top: 0.7, delay: 12, dx: -3, dy: -9, size: 2, color: '#585b70', ember: false },
    { frac: 0.68, top: 0.28, delay: 6, dx: 3, dy: -8, size: 1.5, color: '#6c7086', ember: false },
    { frac: 0.54, top: 0.62, delay: 18, dx: -3, dy: -10, size: 2, color: '#45475a', ember: false },
    { frac: 0.44, top: 0.34, delay: 10, dx: 2, dy: -8, size: 1.5, color: '#eba0ac', ember: true },
    { frac: 0.3, top: 0.72, delay: 22, dx: -3, dy: -9, size: 2, color: '#585b70', ember: false },
    { frac: 0.18, top: 0.4, delay: 8, dx: 3, dy: -8, size: 1.5, color: '#6c7086', ember: false },
    { frac: 0.08, top: 0.64, delay: 16, dx: -3, dy: -7, size: 1.5, color: '#45475a', ember: false }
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
    node.querySelector('.tag-burn-fx')?.remove();
  }

  function createBurnOverlay(
    originX: number,
    originY: number,
    width: number,
    height: number
  ): HTMLElement {
    const fx = document.createElement('span');
    fx.className = 'tag-burn-fx';
    fx.setAttribute('aria-hidden', 'true');

    const flare = document.createElement('span');
    flare.className = 'tag-burn-flare';
    fx.appendChild(flare);

    const smolder = document.createElement('span');
    smolder.className = 'tag-burn-smolder';
    fx.appendChild(smolder);

    for (const speck of BURN_ASH) {
      const dot = document.createElement('span');
      dot.className = speck.ember ? 'tag-burn-spark tag-burn-ember' : 'tag-burn-spark';
      dot.style.left = `${speck.delay === 0 ? originX : Math.max(2, width * speck.frac)}px`;
      dot.style.top = `${speck.delay === 0 ? originY : Math.max(2, height * speck.top)}px`;
      dot.style.width = `${speck.size}px`;
      dot.style.height = `${speck.size}px`;
      dot.style.backgroundColor = speck.color;
      dot.style.setProperty('--spark-dx', `${speck.dx}px`);
      dot.style.setProperty('--spark-dy', `${speck.dy}px`);
      dot.style.animationDelay = `${speck.delay}ms`;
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
      clearBurnState(node);
      node.style.setProperty('--tag-slot-width', `${width}px`);
      node.style.setProperty('--tag-slot-flex', 'none');
      node.style.setProperty('--burn-x', `${originX}px`);
      node.style.setProperty('--burn-y', `${originY}px`);
      node.setAttribute('data-burning', '');
      node.appendChild(createBurnOverlay(originX, originY, width, rect.height));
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
    animation: tag-ash-dissolve 260ms cubic-bezier(0.32, 0, 0.67, 0) forwards;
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
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: radial-gradient(
      circle,
      #f9e2af 0%,
      #fab387 38%,
      color-mix(in srgb, #e05a47 75%, transparent) 68%,
      transparent 100%
    );
    transform: translate(-50%, -50%) scale(0.25);
    animation: tag-burn-flare 110ms ease-out forwards;
  }

  .tag-slot :global(.tag-burn-smolder) {
    position: absolute;
    inset: 0;
    border-radius: 9999px;
    border: 1px solid color-mix(in srgb, #e05a47 55%, transparent);
    background: radial-gradient(
      ellipse at var(--burn-x, calc(100% - 10px)) var(--burn-y, 50%),
      color-mix(in srgb, #fab387 28%, transparent) 0%,
      color-mix(in srgb, #45475a 45%, transparent) 52%,
      color-mix(in srgb, #181825 70%, transparent) 100%
    );
    opacity: 0;
    animation: tag-smolder-glow 240ms ease-out forwards;
  }

  .tag-slot :global(.tag-burn-spark) {
    position: absolute;
    border-radius: 35% 65% 55% 45%;
    opacity: 0;
    animation: tag-spark-rise 260ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }

  .tag-slot :global(.tag-burn-ember) {
    border-radius: 9999px;
    box-shadow: 0 0 2px color-mix(in srgb, #e05a47 75%, transparent);
  }

  @keyframes tag-ash-dissolve {
    0% {
      opacity: 1;
      transform: scale(1);
      filter: saturate(1) brightness(1) blur(0);
    }
    38% {
      opacity: 0.72;
      transform: scale(0.985);
      filter: saturate(0.25) brightness(0.75) blur(0.3px);
    }
    100% {
      opacity: 0;
      transform: scale(0.95);
      filter: saturate(0.05) brightness(0.5) blur(1.2px);
    }
  }

  @keyframes tag-burn-flare {
    0% {
      opacity: 0.85;
      transform: translate(-50%, -50%) scale(0.3);
    }
    45% {
      opacity: 0.9;
      transform: translate(-50%, -50%) scale(1);
    }
    100% {
      opacity: 0;
      transform: translate(-50%, -50%) scale(0.3);
    }
  }

  @keyframes tag-smolder-glow {
    0% {
      opacity: 0;
    }
    28% {
      opacity: 0.9;
    }
    100% {
      opacity: 0;
    }
  }

  @keyframes tag-spark-rise {
    0% {
      opacity: 0;
      transform: translate(0, 0) scale(0.7) rotate(0deg);
    }
    22% {
      opacity: 0.85;
      transform: translate(calc(var(--spark-dx) * 0.25), calc(var(--spark-dy) * 0.25)) scale(1)
        rotate(25deg);
    }
    100% {
      opacity: 0;
      transform: translate(var(--spark-dx), var(--spark-dy)) scale(0.25) rotate(80deg);
    }
  }
</style>
