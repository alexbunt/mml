// jsdom does not calculate layout; give virtualized views a measurable viewport.
if (typeof HTMLElement !== 'undefined') {
  const width = 800;
  const height = 600;

  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => width },
    clientHeight: { configurable: true, get: () => height },
    offsetWidth: { configurable: true, get: () => width },
    offsetHeight: { configurable: true, get: () => height }
  });

  Element.prototype.getBoundingClientRect = () => DOMRect.fromRect({ width, height });

  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
  }
  if (!Element.prototype.setPointerCapture) {
    Element.prototype.setPointerCapture = () => {};
  }
  if (!Element.prototype.releasePointerCapture) {
    Element.prototype.releasePointerCapture = () => {};
  }
  if (!Element.prototype.getAnimations) {
    Element.prototype.getAnimations = () => [];
  }
  if (!Element.prototype.animate) {
    Element.prototype.animate = ((
      _keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions
    ) => {
      const duration = typeof options === 'number' ? options : Number(options?.duration ?? 0);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let resolveFinished: (() => void) | undefined;
      const finished = new Promise<void>((resolve) => {
        resolveFinished = resolve;
      });
      const anim = {
        currentTime: 0,
        playState: 'running' as AnimationPlayState,
        finished,
        onfinish: null as ((event?: Event) => void) | null,
        oncancel: null as ((event?: Event) => void) | null,
        cancel: () => {
          if (timer !== undefined) clearTimeout(timer);
          timer = undefined;
          anim.playState = 'idle';
          anim.oncancel?.();
        },
        finish: () => {
          if (timer !== undefined) clearTimeout(timer);
          timer = undefined;
          if (anim.playState === 'finished') return;
          anim.currentTime = duration;
          anim.playState = 'finished';
          resolveFinished?.();
          anim.onfinish?.();
        },
        pause: () => {
          anim.playState = 'paused';
        },
        play: () => {
          anim.playState = 'running';
        },
        reverse: () => {},
        addEventListener: () => {},
        removeEventListener: () => {}
      };
      if (duration <= 0) {
        queueMicrotask(() => anim.finish());
      } else {
        timer = setTimeout(() => anim.finish(), duration);
      }
      return anim;
    }) as unknown as typeof Element.prototype.animate;
  }

  class TestResizeObserver implements ResizeObserver {
    private observed = new Set<Element>();

    constructor(private callback: ResizeObserverCallback) {}

    observe(target: Element) {
      this.observed.add(target);
      queueMicrotask(() => {
        if (!this.observed.has(target)) return;
        const contentRect = target.getBoundingClientRect();
        const size = { inlineSize: contentRect.width, blockSize: contentRect.height };
        this.callback(
          [
            {
              target,
              contentRect,
              borderBoxSize: [size],
              contentBoxSize: [size],
              devicePixelContentBoxSize: [size]
            }
          ],
          this
        );
      });
    }

    unobserve(target: Element) {
      this.observed.delete(target);
    }

    disconnect() {
      this.observed.clear();
    }
  }

  globalThis.ResizeObserver = TestResizeObserver;
}

if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: query.includes('dark'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false
      }) as MediaQueryList;
  }

  if (typeof globalThis.PointerEvent === 'undefined') {
    class TestPointerEvent extends MouseEvent {
      readonly pointerId: number;
      readonly width: number;
      readonly height: number;
      readonly pressure: number;
      readonly pointerType: string;
      readonly isPrimary: boolean;

      constructor(type: string, params: PointerEventInit = {}) {
        super(type, params);
        this.pointerId = params.pointerId ?? 0;
        this.width = params.width ?? 0;
        this.height = params.height ?? 0;
        this.pressure = params.pressure ?? 0;
        this.pointerType = params.pointerType ?? 'mouse';
        this.isPrimary = params.isPrimary ?? true;
      }
    }
    globalThis.PointerEvent = TestPointerEvent as unknown as typeof PointerEvent;
  }
}

// Ensure HTMLDialogElement has working showModal/close with open attribute & close event.
if (typeof HTMLDialogElement !== 'undefined') {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      if (!this.hasAttribute('open')) return;
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  }
}
