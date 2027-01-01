<script lang="ts">
  import { tick } from 'svelte';
  import {
    BookOpen,
    Check,
    Clapperboard,
    FileText,
    Film,
    Layers,
    Minus,
    Star,
    Tv
  } from '@lucide/svelte';
  import { Badge } from './components/ui/badge/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import FavouriteIcon from './FavouriteIcon.svelte';
  import ProviderLogo from './ProviderLogo.svelte';
  import RatingStar from './RatingStar.svelte';
  import TagChip from './TagChip.svelte';
  import type { CustomFieldDefinition, CustomFieldValue } from './custom-fields';
  import type {
    ExplorerField,
    ExplorerFieldContext,
    ExplorerFormatting,
    TableColumnAlign
  } from './explorer';
  import {
    classifyFieldFormat,
    formatEmptyValue,
    formatRatingNumber,
    formatScalarFieldText,
    providerReferenceLink,
    resolveFieldFormatting,
    resolveProgressPresentation,
    semanticPillColor
  } from './explorer-formatting';

  let {
    field,
    context,
    formatting,
    customDef,
    customValue,
    customOptionLabels,
    statusLabelOverride,
    rawStatusValue,
    align = 'left',
    compact = false,
    chipRows,
    interactiveLinks = true,
    onoverflow
  }: {
    field: ExplorerField;
    context: ExplorerFieldContext;
    formatting?: ExplorerFormatting;
    customDef?: CustomFieldDefinition;
    customValue?: CustomFieldValue;
    customOptionLabels?: ReadonlyMap<string, string>;
    statusLabelOverride?: string;
    rawStatusValue?: string;
    align?: TableColumnAlign;
    compact?: boolean;
    chipRows?: number;
    interactiveLinks?: boolean;
    onoverflow?: () => void;
  } = $props();

  const opts = $derived(resolveFieldFormatting(formatting, field.id));
  const kind = $derived(classifyFieldFormat(field, customDef));
  const applicable = $derived(field.isApplicable ? field.isApplicable(context) : true);
  const rawValue = $derived(customDef ? (customValue ?? null) : field.getValue(context));
  const isEmpty = $derived(
    !applicable ||
      rawValue === null ||
      rawValue === '' ||
      (Array.isArray(rawValue) && rawValue.length === 0)
  );
  const emptyText = $derived(
    formatEmptyValue(applicable ? 'empty' : 'inapplicable', opts.emptyStyle)
  );
  const formattedText = $derived(
    formatScalarFieldText(field, context, formatting, {
      customDef,
      customValue,
      customOptionLabels,
      statusLabelOverride
    })
  );
  const alignClass = $derived(
    align === 'center' ? 'justify-center' : align === 'right' ? 'justify-end' : 'justify-start'
  );
  const tabularClass = $derived(
    opts.tabularNumbers &&
      (kind === 'number' ||
        kind === 'date' ||
        kind === 'duration' ||
        kind === 'currency' ||
        kind === 'rating' ||
        kind === 'progress' ||
        kind === 'history-array')
      ? 'tabular-nums'
      : ''
  );

  const chipItems = $derived.by<string[]>(() => {
    if (kind !== 'chip' || isEmpty) return [];
    if (customDef && (customDef.type === 'single-choice' || customDef.type === 'multiple-choice')) {
      const label = (id: string) => customOptionLabels?.get(id) ?? `Unknown option: ${id}`;
      return Array.isArray(rawValue)
        ? rawValue.map((v) => label(String(v)))
        : [label(String(rawValue))];
    }
    return Array.isArray(rawValue) ? rawValue.map(String) : [String(rawValue)];
  });
  let fittedChipCount = $state<number | undefined>();
  const chipCap = $derived(
    opts.chipOverflow === 'cap' &&
      !(
        chipRows !== undefined &&
        field.id === 'catalog.people' &&
        formatting?.fields?.[field.id]?.chipOverflow === undefined &&
        formatting?.chipOverflow === undefined
      )
      ? opts.chipLimit
      : chipItems.length
  );
  const visibleChipCount = $derived(
    Math.min(
      chipItems.length,
      chipCap,
      chipRows === undefined ? chipItems.length : (fittedChipCount ?? 0)
    )
  );
  const visibleChips = $derived(chipItems.slice(0, visibleChipCount));
  const overflowChipCount = $derived(chipItems.length - visibleChipCount);

  function measureChips(node: HTMLElement) {
    const rows = chipRows === undefined ? undefined : opts.chipOverflow === 'scroll' ? 1 : chipRows;
    const count = chipItems.length;
    const cap = Math.min(chipCap, count);
    if (rows === undefined) return;

    const measure = () => {
      const width = node.clientWidth;
      if (!width) return;
      const chip = node.querySelector<HTMLElement>('[data-measure-chip]');
      const label = chip?.querySelector<HTMLElement>('[data-measure-label]');
      const counter = node.querySelector<HTMLElement>('[data-measure-counter]');
      if (!chip || !label || !counter) return;
      const positions = [{ row: 1, used: 0 }];
      for (let i = 0; i < cap; i++) {
        label.textContent = chipItems[i];
        const chipWidth = Math.min(width, chip.getBoundingClientRect().width);
        const previous = positions[i];
        const wrap = previous.used > 0 && previous.used + 4 + chipWidth > width;
        const row = previous.row + (wrap ? 1 : 0);
        if (row > rows) break;
        positions.push({
          row,
          used: (wrap ? 0 : previous.used + (previous.used ? 4 : 0)) + chipWidth
        });
      }
      let visible = positions.length - 1;
      while (visible < count) {
        counter.textContent = `+${count - visible}`;
        const counterWidth = Math.min(width, counter.getBoundingClientRect().width);
        const position = positions[visible];
        if (position.row < rows || !position.used || position.used + 4 + counterWidth <= width)
          break;
        visible--;
      }
      fittedChipCount = visible;
    };
    const observer = new ResizeObserver(measure);
    let active = true;
    tick().then(() => {
      if (!active) return;
      observer.observe(node);
      measure();
    });
    return () => {
      active = false;
      observer.disconnect();
    };
  }

  const progressData = $derived(
    kind === 'progress' ? resolveProgressPresentation(field.id, context, opts) : null
  );

  const pillRaw = $derived.by(() => {
    if (kind !== 'pill') return '';
    if (field.id === 'status') {
      if (rawStatusValue) return rawStatusValue;
      if (Array.isArray(rawValue)) return String(rawValue[0] ?? 'untracked');
      return rawValue ? String(rawValue) : 'untracked';
    }
    return rawValue ? String(rawValue) : '';
  });
  const pillColor = $derived(kind === 'pill' ? semanticPillColor(field.id, pillRaw) : null);

  const referenceItems = $derived.by(() => {
    if (kind !== 'reference' || isEmpty) return [];
    const list = Array.isArray(rawValue) ? rawValue.map(String) : [String(rawValue)];
    return list.map((id) => ({
      id,
      ...providerReferenceLink(context.entry, id, context.catalogIndex)
    }));
  });

  const starNumbers = [1, 2, 3, 4, 5] as const;
