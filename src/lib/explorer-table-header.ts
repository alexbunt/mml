import type {
  ExplorerField,
  ExplorerFilterGroup,
  ExplorerFilterNode,
  ExplorerFilterPredicate,
  ExplorerGroupRule,
  ExplorerSortRule,
  TableColumnAlign,
  TableColumnOption,
  TableColumnPin,
  TableDensity,
  TableSettings
} from './explorer';

export const MIN_COLUMN_WIDTH = 60;
export const MAX_COLUMN_WIDTH = 800;
export const MAX_GROUP_RULES = 20;

export function clampColumnWidth(width: number, min: number): number {
  const floor = Math.max(MIN_COLUMN_WIDTH, min);
  return Math.round(Math.max(floor, Math.min(MAX_COLUMN_WIDTH, width)));
}

export function isGraphicalTableField(fieldId: string): boolean {
  return fieldId === 'favourite' || fieldId === 'rating';
}

export function defaultColumnWrap(fieldId: string): boolean {
  return fieldId === 'title';
}

export function defaultColumnTruncate(fieldId: string): boolean {
  return fieldId !== 'title';
}

export type ResolvedColumnPresentation = {
  label: string;
  defaultLabel: string;
  hasAlias: boolean;
  align: TableColumnAlign;
  wrap: boolean;
  truncate: boolean;
  pin: TableColumnPin | undefined;
  effectivePin: TableColumnPin | null;
  supportsTextFlow: boolean;
  canPin: boolean;
  canHide: boolean;
  customized: boolean;
};

export function resolveColumnPresentation(
  field: ExplorerField,
  option?: TableColumnOption
): ResolvedColumnPresentation {
  const defaultLabel = field.defaultLabel ?? field.label;
  const hasAlias = Boolean(field.defaultLabel && field.defaultLabel !== field.label);
  const supportsTextFlow = !isGraphicalTableField(field.id);
  const align: TableColumnAlign = option?.align ?? 'left';
  const wrap = supportsTextFlow ? (option?.wrap ?? defaultColumnWrap(field.id)) : false;
  const truncate = supportsTextFlow ? (option?.truncate ?? defaultColumnTruncate(field.id)) : false;
  const pin = field.id === 'title' ? undefined : option?.pin;
  const effectivePin: TableColumnPin | null = field.id === 'title' ? 'left' : (pin ?? null);
  return {
    label: field.label,
    defaultLabel,
    hasAlias,
    align,
    wrap,
    truncate,
    pin,
    effectivePin,
    supportsTextFlow,
    canPin: field.id !== 'title',
    canHide: field.id !== 'title',
    customized: Boolean(option && Object.keys(option).length > 0)
  };
}

