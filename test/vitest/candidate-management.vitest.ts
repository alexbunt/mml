import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import CandidateManagement from '../../src/lib/CandidateManagement.svelte';

const reference = { provider: 'tmdb', mediaType: 'movie', externalId: '123' };
const candidate = {
  format: 'movie',
  title: 'Example',
  year: 2020,
  poster: null,
  overview: '',
  classifications: [],
  references: [reference],
  metadata: { runtime: null }
};

afterEach(cleanup);

it('blocks and unblocks a provider candidate without offering deletion', async () => {
  let blocked = false;
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.startsWith('search?')) return Response.json([candidate]);
    if (init?.method === 'POST') blocked = true;
    if (init?.method === 'DELETE') blocked = false;
    return Response.json(
      blocked ? [{ ...reference, title: candidate.title, year: 2020, allowManual: false }] : []
    );
  });
  render(CandidateManagement, { library: { request } });
  await fireEvent.input(screen.getByLabelText('Search provider candidates'), {
    target: { value: 'Example' }
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await vi.waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Block' }).disabled).toBe(false)
  );
  await fireEvent.click(screen.getByRole('button', { name: 'Block' }));
  const dialog = screen.getByRole('dialog', { name: 'Block Example?' });
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull();
  await fireEvent.click(within(dialog).getByRole('button', { name: 'Block' }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Unblock' }));
  await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Unblock' })).toBeNull());
  expect(request).toHaveBeenCalledWith(
    'admin/candidate-blocks',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ ...reference, title: 'Example', year: 2020 })
    })
  );
  expect(request).toHaveBeenCalledWith(
    'admin/candidate-blocks',
    expect.objectContaining({ method: 'DELETE', body: JSON.stringify(reference) })
  );
});
