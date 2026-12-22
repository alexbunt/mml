import {
  resolveExplorerSelection,
  type ExplorerContext,
  type ExplorerField,
  type ExplorerFilterGroup,
  type ExplorerFilterNode,
  type ExplorerFilterPredicate,
  type ExplorerQueryConfig,
  type ExplorerSortRule
} from './explorer';
import { formatCurrencyValue } from './iso-currency';

export type SelectionChip = {
  label: string;
  title: string;
  hasUnavailable: boolean;
};

export type FilterChip = {
  key: string;
  index: number | null;
  label: string;
  title: string;
  invalid: boolean;
};

export type SortChip = {
  index: number;
  fieldId: string;
  label: string;
  direction: ExplorerSortRule['direction'];
  missing: ExplorerSortRule['missing'];
  title: string;
  invalid: boolean;
};

const groupLabels: Record<ExplorerFilterGroup['op'], string> = {
  all: 'All',
  any: 'Any',
  none: 'None'
};

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) return false;
  return leftKeys.every((key) => Object.hasOwn(right, key) && deepEqual(left[key], right[key]));
}

function formatPredicateValue(
  predicate: ExplorerFilterPredicate,
  field: ExplorerField | undefined
): string {
  const { value } = predicate;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.join(', ');
  const optionLabel = field?.options?.find((option) => option.value === String(value))?.label;
  if (optionLabel) return optionLabel;
  if (field?.currency) return formatCurrencyValue(String(value), field.currency);
  return `${value}${field?.unit ?? ''}`;
}

function isNodeInvalid(node: ExplorerFilterNode, fields: readonly ExplorerField[]): boolean {
  if (node.kind === 'group') return node.children.some((child) => isNodeInvalid(child, fields));
  const field = fields.find((item) => item.id === node.fieldId);
  const operator = field?.operators.find((item) => item.id === node.operator);
  return !field || !operator;
}

function formatPredicate(
  predicate: ExplorerFilterPredicate,
  fields: readonly ExplorerField[]
): { label: string; title: string; invalid: boolean } {
  const field = fields.find((item) => item.id === predicate.fieldId);
  const operator = field?.operators.find((item) => item.id === predicate.operator);
  const invalid = !field || !operator;
  const fieldLabel = field?.label ?? predicate.fieldId;
  const valueText = formatPredicateValue(predicate, field);
  const full = `${fieldLabel} ${operator?.label ?? predicate.operator}${valueText ? ` ${valueText}` : ''}`;

  if (invalid) return { label: full, title: full, invalid: true };

  let label: string;
  switch (predicate.operator) {
    case 'eq':
      label = `${fieldLabel}: ${valueText}`;
      break;
    case 'neq':
      label = `${fieldLabel} ≠ ${valueText}`;
      break;
    case 'contains':
      label =
        field.id === 'tag' ? `${fieldLabel}: ${valueText}` : `${fieldLabel} contains ${valueText}`;
      break;
    case 'not_contains':
      label = `${fieldLabel} excludes ${valueText}`;
      break;
    case 'gt':
      label = `${fieldLabel} > ${valueText}`;
      break;
    case 'gte':
      label = `${fieldLabel} ≥ ${valueText}`;
      break;
    case 'lt':
      label = `${fieldLabel} < ${valueText}`;
      break;
    case 'lte':
      label = `${fieldLabel} ≤ ${valueText}`;
      break;
    default:
      label = full;
  }

  return { label, title: full, invalid: false };
}

function formatNode(
  node: ExplorerFilterNode,
  fields: readonly ExplorerField[]
): { label: string; title: string; invalid: boolean } {
  if (node.kind === 'predicate') return formatPredicate(node, fields);

  const opLabel = groupLabels[node.op];
  const invalid = isNodeInvalid(node, fields);
  if (!node.children.length) {
    const empty = `${opLabel} (empty)`;
    return { label: empty, title: empty, invalid };
  }

  const children = node.children.map((child) => formatNode(child, fields));
  const joiner = node.op === 'any' ? ' OR ' : ', ';
  const title = `${opLabel}: ${children.map((child) => child.title).join(joiner)}`;
  const label =
    children.length === 1
      ? `${opLabel}: ${children[0].label}`
      : `${opLabel} (${children.length} rules)`;

  return { label, title, invalid };
}

