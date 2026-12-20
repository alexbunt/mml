import {
  EXPLORER_CONFIG_VERSION,
  cloneExplorerConfig,
  defaultExplorerConfig,
  explorerConfigsEqual,
  explorerInstanceSchema,
  type ExplorerConfig,
  type ExplorerInstance,
  type ExplorerMutation,
  type ExplorerWorking
} from './explorer';
import { ExplorerPresets, selectedPreset } from './explorer-presets.svelte';

export type ExplorerRequester = (path: string, init?: RequestInit) => Promise<Response>;
export type ExplorerPendingAction = 'working' | null;

type FailedOp = {
  key: string;
  version: number;
  working: ExplorerWorking;
};

export class ExplorerController {
  readonly id: string;
  name = $state('');
  position = $state(1024);
  working = $state.raw<ExplorerWorking>(defaultExplorerConfig());
  confirmedWorking = $state.raw<ExplorerWorking>(defaultExplorerConfig());
  resetting = $state(false);
  resetError = $state('');
  settings = $derived.by(() => {
    const config = { ...this.working };
    delete config.appliedPresetId;
    return config;
  });
  changedFromPreset = $derived.by(() => {
    const state = this.presets.state;
    if (!state) return false;
    const preset = selectedPreset(state, this.working.appliedPresetId);
    return !explorerConfigsEqual(this.settings, preset?.config ?? defaultExplorerConfig(null));
  });
  version = $state(1);
  updatedAt = $state('');
  pendingAction = $state<ExplorerPendingAction>(null);
  error = $state('');
  conflict = $state(false);
  retryable = $state(false);
  statusMessage = $state('');

  pending = $derived(this.pendingAction !== null);
  unsavedWorking = $derived(!explorerConfigsEqual(this.working, this.confirmedWorking));

  private requester: ExplorerRequester;
  private active = true;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private failedOp: FailedOp | null = null;
  private writeGeneration = 0;
  private editSequence = 0;
  constructor(
    initial: ExplorerInstance,
    requester: ExplorerRequester,
    private presets = new ExplorerPresets(requester)
  ) {
    this.id = initial.id;
    this.requester = requester;
    this.name = initial.name;
    this.position = initial.position;
    this.working = cloneExplorerConfig(initial.working);
    this.confirmedWorking = cloneExplorerConfig(initial.working);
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
    this.name = remote.name;
    this.position = remote.position;
    if (remote.version < this.version || this.pending) return;

    const hasDraft = this.hasLocalDraft();
    this.updatedAt = remote.updatedAt;
    this.confirmedWorking = cloneExplorerConfig(remote.working);

    if (hasDraft) {
      if (this.conflict) this.version = remote.version;
      return;
    }

    this.version = remote.version;
    this.working = cloneExplorerConfig(remote.working);
  }

  updateWorking(patch: Partial<ExplorerWorking>, options?: { immediate?: boolean }): void {
    if (!this.active) return;
    this.resetError = '';
    const next: ExplorerWorking = {
      ...this.working,
      ...patch,
      version: EXPLORER_CONFIG_VERSION
    };
    if (!next.appliedPresetId) delete next.appliedPresetId;
    if (explorerConfigsEqual(next, this.working)) return;
    this.working = cloneExplorerConfig(next);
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
    }, 250);
  }

  applyPreset(preset: { id: string; config: ExplorerConfig }): void {
    this.updateWorking({ ...preset.config, appliedPresetId: preset.id }, { immediate: true });
  }

  async resetFilters(): Promise<boolean> {
    if (this.resetting) return false;
    const working = this.working;
    this.resetting = true;
    this.resetError = '';
    try {
      const state = await this.presets.refresh();
      if (!this.active || !explorerConfigsEqual(working, this.working)) return false;
      if (!state) {
        this.resetError = 'Could not load presets. Your view is unchanged. Try Reset again.';
        return false;
      }
      const preset = selectedPreset(state, working.appliedPresetId);
      if (preset) this.applyPreset(preset);
      else
        this.updateWorking(
          { ...defaultExplorerConfig(null), appliedPresetId: undefined },
          { immediate: true }
        );
      return true;
    } finally {
      this.resetting = false;
    }
  }

  resetDisplay(): void {
    this.updateWorking(
      { layout: 'cards', cardSettings: {}, tableSettings: {} },
      { immediate: true }
    );
  }

  retry(): Promise<void> {
    if (!this.active || this.pending || !this.failedOp) return Promise.resolve();
    this.clearTimer();
    const failed = this.failedOp;
    return this.send(
      { kind: 'working', working: cloneExplorerConfig(failed.working) },
      { key: failed.key, version: failed.version }
    );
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
    this.confirmedWorking = cloneExplorerConfig(remote.working);
    this.version = remote.version;
    this.updatedAt = remote.updatedAt;
  }

  private async send(
    op: { kind: 'working'; working: ExplorerWorking },
    replay?: { key: string; version: number }
  ): Promise<void> {
    if (!this.active || this.pending) return;
    const key = replay?.key ?? crypto.randomUUID();
    const version = replay?.version ?? this.version;
    const body: ExplorerMutation = { kind: 'working', id: this.id, version, working: op.working };
    const sentWorking = cloneExplorerConfig(op.working);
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
          this.failedOp = { key, version, working: sentWorking };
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

      if (this.editSequence === seqAtSend && explorerConfigsEqual(this.working, sentWorking)) {
        this.working = cloneExplorerConfig(confirmed.working);
      }
    } catch (cause) {
      if (!this.active || generation !== this.writeGeneration) return;
      const status =
        cause && typeof cause === 'object' && 'status' in cause && typeof cause.status === 'number'
          ? cause.status
          : 0;
      if (status === 401) return;
      this.failedOp = { key, version, working: sentWorking };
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
