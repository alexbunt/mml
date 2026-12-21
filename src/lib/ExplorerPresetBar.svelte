<script lang="ts">
  import { RotateCcw } from '@lucide/svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Button } from './components/ui/button/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';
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

  let manageButton = $state<HTMLElement | null>(null);
  const presetList = $derived(presets.state?.presets ?? []);
  const activePreset = $derived(
    presets.state ? selectedPreset(presets.state, appliedPresetId) : undefined
  );
  const busy = $derived(presets.pending || presets.retryable);
  const selectLabel = $derived(kind === 'filter' ? 'Filter preset' : 'Display preset');
</script>

<div
  class="grid grid-cols-[minmax(0,1fr)] items-start gap-1.5 sm:grid-cols-[56px_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-2"
>
  <span
    class="text-[11px] leading-[1.2] font-bold tracking-[0.06em] text-muted-foreground uppercase sm:leading-8"
    aria-hidden="true"
  >
    Preset
  </span>
  <div class="flex min-w-0 flex-wrap items-center gap-2">
    <NativeSelect
      aria-label={selectLabel}
      size="sm"
      class="w-auto max-w-full bg-popover text-[13px] max-[600px]:text-base"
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
    </NativeSelect>
    {#if changed}
      {#if activePreset}
        <Button
          variant="secondary"
          size="sm"
          disabled={busy}
          onclick={(event) =>
            onOpenDialog(
              { kind: 'overwrite', id: activePreset.id },
              event.currentTarget as HTMLButtonElement,
              manageButton ?? undefined
            )}
        >
          Update
        </Button>
      {/if}
      <Button
        variant="secondary"
        size="sm"
        disabled={busy}
        onclick={(event) =>
          onOpenDialog(
            { kind: 'new' },
            event.currentTarget as HTMLButtonElement,
            manageButton ?? undefined
          )}
      >
        Save as…
      </Button>
    {/if}
    <Button
      variant="secondary"
      size="sm"
      bind:ref={manageButton}
      onclick={(event) =>
        onOpenDialog({ kind: 'manage' }, event.currentTarget as HTMLButtonElement)}
    >
      Manage…
    </Button>
    {#if changed}
      <Button
        variant="ghost"
        size="sm"
        class="text-muted-foreground hover:text-foreground sm:ml-auto"
        onclick={onReset}
        disabled={resetting}
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />
        {resetting ? 'Resetting…' : 'Reset'}
      </Button>
    {/if}
  </div>
</div>
{#if resetError}
  <Alert.Root variant="destructive" class="mt-2 py-2">
    <Alert.Description>{resetError}</Alert.Description>
  </Alert.Root>
{/if}
