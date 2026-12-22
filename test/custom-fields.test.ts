import { describe, expect, test } from 'bun:test';
import {
  customFieldApplies,
  customFieldDefinitionSchema,
  customFieldDefinitionUpdateSchema,
  customFieldValueSchema,
  type CustomFieldDefinition
} from '../src/lib/custom-fields';
import { currencyAffix, formatCurrencyValue } from '../src/lib/iso-currency';

const id = '0d2f5bc2-46b9-4ee5-926a-67056b78c050';
const firstId = '5b4f91b7-8e16-4eba-8314-c681c2ade922';
const secondId = 'c25be47a-2842-4923-9b4a-8aff1ad2ea6f';
const common = { id, label: 'Field', mediaTypes: null, version: 0 };
const options = [
  { id: firstId, label: 'Same' },
  { id: secondId, label: 'Same' }
];

function field(input: object): CustomFieldDefinition {
  return customFieldDefinitionSchema.parse({ ...common, ...input });
}

function accepts(definition: CustomFieldDefinition, value: unknown) {
  return customFieldValueSchema(definition).safeParse(value).success;
}

describe('custom field definitions', () => {
  test('validates stable identities, ordered options, versions and applicability', () => {
    const choice = field({ type: 'single-choice', options, mediaTypes: ['movie', 'series'] });
    expect(choice.type === 'single-choice' && choice.options).toEqual(options);
    expect(customFieldApplies(choice, 'movie')).toBe(true);
    expect(customFieldApplies(choice, 'episode')).toBe(false);
    expect(customFieldApplies(field({ type: 'number' }), 'future-format')).toBe(true);
    for (const patch of [
      { id: 'invalid' },
      { label: '  ' },
      { version: -1 },
      { mediaTypes: ['unknown'] },
      { mediaTypes: ['movie', 'movie'] },
      { options: [options[0], options[0]] },
      { options: [{ id: 'invalid', label: 'Option' }] },
      { extra: true }
    ]) {
      expect(customFieldDefinitionSchema.safeParse({ ...choice, ...patch }).success).toBe(false);
    }
  });

  test('prevents identity, type and currency changes', () => {
    const original = field({ type: 'currency', currency: 'USD' });
    const update = customFieldDefinitionUpdateSchema(original);
    expect(update.safeParse({ ...original, label: 'Renamed', version: 1 }).success).toBe(true);
    expect(update.safeParse({ ...original, id: firstId }).success).toBe(false);
    expect(update.safeParse({ ...original, currency: 'EUR' }).success).toBe(false);
    expect(update.safeParse({ ...common, type: 'number' }).success).toBe(false);
    for (const currency of ['ZZZ', 'usd', 'XAU', 'XXX', '__proto__']) {
      expect(
        customFieldDefinitionSchema.safeParse({ ...common, type: 'currency', currency }).success
      ).toBe(false);
    }
    for (const currency of ['USD', 'IQD', 'CLF', 'XAD']) {
      expect(
        customFieldDefinitionSchema.safeParse({ ...common, type: 'currency', currency }).success
      ).toBe(true);
    }
  });
});

