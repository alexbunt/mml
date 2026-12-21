<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { Check, LoaderCircle, Plus, Trash2, X } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import TagInput from './TagInput.svelte';
  import { collectTags } from './tag-colors';
  import {
    changeStatus,
    priorities,
    statusLabels,
    today,
    trackingSchema,
    validateProgress,
    historySchema,
    type LibraryEntry,
    type Priority,
    type Progress,
    type HistoryEntry,
    type Tracking,
    type TrackingStatus
  } from './tracking';
  import type { Library } from './library.svelte';

  type Field = 'status' | 'progress' | 'priority' | 'tags' | 'history' | 'notes';
  type HistoryDraft = HistoryEntry & { _id: number };

  let {
    item,
    field,
    label,
    library,
    openPicker = false,
    close,
    onSaved
  }: {
    item: LibraryEntry;
    field: Field;
    label: string;
    library: Library;
    openPicker?: boolean;
    close: (direction?: number, restoreFocus?: boolean) => void;
    onSaved?: (previous: Tracking) => void;
  } = $props();

  const initialRecord = untrack(() => library.recordFor(library.canonicalIdOf(item.entry.id)));
  const initialBase = untrack(() =>
    structuredClone(library.draftFor(item.entry, initialRecord?.tracking.deleted ?? false).tracking)
  );
  const initiallyTracked = untrack(() => Boolean(initialRecord && !initialRecord.tracking.deleted));
  const initialStatus = untrack(() => item.tracking.status);
  const initialPriority = untrack(() => item.tracking.priority);

  let statusValue = $state<TrackingStatus>(initialStatus);
  let priorityValue = $state<Priority>(initialPriority);
  let progressState = $state<Progress>(
    untrack(() => structuredClone($state.snapshot(item.tracking.progress)))
  );
  let tagsList = $state<string[]>(untrack(() => [...item.tracking.tags]));
  let tagDraft = $state('');
  let notesText = $state(untrack(() => item.tracking.notes));
  let nextDateId = 0;
  let historyItems = $state<HistoryDraft[]>(
    untrack(() =>
      structuredClone($state.snapshot(item.tracking.history)).map((entry) => ({
        ...entry,
        _id: nextDateId++
      }))
    )
  );

  let error = $state('');
  let loading = $state(untrack(() => field === 'notes'));
  let saving = $state(false);
  let baseline = $state<{ notes: string; version: number }>();
  let selectRef = $state<HTMLSelectElement | null>(null);
  let inputRef = $state<HTMLInputElement | null>(null);
  let textareaRef = $state<HTMLTextAreaElement | null>(null);
  let buttonRef = $state<HTMLElement | null>(null);
  const focusTarget = $derived<HTMLElement | null>(
    selectRef ?? inputRef ?? textareaRef ?? buttonRef
  );
  let focusedOnce = false;

  const instant = $derived(field === 'status' || field === 'priority');
  const multiline = $derived(field === 'notes' || field === 'history' || field === 'tags');

  $effect(() => {
    const target = focusTarget;
    if (!target || loading || focusedOnce) return;
    focusedOnce = true;
    target.focus();
    if (openPicker && target instanceof HTMLSelectElement) {
      try {
        target.showPicker?.();
      } catch {
        // Ignore when browser or test environment blocks programmatic picker opening.
      }
    }
  });

  function loadNotes() {
    loading = true;
    error = '';
    focusedOnce = false;
    void library
      .readNotes(library.canonicalIdOf(item.entry.id))
      .then((result) => {
        baseline = result;
        notesText = result.notes;
        loading = false;
      })
      .catch((cause) => {
        error = cause instanceof Error ? cause.message : 'Could not load notes.';
        loading = false;
      });
  }

  untrack(() => {
    if (field === 'notes') loadNotes();
  });

  function isInstantUnchanged() {
    return (
      (field === 'status' && statusValue === initialStatus) ||
      (field === 'priority' && priorityValue === initialPriority)
    );
  }

  function progressValue(progress: Progress) {
    return 'minutes' in progress
      ? progress.minutes
      : 'pages' in progress
        ? progress.pages
        : progress.percentage;
  }

  function updateProgress(number: number) {
    progressState =
      'minutes' in progressState
        ? { ...progressState, minutes: number }
        : 'pages' in progressState
          ? { ...progressState, pages: number }
          : { ...progressState, percentage: number };
  }

  async function submit(direction = 0) {
    if (saving || loading || (field === 'notes' && !baseline)) return false;
    const nextValue =
      field === 'status'
        ? statusValue
        : field === 'priority'
          ? priorityValue
          : field === 'progress'
            ? $state.snapshot(progressState)
            : field === 'tags'
              ? collectTags(tagsList, tagDraft)
              : field === 'notes'
                ? notesText
                : historyItems.map(({ started, finished }) => ({ started, finished }));

    const validation =
      field === 'progress'
        ? validateProgress(nextValue, item.entry)
        : field === 'history'
          ? historySchema.safeParse(nextValue).success
            ? null
            : 'Check dates: finish must not precede start.'
          : field === 'notes'
            ? (nextValue as string).length > 20000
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
        const entry = library.catalog.find((candidate) => candidate.id === canonicalId) ?? {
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
      if (instant && isInstantUnchanged()) close();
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
        if (instant && isInstantUnchanged()) close(direction);
        else void submit(direction);
      }
    }
  }
