<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import { Search, X } from '@lucide/svelte';
  import type { ExplorerField, ExplorerFilterPredicate } from './explorer';
  import {
    getQuickFilterCompletions,
    parseQuickFilter,
    type QuickFilterCompletionItem,
    type QuickFilterToken
  } from './explorer-quick-filter';
  import { prefersReducedMotion, safeSlide, slidingThumb } from './motion';

  let {
    value,
    fields,
    isEnabled,
    placeholder = 'Search title or filter with --field=value',
    ariaLabel = 'Search library',
    onchange,
    oncommit
  }: {
    value: string;
    fields: readonly ExplorerField[];
    isEnabled?: (field: ExplorerField) => boolean;
    placeholder?: string;
    ariaLabel?: string;
    onchange: (value: string) => void;
    oncommit: (predicates: ExplorerFilterPredicate[], remaining: string) => string | void;
  } = $props();

  type CompletionGroup = {
    label: string;
    entries: Array<{ item: QuickFilterCompletionItem; index: number }>;
  };

  const id = $props.id();
  const listboxId = `${id}-listbox`;
  const errorId = `${id}-error`;

  let inputEl: HTMLInputElement | undefined;
  let backdropEl: HTMLDivElement | undefined;
  let listboxEl = $state<HTMLDivElement>();

  let focused = $state(false);
  let cursor = $state(0);
  let dismissed = $state(false);
  let forceOpen = $state(false);
  let selectedIndex = $state(0);
  let commitError = $state('');
  let commitPulsing = $state(false);
  let commitPulseTimer: ReturnType<typeof setTimeout> | undefined;
  const visibleCommitError = $derived(value ? commitError : '');

  onDestroy(() => {
    clearTimeout(commitPulseTimer);
  });

  function triggerCommitPulse() {
    if (prefersReducedMotion()) return;
    clearTimeout(commitPulseTimer);
    commitPulsing = false;
    requestAnimationFrame(() => {
      commitPulsing = true;
      commitPulseTimer = setTimeout(() => {
        commitPulsing = false;
      }, 360);
    });
  }

  function popoverMotion(_node: Element, { out = false }: { out?: boolean } = {}) {
    if (prefersReducedMotion()) return { duration: 0 };
    return {
      duration: out ? 95 : 145,
      easing: cubicOut,
      css: (t: number, u: number) =>
        `opacity: ${t}; transform: translateY(${-4 * u}px) scale(${0.985 + 0.015 * t}); transform-origin: top center;`
    };
  }

  function clearBtnMotion(node: Element) {
    void node;
    if (prefersReducedMotion()) return { duration: 0 };
    return {
      duration: 120,
      easing: cubicOut,
      css: (t: number) => `opacity: ${t}; transform: translateY(-50%) scale(${0.82 + 0.18 * t});`
    };
  }

  const parsed = $derived(parseQuickFilter(value, fields));
  const highlightActive = $derived(
    parsed.tokens.some((token) => token.kind !== 'text' && token.kind !== 'whitespace')
  );
  const completions = $derived(
    focused && !dismissed
      ? getQuickFilterCompletions(value, cursor, fields, { isEnabled, force: forceOpen })
      : null
  );
  const items = $derived(completions?.items ?? []);
  const menuOpen = $derived(Boolean(focused && !dismissed && items.length > 0));
  const activeIndex = $derived(
    items.length > 0 ? Math.max(0, Math.min(selectedIndex, items.length - 1)) : 0
  );
  const activeOptionId = $derived(menuOpen ? `${id}-opt-${activeIndex}` : undefined);
  const padRight = $derived(value.length > 0 ? 'pr-9' : 'pr-3');
  const backdropRight = $derived(
    value.length > 0 ? 'right-[calc(2.25rem+1px)]' : 'right-[calc(0.75rem+1px)]'
  );

  const groupedItems = $derived.by<CompletionGroup[]>(() => {
    if (!completions) return [];
    const fallbackGroup =
      completions.stage === 'operator'
        ? 'Operators'
        : completions.stage === 'value'
          ? 'Values'
          : 'Fields';
    const groups: CompletionGroup[] = [];
    completions.items.forEach((item, index) => {
      const label = item.group ?? fallbackGroup;
      const last = groups[groups.length - 1];
      if (last && last.label === label) {
        last.entries.push({ item, index });
      } else {
        groups.push({ label, entries: [{ item, index }] });
      }
    });
    return groups;
  });

  function syncScroll() {
    if (backdropEl && inputEl) {
      backdropEl.scrollLeft = inputEl.scrollLeft;
    }
  }

  $effect(() => {
    void value;
    void tick().then(syncScroll);
  });

  function tokenClass(token: QuickFilterToken): string {
    switch (token.kind) {
      case 'flag':
        return 'rounded-[3px] bg-primary/12 text-primary transition-colors duration-150';
      case 'operator':
        return 'text-[var(--rating)] transition-colors duration-150';
      case 'value':
        return token.quoted
          ? 'rounded-[3px] bg-[var(--success)]/10 text-[var(--success)] transition-colors duration-150'
          : 'text-[var(--success)] transition-colors duration-150';
      case 'invalid':
        return 'text-destructive underline decoration-destructive/80 decoration-wavy underline-offset-2 transition-colors duration-150';
      case 'text':
      case 'whitespace':
        return 'text-foreground';
    }
  }

  function scrollOptionIntoView(index: number) {
    void tick().then(() => {
      const el = listboxEl?.querySelector<HTMLElement>(`[data-option-index="${index}"]`);
      el?.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function syncCursorFromInput(resetDismissedIfMoved = false) {
    if (!inputEl) return;
    const nextCursor = inputEl.selectionStart ?? inputEl.value.length;
    if (nextCursor !== cursor) {
      cursor = nextCursor;
      if (resetDismissedIfMoved) {
        dismissed = false;
        forceOpen = false;
      }
      selectedIndex = 0;
    }
    syncScroll();
  }

  function applyCompletion(item: QuickFilterCompletionItem) {
    const nextValue =
      value.slice(0, item.replaceStart) + item.insertText + value.slice(item.replaceEnd);
    const nextCursor = item.replaceStart + item.insertText.length;
    cursor = nextCursor;
    selectedIndex = 0;
    commitError = '';
    forceOpen = false;
    dismissed = !item.reopenAfter;
    onchange(nextValue);
    void tick().then(() => {
      if (inputEl) {
        inputEl.focus();
        inputEl.setSelectionRange(nextCursor, nextCursor);
        syncScroll();
      }
    });
  }

  function handleInput(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    const nextValue = target.value;
    cursor = target.selectionStart ?? nextValue.length;
    dismissed = false;
    forceOpen = false;
    selectedIndex = 0;
    commitError = '';
    onchange(nextValue);
    syncScroll();
    void tick().then(syncScroll);
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;

    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.code === 'Space' || event.key === ' ')
    ) {
      event.preventDefault();
      cursor = inputEl?.selectionStart ?? value.length;
      dismissed = false;
      forceOpen = true;
      selectedIndex = 0;
      return;
    }

    if (event.key === 'Escape') {
      if (menuOpen) {
        event.preventDefault();
        dismissed = true;
        forceOpen = false;
      }
      return;
    }

    if (menuOpen && items.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIndex = (activeIndex + 1) % items.length;
        selectedIndex = nextIndex;
        scrollOptionIntoView(nextIndex);
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        const nextIndex = (activeIndex - 1 + items.length) % items.length;
        selectedIndex = nextIndex;
        scrollOptionIntoView(nextIndex);
        return;
      }
      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        const chosen = items[activeIndex];
        if (chosen) applyCompletion(chosen);
        return;
      }
    }

    if (event.key === 'Enter') {
      if (parsed.predicates.length > 0 || parsed.errors.length > 0) {
        event.preventDefault();
      }
      if (parsed.predicates.length > 0) {
        const error = oncommit(parsed.predicates, parsed.remainingAfterCommit);
        if (error) {
          commitError = error;
          dismissed = true;
          forceOpen = false;
          return;
        }
        triggerCommitPulse();
        dismissed = parsed.errors.length > 0;
        forceOpen = false;
        void tick().then(() => {
          if (inputEl) {
            cursor = inputEl.value.length;
            syncScroll();
          }
        });
      }
      commitError = parsed.errors[0]?.message ?? '';
      return;
    }

    if (
      event.key === 'ArrowLeft' ||
      event.key === 'ArrowRight' ||
      event.key === 'Home' ||
      event.key === 'End' ||
      event.key === 'Backspace' ||
      event.key === 'Delete'
    ) {
      requestAnimationFrame(syncScroll);
    }
  }

  function handleFocus() {
    focused = true;
    dismissed = false;
    forceOpen = false;
    cursor = inputEl?.selectionStart ?? value.length;
    syncScroll();
  }

  function handleBlur() {
    focused = false;
    forceOpen = false;
    dismissed = false;
  }

  function handleClear() {
    commitError = '';
    dismissed = false;
    forceOpen = false;
    cursor = 0;
    selectedIndex = 0;
    onchange('');
    void tick().then(() => {
      inputEl?.focus();
      syncScroll();
    });
  }
