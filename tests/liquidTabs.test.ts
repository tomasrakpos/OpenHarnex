// The feel of the liquid tab bar, pinned number by number against the reference nav it was taken from.
import { describe, expect, it } from "vitest";
import {
  BUBBLE_SPRING,
  DRAG_GIVE_PX,
  DRAG_THRESHOLD_PX,
  GLOW_PULSE,
  ICON_BOUNCE,
  PRESS_SCALE,
  PRESS_SPRING,
  bubbleSpan,
  clampBubbleLeft,
  glowBackground,
  glowOpacity,
  glowShadow,
  pressX,
  squashY,
  stretchX,
  tabIndexAt,
} from "@/lib/liquidTabs";

describe("liquid tabs: the numbers taken from the reference nav", () => {
  it("keeps the bouncy position spring, the quick press spring and the 1.14x press", () => {
    expect(BUBBLE_SPRING).toEqual({ stiffness: 200, damping: 14, mass: 1 });
    expect(PRESS_SPRING).toEqual({ stiffness: 500, damping: 18 });
    expect(PRESS_SCALE).toBe(1.14);
    expect(DRAG_THRESHOLD_PX).toBe(6);
    expect(DRAG_GIVE_PX).toBe(4);
  });

  it("stretches the bubble wider with speed, by speed / 1400, at most +55%, whichever way it moves", () => {
    expect(stretchX(0)).toBe(1);
    expect(stretchX(700)).toBeCloseTo(1.5, 10);
    expect(stretchX(-700)).toBeCloseTo(1.5, 10);
    expect(stretchX(770)).toBeCloseTo(1.55, 10);
    expect(stretchX(5000)).toBeCloseTo(1.55, 10);
  });

  it("flattens the bubble with speed, by speed / 2800, at most -28%", () => {
    expect(squashY(0)).toBe(1);
    expect(squashY(560)).toBeCloseTo(0.8, 10);
    expect(squashY(-560)).toBeCloseTo(0.8, 10);
    expect(squashY(784)).toBeCloseTo(0.72, 10);
    expect(squashY(20000)).toBeCloseTo(0.72, 10);
  });

  it("lights the bubble exactly like the reference at rest, mid-way and at the peak", () => {
    expect(glowShadow(0)).toBe("0 0 10px 2px rgba(255,255,255,0), inset 0 0 0px rgba(255,255,255,0)");
    expect(glowShadow(1)).toBe("0 0 32px 6px rgba(255,255,255,0.75), inset 0 0 14px rgba(255,255,255,0.9)");
    expect(glowShadow(0.5)).toBe("0 0 21px 4px rgba(255,255,255,0.375), inset 0 0 7px rgba(255,255,255,0.45)");
    expect(glowOpacity(0)).toBe(0.4);
    expect(glowOpacity(1)).toBe(1);
    expect(glowBackground(1)).toBe("radial-gradient(60% 70% at 50% 40%, rgba(255,255,255,0.55), transparent 70%)");
  });

  it("bounces the chosen icon 1 -> .88 -> 1.05 -> 1 over .55s, and pulses the glow 0 -> 1 at 22% -> 0 over 1.1s", () => {
    expect(ICON_BOUNCE.keyframes.scale).toEqual([1, 0.88, 1.05, 1]);
    expect(ICON_BOUNCE.keyframes.y).toEqual([0, 1.5, -1, 0]);
    expect(ICON_BOUNCE.options.duration).toBe(0.55);
    expect(ICON_BOUNCE.options.times).toEqual([0, 0.3, 0.65, 1]);
    expect(GLOW_PULSE.options.duration).toBe(1.1);
    expect(GLOW_PULSE.options.times).toEqual([0, 0.22, 1]);
  });
});

