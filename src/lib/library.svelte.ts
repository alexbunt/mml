import Dexie, { liveQuery, type Table } from 'dexie';
import {
  catalogEntrySchema,
  extendEntry,
  fromMovieEntry,
  isPart,
  mergeConflictMessage,
  partId,
  providerReferenceKey,
  reconcileCatalogIdentity,
  sortReferences,
  validateParents,
  volumeId,
  type CatalogEntry
} from './catalog';
import type { CatalogEntry as LegacyCatalogEntry, Movie as LegacyMovie } from './movie';
import { type OwnershipRow, setOwned, syncOwnership } from './ownership';
import {
  comparePending,
  fromMovieTracking,
  groupLibrary,
  markEpisodeUnwatched,
  markEpisodeWatched,
  newTracking,
  progressEquals,
  reorderQueue,
  sortQueue,
  today,
  trackingSchema,
  validateProgress,
  watchEpisodeAgain,
  type LibraryEntry,
  type Tracking
} from './tracking';
import {
  seasonEpisodesLoaded,
  isTmdbSeason,
  releasedSeasonEpisodes,
  sortParts,
  tmdbSeriesId,
  type EpisodeEntry
} from './tv';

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
  predecessor?: string;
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

// A first collection can return an existing membership from another device.
// Rebase disjoint changes, but don't silently replace edits to the same field.
function overlaps(local: Tracking, base: Tracking, remote: Tracking) {
  return trackingFields.some(
    (field) =>
      field !== 'queueOrder' &&
      !fieldEquals(field, local[field], base[field]) &&
      !fieldEquals(field, remote[field], base[field]) &&
      !fieldEquals(field, local[field], remote[field])
  );
}

function catalogOperations(ops: CatalogOp[]) {
  const predecessors = new Set(ops.map((op) => op.predecessor));
  const tails = new Map<string, string>();
  const waiting = new Set<string>();
  for (const op of ops) {
    if (!predecessors.has(op.key)) tails.set(op.entry.id, op.key);
    if (op.after) waiting.add(op.after);
  }
  // One new operation per distinct entry in this transaction.
  return (entry: CatalogEntry, rows: Row[], collect: boolean) => {
    const key = crypto.randomUUID();
    const predecessor = tails.get(entry.id);
    if (!collect) return { key, entry, collect, predecessor };
    // A pending tombstone must be acknowledged before the new membership.
    const after = rows.find(
      (row) => row.tracking.deleted && (row.pending || row.collect) && !waiting.has(row.entryId)
    )?.entryId;
    const localId = rows.some((row) => row.entryId === entry.id) ? crypto.randomUUID() : entry.id;
    return { key, entry, collect, predecessor, after, localId };
  };
}

const nextTimestamp = (item: Pick<Tracking, 'updatedAt'>) =>
  new Date(Math.max(Date.now(), Date.parse(item.updatedAt) + 1)).toISOString();

const catalogChanged = (a: CatalogEntry | undefined, b: CatalogEntry) =>
  !a || JSON.stringify(a) !== JSON.stringify(b);

function projectCatalog(entries: readonly CatalogEntry[], ops: readonly CatalogOp[]) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  for (const { entry } of ops) {
    const current = byId.get(entry.id);
    byId.set(entry.id, current ? (extendEntry(current, entry) ?? current) : entry);
  }
  return byId;
}

// Parts converge on their structural slot, even when only one side has provider references.
function reconcileProposal(proposal: CatalogEntry, entries: Map<string, CatalogEntry>) {
  if (!isPart(proposal))
    return reconcileCatalogIdentity(proposal, entries.values(), (entry) => entry);
  const slot = entries.get(proposal.id);
  if (proposal.references.length) {
    const refs = new Set(proposal.references.map(providerReferenceKey));
    for (const entry of entries.values()) {
      if (entry !== slot && entry.references.some((ref) => refs.has(providerReferenceKey(ref))))
        return { kind: 'conflict' } as const;
    }
    if (slot?.references.length) {
      for (const ref of slot.references) refs.delete(providerReferenceKey(ref));
      if (refs.size) return { kind: 'conflict' } as const;
    }
  }
  return slot ? ({ kind: 'reuse', entry: slot } as const) : ({ kind: 'new' } as const);
}

