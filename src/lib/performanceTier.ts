/**
 * Adaptive performance tier (spec 5).
 *
 * High tier is the DEFAULT and the promise: on capable devices (iPhones,
 * Macs, strong desktops) every blur, glow, transparency and animation stays
 * exactly as designed — this module must never downgrade them.
 *
 * Low tier is granted ONLY when the runtime evidence says the device is
 * struggling:
 *   1. detectable weak hardware up front (same gate as `isLowEndDevice`), or
 *   2. an FPS sample over the first ~3 seconds after mount averages < 30fps
 *      (or > 60% of frames exceed 34ms), or
 *   3. battery < 20% and not charging (Chromium only), or
 *   4. `prefers-reduced-motion`.
 *
 * Once Low, `<html data-perf-tier="low">` is set and CSS strips expensive
 * effects (backdrop-filter, heavy shadows, infinite shimmer). The decision is
 * per page load and sticky: a device doesn't recover mid-session.
 */

export type PerformanceTier = "high" | "low";

const FPS_SAMPLE_MS = 3000;
const FPS_DROP_THRESHOLD = 30; // average fps below this → low tier
const FRAME_LONG_MS = 34; // one frame budget blown by >2×
const LONG_FRAME_FRACTION = 0.6;

let tier: PerformanceTier | null = null;
let sampling = false;

function applyTier(next: PerformanceTier): PerformanceTier {
  tier = next;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.perfTier = next;
  }
  return next;
}

function hardwareIsWeak(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  try {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return true;
    const nav = navigator as Navigator & {
      deviceMemory?: number;
      connection?: { saveData?: boolean; effectiveType?: string };
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    const conn = nav.connection;
    if (conn?.saveData) return true;
    const effectiveType = conn?.effectiveType;
    if (effectiveType === "slow-2g" || effectiveType === "2g" || effectiveType === "3g") return true;
    const cores = typeof nav.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 8;
    // 4-core machines are the norm for a desktop app — not weak hardware.
    if (cores > 0 && cores < 4) return true;
    const memory = nav.deviceMemory;
    if (typeof memory === "number" && memory > 0 && memory <= 2) return true;
    return false;
  } catch {
    return false;
  }
}

export function getPerformanceTier(): PerformanceTier {
  if (tier !== null) return tier;
  return applyTier(hardwareIsWeak() ? "low" : "high");
}

/**
 * Start the adaptive measurement. Call once after mount. Resolves with the
 * final tier; upgrades high→low when the FPS sample or battery says so.
 */
export function initPerformanceTier(): void {
  if (typeof window === "undefined" || sampling || tier !== null) {
    if (tier === null) applyTier("high");
    if (tier !== null) return;
    return;
  }
  sampling = true;

  if (hardwareIsWeak()) {
    applyTier("low");
    return;
  }
  applyTier("high"); // optimistic default — never downgrade without evidence

  // Battery check (Chromium only, fire-and-forget)
  try {
    const nav = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number; charging: boolean }>;
    };
    void nav.getBattery?.().then((battery) => {
      if (!battery.charging && battery.level > 0 && battery.level < 0.2) {
        applyTier("low");
      }
    }).catch(() => undefined);
  } catch {
    /* no battery API */
  }

  // FPS sampling over the first seconds after mount
  const start = performance.now();
  let frames = 0;
  let longFrames = 0;
  let last = start;
  const tick = (now: number) => {
    const delta = now - last;
    last = now;
    frames += 1;
    if (delta > FRAME_LONG_MS) longFrames += 1;
    if (now - start < FPS_SAMPLE_MS) {
      window.requestAnimationFrame(tick);
      return;
    }
    const seconds = (now - start) / 1000;
    const avgFps = frames / Math.max(seconds, 0.001);
    const longFraction = frames > 0 ? longFrames / frames : 0;
    if (avgFps < FPS_DROP_THRESHOLD || longFraction > LONG_FRAME_FRACTION) {
      applyTier("low");
    }
    sampling = false;
  };
  window.requestAnimationFrame(tick);
}

/** Test hook. */
export function resetPerformanceTierForTests(): void {
  tier = null;
  sampling = false;
  if (typeof document !== "undefined") delete document.documentElement.dataset.perfTier;
}