</script>

{#if !applicable}
  <span class="cell-value text-muted-foreground" data-empty="inapplicable" title={emptyText}>
    {emptyText}
  </span>
{:else if kind === 'boolean'}
  {const boolVal = $derived(typeof rawValue === 'boolean' ? rawValue : null)}
  {#if opts.booleanStyle === 'checkbox'}
    <span class={['inline-flex items-center gap-1.5', alignClass]}>
      <Checkbox
        checked={boolVal === true}
        indeterminate={boolVal === null}
        disabled
        aria-label={`${field.label}: ${boolVal === null ? emptyText || 'Unset' : boolVal ? 'Yes' : 'No'}`}
        class="pointer-events-none disabled:cursor-default disabled:opacity-90"
      />
      <span class="sr-only">
        {boolVal === null ? emptyText || 'Unset' : boolVal ? 'Yes' : 'No'}
      </span>
    </span>
  {:else if opts.booleanStyle === 'icon'}
    <span class={['inline-flex items-center gap-1', alignClass]}>
      {#if field.id === 'favourite'}
        <FavouriteIcon active={boolVal === true} size={compact ? 14 : 16} />
      {:else if boolVal === true}
        <Check class="size-4 text-[#a6e3a1]" aria-hidden="true" />
      {:else if boolVal === false}
        <Minus class="size-3.5 text-muted-foreground/65" aria-hidden="true" />
      {:else}
        <span class="text-muted-foreground">{emptyText}</span>
      {/if}
      <span class="sr-only">
        {boolVal === null ? emptyText || 'Unset' : boolVal ? 'Yes' : 'No'}
      </span>
    </span>
  {:else}
    <span
      class={['cell-value', boolVal === null && 'text-muted-foreground']}
      title={boolVal === null ? emptyText : boolVal ? 'Yes' : 'No'}
    >
      {boolVal === null ? emptyText : boolVal ? 'Yes' : 'No'}
    </span>
  {/if}
{:else if isEmpty && !(field.id === 'status' && statusLabelOverride)}
  <span class="cell-value text-muted-foreground" data-empty="empty" title={emptyText}>
    {emptyText}
  </span>
{:else if kind === 'rating' && typeof rawValue === 'number'}
  {#if opts.ratingStyle === 'stars'}
    <span
      class={['inline-flex items-center gap-0.5', alignClass]}
      title={formatRatingNumber(rawValue, 'numeric-10', {
        locale: opts.locale,
        precision: opts.decimalPrecision
      })}
    >
      {#each starNumbers as star (star)}
        <RatingStar {star} rating={rawValue} size={compact ? 13 : 15} />
      {/each}
      <span class="sr-only">
        {formatRatingNumber(rawValue, 'numeric-5', { locale: opts.locale })}
      </span>
    </span>
  {:else if opts.ratingStyle === 'stars-numeric'}
    <span class={['inline-flex items-center gap-1.5', alignClass, tabularClass]}>
      <span class="inline-flex items-center gap-0.5">
        {#each starNumbers as star (star)}
          <RatingStar {star} rating={rawValue} size={compact ? 12 : 14} />
        {/each}
      </span>
      <span class="text-xs font-medium text-muted-foreground">
        {formatRatingNumber(rawValue, 'numeric-10', {
          locale: opts.locale,
          precision: opts.decimalPrecision
        })}
      </span>
    </span>
  {:else if opts.ratingStyle === 'badge'}
    <Badge
      variant="secondary"
      class={[
        'h-5 gap-1 rounded-full border-border/60 px-2 py-0 text-xs font-semibold',
        tabularClass
      ]}
    >
      <Star
        class="size-3 fill-[var(--rating,#f9e2af)] text-[var(--rating,#f9e2af)]"
        aria-hidden="true"
      />
      {formatRatingNumber(rawValue, 'badge', {
        locale: opts.locale,
        precision: opts.decimalPrecision
      })}
    </Badge>
  {:else}
    <span class={['cell-value font-medium', tabularClass]} title={formattedText}>
      {formatRatingNumber(rawValue, opts.ratingStyle, {
        locale: opts.locale,
        precision: opts.decimalPrecision
      })}
    </span>
  {/if}
{:else if kind === 'progress' && progressData}
  {#if !progressData.text && progressData.percent === null}
    <span class="cell-value text-muted-foreground" data-empty="empty" title={emptyText}>
      {emptyText}
    </span>
  {:else if opts.progressStyle === 'bar' || opts.progressStyle === 'bar-text'}
    <span
      class={['inline-flex w-full min-w-0 items-center gap-2', alignClass, tabularClass]}
      title={progressData.text || (progressData.percent !== null ? `${progressData.percent}%` : '')}
    >
      {#if progressData.percent !== null}
        <span
          role="progressbar"
          aria-label={field.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressData.percent}
          class="relative h-2 min-w-[44px] flex-1 overflow-hidden rounded-full bg-secondary"
        >
          <span
            class="block h-full rounded-full transition-[width] duration-150"
            style:width="{Math.max(0, Math.min(100, progressData.percent))}%"
            style:background-color={progressData.percent >= 100 ? '#a6e3a1' : 'var(--primary)'}
          ></span>
        </span>
      {/if}
      {#if opts.progressStyle === 'bar-text' || progressData.percent === null}
        <span class="shrink-0 text-xs text-foreground">
          {progressData.text || `${progressData.percent}%`}
        </span>
      {:else}
        <span class="sr-only">{progressData.text || `${progressData.percent}%`}</span>
      {/if}
    </span>
  {:else}
    <span class={['cell-value', tabularClass]} title={progressData.text}>
      {progressData.text}
    </span>
  {/if}
{:else if kind === 'chip'}
  {#if opts.chipStyle === 'text'}
    <span class="cell-value" title={chipItems.join(', ')}>
      {chipItems.join(', ')}
    </span>
  {:else}
    <span
      class={[
        'relative inline-flex min-w-0 items-center gap-1',
        chipRows !== undefined
          ? 'w-full flex-wrap'
          : opts.chipOverflow === 'scroll'
            ? 'flex-nowrap overflow-hidden'
            : 'flex-wrap',
        alignClass
      ]}
      title={chipItems.join(', ')}
      {@attach measureChips}
    >
      {#if chipRows !== undefined}
        <span
          class="pointer-events-none invisible absolute inset-x-0 top-0 -z-10 flex h-0 flex-col items-start overflow-hidden"
          aria-hidden="true"
        >
          <span data-measure-chip class="inline-flex max-w-full">
            <span
              data-measure-label
              class="inline-flex h-5 max-w-full shrink-0 items-center overflow-hidden whitespace-nowrap rounded-full border px-1.5 text-[11.5px] font-medium"
            ></span>
          </span>
          <span
            data-measure-counter
            class="inline-flex h-5 shrink-0 items-center rounded-full border border-border/70 bg-secondary px-1.5 text-[11px] font-medium text-muted-foreground"
          ></span>
        </span>
      {/if}
      {#each visibleChips as chip, i (`${chip}:${i}`)}
        <TagChip
          tag={chip}
          size="sm"
          variant={opts.chipStyle === 'neutral' ? 'neutral' : 'color'}
        />
      {/each}
      {#if overflowChipCount > 0 && onoverflow}
        <button
          type="button"
          class="inline-flex h-5 shrink-0 items-center rounded-full border border-border/70 bg-secondary px-1.5 text-[11px] font-medium text-muted-foreground"
          aria-label={`Open ${context.entry.title} to see ${overflowChipCount} more ${field.label}`}
          onclick={(event) => {
            event.stopPropagation();
            onoverflow?.();
          }}
        >
          +{overflowChipCount}
        </button>
      {:else if overflowChipCount > 0}
        <span
          class="inline-flex h-5 shrink-0 items-center rounded-full border border-border/70 bg-secondary px-1.5 text-[11px] font-medium text-muted-foreground"
          aria-label={`${overflowChipCount} more ${field.label}`}
        >
          +{overflowChipCount}
        </span>
      {/if}
    </span>
  {/if}
{:else if kind === 'pill'}
  {#if opts.pillStyle === 'badge' && pillColor}
    <span
      data-semantic-pill
      style:--pill-color={pillColor}
      class="semantic-pill inline-flex h-5 max-w-full items-center truncate rounded-full border px-2 text-[11.5px] font-medium"
      title={formattedText}
    >
      {formattedText}
    </span>
  {:else if opts.pillStyle === 'dot' && pillColor}
    <span class={['inline-flex min-w-0 items-center gap-1.5', alignClass]} title={formattedText}>
      <span
        class="size-2 shrink-0 rounded-full"
        style:background-color={pillColor}
        aria-hidden="true"
      ></span>
      <span class="cell-value truncate">{formattedText}</span>
    </span>
  {:else}
    <span class="cell-value" title={formattedText}>{formattedText}</span>
  {/if}
{:else if kind === 'format'}
  {const formatKey = $derived(String(rawValue))}
  {#if opts.formatStyle === 'label'}
    <span class="cell-value" title={formattedText}>{formattedText}</span>
  {:else}
    <span class={['inline-flex items-center gap-1.5', alignClass]} title={formattedText}>
      {#if formatKey === 'movie'}
        <Film class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else if formatKey === 'series'}
        <Tv class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else if formatKey === 'season'}
        <Layers class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else if formatKey === 'episode'}
        <Clapperboard class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {:else}
        <BookOpen class="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/if}
      {#if opts.formatStyle === 'icon-label'}
        <span class="cell-value">{formattedText}</span>
      {:else}
        <span class="sr-only">{formattedText}</span>
      {/if}
    </span>
  {/if}
{:else if kind === 'reference'}
  {#if opts.referenceStyle === 'badge'}
    <span class={['inline-flex flex-wrap items-center gap-1.5', alignClass]}>
      {#each referenceItems as ref (ref.id)}
        {#if ref.href && interactiveLinks}
          <!-- eslint-disable svelte/no-navigation-without-resolve -->
          <a
            href={ref.href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={ref.label}
            title="Open {ref.label}"
            class="inline-flex h-6 items-center rounded-md px-1.5 transition-all hover:bg-secondary hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ring"
            onclick={(event) => event.stopPropagation()}
          >
            <ProviderLogo provider={ref.provider} height={compact ? 12 : 14} />
          </a>
          <!-- eslint-enable svelte/no-navigation-without-resolve -->
        {:else}
          <span
            class="inline-flex h-6 items-center rounded-md px-1 text-muted-foreground"
            title={ref.label}
          >
            <ProviderLogo provider={ref.provider} height={compact ? 12 : 14} />
            <span class="sr-only">{ref.label}</span>
          </span>
        {/if}
      {/each}
    </span>
  {:else}
    <span class="cell-value" title={formattedText}>{formattedText}</span>
  {/if}
{:else if kind === 'long-text'}
  {#if opts.longTextStyle === 'icon'}
    <span
      class={['inline-flex items-center gap-1 text-muted-foreground', alignClass]}
      title={formattedText}
    >
      <FileText class="size-3.5 shrink-0" aria-hidden="true" />
      <span class="sr-only">{formattedText}</span>
    </span>
  {:else}
    <span class="cell-value" title={formattedText}>{formattedText}</span>
  {/if}
{:else}
  <span class={['cell-value', tabularClass]} title={formattedText}>{formattedText}</span>
{/if}

<style>
  .semantic-pill {
    color: var(--pill-color);
    background-color: color-mix(in srgb, var(--pill-color) 15%, transparent);
    border-color: color-mix(in srgb, var(--pill-color) 35%, transparent);
  }
</style>
