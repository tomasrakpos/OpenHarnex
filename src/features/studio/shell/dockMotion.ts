// Harnex Studio — the motion of the bottom dock turning into the AI chat box (see BottomDock).
//
// Every visual is a pure function of ONE number, `u`: 0 = the "AI" chip above the bar, 1 = the chat box.
// The dock plays `u` from 0 to 1 to open and from 1 to 0 to close, so the closing motion is the opening motion
// run backwards — the same curves read from the other end — and a move that is interrupted half way simply
// retraces itself. Nothing here knows about the DOM, which keeps the shape testable.
//
// The motion is modelled on a "+" menu that blooms into a card (that reference is measured keyframes, not eased
// curves; here the same feel comes from springs):
//   • the shape is born AT the button — a pill the size of the button — and swells out of it;
//   • its sides, floor and roof are separate damped springs: the sides open first and overshoot a few px, the floor
//     (the edge farthest from the chip) runs ahead, the roof follows and never overshoots — so the shape drops out
//     of the chip and downward, then breathes out to its size and settles;
//   • the corners start as a pill (half the shape's smaller side) and relax to the box's radius, the ones next to
//     the chip first;
//   • the content is laid out at the box's final size, centred in the growing shape, and arrives scaled down and
//     blurred, overshooting its size slightly before it settles;
//   • the chip's own label blurs, swells and fades as it is swallowed; the bar blurs, settles back and fades
//     under the shape.
// It opens from the MIDDLE of the bar (the chip is centred above it) and grows downward: the sides open
// symmetrically around the chip's centre, and the floor runs ahead of the roof.

export type Radii = readonly [topLeft: number, topRight: number, bottomRight: number, bottomLeft: number];

/** What the shape grows from (the chip) and what it grows into (the chat box), in px. */
export interface DockGeo {
  chipW: number;
  chipH: number;
  /** Distance between the stack's bottom edge and the chip's bottom edge. */
  chipBottom: number;
  chipRadius: number;
  boxW: number;
  boxH: number;
  boxRadius: number;
  /** How far (px, per side) the shape may overshoot the box's width before it settles; keeps it on a narrow screen. */
  sideRoom?: number;
}

export interface DockFrame {
  /** The shape: centred horizontally in the stack, `bottom` px above the stack's bottom edge. */
  width: number;
  height: number;
  bottom: number;
  radius: Radii;
  /** The box's content is laid out at its final size and centred in the shape; this is how far it sits below it. */
  contentBottom: number;
  contentScale: number;
  contentOpacity: number;
  contentBlur: number;
  /** The shape's own fill, its hairline, the brand rim around it, and the status zone above it (all 0…1). */
  fill: number;
  hairline: number;
  rim: number;
  status: number;
}

export const DOCK_OPEN_SECONDS = 0.64;
export const DOCK_CLOSE_SECONDS = 0.5;
/**
 * How `u` runs while closing, as a cubic-bezier. The path is the opening's, backwards; only the pacing differs:
 * it sets off quickly (the opening's last stretch is just the rim and the suggestions arriving, and running that
 * backwards at the opening's pace would feel like a lag after the tap) and lands softly on the chip.
 */
export const DOCK_CLOSE_EASE = [0.2, 0.55, 0.35, 1] as const;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
/** 0 below `a`, 1 above `b`, an S-curve between. */
export const smooth = (a: number, b: number, v: number) => {
  const x = clamp01((v - a) / (b - a));
  return x * x * (3 - 2 * x);
};

/** The step response of a damped spring (it starts at rest at 0 and settles at 1; ζ < 1 overshoots once and rings down). */
export function springStep(zeta: number, omega: number): (seconds: number) => number {
  if (zeta >= 1) return (t) => (t <= 0 ? 0 : 1 - Math.exp(-omega * t) * (1 + omega * t));
  const wd = omega * Math.sqrt(1 - zeta * zeta);
  const k = (zeta * omega) / wd;
  return (t) => (t <= 0 ? 0 : 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + k * Math.sin(wd * t)));
}

