import Dexie, { liveQuery, type Table } from 'dexie';
import {
  fromMovieEntry,
  mergeConflictMessage,
  providerReferenceKey,
  reconcileCatalogIdentity,
  sortReferences,
  type CatalogEntry
} from './catalog';
import type { CatalogEntry as LegacyCatalogEntry, Movie as LegacyMovie } from './movie';
import {
  comparePending,
  fromMovieTracking,
  newTracking,
  progressEquals,
  reorderQueue,
  sortQueue,
  type CollectionEntry,
  type Tracking
} from './tracking';

type TrackingWrite = { key: string; tracking: Tracking };

export type Row = {
  entryId: string;
  catalogId?: string;
  tracking: Tracking;
  base?: Tracking;
  pending?: string;
  collect?: string;
  sending?: TrackingWrite;
  conflict?: Tracking;
  error?: string;
};

export type PendingRow = Row & { entry: CatalogEntry };

type CatalogOp = {
  key: string;
  entry: CatalogEntry;
  collect: boolean;
  localId?: string;
  after?: string;
  error?: string;
};

type MetaRow = {
  key: 'trackingETag' | 'catalogETag';
  value: string;
};

type LegacyRow = {
  movie: LegacyMovie;
  base?: LegacyMovie;
  pending?: string;
  collect?: string;
  sending?: { key: string; movie: LegacyMovie };
  conflict?: LegacyMovie;
  error?: string;
};

type LegacyCatalogOp = {
  key: string;
  entry: LegacyCatalogEntry;
  collect: boolean;
  localId?: string;
  after?: string;
  error?: string;
};

const legacyMetadata = ({
  id,
  title,
  year,
  tmdbId,
  poster,
  overview,
  runtime
}: LegacyCatalogEntry): LegacyCatalogEntry => ({
  id,
  title,
  year,
  tmdbId,
  poster,
  overview,
  runtime
});

const trackingFields = [
  'deleted',
  'status',
  'priority',
  'rating',
  'favourite',
  'notes',
  'tags',
  'progress',
  'queueOrder',
  'history'
] as const;

