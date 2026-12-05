// The motion of the Studio's bottom dock turning into the AI chat box (shell/dockMotion): one number `u` in
// (0 = the "AI" chip above the bar, 1 = the chat box), a complete frame out. The dock plays `u` 0→1 to open and
// 1→0 to close, so everything below is about what `u` means at each point — in particular that the two ends are
// exactly the chip and exactly the box, and that nothing in between leaves the room the dock has.
import { describe, expect, it } from "vitest";
import {
  barLayer,
  bloomLayer,
  chipLayer,
  DOCK_CLOSE_EASE,
  DOCK_CLOSE_SECONDS,
  DOCK_OPEN_SECONDS,
  dampingForOvershoot,
  type DockGeo,
  dockFrame,
  lerp,
  smooth,
  springStep,
} from "@/features/studio/shell/dockMotion";

// What the dock measures in the real app: a 390px phone, a 320px phone and the desktop.
const PHONE: DockGeo = { chipW: 44, chipH: 32, chipBottom: 104, chipRadius: 16, boxW: 374, boxH: 120, boxRadius: 20 };
const SMALL: DockGeo = { chipW: 44, chipH: 32, chipBottom: 100, chipRadius: 16, boxW: 304, boxH: 118, boxRadius: 20 };
const DESKTOP: DockGeo = { chipW: 52, chipH: 32, chipBottom: 98, chipRadius: 16, boxW: 576, boxH: 126, boxRadius: 22 };
const SIZES: Array<[string, DockGeo]> = [
  ["a 390px phone", PHONE],
  ["a 320px phone", SMALL],
  ["the desktop", DESKTOP],
];

const STEPS = 400;
const us = Array.from({ length: STEPS + 1 }, (_, i) => i / STEPS);
const sweep = (g: DockGeo) => us.map((u) => ({ u, f: dockFrame(u, g) }));
const monotone = (values: number[], dir: 1 | -1, what: string) => {
  for (let i = 1; i < values.length; i++) expect(dir * (values[i]! - values[i - 1]!), `${what} at u=${us[i]}`).toBeGreaterThanOrEqual(-1e-9);
};
/** The highest value a spring reaches (sampled finely over 3 seconds). */
const peak = (spring: (t: number) => number) => {
  let max = 0;
  for (let t = 0; t <= 3; t += 0.0005) max = Math.max(max, spring(t));
  return max;
};

describe("dock motion: the two ends", () => {
  it.each(SIZES)("u = 0 is exactly the chip on %s: its size, its place above the bar, a pill, nothing of the box yet", (_, g) => {
    const f = dockFrame(0, g);
    expect(f.width).toBeCloseTo(g.chipW, 6);
    expect(f.height).toBeCloseTo(g.chipH, 6);
    expect(f.bottom).toBeCloseTo(g.chipBottom, 6);
    for (const r of f.radius) expect(r).toBeCloseTo(g.chipRadius, 6); // the chip's own corner radius: half its height
    expect([f.fill, f.hairline, f.contentOpacity, f.rim, f.status]).toEqual([0, 0, 0, 0, 0]);
    expect(chipLayer(0)).toEqual({ opacity: 1, blur: 0, scale: 1 });
    expect(barLayer(0)).toEqual({ opacity: 1, blur: 0, scale: 1 });
    expect(bloomLayer(0)).toBe(0);
  });

  it.each(SIZES)("u = 1 is exactly the chat box on %s: its size, on the bar's floor, its own radius, everything shown", (_, g) => {
    const f = dockFrame(1, g);
    expect(f.width).toBe(g.boxW);
    expect(f.height).toBe(g.boxH);
    expect(f.bottom).toBe(0);
    for (const r of f.radius) expect(r).toBe(g.boxRadius);
    expect(f.contentBottom).toBe(0);
    expect(f.contentScale).toBe(1);
    expect(f.contentOpacity).toBe(1);
    expect(f.contentBlur).toBe(0);
    expect([f.fill, f.hairline, f.rim, f.status]).toEqual([1, 0, 1, 1]);
    expect(chipLayer(1).opacity).toBe(0);
    expect(barLayer(1).opacity).toBe(0);
    expect(bloomLayer(1)).toBeCloseTo(0, 9);
  });

  it("is a pure function of u: the same frame whichever way the move runs, so closing is the opening backwards", () => {
    const forward = us.map((u) => dockFrame(u, { ...PHONE }));
    const backward = [...us].reverse().map((u) => dockFrame(u, { ...PHONE }));
    expect(backward.reverse()).toEqual(forward);
    expect(us.map((u) => [chipLayer(u), barLayer(u), bloomLayer(u)])).toEqual([...us].reverse().map((u) => [chipLayer(u), barLayer(u), bloomLayer(u)]).reverse());
    // out-of-range input is clamped, never extrapolated (an animation can overshoot its target by a hair)
    expect(dockFrame(-0.2, PHONE)).toEqual(dockFrame(0, PHONE));
    expect(dockFrame(1.3, PHONE)).toEqual(dockFrame(1, PHONE));
  });
});

