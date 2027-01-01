<script module lang="ts">
  import type { CatalogEntry } from './catalog';
  import type { CustomFieldValue } from './custom-fields';

  export type CustomDraft = {
    entry: CatalogEntry;
    fieldId: string;
    fieldLabel: string;
    value: CustomFieldValue;
    definitionVersion: number;
    expectedVersion: number | null;
    operationId: string;
    error?: string;
    conflict?: boolean;
    conflictReady?: boolean;
    busy?: boolean;
  };
</script>

<script lang="ts">
  import { Check, LoaderCircle, RotateCcw, X } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import ChipSelect, { type ChipSelectOption } from './ChipSelect.svelte';
  import ExplorerFieldValue from './ExplorerFieldValue.svelte';
  import {
    customFieldApplies,
    customOptionLabels,
    type CustomFieldDefinition
  } from './custom-fields';
  import type {
    ExplorerField,
    ExplorerFieldContext,
    ExplorerFormatting,
    TableColumnAlign,
    TableEditTrigger
  } from './explorer';
  import { formatEmptyValue, resolveFieldFormatting } from './explorer-formatting';
  import { currencyAffix } from './iso-currency';

  let {
    field,
    definition,
    entry,
    fieldContext,
    value,
    formatting,
    editTrigger = 'click',
    draft,
    editing,
    align = 'left',
    chipRows,
    directBusy = false,
    directError = '',
    directRevertable = false,
    onEdit,
    onChange,
    onSave,
    onCancel,
    onDirectSave,
    onDirectRevert,
    onoverflow
  }: {
    field: ExplorerField;
    definition: CustomFieldDefinition;
    entry: CatalogEntry;
    fieldContext: ExplorerFieldContext;
    value: CustomFieldValue | undefined;
    formatting?: ExplorerFormatting;
    editTrigger?: TableEditTrigger;
    draft: CustomDraft | undefined;
    editing: boolean;
    align?: TableColumnAlign;
    chipRows?: number;
    directBusy?: boolean;
    directError?: string;
    directRevertable?: boolean;
    onEdit: () => void;
    onChange: (draft: CustomDraft, value: CustomFieldValue) => void;
    onSave: (entry: CatalogEntry, definition: CustomFieldDefinition) => void;
    onCancel: () => void;
    onDirectSave?: (value: CustomFieldValue) => void;
    onDirectRevert?: () => void;
    onoverflow?: () => void;
  } = $props();

  const cellId = $props.id();
  const applies = $derived(customFieldApplies(definition, entry.format));
  const opts = $derived(resolveFieldFormatting(formatting, field.id));
  const optionLabels = $derived(
    definition.type === 'single-choice' || definition.type === 'multiple-choice'
      ? customOptionLabels(definition.options)
      : null
  );
  const optionIdSet = $derived(
    definition.type === 'single-choice' || definition.type === 'multiple-choice'
      ? new Set(definition.options.map((option) => option.id))
      : null
  );
  const selectedMultiIds = $derived(
    Array.isArray(draft?.value) ? new Set(draft.value) : new Set<string>()
  );
  const unknownMultiIds = $derived(
    Array.isArray(draft?.value) && optionIdSet
      ? draft.value.filter((optionId) => !optionIdSet.has(optionId))
      : []
  );
  const unknownSingleValue = $derived(
    typeof draft?.value === 'string' && optionIdSet && !optionIdSet.has(draft.value)
      ? draft.value
      : null
  );
  const affix = $derived(
    definition.type === 'currency'
      ? currencyAffix(definition.currency, opts.locale || undefined)
      : null
  );
  const isSingleLine = $derived(
    definition.type === 'short-text' ||
      definition.type === 'number' ||
      definition.type === 'currency' ||
      definition.type === 'date'
  );
  const isInstantSelect = $derived(definition.type === 'single-choice');
  const singleChoiceOptions = $derived.by<ChipSelectOption[]>(() => {
    if (definition.type !== 'single-choice') return [];
    const list: ChipSelectOption[] = [
      { value: '', label: formatEmptyValue('empty', opts.emptyStyle) || 'Unset' }
    ];
    if (unknownSingleValue) {
      list.push({ value: unknownSingleValue, label: `Unknown option: ${unknownSingleValue}` });
    }
    for (const option of definition.options) {
      list.push({ value: option.id, label: optionLabels?.get(option.id) ?? option.label });
    }
    return list;
  });
  const alignClass = $derived(
    align === 'center'
      ? 'justify-center text-center'
      : align === 'right'
        ? 'justify-end text-right'
        : 'justify-start text-left'
  );
  const inapplicableText = $derived(formatEmptyValue('inapplicable', opts.emptyStyle));

  function nextTriState(current: CustomFieldValue | undefined): boolean | null {
    if (current === null || current === undefined) return true;
    if (current === true) return false;
    return null;
  }

  function handleEditorKeydown(event: KeyboardEvent, activeDraft: CustomDraft) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!activeDraft.busy) onCancel();
    } else if (
      event.key === 'Enter' &&
      !(event.target instanceof HTMLButtonElement) &&
      (isSingleLine || isInstantSelect || event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (!activeDraft.busy && !activeDraft.conflict) onSave(entry, definition);
    }
  }
