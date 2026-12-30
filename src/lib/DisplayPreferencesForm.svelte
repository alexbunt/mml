<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
  import type {
    ArrayStyle,
    BooleanStyle,
    ChipOverflow,
    ChipStyle,
    CurrencyStyle,
    DateStyle,
    DurationStyle,
    EmptyStyle,
    ExplorerFormatting,
    FormatStyle,
    LongTextStyle,
    PillStyle,
    ProgressStyle,
    RatingStarStep,
    RatingStyle,
    ReferenceStyle,
    TableEditTrigger
  } from './explorer';
  import {
    COMMON_LOCALE_OPTIONS,
    countFormattingCustomizations,
    patchExplorerFormatting,
    resolveExplorerFormatting
  } from './explorer-formatting';

  let {
    formatting,
    pending = false,
    error = '',
    retryable = false,
    onChange,
    onRetry
  }: {
    formatting?: ExplorerFormatting;
    pending?: boolean;
    error?: string;
    retryable?: boolean;
    onChange: (next: ExplorerFormatting | undefined) => void;
    onRetry?: () => void;
  } = $props();

  const id = $props.id();
  const resolved = $derived(resolveExplorerFormatting(formatting));
  const customCount = $derived(countFormattingCustomizations(formatting));

  function update(patch: Partial<ExplorerFormatting>) {
    onChange(patchExplorerFormatting(formatting, patch));
  }
</script>

