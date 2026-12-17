import type { Table } from 'dexie';
import type { CatalogEntry } from './catalog';

export type OwnershipRow = { editionId: string; owned: boolean; pending?: string };

export async function setOwned(
  table: Table<OwnershipRow, string>,
  editionId: string,
  owned: boolean
): Promise<void> {
  await table.put({ editionId: editionId.toLowerCase(), owned, pending: crypto.randomUUID() });
}

export async function syncOwnership(
  table: Table<OwnershipRow, string>,
  catalog: Table<CatalogEntry, string>,
  ops: Table<{ entry: CatalogEntry }, string>,
  request: (path: string, init?: RequestInit) => Promise<Response>
): Promise<void> {
  const { writes, unconfirmed, orphaned } = await table.db.transaction(
    'r',
    table,
    catalog,
    ops,
    async () => {
      const writes = await table.filter((row) => !!row.pending).toArray();
      const unconfirmed = new Set(writes.map((row) => row.editionId));
      if (unconfirmed.size) {
        await catalog
          .toCollection()
          .until(() => !unconfirmed.size)
          .each((entry) => {
            for (const edition of entry.editions ?? []) unconfirmed.delete(edition.id);
          });
      }
      if (!unconfirmed.size) return { writes, unconfirmed, orphaned: new Set<string>() };
      const absent = new Set(unconfirmed);
      await ops
        .toCollection()
        .until(() => !absent.size)
        .each(({ entry }) => {
          for (const edition of entry.editions ?? []) absent.delete(edition.id);
        });
      return { writes, unconfirmed, orphaned: absent };
    }
  );
  for (const { editionId, owned, pending } of writes) {
    if (orphaned.has(editionId)) {
      await table.db.transaction('rw', table, async () => {
        const current = await table.get(editionId);
        if (current?.pending === pending) await table.delete(editionId);
      });
      continue;
    }
    if (unconfirmed.has(editionId)) continue;
    const res = await request('ownership', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending! },
      body: JSON.stringify({ editionId, owned })
    });
    let confirmed = false;
    if (res.ok) {
      const result = await res.json();
      if (result?.editionId !== editionId || typeof result.owned !== 'boolean') {
        throw new Error('Ownership write was not acknowledged.');
      }
      confirmed = result.owned;
    } else if (res.status !== 400 && res.status !== 404) {
      throw new Error('Could not save ownership.');
    }

    await table.db.transaction('rw', table, async () => {
      const current = await table.get(editionId);
      if (current?.pending !== pending) return;
      if (confirmed) await table.put({ editionId, owned: true });
      else await table.delete(editionId);
    });
  }

  const res = await request('ownership');
  if (!res.ok) throw new Error('Could not load ownership.');
  const owned = new Set<string>(await res.json());
  await table.db.transaction('rw', table, async () => {
    const staleIds: string[] = [];
    for (const row of await table.toArray()) {
      if (row.pending) owned.delete(row.editionId);
      else if (!owned.has(row.editionId)) staleIds.push(row.editionId);
      else if (row.owned) owned.delete(row.editionId);
    }
    if (staleIds.length) await table.bulkDelete(staleIds);
    if (owned.size) {
      await table.bulkPut(Array.from(owned, (editionId) => ({ editionId, owned: true })));
    }
  });
}
