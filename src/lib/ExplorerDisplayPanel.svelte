<script lang="ts">
  import { Grid2X2, List, RotateCcw } from '@lucide/svelte';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import ExplorerCardSettings from './ExplorerCardSettings.svelte';
  import ExplorerDisplayFields from './ExplorerDisplayFields.svelte';
  import ExplorerPresetBar from './ExplorerPresetBar.svelte';
  import { slidingThumb } from './motion';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import {
    defaultTableFields,
    resolveTableFields,
    tableDensityValues,
    type ChipOverflow,
    type DateStyle,
    type ExplorerContext,
    type ExplorerDisplayConfig,
    type ExplorerField,
    type ExplorerFormatting,
    type ProgressStyle,
    type RatingStyle,
    type TableDensity,
    type TableEditTrigger,
    type TableSettings
  } from './explorer';
  import {
    countFormattingCustomizations,
    normalizeExplorerFormatting,
    resolveExplorerFormatting
  } from './explorer-formatting';
  import { effectiveTableDensity, normalizeTableSettings } from './explorer-table-header';
  import type { ExplorerPresets } from './explorer-presets.svelte';
  import type { ExplorerController } from './explorer-store.svelte';

  let {
    controller,
    context,
    displayPresets,
    siteFormatting,
    isEnabled = () => true,
    defaultColumnInclude = isEnabled,
    displayModified,
    onReset,
    onOpenPresets,
    onOpenFieldAvailability,
    onOpenAccountSettings
  }: {
    controller: ExplorerController;
    context: ExplorerContext;
    displayPresets: ExplorerPresets<'display'>;
    siteFormatting?: ExplorerFormatting;
    isEnabled?: (field: ExplorerField) => boolean;
    defaultColumnInclude?: (field: ExplorerField) => boolean;
    displayModified: boolean;
    onReset: () => Promise<void> | void;
    onOpenPresets: (
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
    onOpenFieldAvailability?: () => void;
    onOpenAccountSettings?: () => void;
  } = $props();

  const id = $props.id();
  const isGrid = $derived(controller.working.display.layout === 'cards');
  const showStatusBar = $derived(controller.working.display.statusBar);
  const tableSettings = $derived(controller.working.display.tableSettings);
  const tableDensity = $derived(effectiveTableDensity(tableSettings));
  const showTableThumbnails = $derived(Boolean(tableSettings.thumbnails));
  const defaultColumnIds = $derived(
    defaultTableFields(context.fields, defaultColumnInclude).map((field) => field.id)
  );
  const visibleTableFields = $derived(
    resolveTableFields(context.fields, tableSettings.columns, isEnabled, defaultColumnInclude)
  );
  const visibleFieldIds = $derived(new Set(visibleTableFields.map((field) => field.id)));
  const pinnedColumnCount = $derived.by(() => {
    let count = visibleFieldIds.has('title') ? 1 : 0;
    for (const [fieldId, opt] of Object.entries(tableSettings.columnOptions ?? {})) {
      if (fieldId !== 'title' && visibleFieldIds.has(fieldId) && opt.pin) count += 1;
    }
    return count;
  });
  const customizedColumnCount = $derived(Object.keys(tableSettings.columnOptions ?? {}).length);
  const resizedWidthCount = $derived(Object.keys(tableSettings.widths ?? {}).length);
  const hasTableCustomizations = $derived(Object.keys(tableSettings).length > 0);
  const formatting = $derived(controller.working.display.formatting);
  const siteResolved = $derived(resolveExplorerFormatting(siteFormatting));
  const formattingCustomCount = $derived(countFormattingCustomizations(formatting));
  const formattingSummary = $derived(
    formattingCustomCount > 0
      ? `View overrides · ${formattingCustomCount} customized`
      : 'View overrides · Inheriting site defaults'
  );
  const columnsSummary = $derived.by(() => {
    const parts = [`${visibleTableFields.length} visible`, `${pinnedColumnCount} pinned`];
    if (customizedColumnCount > 0) parts.push(`${customizedColumnCount} customized`);
    if (resizedWidthCount > 0) parts.push(`${resizedWidthCount} resized`);
    return `Columns · ${parts.join(' · ')}`;
  });

  function updateFormatting(patch: Partial<ExplorerFormatting>) {
    const merged: ExplorerFormatting = { ...(formatting ?? {}), ...patch };
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete (merged as Record<string, unknown>)[key];
    }
    const next = normalizeExplorerFormatting(merged, siteResolved);
    if (next === undefined) {
      const display = { ...controller.working.display };
      delete display.formatting;
      controller.updateDisplay(display, { immediate: true });
    } else {
      controller.updateDisplay({ formatting: next }, { immediate: true });
    }
  }

  function resetFormatting() {
    const display = { ...controller.working.display };
    delete display.formatting;
    controller.updateDisplay(display, { immediate: true });
  }

  function setLayout(cards: boolean) {
    controller.updateDisplay({ layout: cards ? 'cards' : 'table' }, { immediate: true });
  }

  function updateTableSettings(patch: Partial<TableSettings>) {
    controller.updateDisplay(
      { tableSettings: normalizeTableSettings({ ...tableSettings, ...patch }) },
      { immediate: true }
    );
  }

  function updateTableColumns(columns: string[] | undefined) {
    updateTableSettings({ columns });
  }

  function setTableDensity(density: TableDensity) {
    updateTableSettings({ density });
  }

  function setTableThumbnails(thumbnails: boolean) {
    updateTableSettings({ thumbnails });
  }

  function resetTableWidths() {
    updateTableSettings({ widths: undefined });
  }

  function resetTableDefaults() {
    controller.updateDisplay({ tableSettings: {} }, { immediate: true });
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
        {isEnabled}
        onchange={updateCardFields}
        onOpenGlobalFields={onOpenFieldAvailability}
      />
    </div>
  {:else}
    <Separator />
    <div class="display-section">
      <span class="section-label" aria-hidden="true">Table</span>
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Table density">
          {#each tableDensityValues as density (density)}
            <Button
              variant="secondary"
              size="sm"
              class={[
                'h-[30px] text-[12.5px] font-semibold',
                tableDensity === density && 'bg-primary/15 text-primary hover:bg-primary/25'
              ]}
              aria-pressed={tableDensity === density}
              onclick={() => setTableDensity(density)}
            >
              {density[0].toUpperCase() + density.slice(1)}
            </Button>
          {/each}
        </div>
        <div class="flex min-h-8 items-center gap-2">
          <Checkbox
            id="{id}-table-thumbnails"
            checked={showTableThumbnails}
            onCheckedChange={(checked) => setTableThumbnails(Boolean(checked))}
          />
          <Label
            for="{id}-table-thumbnails"
            class="cursor-pointer text-[13px] font-normal text-foreground"
          >
            Show thumbnails
          </Label>
        </div>
        {#if hasTableCustomizations}
          <Button
            variant="ghost"
            size="sm"
            class="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
            onclick={resetTableDefaults}
          >
            <RotateCcw class="size-3" aria-hidden="true" />Reset table defaults
          </Button>
        {/if}
      </div>
    </div>
    <Separator />
    <div class="display-section">
      <span class="section-label" aria-hidden="true">Columns</span>
      <details class="min-w-0">
        <summary class="min-h-8 cursor-pointer text-[13px] leading-8 text-foreground select-none">
          {columnsSummary}
        </summary>
        <div class="min-w-0 space-y-2 pt-2">
          <ExplorerDisplayFields
            mode="table"
            fields={context.fields}
            configuredIds={tableSettings.columns}
            defaultIds={defaultColumnIds}
            columnOptions={tableSettings.columnOptions}
            {isEnabled}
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
      </details>
    </div>
  {/if}
  <Separator />
  <div class="display-section">
    <span class="section-label" aria-hidden="true">Format</span>
    <details class="min-w-0">
      <summary class="min-h-8 cursor-pointer text-[13px] leading-8 text-foreground select-none">
        {formattingSummary}
      </summary>
      <div class="grid gap-3 pt-2">
        <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          <div class="grid gap-1">
            <Label for="{id}-fmt-rating" class="text-xs text-muted-foreground">Rating style</Label>
            <NativeSelect
              id="{id}-fmt-rating"
              size="sm"
              class="w-full bg-background text-[13px]"
              value={formatting?.ratingStyle ?? ''}
              onchange={(e) =>
                updateFormatting({
                  ratingStyle: (e.currentTarget.value || undefined) as RatingStyle | undefined
                })}
            >
              <option value="">Site default ({siteResolved.ratingStyle})</option>
              <option value="stars">Stars (5-star)</option>
              <option value="stars-numeric">Stars + numeric</option>
              <option value="numeric-10">Numeric (/10)</option>
              <option value="numeric-5">Numeric (/5)</option>
              <option value="badge">Badge</option>
            </NativeSelect>
          </div>

          <div class="grid gap-1">
            <Label for="{id}-fmt-date" class="text-xs text-muted-foreground">Dates</Label>
            <NativeSelect
              id="{id}-fmt-date"
              size="sm"
              class="w-full bg-background text-[13px]"
              value={formatting?.dateStyle ?? ''}
              onchange={(e) =>
                updateFormatting({
                  dateStyle: (e.currentTarget.value || undefined) as DateStyle | undefined
                })}
            >
              <option value="">Site default ({siteResolved.dateStyle})</option>
              <option value="relative">Relative (3d ago)</option>
              <option value="short">Short (Dec 29)</option>
              <option value="medium">Medium (Dec 29, 2026)</option>
              <option value="iso">ISO (2026-12-29)</option>
            </NativeSelect>
          </div>

          <div class="grid gap-1">
            <Label for="{id}-fmt-progress" class="text-xs text-muted-foreground">Progress</Label>
            <NativeSelect
              id="{id}-fmt-progress"
              size="sm"
              class="w-full bg-background text-[13px]"
              value={formatting?.progressStyle ?? ''}
              onchange={(e) =>
                updateFormatting({
                  progressStyle: (e.currentTarget.value || undefined) as ProgressStyle | undefined
                })}
            >
              <option value="">Site default ({siteResolved.progressStyle})</option>
              <option value="text">Text (42 min)</option>
              <option value="bar">Progress bar</option>
              <option value="bar-text">Bar + text</option>
              <option value="percentage">Percentage</option>
            </NativeSelect>
          </div>

          <div class="grid gap-1">
            <Label for="{id}-fmt-chip-overflow" class="text-xs text-muted-foreground">
              Chip overflow
            </Label>
            <NativeSelect
              id="{id}-fmt-chip-overflow"
              size="sm"
              class="w-full bg-background text-[13px]"
              value={formatting?.chipOverflow ?? ''}
              onchange={(e) =>
                updateFormatting({
                  chipOverflow: (e.currentTarget.value || undefined) as ChipOverflow | undefined
                })}
            >
              <option value="">Site default ({siteResolved.chipOverflow})</option>
              <option value="wrap">Wrap all</option>
              <option value="cap">Cap with +N</option>
              <option value="scroll">Single line</option>
            </NativeSelect>
          </div>

          {#if (formatting?.chipOverflow ?? siteResolved.chipOverflow) === 'cap'}
            <div class="grid gap-1">
              <Label for="{id}-fmt-chip-limit" class="text-xs text-muted-foreground">
                Max chips
              </Label>
              <NativeSelect
                id="{id}-fmt-chip-limit"
                size="sm"
                class="w-full bg-background text-[13px]"
                value={formatting?.chipLimit !== undefined ? String(formatting.chipLimit) : ''}
                onchange={(e) =>
                  updateFormatting({
                    chipLimit: e.currentTarget.value ? Number(e.currentTarget.value) : undefined
                  })}
              >
                <option value="">Site default ({siteResolved.chipLimit})</option>
                {#each [1, 2, 3, 4, 5, 6] as n (n)}
                  <option value={String(n)}>{n}</option>
                {/each}
              </NativeSelect>
            </div>
          {/if}

          <div class="grid gap-1">
            <Label for="{id}-fmt-edit" class="text-xs text-muted-foreground">Table editing</Label>
            <NativeSelect
              id="{id}-fmt-edit"
              size="sm"
              class="w-full bg-background text-[13px]"
              value={formatting?.editTrigger ?? ''}
              onchange={(e) =>
                updateFormatting({
                  editTrigger: (e.currentTarget.value || undefined) as TableEditTrigger | undefined
                })}
            >
              <option value="">Site default ({siteResolved.editTrigger})</option>
              <option value="click">Single click</option>
              <option value="dblclick">Double click</option>
              <option value="readonly">Read-only lock</option>
            </NativeSelect>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-3">
          {#if onOpenAccountSettings}
            <Button
              variant="link"
              size="xs"
              class="h-auto px-0 text-xs"
              onclick={onOpenAccountSettings}
            >
              Edit site-wide display defaults…
            </Button>
          {/if}
          {#if formattingCustomCount > 0}
            <Button
              variant="ghost"
              size="sm"
              class="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
              onclick={resetFormatting}
            >
              <RotateCcw class="size-3" aria-hidden="true" />Reset view overrides
            </Button>
          {/if}
        </div>
      </div>
    </details>
  </div>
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
