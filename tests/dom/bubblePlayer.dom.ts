// @vitest-environment jsdom
// Puts the bubble's planned motion on screen (src/lib/bubblePlayer.ts). jsdom has neither Web Animations nor a frame
// clock, so both are replaced by controllable ones: a clock that only moves when the test says so, a queue of
// animation-frame callbacks the test runs by hand, and an `animate` that records the clips it is given. What is
// pinned: a change is planned once per frame and played as one transform clip that starts where the bubble is and
// ends where it comes to rest; the page keeps the resting transform the whole time; a drag is moved by frames
// instead; and where Web Animations is missing the bubble still gets there.

import { afterEach, describe, expect, it } from "vitest";
import { BubblePlayer, GlowPulse, playBounce, type PlayerEnv } from "@/lib/bubblePlayer";
import { poseCss } from "@/lib/liquidMotion";
import {
  BOUNCE_MS,
  GLOW_LAYER_COUNT,
  GLOW_MS,
  bounceKeyframes,
  glowLayerKeyframes,
  glowLevel,
} from "@/lib/liquidTabs";

interface Clip {
  target: Element;
  frames: Array<Record<string, unknown>>;
  options: Record<string, unknown>;
  cancelled: boolean;
  startTime: number | null;
  onfinish: (() => void) | null;
  cancel(): void;
}

function makeClock() {
  let time = 1000;
  let next = 0;
  const queue = new Map<number, () => void>();
  const env: PlayerEnv = {
    now: () => time,
    raf: (callback) => {
      next += 1;
      queue.set(next, callback);
      return next;
    },
    caf: (id) => {
      queue.delete(id);
    },
  };
  return {
    env,
    now: () => time,
    /** Time passes with no frame in it. */
    wait(ms: number) {
      time += ms;
    },
    /** A frame: time passes, then every callback asked for before it runs (callbacks asked for during it wait for the next). */
    frame(ms = 16) {
      time += ms;
      const due = [...queue.values()];
      queue.clear();
      for (const callback of due) callback();
    },
    waiting: () => queue.size,
  };
}

const clips: Clip[] = [];
const saved = Object.getOwnPropertyDescriptor(Element.prototype, "animate");

function installAnimate() {
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    writable: true,
    value(this: Element, frames: Array<Record<string, unknown>>, options: Record<string, unknown>) {
      const clip: Clip = {
        target: this,
        frames,
        options,
        cancelled: false,
        startTime: null,
        onfinish: null,
        cancel() {
          this.cancelled = true;
        },
      };
      clips.push(clip);
      return clip;
    },
  });
}

afterEach(() => {
  clips.length = 0;
  if (saved) Object.defineProperty(Element.prototype, "animate", saved);
  else delete (Element.prototype as unknown as Record<string, unknown>).animate;
});

// document.timeline exists in browsers; the player only sets a start time when it does
Object.defineProperty(document, "timeline", { configurable: true, value: { currentTime: 1000 } });

const BOX = { boxW: 64, boxH: 30, barW: 320 };

function ready(options: { animate?: boolean } = {}) {
  if (options.animate !== false) installAnimate();
  const clock = makeClock();
  const el = document.createElement("span");
  const player = new BubblePlayer(el, clock.env);
  player.setBox(BOX);
  player.jump({ left: 4, top: 4, width: 64, height: 30 });
  clock.frame();
  clips.length = 0;
  return { clock, el, player };
}

/** What an element reads back after being given this transform (jsdom, unlike a browser, writes scale(1, 1) as scale(1)). */
function held(css: string): string {
  const probe = document.createElement("span");
  probe.style.transform = css;
  return probe.style.transform;
}

const bubbleClips = (el: Element) => clips.filter((c) => c.target === el);
const last = <T,>(list: T[]) => list[list.length - 1]!;

