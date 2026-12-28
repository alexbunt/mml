<script lang="ts">
  import { Grid2X2, List } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Label } from './components/ui/label/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import ExplorerCardSettings from './ExplorerCardSettings.svelte';
  import ExplorerFields from './ExplorerFields.svelte';
  import ExplorerPresetBar from './ExplorerPresetBar.svelte';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import type { ExplorerContext, ExplorerDisplayConfig } from './explorer';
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
    onOpenPresets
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
  } = $props();

  const id = $props.id();
  const isGrid = $derived(controller.working.display.layout === 'cards');
  const showStatusBar = $derived(controller.working.display.statusBar);
  const moveLeadingThe = $derived(controller.working.display.moveLeadingThe);

  function setLayout(cards: boolean) {
    controller.updateDisplay({ layout: cards ? 'cards' : 'table' }, { immediate: true });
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
    <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Layout">
      <Button
        variant="secondary"
        size="sm"
        class={[
          'h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold',
          isGrid && 'bg-primary/15 text-primary ring-1 ring-inset ring-primary hover:bg-primary/20'
        ]}
        aria-pressed={isGrid}
        onclick={() => setLayout(true)}
      >
        <Grid2X2 class="size-3.5" aria-hidden="true" />Cards
      </Button>
      <Button
        variant="secondary"
        size="sm"
        class={[
          'h-7.5 gap-1.5 px-2.5 text-[12.5px] font-semibold',
          !isGrid && 'bg-primary/15 text-primary ring-1 ring-inset ring-primary hover:bg-primary/20'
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
  <Separator />
  <div class="display-section">
    <span class="section-label" aria-hidden="true">Titles</span>
    <div class="flex min-h-8 items-center gap-2">
      <Checkbox
        id="{id}-move-leading-the"
        checked={moveLeadingThe}
        onCheckedChange={(checked) =>
          controller.updateDisplay({ moveLeadingThe: Boolean(checked) }, { immediate: true })}
      />
      <Label
        for="{id}-move-leading-the"
        class="cursor-pointer text-[13px] font-normal text-foreground"
      >
        Sort, filter, and group "The Title" as "Title, The"
      </Label>
    </div>
  </div>
  {#if fieldPreferences}
    <Separator />
    <div class="display-section">
      <span class="section-label" aria-hidden="true">Fields</span>
      <ExplorerFields fields={context.fields} preferences={fieldPreferences} />
    </div>
  {/if}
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
