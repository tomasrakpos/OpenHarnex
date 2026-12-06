// The feel of the liquid tab bar, pinned number by number against the reference nav it was taken from.
import { describe, expect, it } from "vitest";
import { cubicBezier as framerBezier, easeOut, keyframes } from "framer-motion";
import {
  BOUNCE_MS,
  BUBBLE_SPRING,
  DRAG_GIVE_PX,
  DRAG_THRESHOLD_PX,
  GLOW_LAYER_COUNT,
  GLOW_MS,
  GLOW_PULSE,
  GLOW_SAMPLE_MS,
  ICON_BOUNCE,
  PRESS_SCALE,
  PRESS_SPRING,
  bounceKeyframes,
  bubbleSpan,
  clampBubbleLeft,
  cubicBezier,
  glowBackground,
  glowLayerIndex,
  glowLayerKeyframes,
  glowLayerOpacity,
  glowLayers,
  glowLevel,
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

describe("liquid tabs: the glow and the bounce are played by the browser, and are the ones framer used to play", () => {
  it("cubicBezier is the easing the browser and framer use", () => {
    const ease = cubicBezier(0, 0, 0.58, 1);
    const bounce = cubicBezier(...(ICON_BOUNCE.options.ease as [number, number, number, number]));
    const bounceRef = framerBezier(...(ICON_BOUNCE.options.ease as [number, number, number, number]));
    for (let p = 0; p <= 1.0001; p += 0.01) {
      expect(ease(p)).toBeCloseTo(easeOut(p), 5);
      expect(bounce(p)).toBeCloseTo(bounceRef(p), 5);
    }
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
  });

  it("cubicBezier copes with curves that are flat at an end, where a plain Newton step cannot find its way", () => {
    const curves: Array<[number, number, number, number]> = [
      [0.9, 0, 0.1, 1],
      [1, 0, 0, 1],
      [0.05, 0.9, 0.95, 0.1],
      [0.42, 0, 0.58, 1],
    ];
    for (const curve of curves) {
      const mine = cubicBezier(...curve);
      const theirs = framerBezier(...curve);
      for (let p = 0.001; p < 1; p += 0.007) expect(mine(p), `curve ${curve} at ${p}`).toBeCloseTo(theirs(p), 3);
    }
  });

  it("lasts 1.1 s for the glow and .55 s for the bounce", () => {
    expect(GLOW_MS).toBeCloseTo(1100, 9);
    expect(BOUNCE_MS).toBeCloseTo(550, 9);
  });

  it("glowLevel is the glow framer animated: 0 -> 1 at 22 % -> 0, each leg easing out", () => {
    const reference = keyframes({ keyframes: [0, 1, 0], times: GLOW_PULSE.options.times as unknown as number[], ease: "easeOut", duration: GLOW_MS });
    for (let ms = 0; ms <= GLOW_MS; ms += 11) expect(glowLevel(ms / GLOW_MS)).toBeCloseTo(reference.next(ms).value, 4);
    expect(glowLevel(0)).toBe(0);
    expect(glowLevel(0.22)).toBeCloseTo(1, 10);
    expect(glowLevel(1)).toBe(0);
  });

  it("a pulse that starts while the glow is still lit carries on from that level instead of dropping to dark", () => {
    const reference = keyframes({ keyframes: [0.6, 1, 0], times: GLOW_PULSE.options.times as unknown as number[], ease: "easeOut", duration: GLOW_MS });
    for (let ms = 0; ms <= GLOW_MS; ms += 11) expect(glowLevel(ms / GLOW_MS, 0.6)).toBeCloseTo(reference.next(ms).value, 4);
    expect(glowLevel(0, 0.6)).toBe(0.6);
  });

  it("the glow is a stack of layers, weakest first, each painted at the top of its range of levels", () => {
    const layers = glowLayers();
    expect(layers).toHaveLength(GLOW_LAYER_COUNT);
    expect(layers.map((l) => l.ref)).toEqual(Array.from({ length: GLOW_LAYER_COUNT }, (_, k) => (k + 1) / GLOW_LAYER_COUNT));
    expect(layers[GLOW_LAYER_COUNT - 1]!.wash).toBe(glowBackground(1));
    const blur = (shadow: string) => Number(/^0 0 ([\d.]+)px/.exec(shadow)![1]);
    for (let k = 1; k < layers.length; k += 1) expect(blur(layers[k]!.shadow)).toBeGreaterThan(blur(layers[k - 1]!.shadow));
    // a layer's halo is the glow's halo at the middle of its range of levels (blur 10 + 22 g, spread 2 + 4 g),
    // so none is further than half a range from the real thing; its colours are those of the top of the range
    layers.forEach((layer, k) => {
      const mid = (k + 0.5) / GLOW_LAYER_COUNT;
      expect(blur(layer.shadow)).toBeCloseTo(10 + 22 * mid, 2);
      expect(layer.shadow).toContain(`${+(2 + 4 * mid).toFixed(2)}px rgba(255,255,255,${+(0.75 * layer.ref).toFixed(3)})`);
      expect(layer.shadow).toContain(`inset 0 0 ${+(14 * mid).toFixed(2)}px rgba(255,255,255,${+(0.9 * layer.ref).toFixed(3)})`);
      expect(layer.wash).toBe(glowBackground(layer.ref));
    });
  });

  it("the glow is sampled at least 100 times a second, so a layer's short lit stretch is not smeared", () => {
    expect(1000 / GLOW_SAMPLE_MS).toBeGreaterThanOrEqual(100);
  });

  it("the layer for a level is the one whose range holds it (the top of a range belongs to that range)", () => {
    expect(glowLayerIndex(0.0001)).toBe(0);
    expect(glowLayerIndex(1 / GLOW_LAYER_COUNT)).toBe(0);
    expect(glowLayerIndex(1 / GLOW_LAYER_COUNT + 0.001)).toBe(1);
    expect(glowLayerIndex(0.5)).toBe(GLOW_LAYER_COUNT / 2 - 1);
    expect(glowLayerIndex(1)).toBe(GLOW_LAYER_COUNT - 1);
  });

  it("at any level exactly one layer is lit, and it comes out as the one-layer glow did", () => {
    const layers = glowLayers();
    for (let g = 0.005; g <= 1.0001; g += 0.0073) {
      const level = Math.min(1, g);
      const lit = layers.map((_, k) => glowLayerOpacity(k, level)).map((o, k) => [k, o] as const).filter(([, o]) => o > 0);
      expect(lit.length, `level ${level}`).toBe(1);
      const [k, opacity] = lit[0]!;
      expect(k).toBe(glowLayerIndex(level));
      expect(opacity).toBeLessThanOrEqual(1);
      // painted alpha x opacity = the glow's alpha at this level, whatever the layer was painted at
      expect(layers[k]!.ref * opacity).toBeCloseTo(level * glowOpacity(level), 3);
    }
    expect(layers.map((_, k) => glowLayerOpacity(k, 0))).toEqual(new Array(GLOW_LAYER_COUNT).fill(0));
  });

  it("each layer's opacity clip is the glow level run through that rule, sampled at 120 Hz and cut to where it is lit", () => {
    const steps = Math.round(GLOW_MS / GLOW_SAMPLE_MS);
    for (let k = 0; k < GLOW_LAYER_COUNT; k += 1) {
      for (const from of [0, 0.45]) {
        const frames = glowLayerKeyframes(k, from);
        expect(frames[0]!.offset).toBe(0);
        expect(frames[frames.length - 1]!.offset).toBe(1);
        for (let i = 1; i < frames.length; i += 1) expect(frames[i]!.offset as number).toBeGreaterThan(frames[i - 1]!.offset);
        for (const f of frames) {
          const opacity = f.opacity as number;
          expect(opacity).toBeGreaterThanOrEqual(0);
          expect(opacity).toBeLessThanOrEqual(1);
          expect(opacity).toBe(glowLayerOpacity(k, glowLevel(f.offset, from)));
        }
        // nothing lit is left out: every sample with opacity has its keyframe
        const kept = new Set(frames.map((f) => Math.round(f.offset * steps)));
        for (let i = 0; i <= steps; i += 1) if (glowLayerOpacity(k, glowLevel(i / steps, from)) > 0) expect(kept.has(i)).toBe(true);
      }
    }
    // a layer that is lit only briefly has a handful of keyframes, not a hundred
    expect(glowLayerKeyframes(GLOW_LAYER_COUNT - 1).length).toBeLessThan(40);
  });

  it("when the browser draws a straight line between two keyframes it gets every sample right, dark stretches included", () => {
    const steps = Math.round(GLOW_MS / GLOW_SAMPLE_MS);
    for (let k = 0; k < GLOW_LAYER_COUNT; k += 1) {
      for (const from of [0, 0.3, 0.8]) {
        const frames = glowLayerKeyframes(k, from);
        for (let i = 0; i <= steps; i += 1) {
          const offset = i / steps;
          let j = 0;
          while (j + 1 < frames.length && frames[j + 1]!.offset <= offset + 1e-12) j += 1;
          const a = frames[j]!;
          const b = frames[Math.min(j + 1, frames.length - 1)]!;
          const w = b.offset > a.offset ? (offset - a.offset) / (b.offset - a.offset) : 0;
          const drawn = (a.opacity as number) + ((b.opacity as number) - (a.opacity as number)) * w;
          expect(drawn, `layer ${k} from ${from} at sample ${i}`).toBeCloseTo(glowLayerOpacity(k, glowLevel(offset, from)), 9);
        }
      }
    }
  });

  it("the layers put together are the glow: at every sample the lit alpha is the old one-layer glow's alpha", () => {
    const steps = Math.round(GLOW_MS / GLOW_SAMPLE_MS);
    const clips = Array.from({ length: GLOW_LAYER_COUNT }, (_, k) => glowLayerKeyframes(k));
    const at = (k: number, offset: number) => (clips[k]!.find((f) => Math.abs(f.offset - offset) < 1e-9)?.opacity as number | undefined) ?? 0;
    for (let i = 0; i <= steps; i += 1) {
      const g = glowLevel(i / steps);
      let alpha = 0;
      glowLayers().forEach((layer, k) => (alpha += layer.ref * at(k, i / steps)));
      expect(alpha).toBeCloseTo(g * glowOpacity(g), 3);
    }
  });

  it("the bounce is framer's: scale 1 -> .88 -> 1.05 -> 1 and a 1.5px dip, easing out between each pair of keyframes", () => {
    const frames = bounceKeyframes();
    expect(frames.map((f) => f.offset)).toEqual([0, 0.3, 0.65, 1]);
    expect(frames.map((f) => f.transform)).toEqual([
      "translateY(0px) scale(1)",
      "translateY(1.5px) scale(0.88)",
      "translateY(-1px) scale(1.05)",
      "translateY(0px) scale(1)",
    ]);
    expect(frames[0]!.easing).toBe("cubic-bezier(0.22, 1, 0.36, 1)");
    expect(frames[3]!.easing).toBeUndefined();
    // what the browser draws at any moment equals what framer drew
    const ease = cubicBezier(...(ICON_BOUNCE.options.ease as [number, number, number, number]));
    const times = ICON_BOUNCE.options.times;
    const scaleRef = keyframes({ keyframes: ICON_BOUNCE.keyframes.scale, times, ease: [...ICON_BOUNCE.options.ease], duration: BOUNCE_MS });
    const yRef = keyframes({ keyframes: ICON_BOUNCE.keyframes.y, times, ease: [...ICON_BOUNCE.options.ease], duration: BOUNCE_MS });
    for (let ms = 0; ms <= BOUNCE_MS; ms += 5) {
      const p = ms / BOUNCE_MS;
      let i = 0;
      while (i + 1 < times.length - 1 && p > times[i + 1]!) i += 1;
      const local = ease((p - times[i]!) / (times[i + 1]! - times[i]!));
      const scale = ICON_BOUNCE.keyframes.scale[i]! + (ICON_BOUNCE.keyframes.scale[i + 1]! - ICON_BOUNCE.keyframes.scale[i]!) * local;
      const y = ICON_BOUNCE.keyframes.y[i]! + (ICON_BOUNCE.keyframes.y[i + 1]! - ICON_BOUNCE.keyframes.y[i]!) * local;
      expect(scale).toBeCloseTo(scaleRef.next(ms).value, 4);
      expect(y).toBeCloseTo(yRef.next(ms).value, 4);
    }
  });
});
