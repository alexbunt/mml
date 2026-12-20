<script lang="ts">
  import { Plus, X } from '@lucide/svelte';
  import type { ExplorerField, ExplorerFilterGroup, ExplorerFilterNode } from './explorer';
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
  const filterableFields = $derived(
    fields.filter((field) => field.operators.length && isEnabled(field))
  );

  function updateChild(index: number, child: ExplorerFilterNode) {
    onchange({ ...group, children: group.children.map((item, i) => (i === index ? child : item)) });
  }
  function removeChild(index: number) {
    onchange({ ...group, children: group.children.filter((_, i) => i !== index) });
  }
  function addRule() {
    const field = filterableFields[0];
    if (!field) return;
    const operator = field.operators[0];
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

<fieldset class={['filter-group', { nested }]}>
  <legend class="sr-only">Filter group</legend>
  <div class="group-bar">
    <label class="match-field">
      <span>Match</span>
      <select
        value={group.op}
        onchange={(event) =>
          onchange({ ...group, op: event.currentTarget.value as ExplorerFilterGroup['op'] })}
      >
        <option value="all">All</option>
        <option value="any">Any</option>
        <option value="none">None</option>
      </select>
    </label>
    <div class="group-actions">
      <button type="button" class="chip-btn" onclick={addRule} disabled={!filterableFields.length}>
        <Plus size={14} aria-hidden="true" />Add rule
      </button>
      <button type="button" class="chip-btn" onclick={addGroup}>
        <Plus size={14} aria-hidden="true" />Add group
      </button>
      {#if onremove}
        <button
          type="button"
          class="icon-btn remove"
          aria-label="Remove group"
          title="Remove group"
          onclick={onremove}
        >
          <X size={15} aria-hidden="true" />
        </button>
      {/if}
    </div>
  </div>
  {#if group.children.length}
    <div class="children">
      {#each group.children as child, index (index)}
        <div class="filter-child">
          {#if child.kind === 'group'}
            <ExplorerFilterGroupEditor
              group={child}
              {fields}
              {isEnabled}
              nested={true}
              onchange={(value) => updateChild(index, value)}
              onremove={() => removeChild(index)}
            />
          {:else}
            {@const field = fields.find((item) => item.id === child.fieldId)}
            {@const operator = field?.operators.find((item) => item.id === child.operator)}
            {#if !field || !operator}
              <p role="alert" class="rule-error">
                This filter cannot be applied: unknown {!field ? 'field' : 'operator'}.
              </p>
            {/if}
            <div class="rule">
              <select
                aria-label="Field"
                value={child.fieldId}
                onchange={(event) => {
                  const next = fields.find((item) => item.id === event.currentTarget.value);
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
                {#if !field}<option value={child.fieldId}>
                    Unknown field: {child.fieldId}
                  </option>{/if}
                {#if field && !isEnabled(field)}<option value={field.id}>
                    {field.label} (hidden)
                  </option>{/if}
                {#each filterableFields as item (item.id)}<option value={item.id}>
                    {item.label}
                  </option>{/each}
              </select>
              <select
                aria-label="Operator"
                value={child.operator}
                onchange={(event) => {
                  const op = field?.operators.find((item) => item.id === event.currentTarget.value);
                  if (field && op)
                    updateChild(index, {
                      ...child,
                      operator: op.id,
                      value: defaultValue(field, op.valueType)
                    });
                }}
              >
                {#if !operator}<option value={child.operator}>
                    Unknown operator: {child.operator}
                  </option>{/if}
                {#each field?.operators ?? [] as item (item.id)}<option value={item.id}>
                    {item.label}
                  </option>{/each}
              </select>
              {#if operator?.valueType === 'number'}
                <input
                  type="number"
                  step="any"
                  aria-label="Value"
                  class="value-number"
                  value={typeof child.value === 'number' ? child.value : ''}
                  oninput={(event) => {
                    if (event.currentTarget.value !== '')
                      updateChild(index, { ...child, value: event.currentTarget.valueAsNumber });
                  }}
                />
              {:else if operator?.valueType === 'boolean'}
                <select
                  aria-label="Value"
                  value={String(child.value)}
                  onchange={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value === 'true' })}
                >
                  <option value="true">True</option>
                  <option value="false">False</option>
                </select>
              {:else if operator?.valueType === 'strings'}
                <input
                  aria-label="Values, comma separated"
                  class="value-text"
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
              {:else if operator?.valueType === 'string' && field?.options}
                <select
                  aria-label="Value"
                  value={typeof child.value === 'string' ? child.value : ''}
                  onchange={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value })}
                >
                  {#if !field.options.some((option) => option.value === child.value)}<option
                      value={String(child.value)}
                    >
                      Unknown value: {String(child.value)}
                    </option>{/if}
                  {#each field.options as option (option.value)}<option value={option.value}>
                      {option.label}
                    </option>{/each}
                </select>
              {:else if operator?.valueType === 'string'}
                <input
                  aria-label="Value"
                  class="value-text"
                  placeholder="Value"
                  maxlength="200"
                  value={typeof child.value === 'string' ? child.value : ''}
                  oninput={(event) =>
                    updateChild(index, { ...child, value: event.currentTarget.value })}
                />
              {:else if !operator}
                <span class="unknown-value">Value: {JSON.stringify(child.value)}</span>
              {/if}
              <button
                type="button"
                class="icon-btn remove"
                aria-label="Remove rule"
                title="Remove rule"
                onclick={() => removeChild(index)}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</fieldset>

<style>
  .filter-group {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .filter-group.nested {
    padding: 8px 10px;
    border-radius: 8px;
    background: #18182575;
    border: 1px solid var(--line);
    border-left: 2px solid var(--accent);
  }
  .group-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .match-field {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
  }
  .group-actions {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-left: auto;
  }
  .children {
    display: grid;
    gap: 8px;
    margin-top: 8px;
  }
  .filter-child {
    min-width: 0;
  }
  .rule {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .rule-error {
    margin-bottom: 4px;
    font-size: 12.5px;
  }
  .unknown-value {
    font-size: 12.5px;
    color: var(--muted);
  }
  .filter-group :is(select, input) {
    width: auto;
    min-height: 32px;
    padding: 4px 10px;
    font-size: 13px;
    line-height: 1.35;
    border-radius: 7px;
    background: var(--panel);
    border-color: var(--line);
  }
  .filter-group :is(select, input):hover:not(:disabled) {
    border-color: #45475a;
  }
  .value-number {
    width: 84px;
  }
  .value-text {
    width: 170px;
    max-width: 100%;
  }
  .chip-btn {
    min-height: 30px;
    padding: 4px 10px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
  }
  .chip-btn:hover:enabled {
    background: #45475a;
  }
  .icon-btn {
    width: 28px;
    height: 28px;
    border-radius: 7px;
    color: var(--muted);
    background: transparent;
    flex-shrink: 0;
  }
  .icon-btn:hover:enabled {
    background: var(--surface);
    color: var(--text);
  }
  .icon-btn.remove:hover:enabled {
    color: var(--red);
    background: #f38ba818;
  }
  @media (max-width: 600px) {
    .filter-group :is(select, input) {
      font-size: 16px;
    }
    .group-actions {
      margin-left: 0;
    }
  }
</style>
