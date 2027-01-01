import {
  catalogEntrySchema,
  isPart,
  partId,
  providerReferenceKey,
  sortReferences,
  type CatalogEntry
} from './catalog';
import {
  explorerFormattingSchema,
  explorerInstanceSchema,
  explorerStackSchema,
  type ExplorerFormatting,
  type ExplorerInstance,
  type ExplorerStack
} from './explorer';
import { normalizeExplorerFormatting } from './explorer-formatting';
import { ExplorerController } from './explorer-store.svelte';
import { ExplorerPresets } from './explorer-presets.svelte';
import { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';
import type { CustomFieldDefinition, CustomFieldValue } from './custom-fields';
import { isUnauthorizedError, sendIdempotentJson } from './idempotent-client';
import {
  groupLibrary,
  markEpisodeUnwatched,
  markEpisodeWatched,
  newTracking,
  sortQueue,
  today,
  trackingSchema,
  validateProgress,
  watchEpisodeAgain,
  type LibraryEntry,
  type Tracking
} from './tracking';
import {
  isTmdbSeason,
  isMediaRefreshStale,
  releasedSeasonEpisodes,
  seasonEpisodesLoaded,
  sortParts,
  tmdbSeriesId,
  type EpisodeEntry,
  type MediaEntry
} from './tv';

export type Row = { entryId: string; tracking: Tracking };
export type PendingRow = Row & { entry: CatalogEntry };
export type CustomFieldValueRecord = {
  entryId: string;
  fieldId: string;
  value: CustomFieldValue;
  version: number;
};

export function isCustomFieldValueRecord(value: unknown): value is CustomFieldValueRecord {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.entryId === 'string' &&
    typeof record.fieldId === 'string' &&
    typeof record.version === 'number' &&
    Number.isInteger(record.version) &&
    record.version >= 0 &&
    'value' in record
  );
}

type LayoutAction =
  | { kind: 'add'; id: string; name: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'remove'; id: string }
  | { kind: 'reorder'; ids: string[] };

const MAX_MEDIA_REFRESHES = 4;
const REFRESH_POLL_TIMEOUT_MS = 120_000;
const REFRESH_POLL_DELAYS_MS = [1000, 2000, 5000] as const;
const REFRESH_RELOAD_DELAY_MS = 50;

