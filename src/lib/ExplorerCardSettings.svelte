<script lang="ts">
  import type { ExplorerDisplayConfig } from './explorer';

  type CardSettings = ExplorerDisplayConfig['cardSettings'];

  let {
    settings,
    onchange
  }: { settings: CardSettings; onchange: (settings: CardSettings) => void } = $props();
</script>

<div class="filter-section">
  <span class="section-label" aria-hidden="true">Cards</span>
  <div class="quick-bar" role="group" aria-label="Card layout">
    {#each ['grid', 'shelf', 'list'] as layout (layout)}
      <button
        type="button"
        class={['chip-btn', { selected: settings.layout === layout }]}
        aria-pressed={settings.layout === layout}
        onclick={() => onchange({ ...settings, layout: layout as CardSettings['layout'] })}
      >
        {layout[0].toUpperCase() + layout.slice(1)}
      </button>
    {/each}
  </div>
</div>

<div class="filter-section">
  <span class="section-label" aria-hidden="true">Artwork</span>
  <details>
    <summary>
      Artwork · {settings.artwork
        ? `${settings.width}px, ${settings.fit}, ${settings.radius}px radius`
        : 'Hidden'}
      · {settings.spacing}px spacing{settings.layout === 'shelf'
        ? `, ${settings.shelfRows} rows`
        : ''}
    </summary>
    <div class="controls">
      <label class="check">
        <input
          type="checkbox"
          checked={settings.artwork}
          onchange={(event) => onchange({ ...settings, artwork: event.currentTarget.checked })}
        />
        Show artwork
      </label>
      <label>
        <span>Width <output>{settings.width}px</output></span>
        <input type="range" aria-label="Width" min="100" max="400" value={settings.width} oninput={(event) => onchange({ ...settings, width: event.currentTarget.valueAsNumber })} />
      </label>
      <label>
        <span>Spacing <output>{settings.spacing}px</output></span>
        <input type="range" aria-label="Spacing" min="0" max="48" value={settings.spacing} oninput={(event) => onchange({ ...settings, spacing: event.currentTarget.valueAsNumber })} />
      </label>
      <label>
        <span>Shelf rows <output>{settings.shelfRows}</output></span>
        <input type="range" aria-label="Shelf rows" min="1" max="5" step="1" value={settings.shelfRows} oninput={(event) => onchange({ ...settings, shelfRows: event.currentTarget.valueAsNumber })} />
      </label>
      <label>
        <span>Radius <output>{settings.radius}px</output></span>
        <input type="range" aria-label="Radius" min="0" max="32" value={settings.radius} oninput={(event) => onchange({ ...settings, radius: event.currentTarget.valueAsNumber })} />
      </label>
      <div class="quick-bar" role="group" aria-label="Artwork fit">
        {#each ['cover', 'contain'] as fit (fit)}
          <button
            type="button"
            class={['chip-btn', { selected: settings.fit === fit }]}
            aria-pressed={settings.fit === fit}
            onclick={() => onchange({ ...settings, fit: fit as CardSettings['fit'] })}
          >
            {fit[0].toUpperCase() + fit.slice(1)}
          </button>
        {/each}
      </div>
    </div>
  </details>
</div>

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
  .chip-btn.selected {
    color: var(--accent);
    background: #b4befe16;
  }
  summary {
    min-height: 32px;
    cursor: pointer;
    color: var(--text);
    font-size: 13px;
    line-height: 32px;
  }
  .controls {
    display: grid;
    gap: 10px;
    max-width: 320px;
    padding: 8px 0;
  }
  .controls label:not(.check) {
    display: grid;
    gap: 4px;
    font-size: 13px;
  }
  .controls label span {
    display: flex;
    justify-content: space-between;
  }
  .check {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13px;
  }
  input[type='range'] {
    width: 100%;
  }
  @media (max-width: 640px) {
    .filter-section {
      grid-template-columns: minmax(0, 1fr);
      gap: 6px;
    }
    .section-label {
      line-height: 1.2;
    }
  }
</style>
