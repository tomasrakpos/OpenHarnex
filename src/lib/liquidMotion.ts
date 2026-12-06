/**
 * The bubble's motion, worked out ahead of time instead of frame by frame.
 *
 * The liquid tab bar's bubble used to be moved by five framer-motion springs and a chain of derived values, all of
 * them recomputed on the page's main thread for every frame. Anything else that kept the main thread busy at that
 * moment (a theme change repainting the page, a panel mounting) made the bubble stutter.
 *
 * A spring is a closed-form function of time, so its whole path can be computed in one go. This file does that, for
 * exactly the springs and the exact stretch / squash / press / edge rules the bar already had (they stay in
 * `liquidTabs.ts`), and cuts the result into a handful of keyframes. The browser plays those keyframes on its
 * compositor thread (see `bubblePlayer.ts`), so the bubble keeps moving smoothly while the main thread is busy.
 *
 * The maths is the same as framer's spring generator: `springAt` is pinned against it in the tests.
 *
 * Pure functions and classes only, no DOM: time is always passed in (milliseconds on any steady clock).
 */

import { BUBBLE_SIZE_SPRING, BUBBLE_SPRING, PRESS_SPRING, bubbleSpan, squashY, stretchX } from "@/lib/liquidTabs";

// ── springs ──────────────────────────────────────────────────────────────────────────────────────────────

export interface SpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass?: number;
}

export interface SpringState {
  /** Where it is (px, or a scale factor). */
  value: number;
  /** How fast it is moving (units per second). */
  velocity: number;
}

/**
 * Where a damped spring, released from `from` at t = 0 and pulled towards `target`, is `seconds` later, and how fast
 * it moves then. Closed-form solution of  m x'' + c x' + k (x - target) = 0  for all three damping regimes.
 */
export function springAt(config: SpringConfig, from: SpringState, target: number, seconds: number): SpringState {
  if (!(seconds > 0)) return { value: from.value, velocity: from.velocity };
  const mass = config.mass ?? 1;
  const omega = Math.sqrt(config.stiffness / mass);
  const zeta = config.damping / (2 * Math.sqrt(config.stiffness * mass));
  const u0 = from.value - target;
  const v0 = from.velocity;

  if (zeta < 1) {
    const decay = zeta * omega;
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const envelope = Math.exp(-decay * seconds);
    const cos = Math.cos(damped * seconds);
    const sin = Math.sin(damped * seconds);
    const u = envelope * (u0 * cos + ((v0 + decay * u0) / damped) * sin);
    const v = envelope * (v0 * cos - ((decay * v0 + omega * omega * u0) / damped) * sin);
    return { value: target + u, velocity: v };
  }
  if (zeta === 1) {
    const envelope = Math.exp(-omega * seconds);
    const c = v0 + omega * u0;
    return { value: target + envelope * (u0 + c * seconds), velocity: envelope * (v0 - omega * c * seconds) };
  }
  // overdamped: two decaying exponentials
  const root = omega * Math.sqrt(zeta * zeta - 1);
  const slow = -zeta * omega + root;
  const fast = -zeta * omega - root;
  const a = (v0 - fast * u0) / (slow - fast);
  const b = u0 - a;
  const ea = Math.exp(slow * seconds);
  const eb = Math.exp(fast * seconds);
  return { value: target + a * ea + b * eb, velocity: slow * a * ea + fast * b * eb };
}

/** Never plan further ahead than this, however lightly damped a spring is. */
const MAX_REST_SECONDS = 8;

/**
 * Seconds until the spring is, for good, within `distance` of its target and slower than `speed`. Springs that
 * wobble use the exact bound of their decaying envelope; the others are scanned.
 */
export function springRestSeconds(
  config: SpringConfig,
  from: SpringState,
  target: number,
  distance: number,
  speed: number,
): number {
  const u0 = from.value - target;
  const v0 = from.velocity;
  if (Math.abs(u0) <= distance && Math.abs(v0) <= speed) return 0;
  const mass = config.mass ?? 1;
  const omega = Math.sqrt(config.stiffness / mass);
  const zeta = config.damping / (2 * Math.sqrt(config.stiffness * mass));
  if (zeta > 0 && zeta < 1) {
    const decay = zeta * omega;
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const reach = Math.hypot(u0, (v0 + decay * u0) / damped);
    const pace = Math.hypot(v0, (decay * v0 + omega * omega * u0) / damped);
    return Math.min(MAX_REST_SECONDS, Math.max(0, Math.log(Math.max(reach / distance, pace / speed, 1)) / decay));
  }
  for (let t = 0.01; t < MAX_REST_SECONDS; t += 0.01) {
    const s = springAt(config, from, target, t);
    if (Math.abs(s.value - target) <= distance && Math.abs(s.velocity) <= speed) return t;
  }
  return MAX_REST_SECONDS;
}

// ── the bubble ───────────────────────────────────────────────────────────────────────────────────────────

/** Where the bubble is heading: left edge, top edge, size, and how far the press has swollen it (1 = not at all). */
export interface BubbleTargets {
  left: number;
  top: number;
  width: number;
  height: number;
  press: number;
}

