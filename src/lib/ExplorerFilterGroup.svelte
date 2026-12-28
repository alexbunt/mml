<script lang="ts">
  import { Plus, X } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import type {
    ExplorerField,
    ExplorerFilterGroup,
    ExplorerFilterNode,
    ExplorerFilterPredicate
  } from './explorer';
  import ExplorerFilterGroupEditor from './ExplorerFilterGroup.svelte';

  let {
    group,
    fields,
    isEnabled = () => true,
    onchange,
    nested = false,
    onremove
  }: {
    group: ExplorerFilterGroup;
    fields: readonly ExplorerField[];
    isEnabled?: (field: ExplorerField) => boolean;
    onchange: (group: ExplorerFilterGroup) => void;
    nested?: boolean;
    onremove?: () => void;
  } = $props();

  const id = $props.id();
  const fieldById = $derived(new Map(fields.map((field) => [field.id, field])));
  const filterableFields = $derived(
    fields.filter((field) => field.operators.length && isEnabled(field))
  );

  // Stable slot keys for child nodes across structuredClone updates.
  let nextKey = 1;
  const childKeys: number[] = [];
  function syncChildKeys(length: number): number[] {
    while (childKeys.length < length) childKeys.push(nextKey++);
    if (childKeys.length > length) childKeys.length = length;
    return childKeys;
  }

  function optionDisplayLabels(field: ExplorerField): Map<string, string> {
    const counts = new Map<string, number>();
    for (const option of field.options ?? []) {
      counts.set(option.label, (counts.get(option.label) ?? 0) + 1);
    }
    const labels = new Map<string, string>();
    for (const option of field.options ?? []) {
      const duplicate = field.category === 'custom' && (counts.get(option.label) ?? 0) > 1;
      labels.set(option.value, duplicate ? `${option.label} (${option.value})` : option.label);
    }
    return labels;
  }

  function describePredicate(child: ExplorerFilterPredicate) {
    const field = fieldById.get(child.fieldId);
    const operator = field?.operators.find((item) => item.id === child.operator);
    const optionValues = field?.options ? new Set(field.options.map((o) => o.value)) : null;
    const invalidOption = Boolean(
      field?.category === 'custom' &&
      optionValues &&
      (typeof child.value === 'string'
        ? !optionValues.has(child.value)
        : Array.isArray(child.value) && child.value.some((value) => !optionValues.has(value)))
    );
    const unknownMultiValues =
      Array.isArray(child.value) && optionValues
        ? child.value.filter((value) => !optionValues.has(value))
        : [];
    const labels = field?.options ? optionDisplayLabels(field) : null;
    return { field, operator, invalidOption, optionValues, unknownMultiValues, labels };
  }

  const childItems = $derived.by(() => {
    const keys = syncChildKeys(group.children.length);
    return group.children.map((child, index) => ({
      key: keys[index],
      index,
      child,
      meta: child.kind === 'predicate' ? describePredicate(child) : null
    }));
  });

  function updateChild(index: number, child: ExplorerFilterNode) {
    onchange({ ...group, children: group.children.map((item, i) => (i === index ? child : item)) });
  }
  function removeChild(index: number) {
    syncChildKeys(group.children.length);
    childKeys.splice(index, 1);
    onchange({ ...group, children: group.children.filter((_, i) => i !== index) });
  }
  function addRule() {
    const field = filterableFields[0];
    if (!field) return;
    const operator = field.operators[0];
    syncChildKeys(group.children.length);
    childKeys.push(nextKey++);
    onchange({
      ...group,
      children: [
        ...group.children,
        {
          kind: 'predicate',
          fieldId: field.id,
          operator: operator.id,
          value: defaultValue(field, operator.valueType)
        }
      ]
    });
  }
  function addGroup() {
    syncChildKeys(group.children.length);
    childKeys.push(nextKey++);
    onchange({
      ...group,
      children: [...group.children, { kind: 'group', op: 'all', children: [] }]
    });
  }
  function defaultValue(field: ExplorerField, type: string) {
    if (type === 'none') return null;
    if (type === 'number') return 0;
    if (type === 'boolean') return false;
    if (type === 'strings') return [];
    return field.options?.[0]?.value ?? '';
  }
