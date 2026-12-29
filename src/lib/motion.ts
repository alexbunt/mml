import { cubicOut } from 'svelte/easing';
import { slide, type SlideParams } from 'svelte/transition';

export const CHIP_ENTER_DURATION = 280;
export const CHIP_SMOLDER_DURATION = 340;

const SMOLDER_ASH = [
  { frac: 0.9, top: 0.45, delay: 0, dx: 4, dy: -8, size: 2, color: '#fab387', ember: true },
  { frac: 0.82, top: 0.7, delay: 12, dx: -3, dy: -9, size: 2, color: '#585b70', ember: false },
  { frac: 0.68, top: 0.28, delay: 6, dx: 3, dy: -8, size: 1.5, color: '#6c7086', ember: false },
  { frac: 0.54, top: 0.62, delay: 18, dx: -3, dy: -10, size: 2, color: '#45475a', ember: false },
  { frac: 0.44, top: 0.34, delay: 10, dx: 2, dy: -8, size: 1.5, color: '#eba0ac', ember: true },
  { frac: 0.3, top: 0.72, delay: 22, dx: -3, dy: -9, size: 2, color: '#585b70', ember: false },
  { frac: 0.18, top: 0.4, delay: 8, dx: 3, dy: -8, size: 1.5, color: '#6c7086', ember: false },
  { frac: 0.08, top: 0.64, delay: 16, dx: -3, dy: -7, size: 1.5, color: '#45475a', ember: false }
] as const;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

/** Measures parent chip box and fits an SVG rect path to its border & border-radius. */
export function measurePillOutline(svg: SVGSVGElement) {
  const parent = svg.parentElement;
  const rect = svg.querySelector('rect');
  if (!parent || !rect) return;
  const w = Math.max(2, parent.offsetWidth);
  const h = Math.max(2, parent.offsetHeight);
  const computedRadius =
    typeof getComputedStyle === 'function'
      ? Number.parseFloat(getComputedStyle(parent).borderTopLeftRadius)
      : Number.NaN;
  const r = Number.isFinite(computedRadius)
    ? Math.min((h - 1) / 2, Math.max(0, computedRadius - 0.5))
    : (h - 1) / 2;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.style.width = `${w}px`;
  svg.style.height = `${h}px`;
  rect.setAttribute('width', String(w - 1));
  rect.setAttribute('height', String(h - 1));
  rect.setAttribute('rx', String(r));
  rect.setAttribute('ry', String(r));
}

export function clearSmolderState(node: HTMLElement) {
  node.removeAttribute('data-burning');
  node.style.removeProperty('--tag-slot-width');
  node.style.removeProperty('--tag-slot-flex');
  node.style.removeProperty('--burn-x');
  node.style.removeProperty('--burn-y');
  node.querySelector('.tag-burn-fx')?.remove();
}

function createSmolderOverlay(
  originX: number,
  originY: number,
  width: number,
  height: number,
  radius: string
): HTMLElement {
  const fx = document.createElement('span');
  fx.className = 'tag-burn-fx';
  fx.setAttribute('aria-hidden', 'true');

  const flare = document.createElement('span');
  flare.className = 'tag-burn-flare';
  fx.appendChild(flare);

  const smolder = document.createElement('span');
  smolder.className = 'tag-burn-smolder';
  smolder.style.borderRadius = radius;
  fx.appendChild(smolder);

  for (const speck of SMOLDER_ASH) {
    const dot = document.createElement('span');
    dot.className = speck.ember ? 'tag-burn-spark tag-burn-ember' : 'tag-burn-spark';
    dot.style.left = `${speck.delay === 0 ? originX : Math.max(2, width * speck.frac)}px`;
    dot.style.top = `${speck.delay === 0 ? originY : Math.max(2, height * speck.top)}px`;
    dot.style.width = `${speck.size}px`;
    dot.style.height = `${speck.size}px`;
    dot.style.backgroundColor = speck.color;
    dot.style.setProperty('--spark-dx', `${speck.dx}px`);
    dot.style.setProperty('--spark-dy', `${speck.dy}px`);
    dot.style.animationDelay = `${speck.delay}ms`;
    fx.appendChild(dot);
  }

  return fx;
}