</script>

{#snippet editor(activeDraft: CustomDraft)}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div
    class={[
      'grid w-full min-w-0 gap-1',
      isSingleLine && 'grid-cols-[minmax(0,1fr)_auto] items-center gap-1'
    ]}
    role="group"
    aria-label="Edit {field.label} for {entry.title}"
    onkeydown={(event) => handleEditorKeydown(event, activeDraft)}
  >
    {#if definition.type === 'checkbox'}
      <div class="flex min-h-8 items-center">
        <Checkbox
          aria-label="{field.label} for {entry.title}"
          title={activeDraft.value === null ? 'Unset' : activeDraft.value ? 'Checked' : 'Unchecked'}
          disabled={activeDraft.busy}
          bind:checked={
            () => activeDraft.value === true,
            () => onChange(activeDraft, nextTriState(activeDraft.value))
          }
          bind:indeterminate={() => activeDraft.value === null, () => {}}
        />
      </div>
    {:else if definition.type === 'single-choice'}
      <ChipSelect
        options={singleChoiceOptions}
        value={typeof activeDraft.value === 'string' ? activeDraft.value : ''}
        ariaLabel="{field.label} for {entry.title}"
        variant={opts.chipStyle === 'text'
          ? 'text'
          : opts.chipStyle === 'neutral'
            ? 'chip-neutral'
            : 'chip-color'}
        disabled={activeDraft.busy}
        saving={Boolean(activeDraft.busy)}
        openOnMount={true}
        {align}
        onSelect={(nextValue) => {
          onChange(activeDraft, nextValue || null);
          if (!activeDraft.conflict) onSave(entry, definition);
        }}
        onCancel={() => {
          if (!activeDraft.busy && !activeDraft.error && !activeDraft.conflict) onCancel();
        }}
      />
    {:else if definition.type === 'multiple-choice'}
      <fieldset class="grid gap-1 border-0 p-0" disabled={activeDraft.busy}>
        <legend class="mb-0.5 text-xs font-medium text-muted-foreground">
          {field.label} for {entry.title}
        </legend>
        {#each definition.options as option (option.id)}
          <div class="flex items-center gap-1.5">
            <Checkbox
              id="{cellId}-opt-{option.id}"
              checked={selectedMultiIds.has(option.id)}
              disabled={activeDraft.busy}
              onCheckedChange={(checked) => {
                const values = Array.isArray(activeDraft.value) ? activeDraft.value : [];
                onChange(
                  activeDraft,
                  checked
                    ? values.includes(option.id)
                      ? values
                      : [...values, option.id]
                    : values.filter((optId) => optId !== option.id)
                );
              }}
            />
            <Label
              for="{cellId}-opt-{option.id}"
              class="cursor-pointer text-[13px] font-normal text-foreground"
            >
              {optionLabels?.get(option.id) ?? option.label}
            </Label>
          </div>
        {/each}
        {#each unknownMultiIds as unknown (unknown)}
          <button
            type="button"
            class="justify-self-start text-xs text-destructive underline"
            onclick={() =>
              onChange(
                activeDraft,
                (activeDraft.value as string[]).filter((optId) => optId !== unknown)
              )}
          >
            Remove unknown option: {unknown}
          </button>
        {/each}
      </fieldset>
    {:else if definition.type === 'long-text'}
      <Textarea
        class="min-h-14 bg-background px-2 py-1.5 text-sm"
        aria-label="{field.label} for {entry.title}"
        value={typeof activeDraft.value === 'string' ? activeDraft.value : ''}
        disabled={activeDraft.busy}
        oninput={(event) => onChange(activeDraft, event.currentTarget.value)}
      />
    {:else if definition.type === 'currency' && affix}
      <div
        class="flex h-7 w-full min-w-0 items-center rounded-md border border-input bg-background px-2 text-xs focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50"
      >
        {#if affix.position === 'prefix'}
          <span class="shrink-0 pr-1 text-muted-foreground select-none" title={definition.currency}>
            {affix.symbol}
          </span>
        {/if}
        <input
          aria-label="{field.label} for {entry.title}"
          type="text"
          inputmode="decimal"
          class="h-full min-w-0 flex-1 bg-transparent tabular-nums outline-none"
          value={activeDraft.value === null ? '' : String(activeDraft.value)}
          disabled={activeDraft.busy}
          oninput={(event) => onChange(activeDraft, event.currentTarget.value)}
        />
        {#if affix.position === 'suffix'}
          <span class="shrink-0 pl-1 text-muted-foreground select-none" title={definition.currency}>
            {affix.symbol}
          </span>
        {/if}
      </div>
    {:else}
      <Input
        class="h-7 bg-background px-2 text-xs md:text-xs max-[600px]:text-base"
        aria-label="{field.label} for {entry.title}"
        type={definition.type === 'number'
          ? 'number'
          : definition.type === 'date'
            ? 'date'
            : 'text'}
        step={definition.type === 'number' ? 'any' : undefined}
        value={activeDraft.value === null ? '' : String(activeDraft.value)}
        disabled={activeDraft.busy}
        oninput={(event) =>
          onChange(
            activeDraft,
            definition.type === 'number'
              ? event.currentTarget.value === ''
                ? null
                : event.currentTarget.valueAsNumber
              : event.currentTarget.value
          )}
      />
    {/if}

    {#if isSingleLine}
      <div class="inline-flex shrink-0 items-center gap-0.5">
        <Button
          size="icon-xs"
          class="size-6.5"
          aria-label={activeDraft.error ? 'Retry' : 'Save'}
          title={activeDraft.error ? 'Retry' : 'Save'}
          disabled={activeDraft.busy || activeDraft.conflict}
          onclick={() => onSave(entry, definition)}
        >
          {#if activeDraft.busy}
            <LoaderCircle class="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
          {:else}
            <Check class="size-3.5" aria-hidden="true" />
          {/if}
        </Button>
        <Button
          size="icon-xs"
          variant="secondary"
          class="size-6.5 text-muted-foreground hover:text-foreground"
          aria-label="Cancel"
          title="Cancel"
          disabled={activeDraft.busy}
          onclick={onCancel}
        >
          <X class="size-3.5" aria-hidden="true" />
        </Button>
      </div>
    {:else if !isInstantSelect}
      <div class="flex flex-wrap gap-1">
        <Button
          size="sm"
          class="h-7 px-2.5 text-xs"
          disabled={activeDraft.busy || activeDraft.conflict}
          onclick={() => onSave(entry, definition)}
        >
          {activeDraft.error ? 'Retry' : 'Save'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          class="h-7 px-2.5 text-xs"
          disabled={activeDraft.busy}
          onclick={() => onChange(activeDraft, null)}
        >
          Clear
        </Button>
        <Button
          size="sm"
          variant="ghost"
          class="h-7 px-2.5 text-xs"
          disabled={activeDraft.busy}
          onclick={onCancel}
        >
          Cancel
        </Button>
      </div>
    {/if}

    {#if activeDraft.error}
      <span role="alert" class="col-span-full text-xs text-destructive">{activeDraft.error}</span>
    {/if}
  </div>
{/snippet}

{#if editing && draft}
  {@render editor(draft)}
{:else if !applies}
  <span class="cell-value text-muted-foreground" data-empty="inapplicable" title={inapplicableText}>
    {inapplicableText}
  </span>
{:else if editTrigger === 'readonly'}
  <ExplorerFieldValue
    {field}
    context={fieldContext}
    {formatting}
    customDef={definition}
    customValue={value}
    customOptionLabels={optionLabels ?? undefined}
    {align}
    {chipRows}
    {onoverflow}
  />
{:else if definition.type === 'checkbox' && onDirectSave}
  {const checkedVal = $derived(value === true ? true : value === false ? false : null)}
  <div class={['flex w-full min-w-0 items-center gap-1', alignClass]}>
    {#if opts.booleanStyle === 'checkbox'}
      <Checkbox
        aria-label="Edit {field.label} for {entry.title}"
        title={checkedVal === null ? 'Unset' : checkedVal ? 'Checked' : 'Unchecked'}
        disabled={directBusy}
        checked={checkedVal === true}
        indeterminate={checkedVal === null}
        onCheckedChange={() => {
          if (!directBusy) onDirectSave(nextTriState(checkedVal));
        }}
      />
      <span class="sr-only">
        {checkedVal === null
          ? formatEmptyValue('empty', opts.emptyStyle) || 'Unset'
          : checkedVal
            ? 'Yes'
            : 'No'}
      </span>
    {:else}
      <Button
        variant="ghost"
        class={['inline-cell h-auto min-h-7.5 w-full min-w-0', alignClass]}
        aria-label="Edit {field.label} for {entry.title}"
        disabled={directBusy}
        onclick={() => {
          if (!directBusy) onDirectSave(nextTriState(checkedVal));
        }}
      >
        <ExplorerFieldValue
          {field}
          context={fieldContext}
          {formatting}
          customDef={definition}
          customValue={checkedVal}
          {align}
        />
      </Button>
    {/if}
    {#if directRevertable && onDirectRevert}
      <Button
        variant="ghost"
        size="icon-xs"
        class="size-6 shrink-0 rounded-full text-muted-foreground/75 hover:bg-secondary hover:text-foreground"
        aria-label="Revert {field.label} for {entry.title}"
        title="Revert"
        disabled={directBusy}
        onclick={onDirectRevert}
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />
      </Button>
    {/if}
  </div>
  {#if directError}
    <span role="alert" class="mt-0.5 text-xs text-destructive">{directError}</span>
  {/if}
{:else}
  <Button
    variant="ghost"
    class={['inline-cell h-auto min-h-7.5 w-full min-w-0', alignClass]}
    aria-label="Edit {field.label} for {entry.title}"
    onclick={(event) => {
      if (editTrigger === 'click' || event.detail === 0) onEdit();
    }}
    ondblclick={() => {
      if (editTrigger === 'dblclick') onEdit();
    }}
  >
    <ExplorerFieldValue
      {field}
      context={fieldContext}
      {formatting}
      customDef={definition}
      customValue={value}
      customOptionLabels={optionLabels ?? undefined}
      {align}
      {chipRows}
    />
  </Button>
{/if}
