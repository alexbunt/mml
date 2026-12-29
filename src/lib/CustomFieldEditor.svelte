<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { RotateCcw } from '@lucide/svelte';
  import type { z } from 'zod';
  import type { CustomFieldValueRecord, Library } from './library.svelte';
  import {
    customFieldApplies,
    customFieldValueSchema,
    customOptionLabels,
    type CustomFieldDefinition,
    type CustomFieldValue
  } from './custom-fields';
  import {
    mutateCustomFields,
    readCustomFields,
    type CustomFieldsEntryData
  } from './custom-fields-client';
  import { currencyAffix, formatCurrencyValue, type CurrencyAffix } from './iso-currency';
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
    onchange?: (saved?: CustomFieldValueRecord) => void | Promise<void>;
    onstate?: (state: CustomFieldsState) => void;
    onmanage?: () => void;
  } = $props();

  type Row = {
    definition: CustomFieldDefinition;
    schema: z.ZodType<CustomFieldValue>;
    optionLabels: Map<string, string> | null;
    affix: CurrencyAffix | null;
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
    invalidDraft: boolean;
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
  let loadedEntryId = '';
  let active = true;

  function valuesEqual(a: CustomFieldValue, b: CustomFieldValue): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function applyDefinition(row: Row, definition: CustomFieldDefinition) {
    row.definition = definition;
    row.schema = customFieldValueSchema(definition);
    row.optionLabels =
      definition.type === 'single-choice' || definition.type === 'multiple-choice'
        ? customOptionLabels(definition.options)
        : null;
    row.affix = definition.type === 'currency' ? currencyAffix(definition.currency) : null;
  }

  function updateRowValidity(row: Row) {
    row.invalidDraft = !row.schema.safeParse(row.draft).success;
  }

  function resetRowState(
    row: Row,
    definition: CustomFieldDefinition,
    record?: { value: CustomFieldValue; version: number | null },
    { keepSaved = false }: { keepSaved?: boolean } = {}
  ) {
    if (
      row.definition !== definition ||
      row.definition.version !== definition.version ||
      !row.schema
    ) {
      applyDefinition(row, definition);
    }
    const value = structuredClone(record?.value ?? null);
    row.draft = value;
    row.rawText = value === null ? '' : String(value);
    if (!keepSaved) {
      row.savedValue = structuredClone(value);
      if (record !== undefined) row.version = record.version;
    }
    row.invalidInput = false;
    row.confirmed = undefined;
    row.conflict = false;
    row.unavailable = false;
    row.error = '';
    row.pendingBody = null;
    row.operationId = null;
    row.status = '';
    updateRowValidity(row);
  }

  function makeRow(definition: CustomFieldDefinition, record?: CustomFieldValueRecord): Row {
    const schema = customFieldValueSchema(definition);
    const row: Row = {
      definition,
      schema,
      optionLabels:
        definition.type === 'single-choice' || definition.type === 'multiple-choice'
          ? customOptionLabels(definition.options)
          : null,
      affix: definition.type === 'currency' ? currencyAffix(definition.currency) : null,
      draft: null,
      rawText: '',
      savedValue: null,
      version: record?.version ?? null,
      operationId: null,
      pendingBody: null,
      saving: false,
      resave: false,
      invalidInput: false,
      invalidDraft: false,
      status: '',
      error: '',
      conflict: false,
      unavailable: false,
      hasUndo: false
    };
    resetRowState(row, definition, {
      value: record?.value ?? null,
      version: record?.version ?? null
    });
    return row;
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
    const parsed = row.schema.safeParse(row.draft);
    if (!parsed.success) return true;
    return !valuesEqual(parsed.data, row.savedValue);
  }

  function isRowDisabled(row: Row): boolean {
    return disabled || !!row.pendingBody || row.unavailable;
  }

  function hasValidationIssue(row: Row): boolean {
    return row.invalidInput || row.invalidDraft;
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

  function rowInputId(row: Row): string {
    return `${uid}-${row.definition.id}`;
  }

  function rowLabelId(row: Row): string {
    return `${uid}-label-${row.definition.id}`;
  }

  function rowOptionId(row: Row, optionId: string): string {
    return `${uid}-${row.definition.id}-opt-${optionId}`;
  }

  function isOptionChecked(row: Row, optionId: string): boolean {
    return Array.isArray(row.draft) && row.draft.includes(optionId);
  }

  function unknownOptions(row: Row): string[] {
    if (row.definition.type !== 'multiple-choice' || !Array.isArray(row.draft)) return [];
    const options = row.definition.options;
    return row.draft.filter((id) => !options.some((option) => option.id === id));
  }

  function optionLabel(row: Row, option: { id: string; label: string }): string {
    return row.optionLabels?.get(option.id) ?? option.label;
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
    const res = await readCustomFields<Partial<CustomFieldsEntryData>>(library, targetEntryId);
    if (res.kind !== 'ok') return res;
    if (!res.data) return { kind: 'ok' as const, data: null };
    return {
      kind: 'ok' as const,
      data: {
        definitions: Array.isArray(res.data.definitions) ? res.data.definitions : [],
        values: Array.isArray(res.data.values) ? res.data.values : []
      }
    };
  }

  function reconcile(
    definitions: CustomFieldDefinition[],
    values: CustomFieldValueRecord[],
    targetFormat: string,
    skipRow?: Row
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
      if (existing === skipRow) {
        nextRows.push(existing);
        continue;
      }
      const dirty =
        isRowDirty(existing) ||
        existing.saving ||
        existing.conflict ||
        !!existing.pendingBody ||
        existing.confirmed !== undefined;
      if (!dirty) {
        resetRowState(existing, definition, {
          value: record?.value ?? null,
          version: record?.version ?? null
        });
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
      if (orphan === skipRow) {
        nextRows.push(orphan);
        continue;
      }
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
      const res = await readFromServer(targetEntryId);
      if (!active || generation !== loadGeneration) return;
      if (res.kind !== 'ok') {
        loadError = res.message || 'Could not load custom fields.';
        loaded = true;
        return;
      }
      const data = res.data;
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
      const entryChanged = targetEntryId !== loadedEntryId;
      loadedEntryId = targetEntryId;
      void load(targetEntryId, targetFormat, !entryChanged);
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
    updateRowValidity(row);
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
    updateRowValidity(row);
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
    resetRowState(
      row,
      row.definition,
      { value: previous, version: row.version },
      { keepSaved: true }
    );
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
      const parsed = row.schema.safeParse(sentDraft);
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
      let savedOnServer = false;
      try {
        const res = await mutateCustomFields<{ value?: CustomFieldValueRecord }>(library, body);
        if (!active || targetEntryId !== entryId) return res.kind === 'ok';
        if (res.kind === 'not_found') {
          row.pendingBody = null;
          await resolveRow(row, true);
          return false;
        }
        if (res.kind === 'conflict') {
          row.conflict = true;
          row.pendingBody = null;
          row.status = '';
          const message = res.message || 'Could not save custom field.';
          row.error = message.includes('draft is preserved')
            ? message
            : `${message} Your draft is preserved.`;
          return false;
        }
        if (res.kind === 'client_error') {
          row.pendingBody = null;
          row.status = '';
          row.error = res.message || 'Could not save custom field.';
          return false;
        }
        if (res.kind === 'retryable') {
          row.pendingBody = body;
          row.status = '';
          row.error = res.message || 'Could not save custom field.';
          return false;
        }
        savedOnServer = true;
        row.pendingBody = null;
        row.operationId = null;
        const saved = res.data?.value;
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
            updateRowValidity(row);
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
        await onchange?.(saved);
        return true;
      } catch (cause) {
        if (!active) return false;
        if (!savedOnServer && !row.conflict && !row.pendingBody) row.pendingBody = body;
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

  async function resolveRow(row: Row, fromSave = false) {
    if (!fromSave) {
      if (row.saving) return;
      row.saving = true;
    }
    const targetEntryId = entryId;
    try {
      const res = await readFromServer(targetEntryId);
      if (!active || targetEntryId !== entryId) return;
      if (res.kind === 'not_found') {
        row.unavailable = true;
        row.conflict = false;
        row.pendingBody = null;
        row.error =
          res.message || 'This field was deleted or no longer applies. Your draft is preserved.';
        row.status = '';
        return;
      }
      if (res.kind !== 'ok') {
        row.conflict = true;
        row.error = res.message || 'Could not reload field.';
        row.status = '';
        return;
      }
      const data = res.data;
      if (!data) return;
      reconcile(data.definitions, data.values, format, row);
      const applicable = data.definitions.filter((definition) =>
        customFieldApplies(definition, format)
      );
      const definition = applicable.find((item) => item.id === row.definition.id);
      if (!definition) {
        row.unavailable = true;
        row.conflict = false;
        row.pendingBody = null;
        row.error = 'This field was deleted or no longer applies. Your draft is preserved.';
        row.status = '';
        return;
      }
      row.unavailable = false;
      applyDefinition(row, definition);
      const current = data.values.find((item) => item.fieldId === definition.id);
      row.version = current?.version ?? null;
      row.savedValue = structuredClone(current?.value ?? null);
      row.confirmed = current?.value ?? null;
      row.conflict = false;
      row.error = '';
      row.status = 'Draft retained. Review it before saving.';
      updateRowValidity(row);
    } catch (cause) {
      row.conflict = true;
      row.error = cause instanceof Error ? cause.message : 'Could not reload field.';
      row.status = '';
    } finally {
      if (!fromSave) row.saving = false;
    }
  }

  function resolve(row: Row) {
    return resolveRow(row, false);
  }

  function useSavedValue(row: Row) {
    resetRowState(row, row.definition, { value: row.confirmed ?? null, version: row.version });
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

  function formatDisplayValue(
    definition: CustomFieldDefinition,
    value: CustomFieldValue,
    labels: Map<string, string> | null = null
  ): string {
    if (value === null) return 'Unset';
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (definition.type === 'single-choice' || definition.type === 'multiple-choice') {
      const optionMap = labels ?? customOptionLabels(definition.options);
      const renderOption = (id: string) => optionMap.get(id) ?? `Unknown (${id})`;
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
          <div
            class={['grid min-w-0 content-start gap-1.5', { 'col-span-2': isFullWidth(row) }]}
            data-custom-field-id={row.definition.id}
          >
            <div class="flex min-h-5 items-center justify-between gap-2">
              <div class="flex min-w-0 items-baseline gap-1.5">
                {#if row.definition.type === 'multiple-choice'}
                  <span id={rowLabelId(row)} class="truncate text-sm font-medium text-foreground">
                    {row.definition.label}
                  </span>
                {:else}
                  <Label for={rowInputId(row)} class="truncate text-sm font-medium text-foreground">
                    {row.definition.label}
                  </Label>
                {/if}
              </div>
              {#if row.hasUndo && !isRowDisabled(row) && !row.conflict}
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
                id={rowInputId(row)}
                maxlength={10000}
                rows={2}
                disabled={isRowDisabled(row)}
                value={typeof row.draft === 'string' ? row.draft : ''}
                oninput={(event) => editRow(row, event.currentTarget.value)}
              />
            {:else if row.definition.type === 'checkbox'}
              <div class="flex min-h-9 items-center">
                <Checkbox
                  id={rowInputId(row)}
                  disabled={isRowDisabled(row)}
                  title={row.draft === null ? 'Unset' : row.draft ? 'Checked' : 'Unchecked'}
                  bind:checked={
                    () => row.draft === true, () => editRow(row, nextCheckboxValue(row.draft), true)
                  }
                  bind:indeterminate={() => row.draft === null, () => {}}
                />
              </div>
            {:else if row.definition.type === 'single-choice'}
              <NativeSelect
                id={rowInputId(row)}
                disabled={isRowDisabled(row)}
                value={typeof row.draft === 'string' ? row.draft : ''}
                onchange={(event) => editRow(row, event.currentTarget.value || null, true)}
              >
                <option value="">Unset</option>
                {#if typeof row.draft === 'string' && !row.definition.options.some((option) => option.id === row.draft)}
                  <option value={row.draft}>Unknown option: {row.draft}</option>
                {/if}
                {#each row.definition.options as option (option.id)}
                  <option value={option.id}>
                    {optionLabel(row, option)}
                  </option>
                {/each}
              </NativeSelect>
            {:else if row.definition.type === 'multiple-choice'}
              <div
                role="group"
                aria-labelledby={rowLabelId(row)}
                class="flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-input bg-transparent px-3 py-2"
              >
                {#each row.definition.options as option (option.id)}
                  <div class="inline-flex min-w-0 items-center gap-1.5">
                    <Checkbox
                      id={rowOptionId(row, option.id)}
                      checked={isOptionChecked(row, option.id)}
                      disabled={isRowDisabled(row)}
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
                      for={rowOptionId(row, option.id)}
                      class={[
                        'text-sm font-normal text-foreground',
                        isRowDisabled(row) ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                      ]}
                    >
                      {optionLabel(row, option)}
                    </Label>
                  </div>
                {:else}
                  <span class="text-xs text-muted-foreground">No options defined</span>
                {/each}
                {#each unknownOptions(row) as unknown (unknown)}
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    disabled={isRowDisabled(row)}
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
                id={rowInputId(row)}
                type="number"
                step="any"
                disabled={isRowDisabled(row)}
                value={row.rawText}
                oninput={(event) =>
                  editNumber(row, event.currentTarget.value, event.currentTarget.validity.badInput)}
              />
            {:else if row.definition.type === 'date'}
              <Input
                id={rowInputId(row)}
                type="date"
                disabled={isRowDisabled(row)}
                value={typeof row.draft === 'string' ? row.draft : ''}
                onchange={(event) => editRow(row, event.currentTarget.value, true)}
              />
            {:else if row.definition.type === 'currency'}
              <div
                class={[
                  'flex h-9 w-full min-w-0 items-center rounded-md border border-input bg-transparent shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30',
                  { 'opacity-50': isRowDisabled(row) }
                ]}
              >
                {#if row.affix?.position === 'prefix'}
                  <span
                    class="shrink-0 select-none pl-2.5 pr-1 text-sm text-muted-foreground"
                    title={row.definition.currency}
                    data-currency-symbol={row.definition.currency}
                    data-currency-position="prefix"
                  >
                    {row.affix.symbol}
                  </span>
                {/if}
                <input
                  id={rowInputId(row)}
                  type="text"
                  inputmode="decimal"
                  disabled={isRowDisabled(row)}
                  class={[
                    'h-full min-w-0 flex-1 bg-transparent py-1 text-base outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm',
                    row.affix?.position === 'prefix' ? 'pr-2.5 pl-0' : 'pr-0 pl-2.5'
                  ]}
                  value={typeof row.draft === 'string' ? row.draft : ''}
                  oninput={(event) => editRow(row, event.currentTarget.value)}
                />
                {#if row.affix?.position === 'suffix'}
                  <span
                    class="shrink-0 select-none pr-2.5 pl-1 text-sm text-muted-foreground"
                    title={row.definition.currency}
                    data-currency-symbol={row.definition.currency}
                    data-currency-position="suffix"
                  >
                    {row.affix.symbol}
                  </span>
                {/if}
              </div>
            {:else}
              <Input
                id={rowInputId(row)}
                type="text"
                maxlength={row.definition.type === 'short-text' ? 255 : undefined}
                disabled={isRowDisabled(row)}
                value={typeof row.draft === 'string' ? row.draft : ''}
                oninput={(event) => editRow(row, event.currentTarget.value)}
              />
            {/if}

            {#if row.error}
              <p role="alert" class="text-xs text-destructive">{row.error}</p>
            {/if}
            {#if row.conflict || row.unavailable || hasValidationIssue(row)}
              <p class="text-xs text-muted-foreground">
                Preserved draft: {row.invalidInput
                  ? row.rawText
                  : formatDisplayValue(row.definition, row.draft, row.optionLabels)}
              </p>
            {/if}
            {#if row.confirmed !== undefined}
              <p class="text-xs text-muted-foreground">
                Current saved value: {formatDisplayValue(
                  row.definition,
                  row.confirmed,
                  row.optionLabels
                )}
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