</script>

<fieldset
  class={[
    'm-0 min-w-0 border-0 p-0',
    nested &&
      'rounded-lg border border-border border-l-2 border-l-primary bg-background/50 px-2.5 py-2'
  ]}
>
  <legend class="sr-only">Filter group</legend>
  <div class="flex flex-wrap items-center gap-2">
    <div class="inline-flex items-center gap-1.5">
      <Label for="{id}-match" class="text-[12.5px] font-medium text-muted-foreground">Match</Label>
      <NativeSelect
        id="{id}-match"
        size="sm"
        class="w-auto bg-background text-base sm:text-[13px]"
        value={group.op}
        onchange={(event) =>
          onchange({ ...group, op: event.currentTarget.value as ExplorerFilterGroup['op'] })}
      >
        <option value="all">All</option>
        <option value="any">Any</option>
        <option value="none">None</option>
      </NativeSelect>
    </div>
    <div class="inline-flex flex-wrap items-center gap-1.5 sm:ml-auto">
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] gap-1.5 text-[12.5px] font-semibold"
        onclick={addRule}
        disabled={!filterableFields.length}
      >
        <Plus class="size-3.5" aria-hidden="true" />Add rule
      </Button>
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] gap-1.5 text-[12.5px] font-semibold"
        onclick={addGroup}
      >
        <Plus class="size-3.5" aria-hidden="true" />Add group
      </Button>
      {#if onremove}
        <Button
          variant="ghost"
          size="icon-sm"
          class="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          aria-label="Remove group"
          title="Remove group"
          onclick={onremove}
        >
          <X class="size-3.5" aria-hidden="true" />
        </Button>
      {/if}
    </div>
  </div>
  {#if childItems.length}
    <div class="mt-2 grid gap-2">
      {#each childItems as { key, index, child, meta } (key)}
        <div class="min-w-0">
          {#if child.kind === 'group'}
            <ExplorerFilterGroupEditor
              group={child}
              {fields}
              {isEnabled}
              nested={true}
              onchange={(value) => updateChild(index, value)}
              onremove={() => removeChild(index)}
            />
          {:else if meta}
            {#if meta.invalidOption}
              <p role="alert" class="mb-1 text-[12.5px] text-destructive">
                This filter references a deleted option. Select a valid value.
              </p>
            {/if}
            {#if !meta.field || !meta.operator}
              <p role="alert" class="mb-1 text-[12.5px] text-destructive">
                This filter cannot be applied: unknown {!meta.field ? 'field' : 'operator'}.
              </p>
            {/if}
            <div class="flex flex-wrap items-center gap-1.5">
              <NativeSelect
                size="sm"
                aria-label="Field"
                class="w-auto max-w-full bg-background text-base sm:text-[13px]"
                value={child.fieldId}
                onchange={(event) => {
                  const next = fieldById.get(event.currentTarget.value);
                  if (!next || !next.operators.length) return;
                  const op = next.operators[0];
                  updateChild(index, {
                    ...child,
                    fieldId: next.id,
                    operator: op.id,
                    value: defaultValue(next, op.valueType)
                  });
                }}
              >
                {#if !meta.field}<option value={child.fieldId}>
                    Unknown field: {child.fieldId}
                  </option>{/if}
                {#if meta.field && !isEnabled(meta.field)}<option value={meta.field.id}>
                    {meta.field.label} (hidden)
                  </option>{/if}
                {#each filterableFields as item (item.id)}<option value={item.id}>
                    {item.label}{item.category === 'custom' ? ` (${item.id.slice(-8)})` : ''}
                  </option>{/each}
              </NativeSelect>
              <NativeSelect
                size="sm"
                aria-label="Operator"
                class="w-auto max-w-full bg-background text-base sm:text-[13px]"
                value={child.operator}
                onchange={(event) => {
                  const op = meta.field?.operators.find(
                    (item) => item.id === event.currentTarget.value
                  );
                  if (meta.field && op)
                    updateChild(index, {
                      ...child,
                      operator: op.id,
                      value: defaultValue(meta.field, op.valueType)
                    });
                }}
              >
                {#if !meta.operator}<option value={child.operator}>
                    Unknown operator: {child.operator}
                  </option>{/if}
                {#each meta.field?.operators ?? [] as item (item.id)}<option value={item.id}>
                    {item.label}
                  </option>{/each}
              </NativeSelect>
              {#if meta.operator?.valueType === 'number'}
                <Input
                  type="number"
                  step="any"
                  aria-label="Value"
                  class="h-8 w-[84px] bg-background px-2.5 text-base sm:text-[13px]"
                  value={typeof child.value === 'number' ? child.value : ''}
                  oninput={(event) => {
                    if (event.currentTarget.value !== '')
                      updateChild(index, { ...child, value: event.currentTarget.valueAsNumber });
                  }}
                />
              {:else if meta.operator?.valueType === 'boolean'}
                <NativeSelect
                  size="sm"
                  aria-label="Value"
                  class="w-auto bg-background text-base sm:text-[13px]"
                  value={String(child.value)}
                  onchange={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value === 'true' })}
                >
                  <option value="true">True</option>
                  <option value="false">False</option>
                </NativeSelect>
              {:else if meta.operator?.valueType === 'strings' && meta.field?.category === 'custom' && meta.field.options}
                <div role="group" aria-label="Values" class="flex flex-wrap gap-2">
                  {#each meta.field.options as option (option.value)}
                    <label>
                      <input
                        type="checkbox"
                        checked={Array.isArray(child.value) && child.value.includes(option.value)}
                        onchange={(event) => {
                          const current = Array.isArray(child.value) ? child.value : [];
                          updateChild(index, {
                            ...child,
                            value: event.currentTarget.checked
                              ? [...current, option.value]
                              : current.filter((value) => value !== option.value)
                          });
                        }}
                      />
                      {meta.labels?.get(option.value) ?? option.label}
                    </label>
                  {/each}
                  {#each meta.unknownMultiValues as value (value)}
                    <button
                      type="button"
                      onclick={() =>
                        updateChild(index, {
                          ...child,
                          value: (child.value as string[]).filter((item) => item !== value)
                        })}
                    >
                      Remove unknown option: {value}
                    </button>
                  {/each}
                </div>
              {:else if meta.operator?.valueType === 'strings'}
                <Input
                  aria-label="Values, comma separated"
                  class="h-8 w-[170px] max-w-full bg-background px-2.5 text-base sm:text-[13px]"
                  placeholder="Values, comma separated"
                  value={Array.isArray(child.value) ? child.value.join(', ') : ''}
                  onchange={(event) =>
                    updateChild(index, {
                      ...child,
                      value: event.currentTarget.value
                        .split(',')
                        .map((value) => value.trim())
                        .filter(Boolean)
                    })}
                />
              {:else if meta.operator?.valueType === 'string' && meta.field?.options}
                <NativeSelect
                  size="sm"
                  aria-label="Value"
                  class="w-auto max-w-full bg-background text-base sm:text-[13px]"
                  value={typeof child.value === 'string' ? child.value : ''}
                  onchange={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value })}
                >
                  {#if !meta.optionValues?.has(String(child.value))}<option
                      value={String(child.value)}
                    >
                      Unknown value: {String(child.value)}
                    </option>{/if}
                  {#each meta.field.options as option (option.value)}<option value={option.value}>
                      {meta.labels?.get(option.value) ?? option.label}
                    </option>{/each}
                </NativeSelect>
              {:else if meta.operator?.valueType === 'string'}
                <Input
                  aria-label="Value"
                  class="h-8 w-[170px] max-w-full bg-background px-2.5 text-base sm:text-[13px]"
                  placeholder="Value"
                  maxlength={200}
                  value={typeof child.value === 'string' ? child.value : ''}
                  oninput={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value })}
                />
              {:else if !meta.operator}
                <span class="text-[12.5px] text-muted-foreground">
                  Value: {JSON.stringify(child.value)}
                </span>
              {/if}
              <Button
                variant="ghost"
                size="icon-sm"
                class="size-7 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                aria-label="Remove rule"
                title="Remove rule"
                onclick={() => removeChild(index)}
              >
                <X class="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</fieldset>
