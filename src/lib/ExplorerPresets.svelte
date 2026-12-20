<script lang="ts">
  import {
    ArrowLeft,
    Check,
    Download,
    Info,
    Pencil,
    Save,
    Star,
    Trash2,
    X
  } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import type { Library } from './library.svelte';
  import type { ExplorerController } from './explorer-store.svelte';
  import {
    explorerConfigsEqual,
    type ExplorerConfig,
    type ExplorerContext,
    type ExplorerPresetState
  } from './explorer';
  import { presetSettings } from './explorer-preset-details';

  type Preset = ExplorerPresetState['presets'][number];
  type Panel =
    | { kind: 'new' }
    | { kind: 'rename' | 'details'; id: string }
    | { kind: 'overwrite'; preset: Preset; revision: number; config: ExplorerConfig };

  let {
    library,
    controller,
    context,
    close
  }: {
    library: Library;
    controller: ExplorerController;
    context: ExplorerContext;
    close: () => void;
  } = $props();
  const presets = $derived(library.explorerPresets);
  const busy = $derived(presets.pending || presets.retryable);
  let dialog: HTMLDialogElement;
  let panelHeading = $state<HTMLHeadingElement>();
  let nameInput = $state<HTMLInputElement>();
  const renameFormId = $props.id();
  let opener: HTMLButtonElement | undefined;
  let panel = $state.raw<Panel | null>(null);
  let name = $state('');
  let validation = $state('');
  let message = $state('');
  const rows = $derived(presets.state?.presets ?? []);
  const selectedId = $derived.by(() => {
    const matching = rows.filter(({ config }) => explorerConfigsEqual(config, controller.working));
    return (
      matching.find(({ id }) => id === controller.appliedPresetId)?.id ??
      (matching.length === 1 ? matching[0].id : undefined)
    );
  });
  const inspected = $derived.by(() => {
    const current = panel;
    return current?.kind === 'details' ? rows.find(({ id }) => id === current.id) : undefined;
  });
  const changes = $derived.by(() => {
    if (panel?.kind !== 'overwrite') return [];
    const before = panel.preset.config;
    const after = panel.config;
    const oldValues = presetSettings(before, context);
    return presetSettings(after, context).flatMap(({ key, label, value }, i) =>
      JSON.stringify(before[key]) === JSON.stringify(after[key])
        ? []
        : [{ key, label, before: oldValues[i].value, after: value }]
    );
  });

  onMount(() => {
    dialog.showModal();
    void presets.refresh();
  });

  async function show(next: Panel, trigger: HTMLButtonElement, initialName = '') {
    opener = trigger;
    name = initialName;
    validation = '';
    message = '';
    panel = next;
    await tick();
    if (next.kind === 'new' || next.kind === 'rename') {
      nameInput?.focus();
      nameInput?.select();
    } else panelHeading?.focus();
  }

  async function dismiss() {
    panel = null;
    await tick();
    opener?.focus();
  }

  function cancelName(event: KeyboardEvent) {
    if (event.key === 'Escape' && !presets.pending) {
      event.preventDefault();
      void dismiss();
    }
  }

  function saved(text: string) {
    dismiss();
    message = text;
  }

  async function saveName() {
    const current = panel;
    const title = name.trim();
    if (!current || (current.kind !== 'new' && current.kind !== 'rename') || !title || busy) return;
    const id = current.kind === 'rename' ? current.id : crypto.randomUUID();
    if (
      rows.some((preset) => preset.id !== id && preset.title.toLowerCase() === title.toLowerCase())
    ) {
      validation = 'A preset with that title already exists.';
      return;
    }
    const action =
      current.kind === 'rename'
        ? { kind: 'rename' as const, id, title }
        : { kind: 'create' as const, id, title, config: controller.working };
    if (await presets.mutate(action)) {
      if (current.kind === 'new') controller.appliedPresetId = id;
      saved(current.kind === 'new' ? 'Preset saved.' : 'Preset renamed.');
    }
  }

  function reviewOverwrite(preset: Preset, trigger: HTMLButtonElement) {
    if (presets.state)
      void show(
        {
          kind: 'overwrite',
          preset,
          revision: presets.state.revision,
          config: controller.working
        },
        trigger
      );
  }

  async function overwrite() {
    const current = panel;
    if (current?.kind !== 'overwrite' || busy || changes.length === 0) return;
    dismiss();
    if (
      await presets.mutate(
        { kind: 'overwrite', id: current.preset.id, config: current.config },
        current.revision
      )
    ) {
      controller.appliedPresetId = current.preset.id;
      saved('Preset saved.');
    }
  }

  async function change(kind: 'remove' | 'default', id: string) {
    message = '';
    if (await presets.mutate({ kind, id })) {
      if (panel?.kind === 'details' && panel.id === id && kind === 'remove') panel = null;
      message = kind === 'remove' ? 'Preset deleted.' : 'Default preset updated.';
    }
  }

  async function retry() {
    message = '';
    if (await presets.retry()) saved('Preset change saved.');
  }
