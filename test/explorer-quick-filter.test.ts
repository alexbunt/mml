import { describe, expect, test } from 'bun:test';
import type { CatalogEntry } from '../src/lib/catalog';
import {
  explorerFields,
  prepareExplorer,
  validateExplorerFilter,
  type ExplorerField,
  type ExplorerFilterGroup,
  type ExplorerFilterPredicate
} from '../src/lib/explorer';
import {
  getQuickFilterCompletions,
  mergeQuickFilterPredicates,
  parseQuickFilter,
  resolveCliField,
  type ParsedQuickFilter
} from '../src/lib/explorer-quick-filter';
import { trackEntry } from '../src/lib/tracking';

function makeEntry(id: number, overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: `b0000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title: `Title ${id}`,
    year: 2021,
    poster: null,
    overview: 'Overview text',
    classifications: ['Drama', 'Sci Fi'],
    references: [{ provider: 'tmdb', mediaType: 'movie', externalId: String(id) }],
    format: 'movie',
    metadata: { runtime: 120 },
    ...overrides
  } as CatalogEntry;
}

function buildFields(): readonly ExplorerField[] {
  const movie = makeEntry(1, {
    title: 'Yellowjackets',
    editions: [{ id: 'c0000000-0000-4000-8000-000000000001', title: '4K Blu-ray' }]
  });
  const series = {
    ...makeEntry(2, { title: 'Severance' }),
    format: 'series' as const,
    metadata: {}
  } satisfies CatalogEntry;
  const tracked = trackEntry(movie, 1);
  tracked.tracking.tags = ['sci-fi', 'must watch', 'quote"tag'];
  return prepareExplorer({
    catalog: [movie, series],
    items: [tracked],
    ownedEditionIds: new Set(['c0000000-0000-4000-8000-000000000001'])
  }).fields;
}

function assertFullCoverage(input: string, parsed: ParsedQuickFilter) {
  expect(parsed.tokens.map((t) => t.text).join('')).toBe(input);
  let cursor = 0;
  for (const token of parsed.tokens) {
    expect(token.start).toBe(cursor);
    expect(token.end).toBeGreaterThan(token.start);
    expect(token.text).toBe(input.slice(token.start, token.end));
    cursor = token.end;
  }
  expect(cursor).toBe(input.length);
}

describe('resolveCliField', () => {
  const fields = buildFields();

  test('matches cliFlag, cliAliases, and field.id case-insensitively', () => {
    expect(resolveCliField('year', fields)?.id).toBe('catalog.year');
    expect(resolveCliField('YEAR', fields)?.id).toBe('catalog.year');
    expect(resolveCliField('catalog.year', fields)?.id).toBe('catalog.year');
    expect(resolveCliField('tags', fields)?.id).toBe('tag');
    expect(resolveCliField('tag', fields)?.id).toBe('tag');
    expect(resolveCliField('favorite', fields)?.id).toBe('favourite');
    expect(resolveCliField('FAV', fields)?.id).toBe('favourite');
    expect(resolveCliField('owned-editions', fields)?.id).toBe('ownedEditions');
    expect(resolveCliField('ownedEditions', fields)?.id).toBe('ownedEditions');
    expect(resolveCliField('release-date', fields)?.id).toBe('catalog.metadata.releaseDate');
    expect(resolveCliField('first-air-date', fields)?.id).toBe('catalog.metadata.airDate');
    expect(resolveCliField('tracking.review', fields)?.id).toBe('tracking.review');
    expect(resolveCliField('review', fields)?.id).toBe('tracking.review');
    expect(resolveCliField('', fields)).toBeUndefined();
    expect(resolveCliField('does-not-exist', fields)).toBeUndefined();
  });
});

describe('parseQuickFilter', () => {
  const fields = buildFields();

  test('maintains 100% character offset coverage across diverse inputs', () => {
    const samples = [
      '',
      '   ',
      'Yellowjackets',
      '  The   Matrix  ',
      '--year>2020 --status=backlog',
      'Yellowjackets --title="The \\"Matrix\\"" --review=\'director\\\'s cut\' --favourite --no-owned',
      '  --unknown=1  --year>   --title="unclosed quote  ',
      'foo--bar --rating>=8.5'
    ];
    for (const input of samples) {
      assertFullCoverage(input, parseQuickFilter(input, fields));
    }
  });

  test('emits distinct flag, operator, and value tokens with quoted marker', () => {
    const parsed = parseQuickFilter('--title="The Matrix" --year>=2020', fields);
    assertFullCoverage('--title="The Matrix" --year>=2020', parsed);
    expect(parsed.errors).toEqual([]);
    expect(parsed.tokens).toEqual([
      { kind: 'flag', start: 0, end: 7, text: '--title' },
      { kind: 'operator', start: 7, end: 8, text: '=' },
      { kind: 'value', start: 8, end: 20, text: '"The Matrix"', quoted: true },
      { kind: 'whitespace', start: 20, end: 21, text: ' ' },
      { kind: 'flag', start: 21, end: 27, text: '--year' },
      { kind: 'operator', start: 27, end: 29, text: '>=' },
      { kind: 'value', start: 29, end: 33, text: '2020' }
    ]);
    expect(parsed.predicateSpans).toEqual([
      {
        start: 0,
        end: 20,
        predicate: {
          kind: 'predicate',
          fieldId: 'title',
          operator: 'contains',
          value: 'The Matrix'
        }
      },
      {
        start: 21,
        end: 33,
        predicate: { kind: 'predicate', fieldId: 'catalog.year', operator: 'gte', value: 2020 }
      }
    ]);
  });

  test('handles smart = / != and explicit == / !== / ~ / !~ operators by field type', () => {
    // Free-text string
    expect(
      parseQuickFilter('--title=Dune --title!=Messiah --title==Dune --title!==Other', fields)
        .predicates
    ).toEqual([
      { kind: 'predicate', fieldId: 'title', operator: 'contains', value: 'Dune' },
      { kind: 'predicate', fieldId: 'title', operator: 'not_contains', value: 'Messiah' },
      { kind: 'predicate', fieldId: 'title', operator: 'eq', value: 'Dune' },
      { kind: 'predicate', fieldId: 'title', operator: 'neq', value: 'Other' }
    ]);

    // Multi-value string array (contains / not_contains only)
    expect(
      parseQuickFilter('--tag=sci-fi --tags!=horror --classifications~Drama --tag!~old', fields)
        .predicates
    ).toEqual([
      { kind: 'predicate', fieldId: 'tag', operator: 'contains', value: 'sci-fi' },
      { kind: 'predicate', fieldId: 'tag', operator: 'not_contains', value: 'horror' },
      {
        kind: 'predicate',
        fieldId: 'catalog.classifications',
        operator: 'contains',
        value: 'Drama'
      },
      { kind: 'predicate', fieldId: 'tag', operator: 'not_contains', value: 'old' }
    ]);

    // Date fields: smart = / != map to eq / neq; ~ / !~ map to contains / not_contains; ordered ops work
    expect(
      parseQuickFilter(
        '--air-date=2024-01-15 --air-date!=2024-01-16 --air-date>=2024-01-01 --air-date<2025-01-01 --air-date~2024 --air-date!~2023',
        fields
      ).predicates
    ).toEqual([
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'eq',
        value: '2024-01-15'
      },
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'neq',
        value: '2024-01-16'
      },
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'gte',
        value: '2024-01-01'
      },
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'lt',
        value: '2025-01-01'
      },
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'contains',
        value: '2024'
      },
      {
        kind: 'predicate',
        fieldId: 'catalog.metadata.airDate',
        operator: 'not_contains',
        value: '2023'
      }
    ]);

    // Number fields
    expect(
      parseQuickFilter(
        '--year=2021 --year!=2020 --year>2000 --year>=2000 --year<2030 --rating<=9.5',
        fields
      ).predicates
    ).toEqual([
      { kind: 'predicate', fieldId: 'catalog.year', operator: 'eq', value: 2021 },
      { kind: 'predicate', fieldId: 'catalog.year', operator: 'neq', value: 2020 },
      { kind: 'predicate', fieldId: 'catalog.year', operator: 'gt', value: 2000 },
      { kind: 'predicate', fieldId: 'catalog.year', operator: 'gte', value: 2000 },
      { kind: 'predicate', fieldId: 'catalog.year', operator: 'lt', value: 2030 },
      { kind: 'predicate', fieldId: 'rating', operator: 'lte', value: 9.5 }
    ]);
  });

  test('normalizes enum options (value and label) and boolean shorthands/literals', () => {
    const parsed = parseQuickFilter(
      '--status="In progress" --status!=BACKLOG --format=TV --priority=High --favourite --no-owned --tracked=yes --has-review=0 --owned!=false',
      fields
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.predicates).toEqual([
      { kind: 'predicate', fieldId: 'status', operator: 'eq', value: 'in-progress' },
      { kind: 'predicate', fieldId: 'status', operator: 'neq', value: 'backlog' },
      { kind: 'predicate', fieldId: 'format', operator: 'eq', value: 'tv' },
      { kind: 'predicate', fieldId: 'priority', operator: 'eq', value: 'high' },
      { kind: 'predicate', fieldId: 'favourite', operator: 'eq', value: true },
      { kind: 'predicate', fieldId: 'owned', operator: 'eq', value: false },
      { kind: 'predicate', fieldId: 'tracked', operator: 'eq', value: true },
      { kind: 'predicate', fieldId: 'hasReview', operator: 'eq', value: false },
      { kind: 'predicate', fieldId: 'owned', operator: 'neq', value: false }
    ]);
  });

  test('handles quoted escapes and empty quoted string on text fields', () => {
    const parsed = parseQuickFilter(
      '--title="The \\"Matrix\\" \\\\ Reloaded" --review=\'director\\\'s cut\' --review==""',
      fields
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.predicates).toEqual([
      {
        kind: 'predicate',
        fieldId: 'title',
        operator: 'contains',
        value: 'The "Matrix" \\ Reloaded'
      },
      {
        kind: 'predicate',
        fieldId: 'tracking.review',
        operator: 'contains',
        value: "director's cut"
      },
      {
        kind: 'predicate',
        fieldId: 'tracking.review',
        operator: 'eq',
        value: ''
      }
    ]);
  });

  test('reports clear errors for invalid fields, operators, values, and quotes', () => {
    const cases: Array<[string, RegExp]> = [
      ['--', /field name/i],
      ['--unknown=1', /Unknown field "--unknown"/],
      ['--year', /Missing operator and value/],
      ['--no-year', /boolean fields/i],
      ['--no-favourite=true', /Do not combine "--no-"/],
      ['--title>abc', /Operator ">" is not supported for --title/],
      ['--tag==sci-fi', /Operator "==" is not supported for --tag/],
      ['--status>backlog', /Operator ">" is not supported for --status/],
      ['--year=abc', /not a valid number/i],
      ['--year=NaN', /not a valid number/i],
      ['--year=Infinity', /not a valid number/i],
      ['--year=', /Missing value/i],
      ['--title=', /Missing value/i],
      ['--favourite=maybe', /not a valid boolean/i],
      ['--status=invalid', /not a valid option/i],
      ['--title="unclosed', /Unclosed quote/],
      ['--title="ok"extra', /Unexpected characters/],
      ['--year!2020', /Invalid operator/]
    ];
    for (const [input, pattern] of cases) {
      const parsed = parseQuickFilter(input, fields);
      assertFullCoverage(input, parsed);
      expect(parsed.predicates).toEqual([]);
      expect(parsed.errors).toHaveLength(1);
      expect(parsed.errors[0]!.message).toMatch(pattern);
      expect(
        parsed.tokens.some((t) => t.kind === 'invalid' && t.error === parsed.errors[0]!.message)
      ).toBe(true);
    }
  });

  test('computes textTerm and remainingAfterCommit cleanly', () => {
    const mixed = parseQuickFilter(
      '  Yellowjackets --year>2020   season --bad=1 --favourite  ',
      fields
    );
    assertFullCoverage('  Yellowjackets --year>2020   season --bad=1 --favourite  ', mixed);
    expect(mixed.textTerm).toBe('Yellowjackets season');
    expect(mixed.predicates).toHaveLength(2);
    expect(mixed.errors).toHaveLength(1);
    expect(mixed.remainingAfterCommit).toBe('Yellowjackets season --bad=1');

    const onlyFlags = parseQuickFilter('--year>=2000 --year<=2010 --owned', fields);
    expect(onlyFlags.textTerm).toBe('');
    expect(onlyFlags.remainingAfterCommit).toBe('');
    expect(onlyFlags.predicates).toHaveLength(3);
  });
});

describe('mergeQuickFilterPredicates', () => {
  const yearGt: ExplorerFilterPredicate = {
    kind: 'predicate',
    fieldId: 'catalog.year',
    operator: 'gte',
    value: 2000
  };
  const yearLt: ExplorerFilterPredicate = {
    kind: 'predicate',
    fieldId: 'catalog.year',
    operator: 'lte',
    value: 2010
  };
  const tracked: ExplorerFilterPredicate = {
    kind: 'predicate',
    fieldId: 'tracked',
    operator: 'eq',
    value: true
  };

  test('returns original group when predicates are empty or already present in an all group', () => {
    const group: ExplorerFilterGroup = { kind: 'group', op: 'all', children: [tracked, yearGt] };
    expect(mergeQuickFilterPredicates(group, [])).toBe(group);
    expect(mergeQuickFilterPredicates(group, [yearGt])).toBe(group);
  });

  test('treats an undefined optional property as omitted', () => {
    const withUndefined: ExplorerFilterPredicate & { optional?: undefined } = {
      ...yearGt,
      optional: undefined
    };
    const withoutProperty: ExplorerFilterGroup = {
      kind: 'group',
      op: 'all',
      children: [yearGt]
    };
    const withProperty: ExplorerFilterGroup = {
      kind: 'group',
      op: 'all',
      children: [withUndefined]
    };

    expect(mergeQuickFilterPredicates(withoutProperty, [withUndefined])).toBe(withoutProperty);
    expect(mergeQuickFilterPredicates(withProperty, [yearGt])).toBe(withProperty);
    expect(
      mergeQuickFilterPredicates({ kind: 'group', op: 'all', children: [] }, [
        yearGt,
        withUndefined
      ]).children
    ).toEqual([yearGt]);
  });

  test('appends unique predicates to an all group and supports range pairs', () => {
    const group: ExplorerFilterGroup = { kind: 'group', op: 'all', children: [tracked] };
    const merged = mergeQuickFilterPredicates(group, [yearGt, yearLt, yearGt, tracked]);
    expect(merged).toEqual({
      kind: 'group',
      op: 'all',
      children: [tracked, yearGt, yearLt]
    });
  });

  test('wraps any and none root groups in an outer all group', () => {
    for (const op of ['any', 'none'] as const) {
      const root: ExplorerFilterGroup = { kind: 'group', op, children: [tracked] };
      const merged = mergeQuickFilterPredicates(root, [yearGt, yearGt]);
      expect(merged).toEqual({
        kind: 'group',
        op: 'all',
        children: [root, yearGt]
      });
    }
  });
});

describe('getQuickFilterCompletions', () => {
  const fields = buildFields();

  test('Stage 1 (field): ranks enabled fields under Frequent then remaining by category', () => {
    const enabledIds = new Set(['title', 'status', 'favourite']);
    const completions = getQuickFilterCompletions('--', 2, fields, {
      isEnabled: (field) => enabledIds.has(field.id)
    });
    expect(completions?.stage).toBe('field');
    const items = completions!.items;
    const firstNonFrequent = items.findIndex((item) => item.group !== 'Frequent');
    expect(firstNonFrequent).toBe(3);
    expect(
      items
        .slice(0, 3)
        .map((item) => item.id)
        .sort()
    ).toEqual(['favourite', 'status', 'title']);

    const remainingGroups = items.slice(firstNonFrequent).map((item) => item.group);
    const seenOrder = remainingGroups.filter(
      (group, index) => group !== remainingGroups[index - 1]
    );
    expect(seenOrder).toEqual(['Catalog', 'Tracking', 'Ownership', 'Derived']);
  });

  test('Stage 1 (field): sets insertion text and reopenAfter per field type', () => {
    // Ordered number -> insert --year, reopenAfter true (Operator stage)
    const year = getQuickFilterCompletions('--ye', 4, fields);
    expect(year?.stage).toBe('field');
    const yearItem = year!.items.find((item) => item.id === 'catalog.year');
    expect(yearItem).toMatchObject({
      label: '--year',
      insertText: '--year',
      replaceStart: 0,
      replaceEnd: 4,
      reopenAfter: true
    });
    expect(yearItem?.detail).toBe('number · = != > >= < <=');

    // Date -> insert --air-date, reopenAfter true
    const airDate = getQuickFilterCompletions('--air-d', 7, fields);
    expect(airDate?.items[0]).toMatchObject({
      label: '--air-date',
      insertText: '--air-date',
      reopenAfter: true
    });

    // Boolean -> insert --favourite=, reopenAfter true (Value stage)
    const fav = getQuickFilterCompletions('--fav', 5, fields);
    expect(fav?.items[0]).toMatchObject({
      label: '--favourite',
      insertText: '--favourite=',
      reopenAfter: true
    });

    // Enum / suggestions -> insert --status=, reopenAfter true
    const status = getQuickFilterCompletions('--stat', 6, fields);
    expect(status?.items.find((item) => item.id === 'status')).toMatchObject({
      label: '--status',
      insertText: '--status=',
      reopenAfter: true
    });
    const statusWithPrefs = getQuickFilterCompletions('--stat', 6, fields, {
      isEnabled: (field) => field.id === 'status'
    });
    expect(statusWithPrefs?.items[0]).toMatchObject({
      label: '--status',
      group: 'Frequent',
      insertText: '--status=',
      reopenAfter: true
    });

    // Free-text without suggestions -> insert --title=, reopenAfter false
    const title = getQuickFilterCompletions('--tit', 5, fields);
    expect(title?.items[0]).toMatchObject({
      label: '--title',
      insertText: '--title=',
      reopenAfter: false
    });

    // Negated boolean shorthand --no-fa -> only boolean fields, insert --no-favourite + space
    const negated = getQuickFilterCompletions('--no-fa', 7, fields);
    expect(negated?.stage).toBe('field');
    expect(negated!.items.every((item) => item.label.startsWith('--no-'))).toBe(true);
    expect(negated!.items[0]).toMatchObject({
      label: '--no-favourite',
      insertText: '--no-favourite ',
      replaceStart: 0,
      replaceEnd: 7,
      reopenAfter: false
    });
  });

  test('Stage 1 (field): supports force at empty or whitespace boundaries only', () => {
    expect(getQuickFilterCompletions('', 0, fields)).toBeNull();
    expect(getQuickFilterCompletions('Dune ', 5, fields)).toBeNull();

    const forcedEmpty = getQuickFilterCompletions('', 0, fields, { force: true });
    expect(forcedEmpty?.stage).toBe('field');
    expect(forcedEmpty!.items[0]!.replaceStart).toBe(0);
    expect(forcedEmpty!.items[0]!.replaceEnd).toBe(0);

    const forcedAfterSpace = getQuickFilterCompletions('Dune ', 5, fields, { force: true });
    expect(forcedAfterSpace?.stage).toBe('field');
    expect(forcedAfterSpace!.items[0]!.replaceStart).toBe(5);
    expect(forcedAfterSpace!.items[0]!.replaceEnd).toBe(5);

    // Search by category name
    const ownership = getQuickFilterCompletions('--owner', 7, fields);
    expect(ownership?.items.map((item) => item.id)).toEqual(['owned', 'ownedEditions']);
  });

  test('Stage 2 (operator): offers valid CLI operators for each field type and partial operators', () => {
    const numberOps = getQuickFilterCompletions('--year', 6, fields);
    expect(numberOps?.stage).toBe('operator');
    expect(numberOps!.items.map((item) => item.insertText)).toEqual([
      '=',
      '!=',
      '>',
      '>=',
      '<',
      '<='
    ]);
    expect(numberOps!.items.every((item) => item.reopenAfter === false)).toBe(true);

    const textOps = getQuickFilterCompletions('--title', 7, fields);
    expect(textOps?.stage).toBe('operator');
    expect(textOps!.items.map((item) => item.insertText)).toEqual(['=', '!=', '==', '!==']);

    const dateOps = getQuickFilterCompletions('--air-date', 10, fields);
    expect(dateOps?.stage).toBe('operator');
    expect(dateOps!.items.map((item) => item.insertText)).toEqual([
      '=',
      '!=',
      '>',
      '>=',
      '<',
      '<=',
      '~',
      '!~'
    ]);

    const enumOps = getQuickFilterCompletions('--status', 8, fields);
    expect(enumOps?.stage).toBe('operator');
    expect(enumOps!.items.map((item) => item.insertText)).toEqual(['=', '!=']);
    expect(enumOps!.items.every((item) => item.reopenAfter === true)).toBe(true);

    const boolOps = getQuickFilterCompletions('--owned', 7, fields);
    expect(boolOps?.stage).toBe('operator');
    expect(boolOps!.items.map((item) => item.insertText)).toEqual(['=', '!=']);
    expect(boolOps!.items.every((item) => item.reopenAfter === true)).toBe(true);

    const arrayOps = getQuickFilterCompletions('--tag', 5, fields);
    expect(arrayOps?.stage).toBe('operator');
    expect(arrayOps!.items.map((item) => item.insertText)).toEqual(['=', '!=']);
    expect(arrayOps!.items.every((item) => item.reopenAfter === true)).toBe(true);

    // Partial operators
    const partialBang = getQuickFilterCompletions('--year!', 7, fields);
    expect(partialBang?.stage).toBe('operator');
    expect(partialBang!.items.map((item) => item.insertText)).toEqual(['!=']);
    expect(partialBang!.items[0]).toMatchObject({ replaceStart: 6, replaceEnd: 7 });

    const partialGt = getQuickFilterCompletions('--year>', 7, fields);
    expect(partialGt?.stage).toBe('operator');
    expect(partialGt!.items.map((item) => item.insertText)).toEqual(['>', '>=']);

    const textPartialBang = getQuickFilterCompletions('--title!', 8, fields);
    expect(textPartialBang?.stage).toBe('operator');
    expect(textPartialBang!.items.map((item) => item.insertText)).toEqual(['!=', '!==']);
  });

  test('Stage 3 (value): filters suggestions, handles quotes, and auto-quotes spaces/quotes', () => {
    const allStatuses = getQuickFilterCompletions('--status=', 9, fields);
    expect(allStatuses?.stage).toBe('value');
    expect(allStatuses!.items.some((item) => item.id === 'backlog')).toBe(true);
    expect(allStatuses!.items.every((item) => item.reopenAfter === false)).toBe(true);

    const filteredStatus = getQuickFilterCompletions('--status=in', 11, fields);
    expect(filteredStatus?.stage).toBe('value');
    expect(filteredStatus!.items[0]).toMatchObject({
      id: 'in-progress',
      insertText: 'in-progress ',
      replaceStart: 9,
      replaceEnd: 11,
      reopenAfter: false
    });

    // Quoted value with spaces inside
    const quotedStatus = getQuickFilterCompletions('--status="in pr', 15, fields);
    expect(quotedStatus?.stage).toBe('value');
    expect(quotedStatus!.items[0]).toMatchObject({
      id: 'in-progress',
      insertText: 'in-progress ',
      replaceStart: 9,
      replaceEnd: 15
    });

    // Auto-quoting multi-word tags and tags containing quotes
    const spaceTag = getQuickFilterCompletions('--tag=must', 10, fields);
    expect(spaceTag?.stage).toBe('value');
    expect(spaceTag!.items[0]).toMatchObject({
      id: 'must watch',
      insertText: '"must watch" ',
      replaceStart: 6,
      replaceEnd: 10
    });

    const quoteTag = getQuickFilterCompletions('--tag=quote', 11, fields);
    expect(quoteTag?.stage).toBe('value');
    expect(quoteTag!.items[0]).toMatchObject({
      id: 'quote"tag',
      insertText: '"quote\\"tag" ',
      replaceStart: 6,
      replaceEnd: 11
    });

    // Boolean suggestions
    const ownedVals = getQuickFilterCompletions('--owned=', 8, fields);
    expect(ownedVals?.stage).toBe('value');
    expect(ownedVals!.items.map((item) => item.insertText)).toEqual(['true ', 'false ']);

    // Free-text field without suggestions returns null in value stage
    expect(getQuickFilterCompletions('--title=Dune', 12, fields)).toBeNull();
    expect(getQuickFilterCompletions('--year=2021', 11, explorerFields)).toBeNull();
  });

  test('Stage 1 & 2 edge cases: --no-fav keeps canonical completion and date fields offer !~', () => {
    const negPrefix = getQuickFilterCompletions('--no-fav', 8, fields);
    expect(negPrefix?.stage).toBe('field');
    expect(negPrefix?.items.some((item) => item.label === '--no-favourite')).toBe(true);

    const dateOps = getQuickFilterCompletions('--air-date', 10, fields);
    expect(dateOps?.stage).toBe('operator');
    expect(dateOps?.items.map((item) => item.label)).toContain('!~');
  });

  test('validateExplorerFilter rejects trees exceeding bounded depth', () => {
    let deep: ExplorerFilterGroup = { kind: 'group', op: 'any', children: [] };
    for (let i = 0; i < 9; i++) {
      deep = { kind: 'group', op: 'any', children: [deep] };
    }
    expect(validateExplorerFilter(deep)).not.toBeNull();
  });
});
