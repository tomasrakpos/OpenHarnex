// Pure canvas-fit helpers (unit-tested; no DOM).

import type { Breakpoint } from "../engine/types";

/**
 * Effective frame width for a breakpoint. Honours the document's custom
 * tablet/mobile maxima while keeping the cascade sane:
 *   mobile = min(390, mobileMax)
 *   tablet = clamp(mobileMax + 1 … 768, capped by tabletMax)
 *   base   = max(tabletMax + 1, 1280)
 */
export function deviceWidth(
  settings: { tabletMax: number; mobileMax: number },
  bp: Breakpoint,
): number {
  if (bp === "mobile") return Math.min(390, settings.mobileMax);
  if (bp === "tablet") return Math.max(settings.mobileMax + 1, Math.min(768, settings.tabletMax));
  return Math.max(settings.tabletMax + 1, 1280);
}

/** Canvas padding around the frame (smaller on phones). */
export function canvasPad(width: number): number {
  return width > 0 && width < 640 ? 12 : 32;
}

/** Zoom that fits a `frameW`-wide frame into a `width`-wide canvas (25%–100%). */
export function fitZoom(width: number, frameW: number): number {
  const available = width - canvasPad(width) * 2;
  return Math.max(0.25, Math.min(1, available / Math.max(1, frameW)));
}
