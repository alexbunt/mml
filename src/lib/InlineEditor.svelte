<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Check, LoaderCircle, Plus, Trash2, X } from '@lucide/svelte';
  import {
    changeStatus,
    priorities,
    statusLabels,
    today,
    trackingSchema,
    validateProgress,
    historySchema,
    type LibraryEntry,
    type Progress,
    type HistoryEntry,
    type Tracking,
    type TrackingStatus
  } from './tracking';
  import type { Library } from './library.svelte';

  type Field = 'status' | 'progress' | 'priority' | 'tags' | 'history' | 'notes';
  let {
    item,
    field,
    label,
    library,
    close,
    onSaved
  }: {
    item: LibraryEntry;
    field: Field;
    label: string;
    library: Library;
    close: (direction?: number, restoreFocus?: boolean) => void;
    onSaved?: (previous: Tracking) => void;
  } = $props();
  const initialRecord = untrack(() => library.recordFor(library.canonicalIdOf(item.entry.id)));
  const initialBase = untrack(() =>
    structuredClone(
      library.draftFor(item.entry, initialRecord?.tracking.deleted ?? false).tracking
    )
  );
  const initiallyTracked = untrack(() => Boolean(initialRecord && !initialRecord.tracking.deleted));
  const initialFieldValue = untrack(() =>
    structuredClone($state.snapshot(item.tracking[field]))
  );
  let value = $state<any>(untrack(() => structuredClone(initialFieldValue)));
  let text = $state(untrack(() => (field === 'tags' ? (value as string[]).join(', ') : '')));
  let error = $state('');
  let loading = $state(untrack(() => field === 'notes'));
  let saving = $state(false);
  let baseline = $state<{ notes: string; version: number }>();
  let input: HTMLElement;
  const instant = $derived(field === 'status' || field === 'priority');
  const multiline = $derived(field === 'notes' || field === 'history');
  function loadNotes() {
    loading = true;
    error = '';
    void library
      .readNotes(library.canonicalIdOf(item.entry.id))
      .then((result) => {
        baseline = result;
        value = result.notes;
        loading = false;
        void tick().then(() => input?.focus());
      })
      .catch((cause) => {
        error = cause instanceof Error ? cause.message : 'Could not load notes.';
        loading = false;
      });
  }
  untrack(() => {
    if (field === 'notes') loadNotes();
  });
  function focusInput(node: HTMLElement) {
    input = node;
    if (!untrack(() => loading)) node.focus();
  }
  function progressValue(progress: Progress) {
    return 'minutes' in progress
      ? progress.minutes
      : 'pages' in progress
        ? progress.pages
        : progress.percentage;
  }
  function updateProgress(number: number) {
    value =
      'minutes' in value
        ? { ...value, minutes: number }
        : 'pages' in value
          ? { ...value, pages: number }
          : { ...value, percentage: number };
  }
  async function submit(direction = 0) {
    if (saving || loading || (field === 'notes' && !baseline)) return false;
    const nextValue =
      field === 'tags'
        ? text
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean)
        : $state.snapshot(value);
    const validation =
      field === 'progress'
        ? validateProgress(nextValue, item.entry)
        : field === 'history'
          ? historySchema.safeParse(nextValue).success
            ? null
            : 'Check dates: finish must not precede start.'
          : field === 'notes'
            ? nextValue.length > 20000
              ? 'Notes must be 20000 characters or fewer.'
              : null
            : (() => {
                const result = trackingSchema.shape[field].safeParse(nextValue);
                return result.success ? null : result.error.issues[0].message;
              })();
    if (validation) {
      error = validation;
      return false;
    }
    saving = true;
    error = '';
    try {
      const canonicalId = library.canonicalIdOf(item.entry.id);
      if (field === 'notes') {
        await library.saveNotes(canonicalId, nextValue as string, baseline!.version);
      } else {
        const entry =
          library.catalog.find((candidate) => candidate.id === canonicalId) ?? {
            ...item.entry,
            id: canonicalId
          };
        const next = structuredClone(initialBase);
        const draftItem = { entry, tracking: next };
        if (field === 'status') {
          changeStatus(draftItem, nextValue as TrackingStatus, today());
          if (next.status === 'queued' && initialBase.status !== 'queued')
            next.queueOrder = Date.now();
        } else {
          Object.assign(next, { [field]: structuredClone(nextValue) });
        }
        const isPart = entry.format === 'season' || entry.format === 'episode';
        next.deleted = isPart ? (next.status === 'queued' ? false : initialBase.deleted) : false;
        await library.saveEntryTracking(entry, next, {
          base: initialBase,
          tracked: initiallyTracked
        });
        onSaved?.({
          ...structuredClone(initialBase),
          deleted: initialRecord ? initialRecord.tracking.deleted : true
        });
      }
      close(direction);
      return true;
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not save changes.';
      return false;
    } finally {
      saving = false;
    }
  }
  function keyboard(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!saving) close();
    } else if (
      event.key === 'Enter' &&
      !(event.target instanceof HTMLButtonElement) &&
      ((field !== 'notes' && field !== 'history' && field !== 'tags') || event.ctrlKey)
    ) {
      event.preventDefault();
      if (instant && value === initialFieldValue) close();
      else void submit();
    } else if (event.key === 'Tab') {
      const controls = Array.from(
        event.currentTarget instanceof HTMLElement
          ? event.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea, button')
          : []
      );
      const index = controls.indexOf(event.target as HTMLElement);
      const compound = field === 'history' || field === 'notes' || field === 'tags';
      if (!compound || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
        event.preventDefault();
        const direction = event.shiftKey ? -1 : 1;
        if (instant && value === initialFieldValue) close(direction);
        else void submit(direction);
      }
    }
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions: handles keyboard events bubbling from editor controls -->
<div
  class={['inline-editor', { compact: !multiline && !instant }]}
  onkeydown={keyboard}
  role="group"
  aria-label="Edit {label} for {item.entry.title}"
