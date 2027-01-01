import type { CatalogEntry } from './catalog';
import type { CustomFieldDefinition } from './custom-fields';
import type {
  ArrayStyle,
  BooleanStyle,
  ChipOverflow,
  ChipStyle,
  CurrencyStyle,
  DateStyle,
  DurationStyle,
  EmptyStyle,
  ExplorerField,
  ExplorerFieldContext,
  ExplorerFormatting,
  FieldFormattingOverride,
  FormatStyle,
  LongTextStyle,
  PillStyle,
  ProgressStyle,
  RatingStarStep,
  RatingStyle,
  ReferenceStyle,
  TableEditTrigger
} from './explorer';
import { formatCurrencyValue } from './iso-currency';
import { progressBound, type LibraryEntry } from './tracking';
import { tmdbSeriesId, type CatalogIndex } from './tv';

export type ResolvedFieldFormatting = {
  locale: string;
  ratingStyle: RatingStyle;
  ratingStarStep: RatingStarStep;
  dateStyle: DateStyle;
  progressStyle: ProgressStyle;
  progressShowBound: boolean;
  durationStyle: DurationStyle;
  emptyStyle: EmptyStyle;
  decimalPrecision: number | null;
  numberGrouping: boolean;
  tabularNumbers: boolean;
  showUnits: boolean;
  currencyStyle: CurrencyStyle;
  currencyTrimZeros: boolean;
  chipStyle: ChipStyle;
  chipOverflow: ChipOverflow;
  chipLimit: number;
  pillStyle: PillStyle;
  formatStyle: FormatStyle;
  booleanStyle: BooleanStyle;
  arrayStyle: ArrayStyle;
  longTextStyle: LongTextStyle;
  referenceStyle: ReferenceStyle;
};

export type ResolvedExplorerFormatting = ResolvedFieldFormatting & {
  editTrigger: TableEditTrigger;
  fields: Readonly<Record<string, FieldFormattingOverride>>;
};

export const DEFAULT_EXPLORER_FORMATTING: ResolvedExplorerFormatting = {
  locale: '',
  ratingStyle: 'stars',
  ratingStarStep: 'half',
  dateStyle: 'short',
  progressStyle: 'text',
  progressShowBound: false,
  durationStyle: 'minutes',
  emptyStyle: 'dash',
  decimalPrecision: null,
  numberGrouping: false,
  tabularNumbers: true,
  showUnits: true,
  currencyStyle: 'symbol',
  currencyTrimZeros: false,
  chipStyle: 'color',
  chipOverflow: 'wrap',
  chipLimit: 3,
  pillStyle: 'badge',
  formatStyle: 'label',
  booleanStyle: 'checkbox',
  arrayStyle: 'all',
  longTextStyle: 'preview',
  referenceStyle: 'badge',
  editTrigger: 'click',
  fields: {}
};

export const COMMON_LOCALE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Browser default' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'de-DE', label: 'Deutsch (DE)' },
  { value: 'fr-FR', label: 'Français (FR)' },
  { value: 'es-ES', label: 'Español (ES)' },
  { value: 'ja-JP', label: '日本語 (JP)' }
];

const FIELD_OVERRIDE_KEYS: readonly (keyof FieldFormattingOverride)[] = [
  'ratingStyle',
  'ratingStarStep',
  'dateStyle',
  'progressStyle',
  'progressShowBound',
  'durationStyle',
  'emptyStyle',
  'decimalPrecision',
  'numberGrouping',
  'tabularNumbers',
  'showUnits',
  'currencyStyle',
  'currencyTrimZeros',
  'chipStyle',
  'chipOverflow',
  'chipLimit',
  'pillStyle',
  'formatStyle',
  'booleanStyle',
  'arrayStyle',
  'longTextStyle',
  'referenceStyle'
];

