import {
  displayPresetStateSchema,
  filterPresetStateSchema,
  type ExplorerPresetKind,
  type ExplorerPresetMutation,
  type ExplorerPresetState
} from './explorer';
import type { ExplorerRequester } from './explorer-store.svelte';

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

  constructor(
    private requester: ExplorerRequester,
    readonly kind: K
  ) {}

  private parseState(data: unknown): ExplorerPresetState<K> {
    return (
      this.kind === 'filter'
        ? filterPresetStateSchema.parse(data)
        : displayPresetStateSchema.parse(data)
    ) as ExplorerPresetState<K>;
  }

  private safeParseState(data: unknown) {
    return (
      this.kind === 'filter'
        ? filterPresetStateSchema.safeParse(data)
        : displayPresetStateSchema.safeParse(data)
    ) as { success: true; data: ExplorerPresetState<K> } | { success: false };
  }

  clear(): void {
    ++this.generation;
    ++this.readGeneration;
    this.failed = null;
    this.state = null;
    this.pending = false;
    this.loading = false;
    this.error = '';
    this.retryable = false;
  }

  async refresh() {
    const generation = this.generation;
    const read = ++this.readGeneration;
    this.loading = true;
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
      if (generation === this.generation && read === this.readGeneration) this.loading = false;
    }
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
    this.loading = false;
    this.pending = true;
    this.error = '';
    try {
      const response = await this.requester('explorers/presets', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
        body: JSON.stringify(operation.body)
      });
      const data = await response.json().catch(() => null);
      if (generation !== this.generation) return false;
      if (response.status === 409) {
        const parsed = this.safeParseState(data);
        if (parsed.success && (!this.state || parsed.data.revision >= this.state.revision))
          this.state = parsed.data;
        this.failed = null;
        this.retryable = false;
        this.error = parsed.success
          ? 'Presets changed elsewhere. Review the latest presets and try again.'
          : data?.message || 'Presets changed elsewhere.';
        return false;
      }
      if (!response.ok) {
        this.failed = response.status >= 500 ? operation : null;
        this.retryable = !!this.failed;
        this.error = data?.message || 'Could not save preset.';
        return false;
      }
      const state = this.parseState(data);
      if (!this.state || state.revision >= this.state.revision) this.state = state;
      this.failed = null;
      this.retryable = false;
      return true;
    } catch (error) {
      if (generation !== this.generation) return false;
      this.failed = operation;
      this.retryable = true;
      this.error = error instanceof Error ? error.message : 'Could not save preset.';
      return false;
    } finally {
      if (generation === this.generation) this.pending = false;
    }
  }
}