function wait(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

export type SharedMetadataByEntry = Record<
  string,
  { companies: string[]; people: string[]; franchises: string[] }
>;

export class Library {
  private owner: string;
  private active = true;
  private sessionGeneration = 0;
  private generation = 0;
  private readGeneration = 0;
  private activeRefresh: Promise<void> | null = null;
  private catalogEtag: string | null = null;
  private catalogSeenAt: string | null = null;
  private trackingEtag: string | null = null;
  private failedWrite?: () => Promise<unknown>;
  private failedWriteKey?: string;
  private seasonLoads = new Map<string, Promise<EpisodeEntry[]>>();
  private catalogRefreshes = new Map<string, Promise<void>>();
  private mediaRefreshSlots = 0;
  private mediaRefreshWaiters: (() => void)[] = [];
  private pendingMediaReload: Promise<void> | null = null;
  private explorerMap = new Map<string, ExplorerController>();
  private layoutRevision = -1;
  private failedLayout?: { key: string; body: LayoutAction & { revision: number } };
  layoutPending = $state(false);
  layoutError = $state('');
  layoutRetryable = $state(false);
  displayFormatting = $state.raw<ExplorerFormatting | undefined>(undefined);
  preferencesPending = $state(false);
  preferencesError = $state('');
  preferencesRetryable = $state(false);
  private failedPreferences?: { key: string; formatting: ExplorerFormatting | null };
  private preferencesGeneration = 0;
  rows = $state.raw<Row[]>([]);
  catalog = $state.raw<CatalogEntry[]>([]);
  sharedMetadata = $state.raw<SharedMetadataByEntry>({});
  customDefinitions = $state.raw<CustomFieldDefinition[]>([]);
  customValueRecords = $state.raw<CustomFieldValueRecord[]>([]);
  customValues = $derived.by(() => {
    const values = new Map<string, Map<string, CustomFieldValue>>();
    for (const record of this.customValueRecords) {
      let fields = values.get(record.entryId);
      if (!fields) values.set(record.entryId, (fields = new Map()));
      fields.set(record.fieldId, record.value);
    }
    return values;
  });
  explorers = $state.raw<ExplorerController[]>([]);
  explorerScope = $state.raw<NonNullable<ExplorerStack['scope']>>({ hiddenIds: [], aliases: {} });
  filterPresets = new ExplorerPresets((path, init) => this.request(path, init), 'filter');
  displayPresets = new ExplorerPresets((path, init) => this.request(path, init), 'display');
  fieldPreferences: ExplorerFieldPreferences;
  ownedEditionIds: ReadonlySet<string> = $state.raw(new Set<string>());
  loading = $state(true);
  syncing = $state(false);
  pending = $state(false);
  retryableWrite = $state(false);
  stale = $state(false);
  warning = $state('');
  private catalogById = $derived(new Map(this.catalog.map((entry) => [entry.id, entry])));
  private rowByEntryId = $derived(new Map(this.rows.map((row) => [row.entryId, row])));
  records = $derived.by(() => {
    const records: LibraryEntry[] = [];
    for (const row of this.rows) {
      const entry = this.catalogById.get(row.entryId);
      if (entry) records.push({ entry, tracking: row.tracking });
    }
    return records.sort((a, b) => {
      const aTime = a.tracking.updatedAt;
      const bTime = b.tracking.updatedAt;
      return aTime > bTime ? -1 : aTime < bTime ? 1 : 0;
    });
  });
  private recordById = $derived(new Map(this.records.map((item) => [item.entry.id, item])));
  items = $derived(this.records.filter((item) => !item.tracking.deleted));
  private libraryReferences = $derived.by(() => {
    const references = new Set<string>();
    for (const { entry } of this.items) {
      for (const reference of entry.references) references.add(providerReferenceKey(reference));
    }
    return references;
  });
  groups = $derived(groupLibrary(this.items, this.catalogById));

  constructor(owner: string) {
    this.owner = owner;
    this.fieldPreferences = new ExplorerFieldPreferences(owner, (path, init) =>
      this.request(path, init)
    );
  }

  canonicalIdOf(entryId: string): string {
    const seen = new Set<string>();
    while (this.explorerScope.aliases[entryId] && !seen.has(entryId)) {
      seen.add(entryId);
      entryId = this.explorerScope.aliases[entryId];
    }
    return entryId;
  }

  itemFor(catalogId: string): LibraryEntry | undefined {
    const record = this.recordById.get(catalogId.toLowerCase());
    return record && !record.tracking.deleted ? record : undefined;
  }

  recordFor(catalogId: string): LibraryEntry | undefined {
    return this.recordById.get(catalogId.toLowerCase());
  }

  async readEntryItem(catalogId: string): Promise<LibraryEntry | undefined> {
    return this.recordFor(catalogId);
  }

  group(items: readonly LibraryEntry[] = this.items) {
    return groupLibrary(items, this.catalog);
  }

  isInLibrary(entry: Pick<CatalogEntry, 'id' | 'references'>): boolean {
    if (this.itemFor(entry.id)) return true;
    return entry.references.some((ref) => this.libraryReferences.has(providerReferenceKey(ref)));
  }

  start() {
    this.active = true;
    const stopFieldPreferences = this.fieldPreferences.start();
    const focus = () => {
      if (!this.active || this.activeRefresh) return;
      this.fieldPreferences.refresh();
      void this.refresh();
    };
    window.addEventListener('focus', focus);
    void this.refresh();
    return () => {
      stopFieldPreferences();
      this.active = false;
      ++this.sessionGeneration;
      ++this.generation;
      this.catalogRefreshes.clear();
      this.pendingMediaReload = null;
      this.activeRefresh = null;
      this.catalogEtag = null;
      this.catalogSeenAt = null;
      this.trackingEtag = null;
      this.clearExplorers();
      window.removeEventListener('focus', focus);
    };
  }

  private clearState() {
    this.catalogRefreshes.clear();
    this.pendingMediaReload = null;
    this.activeRefresh = null;
    this.catalogEtag = null;
    this.catalogSeenAt = null;
    this.trackingEtag = null;
    this.rows = [];
    this.catalog = [];
    this.sharedMetadata = {};
    this.customDefinitions = [];
    this.customValueRecords = [];
    this.ownedEditionIds = new Set();
    this.displayFormatting = undefined;
    this.failedPreferences = undefined;
    this.preferencesPending = false;
    this.preferencesError = '';
    this.preferencesRetryable = false;
    this.clearExplorers();
    this.failedWrite = undefined;
    this.failedWriteKey = undefined;
    this.retryableWrite = false;
    this.warning = '';
  }

  private clearExplorers() {
    for (const controller of this.explorerMap.values()) controller.destroy();
    this.explorerMap.clear();
    this.explorers = [];
    this.layoutRevision = -1;
    this.failedLayout = undefined;
    this.layoutPending = false;
    this.layoutRetryable = false;
    this.layoutError = '';
    this.explorerScope = { hiddenIds: [], aliases: {} };
    this.filterPresets.clear();
    this.displayPresets.clear();
  }

  private applyLayout(layout: ExplorerStack) {
    if (layout.revision < this.layoutRevision) return;
    this.layoutRevision = layout.revision;
    if (layout.scope) this.explorerScope = layout.scope;
    this.reconcileExplorers(layout.explorers);
  }

  async changeExplorerLayout(action: LayoutAction): Promise<void> {
    if (!this.active || this.layoutPending || this.failedLayout || this.layoutRevision < 0) return;
    await this.sendExplorerLayout({
      key: crypto.randomUUID(),
      body: { ...action, revision: this.layoutRevision }
    });
  }

  addExplorer() {
    return this.changeExplorerLayout({ kind: 'add', id: crypto.randomUUID(), name: 'Explorer' });
  }

  retryExplorerLayout() {
    if (!this.failedLayout || this.layoutPending) return Promise.resolve();
    return this.sendExplorerLayout(this.failedLayout);
  }

  private async sendExplorerLayout(operation: {
    key: string;
    body: LayoutAction & { revision: number };
  }) {
    const sessionGen = this.sessionGeneration;
    this.layoutPending = true;
    this.layoutError = '';
    try {
      const outcome = await sendIdempotentJson(
        (path, init) => this.request(path, init),
        'explorers/layout',
        'PUT',
        operation.key,
        operation.body
      );
      if (!this.active || sessionGen !== this.sessionGeneration) return;
      if (outcome.kind === 'conflict') {
        const layout = explorerStackSchema.safeParse(outcome.data);
        if (layout.success) {
          this.applyLayout(layout.data);
          this.failedLayout = undefined;
          this.layoutRetryable = false;
          this.layoutError = 'Explorers changed elsewhere. Review the latest layout and try again.';
        } else {
          this.failedLayout = undefined;
          this.layoutRetryable = false;
          this.layoutError = outcome.message || 'Could not change Explorers.';
        }
      } else if (outcome.kind !== 'ok') {
        this.failedLayout = outcome.kind === 'retryable' ? operation : undefined;
        this.layoutRetryable = !!this.failedLayout;
        this.layoutError = outcome.message || 'Could not change Explorers.';
      } else {
        this.applyLayout(explorerStackSchema.parse(outcome.data));
        this.failedLayout = undefined;
        this.layoutRetryable = false;
      }
    } catch (error) {
      if (!this.active || sessionGen !== this.sessionGeneration || isUnauthorizedError(error))
        return;
      this.failedLayout = operation;
      this.layoutRetryable = true;
      this.layoutError = error instanceof Error ? error.message : 'Could not change Explorers.';
    } finally {
      if (this.active && sessionGen === this.sessionGeneration) this.layoutPending = false;
    }
  }

  private reconcileExplorers(items: ExplorerInstance[]) {
    const next: ExplorerController[] = [];
    const seen = new Set<string>();
    for (const raw of items) {
      const parsed = explorerInstanceSchema.parse(raw);
      seen.add(parsed.id);
      let controller = this.explorerMap.get(parsed.id);
      if (controller) {
        controller.applyRefresh(parsed);
      } else {
        controller = new ExplorerController(
          parsed,
          (path, init) => this.request(path, init),
          this.filterPresets,
          this.displayPresets
        );
        this.explorerMap.set(parsed.id, controller);
      }
      next.push(controller);
    }
    for (const [id, controller] of this.explorerMap) {
      if (!seen.has(id)) {
        controller.destroy();
        this.explorerMap.delete(id);
      }
    }
    this.explorers = next;
  }

  async request(path: string, init?: RequestInit) {
    const res = await fetch('/api/' + path, {
      ...init,
      signal: AbortSignal.timeout(path === 'catalog/tv' ? 120000 : 15000),
      headers: { 'X-MML-User': this.owner, Accept: 'application/json', ...init?.headers }
    });
    if (res.status === 401) {
      ++this.sessionGeneration;
      ++this.generation;
      this.clearState();
      location.reload();
      throw new RequestError('Sign in again.', 401);
    }
    return res;
  }

  private async response<T>(res: Response, fallback: string): Promise<T> {
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new RequestError(data?.message || fallback, res.status);
    if (data === null) throw new Error(fallback);
    return data as T;
  }

  private async conditionalResponse<T>(
    res: Response,
    sentEtag: string | null,
    fallback: string
  ): Promise<
    { modified: false; etag: string | null } | { modified: true; data: T; etag: string | null }
  > {
    if (res.status === 304 && sentEtag) {
      return { modified: false, etag: res.headers.get('etag') ?? sentEtag };
    }
    const data = await this.response<T>(res, fallback);
    return { modified: true, data, etag: res.headers.get('etag') };
  }

  refresh(revalidate = true): Promise<void> {
    if (revalidate) {
      void this.filterPresets.refresh();
      void this.displayPresets.refresh();
      void this.refreshDisplayPreferences();
    }
    const read = ++this.readGeneration;
    const generation = this.generation;
    const catalogEtag = this.catalogEtag;
    const trackingEtag = this.trackingEtag;
    this.syncing = true;
    const promise = (async () => {
      try {
        const [catalogRes, trackingRes, ownershipRes, explorersRes, customRes, metadataRes] =
          await Promise.all([
            this.request(
              'catalog',
              catalogEtag ? { headers: { 'If-None-Match': catalogEtag } } : undefined
            ),
            this.request(
              'tracking',
              trackingEtag ? { headers: { 'If-None-Match': trackingEtag } } : undefined
            ),
            this.request('ownership'),
            this.request('explorers/layout'),
            this.request('custom-fields'),
            this.request('metadata/explorer')
          ]);
        const [catalogResult, trackingResult, owned, explorers, customFields, sharedMetadata] =
          await Promise.all([
            this.conditionalResponse<CatalogEntry[]>(
              catalogRes,
              catalogEtag,
              'Could not load catalog.'
            ),
            this.conditionalResponse<LibraryEntry[]>(
              trackingRes,
              trackingEtag,
              'Could not load library.'
            ),
            this.response<string[]>(ownershipRes, 'Could not load ownership.'),
            this.response<ExplorerStack>(explorersRes, 'Could not load explorer views.'),
            this.response<{
              definitions?: CustomFieldDefinition[];
              values?: CustomFieldValueRecord[];
            }>(customRes, 'Could not load custom fields.'),
            this.response<SharedMetadataByEntry>(metadataRes, 'Could not load shared metadata.')
          ]);
        if (!this.active || generation !== this.generation || read !== this.readGeneration) return;
        if (catalogResult.modified && !Array.isArray(catalogResult.data))
          throw new Error('Could not load catalog.');
        if (trackingResult.modified && !Array.isArray(trackingResult.data))
          throw new Error('Could not load library.');
        const ownedEditionIds = new Set(owned);
        const layout = explorerStackSchema.parse(explorers);
        if (catalogResult.modified) {
          const catalog = catalogResult.data;
          if (trackingResult.modified && trackingResult.data.length) {
            const indexes = new Map<string, number>();
            for (let i = 0; i < catalog.length; i++) indexes.set(catalog[i].id, i);
            for (const { entry } of trackingResult.data) {
              const index = indexes.get(entry.id);
              if (index !== undefined) catalog[index] = entry;
            }
          }
          this.catalog = catalog;
        }
        if (trackingResult.modified) {
          this.rows = trackingResult.data.map(({ entry, tracking }) => ({
            entryId: entry.id,
            tracking
          }));
        }
        this.catalogEtag = catalogResult.etag;
        this.catalogSeenAt = catalogRes.headers.get('X-MML-Catalog-Seen-At');
        this.trackingEtag = trackingResult.etag;
        this.customDefinitions = Array.isArray(customFields?.definitions)
          ? customFields.definitions
          : [];
        this.customValueRecords = Array.isArray(customFields?.values) ? customFields.values : [];
        this.sharedMetadata = sharedMetadata;
        this.ownedEditionIds = ownedEditionIds;
        if (layout.scope) this.explorerScope = layout.scope;
        if (!this.layoutPending && !this.failedLayout) this.applyLayout(layout);
        this.stale = false;
        if (!this.retryableWrite) this.warning = '';
        if (revalidate) {
          for (const { root } of this.groups) {
            if (root.format === 'series' || root.format === 'movie') {
              void this.refreshMedia(root).catch(() => {});
            }
          }
        }
      } catch (error) {
        if (this.active && generation === this.generation && read === this.readGeneration) {
          this.stale = true;
          this.warning = error instanceof Error ? error.message : 'Could not load data.';
        }
      } finally {
        if (generation === this.generation && read === this.readGeneration) {
          this.activeRefresh = null;
        }
        if (this.active && read === this.readGeneration) {
          this.loading = false;
          this.syncing = false;
        }
      }
    })();
    this.activeRefresh = promise;
    return promise;
  }

  refreshMedia(entry: MediaEntry, force = false): Promise<void> {
    if (!force && !isMediaRefreshStale(entry)) return Promise.resolve();
    return this.refreshCatalogEntry(entry.id);
  }

  private refreshCatalogEntry(id: string): Promise<void> {
    const existing = this.catalogRefreshes.get(id);
    if (existing) return existing;
    const sessionGen = this.sessionGeneration;
    const run = async () => {
      if (this.mediaRefreshSlots >= MAX_MEDIA_REFRESHES) {
        const { promise, resolve } = Promise.withResolvers<void>();
        this.mediaRefreshWaiters.push(resolve);
        await promise;
      } else {
        this.mediaRefreshSlots++;
      }

      let completed: boolean;
      try {
        completed = await this.pollCatalogEntry(`catalog/${id}/refresh`, sessionGen);
      } finally {
        const next = this.mediaRefreshWaiters.shift();
        if (next) next();
        else this.mediaRefreshSlots--;
      }
      if (completed && this.active && sessionGen === this.sessionGeneration)
        await this.reloadAfterMediaRefresh(sessionGen);
    };
    const promise = run().finally(() => {
      if (this.catalogRefreshes.get(id) === promise) this.catalogRefreshes.delete(id);
    });
    this.catalogRefreshes.set(id, promise);
    return promise;
  }

  private async pollCatalogEntry(path: string, sessionGen: number): Promise<boolean> {
    if (!this.active || sessionGen !== this.sessionGeneration) return false;
    type Status = { status: string; message?: string };
    const job = await this.response<Status & { jobId: string }>(
      await this.request(path, { method: 'POST' }),
      'Could not refresh metadata.'
    );
    let result: Status = job;
    const deadline = Date.now() + REFRESH_POLL_TIMEOUT_MS;
    const statusPath = `${path}?jobId=${encodeURIComponent(job.jobId)}`;
    for (let i = 0; result.status === 'queued' || result.status === 'running'; i++) {
      if (!this.active || sessionGen !== this.sessionGeneration) return false;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return false;
      const delay = REFRESH_POLL_DELAYS_MS[Math.min(i, REFRESH_POLL_DELAYS_MS.length - 1)];
      await wait(Math.min(delay, remaining));
      if (!this.active || sessionGen !== this.sessionGeneration) return false;
      result = await this.response<Status>(
        await this.request(statusPath),
        'Could not check metadata refresh.'
      );
    }
    if (result.status === 'failed')
      throw new Error(result.message || 'Could not refresh metadata.');
    return result.status === 'completed';
  }

  private reloadAfterMediaRefresh(sessionGen: number): Promise<void> {
    return (this.pendingMediaReload ??= (async () => {
      await wait(REFRESH_RELOAD_DELAY_MS);
      while (this.active && sessionGen === this.sessionGeneration && this.activeRefresh)
        await this.activeRefresh;
      if (!this.active || sessionGen !== this.sessionGeneration) return;
      // Completions after this read starts must schedule a trailing read.
      this.pendingMediaReload = null;
      await this.refresh(false);
    })());
  }

  async retry(): Promise<unknown> {
    if (this.failedWrite) {
      const result = await this.failedWrite();
      await this.refresh();
      return result;
    }
    return this.refresh();
  }

  private async write<T, R>(
    path: string,
    method: 'POST' | 'PUT',
    body: unknown,
    apply: (data: T) => R,
    reloadOnFailure = false
  ): Promise<R> {
    if (this.pending) throw new Error('Another save is in progress.');
    const key = crypto.randomUUID();
    const payload = JSON.stringify(body);
    const seenAt = path === 'catalog' || path === 'catalog/tv' ? this.catalogSeenAt : null;
    const send = async (): Promise<R> => {
      if (this.pending) throw new Error('Another save is in progress.');
      this.pending = true;
      this.warning = '';
      const sessionGen = this.sessionGeneration;
      try {
        const res = await this.request(path, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
            ...(seenAt ? { 'X-MML-Catalog-Seen-At': seenAt } : {})
          },
          body: payload
        });
        const data = await this.response<T>(res, 'Could not save changes.');
        if (!this.active || sessionGen !== this.sessionGeneration)
          throw new Error('Session changed.');
        ++this.generation;
        this.activeRefresh = null;
        this.failedWrite = undefined;
        this.failedWriteKey = undefined;
        this.retryableWrite = false;
        return apply(data);
      } catch (error) {
        const status = error instanceof RequestError ? error.status : 0;
        if (status === 409 || (status >= 400 && status < 500)) {
          this.failedWrite = undefined;
          this.failedWriteKey = undefined;
          this.retryableWrite = false;
          if (status === 409 || reloadOnFailure) await this.refresh();
        } else if (this.active && sessionGen === this.sessionGeneration) {
          this.failedWrite = send;
          this.failedWriteKey = `${path}:${payload}`;
          this.retryableWrite = true;
          this.stale = true;
        }
        this.warning = error instanceof Error ? error.message : 'Could not save changes.';
        throw error;
      } finally {
        this.pending = false;
      }
    };
    this.failedWrite = undefined;
    this.failedWriteKey = undefined;
    this.retryableWrite = false;
    return send();
  }

  applyCustomFieldValue(record: CustomFieldValueRecord): boolean {
    if (!this.active) return false;
    const normalized: CustomFieldValueRecord = {
      entryId: record.entryId.toLowerCase(),
      fieldId: record.fieldId.toLowerCase(),
      value: structuredClone(record.value),
      version: record.version
    };
    const index = this.customValueRecords.findIndex(
      (item) => item.entryId === normalized.entryId && item.fieldId === normalized.fieldId
    );
    if (index >= 0) {
      if (this.customValueRecords[index].version > normalized.version) return true;
      const next = [...this.customValueRecords];
      next[index] = normalized;
      this.customValueRecords = next;
    } else {
      this.customValueRecords = [...this.customValueRecords, normalized];
    }
    ++this.generation;
    this.activeRefresh = null;
    return true;
  }

  private applyItems(items: LibraryEntry[]) {
    const entries = new Map(this.catalog.map((entry) => [entry.id, entry]));
    const rows = new Map(this.rows.map((row) => [row.entryId, row]));
    for (const item of items) {
      entries.set(item.entry.id, item.entry);
      rows.set(item.entry.id, { entryId: item.entry.id, tracking: item.tracking });
    }
    this.catalog = [...entries.values()];
    this.rows = [...rows.values()];
    this.catalogEtag = null;
    this.trackingEtag = null;
  }

  async setOwned(editionId: string, owned: boolean) {
    editionId = editionId.toLowerCase();
    return this.write<{ editionId: string; owned: boolean }, void>(
      'ownership',
      'PUT',
      { editionId, owned },
      (result) => {
        const ids = new Set(this.ownedEditionIds);
        if (result.owned) ids.add(result.editionId);
        else ids.delete(result.editionId);
        this.ownedEditionIds = ids;
      }
    );
  }

  async importTmdbSeries(tmdbId: number, track: boolean) {
    return this.write<
      {
        entry: CatalogEntry;
        seasons: CatalogEntry[];
        episodes: CatalogEntry[];
        library: LibraryEntry | null;
      },
      {
        entry: CatalogEntry;
        seasons: CatalogEntry[];
        episodes: CatalogEntry[];
        library: LibraryEntry | null;
      }
    >('catalog/tv', 'POST', { tmdbId, track }, (data) => {
      const entries = new Map(this.catalog.map((entry) => [entry.id, entry]));
      for (const entry of [data.entry, ...data.seasons, ...data.episodes])
        entries.set(entry.id, entry);
      this.catalog = [...entries.values()];
      this.catalogEtag = null;
      if (data.library) this.applyItems([data.library]);
      return data;
    });
  }

  loadSeasonEpisodes(seriesId: string, seasonNumber: number): Promise<EpisodeEntry[]> {
    seriesId = seriesId.toLowerCase();
    const key = `${seriesId}:${seasonNumber}`;
    const existing = this.seasonLoads.get(key);
    if (existing) return existing;
    const sessionGen = this.sessionGeneration;
    const promise = (async () => {
      const res = await this.request(
        `catalog/tv/${encodeURIComponent(seriesId)}/seasons/${seasonNumber}`,
        { method: 'POST' }
      );
      const data = await this.response<{ season: CatalogEntry; episodes: CatalogEntry[] }>(
        res,
        'Could not load season episodes.'
      );
      if (!this.active || sessionGen !== this.sessionGeneration) return [];
      const season = catalogEntrySchema.parse(data.season);
      if (
        season.format !== 'season' ||
        season.metadata.parentId !== seriesId ||
        season.metadata.number !== seasonNumber
      )
        throw new Error('Unexpected season in episode response.');
      const episodes = sortParts(
        data.episodes.map((episode) => {
          const parsed = catalogEntrySchema.parse(episode);
          if (parsed.format !== 'episode' || parsed.metadata.parentId !== season.id)
            throw new Error('Unexpected episode in season response.');
          return parsed;
        })
      );
      const entries = new Map(this.catalog.map((entry) => [entry.id, entry]));
      for (const entry of [season, ...episodes]) entries.set(entry.id, entry);
      this.catalog = [...entries.values()];
      this.catalogEtag = null;
      this.activeRefresh = null;
      ++this.readGeneration;
      return episodes;
    })().finally(() => this.seasonLoads.delete(key));
    this.seasonLoads.set(key, promise);
    return promise;
  }

  draftFor(entry: CatalogEntry, deleted = false): LibraryEntry {
    const tracking = this.rowByEntryId.get(entry.id)?.tracking;
    return {
      entry,
      tracking: { ...structuredClone(tracking ?? newTracking(entry, Date.now())), deleted }
    };
  }

  private parentSeriesFor(entry: CatalogEntry): CatalogEntry | undefined {
    if (entry.format === 'season') {
      const parent = this.catalogById.get(entry.metadata.parentId);
      return parent?.format === 'series' ? parent : undefined;
    }
    if (entry.format === 'episode') {
      const season = this.catalogById.get(entry.metadata.parentId);
      if (season?.format !== 'season') return undefined;
      const series = this.catalogById.get(season.metadata.parentId);
      return series?.format === 'series' ? series : undefined;
    }
    return undefined;
  }

  private autoTrackSeriesDraft(entry: CatalogEntry): Tracking | undefined {
    const series = this.parentSeriesFor(entry);
    if (!series || this.itemFor(series.id)) return undefined;
    return this.draftFor(series, false).tracking;
  }

  private async saveTracking(tracking: Tracking): Promise<Tracking> {
    return this.write<LibraryEntry, Tracking>('tracking', 'PUT', tracking, (item) => {
      this.applyItems([item]);
      return item.tracking;
    });
  }

  private async saveTrackingWithParent(
    tracking: Tracking,
    parentTracking: Tracking
  ): Promise<Tracking> {
    return this.write<LibraryEntry[], Tracking>(
      'tracking',
      'POST',
      { kind: 'entry', item: tracking, parentTracking },
      (items) => {
        this.applyItems(items);
        return items.find((item) => item.entry.id === tracking.entryId)!.tracking;
      },
      true
    );
  }

  async setEpisodeWatched(
    episodeId: string,
    watched: boolean,
    currentDay = today()
  ): Promise<void> {
    const entry = this.catalogById.get(episodeId.toLowerCase());
    if (!entry || entry.format !== 'episode') throw new Error('Entry is not an episode.');
    const current = this.rowByEntryId.get(entry.id)?.tracking;
    if (current && (current.status === 'completed') === watched) return;
    const item = this.draftFor(entry, current ? current.deleted : true);
    if (!watched) {
      markEpisodeUnwatched(item);
      await this.saveTracking(item.tracking);
      return;
    }
    markEpisodeWatched(item, currentDay);
    const season = this.catalogById.get(entry.metadata.parentId);
    if (!season || season.format !== 'season') throw new Error('Season not found.');
    const seriesTracking = this.autoTrackSeriesDraft(entry);
    await this.write<LibraryEntry[], void>(
      'tracking',
      'POST',
      {
        kind: 'season',
        seasonId: season.id,
        episodeId: entry.id,
        items: [item.tracking],
        ...(seriesTracking ? { seriesTracking } : {})
      },
      (result) => this.applyItems(result),
      true
    );
  }

  async watchEpisodeAgain(episodeId: string, currentDay = today()): Promise<void> {
    const entry = this.catalogById.get(episodeId.toLowerCase());
    if (!entry || entry.format !== 'episode') throw new Error('Entry is not an episode.');
    const current = this.rowByEntryId.get(entry.id)?.tracking;
    const item = this.draftFor(entry, current ? current.deleted : true);
    watchEpisodeAgain(item, currentDay);
    const seriesTracking = this.autoTrackSeriesDraft(entry);
    if (seriesTracking) await this.saveTrackingWithParent(item.tracking, seriesTracking);
    else await this.saveTracking(item.tracking);
  }

  async markSeasonWatched(
    seasonId: string,
    upToNumber?: number,
    currentDay = today()
  ): Promise<number> {
    const season = this.catalogById.get(seasonId.toLowerCase());
    if (season?.format !== 'season') throw new Error('Season not found.');
    const series = this.catalogById.get(season.metadata.parentId);
    if (series?.format !== 'series') throw new Error('Series not found.');
    const episodesForSeason = () =>
      this.catalog.filter(
        (entry): entry is EpisodeEntry =>
          entry.format === 'episode' && entry.metadata.parentId === season.id
      );
    let episodes = episodesForSeason();
    if (
      isTmdbSeason(season) &&
      tmdbSeriesId(series) !== null &&
      !seasonEpisodesLoaded(season, episodes)
    ) {
      try {
        await this.loadSeasonEpisodes(series.id, season.metadata.number);
      } catch {
        throw new Error(
          'Cannot mark this season watched: its episode list is incomplete and could not be loaded.'
        );
      }
      episodes = episodesForSeason();
      const updated = this.catalogById.get(season.id);
      if (updated?.format !== 'season' || !seasonEpisodesLoaded(updated, episodes))
        throw new Error('Cannot mark this season watched: its episode list is incomplete.');
    }
    const items: Tracking[] = [];
    for (const episode of releasedSeasonEpisodes(episodes, currentDay, upToNumber)) {
      const current = this.rowByEntryId.get(episode.id)?.tracking;
      if (current && current.status === 'completed') continue;
      const item = this.draftFor(episode, current ? current.deleted : true);
      markEpisodeWatched(item, currentDay);
      items.push(item.tracking);
    }
    const seriesTracking = this.autoTrackSeriesDraft(season);
    if (!items.length && !seriesTracking) return 0;
    return this.write<LibraryEntry[], number>(
      'tracking',
      'POST',
      {
        kind: 'season',
        seasonId: season.id,
        items,
        ...(seriesTracking ? { seriesTracking } : {}),
        ...(upToNumber === undefined ? {} : { upToNumber })
      },
      (result) => {
        this.applyItems(result);
        return items.length;
      },
      true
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
    const error = validateProgress(valid.progress, canonical);
    if (error) throw new Error(error);
    const tracking = {
      ...valid,
      entryId: canonical.id,
      version: draft ? draft.base.version : valid.version
    };
    const seriesTracking =
      tracking.deleted || (draft && tracking.hidden !== draft.base.hidden)
        ? undefined
        : this.autoTrackSeriesDraft(canonical);
    const result = seriesTracking
      ? await this.saveTrackingWithParent(tracking, seriesTracking)
      : await this.saveTracking(tracking);
    if (draft) return result;
  }

  async add(input: CatalogEntry, track: boolean) {
    input = catalogEntrySchema.parse(input);
    const id = isPart(input)
      ? await partId(input.metadata.parentId, input.format, input.metadata.number)
      : input.id;
    const entry = { ...input, id, references: sortReferences(input.references) };
    return this.write<
      { entry: CatalogEntry; library: LibraryEntry | null },
      { entry: CatalogEntry; library: LibraryEntry | null }
    >('catalog', 'POST', { entry, track }, (result) => {
      const entries = new Map(this.catalog.map((item) => [item.id, item]));
      entries.set(result.entry.id, result.entry);
      this.catalog = [...entries.values()];
      this.catalogEtag = null;
      if (result.library) this.applyItems([result.library]);
      return result;
    });
  }

  async moveQueue(id: string, step: -1 | 1): Promise<void> {
    const queue = sortQueue(
      this.items
        .filter(({ tracking }) => tracking.status === 'queued')
        .map(({ entry, tracking }) => ({ id: entry.id, queueOrder: tracking.queueOrder }))
    );
    const index = queue.findIndex((item) => item.id === id);
    const target = index + step;
    if (index < 0 || target < 0 || target >= queue.length) return;
    const order = queue.map((item) => item.id);
    [order[index], order[target]] = [order[target], order[index]];
    await this.write<LibraryEntry[], void>(
      'tracking',
      'POST',
      {
        kind: 'queue',
        observed: queue.map((item) => ({ entryId: item.id, queueOrder: item.queueOrder })),
        order
      },
      (items) => this.applyItems(items)
    );
  }

  async refreshDisplayPreferences(): Promise<void> {
    if (!this.active || this.preferencesPending || this.failedPreferences) return;
    const sessionGen = this.sessionGeneration;
    const prefGen = this.preferencesGeneration;
    try {
      const res = await this.request('preferences');
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as { formatting?: unknown } | null;
      if (
        !this.active ||
        sessionGen !== this.sessionGeneration ||
        prefGen !== this.preferencesGeneration ||
        !data ||
        typeof data !== 'object' ||
        !('formatting' in data)
      ) {
        return;
      }
      if (data.formatting === null || data.formatting === undefined) {
        this.displayFormatting = undefined;
        return;
      }
      const parsed = explorerFormattingSchema.safeParse(data.formatting);
      if (parsed.success) {
        this.displayFormatting = normalizeExplorerFormatting(parsed.data);
      }
    } catch {
      // Non-fatal: keep current defaults/cached preferences on transient failure.
    }
  }

  async updateDisplayFormatting(next: ExplorerFormatting | undefined): Promise<void> {
    if (!this.active) return;
    const normalized = normalizeExplorerFormatting(next);
    this.displayFormatting = normalized;
    ++this.preferencesGeneration;
    await this.sendDisplayPreferences({
      key: crypto.randomUUID(),
      formatting: normalized ?? null
    });
  }

  retryDisplayFormatting(): Promise<void> {
    if (!this.failedPreferences || this.preferencesPending) return Promise.resolve();
    return this.sendDisplayPreferences(this.failedPreferences);
  }

  private async sendDisplayPreferences(operation: {
    key: string;
    formatting: ExplorerFormatting | null;
  }): Promise<void> {
    const sessionGen = this.sessionGeneration;
    const prefGen = this.preferencesGeneration;
    this.preferencesPending = true;
    this.preferencesError = '';
    try {
      const outcome = await sendIdempotentJson(
        (path, init) => this.request(path, init),
        'preferences',
        'PUT',
        operation.key,
        { formatting: operation.formatting }
      );
      if (!this.active || sessionGen !== this.sessionGeneration) return;
      if (outcome.kind !== 'ok') {
        this.failedPreferences = outcome.kind === 'retryable' ? operation : undefined;
        this.preferencesRetryable = Boolean(this.failedPreferences);
        this.preferencesError = outcome.message || 'Could not save display settings.';
      } else {
        if (prefGen === this.preferencesGeneration) {
          const data = outcome.data as { formatting?: unknown } | null;
          if (data?.formatting) {
            const parsed = explorerFormattingSchema.safeParse(data.formatting);
            this.displayFormatting = parsed.success
              ? normalizeExplorerFormatting(parsed.data)
              : undefined;
          } else {
            this.displayFormatting = undefined;
          }
        }
        this.failedPreferences = undefined;
        this.preferencesRetryable = false;
      }
    } catch (error) {
      if (!this.active || sessionGen !== this.sessionGeneration || isUnauthorizedError(error))
        return;
      this.failedPreferences = operation;
      this.preferencesRetryable = true;
      this.preferencesError =
        error instanceof Error ? error.message : 'Could not save display settings.';
    } finally {
      if (this.active && sessionGen === this.sessionGeneration) this.preferencesPending = false;
    }
  }

  async destroy() {
    this.active = false;
    ++this.sessionGeneration;
    ++this.generation;
    this.clearState();
  }
}