export function resolveExplorerFormatting(
  formatting?: ExplorerFormatting
): ResolvedExplorerFormatting {
  if (!formatting) return DEFAULT_EXPLORER_FORMATTING;
  return {
    locale: formatting.locale ?? DEFAULT_EXPLORER_FORMATTING.locale,
    ratingStyle: formatting.ratingStyle ?? DEFAULT_EXPLORER_FORMATTING.ratingStyle,
    ratingStarStep: formatting.ratingStarStep ?? DEFAULT_EXPLORER_FORMATTING.ratingStarStep,
    dateStyle: formatting.dateStyle ?? DEFAULT_EXPLORER_FORMATTING.dateStyle,
    progressStyle: formatting.progressStyle ?? DEFAULT_EXPLORER_FORMATTING.progressStyle,
    progressShowBound:
      formatting.progressShowBound ?? DEFAULT_EXPLORER_FORMATTING.progressShowBound,
    durationStyle: formatting.durationStyle ?? DEFAULT_EXPLORER_FORMATTING.durationStyle,
    emptyStyle: formatting.emptyStyle ?? DEFAULT_EXPLORER_FORMATTING.emptyStyle,
    decimalPrecision:
      formatting.decimalPrecision !== undefined
        ? formatting.decimalPrecision
        : DEFAULT_EXPLORER_FORMATTING.decimalPrecision,
    numberGrouping: formatting.numberGrouping ?? DEFAULT_EXPLORER_FORMATTING.numberGrouping,
    tabularNumbers: formatting.tabularNumbers ?? DEFAULT_EXPLORER_FORMATTING.tabularNumbers,
    showUnits: formatting.showUnits ?? DEFAULT_EXPLORER_FORMATTING.showUnits,
    currencyStyle: formatting.currencyStyle ?? DEFAULT_EXPLORER_FORMATTING.currencyStyle,
    currencyTrimZeros:
      formatting.currencyTrimZeros ?? DEFAULT_EXPLORER_FORMATTING.currencyTrimZeros,
    chipStyle: formatting.chipStyle ?? DEFAULT_EXPLORER_FORMATTING.chipStyle,
    chipOverflow: formatting.chipOverflow ?? DEFAULT_EXPLORER_FORMATTING.chipOverflow,
    chipLimit: formatting.chipLimit ?? DEFAULT_EXPLORER_FORMATTING.chipLimit,
    pillStyle: formatting.pillStyle ?? DEFAULT_EXPLORER_FORMATTING.pillStyle,
    formatStyle: formatting.formatStyle ?? DEFAULT_EXPLORER_FORMATTING.formatStyle,
    booleanStyle: formatting.booleanStyle ?? DEFAULT_EXPLORER_FORMATTING.booleanStyle,
    arrayStyle: formatting.arrayStyle ?? DEFAULT_EXPLORER_FORMATTING.arrayStyle,
    longTextStyle: formatting.longTextStyle ?? DEFAULT_EXPLORER_FORMATTING.longTextStyle,
    referenceStyle: formatting.referenceStyle ?? DEFAULT_EXPLORER_FORMATTING.referenceStyle,
    editTrigger: formatting.editTrigger ?? DEFAULT_EXPLORER_FORMATTING.editTrigger,
    fields: formatting.fields ?? DEFAULT_EXPLORER_FORMATTING.fields
  };
}

export function isYearLikeField(fieldId: string): boolean {
  return fieldId === 'catalog.year' || fieldId === 'catalog.metadata.number';
}

export function resolveFieldFormatting(
  formatting: ExplorerFormatting | undefined,
  fieldId: string
): ResolvedFieldFormatting {
  const base = resolveExplorerFormatting(formatting);
  const override = formatting?.fields?.[fieldId];
  const chipOverflow =
    override?.chipOverflow ??
    formatting?.chipOverflow ??
    (fieldId === 'catalog.people' ? 'cap' : base.chipOverflow);
  const defaultBooleanStyle: BooleanStyle =
    fieldId === 'favourite' && override?.booleanStyle === undefined
      ? 'icon'
      : (override?.booleanStyle ?? base.booleanStyle);
  const defaultGrouping =
    isYearLikeField(fieldId) && override?.numberGrouping === undefined
      ? false
      : (override?.numberGrouping ?? base.numberGrouping);
  if (!override) {
    return {
      ...base,
      chipOverflow,
      booleanStyle: defaultBooleanStyle,
      numberGrouping: defaultGrouping
    };
  }
  return {
    locale: base.locale,
    ratingStyle: override.ratingStyle ?? base.ratingStyle,
    ratingStarStep: override.ratingStarStep ?? base.ratingStarStep,
    dateStyle: override.dateStyle ?? base.dateStyle,
    progressStyle: override.progressStyle ?? base.progressStyle,
    progressShowBound: override.progressShowBound ?? base.progressShowBound,
    durationStyle: override.durationStyle ?? base.durationStyle,
    emptyStyle: override.emptyStyle ?? base.emptyStyle,
    decimalPrecision:
      override.decimalPrecision !== undefined ? override.decimalPrecision : base.decimalPrecision,
    numberGrouping: defaultGrouping,
    tabularNumbers: override.tabularNumbers ?? base.tabularNumbers,
    showUnits: override.showUnits ?? base.showUnits,
    currencyStyle: override.currencyStyle ?? base.currencyStyle,
    currencyTrimZeros: override.currencyTrimZeros ?? base.currencyTrimZeros,
    chipStyle: override.chipStyle ?? base.chipStyle,
    chipOverflow,
    chipLimit: override.chipLimit ?? base.chipLimit,
    pillStyle: override.pillStyle ?? base.pillStyle,
    formatStyle: override.formatStyle ?? base.formatStyle,
    booleanStyle: defaultBooleanStyle,
    arrayStyle: override.arrayStyle ?? base.arrayStyle,
    longTextStyle: override.longTextStyle ?? base.longTextStyle,
    referenceStyle: override.referenceStyle ?? base.referenceStyle
  };
}

