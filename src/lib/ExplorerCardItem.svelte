<script module lang="ts">
  import type { CatalogEntry } from './catalog';
  import type { LibraryEntry } from './tracking';

  export type ExplorerResultRow = {
    root: CatalogEntry;
    items: LibraryEntry[];
    expanded?: boolean;
    groupHeading?: boolean;
  };
</script>

<script lang="ts">
  import { Heart, Star } from '@lucide/svelte';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import ExplorerFieldValue from './ExplorerFieldValue.svelte';
  import MediaPoster from './MediaPoster.svelte';
  import type { CustomFieldDefinition, CustomFieldValue } from './custom-fields';
  import type { ExplorerField, ExplorerFieldContext, ExplorerFormatting } from './explorer';
  import { formatRatingNumber, resolveFieldFormatting } from './explorer-formatting';
  import type { EpisodeEntry, SeriesEntry, SeriesRollup } from './tv';

  let {
    row,
    isList,
    artwork,
    fit,
    radius,
    cardFields,
    formatCardField,
    formatting,
    fieldContextFor,
    customDefinitionForField,
    customValueFor,
    customOptionLabelsFor,
    pending = false,
    openGroup = false,
    trackedIds,
    rollups,
    seriesWithNonTvParts,
    displayStatus,
    itemStatus,
    partLabel,
    isEditableEntry,
    identifiableNext,
    openEditor,
    draftFor,
    completeSeries,
    onToggleGroup
  }: {
    row: ExplorerResultRow;
    isList: boolean;
    artwork: boolean;
    fit: 'cover' | 'contain';
    radius: number;
    cardFields?: readonly ExplorerField[];
    formatCardField?: (field: ExplorerField, item: LibraryEntry, grouped: boolean) => string;
    formatting?: ExplorerFormatting;
    fieldContextFor?: (entry: CatalogEntry, item: LibraryEntry | undefined) => ExplorerFieldContext;
    customDefinitionForField?: (fieldId: string) => CustomFieldDefinition | undefined;
    customValueFor?: (entryId: string, definitionId: string) => CustomFieldValue | undefined;
    customOptionLabelsFor?: (
      definition: CustomFieldDefinition
    ) => ReadonlyMap<string, string> | undefined;
    pending?: boolean;
    openGroup?: boolean;
    trackedIds: Pick<ReadonlySet<string>, 'has'>;
    rollups: ReadonlyMap<string, SeriesRollup>;
    seriesWithNonTvParts: ReadonlySet<string>;
    displayStatus: (item: LibraryEntry) => string;
    itemStatus: (item: LibraryEntry) => string;
    partLabel: (entry: CatalogEntry) => string;
    isEditableEntry: (entry: CatalogEntry) => boolean;
    identifiableNext: (series: SeriesEntry, next: EpisodeEntry) => boolean;
    openEditor: (item: LibraryEntry) => void;
    draftFor: (entry: CatalogEntry) => LibraryEntry;
    completeSeries: (series: SeriesEntry) => void;
    onToggleGroup: (rootId: string, open: boolean) => void;
  } = $props();

  const ratingFormat = $derived(resolveFieldFormatting(formatting, 'rating'));

  const root = $derived(row.root);
  const items = $derived(row.items);
  const expanded = $derived(Boolean(row.expanded));
  const expandedItem = $derived(items[0]);
  const trackedRoot = $derived(items.find((item) => item.entry.id === root.id));
  const hasTrackedChildren = $derived(
    !expanded &&
      !trackedRoot &&
      items.some((item) => item.entry.id !== root.id && trackedIds.has(item.entry.id))
  );
  const seriesTarget = $derived(trackedRoot ?? draftFor(root));
  const rootRollup = $derived(rollups.get(root.id));
  const completeSeriesTarget = $derived<SeriesEntry | null>(
    root.format === 'series' &&
      (trackedIds.has(root.id) || hasTrackedChildren) &&
      Boolean(rootRollup?.allWatched) &&
      rootRollup?.status !== 'completed'
      ? root
      : null
  );
  const isTvSeriesCard = $derived(root.format === 'series' && !seriesWithNonTvParts.has(root.id));
  const isSingleNonSeriesCard = $derived(
    items.length === 1 && items[0].entry.format === root.format && root.format !== 'series'
  );

  function rollupFor(item: LibraryEntry, grouped: boolean): SeriesRollup | undefined {
    if (item.entry.format !== 'series') return undefined;
    const rollup = rollups.get(item.entry.id);
    if (!rollup) return undefined;
    return grouped || trackedIds.has(item.entry.id) || rollup.watched > 0 ? rollup : undefined;
  }
