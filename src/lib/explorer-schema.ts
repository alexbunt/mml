import { z } from 'zod';
import { deepEqual } from './deep-equal';
import {
  explorerFields,
  validPredicate,
  type ExplorerFilterGroup,
  type ExplorerFilterNode,
  type ExplorerFilterPredicate,
  type ExplorerGroupRule,
  type ExplorerSortRule
} from './explorer-fields';
import { genericStatusLabels, priorities } from './tracking';

export const EXPLORER_CONFIG_VERSION = 5 as const;

export const explorerPresetKinds = ['filter', 'display'] as const;
export type ExplorerPresetKind = (typeof explorerPresetKinds)[number];

// Version 2 stored fixed controls instead of field IDs.
const explorerSortValues = ['Recent', 'Rating', 'Priority', 'Title'] as const;
const explorerFormatValues = ['', 'movie', 'tv'] as const;
const explorerStatusValues = ['', 'caught-up', ...Object.keys(genericStatusLabels)] as const;
const explorerPriorityValues = ['', ...Object.keys(priorities)] as const;

export const explorerLayoutValues = ['cards', 'table'] as const;
export type ExplorerLayout = (typeof explorerLayoutValues)[number];

const uuid = z.uuid().toLowerCase();

const predicateSchema = z
  .strictObject({
    kind: z.literal('predicate'),
    fieldId: z.string().min(1).max(100),
    operator: z.string().min(1).max(100),
    value: z.union([
      z.string().max(200),
      z.number().finite(),
      z.boolean(),
      z.array(z.string().max(200)).max(100),
      z.null()
    ])
  })
  .superRefine((predicate, ctx) => {
    const field = explorerFields.find((item) => item.id === predicate.fieldId);
    if (field && !validPredicate(predicate, field)) {
      ctx.addIssue({ code: 'custom', message: 'Invalid operator or value for field.' });
    }
  });

const filterNodeSchema: z.ZodType<ExplorerFilterNode> = z.lazy(() =>
  z.union([predicateSchema, filterGroupSchema])
);
const filterGroupSchema: z.ZodType<ExplorerFilterGroup> = z.strictObject({
  kind: z.literal('group'),
  op: z.enum(['all', 'any', 'none']),
  children: z.array(filterNodeSchema).max(100)
});

function boundedFilter(maxNodes: number, maxDepth: number) {
  return z
    .unknown()
    .refine((value) => {
      const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 1 }];
      let count = 0;
      while (pending.length) {
        const current = pending.pop()!;
        if (++count > maxNodes || current.depth > maxDepth) return false;
        if (
          current.value &&
          typeof current.value === 'object' &&
          'children' in current.value &&
          Array.isArray(current.value.children)
        ) {
          if (current.value.children.length > 100) return false;
          for (const child of current.value.children)
            pending.push({ value: child, depth: current.depth + 1 });
        }
      }
      return true;
    }, 'Filter exceeds maximum depth or size.')
    .pipe(filterGroupSchema);
}

// A full v3 tree may gain an outer AND group and one tracking predicate.
export const boundedFilterSchema = boundedFilter(102, 9);

export function validateExplorerFilter(filter: ExplorerFilterGroup): string | null {
  const parsed = boundedFilterSchema.safeParse(filter);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid filter.');
}

export const sortRuleSchema = z.strictObject({
  fieldId: z.string().min(1).max(100),
  direction: z.enum(['asc', 'desc']),
  missing: z.enum(['first', 'last'])
});

export const groupRuleSchema = z.strictObject({
  fieldId: z.string().min(1).max(100),
  direction: z.enum(['asc', 'desc']),
  bucket: z.enum(['year', 'month', 'decade', 'initial']).optional(),
  width: z.number().finite().optional()
});

export const explorerConfigV2Schema = z.strictObject({
  version: z.literal(2),
  membership: z.enum(['tracked', 'all', 'untracked']),
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  format: z.enum(explorerFormatValues),
  status: z.enum(explorerStatusValues),
  priority: z.enum(explorerPriorityValues),
  tag: z.string().max(100),
  sort: z.enum(explorerSortValues),
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.strictObject({}),
  tableSettings: z.strictObject({})
});

