<script lang="ts">
  import type { ExplorerField } from './explorer';
  import type { ExplorerFieldPreferences } from './explorer-field-preferences.svelte';

  let {
    fields,
    preferences
  }: { fields: readonly ExplorerField[]; preferences: ExplorerFieldPreferences } = $props();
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

<section class="fields" aria-label="Explorer fields">
  <div class="heading">
    <strong>Fields</strong>
    <span>{enabled} / {fields.length} enabled</span>
    <button type="button" onclick={() => preferences.reset()}>Reset fields</button>
  </div>
  <p>Field availability affects all Explorers, including filters and sorting.</p>
  {#if preferences.pending}<p role="status">Saving field preferences…</p>{/if}
  {#if preferences.error}
    <p role="alert">
      {preferences.error} <button type="button" onclick={() => preferences.retry()}>Retry</button>
    </p>
  {/if}
  <label>Search fields <input type="search" bind:value={search} /></label>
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
                onchange={(event) => preferences.setEnabled(field.id, event.currentTarget.checked)}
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

<style>
  .fields {
    margin-bottom: 1rem;
    padding: 1rem;
    border: 1px solid var(--surface1);
    border-radius: 0.5rem;
  }
  .heading {
    display: flex;
    align-items: center;
    gap: 1rem;
    flex-wrap: wrap;
  }
  p {
    margin: 0.5rem 0;
  }
  fieldset {
    margin-top: 0.75rem;
    border: 0;
    padding: 0;
  }
  legend {
    font-weight: 600;
  }
  .choices {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
  }
  .choices label {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
  }
  .choices input[type='checkbox'] {
    width: 1rem;
    height: 1rem;
    flex: none;
  }
</style>