>
  {#if loading}
    <span class="loading-status" role="status">
      <LoaderCircle size={13} class="motion-safe:animate-spin" aria-hidden="true" />Loading notes…
    </span>
  {:else if field === 'status'}
    <div class="instant-select">
      <select
        class="inline-control"
        {@attach focusInput}
        aria-label="{label} for {item.entry.title}"
        disabled={saving}
        bind:value
        onchange={() => void submit()}
        onblur={() => {
          if (!saving && !error) close(0, false);
        }}
      >
        {#each Object.entries(statusLabels(item.entry.format)) as [key, name]}<option value={key}>
            {name}
          </option>{/each}
      </select>
      {#if saving}
        <LoaderCircle size={13} class="motion-safe:animate-spin shrink-0 text-[var(--muted)]" aria-hidden="true" />
      {/if}
    </div>
  {:else if field === 'priority'}
    <div class="instant-select">
      <select
        class="inline-control"
        {@attach focusInput}
        aria-label="{label} for {item.entry.title}"
        disabled={saving}
        bind:value
        onchange={() => void submit()}
        onblur={() => {
          if (!saving && !error) close(0, false);
        }}
      >
        {#each Object.entries(priorities) as [key, name]}<option value={key}>{name}</option>{/each}
      </select>
      {#if saving}
        <LoaderCircle size={13} class="motion-safe:animate-spin shrink-0 text-[var(--muted)]" aria-hidden="true" />
      {/if}
    </div>
  {:else if field === 'progress'}
    <input
      class="inline-control"
      {@attach focusInput}
      aria-label="{label} for {item.entry.title}"
      type="number"
      min="0"
      step={'percentage' in value ? 'any' : '1'}
      disabled={saving}
      value={progressValue(value)}
      oninput={(event) => updateProgress(event.currentTarget.valueAsNumber)}
    />
  {:else if field === 'tags'}
    <input
      class="inline-control"
      {@attach focusInput}
      aria-label="{label} for {item.entry.title}"
      disabled={saving}
      bind:value={text}
      placeholder="Comma-separated tags"
    />
  {:else if field === 'notes'}
    <textarea
      class="inline-control inline-notes"
      {@attach focusInput}
      aria-label="{label} for {item.entry.title}"
      disabled={saving}
      bind:value
      rows="3"
      maxlength="20000"
    ></textarea>
  {:else}
    {#each value as date, index}
      <div class="date-row">
        <label>
          Start date
          <input
            class="inline-control"
            type="date"
            disabled={saving}
            value={date.started ?? ''}
            oninput={(event) => (date.started = event.currentTarget.value || null)}
          />
        </label>
        <label>
          Finish date
          <input
            class="inline-control"
            type="date"
            disabled={saving}
            value={date.finished ?? ''}
            oninput={(event) => (date.finished = event.currentTarget.value || null)}
          />
        </label>
        <button
          type="button"
          class="remove-date-btn"
          disabled={saving}
          onclick={async (event) => {
            const editor = event.currentTarget.closest('.inline-editor');
            value = value.filter((_: HistoryEntry, i: number) => i !== index);
            await tick();
            (editor?.querySelector('button') as HTMLElement | null)?.focus();
          }}
        >
          <Trash2 size={12} aria-hidden="true" />Remove date
        </button>
      </div>
    {/each}
    <button
      type="button"
      class="add-date-btn"
      disabled={saving}
      {@attach focusInput}
      onclick={async (event) => {
        const button = event.currentTarget;
        value = [...value, { started: null, finished: null }];
        await tick();
        (button.previousElementSibling?.querySelector('input') as HTMLElement | null)?.focus();
      }}
    >
      <Plus size={13} aria-hidden="true" />Add date
    </button>
  {/if}
  {#if !multiline && !instant && !loading}
    <div class="inline-actions">
      <button
        type="button"
        class="action-btn save"
        aria-label="Save"
        title="Save"
        aria-busy={saving}
        disabled={saving}
        onclick={() => void submit()}
      >
        {#if saving}
          <LoaderCircle size={13} class="motion-safe:animate-spin" aria-hidden="true" />
        {:else}
          <Check size={14} aria-hidden="true" />
        {/if}
      </button>
      <button
        type="button"
        class="action-btn cancel"
        aria-label="Cancel"
        title="Cancel"
        disabled={saving}
        onclick={() => close()}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  {/if}
  {#if error}<span class="inline-error" role="alert">{error}</span>{/if}
  {#if multiline && !loading}
    <div class="editor-footer">
      {#if field === 'notes' && !baseline}
        <button type="button" class="footer-btn save" onclick={loadNotes}>Retry</button>
      {:else}
        <button
          type="button"
          class="footer-btn save"
          aria-busy={saving}
          disabled={saving}
          onclick={() => void submit()}
        >
          {#if saving}
            <LoaderCircle size={13} class="motion-safe:animate-spin" aria-hidden="true" />Saving…
          {:else}
            <Check size={13} aria-hidden="true" />Save
          {/if}
        </button>
      {/if}
      <button type="button" class="footer-btn cancel" disabled={saving} onclick={() => close()}>
        Cancel
      </button>
    </div>
  {/if}
</div>

<style>
  .inline-editor {
    display: grid;
    gap: 6px;
    min-width: 0;
    width: 100%;
  }
  .inline-editor.compact {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 4px;
  }
  .instant-select {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .instant-select select {
    flex: 1 1 auto;
  }
  .inline-editor :is(input, select, textarea, button, label) {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
  }
  .inline-control {
    min-height: 30px;
    padding: 4px 6px;
    font-size: 13px;
    line-height: 1.35;
    border-radius: 7px;
    background: var(--panel);
    border: 1px solid #45475a;
  }
  .inline-control:hover {
    border-color: #585b70;
  }
  .inline-control:focus {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px #b4befe24;
  }
  .inline-notes {
    padding: 6px 8px;
    line-height: 1.4;
    resize: vertical;
  }
  .inline-actions {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    flex-shrink: 0;
  }
  .action-btn {
    width: 26px;
    height: 26px;
    padding: 0;
    border-radius: 6px;
    flex-shrink: 0;
  }
  .action-btn.save,
  .footer-btn.save {
    background: var(--accent);
    color: #11111b;
    font-weight: 700;
  }
  .action-btn.save:hover,
  .footer-btn.save:hover {
    background: #cdd6f4;
  }
  .action-btn.cancel,
  .footer-btn.cancel {
    background: var(--surface);
    color: var(--muted);
  }
  .action-btn.cancel:hover,
  .footer-btn.cancel:hover {
    background: #45475a;
    color: var(--text);
  }
  .editor-footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }
  .footer-btn {
    min-height: 28px;
    padding: 4px 10px;
    gap: 4px;
    font-size: 12.5px;
    border-radius: 7px;
  }
  .loading-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 12.5px;
    color: var(--muted);
    min-height: 30px;
  }
  .inline-error {
    grid-column: 1 / -1;
    font-size: 12px;
    line-height: 1.35;
    color: var(--red);
  }
  .date-row {
    display: grid;
    gap: 6px;
    padding: 8px;
    border-radius: 8px;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .date-row label {
    display: grid;
    gap: 3px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--muted);
  }
  .date-row input[type='date'] {
    min-height: 28px;
    padding: 3px 6px;
    font-size: 12px;
    background: var(--base);
  }
  .remove-date-btn {
    justify-self: start;
    min-height: 24px;
    padding: 2px 6px;
    gap: 4px;
    font-size: 11.5px;
    font-weight: 600;
    border-radius: 6px;
    color: var(--muted);
    background: transparent;
  }
  .remove-date-btn:hover {
    color: var(--red);
    background: #f38ba818;
  }
  .add-date-btn {
    justify-self: start;
    min-height: 28px;
    padding: 4px 9px;
    gap: 4px;
    font-size: 12px;
    font-weight: 600;
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
  }
  .add-date-btn:hover {
    background: #45475a;
  }
  @media (max-width: 600px) {
    .inline-control {
      font-size: 16px;
    }
  }
</style>
