import { explorerFields, type ExplorerContext, type ExplorerField } from './explorer';
import type { ExplorerRequester } from './explorer-store.svelte';
import { extractErrorMessage } from './idempotent-client';

type Action =
  | { kind: 'set'; fieldId: string; enabled: boolean }
  | { kind: 'setAlias'; fieldId: string; alias: string | null }
  | { kind: 'reset' };
type Operation = { key: string; body: Action };
type PreferencesData = {
  overrides: Record<string, boolean>;
  aliases: Record<string, string>;
};
type RecordState = PreferencesData & { operations: Operation[] };

const knownFields = new Set(explorerFields.map((field) => field.id));
const defaultFields: Record<string, boolean> = {
  title: true,
  format: true,
  tracked: true,
  status: true,
  priority: true,
  rating: true,
  favourite: true,
  tag: true,
  recent: true
};
const emptyState = (): RecordState => ({ overrides: {}, aliases: {}, operations: [] });

function normalizeRecord(raw: Partial<RecordState> | undefined): RecordState {
  return {
    overrides: raw?.overrides ?? {},
    aliases: raw?.aliases ?? {},
    operations: raw?.operations ?? []
  };
}

function apply(state: PreferencesData, action: Action): PreferencesData {
  if (action.kind === 'reset') return { overrides: {}, aliases: {} };
  if (action.kind === 'set') {
    return { ...state, overrides: { ...state.overrides, [action.fieldId]: action.enabled } };
  }
  const aliases = { ...state.aliases };
  if (action.alias === null) delete aliases[action.fieldId];
  else aliases[action.fieldId] = action.alias;
  return { ...state, aliases };
}

export function applyExplorerFieldAliases(
  context: ExplorerContext,
  preferences?: ExplorerFieldPreferences
): ExplorerContext {
  if (!preferences) return context;
  let changed = false;
  const fields = context.fields.map((field) => {
    const baseLabel = field.defaultLabel ?? field.label;
    const alias = preferences.getAlias(field.id);
    if (alias && alias !== baseLabel) {
      if (field.label === alias && field.defaultLabel === baseLabel) return field;
      changed = true;
      return { ...field, label: alias, defaultLabel: baseLabel };
    }
    if (field.defaultLabel !== undefined || field.label !== baseLabel) {
      changed = true;
      const next = { ...field, label: baseLabel };
      delete next.defaultLabel;
      return next;
    }
    return field;
  });
  return changed ? { ...context, fields } : context;
}

const sharedDbs = new WeakMap<IDBFactory, Promise<IDBDatabase>>();

function database(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('IndexedDB is unavailable.'));
  }
  const factory = indexedDB;
  const existing = sharedDbs.get(factory);
  if (existing) return existing;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = factory.open('mml-explorer-field-preferences', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('accounts');
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          if (sharedDbs.get(factory) === opening) sharedDbs.delete(factory);
        };
        db.onclose = () => {
          if (sharedDbs.get(factory) === opening) sharedDbs.delete(factory);
        };
        resolve(db);
      };
      request.onerror = () => {
        if (sharedDbs.get(factory) === opening) sharedDbs.delete(factory);
        reject(request.error);
      };
    } catch (error) {
      if (sharedDbs.get(factory) === opening) sharedDbs.delete(factory);
      reject(error);
    }
  });
  sharedDbs.set(factory, opening);
  return opening;
}

async function read(owner: string): Promise<RecordState> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('accounts', 'readonly');
    const request = transaction.objectStore('accounts').get(owner);
    request.onsuccess = () =>
      resolve(normalizeRecord(request.result as Partial<RecordState> | undefined));
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function update(
  owner: string,
  change: (state: RecordState) => RecordState
): Promise<RecordState> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('accounts', 'readwrite');
    const store = transaction.objectStore('accounts');
    const request = store.get(owner);
    let result: RecordState;
    request.onsuccess = () => {
      result = change(normalizeRecord(request.result as Partial<RecordState> | undefined));
      store.put(result, owner);
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

async function withAccountLock(name: string, fn: () => Promise<void>): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    await navigator.locks.request(name, fn);
    return;
  }
  await fn();
}

export class ExplorerFieldPreferences {
  private overrides = $state.raw<Record<string, boolean>>({});
  private aliases = $state.raw<Record<string, string>>({});
  pending = $state(false);
  error = $state('');
  private active = false;
  private generation = 0;
  private staged: Operation[] = [];
  private persisted = emptyState();
  private saving: Promise<void> | undefined;
  private syncing = false;
  private syncAgain = false;

  constructor(
    private owner: string,
    private requester: ExplorerRequester
  ) {}

  isEnabled(field: ExplorerField): boolean {
    if (field.id === 'title' || field.id === 'tracked') return true;
    if (Object.hasOwn(this.overrides, field.id)) return this.overrides[field.id];
    return Object.hasOwn(defaultFields, field.id) || !knownFields.has(field.id);
  }

  getAlias(fieldId: string): string | undefined {
    return Object.hasOwn(this.aliases, fieldId) ? this.aliases[fieldId] : undefined;
  }

  getLabel(field: Pick<ExplorerField, 'id' | 'label' | 'defaultLabel'>): string {
    const base = field.defaultLabel ?? field.label;
    return this.getAlias(field.id) ?? base;
  }

