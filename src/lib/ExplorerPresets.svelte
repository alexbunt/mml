<script module lang="ts">
  export type PresetDialogMode =
    { kind: 'manage' } | { kind: 'new' } | { kind: 'overwrite'; id: string };
</script>

<script lang="ts">
  import { ArrowLeft, Check, Ellipsis, Plus, X } from '@lucide/svelte';
  import { onMount, tick } from 'svelte';
  import * as Alert from './components/ui/alert/index.js';
  import { Badge } from './components/ui/badge/index.js';
  import { Button } from './components/ui/button/index.js';
  import * as Card from './components/ui/card/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import * as DropdownMenu from './components/ui/dropdown-menu/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import * as Table from './components/ui/table/index.js';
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
  let open = $state(true);
  let closed = false;
  let openMenuId = $state<string | null>(null);
  let suppressMenuFocusRestore = false;
  const rowTriggers = new Map<string, HTMLButtonElement>();
  let panelHeading = $state<HTMLHeadingElement | null>(null);
  let nameInput = $state<HTMLElement | null>(null);
  const uid = $props.id();
  const renameFormId = `${uid}-rename`;
  const newTitleId = `${uid}-title`;
  let opener: HTMLButtonElement | undefined;
  let panel = $state.raw<Panel | null>(null);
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

  function focusNameInput(select = false) {
    if (nameInput instanceof HTMLInputElement) {
      nameInput.focus();
      if (select) nameInput.select();
    }
  }

  function finishClose() {
    if (closed) return;
    closed = true;
    open = false;
    close();
  }

  onMount(() => {
    void (async () => {
      if (initial.kind === 'new') {
        panel = { kind: 'new' };
        await tick();
        focusNameInput(false);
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

  function selectFromMenu(action: () => void) {
    suppressMenuFocusRestore = true;
    action();
  }

  async function show(next: Panel, trigger?: HTMLButtonElement, initialName = '') {
    openMenuId = null;
    opener = trigger;
    name = initialName;
    validation = '';
    message = '';
    panel = next;
    await tick();
    if (next.kind === 'new' || next.kind === 'rename') {
      focusNameInput(true);
    } else panelHeading?.focus();
  }

  async function dismiss() {
    if (standalone) {
      finishClose();
      return;
    }
    panel = null;
    await tick();
    opener?.focus();
  }

  function handleEscapeKeydown(event: KeyboardEvent) {
    if (openMenuId !== null) {
      event.preventDefault();
      return;
    }
    if (!standalone && panel) {
      event.preventDefault();
      if (!presets.pending) void dismiss();
      return;
    }
    if (presets.pending) {
      event.preventDefault();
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
      finishClose();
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
    openMenuId = null;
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

{#snippet newPresetForm()}
  <form
    class="flex flex-wrap items-end gap-2"
    aria-label={`Save new ${copy.noun}`}
    onsubmit={(event) => {
      event.preventDefault();
      void saveName();
    }}
  >
    <div class="grid min-w-0 flex-[1_1_12rem] gap-1.5">
      <Label for={newTitleId}>Preset title</Label>
      <Input
        id={newTitleId}
        maxlength={120}
        required
        class="bg-card"
        bind:ref={nameInput}
        bind:value={name}
        oninput={() => (validation = '')}
        onkeydown={cancelName}
      />
    </div>
    <Button type="submit" size="sm" disabled={busy || !name.trim()}>Save</Button>
    <Button variant="secondary" size="sm" onclick={dismiss}>Cancel</Button>
    {#if validation}
      <p role="alert" class="basis-full text-xs text-destructive">{validation}</p>
    {/if}
  </form>
{/snippet}

<Dialog.Root
  bind:open
  onOpenChange={(next) => {
    if (!next) finishClose();
  }}
>
  <Dialog.Content
    showCloseButton={false}
    aria-label={dialogLabel}
    class="max-h-[calc(100vh-2rem)] gap-4 overflow-y-auto sm:max-w-xl"
    onEscapeKeydown={handleEscapeKeydown}
    onInteractOutside={(event) => {
      if (presets.pending) event.preventDefault();
    }}
    onOpenAutoFocus={(event) => {
      if (initial.kind === 'new') {
        event.preventDefault();
        focusNameInput(false);
      } else if (initial.kind === 'overwrite') {
        event.preventDefault();
        panelHeading?.focus();
      }
    }}
    onCloseAutoFocus={(event) => {
      event.preventDefault();
    }}
  >
    <Dialog.Header class="flex-row flex-wrap items-center justify-between gap-2">
      <Dialog.Title
        level={2}
        class={inspected ? 'sr-only' : 'font-display text-xl font-extrabold tracking-tight'}
      >
        {dialogLabel}
      </Dialog.Title>
      {#if inspected}
        <Button variant="secondary" size="sm" onclick={dismiss}>
          <ArrowLeft class="size-4" aria-hidden="true" />
          Back to {copy.plural}
        </Button>
      {/if}
      <Button variant="secondary" size="sm" onclick={finishClose}>Close</Button>
    </Dialog.Header>

    {#if presets.loading}
      <p role="status" class="text-sm text-muted-foreground">Loading presets…</p>
    {/if}
    {#if presets.pending}
      <p role="status" class="text-sm text-muted-foreground">Saving preset change…</p>
    {/if}
    {#if presets.error}
      <Alert.Root variant="destructive" class="gap-2">
        <Alert.Description>{presets.error}</Alert.Description>
        {#if presets.retryable}
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={presets.pending}
              onclick={() => void retry()}
            >
              Retry
            </Button>
          </div>
        {:else if !presets.state}
          <div>
            <Button
              variant="secondary"
              size="sm"
              disabled={presets.loading}
              onclick={() => void presets.refresh()}
            >
              Retry
            </Button>
          </div>
        {/if}
      </Alert.Root>
    {/if}
    {#if message}
      <p role="status" class="text-sm text-muted-foreground">{message}</p>
    {/if}

    {#if !standalone}
      <div class={inspected ? 'hidden' : 'space-y-3'} hidden={!!inspected}>
        {#if presets.state}
          <ul class="m-0 list-none divide-y divide-border p-0" aria-label={`Saved ${copy.plural}`}>
            {#each rows as preset (preset.id)}
              {@const active = selectedId === preset.id}
              {@const isDefault = presets.state?.defaultId === preset.id}
              {@const editingName = panel?.kind === 'rename' && panel.id === preset.id}
              <li
                class={[
                  'flex items-center justify-between gap-3 px-2.5 py-2 first:rounded-t-lg last:rounded-b-lg',
                  active && 'rounded-lg bg-secondary'
                ]}
              >
                {#if editingName}
                  <form
                    id={renameFormId}
                    class="min-w-0 flex-1 space-y-1.5"
                    onsubmit={(event) => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <Input
                      aria-label="Preset title"
                      maxlength={120}
                      required
                      class="bg-card"
                      bind:ref={nameInput}
                      bind:value={name}
                      oninput={() => (validation = '')}
                      onkeydown={cancelName}
                    />
                    {#if validation}
                      <p role="alert" class="text-xs text-destructive">{validation}</p>
                    {/if}
                  </form>
                  <div class="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="submit"
                      form={renameFormId}
                      aria-label="Save name"
                      title="Save name"
                      disabled={busy || !name.trim()}
                    >
                      <Check class="size-4" aria-hidden="true" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Cancel rename"
                      title="Cancel rename"
                      disabled={presets.pending}
                      onclick={dismiss}
                    >
                      <X class="size-4" aria-hidden="true" />
                    </Button>
                  </div>
                {/if}
                <div
                  class={[
                    'flex min-w-0 flex-wrap items-center gap-2 wrap-anywhere',
                    editingName && 'hidden'
                  ]}
                  hidden={editingName}
                >
                  <strong class="font-semibold text-foreground">{preset.title}</strong>
                  {#if active}<Badge variant="default">Selected</Badge>{/if}
                  {#if isDefault}<Badge variant="secondary">Default</Badge>{/if}
                </div>
                <div class={['shrink-0', editingName && 'hidden']} hidden={editingName}>
                  <DropdownMenu.Root
                    open={openMenuId === preset.id}
                    onOpenChange={(next) => {
                      if (next) {
                        suppressMenuFocusRestore = false;
                        openMenuId = preset.id;
                      } else if (openMenuId === preset.id) {
                        openMenuId = null;
                      }
                    }}
                  >
                    <DropdownMenu.Trigger>
                      {#snippet child({ props })}
                        <Button
                          {...props}
                          variant="ghost"
                          size="icon-sm"
                          class="text-muted-foreground hover:text-foreground"
                          aria-label={`Actions for ${preset.title}`}
                          title="Preset actions"
                          bind:ref={
                            () => rowTriggers.get(preset.id) ?? null,
                            (el) => {
                              if (el instanceof HTMLButtonElement) rowTriggers.set(preset.id, el);
                              else rowTriggers.delete(preset.id);
                            }
                          }
                        >
                          <Ellipsis class="size-4" aria-hidden="true" />
                        </Button>
                      {/snippet}
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Content
                      align="end"
                      portalProps={{ disabled: true }}
                      aria-label={`${preset.title} actions`}
                      class="w-auto min-w-44"
                      onCloseAutoFocus={(event) => {
                        if (suppressMenuFocusRestore) {
                          suppressMenuFocusRestore = false;
                          event.preventDefault();
                        }
                      }}
                    >
                      <DropdownMenu.Item
                        onSelect={() =>
                          selectFromMenu(
                            () =>
                              void show(
                                { kind: 'details', id: preset.id },
                                rowTriggers.get(preset.id)
                              )
                          )}
                      >
                        View settings
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        disabled={busy}
                        onSelect={() =>
                          selectFromMenu(() => reviewOverwrite(preset, rowTriggers.get(preset.id)))}
                      >
                        {copy.updateAction}
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        disabled={busy}
                        onSelect={() =>
                          selectFromMenu(
                            () =>
                              void show(
                                { kind: 'rename', id: preset.id },
                                rowTriggers.get(preset.id),
                                preset.title
                              )
                          )}
                      >
                        Rename
                      </DropdownMenu.Item>
                      <DropdownMenu.Item
                        disabled={busy || isDefault}
                        onSelect={() => void change('default', preset.id)}
                      >
                        Set as default
                      </DropdownMenu.Item>
                      <DropdownMenu.Separator />
                      <DropdownMenu.Item
                        variant="destructive"
                        disabled={busy}
                        onSelect={() => void change('remove', preset.id)}
                      >
                        Delete
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Root>
                </div>
              </li>
            {:else}
              <li class="px-2.5 py-3 text-sm text-muted-foreground">{copy.empty}</li>
            {/each}
          </ul>
          <div class="px-1 pt-1">
            <Button
              variant="link"
              size="sm"
              class={['h-auto gap-1.5 px-0', panel?.kind === 'new' && 'hidden']}
              hidden={panel?.kind === 'new'}
              disabled={busy}
              onclick={(event) =>
                void show({ kind: 'new' }, event.currentTarget as HTMLButtonElement)}
            >
              <Plus class="size-3.5" aria-hidden="true" />
              {copy.saveCurrent}
            </Button>
            {#if panel?.kind === 'new'}
              {@render newPresetForm()}
            {/if}
          </div>
        {/if}
      </div>
    {:else if panel?.kind === 'new'}
      {@render newPresetForm()}
    {/if}

    {#if inspected}
      <section aria-label={`Settings for ${inspected.title}`}>
        <Card.Root size="sm">
          <Card.Header>
            <h3
              bind:this={panelHeading}
              tabindex="-1"
              class="font-display text-base font-extrabold tracking-tight outline-none"
            >
              Settings for {inspected.title}
            </h3>
          </Card.Header>
          <Card.Content>
            <dl class="grid grid-cols-[minmax(6rem,1fr)_2fr] gap-x-3 gap-y-1.5 text-sm">
              {#each presetSettings(presetKind, inspected.config, context) as setting (setting.key)}
                <dt class="text-muted-foreground">{setting.label}</dt>
                <dd class="m-0 wrap-anywhere text-foreground">{setting.value}</dd>
              {/each}
            </dl>
          </Card.Content>
        </Card.Root>
      </section>
    {:else if panel?.kind === 'overwrite'}
      <section aria-label={`Overwrite ${panel.preset.title}?`}>
        <Card.Root size="sm">
          <Card.Header>
            <h3
              bind:this={panelHeading}
              tabindex="-1"
              class="font-display text-base font-extrabold tracking-tight outline-none"
            >
              Overwrite {panel.preset.title}?
            </h3>
          </Card.Header>
          <Card.Content>
            {#if changes.length}
              <p class="text-sm text-muted-foreground">{copy.overwriteNote}</p>
              <Table.Root aria-label="Changed settings">
                <Table.Header>
                  <Table.Row>
                    <Table.Head scope="col" class="text-xs text-muted-foreground">
                      Setting
                    </Table.Head>
                    <Table.Head scope="col" class="text-xs text-muted-foreground">
                      Before
                    </Table.Head>
                    <Table.Head scope="col" class="text-xs text-muted-foreground">After</Table.Head>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {#each changes as setting (setting.key)}
                    <Table.Row>
                      <Table.Head
                        scope="row"
                        class="h-auto py-2 font-semibold whitespace-normal wrap-anywhere"
                      >
                        {setting.label}
                      </Table.Head>
                      <Table.Cell class="whitespace-normal wrap-anywhere">
                        {setting.before}
                      </Table.Cell>
                      <Table.Cell class="whitespace-normal wrap-anywhere">
                        {setting.after}
                      </Table.Cell>
                    </Table.Row>
                  {/each}
                </Table.Body>
              </Table.Root>
            {:else}
              <p class="text-sm text-muted-foreground">No settings have changed.</p>
            {/if}
          </Card.Content>
          <Card.Footer class="gap-2">
            <Button size="sm" disabled={busy || !changes.length} onclick={() => void overwrite()}>
              Overwrite
            </Button>
            <Button variant="secondary" size="sm" onclick={dismiss}>Cancel</Button>
          </Card.Footer>
        </Card.Root>
      </section>
    {/if}
  </Dialog.Content>
</Dialog.Root>
