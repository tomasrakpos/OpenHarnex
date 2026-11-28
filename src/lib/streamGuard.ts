/**
 * Accidental-refresh guard for in-flight AI streams.
 *
 * While a reply is streaming, closing or refreshing the tab would sever the
 * SSE connection and (before progressive persistence + this guard) lose work.
 * Browsers ignore custom warning text and show their own generic dialog, but
 * only when `preventDefault()` is called inside a `beforeunload` listener —
 * so simply registering/removing the listener is the whole mechanism.
 *
 * `syncBeforeUnloadGuard` is idempotent and driven by the chats store's
 * `streaming` state transitions (subscribes at module scope there).
 */
let beforeUnloadHandler: ((event: BeforeUnloadEvent) => void) | null = null;

export function syncBeforeUnloadGuard(active: boolean): void {
  if (typeof window === "undefined") return;
  if (active) {
    if (beforeUnloadHandler) return;
    beforeUnloadHandler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      // Legacy engines need a non-empty returnValue to show the dialog.
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnloadHandler);
    return;
  }
  if (beforeUnloadHandler) {
    window.removeEventListener("beforeunload", beforeUnloadHandler);
    beforeUnloadHandler = null;
  }
}

/** Test hook: is the guard currently registered on `window`? */
export function isBeforeUnloadGuardActive(): boolean {
  return beforeUnloadHandler !== null;
}
