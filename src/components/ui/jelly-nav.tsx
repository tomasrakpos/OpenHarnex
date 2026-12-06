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
 *
 * None of the motion is computed frame by frame in script. The springs are closed-form, so the bubble's whole
 * path is planned in one go (`liquidMotion`) and handed to the browser as keyframes, which it plays on its
 * compositor thread; the glow and the label bounce are keyframes too (`bubblePlayer`). A busy main thread (a
 * theme change repainting the page, a panel mounting) therefore no longer makes the bubble stutter. Only a drag,
 * whose target moves with the pointer, is moved by a small per-frame loop.
 */

import * as React from "react";
import { useReducedMotion } from "framer-motion";
import {
  DRAG_THRESHOLD_PX,
  PRESS_SCALE,
  clampBubbleLeft,
  glowLayers,
  tabIndexAt,
  type TabSpan,
} from "@/lib/liquidTabs";
import { BubblePlayer, GlowPulse, playBounce } from "@/lib/bubblePlayer";
import styles from "@/components/ui/jelly-nav.module.css";

/** The glow's layers: painted once, here, and never touched again (the pulse only changes their opacity). */
const GLOW_LAYERS = glowLayers().map((layer) => ({
  "--jn-glow-shadow": layer.shadow,
  "--jn-glow-wash": layer.wash,
})) as React.CSSProperties[];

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

  const barRef = React.useRef<HTMLDivElement | null>(null);
  const bubbleRef = React.useRef<HTMLSpanElement | null>(null);
  const glowRef = React.useRef<HTMLSpanElement | null>(null);
  // Moves the bubble (a plan the browser plays, or a per-frame loop while it is dragged) and lights it.
  const player = React.useRef<BubblePlayer | null>(null);
  const glow = React.useRef<GlowPulse | null>(null);

  const activeRef = React.useRef<string | null>(active ?? null);
  activeRef.current = active ?? null;
  const reducedRef = React.useRef(reduced);
  reducedRef.current = reduced;

  const target = React.useRef<LocalRect | null>(null);
  const placed = React.useRef(false);

  /** Send the bubble to the chosen item: with the spring, or at once. Does nothing if it is already there. */
  const place = React.useCallback((how: "spring" | "snap") => {
    const bar = barRef.current;
    const bubble = bubbleRef.current;
    if (!bar || !bubble) return;
    const mover = (player.current ??= new BubblePlayer(bubble));
    const barW = bar.offsetWidth;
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
      mover.setBox({ ...mover.currentBox(), barW });
      bubble.dataset.ready = "true";
      return;
    }
    target.current = r;
    bubble.style.width = `${r.width}px`;
    bubble.style.height = `${r.height}px`;
    mover.setBox({ boxW: r.width, boxH: r.height, barW });
    const to = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (how === "snap" || !placed.current || reducedRef.current) mover.jump(to);
    else mover.move(to);
    placed.current = true;
    bubble.dataset.ready = "true";
  }, []);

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
  React.useLayoutEffect(() => {
    place("spring");
    const now = active ?? null;
    if (lastActive.current !== undefined && lastActive.current !== now && now !== null && !reducedRef.current) {
      const layers = glowRef.current;
      if (layers) {
        glow.current ??= new GlowPulse(layers);
        glow.current.play(performance.now());
      }
    }
    lastActive.current = now;
  }, [active, place]);

  const endDrag = React.useRef<(() => void) | null>(null);
  React.useEffect(
    () => () => {
      endDrag.current?.();
      glow.current?.stop();
      glow.current = null;
      player.current?.destroy();
      player.current = null;
      // a remount (React's strict mode runs effects twice) starts from a fresh placement
      target.current = null;
      placed.current = false;
    },
    [],
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(event);
    const bar = barRef.current;
    const mover = player.current;
    if (!drag || !bar || !mover || event.defaultPrevented || event.button !== 0 || event.isPrimary === false) return;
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

    if (!reducedRef.current) mover.move({ press: PRESS_SCALE });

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
        // The target now follows the pointer: the bubble is moved frame by frame until the drag ends.
        if (!reducedRef.current) mover.setLive(true);
      }
      const at = tabIndexAt(lastX, spans);
      const width = spans[at]?.width ?? mover.currentBox().boxW;
      const left = clampBubbleLeft(lastX - width / 2, bar.offsetWidth, width);
      if (reducedRef.current) {
        // No springs for people who asked for less motion: the bubble sits under the finger.
        mover.jump({ left, width });
      } else {
        mover.move({ left, width });
      }
    };

    const finish = (ev: PointerEvent | null) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      endDrag.current = null;
      mover.move({ press: 1 });
      mover.setLive(false);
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
      <span ref={bubbleRef} className={styles.bubble} aria-hidden="true" data-jelly-bubble="">
        <span className={styles.bubbleGlass} />
        <span ref={glowRef} className={styles.glowWrap}>
          {GLOW_LAYERS.map((style, i) => (
            <span key={i} className={styles.glow} style={style} />
          ))}
        </span>
      </span>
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
  const label = React.useRef<HTMLSpanElement | null>(null);
  const run = React.useRef<Animation | null>(null);
  const wasActive = React.useRef(active);
  React.useEffect(() => {
    if (active && !wasActive.current && !reduced && label.current) {
      run.current = playBounce(label.current, run.current);
    }
    wasActive.current = active;
  }, [active, reduced]);
  React.useEffect(
    () => () => {
      run.current?.cancel();
      run.current = null;
    },
    [],
  );
  return (
    <span ref={label} className={jellyClass(styles.label, className)}>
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