/** The damping ratio of a spring whose first overshoot is `fraction` of its travel. */
export function dampingForOvershoot(fraction: number): number {
  const l = Math.log(Math.min(0.9, Math.max(0.0005, fraction)));
  return -l / Math.sqrt(Math.PI * Math.PI + l * l);
}

// The sides open fast and overshoot a few px; the floor (the edge far from the chip) runs ahead and overshoots a
// little more; the roof (the edge next to the chip) follows later and never overshoots — so the shape drops out
// of the chip and then the whole thing breathes out to its size. Springs, not tweens: they start gently (the chip
// swells before it opens), accelerate, and ring down on their own, with a different stiffness per edge. How far
// they overshoot is set in px (never more than the screen has room for), not as a fraction of the travel.
const FLOOR_OVERSHOOT_PX = 5;
const ROOF = springStep(1, 11);
const POP = springStep(0.5, 16);

/**
 * A channel of the motion at timeline position `u`: the spring response `seconds` after `delay`, blended onto
 * exactly 1 over the last stretch so the end of the move lands precisely on the box.
 */
const channel = (u: number, delay: number, spring: (seconds: number) => number) => {
  const x = spring(u * DOCK_OPEN_SECONDS - delay);
  return lerp(x, 1, smooth(0.86, 1, u));
};

export function dockFrame(input: number, g: DockGeo): DockFrame {
  const u = clamp01(input);
  const sideTravel = Math.abs(g.boxW - g.chipW) / 2;
  const sides = channel(u, 0, springStep(dampingForOvershoot((g.sideRoom ?? 6) / Math.max(1, sideTravel)), 15));
  const floor = channel(u, 0, springStep(dampingForOvershoot(FLOOR_OVERSHOOT_PX / Math.max(1, g.chipBottom)), 18));
  const roof = channel(u, 0.03, ROOF);

  const width = lerp(g.chipW, g.boxW, sides);
  const bottom = lerp(g.chipBottom, 0, floor);
  const top = lerp(g.chipBottom + g.chipH, g.boxH, roof);
  const height = Math.max(g.chipH * 0.5, top - bottom);

  // Pill → box: every corner starts at half the shape's smaller side (so a pill stays a pill while it grows), the
  // corners next to the chip relax a little earlier than the far ones, and all settle on the box's radius.
  const cap = Math.min(width, height) / 2;
  const near = lerp(cap, g.boxRadius, smooth(0.04, 0.5, u));
  const far = lerp(cap, g.boxRadius, smooth(0.08, 0.58, u));

  const fill = smooth(0, 0.07, u);
  return {
    width,
    height,
    bottom,
    radius: [near, near, far, far],
    contentBottom: (height - g.boxH) / 2,
    contentScale: lerp(0.72, 1, channel(u, 0.06, POP)),
    contentOpacity: smooth(0.1, 0.52, u),
    contentBlur: 9 * (1 - smooth(0.08, 0.56, u)),
    fill,
    hairline: fill * (1 - smooth(0.25, 0.62, u)),
    rim: smooth(0.42, 0.92, u),
    status: smooth(0.74, 1, u),
  };
}

/** The chip is swallowed by the shape: it blurs, swells a little and fades while the shape takes over its place. */
export function chipLayer(u: number) {
  const k = smooth(0, 0.17, u);
  return { opacity: 1 - k, blur: 3.5 * k, scale: 1 + 0.16 * k };
}

/** The bar gently fades, blurs and settles back while the shape grows over it. */
export function barLayer(u: number) {
  return { opacity: 1 - smooth(0, 0.44, u), blur: 5 * smooth(0, 0.5, u), scale: 1 - 0.035 * smooth(0, 0.55, u) };
}

/** A brand-coloured glow that swells at mid-flight. */
export function bloomLayer(u: number) {
  return Math.sin(Math.PI * clamp01(u)) * 0.5;
}