describe("dock motion: the shape in between", () => {
  it.each(SIZES)("never leaves the room it has on %s — a few px of breathing, never off the screen", (_, g) => {
    for (const { u, f } of sweep(g)) {
      for (const n of [f.width, f.height, f.bottom, ...f.radius, f.contentScale, f.contentOpacity, f.contentBlur]) expect(Number.isFinite(n), `u=${u}`).toBe(true);
      expect(f.width, `width at u=${u}`).toBeGreaterThanOrEqual(g.chipW - 1e-6);
      expect(f.width, `width at u=${u}`).toBeLessThanOrEqual(g.boxW + 12.5); // ≤ 6px past the box on each side (the bar has an 8px margin)
      expect(f.bottom, `floor at u=${u}`).toBeGreaterThanOrEqual(-5.5); // ≤ 5px under the box's floor
      expect(f.bottom, `floor at u=${u}`).toBeLessThanOrEqual(g.chipBottom + 1e-6);
      const top = f.bottom + f.height;
      expect(top, `roof at u=${u}`).toBeGreaterThanOrEqual(g.boxH - 1e-6); // the roof settles without overshooting
      expect(top, `roof at u=${u}`).toBeLessThanOrEqual(g.chipBottom + g.chipH + 1e-6); // and never rises above the chip it grew from
      expect(f.height, `height at u=${u}`).toBeGreaterThanOrEqual(g.chipH / 2);
    }
  });

  it("breathes: the sides and the floor overshoot the box a little and settle back (that is what makes it feel alive)", () => {
    const frames = sweep(PHONE);
    const widest = Math.max(...frames.map(({ f }) => f.width));
    expect(widest).toBeGreaterThan(PHONE.boxW + 8);
    expect(widest).toBeLessThanOrEqual(PHONE.boxW + 12.5);
    const lowest = Math.min(...frames.map(({ f }) => f.bottom));
    expect(lowest).toBeLessThan(-3);
    // …and it is back on the box well before the end of the move
    for (const { u, f } of frames.filter(({ u }) => u >= 0.95)) {
      expect(Math.abs(f.width - PHONE.boxW), `u=${u}`).toBeLessThan(0.6);
      expect(Math.abs(f.bottom), `u=${u}`).toBeLessThan(0.3);
    }
  });

  it("honours the room a narrow screen has: sideRoom caps the overshoot in px, whatever the travel", () => {
    const flat = Math.max(...sweep({ ...SMALL, sideRoom: 0 }).map(({ f }) => f.width));
    expect(flat).toBeLessThanOrEqual(SMALL.boxW + 0.5);
    const roomy = Math.max(...sweep({ ...SMALL, sideRoom: 2 }).map(({ f }) => f.width));
    expect(roomy).toBeGreaterThan(SMALL.boxW + 2);
    expect(roomy).toBeLessThanOrEqual(SMALL.boxW + 4.5);
    // the same px on a very different travel: the overshoot is set in px, not as a share of the way
    const desk = Math.max(...sweep({ ...DESKTOP, sideRoom: 2 }).map(({ f }) => f.width));
    expect(desk).toBeGreaterThan(DESKTOP.boxW + 2);
    expect(desk).toBeLessThanOrEqual(DESKTOP.boxW + 4.5);
  });

  it("opens from the middle, downward: it drops out of the chip (the floor runs ahead of the roof) while widening out", () => {
    const g = PHONE;
    const f = dockFrame(0.1, g);
    const share = {
      sides: (f.width - g.chipW) / (g.boxW - g.chipW),
      floor: (g.chipBottom - f.bottom) / g.chipBottom,
      roof: (g.chipBottom + g.chipH - (f.bottom + f.height)) / (g.chipBottom + g.chipH - g.boxH),
    };
    expect(share.sides).toBeGreaterThan(0.25); // already on its way out sideways…
    expect(share.floor).toBeGreaterThan(0.25); // …and downward
    expect(share.sides).toBeGreaterThan(share.roof * 2); // the roof (the edge next to the chip) follows later
    expect(share.floor).toBeGreaterThan(share.roof * 2);
    expect(f.bottom).toBeLessThan(g.chipBottom - 20); // the floor has dropped well below the chip's
    expect(f.bottom + f.height).toBeGreaterThan(g.chipBottom + g.chipH - 6); // while the top is still the chip's
  });

  it.each(SIZES)("is a pill that relaxes into the box's corners on %s — a radius never beyond half the shape's smaller side", (_, g) => {
    for (const { u, f } of sweep(g)) {
      const cap = Math.min(f.width, f.height) / 2;
      for (const r of f.radius) {
        expect(r, `u=${u}`).toBeGreaterThanOrEqual(0);
        expect(r, `u=${u}`).toBeLessThanOrEqual(cap + 0.5);
      }
    }
    // it starts as a pill (all four corners alike)…
    const start = dockFrame(0.02, g).radius;
    expect(Math.max(...start) - Math.min(...start)).toBeLessThan(0.01);
    // …and by two thirds of the move the corners are the box's
    for (const r of dockFrame(0.66, g).radius) expect(r).toBeCloseTo(g.boxRadius, 0);
  });
});

