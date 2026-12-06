// The bubble's motion is now worked out ahead of time (src/lib/liquidMotion.ts) and played by the browser, instead of
// being moved frame by frame by framer-motion springs. These tests pin that the path is the same one: the closed-form
// spring equals framer's own spring generator (the thing `useSpring` ran), a spring retargeted in flight carries on
// from where it is at the speed it has, and the keyframes handed to the browser stay on the real path.
import { describe, expect, it } from "vitest";
import { spring } from "framer-motion";
import {
  BUBBLE_SIZE_SPRING,
  BUBBLE_SPRING,
  PRESS_SCALE,
  PRESS_SPRING,
  bubbleSpan,
  squashY,
  stretchX,
} from "@/lib/liquidTabs";
import {
  BubbleMotion,
  PLAN_TOLERANCE_PX,
  poseCss,
  poseOf,
  springAt,
  springRestSeconds,
  type SpringConfig,
} from "@/lib/liquidMotion";

/** framer's spring generator, the way `useSpring` (attachSpring -> follow) builds it. Time in ms, speeds in units/s. */
function framerSpring(config: SpringConfig, from: number, to: number, velocity: number) {
  return spring({
    keyframes: [from, to],
    velocity,
    stiffness: config.stiffness,
    damping: config.damping,
    mass: config.mass ?? 1,
    restDelta: 0.001,
    restSpeed: 0.01,
  });
}

