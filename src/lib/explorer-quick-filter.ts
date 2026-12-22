import type {
  ExplorerField,
  ExplorerFieldCategory,
  ExplorerFilterGroup,
  ExplorerFilterPredicate
} from './explorer';

export type QuickFilterTokenKind =
  'whitespace' | 'text' | 'flag' | 'operator' | 'value' | 'invalid';

export type QuickFilterToken = {
  kind: QuickFilterTokenKind;
  start: number;
  end: number;
  text: string;
  quoted?: boolean;
  error?: string;
};

export type QuickFilterError = {
  start: number;
  end: number;
  text: string;
  message: string;
};

export type ParsedQuickFilter = {
  tokens: QuickFilterToken[];
  predicates: ExplorerFilterPredicate[];
  predicateSpans: Array<{
    start: number;
    end: number;
    predicate: ExplorerFilterPredicate;
  }>;
  errors: QuickFilterError[];
  textTerm: string;
  remainingAfterCommit: string;
};

export type QuickFilterCompletionKind = 'field' | 'operator' | 'value';

export type QuickFilterCompletionItem = {
  kind: QuickFilterCompletionKind;
  id: string;
  label: string;
  detail?: string;
  description?: string;
  group?: string;
  insertText: string;
  replaceStart: number;
  replaceEnd: number;
  reopenAfter?: boolean;
};

export type QuickFilterCompletions = {
  stage: QuickFilterCompletionKind;
  items: QuickFilterCompletionItem[];
} | null;

const CLI_OPERATORS = ['!==', '==', '!=', '>=', '<=', '!~', '=', '~', '>', '<'] as const;
type CliOperatorSymbol = (typeof CLI_OPERATORS)[number];

const CATEGORY_ORDER: readonly ExplorerFieldCategory[] = [
  'catalog',
  'tracking',
  'ownership',
  'derived',
  'custom'
];

const CATEGORY_LABELS: Record<ExplorerFieldCategory, string> = {
  catalog: 'Catalog',
  tracking: 'Tracking',
  ownership: 'Ownership',
  derived: 'Derived',
  custom: 'Custom'
};

type CliOperatorSpec = {
  symbol: CliOperatorSymbol;
  description: string;
};

function isSmartContainsField(field: ExplorerField): boolean {
  return field.type === 'string' && !field.options?.length && field.operators[0]?.id === 'contains';
}

function mapCliOperator(symbol: CliOperatorSymbol, field: ExplorerField): string {
  const smartContains = isSmartContainsField(field);
  switch (symbol) {
    case '=':
      return smartContains ? 'contains' : 'eq';
    case '!=':
      return smartContains ? 'not_contains' : 'neq';
    case '==':
      return 'eq';
    case '!==':
      return 'neq';
    case '~':
      return 'contains';
    case '!~':
      return 'not_contains';
    case '>':
      return 'gt';
    case '>=':
      return 'gte';
    case '<':
      return 'lt';
    case '<=':
      return 'lte';
  }
}

function getCliOperatorsForField(field: ExplorerField): CliOperatorSpec[] {
  const has = (opId: string) => field.operators.some((op) => op.id === opId);
  const specs: CliOperatorSpec[] = [];
  const smartContains = isSmartContainsField(field);

  if (smartContains) {
    if (has('contains')) specs.push({ symbol: '=', description: 'contains' });
    if (has('not_contains')) specs.push({ symbol: '!=', description: 'does not contain' });
    if (has('eq')) specs.push({ symbol: '==', description: 'is (exact)' });
    if (has('neq')) specs.push({ symbol: '!==', description: 'is not (exact)' });
  } else {
    if (has('eq')) specs.push({ symbol: '=', description: 'is' });
    if (has('neq')) specs.push({ symbol: '!=', description: 'is not' });
    if (has('gt')) specs.push({ symbol: '>', description: 'greater than' });
    if (has('gte')) specs.push({ symbol: '>=', description: 'at least' });
    if (has('lt')) specs.push({ symbol: '<', description: 'less than' });
    if (has('lte')) specs.push({ symbol: '<=', description: 'at most' });
    if (has('contains')) specs.push({ symbol: '~', description: 'contains' });
    if (has('not_contains')) specs.push({ symbol: '!~', description: 'does not contain' });
  }

  return specs;
}