describe("dock motion: what appears when", () => {
  it.each(SIZES)("everything arrives in order, never backwards, on %s", (_, g) => {
    const frames = sweep(g);
    monotone(frames.map(({ f }) => f.fill), 1, "fill");
    monotone(frames.map(({ f }) => f.contentOpacity), 1, "content opacity");
    monotone(frames.map(({ f }) => f.contentBlur), -1, "content blur");
    monotone(frames.map(({ f }) => f.rim), 1, "rim");
    monotone(frames.map(({ f }) => f.status), 1, "status zone");
    monotone(us.map((u) => chipLayer(u).opacity), -1, "chip opacity");
    monotone(us.map((u) => chipLayer(u).blur), 1, "chip blur");
    monotone(us.map((u) => barLayer(u).opacity), -1, "bar opacity");
    monotone(us.map((u) => barLayer(u).blur), 1, "bar blur");
  });

  it("the chip is swallowed first, the bar fades while the shape covers it, the rim and the suggestions come last", () => {
    expect(chipLayer(0.17).opacity).toBe(0); // the chip is gone before the shape is a fifth of the way
    expect(barLayer(0.44).opacity).toBe(0); // the bar has faded out by the time the shape is wide…
    expect(dockFrame(0.52, PHONE).contentOpacity).toBe(1); // …and the composer is fully there
    const f = dockFrame(0.42, PHONE);
    expect(f.rim).toBe(0); // no brand rim around a shape that is still forming
    expect(dockFrame(0.74, PHONE).status).toBe(0); // no suggestions floating above a box that is not there yet
    expect(dockFrame(0.92, PHONE).rim).toBe(1);
  });

  it("never shows the bar and the composer on top of each other: one has all but gone when the other is arriving", () => {
    for (const u of us) {
      const both = barLayer(u).opacity * dockFrame(u, PHONE).contentOpacity;
      expect(both, `u=${u}`).toBeLessThan(0.2);
    }
  });

  it("the glow swells in mid-flight and is gone at both ends", () => {
    expect(bloomLayer(0.5)).toBeCloseTo(0.5, 9);
    expect(bloomLayer(0.5)).toBeGreaterThan(bloomLayer(0.1));
    expect(bloomLayer(0.5)).toBeGreaterThan(bloomLayer(0.9));
  });
});