export const explorerQueryConfigSchema = z.strictObject({
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  filter: boundedFilterSchema,
  sorts: z.array(sortRuleSchema).max(20),
  groups: z.array(groupRuleSchema).max(20).optional(),
  limit: z.number().int().positive().safe().nullable().optional(),
  moveLeadingThe: z.boolean().default(true)
});
export type ExplorerQueryConfig = z.infer<typeof explorerQueryConfigSchema>;

const displayFieldListSchema = z
  .array(z.string().min(1).max(100))
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length, 'Duplicate display fields are not allowed.');

const cardSettingsSchema = z.strictObject({
  layout: z.enum(['grid', 'shelf', 'list']),
  width: z.number().min(100).max(400),
  spacing: z.number().min(0).max(48),
  shelfRows: z.number().int().min(1).max(5),
  radius: z.number().min(0).max(32),
  fit: z.enum(['cover', 'contain']),
  artwork: z.boolean(),
  fields: displayFieldListSchema.optional()
});

const tableWidthSchema = z.number().finite().min(60).max(800);
const tableWidthsSchema = z
  .record(z.string().min(1).max(100), tableWidthSchema)
  .refine((record) => Object.keys(record).length <= 100, 'Too many column widths.');

export const tableDensityValues = ['compact', 'comfortable', 'spacious'] as const;
export type TableDensity = (typeof tableDensityValues)[number];

export const tableColumnAlignValues = ['left', 'center', 'right'] as const;
export type TableColumnAlign = (typeof tableColumnAlignValues)[number];

export const tableColumnPinValues = ['left', 'right'] as const;
export type TableColumnPin = (typeof tableColumnPinValues)[number];

export const ratingStyleValues = [
  'stars',
  'numeric-10',
  'numeric-5',
  'badge',
  'stars-numeric'
] as const;
export type RatingStyle = (typeof ratingStyleValues)[number];

export const ratingStarStepValues = ['half', 'quarter'] as const;
export type RatingStarStep = (typeof ratingStarStepValues)[number];

export const dateStyleValues = ['relative', 'short', 'medium', 'iso'] as const;
export type DateStyle = (typeof dateStyleValues)[number];

export const progressStyleValues = ['text', 'bar', 'percentage', 'bar-text'] as const;
export type ProgressStyle = (typeof progressStyleValues)[number];

export const durationStyleValues = ['minutes', 'hours-minutes', 'clock'] as const;
export type DurationStyle = (typeof durationStyleValues)[number];

export const emptyStyleValues = ['dash', 'blank', 'label'] as const;
export type EmptyStyle = (typeof emptyStyleValues)[number];

export const currencyStyleValues = ['symbol', 'code', 'accounting'] as const;
export type CurrencyStyle = (typeof currencyStyleValues)[number];

export const chipStyleValues = ['color', 'neutral', 'text'] as const;
export type ChipStyle = (typeof chipStyleValues)[number];

export const chipOverflowValues = ['wrap', 'scroll', 'cap'] as const;
export type ChipOverflow = (typeof chipOverflowValues)[number];

export const pillStyleValues = ['badge', 'dot', 'text'] as const;
export type PillStyle = (typeof pillStyleValues)[number];

export const formatStyleValues = ['label', 'icon', 'icon-label'] as const;
export type FormatStyle = (typeof formatStyleValues)[number];

export const booleanStyleValues = ['checkbox', 'icon', 'text'] as const;
export type BooleanStyle = (typeof booleanStyleValues)[number];

export const arrayStyleValues = ['all', 'latest', 'range', 'count'] as const;
export type ArrayStyle = (typeof arrayStyleValues)[number];

export const longTextStyleValues = ['preview', 'icon'] as const;
export type LongTextStyle = (typeof longTextStyleValues)[number];

export const referenceStyleValues = ['badge', 'text'] as const;
export type ReferenceStyle = (typeof referenceStyleValues)[number];