/** Out transition that smolders a chip slot to ash simultaneously and collapses its gap. */
export function chipSmolderOut(
  node: Element,
  {
    gap = 6,
    origin,
    defaultRightInset = 11,
    radius = '9999px'
  }: {
    gap?: number;
    origin?: { x: number; y: number };
    defaultRightInset?: number;
    radius?: string;
  } = {}
) {
  if (prefersReducedMotion()) {
    return { duration: 0 };
  }
  const rect = node.getBoundingClientRect();
  const width = rect.width;
  if (width <= 0) {
    return { duration: 0 };
  }
  const computedGap =
    typeof getComputedStyle === 'function' && node.parentElement
      ? Number.parseFloat(getComputedStyle(node.parentElement).columnGap)
      : Number.NaN;
  const effectiveGap = Number.isFinite(computedGap) ? computedGap : gap;

  if (node instanceof HTMLElement) {
    const originX = origin
      ? Math.min(width, Math.max(0, origin.x))
      : Math.max(0, width - defaultRightInset);
    const originY = origin
      ? Math.min(rect.height, Math.max(0, origin.y))
      : Math.max(0, rect.height / 2);

    clearSmolderState(node);
    node.style.setProperty('--tag-slot-width', `${width}px`);
    node.style.setProperty('--tag-slot-flex', 'none');
    node.style.setProperty('--burn-x', `${originX}px`);
    node.style.setProperty('--burn-y', `${originY}px`);
    node.setAttribute('data-burning', '');
    node.appendChild(createSmolderOverlay(originX, originY, width, rect.height, radius));
  }

  return {
    duration: CHIP_SMOLDER_DURATION,
    css: (_t: number, u: number) => {
      const collapse = u <= 0.42 ? 0 : cubicOut((u - 0.42) / 0.58);
      return `max-width: ${(1 - collapse) * width}px; margin-right: ${-collapse * effectiveGap}px;`;
    }
  };
}

/** Smooth slide transition that automatically respects prefers-reduced-motion. */
export function safeSlide(node: Element, params: SlideParams = {}) {
  if (prefersReducedMotion()) return { duration: 0 };
  return slide(node, { duration: 180, easing: cubicOut, ...params });
}

export type ResultSnapshot = {
  layoutKey: string;
  rowIds: Set<string>;
  rects: Map<string, { left: number; top: number; width: number; height: number }>;
  ghosts: Array<{
    id: string;
    left: number;
    top: number;
    width: number;
    height: number;
    isRow: boolean;
    borderRadius: string;
  }>;
};

/** Captures visible `[data-result-id]` rects and clones for items disappearing in the next result set. */
export function snapshotResultPositions(
  viewport: HTMLElement | undefined,
  layoutKey: string,
  prevRowIds: Set<string>,
  nextRowIds: Set<string>
): ResultSnapshot | null {
  if (!viewport || prefersReducedMotion()) return null;
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return null;

  const rects = new Map<string, { left: number; top: number; width: number; height: number }>();
  const ghosts: ResultSnapshot['ghosts'] = [];
  const scrollLeft = viewport.scrollLeft;
  const scrollTop = viewport.scrollTop;

  for (const el of viewport.querySelectorAll<HTMLElement>('[data-result-id]')) {
    const id = el.dataset.resultId;
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    // Skip offscreen virtualized overscan items.
    if (
      rect.bottom < vpRect.top - 40 ||
      rect.top > vpRect.bottom + 40 ||
      rect.right < vpRect.left - 40 ||
      rect.left > vpRect.right + 40
    ) {
      continue;
    }
    const left = rect.left - vpRect.left + scrollLeft;
    const top = rect.top - vpRect.top + scrollTop;
    rects.set(id, { left, top, width: rect.width, height: rect.height });

    if (!nextRowIds.has(id) && ghosts.length < 12) {
      const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
      const borderRadius =
        el.tagName === 'TR'
          ? '0px'
          : style?.borderRadius && style.borderRadius !== '0px'
            ? style.borderRadius
            : '10px';
      ghosts.push({
        id,
        left,
        top,
        width: rect.width,
        height: rect.height,
        isRow: el.tagName === 'TR',
        borderRadius
      });
    }
  }

  return { layoutKey, rowIds: new Set(prevRowIds), rects, ghosts };
}