export class Library {
  private db: Dexie;
  private table: Table<Row, string>;
  private entries: Table<CatalogEntry, string>;
  private ops: Table<CatalogOp, string>;
  private ownership: Table<OwnershipRow, string>;
  private meta: Table<MetaRow, MetaRow['key']>;
  private owner: string;
  rows = $state.raw<Row[]>([]);
  private cachedCatalog = $state.raw<CatalogEntry[]>([]);
  private catalogOps = $state.raw<CatalogOp[]>([]);
  private ownershipRows = $state.raw<OwnershipRow[]>([]);
  private catalogById = $derived(projectCatalog(this.cachedCatalog, this.catalogOps));
  ownedEditionIds: ReadonlySet<string> = $derived(
    new Set(this.ownershipRows.filter((row) => row.owned).map((row) => row.editionId))
  );
  private opByLocalId = $derived.by(() => {
    const map = new Map<string, CatalogOp>();
    for (const op of this.catalogOps) {
      if (op.localId) map.set(op.localId, op);
    }
    return map;
  });
  private toLibraryEntry(row: Row): LibraryEntry | undefined {
    const resolved = this.resolveEntry(row);
    if (!resolved) return undefined;
    const entry =
      resolved.id === row.tracking.entryId ? resolved : { ...resolved, id: row.tracking.entryId };
    return { entry, tracking: row.tracking };
  }
  items = $derived.by(() => {
    const items: LibraryEntry[] = [];
    for (const row of this.rows) {
      if (row.tracking.deleted) continue;
      const item = this.toLibraryEntry(row);
      if (item) items.push(item);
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
    const entries: CatalogEntry[] = [];
    const byRef = new Set<string>();
    for (const entry of this.catalogById.values()) {
      if (entry.references.some((ref) => byRef.has(providerReferenceKey(ref)))) continue;
      entries.push(entry);
      for (const ref of entry.references) byRef.add(providerReferenceKey(ref));
    }
    return entries;
  });
  private aliases = $derived.by(() => {
    const map = new Map<string, string>();
    for (const row of this.rows) {
      if (row.catalogId && !row.tracking.deleted) map.set(row.entryId, row.catalogId);
    }
    return map;
  });
  private trackingByCatalogId = $derived.by(() => {
    const map = new Map<string, LibraryEntry>();
    for (const row of this.rows) {
      if (row.tracking.deleted) continue;
      const item = this.toLibraryEntry(row);
      if (item) map.set(row.catalogId ?? row.entryId, item);
    }
    return map;
  });
  groups = $derived(groupLibrary(this.items, this.catalog, this.aliases));

  canonicalIdOf(entryId: string): string {
    return this.aliases.get(entryId) ?? entryId;
  }

  itemFor(catalogId: string): LibraryEntry | undefined {
    return this.trackingByCatalogId.get(catalogId);
  }

  async readEntryItem(catalogId: string): Promise<LibraryEntry | undefined> {
    const normalizedId = catalogId.toLowerCase();
    return this.db.transaction('r', this.table, this.entries, this.ops, async () => {
      const [rows, cachedEntries, ops] = await Promise.all([
        this.table.toArray(),
        this.entries.toArray(),
        this.ops.toArray()
      ]);
      const active = rows.find(
        (row) => !row.tracking.deleted && (row.catalogId ?? row.entryId) === normalizedId
      );
      if (!active) return undefined;
      const entries = projectCatalog(cachedEntries, ops);
      const resolved =
        entries.get(active.catalogId ?? active.entryId) ??
        ops.find((op) => op.localId === active.entryId)?.entry;
      if (!resolved) return undefined;
      const entry =
        resolved.id === active.tracking.entryId
          ? resolved
          : { ...resolved, id: active.tracking.entryId };
      return { entry, tracking: active.tracking };
    });
  }

  group(items: readonly LibraryEntry[] = this.items) {
    return groupLibrary(items, this.catalog, this.aliases);
  }
  pendingRows = $derived.by(() => {
    const items: PendingRow[] = [];
    for (const row of this.rows) {
      if (!row.pending || row.collect) continue;
      const entry = this.resolveEntry(row);
      if (entry) items.push({ ...row, entry });
    }
    return items;
  });
  pending = $derived([
    ...this.rows.filter((r) => r.pending && !r.collect),
    ...this.catalogOps,
    ...this.ownershipRows.filter((row) => row.pending)
  ]);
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
  private catchupTimer?: number;
  private catchupGeneration = 0;
  private catchupSeries = new Set<string>();
  private seasonLoads = new Map<string, Promise<EpisodeEntry[]>>();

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
    this.db.version(5).stores({ ownership: 'editionId' });
    this.table = this.db.table('tracking');
    this.entries = this.db.table('catalog');
    this.ops = this.db.table('catalogOps');
    this.ownership = this.db.table('ownership');
    this.meta = this.db.table('meta');
  }

