import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import CatalogManagement from '../../src/lib/CatalogManagement.svelte';
import type { Library } from '../../src/lib/library.svelte';

const entry = {
  id: '8fdf48ca-2e0a-4071-99f5-f949a63c7586',
  format: 'movie',
  title: 'Blocked work',
  year: null,
  poster: null,
  overview: '',
  classifications: [],
  references: [],
  metadata: { runtime: null }
};
afterEach(cleanup);

it('allows managing a blocked entry without loading private records', async () => {
  let blocked = true;
  const request = vi.fn(async (_path: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      blocked = false;
      return new Response(null, { status: 204 });
    }
    return Response.json([{ entry, blocked }]);
  });
  const library = { request, refresh: vi.fn(async () => {}) } as unknown as Library;
  render(CatalogManagement, { open: true, library });
  await fireEvent.click(await screen.findByRole('button', { name: /Blocked work/ }));
  expect(screen.getByRole('heading', { name: /Blocked work · Blocked/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Unblock' }));
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Unblock' })).toBeNull());
  expect(request).toHaveBeenCalledWith(`admin/catalog/${entry.id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blocked: false })
  });
  expect(library.refresh).toHaveBeenCalledWith(false);
});
