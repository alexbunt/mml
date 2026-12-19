<script lang="ts">
  import { onMount } from 'svelte';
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

<h3>{entry.title}</h3>
{#if loading}
  <p role="status">Loading notes…</p>
{:else if loaded}
  <form
    class="grid gap-5"
    onsubmit={(event) => {
      event.preventDefault();
      void save();
    }}
  >
    <label>
      Private notes<textarea
        bind:value={notes}
        maxlength="20000"
        rows="4"
        readonly={saving || conflict || library.retryableWrite}></textarea>
    </label>
    {#if conflict}
      <p>Confirmed notes:</p>
      <textarea aria-label="Confirmed notes" value={confirmed} readonly rows="4"></textarea>
      <p>Copy your draft before starting a new edit.</p>
      <button type="button" class="secondary" onclick={() => navigator.clipboard.writeText(notes)}>
        Copy draft
      </button>
      <button
        type="button"
        class="secondary"
        disabled={!confirmedLoaded}
        onclick={() => {
          notes = confirmed;
          version = confirmedVersion;
          conflict = false;
          error = '';
        }}
      >
        Start new edit
      </button>
    {:else}
      <button type="submit" class="primary" disabled={saving || library.retryableWrite}>
        Save notes
      </button>
    {/if}
  </form>
{/if}
{#if error}<p role="alert">{error}</p>{/if}
{#if !loading && !loaded}
  <button type="button" class="secondary" onclick={() => void load()}>Retry</button>
{:else if conflict && !confirmedLoaded && !loading}
  <button type="button" class="secondary" onclick={() => void load(true)}>Retry read</button>
{:else if retryDraft && library.retryableWrite}
  <button type="button" class="secondary" disabled={saving} onclick={() => void save(true)}>
    Retry
  </button>
{/if}
{#if status}<p role="status">{status}</p>{/if}
<button type="button" class="link" disabled={saving || loading} onclick={close}>Back</button>