/** Plays FLIP rearrange, enter fade, and disappearing ghost fade inside a virtualized viewport. */
export function playResultTransition(
  viewport: HTMLElement | undefined,
  snapshot: ResultSnapshot | null,
  currentLayoutKey: string
) {
  if (!viewport || !snapshot || snapshot.layoutKey !== currentLayoutKey || prefersReducedMotion()) {
    return;
  }
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return;
  const scrollLeft = viewport.scrollLeft;
  const scrollTop = viewport.scrollTop;

  // 1. Fade out disappearing slots using lightweight non-text visual silhouettes.
  if (snapshot.ghosts.length) {
    let layer = viewport.querySelector<HTMLElement>(':scope > [data-result-ghosts]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-result-ghosts', '');
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('inert', '');
      layer.style.position = 'absolute';
      layer.style.inset = '0';
      layer.style.pointerEvents = 'none';
      layer.style.overflow = 'visible';
      layer.style.zIndex = '5';
      viewport.appendChild(layer);
    }
    for (const ghost of snapshot.ghosts) {
      const host = document.createElement('div');
      host.setAttribute('aria-hidden', 'true');
      host.style.position = 'absolute';
      host.style.left = `${ghost.left}px`;
      host.style.top = `${ghost.top}px`;
      host.style.width = `${ghost.width}px`;
      host.style.height = `${ghost.height}px`;
      host.style.borderRadius = ghost.borderRadius;
      host.style.pointerEvents = 'none';
      host.style.background = ghost.isRow
        ? 'color-mix(in srgb, var(--secondary) 45%, transparent)'
        : 'color-mix(in srgb, var(--card) 75%, transparent)';
      host.style.border = ghost.isRow
        ? '0'
        : '1px solid color-mix(in srgb, var(--border) 70%, transparent)';
      if (ghost.isRow) {
        host.style.borderBottom = '1px solid color-mix(in srgb, var(--border) 60%, transparent)';
      }
      layer.appendChild(host);
      const anim = host.animate(
        ghost.isRow
          ? [
              { opacity: 0.65, transform: 'translate3d(0, 0, 0)' },
              { opacity: 0, transform: 'translate3d(0, -4px, 0)' }
            ]
          : [
              { opacity: 0.7, transform: 'scale(1)' },
              { opacity: 0, transform: 'scale(0.955)' }
            ],
        { duration: 150, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
      );
      const cleanup = () => {
        host.remove();
        if (layer && layer.childElementCount === 0) layer.remove();
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }

  // 2. FLIP rearranged items & subtly fade in newly appearing items.
  let enteredIndex = 0;
  for (const el of viewport.querySelectorAll<HTMLElement>('[data-result-id]')) {
    const id = el.dataset.resultId;
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      rect.bottom < vpRect.top - 40 ||
      rect.top > vpRect.bottom + 40 ||
      rect.right < vpRect.left - 40 ||
      rect.left > vpRect.right + 40
    ) {
      continue;
    }

    const prev = snapshot.rects.get(id);
    const isRow = el.tagName === 'TR';
    if (prev) {
      const nextLeft = rect.left - vpRect.left + scrollLeft;
      const nextTop = rect.top - vpRect.top + scrollTop;
      const dx = prev.left - nextLeft;
      const dy = prev.top - nextTop;
      if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && Math.hypot(dx, dy) < 900) {
        // Use independent `translate` so it composes cleanly on top of virtualizer `transform: translateY(...)`.
        el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], {
          duration: 215,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
        });
      }
    } else if (!snapshot.rowIds.has(id)) {
      const delay = Math.min(enteredIndex * (isRow ? 10 : 14), isRow ? 70 : 98);
      enteredIndex += 1;
      el.animate(
        isRow
          ? [
              { opacity: 0, translate: '0px 5px' },
              { opacity: 1, translate: '0px 0px' }
            ]
          : [
              { opacity: 0, translate: '0px 6px', scale: '0.975' },
              { opacity: 1, translate: '0px 0px', scale: '1' }
            ],
        {
          duration: isRow ? 165 : 190,
          delay,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards'
        }
      );
    }
  }
}

