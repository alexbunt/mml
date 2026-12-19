import {
  EXPLORER_CONFIG_VERSION,
  cloneExplorerConfig,
  defaultExplorerConfig,
  explorerConfigsEqual,
  explorerInstanceSchema,
  type ExplorerConfig,
  type ExplorerInstance,
  type ExplorerMutation
} from './explorer';

export type ExplorerRequester = (path: string, init?: RequestInit) => Promise<Response>;
export type ExplorerPendingAction = 'working' | 'save' | 'restore' | null;

type FailedOp = {
  kind: 'working' | 'save' | 'restore';
  key: string;
  version: number;
  working?: ExplorerConfig;
};

export class ExplorerController {
  readonly id: string;
  name = $state('');
  position = $state(1024);
  collapsed = $state(false);
  working = $state.raw<ExplorerConfig>(defaultExplorerConfig());
  confirmedWorking = $state.raw<ExplorerConfig>(defaultExplorerConfig());
  confirmedSaved = $state.raw<ExplorerConfig>(defaultExplorerConfig());
  version = $state(1);
  updatedAt = $state('');
  pendingAction = $state<ExplorerPendingAction>(null);
  error = $state('');
  conflict = $state(false);
  retryable = $state(false);
  statusMessage = $state('');

  pending = $derived(this.pendingAction !== null);
  modified = $derived(!explorerConfigsEqual(this.working, this.confirmedSaved));
  unsavedWorking = $derived(!explorerConfigsEqual(this.working, this.confirmedWorking));

  private requester: ExplorerRequester;
  private active = true;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private failedOp: FailedOp | null = null;
  private writeGeneration = 0;
  private editSequence = 0;
  private debounceMs: number;

  constructor(initial: ExplorerInstance, requester: ExplorerRequester, debounceMs = 250) {
    this.id = initial.id;
    this.requester = requester;
    this.debounceMs = debounceMs;
    this.name = initial.name;
    this.position = initial.position;
    this.collapsed = initial.collapsed;
    this.working = cloneExplorerConfig(initial.working);
    this.confirmedWorking = cloneExplorerConfig(initial.working);
    this.confirmedSaved = cloneExplorerConfig(initial.saved);
    this.version = initial.version;
    this.updatedAt = initial.updatedAt;
  }

  hasLocalDraft(): boolean {
    return Boolean(
      this.debounceTimer ||
      this.failedOp ||
      this.conflict ||
      !explorerConfigsEqual(this.working, this.confirmedWorking)
    );
  }

  applyRefresh(remote: ExplorerInstance): void {
    if (!this.active) return;
    if (remote.version < this.version) return;
    if (this.pending) return;

    this.name = remote.name;
    this.position = remote.position;
    this.collapsed = remote.collapsed;
    this.updatedAt = remote.updatedAt;
    this.confirmedWorking = cloneExplorerConfig(remote.working);
    this.confirmedSaved = cloneExplorerConfig(remote.saved);

    if (this.hasLocalDraft()) {
      if (this.conflict) this.version = remote.version;
      return;
    }

    this.version = remote.version;
    this.working = cloneExplorerConfig(remote.working);
  }

