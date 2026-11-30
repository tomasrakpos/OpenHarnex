/**
 * Shared SortMenu open/close motion physics.
 *
 * Reproduces the exact frame-verified Liquid-Glass SortMenu choreography
 * across every menu in OpenHarnex without altering any menu's colors,
 * dimensions, borders, or radii:
 *
 * - Open (300ms):
 *   - Vertical axis (`progH`): 210ms on `cubic-bezier(0.22, 1, 0.36, 1)` (expands faster)
 *   - Horizontal axis (`progW`): 300ms on `cubic-bezier(0.22, 1, 0.36, 1)` (glides smoothly)
 *   - Shell opacity: 65ms `easeOut` (solidifies immediately on launch)
 *   - Trigger fade/shrink: 75ms..100ms (`1 -> 0`, `scale 1 -> 0.85`)
 *   - Inner content: `scale 0.6 -> 1` (295ms), `opacity 0 -> 1` (210ms @ +25ms),
 *     `blur 10px -> 0px` (240ms @ +20ms)
 *
 * - Close (180ms):
 *   - Horizontal axis (`progW`): 180ms on `cubic-bezier(0.32, 0, 0.15, 1)`
 *   - Vertical axis (`progH`): 155ms @ +20ms on `cubic-bezier(0.32, 0, 0.15, 1)`
 *   - Shell opacity: stays solid through 115ms, then fades `1 -> 0` over 65ms
 *   - Inner content: `scale 1 -> 0.6` (170ms), `opacity 1 -> 0` (85ms),
 *     `blur 0px -> 9px` (95ms)
 *   - Trigger return: appears @ +85ms (`opacity 0 -> 1` in 85ms, `scale 0.85 -> 1` in 100ms)
 */

export const SORT_OPEN_EASE: readonly [number, number, number, number] = [0.22, 1, 0.36, 1];
export const SORT_CLOSE_EASE: readonly [number, number, number, number] = [0.32, 0, 0.15, 1];
export const SORT_CONTENT_FADE_EASE: readonly [number, number, number, number] = [0.22, 0.9, 0.32, 1];
export const SORT_CONTENT_BLUR_EASE: readonly [number, number, number, number] = [0.25, 0.85, 0.35, 1];

export const SORT_OPEN_MS = 300;
export const SORT_CLOSE_MS = 180;

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** Fast allocation-free CSS `cubic-bezier(x1, y1, x2, y2)` solver. */
export function cubicBezier(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number,
): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x1 === y1 && x2 === y2) return x;

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;

  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  const sampleCurveX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleDerivX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const sampleCurveY = (t: number) => ((ay * t + by) * t + cy) * t;

  let t = x;
  for (let i = 0; i < 6; i++) {
    const err = sampleCurveX(t) - x;
    if (Math.abs(err) < 1e-6) return sampleCurveY(t);
    const d = sampleDerivX(t);
    if (Math.abs(d) < 1e-6) break;
    t -= err / d;
  }

  let lo = 0;
  let hi = 1;
  t = x;
  for (let i = 0; i < 10; i++) {
    const cur = sampleCurveX(t);
    if (Math.abs(cur - x) < 1e-6) break;
    if (x > cur) lo = t;
    else hi = t;
    t = 0.5 * (lo + hi);
  }
  return sampleCurveY(clamp01(t));
}

function easeOutQuad(t: number): number {
  const c = clamp01(t);
  return 1 - (1 - c) * (1 - c);
}

function easeInQuad(t: number): number {
  const c = clamp01(t);
  return c * c;
}

function openEase(t: number): number {
  return cubicBezier(0.22, 1, 0.36, 1, clamp01(t));
}

function closeEase(t: number): number {
  return cubicBezier(0.32, 0, 0.15, 1, clamp01(t));
}

export interface SortMenuFrameSample {
  /** Horizontal expansion progress (0 = closed trigger width, 1 = full menu width) */
  progW: number;
  /** Vertical expansion progress (0 = closed trigger height, 1 = full menu height) */
  progH: number;
  /** Outer menu card opacity (0..1) */
  shellOpacity: number;
  /** Inner fixed-size content scale (0.6..1) */
  contentScale: number;
  /** Inner content opacity (0..1) */
  contentOpacity: number;
  /** Inner content Gaussian blur radius in px (0..10) */
  contentBlurPx: number;
  /** Closed trigger button/icon opacity (0..1) */
  triggerOpacity: number;
  /** Closed trigger icon scale (0.85..1) */
  triggerScale: number;
}

const SHARED_SAMPLE: SortMenuFrameSample = {
  progW: 0,
  progH: 0,
  shellOpacity: 0,
  contentScale: 0.6,
  contentOpacity: 0,
  contentBlurPx: 10,
  triggerOpacity: 1,
  triggerScale: 1,
};

/**
 * Evaluates the exact SortMenu open choreography at `elapsedMs` (`0 .. 300`).
 * Mutates and returns a shared singleton to keep 120fps rAF loops allocation-free.
 */
export function sampleSortMenuOpen(elapsedMs: number): SortMenuFrameSample {
  const t = Math.max(0, Math.min(SORT_OPEN_MS, elapsedMs));

  SHARED_SAMPLE.progW = openEase(t / 300);
  SHARED_SAMPLE.progH = openEase(t / 210);
  SHARED_SAMPLE.shellOpacity = easeOutQuad(t / 65);
  SHARED_SAMPLE.contentScale = 0.6 + 0.4 * openEase(t / 295);
  SHARED_SAMPLE.contentOpacity =
    t <= 25 ? 0 : cubicBezier(0.22, 0.9, 0.32, 1, clamp01((t - 25) / 210));
  SHARED_SAMPLE.contentBlurPx =
    t <= 20
      ? 10
      : 10 * (1 - cubicBezier(0.25, 0.85, 0.35, 1, clamp01((t - 20) / 240)));
  SHARED_SAMPLE.triggerOpacity = 1 - easeOutQuad(t / 75);
  SHARED_SAMPLE.triggerScale = 1 - 0.15 * easeOutQuad(t / 100);

  return SHARED_SAMPLE;
}

/**
 * Evaluates the exact SortMenu close choreography at `elapsedMs` (`0 .. 180`).
 * Mutates and returns a shared singleton to keep 120fps rAF loops allocation-free.
 */
export function sampleSortMenuClose(elapsedMs: number): SortMenuFrameSample {
  const t = Math.max(0, Math.min(SORT_CLOSE_MS, elapsedMs));

  SHARED_SAMPLE.progW = 1 - closeEase(t / 180);
  SHARED_SAMPLE.progH = t <= 20 ? 1 : 1 - closeEase((t - 20) / 155);
  SHARED_SAMPLE.shellOpacity = t <= 115 ? 1 : 1 - easeOutQuad((t - 115) / 65);
  SHARED_SAMPLE.contentScale = 1 - 0.4 * closeEase(t / 170);
  SHARED_SAMPLE.contentOpacity = 1 - easeOutQuad(t / 85);
  SHARED_SAMPLE.contentBlurPx = 9 * easeInQuad(t / 95);
  SHARED_SAMPLE.triggerOpacity = t <= 85 ? 0 : easeOutQuad((t - 85) / 85);
  SHARED_SAMPLE.triggerScale = t <= 80 ? 0.85 : 0.85 + 0.15 * openEase((t - 80) / 100);

  return SHARED_SAMPLE;
}
