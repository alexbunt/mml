<script lang="ts">
  import { onDestroy } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    CHIP_ENTER_DURATION,
    chipSmolderOut,
    clearSmolderState,
    prefersReducedMotion
  } from './motion';
  import TagChip from './TagChip.svelte';
  import { splitTagDraft } from './tag-colors';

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
        }, CHIP_ENTER_DURATION)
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

  function burnOut(node: Element, { tag, gap }: { tag: string; gap: number }) {
    const origin = burnOrigins.get(tag);
    burnOrigins.delete(tag);
    return chipSmolderOut(node, {
      gap,
      origin,
      defaultRightInset: compact ? 9 : 11
    });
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
      class="tag-slot chip-slot relative inline-flex max-w-full shrink-0 items-center"
      out:burnOut={{ tag, gap: compact ? 4 : 6 }}
      onintrostart={(event) => {
        const node = event.currentTarget;
        node.removeAttribute('inert');
        node.removeAttribute('aria-hidden');
        node.style.pointerEvents = '';
        clearSmolderState(node);
      }}
      onoutrostart={(event) => {
        const node = event.currentTarget;
        node.setAttribute('inert', '');
        node.setAttribute('aria-hidden', 'true');
        node.style.pointerEvents = 'none';
      }}
      onoutroend={(event) => clearSmolderState(event.currentTarget)}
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
