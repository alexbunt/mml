<script lang="ts">
  import { Button } from './components/ui/button/index.js';
  import { Checkbox } from './components/ui/checkbox/index.js';
  import { Label } from './components/ui/label/index.js';
  import { Separator } from './components/ui/separator/index.js';
  import type { ExplorerDisplayConfig } from './explorer';

  type CardSettings = ExplorerDisplayConfig['cardSettings'];
  type NumericSettingKey = 'width' | 'spacing' | 'shelfRows' | 'radius';

  let {
    settings,
    onchange
  }: { settings: CardSettings; onchange: (settings: CardSettings) => void } = $props();

  const id = $props.id();

  const sliders: ReadonlyArray<{
    key: NumericSettingKey;
    slug: string;
    label: string;
    min: number;
    max: number;
    step?: number;
    unit: string;
  }> = [
    { key: 'width', slug: 'width', label: 'Width', min: 100, max: 400, unit: 'px' },
    { key: 'spacing', slug: 'spacing', label: 'Spacing', min: 0, max: 48, unit: 'px' },
    {
      key: 'shelfRows',
      slug: 'shelf-rows',
      label: 'Shelf rows',
      min: 1,
      max: 5,
      step: 1,
      unit: ''
    },
    { key: 'radius', slug: 'radius', label: 'Radius', min: 0, max: 32, unit: 'px' }
  ];
</script>

<div
  class="grid grid-cols-1 items-start gap-1.5 sm:grid-cols-[56px_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-2"
>
  <span
    class="text-[11px] leading-tight font-bold tracking-[0.06em] text-muted-foreground uppercase sm:leading-8"
    aria-hidden="true"
  >
    Cards
  </span>
  <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Card layout">
    {#each ['grid', 'shelf', 'list'] as const as layout (layout)}
      <Button
        variant="secondary"
        size="sm"
        class={[
          'h-[30px] text-[12.5px] font-semibold',
          settings.layout === layout && 'bg-primary/15 text-primary hover:bg-primary/25'
        ]}
        aria-pressed={settings.layout === layout}
        onclick={() => onchange({ ...settings, layout })}
      >
        {layout[0].toUpperCase() + layout.slice(1)}
      </Button>
    {/each}
  </div>
</div>
<Separator />
<div
  class="grid grid-cols-1 items-start gap-1.5 sm:grid-cols-[56px_minmax(0,1fr)] sm:gap-x-3 sm:gap-y-2"
>
  <span
    class="text-[11px] leading-tight font-bold tracking-[0.06em] text-muted-foreground uppercase sm:leading-8"
    aria-hidden="true"
  >
    Artwork
  </span>
  <details class="min-w-0">
    <summary class="min-h-8 cursor-pointer text-[13px] leading-8 text-foreground select-none">
      Artwork · {settings.artwork
        ? `${settings.width}px, ${settings.fit}, ${settings.radius}px radius`
        : 'Hidden'}
      · {settings.spacing}px spacing{settings.layout === 'shelf'
        ? `, ${settings.shelfRows} rows`
        : ''}
    </summary>
    <div class="grid max-w-[320px] gap-2.5 py-2">
      <div class="flex items-center gap-2">
        <Checkbox
          id="{id}-show-artwork"
          checked={settings.artwork}
          onCheckedChange={(checked) => onchange({ ...settings, artwork: Boolean(checked) })}
        />
        <Label
          for="{id}-show-artwork"
          class="cursor-pointer text-[13px] font-normal text-foreground"
        >
          Show artwork
        </Label>
      </div>
      {#each sliders as slider (slider.key)}
        <div class="grid gap-1">
          <div class="flex w-full justify-between text-[13px] font-normal text-foreground">
            <Label for="{id}-{slider.slug}" class="text-[13px] font-normal text-foreground">
              {slider.label}
            </Label>
            <output for="{id}-{slider.slug}" class="text-muted-foreground tabular-nums">
              {settings[slider.key]}{slider.unit}
            </output>
          </div>
          <input
            id="{id}-{slider.slug}"
            type="range"
            min={slider.min}
            max={slider.max}
            step={slider.step}
            value={settings[slider.key]}
            class="h-2 w-full cursor-pointer accent-primary"
            oninput={(event) =>
              onchange({ ...settings, [slider.key]: event.currentTarget.valueAsNumber })}
          />
        </div>
      {/each}
      <div class="flex min-w-0 flex-wrap items-center gap-2" role="group" aria-label="Artwork fit">
        {#each ['cover', 'contain'] as const as fit (fit)}
          <Button
            variant="secondary"
            size="sm"
            class={[
              'h-[30px] text-[12.5px] font-semibold',
              settings.fit === fit && 'bg-primary/15 text-primary hover:bg-primary/25'
            ]}
            aria-pressed={settings.fit === fit}
            onclick={() => onchange({ ...settings, fit })}
          >
            {fit[0].toUpperCase() + fit.slice(1)}
          </Button>
        {/each}
      </div>
    </div>
  </details>
</div>