export function normalizeTableColumnOption(
  fieldId: string,
  raw: Partial<Record<keyof TableColumnOption, unknown>> | undefined
): TableColumnOption | undefined {
  if (!raw) return undefined;
  const next: TableColumnOption = {};
  if (raw.align === 'center' || raw.align === 'right') {
    next.align = raw.align;
  }
  if (!isGraphicalTableField(fieldId)) {
    if (typeof raw.wrap === 'boolean' && raw.wrap !== defaultColumnWrap(fieldId)) {
      next.wrap = raw.wrap;
    }
    if (typeof raw.truncate === 'boolean' && raw.truncate !== defaultColumnTruncate(fieldId)) {
      next.truncate = raw.truncate;
    }
  }
  if (fieldId !== 'title' && (raw.pin === 'left' || raw.pin === 'right')) {
    next.pin = raw.pin;
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function normalizeTableSettings(settings: TableSettings): TableSettings {
  const next: TableSettings = {};
  if (settings.columns !== undefined) next.columns = settings.columns;
  if (settings.widths && Object.keys(settings.widths).length > 0) {
    next.widths = { ...settings.widths };
  }
  if (settings.density && settings.density !== 'comfortable') {
    next.density = settings.density;
  }
  if (settings.thumbnails === true) {
    next.thumbnails = true;
  }
  if (settings.columnOptions) {
    const normalizedOptions: Record<string, TableColumnOption> = {};
    for (const [fieldId, option] of Object.entries(settings.columnOptions)) {
      const normalized = normalizeTableColumnOption(fieldId, option);
      if (normalized) normalizedOptions[fieldId] = normalized;
    }
    if (Object.keys(normalizedOptions).length > 0) {
      next.columnOptions = normalizedOptions;
    }
  }
  return next;
}

export type ColumnOptionPatch = {
  align?: TableColumnAlign | undefined;
  wrap?: boolean | undefined;
  truncate?: boolean | undefined;
  pin?: TableColumnPin | undefined;
};

export function patchColumnOption(
  settings: TableSettings,
  fieldId: string,
  patch: ColumnOptionPatch
): TableSettings {
  const current = settings.columnOptions?.[fieldId] ?? {};
  const merged = { ...current, ...patch };
  const nextOptions = { ...(settings.columnOptions ?? {}) };
  const normalized = normalizeTableColumnOption(fieldId, merged);
  if (normalized) nextOptions[fieldId] = normalized;
  else delete nextOptions[fieldId];
  return normalizeTableSettings({ ...settings, columnOptions: nextOptions });
}

export function resetColumnCustomization(settings: TableSettings, fieldId: string): TableSettings {
  const nextWidths = settings.widths ? { ...settings.widths } : undefined;
  if (nextWidths) delete nextWidths[fieldId];
  const nextOptions = settings.columnOptions ? { ...settings.columnOptions } : undefined;
  if (nextOptions) delete nextOptions[fieldId];
  return normalizeTableSettings({
    ...settings,
    widths: nextWidths,
    columnOptions: nextOptions
  });
}

export function effectiveTableDensity(settings: TableSettings): TableDensity {
  return settings.density ?? 'comfortable';
}

export function orderPinnedTableFields(
  fields: readonly ExplorerField[],
  columnOptions?: TableSettings['columnOptions']
): ExplorerField[] {
  const left: ExplorerField[] = [];
  const center: ExplorerField[] = [];
  const right: ExplorerField[] = [];
  for (const field of fields) {
    if (field.id === 'title') {
      left.unshift(field);
    } else {
      const pin = columnOptions?.[field.id]?.pin;
      if (pin === 'left') left.push(field);
      else if (pin === 'right') right.push(field);
      else center.push(field);
    }
  }
  return [...left, ...center, ...right];
}

export type StickyColumnOffset = {
  side: TableColumnPin;
  offset: number;
  edge: boolean;
};

export function computeStickyOffsets(
  columns: readonly { id: string; effectivePin: TableColumnPin | null; width: number }[]
): Map<string, StickyColumnOffset> {
  const offsets = new Map<string, StickyColumnOffset>();
  const leftCols = columns.filter((col) => col.effectivePin === 'left');
  let leftAcc = 0;
  for (let i = 0; i < leftCols.length; i++) {
    const col = leftCols[i];
    offsets.set(col.id, {
      side: 'left',
      offset: Math.round(leftAcc),
      edge: i === leftCols.length - 1
    });
    leftAcc += col.width;
  }
  const rightCols = columns.filter((col) => col.effectivePin === 'right');
  let rightAcc = 0;
  for (let i = rightCols.length - 1; i >= 0; i--) {
    const col = rightCols[i];
    offsets.set(col.id, {
      side: 'right',
      offset: Math.round(rightAcc),
      edge: i === 0
    });
    rightAcc += col.width;
  }
  return offsets;
}

export function defaultSortDirection(field: ExplorerField): ExplorerSortRule['direction'] {
  return field.type === 'string' ? 'asc' : 'desc';
}

export function cycleHeaderSort(
  sorts: readonly ExplorerSortRule[],
  field: ExplorerField,
  multi: boolean
): ExplorerSortRule[] {
  if (!field.sortable) return [...sorts];
  const defaultDir = defaultSortDirection(field);
  const flippedDir: ExplorerSortRule['direction'] = defaultDir === 'asc' ? 'desc' : 'asc';
  const index = sorts.findIndex((rule) => rule.fieldId === field.id);

  if (!multi) {
    if (sorts.length === 1 && index === 0) {
      if (sorts[0].direction === defaultDir) {
        return [{ ...sorts[0], direction: flippedDir }];
      }
      return [];
    }
    return [{ fieldId: field.id, direction: defaultDir, missing: 'last' }];
  }

  if (index < 0) {
    return [...sorts, { fieldId: field.id, direction: defaultDir, missing: 'last' }];
  }
  if (sorts[index].direction === defaultDir) {
    return sorts.map((rule, i) => (i === index ? { ...rule, direction: flippedDir } : rule));
  }
  return sorts.filter((_, i) => i !== index);
}

function pinZoneOf(
  fieldId: string,
  columnOptions?: TableSettings['columnOptions']
): 'title' | 'left' | 'center' | 'right' {
  if (fieldId === 'title') return 'title';
  return columnOptions?.[fieldId]?.pin ?? 'center';
}

export function reorderTableColumn(
  columns: readonly string[],
  fromId: string,
  targetId: string,
  position: 'before' | 'after',
  hasTitle: boolean,
  columnOptions?: TableSettings['columnOptions']
): string[] | null {
  if (fromId === 'title' || fromId === targetId) return null;
  if (targetId === 'title' && position === 'before') return null;
  if (columnOptions && pinZoneOf(fromId, columnOptions) !== pinZoneOf(targetId, columnOptions)) {
    return null;
  }
  const rest = columns.filter((id) => id !== 'title');
  const normalized = hasTitle ? ['title', ...rest] : rest;
  const fromIndex = normalized.indexOf(fromId);
  if (fromIndex < 0) return null;
  const without = normalized.filter((id) => id !== fromId);
  const targetIndex = without.indexOf(targetId);
  if (targetIndex < 0) return null;
  const insertAt = position === 'before' ? targetIndex : targetIndex + 1;
  if (hasTitle && insertAt === 0) return null;
  const next = [...without.slice(0, insertAt), fromId, ...without.slice(insertAt)];
  if (next.length === normalized.length && next.every((id, i) => id === normalized[i])) {
    return null;
  }
  return next;
}

function measureUnwrappedTextWidth(el: HTMLElement, probeHost: HTMLSpanElement | null): number {
  const scrollWidth = el.scrollWidth;
  if (typeof getComputedStyle !== 'function' || !probeHost) return scrollWidth;
  const style = getComputedStyle(el);
  if (style.whiteSpace === 'nowrap') return scrollWidth;
  const text = el.textContent?.trim() ?? '';
  if (!text) return scrollWidth;
  probeHost.style.font = style.font;
  probeHost.style.fontSize = style.fontSize;
  probeHost.style.fontWeight = style.fontWeight;
  probeHost.style.fontFamily = style.fontFamily;
  probeHost.style.letterSpacing = style.letterSpacing;
  probeHost.style.textTransform = style.textTransform;
  probeHost.textContent = text;
  const measured = probeHost.getBoundingClientRect().width;
  return Math.max(scrollWidth, measured);
}

/** Measures visible header & cell content to compute a clamped "fit to contents" width. */
export function measureColumnFitWidth(
  viewport: HTMLElement | undefined,
  fieldId: string,
  baseMin: number,
  hasThumbnails = false
): number {
  if (!viewport) return clampColumnWidth(baseMin, baseMin);
  const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(fieldId) : fieldId;
  const th = viewport.querySelector<HTMLElement>(`th[data-col-id="${escaped}"]`);
  const cells = viewport.querySelectorAll<HTMLElement>(`td[data-field-id="${escaped}"]`);

  let probeHost: HTMLSpanElement | null = null;
  if (typeof document !== 'undefined' && document.body) {
    probeHost = document.createElement('span');
    probeHost.setAttribute('aria-hidden', 'true');
    probeHost.style.position = 'fixed';
    probeHost.style.top = '-9999px';
    probeHost.style.left = '-9999px';
    probeHost.style.visibility = 'hidden';
    probeHost.style.whiteSpace = 'nowrap';
    probeHost.style.pointerEvents = 'none';
    document.body.appendChild(probeHost);
  }

  let maxWidth = baseMin;
  try {
    if (th) {
      const labelEl = th.querySelector<HTMLElement>('.th-label-text, .th-label');
      if (labelEl) {
        const textWidth = measureUnwrappedTextWidth(labelEl, probeHost);
        let paddingX = 22;
        if (typeof getComputedStyle === 'function') {
          const thStyle = getComputedStyle(th);
          const pl = Number.parseFloat(thStyle.paddingLeft);
          const pr = Number.parseFloat(thStyle.paddingRight);
          if (Number.isFinite(pl) && Number.isFinite(pr) && pl + pr > 0) {
            paddingX = pl + pr;
          }
        }
        // Only account for always-visible header adornments; the three-dot menu overlays on hover.
        const sortExtra = th.querySelector('.th-sort.active') ? 22 : 0;
        const pinExtra = th.querySelector('.th-pin-icon') ? 16 : 0;
        const groupExtra = th.querySelector('.th-group-icon') ? 16 : 0;
        const filterDotExtra = th.querySelector('.th-filter-dot') ? 10 : 0;
        maxWidth = Math.max(
          maxWidth,
          textWidth + paddingX + sortExtra + pinExtra + groupExtra + filterDotExtra + 4
        );
      }
    }

    for (const td of cells) {
      let paddingX = 24;
      if (typeof getComputedStyle === 'function') {
        const tdStyle = getComputedStyle(td);
        const pl = Number.parseFloat(tdStyle.paddingLeft);
        const pr = Number.parseFloat(tdStyle.paddingRight);
        if (Number.isFinite(pl) && Number.isFinite(pr) && pl + pr > 0) {
          paddingX = pl + pr;
        }
      }

      if (fieldId === 'rating') {
        const stars = td.querySelector<HTMLElement>('.table-stars');
        if (stars) {
          const starsW = Math.max(stars.scrollWidth, stars.getBoundingClientRect().width);
          maxWidth = Math.max(maxWidth, starsW + paddingX + 8);
          continue;
        }
      }

      if (fieldId === 'favourite') {
        const heart = td.querySelector<HTMLElement>('.heart-toggle');
        if (heart) {
          const heartW = Math.max(heart.offsetWidth, heart.getBoundingClientRect().width);
          maxWidth = Math.max(maxWidth, heartW + paddingX + 12);
          continue;
        }
      }

      if (
        fieldId === 'tag' ||
        [
          'catalog.classifications',
          'catalog.companies',
          'catalog.people',
          'catalog.franchises'
        ].includes(fieldId) ||
        fieldId.startsWith('custom.')
      ) {
        const chips = td.querySelectorAll<HTMLElement>('[data-tag-chip], .tag-chip');
        if (chips.length > 0) {
          let total = 0;
          for (const chip of chips) {
            total += Math.max(chip.scrollWidth, chip.getBoundingClientRect().width);
          }
          total += (chips.length - 1) * 4 + paddingX + 20;
          maxWidth = Math.max(maxWidth, total);
          continue;
        }
      }

      if (fieldId === 'title') {
        const thumbEl = hasThumbnails ? td.querySelector<HTMLElement>('.table-thumb') : null;
        const thumbExtra = hasThumbnails
          ? (thumbEl ? Math.max(thumbEl.offsetWidth, thumbEl.getBoundingClientRect().width) : 32) +
            10
          : 0;
        const titleEl = td.querySelector<HTMLElement>('.table-title-text, summary');
        const textW = titleEl ? measureUnwrappedTextWidth(titleEl, probeHost) : td.scrollWidth;
        maxWidth = Math.max(maxWidth, textW + thumbExtra + paddingX + 12);
        continue;
      }

      const valueEl = td.querySelector<HTMLElement>('.cell-value, .inline-cell');
      if (valueEl) {
        const textW = measureUnwrappedTextWidth(valueEl, probeHost);
        const isButton = Boolean(td.querySelector('.inline-cell'));
        maxWidth = Math.max(maxWidth, textW + paddingX + (isButton ? 20 : 8));
      } else {
        maxWidth = Math.max(maxWidth, td.scrollWidth + 8);
      }
    }
  } finally {
    probeHost?.remove();
  }

  return clampColumnWidth(Math.ceil(maxWidth), baseMin);
}

export function hasColumnFilter(node: ExplorerFilterNode, fieldId: string): boolean {
  if (node.kind === 'predicate') return node.fieldId === fieldId;
  return node.children.some((child) => hasColumnFilter(child, fieldId));
}

export function inspectColumnFilter(
  filter: ExplorerFilterGroup,
  fieldId: string
): {
  predicate: ExplorerFilterPredicate | null;
  hasAny: boolean;
  hasComplex: boolean;
} {
  const hasAny = hasColumnFilter(filter, fieldId);
  if (filter.op !== 'all') {
    return { predicate: null, hasAny, hasComplex: hasAny };
  }
  const topLevel = filter.children.filter(
    (child): child is ExplorerFilterPredicate =>
      child.kind === 'predicate' && child.fieldId === fieldId
  );
  const nestedHas = filter.children.some(
    (child) => child.kind === 'group' && hasColumnFilter(child, fieldId)
  );
  return {
    predicate: topLevel[0] ?? null,
    hasAny,
    hasComplex: nestedHas || topLevel.length > 1
  };
}

export function upsertColumnFilter(
  filter: ExplorerFilterGroup,
  predicate: ExplorerFilterPredicate
): ExplorerFilterGroup {
  if (filter.op !== 'all') {
    return { kind: 'group', op: 'all', children: [filter, predicate] };
  }
  const existingIndex = filter.children.findIndex(
    (child) => child.kind === 'predicate' && child.fieldId === predicate.fieldId
  );
  if (existingIndex >= 0) {
    return {
      ...filter,
      children: filter.children.map((child, i) => (i === existingIndex ? predicate : child))
    };
  }
  return { ...filter, children: [...filter.children, predicate] };
}

export function clearColumnFilter(
  filter: ExplorerFilterGroup,
  fieldId: string
): ExplorerFilterGroup {
  if (filter.op !== 'all') return filter;
  return {
    ...filter,
    children: filter.children.filter(
      (child) => !(child.kind === 'predicate' && child.fieldId === fieldId)
    )
  };
}

export type ColumnGroupBucketValue = 'exact' | 'initial' | 'year' | 'month' | 'decade' | 'width';
export type ColumnGroupBucketOption = { value: ColumnGroupBucketValue; label: string };

export function defaultColumnGroupRule(field: ExplorerField): ExplorerGroupRule {
  return {
    fieldId: field.id,
    direction: 'asc',
    ...(field.id === 'title' ? { bucket: 'initial' as const } : {})
  };
}

export function compatibleGroupBuckets(field: ExplorerField): ColumnGroupBucketOption[] {
  const options: ColumnGroupBucketOption[] = [{ value: 'exact', label: 'Exact values' }];
  if (field.type === 'string') {
    options.push({ value: 'initial', label: 'Initial' });
  }
  if (field.type === 'date') {
    options.push({ value: 'year', label: 'Year' }, { value: 'month', label: 'Month' });
  }
  if (field.type === 'date' || field.type === 'number') {
    options.push({ value: 'decade', label: 'Decade' });
  }
  if (field.type === 'number') {
    options.push({ value: 'width', label: 'Numeric bands' });
  }
  return options;
}

export function applyGroupBucket(
  rule: ExplorerGroupRule,
  bucketValue: ColumnGroupBucketValue,
  currentWidth = 10
): ExplorerGroupRule {
  const base: ExplorerGroupRule = { fieldId: rule.fieldId, direction: rule.direction };
  if (bucketValue === 'width') {
    return {
      ...base,
      width: Number.isFinite(currentWidth) && currentWidth > 0 ? currentWidth : 10
    };
  }
  if (bucketValue === 'exact') return base;
  return { ...base, bucket: bucketValue };
}

export function setColumnGroup(field: ExplorerField): ExplorerGroupRule[] {
  return [defaultColumnGroupRule(field)];
}

export function addColumnSubgroup(
  groups: readonly ExplorerGroupRule[],
  field: ExplorerField
): ExplorerGroupRule[] {
  if (groups.some((rule) => rule.fieldId === field.id) || groups.length >= MAX_GROUP_RULES) {
    return [...groups];
  }
  return [...groups, defaultColumnGroupRule(field)];
}

export function updateColumnGroup(
  groups: readonly ExplorerGroupRule[],
  next: ExplorerGroupRule
): ExplorerGroupRule[] {
  const index = groups.findIndex((rule) => rule.fieldId === next.fieldId);
  if (index < 0) return [...groups];
  return groups.map((rule, i) => (i === index ? next : rule));
}

export function removeColumnGroup(
  groups: readonly ExplorerGroupRule[],
  fieldId: string
): ExplorerGroupRule[] {
  return groups.filter((rule) => rule.fieldId !== fieldId);
}
