"use client";

/**
 * The liquid tab bar: a glass pill with a bubble that follows the chosen item like jelly.
 *
 * Everything that switches between a few options (tabs, segmented choices, theme / colour / language) draws
 * itself with this, so the site has one switcher, not a dozen:
 *
 *   - the bubble takes the size of the chosen item and springs to it (overshoots, wobbles back); while it
 *     travels it stretches with its speed and flattens;
 *   - pressing the bar swells the bubble, choosing lights it up, and the chosen label bounces;
 *   - the bubble can be grabbed and dragged; letting go on another item chooses that item;
 *   - with reduced motion on, the bubble simply jumps and nothing wobbles.
 *
 * It decorates; it does not decide. Items stay the real buttons of whoever renders them (Radix tabs, a plain
 * button), so keyboard use, screen readers and every existing handler work exactly as before. A drag ends by
 * pressing the item under the pointer, the way a tap would.
 */

import * as React from "react";
import {
  animate,
  motion,
  useAnimate,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
} from "framer-motion";
import {
  BUBBLE_SIZE_SPRING,
  BUBBLE_SPRING,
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
  squashY,
  stretchX,
  tabIndexAt,
  type TabSpan,
} from "@/lib/liquidTabs";
import { useThemeFlags } from "@/lib/useThemeFlags";
import styles from "@/components/ui/jelly-nav.module.css";

/** Marks an element as one of the bar's choices. */
export const JELLY_ITEM_ATTR = "data-jelly-item";
/** The value an item stands for; the bar's `active` prop names one of these. */
export const JELLY_VALUE_ATTR = "data-jelly-value";

function jellyClass(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

/** The look of one choice (size, colours, focus ring) for items that are not rendered by JellyItem. */
export const jellyItemClass = styles.item as string;

function mergeRefs<T>(...refs: Array<React.Ref<T> | undefined>) {
  return (node: T | null) => {
    for (const ref of refs) {
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as React.MutableRefObject<T | null>).current = node;
    }
  };
}

interface LocalRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function itemsOf(bar: HTMLElement): HTMLElement[] {
  return Array.from(bar.querySelectorAll<HTMLElement>(`[${JELLY_ITEM_ATTR}]`));
}

function findItem(bar: HTMLElement, value: string): HTMLElement | null {
  for (const el of itemsOf(bar)) if (el.getAttribute(JELLY_VALUE_ATTR) === value) return el;
  return null;
}

function isDisabled(el: HTMLElement): boolean {
  return (
    (el as HTMLButtonElement).disabled === true ||
    el.getAttribute("aria-disabled") === "true" ||
    el.hasAttribute("data-disabled")
  );
}

/**
 * Where `el` sits inside `bar`, in the bar's own pixels. Offsets ignore ancestor transforms (a dialog that is
 * zooming in, a scaled preview) and read the same in LTR and RTL; walking the offset parents keeps it right
 * when an item is wrapped in something positioned.
 */
function localRect(bar: HTMLElement, el: HTMLElement): LocalRect {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = el;
  while (node && node !== bar) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { left, top, width: el.offsetWidth, height: el.offsetHeight };
}

/** Press and release an item the way a tap would, so whatever it does on a tap happens. */
function pressItem(item: HTMLElement): void {
  const init: MouseEventInit = { bubbles: true, cancelable: true, composed: true, button: 0 };
  item.dispatchEvent(new MouseEvent("mousedown", init));
  item.dispatchEvent(new MouseEvent("mouseup", init));
  item.click();
}

/** Swallow the click the browser sends after a drag, so letting go over an item does not also tap it. */
function swallowNextClick(target: HTMLElement): void {
  const stop = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
  };
  target.addEventListener("click", stop, { capture: true, once: true });
  window.setTimeout(() => target.removeEventListener("click", stop, { capture: true }), 0);
}

export interface JellyBarProps extends React.HTMLAttributes<HTMLDivElement> {
  /** The `data-jelly-value` of the chosen item. `null` / `undefined`: nothing is chosen, the bubble hides. */
  active: string | null | undefined;
  /** Let the bubble be grabbed and dragged. Off for bars that scroll sideways, where a drag means scrolling. */
  drag?: boolean;
  /** A drag ended over another item. Default: press that item, as a tap would. */
  onPick?: (item: HTMLElement) => void;
}

