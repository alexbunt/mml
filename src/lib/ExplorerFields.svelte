<script lang="ts">
  import { RotateCcw, X } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import type { ExplorerField } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    open = $bindable(false),
    fields,
    preferences
  }: {
    open?: boolean;
    fields: readonly ExplorerField[];
    preferences: ExplorerFieldPreferences;
  } = $props();

  const id = $props.id();
  let search = $state('');
  let drafts = $state.raw<Record<string, string>>({});

  const categoryGroups = [
    { category: 'catalog', label: 'Catalog' },
    { category: 'tracking', label: 'Tracking' },
    { category: 'ownership', label: 'Ownership' },
    { category: 'derived', label: 'Derived' },
    { category: 'custom', label: 'Custom fields' }
  ] as const;

  const fieldById = $derived(new Map(fields.map((field) => [field.id, field])));
  const enabled = $derived(fields.filter((field) => preferences.isEnabled(field)).length);
  const aliased = $derived(
    fields.filter((field) => Boolean(preferences.getAlias(field.id))).length
  );
  const groups = $derived.by(() => {
    const term = search.trim().toLowerCase();
    const matching = fields.filter((field) => {
      const alias = preferences.getAlias(field.id) ?? '';
      return `${field.label} ${alias} ${field.id} ${field.cliFlag}`.toLowerCase().includes(term);
    });
    return categoryGroups.map(({ category, label }) => ({
      label,
      fields: matching
        .filter((field) => field.category === category)
        .map((field) => {
          const value = aliasValue(field.id);
          return {
            field,
            value,
            hasAlias: Boolean(preferences.getAlias(field.id)) || value.trim().length > 0
          };
        })
    }));
  });

  function aliasValue(fieldId: string): string {
    return Object.hasOwn(drafts, fieldId) ? drafts[fieldId] : (preferences.getAlias(fieldId) ?? '');
  }

  function updateDraft(fieldId: string, value: string): void {
    drafts = { ...drafts, [fieldId]: value };
  }

  function commitAlias(field: ExplorerField): void {
    if (!Object.hasOwn(drafts, field.id)) return;
    const raw = drafts[field.id];
    const next = { ...drafts };
    delete next[field.id];
    drafts = next;
    const trimmed = raw.trim().slice(0, 60);
    preferences.setAlias(field.id, trimmed && trimmed !== field.label ? trimmed : null);
  }

  function commitAllDrafts(): void {
    for (const fieldId of Object.keys(drafts)) {
      const field = fieldById.get(fieldId);
      if (field) commitAlias(field);
    }
    drafts = {};
  }

  function clearAlias(field: ExplorerField): void {
    if (Object.hasOwn(drafts, field.id)) {
      const next = { ...drafts };
      delete next[field.id];
      drafts = next;
    }
    preferences.setAlias(field.id, null);
  }

  function resetFields(): void {
    drafts = {};
    preferences.reset();
  }
</script>

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) {
      commitAllDrafts();
      search = '';
    }
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[88dvh] gap-3.5 overflow-y-auto sm:max-w-[640px]"
  >
    <Dialog.Header class="flex flex-row items-start justify-between gap-3 space-y-0">
      <div class="grid min-w-0 gap-1">
        <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
          Explorer fields
        </Dialog.Title>
        <Dialog.Description class="text-xs text-muted-foreground">
          Field visibility and aliases apply across all Explorers, including tables, cards, filters,
          sorting, grouping, and display pickers.
        </Dialog.Description>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        onclick={() => {
          commitAllDrafts();
          open = false;
        }}
        aria-label="Close"
      >
        <X size={20} />
      </Button>
    </Dialog.Header>

    <div class="flex flex-wrap items-center gap-2">
      <div class="min-w-0 flex-1">
        <Label for="{id}-search" class="sr-only">Search fields</Label>
        <Input
          id="{id}-search"
          type="search"
          placeholder="Search fields"
          class="h-8 bg-card text-base sm:text-[13px]"
          bind:value={search}
        />
      </div>
      <span class="text-[13px] text-muted-foreground">
        {enabled} / {fields.length} enabled{#if aliased > 0}
          · {aliased} aliased{/if}
      </span>
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] text-[12.5px] font-semibold"
        onclick={resetFields}
      >
        Reset fields
      </Button>
    </div>

    {#if preferences.pending}
      <p role="status" class="m-0 text-xs text-muted-foreground">Saving field preferences…</p>
    {/if}
    {#if preferences.error}
      <Alert.Root
        variant="destructive"
        class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
      >
        <Alert.Description class="text-xs text-destructive">
          {preferences.error}
        </Alert.Description>
        <Button variant="secondary" size="xs" onclick={() => preferences.retry()}>Retry</Button>
      </Alert.Root>
    {/if}

    <div class="space-y-4" role="region" aria-label="Explorer fields">
      {#each groups as group (group.label)}
        {#if group.fields.length}
          <fieldset class="m-0 border-0 p-0">
            <div class="mb-1.5 flex items-center justify-between gap-3">
              <legend class="text-xs font-bold text-muted-foreground">{group.label}</legend>
              <span
                class="hidden w-[220px] text-[11px] font-semibold tracking-[0.04em] text-muted-foreground uppercase sm:block"
                aria-hidden="true"
              >
                Alias
              </span>
            </div>
            <div class="divide-y divide-border/60 rounded-lg border border-border/70 bg-card/40">
              {#each group.fields as { field, value, hasAlias } (field.id)}
                <div
                  class="grid grid-cols-1 items-center gap-x-3 gap-y-1.5 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_220px]"
                >
                  <div class="inline-flex min-w-0 items-center gap-2">
                    <Checkbox
                      id={`${id}-field-${field.id}`}
                      checked={preferences.isEnabled(field)}
                      disabled={field.id === 'title' || field.id === 'tracked'}
                      onCheckedChange={(checked) =>
                        preferences.setEnabled(field.id, Boolean(checked))}
                    />
                    <Label
                      for={`${id}-field-${field.id}`}
                      class={[
                        'truncate text-[13px] font-normal text-foreground',
                        field.id === 'title' || field.id === 'tracked'
                          ? 'cursor-not-allowed opacity-60'
                          : 'cursor-pointer'
                      ]}
                    >
                      {field.label}{#if field.id === 'title' || field.id === 'tracked'}
                        (always on){/if}
                    </Label>
                  </div>
                  <div class="flex min-w-0 items-center gap-1">
                    <Input
                      id={`${id}-alias-${field.id}`}
                      type="text"
                      maxlength={60}
                      placeholder={field.label}
                      aria-label="Alias for {field.label}"
                      class="h-7.5 min-w-0 flex-1 bg-background text-base sm:text-[13px]"
                      {value}
                      oninput={(event) => updateDraft(field.id, event.currentTarget.value)}
                      onblur={() => commitAlias(field)}
                      onkeydown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          commitAlias(field);
                        } else if (event.key === 'Escape' && Object.hasOwn(drafts, field.id)) {
                          event.preventDefault();
                          event.stopPropagation();
                          const next = { ...drafts };
                          delete next[field.id];
                          drafts = next;
                        }
                      }}
                    />
                    {#if hasAlias}
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        class="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                        aria-label="Clear alias for {field.label}"
                        title="Reset alias"
                        onclick={() => clearAlias(field)}
                      >
                        <RotateCcw class="size-3.5" aria-hidden="true" />
                      </Button>
                    {/if}
                  </div>
                </div>
              {/each}
            </div>
          </fieldset>
        {/if}
      {/each}
    </div>
  </Dialog.Content>
</Dialog.Root>