export const tableEditTriggerValues = ['click', 'dblclick', 'readonly'] as const;
export type TableEditTrigger = (typeof tableEditTriggerValues)[number];

const fieldFormattingShape = {
  ratingStyle: z.enum(ratingStyleValues).optional(),
  ratingStarStep: z.enum(ratingStarStepValues).optional(),
  dateStyle: z.enum(dateStyleValues).optional(),
  progressStyle: z.enum(progressStyleValues).optional(),
  progressShowBound: z.boolean().optional(),
  durationStyle: z.enum(durationStyleValues).optional(),
  emptyStyle: z.enum(emptyStyleValues).optional(),
  decimalPrecision: z.number().int().min(0).max(6).nullable().optional(),
  numberGrouping: z.boolean().optional(),
  tabularNumbers: z.boolean().optional(),
  showUnits: z.boolean().optional(),
  currencyStyle: z.enum(currencyStyleValues).optional(),
  currencyTrimZeros: z.boolean().optional(),
  chipStyle: z.enum(chipStyleValues).optional(),
  chipOverflow: z.enum(chipOverflowValues).optional(),
  chipLimit: z.number().int().min(1).max(10).optional(),
  pillStyle: z.enum(pillStyleValues).optional(),
  formatStyle: z.enum(formatStyleValues).optional(),
  booleanStyle: z.enum(booleanStyleValues).optional(),
  arrayStyle: z.enum(arrayStyleValues).optional(),
  longTextStyle: z.enum(longTextStyleValues).optional(),
  referenceStyle: z.enum(referenceStyleValues).optional()
};

export const fieldFormattingOverrideSchema = z
  .strictObject(fieldFormattingShape)
  .refine(
    (override) => Object.keys(override).length > 0,
    'Empty field formatting overrides are not allowed.'
  );
export type FieldFormattingOverride = z.infer<typeof fieldFormattingOverrideSchema>;

const fieldFormattingOverridesSchema = z
  .record(z.string().min(1).max(100), fieldFormattingOverrideSchema)
  .refine((record) => Object.keys(record).length <= 100, 'Too many field formatting overrides.');

const localeSchema = z
  .string()
  .trim()
  .max(35)
  .refine(
    (value) => value === '' || /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(value),
    'Invalid locale tag.'
  );

export const explorerFormattingSchema = z.strictObject({
  ...fieldFormattingShape,
  locale: localeSchema.optional(),
  editTrigger: z.enum(tableEditTriggerValues).optional(),
  fields: fieldFormattingOverridesSchema.optional()
});
export type ExplorerFormatting = z.infer<typeof explorerFormattingSchema>;

const tableColumnOptionSchema = z
  .strictObject({
    align: z.enum(tableColumnAlignValues).optional(),
    wrap: z.boolean().optional(),
    truncate: z.boolean().optional(),
    pin: z.enum(tableColumnPinValues).optional()
  })
  .refine((option) => Object.keys(option).length > 0, 'Empty column options are not allowed.');
export type TableColumnOption = z.infer<typeof tableColumnOptionSchema>;

const tableColumnOptionsSchema = z
  .record(z.string().min(1).max(100), tableColumnOptionSchema)
  .refine((record) => Object.keys(record).length <= 100, 'Too many column options.')
  .refine(
    (record) => record.title?.pin === undefined,
    'Title column stays pinned left and cannot set an explicit pin.'
  );

const tableSettingsSchema = z.strictObject({
  columns: displayFieldListSchema.optional(),
  widths: tableWidthsSchema.optional(),
  density: z.enum(tableDensityValues).optional(),
  thumbnails: z.boolean().optional(),
  columnOptions: tableColumnOptionsSchema.optional()
});
export type TableSettings = z.infer<typeof tableSettingsSchema>;

function defaultCardSettings(): z.infer<typeof cardSettingsSchema> {
  return {
    layout: 'grid',
    width: 165,
    spacing: 20,
    shelfRows: 1,
    radius: 10,
    fit: 'cover',
    artwork: true
  };
}

