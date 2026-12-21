/**
 * Device capability gate.
 *
 * The app has signature WebGL surfaces (the halftone backdrop, the glass
 * intro) and a spring/keyframe menu system. On flagship devices they are a
 * feature; on entry-level phones under a slow network they are the difference
 * between "usable" and "frozen". This module is the single switch:
 *
 *  - `isLowEndDevice()` — true on weak hardware (≤4 cores or ≤2 GB RAM), on a
 *    data-saver / 2g / 3g connection, or under `prefers-reduced-motion`.
 *  - iOS Safari does not expose `deviceMemory`, so missing memory is treated
 *    as "capable" (an iPhone reports 6+ cores and keeps the full experience);
 *    explicit fast hardware keeps `false` too.
 *
 * The value is memoized per page load — a device does not become weaker
 * mid-session, and re-reading matchMedia/navigator per frame is waste.
 */
let cachedLowEnd: boolean | null = null;

export function isLowEndDevice(): boolean {
  if (cachedLowEnd !== null) return cachedLowEnd;
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    cachedLowEnd = false;
    return cachedLowEnd;
  }
  try {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      cachedLowEnd = true;
      return cachedLowEnd;
    }
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { saveData?: boolean; effectiveType?: string };
    };
    const conn = nav.connection;
    if (conn?.saveData) {
      cachedLowEnd = true;
      return cachedLowEnd;
    }
    const effectiveType = conn?.effectiveType;
    if (effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g") {
      cachedLowEnd = true;
      return cachedLowEnd;
    }
    const cores = typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 8;
    const memory = nav.deviceMemory;
    const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent ?? "");

    // Phase 10: Weak mobile hardware (< 4 GB RAM or < 4 CPU cores)
    if (
      isMobile &&
      ((typeof memory === "number" && memory > 0 && memory < 4) || (cores > 0 && cores < 4))
    ) {
      cachedLowEnd = true;
      return cachedLowEnd;
    }

    // 4-core desktops/laptops are the everyday norm (incl. the Electron shell),
    // not low-end hardware — only ≤3 reported cores count as weak here. The
    // stricter mobile rule above already covers genuinely weak phones.
    if (cores > 0 && cores < 4) {
      cachedLowEnd = true;
      return cachedLowEnd;
    }
    if (typeof memory === "number" && memory > 0 && memory <= 2) {
      cachedLowEnd = true;
      return cachedLowEnd;
    }
    cachedLowEnd = false;
    return cachedLowEnd;
  } catch {
    cachedLowEnd = false;
    return cachedLowEnd;
  }
}

/** Test hook: reset the memo so suites can stub different environments. */
export function resetLowEndDeviceCacheForTests(): void {
  cachedLowEnd = null;
}
