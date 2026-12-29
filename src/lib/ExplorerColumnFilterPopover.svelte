<script lang="ts">
  import { X } from '@lucide/svelte';
  import { onMount, untrack } from 'svelte';
  import type { Attachment } from 'svelte/attachments';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import type { ExplorerField, ExplorerFilterGroup, ExplorerFilterPredicate } from './explorer';
  import { inspectColumnFilter } from './explorer-table-header';

  let {
    field,
    filter,
    anchor,
    onApply,
    onClear,
    onOpenFilters,
    onClose
  }: {
    field: ExplorerField;
    filter: ExplorerFilterGroup;
    anchor: HTMLElement;
    onApply: (predicate: ExplorerFilterPredicate) => string | null | void;
    onClear: () => void;
    onOpenFilters: () => void;
    onClose: () => void;
  } = $props();

  const id = $props.id();
  const POPOVER_WIDTH = 280;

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
  const initialState = untrack(() => {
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

  let operatorId = $state(initialState.opId);
  let value = $state<ExplorerFilterPredicate['value']>(initialState.val);
  let numberDraft = $state(typeof initialState.val === 'number' ? String(initialState.val) : '');
  let error = $state('');
  let position = $state({ top: 0, left: 8 });
  let popoverEl = $state<HTMLDivElement | null>(null);

  const operator = $derived(
    field.operators.find((item) => item.id === operatorId) ?? field.operators[0]
  );

  function updatePosition() {
    const rect = anchor.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const left = Math.max(8, Math.min(rect.right - POPOVER_WIDTH, vw - POPOVER_WIDTH - 8));
    const top = Math.max(8, Math.min(rect.bottom + 6, vh - 220));
    position = { top, left };
  }

  onMount(() => {
    updatePosition();
    popoverEl
      ?.querySelector<HTMLElement>(
        `#${CSS.escape(`${id}-value`)}, #${CSS.escape(`${id}-operator`)}`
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
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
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
    error = '';
    const nextOp = field.operators.find((item) => item.id === nextId);
    if (!nextOp) return;
    if (nextOp.valueType === 'none') {
      value = null;
    } else if (nextOp.valueType === 'number') {
      if (typeof value !== 'number') {
        value = 0;
        numberDraft = '0';
      }
    } else if (nextOp.valueType === 'boolean') {
      if (typeof value !== 'boolean') value = true;
    } else if (nextOp.valueType === 'strings') {
      if (!Array.isArray(value)) value = typeof value === 'string' && value ? [value] : [];
    } else if (typeof value !== 'string') {
      value = field.options?.[0]?.value ?? '';
    }
  }

  function toggleMultiOption(optionValue: string, checked: boolean) {
    const current = Array.isArray(value) ? value : [];
    value = checked
      ? current.includes(optionValue)
        ? current
        : [...current, optionValue]
      : current.filter((item) => item !== optionValue);
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!operator) return;
    let nextValue = value;
    if (operator.valueType === 'none') {
      nextValue = null;
    } else if (operator.valueType === 'number') {
      const parsed = Number(numberDraft);
      if (numberDraft.trim() === '' || !Number.isFinite(parsed)) {
        error = 'Enter a valid number.';
        return;
      }
      nextValue = parsed;
    }
    const err = onApply({
      kind: 'predicate',
      fieldId: field.id,
      operator: operator.id,
      value: nextValue
    });
    if (err) {
      error = err;
      return;
    }
    const target = anchor;
    onClose();
    target.focus();
  }
</script>

<div
  bind:this={popoverEl}
  role="dialog"
  aria-label="Filter {field.label} column"
  class="fixed z-40 w-[280px] rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
  style:top="{position.top}px"
  style:left="{position.left}px"
  {@attach dismissPopover}
>
  <div class="mb-2 flex items-center justify-between gap-2">
    <strong class="truncate text-[13px] font-semibold text-foreground">
      Filter · {field.label}
    </strong>
    <Button
      variant="ghost"
      size="icon-xs"
      class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
      aria-label="Close filter"
      onclick={() => {
        const target = anchor;
        onClose();
        target.focus();
      }}
    >
      <X class="size-3.5" aria-hidden="true" />
    </Button>
  </div>

  {#if inspection.hasComplex}
    <p class="mb-2 text-xs text-muted-foreground">
      Complex filter rules also reference this field.
    </p>
  {/if}

  <form class="grid gap-2" onsubmit={submit}>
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
            value={String(Boolean(value))}
            onchange={(event) => (value = event.currentTarget.value === 'true')}
          >
            <option value="true">Yes</option>
            <option value="false">No</option>
          </NativeSelect>
        {:else if operator.valueType === 'string' && field.options?.length}
          <NativeSelect
            id="{id}-value"
            size="sm"
            class="w-full bg-card text-base sm:text-[13px]"
            value={typeof value === 'string' ? value : ''}
            onchange={(event) => (value = event.currentTarget.value)}
          >
            {#each field.options as option (option.value)}
              <option value={option.value}>{option.label}</option>
            {/each}
          </NativeSelect>
        {:else if operator.valueType === 'strings' && field.options?.length}
          <div
            class="grid max-h-36 gap-1.5 overflow-y-auto rounded-md border border-border bg-background p-2"
          >
            {#each field.options as option (option.value)}
              <div class="flex items-center gap-2">
                <Checkbox
                  id="{id}-opt-{option.value}"
                  checked={Array.isArray(value) && value.includes(option.value)}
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
            value={typeof value === 'string' ? value : ''}
            oninput={(event) => (value = event.currentTarget.value)}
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

    {#if error}
      <p role="alert" class="m-0 text-xs text-destructive">{error}</p>
    {/if}

    <div class="flex flex-wrap items-center gap-1.5 pt-1">
      <Button type="submit" size="sm" class="h-7.5 px-2.5 text-[12.5px] font-semibold">
        Apply
      </Button>
      {#if inspection.predicate}
        <Button
          type="button"
          variant="secondary"
          size="sm"
          class="h-7.5 px-2.5 text-[12.5px] font-semibold"
          onclick={() => {
            const target = anchor;
            onClear();
            onClose();
            target.focus();
          }}
        >
          Clear
        </Button>
      {/if}
      <Button
        type="button"
        variant="link"
        size="xs"
        class="ml-auto h-auto px-1 text-xs"
        onclick={() => {
          onClose();
          onOpenFilters();
        }}
      >
        All filters…
      </Button>
    </div>
  </form>
</div>
