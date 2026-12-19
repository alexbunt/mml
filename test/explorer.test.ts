import { expect, test } from 'bun:test';
import type { CatalogEntry } from '../src/lib/catalog';
import { prepareExplorer, queryExplorer } from '../src/lib/explorer';
import { trackEntry } from '../src/lib/tracking';

function fields(id: number, title: string) {
  return {
    id: `a0000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    title,
    year: null,
    poster: null,
    overview: '',
    classifications: [],
    references: []
  };
}

const show = {
  ...fields(1, 'Contextual Show'),
  format: 'series',
  metadata: {}
} satisfies CatalogEntry;
const season = {
  ...fields(2, 'First Season'),
  format: 'season',
  metadata: { parentId: show.id, number: 1, episodeCount: 2 }
} satisfies CatalogEntry;
const first = {
  ...fields(3, 'First Episode'),
  format: 'episode',
  metadata: { parentId: season.id, number: 1 }
} satisfies CatalogEntry;
const second = {
  ...fields(4, 'Second Episode'),
  format: 'episode',
  metadata: { parentId: season.id, number: 2 }
} satisfies CatalogEntry;
const movie = {
  ...fields(5, 'Standalone'),
  format: 'movie',
  metadata: { runtime: null }
} satisfies CatalogEntry;
const catalog = [show, season, first, second, movie];

test('prepared context reuses groups and rollups while respecting query scope', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.status = 'completed';
  secondItem.tracking.status = 'completed';
  const context = prepareExplorer({ catalog, items: [firstItem, secondItem] });

  const all = queryExplorer({ context });
  expect(all.groups).toBe(context.groups);
  expect(all.rollups).toBe(context.rollups);
  const scoped = queryExplorer({
    context,
    scopeIds: new Set([first.id]),
    filters: { status: 'caught-up' }
  });
  expect(scoped.items).toEqual([firstItem]);
  expect(scoped.rollups).toBe(context.rollups);
  expect(queryExplorer({ context, filters: { term: 'second' } }).items).toEqual([secondItem]);
});

test('resetting filters on a restricted prepared context keeps only supplied active entries', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  const deleted = trackEntry(season, 4);
  deleted.tracking.deleted = true;
  const groups = prepareExplorer({ catalog, items: [firstItem, secondItem, movieItem] }).groups;
  const options = { catalog, items: [firstItem, deleted], groups };
  const context = prepareExplorer(options);

  expect(queryExplorer({ context, filters: { term: 'first episode' } }).items).toEqual([firstItem]);
  const reset = queryExplorer({ context, filters: { term: '' } });
  expect(reset.items).toEqual([firstItem]);
  expect(reset.groups).toEqual([{ root: show, items: [firstItem] }]);
});

test('scope and title search only match active supplied entries before grouping', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  const deleted = trackEntry(season, 4);
  deleted.tracking.deleted = true;
  const items = [firstItem, secondItem, movieItem, deleted];
  const scopeIds = new Set([first.id, movie.id, season.id]);
  const query = (term: string) => queryExplorer({ catalog, items, scopeIds, filters: { term } });

  expect(query('').items).toEqual([firstItem, movieItem]);
  expect(query('').groups).toEqual([
    { root: show, items: [firstItem] },
    { root: movie, items: [movieItem] }
  ]);
  expect(query('contextual').items).toEqual([]);
  expect(query('second').items).toEqual([]);
  expect(query(' FIRST ').items).toEqual([firstItem]);
  expect(query('').items).toEqual([firstItem, movieItem]);
  expect(queryExplorer({ catalog, items, scopeIds: new Set() }).groups).toEqual([]);
});

test('deduplicates roots while preserving filters and ordering within the supplied selection', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  const movieItem = trackEntry(movie, 3);
  firstItem.tracking.tags = ['selected'];
  secondItem.tracking.tags = ['selected'];
  firstItem.tracking.priority = 'urgent';
  secondItem.tracking.priority = 'high';
  const items = [movieItem, secondItem, firstItem];
  const scopeIds = new Set([first.id, second.id]);
  const result = queryExplorer({
    catalog,
    items,
    scopeIds,
    filters: { tag: 'selected', format: 'tv', sort: 'Title' }
  });
  expect(result.items).toEqual([firstItem, secondItem]);
  expect(result.groups).toEqual([{ root: show, items: [firstItem, secondItem] }]);
  expect(
    queryExplorer({ catalog, items, scopeIds, filters: { priority: 'urgent' } }).items
  ).toEqual([firstItem]);
  expect(queryExplorer({ catalog, items, scopeIds, filters: { format: 'movie' } }).items).toEqual(
    []
  );
});

test('caught-up status derives from supplied tracking without creating a parent match', () => {
  const firstItem = trackEntry(first, 1);
  const secondItem = trackEntry(second, 2);
  firstItem.tracking.status = 'completed';
  secondItem.tracking.status = 'completed';
  const items = [firstItem, secondItem];
  const scopeIds = new Set([first.id]);
  const result = queryExplorer({ catalog, items, scopeIds, filters: { status: 'caught-up' } });
  expect(result.rollups.get(show.id)?.status).toBe('caught-up');
  expect(result.items).toEqual([firstItem]);
  expect(result.groups).toEqual([{ root: show, items: [firstItem] }]);
  expect(
    queryExplorer({ catalog, items, scopeIds, library: false, filters: { status: 'caught-up' } })
      .items
  ).toEqual([]);
  expect(
    queryExplorer({ catalog, items: [firstItem], filters: { status: 'caught-up' } }).items
  ).toEqual([]);
});