/** A fixed pseudo-random sequence, so a failure is the same failure every time. */
function sequence(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const MILD_OVERDAMPED: SpringConfig = { stiffness: 100, damping: 30 };
const CRITICAL: SpringConfig = { stiffness: 100, damping: 20 };

describe("springAt: the closed-form spring is framer's spring", () => {
  const cases: Array<[string, SpringConfig]> = [
    ["bubble position (200 / 14)", BUBBLE_SPRING],
    ["bubble size (260 / 22)", BUBBLE_SIZE_SPRING],
    ["press (500 / 18)", PRESS_SPRING],
    ["critically damped", CRITICAL],
    ["overdamped", MILD_OVERDAMPED],
  ];

  for (const [name, config] of cases) {
    it(`${name}: same position and same speed, from rest and from a running start`, () => {
      const rand = sequence(7);
      for (let trial = 0; trial < 25; trial += 1) {
        const from = (rand() - 0.5) * 400;
        const to = (rand() - 0.5) * 400;
        const velocity = trial % 2 === 0 ? 0 : (rand() - 0.5) * 2000;
        const reference = framerSpring(config, from, to, velocity);
        for (let ms = 0; ms <= 1800; ms += 9) {
          const theirs = reference.next(ms);
          if (theirs.done) break; // framer snaps to the target once it is at rest
          const mine = springAt(config, { value: from, velocity }, to, ms / 1000);
          expect(mine.value, `${name} trial ${trial} at ${ms} ms`).toBeCloseTo(theirs.value, 6);
          expect(mine.velocity, `${name} speed, trial ${trial} at ${ms} ms`).toBeCloseTo(reference.velocity!(ms), 4);
        }
      }
    });
  }

  it("does not move a spring that is already at rest on its target", () => {
    expect(springAt(BUBBLE_SPRING, { value: 42, velocity: 0 }, 42, 0.5)).toEqual({ value: 42, velocity: 0 });
  });

  it("returns where it was released at t = 0, and for a time before it", () => {
    expect(springAt(BUBBLE_SPRING, { value: 10, velocity: 33 }, 90, 0)).toEqual({ value: 10, velocity: 33 });
    expect(springAt(BUBBLE_SPRING, { value: 10, velocity: 33 }, 90, -1)).toEqual({ value: 10, velocity: 33 });
  });

  it("overshoots the way the bar always has: ~17 % of the trip, then wobbles back", () => {
    let peak = 0;
    for (let ms = 0; ms < 1200; ms += 2) peak = Math.max(peak, springAt(BUBBLE_SPRING, { value: 0, velocity: 0 }, 100, ms / 1000).value);
    expect(peak).toBeGreaterThan(116);
    expect(peak).toBeLessThan(118.5);
  });
});

describe("springRestSeconds: when it is over", () => {
  const rest = { distance: 0.01, speed: 0.5 };
  it("is 0 for a spring that is on its target and still", () => {
    expect(springRestSeconds(BUBBLE_SPRING, { value: 5, velocity: 0 }, 5, rest.distance, rest.speed)).toBe(0);
  });

  for (const [name, config] of [
    ["bubble position", BUBBLE_SPRING],
    ["bubble size", BUBBLE_SIZE_SPRING],
    ["critically damped", CRITICAL],
    ["overdamped", MILD_OVERDAMPED],
  ] as const) {
    it(`${name}: from that moment on it stays within the distance and speed it promised`, () => {
      const rand = sequence(11);
      for (let trial = 0; trial < 12; trial += 1) {
        const from = (rand() - 0.5) * 300;
        const to = (rand() - 0.5) * 300;
        const velocity = (rand() - 0.5) * 1500;
        const seconds = springRestSeconds(config, { value: from, velocity }, to, rest.distance, rest.speed);
        expect(seconds).toBeLessThan(5);
        for (let t = seconds + 0.001; t < seconds + 3; t += 0.01) {
          const s = springAt(config, { value: from, velocity }, to, t);
          expect(Math.abs(s.value - to)).toBeLessThanOrEqual(rest.distance * 1.001);
          expect(Math.abs(s.velocity)).toBeLessThanOrEqual(rest.speed * 1.001);
        }
      }
    });
  }

  it("waits for the speed as well as the distance: a spring that is close but still fast is not at rest", () => {
    // distance 5px is met long before the speed limit of 0.01px/s is
    const config = BUBBLE_SPRING;
    const from = { value: 0, velocity: 0 };
    const seconds = springRestSeconds(config, from, 100, 5, 0.01);
    expect(Math.abs(springAt(config, from, 100, seconds - 0.05).velocity)).toBeGreaterThan(0.01);
    for (let t = seconds + 0.001; t < seconds + 2; t += 0.01) {
      expect(Math.abs(springAt(config, from, 100, t).velocity)).toBeLessThanOrEqual(0.01 * 1.001);
    }
  });

  it("is about a second for a long trip of the bubble's position, a little less for its size", () => {
    const x = springRestSeconds(BUBBLE_SPRING, { value: 0, velocity: 0 }, 240, rest.distance, rest.speed);
    const w = springRestSeconds(BUBBLE_SIZE_SPRING, { value: 0, velocity: 0 }, 240, rest.distance, rest.speed);
    expect(x).toBeGreaterThan(1.1);
    expect(x).toBeLessThan(1.8);
    expect(w).toBeLessThan(x);
  });
});

describe("BubbleMotion follows the same springs as the bar always did", () => {
  const box = { boxW: 64, boxH: 30, barW: 320 };

  it("moves each of the four edges on its own spring: position 200/14, size 260/22", () => {
    const m = new BubbleMotion();
    m.jump({ left: 10, top: 4, width: 50, height: 26 });
    m.retarget(1000, { left: 180, top: 8, width: 90, height: 34 });
    for (const ms of [5, 40, 120, 333]) {
      const s = m.state(1000 + ms);
      expect(s.x).toBeCloseTo(framerSpring(BUBBLE_SPRING, 10, 180, 0).next(ms).value, 6);
      expect(s.y).toBeCloseTo(framerSpring(BUBBLE_SIZE_SPRING, 4, 8, 0).next(ms).value, 6);
      expect(s.w).toBeCloseTo(framerSpring(BUBBLE_SIZE_SPRING, 50, 90, 0).next(ms).value, 6);
      expect(s.h).toBeCloseTo(framerSpring(BUBBLE_SIZE_SPRING, 26, 34, 0).next(ms).value, 6);
    }
    // and once they are at rest they sit exactly on their targets
    expect(m.state(1000 + 5000)).toEqual({ x: 180, y: 8, w: 90, h: 34, press: 1, vx: 0 });
  });

  it("swells on the quick press spring: 1 -> 1.14, and back to 1 when let go", () => {
    const m = new BubbleMotion();
    m.jump({ left: 0, top: 0, width: 50, height: 30 });
    m.retarget(0, { press: PRESS_SCALE });
    for (const ms of [8, 30, 90, 250]) expect(m.state(ms).press).toBeCloseTo(framerSpring(PRESS_SPRING, 1, PRESS_SCALE, 0).next(ms).value, 6);
    // let go at 100 ms: carries on from where the swell is, at the speed it has
    const at = framerSpring(PRESS_SPRING, 1, PRESS_SCALE, 0);
    m.retarget(100, { press: 1 });
    const back = framerSpring(PRESS_SPRING, at.next(100).value, 1, at.velocity!(100));
    for (const ms of [8, 40, 150]) expect(m.state(100 + ms).press).toBeCloseTo(back.next(ms).value, 5);
    expect(m.state(5000).press).toBe(1);
  });

  it("a target changed in flight carries on from where the bubble is, at the speed it has (nothing restarts from rest)", () => {
    const m = new BubbleMotion();
    m.jump({ left: 0, top: 0, width: 60, height: 30 });
    m.retarget(0, { left: 240 });
    const first = framerSpring(BUBBLE_SPRING, 0, 240, 0);
    m.retarget(150, { left: 20 });
    const second = framerSpring(BUBBLE_SPRING, first.next(150).value, 20, first.velocity!(150));
    for (const ms of [0, 4, 30, 90, 250, 700]) {
      expect(m.state(150 + ms).x).toBeCloseTo(second.next(ms).value, 5);
    }
    // and a third change, shortly after the second
    const s2 = { value: second.next(40).value, velocity: second.velocity!(40) };
    m.retarget(190, { left: 130 });
    const third = framerSpring(BUBBLE_SPRING, s2.value, 130, s2.velocity);
    for (const ms of [0, 17, 120, 600]) expect(m.state(190 + ms).x).toBeCloseTo(third.next(ms).value, 5);
  });

  it("an axis sent where it is already heading is left alone, and says so", () => {
    const m = new BubbleMotion();
    m.jump({ left: 0, top: 0, width: 60, height: 30 });
    expect(m.retarget(0, { left: 100 })).toBe(true);
    const before = m.state(70).x;
    expect(m.retarget(50, { left: 100 })).toBe(false);
    expect(m.state(70).x).toBe(before);
    expect(m.retarget(60, { left: 100, width: 60 })).toBe(false);
  });

  it("jump puts an axis on its target at once, at rest, and leaves the others moving", () => {
    const m = new BubbleMotion();
    m.jump({ left: 0, top: 0, width: 60, height: 30 });
    m.retarget(0, { left: 200, width: 100 });
    m.jump({ left: 33 });
    const s = m.state(50);
    expect(s.x).toBe(33);
    expect(s.vx).toBe(0);
    expect(s.w).toBeGreaterThan(60); // the size spring is still on its way
    expect(m.isSettled(50)).toBe(false);
    expect(m.isSettled(5000)).toBe(true);
  });

  it("is settled exactly on its targets once the last axis is at rest", () => {
    const m = new BubbleMotion();
    m.jump({ left: 4, top: 4, width: 56, height: 30 });
    m.retarget(0, { left: 241, width: 64, press: 1.14 });
    m.retarget(120, { press: 1 });
    expect(m.isSettled(m.restAt() - 1)).toBe(false);
    expect(m.isSettled(m.restAt())).toBe(true);
    expect(m.state(m.restAt() + 1)).toEqual({ x: 241, y: 4, w: 64, h: 30, press: 1, vx: 0 });
  });
});

describe("poseOf: where the bubble is drawn", () => {
  const box = { boxW: 64, boxH: 30, barW: 320 };

  it("at rest on its item: moved to the item's corner, not scaled", () => {
    const pose = poseOf({ x: 100, y: 4, w: 64, h: 30, press: 1, vx: 0 }, box);
    expect(pose.tx).toBeCloseTo(100, 10);
    expect(pose.ty).toBeCloseTo(4, 10);
    expect(pose.sx).toBeCloseTo(1, 10);
    expect(pose.sy).toBeCloseTo(1, 10);
  });

  it("uses the bar's own stretch, squash, press and edge rules", () => {
    const s = { x: 120, y: 5, w: 70, h: 28, press: 1.1, vx: 900 };
    const span = bubbleSpan({ left: s.x, width: s.w, stretch: stretchX(s.vx, s.w), press: s.press, barWidth: box.barW });
    const pose = poseOf(s, box);
    expect(pose.sx).toBeCloseTo(span.width / box.boxW, 10);
    expect(pose.tx).toBeCloseTo(span.left + span.width / 2 - box.boxW / 2, 10);
    expect(pose.sy).toBeCloseTo((s.h / box.boxH) * squashY(s.vx) * s.press, 10);
    expect(pose.ty).toBeCloseTo(s.y + s.h / 2 - box.boxH / 2, 10);
    // flatter and wider while it moves fast, whichever way
    expect(pose.sy).toBeLessThan(1);
    expect(poseOf({ ...s, vx: -900 }, box)).toEqual(pose);
  });

  it("a bubble that overshoots the end of the bar is held at the bar's edge plus 4px", () => {
    const pose = poseOf({ x: 300, y: 4, w: 64, h: 30, press: 1, vx: 0 }, box);
    const right = pose.tx + box.boxW / 2 + (box.boxW * pose.sx) / 2;
    expect(right).toBeCloseTo(box.barW + 4, 6);
  });

  it("writes the pose as a CSS transform with a few decimals", () => {
    expect(poseCss({ tx: 12.34567, ty: 4, sx: 1.234567, sy: 0.98765 })).toBe("translate(12.346px, 4px) scale(1.2346, 0.9877)");
    expect(poseCss({ tx: -0.0004, ty: 0, sx: 1, sy: 1 })).toBe("translate(0px, 0px) scale(1, 1)");
  });
});

describe("plan: the keyframes handed to the browser", () => {
  const box = { boxW: 64, boxH: 30, barW: 320 };
  function longTrip() {
    const m = new BubbleMotion();
    m.jump({ left: 4, top: 4, width: 56, height: 30 });
    m.retarget(1000, { left: 241, width: 64, press: PRESS_SCALE });
    m.retarget(1090, { press: 1 });
    return m;
  }

  it("is null when there is nothing left to play", () => {
    const m = new BubbleMotion();
    m.jump({ left: 4, top: 4, width: 56, height: 30 });
    expect(m.plan(0, box)).toBeNull();
    m.retarget(0, { left: 100 });
    expect(m.plan(m.restAt(), box)).toBeNull();
    expect(m.plan(m.restAt() - 5, box)).toBeNull(); // too short to be worth playing
  });

  it("starts where the bubble is now, ends exactly where it comes to rest, and goes forward in time", () => {
    const m = longTrip();
    const plan = m.plan(1130, box)!;
    expect(plan.frames[0]!.at).toBe(0);
    expect(plan.frames[0]!.pose).toEqual(m.pose(1130, box));
    expect(plan.frames[plan.frames.length - 1]!.at).toBe(plan.duration);
    expect(plan.frames[plan.frames.length - 1]!.pose).toEqual(m.restPose(box));
    expect(plan.rest).toEqual(m.restPose(box));
    expect(plan.duration).toBeCloseTo(m.restAt() - 1130, 6);
    for (let i = 1; i < plan.frames.length; i += 1) expect(plan.frames[i]!.at).toBeGreaterThan(plan.frames[i - 1]!.at);
  });

  it("stays on the real path: between two keyframes the straight line is never further than the tolerance (and a half) away", () => {
    const m = longTrip();
    for (const start of [1000, 1130, 1400]) {
      const plan = m.plan(start, box)!;
      let worst = 0;
      for (let t = 0; t <= plan.duration; t += 0.5) {
        let j = 0;
        while (j + 1 < plan.frames.length && plan.frames[j + 1]!.at <= t) j += 1;
        const a = plan.frames[j]!;
        const b = plan.frames[Math.min(j + 1, plan.frames.length - 1)]!;
        const w = b.at > a.at ? (t - a.at) / (b.at - a.at) : 0;
        const lerp = (x: number, y: number) => x + (y - x) * w;
        const real = m.pose(start + t, box);
        worst = Math.max(
          worst,
          Math.abs(real.tx - lerp(a.pose.tx, b.pose.tx)),
          Math.abs(real.ty - lerp(a.pose.ty, b.pose.ty)),
          Math.abs(real.sx - lerp(a.pose.sx, b.pose.sx)) * (box.boxW / 2),
          Math.abs(real.sy - lerp(a.pose.sy, b.pose.sy)) * (box.boxH / 2),
        );
      }
      expect(worst, `plan from ${start}`).toBeLessThan(PLAN_TOLERANCE_PX * 1.5);
    }
  });

  it("is short: a few dozen to a couple of hundred keyframes, more where it turns, fewer where it is quiet", () => {
    const m = longTrip();
    const plan = m.plan(1000, box)!;
    expect(plan.frames.length).toBeGreaterThan(30);
    expect(plan.frames.length).toBeLessThan(250);
    const early = plan.frames.filter((f) => f.at < plan.duration / 2).length;
    const late = plan.frames.length - early;
    expect(early).toBeGreaterThan(late);
  });

  it("a tighter tolerance gives more keyframes", () => {
    const m = longTrip();
    expect(m.plan(1000, box, { tolerance: 0.01 })!.frames.length).toBeGreaterThan(m.plan(1000, box, { tolerance: 0.5 })!.frames.length);
  });

  it("lasts about as long as the old springs took to settle: a second and a bit for a long trip", () => {
    const m = longTrip();
    const plan = m.plan(1000, box)!;
    expect(plan.duration).toBeGreaterThan(1000);
    expect(plan.duration).toBeLessThan(2000);
  });
});
