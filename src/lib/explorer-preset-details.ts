import type {
  ExplorerContext,
  ExplorerDisplayConfig,
  ExplorerFilterNode,
  ExplorerPresetConfig,
  ExplorerPresetKind,
  ExplorerQueryConfig
} from './explorer';
import { formatPredicateValue, formatSelectionTitles } from './explorer-status';

export type PresetSettingRow = { key: string; label: string; value: string };

function describeFilter(node: ExplorerFilterNode, fields: ExplorerContext['fields']): string {
  if (node.kind === 'predicate') {
    const field = fields.find((item) => item.id === node.fieldId);
    const operator = field?.operators.find((item) => item.id === node.operator);
    const valueText = formatPredicateValue(node, field);
    return `${field?.label ?? node.fieldId} ${operator?.label ?? node.operator}${valueText ? ` ${valueText}` : ''}`;
  }
  if (!node.children.length) return `${node.op.toUpperCase()} (empty)`;
  return `${node.op.toUpperCase()} (${node.children.map((child) => describeFilter(child, fields)).join(', ')})`;
}

export function filterPresetSettings(
  config: ExplorerQueryConfig,
  context: ExplorerContext
): { key: keyof ExplorerQueryConfig; label: string; value: string }[] {
  const entries =
    config.selectedIds === null
      ? 'All entries'
      : formatSelectionTitles(config.selectedIds, context).titles.join(', ') || 'None';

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
      : [{ key: 'limit' as const, label: 'Result limit', value: String(config.limit) }]),
    {
      key: 'moveLeadingThe',
      label: 'Leading "The"',
      value: config.moveLeadingThe ? '"Title, The"' : '"The Title"'
    }
  ];
}

function formatDisplayFieldList(
  ids: readonly string[],
  fields: ExplorerContext['fields'] | undefined
): string {
  if (!ids.length) return 'none';
  return ids.map((id) => fields?.find((field) => field.id === id)?.label ?? id).join(', ');
}

export function displayPresetSettings(
  config: ExplorerDisplayConfig,
  context?: ExplorerContext
): { key: keyof ExplorerDisplayConfig; label: string; value: string }[] {
  const cardBase = `${config.cardSettings.layout}, ${config.cardSettings.width}px wide (2:3), ${config.cardSettings.spacing}px spacing, ${config.cardSettings.shelfRows} shelf ${config.cardSettings.shelfRows === 1 ? 'row' : 'rows'}, ${config.cardSettings.radius}px radius, ${config.cardSettings.fit}, artwork ${config.cardSettings.artwork ? 'shown' : 'hidden'}`;
  const cardValue =
    config.cardSettings.fields === undefined
      ? cardBase
      : `${cardBase}, fields: ${formatDisplayFieldList(config.cardSettings.fields, context?.fields)}`;
  const { columns, widths, density, thumbnails, columnOptions } = config.tableSettings;
  const widthCount = Object.keys(widths ?? {}).length;
  const optionEntries = Object.entries(columnOptions ?? {});
  const pinnedLeftCount = optionEntries.filter(([, opt]) => opt.pin === 'left').length;
  const pinnedRightCount = optionEntries.filter(([, opt]) => opt.pin === 'right').length;
  const aliasCount = optionEntries.filter(([, opt]) => Boolean(opt.alias)).length;
  const formattedCount = optionEntries.filter(
    ([, opt]) => opt.align !== undefined || opt.wrap !== undefined || opt.truncate !== undefined
  ).length;
  const tableParts: string[] = [];
  if (density && density !== 'comfortable') {
    tableParts.push(`${density[0].toUpperCase() + density.slice(1)} density`);
  }
  if (thumbnails) {
    tableParts.push('Thumbnails shown');
  }
  if (columns !== undefined) {
    tableParts.push(`Columns: ${formatDisplayFieldList(columns, context?.fields)}`);
  }
  if (pinnedLeftCount > 0 || pinnedRightCount > 0) {
    const pinParts: string[] = [];
    if (pinnedLeftCount > 0) pinParts.push(`${pinnedLeftCount} left`);
    if (pinnedRightCount > 0) pinParts.push(`${pinnedRightCount} right`);
    tableParts.push(`Pinned: ${pinParts.join(', ')}`);
  }
  if (aliasCount > 0) {
    tableParts.push(`${aliasCount} ${aliasCount === 1 ? 'alias' : 'aliases'}`);
  }
  if (formattedCount > 0) {
    tableParts.push(`${formattedCount} formatted ${formattedCount === 1 ? 'column' : 'columns'}`);
  }
  if (widthCount > 0) {
    tableParts.push(`${widthCount} resized ${widthCount === 1 ? 'column' : 'columns'}`);
  }
  const tableValue = tableParts.length ? tableParts.join('; ') : 'Default';
  return [
    { key: 'layout', label: 'Layout', value: config.layout === 'cards' ? 'Cards' : 'Table' },
    {
      key: 'cardSettings',
      label: 'Card settings',
      value: cardValue
    },
    { key: 'tableSettings', label: 'Table settings', value: tableValue },
    { key: 'statusBar', label: 'Status bar', value: config.statusBar ? 'Shown' : 'Hidden' }
  ];
}

export function presetSettings<K extends ExplorerPresetKind>(
  kind: K,
  config: ExplorerPresetConfig<K>,
  context: ExplorerContext
): PresetSettingRow[] {
  return kind === 'filter'
    ? filterPresetSettings(config as ExplorerQueryConfig, context)
    : displayPresetSettings(config as ExplorerDisplayConfig, context);
}