// Future display tickets extend cardSettings (#98), tableSettings (#99),
// and shared top-level keys renderers (#98), actions (#102), hierarchy (#105), formatting (#108).
const baseExplorerDisplayConfigSchema = z.strictObject({
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.union([cardSettingsSchema, z.strictObject({}).transform(defaultCardSettings)]),
  tableSettings: tableSettingsSchema,
  statusBar: z.boolean().default(true),
  formatting: explorerFormattingSchema.optional()
});
export const explorerDisplayConfigSchema = z.union([
  baseExplorerDisplayConfigSchema,
  baseExplorerDisplayConfigSchema
    .extend({ moveLeadingThe: z.boolean() })
    .transform(({ layout, cardSettings, tableSettings, statusBar, formatting }) => ({
      layout,
      cardSettings,
      tableSettings,
      statusBar,
      ...(formatting !== undefined ? { formatting } : {})
    }))
]);
export type ExplorerDisplayConfig = z.infer<typeof baseExplorerDisplayConfigSchema>;

const explorerConfigV4Schema = z.strictObject({
  version: z.literal(4),
  selectedIds: z.array(uuid).nullable(),
  search: z.string().max(200),
  filter: boundedFilterSchema,
  sorts: z.array(sortRuleSchema).max(20),
  layout: z.enum(explorerLayoutValues),
  cardSettings: z.strictObject({}),
  tableSettings: z.strictObject({})
});

const explorerConfigV3Schema = explorerConfigV4Schema.extend({
  version: z.literal(3),
  membership: explorerConfigV2Schema.shape.membership,
  filter: boundedFilter(100, 8)
});

export type ExplorerFilters = {
  term?: string;
  selectedIds?: readonly string[] | null;
  status?: string;
  priority?: string;
  format?: string;
  tag?: string;
  sort?: string;
  filter?: ExplorerFilterGroup;
  sorts?: readonly ExplorerSortRule[];
  groups?: readonly ExplorerGroupRule[];
  limit?: number | null;
};

export function legacySort(sort: string): ExplorerSortRule {
  switch (sort) {
    case 'Title':
      return { fieldId: 'title', direction: 'asc', missing: 'last' };
    case 'Rating':
      return { fieldId: 'rating', direction: 'desc', missing: 'last' };
    case 'Priority':
      return { fieldId: 'priority', direction: 'asc', missing: 'last' };
    default:
      return { fieldId: 'recent', direction: 'desc', missing: 'last' };
  }
}

export function legacyFilter({
  format,
  status,
  priority,
  tag
}: ExplorerFilters): ExplorerFilterGroup {
  const children: ExplorerFilterPredicate[] = [];
  for (const [fieldId, value] of Object.entries({ format, status, priority, tag })) {
    if (value)
      children.push({
        kind: 'predicate',
        fieldId,
        operator: fieldId === 'tag' ? 'contains' : 'eq',
        value
      });
  }
  return { kind: 'group', op: 'all', children };
}

function withTracking(filter: ExplorerFilterGroup, tracked: boolean | null): ExplorerFilterGroup {
  if (tracked === null) return filter;
  const children = filter.op === 'all' ? filter.children : [filter];
  if (
    children.some(
      (node) =>
        node.kind === 'predicate' &&
        node.fieldId === 'tracked' &&
        node.operator === 'eq' &&
        node.value === tracked
    )
  )
    return filter;
  return {
    kind: 'group',
    op: 'all',
    children: [
      { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: tracked },
      ...children
    ]
  };
}

const legacyV2V3Config = z.union([
  explorerConfigV3Schema,
  explorerConfigV2Schema.transform(({ format, status, priority, tag, sort, ...config }) => ({
    ...config,
    filter: legacyFilter({ format, status, priority, tag }),
    sorts: [legacySort(sort)]
  }))
]);

const legacyV4Config = z.union([
  explorerConfigV4Schema,
  legacyV2V3Config.transform(({ membership, filter, ...config }) => ({
    ...config,
    version: 4 as const,
    filter: withTracking(filter, membership === 'all' ? null : membership === 'tracked')
  }))
]);

