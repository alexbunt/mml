<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Check, LoaderCircle, Minus, Plus, X } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import ChipSelect, { type ChipSelectOption } from './ChipSelect.svelte';
  import TagInput from './TagInput.svelte';
  import ViewingHistoryEditor from './ViewingHistoryEditor.svelte';
  import { collectTags } from './tag-colors';
  import type { PillStyle, RatingStyle, TableColumnAlign } from './explorer';
  import { semanticPillColor } from './explorer-formatting';
  import {
    changeStatus,
    normalizeTrackingDraft,
    priorities,
    progressBound,
    progressValue,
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
  import { displayStatus as tvDisplayStatus, hasActiveChildren } from './tv';

  type Field = 'status' | 'progress' | 'priority' | 'tags' | 'history' | 'review' | 'rating';

  let {
    item,
    field,
    label,
    library,
    openPicker = false,
    ratingStyle = 'numeric-10',
    pillStyle = 'badge',
    align = 'left',
    close,
    onSaved
  }: {
    item: LibraryEntry;
    field: Field;
    label: string;
    library: Library;
    openPicker?: boolean;
    ratingStyle?: RatingStyle;
    pillStyle?: PillStyle;
    align?: TableColumnAlign;
    close: (direction?: number, restoreFocus?: boolean) => void;
    onSaved?: (previous: Tracking) => void;
  } = $props();

  const initialRecord = untrack(() => library.recordFor(library.canonicalIdOf(item.entry.id)));
  const initialBase = untrack(() =>
    structuredClone(library.draftFor(item.entry, initialRecord?.tracking.deleted ?? false).tracking)
  );
  const initiallyTracked = untrack(() => Boolean(initialRecord && !initialRecord.tracking.deleted));
  const blockedPreWatchStatuses = $derived(
    field === 'status' &&
      hasActiveChildren(
        item.entry,
        library.catalog,
        (id) => (library.recordFor?.(id) ?? library.itemFor?.(id))?.tracking.status
      )
  );
  const initialStatus = untrack(() => {
    const raw = item.tracking.status;
    if (
      field === 'status' &&
      (raw === 'backlog' || raw === 'queued') &&
      hasActiveChildren(
        item.entry,
        library.catalog,
        (id) => (library.recordFor?.(id) ?? library.itemFor?.(id))?.tracking.status
      )
    ) {
      return 'in-progress' as TrackingStatus;
    }
    return raw;
  });
  const initialPriority = untrack(() => item.tracking.priority);

  let statusValue = $state<TrackingStatus>(initialStatus);
  let priorityValue = $state<Priority>(initialPriority);
  let progressState = $state<Progress>(
    untrack(() => structuredClone($state.snapshot(item.tracking.progress)))
  );
  let tagsList = $state<string[]>(untrack(() => [...item.tracking.tags]));
  let tagDraft = $state('');
  let historyItems = $state<HistoryEntry[]>(
    untrack(() => structuredClone($state.snapshot(item.tracking.history)))
  );
  let reviewText = $state<string>(untrack(() => item.tracking.review));
  const ratingIsFive = $derived(ratingStyle === 'numeric-5');
  let ratingDraft = $state<string>(
    untrack(() => {
      const r = item.tracking.rating;
      if (r === null) return '';
      return ratingStyle === 'numeric-5' ? String(r / 2) : String(r);
    })
  );

  let error = $state('');
  let saving = $state(false);
  let inputRef = $state<HTMLInputElement | null>(null);
  let textareaRef = $state<HTMLTextAreaElement | null>(null);
  let buttonRef = $state<HTMLElement | null>(null);
  const focusTarget = $derived<HTMLElement | null>(inputRef ?? textareaRef ?? buttonRef);
  let focusedOnce = false;
  let active = true;

  const instant = $derived(field === 'status' || field === 'priority');
  const multiline = $derived(field === 'history' || field === 'tags' || field === 'review');
  const maxProgress = $derived(progressBound(item.entry));
  const chipOptions = $derived.by<ChipSelectOption[]>(() => {
    if (field === 'status') {
      return (Object.keys(statusLabels(item.entry.format)) as TrackingStatus[]).map((key) => ({
        value: key,
        label: tvDisplayStatus(item.entry, key),
        color: semanticPillColor('status', key),
        disabled: blockedPreWatchStatuses && (key === 'backlog' || key === 'queued')
      }));
    }
    if (field === 'priority') {
      return Object.entries(priorities).map(([key, name]) => ({
        value: key,
        label: name,
        color: semanticPillColor('priority', key)
      }));
    }
    return [];
  });

  $effect(() => {
    const target = focusTarget;
    if (!target || focusedOnce) return;
    focusedOnce = true;
    target.focus();
  });

  onMount(() => {
    return () => {
      active = false;
    };
  });

  function isInstantUnchanged() {
    return (
      (field === 'status' && statusValue === initialStatus) ||
      (field === 'priority' && priorityValue === initialPriority)
    );
  }

  function updateProgress(raw: number) {
    const bound = maxProgress;
    const clamped = Number.isNaN(raw) ? 0 : Math.max(0, Math.floor(raw));
    const value = bound !== null ? Math.min(bound, clamped) : clamped;
    progressState =
      'minutes' in progressState
        ? { ...progressState, minutes: value }
        : 'pages' in progressState
          ? { ...progressState, pages: value }
          : { ...progressState, percentage: value };
  }

  function stepProgress(delta: number) {
    updateProgress(progressValue(progressState) + delta);
  }

  function parseRatingDraft(): { ok: true; value: number | null } | { ok: false; message: string } {
    const trimmed = ratingDraft.trim();
    if (trimmed === '') return { ok: true, value: null };
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return { ok: false, message: 'Enter a valid number.' };
    }
    const scaled = ratingIsFive ? parsed * 2 : parsed;
    const snapped = Math.round(scaled * 2) / 2;
    if (snapped < 1 || snapped > 10 || Math.abs(scaled - snapped) > 0.001) {
      return {
        ok: false,
        message: ratingIsFive
          ? 'Enter a rating from 0.5 to 5 in 0.25 steps.'
          : 'Enter a rating from 1 to 10 in 0.5 steps.'
      };
    }
    return { ok: true, value: snapped };
  }

  async function submit(direction = 0) {
    if (saving) return false;
    let nextValue: unknown;
    if (field === 'rating') {
      const parsedRating = parseRatingDraft();
      if (!parsedRating.ok) {
        error = parsedRating.message;
        return false;
      }
      nextValue = parsedRating.value;
    } else if (field === 'review') {
      nextValue = reviewText;
    } else {
      nextValue =
        field === 'status'
          ? statusValue
          : field === 'priority'
            ? priorityValue
            : field === 'progress'
              ? $state.snapshot(progressState)
              : field === 'tags'
                ? collectTags(tagsList, tagDraft)
                : $state.snapshot(historyItems);
    }

    if (
      field === 'status' &&
      blockedPreWatchStatuses &&
      (statusValue === 'backlog' || statusValue === 'queued')
    ) {
      error = 'Unmark watched or in-progress parts to return to Backlog or Queued.';
      return false;
    }
    const validation =
      field === 'progress'
        ? validateProgress(nextValue, item.entry)
        : field === 'history'
          ? historySchema.safeParse(nextValue).success
            ? null
            : 'Check dates: finish must not precede start.'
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
      const entry = library.catalog.find((candidate) => candidate.id === canonicalId) ?? {
        ...item.entry,
        id: canonicalId
      };
      const next = structuredClone(initialBase);
      const draftItem = { entry, tracking: next };
      if (field === 'status') {
        changeStatus(draftItem, nextValue as TrackingStatus, today());
      } else {
        Object.assign(next, { [field]: structuredClone(nextValue) });
      }
      normalizeTrackingDraft(entry, next, initialBase);
      await library.saveEntryTracking(entry, next, {
        base: initialBase,
        tracked: initiallyTracked
      });
      onSaved?.({
        ...structuredClone(initialBase),
        deleted: initialRecord ? initialRecord.tracking.deleted : true
      });
      close(direction);
      return true;
    } catch (cause) {
      if (!active) return false;
      error = cause instanceof Error ? cause.message : 'Could not save changes.';
      return false;
    } finally {
      if (active) saving = false;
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
      (!multiline || event.ctrlKey || event.metaKey)
    ) {
      event.preventDefault();
      if (instant && isInstantUnchanged()) close();
      else void submit();
    } else if (event.key === 'Tab') {
      const controls = Array.from(
        event.currentTarget instanceof HTMLElement
          ? event.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea, button')
          : []
      ).filter((el) => !el.closest('[inert]'));
      const index = controls.indexOf(event.target as HTMLElement);
      if (!multiline || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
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
  {#if instant}
    <ChipSelect
      options={chipOptions}
      value={field === 'status' ? statusValue : priorityValue}
      ariaLabel="{label} for {item.entry.title}"
      variant={pillStyle}
      disabled={saving}
      {saving}
      openOnMount={openPicker || true}
      disabledHint={field === 'status' && blockedPreWatchStatuses
        ? 'Unmark watched or in-progress parts to return to Backlog or Queued.'
        : ''}
      {align}
      onSelect={(next) => {
        if (field === 'status') statusValue = next as TrackingStatus;
        else priorityValue = next as Priority;
        if (isInstantUnchanged()) close();
        else void submit();
      }}
      onCancel={(restoreFocus = true) => {
        if (!saving) close(0, restoreFocus);
      }}
      onTab={(direction) => {
        if (!saving) close(direction);
      }}
    />
  {:else if field === 'progress'}
    <div class="flex min-w-0 items-center gap-1">
      <Button
        type="button"
        variant="secondary"
        size="icon-xs"
        class="size-6.5 shrink-0"
        aria-label="Decrease {label}"
        disabled={saving || progressValue(progressState) <= 0}
        onclick={() => stepProgress(-1)}
      >
        <Minus class="size-3" aria-hidden="true" />
      </Button>
      <Input
        class="h-7 w-full min-w-[52px] flex-1 bg-background px-2 py-0.5 text-xs tabular-nums md:text-xs max-[600px]:text-base"
        bind:ref={inputRef}
        aria-label="{label} for {item.entry.title}"
        type="number"
        min={0}
        max={maxProgress ?? undefined}
        step={1}
        disabled={saving}
        value={progressValue(progressState)}
        oninput={(event) => updateProgress(event.currentTarget.valueAsNumber)}
      />
      <Button
        type="button"
        variant="secondary"
        size="icon-xs"
        class="size-6.5 shrink-0"
        aria-label="Increase {label}"
        disabled={saving || (maxProgress !== null && progressValue(progressState) >= maxProgress)}
        onclick={() => stepProgress(1)}
      >
        <Plus class="size-3" aria-hidden="true" />
      </Button>
    </div>
  {:else if field === 'rating'}
    <div class="flex min-w-0 items-center gap-1">
      <Input
        class="h-7 w-full min-w-[60px] flex-1 bg-background px-2 py-0.5 text-xs tabular-nums md:text-xs max-[600px]:text-base"
        bind:ref={inputRef}
        aria-label="{label} for {item.entry.title}"
        type="number"
        min={ratingIsFive ? 0.5 : 1}
        max={ratingIsFive ? 5 : 10}
        step={ratingIsFive ? 0.25 : 0.5}
        placeholder={ratingIsFive ? '0.5–5' : '1–10'}
        disabled={saving}
        bind:value={ratingDraft}
      />
      {#if ratingDraft !== ''}
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          class="size-6.5 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label="Clear rating"
          title="Clear"
          disabled={saving}
          onclick={() => (ratingDraft = '')}
        >
          <X class="size-3" aria-hidden="true" />
        </Button>
      {/if}
    </div>
  {:else if field === 'review'}
    <Textarea
      bind:ref={textareaRef}
      class="min-h-16 bg-background px-2 py-1.5 text-xs md:text-xs max-[600px]:text-base"
      aria-label="{label} for {item.entry.title}"
      disabled={saving}
      placeholder="Write a review…"
      bind:value={reviewText}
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
  {:else}
    <ViewingHistoryEditor
      compact
      history={historyItems}
      disabled={saving}
      bind:addButtonRef={buttonRef}
      onchange={(index, key, value) => {
        historyItems[index][key] = value;
      }}
      onadd={() => {
        historyItems = [...historyItems, { started: null, finished: null }];
      }}
      onremove={(index) => {
        historyItems = historyItems.filter((_, i) => i !== index);
      }}
    />
  {/if}
  {#if !multiline && !instant}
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
  {#if multiline}
    <div class="flex flex-wrap items-center gap-1.5">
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
