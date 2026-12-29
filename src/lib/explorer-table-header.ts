import type {
  ExplorerField,
  ExplorerFilterGroup,
  ExplorerFilterNode,
  ExplorerFilterPredicate,
  ExplorerSortRule
} from './explorer';

export const MIN_COLUMN_WIDTH = 60;
export const MAX_COLUMN_WIDTH = 800;

export function clampColumnWidth(width: number, min: number): number {
  const floor = Math.max(MIN_COLUMN_WIDTH, min);
  return Math.round(Math.max(floor, Math.min(MAX_COLUMN_WIDTH, width)));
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

export function reorderTableColumn(
  columns: readonly string[],
  fromId: string,
  targetId: string,
  position: 'before' | 'after',
  hasTitle: boolean
): string[] | null {
  if (fromId === 'title' || fromId === targetId) return null;
  if (targetId === 'title' && position === 'before') return null;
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