export function buildSelectionChip(
  selectedIds: ExplorerQueryConfig['selectedIds'],
  context: Pick<ExplorerContext, 'catalog' | 'aliases'>,
  baselineSelectedIds: ExplorerQueryConfig['selectedIds'] = null
): SelectionChip | null {
  if (selectedIds === null || deepEqual(selectedIds, baselineSelectedIds)) return null;
  const selection = resolveExplorerSelection(selectedIds, context.catalog, context.aliases);
  const count = selection.ids.size;
  const unavailable = selection.unavailableCount;

  let label: string;
  if (count === 0 && unavailable === 0) {
    label = 'Selection: none';
  } else if (unavailable > 0) {
    label =
      count > 0
        ? `Selection: ${count} (+${unavailable} unavailable)`
        : `Selection: ${unavailable} unavailable`;
  } else {
    label = `Selection: ${count} ${count === 1 ? 'entry' : 'entries'}`;
  }

  const titles = context.catalog
    .filter((entry) => selection.ids.has(entry.id))
    .slice(0, 5)
    .map((entry) => (entry.year ? `${entry.title} (${entry.year})` : entry.title));
  if (count > titles.length) titles.push(`+${count - titles.length} more`);
  if (unavailable > 0) {
    titles.push(`${unavailable} unavailable ${unavailable === 1 ? 'selection' : 'selections'}`);
  }
  const title = titles.length
    ? `Catalog selection: ${titles.join(', ')}`
    : 'Catalog selection: none';

  return { label, title, hasUnavailable: unavailable > 0 };
}

export function buildFilterChips(
  filter: ExplorerFilterGroup,
  fields: readonly ExplorerField[],
  baselineFilter?: ExplorerFilterGroup | null
): FilterChip[] {
  if (baselineFilter === null) return [];
  if (baselineFilter && deepEqual(filter, baselineFilter)) return [];

  if (filter.op === 'all') {
    const remainingBaseline = baselineFilter?.op === 'all' ? [...baselineFilter.children] : [];
    const chips: FilterChip[] = [];
    for (let index = 0; index < filter.children.length; index++) {
      const child = filter.children[index];
      const matchIndex = remainingBaseline.findIndex((candidate) => deepEqual(child, candidate));
      if (matchIndex >= 0) {
        remainingBaseline.splice(matchIndex, 1);
        continue;
      }
      chips.push({
        key: `child-${index}`,
        index,
        ...formatNode(child, fields)
      });
    }
    return chips;
  }

  if (filter.children.length === 0 && filter.op === 'none') return [];

  const formatted = formatNode(filter, fields);
  return [{ key: 'root', index: null, ...formatted }];
}

export function buildSortChips(
  sorts: readonly ExplorerSortRule[],
  fields: readonly ExplorerField[],
  baselineSorts?: readonly ExplorerSortRule[] | null
): SortChip[] {
  if (baselineSorts === null) return [];
  if (baselineSorts && deepEqual(sorts, baselineSorts)) return [];

  return sorts.map((rule, index) => {
    const field = fields.find((item) => item.id === rule.fieldId && item.sortable);
    const label = field?.label ?? rule.fieldId;
    const dirLabel = rule.direction === 'asc' ? 'ascending' : 'descending';
    const title = field
      ? `Sort by ${label} (${dirLabel}, missing ${rule.missing})`
      : `Unknown or unsortable field: ${rule.fieldId}`;
    return {
      index,
      fieldId: rule.fieldId,
      label,
      direction: rule.direction,
      missing: rule.missing,
      title,
      invalid: !field
    };
  });
}

export function removeFilterChip(
  filter: ExplorerFilterGroup,
  index: number | null
): ExplorerFilterGroup {
  if (index === null) return { kind: 'group', op: 'all', children: [] };
  return { ...filter, children: filter.children.filter((_, i) => i !== index) };
}

export function flipSortDirection(
  sorts: readonly ExplorerSortRule[],
  index: number
): ExplorerSortRule[] {
  return sorts.map((rule, i) =>
    i === index ? { ...rule, direction: rule.direction === 'asc' ? 'desc' : 'asc' } : rule
  );
}

export function removeSortRule(
  sorts: readonly ExplorerSortRule[],
  index: number
): ExplorerSortRule[] {
  return sorts.filter((_, i) => i !== index);
}

export function reorderSorts(
  sorts: readonly ExplorerSortRule[],
  from: number,
  to: number
): ExplorerSortRule[] {
  if (from === to || from < 0 || from >= sorts.length || to < 0 || to >= sorts.length) {
    return [...sorts];
  }
  const next = [...sorts];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}
