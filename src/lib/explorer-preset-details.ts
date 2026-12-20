import { resolveExplorerSelection, type ExplorerConfig, type ExplorerContext } from './explorer';

function describeFilter(
  node: ExplorerConfig['filter'] | ExplorerConfig['filter']['children'][number],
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

export function presetSettings(
  config: ExplorerConfig,
  context: ExplorerContext
): { key: Exclude<keyof ExplorerConfig, 'version'>; label: string; value: string }[] {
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
    {
      key: 'membership',
      label: 'Tracking',
      value: { tracked: 'Tracked', all: 'All', untracked: 'Untracked' }[config.membership]
    },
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
    { key: 'layout', label: 'Layout', value: config.layout === 'cards' ? 'Cards' : 'Table' },
    { key: 'cardSettings', label: 'Card settings', value: 'Default' },
    { key: 'tableSettings', label: 'Table settings', value: 'Default' }
  ];
}