export type TableColumnSnapshot = {
  ids: Set<string>;
  rects: Map<string, { left: number; width: number }>;
  ghosts: Array<{ left: number; top: number; width: number; height: number }>;
};

const COLUMN_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Captures visible table column header positions before a column add, remove, or reorder. */
export function snapshotTableColumns(
  viewport: HTMLElement | undefined,
  prevIds: readonly string[],
  nextIds: readonly string[]
): TableColumnSnapshot | null {
  if (!viewport || prefersReducedMotion()) return null;
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return null;

  const rects = new Map<string, { left: number; width: number }>();
  const ghosts: TableColumnSnapshot['ghosts'] = [];
  const nextSet = new Set(nextIds);
  const scrollLeft = viewport.scrollLeft;
  const scrollTop = viewport.scrollTop;

  const firstThead = viewport.querySelector('thead');
  if (!firstThead) return null;
  const tableEl = firstThead.closest('table');
  const tableRect = tableEl?.getBoundingClientRect();

  for (const th of firstThead.querySelectorAll<HTMLElement>('th[data-col-id]')) {
    const id = th.dataset.colId;
    if (!id) continue;
    const rect = th.getBoundingClientRect();
    if (rect.width <= 0) continue;
    const left = rect.left - vpRect.left + scrollLeft;
    rects.set(id, { left, width: rect.width });

    if (!nextSet.has(id) && ghosts.length < 6) {
      const top = rect.top - vpRect.top + scrollTop;
      const height = Math.min(
        vpRect.height,
        tableRect ? Math.max(rect.height, tableRect.bottom - rect.top) : vpRect.height
      );
      ghosts.push({ left, top, width: rect.width, height });
    }
  }

  return { ids: new Set(prevIds), rects, ghosts };
}

