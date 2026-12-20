<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';
  import type { ExplorerPresetKind, ExplorerPresetState } from './explorer';
  import type { PresetDialogMode } from './ExplorerPresets.svelte';
  import { selectedPreset, type AnyExplorerPresets } from './explorer-presets.svelte';

  type AnyPreset = ExplorerPresetState['presets'][number];

  let {
    kind,
    presets,
    appliedPresetId,
    changed,
    resetting,
    resetError,
    onApply,
    onReset,
    onOpenDialog
  }: {
    kind: ExplorerPresetKind;
    presets: AnyExplorerPresets;
    appliedPresetId?: string;
    changed: boolean;
    resetting: boolean;
    resetError: string;
    onApply: (preset: AnyPreset) => void;
    onReset: () => void;
    onOpenDialog: (
      mode: PresetDialogMode,
      trigger: HTMLButtonElement,
      fallback?: HTMLElement
    ) => void;
  } = $props();

  let manageButton = $state<HTMLButtonElement>();
  const presetList = $derived(presets.state?.presets ?? []);
  const activePreset = $derived(
    presets.state ? selectedPreset(presets.state, appliedPresetId) : undefined
  );
  const busy = $derived(presets.pending || presets.retryable);
  const selectLabel = $derived(kind === 'filter' ? 'Filter preset' : 'Display preset');
</script>

<div class="filter-section">
  <span class="section-label" aria-hidden="true">Preset</span>
  <div class="quick-bar">
    <select
      aria-label={selectLabel}
      value={activePreset?.id ?? ''}
      disabled={!presetList.length}
      onchange={(event) => {
        const next = presetList.find((preset) => preset.id === event.currentTarget.value);
        if (next) onApply(next);
      }}
    >
      {#if !presetList.length}
        <option value="">{presets.loading ? 'Loading presets…' : 'No presets'}</option>
      {:else}
        {#each presetList as preset (preset.id)}
          <option value={preset.id}>
            {preset.title}{preset.id === activePreset?.id && changed ? ' (modified)' : ''}
          </option>
        {/each}
      {/if}
    </select>
    {#if changed}
      {#if activePreset}
        <button
          type="button"
          class="chip-btn"
          disabled={busy}
          onclick={(event) =>
            onOpenDialog(
              { kind: 'overwrite', id: activePreset.id },
              event.currentTarget,
              manageButton
            )}
        >
          Update
        </button>
      {/if}
      <button
        type="button"
        class="chip-btn"
        disabled={busy}
        onclick={(event) => onOpenDialog({ kind: 'new' }, event.currentTarget, manageButton)}
      >
        Save as…
      </button>
    {/if}
    <button
      type="button"
      class="chip-btn"
      bind:this={manageButton}
      onclick={(event) => onOpenDialog({ kind: 'manage' }, event.currentTarget)}
    >
      Manage…
    </button>
    {#if changed}
      <button type="button" class="reset-btn" onclick={onReset} disabled={resetting}>
        <RotateCcw size={13} aria-hidden="true" />{resetting ? 'Resetting…' : 'Reset'}
      </button>
    {/if}
  </div>
</div>
{#if resetError}<p role="alert">{resetError}</p>{/if}

<style>
  .filter-section {
    display: grid;
    grid-template-columns: 56px minmax(0, 1fr);
    align-items: start;
    gap: 8px 12px;
  }
  .section-label {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
    line-height: 32px;
  }
  .quick-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  select {
    max-width: 100%;
    width: auto;
    min-height: 32px;
    padding: 4px 10px;
    font-size: 13px;
    line-height: 1.35;
    border-radius: 7px;
    background: var(--panel);
    border-color: var(--line);
  }
  select:hover:not(:disabled) {
    border-color: #45475a;
  }
  select:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .chip-btn {
    min-height: 30px;
    padding: 4px 10px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    background: var(--surface);
    color: var(--text);
  }
  .chip-btn:hover:enabled {
    background: #45475a;
  }
  .reset-btn {
    margin-left: auto;
    min-height: 30px;
    padding: 4px 9px;
    gap: 5px;
    font-size: 12.5px;
    font-weight: 600;
    border-radius: 7px;
    color: var(--muted);
    background: transparent;
  }
  .reset-btn:hover:enabled {
    color: var(--text);
    background: var(--surface);
  }
  @media (max-width: 640px) {
    .filter-section {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .section-label {
      line-height: 1.2;
    }
    .reset-btn {
      margin-left: 0;
    }
  }
  @media (max-width: 600px) {
    select {
      font-size: 16px;
    }
  }
</style>