<section aria-label="Display and formatting" class="grid gap-3">
  <div class="flex items-center justify-between gap-2">
    <div>
      <h3 class="text-sm font-semibold text-foreground">Display & formatting</h3>
      <p class="text-xs text-muted-foreground">
        Site-wide defaults across Explorers, tables, cards, and entry modals.
      </p>
    </div>
    {#if customCount > 0}
      <Button
        variant="ghost"
        size="sm"
        class="h-7 shrink-0 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
        disabled={pending}
        onclick={() => onChange(undefined)}
      >
        <RotateCcw class="size-3" aria-hidden="true" />Reset
      </Button>
    {/if}
  </div>

  {#if error}
    <Alert.Root variant="destructive" class="flex items-center justify-between gap-2 px-3 py-2">
      <Alert.Description class="text-xs text-destructive">{error}</Alert.Description>
      {#if retryable && onRetry}
        <Button variant="secondary" size="xs" onclick={onRetry}>Retry</Button>
      {/if}
    </Alert.Root>
  {/if}

  <div class="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
    <div class="grid gap-1">
      <Label for="{id}-locale" class="text-xs text-muted-foreground">Locale</Label>
      <NativeSelect
        id="{id}-locale"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.locale}
        onchange={(e) => update({ locale: e.currentTarget.value })}
      >
        {#each COMMON_LOCALE_OPTIONS as opt (opt.value)}
          <option value={opt.value}>{opt.label}</option>
        {/each}
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-rating" class="text-xs text-muted-foreground">Rating style</Label>
      <NativeSelect
        id="{id}-rating"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.ratingStyle}
        onchange={(e) => update({ ratingStyle: e.currentTarget.value as RatingStyle })}
      >
        <option value="stars">Stars (5-star)</option>
        <option value="stars-numeric">Stars + numeric</option>
        <option value="numeric-10">Numeric (/10)</option>
        <option value="numeric-5">Numeric (/5)</option>
        <option value="badge">Badge</option>
      </NativeSelect>
    </div>

    {#if resolved.ratingStyle === 'stars' || resolved.ratingStyle === 'stars-numeric'}
      <div class="grid gap-1">
        <Label for="{id}-star-step" class="text-xs text-muted-foreground">Star step</Label>
        <NativeSelect
          id="{id}-star-step"
          size="sm"
          class="w-full bg-background text-[13px]"
          value={resolved.ratingStarStep}
          onchange={(e) => update({ ratingStarStep: e.currentTarget.value as RatingStarStep })}
        >
          <option value="half">Half-star (1.0 / 10)</option>
          <option value="quarter">Quarter-star (0.5 / 10)</option>
        </NativeSelect>
      </div>
    {/if}

    <div class="grid gap-1">
      <Label for="{id}-date" class="text-xs text-muted-foreground">Dates</Label>
      <NativeSelect
        id="{id}-date"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.dateStyle}
        onchange={(e) => update({ dateStyle: e.currentTarget.value as DateStyle })}
      >
        <option value="relative">Relative (3d ago)</option>
        <option value="short">Short (Dec 29)</option>
        <option value="medium">Medium (Dec 29, 2026)</option>
        <option value="iso">ISO (2026-12-29)</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-progress" class="text-xs text-muted-foreground">Progress</Label>
      <NativeSelect
        id="{id}-progress"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.progressStyle}
        onchange={(e) => update({ progressStyle: e.currentTarget.value as ProgressStyle })}
      >
        <option value="text">Text (42 min)</option>
        <option value="bar">Progress bar</option>
        <option value="bar-text">Bar + text</option>
        <option value="percentage">Percentage</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-duration" class="text-xs text-muted-foreground">Durations</Label>
      <NativeSelect
        id="{id}-duration"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.durationStyle}
        onchange={(e) => update({ durationStyle: e.currentTarget.value as DurationStyle })}
      >
        <option value="minutes">Minutes (142 min)</option>
        <option value="hours-minutes">Hours & min (2h 22m)</option>
        <option value="clock">Clock (2:22)</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-empty" class="text-xs text-muted-foreground">Empty / inapplicable</Label>
      <NativeSelect
        id="{id}-empty"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.emptyStyle}
        onchange={(e) => update({ emptyStyle: e.currentTarget.value as EmptyStyle })}
      >
        <option value="dash">Dash (—)</option>
        <option value="blank">Blank</option>
        <option value="label">Unset / Inapplicable</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-decimals" class="text-xs text-muted-foreground">Decimal precision</Label>
      <NativeSelect
        id="{id}-decimals"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.decimalPrecision === null ? 'auto' : String(resolved.decimalPrecision)}
        onchange={(e) => {
          const raw = e.currentTarget.value;
          update({ decimalPrecision: raw === 'auto' ? null : Number(raw) });
        }}
      >
        <option value="auto">Auto</option>
        <option value="0">0 decimals</option>
        <option value="1">1 decimal</option>
        <option value="2">2 decimals</option>
        <option value="3">3 decimals</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-currency" class="text-xs text-muted-foreground">Currency</Label>
      <NativeSelect
        id="{id}-currency"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.currencyStyle}
        onchange={(e) => update({ currencyStyle: e.currentTarget.value as CurrencyStyle })}
      >
        <option value="symbol">Symbol ($12.99)</option>
        <option value="code">ISO code (USD 12.99)</option>
        <option value="accounting">Accounting (($12.99))</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-chips" class="text-xs text-muted-foreground">
        Chips (genres, tags, choices)
      </Label>
      <NativeSelect
        id="{id}-chips"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.chipStyle}
        onchange={(e) => update({ chipStyle: e.currentTarget.value as ChipStyle })}
      >
        <option value="color">Catppuccin colors</option>
        <option value="neutral">Neutral badges</option>
        <option value="text">Comma text</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-chip-overflow" class="text-xs text-muted-foreground">Chip overflow</Label>
      <NativeSelect
        id="{id}-chip-overflow"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.chipOverflow}
        onchange={(e) => update({ chipOverflow: e.currentTarget.value as ChipOverflow })}
      >
        <option value="wrap">Wrap all</option>
        <option value="cap">Cap with +N</option>
        <option value="scroll">Single line</option>
      </NativeSelect>
    </div>

    {#if resolved.chipOverflow === 'cap'}
      <div class="grid gap-1">
        <Label for="{id}-chip-limit" class="text-xs text-muted-foreground">Max chips</Label>
        <NativeSelect
          id="{id}-chip-limit"
          size="sm"
          class="w-full bg-background text-[13px]"
          value={String(resolved.chipLimit)}
          onchange={(e) => update({ chipLimit: Number(e.currentTarget.value) })}
        >
          {#each [1, 2, 3, 4, 5, 6] as n (n)}
            <option value={String(n)}>{n}</option>
          {/each}
        </NativeSelect>
      </div>
    {/if}

    <div class="grid gap-1">
      <Label for="{id}-pills" class="text-xs text-muted-foreground">Status & priority</Label>
      <NativeSelect
        id="{id}-pills"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.pillStyle}
        onchange={(e) => update({ pillStyle: e.currentTarget.value as PillStyle })}
      >
        <option value="badge">Colored badge</option>
        <option value="dot">Dot + text</option>
        <option value="text">Plain text</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-format" class="text-xs text-muted-foreground">Format</Label>
      <NativeSelect
        id="{id}-format"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.formatStyle}
        onchange={(e) => update({ formatStyle: e.currentTarget.value as FormatStyle })}
      >
        <option value="label">Label</option>
        <option value="icon-label">Icon + label</option>
        <option value="icon">Icon only</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-bool" class="text-xs text-muted-foreground">Booleans</Label>
      <NativeSelect
        id="{id}-bool"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.booleanStyle}
        onchange={(e) => update({ booleanStyle: e.currentTarget.value as BooleanStyle })}
      >
        <option value="checkbox">Checkbox</option>
        <option value="icon">Icon</option>
        <option value="text">Yes / No</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-array" class="text-xs text-muted-foreground">History & lists</Label>
      <NativeSelect
        id="{id}-array"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.arrayStyle}
        onchange={(e) => update({ arrayStyle: e.currentTarget.value as ArrayStyle })}
      >
        <option value="all">All values</option>
        <option value="latest">Latest (+n)</option>
        <option value="range">Date range</option>
        <option value="count">Count only</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-longtext" class="text-xs text-muted-foreground">Long text</Label>
      <NativeSelect
        id="{id}-longtext"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.longTextStyle}
        onchange={(e) => update({ longTextStyle: e.currentTarget.value as LongTextStyle })}
      >
        <option value="preview">Text preview</option>
        <option value="icon">Icon indicator</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-ref" class="text-xs text-muted-foreground">Upstream refs</Label>
      <NativeSelect
        id="{id}-ref"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.referenceStyle}
        onchange={(e) => update({ referenceStyle: e.currentTarget.value as ReferenceStyle })}
      >
        <option value="badge">Provider logo link</option>
        <option value="text">Plain ID</option>
      </NativeSelect>
    </div>

    <div class="grid gap-1">
      <Label for="{id}-edit" class="text-xs text-muted-foreground">Table editing</Label>
      <NativeSelect
        id="{id}-edit"
        size="sm"
        class="w-full bg-background text-[13px]"
        value={resolved.editTrigger}
        onchange={(e) => update({ editTrigger: e.currentTarget.value as TableEditTrigger })}
      >
        <option value="click">Single click</option>
        <option value="dblclick">Double click</option>
        <option value="readonly">Read-only lock</option>
      </NativeSelect>
    </div>
  </div>

  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <div class="flex items-center gap-2">
      <Checkbox
        id="{id}-bound"
        checked={resolved.progressShowBound}
        onCheckedChange={(checked) => update({ progressShowBound: Boolean(checked) })}
      />
      <Label for="{id}-bound" class="cursor-pointer text-[13px] font-normal">
        Show progress totals
      </Label>
    </div>
    <div class="flex items-center gap-2">
      <Checkbox
        id="{id}-grouping"
        checked={resolved.numberGrouping}
        onCheckedChange={(checked) => update({ numberGrouping: Boolean(checked) })}
      />
      <Label for="{id}-grouping" class="cursor-pointer text-[13px] font-normal">
        Thousands separators
      </Label>
    </div>
    <div class="flex items-center gap-2">
      <Checkbox
        id="{id}-trim"
        checked={resolved.currencyTrimZeros}
        onCheckedChange={(checked) => update({ currencyTrimZeros: Boolean(checked) })}
      />
      <Label for="{id}-trim" class="cursor-pointer text-[13px] font-normal">
        Trim .00 currency
      </Label>
    </div>
    <div class="flex items-center gap-2">
      <Checkbox
        id="{id}-units"
        checked={resolved.showUnits}
        onCheckedChange={(checked) => update({ showUnits: Boolean(checked) })}
      />
      <Label for="{id}-units" class="cursor-pointer text-[13px] font-normal">Show units</Label>
    </div>
    <div class="flex items-center gap-2">
      <Checkbox
        id="{id}-tabular"
        checked={resolved.tabularNumbers}
        onCheckedChange={(checked) => update({ tabularNumbers: Boolean(checked) })}
      />
      <Label for="{id}-tabular" class="cursor-pointer text-[13px] font-normal">
        Tabular numbers
      </Label>
    </div>
  </div>
</section>