/** Plays a quick horizontal FLIP for moved/shifted columns, fade-in for added, and fade-out for hidden. */
export function playTableColumnTransition(
  viewport: HTMLElement | undefined,
  snapshot: TableColumnSnapshot | null
) {
  if (!viewport || !snapshot || prefersReducedMotion()) return;
  const vpRect = viewport.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return;
  const scrollLeft = viewport.scrollLeft;

  if (snapshot.ghosts.length) {
    let layer = viewport.querySelector<HTMLElement>(':scope > [data-col-ghosts]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-col-ghosts', '');
      layer.setAttribute('aria-hidden', 'true');
      layer.setAttribute('inert', '');
      layer.style.position = 'absolute';
      layer.style.inset = '0';
      layer.style.pointerEvents = 'none';
      layer.style.overflow = 'visible';
      layer.style.zIndex = '4';
      viewport.appendChild(layer);
    }
    for (const ghost of snapshot.ghosts) {
      const strip = document.createElement('div');
      strip.setAttribute('aria-hidden', 'true');
      strip.style.position = 'absolute';
      strip.style.left = `${ghost.left}px`;
      strip.style.top = `${ghost.top}px`;
      strip.style.width = `${ghost.width}px`;
      strip.style.height = `${ghost.height}px`;
      strip.style.pointerEvents = 'none';
      strip.style.transformOrigin = 'left center';
      strip.style.background = 'color-mix(in srgb, var(--secondary) 55%, transparent)';
      strip.style.borderLeft = '1px solid color-mix(in srgb, var(--border) 60%, transparent)';
      strip.style.borderRight = '1px solid color-mix(in srgb, var(--border) 60%, transparent)';
      layer.appendChild(strip);
      if (typeof strip.animate !== 'function') {
        strip.remove();
        continue;
      }
      const anim = strip.animate(
        [
          { opacity: 0.55, transform: 'scaleX(1)' },
          { opacity: 0, transform: 'scaleX(0.92)' }
        ],
        { duration: 130, easing: COLUMN_EASING, fill: 'forwards' }
      );
      const cleanup = () => {
        strip.remove();
        if (layer && layer.childElementCount === 0) layer.remove();
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }

  const firstThead = viewport.querySelector('thead');
  if (!firstThead) return;

  const deltas = new Map<string, number>();
  const added = new Set<string>();
  for (const th of firstThead.querySelectorAll<HTMLElement>('th[data-col-id]')) {
    const id = th.dataset.colId;
    if (!id) continue;
    const rect = th.getBoundingClientRect();
    if (rect.width <= 0) continue;
    const prev = snapshot.rects.get(id);
    if (prev) {
      const nextLeft = rect.left - vpRect.left + scrollLeft;
      const dx = prev.left - nextLeft;
      if (Math.abs(dx) > 1 && Math.abs(dx) < 1200) deltas.set(id, dx);
    } else if (!snapshot.ids.has(id)) {
      added.add(id);
    }
  }

  if (!deltas.size && !added.size) return;

  for (const cell of viewport.querySelectorAll<HTMLElement>('th[data-col-id], td[data-field-id]')) {
    if (typeof cell.animate !== 'function') continue;
    const id = cell.dataset.colId ?? cell.dataset.fieldId;
    if (!id) continue;
    const dx = deltas.get(id);
    if (dx !== undefined) {
      cell.animate([{ translate: `${dx}px 0px` }, { translate: '0px 0px' }], {
        duration: 175,
        easing: COLUMN_EASING
      });
    } else if (added.has(id)) {
      cell.animate(
        [
          { opacity: 0, translate: '8px 0px' },
          { opacity: 1, translate: '0px 0px' }
        ],
        { duration: 155, easing: COLUMN_EASING }
      );
    }
  }
}

/**
 * Svelte attachment that glides a background thumb element behind the active item
 * inside a segmented control or tab list without animating on initial mount.
 */
export function slidingThumb(activeSelector: string, key: unknown) {
  return (container: HTMLElement) => {
    void key;
    const thumb = container.querySelector<HTMLElement>('[data-seg-thumb]');
    if (!thumb) return;

    let cancelled = false;
    const update = (animate: boolean) => {
      if (cancelled) return;
      const target = container.querySelector<HTMLElement>(activeSelector);
      if (!target || target.offsetWidth <= 0 || target.offsetHeight <= 0) {
        thumb.style.opacity = '0';
        return;
      }
      const nextWidth = `${target.offsetWidth}px`;
      const nextHeight = `${target.offsetHeight}px`;
      const nextTransform = `translate3d(${target.offsetLeft}px, ${target.offsetTop}px, 0)`;
      if (
        thumb.style.width === nextWidth &&
        thumb.style.height === nextHeight &&
        thumb.style.transform === nextTransform &&
        thumb.style.opacity === '1'
      ) {
        return;
      }
      if (!animate || prefersReducedMotion()) {
        thumb.style.transition = 'none';
      } else {
        thumb.style.transition = '';
      }
      thumb.style.width = nextWidth;
      thumb.style.height = nextHeight;
      thumb.style.transform = nextTransform;
      thumb.style.opacity = '1';
      if (!animate) {
        // Commit initial position before enabling transitions on subsequent changes.
        void thumb.offsetWidth;
        thumb.style.transition = '';
      }
    };

    const initialized = container.dataset.thumbReady === '1';
    update(initialized);
    // Re-sync after child component effects (e.g. bits-ui Tabs data-state) settle.
    queueMicrotask(() => update(initialized));
    container.dataset.thumbReady = '1';

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelled = true;
      };
    }
    let lastWidth = container.clientWidth;
    let lastHeight = container.clientHeight;
    const observer = new ResizeObserver(() => {
      // Ignore ResizeObserver's immediate initial callback so active transitions aren't snapped.
      if (container.clientWidth === lastWidth && container.clientHeight === lastHeight) return;
      lastWidth = container.clientWidth;
      lastHeight = container.clientHeight;
      update(false);
    });
    observer.observe(container);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  };
}
