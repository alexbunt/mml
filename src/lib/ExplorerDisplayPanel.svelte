<script lang="ts">
  import { Grid2X2, List } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Label } from './components/ui/label/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import ExplorerCardSettings from './ExplorerCardSettings.svelte';
  import ExplorerDisplayFields from './ExplorerDisplayFields.svelte';
  import ExplorerPresetBar from './ExplorerPresetBar.svelte';
  import { slidingThumb } from './motion';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import { defaultTableFields, type ExplorerContext, type ExplorerDisplayConfig } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';
  import type { ExplorerPresets } from './explorer-presets.svelte';
  import type { ExplorerController } from './explorer-store.svelte';

  let {
    controller,
    context,
    displayPresets,
    fieldPreferences,
    displayModified,
    onReset,
    onOpenPresets,
    onOpenFieldAvailability
  }: {
    controller: ExplorerController;
    context: ExplorerContext;
    displayPresets: ExplorerPresets<'display'>;
    fieldPreferences?: ExplorerFieldPreferences;
    displayModified: boolean;
    onReset: () => Promise<void> | void;
    onOpenPresets: (
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
    onOpenFieldAvailability?: () => void;
  } = $props();

  const id = $props.id();
  const isGrid = $derived(controller.working.display.layout === 'cards');
  const showStatusBar = $derived(controller.working.display.statusBar);
  const defaultColumnIds = $derived(
    defaultTableFields(context.fields, (field) =>
      fieldPreferences ? fieldPreferences.isEnabled(field) : Boolean(field.present)
    ).map((field) => field.id)
  );

  function setLayout(cards: boolean) {
    controller.updateDisplay({ layout: cards ? 'cards' : 'table' }, { immediate: true });
  }

  function updateTableColumns(columns: string[] | undefined) {
    const next = { ...controller.working.display.tableSettings };
    if (columns === undefined) delete next.columns;
    else next.columns = columns;
    controller.updateDisplay({ tableSettings: next }, { immediate: true });
  }

  const resizedWidthCount = $derived(
    Object.keys(controller.working.display.tableSettings.widths ?? {}).length
  );

  function resetTableWidths() {
    const next = { ...controller.working.display.tableSettings };
    delete next.widths;
    controller.updateDisplay({ tableSettings: next }, { immediate: true });
  }

  function updateCardFields(fields: string[] | undefined) {
    const next = { ...controller.working.display.cardSettings };
    if (fields === undefined) delete next.fields;
    else next.fields = fields;
    controller.updateDisplay({ cardSettings: next }, { immediate: true });
  }
</script>

<Card.Root
  class="filter-panel display-panel mb-4.5 grid gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 shadow-none ring-0"
  role="region"
  aria-label="Display settings"
>
  <ExplorerPresetBar
    kind="display"
    presets={displayPresets}
    appliedPresetId={controller.working.appliedDisplayPresetId}
    changed={displayModified}
    resetting={controller.resettingDisplay}
    resetError={controller.resetDisplayError}
    onApply={(preset) =>
      controller.applyDisplayPreset(preset as { id: string; config: ExplorerDisplayConfig })}
    {onReset}
    onOpenDialog={onOpenPresets}
  />
  <Separator />
  <div class="display-section">
    <span class="section-label" aria-hidden="true">Layout</span>
    <div
      class="relative inline-flex w-fit items-center gap-1 rounded-lg bg-secondary p-1"
      role="group"
      aria-label="Layout"
      {@attach slidingThumb('[aria-pressed="true"]', isGrid)}
    >
      <span
        data-seg-thumb
        aria-hidden="true"
        class="seg-thumb pointer-events-none absolute top-0 left-0 z-0 rounded-md bg-primary/15 opacity-0 ring-1 ring-inset ring-primary"
      ></span>
      <Button
        variant="ghost"
        size="sm"
        class={[
          'relative z-10 h-7 gap-1.5 rounded-md px-2.5 text-[12.5px] font-semibold hover:bg-transparent',
          isGrid ? 'text-primary hover:text-primary' : 'text-muted-foreground hover:text-foreground'
        ]}
        aria-pressed={isGrid}
        onclick={() => setLayout(true)}
      >
        <Grid2X2 class="size-3.5" aria-hidden="true" />Cards
      </Button>
      <Button
        variant="ghost"
        size="sm"
        class={[
          'relative z-10 h-7 gap-1.5 rounded-md px-2.5 text-[12.5px] font-semibold hover:bg-transparent',
          !isGrid
            ? 'text-primary hover:text-primary'
            : 'text-muted-foreground hover:text-foreground'
        ]}
        aria-pressed={!isGrid}
        onclick={() => setLayout(false)}
      >
        <List class="size-3.5" aria-hidden="true" />Table
      </Button>
    </div>
  </div>
  {#if isGrid}
    <Separator />
    <ExplorerCardSettings
      settings={controller.working.display.cardSettings}
      onchange={(cardSettings) => controller.updateDisplay({ cardSettings }, { immediate: true })}
    />
    <Separator />
    <div class="display-section">
      <span class="section-label" aria-hidden="true">Fields</span>
      <ExplorerDisplayFields
        mode="cards"
        fields={context.fields}
        configuredIds={controller.working.display.cardSettings.fields}
        {fieldPreferences}
        onchange={updateCardFields}
        onOpenGlobalFields={onOpenFieldAvailability}
      />
    </div>
  {:else}
    <Separator />
    <div class="display-section">
      <span class="section-label" aria-hidden="true">Columns</span>
      <div class="min-w-0 space-y-2">
        <ExplorerDisplayFields
          mode="table"
          fields={context.fields}
          configuredIds={controller.working.display.tableSettings.columns}
          defaultIds={defaultColumnIds}
          {fieldPreferences}
          onchange={updateTableColumns}
          onOpenGlobalFields={onOpenFieldAvailability}
        />
        {#if resizedWidthCount > 0}
          <Button
            variant="ghost"
            size="sm"
            class="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            onclick={resetTableWidths}
          >
            Reset column widths ({resizedWidthCount})
          </Button>
        {/if}
      </div>
    </div>
  {/if}
  <Separator />
  <div class="display-section">
    <span class="section-label" aria-hidden="true">Status</span>
    <div class="flex min-h-8 items-center gap-2">
      <Checkbox
        id="{id}-status-bar"
        checked={showStatusBar}
        onCheckedChange={(checked) =>
          controller.updateDisplay({ statusBar: Boolean(checked) }, { immediate: true })}
      />
      <Label for="{id}-status-bar" class="cursor-pointer text-[13px] font-normal text-foreground">
        Show status bar
      </Label>
    </div>
  </div>
</Card.Root>

<style>
  .display-section {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    align-items: start;
    gap: 8px 12px;
  }
  .section-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted-foreground);
    line-height: 32px;
  }
  @media (max-width: 640px) {
    .display-section {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .section-label {
      line-height: 1.2;
    }
  }
</style>
