/**
 * The numbers behind the liquid tab bar: the glass pill with a jelly bubble the owner picked
 * (the "blacksy" bottom nav). They are taken from that nav's own code, so the bubble moves the
 * same way here:
 *
 *   - the bubble follows its tab on a spring (stiffness 200, damping 14): it overshoots and wobbles back;
 *   - on the way it stretches: wider by |velocity| / 1400 (at most +55 %) and flatter by
 *     |velocity| / 2800 (at most -28 %);
 *   - pressing the bar inflates the bubble to 1.14x on a quicker spring (500 / 18);
 *   - choosing a tab lights the bubble for 1.1 s (peak at 22 %) and the chosen icon bounces for 0.55 s;
 *   - dragging starts after 6 px and the bubble may overshoot either end of the bar by 4 px.
 *
 * Pure functions and constants only, so the feel can be pinned by tests without a browser.
 *
 * The glow and the icon bounce are played by the browser's own animation engine (Web Animations), not computed in
 * script for every frame: the helpers at the end of this file turn the numbers above into the keyframes it plays.
 */

/** Position of the bubble: bouncy on purpose. */
export const BUBBLE_SPRING = { stiffness: 200, damping: 14, mass: 1 } as const;
/**
 * Size of the bubble when it moves between tabs of different widths. Steadier than the position, so
 * the bubble never pops wider than the bar while it travels.
 */
export const BUBBLE_SIZE_SPRING = { stiffness: 260, damping: 22, mass: 1 } as const;
/** Pressing the bar. */
export const PRESS_SPRING = { stiffness: 500, damping: 18 } as const;
export const PRESS_SCALE = 1.14;

export const STRETCH_DIVISOR = 1400;
export const STRETCH_MAX = 0.55;
export const SQUASH_DIVISOR = 2800;
export const SQUASH_MAX = 0.28;
/**
 * The reference bubble is 46px wide, so +55 % is at most +25px. Our bubbles can be 100px+ (a tab with a word in
 * it); the same percentage there would be a blob, so what the bubble may add in width is capped in pixels.
 * 46px bubbles are untouched by the cap.
 */
export const STRETCH_MAX_PX = 36;
/** Same idea for the press: a 1.14x swell is +6px on the reference bubble, so wide bubbles swell by 8px at most. */
export const PRESS_MAX_GROW_PX = 8;

/** Pointer travel (px) before a press on the bubble turns into a drag. */
export const DRAG_THRESHOLD_PX = 6;
/** How far (px) the dragged bubble may leave either end of the bar. */
export const DRAG_GIVE_PX = 4;

/** The chosen icon squashes, pops and settles. */
export const ICON_BOUNCE = {
  keyframes: { scale: [1, 0.88, 1.05, 1], y: [0, 1.5, -1, 0] },
  options: { duration: 0.55, ease: [0.22, 1, 0.36, 1] as [number, number, number, number], times: [0, 0.3, 0.65, 1] },
};

/** The light that runs over the bubble after a choice: 0 -> 1 at 22 % -> 0. */
export const GLOW_PULSE = {
  options: { duration: 1.1, times: [0, 0.22, 1], ease: "easeOut" as const },
};

/** Wider while it moves fast (velocity in px per second, any sign; width in px of the bubble, if known). */
export function stretchX(velocity: number, width?: number): number {
  const relative = Math.min(Math.abs(velocity) / STRETCH_DIVISOR, STRETCH_MAX);
  if (width === undefined || !(width > 0)) return 1 + relative;
  return 1 + Math.min(relative, STRETCH_MAX_PX / width);
}

/** Width factor of the press swell (`press` runs 1 -> PRESS_SCALE). */
export function pressX(press: number, width: number): number {
  const grow = press - 1;
  if (grow <= 0) return press;
  return 1 + Math.min(grow, PRESS_MAX_GROW_PX / Math.max(width, 1));
}

export interface BubbleSpanInput {
  /** Left edge and width of the bubble before stretching (the spring values), in px inside the bar. */
  left: number;
  width: number;
  /** stretchX(velocity, width) and the press spring (1 -> PRESS_SCALE). */
  stretch: number;
  press: number;
  /** Width of the bar; 0 when unknown (then nothing is held back). */
  barWidth: number;
}