  get aliasCount(): number {
    return Object.keys(this.aliases).length;
  }

  setEnabled(fieldId: string, enabled: boolean): void {
    if (fieldId === 'title' || fieldId === 'tracked') return;
    this.enqueue({ kind: 'set', fieldId, enabled });
  }

  setAlias(fieldId: string, alias: string | null): void {
    const normalized = typeof alias === 'string' ? alias.trim().slice(0, 60) || null : null;
    const current = this.getAlias(fieldId) ?? null;
    if (normalized === current) return;
    this.enqueue({ kind: 'setAlias', fieldId, alias: normalized });
  }

  reset(): void {
    this.enqueue({ kind: 'reset' });
  }

  start(): () => void {
    this.active = true;
    const online = () => this.retry();
    window.addEventListener('online', online);
    this.retry();
    return () => {
      this.active = false;
      ++this.generation;
      window.removeEventListener('online', online);
    };
  }

  refresh(): void {
    this.retry();
  }

  retry(): void {
    if (!this.active) return;
    this.error = '';
    if (this.syncing) {
      this.syncAgain = true;
      return;
    }
    void this.sync();
  }

  private enqueue(body: Action): void {
    this.staged.push({ key: crypto.randomUUID(), body });
    this.publish();
    void this.save()
      .then(() => this.retry())
      .catch((error: unknown) => this.fail(error));
  }

  private publish(): void {
    let state: PreferencesData = {
      overrides: this.persisted.overrides,
      aliases: this.persisted.aliases
    };
    for (const operation of this.persisted.operations) state = apply(state, operation.body);
    for (const operation of this.staged) state = apply(state, operation.body);
    this.overrides = state.overrides;
    this.aliases = state.aliases;
    this.pending = this.persisted.operations.length > 0 || this.staged.length > 0;
  }

  private save(): Promise<void> {
    if (this.saving) return this.saving;
    this.saving = (async () => {
      while (this.staged.length) {
        const operation = this.staged[0];
        const state = await update(this.owner, (current) => ({
          ...current,
          operations: [...current.operations, operation]
        }));
        this.staged.shift();
        this.persisted = state;
        this.publish();
      }
    })().finally(() => {
      this.saving = undefined;
    });
    return this.saving;
  }

  private fail(error: unknown): void {
    if (this.active)
      this.error = error instanceof Error ? error.message : 'Could not sync field preferences.';
  }

  private async sync(): Promise<void> {
    this.syncing = true;
    const generation = this.generation;
    const current = () => this.active && this.generation === generation;
    try {
      await this.save();
      await withAccountLock(`mml-explorer-fields:${this.owner}`, async () => {
        if (!current()) return;
        this.persisted = await read(this.owner);
        this.publish();
        const response = await this.requester('explorers/fields');
        const remote = await this.readResponse(response);
        if (!current()) return;
        this.persisted = await update(this.owner, (state) => ({ ...state, ...remote }));
        if (!current()) return;
        this.publish();
        while (current()) {
          await this.save();
          const state = await read(this.owner);
          if (!current()) return;
          this.persisted = state;
          this.publish();
          const operation = state.operations[0];
          if (!operation) break;
          const result = await this.requester('explorers/fields', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
            body: JSON.stringify(operation.body)
          });
          if (!result.ok && result.status >= 400 && result.status < 500) {
            const errData: unknown = await result.json().catch(() => null);
            if (!current()) return;
            this.persisted = await update(this.owner, (value) => ({
              ...value,
              operations: value.operations.filter((item) => item.key !== operation.key)
            }));
            if (!current()) return;
            this.publish();
            throw new Error(extractErrorMessage(errData) || 'Could not sync field preferences.');
          }
          const next = await this.readResponse(result);
          if (!current()) return;
          this.persisted = await update(this.owner, (value) => ({
            ...next,
            operations: value.operations.filter((item) => item.key !== operation.key)
          }));
          if (!current()) return;
          this.publish();
        }
      });
    } catch (error) {
      if (current()) this.fail(error);
    } finally {
      this.syncing = false;
      if (this.syncAgain && this.active) {
        this.syncAgain = false;
        this.retry();
      }
    }
  }

  private async readResponse(response: Response): Promise<PreferencesData> {
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok)
      throw new Error(extractErrorMessage(data) || 'Could not sync field preferences.');
    if (
      !data ||
      typeof data !== 'object' ||
      !('overrides' in data) ||
      !data.overrides ||
      typeof data.overrides !== 'object' ||
      Array.isArray(data.overrides) ||
      Object.values(data.overrides).some((value) => typeof value !== 'boolean')
    ) {
      throw new Error('Invalid field preferences response.');
    }
    let aliases: Record<string, string> = {};
    if ('aliases' in data && data.aliases !== undefined) {
      if (
        !data.aliases ||
        typeof data.aliases !== 'object' ||
        Array.isArray(data.aliases) ||
        Object.values(data.aliases).some((value) => typeof value !== 'string')
      ) {
        throw new Error('Invalid field preferences response.');
      }
      aliases = data.aliases as Record<string, string>;
    }
    return { overrides: data.overrides as Record<string, boolean>, aliases };
  }
}
