import { describe, expect, test } from 'bun:test';
import {
  defaultExplorerDisplayConfig,
  explorerDisplayConfigSchema,
  explorerFormattingSchema,
  explorerFields,
  type ExplorerFieldContext
} from '../src/lib/explorer';
import {
  DEFAULT_EXPLORER_FORMATTING,
  classifyFieldFormat,
  countFormattingCustomizations,
  formatCustomFieldText,
  formatDateArray,
  formatDateValue,
  formatDurationMinutes,
  formatEntryPreviewDate,
  formatEmptyValue,
  formatNumberValue,
  formatRatingNumber,
  formatScalarFieldText,
  mergeExplorerFormatting,
  normalizeExplorerFormatting,
  patchExplorerFormatting,
  patchFieldFormatting,
  providerReferenceLink,
  resetFieldFormatting,
  resolveFieldFormatting,
  resolveProgressPresentation,
  semanticPillColor,
  snapRatingForStars
} from '../src/lib/explorer-formatting';
import { displayPresetSettings } from '../src/lib/explorer-preset-details';
import { formatCurrencyValue } from '../src/lib/iso-currency';
import type { CatalogEntry } from '../src/lib/catalog';
import type { CustomFieldDefinition } from '../src/lib/custom-fields';
import type { Tracking } from '../src/lib/tracking';

const movieEntry: CatalogEntry = {
  id: '00000000-0000-4000-8000-000000000001',
  format: 'movie',
  title: 'Arrival',
  year: 2016,
  poster: null,
  overview: 'A linguist works with the military.',
  classifications: ['Sci-Fi', 'Drama'],
  references: [{ provider: 'tmdb', mediaType: 'movie', externalId: '329865' }],
  metadata: { runtime: 116 }
};

const movieTracking: Tracking = {
  entryId: movieEntry.id,
  version: 1,
  deleted: false,
  hidden: false,
  status: 'in-progress',
  priority: 'high',
  rating: 7.5,
  favourite: true,
  review: 'Thoughtful and moving.',
  tags: ['linguistics', 'favorites', 'rewatch', 'aliens'],
  progress: { format: 'movie', minutes: 58 },
  queueOrder: 1024,
  history: [
    { started: '2026-12-01', finished: '2026-12-02' },
    { started: '2026-12-20', finished: '2026-12-27' }
  ],
  updatedAt: '2026-12-27T10:00:00.000Z'
};

function makeContext(
  entry: CatalogEntry = movieEntry,
  tracking: Tracking | null = movieTracking
): ExplorerFieldContext {
  return {
    entry,
    tracking,
    rollups: new Map(),
    childRollupStatus: new Map(),
    library: true,
    ownedEditionIds: new Set()
  };
}

