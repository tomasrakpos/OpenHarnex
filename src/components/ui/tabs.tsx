"use client";

import * as TabsPrimitive from "@radix-ui/react-tabs";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComponentPropsWithoutRef } from "react";
import {
  ChevronLeft as NavArrowLeft,
  ChevronRight as NavArrowRight,
} from "lucide-react";
import { motion, useReducedMotion } from "framer-motion";
import { JELLY_ITEM_ATTR, JELLY_VALUE_ATTR, JellyBar, JellyLabel, jellyItemClass } from "@/components/ui/jelly-nav";
import { motionTokens } from "@/components/ui/tabs-utils/motion-tokens";
import styles from "@/components/ui/tabs-utils/tabs.module.css";

type RootProps = ComponentPropsWithoutRef<typeof TabsPrimitive.Root>;

const TabsContext = createContext<{
  active: string;
  hasSwitched: boolean;
}>({
  active: "",
  hasSwitched: false,
});

export function Tabs({
  value,
  defaultValue,
  onValueChange,
  className,
  ...props
}: RootProps) {
  const [internal, setInternal] = useState(defaultValue ?? "");
  const [hasSwitched, setHasSwitched] = useState(false);
  const active = value ?? internal;
  const root = useRef<HTMLDivElement>(null);
  const justReported = useRef<string | null>(null);

  function handleChange(next: string) {
    // One press can reach us twice: Radix selects a tab on mousedown and again when the press focuses it,
    // and the second call arrives before React has re-rendered with the new value. Report it once, so a
    // handler that saves something (a model's visibility, say) is not run twice for one click.
    if (justReported.current === next) return;
    justReported.current = next;
    queueMicrotask(() => {
      if (justReported.current === next) justReported.current = null;
    });
    if (next !== active) setHasSwitched(true);
    if (value === undefined) setInternal(next);
    onValueChange?.(next);
  }

  return (
    <TabsContext.Provider value={{ active, hasSwitched }}>
      <TabsPrimitive.Root
        {...props}
        ref={root}
        className={[styles.root, className].filter(Boolean).join(" ")}
        value={active}
        onValueChange={handleChange}
      />
    </TabsContext.Provider>
  );
}

