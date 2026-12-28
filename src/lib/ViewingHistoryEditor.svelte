<script lang="ts">
  import { tick } from 'svelte';
  import { Plus, Trash2 } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { safeSlide } from './motion';
  import type { HistoryEntry } from './tracking';

  let {
    history,
    disabled = false,
    compact = false,
    open = $bindable(false),
    addButtonRef = $bindable<HTMLElement | null>(null),
    onchange,
    onadd,
    onremove
  }: {
    history: HistoryEntry[];
    disabled?: boolean;
    compact?: boolean;
    open?: boolean;
    addButtonRef?: HTMLElement | null;
    onchange: (index: number, field: 'started' | 'finished', value: string | null) => void;
    onadd: () => void;
    onremove: (index: number) => void;
  } = $props();

  const entryIds = new WeakMap<HistoryEntry, number>();
  let nextEntryId = 0;
  const rowRefs: (HTMLElement | null)[] = [];

  function bindRow(index: number) {
    return (element: Element) => {
      rowRefs[index] = element instanceof HTMLElement ? element : null;
      return () => {
        if (rowRefs[index] === element) rowRefs[index] = null;
      };
    };
  }

  function keyOf(entry: HistoryEntry): number {
    let id = entryIds.get(entry);
    if (id === undefined) {
      id = nextEntryId++;
      entryIds.set(entry, id);
    }
    return id;
  }

  function isInvalidRow(entry: HistoryEntry): boolean {
    return Boolean(entry.started && entry.finished && entry.started > entry.finished);
  }

  function handleDate(index: number, field: 'started' | 'finished', raw: string) {
    const next = raw || null;
    if (history[index]?.[field] === next) return;
    onchange(index, field, next);
  }

  async function handleAdd() {
    onadd();
    await tick();
    const row = rowRefs[history.length - 1];
    row?.querySelector<HTMLInputElement>('input')?.focus();
  }

  async function handleRemove(index: number) {
    onremove(index);
    await tick();
    const nextIndex = Math.min(index, history.length - 1);
    const target = nextIndex >= 0 ? rowRefs[nextIndex]?.querySelector<HTMLElement>('input') : null;
    (target ?? addButtonRef)?.focus();
  }
</script>

{#if compact}
  {#each history as entry, i (keyOf(entry))}
    <div
      {@attach bindRow(i)}
      transition:safeSlide
      onintrostart={(event) => {
        event.currentTarget.removeAttribute('inert');
        event.currentTarget.removeAttribute('aria-hidden');
      }}
      onoutrostart={(event) => {
        event.currentTarget.setAttribute('inert', '');
        event.currentTarget.setAttribute('aria-hidden', 'true');
      }}
      class="grid min-w-0 gap-1.5 rounded-lg border border-border bg-background p-2"
    >
      <Label
        class="grid items-stretch gap-1 text-[11.5px] leading-snug font-semibold text-muted-foreground"
      >
        Start date
        <Input
          class="h-7 w-full min-w-0 bg-card px-1.5 py-0.5 text-xs md:text-xs max-[600px]:text-base"
          type="date"
          {disabled}
          aria-invalid={isInvalidRow(entry) || undefined}
          value={entry.started ?? ''}
          oninput={(event) => handleDate(i, 'started', event.currentTarget.value)}
          onchange={(event) => handleDate(i, 'started', event.currentTarget.value)}
        />
      </Label>
      <Label
        class="grid items-stretch gap-1 text-[11.5px] leading-snug font-semibold text-muted-foreground"
      >
        Finish date
        <Input
          class="h-7 w-full min-w-0 bg-card px-1.5 py-0.5 text-xs md:text-xs max-[600px]:text-base"
          type="date"
          {disabled}
          aria-invalid={isInvalidRow(entry) || undefined}
          value={entry.finished ?? ''}
          oninput={(event) => handleDate(i, 'finished', event.currentTarget.value)}
          onchange={(event) => handleDate(i, 'finished', event.currentTarget.value)}
        />
      </Label>
      <Button
        variant="ghost"
        size="xs"
        class="justify-self-start px-1.5 text-[11.5px] font-semibold text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
        {disabled}
        onclick={() => void handleRemove(i)}
      >
        <Trash2 class="size-3" aria-hidden="true" />Remove date
      </Button>
    </div>
  {/each}
  <Button
    variant="secondary"
    size="xs"
    class="h-7 justify-self-start px-2.5 text-xs font-semibold"
    {disabled}
    bind:ref={addButtonRef}
    onclick={() => void handleAdd()}
  >
    <Plus class="size-3.5" aria-hidden="true" />Add date
  </Button>
{:else if history.length}
  <details bind:open>
    <summary class="cursor-pointer text-sm text-muted-foreground select-none hover:text-foreground">
      Viewing history ({history.length})
    </summary>
    {#if open}
      <div in:safeSlide>
        {#each history as entry, i (keyOf(entry))}
          <div
            {@attach bindRow(i)}
            transition:safeSlide
            onintrostart={(event) => {
              event.currentTarget.removeAttribute('inert');
              event.currentTarget.removeAttribute('aria-hidden');
            }}
            onoutrostart={(event) => {
              event.currentTarget.setAttribute('inert', '');
              event.currentTarget.setAttribute('aria-hidden', 'true');
            }}
            class="mt-3 grid grid-cols-[1fr_1fr_auto] items-end gap-2"
          >
            <Label class="grid gap-1.5 text-sm font-medium text-foreground">
              Started
              <Input
                type="date"
                value={entry.started ?? ''}
                readonly={disabled}
                aria-invalid={isInvalidRow(entry) || undefined}
                oninput={(event) => handleDate(i, 'started', event.currentTarget.value)}
                onchange={(event) => handleDate(i, 'started', event.currentTarget.value)}
              />
            </Label>
            <Label class="grid gap-1.5 text-sm font-medium text-foreground">
              Finished
              <Input
                type="date"
                value={entry.finished ?? ''}
                readonly={disabled}
                aria-invalid={isInvalidRow(entry) || undefined}
                oninput={(event) => handleDate(i, 'finished', event.currentTarget.value)}
                onchange={(event) => handleDate(i, 'finished', event.currentTarget.value)}
              />
            </Label>
            <Button
              variant="ghost"
              size="icon"
              class="self-end text-destructive hover:bg-destructive/10 hover:text-destructive"
              aria-label={`Remove viewing ${i + 1}`}
              {disabled}
              onclick={() => void handleRemove(i)}
            >
              <Trash2 class="size-4" />
            </Button>
          </div>
        {/each}
        <Button
          bind:ref={addButtonRef}
          variant="link"
          class="mt-2 h-auto px-0"
          {disabled}
          onclick={() => void handleAdd()}
        >
          <Plus class="size-4" />Add viewing
        </Button>
      </div>
    {/if}
  </details>
{:else}
  <div>
    <Button
      bind:ref={addButtonRef}
      variant="link"
      class="h-auto px-0"
      {disabled}
      onclick={() => void handleAdd()}
    >
      <Plus class="size-4" />Add viewing
    </Button>
  </div>
{/if}