describe("liquid tabs: wide bubbles and the edges of the bar", () => {
  it("leaves the reference's own 46px bubble exactly as the reference has it", () => {
    expect(stretchX(5000, 46)).toBeCloseTo(1.55, 10);
    expect(stretchX(700, 46)).toBeCloseTo(1.5, 10);
    expect(pressX(1.14, 46)).toBeCloseTo(1.14, 10);
  });

  it("caps what a wide bubble may add in width, so a tab with a word in it does not turn into a blob", () => {
    expect(stretchX(5000, 103)).toBeCloseTo(1 + 36 / 103, 10);
    expect(stretchX(5000, 320)).toBeCloseTo(1 + 36 / 320, 10);
    // slow movement is still proportional to speed, below the cap
    expect(stretchX(140, 103)).toBeCloseTo(1.1, 10);
    expect(pressX(1.14, 155)).toBeCloseTo(1 + 8 / 155, 10);
    expect(pressX(1, 155)).toBe(1);
  });

  const rest = { stretch: 1, press: 1, barWidth: 320 };

  it("draws the bubble where the spring says when nothing stretches it", () => {
    expect(bubbleSpan({ left: 100, width: 103, ...rest })).toEqual({ left: 100, width: 103 });
  });

  it("widens it around its centre, not around its left edge", () => {
    const s = bubbleSpan({ left: 100, width: 100, stretch: 1.3, press: 1, barWidth: 320 });
    expect(s.width).toBeCloseTo(130, 10);
    expect(s.left + s.width / 2).toBeCloseTo(150, 10);
  });

  it("holds it inside the bar plus 4px of give: it squashes against the end instead of leaving the pill", () => {
    // the spring overshoots the last tab of a 320px bar by 35px
    const right = bubbleSpan({ left: 250 + 35, width: 66, ...rest });
    expect(right.left + right.width).toBe(324);
    expect(right.width).toBeLessThan(66);
    const left = bubbleSpan({ left: -35, width: 66, ...rest });
    expect(left.left).toBe(-4);
    expect(left.left + left.width).toBeGreaterThan(0);
  });

  it("leaves everything alone while the bar's width is not known yet", () => {
    expect(bubbleSpan({ left: 900, width: 50, stretch: 1, press: 1, barWidth: 0 })).toEqual({ left: 900, width: 50 });
  });

  it("never returns a bubble narrower than 1px, whatever the spring does", () => {
    expect(bubbleSpan({ left: 2000, width: 50, ...rest }).width).toBeGreaterThanOrEqual(1);
    expect(bubbleSpan({ left: -2000, width: 50, ...rest }).width).toBeGreaterThanOrEqual(1);
  });
});

describe("liquid tabs: dragging the bubble", () => {
  // The reference bar: 195 px wide, 46 px bubble -> the bubble's left edge may go from -4 to 153.
  it("lets the bubble leave either end of the bar by 4px, no more", () => {
    expect(clampBubbleLeft(-100, 195, 46)).toBe(-4);
    expect(clampBubbleLeft(500, 195, 46)).toBe(153);
    expect(clampBubbleLeft(80, 195, 46)).toBe(80);
  });

  it("never inverts the range when the bubble is wider than the bar", () => {
    expect(clampBubbleLeft(10, 40, 60)).toBe(-4);
    expect(clampBubbleLeft(-30, 40, 60)).toBe(-4);
  });

  const spans = [
    { left: 4, width: 60 },
    { left: 66, width: 60 },
    { left: 128, width: 60, disabled: true },
    { left: 190, width: 60 },
  ];

  it("picks the tab under the pointer", () => {
    expect(tabIndexAt(10, spans)).toBe(0);
    expect(tabIndexAt(100, spans)).toBe(1);
    expect(tabIndexAt(220, spans)).toBe(3);
  });

  it("picks the nearest tab in a gap and the nearest enabled tab over a disabled one", () => {
    expect(tabIndexAt(65, spans)).toBe(0); // 1 px from tab 0's right edge, 1 px from tab 1's left: first wins
    expect(tabIndexAt(150, spans)).toBe(1); // inside the disabled tab: 24 px from tab 1, 40 px from tab 3
    expect(tabIndexAt(175, spans)).toBe(3); // inside the disabled tab, nearer to the last one
    expect(tabIndexAt(-50, spans)).toBe(0);
    expect(tabIndexAt(999, spans)).toBe(3);
  });

  it("says -1 when nothing can be chosen", () => {
    expect(tabIndexAt(10, [])).toBe(-1);
    expect(tabIndexAt(10, [{ left: 0, width: 50, disabled: true }])).toBe(-1);
  });
});