function fieldEquals(
  field: (typeof trackingFields)[number],
  a: Tracking[(typeof trackingFields)[number]],
  b: Tracking[(typeof trackingFields)[number]]
) {
  if (field === 'progress')
    return progressEquals(a as Tracking['progress'], b as Tracking['progress']);
  if (Array.isArray(a)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

// Only overlay local edits; catalog POST may return already tracked state, not defaults.
function rebase(current: Tracking, base: Tracking, target: Tracking): Tracking | undefined {
  let next: Tracking | undefined;
  for (const field of trackingFields) {
    const value = current[field];
    if (fieldEquals(field, value, base[field])) continue;
    next = { ...(next ?? target), [field]: value, updatedAt: current.updatedAt };
  }
  return next;
}

const nextTimestamp = (item: Pick<Tracking, 'updatedAt'>) =>
  new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();

const catalogChanged = (a: CatalogEntry | undefined, b: CatalogEntry) =>
  !a || JSON.stringify(a) !== JSON.stringify(b);

export class Library {
  private db: Dexie;
  private table: Table<Row, string>;
  private entries: Table<CatalogEntry, string>;
  private ops: Table<CatalogOp, string>;
  private meta: Table<MetaRow, MetaRow['key']>;
  private owner: string;
  rows = $state.raw<Row[]>([]);
  private cachedCatalog = $state.raw<CatalogEntry[]>([]);
  private catalogOps = $state.raw<CatalogOp[]>([]);
  private catalogById = $derived.by(() => {
    const map = new Map<string, CatalogEntry>();
    for (const entry of this.cachedCatalog) map.set(entry.id, entry);
    for (const op of this.catalogOps) {
      if (!map.has(op.entry.id)) map.set(op.entry.id, op.entry);
    }
    return map;
  });
  private opByLocalId = $derived.by(() => {
    const map = new Map<string, CatalogOp>();
    for (const op of this.catalogOps) {
      if (op.localId) map.set(op.localId, op);
    }
    return map;
  });
  collection = $derived.by(() => {
    const items: CollectionEntry[] = [];
    for (const row of this.rows) {
      if (row.tracking.deleted) continue;
      const resolved = this.resolveEntry(row);
      if (!resolved) continue;
      const entry =
        resolved.id === row.tracking.entryId ? resolved : { ...resolved, id: row.tracking.entryId };
      items.push({ entry, tracking: row.tracking });
    }
    return items.sort((a, b) =>
      b.tracking.updatedAt > a.tracking.updatedAt
        ? 1
        : b.tracking.updatedAt < a.tracking.updatedAt
          ? -1
          : 0
    );
  });
  catalog = $derived.by(() => {
    const byId = new Map<string, CatalogEntry>();
    const byRef = new Set<string>();
    const addEntry = (entry: CatalogEntry) => {
      if (byId.has(entry.id)) return;
      if (entry.references.some((ref) => byRef.has(providerReferenceKey(ref)))) return;
      byId.set(entry.id, entry);
      for (const ref of entry.references) byRef.add(providerReferenceKey(ref));
    };
    for (const entry of this.cachedCatalog) addEntry(entry);
    for (const op of this.catalogOps) addEntry(op.entry);
    return [...byId.values()];
  });
  pendingRows = $derived.by(() => {
    const items: PendingRow[] = [];
    for (const row of this.rows) {
      if (!row.pending || row.collect) continue;
      const entry = this.resolveEntry(row);
      if (entry) items.push({ ...row, entry });
    }
    return items;
  });
  pending = $derived([...this.rows.filter((r) => r.pending && !r.collect), ...this.catalogOps]);
  catalogErrors = $derived(this.catalogOps.filter((op) => op.error !== undefined));
  loading = $state(true);
  syncing = $state(false);
  offline = $state(!navigator.onLine);
  warning = $state('');
  private again = false;
  private trackingETag?: string;
  private catalogETag?: string;
  private reconnect?: number;
  private reconnectDelay = 1500;

  constructor(owner: string) {
    this.owner = owner;
    this.db = new Dexie('mml-' + owner);
    this.db.version(2).stores({
      movies: 'movie.id,movie.tmdbId',
      catalog: 'id,tmdbId',
      catalogOps: 'key,after'
    });
    this.db
      .version(3)
      .stores({
        movies: 'movie.id,movie.tmdbId',
        tracking: 'entryId',
        catalog: 'id',
        catalogOps: 'key,after',
        meta: 'key'
      })
      .upgrade(async (tx) => {
        const legacyRowsTable: Table<LegacyRow, string> = tx.table('movies');
        const trackingTable: Table<Row, string> = tx.table('tracking');
        const catalogTable: Table<LegacyCatalogEntry | CatalogEntry, string> = tx.table('catalog');
        const opsTable: Table<LegacyCatalogOp | CatalogOp, string> = tx.table('catalogOps');

        const [legacyCatalog, legacyOps, legacyRows] = await Promise.all([
          catalogTable.toArray() as Promise<LegacyCatalogEntry[]>,
          opsTable.toArray() as Promise<LegacyCatalogOp[]>,
          legacyRowsTable.toArray()
        ]);

        const catalogById = new Map<string, CatalogEntry>();
        const convertedCatalog: CatalogEntry[] = [];
        for (const item of legacyCatalog) {
          const entry = fromMovieEntry(legacyMetadata(item));
          catalogById.set(entry.id, entry);
          convertedCatalog.push(entry);
        }
        if (convertedCatalog.length) await catalogTable.bulkPut(convertedCatalog);

        const opsByKey = new Map<string, CatalogOp>();
        const convertedOps: CatalogOp[] = [];
        for (const op of legacyOps) {
          const converted: CatalogOp = {
            key: op.key,
            entry: fromMovieEntry(legacyMetadata(op.entry)),
            collect: op.collect,
            ...(op.localId !== undefined ? { localId: op.localId } : {}),
            ...(op.after !== undefined ? { after: op.after } : {}),
            ...(op.error !== undefined ? { error: op.error } : {})
          };
          opsByKey.set(converted.key, converted);
          convertedOps.push(converted);
        }
        if (convertedOps.length) await opsTable.bulkPut(convertedOps);

        const extraCatalog: CatalogEntry[] = [];
        const convertedRows: Row[] = [];
        for (const legacy of legacyRows) {
          const item = fromMovieTracking(legacy.movie);
          const base = legacy.base ? fromMovieTracking(legacy.base) : undefined;
          const conflict = legacy.conflict ? fromMovieTracking(legacy.conflict) : undefined;
          // Preserve the distinct in-flight snapshot rather than reconstructing it from legacy.movie.
          const sending = legacy.sending
            ? { key: legacy.sending.key, tracking: fromMovieTracking(legacy.sending.movie) }
            : undefined;

          const op = legacy.collect ? opsByKey.get(legacy.collect) : undefined;
          let catalogId: string;
          if (op) {
            catalogId = op.entry.id;
          } else if (legacy.conflict && legacy.conflict.id !== legacy.movie.id) {
            catalogId = legacy.conflict.id;
            if (!catalogById.has(catalogId)) {
              const entry = fromMovieEntry(legacyMetadata(legacy.conflict));
              catalogById.set(entry.id, entry);
              extraCatalog.push(entry);
            }
          } else {
            catalogId = legacy.movie.id;
            if (!catalogById.has(catalogId)) {
              const entry = fromMovieEntry(legacyMetadata(legacy.movie));
              catalogById.set(entry.id, entry);
              extraCatalog.push(entry);
            }
          }

          convertedRows.push({
            entryId: item.entryId,
            ...(catalogId !== item.entryId ? { catalogId } : {}),
            tracking: item,
            ...(base ? { base } : {}),
            ...(legacy.pending !== undefined ? { pending: legacy.pending } : {}),
            ...(legacy.collect !== undefined ? { collect: legacy.collect } : {}),
            ...(sending ? { sending } : {}),
            ...(conflict ? { conflict } : {}),
            ...(legacy.error !== undefined ? { error: legacy.error } : {})
          });
        }
        if (extraCatalog.length) await catalogTable.bulkPut(extraCatalog);
        if (convertedRows.length) await trackingTable.bulkPut(convertedRows);
      });
    this.db.version(4).stores({
      movies: null,
      tracking: 'entryId',
      catalog: 'id',
      catalogOps: 'key,after',
      meta: 'key'
    });
    this.table = this.db.table('tracking');
    this.entries = this.db.table('catalog');
    this.ops = this.db.table('catalogOps');
    this.meta = this.db.table('meta');
  }

  private resolveEntry(row: Row): CatalogEntry | undefined {
    const id = row.catalogId ?? row.entryId;
    return this.catalogById.get(id) ?? this.opByLocalId.get(row.entryId)?.entry;
  }

  isCollected(entry: Pick<CatalogEntry, 'id' | 'references'>): boolean {
    const refKeys = new Set(entry.references.map(providerReferenceKey));
    for (const row of this.rows) {
      if (row.tracking.deleted) continue;
      if (row.entryId === entry.id || row.catalogId === entry.id) return true;
      if (refKeys.size) {
        const rowEntry = this.resolveEntry(row);
        if (rowEntry?.references.some((ref) => refKeys.has(providerReferenceKey(ref)))) return true;
      }
    }
    return false;
  }

  start() {
    const observe = (settled: boolean) =>
      liveQuery(() =>
        this.db.transaction('r', this.table, this.entries, this.ops, () =>
          Promise.all([this.table.toArray(), this.entries.toArray(), this.ops.toArray()])
        )
      ).subscribe({
        next: ([rows, catalog, ops]) => {
          this.rows = rows;
          this.cachedCatalog = catalog;
          this.catalogOps = ops;
          if (settled || this.collection.length || this.catalog.length) this.loading = false;
        },
        error: () => {
          this.warning = 'Cannot open local library. Allow browser storage and reload.';
          this.loading = false;
        }
      });
    let sub = observe(false);
    const refresh = () => void this.sync();
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    window.addEventListener('focus', refresh);
    void this.sync().then(() => {
      if (!this.loading || sub.closed) return;
      // An empty cache is only conclusive after a snapshot taken after the first sync.
      sub.unsubscribe();
      sub = observe(true);
    });
    return () => {
      sub.unsubscribe();
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
      window.removeEventListener('focus', refresh);
      clearTimeout(this.reconnect);
      this.db.close();
    };
  }

  private scheduleReconnect() {
    // Connectivity or backend can fail without navigator.onLine ever changing (e.g. a lost VPN or restart).
    if (!navigator.onLine || !this.db.isOpen()) return;
    clearTimeout(this.reconnect);
    this.reconnect = window.setTimeout(() => void this.sync(), this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 60000);
  }

  async request(path: string, init?: RequestInit) {
    const res = await fetch('/api/' + path, {
      ...init,
      signal: AbortSignal.timeout(15000),
      headers: {
        'X-MML-User': this.owner,
        Accept: 'application/json',
        ...init?.headers
      }
    });
    if (res.status === 401) {
      localStorage.removeItem('mml-session');
      location.reload();
      throw new Error('Sign in again.');
    }
    return res;
  }

  async add(input: CatalogEntry, collect: boolean) {
    const proposal: CatalogEntry = { ...input, references: sortReferences(input.references) };
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      const [ops, cachedEntries, allRows] = await Promise.all([
        this.ops.toArray(),
        this.entries.toArray(),
        this.table.toArray()
      ]);
      const cachedById = new Map(cachedEntries.map((entry) => [entry.id, entry]));
      const opByLocal = new Map<string, CatalogOp>();
      for (const op of ops) {
        if (op.localId) opByLocal.set(op.localId, op);
      }
      const rowEntryOf = (row: Row) =>
        cachedById.get(row.catalogId ?? row.entryId) ?? opByLocal.get(row.entryId)?.entry;

      const local = opByLocal.get(proposal.id);
      const queued = reconcileCatalogIdentity(
        { id: local?.entry.id ?? proposal.id, references: proposal.references },
        ops,
        (op) => op.entry
      );
      const cached = reconcileCatalogIdentity(proposal, cachedEntries, (entry) => entry);
      const rowById = allRows.find((row) => row.entryId === proposal.id);
      const rowByIdEntry = rowById ? rowEntryOf(rowById) : undefined;
      const rowConflict =
        rowByIdEntry &&
        reconcileCatalogIdentity(proposal, [rowByIdEntry], (entry) => entry).kind === 'conflict';
      if (
        queued.kind === 'conflict' ||
        cached.kind === 'conflict' ||
        rowConflict ||
        (cached.kind === 'reuse' &&
          queued.kind === 'reuse' &&
          cached.entry.id !== queued.entry.entry.id)
      ) {
        throw new Error(mergeConflictMessage);
      }

      const entry =
        cached.kind === 'reuse'
          ? cached.entry
          : queued.kind === 'reuse'
            ? queued.entry.entry
            : proposal;

      const refKeys = new Set(entry.references.map(providerReferenceKey));
      const rows = allRows.filter((row) => {
        if (
          row.entryId === entry.id ||
          row.catalogId === entry.id ||
          row.entryId === proposal.id ||
          row.catalogId === proposal.id
        )
          return true;
        if (!refKeys.size) return false;
        const rowEntry = rowEntryOf(row);
        return !!rowEntry?.references.some((ref) => refKeys.has(providerReferenceKey(ref)));
      });

      if (!collect && (cached.kind === 'reuse' || queued.kind === 'reuse' || rows.length)) return;
      if (collect && rows.some(({ tracking }) => !tracking.deleted)) return;
      const key = crypto.randomUUID();
      if (!collect) {
        await this.ops.add({ key, entry, collect });
        return;
      }
      // Leave the old tombstone in place until its PUT is acknowledged.
      const waiting = rows.find(
        (row) =>
          row.tracking.deleted &&
          (row.pending || row.collect) &&
          !ops.some((op) => op.after === row.entryId)
      );
      const localId = rows.some((row) => row.entryId === entry.id) ? crypto.randomUUID() : entry.id;
      const tracking = { ...newTracking(entry, Date.now()), entryId: localId };
      await this.ops.add({ key, entry, collect, localId, after: waiting?.entryId });
      await this.table.put({
        entryId: localId,
        ...(localId !== entry.id ? { catalogId: entry.id } : {}),
        tracking,
        base: tracking,
        collect: key
      });
    });
    void this.sync();
  }

  async save(item: Tracking, resolve = false) {
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      const row = await this.table.get(item.entryId);
      if (!row) throw new Error('This movie is not in your library.');
      if (!resolve) {
        if (row.conflict) throw new Error('Resolve the sync conflict before editing this movie.');
        if (row.tracking.deleted || row.tracking.updatedAt !== item.updatedAt)
          throw new Error('This movie changed. Reopen it to see the latest edits.');
      }
      const base = row.conflict ?? row.base ?? row.tracking;
      if (resolve && row.conflict?.deleted) {
        if (item.deleted) {
          await this.table.put({
            entryId: row.entryId,
            ...(row.catalogId ? { catalogId: row.catalogId } : {}),
            tracking: base
          });
          return;
        }
        const catalogId = row.catalogId ?? base.entryId;
        const entry = await this.entries.get(catalogId);
        if (!entry) throw new Error('This movie is not in your library.');
        const localId = item.entryId;
        const key = crypto.randomUUID();
        await this.ops.add({
          key,
          entry,
          collect: true,
          localId,
          after: localId === entry.id ? undefined : entry.id
        });
        await this.table.put({
          entryId: localId,
          ...(localId !== entry.id ? { catalogId: entry.id } : {}),
          tracking: {
            ...item,
            entryId: localId,
            version: 0,
            updatedAt: nextTimestamp(row.tracking)
          },
          base:
            row.tracking.version === 0
              ? row.base
              : { ...newTracking(entry, Date.now()), entryId: localId },
          pending: crypto.randomUUID(),
          collect: key
        });
        return;
      }
      await this.table.put({
        ...row,
        tracking: {
          ...item,
          entryId: row.entryId,
          version: base.version,
          updatedAt: nextTimestamp(row.tracking)
        },
        base,
        pending: crypto.randomUUID(),
        conflict: undefined,
        error: undefined
      });
    });
    void this.sync();
  }

  async moveQueue(id: string, step: -1 | 1) {
    let changed = false;
    await this.db.transaction('rw', this.table, async () => {
      const rows = await this.table
        .filter((r) => !r.tracking.deleted && r.tracking.status === 'queued')
        .toArray();
      const byId = new Map(rows.map((r) => [r.entryId, r]));
      const queue = sortQueue(
        rows.map((r) => ({ id: r.entryId, queueOrder: r.tracking.queueOrder }))
      );
      const index = queue.findIndex((item) => item.id === id);
      if (index === -1) return;
      const updates = reorderQueue(queue, index, step);
      for (const next of updates) {
        const row = byId.get(next.id)!;
        if (row.conflict)
          throw new Error('Resolve the sync conflict before reordering this movie.');
        await this.table.put({
          ...row,
          tracking: {
            ...row.tracking,
            queueOrder: next.queueOrder,
            updatedAt: nextTimestamp(row.tracking)
          },
          base: row.base ?? row.tracking,
          pending: crypto.randomUUID(),
          error: undefined
        });
        changed = true;
      }
    });
    if (changed) void this.sync();
  }

  async discard(row: Row) {
    await this.db.transaction('rw', this.table, this.meta, async () => {
      const current = await this.table.get(row.entryId);
      if (!current || current.pending !== row.pending || (!current.conflict && !current.error))
        return;
      const restore = current.conflict ?? current.base;
      if (restore?.entryId === current.entryId) {
        await this.table.put({
          entryId: current.entryId,
          ...(current.catalogId ? { catalogId: current.catalogId } : {}),
          tracking: restore
        });
      } else {
        await this.table.delete(current.entryId);
      }
      await this.meta.delete('trackingETag');
    });
    this.trackingETag = '';
    void this.sync();
  }

  async discardCatalog(key: string) {
    await this.db.transaction('rw', this.table, this.ops, async () => {
      const op = await this.ops.get(key);
      if (!op?.error) return;
      if (op.localId) await this.table.delete(op.localId);
      await this.ops.delete(key);
    });
    void this.sync();
  }

  async destroy() {
    clearTimeout(this.reconnect);
    await this.db.delete();
  }

  private async getMetaETag(key: MetaRow['key']): Promise<string> {
    if (key === 'trackingETag' && this.trackingETag !== undefined) return this.trackingETag;
    if (key === 'catalogETag' && this.catalogETag !== undefined) return this.catalogETag;
    const saved = (await this.meta.get(key))?.value ?? '';
    if (key === 'trackingETag') this.trackingETag = saved;
    else this.catalogETag = saved;
    return saved;
  }

  private async push(id: string): Promise<boolean> {
    const sent = await this.db.transaction('rw', this.table, async () => {
      const row = await this.table.get(id);
      if (!row?.pending || row.collect || row.conflict || row.error) return;
      if (row.sending) return row.sending;
      const sending = { key: row.pending, tracking: row.tracking };
      await this.table.update(id, { sending });
      return sending;
    });
    if (!sent) return false;
    const res = await this.request('tracking', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sent.key },
      body: JSON.stringify(sent.tracking)
    });
    const result = (await res.json().catch(() => null)) as
      CollectionEntry | { message?: string } | null;
    return this.db.transaction('rw', this.table, this.entries, async () => {
      const current = await this.table.get(id);
      if (!current?.pending) return false;
      if (res.ok && result && 'tracking' in result) {
        const existingEntry = await this.entries.get(result.entry.id);
        if (catalogChanged(existingEntry, result.entry)) await this.entries.put(result.entry);
        const newer =
          current.pending !== sent.key && rebase(current.tracking, sent.tracking, result.tracking);
        await this.table.put(
          newer
            ? {
                entryId: result.entry.id,
                tracking: newer,
                base: result.tracking,
                pending: current.pending
              }
            : { entryId: result.entry.id, tracking: result.tracking }
        );
        return Boolean(newer);
      } else if (res.status === 409 && result && 'tracking' in result) {
        const existingEntry = await this.entries.get(result.entry.id);
        if (catalogChanged(existingEntry, result.entry)) await this.entries.put(result.entry);
        await this.table.update(id, { conflict: result.tracking, sending: undefined });
        return false;
      } else if (res.status === 400 || res.status === 404 || res.status === 422) {
        const message =
          result && 'message' in result && typeof result.message === 'string'
            ? result.message
            : 'Could not save movie.';
        const superseded = current.pending !== sent.key;
        const error = superseded ? undefined : message;
        await this.table.update(id, { error, sending: undefined });
        return superseded;
      } else throw new Error('Sync failed.');
    });
  }

  private async pushCatalog(op: CatalogOp) {
    const { key, entry, collect, localId } = op;
    const res = await this.request('catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ entry, collect })
    });
    if (!res.ok) {
      if (![400, 404, 409, 422].includes(res.status))
        throw new Error('Could not save catalog entry.');
      const result = await res.json().catch(() => null);
      await this.ops.update(key, { error: result?.message || 'Could not save catalog entry.' });
      return;
    }
    const result: { entry: CatalogEntry; collection: CollectionEntry | null } = await res.json();
    if (
      !result?.entry?.id ||
      (collect && result.collection !== null && !result.collection?.tracking?.entryId)
    )
      throw new Error('Catalog write was not acknowledged.');
    await this.db.transaction('rw', this.table, this.entries, this.ops, this.meta, async () => {
      await this.entries.put(result.entry);
      if (localId && result.collection) {
        const server = result.collection.tracking;
        const canonicalId = server.entryId;
        const local = await this.table.get(localId);
        const existing = localId === canonicalId ? undefined : await this.table.get(canonicalId);
        const dirty = existing?.pending ? existing : undefined;
        const base = dirty?.tracking ?? server;
        const edited = local?.pending && local.base && rebase(local.tracking, local.base, base);
        if (localId !== canonicalId) {
          await this.table.delete(localId);
          await this.ops.where('after').equals(localId).modify({ after: canonicalId });
        }
        await this.table.put(
          edited
            ? {
                ...dirty,
                entryId: canonicalId,
                catalogId: undefined,
                tracking: { ...edited, entryId: canonicalId },
                base: dirty?.base ?? server,
                pending: local?.pending
              }
            : (dirty ?? { entryId: canonicalId, tracking: server })
        );
      } else if (localId && result.collection === null) {
        const id = result.entry.id;
        const local = await this.table.get(localId);
        const existing = localId === id ? undefined : await this.table.get(id);
        const occupied = existing?.pending || existing?.collect;
        const base = local?.base;
        const edited =
          local?.pending &&
          base &&
          !local.tracking.deleted &&
          rebase(local.tracking, base, local.tracking);

        if (local?.collect === key) {
          if (edited && base) {
            // Null acknowledges the POST but only tells us that membership was deleted.
            const conflict =
              !occupied && existing?.tracking.deleted
                ? existing.tracking
                : { ...base, entryId: id, version: 0, deleted: true };
            const draftId = occupied ? localId : id;
            await this.table.put({
              entryId: draftId,
              ...(draftId !== id ? { catalogId: id } : {}),
              tracking: { ...edited, entryId: draftId },
              base: { ...base, entryId: draftId },
              pending: local.pending,
              conflict
            });
            if (draftId !== localId) await this.table.delete(localId);
          } else {
            await this.table.delete(localId);
            if (existing && !occupied && !existing.tracking.deleted) await this.table.delete(id);
          }

          if (localId !== id && !(edited && occupied)) {
            await this.ops
              .where('after')
              .equals(localId)
              .modify((dependent) => {
                dependent.after = dependent.localId === id ? undefined : id;
              });
          }
        }
      }
      await this.ops.delete(key);
      if (collect && result.collection === null) await this.meta.delete('trackingETag');
    });
    if (collect && result.collection === null) this.trackingETag = '';
  }

  private async pullTracking() {
    const etag = await this.getMetaETag('trackingETag');
    const res = await this.request(
      'tracking',
      etag ? { headers: { 'If-None-Match': etag } } : undefined
    );
    if (res.status === 304) return;
    if (!res.ok) throw new Error('Could not load library.');
    const remote: CollectionEntry[] = await res.json();
    const nextETag = res.headers.get('etag') ?? '';
    await this.db.transaction('rw', this.table, this.entries, this.meta, async () => {
      const ids = remote.map((item) => item.entry.id);
      const [localRows, localEntries] = await Promise.all([
        this.table.bulkGet(ids),
        this.entries.bulkGet(ids)
      ]);
      const entryChanges: CatalogEntry[] = [];
      const rowChanges: Row[] = [];
      for (let i = 0; i < remote.length; i++) {
        const { entry, tracking } = remote[i];
        if (catalogChanged(localEntries[i], entry)) entryChanges.push(entry);
        const row = localRows[i];
        if (tracking.deleted && row?.conflict?.deleted && row.conflict.version === 0) {
          rowChanges.push({ ...row, conflict: tracking });
        } else if (!row?.pending && !row?.collect && tracking.version !== row?.tracking.version) {
          rowChanges.push({ entryId: entry.id, tracking });
        }
      }
      if (entryChanges.length) await this.entries.bulkPut(entryChanges);
      if (rowChanges.length) await this.table.bulkPut(rowChanges);
      if (nextETag) await this.meta.put({ key: 'trackingETag', value: nextETag });
      else await this.meta.delete('trackingETag');
    });
    this.trackingETag = nextETag;
  }

  private async pullCatalog() {
    const etag = await this.getMetaETag('catalogETag');
    const res = await this.request(
      'catalog',
      etag ? { headers: { 'If-None-Match': etag } } : undefined
    );
    if (res.status === 304) return;
    if (!res.ok) throw new Error('Could not load catalog.');
    const remote: CatalogEntry[] = await res.json();
    const nextETag = res.headers.get('etag') ?? '';
    await this.db.transaction('rw', this.entries, this.table, this.meta, async () => {
      const [existingEntries, rows] = await Promise.all([
        this.entries.toArray(),
        this.table.toArray()
      ]);
      const existingById = new Map(existingEntries.map((entry) => [entry.id, entry]));
      const remoteIds = new Set<string>();
      const changed: CatalogEntry[] = [];
      for (const entry of remote) {
        remoteIds.add(entry.id);
        if (catalogChanged(existingById.get(entry.id), entry)) changed.push(entry);
      }
      const referencedIds = new Set(rows.map((row) => row.catalogId ?? row.entryId));
      const staleIds: string[] = [];
      for (const existing of existingEntries) {
        if (!remoteIds.has(existing.id) && !referencedIds.has(existing.id)) {
          staleIds.push(existing.id);
        }
      }
      if (changed.length) await this.entries.bulkPut(changed);
      if (staleIds.length) await this.entries.bulkDelete(staleIds);
      if (nextETag) await this.meta.put({ key: 'catalogETag', value: nextETag });
      else await this.meta.delete('catalogETag');
    });
    this.catalogETag = nextETag;
  }

  async sync() {
    this.offline = !navigator.onLine;
    if (this.offline) {
      clearTimeout(this.reconnect);
      return;
    }
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    clearTimeout(this.reconnect);
    this.warning = '';
    let failed = false;
    try {
      await navigator.locks.request('mml-sync-' + this.owner, async () => {
        let progressed: boolean;
        do {
          this.again = false;
          progressed = false;
          const dirty = await this.table
            .filter((r) => !!r.pending && !r.collect && !r.conflict && !r.error)
            .toArray();
          dirty.sort((a, b) => comparePending(a.tracking, b.tracking));
          for (const row of dirty) {
            if (await this.push(row.entryId)) progressed = true;
          }
          for (const op of await this.ops.filter((op) => !op.error).toArray()) {
            const fresh = await this.ops.get(op.key);
            if (!fresh) continue;
            const prior = fresh.after ? await this.table.get(fresh.after) : undefined;
            if (prior?.pending || prior?.collect) continue;
            await this.pushCatalog(fresh);
            progressed = true;
          }
        } while (progressed || this.again);
        await this.pullTracking();
        await this.pullCatalog();
      });
      this.reconnectDelay = 1500;
    } catch {
      failed = true;
      this.warning = 'Sync unavailable. Local edits are kept on this device.';
      this.scheduleReconnect();
    } finally {
      this.syncing = false;
      const rerun = this.again;
      this.again = false;
      if (rerun && !failed) void this.sync();
    }
  }
}
