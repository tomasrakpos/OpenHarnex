// Pure canvas-fit helpers (unit-tested; no DOM).

/** Canvas padding around the frame (smaller on phones). */
export function canvasPad(width: number): number {
  return width > 0 && width < 640 ? 12 : 32;
}

/** Zoom that fits a `frameW`-wide frame into a `width`-wide canvas (25%–100%). */
export function fitZoom(width: number, frameW: number): number {
  const available = width - canvasPad(width) * 2;
  return Math.max(0.25, Math.min(1, available / Math.max(1, frameW)));
}
