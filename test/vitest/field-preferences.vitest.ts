import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { explorerFields } from '../../src/lib/explorer';
import { ExplorerFieldPreferences } from '../../src/lib/explorer-field-preferences.svelte';

function field(id: string) {
  const found = explorerFields.find((item) => item.id === id);
  if (!found) throw new Error(`Missing Explorer field: ${id}`);
  return found;
}

beforeEach(() => {
  vi.stubGlobal('navigator', {
    ...navigator,
    locks: { request: async (_name: string, callback: () => Promise<void>) => callback() }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Explorer field availability', () => {
  it('enables specified defaults and discovered data, but hides other schema fields', () => {
    const preferences = new ExplorerFieldPreferences('defaults', async () =>
      Response.json({ overrides: {} })
    );
    for (const id of [
      'title',
      'format',
      'tracked',
      'status',
      'priority',
      'rating',
      'favourite',
      'tag',
      'recent'
    ]) {
      expect(preferences.isEnabled(field(id)), id).toBe(true);
    }
    for (const id of ['catalog.year', 'catalog.overview', 'tracking.review']) {
      expect(preferences.isEnabled(field(id)), id).toBe(false);
    }
    expect(preferences.isEnabled({ ...field('title'), id: 'catalog.metadata.customValue' })).toBe(
      true
    );
  });

  it('applies overrides while keeping title and tracked enabled, and reset restores defaults', async () => {
    const preferences = new ExplorerFieldPreferences('overrides', async (_path, init) => {
      if (init?.method === 'PUT') return Response.json({ overrides: {} });
      return Response.json({
        overrides: { title: false, tracked: false, rating: false, 'catalog.year': true }
      });
    });
    const stop = preferences.start();
    try {
      await vi.waitFor(() => {
        expect(preferences.isEnabled(field('rating'))).toBe(false);
      });
      expect(preferences.isEnabled(field('title'))).toBe(true);
      expect(preferences.isEnabled(field('tracked'))).toBe(true);
      expect(preferences.isEnabled(field('catalog.year'))).toBe(true);
      preferences.reset();
      expect(preferences.isEnabled(field('rating'))).toBe(true);
      expect(preferences.isEnabled(field('catalog.year'))).toBe(false);
    } finally {
      stop();
    }
  });

  it('persists offline edits and aliases for their account and syncs them after restart', async () => {
    const owner = crypto.randomUUID();
    const attempts: Array<{ key: string | null; body: unknown }> = [];
    const offline = new ExplorerFieldPreferences(owner, async (_path, init) => {
      if (init?.method !== 'PUT') return Response.json({ overrides: {}, aliases: {} });
      attempts.push({
        key: new Headers(init.headers).get('Idempotency-Key'),
        body: JSON.parse(String(init.body))
      });
      throw new TypeError('Offline');
    });
    const stopOffline = offline.start();
    try {
      offline.setEnabled('rating', false);
      offline.setEnabled('catalog.year', true);
      offline.setAlias('rating', '  Score  ');
      expect(offline.isEnabled(field('rating'))).toBe(false);
      expect(offline.isEnabled(field('catalog.year'))).toBe(true);
      expect(offline.getAlias('rating')).toBe('Score');
      expect(offline.getLabel(field('rating'))).toBe('Score');
      await vi.waitFor(() => expect(offline.error).not.toBe(''));
      expect(offline.pending).toBe(true);
    } finally {
      stopOffline();
    }

    const server: Record<string, boolean> = {};
    const serverAliases: Record<string, string> = {};
    const sent: Array<{
      key: string | null;
      body: { kind: string; fieldId?: string; enabled?: boolean; alias?: string | null };
    }> = [];
    const request = async (_path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        sent.push({ key: new Headers(init.headers).get('Idempotency-Key'), body });
        if (body.kind === 'reset') {
          for (const key of Object.keys(server)) delete server[key];
          for (const key of Object.keys(serverAliases)) delete serverAliases[key];
        } else if (body.kind === 'setAlias') {
          if (body.alias === null) delete serverAliases[body.fieldId];
          else serverAliases[body.fieldId] = body.alias;
        } else {
          server[body.fieldId] = body.enabled;
        }
      }
      return Response.json({ overrides: { ...server }, aliases: { ...serverAliases } });
    };
    const other = new ExplorerFieldPreferences(crypto.randomUUID(), async () =>
      Response.json({ overrides: {}, aliases: {} })
    );
    const stopOther = other.start();
    const restored = new ExplorerFieldPreferences(owner, request);
    const stopRestored = restored.start();
    try {
      await vi.waitFor(() => expect(sent).toHaveLength(3));
      await vi.waitFor(() => expect(restored.pending).toBe(false));
      expect(sent[0]).toEqual(attempts[0]);
      expect(server).toEqual({ rating: false, 'catalog.year': true });
      expect(serverAliases).toEqual({ rating: 'Score' });
      expect(restored.isEnabled(field('rating'))).toBe(false);
      expect(restored.isEnabled(field('catalog.year'))).toBe(true);
      expect(restored.getAlias('rating')).toBe('Score');
      expect(other.isEnabled(field('rating'))).toBe(true);
      expect(other.isEnabled(field('catalog.year'))).toBe(false);
      expect(other.getAlias('rating')).toBeUndefined();

      restored.setAlias('rating', '');
      await vi.waitFor(() => expect(restored.pending).toBe(false));
      expect(serverAliases).toEqual({});
      expect(restored.getAlias('rating')).toBeUndefined();
      expect(restored.getLabel(field('rating'))).toBe('Rating');
    } finally {
      stopOther();
      stopRestored();
    }
  });
});
