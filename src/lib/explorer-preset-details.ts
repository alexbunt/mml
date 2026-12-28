import {
  resolveExplorerSelection,
  type ExplorerContext,
  type ExplorerDisplayConfig,
  type ExplorerPresetConfig,
  type ExplorerPresetKind,
  type ExplorerQueryConfig
} from './explorer';

export type PresetSettingRow = { key: string; label: string; value: string };

function describeFilter(
  node: ExplorerQueryConfig['filter'] | ExplorerQueryConfig['filter']['children'][number],
  fields: ExplorerContext['fields']
): string {
  if (node.kind === 'predicate') {
    const field = fields.find((item) => item.id === node.fieldId);
    const operator = field?.operators.find((item) => item.id === node.operator);
    return `${field?.label ?? node.fieldId} ${operator?.label ?? node.operator} ${Array.isArray(node.value) ? node.value.join(', ') : String(node.value)}`;
  }
  if (!node.children.length) return `${node.op.toUpperCase()} (empty)`;
  return `${node.op.toUpperCase()} (${node.children.map((child) => describeFilter(child, fields)).join(', ')})`;
}

export function filterPresetSettings(
  config: ExplorerQueryConfig,
  context: ExplorerContext
): { key: keyof ExplorerQueryConfig; label: string; value: string }[] {
  let entries = 'All entries';
  if (config.selectedIds !== null) {
    const selection = resolveExplorerSelection(
      config.selectedIds,
      context.catalog,
      context.aliases
    );
    const titles = context.catalog
      .filter((entry) => selection.ids.has(entry.id))
      .map((entry) => (entry.year ? `${entry.title} (${entry.year})` : entry.title));
    if (selection.unavailableCount) {
      titles.push(
        `${selection.unavailableCount} unavailable selection${selection.unavailableCount === 1 ? '' : 's'}`
      );
    }
    entries = titles.join(', ') || 'None';
  }

  return [
    { key: 'search', label: 'Search', value: config.search || 'No search' },
    { key: 'selectedIds', label: 'Catalog entries', value: entries },
    { key: 'filter', label: 'Filters', value: describeFilter(config.filter, context.fields) },
    {
      key: 'sorts',
      label: 'Sort',
      value:
        config.sorts
          .map(
            (sort) =>
              `${context.fields.find((field) => field.id === sort.fieldId)?.label ?? sort.fieldId} ${sort.direction} (missing ${sort.missing})`
          )
          .join(', ') || 'None'
    },
    {
      key: 'groups',
      label: 'Grouping',
      value:
        config.groups
          ?.map(
            (group) =>
              `${context.fields.find((field) => field.id === group.fieldId)?.label ?? group.fieldId} ${group.direction}${group.bucket ? ` (${group.bucket})` : ''}${group.width ? ` (width ${group.width})` : ''}`
          )
          .join(', ') || 'None'
    },
    ...(config.limit == null
      ? []
      : [{ key: 'limit' as const, label: 'Result limit', value: String(config.limit) }])
  ];
}

export function displayPresetSettings(
  config: ExplorerDisplayConfig
): { key: keyof ExplorerDisplayConfig; label: string; value: string }[] {
  return [
    { key: 'layout', label: 'Layout', value: config.layout === 'cards' ? 'Cards' : 'Table' },
    {
      key: 'cardSettings',
      label: 'Card settings',
      value: `${config.cardSettings.layout}, ${config.cardSettings.width}px wide (2:3), ${config.cardSettings.spacing}px spacing, ${config.cardSettings.shelfRows} shelf ${config.cardSettings.shelfRows === 1 ? 'row' : 'rows'}, ${config.cardSettings.radius}px radius, ${config.cardSettings.fit}, artwork ${config.cardSettings.artwork ? 'shown' : 'hidden'}`
    },
    { key: 'tableSettings', label: 'Table settings', value: 'Default' },
    { key: 'statusBar', label: 'Status bar', value: config.statusBar ? 'Shown' : 'Hidden' },
    {
      key: 'moveLeadingThe',
      label: 'Leading "The"',
      value: config.moveLeadingThe ? '"Title, The"' : '"The Title"'
    }
  ];
}

export function presetSettings<K extends ExplorerPresetKind>(
  kind: K,
  config: ExplorerPresetConfig<K>,
  context: ExplorerContext
): PresetSettingRow[] {
  return kind === 'filter'
    ? filterPresetSettings(config as ExplorerQueryConfig, context)
    : displayPresetSettings(config as ExplorerDisplayConfig);
}