describe('explorer formatting schema & normalization', () => {
  test('validates strict formatting config and rejects invalid values', () => {
    const valid = explorerFormattingSchema.parse({
      locale: 'de-DE',
      ratingStyle: 'numeric-10',
      ratingStarStep: 'quarter',
      dateStyle: 'relative',
      progressStyle: 'bar-text',
      progressShowBound: true,
      durationStyle: 'hours-minutes',
      emptyStyle: 'label',
      decimalPrecision: 2,
      numberGrouping: true,
      currencyStyle: 'accounting',
      currencyTrimZeros: true,
      chipStyle: 'neutral',
      chipOverflow: 'cap',
      chipLimit: 2,
      pillStyle: 'dot',
      formatStyle: 'icon-label',
      booleanStyle: 'checkbox',
      arrayStyle: 'latest',
      longTextStyle: 'icon',
      referenceStyle: 'badge',
      editTrigger: 'dblclick',
      fields: {
        'catalog.year': { numberGrouping: false },
        rating: { ratingStyle: 'badge' }
      }
    });
    expect(valid.locale).toBe('de-DE');
    expect(valid.fields?.rating?.ratingStyle).toBe('badge');

    expect(explorerFormattingSchema.safeParse({ unknownKey: true }).success).toBe(false);
    expect(explorerFormattingSchema.safeParse({ decimalPrecision: 7 }).success).toBe(false);
    expect(explorerFormattingSchema.safeParse({ chipLimit: 0 }).success).toBe(false);
    expect(explorerFormattingSchema.safeParse({ locale: 'not valid locale!' }).success).toBe(false);
    expect(explorerFormattingSchema.safeParse({ fields: { rating: {} } }).success).toBe(false);
  });

  test('uses the matching date field override in entry previews', () => {
    const formatting = {
      dateStyle: 'iso' as const,
      fields: { 'catalog.metadata.releaseDate': { dateStyle: 'relative' as const } }
    };
    const now = new Date('2024-01-16T12:00:00Z');
    expect(formatEntryPreviewDate('2024-01-15', formatting, now)).toBe('2024-01-15');
    expect(
      formatEntryPreviewDate('2024-01-15', formatting, now, 'catalog.metadata.releaseDate')
    ).toBe(formatDateValue('2024-01-15', 'relative', '', now));
  });

  test('normalizes defaults away and patches per-field overrides cleanly', () => {
    expect(
      normalizeExplorerFormatting({ ratingStyle: DEFAULT_EXPLORER_FORMATTING.ratingStyle })
    ).toBeUndefined();

    const patched = patchExplorerFormatting(undefined, {
      ratingStyle: 'numeric-10',
      dateStyle: 'iso'
    });
    expect(patched).toEqual({ ratingStyle: 'numeric-10', dateStyle: 'iso' });
    expect(countFormattingCustomizations(patched)).toBe(2);

    const withField = patchFieldFormatting(patched, 'recent', { dateStyle: 'relative' });
    expect(withField?.fields?.recent).toEqual({ dateStyle: 'relative' });
    expect(countFormattingCustomizations(withField)).toBe(3);

    const resolvedRecent = resolveFieldFormatting(withField, 'recent');
    expect(resolvedRecent.dateStyle).toBe('relative');
    const resolvedAirDate = resolveFieldFormatting(withField, 'catalog.metadata.airDate');
    expect(resolvedAirDate.dateStyle).toBe('iso');

    const clearedField = resetFieldFormatting(withField, 'recent');
    expect(clearedField).toEqual({ ratingStyle: 'numeric-10', dateStyle: 'iso' });

    const merged = mergeExplorerFormatting(
      { locale: 'de-DE', ratingStyle: 'badge', dateStyle: 'iso' },
      { ratingStyle: 'stars', fields: { recent: { dateStyle: 'relative' } } }
    );
    expect(merged?.locale).toBe('de-DE');
    expect(merged?.dateStyle).toBe('iso');
    expect(resolveFieldFormatting(merged, 'rating').ratingStyle).toBe('stars');
    expect(resolveFieldFormatting(merged, 'recent').dateStyle).toBe('relative');
    expect(resolveFieldFormatting(merged, 'catalog.metadata.airDate').dateStyle).toBe('iso');
  });

  test('keeps favourite as icon by default, other booleans as checkbox, and year ungrouped by default', () => {
    expect(resolveFieldFormatting(undefined, 'favourite').booleanStyle).toBe('icon');
    expect(resolveFieldFormatting(undefined, 'tracked').booleanStyle).toBe('checkbox');
    expect(resolveFieldFormatting(undefined, 'hasReview').booleanStyle).toBe('checkbox');
    expect(
      resolveFieldFormatting({ fields: { favourite: { booleanStyle: 'checkbox' } } }, 'favourite')
        .booleanStyle
    ).toBe('checkbox');

    expect(resolveFieldFormatting({ numberGrouping: true }, 'catalog.year').numberGrouping).toBe(
      false
    );
    expect(resolveFieldFormatting({ numberGrouping: true }, 'episodeCount').numberGrouping).toBe(
      true
    );
    expect(
      resolveFieldFormatting(
        { numberGrouping: true, fields: { 'catalog.year': { numberGrouping: true } } },
        'catalog.year'
      ).numberGrouping
    ).toBe(true);
  });

  test('round-trips display config with formatting and summarizes it in preset details', () => {
    const base = defaultExplorerDisplayConfig('table');
    expect(displayPresetSettings(base).map((r) => r.key)).not.toContain('formatting');

    const withFmt = explorerDisplayConfigSchema.parse({
      ...base,
      formatting: {
        ratingStyle: 'badge',
        dateStyle: 'relative',
        emptyStyle: 'label',
        fields: { rating: { ratingStyle: 'numeric-10' } }
      }
    });
    const rows = displayPresetSettings(withFmt);
    const fmtRow = rows.find((r) => r.key === 'formatting');
    expect(fmtRow?.value).toContain('rating: badge');
    expect(fmtRow?.value).toContain('dates: relative');
    expect(fmtRow?.value).toContain('1 field override');
  });
});