/** What the bar knows about the element: its real size, which is what scale is relative to, and the bar's width. */
export interface BubbleBox {
  boxW: number;
  boxH: number;
  barW: number;
}

/** The numbers the springs are at, at one moment. `vx` is the speed of the left edge. */
export interface BubbleState {
  x: number;
  y: number;
  w: number;
  h: number;
  press: number;
  vx: number;
}

/** What is drawn: where the bubble's box is moved to, and how much it is scaled (from its centre). */
export interface BubblePose {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

type Axis = "x" | "y" | "w" | "h" | "press";

/** Position wobbles; size settles more calmly; the press is quick. Same springs as the bar always had. */
const AXIS_SPRING: Record<Axis, SpringConfig> = {
  x: BUBBLE_SPRING,
  y: BUBBLE_SIZE_SPRING,
  w: BUBBLE_SIZE_SPRING,
  h: BUBBLE_SIZE_SPRING,
  press: PRESS_SPRING,
};

/**
 * When an axis counts as at rest: closer to its target than this and slower than that. Well below what the eye can
 * tell (a hundredth of a pixel, half a pixel a second; a fiftieth of a pixel of swell on a 100px bubble).
 */
const AXIS_REST: Record<Axis, { distance: number; speed: number }> = {
  x: { distance: 0.01, speed: 0.5 },
  y: { distance: 0.01, speed: 0.5 },
  w: { distance: 0.01, speed: 0.5 },
  h: { distance: 0.01, speed: 0.5 },
  press: { distance: 0.0002, speed: 0.01 },
};

const TARGET_AXIS: ReadonlyArray<readonly [keyof BubbleTargets, Axis]> = [
  ["left", "x"],
  ["top", "y"],
  ["width", "w"],
  ["height", "h"],
  ["press", "press"],
];

interface Track {
  from: SpringState;
  to: number;
  /** When it was released from `from` (ms). */
  since: number;
  /** When it is at rest (ms); `since` for a track that is not moving. */
  restAt: number;
}

function startTrack(axis: Axis, from: SpringState, to: number, since: number): Track {
  const rest = AXIS_REST[axis];
  const seconds = springRestSeconds(AXIS_SPRING[axis], from, to, rest.distance, rest.speed);
  return { from, to, since, restAt: since + seconds * 1000 };
}

function stillTrack(at: number): Track {
  return { from: { value: at, velocity: 0 }, to: at, since: 0, restAt: 0 };
}

function readTrack(axis: Axis, track: Track, now: number): SpringState {
  if (now >= track.restAt) return { value: track.to, velocity: 0 };
  return springAt(AXIS_SPRING[axis], track.from, track.to, (now - track.since) / 1000);
}

/** The pose for a state: the bar's own stretch, squash, press and edge rules, applied to the springs' numbers. */
export function poseOf(s: BubbleState, box: BubbleBox): BubblePose {
  const boxW = Math.max(box.boxW, 1);
  const boxH = Math.max(box.boxH, 1);
  const span = bubbleSpan({
    left: s.x,
    width: s.w,
    stretch: stretchX(s.vx, s.w),
    press: s.press,
    barWidth: box.barW,
  });
  return {
    tx: span.left + span.width / 2 - boxW / 2,
    ty: s.y + s.h / 2 - boxH / 2,
    sx: span.width / boxW,
    sy: (s.h / boxH) * squashY(s.vx) * s.press,
  };
}

function round(value: number, digits: number): number {
  return +value.toFixed(digits);
}

/** The pose as a CSS transform (a few decimals: a thousandth of a pixel, a ten-thousandth of a scale step). */
export function poseCss(p: BubblePose): string {
  return `translate(${round(p.tx, 3)}px, ${round(p.ty, 3)}px) scale(${round(p.sx, 4)}, ${round(p.sy, 4)})`;
}

export interface PlanFrame {
  /** Milliseconds after the plan starts. */
  at: number;
  pose: BubblePose;
}

export interface BubblePlan {
  /** Milliseconds from the start until everything is at rest. */
  duration: number;
  frames: PlanFrame[];
  /** Where it ends up. Always the last frame. */
  rest: BubblePose;
}

export interface PlanOptions {
  /**
   * How far (px) the straight lines between two keyframes may stray from the real path: about a tenth of a pixel by
   * default, a third of a device pixel on the sharpest screens.
   */
  tolerance?: number;
  maxMs?: number;
}

/** A plan shorter than this is not worth playing: the bubble is there already. */
const MIN_PLAN_MS = 8;
const BASE_STEP_MS = 25;
const MAX_REFINE_DEPTH = 6;
export const PLAN_TOLERANCE_PX = 0.08;

/**
 * The bubble's five springs, and what they add up to. Mutated only by `jump` and `retarget`; every read takes the
 * time it is asked for, so the same object can serve a plan played by the browser and a per-frame loop (dragging).
 */
export class BubbleMotion {
  private tracks: Record<Axis, Track> = {
    x: stillTrack(0),
    y: stillTrack(0),
    w: stillTrack(0),
    h: stillTrack(0),
    press: stillTrack(1),
  };

