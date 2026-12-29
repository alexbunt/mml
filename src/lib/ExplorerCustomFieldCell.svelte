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
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import {
    customFieldApplies,
    customOptionLabels,
    type CustomFieldDefinition
  } from './custom-fields';
  import type { ExplorerField, TableColumnAlign } from './explorer';
  import { currencyAffix } from './iso-currency';

  let {
    field,
    definition,
    entry,
    draft,
    editing,
    displayValue,
    align = 'left',
    onEdit,
    onChange,
    onSave,
    onCancel
  }: {
    field: ExplorerField;
    definition: CustomFieldDefinition;
    entry: CatalogEntry;
    draft: CustomDraft | undefined;
    editing: boolean;
    displayValue: string;
    align?: TableColumnAlign;
    onEdit: () => void;
    onChange: (draft: CustomDraft, value: CustomFieldValue) => void;
    onSave: (entry: CatalogEntry, definition: CustomFieldDefinition) => void;
    onCancel: () => void;
  } = $props();

  const cellId = $props.id();
  const applies = $derived(customFieldApplies(definition, entry.format));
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
    definition.type === 'currency' ? currencyAffix(definition.currency) : null
  );
</script>

{#snippet editor(activeDraft: CustomDraft)}
  <div class="grid min-w-0 gap-1">
    {#if definition.type === 'checkbox'}
      <div class="flex min-h-8 items-center">
        <Checkbox
          aria-label="{field.label} for {entry.title}"
          title={activeDraft.value === null ? 'Unset' : activeDraft.value ? 'Checked' : 'Unchecked'}
          disabled={activeDraft.busy}
          bind:checked={
            () => activeDraft.value === true,
            () =>
              onChange(
                activeDraft,
                activeDraft.value === null ? true : activeDraft.value === true ? false : null
              )
          }
          bind:indeterminate={() => activeDraft.value === null, () => {}}
        />
      </div>
    {:else if definition.type === 'single-choice'}
      <NativeSelect
        size="sm"
        class="w-full max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
        aria-label="{field.label} for {entry.title}"
        value={typeof activeDraft.value === 'string' ? activeDraft.value : ''}
        disabled={activeDraft.busy}
        onchange={(event) => onChange(activeDraft, event.currentTarget.value || null)}
      >
        <option value="">Unset</option>
        {#if unknownSingleValue}
          <option value={unknownSingleValue}>Unknown option: {unknownSingleValue}</option>
        {/if}
        {#each definition.options as option (option.id)}
          <option value={option.id}>{optionLabels?.get(option.id) ?? option.label}</option>
        {/each}
      </NativeSelect>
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
        class="flex h-8 w-full min-w-0 items-center rounded-md border border-input bg-background px-2 text-sm focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/50"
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
          class="h-full min-w-0 flex-1 bg-transparent outline-none"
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
        class="h-8 bg-background px-2 text-sm"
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
    {#if activeDraft.error}
      <span role="alert" class="text-xs text-destructive">{activeDraft.error}</span>
    {/if}
    <div class="flex flex-wrap gap-1">
      <Button
        size="sm"
        disabled={activeDraft.busy || activeDraft.conflict}
        onclick={() => onSave(entry, definition)}
      >
        {activeDraft.error ? 'Retry' : 'Save'}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        disabled={activeDraft.busy}
        onclick={() => onChange(activeDraft, null)}
      >
        Clear
      </Button>
      <Button size="sm" variant="ghost" disabled={activeDraft.busy} onclick={onCancel}>
        Cancel
      </Button>
    </div>
  </div>
{/snippet}

{#if editing && draft}
  {@render editor(draft)}
{:else if !applies}
  <span class="cell-value text-muted-foreground">Inapplicable</span>
{:else}
  <Button
    variant="ghost"
    class={[
      'inline-cell h-auto min-h-7.5 w-full min-w-0',
      align === 'center'
        ? 'justify-center text-center'
        : align === 'right'
          ? 'justify-end text-right'
          : 'justify-start text-left'
    ]}
    aria-label="Edit {field.label} for {entry.title}"
    onclick={onEdit}
  >
    <span class="cell-value" title={displayValue}>{displayValue}</span>
  </Button>
{/if}