/**
 * Where the bubble really is: its centre follows the spring, the stretch and press widen it around that centre,
 * and the bar holds it back. A spring overshoots by ~17 % of its trip, which on a 320px bar would throw the
 * bubble 30px out of the pill at either end; here it may stick out by DRAG_GIVE_PX and squashes against the
 * edge instead, like jelly against a wall.
 */
export function bubbleSpan({ left, width, stretch, press, barWidth }: BubbleSpanInput): { left: number; width: number } {
  const centre = left + width / 2;
  const visual = width * stretch * pressX(press, width);
  let from = centre - visual / 2;
  let to = centre + visual / 2;
  if (barWidth > 0) {
    from = Math.max(from, -DRAG_GIVE_PX);
    to = Math.min(to, barWidth + DRAG_GIVE_PX);
    if (to - from < 1) from = to - 1;
  }
  return { left: from, width: to - from };
}

/** Flatter while it moves fast. */
export function squashY(velocity: number): number {
  return 1 - Math.min(Math.abs(velocity) / SQUASH_DIVISOR, SQUASH_MAX);
}

/** Trim float noise so the CSS strings stay short and stable (21 not 21.000000000000004). */
function n(value: number, digits: number): number {
  return +value.toFixed(digits);
}

/** Outer halo plus inner light of the bubble for a glow level g in [0, 1]. */
export function glowShadow(g: number): string {
  return (
    `0 0 ${n(10 + 22 * g, 2)}px ${n(2 + 4 * g, 2)}px rgba(255,255,255,${n(0.75 * g, 3)}), ` +
    `inset 0 0 ${n(14 * g, 2)}px rgba(255,255,255,${n(0.9 * g, 3)})`
  );
}

export function glowOpacity(g: number): number {
  return n(0.4 + 0.6 * g, 3);
}

export function glowBackground(g: number): string {
  return `radial-gradient(60% 70% at 50% 40%, rgba(255,255,255,${n(0.55 * g, 3)}), transparent 70%)`;
}

export interface TabSpan {
  left: number;
  width: number;
  disabled?: boolean;
}

/**
 * The tab under local x (px from the left edge of the bar). A point in a gap, or over a disabled tab,
 * gives the nearest enabled tab; -1 when nothing can be chosen.
 */
export function tabIndexAt(x: number, spans: readonly TabSpan[]): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!;
    if (span.disabled) continue;
    const right = span.left + span.width;
    if (x >= span.left && x <= right) return i;
    const distance = x < span.left ? span.left - x : x - right;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Where the left edge of a dragged bubble may go: the bar, plus a little give at both ends. */
export function clampBubbleLeft(left: number, barWidth: number, bubbleWidth: number, give = DRAG_GIVE_PX): number {
  const max = Math.max(-give, barWidth - bubbleWidth + give);
  return Math.min(Math.max(left, -give), max);
}

// ── keyframes for the browser's animation engine ────────────────────────────────────────────────────────

/** A CSS cubic-bezier easing as a function of progress (0..1): the curve the browser and framer both use. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (progress: number) => number {
  if (x1 === y1 && x2 === y2) return (p) => p;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (progress) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    let t = progress;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - progress;
      if (Math.abs(error) < 1e-7) return sampleY(t);
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let low = 0;
    let high = 1;
    t = progress;
    for (let i = 0; i < 40 && low < high; i += 1) {
      const x = sampleX(t);
      if (Math.abs(x - progress) < 1e-7) break;
      if (progress > x) low = t;
      else high = t;
      t = (high + low) / 2;
    }
    return sampleY(t);
  };
}

/** CSS `ease-out`, the easing of both legs of the glow pulse. */
export const GLOW_EASE = [0, 0, 0.58, 1] as const;
const glowEase = cubicBezier(...GLOW_EASE);
const cssEase = (curve: readonly number[]) => `cubic-bezier(${curve.join(", ")})`;

export const GLOW_MS = GLOW_PULSE.options.duration * 1000;
export const BOUNCE_MS = ICON_BOUNCE.options.duration * 1000;

/**
 * How lit the bubble is (0..1) at `progress` (0..1) of a pulse that started at level `from`: up to 1 at 22 %, then
 * back down to 0, each leg easing out. Starting from the current level is what lets a second choice, made while the
 * first is still glowing, carry on from there instead of dropping to dark first.
 */
