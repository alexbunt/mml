<script lang="ts">
  import { ChevronDown, ChevronRight } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import type { ExplorerField } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    fields,
    preferences
  }: { fields: readonly ExplorerField[]; preferences: ExplorerFieldPreferences } = $props();

  const id = $props.id();
  let open = $state(false);
  let search = $state('');

  const enabled = $derived(fields.filter((field) => preferences.isEnabled(field)).length);
  const groups = $derived.by(() => {
    const term = search.trim().toLowerCase();
    const matching = fields.filter((field) =>
      `${field.label} ${field.id}`.toLowerCase().includes(term)
    );
    return [
      {
        label: 'Catalog',
        fields: matching.filter(
          (field) =>
            field.id.startsWith('catalog.') || field.id === 'title' || field.id === 'format'
        )
      },
      {
        label: 'Tracking',
        fields: matching.filter(
          (field) =>
            field.id.startsWith('tracking.') ||
            ['status', 'priority', 'rating', 'favourite', 'tag', 'recent'].includes(field.id)
        )
      },
      {
        label: 'Derived',
        fields: matching.filter(
          (field) =>
            field.id === 'tracked' ||
            (!field.id.startsWith('catalog.') &&
              !field.id.startsWith('tracking.') &&
              ![
                'title',
                'format',
                'status',
                'priority',
                'rating',
                'favourite',
                'tag',
                'recent'
              ].includes(field.id))
        )
      }
    ];
  });
</script>

<div class="min-w-0">
  <div class="flex flex-wrap items-center gap-2">
    <Button
      variant="secondary"
      size="sm"
      class="h-[30px] gap-1.5 text-[12.5px] font-semibold"
      aria-expanded={open}
      onclick={() => (open = !open)}
    >
      {#if open}
        <ChevronDown class="size-3.5" aria-hidden="true" />
      {:else}
        <ChevronRight class="size-3.5" aria-hidden="true" />
      {/if}
      Configure fields
    </Button>
    <span class="text-[13px] text-muted-foreground">{enabled} / {fields.length} enabled</span>
    {#if open}
      <Button
        variant="secondary"
        size="sm"
        class="h-[30px] text-[12.5px] font-semibold sm:ml-auto"
        onclick={() => preferences.reset()}
      >
        Reset fields
      </Button>
    {/if}
  </div>
  {#if open}
    <section
      class="mt-2.5 space-y-2.5 rounded-lg border border-border bg-background px-3 py-2.5"
      aria-label="Explorer fields"
    >
      <p class="m-0 text-[12.5px] text-muted-foreground">
        Field availability affects all Explorers, including filters and sorting.
      </p>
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
      <div class="max-w-[260px]">
        <Label for="{id}-search" class="sr-only">Search fields</Label>
        <Input
          id="{id}-search"
          type="search"
          placeholder="Search fields"
          class="h-8 bg-card text-base sm:text-[13px]"
          bind:value={search}
        />
      </div>
      {#each groups as group (group.label)}
        {#if group.fields.length}
          <fieldset class="m-0 border-0 p-0">
            <legend class="mb-1.5 text-xs font-bold text-muted-foreground">{group.label}</legend>
            <div class="flex flex-wrap gap-x-4 gap-y-2">
              {#each group.fields as field (field.id)}
                {@const fieldId = `${id}-field-${field.id}`}
                {@const locked = field.id === 'title' || field.id === 'tracked'}
                <div class="inline-flex min-w-0 items-center gap-1.5">
                  <Checkbox
                    id={fieldId}
                    checked={preferences.isEnabled(field)}
                    disabled={locked}
                    onCheckedChange={(checked) =>
                      preferences.setEnabled(field.id, Boolean(checked))}
                  />
                  <Label
                    for={fieldId}
                    class={[
                      'text-[13px] font-normal text-foreground',
                      locked ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                    ]}
                  >
                    {field.label}{#if locked}
                      (always on){/if}
                  </Label>
                </div>
              {/each}
            </div>
          </fieldset>
        {/if}
      {/each}
    </section>
  {/if}
</div>
