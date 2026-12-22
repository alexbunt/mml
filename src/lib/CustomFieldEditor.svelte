<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { RotateCcw } from '@lucide/svelte';
  import type { CustomFieldValueRecord, Library } from './library.svelte';
  import {
    customFieldApplies,
    customFieldValueSchema,
    type CustomFieldDefinition,
    type CustomFieldValue
  } from './custom-fields';
  import { currencyAffix, formatCurrencyValue } from './iso-currency';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';

  export type CustomFieldsState = {
    saving: boolean;
    status: string;
    hasBlockingError: boolean;
  };

  let {
    entryId,
    format,
    library,
    disabled = false,
    standalone = false,
    onchange,
    onstate,
    onmanage
  }: {
    entryId: string;
    format: string;
    library: Pick<Library, 'request'> & {
      customDefinitions?: readonly CustomFieldDefinition[];
      customValueRecords?: readonly CustomFieldValueRecord[];
    };
    disabled?: boolean;
    standalone?: boolean;
    onchange?: () => void | Promise<void>;
    onstate?: (state: CustomFieldsState) => void;
    onmanage?: () => void;
  } = $props();

  type Row = {
    definition: CustomFieldDefinition;
    draft: CustomFieldValue;
    rawText: string;
    savedValue: CustomFieldValue;
    version: number | null;
    operationId: string | null;
    pendingBody: string | null;
    saving: boolean;
    savingPromise?: Promise<boolean>;
    resave: boolean;
    invalidInput: boolean;
    status: string;
    error: string;
    conflict: boolean;
    unavailable: boolean;
    confirmed?: CustomFieldValue;
    timer?: ReturnType<typeof setTimeout>;
    hasUndo: boolean;
    undoValue?: CustomFieldValue;
    undoTimer?: ReturnType<typeof setTimeout>;
  };

  const uid = $props.id();
  let rows = $state<Row[]>([]);
  let loading = $state(false);
  let loaded = $state(false);
  let loadError = $state('');
  let loadGeneration = 0;
  let active = true;

  function valuesEqual(a: CustomFieldValue, b: CustomFieldValue): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function makeRow(definition: CustomFieldDefinition, record?: CustomFieldValueRecord): Row {
    const value = structuredClone(record?.value ?? null);
    return {
      definition,
      draft: value,
      rawText: value === null ? '' : String(value),
      savedValue: structuredClone(value),
      version: record?.version ?? null,
      operationId: null,
      pendingBody: null,
      saving: false,
      resave: false,
      invalidInput: false,
      status: '',
      error: '',
      conflict: false,
      unavailable: false,
      hasUndo: false
    };
  }

  function nextCheckboxValue(current: CustomFieldValue): boolean | null {
    if (current === null) return true;
    if (current === true) return false;
    return null;
  }

  function clearUndo(row: Row) {
    if (row.undoTimer !== undefined) {
      clearTimeout(row.undoTimer);
      row.undoTimer = undefined;
    }
    row.hasUndo = false;
    row.undoValue = undefined;
  }

  function scheduleUndo(row: Row, previous: CustomFieldValue) {
    clearUndo(row);
    row.undoValue = structuredClone(previous);
    row.hasUndo = true;
    row.undoTimer = setTimeout(() => {
      clearUndo(row);
    }, 6000);
  }

  function isRowDirty(row: Row): boolean {
    if (row.invalidInput) return true;
    const parsed = customFieldValueSchema(row.definition).safeParse(row.draft);
    if (!parsed.success) return true;
    return !valuesEqual(parsed.data, row.savedValue);
  }

  function isFullWidth(row: Row): boolean {
    return (
      row.definition.type === 'long-text' ||
      row.definition.type === 'multiple-choice' ||
      !!row.error ||
      row.conflict ||
      row.unavailable ||
      row.confirmed !== undefined
    );
  }

  function clearAllTimers() {
    for (const row of rows) {
      if (row.timer !== undefined) {
        clearTimeout(row.timer);
        row.timer = undefined;
      }
      if (row.undoTimer !== undefined) {
        clearTimeout(row.undoTimer);
        row.undoTimer = undefined;
      }
    }
  }

  onDestroy(() => {
    active = false;
    ++loadGeneration;
    clearAllTimers();
  });

  function seedFromLibrary(targetEntryId: string, targetFormat: string) {
    const definitions = library.customDefinitions ?? [];
    const values = library.customValueRecords ?? [];
    return definitions
      .filter((definition) => customFieldApplies(definition, targetFormat))
      .map((definition) =>
        makeRow(
          definition,
          values.find(
            (record) => record.entryId === targetEntryId && record.fieldId === definition.id
          )
        )
      );
  }

  async function readFromServer(targetEntryId: string) {
    const response = await library.request(
      `custom-fields?entryId=${encodeURIComponent(targetEntryId)}`
    );
    if (!response) return null;
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(data?.message || 'Could not load custom fields.');
    if (!data || !Array.isArray(data.definitions) || !Array.isArray(data.values)) {
      return { definitions: [] as CustomFieldDefinition[], values: [] as CustomFieldValueRecord[] };
    }
    return data as { definitions: CustomFieldDefinition[]; values: CustomFieldValueRecord[] };
  }

  function reconcile(
    definitions: CustomFieldDefinition[],
    values: CustomFieldValueRecord[],
    targetFormat: string
  ) {
    const applicable = definitions.filter((definition) =>
      customFieldApplies(definition, targetFormat)
    );
    const existingById = new Map(rows.map((row) => [row.definition.id, row]));
    const nextRows: Row[] = [];
    for (const definition of applicable) {
      const record = values.find((item) => item.fieldId === definition.id);
      const existing = existingById.get(definition.id);
      if (!existing) {
        nextRows.push(makeRow(definition, record));
        continue;
      }
      existingById.delete(definition.id);
      const dirty =
        isRowDirty(existing) ||
        existing.saving ||
        existing.conflict ||
        !!existing.pendingBody ||
        existing.confirmed !== undefined;
      if (!dirty) {
        const value = structuredClone(record?.value ?? null);
        existing.definition = definition;
        existing.draft = value;
        existing.rawText = value === null ? '' : String(value);
        existing.savedValue = structuredClone(value);
        existing.version = record?.version ?? null;
        existing.unavailable = false;
        existing.error = '';
      } else if (
        existing.definition.version !== definition.version ||
        existing.version !== (record?.version ?? null)
      ) {
        existing.conflict = true;
        existing.error = 'This field changed elsewhere. Your draft is preserved.';
        existing.status = '';
      }
      nextRows.push(existing);
    }
    for (const orphan of existingById.values()) {
      if (isRowDirty(orphan) || orphan.conflict || orphan.pendingBody) {
        orphan.unavailable = true;
        orphan.conflict = false;
        orphan.pendingBody = null;
        orphan.error = 'This field was deleted or no longer applies. Your draft is preserved.';
        orphan.status = '';
        nextRows.push(orphan);
      }
    }
    rows = nextRows;
  }

  async function load(targetEntryId = entryId, targetFormat = format, preserveExisting = false) {
    const generation = ++loadGeneration;
    if (!preserveExisting) {
      clearAllTimers();
      rows = seedFromLibrary(targetEntryId, targetFormat);
      loadError = '';
      loading = rows.length === 0;
    }
    try {
      const data = await readFromServer(targetEntryId);
      if (!active || generation !== loadGeneration) return;
      if (data) {
        if (preserveExisting) reconcile(data.definitions, data.values, targetFormat);
        else {
          const applicable = data.definitions.filter((definition) =>
            customFieldApplies(definition, targetFormat)
          );
          if (rows.length === 0) {
            rows = applicable.map((definition) =>
              makeRow(
                definition,
                data.values.find((record) => record.fieldId === definition.id)
              )
            );
          } else {
            reconcile(data.definitions, data.values, targetFormat);
          }
        }
      }
      loadError = '';
      loaded = true;
    } catch (cause) {
      if (!active || generation !== loadGeneration) return;
      loadError = cause instanceof Error ? cause.message : 'Could not load custom fields.';
      loaded = true;
    } finally {
      if (active && generation === loadGeneration) loading = false;
    }
  }

  $effect(() => {
    const targetEntryId = entryId;
    const targetFormat = format;
    untrack(() => {
      void load(targetEntryId, targetFormat, false);
    });
  });

  export async function reload(): Promise<void> {
    await load(entryId, format, true);
  }

  let lastState = '';
  $effect(() => {
    const anySaving = rows.some((row) => row.saving);
    const anyBlockingError =
      !!loadError ||
      rows.some(
        (row) =>
          !!row.error ||
          row.conflict ||
          !!row.pendingBody ||
          row.invalidInput ||
          row.confirmed !== undefined
      );
    const status = anySaving
      ? 'Saving…'
      : rows.some((row) => row.status === 'Saved') && !anyBlockingError
        ? 'Changes saved'
        : '';
    const key = `${anySaving}|${status}|${anyBlockingError}`;
    if (key !== lastState) {
      lastState = key;
      untrack(() => onstate?.({ saving: anySaving, status, hasBlockingError: anyBlockingError }));
    }
  });

  function scheduleSave(row: Row, immediate = false) {
    if (row.timer !== undefined) {
      clearTimeout(row.timer);
      row.timer = undefined;
    }
    if (row.conflict || row.unavailable || row.confirmed !== undefined) return;
    if (immediate) {
      void saveRow(row);
    } else {
      row.timer = setTimeout(() => {
        row.timer = undefined;
        void saveRow(row);
      }, 250);
    }
  }

  function editRow(row: Row, value: CustomFieldValue, immediate = false) {
    row.draft = value;
    row.rawText = value === null ? '' : String(value);
    row.invalidInput = false;
    row.status = '';
    if (!row.conflict && !row.unavailable && row.confirmed === undefined) {
      row.error = '';
      row.pendingBody = null;
      row.operationId = crypto.randomUUID();
      scheduleSave(row, immediate);
    }
  }

  function editNumber(row: Row, raw: string, badInput: boolean) {
    row.rawText = raw;
    row.status = '';
    if (badInput) {
      row.invalidInput = true;
      row.error = 'Enter a valid number.';
      if (row.timer !== undefined) {
        clearTimeout(row.timer);
        row.timer = undefined;
      }
      return;
    }
    row.invalidInput = false;
    row.draft = raw === '' ? null : Number(raw);
    if (!row.conflict && !row.unavailable && row.confirmed === undefined) {
      row.error = '';
      row.pendingBody = null;
      row.operationId = crypto.randomUUID();
      scheduleSave(row, false);
    }
  }

  function undoRow(row: Row) {
    if (!row.hasUndo || row.conflict || row.unavailable) return;
    const previous = structuredClone($state.snapshot(row.undoValue ?? null));
    clearUndo(row);
    row.draft = previous;
    row.rawText = previous === null ? '' : String(previous);
    row.invalidInput = false;
    row.status = '';
    row.error = '';
    row.pendingBody = null;
    row.operationId = crypto.randomUUID();
    void saveRow(row, false, false, false);
  }

  async function saveRow(
    row: Row,
    retry = false,
    force = false,
    recordUndo = true
  ): Promise<boolean> {
    if (row.timer !== undefined) {
      clearTimeout(row.timer);
      row.timer = undefined;
    }
    if (row.saving) {
      row.resave = true;
      return (await row.savingPromise) ?? false;
    }
    if (row.unavailable || row.conflict) return false;
    if (!force && !retry && row.confirmed !== undefined) return false;

    let body = row.pendingBody;
    let sentDraft = structuredClone($state.snapshot(row.draft));
    const previousSaved = structuredClone($state.snapshot(row.savedValue));
    if (!retry) {
      if (row.invalidInput) {
        row.error = 'Enter a valid number.';
        return false;
      }
      const parsed = customFieldValueSchema(row.definition).safeParse(sentDraft);
      if (!parsed.success) {
        row.error = parsed.error.issues[0]?.message ?? 'Invalid value.';
        return false;
      }
      if (!force && valuesEqual(parsed.data, row.savedValue)) {
        row.error = '';
        row.pendingBody = null;
        row.operationId = null;
        return true;
      }
      const operationId = row.operationId ?? crypto.randomUUID();
      row.operationId = operationId;
      body = JSON.stringify({
        operationId,
        kind: 'set-value',
        entryId,
        fieldId: row.definition.id,
        definitionVersion: row.definition.version,
        expectedVersion: row.version,
        value: parsed.data
      });
    }
    if (!body) return true;

    row.saving = true;
    row.resave = false;
    row.error = '';
    row.status = 'Saving…';

    const targetEntryId = entryId;
    const run = (async () => {
      let rejected = false;
      try {
        const response = await library.request('custom-fields', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body
        });
        const result = await response.json().catch(() => null);
        if (!response.ok) {
          rejected = response.status < 500;
          if (rejected) row.pendingBody = null;
          if (response.status === 404) {
            await resolve(row);
            return false;
          }
          if (response.status === 409) {
            row.conflict = true;
            row.pendingBody = null;
          } else if (response.status >= 500) {
            row.pendingBody = body;
          }
          throw new Error(result?.message || 'Could not save custom field.');
        }
        if (!active || targetEntryId !== entryId) return true;
        row.pendingBody = null;
        row.operationId = null;
        const saved = result?.value as CustomFieldValueRecord | undefined;
        if (saved) {
          row.version = saved.version;
          row.savedValue = structuredClone(saved.value);
          row.confirmed = undefined;
          row.conflict = false;
          const editedWhileSaving =
            row.resave || !valuesEqual($state.snapshot(row.draft), sentDraft);
          if (!editedWhileSaving) {
            row.draft = structuredClone(saved.value);
            row.rawText = saved.value === null ? '' : String(saved.value);
            row.status = 'Saved';
            if (recordUndo && !valuesEqual(saved.value, previousSaved)) {
              scheduleUndo(row, previousSaved);
            } else if (!recordUndo) {
              clearUndo(row);
            }
          }
        } else {
          row.status = 'Saved';
        }
        await onchange?.();
        return true;
      } catch (cause) {
        if (!active) return false;
        if (!rejected && !row.conflict && !row.pendingBody) row.pendingBody = body;
        row.status = '';
        row.error = cause instanceof Error ? cause.message : 'Could not save custom field.';
        return false;
      } finally {
        row.saving = false;
        row.savingPromise = undefined;
      }
    })();

    row.savingPromise = run;
    const ok = await run;
    if (ok && active && targetEntryId === entryId) {
      const needsFollowUp = row.resave || isRowDirty(row);
      row.resave = false;
      if (needsFollowUp && !row.conflict && !row.unavailable && row.confirmed === undefined) {
        row.operationId = crypto.randomUUID();
        return saveRow(row);
      }
    }
    return ok;
  }

  async function resolve(row: Row) {
    if (row.saving) return;
    row.saving = true;
    try {
      const data = await readFromServer(entryId);
      if (!active || !data) return;
      const applicable = data.definitions.filter((definition) =>
        customFieldApplies(definition, format)
      );
      const definition = applicable.find((item) => item.id === row.definition.id);
      for (const existing of rows) {
        if (existing === row) continue;
        const latest = applicable.find((item) => item.id === existing.definition.id);
        if (!latest) {
          existing.unavailable = true;
          existing.error = 'This field was deleted or no longer applies. Your draft is preserved.';
        } else if (latest.version !== existing.definition.version) {
          existing.conflict = true;
          existing.error = 'This field changed elsewhere. Your draft is preserved.';
        }
      }
      for (const item of applicable) {
        if (!rows.some((existing) => existing.definition.id === item.id)) {
          const value = data.values.find((record) => record.fieldId === item.id);
          rows.push(makeRow(item, value));
        }
      }
      if (!definition) {
        row.unavailable = true;
        row.conflict = false;
        row.pendingBody = null;
        row.error = 'This field was deleted or no longer applies. Your draft is preserved.';
        row.status = '';
        return;
      }
      row.unavailable = false;
      row.definition = definition;
      const current = data.values.find((item) => item.fieldId === definition.id);
      row.version = current?.version ?? null;
      row.savedValue = structuredClone(current?.value ?? null);
      row.confirmed = current?.value ?? null;
      row.conflict = false;
      row.error = '';
      row.status = 'Draft retained. Review it before saving.';
    } catch (cause) {
      row.conflict = true;
      row.error = cause instanceof Error ? cause.message : 'Could not reload field.';
      row.status = '';
    } finally {
      row.saving = false;
    }
  }

  function useSavedValue(row: Row) {
    const value = structuredClone(row.confirmed ?? null);
    row.draft = value;
    row.rawText = value === null ? '' : String(value);
    row.savedValue = structuredClone(value);
    row.confirmed = undefined;
    row.conflict = false;
    row.error = '';
    row.pendingBody = null;
    row.operationId = null;
    row.status = '';
  }

  export function needsFlush(): boolean {
    return (
      !!loadError ||
      rows.some(
        (row) =>
          row.saving ||
          !!row.savingPromise ||
          row.unavailable ||
          row.conflict ||
          !!row.pendingBody ||
          row.confirmed !== undefined ||
          isRowDirty(row)
      )
    );
  }

  export async function flush(): Promise<boolean> {
    clearAllTimers();
    let allOk = !loadError;
    for (const row of rows) {
      if (row.savingPromise) {
        const ok = await row.savingPromise;
        if (!ok) allOk = false;
      }
      if (row.unavailable || row.conflict || row.pendingBody || row.confirmed !== undefined) {
        allOk = false;
        continue;
      }
      if (isRowDirty(row)) {
        const ok = await saveRow(row);
        if (!ok) allOk = false;
      }
    }
    return allOk;
  }

  function optionDisplay(
    options: { id: string; label: string }[],
    option: { id: string; label: string }
  ) {
    return options.filter((item) => item.label === option.label).length > 1
      ? `${option.label} (${option.id})`
      : option.label;
  }

  function formatDisplayValue(definition: CustomFieldDefinition, value: CustomFieldValue): string {
    if (value === null) return 'Unset';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (definition.type === 'single-choice' || definition.type === 'multiple-choice') {
      const renderOption = (id: string) => {
        const match = definition.options.find((item) => item.id === id);
        return match ? optionDisplay(definition.options, match) : `Unknown (${id})`;
      };
      return Array.isArray(value)
        ? value.map(renderOption).join(', ')
        : renderOption(String(value));
    }
    if (definition.type === 'currency')
      return formatCurrencyValue(String(value), definition.currency);
    return String(value);
  }
