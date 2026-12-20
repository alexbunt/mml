import {
  explorerPresetStateSchema,
  type ExplorerPresetMutation,
  type ExplorerPresetState
} from './explorer';
import type { ExplorerRequester } from './explorer-store.svelte';

type PresetAction<T = ExplorerPresetMutation> = T extends ExplorerPresetMutation
  ? Omit<T, 'revision'>
  : never;

type Operation = { key: string; body: ExplorerPresetMutation };

export async function loadExplorerPresets(request: ExplorerRequester) {
  const response = await request('explorers/presets');
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || 'Could not load presets.');
  return explorerPresetStateSchema.parse(data);
}

export function selectedPreset(state: ExplorerPresetState, id?: string) {
  return (
    state.presets.find((preset) => preset.id === id) ??
    state.presets.find((preset) => preset.id === state.defaultId) ??
    state.presets[0]
  );
}

export class ExplorerPresets {
  state = $state.raw<ExplorerPresetState | null>(null);
  pending = $state(false);
  loading = $state(false);
  error = $state('');
  retryable = $state(false);

  private generation = 0;
  private readGeneration = 0;
  private used = false;
  private failed: Operation | null = null;

  constructor(private requester: ExplorerRequester) {}

  clear(): void {
    ++this.generation;
    ++this.readGeneration;
    this.used = false;
    this.failed = null;
    this.state = null;
    this.pending = false;
    this.loading = false;
    this.error = '';
    this.retryable = false;
  }

  refreshOnFocus(): void {
    if (this.used) void this.refresh();
  }

  async refresh(): Promise<void> {
    this.used = true;
    const generation = this.generation;
    const read = ++this.readGeneration;
    this.loading = true;
    try {
      const state = await loadExplorerPresets(this.requester);
      if (generation !== this.generation || read !== this.readGeneration) return;
      if (!this.state || state.revision >= this.state.revision) this.state = state;
      if (!this.failed && !this.pending) this.error = '';
    } catch (error) {
      if (generation === this.generation && read === this.readGeneration) {
        this.error = error instanceof Error ? error.message : 'Could not load presets.';
      }
    } finally {
      if (generation === this.generation && read === this.readGeneration) this.loading = false;
    }
  }

  mutate(action: PresetAction, expectedRevision?: number): Promise<boolean> {
    this.used = true;
    if (this.pending || this.failed || !this.state) return Promise.resolve(false);
    const body = {
      ...action,
      revision: expectedRevision ?? this.state.revision
    } as ExplorerPresetMutation;
    return this.send({ key: crypto.randomUUID(), body });
  }

  retry(): Promise<boolean> {
    if (this.pending || !this.failed) return Promise.resolve(false);
    return this.send(this.failed);
  }

  private async send(operation: Operation): Promise<boolean> {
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
        const parsed = explorerPresetStateSchema.safeParse(data);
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
      const state = explorerPresetStateSchema.parse(data);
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
