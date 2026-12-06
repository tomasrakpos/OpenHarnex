/**
 * Puts the bubble's planned motion (`liquidMotion.ts`) on screen.
 *
 * Two ways of moving the element, one source of truth:
 *
 *  - A tap or a keyboard choice is played by the browser: the whole path is handed over as `transform` keyframes
 *    (Web Animations), which the browser runs on its compositor thread. From then on nothing runs in the page's
 *    main thread for the bubble, so a busy main thread cannot make it stutter.
 *  - A drag changes its target on every pointer move, so there the element is moved by a small per-frame loop
 *    that reads the same springs. The same loop is the fallback where Web Animations is not available.
 *
 * Whenever something changes (a new target, a new box), the path is planned again from where the bubble is right
 * now, at the speed it has, exactly as a spring retargeted in flight would continue. Several changes in one frame
 * make one plan: it is made in the next animation frame, just before the browser paints.
 */

import {
  BubbleMotion,
  poseCss,
  type BubbleBox,
  type BubblePose,
  type BubbleTargets,
} from "@/lib/liquidMotion";
import {
  BOUNCE_MS,
  GLOW_LAYER_COUNT,
  GLOW_MS,
  bounceKeyframes,
  glowLayerKeyframes,
  glowLevel,
} from "@/lib/liquidTabs";

export interface PlayerEnv {
  now(): number;
  raf(callback: () => void): number;
  caf(id: number): void;
}

export function browserEnv(): PlayerEnv {
  return {
    now: () => performance.now(),
    raf: (callback) => window.requestAnimationFrame(callback),
    caf: (id) => window.cancelAnimationFrame(id),
  };
}

function canAnimate(el: Element): boolean {
  return typeof (el as Element & { animate?: unknown }).animate === "function";
}

function stopAnimation(animation: Animation | null): void {
  if (!animation) return;
  animation.onfinish = null;
  try {
    animation.cancel();
  } catch {
    // an animation of an element that has just left the page: nothing to stop
  }
}

export class BubblePlayer {
  readonly motion = new BubbleMotion();
  private readonly el: HTMLElement;
  private readonly env: PlayerEnv;
  private box: BubbleBox = { boxW: 1, boxH: 1, barW: 0 };
  private animation: Animation | null = null;
  private planFrame = 0;
  private liveFrame = 0;
  private live = false;
  private gone = false;
  private written = "";

  constructor(el: HTMLElement, env: PlayerEnv = browserEnv()) {
    this.el = el;
    this.env = env;
  }

  /** The element's real size and the width of the bar. Whatever was planned for other numbers is thrown away. */
  setBox(box: BubbleBox): void {
    const b = this.box;
    if (b.boxW === box.boxW && b.boxH === box.boxH && b.barW === box.barW) return;
    this.box = { ...box };
    this.restart();
  }

  currentBox(): BubbleBox {
    return this.box;
  }

  /** Put the given axes at their targets at once. */
  jump(targets: Partial<BubbleTargets>): void {
    this.motion.jump(targets);
    this.restart();
  }

  /** Send the given axes towards their targets on their springs. */
  move(targets: Partial<BubbleTargets>): void {
    if (this.gone) return;
    if (this.motion.retarget(this.env.now(), targets)) this.schedule();
  }

  /** Dragging: the element follows the springs frame by frame instead of playing a plan. */
  setLive(on: boolean): void {
    if (this.gone || on === this.live) return;
    this.live = on;
    if (on) {
      this.cancelPlan();
      stopAnimation(this.animation);
      this.animation = null;
      this.liveTick();
    } else {
      this.cancelLive();
      this.schedule();
    }
  }

  destroy(): void {
    this.gone = true;
    this.cancelPlan();
    this.cancelLive();
    stopAnimation(this.animation);
    this.animation = null;
  }

  // ── internals ──────────────────────────────────────────────────────────────────────────────────────

  /** Drop what is playing, show where the bubble is, and make a new plan. */
  private restart(): void {
    if (this.gone) return;
    stopAnimation(this.animation);
    this.animation = null;
    this.write(this.motion.pose(this.env.now(), this.box));
    if (this.live) {
      if (!this.liveFrame) this.liveFrame = this.env.raf(this.liveTick);
    } else {
      this.schedule();
    }
  }

  private schedule(): void {
    if (this.gone) return;
    if (this.live) {
      if (!this.liveFrame) this.liveFrame = this.env.raf(this.liveTick);
      return;
    }
    if (!this.planFrame) this.planFrame = this.env.raf(this.play);
  }

