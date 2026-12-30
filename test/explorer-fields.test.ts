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

test('ignores keys outside the strict schemas', () => {
  const extra = { ...entry, unexpected: { nested: 'value' } };
  expect(
    discoverExplorerFields([extra], []).some(({ id }) => id.startsWith('catalog.unexpected'))
  ).toBe(false);
});

test('excludes blacklisted internal schema fields while keeping external references', () => {
  const ids = new Set(discoverExplorerFields([entry], []).map((field) => field.id));
  for (const excluded of [
    'catalog.id',
    'catalog.poster',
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
    expect(ids.has(excluded), excluded).toBe(false);
  }
  expect(ids.has('catalog.references.provider')).toBe(true);
  expect(ids.has('episodeCount')).toBe(true);
});