export function glowLevel(progress: number, from = 0): number {
  const peak = GLOW_PULSE.options.times[1];
  if (progress <= 0) return from;
  if (progress >= 1) return 0;
  if (progress <= peak) return from + (1 - from) * glowEase(progress / peak);
  return 1 - glowEase((progress - peak) / (1 - peak));
}

/**
 * The glow is drawn with a few layers instead of one that is redrawn every frame. Each layer has the look of the
 * glow at one level (its halo, inner light and wash, painted once); only a layer's opacity changes while the pulse
 * runs, and opacity is something the browser animates without the page's main thread. At any moment the layer
 * whose level range the glow is in carries it, and its opacity makes up the difference between the glow's real
 * level and the level the layer's colours were painted at. Compared pixel by pixel with the one-layer glow at many
 * levels, in the light and the dark theme, no pixel differs by more than a few steps out of 255.
 */
export const GLOW_LAYER_COUNT = 6;

export interface GlowLayer {
  /** The level the layer's colours were painted at (the top of its range). */
  ref: number;
  shadow: string;
  wash: string;
}

export function glowLayers(count = GLOW_LAYER_COUNT): GlowLayer[] {
  return Array.from({ length: count }, (_, k) => {
    const ref = (k + 1) / count;
    // The halo's blur and spread belong to the middle of the layer's range, so no level is off by more than half of it.
    const mid = (k + 0.5) / count;
    return {
      ref,
      shadow:
        `0 0 ${n(10 + 22 * mid, 2)}px ${n(2 + 4 * mid, 2)}px rgba(255,255,255,${n(0.75 * ref, 3)}), ` +
        `inset 0 0 ${n(14 * mid, 2)}px rgba(255,255,255,${n(0.9 * ref, 3)})`,
      wash: glowBackground(ref),
    };
  });
}

/** Which layer carries the glow at level g (0 for the weakest). */
export function glowLayerIndex(g: number, count = GLOW_LAYER_COUNT): number {
  return Math.min(count - 1, Math.max(0, Math.ceil(g * count - 1e-9) - 1));
}

/**
 * The opacity layer `k` must have while the glow is at level `g`: none unless g is in its range; then the glow's
 * overall opacity, scaled so that its colours (painted at the top of the range) come out as they are at g.
 */
export function glowLayerOpacity(k: number, g: number, count = GLOW_LAYER_COUNT): number {
  if (!(g > 0) || glowLayerIndex(g, count) !== k) return 0;
  return n((g / ((k + 1) / count)) * glowOpacity(g), 4);
}

export interface PlainKeyframe {
  offset: number;
  easing?: string;
  [property: string]: string | number | undefined;
}

/** The opacity of each layer is sampled this often; the browser interpolates between the samples. */
export const GLOW_SAMPLE_MS = 1000 / 120;

/**
 * The opacity keyframes of glow layer `k` for a pulse that starts at level `from`. Sampled at 120 Hz and cut down to
 * the stretches where the layer is lit (plus the zero on either side), so a layer that is dark for most of the pulse
 * gets only a handful of keyframes.
 */
export function glowLayerKeyframes(k: number, from = 0, count = GLOW_LAYER_COUNT): PlainKeyframe[] {
  const steps = Math.round(GLOW_MS / GLOW_SAMPLE_MS);
  const values: number[] = [];
  for (let i = 0; i <= steps; i += 1) values.push(glowLayerOpacity(k, glowLevel(i / steps, from), count));
  const frames: PlainKeyframe[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const lit = values[i] !== 0 || values[i - 1] !== 0 || values[i + 1] !== 0;
    if (lit || i === 0 || i === steps) frames.push({ offset: i / steps, opacity: values[i]! });
  }
  return frames;
}

/** The chosen label's bounce: squash, pop, settle; each step eases out. */
export function bounceKeyframes(): PlainKeyframe[] {
  const { scale, y } = ICON_BOUNCE.keyframes;
  const { times, ease } = ICON_BOUNCE.options;
  const easing = cssEase(ease);
  return scale.map((s, i) => ({
    offset: times[i]!,
    transform: `translateY(${y[i]}px) scale(${s})`,
    ...(i < scale.length - 1 ? { easing } : {}),
  }));
}
