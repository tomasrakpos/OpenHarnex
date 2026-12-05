/**
 * Best-effort "do not let the phone drop this stream" while a reply is being written.
 *
 * - A Web Lock: browsers that freeze background pages (Chrome on desktop and Android) leave a page alone while it
 *   holds one, so the connection is not frozen the moment the user switches to another app.
 * - A screen wake lock: the screen auto-locking is the other common way a stream dies, and it is only held while
 *   a reply is actually streaming.
 *
 * Neither is a promise. iOS suspends background pages whatever they hold, which is why an interrupted reply is
 * also resumed on its own when the user comes back (see the chats store). Every call here is optional and fails
 * silently where the API does not exist.
 */
type WakeLockSentinelLike = { release?: () => Promise<void>; addEventListener?: (type: "release", listener: () => void) => void };

export function startStreamKeepAlive(): () => void {
  if (typeof navigator === "undefined" || typeof document === "undefined") return () => undefined;
  let stopped = false;
  let releaseLock: (() => void) | null = null;
  let wake: WakeLockSentinelLike | null = null;

  try {
    const locks = (navigator as Navigator & { locks?: { request: (name: string, callback: () => Promise<void>) => Promise<unknown> } }).locks;
    void locks
      ?.request(
        "openharnex-stream",
        () =>
          new Promise<void>((resolve) => {
            if (stopped) resolve();
            else releaseLock = resolve;
          }),
      )
      .catch(() => undefined);
  } catch {
    // Not available here.
  }

  const acquireWake = async () => {
    try {
      const api = (navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<WakeLockSentinelLike> } }).wakeLock;
      if (!api || stopped || document.visibilityState !== "visible" || wake) return;
      const sentinel = await api.request("screen");
      if (stopped) {
        await sentinel.release?.();
        return;
      }
      wake = sentinel;
      // The browser drops the lock itself when the page is hidden; take it again when the user is back.
      sentinel.addEventListener?.("release", () => {
        if (wake === sentinel) wake = null;
      });
    } catch {
      // Denied (battery saver, permissions policy) or unsupported: carry on without it.
    }
  };
  const onVisible = () => {
    if (document.visibilityState === "visible") void acquireWake();
  };

  void acquireWake();
  document.addEventListener("visibilitychange", onVisible);

  return () => {
    if (stopped) return;
    stopped = true;
    document.removeEventListener("visibilitychange", onVisible);
    releaseLock?.();
    releaseLock = null;
    const held = wake;
    wake = null;
    void held?.release?.().catch(() => undefined);
  };
}