describe("BubblePlayer: a change is planned once per frame and played as one transform clip", () => {
  it("does nothing at once; the clip is made when the next frame comes", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200, width: 64 });
    expect(clips).toHaveLength(0);
    expect(clock.waiting()).toBe(1);
    clock.frame();
    expect(bubbleClips(el)).toHaveLength(1);
  });

  it("the clip starts where the bubble is, ends where it comes to rest, and plays for as long as that takes", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200, width: 64 });
    clock.wait(7);
    const now = clock.now();
    clock.frame(0);
    const clip = bubbleClips(el)[0]!;
    expect(clip.options).toEqual({ duration: expect.any(Number), easing: "linear", fill: "both" });
    expect(clip.options.duration as number).toBeGreaterThan(1000);
    expect(clip.options.duration as number).toBeCloseTo(player.motion.restAt() - now, 6);
    expect(clip.frames[0]!.transform).toBe(poseCss(player.motion.pose(now, BOX)));
    expect(clip.frames[0]!.offset).toBe(0);
    expect(last(clip.frames).transform).toBe(poseCss(player.motion.restPose(BOX)));
    expect(last(clip.frames).transform).toBe("translate(200px, 4px) scale(1, 1)");
    expect(last(clip.frames).offset).toBe(1);
    const offsets = clip.frames.map((f) => f.offset as number);
    expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
  });

  it("starts the clip from the moment it was planned, not from whenever the browser gets round to it", () => {
    const { clock, el, player } = ready();
    player.move({ left: 120 });
    clock.frame(16);
    expect(bubbleClips(el)[0]!.startTime).toBe(clock.now());
  });

  it("keeps the resting transform on the element while the clip plays, so a removed clip leaves the bubble in the right place", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    expect(el.style.transform).toBe(held(poseCss(player.motion.restPose(BOX))));
  });

  it("several changes within one frame make one plan, from the final targets", () => {
    const { clock, el, player } = ready();
    player.move({ press: 1.14 });
    player.move({ left: 90, width: 100 });
    player.move({ left: 200 });
    player.move({ press: 1 });
    clock.frame();
    expect(bubbleClips(el)).toHaveLength(1);
    expect(last(bubbleClips(el)[0]!.frames).transform).toBe("translate(218px, 4px) scale(1.5625, 1)");
    expect(last(bubbleClips(el)[0]!.frames).transform).toBe(poseCss(player.motion.restPose(BOX)));
  });

  it("a change made while a clip plays replaces it, carrying on from where the bubble is by then", () => {
    const { clock, el, player } = ready();
    player.move({ left: 240 });
    clock.frame();
    const first = bubbleClips(el)[0]!;
    clock.wait(150);
    player.move({ left: 20 });
    expect(first.cancelled).toBe(false); // still on screen until the next frame replaces it
    const now = clock.now() + 4;
    clock.frame(4);
    expect(first.cancelled).toBe(true);
    const second = bubbleClips(el)[1]!;
    expect(second.frames[0]!.transform).toBe(poseCss(player.motion.pose(now, BOX)));
    // it is mid-flight towards 240 and heading right: the pose it starts from is neither at rest nor at the old origin
    const start = player.motion.state(now);
    expect(start.x).toBeGreaterThan(100);
    expect(start.vx).not.toBe(0);
  });

  it("a target it is already heading for plans nothing", () => {
    const { clock, player } = ready();
    player.move({ left: 120 });
    clock.frame();
    clips.length = 0;
    player.move({ left: 120 });
    expect(clock.waiting()).toBe(0);
    clock.frame();
    expect(clips).toHaveLength(0);
  });

  it("when the clip has finished it is cancelled, so nothing keeps holding the element, and the resting transform stays", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    const clip = bubbleClips(el)[0]!;
    clip.onfinish?.();
    expect(clip.cancelled).toBe(true);
    expect(el.style.transform).toBe(held("translate(200px, 4px) scale(1, 1)"));
  });

  it("a finish that was already on its way when the clip was replaced does not cancel the new one", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    const first = bubbleClips(el)[0]!;
    const arrives = first.onfinish!; // the browser had queued it before the clip was replaced
    player.move({ left: 20 });
    clock.frame();
    const second = bubbleClips(el)[1]!;
    arrives();
    expect(second.cancelled).toBe(false);
    // and the player still knows about it: the next plan takes it off the element instead of leaving it to play on
    player.move({ left: 120 });
    clock.frame();
    expect(second.cancelled).toBe(true);
    expect(bubbleClips(el)).toHaveLength(3);
  });

  it("does not write the same transform twice", () => {
    const { el, player } = ready();
    const writes: string[] = [];
    let value = el.style.transform;
    Object.defineProperty(el.style, "transform", {
      configurable: true,
      get: () => value,
      set: (v: string) => {
        writes.push(v);
        value = v;
      },
    });
    player.setBox({ ...BOX });
    player.jump({ left: 4 });
    player.jump({ top: 4 });
    expect(writes).toEqual([]);
    player.jump({ left: 30 });
    expect(writes).toHaveLength(1);
  });

  it("a different box (another item, another size) throws the clip away: it was planned for other numbers", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    const clip = bubbleClips(el)[0]!;
    const wider = { boxW: 100, boxH: 30, barW: 320 };
    player.setBox(wider);
    expect(clip.cancelled).toBe(true);
    const now = clock.now() + 16;
    clock.frame();
    expect(bubbleClips(el)).toHaveLength(2);
    // its scale is now relative to the new box: the bubble is 56 wide and the element 100
    expect(bubbleClips(el)[1]!.frames[0]!.transform).toBe(poseCss(player.motion.pose(now, wider)));
    expect(player.motion.pose(now, wider).sx).toBeLessThan(player.motion.pose(now, BOX).sx);
  });

  it("the same box again changes nothing", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    player.setBox({ ...BOX });
    expect(bubbleClips(el)[0]!.cancelled).toBe(false);
  });

  it("jump puts the bubble there at once: the clip goes, the transform is written now, no new clip is needed", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    const clip = bubbleClips(el)[0]!;
    player.jump({ left: 33, width: 64 });
    expect(clip.cancelled).toBe(true);
    expect(el.style.transform).toContain("translate(33px");
    expect(el.style.transform).toBe(held(poseCss(player.motion.restPose(BOX))));
    clips.length = 0;
    clock.frame();
    clock.frame();
    expect(clips).toHaveLength(0);
  });

  it("a bubble that is already at rest plans no clip", () => {
    const { clock, player } = ready();
    player.jump({ left: 100 });
    clock.frame();
    expect(clips).toHaveLength(0);
  });
});