  /** Put the given axes at their targets at once, at rest. */
  jump(targets: Partial<BubbleTargets>): void {
    for (const [key, axis] of TARGET_AXIS) {
      const value = targets[key];
      if (value !== undefined) this.tracks[axis] = stillTrack(value);
    }
  }

  /**
   * Send the given axes towards new targets from wherever they are, at the speed they have. An axis already heading
   * there is left alone (a spring pointed at the same target again would only trace the same path). Says whether
   * anything was retargeted.
   */
  retarget(now: number, targets: Partial<BubbleTargets>): boolean {
    let changed = false;
    for (const [key, axis] of TARGET_AXIS) {
      const value = targets[key];
      if (value === undefined) continue;
      const track = this.tracks[axis];
      if (value === track.to) continue;
      this.tracks[axis] = startTrack(axis, readTrack(axis, track, now), value, now);
      changed = true;
    }
    return changed;
  }

  state(now: number): BubbleState {
    const x = readTrack("x", this.tracks.x, now);
    return {
      x: x.value,
      y: readTrack("y", this.tracks.y, now).value,
      w: readTrack("w", this.tracks.w, now).value,
      h: readTrack("h", this.tracks.h, now).value,
      press: readTrack("press", this.tracks.press, now).value,
      vx: x.velocity,
    };
  }

  /** The state once everything has come to rest. */
  restState(): BubbleState {
    const t = this.tracks;
    return { x: t.x.to, y: t.y.to, w: t.w.to, h: t.h.to, press: t.press.to, vx: 0 };
  }

  pose(now: number, box: BubbleBox): BubblePose {
    return poseOf(this.state(now), box);
  }

  restPose(box: BubbleBox): BubblePose {
    return poseOf(this.restState(), box);
  }

  /** When (ms) the last axis comes to rest. */
  restAt(): number {
    const t = this.tracks;
    return Math.max(t.x.restAt, t.y.restAt, t.w.restAt, t.h.restAt, t.press.restAt);
  }

  isSettled(now: number): boolean {
    return now >= this.restAt();
  }

  /**
   * The rest of the journey from `now`, as keyframes. Starts with a coarse grid and splits every stretch that strays
   * from the straight line between its ends by more than `tolerance` px, so quiet parts get few keyframes and the
   * turns get many. `null` when there is nothing left to play.
   */
  plan(now: number, box: BubbleBox, options: PlanOptions = {}): BubblePlan | null {
    const tolerance = options.tolerance ?? PLAN_TOLERANCE_PX;
    const remaining = this.restAt() - now;
    if (!(remaining > MIN_PLAN_MS)) return null;
    const duration = Math.min(remaining, options.maxMs ?? MAX_REST_SECONDS * 1000);
    const rest = this.restPose(box);
    const at = (ms: number) => this.pose(now + ms, box);
    const halfW = Math.max(box.boxW, 1) / 2;
    const halfH = Math.max(box.boxH, 1) / 2;
    // how far `m`, which sits `w` of the way from `a` to `b` in time, is from the straight line between them
    const stray = (m: BubblePose, a: BubblePose, b: BubblePose, w: number) =>
      Math.max(
        Math.abs(m.tx - (a.tx + (b.tx - a.tx) * w)),
        Math.abs(m.ty - (a.ty + (b.ty - a.ty) * w)),
        Math.abs(m.sx - (a.sx + (b.sx - a.sx) * w)) * halfW,
        Math.abs(m.sy - (a.sy + (b.sy - a.sy) * w)) * halfH,
      );

    const frames: PlanFrame[] = [];
    const refine = (ta: number, pa: BubblePose, tb: number, pb: BubblePose, depth: number) => {
      if (depth >= MAX_REFINE_DEPTH) return;
      const tm = (ta + tb) / 2;
      const pm = at(tm);
      // The middle alone misses a curve that bends most off-centre, so a quarter of the way in from both ends is looked at too.
      const bends = Math.max(
        stray(pm, pa, pb, 0.5),
        stray(at(ta + (tb - ta) / 4), pa, pb, 0.25),
        stray(at(ta + ((tb - ta) * 3) / 4), pa, pb, 0.75),
      );
      if (bends <= tolerance) return;
      refine(ta, pa, tm, pm, depth + 1);
      frames.push({ at: tm, pose: pm });
      refine(tm, pm, tb, pb, depth + 1);
    };

    let previous = at(0);
    let previousAt = 0;
    frames.push({ at: 0, pose: previous });
    const steps = Math.max(1, Math.ceil(duration / BASE_STEP_MS));
    for (let i = 1; i <= steps; i += 1) {
      const t = i === steps ? duration : (i * duration) / steps;
      const pose = i === steps ? rest : at(t);
      refine(previousAt, previous, t, pose, 0);
      frames.push({ at: t, pose });
      previous = pose;
      previousAt = t;
    }
    return { duration, frames, rest };
  }
}
