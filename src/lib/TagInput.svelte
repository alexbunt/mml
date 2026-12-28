<script lang="ts">
  import { cubicOut } from 'svelte/easing';
  import TagChip from './TagChip.svelte';
  import { splitTagDraft } from './tag-colors';

  const CHIP_DURATION = 150;

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
    );
  }

  function chipTransition(node: Element, { gap }: { gap: number }) {
    if (prefersReducedMotion()) {
      return { duration: 0 };
    }
    const savedWidth =
      node instanceof HTMLElement
        ? Number.parseFloat(node.style.getPropertyValue('--tag-slot-width'))
        : Number.NaN;
    const width =
      Number.isFinite(savedWidth) && savedWidth > 0
        ? savedWidth
        : node.getBoundingClientRect().width;
    if (width <= 0) {
      return { duration: 0 };
    }
    const computedGap =
      typeof getComputedStyle === 'function' && node.parentElement
        ? Number.parseFloat(getComputedStyle(node.parentElement).columnGap)
        : Number.NaN;
    const effectiveGap = Number.isFinite(computedGap) ? computedGap : gap;
    if (node instanceof HTMLElement) {
      node.style.setProperty('--tag-slot-width', `${width}px`);
      node.style.setProperty('--tag-slot-flex', 'none');
    }
    return {
      duration: CHIP_DURATION,
      easing: cubicOut,
      css: (t: number, u: number) =>
        `max-width: ${t * width}px; margin-right: ${-u * effectiveGap}px; opacity: ${t}; transform: scale(${0.88 + 0.12 * t}); transform-origin: left center; overflow: hidden;`
    };
  }

  function clearTransitionState(node: HTMLElement) {
    node.style.removeProperty('--tag-slot-width');
    node.style.removeProperty('--tag-slot-flex');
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

  function removeTag(target: string) {
    if (locked) return;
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
      tags = [...tags, cleaned];
      onChange?.(tags);
    }
    draft = '';
    return true;
  }

  function handleInput(event: Event & { currentTarget: HTMLInputElement }) {
    const raw = event.currentTarget.value;
    if (raw.includes(',')) {
      const split = splitTagDraft(tags, raw);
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
      class="tag-slot inline-flex max-w-full shrink-0 items-center"
      transition:chipTransition={{ gap: compact ? 4 : 6 }}
      onintrostart={(event) => {
        const node = event.currentTarget;
        node.removeAttribute('inert');
        node.removeAttribute('aria-hidden');
        node.style.pointerEvents = '';
      }}
      onintroend={(event) => clearTransitionState(event.currentTarget)}
      onoutrostart={(event) => {
        const node = event.currentTarget;
        node.setAttribute('inert', '');
        node.setAttribute('aria-hidden', 'true');
        node.style.pointerEvents = 'none';
      }}
      onoutroend={(event) => clearTransitionState(event.currentTarget)}
    >
      <TagChip
        {tag}
        size={compact ? 'sm' : 'default'}
        removable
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
</style>
