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
  expect(screen.getByText('Lead')).toBeTruthy();
  expect(screen.getByTitle('Actor · cast: Lead')).toBeTruthy();
  expect(screen.getByText('Franchises')).toBeTruthy();
  expect(screen.getByText('Comedy')).toBeTruthy();
  expect(screen.getAllByText('Drama')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Manage/ })).toBeNull();
});

it('renders company logos and person portraits with graceful fallback on error', async () => {
  const company = {
    ...identity,
    id: 'comp',
    type: 'company',
    name: 'Showtime Networks',
    image: 'https://image.tmdb.org/t/p/w185/showtime.png',
    relationships: [{ role: 'production_company', detail: '' }]
  };
  const person = {
    ...identity,
    id: 'person',
    type: 'person',
    name: 'Melanie Lynskey',
    image: 'https://image.tmdb.org/t/p/w185/melanie.jpg',
    relationships: [{ role: 'cast', detail: 'Shauna Sadecki' }]
  };
  const personNoImg = {
    ...identity,
    id: 'person-2',
    type: 'person',
    name: 'Tawny Cypress',
    image: null,
    relationships: [{ role: 'cast', detail: 'Taissa Turner' }]
  };
  const request = vi.fn(async () => Response.json({ identities: [company, person, personNoImg] }));
  const { container } = render(SharedMetadata, {
    entryId: 'entry',
    request,
    administrator: false,
    classifications: []
  });
  expect(await screen.findByText('Showtime Networks')).toBeTruthy();
  const images = container.querySelectorAll('img');
  expect(images).toHaveLength(2);
  expect(images[0].getAttribute('src')).toBe('https://image.tmdb.org/t/p/w185/showtime.png');
  expect(images[1].getAttribute('src')).toBe('https://image.tmdb.org/t/p/w185/melanie.jpg');
  // Initials fallback for person without image.
  expect(screen.getByText('TC')).toBeTruthy();

  // Broken image falls back cleanly to initials.
  await fireEvent.error(images[1]);
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(screen.getByText('ML')).toBeTruthy();
});

it('hides admin manage buttons when editing is false even for administrators', async () => {
  const request = vi.fn(async () => Response.json({ identities: [identity] }));
  render(SharedMetadata, {
    entryId: 'entry',
    request,
    administrator: true,
    editing: false,
    classifications: []
  });
  expect(await screen.findByText('First name')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Manage First name' })).toBeNull();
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

it('renames the selected identity and notifies onupdated', async () => {
  const onupdated = vi.fn();
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (init) return Response.json({ id: 'first' });
    return Response.json({
      identities: path.includes('entryId=') ? [identity] : [identity, other]
    });
  });
  render(SharedMetadata, {
    entryId: 'entry',
    request,
    administrator: true,
    classifications: [],
    onupdated
  });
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
  await vi.waitFor(() => expect(onupdated).toHaveBeenCalledWith('franchise'));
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