describe("BubblePlayer: a drag is moved by frames, because its target moves with the pointer", () => {
  it("while dragging no clip is made; every frame the element goes where the springs are", () => {
    const { clock, el, player } = ready();
    player.setLive(true);
    const seen: string[] = [];
    for (let x = 20; x <= 160; x += 20) {
      player.move({ left: x, width: 64 });
      clock.frame();
      seen.push(el.style.transform);
    }
    expect(clips).toHaveLength(0);
    expect(new Set(seen).size).toBe(seen.length);
    // it follows the springs, a little behind the pointer
    expect(player.motion.state(clock.now()).x).toBeLessThan(160);
    expect(player.motion.state(clock.now()).x).toBeGreaterThan(20);
    // and the loop keeps asking for frames for as long as the drag lasts, even with nothing moving
    clock.wait(5000);
    clock.frame();
    expect(clock.waiting()).toBe(1);
  });

  it("starting to drag takes the bubble out of the clip it was in, without a jump", () => {
    const { clock, el, player } = ready();
    player.move({ left: 240 });
    clock.frame();
    const clip = bubbleClips(el)[0]!;
    clock.wait(100);
    player.setLive(true);
    expect(clip.cancelled).toBe(true);
    expect(el.style.transform).toBe(held(poseCss(player.motion.pose(clock.now(), BOX))));
  });

  it("when the drag ends a clip carries the bubble the rest of the way, from where it is", () => {
    const { clock, el, player } = ready();
    player.setLive(true);
    player.move({ left: 150, width: 64 });
    clock.frame();
    clock.frame();
    player.move({ left: 100 });
    player.setLive(false);
    expect(clips).toHaveLength(0);
    const now = clock.now() + 3;
    clock.frame(3);
    const clip = bubbleClips(el)[0]!;
    expect(clip.frames[0]!.transform).toBe(poseCss(player.motion.pose(now, BOX)));
    expect(last(clip.frames).transform).toBe("translate(100px, 4px) scale(1, 1)");
    // and the frame loop is over
    clips.length = 0;
    clock.frame();
    clock.frame();
    expect(clips).toHaveLength(0);
    expect(clock.waiting()).toBe(0);
  });
});

