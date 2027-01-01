import { expect, test } from 'bun:test';
import type { CatalogEntry } from '../src/lib/catalog';
import { discoverExplorerFields } from '../src/lib/explorer-fields';
import { trackEntry } from '../src/lib/tracking';

const entry = {
  id: 'a0000000-0000-4000-8000-000000000001',
  title: 'Example',
  year: null,
  poster: null,
  overview: '',
  classifications: [],
  references: [],
  editions: [
    { id: 'b0000000-0000-4000-8000-000000000001', title: 'First', identifiers: ['z', 'a'] },
    { id: 'b0000000-0000-4000-8000-000000000002', title: 'Second', identifiers: ['a', 'b'] }
  ],
  format: 'movie',
  metadata: { runtime: null }
} satisfies CatalogEntry;

test('discovers schema fields and gathers nested suggestions with presence', () => {
  const item = trackEntry(entry, 0);
  item.tracking.tags = ['z', 'a', 'a'];
  item.tracking.review = '';
  item.tracking.favourite = false;
  item.tracking.progress = { format: 'movie', minutes: 0 };
  const fields = new Map(discoverExplorerFields([entry], [item]).map((field) => [field.id, field]));
  const choices = (id: string) => fields.get(id)?.suggestions?.map(({ value }) => value);

  expect(choices('catalog.editions.identifiers')).toEqual(['a', 'b', 'z']);
  expect(choices('tag')).toEqual(['a', 'z']);
  expect(fields.get('catalog.editions.identifiers')?.present).toBe(true);
  expect(fields.get('favourite')?.present).toBe(true);
  expect(fields.get('tracking.progress.minutes')?.present).toBe(true);
  expect(fields.get('tracking.review')?.present).toBe(false);
  expect(fields.get('catalog.classifications')?.present).toBe(false);
  expect(fields.get('catalog.metadata.runtime')?.present).toBe(false);
});

test('discovers release and air dates in an empty catalog', () => {
  const fields = new Map(discoverExplorerFields([], []).map((field) => [field.id, field]));
  for (const [id, flag] of [
    ['catalog.metadata.releaseDate', 'release-date'],
    ['catalog.metadata.airDate', 'air-date']
  ]) {
    const field = fields.get(id);
    expect(field?.type).toBe('date');
    expect(field?.cliFlag).toBe(flag);
    expect(field?.sortable).toBe(true);
    expect(field?.operators.some(({ id }) => id === 'gte')).toBe(true);
  }
  expect(fields.get('catalog.metadata.airDate')?.cliAliases).toContain('first-air-date');
});

test('ignores keys outside the strict schemas', () => {
  const extra = { ...entry, unexpected: { nested: 'value' } };
  expect(
    discoverExplorerFields([extra], []).some(({ id }) => id.startsWith('catalog.unexpected'))
  ).toBe(false);
});

test('excludes blacklisted internal schema fields while keeping upstream external reference', () => {
  const fields = new Map(discoverExplorerFields([entry], []).map((field) => [field.id, field]));
  for (const excluded of [
    'catalog.id',
    'catalog.poster',
    'catalog.references.provider',
    'catalog.references.mediaType',
    'catalog.editions.id',
    'catalog.metadata.parentId',
    'catalog.metadata.volumeId',
    'catalog.metadata.episodeCount',
    'catalog.metadata.loadedEpisodeNumbers',
    'catalog.metadata.refreshedAt',
    'tracking.entryId',
    'tracking.version',
    'tracking.deleted',
    'tracking.progress.format',
    'tracking.queueOrder'
  ]) {
    expect(fields.has(excluded), excluded).toBe(false);
  }
  expect(fields.get('catalog.references.externalId')?.label).toBe('Upstream reference');
  expect(fields.get('catalog.metadata.runtime')?.label).toBe('Runtime');
  expect(fields.get('catalog.metadata.airDate')?.label).toBe('Air date');
  expect(fields.get('catalog.metadata.releaseDate')?.label).toBe('Release date');
  expect(fields.get('catalog.metadata.seriesStatus')?.label).toBe('Series status');
  expect(fields.get('catalog.metadata.number')?.label).toBe('Part number');
  expect(fields.get('catalog.metadata.pages')?.label).toBe('Pages');
  expect(fields.get('catalog.editions.title')?.label).toBe('Edition title');
  expect(fields.get('tag')?.label).toBe('Tags');
  expect(fields.get('recent')?.label).toBe('Last updated');
  expect(fields.get('tracking.progress.minutes')?.label).toBe('Progress (min)');
  expect(fields.get('tracking.history.started')?.label).toBe('Started');
  expect(fields.has('episodeCount')).toBe(true);
});