  private resolveEntry(row: Row): CatalogEntry | undefined {
    const id = row.catalogId ?? row.entryId;
    return this.catalogById.get(id) ?? this.opByLocalId.get(row.entryId)?.entry;
  }

  isInLibrary(entry: Pick<CatalogEntry, 'id' | 'references'>): boolean {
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
        this.db.transaction('r', this.table, this.entries, this.ops, this.ownership, () =>
          Promise.all([
            this.table.toArray(),
            this.entries.toArray(),
            this.ops.toArray(),
            this.ownership.toArray()
          ])
        )
      ).subscribe({
        next: ([rows, catalog, ops, ownership]) => {
          this.rows = rows;
          this.cachedCatalog = catalog;
          this.catalogOps = ops;
          this.ownershipRows = ownership;
          if (settled || this.items.length || this.catalog.length) this.loading = false;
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
      this.cancelCatalogCatchup();
      this.db.close();
    };
  }

  private async hasUnloadedTmdbSeasons(seriesId: string): Promise<boolean> {
    const catalog = await this.readProjectedCatalog();
    const seasons = [...catalog.values()].filter(
      (entry): entry is Extract<CatalogEntry, { format: 'season' }> =>
        entry.format === 'season' &&
        entry.metadata.parentId === seriesId &&
        isTmdbSeason(entry)
    );
    if (!seasons.length) return false;
    const bySeason = new Map<string, EpisodeEntry[]>();
    for (const entry of catalog.values()) {
      if (entry.format !== 'episode') continue;
      const list = bySeason.get(entry.metadata.parentId) ?? [];
      list.push(entry);
      bySeason.set(entry.metadata.parentId, list);
    }
    return seasons.some((season) => !seasonEpisodesLoaded(season, bySeason.get(season.id) ?? []));
  }

  private cancelCatalogCatchup() {
    ++this.catchupGeneration;
    clearTimeout(this.catchupTimer);
    this.catchupSeries.clear();
  }

  private scheduleCatalogCatchup(step = 0) {
    const delays = [1500, 3000, 5000, 8000];
    if (!navigator.onLine || !this.db.isOpen()) {
      this.cancelCatalogCatchup();
      return;
    }
    clearTimeout(this.catchupTimer);
    const generation = ++this.catchupGeneration;
    const isCurrent = () => generation === this.catchupGeneration;
    const prune = async () => {
      for (const id of [...this.catchupSeries]) {
        const unloaded = await this.hasUnloadedTmdbSeasons(id);
        if (!isCurrent()) return;
        if (!unloaded) this.catchupSeries.delete(id);
      }
    };
    this.catchupTimer = window.setTimeout(async () => {
      if (!isCurrent() || !navigator.onLine || !this.db.isOpen()) return;
      await prune();
      if (!isCurrent() || !this.catchupSeries.size) return;
      if (!this.syncing) {
        await navigator.locks
          .request('mml-sync-' + this.owner, () => {
            if (isCurrent()) return this.pullCatalog();
          })
          .catch(() => {});
      }
      if (!isCurrent()) return;
      await prune();
      if (!isCurrent()) return;
      if (this.catchupSeries.size && step + 1 < delays.length) {
        this.scheduleCatalogCatchup(step + 1);
      } else {
        this.catchupSeries.clear();
      }
    }, delays[step]);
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

  async setOwned(editionId: string, owned: boolean) {
    await this.db.transaction('rw', this.entries, this.ops, this.ownership, async () => {
      editionId = editionId.toLowerCase();
      const hasEdition = (entry: CatalogEntry) =>
        !!entry.editions?.some(({ id }) => id.toLowerCase() === editionId);
      const entry = await this.entries.filter(hasEdition).first();
      if (!entry && !(await this.ops.filter((op) => hasEdition(op.entry)).first()))
        throw new Error('Unknown edition.');
      await setOwned(this.ownership, editionId, owned);
    });
    void this.sync();
  }

  async importTmdbSeries(tmdbId: number, track: boolean) {
    const res = await this.request('catalog/tv', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID()
      },
      body: JSON.stringify({ tmdbId, track })
    });
    const data = (await res.json().catch(() => null)) as
      | {
          entry: CatalogEntry;
          seasons: CatalogEntry[];
          library: LibraryEntry | null;
          queued?: number;
        }
      | { message?: string }
      | null;
    if (!res.ok) {
      throw new Error(
        data && 'message' in data && typeof data.message === 'string'
          ? data.message
          : 'Could not import TV series.'
      );
    }
    if (!data || !('entry' in data) || !Array.isArray(data.seasons)) {
      throw new Error('Could not import TV series.');
    }
    const entry = catalogEntrySchema.parse(data.entry);
    const seasons = data.seasons.map((season) => catalogEntrySchema.parse(season));
    await navigator.locks.request('mml-sync-' + this.owner, async () => {
      await this.db.transaction('rw', this.entries, this.table, this.meta, async () => {
        await this.entries.bulkPut([entry, ...seasons]);
        if (data.library) {
          const existing = await this.table.get(entry.id);
          if (!existing?.pending && !existing?.collect) {
            await this.table.put({ entryId: entry.id, tracking: data.library.tracking });
          }
        }
        await this.meta.delete('catalogETag');
        if (track) await this.meta.delete('trackingETag');
      });
      this.catalogETag = '';
      if (track) this.trackingETag = '';
    });
    if (typeof data.queued === 'number' && data.queued > 0) {
      this.catchupSeries.add(entry.id);
      this.scheduleCatalogCatchup();
    }
    return { entry, seasons, library: data.library };
  }

