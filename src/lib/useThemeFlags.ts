import * as React from "react";

/**
 * What a glass surface needs to know about the page: whether it is dark (`<html class="dark">`) and whether
 * the device was judged too weak for glass (`<html data-perf-tier="low">` / `.low-end-device`, set by
 * `performanceTier` and App). One shared observer serves every component that asks.
 */
export interface ThemeFlags {
  dark: boolean;
  lowPerf: boolean;
}

const listeners = new Set<() => void>();
let observer: MutationObserver | null = null;

/** "<dark><lowPerf>" as two digits, a plain string so useSyncExternalStore can compare it cheaply. */
function read(): string {
  if (typeof document === "undefined") return "00";
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  const lowPerf = root.dataset.perfTier === "low" || root.classList.contains("low-end-device");
  return `${dark ? 1 : 0}${lowPerf ? 1 : 0}`;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!observer && typeof MutationObserver !== "undefined" && typeof document !== "undefined") {
    observer = new MutationObserver(() => {
      for (const notify of listeners) notify();
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-perf-tier"] });
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      observer?.disconnect();
      observer = null;
    }
  };
}

export function useThemeFlags(): ThemeFlags {
  const key = React.useSyncExternalStore(subscribe, read, () => "00");
  return React.useMemo(() => ({ dark: key[0] === "1", lowPerf: key[1] === "1" }), [key]);
}
