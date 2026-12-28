import { z } from 'zod';
import { catalogFormats, type CatalogFormat } from './catalog';
import { currencyMinorUnits } from './iso-currency';

const id = z.uuid().toLowerCase();
const label = z.string().trim().min(1);
const mediaTypeSchema = z.enum(catalogFormats);
const mediaTypes = z
  .array(mediaTypeSchema)
  .refine((values) => new Set(values).size === values.length)
  .nullable();
const option = z.strictObject({ id, label });
const options = z
  .array(option)
  .refine((values) => new Set(values.map((value) => value.id)).size === values.length);
const currency = z
  .string()
  .refine((value) => currencyMinorUnits.has(value), 'Invalid ISO 4217 currency');
const common = { id, label, mediaTypes, version: z.int32().nonnegative() };

export const customFieldDefinitionSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...common, type: z.literal('short-text') }),
  z.strictObject({ ...common, type: z.literal('long-text') }),
  z.strictObject({ ...common, type: z.literal('number') }),
  z.strictObject({ ...common, type: z.literal('currency'), currency }),
  z.strictObject({ ...common, type: z.literal('date') }),
  z.strictObject({ ...common, type: z.literal('checkbox') }),
  z.strictObject({ ...common, type: z.literal('single-choice'), options }),
  z.strictObject({ ...common, type: z.literal('multiple-choice'), options })
]);
export type CustomFieldDefinition = z.infer<typeof customFieldDefinitionSchema>;
export type CustomFieldValue = string | number | boolean | string[] | null;

export const userFacingCustomFieldFormats: readonly CatalogFormat[] = [
  'movie',
  'series',
  'season',
  'episode'
];

export function customFieldDefinitionUpdateSchema(previous: CustomFieldDefinition) {
  return customFieldDefinitionSchema.refine(
    (next) =>
      next.id === previous.id &&
      next.type === previous.type &&
      (previous.type !== 'currency' ||
        (next.type === 'currency' && next.currency === previous.currency)),
    'Field identity, type and currency cannot change'
  );
}

export function customFieldApplies(
  definition: CustomFieldDefinition,
  mediaType: CatalogFormat | string
) {
  return (
    definition.mediaTypes === null || definition.mediaTypes.includes(mediaType as CatalogFormat)
  );
}

export function customOptionLabels(
  options: readonly { id: string; label: string }[]
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const item of options) {
    const key = item.label.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const item of options) {
    const duplicate = (counts.get(item.label.trim().toLowerCase()) ?? 0) > 1;
    labels.set(item.id, duplicate ? `${item.label} (${item.id.slice(0, 6)})` : item.label);
  }
  return labels;
}

const calendarDateSchema = z.iso
  .date()
  .refine((value) => !value.startsWith('0000-'), 'Invalid calendar date');

export function customFieldValueSchema(
  definition: CustomFieldDefinition
): z.ZodType<CustomFieldValue> {
  switch (definition.type) {
    case 'short-text':
    case 'long-text':
      return z
        .string()
        .max(definition.type === 'short-text' ? 255 : 10_000)
        .transform((value) => (value === '' ? null : value))
        .nullable();
    case 'number':
      return z.union([z.number().finite(), z.literal('').transform(() => null)]).nullable();
    case 'currency': {
      const precision = currencyMinorUnits.get(definition.currency)!;
      return z
        .string()
        .refine((value) => {
          if (value === '') return true;
          const match = /^-?\d+(?:\.(\d+))?$/.exec(value);
          return !!match && (match[1]?.length ?? 0) <= precision;
        }, 'Invalid currency amount')
        .transform((value) => (value === '' ? null : value))
        .nullable();
    }
    case 'date':
      return z
        .string()
        .refine(
          (value) => value === '' || calendarDateSchema.safeParse(value).success,
          'Invalid calendar date'
        )
        .transform((value) => (value === '' ? null : value))
        .nullable();
    case 'checkbox':
      return z.boolean().nullable();
    case 'single-choice': {
      const ids = new Set(definition.options.map((value) => value.id));
      return z
        .string()
        .transform((value) => value.toLowerCase())
        .refine((value) => value === '' || ids.has(value), 'Invalid option')
        .transform((value) => (value === '' ? null : value))
        .nullable();
    }
    case 'multiple-choice': {
      const ids = new Set(definition.options.map((value) => value.id));
      return z
        .array(id)
        .refine(
          (values) =>
            new Set(values).size === values.length && values.every((value) => ids.has(value)),
          'Invalid options'
        )
        .transform((values) => (values.length ? values : null))
        .nullable();
    }
  }
}
