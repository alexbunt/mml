<script lang="ts">
  import { ChevronDown, ChevronRight } from '@lucide/svelte';
  import type { ExplorerField } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    fields,
    preferences
  }: { fields: readonly ExplorerField[]; preferences: ExplorerFieldPreferences } = $props();
  let open = $state(false);
  let search = $state('');
  const enabled = $derived(fields.filter((field) => preferences.isEnabled(field)).length);
  const groups = $derived.by(() => {
    const term = search.trim().toLowerCase();
    const matching = fields.filter((field) =>
      `${field.label} ${field.id}`.toLowerCase().includes(term)
    );
    return [
      {
        label: 'Catalog',
        fields: matching.filter(
          (field) =>
            field.id.startsWith('catalog.') || field.id === 'title' || field.id === 'format'
        )
      },
      {
        label: 'Tracking',
        fields: matching.filter(
          (field) =>
            field.id.startsWith('tracking.') ||
            ['status', 'priority', 'rating', 'favourite', 'tag', 'recent'].includes(field.id)
        )
      },
      {
        label: 'Derived',
        fields: matching.filter(
          (field) =>
            field.id === 'tracked' ||
            (!field.id.startsWith('catalog.') &&
              !field.id.startsWith('tracking.') &&
              ![
                'title',
                'format',
                'status',
                'priority',
                'rating',
                'favourite',
                'tag',
                'recent'
              ].includes(field.id))
        )
      }
    ];
  });
</script>

<div class="fields-wrap">
  <div class="summary-bar">
    <button type="button" class="chip-btn" aria-expanded={open} onclick={() => (open = !open)}>
      {#if open}<ChevronDown size={14} aria-hidden="true" />{:else}<ChevronRight
          size={14}
          aria-hidden="true"
        />{/if}Configure fields
    </button>
    <span class="summary-meta">{enabled} / {fields.length} enabled</span>
    {#if open}
      <button type="button" class="chip-btn push-end" onclick={() => preferences.reset()}>
        Reset fields
      </button>
    {/if}
  </div>
  {#if open}
    <section class="fields" aria-label="Explorer fields">
      <p class="note">Field availability affects all Explorers, including filters and sorting.</p>
      {#if preferences.pending}<p role="status">Saving field preferences…</p>{/if}
      {#if preferences.error}
        <p role="alert">
          {preferences.error}
          <button type="button" class="chip-btn" onclick={() => preferences.retry()}>Retry</button>
        </p>
      {/if}
      <label class="field-search">
        <span class="sr-only">Search fields</span>
        <input type="search" placeholder="Search fields" bind:value={search} />
      </label>
      {#each groups as group (group.label)}
        {#if group.fields.length}
          <fieldset>
            <legend>{group.label}</legend>
            <div class="choices">
              {#each group.fields as field (field.id)}
                <label>
                  <input
                    type="checkbox"
                    checked={preferences.isEnabled(field)}
                    disabled={field.id === 'title' || field.id === 'tracked'}
                    onchange={(event) =>
                      preferences.setEnabled(field.id, event.currentTarget.checked)}
                  />
                  {field.label}{#if field.id === 'title' || field.id === 'tracked'}
                    (always on){/if}
                </label>
              {/each}
            </div>
          </fieldset>
        {/if}
      {/each}
    </section>
  {/if}
</div>

<style>
  .fields-wrap {
    min-width: 0;
  }
  .summary-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .summary-meta {
    font-size: 13px;
    color: var(--muted);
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
  .push-end {
    margin-left: auto;
  }
  .fields {
    margin-top: 10px;
    padding: 10px 12px;
    border: 1px solid var(--line);
    border-radius: 9px;
    background: var(--panel);
  }
  .note {
    margin: 0 0 8px;
    font-size: 12.5px;
    color: var(--muted);
  }
  .field-search {
    display: block;
    max-width: 260px;
  }
  .field-search input {
    min-height: 32px;
    padding: 4px 10px;
    font-size: 13px;
    border-radius: 7px;
  }
  fieldset {
    margin-top: 10px;
    border: 0;
    padding: 0;
  }
  legend {
    font-size: 12px;
    font-weight: 700;
    color: var(--muted);
    margin-bottom: 6px;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 14px;
    font-size: 13px;
  }
  .choices label {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .choices input[type='checkbox'] {
    width: 15px;
    height: 15px;
    flex: none;
  }
  @media (max-width: 640px) {
    .push-end {
      margin-left: 0;
    }
  }
</style>
