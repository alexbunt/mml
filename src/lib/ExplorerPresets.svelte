<script module lang="ts">
  export type PresetDialogMode =
    { kind: 'manage' } | { kind: 'new' } | { kind: 'overwrite'; id: string };
</script>

<script lang="ts">
  import { ArrowLeft, Check, Ellipsis, Plus, X } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import type { Library } from './library.svelte';
  import type { ExplorerController } from './explorer-store.svelte';
  import type {
    ExplorerContext,
    ExplorerPresetConfig,
    ExplorerPresetKind,
    ExplorerPresetState
  } from './explorer';
  import {
    selectedPreset,
    type AnyExplorerPresets,
    type PresetAction
  } from './explorer-presets.svelte';
  import { presetSettings } from './explorer-preset-details';

  type Preset = ExplorerPresetState['presets'][number];
  type AnyConfig = ExplorerPresetConfig;
  type Panel =
    | { kind: 'new' }
    | { kind: 'rename' | 'details'; id: string }
    | { kind: 'overwrite'; preset: Preset; revision: number; config: AnyConfig };
  type RowMenu = {
    id: string;
    trigger: HTMLButtonElement;
    style: string;
  };

  let {
    library,
    controller,
    context,
    presetKind,
    initial = { kind: 'manage' },
    close
  }: {
    library: Library;
    controller: ExplorerController;
    context: ExplorerContext;
    presetKind: ExplorerPresetKind;
    initial?: PresetDialogMode;
    close: () => void;
  } = $props();

  const presets = $derived<AnyExplorerPresets>(
    presetKind === 'filter' ? library.filterPresets : library.displayPresets
  );
  function mutatePreset(action: PresetAction, expectedRevision?: number): Promise<boolean> {
    return (presets as { mutate: (a: PresetAction, rev?: number) => Promise<boolean> }).mutate(
      action,
      expectedRevision
    );
  }
  const currentConfig = $derived<AnyConfig>(
    presetKind === 'filter' ? controller.querySettings : controller.displaySettings
  );
  const appliedPresetId = $derived(
    presetKind === 'filter'
      ? controller.working.appliedPresetId
      : controller.working.appliedDisplayPresetId
  );
  const copy = $derived(
    presetKind === 'filter'
      ? {
          noun: 'filter preset',
          plural: 'filter presets',
          saveTitle: 'Save filter preset',
          updateTitle: 'Update filter preset',
          manageTitle: 'Manage filter presets',
          saveCurrent: 'Save current filters as…',
          updateAction: 'Update with current filters',
          empty: 'No filter presets yet.',
          overwriteNote:
            'Save this Explorer’s filters over the preset. Other Explorers will not change.'
        }
      : {
          noun: 'display preset',
          plural: 'display presets',
          saveTitle: 'Save display preset',
          updateTitle: 'Update display preset',
          manageTitle: 'Manage display presets',
          saveCurrent: 'Save current display as…',
          updateAction: 'Update with current display',
          empty: 'No display presets yet.',
          overwriteNote:
            'Save this Explorer’s display settings over the preset. Other Explorers will not change.'
        }
  );
  const busy = $derived(presets.pending || presets.retryable);
  const standalone = $derived(initial.kind !== 'manage');
  let dialog: HTMLDialogElement;
  let panelHeading = $state<HTMLHeadingElement>();
  let nameInput = $state<HTMLInputElement>();
  const renameFormId = $props.id();
  let opener: HTMLButtonElement | undefined;
  let panel = $state.raw<Panel | null>(null);
  let menu = $state.raw<RowMenu | null>(null);
  let name = $state('');
  let validation = $state('');
  let message = $state('');

  const rows = $derived<Preset[]>(presets.state?.presets ?? []);
  const selectedId = $derived(presets.state && selectedPreset(presets.state, appliedPresetId)?.id);
  const inspected = $derived.by(() => {
    const current = panel;
    return current?.kind === 'details' ? rows.find(({ id }) => id === current.id) : undefined;
  });
  const dialogLabel = $derived(
    initial.kind === 'new'
      ? copy.saveTitle
      : initial.kind === 'overwrite'
        ? copy.updateTitle
        : copy.manageTitle
  );
  const changes = $derived.by(() => {
    if (panel?.kind !== 'overwrite') return [];
    const before = panel.preset.config as Record<string, unknown>;
    const after = panel.config as Record<string, unknown>;
    const oldValues = presetSettings(presetKind, panel.preset.config, context);
    return presetSettings(presetKind, panel.config, context).flatMap(({ key, label, value }, i) =>
      JSON.stringify(before[key]) === JSON.stringify(after[key])
        ? []
        : [{ key, label, before: oldValues[i].value, after: value }]
    );
  });

  onMount(() => {
    dialog.showModal();
    void (async () => {
      if (initial.kind === 'new') {
        panel = { kind: 'new' };
        await tick();
        nameInput?.focus();
      } else if (initial.kind === 'overwrite') {
        const state = presets.state ?? (await presets.refresh());
        const target = state?.presets.find((preset) => preset.id === initial.id);
        if (state && target) {
          panel = {
            kind: 'overwrite',
            preset: target,
            revision: state.revision,
            config: currentConfig
          };
          await tick();
          panelHeading?.focus();
        }
      }
      if (initial.kind !== 'overwrite' || presets.state) void presets.refresh();
    })();
  });

  function computeMenuStyle(trigger: HTMLButtonElement): string {
    const rect = trigger.getBoundingClientRect();
    if (!rect.width && !rect.height) return '';
    const right = Math.max(8, window.innerWidth - rect.right);
    const spaceBelow = window.innerHeight - rect.bottom;
    if (spaceBelow < 220 && rect.top > spaceBelow) {
      const bottom = Math.max(8, window.innerHeight - rect.top + 4);
      return `position: fixed; right: ${right}px; bottom: ${bottom}px; top: auto;`;
    }
    const top = Math.min(window.innerHeight - 16, rect.bottom + 4);
    return `position: fixed; right: ${right}px; top: ${top}px; bottom: auto;`;
  }

  function toggleMenu(preset: Preset, trigger: HTMLButtonElement) {
    if (menu?.id === preset.id) {
      menu = null;
      return;
    }
    menu = { id: preset.id, trigger, style: computeMenuStyle(trigger) };
  }

  function closeMenu(restoreFocus = false) {
    const trigger = menu?.trigger;
    menu = null;
    if (restoreFocus) trigger?.focus();
  }

  async function show(next: Panel, trigger?: HTMLButtonElement, initialName = '') {
    menu = null;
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
    if (standalone) {
      dialog.close();
      return;
    }
    panel = null;
    await tick();
    opener?.focus();
  }

  function handleCancel(event: Event) {
    if (menu) {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    if (!standalone && panel && !presets.pending) {
      event.preventDefault();
      void dismiss();
    }
  }

  function cancelName(event: KeyboardEvent) {
    if (event.key === 'Escape' && !presets.pending) {
      event.preventDefault();
      event.stopPropagation();
      void dismiss();
    }
  }

  function saved(text: string) {
    if (standalone) {
      dialog.close();
      return;
    }
    void dismiss();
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
    const action = (
      current.kind === 'rename'
        ? { kind: 'rename', id, title }
        : { kind: 'create', id, title, config: currentConfig }
    ) as PresetAction;
    if (await mutatePreset(action)) {
      saved(current.kind === 'new' ? 'Preset saved.' : 'Preset renamed.');
    }
  }

  function reviewOverwrite(preset: Preset, trigger?: HTMLButtonElement) {
    if (presets.state)
      void show(
        {
          kind: 'overwrite',
          preset,
          revision: presets.state.revision,
          config: currentConfig
        },
        trigger
      );
  }

  async function overwrite() {
    const current = panel;
    if (current?.kind !== 'overwrite' || busy || changes.length === 0) return;
    if (!standalone) void dismiss();
    if (
      await mutatePreset(
        { kind: 'overwrite', id: current.preset.id, config: current.config } as PresetAction,
        current.revision
      )
    ) {
      saved('Preset saved.');
    }
  }

  async function change(kind: 'remove' | 'default', id: string) {
    menu = null;
    message = '';
    if (await mutatePreset({ kind, id })) {
      if (panel?.kind === 'details' && panel.id === id && kind === 'remove') panel = null;
      message = kind === 'remove' ? 'Preset deleted.' : 'Default preset updated.';
    }
  }

  async function retry() {
    message = '';
    if (await presets.retry()) saved('Preset change saved.');
  }
</script>

<dialog
  bind:this={dialog}
  aria-label={dialogLabel}
  oncancel={handleCancel}
  onclose={close}
  onclick={(event) => {
    if (
      menu &&
      !(event.target as Element | null)?.closest('.row-menu') &&
      !menu.trigger.contains(event.target as Node)
    ) {
      closeMenu();
    }
  }}
>
  <div class="heading">
    {#if inspected}
      <button class="secondary" type="button" onclick={dismiss}>
        <ArrowLeft size={17} />Back to {copy.plural}
      </button>
    {:else}
      <h2>{dialogLabel}</h2>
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

  {#if !standalone}
    <div hidden={!!inspected}>
      {#if presets.state}
        <ul class="preset-list" aria-label={`Saved ${copy.plural}`}>
          {#each rows as preset (preset.id)}
            {@const active = selectedId === preset.id}
            {@const isDefault = presets.state?.defaultId === preset.id}
            {@const editingName = panel?.kind === 'rename' && panel.id === preset.id}
            {@const menuOpen = menu?.id === preset.id}
            <li class={['preset-row', { selected: active }]}>
              {#if editingName}
                <form
                  id={renameFormId}
                  class="rename-form"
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
                <div class="actions">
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
              <div class="preset-meta" hidden={editingName}>
                <strong>{preset.title}</strong>
                {#if active}<span class="badge active">Selected</span>{/if}
                {#if isDefault}<span class="badge">Default</span>{/if}
              </div>
              <div class="menu-anchor" hidden={editingName}>
                <button
                  class="icon"
                  type="button"
                  aria-label={`Actions for ${preset.title}`}
                  title="Preset actions"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onclick={(event) => toggleMenu(preset, event.currentTarget)}
                >
                  <Ellipsis size={17} />
                </button>
                {#if menuOpen && menu}
                  <div
                    class="row-menu"
                    role="menu"
                    aria-label={`${preset.title} actions`}
                    style={menu.style}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      onclick={() => void show({ kind: 'details', id: preset.id }, menu?.trigger)}
                    >
                      View settings
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={busy}
                      onclick={() => reviewOverwrite(preset, menu?.trigger)}
                    >
                      {copy.updateAction}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={busy}
                      onclick={() =>
                        void show({ kind: 'rename', id: preset.id }, menu?.trigger, preset.title)}
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item"
                      disabled={busy || isDefault}
                      onclick={() => void change('default', preset.id)}
                    >
                      Set as default
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      class="menu-item danger"
                      disabled={busy}
                      onclick={() => void change('remove', preset.id)}
                    >
                      Delete
                    </button>
                  </div>
                {/if}
              </div>
            </li>
          {:else}
            <li class="preset-empty">{copy.empty}</li>
          {/each}
        </ul>
        <div class="list-footer">
          <button
            class="link save-new"
            type="button"
            hidden={panel?.kind === 'new'}
            disabled={busy}
            onclick={(event) => void show({ kind: 'new' }, event.currentTarget)}
          >
            <Plus size={15} aria-hidden="true" />{copy.saveCurrent}
          </button>
          {#if panel?.kind === 'new'}
            <form
              class="name-form"
              aria-label={`Save new ${copy.noun}`}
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
        </div>
      {/if}
    </div>
  {:else if panel?.kind === 'new'}
    <form
      class="name-form standalone-form"
      aria-label={`Save new ${copy.noun}`}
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

  {#if inspected}
    <section class="panel" aria-label={`Settings for ${inspected.title}`}>
      <h3 bind:this={panelHeading} tabindex="-1">Settings for {inspected.title}</h3>
      <dl>
        {#each presetSettings(presetKind, inspected.config, context) as setting (setting.key)}
          <dt>{setting.label}</dt>
          <dd>{setting.value}</dd>
        {/each}
      </dl>
    </section>
  {:else if panel?.kind === 'overwrite'}
    <section class="panel" aria-label={`Overwrite ${panel.preset.title}?`}>
      <h3 bind:this={panelHeading} tabindex="-1">Overwrite {panel.preset.title}?</h3>
      {#if changes.length}
        <p>{copy.overwriteNote}</p>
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
    width: min(36rem, calc(100vw - 2rem));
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
  .standalone-form {
    margin-block-start: 1rem;
  }
  .name-form label {
    flex: 1 1 12rem;
  }
  .name-form [role='alert'] {
    flex-basis: 100%;
  }
  .preset-list {
    list-style: none;
    margin: 1rem 0 0;
    padding: 0;
  }
  .preset-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.75rem;
    padding: 0.55rem 0.6rem;
    border-radius: 9px;
    border-bottom: 1px solid var(--line);
  }
  .preset-row:last-child {
    border-bottom: 0;
  }
  .preset-row.selected {
    background: var(--surface);
  }
  .preset-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.45rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .preset-empty {
    padding: 0.75rem 0.6rem;
    color: var(--muted);
  }
  .rename-form {
    flex: 1;
    min-width: 0;
  }
  .rename-form input {
    width: 100%;
    min-width: 0;
  }
  .menu-anchor {
    position: relative;
    flex-shrink: 0;
  }
  .row-menu {
    position: absolute;
    right: 0;
    top: calc(100% + 4px);
    min-width: 210px;
    padding: 6px;
    border-radius: 12px;
    background: var(--panel);
    border: 1px solid var(--line);
    box-shadow: 0 12px 28px #00000066;
    display: grid;
    gap: 2px;
    z-index: 40;
  }
  .menu-item {
    width: 100%;
    justify-content: flex-start;
    padding: 8px 10px;
    border-radius: 8px;
    font-size: 13.5px;
    color: var(--text);
  }
  .menu-item:hover:enabled {
    background: var(--surface);
  }
  .menu-item.danger {
    color: var(--red);
  }
  .menu-item.danger:hover:enabled {
    background: #f38ba818;
  }
  .list-footer {
    margin-block-start: 0.75rem;
    padding: 0.25rem 0.4rem 0;
  }
  .save-new {
    gap: 5px;
  }
  .preset-meta[hidden],
  .menu-anchor[hidden],
  .save-new[hidden] {
    display: none;
  }
  .badge {
    display: inline-block;
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--muted);
  }
  .badge.active {
    color: var(--accent);
  }
  .panel {
    margin-block-start: 1rem;
    padding: 1rem;
    border: 1px solid var(--line);
    border-radius: 9px;
  }
  .panel h3 {
    margin: 0 0 0.5rem;
  }
  .panel-actions {
    margin-block-start: 0.75rem;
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
    border-bottom: 1px solid var(--line);
    overflow-wrap: anywhere;
  }
  th[scope='col'] {
    color: var(--muted);
    font-size: 0.85rem;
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
