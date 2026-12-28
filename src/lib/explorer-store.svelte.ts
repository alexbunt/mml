import {
  EXPLORER_CONFIG_VERSION,
  cloneExplorerConfig,
  defaultExplorerConfig,
  defaultExplorerDisplayConfig,
  defaultExplorerQueryConfig,
  explorerConfigsEqual,
  explorerInstanceSchema,
  type ExplorerDisplayConfig,
  type ExplorerInstance,
  type ExplorerMutation,
  type ExplorerPresetKind,
  type ExplorerQueryConfig,
  type ExplorerWorking
} from './explorer';
import { ExplorerPresets, selectedPreset } from './explorer-presets.svelte';
import { isUnauthorizedError, sendIdempotentJson, type Requester } from './idempotent-client';

export type ExplorerRequester = Requester;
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
  resettingDisplay = $state(false);
  resetDisplayError = $state('');
  querySettings = $derived(this.working.query);
  displaySettings = $derived(this.working.display);
  filterPresetBaseline = $derived.by<ExplorerQueryConfig | null>(() => {
    const state = this.filterPresets.state;
    if (!state) return null;
    const preset = selectedPreset(state, this.working.appliedPresetId);
    return preset?.config ?? defaultExplorerQueryConfig(null);
  });
  changedFromFilterPreset = $derived(
    this.filterPresetBaseline !== null &&
      !explorerConfigsEqual(this.working.query, this.filterPresetBaseline)
  );
  changedFromDisplayPreset = $derived.by(() => {
    const state = this.displayPresets.state;
    if (!state) return false;
    const preset = selectedPreset(state, this.working.appliedDisplayPresetId);
    return !explorerConfigsEqual(
      this.working.display,
      preset?.config ?? defaultExplorerDisplayConfig('cards')
    );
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
    private filterPresets = new ExplorerPresets(requester, 'filter'),
    private displayPresets = new ExplorerPresets(requester, 'display')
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
    if ('query' in patch || 'appliedPresetId' in patch) this.resetError = '';
    if ('display' in patch || 'appliedDisplayPresetId' in patch) this.resetDisplayError = '';
    const next: ExplorerWorking = {
      ...this.working,
      ...patch,
      version: EXPLORER_CONFIG_VERSION
    };
    if (!next.appliedPresetId) delete next.appliedPresetId;
    if (!next.appliedDisplayPresetId) delete next.appliedDisplayPresetId;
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

  updateQuery(patch: Partial<ExplorerQueryConfig>, options?: { immediate?: boolean }): void {
    this.updateWorking({ query: { ...this.working.query, ...patch } }, options);
  }

  updateDisplay(patch: Partial<ExplorerDisplayConfig>, options?: { immediate?: boolean }): void {
    this.updateWorking({ display: { ...this.working.display, ...patch } }, options);
  }

  applyFilterPreset(preset: { id: string; config: ExplorerQueryConfig }): void {
    this.updateWorking({ query: preset.config, appliedPresetId: preset.id }, { immediate: true });
  }

  applyDisplayPreset(preset: { id: string; config: ExplorerDisplayConfig }): void {
    this.updateWorking(
      { display: preset.config, appliedDisplayPresetId: preset.id },
      { immediate: true }
    );
  }

  resetFilters(): Promise<boolean> {
    return this.resetPresetSlice('filter');
  }

  resetDisplay(): Promise<boolean> {
    return this.resetPresetSlice('display');
  }

  private async resetPresetSlice(kind: ExplorerPresetKind): Promise<boolean> {
    const isFilter = kind === 'filter';
    if (isFilter ? this.resetting : this.resettingDisplay) return false;
    const before = isFilter ? this.working.query : this.working.display;
    const appliedId = isFilter ? this.working.appliedPresetId : this.working.appliedDisplayPresetId;
    if (isFilter) {
      this.resetting = true;
      this.resetError = '';
    } else {
      this.resettingDisplay = true;
      this.resetDisplayError = '';
    }
    try {
      const state = await (isFilter ? this.filterPresets : this.displayPresets).refresh();
      const current = isFilter ? this.working.query : this.working.display;
      const currentAppliedId = isFilter
        ? this.working.appliedPresetId
        : this.working.appliedDisplayPresetId;
      if (!this.active || !explorerConfigsEqual(before, current) || appliedId !== currentAppliedId)
        return false;
      if (!state) {
        if (isFilter)
          this.resetError = 'Could not load presets. Your filters are unchanged. Try Reset again.';
        else
          this.resetDisplayError =
            'Could not load presets. Your display settings are unchanged. Try Reset again.';
        return false;
      }
      const preset = selectedPreset(state, appliedId);
      if (isFilter) {
        if (preset) this.applyFilterPreset(preset as { id: string; config: ExplorerQueryConfig });
        else
          this.updateWorking(
            { query: defaultExplorerQueryConfig(null), appliedPresetId: undefined },
            { immediate: true }
          );
      } else {
        if (preset)
          this.applyDisplayPreset(preset as { id: string; config: ExplorerDisplayConfig });
        else
          this.updateWorking(
            { display: defaultExplorerDisplayConfig('cards'), appliedDisplayPresetId: undefined },
            { immediate: true }
          );
      }
      return true;
    } finally {
      if (isFilter) this.resetting = false;
      else this.resettingDisplay = false;
    }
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
    let shouldFlush = false;

    this.pendingAction = op.kind;
    this.error = '';
    this.statusMessage = '';

    try {
      const outcome = await sendIdempotentJson(this.requester, 'explorers', 'PUT', key, body);
      if (!this.active || generation !== this.writeGeneration) return;

      if (outcome.kind === 'conflict') {
        const parsed = explorerInstanceSchema.safeParse(outcome.data);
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
        this.error = outcome.message ?? 'This view changed elsewhere.';
        return;
      }

      if (outcome.kind !== 'ok') {
        if (outcome.kind === 'client_error') {
          this.failedOp = null;
          this.retryable = false;
        } else {
          this.failedOp = { key, version, working: sentWorking };
          this.retryable = true;
        }
        this.error = outcome.message ?? 'Could not save view.';
        return;
      }

      const confirmed = explorerInstanceSchema.parse(outcome.data);
      if (confirmed.version < this.version) return;

      this.applyServerSnapshot(confirmed);
      this.failedOp = null;
      this.retryable = false;
      this.conflict = false;
      this.error = '';
      shouldFlush = true;

      if (this.editSequence === seqAtSend && explorerConfigsEqual(this.working, sentWorking)) {
        this.working = cloneExplorerConfig(confirmed.working);
      }
    } catch (cause) {
      if (!this.active || generation !== this.writeGeneration) return;
      if (isUnauthorizedError(cause)) return;
      this.failedOp = { key, version, working: sentWorking };
      this.retryable = true;
      this.error = cause instanceof Error && cause.message ? cause.message : 'Could not save view.';
    } finally {
      if (this.active && generation === this.writeGeneration) {
        this.pendingAction = null;
        if (
          shouldFlush &&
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
