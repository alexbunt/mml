import Dexie, { liveQuery, type Table } from 'dexie';
import {
  mergeConflictMessage,
  movieIdentity,
  movieIdentityKey,
  reconcileCatalogIdentity
} from './catalog';
import type { CatalogEntry, Movie } from './movie';
import { comparePending, newMovie, reorderQueue, sortQueue } from './tracking';

type MovieWrite = { key: string; movie: Movie };

export type Row = {
  movie: Movie;
  base?: Movie;
  pending?: string;
  collect?: string;
  sending?: MovieWrite;
  conflict?: Movie;
  error?: string;
};

type CatalogOp = {
  key: string;
  entry: CatalogEntry;
  collect: boolean;
  localId?: string;
  after?: string;
  error?: string;
};

const metadata = ({ id, title, year, tmdbId, poster, overview, runtime }: CatalogEntry) => ({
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

// Only overlay local edits; catalog POST may return an already tracked movie, not defaults.
function rebase(movie: Movie, base: Movie, target: Movie) {
  let next: Movie | undefined;
  for (const field of trackingFields) {
    const value = movie[field];
    if (
      value === base[field] ||
      (Array.isArray(value) && JSON.stringify(value) === JSON.stringify(base[field]))
    )
      continue;
    next = { ...(next ?? target), [field]: value, updatedAt: movie.updatedAt };
  }
  return next;
}

const nextTimestamp = (movie: Movie) =>
  new Date(Math.max(Date.now(), Date.parse(movie.updatedAt) + 1)).toISOString();

export class Library {
  private db: Dexie;
  private table: Table<Row, string>;
  private entries: Table<CatalogEntry, string>;
  private ops: Table<CatalogOp, string>;
  private owner: string;
  rows = $state.raw<Row[]>([]);
  private cachedCatalog = $state.raw<CatalogEntry[]>([]);
  private catalogOps = $state.raw<CatalogOp[]>([]);
  movies = $derived(
    this.rows
      .filter((r) => !r.movie.deleted)
      .map((r) => r.movie)
      .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))
  );
  catalog = $derived.by(() => {
    const entries = new Map(this.cachedCatalog.map((entry) => [movieIdentityKey(entry), entry]));
    const collecting = new Map<string, CatalogEntry>();
    for (const { entry, localId } of this.catalogOps) {
      const key = movieIdentityKey(entry);
      if (!entries.has(key)) entries.set(key, entry);
      if (localId) collecting.set(localId, entry);
    }
    for (const row of this.rows) {
      if (row.movie.deleted) continue;
      const key = movieIdentityKey(collecting.get(row.movie.id) ?? row.movie);
      const entry = entries.get(key);
      if (!entry) entries.set(key, metadata(row.movie));
      else if (row.collect && entry.id !== row.movie.id)
        entries.set(key, { ...entry, id: row.movie.id });
    }
    return [...entries.values()];
  });
  pendingRows = $derived(this.rows.filter((r) => r.pending && !r.collect));
  pending = $derived([...this.pendingRows, ...this.catalogOps]);
  catalogErrors = $derived(this.catalogOps.filter((op) => op.error !== undefined));
  loading = $state(true);
  syncing = $state(false);
  offline = $state(!navigator.onLine);
  warning = $state('');
  private again = false;
  private movieETag = '';
  private catalogETag = '';
  private reconnect?: number;
  private reconnectDelay = 1500;

  constructor(owner: string) {
    this.owner = owner;
    this.db = new Dexie('mml-' + owner);
    this.db.version(1).stores({ movies: 'movie.id' });
    this.db
      .version(2)
      .stores({
        movies: 'movie.id,movie.tmdbId',
        catalog: 'id,tmdbId',
        catalogOps: 'key,after'
      })
      .upgrade(async (tx) => {
        // A local v1 creation has never had a membership to PUT against.
        const rows: Table<Row, string> = tx.table('movies');
        const ops: Table<CatalogOp, string> = tx.table('catalogOps');
        const creates = await rows
          .filter((row) => !!row.pending && row.movie.version === 0)
          .toArray();
        for (const { movie, pending } of creates) {
          const entry = metadata(movie);
          const key = crypto.randomUUID();
          await ops.add({ key, entry, collect: true, localId: entry.id });
          await rows.put({
            movie,
            base: { ...newMovie(entry, 0), id: entry.id },
            pending,
            collect: key
          });
        }
      });
    this.table = this.db.table('movies');
    this.entries = this.db.table('catalog');
    this.ops = this.db.table('catalogOps');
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
          if (settled || this.movies.length || this.catalog.length) this.loading = false;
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
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      const [ops, byId, byReference, rowById] = await Promise.all([
        this.ops.toArray(),
        this.entries.get(input.id),
        input.tmdbId === null
          ? undefined
          : this.entries.where('tmdbId').equals(input.tmdbId).first(),
        this.table.get(input.id)
      ]);
      const proposal = movieIdentity(input);
      const local = ops.find((op) => op.localId === input.id);
      const queued = reconcileCatalogIdentity(
        { ...proposal, id: local?.entry.id ?? input.id },
        ops,
        (op) => movieIdentity(op.entry)
      );
      const cached = reconcileCatalogIdentity(
        proposal,
        [byId, byReference].filter((entry) => entry !== undefined),
        movieIdentity
      );
      if (
        queued.kind === 'conflict' ||
        cached.kind === 'conflict' ||
        (rowById && movieIdentityKey(rowById.movie) !== movieIdentityKey(input))
      ) {
        throw new Error(mergeConflictMessage);
      }
      const entry =
        cached.kind === 'reuse'
          ? cached.entry
          : queued.kind === 'reuse'
            ? queued.entry.entry
            : metadata(input);
      const rows =
        entry.tmdbId === null
          ? (
              await this.table.bulkGet(entry.id === input.id ? [entry.id] : [entry.id, input.id])
            ).filter((row) => row !== undefined)
          : await this.table.where('movie.tmdbId').equals(entry.tmdbId).toArray();
      if (!collect && (cached.kind === 'reuse' || queued.kind === 'reuse' || rows.length)) return;
      if (collect && rows.some(({ movie }) => !movie.deleted)) return;
      const key = crypto.randomUUID();
      if (!collect) {
        await this.ops.add({ key, entry, collect });
        return;
      }
      // Leave the old tombstone in place until its PUT is acknowledged.
      const waiting = rows.find(
        (row) =>
          row.movie.deleted &&
          (row.pending || row.collect) &&
          !ops.some((op) => op.after === row.movie.id)
      );
      const localId = rows.some((row) => row.movie.id === entry.id)
        ? crypto.randomUUID()
        : entry.id;
      const movie = { ...newMovie(entry, Date.now()), id: localId };
      await this.ops.add({ key, entry, collect, localId, after: waiting?.movie.id });
      await this.table.put({ movie, base: movie, collect: key });
    });
    void this.sync();
  }

  async save(movie: Movie, resolve = false) {
    await this.db.transaction('rw', this.table, this.ops, async () => {
      const row = await this.table.get(movie.id);
      if (!row) throw new Error('This movie is not in your library.');
      if (!resolve) {
        if (row.conflict) throw new Error('Resolve the sync conflict before editing this movie.');
        if (row.movie.deleted || row.movie.updatedAt !== movie.updatedAt)
          throw new Error('This movie changed. Reopen it to see the latest edits.');
      }
      const base = row.conflict ?? row.base ?? row.movie;
      if (resolve && row.conflict?.deleted) {
        if (movie.deleted) {
          await this.table.put({ movie: base });
          return;
        }
        const entry = metadata(base);
        const localId = movie.id;
        const key = crypto.randomUUID();
        await this.ops.add({
          key,
          entry,
          collect: true,
          localId,
          after: localId === entry.id ? undefined : entry.id
        });
        await this.table.put({
          movie: {
            ...movie,
            ...entry,
            id: localId,
            version: 0,
            updatedAt: nextTimestamp(row.movie)
          },
          base:
            row.movie.version === 0 ? row.base : { ...newMovie(entry, Date.now()), id: localId },
          pending: crypto.randomUUID(),
          collect: key
        });
        return;
      }
      await this.table.put({
        ...row,
        movie: {
          ...movie,
          ...metadata(base),
          version: base.version,
          updatedAt: nextTimestamp(row.movie)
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
        .filter((r) => !r.movie.deleted && r.movie.status === 'queued')
        .toArray();
      const byId = new Map(rows.map((r) => [r.movie.id, r]));
      const queue = sortQueue(rows.map((r) => r.movie));
      const index = queue.findIndex((m) => m.id === id);
      if (index === -1) return;
      const updates = reorderQueue(queue, index, step);
      for (const next of updates) {
        const row = byId.get(next.id)!;
        if (row.conflict)
          throw new Error('Resolve the sync conflict before reordering this movie.');
        await this.table.put({
          ...row,
          movie: { ...next, updatedAt: nextTimestamp(row.movie) },
          base: row.base ?? row.movie,
          pending: crypto.randomUUID(),
          error: undefined
        });
        changed = true;
      }
    });
    if (changed) void this.sync();
  }

  async discard(row: Row) {
    await this.db.transaction('rw', this.table, async () => {
      const current = await this.table.get(row.movie.id);
      if (!current || current.pending !== row.pending || (!current.conflict && !current.error))
        return;
      const restore = current.conflict ?? current.base;
      if (restore?.id === current.movie.id) await this.table.put({ movie: restore });
      else await this.table.delete(current.movie.id);
    });
    this.movieETag = '';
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

  private async push(id: string) {
    const sent = await this.db.transaction('rw', this.table, async () => {
      const row = await this.table.get(id);
      if (!row?.pending || row.collect || row.conflict || row.error) return;
      if (row.sending) return row.sending;
      const sending = { key: row.pending, movie: row.movie };
      await this.table.update(id, { sending });
      return sending;
    });
    if (!sent) return;
    const res = await this.request('movies', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': sent.key },
      body: JSON.stringify(sent.movie)
    });
    const result = await res.json().catch(() => null);
    await this.db.transaction('rw', this.table, async () => {
      const current = await this.table.get(id);
      if (!current?.pending) return;
      if (res.ok && result) {
        const newer = current.pending !== sent.key && rebase(current.movie, sent.movie, result);
        await this.table.put(
          newer ? { movie: newer, base: result, pending: current.pending } : { movie: result }
        );
      } else if (res.status === 409 && result) {
        await this.table.update(id, { conflict: result, sending: undefined });
      } else if (res.status === 400 || res.status === 404 || res.status === 422) {
        const error =
          current.pending === sent.key ? result?.message || 'Could not save movie.' : undefined;
        await this.table.update(id, { error, sending: undefined });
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
    const result: { entry: CatalogEntry; movie: Movie | null } = await res.json();
    if (!result?.entry?.id || (collect && result.movie !== null && !result.movie?.id))
      throw new Error('Catalog write was not acknowledged.');
    await this.db.transaction('rw', this.table, this.entries, this.ops, async () => {
      await this.entries.put(result.entry);
      if (localId && result.movie) {
        const server = result.movie;
        const local = await this.table.get(localId);
        const existing = localId === server.id ? undefined : await this.table.get(server.id);
        const dirty = existing?.pending ? existing : undefined;
        const base = dirty?.movie ?? server;
        const edited = local?.pending && local.base && rebase(local.movie, local.base, base);
        if (localId !== server.id) {
          await this.table.delete(localId);
          await this.ops.where('after').equals(localId).modify({ after: server.id });
        }
        await this.table.put(
          edited
            ? { ...dirty, movie: edited, base: dirty?.base ?? server, pending: local?.pending }
            : (dirty ?? { movie: server })
        );
      } else if (localId && result.movie === null) {
        const id = result.entry.id;
        const local = await this.table.get(localId);
        const existing = localId === id ? undefined : await this.table.get(id);
        const occupied = existing?.pending || existing?.collect;
        const base = local?.base;
        const edited =
          local?.pending && base && !local.movie.deleted && rebase(local.movie, base, local.movie);

        if (local?.collect === key) {
          if (edited && base) {
            // Null acknowledges the POST but only tells us that membership was deleted.
            const conflict =
              !occupied && existing?.movie.deleted
                ? existing.movie
                : { ...base, ...result.entry, version: 0, deleted: true };
            const draftId = occupied ? localId : id;
            await this.table.put({
              movie: { ...edited, ...result.entry, id: draftId },
              base: { ...base, ...result.entry, id: draftId },
              pending: local.pending,
              conflict
            });
            if (draftId !== localId) await this.table.delete(localId);
          } else {
            await this.table.delete(localId);
            if (existing && !occupied && !existing.movie.deleted) await this.table.delete(id);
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
    });
    if (collect && result.movie === null) this.movieETag = '';
  }

  private async pullMovies() {
    const res = await this.request(
      'movies',
      this.movieETag ? { headers: { 'If-None-Match': this.movieETag } } : undefined
    );
    if (res.status === 304) return;
    if (!res.ok) throw new Error('Could not load movies.');
    const remote: Movie[] = await res.json();
    await this.db.transaction('rw', this.table, async () => {
      const local = await this.table.bulkGet(remote.map((m) => m.id));
      const changes = remote.flatMap((movie, i): Row[] => {
        const row = local[i];
        if (movie.deleted && row?.conflict?.deleted && row.conflict.version === 0)
          return [{ ...row, conflict: movie }];
        if (!row?.pending && !row?.collect && movie.version !== row?.movie.version)
          return [{ movie }];
        return [];
      });
      if (changes.length) await this.table.bulkPut(changes);
    });
    this.movieETag = res.headers.get('etag') ?? '';
  }

  private async pullCatalog() {
    const res = await this.request(
      'catalog',
      this.catalogETag ? { headers: { 'If-None-Match': this.catalogETag } } : undefined
    );
    if (res.status === 304) return;
    if (!res.ok) throw new Error('Could not load catalog.');
    const remote: CatalogEntry[] = await res.json();
    await this.db.transaction('rw', this.entries, async () => {
      await this.entries.clear();
      await this.entries.bulkPut(remote);
    });
    this.catalogETag = res.headers.get('etag') ?? '';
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
          const dirty = await this.table
            .filter((r) => !!r.pending && !r.collect && !r.conflict && !r.error)
            .toArray();
          dirty.sort((a, b) => comparePending(a.movie, b.movie));
          for (const row of dirty) await this.push(row.movie.id);
          progressed = false;
          for (const op of await this.ops.filter((op) => !op.error).toArray()) {
            const fresh = await this.ops.get(op.key);
            if (!fresh) continue;
            const prior = fresh.after ? await this.table.get(fresh.after) : undefined;
            if (prior?.pending || prior?.collect) continue;
            await this.pushCatalog(fresh);
            progressed = true;
          }
        } while (progressed || this.again);
        await this.pullMovies();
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
