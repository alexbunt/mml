<script lang="ts">
  import { onMount } from 'svelte';
  import type { Library } from './library.svelte';
  import type { CustomFieldDefinition } from './custom-fields';
  import { currencyAffix } from './iso-currency';
  import { Button } from './components/ui/button/index.js';
  import * as Dialog from './components/ui/dialog/index.js';
  import { Input } from './components/ui/input/index.js';
  import { Label } from './components/ui/label/index.js';
  import { NativeSelect } from './components/ui/native-select/index.js';

  let { library, close }: { library: Pick<Library, 'request' | 'refresh'>; close: () => void } =
    $props();
  type Definition = CustomFieldDefinition & { affectedEntries: number };
  type Kind = CustomFieldDefinition['type'];
  const kinds: [Kind, string][] = [
    ['short-text', 'Short text'],
    ['long-text', 'Long text'],
    ['number', 'Number'],
    ['currency', 'Currency'],
    ['date', 'Date'],
    ['checkbox', 'Checkbox'],
    ['single-choice', 'Single choice'],
    ['multiple-choice', 'Multiple choice']
  ];
  const formats = ['movie', 'series', 'season', 'episode', 'volume', 'chapter', 'issue'];
  let definitions = $state<Definition[]>([]);
  let draft = $state<CustomFieldDefinition | null>(null);
  let creating = $state(false);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let status = $state('');
  let conflict = $state(false);
  let retryBody = $state('');
  let confirmed = $state<Definition | null>(null);
  let reviewed = $state(false);
  let active = true;

  async function read() {
    const response = await library.request('custom-fields');
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || 'Could not load custom fields.');
    return result.definitions as Definition[];
  }
  async function load() {
    loading = true;
    try {
      definitions = await read();
      error = '';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not load custom fields.';
    } finally {
      loading = false;
    }
  }
  onMount(() => {
    void load();
    return () => {
      active = false;
    };
  });
  function newField() {
    creating = true;
    conflict = false;
    error = '';
    status = '';
    confirmed = null;
    reviewed = false;
    draft = {
      id: crypto.randomUUID(),
      label: '',
      type: 'short-text',
      mediaTypes: null,
      version: 0
    };
  }
  function editField(definition: Definition) {
    const { affectedEntries, ...field } = $state.snapshot(definition);
    void affectedEntries;
    draft = field;
    creating = false;
    conflict = false;
    error = '';
    status = '';
    confirmed = null;
    reviewed = false;
  }
  function draftHasOption(id: string) {
    return (
      !!draft &&
      (draft.type === 'single-choice' || draft.type === 'multiple-choice') &&
      draft.options.some((option) => option.id === id)
    );
  }
  function changeType(type: Kind) {
    if (!draft) return;
    const common = {
      id: draft.id,
      label: draft.label,
      mediaTypes: draft.mediaTypes,
      version: draft.version
    };
    if (type === 'currency') draft = { ...common, type, currency: 'USD' };
    else if (type === 'single-choice' || type === 'multiple-choice')
      draft = { ...common, type, options: [] };
    else draft = { ...common, type };
  }
  async function mutate(body: string) {
    busy = true;
    error = '';
    status = 'Saving…';
    let rejected = false;
    try {
      const response = await library.request('custom-fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body
      });
      const result = await response.json();
      if (!response.ok) {
        rejected = response.status < 500;
        if (rejected) retryBody = '';
        if (response.status === 409) {
          conflict = true;
          retryBody = '';
        } else if (response.status >= 500) retryBody = body;
        throw new Error(result.message || 'Could not save custom fields.');
      }
      retryBody = '';
      definitions = await read();
      const operation = JSON.parse(body) as { kind: string; fieldId?: string };
      if (operation.kind === 'create-definition' || operation.kind === 'update-definition') {
        draft = null;
        confirmed = null;
        reviewed = false;
        conflict = false;
      } else if (draft && !creating && !definitions.some((item) => item.id === draft?.id)) {
        conflict = true;
        error = 'This field was deleted. Your draft is preserved.';
      }
      status = 'Saved';
      await library.refresh(false);
    } catch (cause) {
      if (!rejected && !conflict && !retryBody) retryBody = body;
      error = cause instanceof Error ? cause.message : 'Could not save custom fields.';
      status = '';
    } finally {
      if (active) busy = false;
    }
  }
  function save() {
    if (!draft || !draft.label.trim()) {
      error = 'Enter a field name.';
      return;
    }
    if (
      (draft.type === 'single-choice' || draft.type === 'multiple-choice') &&
      draft.options.some((option) => !option.label.trim())
    ) {
      error = 'Enter a name for every option.';
      return;
    }
    const definition = $state.snapshot(draft);
    void mutate(
      JSON.stringify(
        creating
          ? { operationId: crypto.randomUUID(), kind: 'create-definition', definition }
          : {
              operationId: crypto.randomUUID(),
              kind: 'update-definition',
              definition,
              expectedVersion: definition.version
            }
      )
    );
  }
  function remove(definition: Definition) {
    if (
      !confirm(
        `Delete ${definition.label}? This removes values from ${definition.affectedEntries} entries and may break saved Explorer references.`
      )
    )
      return;
    void mutate(
      JSON.stringify({
        operationId: crypto.randomUUID(),
        kind: 'delete-definition',
        fieldId: definition.id,
        expectedVersion: definition.version,
        expectedAffectedEntries: definition.affectedEntries
      })
    );
  }
  function move(index: number, step: number) {
    const fields = definitions.map(({ id, version }) => ({ id, version }));
    const target = index + step;
    if (target < 0 || target >= fields.length) return;
    [fields[index], fields[target]] = [fields[target], fields[index]];
    void mutate(
      JSON.stringify({ operationId: crypto.randomUUID(), kind: 'reorder-definitions', fields })
    );
  }
  async function resolve() {
    busy = true;
    try {
      definitions = await read();
      if (draft && !creating) {
        const current = definitions.find((item) => item.id === draft?.id);
        if (!current) throw new Error('This field was deleted. Your draft is preserved.');
        confirmed = current;
        reviewed = false;
        draft.version = current.version;
      }
      conflict = false;
      error = '';
      status = 'Draft retained. Review it before saving.';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : 'Could not reload fields.';
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root
  open={true}
  onOpenChange={(open) => {
    if (!open && !busy) close();
  }}
>
  <Dialog.Content class="max-h-[90dvh] overflow-y-auto sm:max-w-[650px]">
    <Dialog.Header>
      <Dialog.Title class="font-display text-xl font-extrabold tracking-tight">
        Custom fields
      </Dialog.Title>
      <Dialog.Description>Manage custom fields shared across your library.</Dialog.Description>
    </Dialog.Header>
    {#if loading}<p role="status" class="text-sm text-muted-foreground">Loading custom fields…</p>
    {:else}
      <div class="grid gap-2">
        {#each definitions as definition, index (definition.id)}
          <div class="flex flex-wrap items-center gap-2 rounded-md border border-border p-2.5">
            <span class="grow font-medium">
              {definition.label}
              <span class="text-xs text-muted-foreground">
                ({kinds.find(([kind]) => kind === definition.type)?.[1]})
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy || !!retryBody}
              onclick={() => editField(definition)}
            >
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={`Move ${definition.label} up`}
              disabled={busy || !!retryBody || index === 0}
              onclick={() => move(index, -1)}
            >
              Move up
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              aria-label={`Move ${definition.label} down`}
              disabled={busy || !!retryBody || index === definitions.length - 1}
              onclick={() => move(index, 1)}
            >
              Move down
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              aria-label={`Delete ${definition.label}`}
              disabled={busy || !!retryBody}
              onclick={() => remove(definition)}
            >
              Delete
            </Button>
          </div>
        {/each}
      </div>
      <div>
        <Button type="button" variant="secondary" disabled={busy || !!retryBody} onclick={newField}>
          Add field
        </Button>
      </div>
      {#if draft}
        <form
          class="grid gap-3 rounded-md border border-border p-3.5"
          onsubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <h3 class="font-semibold">{creating ? 'Create field' : 'Edit field'}</h3>
          <fieldset disabled={busy || !!retryBody} class="grid gap-3">
            <Label class="grid gap-1.5 text-sm font-medium text-foreground">
              Field name
              <Input bind:value={draft.label} required />
            </Label>
            <Label class="grid gap-1.5 text-sm font-medium text-foreground">
              Field type
              <NativeSelect
                value={draft.type}
                disabled={!creating}
                onchange={(event) => changeType(event.currentTarget.value as Kind)}
              >
                {#each kinds as [kind, label] (kind)}<option value={kind}>{label}</option>{/each}
              </NativeSelect>
            </Label>
            {#if draft.type === 'currency'}
              <Label class="grid gap-1.5 text-sm font-medium text-foreground">
                Currency
                <NativeSelect bind:value={draft.currency} disabled={!creating}>
                  {#each Intl.supportedValuesOf('currency') as currency (currency)}
                    {@const symbol = currencyAffix(currency).symbol}
                    <option value={currency}>
                      {symbol !== currency ? `${currency} (${symbol})` : currency}
                    </option>
                  {/each}
                </NativeSelect>
              </Label>
            {/if}
            <fieldset class="grid gap-1.5">
              <legend class="mb-1 text-sm font-medium text-foreground">Applicability</legend>
              <label class="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={draft.mediaTypes === null}
                  onchange={(event) => {
                    if (draft) draft.mediaTypes = event.currentTarget.checked ? null : [];
                  }}
                />
                All media types
              </label>
              {#if draft.mediaTypes !== null}
                <div class="flex flex-wrap gap-x-4 gap-y-1.5 pt-1">
                  {#each formats as format (format)}
                    <label class="inline-flex items-center gap-1.5 text-sm capitalize">
                      <input
                        type="checkbox"
                        checked={draft.mediaTypes.includes(format)}
                        onchange={(event) => {
                          if (!draft?.mediaTypes) return;
                          draft.mediaTypes = event.currentTarget.checked
                            ? [...draft.mediaTypes, format]
                            : draft.mediaTypes.filter((item) => item !== format);
                        }}
                      />
                      {format}
                    </label>
                  {/each}
                </div>
              {/if}
            </fieldset>
            {#if draft.type === 'single-choice' || draft.type === 'multiple-choice'}
              <fieldset class="grid gap-2">
                <legend class="mb-1 text-sm font-medium text-foreground">Options</legend>
                {#each draft.options as option, index (option.id)}
                  <div class="flex flex-wrap items-end gap-2">
                    <Label class="grid grow gap-1.5 text-sm font-medium text-foreground">
                      Option name
                      <Input bind:value={option.label} required />
                    </Label>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      aria-label={`Move option ${option.label} up`}
                      disabled={index === 0}
                      onclick={() => {
                        if (
                          draft &&
                          (draft.type === 'single-choice' || draft.type === 'multiple-choice')
                        )
                          [draft.options[index - 1], draft.options[index]] = [
                            draft.options[index],
                            draft.options[index - 1]
                          ];
                      }}
                    >
                      Up
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      aria-label={`Move option ${option.label} down`}
                      disabled={index === draft.options.length - 1}
                      onclick={() => {
                        if (
                          draft &&
                          (draft.type === 'single-choice' || draft.type === 'multiple-choice')
                        )
                          [draft.options[index + 1], draft.options[index]] = [
                            draft.options[index],
                            draft.options[index + 1]
                          ];
                      }}
                    >
                      Down
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      aria-label={`Delete option ${option.label}`}
                      onclick={() => {
                        if (
                          draft &&
                          (draft.type === 'single-choice' || draft.type === 'multiple-choice') &&
                          confirm(
                            `Delete ${option.label}? Saved selections of this option will be removed.`
                          )
                        )
                          draft.options = draft.options.filter((item) => item.id !== option.id);
                      }}
                    >
                      Delete
                    </Button>
                  </div>
                {/each}
                <div>
                  <Button
                    type="button"
                    variant="secondary"
                    onclick={() => {
                      if (
                        draft &&
                        (draft.type === 'single-choice' || draft.type === 'multiple-choice')
                      )
                        draft.options.push({ id: crypto.randomUUID(), label: '' });
                    }}
                  >
                    Add option
                  </Button>
                </div>
              </fieldset>
            {/if}
          </fieldset>
          {#if confirmed}
            <p class="text-sm">Current saved definition: {JSON.stringify(confirmed)}</p>
            {#if (draft.type === 'single-choice' || draft.type === 'multiple-choice') && (confirmed.type === 'single-choice' || confirmed.type === 'multiple-choice')}
              {#each confirmed.options.filter((option) => !draftHasOption(option.id)) as option (option.id)}
                <p class="text-sm">
                  Saving will remove option and its saved selections: {option.label} ({option.id})
                </p>
              {/each}
            {/if}
            <label class="inline-flex items-center gap-2 text-sm">
              <input type="checkbox" bind:checked={reviewed} /> I reviewed the current definition and
              any options this draft removes.
            </label>
          {/if}
          <div class="flex gap-2">
            <Button
              type="submit"
              disabled={busy || conflict || !!retryBody || (!!confirmed && !reviewed)}
            >
              Save field
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy || !!retryBody}
              onclick={() => {
                draft = null;
                confirmed = null;
                reviewed = false;
                conflict = false;
                error = '';
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      {/if}
    {/if}
    {#if error}<p role="alert" class="text-sm text-destructive">
        {error}{conflict ? ' Changes were made elsewhere; your draft is preserved.' : ''}
      </p>{/if}
    {#if !loading && error && !definitions.length && !draft}
      <div>
        <Button type="button" variant="secondary" onclick={() => void load()}>Retry read</Button>
      </div>
    {/if}
    {#if retryBody}
      <div>
        <Button
          type="button"
          variant="secondary"
          disabled={busy}
          onclick={() => void mutate(retryBody)}
        >
          Retry
        </Button>
      </div>
    {/if}
    {#if conflict}
      <div>
        <Button type="button" variant="secondary" disabled={busy} onclick={() => void resolve()}>
          Reload and review draft
        </Button>
      </div>
    {/if}
    {#if status}<p role="status" class="text-sm text-muted-foreground">{status}</p>{/if}
  </Dialog.Content>
</Dialog.Root>