export const JellyBar = React.forwardRef<HTMLDivElement, JellyBarProps>(function JellyBar(
  { active, drag = true, onPick, className, children, onPointerDown, ...rest },
  forwardedRef,
) {
  const reduced = useReducedMotion() ?? false;
  const { lowPerf } = useThemeFlags();

  const barRef = React.useRef<HTMLDivElement | null>(null);
  const bubbleRef = React.useRef<HTMLSpanElement | null>(null);

  // Left / top / width / height the bubble is heading to. Position wobbles; size settles more calmly.
  const x = useSpring(0, BUBBLE_SPRING);
  const y = useSpring(0, BUBBLE_SIZE_SPRING);
  const w = useSpring(0, BUBBLE_SIZE_SPRING);
  const h = useSpring(0, BUBBLE_SIZE_SPRING);
  const press = useSpring(1, PRESS_SPRING);
  // The size the element really has (it takes the chosen item's size at once); the rest is drawn with scale.
  const boxW = useMotionValue(1);
  const boxH = useMotionValue(1);
  const barW = useMotionValue(0);
  const glow = useMotionValue(0);

  const velocity = useVelocity(x);
  const stretch = useTransform([velocity, w], ([v, vw]: number[]) => stretchX(v!, vw!));
  const squash = useTransform(velocity, squashY);
  const span = (inputs: number[]) =>
    bubbleSpan({ left: inputs[0]!, width: inputs[1]!, stretch: inputs[2]!, press: inputs[3]!, barWidth: inputs[4]! });
  const scaleX = useTransform([x, w, stretch, press, barW, boxW], (v: number[]) => span(v).width / v[5]!);
  const moveX = useTransform([x, w, stretch, press, barW, boxW], (v: number[]) => {
    const s = span(v);
    return s.left + s.width / 2 - v[5]! / 2;
  });
  const scaleY = useTransform([h, boxH, squash, press], ([vh, bh, sq, p]: number[]) => (vh! / bh!) * sq! * p!);
  const moveY = useTransform([y, h, boxH], ([vy, vh, bh]: number[]) => vy! + vh! / 2 - bh! / 2);
  const glowLight = useTransform(glow, glowShadow);
  const glowAlpha = useTransform(glow, glowOpacity);
  const glowWash = useTransform(glow, glowBackground);

  const activeRef = React.useRef<string | null>(active ?? null);
  activeRef.current = active ?? null;
  const reducedRef = React.useRef(reduced);
  reducedRef.current = reduced;

  const target = React.useRef<LocalRect | null>(null);
  const placed = React.useRef(false);

  /** Send the bubble to the chosen item: with the spring, or at once. Does nothing if it is already there. */
  const place = React.useCallback(
    (how: "spring" | "snap") => {
      const bar = barRef.current;
      const bubble = bubbleRef.current;
      if (!bar || !bubble) return;
      barW.set(bar.offsetWidth);
      const el = activeRef.current !== null ? findItem(bar, activeRef.current) : null;
      if (!el) {
        bubble.dataset.ready = "false";
        target.current = null;
        placed.current = false;
        return;
      }
      const r = localRect(bar, el);
      if (r.width <= 0 || r.height <= 0) return;
      const last = target.current;
      if (last && last.left === r.left && last.top === r.top && last.width === r.width && last.height === r.height) {
        bubble.dataset.ready = "true";
        return;
      }
      target.current = r;
      bubble.style.width = `${r.width}px`;
      bubble.style.height = `${r.height}px`;
      boxW.set(r.width);
      boxH.set(r.height);
      if (how === "snap" || !placed.current || reducedRef.current) {
        x.jump(r.left);
        y.jump(r.top);
        w.jump(r.width);
        h.jump(r.height);
      } else {
        x.set(r.left);
        y.set(r.top);
        w.set(r.width);
        h.set(r.height);
      }
      placed.current = true;
      bubble.dataset.ready = "true";
    },
    [barW, boxH, boxW, h, w, x, y],
  );

  // Keep an eye on the bar and its items: a language switch, a font arriving or a panel resizing moves things.
  const watched = React.useRef<Set<HTMLElement>>(new Set());
  const observer = React.useRef<ResizeObserver | null>(null);
  React.useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => place("snap"));
    ro.observe(bar);
    observer.current = ro;
    return () => {
      ro.disconnect();
      observer.current = null;
      watched.current.clear();
    };
  }, [place]);
  React.useLayoutEffect(() => {
    const bar = barRef.current;
    const ro = observer.current;
    if (!bar || !ro) return;
    const now = new Set(itemsOf(bar));
    for (const el of now) if (!watched.current.has(el)) ro.observe(el);
    for (const el of watched.current) if (!now.has(el)) ro.unobserve(el);
    watched.current = now;
  });

  // The chosen item changed: travel there, and light the bubble up (not for the first one).
  const lastActive = React.useRef<string | null | undefined>(undefined);
  const glowRun = React.useRef<ReturnType<typeof animate> | null>(null);
  React.useLayoutEffect(() => {
    place("spring");
    const now = active ?? null;
    if (lastActive.current !== undefined && lastActive.current !== now && now !== null && !reducedRef.current) {
      glowRun.current?.stop();
      glowRun.current = animate(glow, [glow.get(), 1, 0], GLOW_PULSE.options);
    }
    lastActive.current = now;
  }, [active, glow, place]);

  const endDrag = React.useRef<(() => void) | null>(null);
  React.useEffect(
    () => () => {
      endDrag.current?.();
      glowRun.current?.stop();
    },
    [],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    const bar = barRef.current;
    if (!drag || !bar || event.defaultPrevented || event.button !== 0 || event.isPrimary === false) return;
    const item = (event.target as Element | null)?.closest?.(`[${JELLY_ITEM_ATTR}]`) as HTMLElement | null;
    if (!item || !bar.contains(item) || isDisabled(item)) return;
    endDrag.current?.();

    const pointerId = event.pointerId;
    const localX = (clientX: number) => {
      const box = bar.getBoundingClientRect();
      const scale = bar.offsetWidth > 0 ? box.width / bar.offsetWidth : 1;
      return (clientX - box.left) / (scale || 1);
    };
    const startX = localX(event.clientX);
    let lastX = startX;
    let moved = false;
    let spans: Array<TabSpan & { el: HTMLElement }> = [];

    if (!reducedRef.current) press.set(PRESS_SCALE);

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastX = localX(ev.clientX);
      if (!moved) {
        if (Math.abs(lastX - startX) <= DRAG_THRESHOLD_PX) return;
        moved = true;
        bar.dataset.dragging = "true";
        spans = itemsOf(bar).map((el) => {
          const r = localRect(bar, el);
          return { el, left: r.left, width: r.width, disabled: isDisabled(el) };
        });
      }
      const at = tabIndexAt(lastX, spans);
      const width = spans[at]?.width ?? boxW.get();
      const left = clampBubbleLeft(lastX - width / 2, bar.offsetWidth, width);
      if (reducedRef.current) {
        // No springs for people who asked for less motion: the bubble sits under the finger.
        w.jump(width);
        x.jump(left);
      } else {
        w.set(width);
        x.set(left);
      }
    };

    const finish = (ev: PointerEvent | null) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      endDrag.current = null;
      press.set(1);
      if (!moved) return;
      delete bar.dataset.dragging;
      const dropped = ev && ev.type === "pointerup" ? spans[tabIndexAt(lastX, spans)]?.el : undefined;
      const current = activeRef.current !== null ? findItem(bar, activeRef.current) : null;
      if (dropped && dropped !== current) (onPick ?? pressItem)(dropped);
      swallowNextClick(bar);
      // Whatever was decided, the bubble settles on the chosen item (it may not have changed).
      requestAnimationFrame(() => {
        target.current = null;
        place("spring");
      });
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    endDrag.current = () => finish(null);
  };

  return (
    <div ref={mergeRefs(forwardedRef, barRef)} className={jellyClass(styles.bar, className)} onPointerDown={handlePointerDown} {...rest}>
      <span className={styles.pill} aria-hidden="true" />
      <motion.span
        ref={bubbleRef}
        className={styles.bubble}
        aria-hidden="true"
        data-jelly-bubble=""
        style={{ x: moveX, y: moveY, scaleX, scaleY }}
      >
        <span className={styles.bubbleGlass} />
        <span className={styles.glowWrap}>
          <motion.span
            className={styles.glow}
            style={lowPerf ? { opacity: glowAlpha, background: glowWash } : { boxShadow: glowLight, opacity: glowAlpha, background: glowWash }}
          />
        </span>
      </motion.span>
      {children}
    </div>
  );
});