</script>

<!-- Handles keyboard shortcuts bubbling from editor controls inside the cell -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
  class={[
    'inline-editor grid w-full min-w-0 gap-1.5',
    !multiline && !instant && 'grid-cols-[minmax(0,1fr)_auto] items-center gap-1'
  ]}
  onkeydown={keyboard}
  role="group"
  aria-label="Edit {label} for {item.entry.title}"
>
  {#if loading}
    <span
      class="inline-flex min-h-7.5 items-center gap-1.5 text-xs text-muted-foreground"
      role="status"
    >
      <LoaderCircle size={13} class="motion-safe:animate-spin" aria-hidden="true" />Loading notes…
    </span>
  {:else if field === 'status'}
    <div class="flex min-w-0 items-center gap-1.5">
      <NativeSelect
        size="sm"
        class="min-w-0 flex-1 bg-background data-[size=sm]:h-7 max-[600px]:data-[size=sm]:text-base"
        bind:ref={selectRef}
        aria-label="{label} for {item.entry.title}"
        disabled={saving}
        bind:value={statusValue}
        onchange={() => void submit()}
        onblur={() => {
          if (!saving && !error) close(0, false);
        }}
      >
        {#each Object.entries(statusLabels(item.entry.format)) as [key, name] (key)}<option
            value={key}
          >
            {name}
          </option>{/each}
      </NativeSelect>
      {#if saving}
        <LoaderCircle
          size={13}
          class="shrink-0 text-muted-foreground motion-safe:animate-spin"
          aria-hidden="true"
        />
      {/if}
    </div>
  {:else if field === 'priority'}
    <div class="flex min-w-0 items-center gap-1.5">
      <NativeSelect
        size="sm"
        class="min-w-0 flex-1 bg-background data-[size=sm]:h-7 max-[600px]:data-[size=sm]:text-base"
        bind:ref={selectRef}
        aria-label="{label} for {item.entry.title}"
        disabled={saving}
        bind:value={priorityValue}
        onchange={() => void submit()}
        onblur={() => {
          if (!saving && !error) close(0, false);
        }}
      >
        {#each Object.entries(priorities) as [key, name] (key)}<option value={key}>
            {name}
          </option>{/each}
      </NativeSelect>
      {#if saving}
        <LoaderCircle
          size={13}
          class="shrink-0 text-muted-foreground motion-safe:animate-spin"
          aria-hidden="true"
        />
      {/if}
    </div>
  {:else if field === 'progress'}
    <Input
      class="h-7 w-full min-w-0 bg-background px-2 py-0.5 text-xs md:text-xs max-[600px]:text-base"
      bind:ref={inputRef}
      aria-label="{label} for {item.entry.title}"
      type="number"
      min={0}
      step={'percentage' in progressState ? 'any' : '1'}
      disabled={saving}
      value={progressValue(progressState)}
      oninput={(event) => updateProgress(event.currentTarget.valueAsNumber)}
    />
  {:else if field === 'tags'}
    <TagInput
      compact
      bind:ref={inputRef}
      bind:tags={tagsList}
      bind:draft={tagDraft}
      aria-label="{label} for {item.entry.title}"
      disabled={saving}
      placeholder="Add tag, comma to save"
    />
  {:else if field === 'notes'}
    <Textarea
      class="min-h-16 w-full min-w-0 resize-y bg-background px-2 py-1 text-xs leading-snug md:text-xs max-[600px]:text-base"
      bind:ref={textareaRef}
      aria-label="{label} for {item.entry.title}"
      disabled={saving}
      bind:value={notesText}
      rows={3}
      maxlength={20000}
    />
  {:else}
    {#each historyItems as date (date._id)}
      <div class="grid min-w-0 gap-1.5 rounded-lg border border-border bg-background p-2">
        <Label
          class="grid items-stretch gap-1 text-[11.5px] leading-snug font-semibold text-muted-foreground"
        >
          Start date
          <Input
            class="h-7 w-full min-w-0 bg-card px-1.5 py-0.5 text-xs md:text-xs max-[600px]:text-base"
            type="date"
            disabled={saving}
            value={date.started ?? ''}
            oninput={(event) => (date.started = event.currentTarget.value || null)}
          />
        </Label>
        <Label
          class="grid items-stretch gap-1 text-[11.5px] leading-snug font-semibold text-muted-foreground"
        >
          Finish date
          <Input
            class="h-7 w-full min-w-0 bg-card px-1.5 py-0.5 text-xs md:text-xs max-[600px]:text-base"
            type="date"
            disabled={saving}
            value={date.finished ?? ''}
            oninput={(event) => (date.finished = event.currentTarget.value || null)}
          />
        </Label>
        <Button
          variant="ghost"
          size="xs"
          class="justify-self-start px-1.5 text-[11.5px] font-semibold text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          disabled={saving}
          onclick={async (event) => {
            const editor = event.currentTarget.closest('.inline-editor');
            historyItems = historyItems.filter((entry) => entry._id !== date._id);
            await tick();
            (editor?.querySelector('button') as HTMLElement | null)?.focus();
          }}
        >
          <Trash2 class="size-3" aria-hidden="true" />Remove date
        </Button>
      </div>
    {/each}
    <Button
      variant="secondary"
      size="xs"
      class="h-7 justify-self-start px-2.5 text-xs font-semibold"
      disabled={saving}
      bind:ref={buttonRef}
      onclick={async (event) => {
        const button = event.currentTarget;
        historyItems = [...historyItems, { started: null, finished: null, _id: nextDateId++ }];
        await tick();
        (button.previousElementSibling?.querySelector('input') as HTMLElement | null)?.focus();
      }}
    >
      <Plus class="size-3.5" aria-hidden="true" />Add date
    </Button>
  {/if}
  {#if !multiline && !instant && !loading}
    <div class="inline-flex shrink-0 items-center gap-0.75">
      <Button
        variant="default"
        size="icon-xs"
        class="size-6.5"
        aria-label="Save"
        title="Save"
        aria-busy={saving}
        disabled={saving}
        onclick={() => void submit()}
      >
        {#if saving}
          <LoaderCircle class="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
        {:else}
          <Check class="size-3.5" aria-hidden="true" />
        {/if}
      </Button>
      <Button
        variant="secondary"
        size="icon-xs"
        class="size-6.5 text-muted-foreground hover:text-foreground"
        aria-label="Cancel"
        title="Cancel"
        disabled={saving}
        onclick={() => close()}
      >
        <X class="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  {/if}
  {#if error}<span class="col-span-full text-xs leading-snug text-destructive" role="alert">
      {error}
    </span>{/if}
  {#if multiline && !loading}
    <div class="flex flex-wrap items-center gap-1.5">
      {#if field === 'notes' && !baseline}
        <Button variant="default" size="xs" class="h-7 px-2.5 font-semibold" onclick={loadNotes}>
          Retry
        </Button>
      {:else}
        <Button
          variant="default"
          size="xs"
          class="h-7 px-2.5 font-semibold"
          aria-busy={saving}
          disabled={saving}
          onclick={() => void submit()}
        >
          {#if saving}
            <LoaderCircle class="size-3.5 motion-safe:animate-spin" aria-hidden="true" />Saving…
          {:else}
            <Check class="size-3.5" aria-hidden="true" />Save
          {/if}
        </Button>
      {/if}
      <Button
        variant="secondary"
        size="xs"
        class="h-7 px-2.5 font-semibold text-muted-foreground hover:text-foreground"
        disabled={saving}
        onclick={() => close()}
      >
        Cancel
      </Button>
    </div>
  {/if}
</div>

<style>
  .inline-editor :global(:is(input, select, textarea, button, label)) {
    box-sizing: border-box;
    min-width: 0;
    max-width: 100%;
  }
</style>
