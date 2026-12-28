<script lang="ts">
  import { ChevronDown, ChevronUp, Plus, X } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import ExplorerCatalogPicker from './ExplorerCatalogPicker.svelte';
  import ExplorerFilterGroupEditor from './ExplorerFilterGroup.svelte';
  import ExplorerPresetBar from './ExplorerPresetBar.svelte';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import type { CatalogEntry } from './catalog';
  import type {
    ExplorerContext,
    ExplorerField,
    ExplorerFilterGroup,
    ExplorerGroupRule,
    ExplorerQueryConfig,
    ExplorerSortRule
  } from './explorer';
  import type { ExplorerPresets } from './explorer-presets.svelte';
  import type { ExplorerController } from './explorer-store.svelte';

  let {
    controller,
    context,
    filterPresets,
    filtersModified,
    isEnabled,
    partContext,
    onApplyPreset,
    onReset,
    onOpenPresets,
    onUpdateFilter,
    onUpdateSorts,
    onUpdateGroups
  }: {
    controller: ExplorerController;
    context: ExplorerContext;
    filterPresets: ExplorerPresets<'filter'>;
    filtersModified: boolean;
    isEnabled: (field: ExplorerField) => boolean;
    partContext: (entry: CatalogEntry) => string;
    onApplyPreset: (preset: { id: string; config: ExplorerQueryConfig }) => void;
    onReset: () => Promise<void> | void;
    onOpenPresets: (
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
    onUpdateFilter: (filter: ExplorerFilterGroup) => void;
    onUpdateSorts: (sorts: ExplorerSortRule[]) => void;
    onUpdateGroups: (groups: ExplorerGroupRule[]) => void;
  } = $props();

  const id = $props.id();
  const activeFilter = $derived(controller.working.query.filter);
  const activeSorts = $derived(controller.working.query.sorts);
  const activeGroups = $derived(controller.working.query.groups ?? []);
  const moveLeadingThe = $derived(controller.working.query.moveLeadingThe);
  const fieldById = $derived(new Map(context.fields.map((field) => [field.id, field])));
  const sortableFields = $derived(
    context.fields.filter((field) => field.sortable && isEnabled(field))
  );
  const groupFields = $derived(context.fields.filter(isEnabled));
  const unusedGroupFields = $derived(
    groupFields.filter((field) => !activeGroups.some((rule) => rule.fieldId === field.id))
  );
  const quickFields = $derived(context.fields.filter((field) => field.quick && isEnabled(field)));

  // Stable slot keys for sort and group rules across structuredClone updates.
  let nextRuleKey = 1;
  const sortKeys: number[] = [];
  const groupKeys: number[] = [];
  function syncKeys(keys: number[], length: number): number[] {
    while (keys.length < length) keys.push(nextRuleKey++);
    if (keys.length > length) keys.length = length;
    return keys;
  }

  function quickRules(field: ExplorerField) {
    return activeFilter.children.filter(
      (node) =>
        node.kind === 'predicate' &&
        node.fieldId === field.id &&
        node.operator === field.operators[0].id
    );
  }

  const quickItems = $derived(
    quickFields.map((field) => {
      const rules = quickRules(field);
      const rule = rules[0];
      const disabled = activeFilter.op !== 'all' || rules.length > 1;
      const value = !disabled && rule?.kind === 'predicate' ? String(rule.value) : '';
      return {
        field,
        disabled,
        value,
        hasCustomValue: Boolean(value && !field.quick?.some((option) => option.value === value))
      };
    })
  );

  const sortItems = $derived.by(() => {
    const keys = syncKeys(sortKeys, activeSorts.length);
    return activeSorts.map((rule, index) => {
      const candidate = fieldById.get(rule.fieldId);
      const field = candidate?.sortable ? candidate : undefined;
      return { key: keys[index], rule, index, field };
    });
  });

  function isValidBucket(rule: ExplorerGroupRule, field: ExplorerField): boolean {
    if (!rule.bucket) return true;
    return (
      (rule.bucket === 'initial' && field.type === 'string') ||
      ((rule.bucket === 'year' || rule.bucket === 'month') && field.type === 'date') ||
      (rule.bucket === 'decade' && (field.type === 'date' || field.type === 'number'))
    );
  }

  const groupItems = $derived.by(() => {
    const keys = syncKeys(groupKeys, activeGroups.length);
    return activeGroups.map((rule, index) => {
      const field = fieldById.get(rule.fieldId);
      return {
        key: keys[index],
        rule,
        index,
        field,
        invalidBucket: Boolean(field && rule.bucket && !isValidBucket(rule, field))
      };
    });
  });

  function defaultSort(field: ExplorerField): ExplorerSortRule {
    return {
      fieldId: field.id,
      direction: field.type === 'string' ? 'asc' : 'desc',
      missing: 'last'
    };
  }

  function defaultGroup(field: ExplorerField): ExplorerGroupRule {
    return {
      fieldId: field.id,
      direction: 'asc',
      ...(field.id === 'title' ? { bucket: 'initial' as const } : {})
    };
  }

  function setQuick(field: ExplorerField, value: string) {
    const [existing] = quickRules(field);
    const children = [...activeFilter.children];
    const index = existing ? children.indexOf(existing) : children.length;
    if (value) {
      children[index] = {
        kind: 'predicate',
        fieldId: field.id,
        operator: field.operators[0].id,
        value: field.type === 'boolean' ? value === 'true' : value
      };
    } else children.splice(index, 1);
    onUpdateFilter({ ...activeFilter, children });
  }

  function replaceSort(index: number, next: ExplorerSortRule) {
    onUpdateSorts(activeSorts.map((item, i) => (i === index ? next : item)));
  }

  function moveSort(index: number, offset: number) {
    const sorts = [...activeSorts];
    const target = index + offset;
    if (target < 0 || target >= sorts.length) return;
    syncKeys(sortKeys, sorts.length);
    [sortKeys[index], sortKeys[target]] = [sortKeys[target], sortKeys[index]];
    [sorts[index], sorts[target]] = [sorts[target], sorts[index]];
    onUpdateSorts(sorts);
  }

  function removeSort(index: number) {
    syncKeys(sortKeys, activeSorts.length);
    sortKeys.splice(index, 1);
    onUpdateSorts(activeSorts.filter((_, i) => i !== index));
  }

  function addSort() {
    if (!sortableFields.length) return;
    syncKeys(sortKeys, activeSorts.length);
    sortKeys.push(nextRuleKey++);
    onUpdateSorts([...activeSorts, defaultSort(sortableFields[0])]);
  }

  function replaceGroup(index: number, next: ExplorerGroupRule) {
    onUpdateGroups(activeGroups.map((item, i) => (i === index ? next : item)));
  }

  function moveGroup(index: number, offset: number) {
    const next = [...activeGroups];
    const target = index + offset;
    if (target < 0 || target >= next.length) return;
    syncKeys(groupKeys, next.length);
    [groupKeys[index], groupKeys[target]] = [groupKeys[target], groupKeys[index]];
    [next[index], next[target]] = [next[target], next[index]];
    onUpdateGroups(next);
  }

  function removeGroup(index: number) {
    syncKeys(groupKeys, activeGroups.length);
    groupKeys.splice(index, 1);
    onUpdateGroups(activeGroups.filter((_, i) => i !== index));
  }

  function addGroupRule() {
    if (!unusedGroupFields.length) return;
    syncKeys(groupKeys, activeGroups.length);
    groupKeys.push(nextRuleKey++);
    onUpdateGroups([...activeGroups, defaultGroup(unusedGroupFields[0])]);
  }
</script>

{#snippet ruleActions(
  noun: 'sort' | 'group',
  index: number,
  total: number,
  onMove: (offset: number) => void,
  onRemove: () => void
)}
  <div class="inline-flex items-center gap-0.5">
    <Button
      variant="ghost"
      size="icon-xs"
      class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
      disabled={index === 0}
      onclick={() => onMove(-1)}
      aria-label="Move {noun} {index + 1} up"
      title="Move up"
    >
      <ChevronUp class="size-3.75" aria-hidden="true" />
    </Button>
    <Button
      variant="ghost"
      size="icon-xs"
      class="size-7 text-muted-foreground hover:bg-secondary hover:text-foreground"
      disabled={index === total - 1}
      onclick={() => onMove(1)}
      aria-label="Move {noun} {index + 1} down"
      title="Move down"
    >
      <ChevronDown class="size-3.75" aria-hidden="true" />
    </Button>
    <Button
      variant="ghost"
      size="icon-xs"
      class="size-7 text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
      onclick={onRemove}
      aria-label="Remove {noun} {index + 1}"
      title="Remove {noun}"
    >
      <X class="size-3.75" aria-hidden="true" />
    </Button>
  </div>
{/snippet}

