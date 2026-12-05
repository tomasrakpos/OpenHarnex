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