export const explorerFilterPresetConfigSchema = z.union([
  explorerQueryConfigSchema,
  legacyV4Config.transform(({ selectedIds, search, filter, sorts }): ExplorerQueryConfig => ({
    selectedIds,
    search,
    filter,
    sorts,
    moveLeadingThe: true
  }))
]);

// Only working views carry reset targets. A saved preset never references another preset.
const explorerWorkingV5Schema = z.strictObject({
  version: z.literal(EXPLORER_CONFIG_VERSION),
  query: explorerQueryConfigSchema,
  display: baseExplorerDisplayConfigSchema,
  appliedPresetId: uuid.optional(),
  appliedDisplayPresetId: uuid.optional()
});
export type ExplorerWorking = z.infer<typeof explorerWorkingV5Schema>;

const legacyWorkingV5DisplayLeadingTheSchema = z.strictObject({
  version: z.literal(EXPLORER_CONFIG_VERSION),
  query: explorerQueryConfigSchema.extend({ moveLeadingThe: z.boolean().optional() }),
  display: baseExplorerDisplayConfigSchema.extend({ moveLeadingThe: z.boolean() }),
  appliedPresetId: uuid.optional(),
  appliedDisplayPresetId: uuid.optional()
});

const legacyWorkingSchema = z.union([
  explorerConfigV4Schema.extend({ appliedPresetId: uuid.optional() }),
  legacyV2V3Config.transform(({ membership, filter, ...config }) => ({
    ...config,
    version: 4 as const,
    filter: withTracking(filter, membership === 'all' ? null : membership === 'tracked'),
    appliedPresetId: undefined as string | undefined
  }))
]);

export const explorerWorkingSchema = z.union([
  explorerWorkingV5Schema,
  legacyWorkingV5DisplayLeadingTheSchema.transform(
    ({
      query,
      display: { moveLeadingThe: legacyLeadingThe, ...display },
      ...rest
    }): ExplorerWorking => ({
      ...rest,
      query: { ...query, moveLeadingThe: query.moveLeadingThe ?? legacyLeadingThe },
      display
    })
  ),
  legacyWorkingSchema.transform(
    ({
      selectedIds,
      search,
      filter,
      sorts,
      layout,
      tableSettings,
      appliedPresetId
    }): ExplorerWorking => ({
      version: EXPLORER_CONFIG_VERSION,
      query: { selectedIds, search, filter, sorts, moveLeadingThe: true },
      display: {
        layout,
        cardSettings: defaultCardSettings(),
        tableSettings,
        statusBar: true
      },
      ...(appliedPresetId ? { appliedPresetId } : {})
    })
  )
]);

export const explorerInstanceSchema = z.strictObject({
  id: uuid,
  name: z.string().trim().min(1).max(120),
  position: z.number().finite(),
  working: explorerWorkingSchema,
  version: z.int32().positive(),
  updatedAt: z.iso.datetime()
});
export type ExplorerInstance = z.infer<typeof explorerInstanceSchema>;

export const explorerMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('working'),
    id: uuid,
    version: z.int32().positive(),
    working: explorerWorkingSchema
  })
]);
export type ExplorerMutation = z.infer<typeof explorerMutationSchema>;

export const explorerStackSchema = z.strictObject({
  revision: z.int32().positive(),
  explorers: z.array(explorerInstanceSchema),
  scope: z
    .strictObject({
      hiddenIds: z.array(uuid),
      aliases: z.record(z.string(), uuid)
    })
    .optional()
});
export type ExplorerStack = z.infer<typeof explorerStackSchema>;

const layoutRevision = z.int32().positive();
const explorerName = z.string().trim().min(1).max(120);
export const explorerLayoutMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('add'),
    revision: layoutRevision,
    id: uuid,
    name: explorerName
  }),
  z.strictObject({
    kind: z.literal('rename'),
    revision: layoutRevision,
    id: uuid,
    name: explorerName
  }),
  z.strictObject({ kind: z.literal('remove'), revision: layoutRevision, id: uuid }),
  z.strictObject({ kind: z.literal('reorder'), revision: layoutRevision, ids: z.array(uuid) })
]);