</script>

{#if standalone || loading || loadError || rows.length > 0 || onmanage}
  <section class="grid gap-3" aria-label="Custom fields">
    {#if standalone || loading || loadError || rows.length > 0}
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-sm font-semibold text-foreground">Custom fields</h3>
        {#if onmanage}
          <Button
            type="button"
            variant="link"
            size="sm"
            class="h-auto px-0 text-xs"
            {disabled}
            onclick={onmanage}
          >
            Manage custom fields
          </Button>
        {/if}
      </div>
    {:else if onmanage}
      <div>
        <Button
          type="button"
          variant="link"
          size="sm"
          class="h-auto justify-self-start px-0"
          {disabled}
          onclick={onmanage}
        >
          Manage custom fields
        </Button>
      </div>
    {/if}

    {#if loading && rows.length === 0}
      <p role="status" class="text-sm text-muted-foreground">Loading custom fields…</p>
    {:else if loadError && rows.length === 0}
      <Alert.Root variant="destructive" class="flex items-center justify-between gap-2">
        <Alert.Description>{loadError}</Alert.Description>
        <Button
          type="button"
          variant="link"
          size="sm"
          class="h-auto px-0"
          onclick={() => void load(entryId, format, false)}
        >
          Retry
        </Button>
      </Alert.Root>
    {:else if standalone && loaded && rows.length === 0}
      <p class="text-sm text-muted-foreground">No applicable custom fields.</p>
    {:else if rows.length > 0}
      <div class="grid grid-cols-2 gap-4">
        {#each rows as row (row.definition.id)}
          {@const inputId = `${uid}-${row.definition.id}`}
          {@const labelId = `${uid}-label-${row.definition.id}`}
          {@const fieldDisabled = disabled || !!row.pendingBody || row.unavailable}
          {@const hasValidationIssue =
            row.invalidInput ||
            !customFieldValueSchema(row.definition).safeParse(row.draft).success}
          <div
            class={['grid min-w-0 content-start gap-1.5', { 'col-span-2': isFullWidth(row) }]}
            data-custom-field-id={row.definition.id}
          >
            <div class="flex min-h-5 items-center justify-between gap-2">
              <div class="flex min-w-0 items-baseline gap-1.5">
                {#if row.definition.type === 'multiple-choice'}
                  <span id={labelId} class="truncate text-sm font-medium text-foreground">
                    {row.definition.label}
                  </span>
                {:else}
                  <Label for={inputId} class="truncate text-sm font-medium text-foreground">
                    {row.definition.label}
                  </Label>
                {/if}
              </div>
              {#if row.hasUndo && !fieldDisabled && !row.conflict}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  class="size-5.5 shrink-0 rounded-full text-muted-foreground hover:text-foreground"
                  aria-label={`Undo ${row.definition.label}`}
                  title="Undo"
                  onclick={() => undoRow(row)}
                >
                  <RotateCcw class="size-3.5" />
                </Button>
              {/if}
            </div>

            {#if row.definition.type === 'long-text'}
              <Textarea
                id={inputId}
                maxlength={10000}
                rows={2}
                disabled={fieldDisabled}
                value={typeof row.draft === 'string' ? row.draft : ''}
                oninput={(event) => editRow(row, event.currentTarget.value)}
              />
            {:else if row.definition.type === 'checkbox'}
              <div class="flex min-h-9 items-center">
                <Checkbox
                  id={inputId}
                  disabled={fieldDisabled}
                  title={row.draft === null ? 'Unset' : row.draft ? 'Checked' : 'Unchecked'}
                  bind:checked={
                    () => row.draft === true, () => editRow(row, nextCheckboxValue(row.draft), true)
                  }
                  bind:indeterminate={() => row.draft === null, () => {}}
                />
              </div>
            {:else if row.definition.type === 'single-choice'}
              <NativeSelect
                id={inputId}
                disabled={fieldDisabled}
                value={typeof row.draft === 'string' ? row.draft : ''}
                onchange={(event) => editRow(row, event.currentTarget.value || null, true)}
              >
                <option value="">Unset</option>
                {#if typeof row.draft === 'string' && !row.definition.options.some((option) => option.id === row.draft)}
                  <option value={row.draft}>Unknown option: {row.draft}</option>
                {/if}
                {#each row.definition.options as option (option.id)}
                  <option value={option.id}>
                    {optionDisplay(row.definition.options, option)}
                  </option>
                {/each}
              </NativeSelect>
            {:else if row.definition.type === 'multiple-choice'}
              <div
                role="group"
                aria-labelledby={labelId}
                class="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-input bg-transparent px-3 py-2"
              >
                {#each row.definition.options as option (option.id)}
                  {@const optionId = `${inputId}-opt-${option.id}`}
                  {@const checked = Array.isArray(row.draft) && row.draft.includes(option.id)}
                  <div class="inline-flex min-w-0 items-center gap-1.5">
                    <Checkbox
                      id={optionId}
                      {checked}
                      disabled={fieldDisabled}
                      onCheckedChange={(next) => {
                        const current = Array.isArray(row.draft) ? row.draft : [];
                        const updated = next
                          ? current.includes(option.id)
                            ? current
                            : [...current, option.id]
                          : current.filter((id) => id !== option.id);
                        editRow(row, updated.length ? updated : null, true);
                      }}
                    />
                    <Label
                      for={optionId}
                      class={[
                        'text-sm font-normal text-foreground',
                        fieldDisabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      ]}
                    >
                      {optionDisplay(row.definition.options, option)}
                    </Label>
                  </div>
                {:else}
                  <span class="text-xs text-muted-foreground">No options defined</span>
                {/each}
                {#each Array.isArray(row.draft) ? row.draft.filter((id) => row.definition.type === 'multiple-choice' && !row.definition.options.some((option) => option.id === id)) : [] as unknown (unknown)}
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={fieldDisabled}
                    onclick={() => {
                      const remaining = (row.draft as string[]).filter((id) => id !== unknown);
                      editRow(row, remaining.length ? remaining : null, true);
                    }}
                  >
                    Remove unknown: {unknown}
                  </Button>
                {/each}
              </div>
            {:else if row.definition.type === 'number'}
              <Input
                id={inputId}
                type="number"
                step="any"
                disabled={fieldDisabled}
                value={row.rawText}
                oninput={(event) =>
                  editNumber(row, event.currentTarget.value, event.currentTarget.validity.badInput)}
              />
            {:else if row.definition.type === 'date'}
              <Input
                id={inputId}
                type="date"
                disabled={fieldDisabled}
                value={typeof row.draft === 'string' ? row.draft : ''}
                onchange={(event) => editRow(row, event.currentTarget.value, true)}
              />
            {:else if row.definition.type === 'currency'}
              {@const affix = currencyAffix(row.definition.currency)}
              <div
                class={[
                  'flex h-9 w-full min-w-0 items-center rounded-md border border-input bg-transparent shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30',
                  { 'opacity-50': fieldDisabled }
                ]}
              >
                {#if affix.position === 'prefix'}
                  <span
                    class="shrink-0 select-none pl-2.5 pr-1 text-sm text-muted-foreground"
                    title={row.definition.currency}
                    data-currency-symbol={row.definition.currency}
                    data-currency-position="prefix"
                  >
                    {affix.symbol}
                  </span>
                {/if}
                <input
                  id={inputId}
                  type="text"
                  inputmode="decimal"
                  disabled={fieldDisabled}
                  class={[
                    'h-full min-w-0 flex-1 bg-transparent py-1 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm',
                    affix.position === 'prefix' ? 'pr-2.5 pl-0' : 'pr-0 pl-2.5'
                  ]}
                  value={typeof row.draft === 'string' ? row.draft : ''}
                  oninput={(event) => editRow(row, event.currentTarget.value)}
                />
                {#if affix.position === 'suffix'}
                  <span
                    class="shrink-0 select-none pr-2.5 pl-1 text-sm text-muted-foreground"
                    title={row.definition.currency}
                    data-currency-symbol={row.definition.currency}
                    data-currency-position="suffix"
                  >
                    {affix.symbol}
                  </span>
                {/if}
              </div>
            {:else}
              <Input
                id={inputId}
                type="text"
                maxlength={row.definition.type === 'short-text' ? 255 : undefined}
                disabled={fieldDisabled}
                value={typeof row.draft === 'string' ? row.draft : ''}
                oninput={(event) => editRow(row, event.currentTarget.value)}
              />
            {/if}

            {#if row.error}
              <p role="alert" class="text-xs text-destructive">
                {row.error}{row.conflict
                  ? ' The field or value changed elsewhere; your draft is preserved.'
                  : ''}
              </p>
            {/if}
            {#if row.conflict || row.unavailable || hasValidationIssue}
              <p class="text-xs text-muted-foreground">
                Preserved draft: {JSON.stringify(row.draft)}
              </p>
            {/if}
            {#if row.confirmed !== undefined}
              <p class="text-xs text-muted-foreground">
                Current saved value: {formatDisplayValue(row.definition, row.confirmed)}
              </p>
            {/if}
            {#if row.pendingBody || row.conflict || row.confirmed !== undefined}
              <div class="flex flex-wrap gap-2 pt-0.5">
                {#if row.pendingBody}
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={row.saving}
                    onclick={() => void saveRow(row, true)}
                  >
                    Retry
                  </Button>
                {/if}
                {#if row.conflict}
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={row.saving}
                    onclick={() => void resolve(row)}
                  >
                    Reload and review draft
                  </Button>
                {/if}
                {#if row.confirmed !== undefined}
                  <Button
                    type="button"
                    size="xs"
                    disabled={row.saving}
                    onclick={() => {
                      row.operationId = crypto.randomUUID();
                      void saveRow(row, false, true);
                    }}
                  >
                    Save draft
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    disabled={row.saving}
                    onclick={() => useSavedValue(row)}
                  >
                    Use saved value
                  </Button>
                {/if}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </section>
{/if}