  private cancelPlan(): void {
    if (this.planFrame) this.env.caf(this.planFrame);
    this.planFrame = 0;
  }

  private cancelLive(): void {
    if (this.liveFrame) this.env.caf(this.liveFrame);
    this.liveFrame = 0;
  }

  private write(pose: BubblePose): void {
    const css = poseCss(pose);
    if (css === this.written) return;
    this.written = css;
    this.el.style.transform = css;
  }

  private play = (): void => {
    this.planFrame = 0;
    if (this.gone || this.live) return;
    const now = this.env.now();
    stopAnimation(this.animation);
    this.animation = null;
    const plan = this.motion.plan(now, this.box);
    if (!plan) {
      this.write(this.motion.restPose(this.box));
      return;
    }
    if (!canAnimate(this.el)) {
      this.liveTick();
      return;
    }
    // Where it ends up stays on the element, so whatever happens to the animation, the bubble is in the right place.
    this.write(plan.rest);
    const animation = this.el.animate(
      plan.frames.map((frame) => ({ transform: poseCss(frame.pose), offset: frame.at / plan.duration })),
      { duration: plan.duration, easing: "linear", fill: "both" },
    );
    try {
      // The plan starts from where the bubble is NOW, not from the frame the browser happens to start the clip in.
      if (typeof document.timeline?.currentTime === "number") animation.startTime = now;
    } catch {
      // a browser that will not take a start time plays the clip from its first frame: at most one frame late
    }
    animation.onfinish = () => {
      if (this.animation !== animation) return;
      this.animation = null;
      stopAnimation(animation);
    };
    this.animation = animation;
  };

  private liveTick = (): void => {
    // (called by a frame, or by a new plan that takes the loop over: never leave two loops running)
    if (this.liveFrame) this.env.caf(this.liveFrame);
    this.liveFrame = 0;
    if (this.gone) return;
    const now = this.env.now();
    this.write(this.motion.pose(now, this.box));
    if (this.live || !this.motion.isSettled(now)) this.liveFrame = this.env.raf(this.liveTick);
  };
}

// ── the glow ─────────────────────────────────────────────────────────────────────────────────────────────

const glowCache: Array<ReturnType<typeof glowLayerKeyframes>> = [];

function layerFrames(k: number, from: number) {
  if (from !== 0) return glowLayerKeyframes(k, from);
  return (glowCache[k] ??= glowLayerKeyframes(k, 0));
}

/**
 * The light that runs over the bubble after a choice. The glow is a stack of layers (see `glowLayers`), each painted
 * once; the pulse only plays an opacity clip on each of them, which the browser runs on its compositor, so nothing
 * is repainted and no script runs while it plays. A pulse that starts while another is still running carries on
 * from the level the first had reached.
 */
export class GlowPulse {
  private readonly layers: HTMLElement;
  private runs: Animation[] = [];
  private startedAt = 0;
  private from = 0;
  private running = false;

  /** `layers`: the element holding the glow layers, in order (weakest first). */
  constructor(layers: HTMLElement) {
    this.layers = layers;
  }

  /** How lit it is at `now` (0 when no pulse is running). */
  level(now: number): number {
    if (!this.running) return 0;
    return glowLevel((now - this.startedAt) / GLOW_MS, this.from);
  }

  play(now: number): void {
    const layers = Array.from(this.layers.children) as HTMLElement[];
    if (layers.length !== GLOW_LAYER_COUNT || !canAnimate(layers[0]!)) return;
    const from = this.level(now);
    this.stop();
    const timing: KeyframeAnimationOptions = { duration: GLOW_MS, easing: "linear" };
    const runs = layers.map((layer, k) => layer.animate(layerFrames(k, from), timing));
    runs[0]!.onfinish = () => {
      if (this.runs[0] === runs[0]) this.running = false;
    };
    this.runs = runs;
    this.from = from;
    this.startedAt = now;
    this.running = true;
  }

  stop(): void {
    for (const run of this.runs) stopAnimation(run);
    this.runs = [];
    this.running = false;
  }
}

// ── the label ────────────────────────────────────────────────────────────────────────────────────────────

let bounce: ReturnType<typeof bounceKeyframes> | null = null;

/** The chosen label squashes, pops and settles. Returns the animation, to cancel it if another choice follows. */
export function playBounce(label: HTMLElement, previous: Animation | null): Animation | null {
  stopAnimation(previous);
  if (!canAnimate(label)) return null;
  bounce ??= bounceKeyframes();
  return label.animate(bounce, { duration: BOUNCE_MS, easing: "linear" });
}
