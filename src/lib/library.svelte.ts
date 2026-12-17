import Dexie, { liveQuery, type Table } from 'dexie';
import type { Movie } from './movie';
import { comparePending, reorderQueue, sortQueue } from './tracking';

export type Row = {
  movie: Movie;
  base?: Movie;
  pending?: string;
  conflict?: Movie;
  error?: string;
};

export class Library {
  private db: Dexie;
  private table: Table<Row, string>;
  private owner: string;
  rows = $state.raw<Row[]>([]);
  movies = $derived(
    this.rows
      .filter((r) => !r.movie.deleted)
      .map((r) => r.movie)
      .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0))
  );
  pending = $derived(this.rows.filter((r) => r.pending));
  syncing = $state(false);
  offline = $state(!navigator.onLine);
  warning = $state('');
  private again = false;
  private etag = '';
  private reconnect?: number;
  private reconnectDelay = 1500;

  constructor(owner: string) {
    this.owner = owner;
    this.db = new Dexie('mml-' + owner);
    this.db.version(1).stores({ movies: 'movie.id' });
    this.table = this.db.table('movies');
  }

  start() {
    const sub = liveQuery(() => this.table.toArray()).subscribe({
      next: (rows) => (this.rows = rows),
      error: () => (this.warning = 'Cannot open local library. Allow browser storage and reload.')
    });
    const refresh = () => void this.sync();
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    window.addEventListener('focus', refresh);
    refresh();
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

  async save(movie: Movie, resolve = false) {
    const updatedAt = new Date().toISOString();
    await this.db.transaction('rw', this.table, async () => {
      const row = await this.table.get(movie.id);
      if (row && !resolve) {
        if (row.conflict) throw new Error('Resolve the sync conflict before editing this movie.');
        if (row.movie.updatedAt !== movie.updatedAt)
          throw new Error('This movie changed. Reopen it to see the latest edits.');
      }
      const version = row?.conflict?.version ?? row?.movie.version ?? movie.version;
      const base = row?.conflict ?? row?.base ?? (row && !row.pending ? row.movie : undefined);
      await this.table.put({
        movie: { ...movie, version, updatedAt },
        ...(base ? { base } : {}),
        pending: crypto.randomUUID()
      });
    });
    void this.sync();
  }

  async moveQueue(id: string, step: -1 | 1) {
    const updatedAt = new Date().toISOString();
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
        if (byId.get(next.id)?.conflict)
          throw new Error('Resolve the sync conflict before reordering this movie.');
      }
      for (const next of updates) {
        const row = byId.get(next.id)!;
        const base = row.base ?? (!row.pending ? row.movie : undefined);
        await this.table.put({
          movie: { ...next, updatedAt },
          ...(base ? { base } : {}),
          pending: crypto.randomUUID()
        });
        changed = true;
      }
    });
    if (changed) void this.sync();
  }

  async discard(row: Row) {
    const restore = row.conflict ?? row.base;
    if (restore) await this.table.put({ movie: restore });
    else await this.table.delete(row.movie.id);
    this.etag = '';
    void this.sync();
  }

  async destroy() {
    clearTimeout(this.reconnect);
    await this.db.delete();
  }

  private async push(row: Row) {
    const res = await this.request('movies', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': row.pending! },
      body: JSON.stringify(row.movie)
    });
    const result = await res.json().catch(() => null);
    await this.db.transaction('rw', this.table, async () => {
      const current = await this.table.get(row.movie.id);
      if (!current?.pending) return;
      if (res.ok && result) {
        // A local edit made during the request still needs its own upload.
        if (row.pending === current.pending) await this.table.put({ movie: result });
        else
          await this.table.put({
            ...current,
            base: result,
            movie: { ...current.movie, version: result.version }
          });
      } else if (res.status === 409 && result) {
        await this.table.put({ ...current, conflict: result });
      } else if (res.status === 400 || res.status === 404 || res.status === 422) {
        if (row.pending === current.pending)
          await this.table.put({ ...current, error: result?.message || 'Could not save movie.' });
      } else throw new Error('Sync failed.');
    });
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
        do {
          this.again = false;
          const dirty = await this.table
            .filter((r) => !!r.pending && !r.conflict && !r.error)
            .toArray();
          // Push soft-deletes first so offline delete + re-add of the same TMDB movie won't hit 422.
          dirty.sort((a, b) => comparePending(a.movie, b.movie));
          for (const row of dirty) await this.push(row);
        } while (this.again);
        const res = await this.request(
          'movies',
          this.etag ? { headers: { 'If-None-Match': this.etag } } : undefined
        );
        if (res.status !== 304) {
          if (!res.ok) throw new Error('Could not load movies.');
          const remote: Movie[] = await res.json();
          await this.db.transaction('rw', this.table, async () => {
            const local = await this.table.bulkGet(remote.map((m) => m.id));
            const changes = remote.filter(
              (m, i) => !local[i]?.pending && m.version !== local[i]?.movie.version
            );
            if (changes.length) await this.table.bulkPut(changes.map((movie) => ({ movie })));
          });
          this.etag = res.headers.get('etag') ?? '';
        }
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
