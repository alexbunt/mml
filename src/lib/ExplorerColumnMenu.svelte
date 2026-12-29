<script lang="ts">
  import {
    AlignCenter,
    AlignLeft,
    AlignRight,
    ArrowDown,
    ArrowUp,
    EyeOff,
    Filter,
    Maximize2,
    Pin,
    RotateCcw,
    X
  } from '@lucide/svelte';
  import { onMount, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import type {
    ExplorerField,
    ExplorerFilterGroup,
    ExplorerFilterPredicate,
    TableColumnAlign,
    TableColumnPin
  } from './explorer';
  import {
    inspectColumnFilter,
    type ColumnOptionPatch,
    type ResolvedColumnPresentation
  } from './explorer-table-header';

  let {
    field,
    presentation,
    filter,
    sortInfo,
    hasCustomWidth,
    anchor,
    onSort,
    onApplyFilter,
    onClearFilter,
    onOpenFilters,
    onChangeOption,
    onFitToContents,
    onResetWidth,
    onResetColumn,
    onHideColumn,
    onClose
  }: {
    field: ExplorerField;
    presentation: ResolvedColumnPresentation;
    filter: ExplorerFilterGroup;
    sortInfo?: { direction: 'asc' | 'desc'; rank: number };
    hasCustomWidth: boolean;
    anchor: HTMLElement;
    onSort: (direction: 'asc' | 'desc' | null) => void;
    onApplyFilter: (predicate: ExplorerFilterPredicate) => string | null | void;
    onClearFilter: () => void;
    onOpenFilters: () => void;
    onChangeOption: (patch: ColumnOptionPatch) => void;
    onFitToContents: () => void;
    onResetWidth: () => void;
    onResetColumn: () => void;
    onHideColumn: () => void;
    onClose: () => void;
  } = $props();

  const id = $props.id();
  const POPOVER_WIDTH = 284;

  function defaultValueFor(
    targetField: ExplorerField,
    valueType: ExplorerField['operators'][number]['valueType']
  ): ExplorerFilterPredicate['value'] {
    if (valueType === 'none') return null;
    if (valueType === 'number') return 0;
    if (valueType === 'boolean') return true;
    if (valueType === 'strings') return [];
    return targetField.options?.[0]?.value ?? '';
  }

  const inspection = $derived(inspectColumnFilter(filter, field.id));
  const initialFilterState = untrack(() => {
    const current = inspectColumnFilter(filter, field.id);
    const existing = current.predicate?.operator;
    const opId =
      existing && field.operators.some((op) => op.id === existing)
        ? existing
        : (field.operators[0]?.id ?? '');
    const op = field.operators.find((item) => item.id === opId) ?? field.operators[0];
    const val = current.predicate
      ? structuredClone(current.predicate.value)
      : op
        ? defaultValueFor(field, op.valueType)
        : '';
    return { opId, val };
  });

  let operatorId = $state(initialFilterState.opId);
  let filterValue = $state<ExplorerFilterPredicate['value']>(initialFilterState.val);
  let numberDraft = $state(
    typeof initialFilterState.val === 'number' ? String(initialFilterState.val) : ''
  );
  let filterError = $state('');

  const operator = $derived(
    field.operators.find((item) => item.id === operatorId) ?? field.operators[0]
  );

  let aliasDraft = $state('');
  let lastSyncedAlias = '';
  $effect(() => {
    const incoming = presentation.hasAlias ? presentation.label : '';
    if (incoming !== lastSyncedAlias) {
      lastSyncedAlias = incoming;
      aliasDraft = incoming;
    }
  });

  let position = $state({ top: 0, left: 8 });
  let popoverEl = $state<HTMLDivElement | null>(null);
  let closing = false;

  const textFlowSummary = $derived(
    presentation.wrap
      ? presentation.truncate
        ? 'Clamp to 2 lines'
        : 'Wrap full text'
      : presentation.truncate
        ? 'Single-line ellipsis'
        : 'Single-line clip'
  );

  function updatePosition() {
    const rect = anchor.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const height = Math.min(popoverEl?.offsetHeight || 440, vh - 16);
    const left = Math.max(8, Math.min(rect.right - POPOVER_WIDTH, vw - POPOVER_WIDTH - 8));
    const preferredTop = rect.bottom + 6;
    const top = Math.max(8, Math.min(preferredTop, vh - height - 8));
    position = { top, left };
  }

  onMount(() => {
    updatePosition();
    popoverEl
      ?.querySelector<HTMLElement>(
        `#${CSS.escape(`${id}-value`)}, #${CSS.escape(`${id}-operator`)}, #${CSS.escape(`${id}-alias`)}`
      )
      ?.focus();
    const onWindowChange = () => updatePosition();
    window.addEventListener('resize', onWindowChange);
    window.addEventListener('scroll', onWindowChange, true);
    return () => {
      window.removeEventListener('resize', onWindowChange);
      window.removeEventListener('scroll', onWindowChange, true);
    };
  });

  const dismissPopover: Attachment<HTMLElement> = (node) => {
    const onPointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      if (!node.contains(event.target) && !anchor.contains(event.target)) {
        commitAlias();
        closing = true;
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closing = true;
        const target = anchor;
        onClose();
        target.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    node.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      node.removeEventListener('keydown', onKeyDown);
    };
  };

  function handleOperatorChange(nextId: string) {
    operatorId = nextId;
    filterError = '';
    const nextOp = field.operators.find((item) => item.id === nextId);
    if (!nextOp) return;
    if (nextOp.valueType === 'none') {
      filterValue = null;
    } else if (nextOp.valueType === 'number') {
      if (typeof filterValue !== 'number') {
        filterValue = 0;
        numberDraft = '0';
      }
    } else if (nextOp.valueType === 'boolean') {
      if (typeof filterValue !== 'boolean') filterValue = true;
    } else if (nextOp.valueType === 'strings') {
      if (!Array.isArray(filterValue)) {
        filterValue = typeof filterValue === 'string' && filterValue ? [filterValue] : [];
      }
    } else if (typeof filterValue !== 'string') {
      filterValue = field.options?.[0]?.value ?? '';
    }
  }

  function toggleMultiOption(optionValue: string, checked: boolean) {
    const current = Array.isArray(filterValue) ? filterValue : [];
    filterValue = checked
      ? current.includes(optionValue)
        ? current
        : [...current, optionValue]
      : current.filter((item) => item !== optionValue);
  }

  function submitFilter(event: SubmitEvent) {
    event.preventDefault();
    if (!operator) return;
    let nextValue = filterValue;
    if (operator.valueType === 'none') {
      nextValue = null;
    } else if (operator.valueType === 'number') {
      const parsed = Number(numberDraft);
      if (numberDraft.trim() === '' || !Number.isFinite(parsed)) {
        filterError = 'Enter a valid number.';
        return;
      }
      nextValue = parsed;
    }
    const err = onApplyFilter({
      kind: 'predicate',
      fieldId: field.id,
      operator: operator.id,
      value: nextValue
    });
    if (err) {
      filterError = err;
      return;
    }
    closing = true;
    const target = anchor;
    onClose();
    target.focus();
  }

  function commitAlias() {
    if (closing) return;
    const trimmed = aliasDraft.trim().slice(0, 60);
    const current = presentation.hasAlias ? presentation.label : '';
    aliasDraft = trimmed;
    lastSyncedAlias = trimmed;
    if (trimmed !== current) {
      onChangeOption({ alias: trimmed || undefined });
    }
  }

  function clearAlias() {
    aliasDraft = '';
    lastSyncedAlias = '';
    if (presentation.hasAlias) onChangeOption({ alias: undefined });
  }

  function closeWithFocus() {
    commitAlias();
    closing = true;
    const target = anchor;
    onClose();
    target.focus();
  }

  const alignOptions: readonly { value: TableColumnAlign; label: string }[] = [
    { value: 'left', label: 'Left' },
    { value: 'center', label: 'Center' },
    { value: 'right', label: 'Right' }
  ];

  const pinOptions: readonly { value: TableColumnPin | undefined; label: string }[] = [
    { value: 'left', label: 'Left' },
    { value: undefined, label: 'None' },
    { value: 'right', label: 'Right' }
  ];
</script>

<div
  bind:this={popoverEl}
  role="dialog"
  aria-label="Column options for {presentation.label}"
  class="fixed z-40 grid max-h-[min(560px,calc(100vh-16px))] w-[284px] gap-2.5 overflow-y-auto rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
  style:top="{position.top}px"
  style:left="{position.left}px"
  {@attach dismissPopover}
>
  <div class="flex items-start justify-between gap-2">
    <div class="min-w-0">
      <strong class="block truncate text-[13px] font-semibold text-foreground">
        {presentation.label}
      </strong>
      {#if presentation.hasAlias}
        <span class="block truncate text-[11.5px] text-muted-foreground">
          Field: {field.label}
        </span>
      {/if}
    </div>
    <Button
      variant="ghost"
      size="icon-xs"
      class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
      aria-label="Close column options"
      onclick={closeWithFocus}
    >
      <X class="size-3.5" aria-hidden="true" />
    </Button>
  </div>

  {#if field.sortable}
    <div class="grid gap-1">
      <span class="text-xs font-medium text-muted-foreground">Sort</span>
      <div class="flex flex-wrap gap-1">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class={[
            'h-7 flex-1 justify-start gap-1.5 px-2 text-xs',
            sortInfo?.direction === 'asc' && 'bg-primary/15 text-primary hover:text-primary'
          ]}
          onclick={() => {
            closing = true;
            onSort('asc');
            onClose();
          }}
        >
          <ArrowUp class="size-3.5" aria-hidden="true" />Ascending
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class={[
            'h-7 flex-1 justify-start gap-1.5 px-2 text-xs',
            sortInfo?.direction === 'desc' && 'bg-primary/15 text-primary hover:text-primary'
          ]}
          onclick={() => {
            closing = true;
            onSort('desc');
            onClose();
          }}
        >
          <ArrowDown class="size-3.5" aria-hidden="true" />Descending
        </Button>
      </div>
      {#if sortInfo}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class="h-7 justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onclick={() => {
            closing = true;
            onSort(null);
            onClose();
          }}
        >
          <RotateCcw class="size-3.5" aria-hidden="true" />Clear sort
        </Button>
      {/if}
    </div>
  {/if}

  {#if field.operators.length > 0}
    <form class="grid gap-2" onsubmit={submitFilter}>
      <div class="flex items-center justify-between gap-2">
        <span class="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          <Filter class="size-3" aria-hidden="true" />Filter
        </span>
        <Button
          type="button"
          variant="link"
          size="xs"
          class="h-auto px-1 text-xs"
          onclick={() => {
            closing = true;
            onClose();
            onOpenFilters();
          }}
        >
          All filters…
        </Button>
      </div>

      {#if inspection.hasComplex}
        <p class="m-0 text-xs text-muted-foreground">
          Complex filter rules also reference this field.
        </p>
      {/if}

      <div class="grid gap-1">
        <Label for="{id}-operator" class="text-xs text-muted-foreground">Condition</Label>
        <NativeSelect
          id="{id}-operator"
          size="sm"
          class="w-full bg-card text-base sm:text-[13px]"
          value={operatorId}
          onchange={(event) => handleOperatorChange(event.currentTarget.value)}
        >
          {#each field.operators as item (item.id)}
            <option value={item.id}>{item.label}</option>
          {/each}
        </NativeSelect>
      </div>

      {#if operator && operator.valueType !== 'none'}
        <div class="grid gap-1">
          <Label for="{id}-value" class="text-xs text-muted-foreground">Value</Label>
          {#if operator.valueType === 'boolean'}
            <NativeSelect
              id="{id}-value"
              size="sm"
              class="w-full bg-card text-base sm:text-[13px]"
              value={String(Boolean(filterValue))}
              onchange={(event) => (filterValue = event.currentTarget.value === 'true')}
            >
              <option value="true">Yes</option>
              <option value="false">No</option>
            </NativeSelect>
          {:else if operator.valueType === 'string' && field.options?.length}
            <NativeSelect
              id="{id}-value"
              size="sm"
              class="w-full bg-card text-base sm:text-[13px]"
              value={typeof filterValue === 'string' ? filterValue : ''}
              onchange={(event) => (filterValue = event.currentTarget.value)}
            >
              {#each field.options as option (option.value)}
                <option value={option.value}>{option.label}</option>
              {/each}
            </NativeSelect>
          {:else if operator.valueType === 'strings' && field.options?.length}
            <div
              class="grid max-h-32 gap-1.5 overflow-y-auto rounded-md border border-border bg-background p-2"
            >
              {#each field.options as option (option.value)}
                <div class="flex items-center gap-2">
                  <Checkbox
                    id="{id}-opt-{option.value}"
                    checked={Array.isArray(filterValue) && filterValue.includes(option.value)}
                    onCheckedChange={(next) => toggleMultiOption(option.value, Boolean(next))}
                  />
                  <Label
                    for="{id}-opt-{option.value}"
                    class="cursor-pointer text-[13px] font-normal text-foreground"
                  >
                    {option.label}
                  </Label>
                </div>
              {/each}
            </div>
          {:else if operator.valueType === 'number'}
            <Input
              id="{id}-value"
              type="number"
              step="any"
              class="h-8 bg-card text-base sm:text-[13px]"
              bind:value={numberDraft}
            />
          {:else}
            <Input
              id="{id}-value"
              type={field.type === 'date' ? 'date' : 'text'}
              list={field.suggestions?.length ? `${id}-suggestions` : undefined}
              class="h-8 bg-card text-base sm:text-[13px]"
              value={typeof filterValue === 'string' ? filterValue : ''}
              oninput={(event) => (filterValue = event.currentTarget.value)}
            />
            {#if field.suggestions?.length}
              <datalist id="{id}-suggestions">
                {#each field.suggestions as suggestion (suggestion.value)}
                  <option value={suggestion.value}>{suggestion.label}</option>
                {/each}
              </datalist>
            {/if}
          {/if}
        </div>
      {/if}

      {#if filterError}
        <p role="alert" class="m-0 text-xs text-destructive">{filterError}</p>
      {/if}

      <div class="flex flex-wrap items-center gap-1.5">
        <Button type="submit" size="sm" class="h-7 px-2.5 text-xs font-semibold">
          Apply filter
        </Button>
        {#if inspection.predicate}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            class="h-7 px-2.5 text-xs font-semibold"
            onclick={() => {
              closing = true;
              const target = anchor;
              onClearFilter();
              onClose();
              target.focus();
            }}
          >
            Clear filter
          </Button>
        {/if}
      </div>
    </form>
  {/if}

  {#if field.sortable || field.operators.length > 0}
    <Separator />
  {/if}

  <form
    class="grid gap-1"
    onsubmit={(event) => {
      event.preventDefault();
      commitAlias();
    }}
  >
    <div class="flex items-center justify-between gap-2">
      <Label for="{id}-alias" class="text-xs text-muted-foreground">Heading alias</Label>
      {#if presentation.hasAlias || aliasDraft.trim().length > 0}
        <button
          type="button"
          class="text-[11.5px] font-medium text-muted-foreground hover:text-foreground"
          onclick={clearAlias}
        >
          Clear
        </button>
      {/if}
    </div>
    <Input
      id="{id}-alias"
      type="text"
      maxlength={60}
      placeholder={field.label}
      class="h-8 bg-card text-base sm:text-[13px]"
      bind:value={aliasDraft}
      onblur={commitAlias}
    />
  </form>

  <div class="grid gap-1">
    <span class="text-xs font-medium text-muted-foreground" aria-hidden="true">Alignment</span>
    <div
      class="grid grid-cols-3 gap-1 rounded-md bg-secondary p-0.5"
      role="group"
      aria-label="Text alignment"
    >
      {#each alignOptions as opt (opt.value)}
        <Button
          type="button"
          variant="ghost"
          size="xs"
          class={[
            'h-7 gap-1 rounded px-1.5 text-xs font-semibold',
            presentation.align === opt.value
              ? 'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary'
              : 'text-muted-foreground hover:bg-background/50 hover:text-foreground'
          ]}
          aria-pressed={presentation.align === opt.value}
          onclick={() => onChangeOption({ align: opt.value })}
        >
          {#if opt.value === 'left'}
            <AlignLeft class="size-3.5" aria-hidden="true" />
          {:else if opt.value === 'center'}
            <AlignCenter class="size-3.5" aria-hidden="true" />
          {:else}
            <AlignRight class="size-3.5" aria-hidden="true" />
          {/if}
          {opt.label}
        </Button>
      {/each}
    </div>
  </div>

  {#if presentation.supportsTextFlow}
    <div class="grid gap-1.5">
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs font-medium text-muted-foreground">Text overflow</span>
        <span class="text-[11px] text-muted-foreground">{textFlowSummary}</span>
      </div>
      <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <div class="flex items-center gap-2">
          <Checkbox
            id="{id}-wrap"
            checked={presentation.wrap}
            onCheckedChange={(checked) => onChangeOption({ wrap: Boolean(checked) })}
          />
          <Label for="{id}-wrap" class="cursor-pointer text-[13px] font-normal text-foreground">
            Wrap text
          </Label>
        </div>
        <div class="flex items-center gap-2">
          <Checkbox
            id="{id}-truncate"
            checked={presentation.truncate}
            onCheckedChange={(checked) => onChangeOption({ truncate: Boolean(checked) })}
          />
          <Label for="{id}-truncate" class="cursor-pointer text-[13px] font-normal text-foreground">
            Truncate
          </Label>
        </div>
      </div>
    </div>
  {/if}

  <div class="grid gap-1">
    <span class="flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <Pin class="size-3" aria-hidden="true" />Pin column
    </span>
    {#if presentation.canPin}
      <div
        class="grid grid-cols-3 gap-1 rounded-md bg-secondary p-0.5"
        role="group"
        aria-label="Pin column"
      >
        {#each pinOptions as opt (opt.label)}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            class={[
              'h-7 rounded px-1.5 text-xs font-semibold',
              presentation.pin === opt.value
                ? 'bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary'
                : 'text-muted-foreground hover:bg-background/50 hover:text-foreground'
            ]}
            aria-pressed={presentation.pin === opt.value}
            onclick={() => onChangeOption({ pin: opt.value })}
          >
            {opt.label}
          </Button>
        {/each}
      </div>
    {:else}
      <p class="m-0 text-xs text-muted-foreground">Pinned left (always visible)</p>
    {/if}
  </div>

  <Separator />
  <div class="grid gap-1">
    <Button
      type="button"
      variant="ghost"
      size="xs"
      class="h-7 justify-start gap-1.5 px-2 text-xs"
      onclick={() => {
        closing = true;
        onFitToContents();
        onClose();
      }}
    >
      <Maximize2 class="size-3.5" aria-hidden="true" />Fit to contents
    </Button>
    {#if hasCustomWidth}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-7 justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
        onclick={() => {
          closing = true;
          onResetWidth();
          onClose();
        }}
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />Reset width
      </Button>
    {/if}
    {#if presentation.customized || hasCustomWidth}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-7 justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
        onclick={() => {
          closing = true;
          onResetColumn();
          onClose();
        }}
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />Reset column
      </Button>
    {/if}
    {#if presentation.canHide}
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="h-7 justify-start gap-1.5 px-2 text-xs text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        onclick={() => {
          closing = true;
          onHideColumn();
          onClose();
        }}
      >
        <EyeOff class="size-3.5" aria-hidden="true" />Hide column
      </Button>
    {/if}
  </div>
</div>