describe("BubblePlayer: where Web Animations is missing the bubble still gets there", () => {
  it("moves by frames until every spring is at rest, writes the resting transform, then stops asking for frames", () => {
    const { clock, el, player } = ready({ animate: false });
    player.move({ left: 200, width: 64 });
    clock.frame();
    expect(el.style.transform).not.toBe(held("translate(200px, 4px) scale(1, 1)"));
    let frames = 0;
    while (clock.waiting() > 0 && frames < 400) {
      clock.frame();
      frames += 1;
    }
    expect(frames).toBeGreaterThan(40);
    expect(frames).toBeLessThan(200);
    expect(el.style.transform).toBe(held("translate(200px, 4px) scale(1, 1)"));
    expect(clock.waiting()).toBe(0);
  });

  it("a new target while the frame loop is running takes the loop over: there is never more than one", () => {
    const { clock, player } = ready({ animate: false });
    player.move({ left: 200 });
    clock.frame();
    clock.frame();
    expect(clock.waiting()).toBe(1);
    player.move({ left: 20 });
    clock.frame(); // the new plan starts its own loop in this frame
    expect(clock.waiting()).toBe(1);
    player.move({ left: 120 });
    clock.frame();
    clock.frame();
    expect(clock.waiting()).toBe(1);
  });

  it("the first frame of the fallback already shows the bubble where the springs have it, not at its destination", () => {
    const { clock, el, player } = ready({ animate: false });
    player.move({ left: 240, width: 64 });
    const now = clock.now() + 16;
    clock.frame(16);
    expect(el.style.transform).toBe(held(poseCss(player.motion.pose(now, BOX))));
    expect(el.style.transform).not.toContain("translate(240px");
  });
});

describe("BubblePlayer: letting go", () => {
  it("destroy cancels the clip and the frames, and nothing that comes after does anything", () => {
    const { clock, el, player } = ready();
    player.move({ left: 200 });
    clock.frame();
    const clip = bubbleClips(el)[0]!;
    player.move({ left: 20 });
    player.destroy();
    expect(clip.cancelled).toBe(true);
    expect(clock.waiting()).toBe(0);
    clips.length = 0;
    player.move({ left: 100 });
    player.jump({ left: 3 });
    player.setBox({ boxW: 80, boxH: 30, barW: 320 });
    player.setLive(true);
    clock.frame();
    expect(clips).toHaveLength(0);
    expect(clock.waiting()).toBe(0);
  });

  it("destroy in the middle of a drag stops the frame loop", () => {
    const { clock, player } = ready();
    player.setLive(true);
    player.move({ left: 100 });
    expect(clock.waiting()).toBe(1);
    player.destroy();
    expect(clock.waiting()).toBe(0);
  });
});

function glowRig() {
  installAnimate();
  const wrap = document.createElement("span");
  for (let i = 0; i < GLOW_LAYER_COUNT; i += 1) wrap.appendChild(document.createElement("span"));
  return { wrap, pulse: new GlowPulse(wrap), layers: Array.from(wrap.children) };
}