describe('custom field values', () => {
  test('limits text and clears empty text without trimming meaningful whitespace', () => {
    for (const [type, limit] of [
      ['short-text', 255],
      ['long-text', 10_000]
    ] as const) {
      const schema = customFieldValueSchema(field({ type }));
      expect(schema.parse('')).toBeNull();
      expect(schema.parse(' ')).toBe(' ');
      expect(schema.parse('a'.repeat(limit))).toBe('a'.repeat(limit));
      expect(schema.safeParse('a'.repeat(limit + 1)).success).toBe(false);
      expect(schema.parse(null)).toBeNull();
    }
  });

  test('preserves zero and false while rejecting invalid types and nonfinite numbers', () => {
    const number = customFieldValueSchema(field({ type: 'number' }));
    const checkbox = customFieldValueSchema(field({ type: 'checkbox' }));
    expect(number.parse(0)).toBe(0);
    expect(number.parse('')).toBeNull();
    expect(checkbox.parse(false)).toBe(false);
    expect(checkbox.parse(null)).toBeNull();
    for (const value of [NaN, Infinity, -Infinity, '0'])
      expect(number.safeParse(value).success).toBe(false);
    expect(checkbox.safeParse('false').success).toBe(false);
  });

  test('validates currency decimal strings without floating-point rounding', () => {
    const usd = field({ type: 'currency', currency: 'USD' });
    const jpy = field({ type: 'currency', currency: 'JPY' });
    const kwd = field({ type: 'currency', currency: 'KWD' });
    const iqd = field({ type: 'currency', currency: 'IQD' });
    const clf = field({ type: 'currency', currency: 'CLF' });
    expect(customFieldValueSchema(usd).parse('12345678901234567890.99')).toBe(
      '12345678901234567890.99'
    );
    expect(customFieldValueSchema(usd).parse('')).toBeNull();
    expect(accepts(usd, '-0.01')).toBe(true);
    expect(accepts(usd, '1.001')).toBe(false);
    expect(accepts(usd, 1.2)).toBe(false);
    expect(accepts(usd, '1e2')).toBe(false);
    expect(accepts(jpy, '1')).toBe(true);
    expect(accepts(jpy, '1.0')).toBe(false);
    expect(accepts(kwd, '1.234')).toBe(true);
    expect(accepts(kwd, '1.2345')).toBe(false);
    expect(accepts(iqd, '1.234')).toBe(true);
    expect(accepts(iqd, '1.2345')).toBe(false);
    expect(accepts(clf, '1.2345')).toBe(true);
    expect(accepts(clf, '1.23456')).toBe(false);
    for (const value of ['.1', '1.', '+1', ' 1', '1 ', '1e2', '1,00', '--1']) {
      expect(accepts(usd, value)).toBe(false);
    }
  });

  test('accepts only real calendar dates', () => {
    const date = field({ type: 'date' });
    expect(customFieldValueSchema(date).parse('')).toBeNull();
    for (const value of ['2000-02-29', '2024-02-29', '0001-01-01'])
      expect(accepts(date, value)).toBe(true);
    for (const value of [
      '1900-02-29',
      '2023-02-29',
      '2024-04-31',
      '0000-01-01',
      '2024-13-01',
      '2024-1-01'
    ])
      expect(accepts(date, value)).toBe(false);
  });

  test('checks option membership, duplicates and empty selections', () => {
    const single = customFieldValueSchema(field({ type: 'single-choice', options }));
    const multiple = customFieldValueSchema(field({ type: 'multiple-choice', options }));
    expect(single.parse('')).toBeNull();
    expect(single.parse(firstId.toUpperCase())).toBe(firstId);
    expect(single.safeParse(id).success).toBe(false);
    expect(multiple.parse([])).toBeNull();
    expect(multiple.parse([secondId, firstId])).toEqual([secondId, firstId]);
    expect(multiple.safeParse([firstId, firstId]).success).toBe(false);
    expect(multiple.safeParse([firstId, id]).success).toBe(false);
    expect(multiple.safeParse(firstId).success).toBe(false);
  });

  test('resolves currency symbols and locale-appropriate prefix/suffix positions', () => {
    expect(currencyAffix('USD', 'en-US')).toEqual({
      symbol: '$',
      position: 'prefix',
      space: false
    });
    expect(currencyAffix('GBP', 'en-GB')).toEqual({
      symbol: '£',
      position: 'prefix',
      space: false
    });
    expect(currencyAffix('EUR', 'de-DE')).toEqual({ symbol: '€', position: 'suffix', space: true });
    expect(currencyAffix('PLN', 'pl-PL')).toEqual({
      symbol: 'zł',
      position: 'suffix',
      space: true
    });
    expect(formatCurrencyValue('123.45', 'USD', 'en-US')).toBe('$123.45');
    expect(formatCurrencyValue('-0.50', 'USD', 'en-US')).toBe('-$0.50');
    expect(formatCurrencyValue('9007199254740993.01', 'EUR', 'de-DE')).toBe(
      '9007199254740993.01 €'
    );
    expect(formatCurrencyValue('-12.50', 'EUR', 'fr-FR')).toBe('-12.50 €');
  });
});