  updateWorking(patch: Partial<ExplorerConfig>, options?: { immediate?: boolean }): void {
    if (!this.active) return;
    const next: ExplorerConfig = {
      ...this.working,
      ...patch,
      version: EXPLORER_CONFIG_VERSION
    };
    if (explorerConfigsEqual(next, this.working)) return;
    this.working = next;
    this.editSequence += 1;
    this.statusMessage = '';
    this.clearTimer();

    if (this.failedOp || this.conflict || this.pending) return;

    if (options?.immediate) {
      void this.send({ kind: 'working', working: cloneExplorerConfig(this.working) });
      return;
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      if (!this.active || this.pending || this.failedOp || this.conflict) return;
      if (!explorerConfigsEqual(this.working, this.confirmedWorking)) {
        void this.send({ kind: 'working', working: cloneExplorerConfig(this.working) });
      }
    }, this.debounceMs);
  }

  resetFilters(): void {
    this.updateWorking(
      {
        search: '',
        format: '',
        status: '',
        priority: '',
        tag: ''
      },
      { immediate: true }
    );
  }

  resetDisplay(): void {
    this.updateWorking(
      { layout: 'cards', cardSettings: {}, tableSettings: {} },
      { immediate: true }
    );
  }

  save(): Promise<void> {
    if (!this.active || this.pending) return Promise.resolve();
    this.clearTimer();
    this.conflict = false;
    this.failedOp = null;
    this.retryable = false;
    this.error = '';
    this.statusMessage = '';
    return this.send({ kind: 'save', working: cloneExplorerConfig(this.working) });
  }

  restore(): Promise<void> {
    if (!this.active || this.pending || !this.modified) return Promise.resolve();
    this.clearTimer();
    this.conflict = false;
    this.failedOp = null;
    this.retryable = false;
    this.error = '';
    this.statusMessage = '';
    return this.send({ kind: 'restore' });
  }

  retry(): Promise<void> {
    if (!this.active || this.pending || !this.failedOp) return Promise.resolve();
    this.clearTimer();
    const failed = this.failedOp;
    if (failed.kind === 'restore') {
      return this.send({ kind: 'restore' }, { key: failed.key, version: failed.version });
    }
    const unchanged =
      failed.working !== undefined && explorerConfigsEqual(this.working, failed.working);
    if (unchanged) {
      return this.send(
        { kind: failed.kind, working: cloneExplorerConfig(failed.working!) },
        { key: failed.key, version: failed.version }
      );
    }
    return this.send({ kind: failed.kind, working: cloneExplorerConfig(this.working) });
  }

  applyDraft(): Promise<void> {
    if (!this.active || this.pending || !this.conflict) return Promise.resolve();
    this.clearTimer();
    this.conflict = false;
    this.error = '';
    return this.send({ kind: 'working', working: cloneExplorerConfig(this.working) });
  }

  loadLatest(): void {
    if (!this.active || this.pending) return;
    this.clearTimer();
    this.working = cloneExplorerConfig(this.confirmedWorking);
    this.editSequence += 1;
    this.conflict = false;
    this.failedOp = null;
    this.retryable = false;
    this.error = '';
    this.statusMessage = '';
  }

  dismissError(): void {
    this.error = '';
    this.conflict = false;
    this.failedOp = null;
    this.retryable = false;
  }

  destroy(): void {
    this.active = false;
    this.writeGeneration += 1;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
  }

  private applyServerSnapshot(remote: ExplorerInstance): void {
    this.name = remote.name;
    this.position = remote.position;
    this.collapsed = remote.collapsed;
    this.confirmedWorking = cloneExplorerConfig(remote.working);
    this.confirmedSaved = cloneExplorerConfig(remote.saved);
    this.version = remote.version;
    this.updatedAt = remote.updatedAt;
  }

  private async send(
    op:
      | { kind: 'working'; working: ExplorerConfig }
      | { kind: 'save'; working: ExplorerConfig }
      | { kind: 'restore' },
    replay?: { key: string; version: number }
  ): Promise<void> {
    if (!this.active || this.pending) return;
    const key = replay?.key ?? crypto.randomUUID();
    const version = replay?.version ?? this.version;
    const body: ExplorerMutation =
      op.kind === 'restore'
        ? { kind: 'restore', id: this.id, version }
        : { kind: op.kind, id: this.id, version, working: op.working };
    const sentWorking = op.kind === 'restore' ? undefined : cloneExplorerConfig(op.working);
    const generation = this.writeGeneration;
    const seqAtSend = this.editSequence;

    this.pendingAction = op.kind;
    this.error = '';
    this.statusMessage = '';

    try {
      const res = await this.requester('explorers', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body)
      });
      const data = await res.json().catch(() => null);
      if (!this.active || generation !== this.writeGeneration) return;

      if (res.status === 409) {
        const parsed = explorerInstanceSchema.safeParse(data);
        if (parsed.success) {
          if (parsed.data.version >= this.version) this.applyServerSnapshot(parsed.data);
          this.conflict = true;
          this.failedOp = null;
          this.retryable = false;
          this.error = 'This view changed elsewhere. Your draft is preserved.';
          return;
        }
        this.failedOp = null;
        this.retryable = false;
        this.error =
          data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
            ? data.message
            : 'This view changed elsewhere.';
        return;
      }

      if (!res.ok) {
        const message =
          data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
            ? data.message
            : 'Could not save view.';
        if (res.status >= 400 && res.status < 500) {
          this.failedOp = null;
          this.retryable = false;
        } else {
          this.failedOp = { kind: op.kind, key, version, working: sentWorking };
          this.retryable = true;
        }
        this.error = message;
        return;
      }

      const confirmed = explorerInstanceSchema.parse(data);
      if (confirmed.version < this.version) return;

      this.applyServerSnapshot(confirmed);
      this.failedOp = null;
      this.retryable = false;
      this.conflict = false;
      this.error = '';

      if (this.editSequence === seqAtSend) {
        this.working = cloneExplorerConfig(confirmed.working);
        if (op.kind === 'save') this.statusMessage = 'View saved';
        else if (op.kind === 'restore') this.statusMessage = 'View restored';
      }
    } catch (cause) {
      if (!this.active || generation !== this.writeGeneration) return;
      const status =
        cause && typeof cause === 'object' && 'status' in cause && typeof cause.status === 'number'
          ? cause.status
          : 0;
      if (status === 401) return;
      this.failedOp = { kind: op.kind, key, version, working: sentWorking };
      this.retryable = true;
      this.error = cause instanceof Error && cause.message ? cause.message : 'Could not save view.';
    } finally {
      if (this.active && generation === this.writeGeneration) {
        this.pendingAction = null;
        if (
          !this.failedOp &&
          !this.conflict &&
          !this.error &&
          !this.debounceTimer &&
          !explorerConfigsEqual(this.working, this.confirmedWorking)
        ) {
          void this.send({ kind: 'working', working: cloneExplorerConfig(this.working) });
        }
      }
    }
  }
}