export function normalizeFieldFormattingOverride(
  raw: Partial<FieldFormattingOverride> | undefined
): FieldFormattingOverride | undefined {
  if (!raw) return undefined;
  const next: FieldFormattingOverride = {};
  for (const key of FIELD_OVERRIDE_KEYS) {
    const value = raw[key];
    if (value !== undefined) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function normalizeExplorerFormatting(
  raw: ExplorerFormatting | undefined,
  base: ResolvedExplorerFormatting = DEFAULT_EXPLORER_FORMATTING
): ExplorerFormatting | undefined {
  if (!raw) return undefined;
  const next: ExplorerFormatting = {};
  if (raw.locale !== undefined) {
    const trimmed = raw.locale.trim();
    if (trimmed !== base.locale) next.locale = trimmed;
  }
  if (raw.editTrigger !== undefined && raw.editTrigger !== base.editTrigger) {
    next.editTrigger = raw.editTrigger;
  }
  for (const key of FIELD_OVERRIDE_KEYS) {
    const value = raw[key];
    if (value !== undefined && value !== base[key]) {
      (next as Record<string, unknown>)[key] = value;
    }
  }
  if (raw.fields) {
    const normalizedFields: Record<string, FieldFormattingOverride> = {};
    for (const [fieldId, override] of Object.entries(raw.fields)) {
      const cleaned = normalizeFieldFormattingOverride(override);
      if (cleaned) normalizedFields[fieldId] = cleaned;
    }
    if (Object.keys(normalizedFields).length > 0) {
      next.fields = normalizedFields;
    }
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

export function patchExplorerFormatting(
  current: ExplorerFormatting | undefined,
  patch: Partial<ExplorerFormatting>
): ExplorerFormatting | undefined {
  return normalizeExplorerFormatting({ ...(current ?? {}), ...patch });
}

export function patchFieldFormatting(
  current: ExplorerFormatting | undefined,
  fieldId: string,
  patch: Partial<FieldFormattingOverride>
): ExplorerFormatting | undefined {
  const existing = current?.fields?.[fieldId] ?? {};
  const merged = { ...existing, ...patch };
  const nextFields = { ...(current?.fields ?? {}) };
  const cleaned = normalizeFieldFormattingOverride(merged);
  if (cleaned) nextFields[fieldId] = cleaned;
  else delete nextFields[fieldId];
  return normalizeExplorerFormatting({ ...(current ?? {}), fields: nextFields });
}

export function resetFieldFormatting(
  current: ExplorerFormatting | undefined,
  fieldId: string
): ExplorerFormatting | undefined {
  if (!current?.fields || !(fieldId in current.fields)) return current;
  const nextFields = { ...current.fields };
  delete nextFields[fieldId];
  return normalizeExplorerFormatting({ ...current, fields: nextFields });
}

export function mergeExplorerFormatting(
  siteDefaults: ExplorerFormatting | undefined,
  explorerOverride: ExplorerFormatting | undefined
): ExplorerFormatting | undefined {
  if (!siteDefaults && !explorerOverride) return undefined;
  if (!siteDefaults) return explorerOverride;
  if (!explorerOverride) return siteDefaults;
  const mergedFields: Record<string, FieldFormattingOverride> = {
    ...(siteDefaults.fields ?? {})
  };
  if (explorerOverride.fields) {
    for (const [fieldId, override] of Object.entries(explorerOverride.fields)) {
      const base = mergedFields[fieldId];
      mergedFields[fieldId] = base ? { ...base, ...override } : override;
    }
  }
  return normalizeExplorerFormatting({
    ...siteDefaults,
    ...explorerOverride,
    ...(Object.keys(mergedFields).length > 0 ? { fields: mergedFields } : {})
  });
}

export type FieldFormatKind =
  | 'rating'
  | 'date'
  | 'progress'
  | 'duration'
  | 'currency'
  | 'chip'
  | 'pill'
  | 'format'
  | 'boolean'
  | 'history-array'
  | 'long-text'
  | 'reference'
  | 'number'
  | 'text';

export function classifyFieldFormat(
  field: Pick<ExplorerField, 'id' | 'type' | 'currency' | 'unit'>,
  customDef?: CustomFieldDefinition
): FieldFormatKind {
  if (field.id === 'rating') return 'rating';
  if (field.id === 'status' || field.id === 'priority') return 'pill';
  if (field.id === 'format') return 'format';
  if (
    field.id === 'tag' ||
    [
      'catalog.classifications',
      'catalog.companies',
      'catalog.people',
      'catalog.franchises'
    ].includes(field.id)
  )
    return 'chip';
  if (field.id === 'catalog.references.externalId') return 'reference';
  if (field.id === 'tracking.review' || field.id === 'catalog.overview') return 'long-text';
  if (field.id === 'tracking.history.started' || field.id === 'tracking.history.finished') {
    return 'history-array';
  }
  if (
    field.id === 'completion' ||
    field.id === 'tracking.progress.minutes' ||
    field.id === 'tracking.progress.pages' ||
    field.id === 'tracking.progress.percentage'
  ) {
    return 'progress';
  }
  if (field.id === 'catalog.metadata.runtime' || field.id === 'catalog.editions.runtime') {
    return 'duration';
  }
  if (customDef) {
    if (customDef.type === 'currency') return 'currency';
    if (customDef.type === 'checkbox') return 'boolean';
    if (customDef.type === 'date') return 'date';
    if (customDef.type === 'number') return 'number';
    if (customDef.type === 'long-text') return 'long-text';
    if (customDef.type === 'single-choice' || customDef.type === 'multiple-choice') return 'chip';
  }
  if (field.currency) return 'currency';
  if (field.type === 'boolean') return 'boolean';
  if (field.type === 'date') return 'date';
  if (field.type === 'number') return 'number';
  return 'text';
}

export function formatEmptyValue(kind: 'empty' | 'inapplicable', style: EmptyStyle): string {
  if (style === 'blank') return '';
  if (style === 'label') return kind === 'inapplicable' ? 'Inapplicable' : 'Unset';
  return '—';
}

export function formatNumberValue(
  value: number,
  options: {
    locale?: string;
    grouping?: boolean;
    precision?: number | null;
    unit?: string;
    showUnits?: boolean;
  } = {}
): string {
  const { locale = '', grouping = false, precision = null, unit = '', showUnits = true } = options;
  let formatted: string;
  try {
    const nfOpts: Intl.NumberFormatOptions = { useGrouping: grouping };
    if (precision !== null) {
      nfOpts.minimumFractionDigits = precision;
      nfOpts.maximumFractionDigits = precision;
    }
    formatted = new Intl.NumberFormat(locale || undefined, nfOpts).format(value);
  } catch {
    formatted = precision !== null ? value.toFixed(precision) : String(value);
  }
  return showUnits && unit ? `${formatted}${unit}` : formatted;
}

export function formatDurationMinutes(
  minutes: number,
  style: DurationStyle,
  options: { locale?: string; grouping?: boolean; showUnits?: boolean } = {}
): string {
  const safe = Math.max(0, Math.round(minutes));
  if (style === 'clock') {
    const hours = Math.floor(safe / 60);
    const mins = safe % 60;
    return `${hours}:${String(mins).padStart(2, '0')}`;
  }
  if (style === 'hours-minutes') {
    const hours = Math.floor(safe / 60);
    const mins = safe % 60;
    if (hours === 0) return `${mins}m`;
    if (mins === 0) return `${hours}h`;
    return `${hours}h ${mins}m`;
  }
  return formatNumberValue(safe, {
    locale: options.locale,
    grouping: options.grouping ?? false,
    precision: 0,
    unit: ' min',
    showUnits: options.showUnits ?? true
  });
}

export function formatRatingNumber(
  rating: number,
  style: RatingStyle,
  options: { locale?: string; precision?: number | null } = {}
): string {
  const isFive = style === 'numeric-5';
  const scaled = isFive ? rating / 2 : rating;
  const max = isFive ? 5 : 10;
  let numStr: string;
  try {
    const nfOpts: Intl.NumberFormatOptions =
      options.precision !== null && options.precision !== undefined
        ? {
            minimumFractionDigits: options.precision,
            maximumFractionDigits: options.precision,
            useGrouping: false
          }
        : {
            minimumFractionDigits: Number.isInteger(scaled) ? 0 : 1,
            maximumFractionDigits: 2,
            useGrouping: false
          };
    numStr = new Intl.NumberFormat(options.locale || undefined, nfOpts).format(scaled);
  } catch {
    numStr = String(scaled);
  }
  if (style === 'badge') return numStr;
  return `${numStr}/${max}`;
}

export function snapRatingForStars(rating: number | null, step: RatingStarStep): number | null {
  if (rating === null) return null;
  if (step === 'quarter') return Math.max(1, Math.min(10, Math.round(rating * 2) / 2));
  return Math.max(1, Math.min(10, Math.round(rating)));
}

function parseDateSafe(raw: string): { date: Date; calendarOnly: boolean } | null {
  const cal = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (cal) {
    const year = Number(cal[1]);
    const month = Number(cal[2]) - 1;
    const day = Number(cal[3]);
    const date = new Date(year, month, day);
    if (!Number.isNaN(date.getTime())) return { date, calendarOnly: true };
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return { date, calendarOnly: false };
}

export function formatDateValue(
  raw: string,
  style: DateStyle,
  locale = '',
  now: Date = new Date()
): string {
  if (style === 'iso') {
    const cal = /^(\d{4}-\d{2}-\d{2})/.exec(raw);
    return cal ? cal[1] : raw;
  }
  const parsed = parseDateSafe(raw);
  if (!parsed) return raw;
  const { date, calendarOnly } = parsed;
  const loc = locale || undefined;

  if (style === 'relative') {
    try {
      const rtf = new Intl.RelativeTimeFormat(loc, { numeric: 'auto', style: 'narrow' });
      const ms = calendarOnly
        ? new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
          new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        : date.getTime() - now.getTime();
      const absSec = Math.abs(ms) / 1000;
      if (!calendarOnly && absSec < 60) return rtf.format(0, 'second');
      if (!calendarOnly && absSec < 3600) return rtf.format(Math.round(ms / 60_000), 'minute');
      if (!calendarOnly && absSec < 86_400) return rtf.format(Math.round(ms / 3_600_000), 'hour');
      const days = Math.round(ms / 86_400_000);
      if (Math.abs(days) < 30) return rtf.format(days, 'day');
      const months = Math.round(days / 30);
      if (Math.abs(months) < 12) return rtf.format(months, 'month');
      return rtf.format(Math.round(days / 365), 'year');
    } catch {
      // Fallback below.
    }
  }

  try {
    if (style === 'short') {
      const sameYear = date.getFullYear() === now.getFullYear();
      return new Intl.DateTimeFormat(
        loc,
        sameYear
          ? { month: 'short', day: 'numeric' }
          : { month: 'short', day: 'numeric', year: 'numeric' }
      ).format(date);
    }
    return new Intl.DateTimeFormat(loc, { dateStyle: 'medium' }).format(date);
  } catch {
    return raw;
  }
}

export function formatDateArray(
  values: readonly string[],
  options: {
    dateStyle: DateStyle;
    arrayStyle: ArrayStyle;
    locale?: string;
    now?: Date;
  }
): string {
  const valid = values.filter(Boolean);
  if (!valid.length) return '';
  const { dateStyle, arrayStyle, locale = '', now = new Date() } = options;
  if (arrayStyle === 'count') {
    return `${valid.length} ${valid.length === 1 ? 'date' : 'dates'}`;
  }
  const sorted = [...valid].sort();
  if (arrayStyle === 'latest') {
    const latest = formatDateValue(sorted[sorted.length - 1], dateStyle, locale, now);
    return valid.length > 1 ? `${latest} (+${valid.length - 1})` : latest;
  }
  if (arrayStyle === 'range') {
    const first = formatDateValue(sorted[0], dateStyle, locale, now);
    const last = formatDateValue(sorted[sorted.length - 1], dateStyle, locale, now);
    return first === last ? first : `${first} – ${last}`;
  }
  return valid.map((val) => formatDateValue(val, dateStyle, locale, now)).join(', ');
}

export type ProgressPresentation = {
  text: string;
  percent: number | null;
  current: number | null;
  bound: number | null;
  unit: 'minutes' | 'pages' | 'percentage' | 'episodes';
  inapplicable: boolean;
};

export function resolveProgressPresentation(
  fieldId: string,
  context: ExplorerFieldContext,
  opts: ResolvedFieldFormatting
): ProgressPresentation {
  const { entry, tracking, rollups } = context;
  if (fieldId === 'completion') {
    const isSeries =
      entry.format === 'series' && !context.catalogIndex?.seriesWithNonTvParts.has(entry.id);
    if (isSeries) {
      const rollup = rollups.get(entry.id);
      const watched = rollup?.watched ?? 0;
      const total = rollup?.total ?? 0;
      const pct =
        tracking?.status === 'completed'
          ? 100
          : total > 0 && (tracking !== null || watched > 0)
            ? Math.min(100, Math.round((watched / total) * 100))
            : tracking?.progress.format === 'series'
              ? tracking.progress.percentage
              : null;
      if (pct === null) {
        return {
          text: '',
          percent: null,
          current: null,
          bound: total || null,
          unit: 'episodes',
          inapplicable: false
        };
      }
      const pctStr = formatNumberValue(pct, {
        locale: opts.locale,
        precision: opts.decimalPrecision,
        unit: '%',
        showUnits: true
      });
      const text =
        opts.progressShowBound && total > 0
          ? `${watched}/${total} eps (${pctStr})`
          : opts.progressStyle === 'percentage'
            ? pctStr
            : total > 0 && opts.progressStyle === 'bar-text'
              ? `${watched}/${total} eps`
              : pctStr;
      return {
        text,
        percent: pct,
        current: watched,
        bound: total || null,
        unit: 'episodes',
        inapplicable: false
      };
    }
    if (!tracking) {
      return {
        text: '',
        percent: null,
        current: null,
        bound: null,
        unit: 'percentage',
        inapplicable: false
      };
    }
    const bound = progressBound(entry);
    let pct: number | null = null;
    if (tracking.status === 'completed') pct = 100;
    else if ('percentage' in tracking.progress) pct = tracking.progress.percentage;
    else if ('minutes' in tracking.progress) {
      pct =
        bound && bound > 0
          ? Math.min(100, Math.round((tracking.progress.minutes / bound) * 100))
          : tracking.progress.minutes === 0
            ? 0
            : null;
    } else if ('pages' in tracking.progress) {
      pct =
        bound && bound > 0
          ? Math.min(100, Math.round((tracking.progress.pages / bound) * 100))
          : tracking.progress.pages === 0
            ? 0
            : null;
    }
    if (pct === null) {
      return {
        text: '',
        percent: null,
        current: null,
        bound,
        unit: 'percentage',
        inapplicable: false
      };
    }
    const text = formatNumberValue(pct, {
      locale: opts.locale,
      precision: opts.decimalPrecision,
      unit: '%',
      showUnits: true
    });
    return {
      text,
      percent: pct,
      current: pct,
      bound: 100,
      unit: 'percentage',
      inapplicable: false
    };
  }

  if (fieldId === 'tracking.progress.minutes') {
    const applies = entry.format === 'movie' || entry.format === 'episode';
    if (!applies) {
      return {
        text: '',
        percent: null,
        current: null,
        bound: null,
        unit: 'minutes',
        inapplicable: true
      };
    }
    if (!tracking || !('minutes' in tracking.progress)) {
      return {
        text: '',
        percent: null,
        current: null,
        bound: progressBound(entry),
        unit: 'minutes',
        inapplicable: false
      };
    }
    const mins = tracking.progress.minutes;
    const bound = progressBound(entry);
    const pct =
      tracking.status === 'completed'
        ? 100
        : bound && bound > 0
          ? Math.min(100, Math.round((mins / bound) * 100))
          : mins === 0
            ? 0
            : null;
    const currentText = formatDurationMinutes(mins, opts.durationStyle, {
      locale: opts.locale,
      grouping: opts.numberGrouping,
      showUnits: opts.showUnits
    });
    const boundText =
      bound !== null
        ? formatDurationMinutes(bound, opts.durationStyle, {
            locale: opts.locale,
            grouping: opts.numberGrouping,
            showUnits: opts.showUnits
          })
        : null;
    const pctText =
      pct !== null
        ? formatNumberValue(pct, { locale: opts.locale, precision: 0, unit: '%', showUnits: true })
        : currentText;
    const text =
      opts.progressStyle === 'percentage'
        ? pctText
        : opts.progressShowBound && boundText
          ? `${currentText} / ${boundText}`
          : currentText;
    return { text, percent: pct, current: mins, bound, unit: 'minutes', inapplicable: false };
  }

  if (fieldId === 'tracking.progress.pages') {
    const applies =
      entry.format === 'volume' || entry.format === 'chapter' || entry.format === 'issue';
    if (!applies) {
      return {
        text: '',
        percent: null,
        current: null,
        bound: null,
        unit: 'pages',
        inapplicable: true
      };
    }
    if (!tracking || !('pages' in tracking.progress)) {
      return {
        text: '',
        percent: null,
        current: null,
        bound: progressBound(entry),
        unit: 'pages',
        inapplicable: false
      };
    }
    const pages = tracking.progress.pages;
    const bound = progressBound(entry);
    const pct =
      tracking.status === 'completed'
        ? 100
        : bound && bound > 0
          ? Math.min(100, Math.round((pages / bound) * 100))
          : pages === 0
            ? 0
            : null;
    const currentText = formatNumberValue(pages, {
      locale: opts.locale,
      grouping: opts.numberGrouping,
      precision: 0,
      unit: ' pages',
      showUnits: opts.showUnits
    });
    const text =
      opts.progressStyle === 'percentage' && pct !== null
        ? `${pct}%`
        : opts.progressShowBound && bound !== null
          ? `${formatNumberValue(pages, { locale: opts.locale, grouping: opts.numberGrouping })} / ${formatNumberValue(bound, { locale: opts.locale, grouping: opts.numberGrouping })}${opts.showUnits ? ' pages' : ''}`
          : currentText;
    return { text, percent: pct, current: pages, bound, unit: 'pages', inapplicable: false };
  }

  // tracking.progress.percentage
  const applies = entry.format === 'series' || entry.format === 'season';
  if (!applies) {
    return {
      text: '',
      percent: null,
      current: null,
      bound: 100,
      unit: 'percentage',
      inapplicable: true
    };
  }
  if (!tracking || !('percentage' in tracking.progress)) {
    return {
      text: '',
      percent: null,
      current: null,
      bound: 100,
      unit: 'percentage',
      inapplicable: false
    };
  }
  const pct = tracking.progress.percentage;
  const text = formatNumberValue(pct, {
    locale: opts.locale,
    precision: opts.decimalPrecision,
    unit: '%',
    showUnits: opts.showUnits
  });
  return { text, percent: pct, current: pct, bound: 100, unit: 'percentage', inapplicable: false };
}

/** Semantic Catppuccin Mocha accent colors for statuses and priorities. */
const STATUS_COLORS: Readonly<Record<string, string>> = {
  completed: '#a6e3a1', // Green
  'caught-up': '#94e2d5', // Teal
  'in-progress': '#89b4fa', // Blue
  queued: '#cba6f7', // Mauve
  'on-hold': '#f9e2af', // Yellow
  dropped: '#f38ba8', // Red
  backlog: '#a6adc8', // Subtext0
  untracked: '#7f849c' // Overlay1
};

const PRIORITY_COLORS: Readonly<Record<string, string>> = {
  urgent: '#f38ba8', // Red
  high: '#fab387', // Peach
  normal: '#89dceb', // Sky
  low: '#a6adc8' // Subtext0
};

export function semanticPillColor(fieldId: string, rawValue: string): string | null {
  if (fieldId === 'status') return STATUS_COLORS[rawValue] ?? null;
  if (fieldId === 'priority') return PRIORITY_COLORS[rawValue] ?? null;
  return null;
}

export function providerReferenceLink(
  entry: CatalogEntry,
  externalId: string,
  catalogIndex?: CatalogIndex
): { provider: string | null; label: string; href: string | null } {
  const ref = entry.references.find((item) => item.externalId === externalId);
  if (!ref) return { provider: null, label: externalId, href: null };
  if (ref.provider === 'tmdb') {
    if (ref.mediaType === 'movie') {
      return {
        provider: 'tmdb',
        label: `TMDB #${ref.externalId}`,
        href: `https://www.themoviedb.org/movie/${encodeURIComponent(ref.externalId)}`
      };
    }
    if (ref.mediaType === 'tv') {
      return {
        provider: 'tmdb',
        label: `TMDB #${ref.externalId}`,
        href: `https://www.themoviedb.org/tv/${encodeURIComponent(ref.externalId)}`
      };
    }
    if (ref.mediaType === 'tv-season' && entry.format === 'season' && catalogIndex) {
      const parent = catalogIndex.byId.get(entry.metadata.parentId);
      const seriesId = parent ? tmdbSeriesId(parent) : null;
      if (seriesId !== null) {
        return {
          provider: 'tmdb',
          label: `TMDB #${ref.externalId}`,
          href: `https://www.themoviedb.org/tv/${seriesId}/season/${entry.metadata.number}`
        };
      }
    }
    if (ref.mediaType === 'tv-episode' && entry.format === 'episode' && catalogIndex) {
      const season = catalogIndex.byId.get(entry.metadata.parentId);
      const parent =
        season?.format === 'season' ? catalogIndex.byId.get(season.metadata.parentId) : undefined;
      const seriesId = parent ? tmdbSeriesId(parent) : null;
      if (season?.format === 'season' && seriesId !== null) {
        return {
          provider: 'tmdb',
          label: `TMDB #${ref.externalId}`,
          href: `https://www.themoviedb.org/tv/${seriesId}/season/${season.metadata.number}/episode/${entry.metadata.number}`
        };
      }
    }
    return { provider: 'tmdb', label: `TMDB #${ref.externalId}`, href: null };
  }
  return {
    provider: ref.provider,
    label: `${ref.provider.toUpperCase()} #${ref.externalId}`,
    href: null
  };
}

export function formatCustomFieldText(
  definition: CustomFieldDefinition,
  value: string | number | boolean | string[] | null | undefined,
  opts: ResolvedFieldFormatting,
  optionLabels?: ReadonlyMap<string, string>,
  now?: Date
): string {
  if (value === null || value === undefined) return formatEmptyValue('empty', opts.emptyStyle);
  if (definition.type === 'checkbox') return value ? 'Yes' : 'No';
  if (definition.type === 'date') {
    return formatDateValue(String(value), opts.dateStyle, opts.locale, now);
  }
  if (definition.type === 'number') {
    return typeof value === 'number'
      ? formatNumberValue(value, {
          locale: opts.locale,
          grouping: opts.numberGrouping,
          precision: opts.decimalPrecision
        })
      : String(value);
  }
  if (definition.type === 'currency') {
    return formatCurrencyValue(String(value), definition.currency, opts.locale || undefined, {
      style: opts.currencyStyle,
      trimZeros: opts.currencyTrimZeros,
      grouping: opts.numberGrouping,
      localize: Boolean(opts.locale)
    });
  }
  if (definition.type === 'single-choice' || definition.type === 'multiple-choice') {
    const label = (id: string) => optionLabels?.get(id) ?? `Unknown option: ${id}`;
    return Array.isArray(value) ? value.map(label).join(', ') : label(String(value));
  }
  return String(value);
}

export function formatScalarFieldText(
  field: ExplorerField,
  context: ExplorerFieldContext,
  formatting?: ExplorerFormatting,
  options?: {
    customDef?: CustomFieldDefinition;
    customOptionLabels?: ReadonlyMap<string, string>;
    customValue?: string | number | boolean | string[] | null;
    statusLabelOverride?: string;
    now?: Date;
  }
): string {
  const opts = resolveFieldFormatting(formatting, field.id);
  const kind = classifyFieldFormat(field, options?.customDef);
  const now = options?.now;

  if (options?.customDef) {
    if (field.isApplicable && !field.isApplicable(context)) {
      return formatEmptyValue('inapplicable', opts.emptyStyle);
    }
    return formatCustomFieldText(
      options.customDef,
      options.customValue,
      opts,
      options.customOptionLabels,
      now
    );
  }

  if (field.isApplicable && !field.isApplicable(context)) {
    return formatEmptyValue('inapplicable', opts.emptyStyle);
  }

  if (field.id === 'status' && options?.statusLabelOverride) {
    return options.statusLabelOverride;
  }

  if (kind === 'progress') {
    const prog = resolveProgressPresentation(field.id, context, opts);
    if (prog.inapplicable) return formatEmptyValue('inapplicable', opts.emptyStyle);
    return prog.text || formatEmptyValue('empty', opts.emptyStyle);
  }

  const value = field.getValue(context);
  if (value === null || value === '') return formatEmptyValue('empty', opts.emptyStyle);

  if (kind === 'rating' && typeof value === 'number') {
    return formatRatingNumber(
      value,
      opts.ratingStyle === 'stars' ? 'numeric-5' : opts.ratingStyle,
      {
        locale: opts.locale,
        precision: opts.decimalPrecision
      }
    );
  }

  if (kind === 'duration') {
    if (Array.isArray(value)) {
      if (!value.length) return formatEmptyValue('empty', opts.emptyStyle);
      return value
        .map((v) =>
          typeof v === 'number'
            ? formatDurationMinutes(v, opts.durationStyle, {
                locale: opts.locale,
                grouping: opts.numberGrouping,
                showUnits: opts.showUnits
              })
            : String(v)
        )
        .join(', ');
    }
    if (typeof value === 'number') {
      return formatDurationMinutes(value, opts.durationStyle, {
        locale: opts.locale,
        grouping: opts.numberGrouping,
        showUnits: opts.showUnits
      });
    }
  }

  if (kind === 'date' && typeof value === 'string') {
    return formatDateValue(value, opts.dateStyle, opts.locale, now);
  }

  if (kind === 'history-array') {
    const arr = Array.isArray(value) ? value.map(String) : [String(value)];
    if (!arr.length) return formatEmptyValue('empty', opts.emptyStyle);
    return formatDateArray(arr, {
      dateStyle: opts.dateStyle,
      arrayStyle: opts.arrayStyle,
      locale: opts.locale,
      now
    });
  }

  if (typeof value === 'boolean') return value ? 'Yes' : 'No';

  if (Array.isArray(value)) {
    if (!value.length) return formatEmptyValue('empty', opts.emptyStyle);
    if (opts.arrayStyle === 'count') return `${value.length}`;
    if (opts.arrayStyle === 'latest') {
      const last = String(value[value.length - 1]);
      return value.length > 1 ? `${last} (+${value.length - 1})` : last;
    }
    return value.join(', ');
  }

  if (kind === 'reference' && typeof value === 'string') {
    return opts.referenceStyle === 'badge'
      ? providerReferenceLink(context.entry, value, context.catalogIndex).label
      : value;
  }

  if (field.options) {
    const opt = field.options.find((item) => item.value === value);
    if (opt) return opt.label;
  }

  if (field.currency) {
    return formatCurrencyValue(String(value), field.currency, opts.locale || undefined, {
      style: opts.currencyStyle,
      trimZeros: opts.currencyTrimZeros,
      grouping: opts.numberGrouping,
      localize: Boolean(opts.locale)
    });
  }

  if (typeof value === 'number') {
    return formatNumberValue(value, {
      locale: opts.locale,
      grouping: opts.numberGrouping,
      precision: opts.decimalPrecision,
      unit: field.unit ?? '',
      showUnits: opts.showUnits
    });
  }

  return `${value}${opts.showUnits && field.unit ? field.unit : ''}`;
}

export function formatEntryPreviewRuntime(
  minutes: number,
  formatting?: ExplorerFormatting
): string {
  const opts = resolveFieldFormatting(formatting, 'catalog.metadata.runtime');
  return formatDurationMinutes(minutes, opts.durationStyle, {
    locale: opts.locale,
    grouping: opts.numberGrouping,
    showUnits: opts.showUnits
  });
}

export function formatEntryPreviewDate(
  raw: string,
  formatting?: ExplorerFormatting,
  now?: Date,
  fieldId: 'catalog.metadata.airDate' | 'catalog.metadata.releaseDate' = 'catalog.metadata.airDate'
): string {
  const opts = resolveFieldFormatting(formatting, fieldId);
  return formatDateValue(raw, opts.dateStyle, opts.locale, now);
}

export function countFormattingCustomizations(formatting?: ExplorerFormatting): number {
  const normalized = normalizeExplorerFormatting(formatting);
  if (!normalized) return 0;
  let count = 0;
  for (const [key, value] of Object.entries(normalized)) {
    if (key === 'fields') {
      count += Object.keys(value as Record<string, unknown>).length;
    } else if (value !== undefined) {
      count += 1;
    }
  }
  return count;
}

export function hasFieldFormattingOverride(
  formatting: ExplorerFormatting | undefined,
  fieldId: string
): boolean {
  const override = formatting?.fields?.[fieldId];
  return Boolean(override && Object.keys(override).length > 0);
}

export function effectiveEditTrigger(formatting?: ExplorerFormatting): TableEditTrigger {
  return formatting?.editTrigger ?? DEFAULT_EXPLORER_FORMATTING.editTrigger;
}

export function formatSummaryForItem(item: LibraryEntry, formatting?: ExplorerFormatting): string {
  const opts = resolveFieldFormatting(formatting, 'tracking.progress.minutes');
  const val = item.tracking.progress;
  if ('minutes' in val) {
    return formatDurationMinutes(val.minutes, opts.durationStyle, {
      locale: opts.locale,
      grouping: opts.numberGrouping,
      showUnits: opts.showUnits
    });
  }
  if ('pages' in val) {
    return formatNumberValue(val.pages, {
      locale: opts.locale,
      grouping: opts.numberGrouping,
      unit: ' pages',
      showUnits: opts.showUnits
    });
  }
  return formatNumberValue(val.percentage, {
    locale: opts.locale,
    precision: opts.decimalPrecision,
    unit: '%',
    showUnits: opts.showUnits
  });
}