export function resolveCliField(
  name: string,
  fields: readonly ExplorerField[]
): ExplorerField | undefined {
  const needle = name.trim().toLowerCase();
  if (!needle) return undefined;
  return (
    fields.find((field) => field.cliFlag.toLowerCase() === needle) ??
    fields.find((field) => field.cliAliases?.some((alias) => alias.toLowerCase() === needle)) ??
    fields.find((field) => field.id.toLowerCase() === needle)
  );
}

function matchOperatorAt(input: string, index: number): CliOperatorSymbol | null {
  for (const symbol of CLI_OPERATORS) {
    if (input.startsWith(symbol, index)) return symbol;
  }
  return null;
}

function scanValue(
  input: string,
  start: number
): {
  end: number;
  raw: string;
  value: string;
  quoted: boolean;
  unclosedQuote: boolean;
  trailingAfterQuote: boolean;
} {
  if (start >= input.length || /\s/.test(input[start]!)) {
    return {
      end: start,
      raw: '',
      value: '',
      quoted: false,
      unclosedQuote: false,
      trailingAfterQuote: false
    };
  }

  const first = input[start]!;
  if (first === '"' || first === "'") {
    let i = start + 1;
    let unescaped = '';
    let closed = false;
    while (i < input.length) {
      const ch = input[i]!;
      if (ch === '\\' && i + 1 < input.length) {
        unescaped += input[i + 1]!;
        i += 2;
        continue;
      }
      if (ch === first) {
        i += 1;
        closed = true;
        break;
      }
      unescaped += ch;
      i += 1;
    }
    if (!closed) {
      return {
        end: input.length,
        raw: input.slice(start),
        value: unescaped,
        quoted: true,
        unclosedQuote: true,
        trailingAfterQuote: false
      };
    }
    if (i < input.length && !/\s/.test(input[i]!)) {
      while (i < input.length && !/\s/.test(input[i]!)) i += 1;
      return {
        end: i,
        raw: input.slice(start, i),
        value: unescaped,
        quoted: true,
        unclosedQuote: false,
        trailingAfterQuote: true
      };
    }
    return {
      end: i,
      raw: input.slice(start, i),
      value: unescaped,
      quoted: true,
      unclosedQuote: false,
      trailingAfterQuote: false
    };
  }

  let i = start;
  while (i < input.length && !/\s/.test(input[i]!)) i += 1;
  const raw = input.slice(start, i);
  return {
    end: i,
    raw,
    value: raw,
    quoted: false,
    unclosedQuote: false,
    trailingAfterQuote: false
  };
}

function scanFlagRest(input: string, start: number): number {
  let i = start;
  while (i < input.length && !/\s/.test(input[i]!)) {
    const ch = input[i]!;
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < input.length) {
        if (input[i] === '\\' && i + 1 < input.length) {
          i += 2;
          continue;
        }
        if (input[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return i;
}

function parseTypedValue(
  field: ExplorerField,
  valueType: ExplorerField['operators'][number]['valueType'],
  value: string,
  quoted: boolean
): { ok: true; value: string | number | boolean } | { ok: false; message: string } {
  if (!quoted && value === '') {
    return { ok: false, message: `Missing value for --${field.cliFlag}` };
  }

  if (valueType === 'number' || field.type === 'number') {
    const trimmed = value.trim();
    const parsed = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(parsed)) {
      return { ok: false, message: `"${value}" is not a valid number for --${field.cliFlag}` };
    }
    return { ok: true, value: parsed };
  }

  if (valueType === 'boolean' || field.type === 'boolean') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === 'yes' || lower === '1') return { ok: true, value: true };
    if (lower === 'false' || lower === 'no' || lower === '0') return { ok: true, value: false };
    return {
      ok: false,
      message: `"${value}" is not a valid boolean for --${field.cliFlag} (use true or false)`
    };
  }

  if (field.options) {
    const lower = value.toLowerCase();
    const labels = field.options.filter((item) => item.label.toLowerCase() === lower);
    const option =
      field.options.find((item) => item.value.toLowerCase() === lower) ??
      (labels.length === 1 ? labels[0] : undefined);
    if (!option) {
      return { ok: false, message: `"${value}" is not a valid option for --${field.cliFlag}` };
    }
    return { ok: true, value: option.value };
  }

  if (field.type === 'date' && value.trim() === '') {
    return { ok: false, message: `Missing value for --${field.cliFlag}` };
  }

  if (value.length > 200) {
    return { ok: false, message: `Value for --${field.cliFlag} exceeds 200 characters` };
  }

  return { ok: true, value };
}