export const filterPresetStateSchema = z.strictObject({
  kind: z.literal('filter'),
  revision: z.int32().positive(),
  defaultId: uuid.nullable(),
  presets: z.array(
    z.strictObject({ id: uuid, title: explorerName, config: explorerFilterPresetConfigSchema })
  )
});
export const displayPresetStateSchema = z.strictObject({
  kind: z.literal('display'),
  revision: z.int32().positive(),
  defaultId: uuid.nullable(),
  presets: z.array(
    z.strictObject({ id: uuid, title: explorerName, config: explorerDisplayConfigSchema })
  )
});
export const explorerPresetStateSchema = z.discriminatedUnion('kind', [
  filterPresetStateSchema,
  displayPresetStateSchema
]);
export type FilterPresetState = z.infer<typeof filterPresetStateSchema>;
export type DisplayPresetState = z.infer<typeof displayPresetStateSchema>;
export type ExplorerPresetState<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? FilterPresetState : K extends 'display' ? DisplayPresetState : never;
export type ExplorerPresetConfig<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? ExplorerQueryConfig : K extends 'display' ? ExplorerDisplayConfig : never;

export const filterPresetMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('create'),
    id: uuid,
    title: explorerName,
    config: explorerFilterPresetConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('overwrite'),
    id: uuid,
    config: explorerFilterPresetConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('rename'),
    id: uuid,
    title: explorerName,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('remove'),
    id: uuid,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('filter'),
    kind: z.literal('default'),
    id: uuid,
    revision: layoutRevision
  })
]);
export const displayPresetMutationSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('create'),
    id: uuid,
    title: explorerName,
    config: explorerDisplayConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('overwrite'),
    id: uuid,
    config: explorerDisplayConfigSchema,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('rename'),
    id: uuid,
    title: explorerName,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('remove'),
    id: uuid,
    revision: layoutRevision
  }),
  z.strictObject({
    presetKind: z.literal('display'),
    kind: z.literal('default'),
    id: uuid,
    revision: layoutRevision
  })
]);
export const explorerPresetMutationSchema = z.union([
  filterPresetMutationSchema,
  displayPresetMutationSchema
]);
export type FilterPresetMutation = z.infer<typeof filterPresetMutationSchema>;
export type DisplayPresetMutation = z.infer<typeof displayPresetMutationSchema>;
export type ExplorerPresetMutation<K extends ExplorerPresetKind = ExplorerPresetKind> =
  K extends 'filter' ? FilterPresetMutation : K extends 'display' ? DisplayPresetMutation : never;

export function defaultExplorerQueryConfig(tracked: boolean | null = true): ExplorerQueryConfig {
  return {
    selectedIds: null,
    search: '',
    filter: withTracking({ kind: 'group', op: 'all', children: [] }, tracked),
    sorts: [legacySort('Recent')],
    moveLeadingThe: true
  };
}

export function defaultExplorerDisplayConfig(
  layout: ExplorerLayout = 'cards'
): ExplorerDisplayConfig {
  return {
    layout,
    cardSettings: defaultCardSettings(),
    tableSettings: {},
    statusBar: true
  };
}

export function defaultExplorerConfig(
  tracked: boolean | null = true,
  layout: ExplorerLayout = 'cards'
): ExplorerWorking {
  return {
    version: EXPLORER_CONFIG_VERSION,
    query: defaultExplorerQueryConfig(tracked),
    display: defaultExplorerDisplayConfig(layout)
  };
}

export function cloneExplorerConfig(config: ExplorerWorking): ExplorerWorking {
  return structuredClone(config);
}

export function explorerConfigsEqual<
  T extends ExplorerWorking | ExplorerQueryConfig | ExplorerDisplayConfig
>(a: T, b: T): boolean {
  return deepEqual(a, b);
}

export function explorerConfigToFilters(
  config: ExplorerQueryConfig | ExplorerWorking
): ExplorerFilters {
  const query = 'query' in config ? config.query : config;
  return {
    term: query.search,
    selectedIds: query.selectedIds,
    filter: query.filter,
    sorts: query.sorts,
    groups: query.groups,
    limit: query.limit
  };
}