/**
 * The label inside an item: bounces when its item becomes the chosen one.
 */
export function JellyLabel({
  active,
  className,
  children,
}: {
  active: boolean;
  className?: string;
  children?: React.ReactNode;
}) {
  const reduced = useReducedMotion() ?? false;
  const [scope, run] = useAnimate<HTMLSpanElement>();
  const wasActive = React.useRef(active);
  React.useEffect(() => {
    if (active && !wasActive.current && !reduced && scope.current) {
      run(scope.current, ICON_BOUNCE.keyframes, ICON_BOUNCE.options);
    }
    wasActive.current = active;
  }, [active, reduced, run, scope]);
  return (
    <span ref={scope} className={jellyClass(styles.label, className)}>
      {children}
    </span>
  );
}

export interface JellyItemProps extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "value"> {
  value: string;
  active: boolean;
}

/** A choice for bars that are not Radix tabs: a button that tells the bar who it is. */
export const JellyItem = React.forwardRef<HTMLButtonElement, JellyItemProps>(function JellyItem(
  { value, active, className, children, type = "button", ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      {...{ [JELLY_ITEM_ATTR]: "", [JELLY_VALUE_ATTR]: value }}
      data-state={active ? "active" : "inactive"}
      className={jellyClass(styles.item, className)}
      {...props}
    >
      <JellyLabel active={active}>{children}</JellyLabel>
    </button>
  );
});