{#snippet addButton(label: string, disabled: boolean, onclick: () => void)}
  <Button
    variant="secondary"
    size="sm"
    class="ml-auto h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold max-sm:ml-0"
    {disabled}
    {onclick}
  >
    <Plus class="size-3.5" aria-hidden="true" />{label}
  </Button>
{/snippet}

<Card.Root
  class="filter-panel mb-4.5 grid gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 shadow-none ring-0"
>
  <ExplorerPresetBar
    kind="filter"
    presets={filterPresets}
    appliedPresetId={controller.working.appliedPresetId}
    changed={filtersModified}
    resetting={controller.resetting}
    resetError={controller.resetError}
    onApply={(preset) => onApplyPreset(preset as { id: string; config: ExplorerQueryConfig })}
    {onReset}
    onOpenDialog={onOpenPresets}
  />
  <Separator />
  <div class="filter-section">
    <span class="section-label" aria-hidden="true">Entries</span>
    <ExplorerCatalogPicker
      {context}
      selectedIds={controller.working.query.selectedIds}
      {partContext}
      onchange={(selectedIds) => controller.updateQuery({ selectedIds }, { immediate: true })}
    />
  </div>
  <Separator />
  <div class="filter-section">
    <span class="section-label" aria-hidden="true">Quick</span>
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      {#each quickItems as { field, disabled, value, hasCustomValue } (field.id)}
        <NativeSelect
          size="sm"
          class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
          aria-label="Filter by {field.label.toLowerCase()}"
          {value}
          {disabled}
          onchange={(event) => setQuick(field, event.currentTarget.value)}
        >
          <option value="">{field.label}: All</option>
          {#if hasCustomValue}
            <option {value}>{value}</option>
          {/if}
          {#each field.quick ?? [] as option (option.value)}
            <option value={option.value}>{field.label}: {option.label}</option>
          {/each}
        </NativeSelect>
      {/each}
    </div>
  </div>
  <Separator />
  <div class="filter-section">
    <span class="section-label" aria-hidden="true">Rules</span>
    <ExplorerFilterGroupEditor
      group={activeFilter}
      fields={context.fields}
      {isEnabled}
      onchange={onUpdateFilter}
    />
  </div>
  <Separator />
  <div class="filter-section">
    <Label for="{id}-limit" class="section-label">Result limit</Label>
    <Input
      id="{id}-limit"
      type="number"
      min={1}
      step={1}
      placeholder="No limit"
      class="w-32"
      value={controller.working.query.limit ?? ''}
      oninput={(event) => {
        const input = event.currentTarget;
        if (input.validity.badInput) return;
        if (input.value === '') controller.updateQuery({ limit: undefined });
        else if (Number.isSafeInteger(input.valueAsNumber) && input.valueAsNumber > 0)
          controller.updateQuery({ limit: input.valueAsNumber });
      }}
    />
  </div>
  <Separator />
  <fieldset class="m-0 min-w-0 border-0 p-0">
    <legend class="sr-only">Sort order</legend>
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Sort</span>
      <div class="grid min-w-0 gap-2">
        {#each sortItems as { key, rule, index, field } (key)}
          <div class="min-w-0">
            {#if !field}<Alert.Root variant="destructive" class="mb-1 px-2.5 py-1.5 text-[12.5px]">
                <Alert.Description class="text-destructive">
                  This sort cannot be applied: unknown or unsortable field {rule.fieldId}.
                </Alert.Description>
              </Alert.Root>{/if}
            <div class="flex flex-wrap items-center gap-1.5">
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Sort field"
                value={rule.fieldId}
                onchange={(event) => {
                  const next = sortableFields.find((item) => item.id === event.currentTarget.value);
                  if (next) replaceSort(index, { ...defaultSort(next), missing: rule.missing });
                }}
              >
                {#if !field}<option value={rule.fieldId}>
                    Unknown field: {rule.fieldId}
                  </option>{/if}
                {#if field && !isEnabled(field)}<option value={field.id}>
                    {field.label} (hidden)
                  </option>{/if}
                {#each sortableFields as item (item.id)}<option value={item.id}>
                    {item.label}
                  </option>{/each}
              </NativeSelect>
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Direction"
                value={rule.direction}
                onchange={(event) =>
                  replaceSort(index, {
                    ...rule,
                    direction: event.currentTarget.value as 'asc' | 'desc'
                  })}
              >
                <option value="asc">Ascending</option>
                <option value="desc">Descending</option>
              </NativeSelect>
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Missing values"
                value={rule.missing}
                onchange={(event) =>
                  replaceSort(index, {
                    ...rule,
                    missing: event.currentTarget.value as 'first' | 'last'
                  })}
              >
                <option value="first">Missing first</option>
                <option value="last">Missing last</option>
              </NativeSelect>
              {@render ruleActions(
                'sort',
                index,
                activeSorts.length,
                (offset) => moveSort(index, offset),
                () => removeSort(index)
              )}
              {#if index === 0}
                {@render addButton(
                  'Add sort',
                  activeSorts.length >= 20 || !sortableFields.length,
                  addSort
                )}
              {/if}
            </div>
          </div>
        {:else}
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[13px] leading-8 text-muted-foreground">Default order</span>
            {@render addButton('Add sort', !sortableFields.length, addSort)}
          </div>
        {/each}
        <div class="flex min-h-8 items-center gap-2">
          <Checkbox
            id="{id}-move-leading-the"
            checked={moveLeadingThe}
            onCheckedChange={(checked) =>
              controller.updateQuery({ moveLeadingThe: Boolean(checked) }, { immediate: true })}
          />
          <Label
            for="{id}-move-leading-the"
            class="cursor-pointer text-[13px] font-normal text-foreground"
          >
            Ignore leading "The" (treat "The Title" as "Title, The")
          </Label>
        </div>
      </div>
    </div>
  </fieldset>
  <Separator />
  <fieldset class="m-0 min-w-0 border-0 p-0">
    <legend class="sr-only">Grouping</legend>
    <div class="filter-section">
      <span class="section-label" aria-hidden="true">Groups</span>
      <div class="grid min-w-0 gap-2">
        {#each groupItems as { key, rule, index, field, invalidBucket } (key)}
          <div class="flex flex-wrap items-center gap-1.5">
            <NativeSelect
              size="sm"
              class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
              aria-label="Group field"
              value={rule.fieldId}
              onchange={(event) => {
                const next = fieldById.get(event.currentTarget.value);
                if (next) replaceGroup(index, defaultGroup(next));
              }}
            >
              {#if !field}<option value={rule.fieldId}>
                  Unknown field: {rule.fieldId}
                </option>{/if}
              {#if field && !isEnabled(field)}<option value={field.id}>
                  {field.label} (hidden)
                </option>{/if}
              {#each groupFields as item (item.id)}<option value={item.id}>
                  {item.label}
                </option>{/each}
            </NativeSelect>
            <NativeSelect
              size="sm"
              class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
              aria-label="Group direction"
              value={rule.direction}
              onchange={(event) =>
                replaceGroup(index, {
                  ...rule,
                  direction: event.currentTarget.value as 'asc' | 'desc'
                })}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </NativeSelect>
            {#if field}
              <NativeSelect
                size="sm"
                class="w-auto max-w-full border-border bg-background data-[size=sm]:text-[13px] max-[600px]:data-[size=sm]:text-base"
                aria-label="Group bucket"
                value={rule.width != null ? 'width' : (rule.bucket ?? 'exact')}
                onchange={(event) => {
                  const value = event.currentTarget.value;
                  const base: ExplorerGroupRule = {
                    fieldId: rule.fieldId,
                    direction: rule.direction
                  };
                  const next: ExplorerGroupRule =
                    value === 'width'
                      ? { ...base, width: 10 }
                      : value === 'exact'
                        ? base
                        : {
                            ...base,
                            bucket: value as 'initial' | 'year' | 'month' | 'decade'
                          };
                  replaceGroup(index, next);
                }}
              >
                <option value="exact">Exact values</option>
                {#if field.type === 'string'}<option value="initial">Initial</option>{/if}
                {#if field.type === 'date'}<option value="year">Year</option><option value="month">
                    Month
                  </option>{/if}
                {#if field.type === 'date' || field.type === 'number'}<option value="decade">
                    Decade
                  </option>{/if}
                {#if field.type === 'number'}<option value="width">Numeric bands</option>{/if}
                {#if invalidBucket && rule.bucket}<option value={rule.bucket}>
                    Invalid: {rule.bucket}
                  </option>{/if}
                {#if rule.width != null && field.type !== 'number'}<option value="width">
                    Invalid numeric bands
                  </option>{/if}
              </NativeSelect>
              {#if rule.width != null && field.type === 'number'}
                <Input
                  type="number"
                  aria-label="Band width"
                  min="0.000001"
                  step="any"
                  class="h-8 w-24 bg-background px-2.5 text-[13px] max-[600px]:text-base"
                  value={rule.width}
                  onchange={(event) => {
                    const width = event.currentTarget.valueAsNumber;
                    if (Number.isFinite(width) && width > 0)
                      replaceGroup(index, { ...rule, width });
                  }}
                />
              {/if}
            {/if}
            {@render ruleActions(
              'group',
              index,
              activeGroups.length,
              (offset) => moveGroup(index, offset),
              () => removeGroup(index)
            )}
            {#if index === 0}
              {@render addButton(
                'Add grouping',
                !unusedGroupFields.length || activeGroups.length >= 20,
                addGroupRule
              )}
            {/if}
          </div>
        {:else}
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-[13px] leading-8 text-muted-foreground">No grouping</span>
            {@render addButton('Add grouping', !unusedGroupFields.length, addGroupRule)}
          </div>
        {/each}
      </div>
    </div>
  </fieldset>
</Card.Root>

<style>
  .filter-section {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    align-items: start;
    gap: 8px 12px;
  }
  .section-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted-foreground);
    line-height: 32px;
  }
  @media (max-width: 640px) {
    .filter-section {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .section-label {
      line-height: 1.2;
    }
  }
</style>