  loadSeasonEpisodes(seriesId: string, seasonNumber: number): Promise<EpisodeEntry[]> {
    const normalizedId = seriesId.toLowerCase();
    const cacheKey = `${normalizedId}:${seasonNumber}`;
    const inFlight = this.seasonLoads.get(cacheKey);
    if (inFlight) return inFlight;

    if (!navigator.onLine) {
      return Promise.reject(new Error('Connect to load episodes for this season.'));
    }

    // Order the request and cache write together with catalog pulls in every tab.
    const promise = navigator.locks
      .request('mml-sync-' + this.owner, async () => {
        const res = await this.request(
          `catalog/tv/${encodeURIComponent(normalizedId)}/seasons/${seasonNumber}`,
          { method: 'POST' }
        );
        const data = (await res.json().catch(() => null)) as
          { season: CatalogEntry; episodes: CatalogEntry[] } | { message?: string } | null;
        if (!res.ok) {
          throw new Error(
            data && 'message' in data && typeof data.message === 'string'
              ? data.message
              : 'Could not load season episodes.'
          );
        }
        if (!data || !('episodes' in data) || !Array.isArray(data.episodes)) {
          throw new Error('Could not load season episodes.');
        }
        const season = catalogEntrySchema.parse(data.season);
        if (
          season.format !== 'season' ||
          season.metadata.parentId !== normalizedId ||
          season.metadata.number !== seasonNumber
        ) {
          throw new Error('Unexpected season in episode response.');
        }
        const episodes = sortParts(
          data.episodes.map((ep) => {
            const parsed = catalogEntrySchema.parse(ep);
            if (parsed.format !== 'episode' || parsed.metadata.parentId !== season.id) {
              throw new Error('Unexpected episode in season response.');
            }
            return parsed;
          })
        );
        await this.db.transaction('rw', this.entries, this.meta, async () => {
          await this.entries.bulkPut([season, ...episodes]);
          await this.meta.delete('catalogETag');
        });
        this.catalogETag = '';
        return episodes;
      })
      .finally(() => {
        this.seasonLoads.delete(cacheKey);
      });

    this.seasonLoads.set(cacheKey, promise);
    return promise;
  }

