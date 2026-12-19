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
