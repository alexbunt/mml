import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CatalogEntry } from '../../src/lib/catalog';
import { Library } from '../../src/lib/library.svelte';
import { newTracking } from '../../src/lib/tracking';

const entry: CatalogEntry = {
  id: '2e950adc-4b41-4f68-8763-07903c997925',
  format: 'movie',
  title: 'Confirmed movie',
  year: 2024,
  poster: null,
  overview: '',
  metadata: { runtime: 100 },
  classifications: [],
  references: [],
  editions: []
};

const tracking = { ...newTracking(entry, 1024), version: 1 };

afterEach(() => vi.unstubAllGlobals());

describe('Library confirmed state', () => {
  it('retains confirmed data after a failed read until an explicit successful retry', async () => {
    let unavailable = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (unavailable) throw new TypeError('Network unavailable');
        if (String(input) === '/api/catalog') return Response.json([entry]);
        if (String(input) === '/api/tracking') return Response.json([{ entry, tracking }]);
        return Response.json([]);
      })
    );
    const library = new Library('user-a');
    await library.refresh();
    expect(library.items[0]?.entry.title).toBe('Confirmed movie');

    unavailable = true;
    await library.refresh();
    expect(library.stale).toBe(true);
    expect(library.items[0]?.entry.title).toBe('Confirmed movie');
    unavailable = false;
    expect(library.stale).toBe(true);
    await library.retry();
    expect(library.stale).toBe(false);
    expect(library.items[0]?.tracking).toEqual(tracking);
  });

  it('publishes only confirmed writes and retries an uncertain save with its original key', async () => {
    const response = Promise.withResolvers<Response>();
    const requests: RequestInit[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push(init!);
        if (requests.length === 1) return response.promise;
        return Response.json({ entry, tracking: { ...tracking, version: 2, notes: 'Confirmed' } });
      })
    );
    const library = new Library('user-a');
    library.catalog = [entry];
    library.rows = [{ entryId: entry.id, tracking }];
    const draft = { ...tracking, notes: 'Confirmed' };
    const saving = library.saveEntryTracking(entry, draft, { base: tracking, tracked: true });
    expect(library.pending).toBe(true);
    expect(library.items[0]?.tracking.notes).toBe('');
    response.reject(new TypeError('Lost response'));
    await expect(saving).rejects.toThrow('Lost response');
    expect(library.pending).toBe(false);
    expect(library.items[0]?.tracking.notes).toBe('');

    await library.retry();
    expect(library.items[0]?.tracking.notes).toBe('Confirmed');
    const firstHeaders = new Headers(requests[0]?.headers);
    const retryHeaders = new Headers(requests[1]?.headers);
    expect(firstHeaders.get('Idempotency-Key')).toBeTruthy();
    expect(retryHeaders.get('Idempotency-Key')).toBe(firstHeaders.get('Idempotency-Key'));
    expect(requests[1]?.body).toBe(requests[0]?.body);
  });
});