</script>

<div class="relative w-full">
  <div class="relative rounded-md bg-card">
    <Search
      size={17}
      aria-hidden="true"
      class={[
        'pointer-events-none absolute top-1/2 left-3.5 z-10 -translate-y-1/2 transition-colors duration-150',
        focused ? 'text-primary/80' : 'text-muted-foreground'
      ]}
    />
    <!-- prettier-ignore -->
    <div
      bind:this={backdropEl}
      aria-hidden="true"
      data-search-highlight
      class={[
        'search-typography pointer-events-none absolute inset-y-px left-[calc(2.5rem+1px)] overflow-hidden whitespace-pre select-none',
        backdropRight
      ]}
    >{#if highlightActive}{#each parsed.tokens as token (`${token.start}:${token.end}:${token.kind}`)}<span data-token-kind={token.kind} class={tokenClass(token)}>{token.text}</span>{/each}{/if}</div>
    <input
      bind:this={inputEl}
      type="search"
      role="combobox"
      aria-label={ariaLabel}
      aria-autocomplete="list"
      aria-expanded={menuOpen}
      aria-controls={menuOpen ? listboxId : undefined}
      aria-activedescendant={activeOptionId}
      aria-invalid={visibleCommitError ? 'true' : undefined}
      aria-describedby={visibleCommitError ? errorId : undefined}
      autocomplete="off"
      spellcheck={false}
      {placeholder}
      {value}
      class={[
        'search-typography search-input relative z-[1] block w-full min-w-0 rounded-md border border-input bg-transparent caret-foreground shadow-xs transition-[color,box-shadow,border-color] outline-none selection:bg-primary/25 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&::-webkit-search-cancel-button]:hidden',
        highlightActive ? 'text-transparent' : 'text-foreground',
        commitPulsing && 'search-commit-pulse',
        padRight
      ]}
      oninput={handleInput}
      onkeydown={handleKeydown}
      onfocus={handleFocus}
      onblur={handleBlur}
      onscroll={syncScroll}
      onkeyup={() => syncCursorFromInput(true)}
      onclick={() => syncCursorFromInput(true)}
      onselect={() => syncCursorFromInput(false)}
    />
    {#if value.length > 0}
      <button
        type="button"
        transition:clearBtnMotion
        onintrostart={(event) => {
          event.currentTarget.removeAttribute('inert');
          event.currentTarget.removeAttribute('aria-hidden');
        }}
        onoutrostart={(event) => {
          event.currentTarget.setAttribute('inert', '');
          event.currentTarget.setAttribute('aria-hidden', 'true');
        }}
        aria-label="Clear search"
        title="Clear search"
        class="absolute top-1/2 right-2 z-10 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        onmousedown={(event) => event.preventDefault()}
        onclick={handleClear}
      >
        <X size={15} aria-hidden="true" />
      </button>
    {/if}
    {#if menuOpen && completions}
      <div
        in:popoverMotion
        out:popoverMotion={{ out: true }}
        onintrostart={(event) => {
          event.currentTarget.removeAttribute('inert');
          event.currentTarget.removeAttribute('aria-hidden');
        }}
        onoutrostart={(event) => {
          event.currentTarget.setAttribute('inert', '');
          event.currentTarget.setAttribute('aria-hidden', 'true');
        }}
        class="absolute top-[calc(100%+0.375rem)] right-0 left-0 z-40 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
      >
        <div
          bind:this={listboxEl}
          id={listboxId}
          role="listbox"
          aria-label="Quick filter suggestions"
          {@attach slidingThumb(
            '[aria-selected="true"]',
            `${completions.stage}:${activeIndex}:${items.length}`
          )}
          class="relative max-h-72 overflow-y-auto p-1"
        >
          <span
            data-seg-thumb
            aria-hidden="true"
            class="seg-thumb option-thumb pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-accent opacity-0"
          ></span>
          {#key completions.stage}
            <div class="completion-stage relative z-10">
              {#each groupedItems as group (group.label)}
                <div role="group" aria-labelledby="{id}-group-{group.label.toLowerCase()}">
                  <div
                    id="{id}-group-{group.label.toLowerCase()}"
                    class="px-2 pt-1.5 pb-1 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase"
                  >
                    {group.label}
                  </div>
                  {#each group.entries as { item, index } (`${item.kind}:${item.id}`)}
                    <button
                      type="button"
                      id="{id}-opt-{index}"
                      role="option"
                      tabindex="-1"
                      aria-selected={index === activeIndex}
                      data-option-index={index}
                      data-completion-stage={completions.stage}
                      class={[
                        'flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm transition-colors',
                        index === activeIndex
                          ? 'text-accent-foreground'
                          : 'text-popover-foreground hover:bg-accent/45'
                      ]}
                      onmousedown={(event) => event.preventDefault()}
                      onmouseenter={() => (selectedIndex = index)}
                      onclick={() => applyCompletion(item)}
                    >
                      <span class="flex min-w-0 items-baseline gap-2 truncate">
                        <span
                          class={[
                            'truncate',
                            item.kind === 'field' &&
                              'max-w-[60%] font-mono text-[13px] text-primary',
                            item.kind === 'operator' &&
                              'shrink-0 font-mono text-[13px] text-[var(--rating)]',
                            item.kind === 'value' && 'text-[13px] font-medium text-[var(--success)]'
                          ]}
                        >
                          {item.label}
                        </span>
                        {#if item.description}
                          <span class="truncate text-xs text-muted-foreground">
                            {item.description}
                          </span>
                        {/if}
                      </span>
                      {#if item.detail}
                        <span class="shrink-0 font-mono text-[11px] text-muted-foreground">
                          {item.detail}
                        </span>
                      {/if}
                    </button>
                  {/each}
                </div>
              {/each}
            </div>
          {/key}
        </div>
        <div class="border-t border-border/60 px-2 py-1 text-[11px] text-muted-foreground">
          Tab / Enter to accept · Enter again to add filter · Esc to close
        </div>
      </div>
    {/if}
  </div>
  {#if visibleCommitError}
    <p id={errorId} role="alert" transition:safeSlide class="mt-1.5 text-xs text-destructive">
      {visibleCommitError}
    </p>
  {/if}
</div>

<style>
  .search-typography {
    font-family: inherit;
    font-size: 1rem;
    font-weight: 400;
    line-height: calc(2.5rem - 2px);
    letter-spacing: normal;
    font-variant-ligatures: none;
    font-kerning: none;
  }

  .search-input {
    height: 2.5rem;
    padding-top: 0;
    padding-bottom: 0;
    padding-left: 2.5rem;
  }

  @media (min-width: 768px) {
    .search-typography {
      font-size: 0.875rem;
    }
  }

  @media (max-width: 600px) {
    .search-typography {
      font-size: 16px;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    .option-thumb {
      transition-duration: 115ms;
    }

    .completion-stage {
      animation: completion-stage-in 130ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .search-commit-pulse {
      animation: search-commit-ring 340ms ease-out;
    }
  }

  @keyframes completion-stage-in {
    from {
      opacity: 0;
      transform: translateX(4px);
    }
  }

  @keyframes search-commit-ring {
    0% {
      border-color: var(--primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--primary) 38%, transparent);
    }
    100% {
      border-color: var(--input);
      box-shadow: 0 0 0 0 transparent;
    }
  }
</style>