</script>

{#snippet itemLabel(
  item: LibraryEntry,
  title: string,
  part: string,
  grouped: boolean,
  rollup: SeriesRollup | undefined
)}
  <div class="grow min-w-0">
    <h3 class={part ? 'wrap-anywhere' : 'truncate'}>{title}</h3>
    {#if cardFields !== undefined}
      {#if part}<p>{part}</p>{/if}
      {#if cardFields.length}
        <dl class="card-fields">
          {#each cardFields as field (field.id)}
            {const customDef = $derived(customDefinitionForField?.(field.id))}
            <div class="card-field-row">
              <dt>{field.label}</dt>
              <dd>
                {#if fieldContextFor}
                  <ExplorerFieldValue
                    {field}
                    context={fieldContextFor(item.entry, item)}
                    {formatting}
                    {customDef}
                    customValue={customDef
                      ? customValueFor?.(item.entry.id, customDef.id)
                      : undefined}
                    customOptionLabels={customDef ? customOptionLabelsFor?.(customDef) : undefined}
                    statusLabelOverride={field.id === 'status'
                      ? grouped
                        ? displayStatus(item)
                        : itemStatus(item)
                      : undefined}
                    rawStatusValue={field.id === 'status'
                      ? trackedIds.has(item.entry.id)
                        ? (rollups.get(item.entry.id)?.status ?? item.tracking.status)
                        : 'untracked'
                      : undefined}
                    compact
                    interactiveLinks={false}
                  />
                {:else}
                  {formatCardField?.(field, item, grouped) ?? '—'}
                {/if}
              </dd>
            </div>
          {/each}
        </dl>
      {/if}
    {:else}
      <p>
        {#if part}{part} ·
        {/if}
        {#if item.entry.format === 'series' && !seriesWithNonTvParts.has(item.entry.id)}TV ·
        {/if}{item.entry.year ? item.entry.year + ' · ' : ''}{grouped
          ? displayStatus(item)
          : itemStatus(item)}
      </p>
      {#if rollup && item.entry.format === 'series'}
        <p>
          {rollup.watched} / {rollup.total} episodes watched{rollup.complete
            ? ''
            : ' · Incomplete episode data'}
        </p>
        {#if (grouped || trackedIds.has(item.entry.id)) && rollup.next && identifiableNext(item.entry, rollup.next)}<p>
            Next: {partLabel(rollup.next)} · {rollup.next.title}
          </p>{/if}
      {/if}
    {/if}
  </div>
  {#if cardFields === undefined && trackedIds.has(item.entry.id) && (item.tracking.favourite || item.tracking.rating)}
    <Badge
      variant="secondary"
      class="marks h-auto gap-1.5 rounded-md border-border/50 px-1.75 py-1 text-xs font-medium text-foreground"
    >
      {#if item.tracking.favourite}<Heart
          size={15}
          fill="var(--destructive)"
          color="var(--destructive)"
          aria-hidden="true"
        />{/if}
      {#if item.tracking.rating}<Star
          size={14}
          color="var(--rating)"
          fill="var(--rating)"
          aria-hidden="true"
        />{ratingFormat.ratingStyle === 'numeric-5'
          ? formatRatingNumber(item.tracking.rating, 'numeric-5', {
              locale: ratingFormat.locale,
              precision: ratingFormat.decimalPrecision
            })
          : ratingFormat.ratingStyle === 'numeric-10'
            ? formatRatingNumber(item.tracking.rating, 'numeric-10', {
                locale: ratingFormat.locale,
                precision: ratingFormat.decimalPrecision
              })
            : item.tracking.rating}{/if}
    </Badge>
  {/if}
{/snippet}

{#snippet itemCard(item: LibraryEntry, grouped = false)}
  {#if isEditableEntry(item.entry)}
    <button type="button" class={isList ? 'row' : 'card'} onclick={() => openEditor(item)}>
      {#if artwork}<MediaPoster entry={item.entry} compact={isList} {fit} {radius} />{/if}
      {@render itemLabel(item, item.entry.title, '', grouped, rollupFor(item, grouped))}
    </button>
  {:else}
    <div class={isList ? 'row' : 'card'}>
      {#if artwork}<MediaPoster entry={item.entry} compact={isList} {fit} {radius} />{/if}
      {@render itemLabel(item, item.entry.title, '', grouped, rollupFor(item, grouped))}
    </div>
  {/if}
{/snippet}

{#if expanded && expandedItem}
  {#if row.groupHeading}<h2 class="group-title">{root.title}</h2>{/if}
  {#if isEditableEntry(expandedItem.entry)}
    <button
      type="button"
      class={isList ? 'row' : 'card'}
      aria-label={expandedItem.entry.id === root.id
        ? undefined
        : `${expandedItem.entry.title} · ${partLabel(expandedItem.entry)} · ${itemStatus(expandedItem)}`}
      onclick={() => {
        if (expandedItem) openEditor(expandedItem);
      }}
    >
      {#if artwork}<MediaPoster entry={expandedItem.entry} compact={isList} {fit} {radius} />{/if}
      {@render itemLabel(
        expandedItem,
        expandedItem.entry.title,
        expandedItem.entry.id === root.id ? '' : `${root.title} · ${partLabel(expandedItem.entry)}`,
        false,
        rollupFor(expandedItem, false)
      )}
    </button>
  {:else}
    <div class={isList ? 'row' : 'card'}>
      {#if artwork}<MediaPoster entry={expandedItem.entry} compact={isList} {fit} {radius} />{/if}
      {@render itemLabel(
        expandedItem,
        expandedItem.entry.title,
        expandedItem.entry.id === root.id ? '' : `${root.title} · ${partLabel(expandedItem.entry)}`,
        false,
        rollupFor(expandedItem, false)
      )}
    </div>
  {/if}
{:else if isTvSeriesCard}
  <div class="min-w-0">
    {@render itemCard(seriesTarget, hasTrackedChildren)}
    {#if completeSeriesTarget}
      <Button
        variant="secondary"
        class="mt-2 w-full"
        disabled={pending}
        aria-busy={pending}
        onclick={() => {
          if (completeSeriesTarget) completeSeries(completeSeriesTarget);
        }}
      >
        Mark series completed
      </Button>
    {/if}
  </div>
{:else if isSingleNonSeriesCard}
  {@render itemCard(items[0])}
{:else}
  <details
    class="group"
    open={openGroup}
    ontoggle={(event) => onToggleGroup(root.id, event.currentTarget.open)}
  >
    <summary>{root.title}</summary>
    {#each items as item (item.entry.id)}
      {#if isEditableEntry(item.entry)}
        <button type="button" class="row" onclick={() => openEditor(item)}>
          {@render itemLabel(
            item,
            item.entry.format !== root.format
              ? item.entry.title
              : root.format === 'season'
                ? 'Season'
                : 'Series',
            '',
            false,
            rollupFor(item, false)
          )}
        </button>
      {:else}
        <div class="row">
          {@render itemLabel(
            item,
            item.entry.format !== root.format
              ? item.entry.title
              : root.format === 'season'
                ? 'Season'
                : 'Series',
            '',
            false,
            rollupFor(item, false)
          )}
        </div>
      {/if}
    {/each}
  </details>
{/if}

<style>
  .card {
    display: block;
    width: 100%;
    text-align: left;
    min-width: 0;
    position: relative;
  }
  .card:hover,
  .card:focus-visible {
    z-index: 1;
  }
  .card:hover :global(.poster) {
    outline: 2px solid var(--primary);
  }
  .card h3 {
    margin: 12px 0 4px;
  }
  .card p,
  .row p {
    font-weight: 400;
    font-size: 13px;
    color: var(--muted-foreground);
  }
  .card-fields {
    margin: 4px 0 0;
    display: grid;
    gap: 2px;
    font-size: 12.5px;
    font-weight: 400;
    color: var(--muted-foreground);
  }
  .card-field-row {
    display: flex;
    gap: 6px;
    min-width: 0;
  }
  .card-field-row dt {
    flex-shrink: 0;
    color: var(--muted-foreground);
  }
  .card-field-row dt::after {
    content: ':';
  }
  .card-field-row dd {
    margin: 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--foreground);
  }
  .group {
    min-width: 0;
    align-self: start;
  }
  .group-title,
  .group summary {
    padding: 12px;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  .group summary {
    cursor: pointer;
  }
  .card :global(.marks) {
    position: absolute;
    top: 8px;
    right: 8px;
    background: var(--overlay);
    border-color: transparent;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 16px;
    text-align: left;
    width: 100%;
    padding: 12px;
    border-bottom: 1px solid var(--border);
  }
  button.row:hover {
    background: var(--secondary);
  }
  @media (max-width: 820px) {
    .row {
      gap: 8px;
      padding: 10px 2px;
    }
  }
</style>
