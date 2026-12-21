<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from './components/ui/button/index.js';
  import { Textarea } from './components/ui/textarea/index.js';
  import { Label } from './components/ui/label/index.js';
  import * as Alert from './components/ui/alert/index.js';
  import type { Library } from './library.svelte';
  import type { CatalogEntry } from './catalog';

  let {
    library,
    entry,
    close,
    onBusy
  }: {
    library: Pick<Library, 'readNotes' | 'saveNotes' | 'retryNotes' | 'retryableWrite'>;
    entry: CatalogEntry;
    close: () => void;
    onBusy: (busy: boolean) => void;
  } = $props();

  let notes = $state('');
  let version = $state(0);
  let loading = $state(true);
  let saving = $state(false);
  let loaded = $state(false);
  let error = $state('');
  let status = $state('');
  let conflict = $state(false);
  let confirmed = $state('');
  let confirmedVersion = $state(0);
  let confirmedLoaded = $state(false);
  let retryDraft = $state(false);
  let readGeneration = 0;
  let active = true;

  async function load(preserveDraft = false) {
    const generation = ++readGeneration;
    loading = true;
    onBusy(true);
    try {
      const result = await library.readNotes(entry.id);
      if (!active || generation !== readGeneration) return;
      if (preserveDraft) {
        confirmed = result.notes;
        confirmedVersion = result.version;
        confirmedLoaded = true;
      } else {
        notes = result.notes;
        version = result.version;
      }
      loaded = true;
      error = '';
    } catch (cause) {
      if (active && generation === readGeneration)
        error = cause instanceof Error ? cause.message : 'Could not load notes.';
    } finally {
      if (active && generation === readGeneration) {
        loading = false;
        onBusy(false);
      }
    }
  }

  onMount(() => {
    void load();
    return () => {
      active = false;
      ++readGeneration;
    };
  });

  async function save(retry = false) {
    saving = true;
    onBusy(true);
    error = '';
    status = '';
    try {
      const result = retry
        ? await library.retryNotes(entry.id, notes, version)
        : await library.saveNotes(entry.id, notes, version);
      if (!active) return;
      retryDraft = false;
      notes = result.notes;
      version = result.version;
      status = 'Notes saved';
    } catch (cause) {
      if (!active) return;
      error = cause instanceof Error ? cause.message : 'Could not save notes.';
      if (!retry) retryDraft = library.retryableWrite;
      if (cause && typeof cause === 'object' && 'status' in cause && cause.status === 409) {
        conflict = true;
        await load(true);
        if (!error) error = 'Notes changed elsewhere. Your draft is preserved below.';
      }
    } finally {
      if (active) {
        saving = false;
        onBusy(false);
      }
    }
  }
</script>

<div class="grid gap-4">
  <h3 class="text-base font-bold text-foreground">{entry.title}</h3>
  {#if loading}
    <p role="status" class="text-sm text-muted-foreground">Loading notes…</p>
  {:else if loaded}
    <form
      class="grid gap-4"
      onsubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Label class="grid gap-1.5 text-sm font-medium text-foreground">
        Private notes
        <Textarea
          bind:value={notes}
          maxlength={20000}
          rows={4}
          readonly={saving || conflict || library.retryableWrite}
        />
      </Label>
      {#if conflict}
        <p class="text-sm font-medium text-foreground">Confirmed notes:</p>
        <Textarea aria-label="Confirmed notes" value={confirmed} readonly rows={4} />
        <p class="text-sm text-muted-foreground">Copy your draft before starting a new edit.</p>
        <div class="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onclick={() => navigator.clipboard.writeText(notes)}>
            Copy draft
          </Button>
          <Button
            variant="secondary"
            disabled={!confirmedLoaded}
            onclick={() => {
              notes = confirmed;
              version = confirmedVersion;
              conflict = false;
              error = '';
            }}
          >
            Start new edit
          </Button>
        </div>
      {:else}
        <Button type="submit" disabled={saving || library.retryableWrite}>Save notes</Button>
      {/if}
    </form>
  {/if}
  {#if error}
    <Alert.Root variant="destructive">
      <Alert.Description>{error}</Alert.Description>
    </Alert.Root>
  {/if}
  {#if !loading && !loaded}
    <div>
      <Button variant="secondary" onclick={() => void load()}>Retry</Button>
    </div>
  {:else if conflict && !confirmedLoaded && !loading}
    <div>
      <Button variant="secondary" onclick={() => void load(true)}>Retry read</Button>
    </div>
  {:else if retryDraft && library.retryableWrite}
    <div>
      <Button variant="secondary" disabled={saving} onclick={() => void save(true)}>Retry</Button>
    </div>
  {/if}
  {#if status}
    <p role="status" class="text-sm text-muted-foreground">{status}</p>
  {/if}
  <Button
    variant="link"
    class="h-auto justify-self-start px-0"
    disabled={saving || loading}
    onclick={close}
  >
    Back
  </Button>
</div>
