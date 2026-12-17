import 'fake-indexeddb/auto';

// Provide navigator.locks for Dexie sync serialization in DOM test environments.
const lockChains = new Map<string, Promise<unknown>>();

function requestLock<T>(name: string, callback: () => Promise<T> | T): Promise<T> {
  const prev = lockChains.get(name) ?? Promise.resolve();
  const run = prev.then(() => callback());
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  const cleanup = tail.finally(() => {
    if (lockChains.get(name) === cleanup) lockChains.delete(name);
  });
  lockChains.set(name, cleanup);
  return run;
}

if (typeof navigator !== 'undefined' && !navigator.locks) {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: requestLock }
  });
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
