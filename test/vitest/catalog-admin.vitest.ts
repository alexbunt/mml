import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import CatalogAdmin from '../../src/lib/CatalogAdmin.svelte';
import type { CatalogEntry } from '../../src/lib/catalog';

const entry: CatalogEntry = {
  id: 'e6098473-fb84-482e-99e0-dbcf85b38b76',
  format: 'movie',
  title: 'Original',
  year: 2020,
  poster: null,
  overview: '',
  classifications: [],
  references: [],
  metadata: { runtime: 100 }
};
afterEach(cleanup);

it('saves only changed shared fields and refreshes confirmed data', async () => {
  const request = vi.fn(async () => Response.json({ overrides: {} }));
  const onupdated = vi.fn(async () => {});
  render(CatalogAdmin, { entry, request, onupdated, onremoved: async () => {} });
  await fireEvent.click(screen.getByRole('button', { name: 'Correct shared details' }));
  await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'Corrected' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Save corrections' }));
  await vi.waitFor(() => expect(onupdated).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(
    `admin/catalog/${entry.id}/correction`,
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ title: 'Corrected' }) })
  );
});

it.each([
  ['movie', 'Release date', 'releaseDate'],
  ['series', 'Air date', 'airDate']
] as const)('saves and clears %s dates', async (format, label, key) => {
  const dated = {
    ...entry,
    format,
    metadata:
      format === 'movie' ? { runtime: 100, releaseDate: '2020-01-01' } : { airDate: '2020-01-01' }
  } as CatalogEntry;
  const request = vi.fn(async () => Response.json({ overrides: {} }));
  const onupdated = vi.fn(async () => {});
  render(CatalogAdmin, { entry: dated, request, onupdated, onremoved: async () => {} });
  await fireEvent.click(screen.getByRole('button', { name: 'Correct shared details' }));
  const input = (await screen.findByLabelText(label)) as HTMLInputElement;
  expect(input.value).toBe('2020-01-01');
  await fireEvent.input(input, { target: { value: '' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Save corrections' }));
  await vi.waitFor(() => expect(onupdated).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(
    `admin/catalog/${entry.id}/correction`,
    expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ metadata: { [key]: null } })
    })
  );
});

it('requires confirmation before permanent removal', async () => {
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  const onremoved = vi.fn(async () => {});
  render(CatalogAdmin, { entry, request, onupdated: async () => {}, onremoved });
  await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(request).not.toHaveBeenCalled();
  expect(screen.getByText(/cannot be undone/i)).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(onremoved).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(`admin/catalog/${entry.id}`, { method: 'DELETE' });
});

it('blocks without deleting the entry', async () => {
  const request = vi.fn(async () => new Response(null, { status: 204 }));
  const onremoved = vi.fn(async () => {});
  render(CatalogAdmin, { entry, request, onupdated: async () => {}, onremoved });
  await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Block' }));
  await vi.waitFor(() => expect(onremoved).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith(`admin/catalog/${entry.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blocked: true })
  });
});

it('supports compact icon buttons and reports errors via onerror', async () => {
  const request = vi.fn(async () => new Response(null, { status: 500 }));
  const onerror = vi.fn();
  render(CatalogAdmin, {
    entry,
    request,
    compact: true,
    onerror,
    onupdated: async () => {},
    onremoved: async () => {}
  });
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Correct shared details' }));
  await vi.waitFor(() =>
    expect(onerror).toHaveBeenCalledWith('Could not load Catalog corrections.')
  );
});