describe('explorer formatters', () => {
  test('formats ratings across scales, precision, locales, and star steps', () => {
    expect(formatRatingNumber(7.5, 'numeric-10', { locale: 'en-US' })).toBe('7.5/10');
    expect(formatRatingNumber(7.5, 'numeric-5', { locale: 'en-US' })).toBe('3.75/5');
    expect(formatRatingNumber(7, 'numeric-5', { locale: 'en-US' })).toBe('3.5/5');
    expect(formatRatingNumber(8, 'numeric-10', { locale: 'en-US', precision: 1 })).toBe('8.0/10');
    expect(formatRatingNumber(7.5, 'numeric-10', { locale: 'de-DE' })).toBe('7,5/10');
    expect(formatRatingNumber(7.5, 'badge', { locale: 'en-US' })).toBe('7.5');

    expect(snapRatingForStars(7.5, 'half')).toBe(8);
    expect(snapRatingForStars(7.5, 'quarter')).toBe(7.5);
    expect(snapRatingForStars(null, 'half')).toBeNull();
  });

  test('formats dates in relative, short, medium, and ISO styles plus history arrays', () => {
    const now = new Date(2026, 11, 30, 10, 0, 0);
    expect(formatDateValue('2026-12-27', 'iso', 'en-US', now)).toBe('2026-12-27');
    expect(formatDateValue('2026-12-27T10:00:00.000Z', 'iso', 'en-US', now)).toBe('2026-12-27');
    expect(formatDateValue('2026-12-27', 'short', 'en-US', now)).toBe('Dec 27');
    expect(formatDateValue('2025-12-27', 'short', 'en-US', now)).toBe('Dec 27, 2025');
    expect(formatDateValue('2026-12-27', 'relative', 'en-US', now)).toContain('3');

    const dates = ['2026-12-02', '2026-12-27'];
    expect(
      formatDateArray(dates, { dateStyle: 'short', arrayStyle: 'all', locale: 'en-US', now })
    ).toBe('Dec 2, Dec 27');
    expect(
      formatDateArray(dates, { dateStyle: 'short', arrayStyle: 'latest', locale: 'en-US', now })
    ).toBe('Dec 27 (+1)');
    expect(
      formatDateArray(dates, { dateStyle: 'short', arrayStyle: 'range', locale: 'en-US', now })
    ).toBe('Dec 2 – Dec 27');
    expect(
      formatDateArray(dates, { dateStyle: 'short', arrayStyle: 'count', locale: 'en-US', now })
    ).toBe('2 dates');
  });

  test('formats durations and progress with optional total bounds', () => {
    expect(formatDurationMinutes(116, 'minutes', { locale: 'en-US' })).toBe('116 min');
    expect(formatDurationMinutes(116, 'hours-minutes', { locale: 'en-US' })).toBe('1h 56m');
    expect(formatDurationMinutes(116, 'clock', { locale: 'en-US' })).toBe('1:56');
    expect(formatDurationMinutes(45, 'hours-minutes', { locale: 'en-US' })).toBe('45m');
    expect(formatDurationMinutes(120, 'hours-minutes', { locale: 'en-US' })).toBe('2h');

    const ctx = makeContext();
    const textProg = resolveProgressPresentation(
      'tracking.progress.minutes',
      ctx,
      resolveFieldFormatting(
        { locale: 'en-US', progressStyle: 'text' },
        'tracking.progress.minutes'
      )
    );
    expect(textProg.text).toBe('58 min');
    expect(textProg.percent).toBe(50);

    const boundProg = resolveProgressPresentation(
      'tracking.progress.minutes',
      ctx,
      resolveFieldFormatting(
        {
          locale: 'en-US',
          progressStyle: 'text',
          progressShowBound: true,
          durationStyle: 'hours-minutes'
        },
        'tracking.progress.minutes'
      )
    );
    expect(boundProg.text).toBe('58m / 1h 56m');

    const pctProg = resolveProgressPresentation(
      'tracking.progress.minutes',
      ctx,
      resolveFieldFormatting(
        { locale: 'en-US', progressStyle: 'percentage' },
        'tracking.progress.minutes'
      )
    );
    expect(pctProg.text).toBe('50%');
  });

  test('formats empty and inapplicable values consistently across built-in and custom fields', () => {
    expect(formatEmptyValue('empty', 'dash')).toBe('—');
    expect(formatEmptyValue('inapplicable', 'dash')).toBe('—');
    expect(formatEmptyValue('empty', 'blank')).toBe('');
    expect(formatEmptyValue('inapplicable', 'blank')).toBe('');
    expect(formatEmptyValue('empty', 'label')).toBe('Unset');
    expect(formatEmptyValue('inapplicable', 'label')).toBe('Inapplicable');

    const customNum: CustomFieldDefinition = {
      id: '00000000-0000-4000-8000-000000000010',
      label: 'Budget',
      type: 'number',
      mediaTypes: ['movie'],
      version: 1
    };
    expect(
      formatCustomFieldText(
        customNum,
        null,
        resolveFieldFormatting({ emptyStyle: 'dash' }, 'custom.x')
      )
    ).toBe('—');
    expect(
      formatCustomFieldText(
        customNum,
        null,
        resolveFieldFormatting({ emptyStyle: 'blank' }, 'custom.x')
      )
    ).toBe('');
    expect(
      formatCustomFieldText(
        customNum,
        null,
        resolveFieldFormatting({ emptyStyle: 'label' }, 'custom.x')
      )
    ).toBe('Unset');

    const seasonCountField = explorerFields.find((f) => f.id === 'seasonCount')!;
    expect(formatScalarFieldText(seasonCountField, makeContext(), { emptyStyle: 'dash' })).toBe(
      '—'
    );
    expect(formatScalarFieldText(seasonCountField, makeContext(), { emptyStyle: 'label' })).toBe(
      'Inapplicable'
    );
  });

  test('formats numbers and currencies with locale, precision, grouping, accounting, and trimZeros', () => {
    expect(formatNumberValue(1234.5, { locale: 'en-US', grouping: true, precision: 2 })).toBe(
      '1,234.50'
    );
    expect(formatNumberValue(1234.5, { locale: 'de-DE', grouping: true, precision: 2 })).toBe(
      '1.234,50'
    );

    expect(
      formatCurrencyValue('1234.00', 'USD', 'en-US', {
        style: 'symbol',
        trimZeros: true,
        grouping: true,
        localize: true
      })
    ).toBe('$1,234');
    expect(
      formatCurrencyValue('-42.50', 'USD', 'en-US', {
        style: 'accounting',
        localize: true
      })
    ).toBe('($42.50)');
    expect(
      formatCurrencyValue('9007199254740993.01', 'EUR', 'de-DE', {
        style: 'code',
        localize: true
      })
    ).toBe('EUR 9007199254740993,01');
  });

  test('classifies fields, derives semantic pill colors, and resolves TMDB reference links', () => {
    const classifications = explorerFields.find((f) => f.id === 'catalog.classifications')!;
    expect(classifyFieldFormat(classifications)).toBe('chip');
    expect(semanticPillColor('status', 'completed')).toBe('#a6e3a1');
    expect(semanticPillColor('priority', 'urgent')).toBe('#f38ba8');
    expect(semanticPillColor('priority', 'high')).toBe('#fab387');

    expect(providerReferenceLink(movieEntry, '329865')).toEqual({
      provider: 'tmdb',
      label: 'TMDB #329865',
      href: 'https://www.themoviedb.org/movie/329865'
    });
  });
});
