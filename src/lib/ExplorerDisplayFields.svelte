<script lang="ts">
  import { ChevronDown, ChevronUp, Plus, RotateCcw, X } from '@lucide/svelte';
  import { tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import type { Attachment } from 'svelte/attachments';
  import { cubicOut } from 'svelte/easing';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import type { ExplorerField, TableSettings } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';
  import { prefersReducedMotion, safeSlide } from './motion';

  let {
    mode,
    fields,
    configuredIds,
    defaultIds = [],
    columnOptions,
    fieldPreferences,
    onchange,
    onOpenGlobalFields
  }: {
    mode: 'table' | 'cards';
    fields: readonly ExplorerField[];
    configuredIds: readonly string[] | undefined;
    defaultIds?: readonly string[];
    columnOptions?: TableSettings['columnOptions'];
    fieldPreferences?: ExplorerFieldPreferences;
    onchange: (next: string[] | undefined) => void;
    onOpenGlobalFields?: () => void;
  } = $props();

  const id = $props.id();
  const noun = $derived(mode === 'table' ? 'column' : 'field');
  const isCustom = $derived(configuredIds !== undefined);

  let pickerOpen = $state(false);
  let search = $state('');
  let triggerRef = $state<HTMLButtonElement | null>(null);
  let searchInputRef = $state<HTMLInputElement | null>(null);

  const categoryGroups = [
    { category: 'catalog', label: 'Catalog' },
    { category: 'tracking', label: 'Tracking' },
    { category: 'ownership', label: 'Ownership' },
    { category: 'derived', label: 'Derived' },
    { category: 'custom', label: 'Custom fields' }
  ] as const;

  const fieldById = $derived(new Map(fields.map((field) => [field.id, field])));
  const isEnabled = (field: ExplorerField) => fieldPreferences?.isEnabled(field) ?? true;

  const activeIds = $derived.by<string[] | null>(() => {
    if (mode === 'table') {
      const source = configuredIds ?? defaultIds;
      const hasTitle = fieldById.has('title');
      const rest = source.filter((fieldId) => fieldId !== 'title');
      return hasTitle ? ['title', ...rest] : rest;
    }
    if (configuredIds === undefined) return null;
    return configuredIds.filter((fieldId) => fieldId !== 'title');
  });

  const activeSet = $derived(new Set(activeIds ?? []));
  const minMovableIndex = $derived(mode === 'table' && activeIds?.[0] === 'title' ? 1 : 0);

  const activeItems = $derived.by(() => {
    if (!activeIds) return [];
    return activeIds.map((fieldId, index) => {
      const field = fieldById.get(fieldId);
      const isTitle = mode === 'table' && fieldId === 'title';
      const option = mode === 'table' ? columnOptions?.[fieldId] : undefined;
      const alias = option?.alias?.trim();
      const pin = isTitle ? 'left' : option?.pin;
      const disabledGlobally = Boolean(field && !isEnabled(field));
      return {
        fieldId,
        index,
        field,
        label: field?.label ?? fieldId,
        alias,
        pin,
        pinnedTitle: isTitle,
        disabledGlobally,
        unavailable: !field
      };
    });
  });

  const pickerMatches = $derived.by(() => {
    const term = search.trim().toLowerCase();
    const candidates = fields.filter(
      (field) =>
        field.id !== 'title' &&
        !activeSet.has(field.id) &&
        (!term || `${field.label} ${field.id} ${field.cliFlag}`.toLowerCase().includes(term))
    );
    const enabledGroups = categoryGroups
      .map(({ category, label }) => ({
        label,
        fields: candidates.filter((field) => field.category === category && isEnabled(field))
      }))
      .filter((group) => group.fields.length > 0);
    const disabled = term ? candidates.filter((field) => !isEnabled(field)) : [];
    return { enabledGroups, disabled };
  });

  function closePicker(restoreFocus = false) {
    pickerOpen = false;
    search = '';
    if (restoreFocus) triggerRef?.focus();
  }

  function togglePicker() {
    if (pickerOpen) {
      closePicker();
      return;
    }
    pickerOpen = true;
    void tick().then(() => searchInputRef?.focus());
  }

  const dismissPicker: Attachment<HTMLElement> = (node) => {
    const onPointerDown = (event: PointerEvent) => {
      if (!pickerOpen) return;
      if (event.target instanceof Node && !node.contains(event.target)) {
        closePicker();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && pickerOpen) {
        event.preventDefault();
        event.stopPropagation();
        closePicker(true);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('keydown', onKeyDown);
    };
  };

  function move(index: number, offset: -1 | 1) {
    if (!activeIds) return;
    const minIndex = mode === 'table' && activeIds[0] === 'title' ? 1 : 0;
    const target = index + offset;
    if (index < minIndex || target < minIndex || target >= activeIds.length) return;
    const next = [...activeIds];
    [next[index], next[target]] = [next[target], next[index]];
    onchange(next);
  }

  function remove(fieldId: string) {
    if (!activeIds || (mode === 'table' && fieldId === 'title')) return;
    onchange(activeIds.filter((item) => item !== fieldId));
  }

  function add(fieldId: string) {
    if (activeSet.has(fieldId)) return;
    const base = activeIds ?? [];
    onchange([...base, fieldId]);
  }

  function enableAndAdd(fieldId: string) {
    fieldPreferences?.setEnabled(fieldId, true);
    add(fieldId);
  }
</script>

<div class="min-w-0 space-y-2">
  <div class="relative flex flex-wrap items-center gap-2" {@attach dismissPicker}>
    <Button
      bind:ref={triggerRef}
      variant="secondary"
      size="sm"
      class="h-[30px] gap-1.5 text-[12.5px] font-semibold"
      aria-haspopup="true"
      aria-expanded={pickerOpen}
      onclick={togglePicker}
    >
      <Plus class="size-3.5" aria-hidden="true" />Add {noun}
    </Button>
    {#if mode === 'cards' && !isCustom}
      <Button
        variant="ghost"
        size="sm"
        class="h-[30px] px-2 text-[12.5px] text-muted-foreground hover:text-foreground"
        onclick={() => onchange([])}
      >
        Title only
      </Button>
    {/if}
    {#if isCustom}
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] gap-1.5 text-[12.5px] font-semibold"
        onclick={() => onchange(undefined)}
      >
        <RotateCcw class="size-3" aria-hidden="true" />Use default
      </Button>
    {/if}
    <span class="text-[12.5px] text-muted-foreground">
      {#if mode === 'cards' && !isCustom}
        Default card layout
      {:else if mode === 'cards' && activeItems.length === 0}
        Title only
      {:else}
        {activeItems.length}
        {activeItems.length === 1 ? noun : `${noun}s`}{isCustom ? '' : ' (default)'}
      {/if}
    </span>

    {#if pickerOpen}
      <div
        role="group"
        aria-label="Add {noun}"
        class="absolute top-[calc(100%+6px)] left-0 z-30 w-[min(320px,calc(100vw-3rem))] rounded-lg border border-border bg-popover p-2.5 text-popover-foreground shadow-lg"
      >
        <Label for="{id}-picker-search" class="sr-only">Search {noun}s</Label>
        <Input
          bind:ref={searchInputRef}
          id="{id}-picker-search"
          type="search"
          placeholder="Search fields…"
          class="h-8 bg-card text-base sm:text-[13px]"
          bind:value={search}
        />

        <div class="mt-2 max-h-60 space-y-2.5 overflow-y-auto pr-0.5">
          {#each pickerMatches.enabledGroups as group (group.label)}
            <div>
              <div
                class="mb-1 px-1.5 text-[11px] font-bold tracking-[0.05em] text-muted-foreground uppercase"
              >
                {group.label}
              </div>
              <div class="grid gap-0.5">
                {#each group.fields as field (field.id)}
                  <button
                    type="button"
                    class="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-popover-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                    onclick={() => add(field.id)}
                  >
                    <span class="truncate">{field.label}</span>
                    <Plus class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                {/each}
              </div>
            </div>
          {/each}

          {#if pickerMatches.disabled.length}
            <div class="border-t border-border pt-2">
              <div
                class="mb-1 px-1.5 text-[11px] font-bold tracking-[0.05em] text-muted-foreground uppercase"
              >
                Disabled globally
              </div>
              <div class="grid gap-1">
                {#each pickerMatches.disabled as field (field.id)}
                  <div
                    class="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-[13px] text-muted-foreground"
                  >
                    <span class="truncate">{field.label}</span>
                    <Button
                      variant="secondary"
                      size="xs"
                      class="h-6 shrink-0 px-2 text-[11.5px]"
                      aria-label="Enable and add {field.label}"
                      onclick={() => enableAndAdd(field.id)}
                    >
                      Enable &amp; add
                    </Button>
                  </div>
                {/each}
              </div>
            </div>
          {/if}

          {#if !pickerMatches.enabledGroups.length && !pickerMatches.disabled.length}
            <p class="m-0 px-1.5 py-2 text-xs text-muted-foreground">
              {search.trim() ? 'No matching fields.' : 'All enabled fields are already added.'}
            </p>
          {/if}
        </div>

        {#if onOpenGlobalFields}
          <div class="mt-2 border-t border-border pt-2">
            <Button
              variant="link"
              size="xs"
              class="h-auto px-1 text-xs"
              onclick={() => {
                closePicker();
                onOpenGlobalFields();
              }}
            >
              Manage available fields…
            </Button>
          </div>
        {/if}
      </div>
    {/if}
  </div>

  {#if activeIds && activeItems.length > 0}
    <ul
      aria-label={mode === 'table' ? 'Visible columns' : 'Card fields'}
      class="m-0 grid max-h-56 list-none gap-1 overflow-y-auto rounded-lg border border-border bg-background p-1.5"
    >
      {#each activeItems as item (item.fieldId)}
        <li
          animate:flip={{ duration: prefersReducedMotion() ? 0 : 160, easing: cubicOut }}
          transition:safeSlide={{ duration: 140 }}
          class="flex min-w-0 items-center justify-between gap-2 rounded-md px-2 py-1 text-[13px] hover:bg-secondary/50"
        >
          <div class="flex min-w-0 items-center gap-2">
            <span
              class={[
                'truncate',
                (item.disabledGlobally || item.unavailable) && 'text-muted-foreground line-through'
              ]}
            >
              {item.alias ? `${item.alias} (${item.label})` : item.label}
            </span>
            {#if item.pin}
              <span class="shrink-0 text-[11px] text-muted-foreground">
                {item.pinnedTitle ? 'Pinned' : item.pin === 'left' ? 'Pinned left' : 'Pinned right'}
              </span>
            {/if}
            {#if !item.pinnedTitle && item.disabledGlobally}
              <span class="shrink-0 text-[11px] text-muted-foreground">Disabled globally</span>
              {#if fieldPreferences}
                <Button
                  variant="link"
                  size="xs"
                  class="h-auto shrink-0 px-1 text-[11.5px]"
                  aria-label="Enable {item.label} globally"
                  onclick={() => fieldPreferences.setEnabled(item.fieldId, true)}
                >
                  Enable
                </Button>
              {/if}
            {:else if !item.pinnedTitle && item.unavailable}
              <span class="shrink-0 text-[11px] text-muted-foreground">Unavailable</span>
            {/if}
          </div>

          {#if !item.pinnedTitle}
            <div class="inline-flex shrink-0 items-center gap-0.5">
              <Button
                variant="ghost"
                size="icon-xs"
                class="size-6.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                disabled={item.index <= minMovableIndex}
                onclick={() => move(item.index, -1)}
                aria-label="Move {item.label} up"
                title="Move up"
              >
                <ChevronUp class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                class="size-6.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                disabled={item.index >= activeItems.length - 1}
                onclick={() => move(item.index, 1)}
                aria-label="Move {item.label} down"
                title="Move down"
              >
                <ChevronDown class="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon-xs"
                class="size-6.5 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                onclick={() => remove(item.fieldId)}
                aria-label="Remove {item.label}"
                title="Remove {noun}"
              >
                <X class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
</div>