  private async mutateTrackingEntries(
    entryIds: readonly string[],
    mutate: (item: LibraryEntry, existed: boolean) => boolean | void,
    options?: {
      baseQueueOrder?: number;
      requireExisting?: boolean;
      onWrite?: (tracking: Tracking) => void;
    }
  ): Promise<number> {
    const uniqueIds = [...new Set(entryIds.map((id) => id.toLowerCase()))];
    if (!uniqueIds.length) return 0;

    const validateDraft = (tracking: Tracking, canonical: CatalogEntry) => {
      const valid = trackingSchema.parse(tracking);
      const progressError = validateProgress(valid.progress, canonical);
      if (progressError) throw new Error(progressError);
      return valid;
    };

    let updated = 0;
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      const [ops, cachedEntries, allRows] = await Promise.all([
        this.ops.toArray(),
        this.entries.toArray(),
        this.table.toArray()
      ]);
      const entries = projectCatalog(cachedEntries, ops);
      const rowsByCatalogId = new Map<string, Row[]>();
      for (const row of allRows) {
        const key = row.catalogId ?? row.entryId;
        const list = rowsByCatalogId.get(key) ?? [];
        list.push(row);
        rowsByCatalogId.set(key, list);
      }

      const operation = catalogOperations(ops);
      for (const id of uniqueIds) {
        const canonical = entries.get(id);
        if (!canonical) throw new Error('This entry is not in the catalog.');
        const rows = rowsByCatalogId.get(id) ?? [];
        const active = rows.find((row) => !row.tracking.deleted);

        if (active) {
          const draft: LibraryEntry = {
            entry: canonical,
            tracking: structuredClone(active.tracking)
          };
          if (mutate(draft, true) === false) continue;
          if (active.conflict) {
            throw new Error('Resolve the sync conflict before editing this entry.');
          }
          const valid = validateDraft(draft.tracking, canonical);

          const base = active.base ?? active.tracking;
          const nextRow: Row = {
            ...active,
            tracking: {
              ...valid,
              entryId: active.entryId,
              version: base.version,
              updatedAt: nextTimestamp(active.tracking)
            },
            base,
            pending: crypto.randomUUID(),
            error: undefined
          };
          await this.table.put(nextRow);
          options?.onWrite?.(nextRow.tracking);
          updated++;
          continue;
        }

        if (options?.requireExisting) {
          throw new Error('This entry is no longer in your library.');
        }
        const op = operation(canonical, rows, true);
        const localId = op.localId!;
        const base: Tracking = {
          ...newTracking(canonical, options?.baseQueueOrder ?? Date.now()),
          entryId: localId
        };
        const draft: LibraryEntry = { entry: canonical, tracking: structuredClone(base) };
        if (mutate(draft, false) === false) continue;
        const valid = validateDraft(draft.tracking, canonical);

        await this.ops.add(op);

        const edited = rebase(valid, base, base);
        const nextRow: Row = {
          entryId: localId,
          ...(localId !== canonical.id ? { catalogId: canonical.id } : {}),
          tracking: {
            ...valid,
            entryId: localId,
            version: 0,
            updatedAt: edited ? nextTimestamp(base) : base.updatedAt
          },
          base,
          collect: op.key,
          ...(edited ? { pending: crypto.randomUUID() } : {})
        };
        await this.table.put(nextRow);
        options?.onWrite?.(nextRow.tracking);
        updated++;
      }
    });

    if (updated > 0) void this.sync();
    return updated;
  }

  async setEpisodeWatched(
    episodeId: string,
    watched: boolean,
    currentDay = today()
  ): Promise<void> {
    await this.mutateTrackingEntries([episodeId], (item) => {
      if (item.entry.format !== 'episode') throw new Error('Entry is not an episode.');
      if ((item.tracking.status === 'completed') === watched) return false;
      if (watched) markEpisodeWatched(item, currentDay);
      else markEpisodeUnwatched(item);
    });
  }

  async watchEpisodeAgain(episodeId: string, currentDay = today()): Promise<void> {
    await this.mutateTrackingEntries([episodeId], (item) => {
      if (item.entry.format !== 'episode') throw new Error('Entry is not an episode.');
      watchEpisodeAgain(item, currentDay);
    });
  }

  private async readProjectedCatalog() {
    const [ops, cachedEntries] = await this.db.transaction('r', this.entries, this.ops, () =>
      Promise.all([this.ops.toArray(), this.entries.toArray()])
    );
    return projectCatalog(cachedEntries, ops);
  }

  private episodesForSeason(
    catalog: ReadonlyMap<string, CatalogEntry>,
    seasonId: string
  ): EpisodeEntry[] {
    return [...catalog.values()].filter(
      (entry): entry is EpisodeEntry =>
        entry.format === 'episode' && entry.metadata.parentId === seasonId
    );
  }

  async markSeasonWatched(
    seasonId: string,
    upToNumber?: number,
    currentDay = today()
  ): Promise<number> {
    const catalog = await this.readProjectedCatalog();
    const season = catalog.get(seasonId.toLowerCase());
    if (season?.format !== 'season') throw new Error('Season not found.');
    const series = catalog.get(season.metadata.parentId);
    if (series?.format !== 'series') throw new Error('Series not found.');

    let episodes = this.episodesForSeason(catalog, season.id);
    if (
      isTmdbSeason(season) &&
      tmdbSeriesId(series) !== null &&
      !seasonEpisodesLoaded(season, episodes)
    ) {
      await this.loadSeasonEpisodes(series.id, season.metadata.number);
      // The response doesn't include pending manual additions.
      episodes = this.episodesForSeason(await this.readProjectedCatalog(), season.id);
    }
    const released = releasedSeasonEpisodes(episodes, currentDay, upToNumber);
    return this.mutateTrackingEntries(
      released.map((ep) => ep.id),
      (item) => {
        if (item.tracking.status === 'completed') return false;
        markEpisodeWatched(item, currentDay);
      }
    );
  }

  async saveEntryTracking(entry: CatalogEntry, next: Tracking): Promise<void>;
  async saveEntryTracking(
    entry: CatalogEntry,
    next: Tracking,
    draft: { base: Tracking; tracked: boolean }
  ): Promise<Tracking>;
  async saveEntryTracking(
    entry: CatalogEntry,
    next: Tracking,
    draft?: { base: Tracking; tracked: boolean }
  ): Promise<Tracking | void> {
    const canonical = catalogEntrySchema.parse(entry);
    const valid = trackingSchema.parse(next);
    const progressError = validateProgress(valid.progress, canonical);
    if (progressError) throw new Error(progressError);

    // Only treat queueOrder as a local edit when the user explicitly queued the entry,
    // so offline edits to other fields do not overwrite an existing server queueOrder.
    const baseQueueOrder = valid.status === 'queued' ? 0 : valid.queueOrder;
     let written: Tracking | undefined;
     await this.mutateTrackingEntries(
       [canonical.id],
       (item, existed) => {
         if (existed) {
           if (!draft || overlaps(valid, draft.base, item.tracking)) {
             throw new Error('This entry changed. Reopen it to see the latest edits.');
           }
           if (valid.deleted && rebase(item.tracking, draft.base, draft.base)) {
             throw new Error('This entry changed. Reopen it to see the latest edits.');
           }
           const merged = rebase(valid, draft.base, item.tracking);
           if (!merged || !rebase(merged, item.tracking, item.tracking)) {
             written = item.tracking;
             return false;
           }
           if (
             merged.status === 'queued' &&
             item.tracking.status === 'queued' &&
             item.tracking.queueOrder !== draft.base.queueOrder
           ) {
             merged.queueOrder = item.tracking.queueOrder;
           }
           item.tracking = merged;
           return;
         }
         item.tracking = {
           ...valid,
           entryId: item.tracking.entryId,
           version: 0
         };
       },
       {
         baseQueueOrder,
         requireExisting: draft?.tracked,
         onWrite: (tracking) => (written = tracking)
       }
     );
    if (draft) return written!;
  }

  async add(input: CatalogEntry, track: boolean) {
    input = catalogEntrySchema.parse(input);
    if (isPart(input) && (input.id === input.metadata.parentId || input.id === volumeId(input)))
      throw new Error('A catalog part cannot be its own parent.');

    const id = isPart(input)
      ? await partId(input.metadata.parentId, input.format, input.metadata.number)
      : input.id;
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      const proposal: CatalogEntry = { ...input, id, references: sortReferences(input.references) };
      const [ops, cachedEntries, allRows] = await Promise.all([
        this.ops.toArray(),
        this.entries.toArray(),
        this.table.toArray()
      ]);
      const entries = projectCatalog(cachedEntries, ops);
      const claimedId = allRows.find((row) => row.entryId === input.id)?.catalogId ?? input.id;
      if (isPart(proposal) && claimedId !== id && entries.has(claimedId))
        throw new Error(mergeConflictMessage);

      const parentError = validateParents(proposal, entries);
      if (parentError) throw new Error(parentError);

      const identity =
        !isPart(proposal) && claimedId !== id && entries.has(claimedId)
          ? { ...proposal, id: claimedId }
          : proposal;
      const match = reconcileProposal(identity, entries);
      if (match.kind === 'conflict') throw new Error(mergeConflictMessage);
      const current = match.kind === 'reuse' ? match.entry : undefined;
      const entry = current ? extendEntry(current, proposal) : proposal;
      if (!entry) throw new Error(mergeConflictMessage);
      if (entry !== current && proposal.editions?.length) {
        const ids = new Set(proposal.editions.map((edition) => edition.id));
        for (const known of entries.values()) {
          if (known.id !== entry.id && known.editions?.some((edition) => ids.has(edition.id)))
            throw new Error(mergeConflictMessage);
        }
      }

      const rows = allRows.filter((row) => (row.catalogId ?? row.entryId) === entry.id);
      const collect = track && !rows.some(({ tracking }) => !tracking.deleted);
      if (!collect && entry === current) return;

      const op = catalogOperations(ops)(entry, rows, collect);
      await this.ops.add(op);
      const { key, localId } = op;
      if (!localId) return;
      const tracking = { ...newTracking(entry, Date.now()), entryId: localId };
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
    await this.db.transaction(
      'rw',
      this.table,
      this.entries,
      this.ops,
      this.ownership,
      async () => {
        const op = await this.ops.get(key);
        if (!op?.error) return;
        if (op.localId) await this.table.delete(op.localId);
        await this.ops.delete(key);
        if (op.entry.editions?.length) {
          const dropped = new Set(op.entry.editions.map((edition) => edition.id));
          const [entries, remainingOps] = await Promise.all([
            this.entries.toArray(),
            this.ops.toArray()
          ]);
          for (const entry of entries) {
            for (const edition of entry.editions ?? []) dropped.delete(edition.id);
          }
          for (const remaining of remainingOps) {
            for (const edition of remaining.entry.editions ?? []) dropped.delete(edition.id);
          }
          if (dropped.size) {
            const rows = await this.ownership.bulkGet([...dropped]);
            const staleIds = rows
              .filter((row): row is OwnershipRow => !!row?.pending)
              .map((row) => row.editionId);
            if (staleIds.length) await this.ownership.bulkDelete(staleIds);
          }
        }
      }
    );
    void this.sync();
  }

  async destroy() {
    clearTimeout(this.reconnect);
    this.cancelCatalogCatchup();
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
      LibraryEntry | { message?: string } | null;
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

  // Only unsent dependents change identity: a prerequisite POST must be acknowledged first.
  private async remapDependents(from: string, to: string) {
    const ops = await this.ops.toArray();
    if (!ops.length) return;
    const ids = new Map([[from, to]]);
    // Map both tiers before rewriting links: chapters can reference a sibling volume.
    for (const episode of [false, true]) {
      for (const { entry } of ops) {
        if (!isPart(entry) || (entry.format === 'episode') !== episode || ids.has(entry.id))
          continue;
        const parent = ids.get(entry.metadata.parentId);
        if (parent)
          ids.set(
            entry.id,
            await Dexie.waitFor(partId(parent, entry.format, entry.metadata.number))
          );
      }
    }

    const moved = new Map<string, string>();
    for (const row of await this.table.toArray()) {
      const catalogId = ids.get(row.catalogId ?? row.entryId);
      if (!catalogId) continue;
      // A temporary alias stays separate from an occupied canonical membership until POST rebase.
      if (row.catalogId || (await this.table.get(catalogId))) {
        await this.table.update(row.entryId, { catalogId });
        continue;
      }
      moved.set(row.entryId, catalogId);
      const rename = (tracking: Tracking) => ({ ...tracking, entryId: catalogId });
      await this.table.delete(row.entryId);
      await this.table.put({
        ...row,
        entryId: catalogId,
        tracking: rename(row.tracking),
        base: row.base && rename(row.base),
        conflict: row.conflict && rename(row.conflict),
        sending: row.sending && { ...row.sending, tracking: rename(row.sending.tracking) }
      });
    }
    for (const op of ops) {
      const entry = op.entry;
      const id = ids.get(entry.id);
      const parent = isPart(entry) && ids.get(entry.metadata.parentId);
      const volume = volumeId(entry);
      const nextVolumeId = volume && ids.get(volume);
      const localId = op.localId && moved.get(op.localId);
      const after = op.after && moved.get(op.after);
      if (!id && !parent && !nextVolumeId && !localId && !after) continue;
      let next = id ? { ...entry, id } : entry;
      if (parent && isPart(next))
        next = { ...next, metadata: { ...next.metadata, parentId: parent } };
      if (nextVolumeId && (next.format === 'chapter' || next.format === 'issue'))
        next = { ...next, metadata: { ...next.metadata, volumeId: nextVolumeId } };
      await this.ops.put({
        ...op,
        entry: next,
        localId: localId ?? op.localId,
        after: after ?? op.after
      });
    }
  }

  private async pushCatalog(op: CatalogOp) {
    const { key, entry, collect: track, localId } = op;
    const res = await this.request('catalog', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({ entry, track })
    });
    if (!res.ok) {
      if (![400, 404, 409, 422].includes(res.status))
        throw new Error('Could not save catalog entry.');
      const result = await res.json().catch(() => null);
      await this.ops.update(key, { error: result?.message || 'Could not save catalog entry.' });
      return;
    }
    const result: { entry: CatalogEntry; library: LibraryEntry | null } = await res.json();
    if (
      !result?.entry?.id ||
      (track && result.library !== null && !result.library?.tracking?.entryId)
    )
      throw new Error('Catalog write was not acknowledged.');
    await this.db.transaction('rw', this.table, this.entries, this.ops, this.meta, async () => {
      await this.entries.put(result.entry);
      if (localId && result.library) {
        const server = result.library.tracking;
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
                pending: local.pending,
                conflict:
                  !dirty && local.base && overlaps(local.tracking, local.base, server)
                    ? server
                    : dirty?.conflict
              }
            : (dirty ?? { entryId: canonicalId, tracking: server })
        );
      } else if (localId && result.library === null) {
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
      if (result.entry.id !== entry.id) await this.remapDependents(entry.id, result.entry.id);
      if (track && result.library === null) await this.meta.delete('trackingETag');
    });
    if (track && result.library === null) this.trackingETag = '';
  }

  private async pullTracking() {
    const etag = await this.getMetaETag('trackingETag');
    const res = await this.request(
      'tracking',
      etag ? { headers: { 'If-None-Match': etag } } : undefined
    );
    if (res.status === 304) return;
    if (!res.ok) throw new Error('Could not load library.');
    const remote: LibraryEntry[] = await res.json();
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
          const ops = await this.ops.toArray();
          const keys = new Set(ops.map((op) => op.key));
          const queued = new Set(ops.map((op) => op.entry.id));
          for (const op of ops) {
            if (op.error || (op.predecessor && keys.has(op.predecessor))) continue;
            const volume = volumeId(op.entry);
            if (
              isPart(op.entry) &&
              (queued.has(op.entry.metadata.parentId) || (volume && queued.has(volume)))
            )
              continue;
            const prior = op.after ? await this.table.get(op.after) : undefined;
            if (prior?.pending || prior?.collect) continue;
            // Earlier acknowledgments in this pass may have rewritten this op.
            const fresh = await this.ops.get(op.key);
            if (!fresh || fresh.after !== op.after || fresh.entry.id !== op.entry.id) continue;
            await this.pushCatalog(fresh);
            progressed = true;
          }
        } while (progressed || this.again);
        await this.pullTracking();
        await this.pullCatalog();
        if (
          (await this.ownership.count()) ||
          (await this.entries.filter((entry) => !!entry.editions?.length).first())
        )
          await syncOwnership(this.ownership, this.entries, this.ops, this.request.bind(this));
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