export function parseQuickFilter(
  input: string,
  fields: readonly ExplorerField[]
): ParsedQuickFilter {
  const tokens: QuickFilterToken[] = [];
  const predicates: ExplorerFilterPredicate[] = [];
  const predicateSpans: ParsedQuickFilter['predicateSpans'] = [];
  const errors: QuickFilterError[] = [];
  const textParts: string[] = [];
  const remainingParts: string[] = [];

  const pushInvalid = (start: number, end: number, message: string) => {
    const text = input.slice(start, end);
    tokens.push({ kind: 'invalid', start, end, text, error: message });
    errors.push({ start, end, text, message });
    remainingParts.push(text);
  };

  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input[i]!)) {
      const start = i;
      while (i < input.length && /\s/.test(input[i]!)) i += 1;
      tokens.push({ kind: 'whitespace', start, end: i, text: input.slice(start, i) });
      continue;
    }

    if (input.startsWith('--', i)) {
      const start = i;
      const nameStart = i + 2;
      let j = nameStart;
      while (j < input.length && !/[\s=!~><"']/.test(input[j]!)) j += 1;
      const rawName = input.slice(nameStart, j);

      // Bare flag (no operator or quote follows)
      if (j === input.length || /\s/.test(input[j]!)) {
        i = j;
        if (!rawName) {
          pushInvalid(start, j, 'Enter a field name after "--"');
          continue;
        }
        const direct = resolveCliField(rawName, fields);
        if (direct) {
          if (direct.type === 'boolean') {
            const predicate: ExplorerFilterPredicate = {
              kind: 'predicate',
              fieldId: direct.id,
              operator: 'eq',
              value: true
            };
            tokens.push({ kind: 'flag', start, end: j, text: input.slice(start, j) });
            predicates.push(predicate);
            predicateSpans.push({ start, end: j, predicate });
          } else {
            pushInvalid(start, j, `Missing operator and value for --${direct.cliFlag}`);
          }
          continue;
        }

        if (rawName.toLowerCase().startsWith('no-')) {
          const negated = resolveCliField(rawName.slice(3), fields);
          if (negated) {
            if (negated.type === 'boolean') {
              const predicate: ExplorerFilterPredicate = {
                kind: 'predicate',
                fieldId: negated.id,
                operator: 'eq',
                value: false
              };
              tokens.push({ kind: 'flag', start, end: j, text: input.slice(start, j) });
              predicates.push(predicate);
              predicateSpans.push({ start, end: j, predicate });
            } else {
              pushInvalid(
                start,
                j,
                `"--${rawName}" negation shorthand is only supported for boolean fields`
              );
            }
            continue;
          }
        }

        pushInvalid(start, j, `Unknown field "--${rawName}"`);
        continue;
      }

      // Operator or unexpected punctuation follows
      const opSymbol = matchOperatorAt(input, j);
      if (!opSymbol) {
        const end = scanFlagRest(input, j);
        i = end;
        if (!rawName) {
          pushInvalid(start, end, 'Enter a field name after "--"');
        } else {
          const field = resolveCliField(rawName, fields);
          if (!field) {
            pushInvalid(start, end, `Unknown field "--${rawName}"`);
          } else {
            pushInvalid(start, end, `Invalid operator for --${field.cliFlag}`);
          }
        }
        continue;
      }

      const opEnd = j + opSymbol.length;
      const scanned = scanValue(input, opEnd);
      const end = scanned.end;
      i = end;

      if (!rawName) {
        pushInvalid(start, end, 'Enter a field name after "--"');
        continue;
      }

      const field = resolveCliField(rawName, fields);
      if (!field) {
        if (rawName.toLowerCase().startsWith('no-')) {
          const negated = resolveCliField(rawName.slice(3), fields);
          if (negated && negated.type === 'boolean') {
            pushInvalid(
              start,
              end,
              `Do not combine "--no-" with "${opSymbol}"; use --${negated.cliFlag}=false or --no-${negated.cliFlag}`
            );
            continue;
          }
        }
        pushInvalid(start, end, `Unknown field "--${rawName}"`);
        continue;
      }

      const mappedOp = mapCliOperator(opSymbol, field);
      const opDef = field.operators.find((op) => op.id === mappedOp);
      if (!opDef) {
        pushInvalid(start, end, `Operator "${opSymbol}" is not supported for --${field.cliFlag}`);
        continue;
      }

      if (scanned.unclosedQuote) {
        pushInvalid(start, end, 'Unclosed quote');
        continue;
      }

      if (scanned.trailingAfterQuote) {
        pushInvalid(start, end, 'Unexpected characters after closing quote');
        continue;
      }

      const parsedValue = parseTypedValue(field, opDef.valueType, scanned.value, scanned.quoted);
      if (!parsedValue.ok) {
        pushInvalid(start, end, parsedValue.message);
        continue;
      }

      const predicate: ExplorerFilterPredicate = {
        kind: 'predicate',
        fieldId: field.id,
        operator: mappedOp,
        value: parsedValue.value
      };
      tokens.push({ kind: 'flag', start, end: j, text: input.slice(start, j) });
      tokens.push({ kind: 'operator', start: j, end: opEnd, text: opSymbol });
      tokens.push({
        kind: 'value',
        start: opEnd,
        end,
        text: input.slice(opEnd, end),
        ...(scanned.quoted ? { quoted: true } : {})
      });
      predicates.push(predicate);
      predicateSpans.push({ start, end, predicate });
      continue;
    }

    // Plain text token
    const start = i;
    while (i < input.length && !/\s/.test(input[i]!)) i += 1;
    const text = input.slice(start, i);
    tokens.push({ kind: 'text', start, end: i, text });
    textParts.push(text);
    remainingParts.push(text);
  }

  return {
    tokens,
    predicates,
    predicateSpans,
    errors,
    textTerm: textParts.join(' '),
    remainingAfterCommit: remainingParts.join(' ')
  };
}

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

