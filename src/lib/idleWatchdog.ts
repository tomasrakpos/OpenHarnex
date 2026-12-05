/**
 * "No bytes for N ms" watchdog for a streaming response.
 *
 * Time the page spends in the background does not count. A phone can freeze or throttle a hidden page and its
 * network connection; when the user comes back the clock used to have run out and a perfectly healthy stream was
 * aborted with "the stream stalled". The clock restarts when the page becomes visible.
 *
 * After a LONG absence the restart is shorter (`returnGraceMs`): the phone may have killed the connection without
 * telling anyone, and the read would then hang until the full period ran out. A live connection delivers what it
 * buffered within moments of the page coming back, so a short window is plenty, and recovery starts sooner.
 */

/** Away at least this long and the connection may be dead without anyone knowing. */
const LONG_ABSENCE_MS = 5_000;
/**
 * How long a stream may be silent. Models that think before they write can be quiet for a minute or more without
 * anything being wrong, and a provider bills for the attempt either way, so aborting them early only wastes it.
 */
export const STREAM_IDLE_MS = 150_000;

export interface IdleWatchdog {
  /** Call on every received chunk. Cheap: it only records the time. */
  reset(): void;
  stop(): void;
}

type VisibilityTarget = {
  visibilityState: string;
  addEventListener: (type: "visibilitychange", listener: () => void) => void;
  removeEventListener: (type: "visibilitychange", listener: () => void) => void;
};

export function createIdleWatchdog(
  ms: number,
  onTimeout: () => void,
  doc: VisibilityTarget | undefined = typeof document !== "undefined" ? (document as unknown as VisibilityTarget) : undefined,
  returnGraceMs = 25_000,
): IdleWatchdog {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastActivity = Date.now();
  let hiddenAt: number | null = null;
  let stopped = false;

  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = (delay: number) => {
    clear();
    timer = setTimeout(check, Math.max(25, delay));
  };
  function check() {
    if (stopped) return;
    if (doc && doc.visibilityState === "hidden") {
      // Hidden: whatever is (not) arriving is the browser's doing, not the server's. Look again later.
      schedule(ms);
      return;
    }
    const idle = Date.now() - lastActivity;
    if (idle >= ms) {
      stopped = true;
      clear();
      doc?.removeEventListener("visibilitychange", onVisibility);
      onTimeout();
      return;
    }
    schedule(ms - idle);
  }
  function onVisibility() {
    if (stopped || !doc) return;
    if (doc.visibilityState === "hidden") {
      hiddenAt ??= Date.now();
      return;
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    const now = Date.now();
    // Back after a long absence: a short window; after a glance away: the full period again.
    const grace = away >= LONG_ABSENCE_MS ? Math.min(ms, returnGraceMs) : ms;
    lastActivity = now - (ms - grace);
    schedule(grace);
  }

  doc?.addEventListener("visibilitychange", onVisibility);
  schedule(ms);

  return {
    reset() {
      lastActivity = Date.now();
    },
    stop() {
      stopped = true;
      clear();
      doc?.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