</script>

<dialog bind:this={dialog} aria-label="Explorer presets" onclose={close}>
  <div class="heading">
    {#if inspected}
      <button class="secondary" type="button" onclick={dismiss}>
        <ArrowLeft size={17} />Back to presets
      </button>
    {:else}
      <h2>Explorer presets</h2>
    {/if}
    <button type="button" class="secondary" onclick={() => dialog.close()}>Close</button>
  </div>
  {#if presets.loading}<p role="status">Loading presets…</p>{/if}
  {#if presets.pending}<p role="status">Saving preset change…</p>{/if}
  {#if presets.error}
    <p role="alert">{presets.error}</p>
    {#if presets.retryable}
      <button
        type="button"
        class="secondary"
        disabled={presets.pending}
        onclick={() => void retry()}
      >
        Retry
      </button>
    {:else if !presets.state}
      <button
        type="button"
        class="secondary"
        disabled={presets.loading}
        onclick={() => void presets.refresh()}
      >
        Retry
      </button>
    {/if}
  {/if}
  {#if message}<p role="status">{message}</p>{/if}

  <div hidden={!!inspected}>
    {#if presets.state}
      <table class="presets" aria-label="Saved presets">
        <thead><tr><th scope="col">Preset</th><th scope="col">Actions</th></tr></thead>
        <tbody>
          {#each rows as preset (preset.id)}
            {@const active = selectedId === preset.id}
            {@const isDefault = presets.state?.defaultId === preset.id}
            {@const editingName = panel?.kind === 'rename' && panel.id === preset.id}
            <tr class={{ selected: active }}>
              <th scope="row">
                {#if editingName}
                  <form
                    id={renameFormId}
                    onsubmit={(event) => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <input
                      aria-label="Preset title"
                      maxlength="120"
                      required
                      bind:this={nameInput}
                      bind:value={name}
                      oninput={() => (validation = '')}
                      onkeydown={cancelName}
                    />
                    {#if validation}<p role="alert">{validation}</p>{/if}
                  </form>
                {:else}
                  <strong>{preset.title}</strong>
                  {#if active}<span class="badge">Selected</span>{/if}
                  {#if isDefault}<span class="badge">Default</span>{/if}
                {/if}
              </th>
              <td>
                {#if editingName}
                  <div class="actions icons">
                    <button
                      class="icon"
                      type="submit"
                      form={renameFormId}
                      aria-label="Save name"
                      title="Save name"
                      disabled={busy || !name.trim()}
                    >
                      <Check size={17} />
                    </button>
                    <button
                      class="icon"
                      type="button"
                      aria-label="Cancel rename"
                      title="Cancel rename"
                      disabled={presets.pending}
                      onclick={dismiss}
                    >
                      <X size={17} />
                    </button>
                  </div>
                {/if}
                <div class="actions icons" hidden={editingName}>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`Apply ${preset.title}`}
                    title="Apply"
                    onclick={() => {
                      controller.applyPreset(preset);
                      dialog.close();
                    }}
                  >
                    <Download size={17} />
                  </button>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`View ${preset.title} settings`}
                    title="View settings"
                    onclick={(event) =>
                      void show({ kind: 'details', id: preset.id }, event.currentTarget)}
                  >
                    <Info size={17} />
                  </button>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`Rename ${preset.title}`}
                    title="Rename"
                    disabled={busy}
                    onclick={(event) =>
                      void show(
                        { kind: 'rename', id: preset.id },
                        event.currentTarget,
                        preset.title
                      )}
                  >
                    <Pencil size={17} />
                  </button>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`Overwrite ${preset.title}`}
                    title="Save current settings over this preset"
                    disabled={busy}
                    onclick={(event) => reviewOverwrite(preset, event.currentTarget)}
                  >
                    <Save size={17} />
                  </button>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`Set ${preset.title} as default`}
                    title={isDefault ? 'Default preset' : 'Set as default'}
                    disabled={busy || isDefault}
                    onclick={() => void change('default', preset.id)}
                  >
                    <Star size={17} fill={isDefault ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    class="icon"
                    type="button"
                    aria-label={`Delete ${preset.title}`}
                    title="Delete"
                    disabled={busy}
                    onclick={() => void change('remove', preset.id)}
                  >
                    <Trash2 size={17} />
                  </button>
                </div>
              </td>
            </tr>
          {:else}
            <tr><td colspan="2">No presets yet.</td></tr>
          {/each}
        </tbody>
        <tfoot>
          <tr>
            <td colspan="2">
              <button
                class="link save-new"
                type="button"
                hidden={panel?.kind === 'new'}
                disabled={busy}
                onclick={(event) => void show({ kind: 'new' }, event.currentTarget)}
              >
                Save current view as…
              </button>
              {#if panel?.kind === 'new'}
                <form
                  class="name-form"
                  aria-label="Save new preset"
                  onsubmit={(event) => {
                    event.preventDefault();
                    void saveName();
                  }}
                >
                  <label>
                    Preset title <input
                      maxlength="120"
                      required
                      bind:this={nameInput}
                      bind:value={name}
                      oninput={() => (validation = '')}
                      onkeydown={cancelName}
                    />
                  </label>
                  <button class="primary" disabled={busy || !name.trim()}>Save</button>
                  <button class="secondary" type="button" onclick={dismiss}>Cancel</button>
                  {#if validation}<p role="alert">{validation}</p>{/if}
                </form>
              {/if}
            </td>
          </tr>
        </tfoot>
      </table>
    {/if}
  </div>

  {#if inspected}
    <section class="panel" aria-label={`Settings for ${inspected.title}`}>
      <h3 bind:this={panelHeading} tabindex="-1">Settings for {inspected.title}</h3>
      <dl>
        {#each presetSettings(inspected.config, context) as setting (setting.key)}
          <dt>{setting.label}</dt>
          <dd>{setting.value}</dd>
        {/each}
      </dl>
    </section>
  {:else if panel?.kind === 'overwrite'}
    <section class="panel" aria-label={`Overwrite ${panel.preset.title}?`}>
      <h3 bind:this={panelHeading} tabindex="-1">Overwrite {panel.preset.title}?</h3>
      {#if changes.length}
        <p>Save this Explorer’s settings over the preset. Other Explorers will not change.</p>
        <table aria-label="Changed settings">
          <thead>
            <tr>
              <th scope="col">Setting</th><th scope="col">Before</th><th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {#each changes as setting (setting.key)}
              <tr>
                <th scope="row">{setting.label}</th><td>{setting.before}</td><td>
                  {setting.after}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      {:else}
        <p>No settings have changed.</p>
      {/if}
      <div class="actions panel-actions">
        <button
          class="primary"
          type="button"
          disabled={busy || !changes.length}
          onclick={() => void overwrite()}
        >
          Overwrite
        </button>
        <button class="secondary" type="button" onclick={dismiss}>Cancel</button>
      </div>
    </section>
  {/if}
</dialog>

<style>
  dialog {
    width: min(42rem, calc(100vw - 2rem));
    max-height: calc(100vh - 2rem);
    overflow: auto;
  }
  .heading,
  .actions,
  .name-form {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .heading {
    justify-content: space-between;
    flex-wrap: wrap;
  }
  .name-form {
    align-items: end;
    flex-wrap: wrap;
  }
  .name-form label {
    flex: 1 1 12rem;
  }
  .name-form [role='alert'] {
    flex-basis: 100%;
  }
  tfoot td {
    border-bottom: 0;
  }
  .presets input {
    width: 100%;
    min-width: 0;
  }
  .icons {
    justify-content: flex-end;
    gap: 0;
  }
  .icons[hidden],
  .save-new[hidden] {
    display: none;
  }
  .icons button {
    width: clamp(28px, 7vw, 36px);
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-block-start: 0.75rem;
  }
  th,
  td {
    padding: 0.5rem;
    text-align: start;
    border-bottom: 1px solid var(--border);
    overflow-wrap: anywhere;
  }
  th[scope='col'] {
    color: var(--muted);
    font-size: 0.85rem;
  }
  .presets th:last-child {
    text-align: end;
  }
  .presets td {
    width: 1%;
  }
  tr.selected {
    background: var(--surface);
  }
  .badge {
    display: inline-block;
    font-size: 0.75rem;
    color: var(--muted);
    margin-inline-start: 0.4rem;
  }
  .selected .badge:first-of-type {
    color: var(--accent);
  }
  .panel {
    margin-block-start: 1rem;
    padding: 1rem;
    border: 1px solid var(--border);
    border-radius: 9px;
  }
  .panel h3 {
    margin: 0 0 0.5rem;
  }
  .panel-actions {
    margin-block-start: 0.75rem;
  }
  dl {
    display: grid;
    grid-template-columns: minmax(6rem, 1fr) 2fr;
    gap: 0.4rem 0.8rem;
  }
  dt {
    color: var(--muted);
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
</style>
