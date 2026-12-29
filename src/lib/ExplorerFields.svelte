<script lang="ts">
  import { X } from '@lucide/svelte';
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

  const categoryGroups = [
    { category: 'catalog', label: 'Catalog' },
    { category: 'tracking', label: 'Tracking' },
    { category: 'ownership', label: 'Ownership' },
    { category: 'derived', label: 'Derived' },
    { category: 'custom', label: 'Custom fields' }
  ] as const;

  const enabled = $derived(fields.filter((field) => preferences.isEnabled(field)).length);
  const groups = $derived.by(() => {
    const term = search.trim().toLowerCase();
    const matching = fields.filter((field) =>
      `${field.label} ${field.id} ${field.cliFlag}`.toLowerCase().includes(term)
    );
    return categoryGroups.map(({ category, label }) => ({
      label,
      fields: matching.filter((field) => field.category === category)
    }));
  });
</script>

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) search = '';
  }}
>
  <Dialog.Content
    showCloseButton={false}
    class="max-h-[88dvh] gap-3.5 overflow-y-auto sm:max-w-[560px]"
  >
    <Dialog.Header class="flex flex-row items-start justify-between gap-3 space-y-0">
      <div class="grid min-w-0 gap-1">
        <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
          Explorer fields
        </Dialog.Title>
        <Dialog.Description class="text-xs text-muted-foreground">
          Field availability affects all Explorers, including filters, sorting, grouping, and
          display pickers.
        </Dialog.Description>
      </div>
      <Button
        variant="ghost"
        size="icon-sm"
        class="shrink-0 text-muted-foreground hover:text-foreground"
        onclick={() => (open = false)}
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
      <span class="text-[13px] text-muted-foreground">{enabled} / {fields.length} enabled</span>
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] text-[12.5px] font-semibold"
        onclick={() => preferences.reset()}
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

    <div class="space-y-3" role="region" aria-label="Explorer fields">
      {#each groups as group (group.label)}
        {#if group.fields.length}
          <fieldset class="m-0 border-0 p-0">
            <legend class="mb-1.5 text-xs font-bold text-muted-foreground">{group.label}</legend>
            <div class="flex flex-wrap gap-x-4 gap-y-2">
              {#each group.fields as field (field.id)}
                <div class="inline-flex min-w-0 items-center gap-1.5">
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
                      'text-[13px] font-normal text-foreground',
                      field.id === 'title' || field.id === 'tracked'
                        ? 'cursor-not-allowed opacity-60'
                        : 'cursor-pointer'
                    ]}
                  >
                    {field.label}{#if field.id === 'title' || field.id === 'tracked'}
                      (always on){/if}
                  </Label>
                </div>
              {/each}
            </div>
          </fieldset>
        {/if}
      {/each}
    </div>
  </Dialog.Content>
</Dialog.Root>