describe("GlowPulse: the light is a clip of opacity on each layer, nothing is repainted", () => {
  it("plays one opacity clip per layer, all for 1.1 s, starting together", () => {
    const { pulse, layers } = glowRig();
    pulse.play(1000);
    expect(clips).toHaveLength(GLOW_LAYER_COUNT);
    clips.forEach((clip, k) => {
      expect(clip.target).toBe(layers[k]);
      expect(clip.options).toEqual({ duration: GLOW_MS, easing: "linear" });
      expect(clip.frames).toEqual(glowLayerKeyframes(k, 0));
    });
  });

  it("animates nothing but opacity (anything else would be repainted by the page every frame)", () => {
    const { pulse } = glowRig();
    pulse.play(0);
    for (const clip of clips) for (const frame of clip.frames) expect(Object.keys(frame).sort()).toEqual(["offset", "opacity"]);
  });

  it("a pulse started while the glow is lit carries on from the level it had, and stops the first", () => {
    const { pulse } = glowRig();
    pulse.play(0);
    const first = [...clips];
    clips.length = 0;
    const at = 0.2 * GLOW_MS;
    expect(pulse.level(at)).toBeCloseTo(glowLevel(0.2), 10);
    pulse.play(at);
    for (const clip of first) expect(clip.cancelled).toBe(true);
    expect(clips).toHaveLength(GLOW_LAYER_COUNT);
    clips.forEach((clip, k) => expect(clip.frames).toEqual(glowLayerKeyframes(k, glowLevel(0.2))));
    // so the layer for that level is lit from the very first keyframe, not dark
    expect(clips.some((clip) => (clip.frames[0]!.opacity as number) > 0)).toBe(true);
  });

  it("is dark again once the pulse is over, and a pulse after that starts from dark", () => {
    const { pulse } = glowRig();
    pulse.play(0);
    expect(pulse.level(GLOW_MS + 1)).toBe(0);
    clips[0]!.onfinish?.();
    expect(pulse.level(100)).toBe(0);
    clips.length = 0;
    pulse.play(5000);
    clips.forEach((clip, k) => expect(clip.frames).toEqual(glowLayerKeyframes(k, 0)));
  });

  it("stop cancels every layer's clip", () => {
    const { pulse } = glowRig();
    pulse.play(0);
    const made = [...clips];
    pulse.stop();
    for (const clip of made) expect(clip.cancelled).toBe(true);
  });

  it("does nothing, and does not throw, without the layers or without Web Animations", () => {
    installAnimate();
    const empty = document.createElement("span");
    expect(() => new GlowPulse(empty).play(0)).not.toThrow();
    expect(clips).toHaveLength(0);
    delete (Element.prototype as unknown as Record<string, unknown>).animate;
    const { wrap } = glowRig();
    delete (Element.prototype as unknown as Record<string, unknown>).animate;
    expect(() => new GlowPulse(wrap).play(0)).not.toThrow();
  });
});

describe("playBounce: the chosen label squashes, pops and settles", () => {
  it("plays framer's bounce for .55 s and hands the clip back", () => {
    installAnimate();
    const label = document.createElement("span");
    const clip = playBounce(label, null) as unknown as Clip;
    expect(clips).toHaveLength(1);
    expect(clip.target).toBe(label);
    expect(clip.frames).toEqual(bounceKeyframes());
    expect(clip.options).toEqual({ duration: BOUNCE_MS, easing: "linear" });
  });

  it("a second bounce stops the first", () => {
    installAnimate();
    const label = document.createElement("span");
    const first = playBounce(label, null) as unknown as Clip;
    playBounce(label, first as unknown as Animation);
    expect(first.cancelled).toBe(true);
  });

  it("is a no-op without Web Animations", () => {
    const label = document.createElement("span");
    delete (Element.prototype as unknown as Record<string, unknown>).animate;
    expect(playBounce(label, null)).toBeNull();
  });
});
