import {
  displayPresetStateSchema,
  filterPresetStateSchema,
  type ExplorerPresetKind,
  type ExplorerPresetMutation,
  type ExplorerPresetState
} from './explorer';
import type { ExplorerRequester } from './explorer-store.svelte';
import { isUnauthorizedError, sendIdempotentJson } from './idempotent-client';

export type PresetAction<
  K extends ExplorerPresetKind = ExplorerPresetKind,
  T = ExplorerPresetMutation<K>
> = T extends ExplorerPresetMutation<K> ? Omit<T, 'revision' | 'presetKind'> : never;

type Operation<K extends ExplorerPresetKind> = { key: string; body: ExplorerPresetMutation<K> };

export type AnyExplorerPresets = ExplorerPresets<'filter'> | ExplorerPresets<'display'>;

export function selectedPreset<S extends ExplorerPresetState>(
  state: S,
  id?: string
): S['presets'][number] | undefined {
  return (
    state.presets.find((preset) => preset.id === id) ??
    state.presets.find((preset) => preset.id === state.defaultId) ??
    state.presets[0]
  );
}

export class ExplorerPresets<K extends ExplorerPresetKind = ExplorerPresetKind> {
  state = $state.raw<ExplorerPresetState<K> | null>(null);
  pending = $state(false);
  loading = $state(false);
  error = $state('');
  retryable = $state(false);

  private generation = 0;
  private readGeneration = 0;
  private failed: Operation<K> | null = null;
  private activeRefresh: Promise<ExplorerPresetState<K> | undefined> | null = null;

  constructor(
    private requester: ExplorerRequester,
    readonly kind: K
  ) {}

  private get schema() {
    return this.kind === 'filter' ? filterPresetStateSchema : displayPresetStateSchema;
  }

  private parseState(data: unknown): ExplorerPresetState<K> {
    return this.schema.parse(data) as ExplorerPresetState<K>;
  }

  private safeParseState(data: unknown) {
    return this.schema.safeParse(data) as
      { success: true; data: ExplorerPresetState<K> } | { success: false };
  }

  clear(): void {
    ++this.generation;
    ++this.readGeneration;
    this.failed = null;
    this.activeRefresh = null;
    this.state = null;
    this.pending = false;
    this.loading = false;
    this.error = '';
    this.retryable = false;
  }

  refresh(): Promise<ExplorerPresetState<K> | undefined> {
    if (this.activeRefresh) return this.activeRefresh;
    const generation = this.generation;
    const read = ++this.readGeneration;
    this.loading = true;
    const promise: Promise<ExplorerPresetState<K> | undefined> = (async () => {
      try {
        const response = await this.requester(`explorers/presets?kind=${this.kind}`);
        const data = await response.json().catch(() => null);
        if (generation !== this.generation || read !== this.readGeneration) return;
        if (!response.ok) throw new Error(data?.message || 'Could not load presets.');
        const state = this.parseState(data);
        if (!this.state || state.revision >= this.state.revision) this.state = state;
        if (!this.failed && !this.pending) this.error = '';
        return this.state;
      } catch (error) {
        if (generation === this.generation && read === this.readGeneration) {
          this.error = error instanceof Error ? error.message : 'Could not load presets.';
        }
      } finally {
        if (generation === this.generation && read === this.readGeneration) {
          this.activeRefresh = null;
          this.loading = false;
        }
      }
    })();
    this.activeRefresh = promise;
    return promise;
  }

  mutate(action: PresetAction<K>, expectedRevision?: number): Promise<boolean> {
    if (this.pending || this.failed || !this.state) return Promise.resolve(false);
    const body = {
      ...action,
      presetKind: this.kind,
      revision: expectedRevision ?? this.state.revision
    } as unknown as ExplorerPresetMutation<K>;
    return this.send({ key: crypto.randomUUID(), body });
  }

  retry(): Promise<boolean> {
    if (this.pending || !this.failed) return Promise.resolve(false);
    return this.send(this.failed);
  }

  private async send(operation: Operation<K>): Promise<boolean> {
    const generation = this.generation;
    ++this.readGeneration;
    this.activeRefresh = null;
    this.loading = false;
    this.pending = true;
    this.error = '';
    try {
      const outcome = await sendIdempotentJson(
        this.requester,
        'explorers/presets',
        'PUT',
        operation.key,
        operation.body
      );
      if (generation !== this.generation) return false;
      if (outcome.kind === 'conflict') {
        const parsed = this.safeParseState(outcome.data);
        if (parsed.success && (!this.state || parsed.data.revision >= this.state.revision))
          this.state = parsed.data;
        this.failed = null;
        this.retryable = false;
        this.error = parsed.success
          ? 'Presets changed elsewhere. Review the latest presets and try again.'
          : outcome.message || 'Presets changed elsewhere.';
        return false;
      }
      if (outcome.kind !== 'ok') {
        this.failed = outcome.kind === 'retryable' ? operation : null;
        this.retryable = !!this.failed;
        this.error = outcome.message || 'Could not save preset.';
        return false;
      }
      const state = this.parseState(outcome.data);
      if (!this.state || state.revision >= this.state.revision) this.state = state;
      this.failed = null;
      this.retryable = false;
      return true;
    } catch (error) {
      if (generation !== this.generation || isUnauthorizedError(error)) return false;
      this.failed = operation;
      this.retryable = true;
      this.error = error instanceof Error ? error.message : 'Could not save preset.';
      return false;
    } finally {
      if (generation === this.generation) this.pending = false;
    }
  }
}