export function mergeQuickFilterPredicates(
  group: ExplorerFilterGroup,
  predicates: readonly ExplorerFilterPredicate[]
): ExplorerFilterGroup {
  if (predicates.length === 0) return group;

  const deduped: ExplorerFilterPredicate[] = [];
  for (const predicate of predicates) {
    if (!deduped.some((existing) => deepEqual(existing, predicate))) {
      deduped.push(predicate);
    }
  }

  if (group.op === 'all') {
    const additions = deduped.filter(
      (predicate) => !group.children.some((child) => deepEqual(child, predicate))
    );
    if (additions.length === 0) return group;
    return {
      ...group,
      children: [...group.children, ...additions]
    };
  }

  return {
    kind: 'group',
    op: 'all',
    children: [group, ...deduped]
  };
}

type Segment = {
  whitespace: boolean;
  start: number;
  end: number;
};

function scanSegments(input: string): Segment[] {
  const segments: Segment[] = [];
  let i = 0;
  while (i < input.length) {
    if (/\s/.test(input[i]!)) {
      const start = i;
      while (i < input.length && /\s/.test(input[i]!)) i += 1;
      segments.push({ whitespace: true, start, end: i });
      continue;
    }
    const start = i;
    if (input.startsWith('--', i)) {
      let j = i + 2;
      while (j < input.length && !/[\s=!~><"']/.test(input[j]!)) j += 1;
      const opSymbol = matchOperatorAt(input, j);
      if (opSymbol) {
        const scanned = scanValue(input, j + opSymbol.length);
        i = scanned.end;
      } else {
        i = scanFlagRest(input, j);
      }
    } else {
      while (i < input.length && !/\s/.test(input[i]!)) i += 1;
    }
    segments.push({ whitespace: false, start, end: i });
  }
  return segments;
}

function formatCliValue(value: string): string {
  if (value === '' || /[\s"'=!~><\\]/.test(value)) {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return value;
}

function unescapeTypedValuePrefix(raw: string): string {
  if (!raw.length) return '';
  const first = raw[0]!;
  if (first !== '"' && first !== "'") return raw;
  let result = '';
  let i = 1;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length) {
      result += raw[i + 1]!;
      i += 2;
      continue;
    }
    if (ch === first) break;
    result += ch;
    i += 1;
  }
  return result;
}

function fieldMatchScore(field: ExplorerField, query: string): number {
  if (!query) return 1;
  const flag = field.cliFlag.toLowerCase();
  const label = field.label.toLowerCase();
  const id = field.id.toLowerCase();
  const aliases = field.cliAliases?.map((alias) => alias.toLowerCase()) ?? [];
  const category = CATEGORY_LABELS[field.category].toLowerCase();

  if (flag === query) return 6;
  if (flag.startsWith(query)) return 5;
  if (aliases.some((alias) => alias.startsWith(query))) return 4;
  if (label.startsWith(query)) return 3;
  if (flag.includes(query) || aliases.some((alias) => alias.includes(query))) return 2;
  if (label.includes(query) || id.includes(query) || category.includes(query)) return 1;
  return 0;
}

function buildFieldCompletions(
  fields: readonly ExplorerField[],
  query: string,
  replaceStart: number,
  replaceEnd: number,
  options: {
    isEnabled?: (field: ExplorerField) => boolean;
    negated?: boolean;
    hasExistingOp?: boolean;
  }
): QuickFilterCompletions {
  const normalizedQuery = query.toLowerCase();
  const negated = Boolean(options.negated);
  const scored: Array<{ field: ExplorerField; score: number; order: number }> = [];

  fields.forEach((field, order) => {
    if (negated && field.type !== 'boolean') return;
    const score = fieldMatchScore(field, normalizedQuery);
    if (score > 0) scored.push({ field, score, order });
  });

  if (scored.length === 0) return null;

  const sortBucket = (bucket: typeof scored) =>
    bucket.sort((a, b) => b.score - a.score || a.order - b.order);

  const toItem = (field: ExplorerField, group: string): QuickFilterCompletionItem => {
    const ops = getCliOperatorsForField(field)
      .map((op) => op.symbol)
      .join(' ');
    let insertText: string;
    let reopenAfter: boolean;
    if (negated) {
      insertText = `--no-${field.cliFlag} `;
      reopenAfter = false;
    } else if (options.hasExistingOp) {
      insertText = `--${field.cliFlag}`;
      reopenAfter = false;
    } else if (field.type === 'number' || field.type === 'date') {
      insertText = `--${field.cliFlag}`;
      reopenAfter = true;
    } else if (field.type === 'boolean') {
      insertText = `--${field.cliFlag}=`;
      reopenAfter = true;
    } else if (field.suggestions?.length) {
      insertText = `--${field.cliFlag}=`;
      reopenAfter = true;
    } else {
      insertText = `--${field.cliFlag}=`;
      reopenAfter = false;
    }

    return {
      kind: 'field',
      id: negated ? `no-${field.id}` : field.id,
      label: negated ? `--no-${field.cliFlag}` : `--${field.cliFlag}`,
      detail: negated ? 'boolean · shorthand (false)' : `${field.type} · ${ops}`,
      description: field.label,
      group,
      insertText,
      replaceStart,
      replaceEnd,
      reopenAfter
    };
  };

  const items: QuickFilterCompletionItem[] = [];
  if (options.isEnabled) {
    const frequent = sortBucket(scored.filter(({ field }) => options.isEnabled!(field)));
    for (const { field } of frequent) items.push(toItem(field, 'Frequent'));

    const remaining = scored.filter(({ field }) => !options.isEnabled!(field));
    for (const category of CATEGORY_ORDER) {
      const bucket = sortBucket(remaining.filter(({ field }) => field.category === category));
      for (const { field } of bucket) items.push(toItem(field, CATEGORY_LABELS[category]));
    }
  } else {
    for (const category of CATEGORY_ORDER) {
      const bucket = sortBucket(scored.filter(({ field }) => field.category === category));
      for (const { field } of bucket) items.push(toItem(field, CATEGORY_LABELS[category]));
    }
  }

  return items.length ? { stage: 'field', items } : null;
}

function buildOperatorCompletions(
  field: ExplorerField,
  typedOp: string,
  replaceStart: number,
  replaceEnd: number
): QuickFilterCompletions {
  const validOps = getCliOperatorsForField(field);
  const matching = typedOp ? validOps.filter((op) => op.symbol.startsWith(typedOp)) : validOps;
  if (!matching.length) return null;

  const reopenAfter = Boolean(field.suggestions?.length);
  return {
    stage: 'operator',
    items: matching.map((op) => ({
      kind: 'operator',
      id: op.symbol,
      label: op.symbol,
      description: op.description,
      insertText: op.symbol,
      replaceStart,
      replaceEnd,
      reopenAfter
    }))
  };
}

function buildValueCompletions(
  field: ExplorerField,
  prefix: string,
  replaceStart: number,
  replaceEnd: number
): QuickFilterCompletions {
  if (!field.suggestions?.length) return null;
  const needle = prefix.toLowerCase();
  const scored: Array<{
    option: { value: string; label: string };
    score: number;
    order: number;
  }> = [];

  field.suggestions.forEach((option, order) => {
    const valueLower = option.value.toLowerCase();
    const labelLower = option.label.toLowerCase();
    let score = 0;
    if (!needle) score = 1;
    else if (valueLower === needle || labelLower === needle) score = 4;
    else if (valueLower.startsWith(needle) || labelLower.startsWith(needle)) score = 3;
    else if (valueLower.includes(needle) || labelLower.includes(needle)) score = 2;
    if (score > 0) scored.push({ option, score, order });
  });

  if (!scored.length) return null;
  scored.sort((a, b) => b.score - a.score || a.order - b.order);

  const isCustomChoice = field.category === 'custom' && Boolean(field.options?.length);
  return {
    stage: 'value',
    items: scored.map(({ option }) => {
      const uniqueCustomLabel =
        isCustomChoice &&
        field.options!.filter((item) => item.label.toLowerCase() === option.label.toLowerCase())
          .length === 1;
      const insertValue = uniqueCustomLabel ? option.label : option.value;
      return {
        kind: 'value',
        id: option.value,
        label: option.label,
        ...(!uniqueCustomLabel && option.label.toLowerCase() !== option.value.toLowerCase()
          ? { detail: option.value }
          : {}),
        insertText: `${formatCliValue(insertValue)} `,
        replaceStart,
        replaceEnd,
        reopenAfter: false
      };
    })
  };
}

export function getQuickFilterCompletions(
  input: string,
  cursor: number,
  fields: readonly ExplorerField[],
  options?: {
    isEnabled?: (field: ExplorerField) => boolean;
    force?: boolean;
  }
): QuickFilterCompletions {
  const pos = Math.max(0, Math.min(cursor, input.length));
  const force = Boolean(options?.force);

  if (!input.length) {
    return force
      ? buildFieldCompletions(fields, '', 0, 0, { isEnabled: options?.isEnabled })
      : null;
  }

  const segments = scanSegments(input);
  // Prefer a non-whitespace segment when cursor is right at its end (e.g. "--year| ").
  let active: Segment | undefined = segments.find(
    (seg) => !seg.whitespace && pos > seg.start && pos <= seg.end
  );
  if (!active) {
    active = segments.find((seg) => pos >= seg.start && pos <= seg.end);
  }

  if (!active || active.whitespace) {
    return force
      ? buildFieldCompletions(fields, '', pos, pos, { isEnabled: options?.isEnabled })
      : null;
  }

  // Cursor is at the very start of a non-whitespace token (after start of string or whitespace)
  if (pos === active.start) {
    return force
      ? buildFieldCompletions(fields, '', pos, pos, { isEnabled: options?.isEnabled })
      : null;
  }

  if (!input.startsWith('--', active.start)) {
    return null;
  }

  // Cursor is inside the leading "--" (e.g. "-|-")
  if (pos < active.start + 2) {
    return force
      ? buildFieldCompletions(fields, '', active.start, active.end, {
          isEnabled: options?.isEnabled
        })
      : null;
  }

  const nameStart = active.start + 2;
  let nameEnd = nameStart;
  while (nameEnd < active.end && !/[\s=!~><"']/.test(input[nameEnd]!)) nameEnd += 1;

  const rawName = input.slice(nameStart, nameEnd);
  const fullOp = nameEnd < active.end ? matchOperatorAt(input, nameEnd) : null;
  const partialOp = !fullOp && nameEnd < active.end && input[nameEnd] === '!' ? '!' : null;
  const opEnd = fullOp ? nameEnd + fullOp.length : partialOp ? nameEnd + 1 : nameEnd;
  const hasExistingOp = Boolean(fullOp || partialOp);

  // Stage 1 (field) or Stage 2 (operator right after a complete valid flag)
  if (pos <= nameEnd) {
    const typedName = input.slice(nameStart, pos);

    // Cursor right at the end of a recognized --flag -> Stage 2 (operators)
    if (pos === nameEnd && rawName.length > 0) {
      const rawLower = rawName.toLowerCase();
      const exactField = resolveCliField(rawName, fields);
      const isPrefixOfCanonical =
        exactField !== undefined &&
        exactField.cliFlag.toLowerCase() !== rawLower &&
        exactField.cliFlag.toLowerCase().startsWith(rawLower);
      if (exactField && !isPrefixOfCanonical) {
        return buildOperatorCompletions(exactField, '', nameEnd, hasExistingOp ? opEnd : nameEnd);
      }
      if (rawLower.startsWith('no-')) {
        const negatedRaw = rawName.slice(3);
        const negatedLower = negatedRaw.toLowerCase();
        const negatedField = resolveCliField(negatedRaw, fields);
        const isNegatedPrefixOfCanonical =
          negatedField !== undefined &&
          negatedField.cliFlag.toLowerCase() !== negatedLower &&
          negatedField.cliFlag.toLowerCase().startsWith(negatedLower);
        if (negatedField?.type === 'boolean' && !isNegatedPrefixOfCanonical) return null;
      }
    }

    if (typedName.toLowerCase().startsWith('no-')) {
      return buildFieldCompletions(fields, typedName.slice(3), active.start, nameEnd, {
        isEnabled: options?.isEnabled,
        negated: true,
        hasExistingOp
      });
    }

    return buildFieldCompletions(fields, typedName, active.start, nameEnd, {
      isEnabled: options?.isEnabled,
      hasExistingOp
    });
  }

  const field = resolveCliField(rawName, fields);
  if (!field) return null;

  // Stage 2 (typing or right after operator)
  if (pos <= opEnd) {
    const typedOp = input.slice(nameEnd, pos);
    const validOps = getCliOperatorsForField(field);
    const matching = validOps.filter((op) => op.symbol.startsWith(typedOp));
    const isExact = matching.some((op) => op.symbol === typedOp);
    const hasLonger = matching.some((op) => op.symbol.length > typedOp.length);

    if (!isExact) {
      return buildOperatorCompletions(field, typedOp, nameEnd, opEnd);
    }

    if (pos === opEnd) {
      if (field.suggestions?.length && !hasLonger) {
        return buildValueCompletions(field, '', opEnd, active.end);
      }
      if (hasLonger) {
        return buildOperatorCompletions(field, typedOp, nameEnd, opEnd);
      }
      return force ? buildOperatorCompletions(field, typedOp, nameEnd, opEnd) : null;
    }

    return buildOperatorCompletions(field, typedOp, nameEnd, opEnd);
  }

  // Stage 3 (typing value after a valid operator)
  if (!fullOp) return null;
  const mappedOp = mapCliOperator(fullOp, field);
  if (!field.operators.some((op) => op.id === mappedOp)) return null;
  if (!field.suggestions?.length) return null;

  const prefix = unescapeTypedValuePrefix(input.slice(opEnd, pos));
  return buildValueCompletions(field, prefix, opEnd, active.end);
}