describe("dock motion: springs", () => {
  it("a spring starts at rest at 0 and settles on 1", () => {
    for (const [zeta, omega] of [
      [0.5, 16],
      [0.7, 15],
      [1, 11],
      [1.4, 9],
    ] as const) {
      const s = springStep(zeta, omega);
      expect(s(-1)).toBe(0);
      expect(s(0)).toBe(0);
      expect(s(0.002), `ζ=${zeta}`).toBeLessThan(1e-3); // no velocity at the start: it eases in
      expect(s(3), `ζ=${zeta}`).toBeCloseTo(1, 3);
    }
  });

  it("an under-damped spring overshoots by exactly exp(-πζ/√(1-ζ²)); a critically damped one never does", () => {
    for (const zeta of [0.4, 0.6, 0.8]) {
      expect(peak(springStep(zeta, 14))).toBeCloseTo(1 + Math.exp((-Math.PI * zeta) / Math.sqrt(1 - zeta * zeta)), 3);
    }
    expect(peak(springStep(1, 11))).toBeLessThanOrEqual(1 + 1e-9);
  });

  it("dampingForOvershoot gives the damping that overshoots by the asked share", () => {
    for (const share of [0.01, 0.02, 0.05, 0.1, 0.3]) {
      const zeta = dampingForOvershoot(share);
      expect(zeta).toBeGreaterThan(0);
      expect(zeta).toBeLessThan(1);
      expect(peak(springStep(zeta, 15)) - 1).toBeCloseTo(share, 3);
    }
    // a bigger overshoot needs a looser spring
    expect(dampingForOvershoot(0.3)).toBeLessThan(dampingForOvershoot(0.02));
    // asking for none (or nonsense) still gives a valid, almost critically damped spring
    for (const share of [0, -1, Number.NaN]) {
      const zeta = dampingForOvershoot(Math.max(0, share || 0));
      expect(zeta).toBeLessThan(1);
      expect(zeta).toBeGreaterThan(0.9);
    }
  });

  it("lerp and smooth are the plain interpolation and an S-curve that is flat outside its range", () => {
    expect(lerp(10, 20, 0)).toBe(10);
    expect(lerp(10, 20, 1)).toBe(20);
    expect(lerp(10, 20, 0.25)).toBe(12.5);
    expect(smooth(0.2, 0.6, 0.1)).toBe(0);
    expect(smooth(0.2, 0.6, 0.9)).toBe(1);
    expect(smooth(0.2, 0.6, 0.4)).toBeCloseTo(0.5, 9);
  });
});

describe("dock motion: timing", () => {
  it("closing is a touch quicker than opening, and its easing is a valid cubic-bezier that lands softly", () => {
    expect(DOCK_CLOSE_SECONDS).toBeLessThan(DOCK_OPEN_SECONDS);
    expect(DOCK_OPEN_SECONDS).toBeGreaterThan(0.4);
    expect(DOCK_OPEN_SECONDS).toBeLessThan(0.9);
    const [x1, y1, x2, y2] = DOCK_CLOSE_EASE;
    expect(DOCK_CLOSE_EASE).toHaveLength(4);
    for (const x of [x1, x2]) {
      expect(x).toBeGreaterThanOrEqual(0); // framer rejects an x outside 0…1
      expect(x).toBeLessThanOrEqual(1);
    }
    expect(y2).toBe(1); // the last stretch is flat: it settles onto the chip instead of stopping dead
    expect(y1).toBeGreaterThan(x1); // and it sets off quickly (a steep start), so the tap on × is answered at once
  });
});
