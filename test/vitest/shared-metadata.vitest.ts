import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, expect, it, vi } from 'vitest';
import SharedMetadata from '../../src/lib/SharedMetadata.svelte';

const source = (id: string, provider: string) => ({
  id,
  provider,
  scope: 'movie',
  externalId: id,
  name: provider,
  aliases: []
});
const identity = {
  id: 'first',
  type: 'franchise',
  name: 'First name',
  overrideName: 'First name',
  sources: [source('one', 'TMDB'), source('two', 'IGDB')],
  relationships: [{ role: 'member', detail: '' }]
};
const other = {
  ...identity,
  id: 'other',
  name: 'Other name',
  overrideName: 'Other name',
  sources: [source('three', 'Other')],
  relationships: []
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function setup(administrator = true) {
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (init) return Response.json({ id: 'first' });
    return Response.json({
      identities: path.includes('entryId=') ? [identity] : [identity, other]
    });
  });
  render(SharedMetadata, { entryId: 'entry', request, administrator, classifications: [] });
  return request;
}

async function selectIdentity() {
  await fireEvent.click(await screen.findByRole('button', { name: 'Manage First name' }));
}

it('shows grouped identities and legacy classifications without admin controls', async () => {
  const classification = {
    ...identity,
    id: 'genre',
    type: 'classification',
    name: 'Drama',
    relationships: [{ role: 'genre', detail: '' }]
  };
  const person = {
    ...identity,
    id: 'person',
    type: 'person',
    name: 'Actor',
    relationships: [{ role: 'cast', detail: 'Lead' }]
  };
  const request = vi.fn(async () =>
    Response.json({ identities: [identity, classification, person] })
  );
  render(SharedMetadata, {
    entryId: 'entry',
    request,
    administrator: false,
    classifications: ['Drama', 'Comedy']
  });
  expect(await screen.findByText('Actor')).toBeTruthy();
  expect(request).toHaveBeenCalledWith('metadata?entryId=entry');
  expect(screen.getByText('People')).toBeTruthy();
  expect(screen.getByText(/cast: Lead/)).toBeTruthy();
  expect(screen.getByText('Franchises')).toBeTruthy();
  expect(screen.getByText('Comedy')).toBeTruthy();
  expect(screen.getAllByText('Drama')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Manage/ })).toBeNull();
});

it('retains legacy classifications when metadata loading fails', async () => {
  const request = vi.fn(async () => new Response(null, { status: 500 }));
  render(SharedMetadata, {
    entryId: 'entry',
    request,
    administrator: false,
    classifications: ['Comedy']
  });
  expect(await screen.findByText('Could not load shared metadata.')).toBeTruthy();
  expect(screen.getByText('Comedy')).toBeTruthy();
});

it('requires an explicit surviving name for conflicting overrides', async () => {
  const request = setup();
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  await selectIdentity();
  await fireEvent.input(screen.getByLabelText(/Find another franchise/), {
    target: { value: 'Other' }
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await fireEvent.click(await screen.findByRole('button', { name: /Other name · Other/ }));
  const merge = screen.getByRole<HTMLButtonElement>('button', { name: 'Merge identities' });
  expect(merge.disabled).toBe(true);
  await fireEvent.change(screen.getByLabelText('Choose the surviving name'), {
    target: { value: 'Other name' }
  });
  await fireEvent.click(merge);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      'admin/metadata',
      expect.objectContaining({
        body: JSON.stringify({
          action: 'merge',
          targetId: 'first',
          sourceId: 'other',
          name: 'Other name'
        })
      })
    )
  );
});

it('renames the selected identity', async () => {
  const request = setup();
  await selectIdentity();
  await fireEvent.input(screen.getByLabelText('Shared display name'), {
    target: { value: 'Renamed' }
  });
  await fireEvent.click(screen.getByRole('button', { name: 'Save shared name' }));
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      'admin/metadata',
      expect.objectContaining({
        body: JSON.stringify({ action: 'rename', id: 'first', name: 'Renamed' })
      })
    )
  );
});

it('reverts overrides and detaches only after confirmation', async () => {
  const request = setup();
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await selectIdentity();
  await fireEvent.click(screen.getAllByRole('button', { name: 'Detach source' })[0]);
  expect(request).not.toHaveBeenCalledWith('admin/metadata', expect.anything());
  confirm.mockReturnValue(true);
  await fireEvent.click(screen.getAllByRole('button', { name: 'Detach source' })[0]);
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      'admin/metadata',
      expect.objectContaining({
        body: JSON.stringify({ action: 'detach', id: 'first', sourceId: 'one' })
      })
    )
  );
  await screen.findByText('Shared metadata updated.');
  await fireEvent.click(screen.getByRole('button', { name: 'Revert to provider name' }));
  await vi.waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      'admin/metadata',
      expect.objectContaining({
        body: JSON.stringify({ action: 'rename', id: 'first', name: null })
      })
    )
  );
});