export function TabsList({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.List>) {
  const { active } = useContext(TabsContext);
  const reduced = useReducedMotion();
  const shell = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({
    overflow: false,
    left: false,
    right: false,
  });

  const updateEdges = useCallback(() => {
    const frame = shell.current;
    const scroll = viewport.current;
    const content = list.current;
    if (!frame || !scroll) return;
    const max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
    // Compare the tabs' own width with the frame. `scroll.scrollWidth` also counts the
    // absolutely-positioned bubble, which still sits at its old offset for a frame when the
    // list narrows (e.g. a responsive layout switch) and would flag a false, never-cleared overflow.
    const overflow = (content ? content.offsetWidth : scroll.scrollWidth) > frame.clientWidth + 1;
    if (!overflow) {
      setEdges((p) => (!p.overflow && !p.left && !p.right ? p : { overflow: false, left: false, right: false }));
      return;
    }
    const isRtl = getComputedStyle(scroll).direction === "rtl";
    const pos = Math.abs(scroll.scrollLeft);
    const next = isRtl
      ? { overflow, left: pos < max - 1, right: pos > 1 }
      : { overflow, left: pos > 1, right: pos < max - 1 };
    setEdges((previous) =>
      previous.overflow === next.overflow &&
      previous.left === next.left &&
      previous.right === next.right
        ? previous
        : next,
    );
  }, []);

  const reveal = useCallback(
    (tab: HTMLElement | null) => {
      const scroll = viewport.current;
      if (!scroll || !tab || scroll.scrollWidth <= scroll.clientWidth + 1) return;
      const frame = scroll.getBoundingClientRect();
      const item = tab.getBoundingClientRect();
      const max = Math.max(0, scroll.scrollWidth - scroll.clientWidth);
      const isRtl = getComputedStyle(scroll).direction === "rtl";
      const pos = Math.abs(scroll.scrollLeft);
      const hasLeft = isRtl ? pos < max - 1 : pos > 1;
      const hasRight = isRtl ? pos > 1 : pos < max - 1;
      const left = frame.left + (hasLeft ? 34 : 0);
      const right = frame.right - (hasRight ? 34 : 0);
      const delta =
        item.left < left
          ? item.left - left
          : item.right > right
            ? item.right - right
            : 0;
      if (delta) {
        scroll.scrollBy({
          left: delta,
          behavior: reduced ? "instant" : "smooth",
        });
      }
    },
    [reduced],
  );

  useLayoutEffect(() => {
    const frame = shell.current;
    const scroll = viewport.current;
    const content = list.current;
    if (!frame || !scroll || !content) return;

    const observer = new ResizeObserver(() => {
      updateEdges();
    });
    observer.observe(frame);
    observer.observe(scroll);
    observer.observe(content);

    const onScroll = () => updateEdges();
    scroll.addEventListener("scroll", onScroll, { passive: true });
    updateEdges();

    return () => {
      observer.disconnect();
      scroll.removeEventListener("scroll", onScroll);
    };
  }, [updateEdges]);

  useLayoutEffect(() => {
    const raf = requestAnimationFrame(() => {
      reveal(
        list.current?.querySelector<HTMLElement>(
          '[role="tab"][data-state="active"]',
        ) ?? null,
      );
    });
    return () => cancelAnimationFrame(raf);
  }, [active, reveal]);

  const scrollTabs = (dir: number) =>
    viewport.current?.scrollBy({
      left: dir * (viewport.current?.clientWidth ?? 0) * 0.75,
      behavior: reduced ? "instant" : "smooth",
    });

  return (
    <div
      ref={shell}
      className={styles.listShell}
      data-overflow={edges.overflow}
      data-left={edges.left}
      data-right={edges.right}
    >
      {edges.overflow && (
        <button
          type="button"
          className={`${styles.scrollButton} ${styles.scrollLeft}`}
          aria-label="Scroll tabs left"
          disabled={!edges.left}
          onClick={() => scrollTabs(-1)}
        >
          <NavArrowLeft width={17} height={17} aria-hidden="true" />
        </button>
      )}
      <div
        ref={viewport}
        className={styles.viewport}
        onFocusCapture={(event) => {
          if (
            event.target instanceof HTMLElement &&
            event.target.getAttribute("role") === "tab"
          ) {
            reveal(event.target);
          }
        }}
      >
        <TabsPrimitive.List {...props} asChild>
          {/* A bar that scrolls sideways cannot also be dragged: the sideways move means scrolling there. */}
          <JellyBar ref={list} className={className} active={active || null} drag={!edges.overflow}>
            {children}
          </JellyBar>
        </TabsPrimitive.List>
      </div>
      {edges.overflow && (
        <button
          type="button"
          className={`${styles.scrollButton} ${styles.scrollRight}`}
          aria-label="Scroll tabs right"
          disabled={!edges.right}
          onClick={() => scrollTabs(1)}
        >
          <NavArrowRight width={17} height={17} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function TabsTrigger({
  className,
  children,
  value,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>) {
  const { active } = useContext(TabsContext);
  return (
    <TabsPrimitive.Trigger
      {...props}
      value={value}
      data-value={value}
      {...{ [JELLY_ITEM_ATTR]: "", [JELLY_VALUE_ATTR]: value }}
      className={[jellyItemClass, className].filter(Boolean).join(" ")}
    >
      <JellyLabel active={active === value}>{children}</JellyLabel>
    </TabsPrimitive.Trigger>
  );
}

export function TabsContent({
  className,
  value,
  children,
  ...props
}: ComponentPropsWithoutRef<typeof TabsPrimitive.Content>) {
  const { hasSwitched } = useContext(TabsContext);
  const reduced = useReducedMotion();
  const classes = [styles.content, className].filter(Boolean).join(" ");

  return (
    <TabsPrimitive.Content {...props} value={value} className={classes}>
      <motion.div
        key={value}
        initial={!hasSwitched || reduced ? false : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{
          duration: reduced ? 0 : motionTokens.duration.standard,
          ease: [...motionTokens.ease.enter],
        }}
      >
        {children}
      </motion.div>
    </TabsPrimitive.Content>
  );
}

export default Tabs;
