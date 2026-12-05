// Harnex Studio — the bottom dock.
//
//            [ AI ]                 ← the chip floats above the bar (it replaced the old "All screens" chip)
//   ┌─ viewport bar ─────────────┐
//
// Tapping the chip makes it open, from the middle, downward: a shape grows out of the chip — a pill that swells,
// the sides opening symmetrically from the chip's centre and the bottom edge running ahead of the top one, the
// corners relaxing to the box's radius, all on springs — and becomes the site's AI chat box in the bar's place,
// while the bar gently fades away and the chip's label dissolves into the shape. The × inside the box plays the
// very same motion backwards: the box shrinks back into the chip and the chip and the bar fade back in.
//
// The whole motion is a pure function of one number `u` (0 = chip + bar, 1 = chat box; see ./dockMotion), played
// forwards to open and backwards to close, so the closing really is the opening reversed and a tap in the middle
// of a move simply turns it around.
//
// The shape is a window with `overflow: hidden` that clips the box, which is laid out at its final size inside
// it — nothing is stretched, so text and controls are never distorted. It is NOT a `clip-path` / `opacity` /
// `filter` on the box: the composer is liquid glass (`backdrop-filter`), and any ancestor with one of those
// becomes its "backdrop root" and flattens the glass until the animation ends.

import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "framer-motion";
import * as React from "react";
import { GlassButton } from "@/components/ui/glass-button";
import { cn } from "@/lib/utils";
import { useStudioAi } from "../ai/useStudioAi";
import { useStudioT } from "../i18n";
import { useStudioStore } from "../state/store";
import { AiComposer, AiStatusZone } from "./AiChat";
import { barLayer, bloomLayer, chipLayer, DOCK_CLOSE_EASE, DOCK_CLOSE_SECONDS, DOCK_OPEN_SECONDS, dockFrame, type DockGeo } from "./dockMotion";
import { useKeyboardInset } from "./useKeyboardInset";
import { ViewportBar } from "./ViewportBar";

type Phase = "closed" | "opening" | "open" | "closing";

const CHAT_ID = "hx-ai-chat";
const INSTANT = { duration: 0 } as const;
const blur = (px: number) => (px < 0.05 ? "none" : `blur(${px.toFixed(2)}px)`);

/**
 * Is a menu or listbox open anywhere — the composer's model picker is a menu portaled to the body? Menus that are
 * mounted but shut don't count: the app's corner menu stays in the page, `inert`, while it is closed.
 */
const menuIsOpen = () =>
  Array.from(document.querySelectorAll<HTMLElement>('[role="menu"], [role="listbox"]')).some((el) => !el.closest('[inert], [hidden], [aria-hidden="true"]'));

export function BottomDock({ onFit }: { onFit: () => void }) {
  const t = useStudioT();
  const reduce = useReducedMotion();
  const ai = useStudioAi();
  const open = useStudioStore((s) => s.aiOpen);
  const setOpen = useStudioStore((s) => s.setAiOpen);
  const draftPending = useStudioStore((s) => !!s.aiDraft);
  const keyboard = useKeyboardInset(open);

  const [phase, setPhase] = React.useState<Phase>(open ? "open" : "closed");
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [focusTick, setFocusTick] = React.useState(0);

  const stackRef = React.useRef<HTMLDivElement>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const barRef = React.useRef<HTMLDivElement>(null);
  const chipRef = React.useRef<HTMLDivElement>(null);
  const boxRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const prevPhase = React.useRef<Phase>(phase);
  const phaseRef = React.useRef<Phase>(phase);
  phaseRef.current = phase;
  /** What the shape grows from and into; read from the DOM when a move starts from either end. */
  const geo = React.useRef<DockGeo>({ chipW: 0, chipH: 0, chipBottom: 0, chipRadius: 16, boxW: 0, boxH: 0, boxRadius: 22 });

  // ── one number drives everything ───────────────────────────────────────────────────────────────────────
  const u = useMotionValue(open ? 1 : 0);
  const chipOpacity = useTransform(u, (v) => chipLayer(v).opacity);
  const chipFilter = useTransform(u, (v) => blur(chipLayer(v).blur));
  const chipScale = useTransform(u, (v) => chipLayer(v).scale);
  const barOpacity = useTransform(u, (v) => barLayer(v).opacity);
  const barFilter = useTransform(u, (v) => blur(barLayer(v).blur));
  const barScale = useTransform(u, (v) => barLayer(v).scale);
  const bloom = useTransform(u, bloomLayer);

  // The shape is written straight to the element, every frame, in one pass (size, per-corner radii and the CSS
  // variables the box's CSS reads): going through React props would leave it a frame behind. Settled, the inline
  // styles are removed again and plain CSS lays the box out (it grows as you type).
  const paint = React.useCallback((v: number) => {
    const el = boxRef.current;
    if (!el || phaseRef.current === "open") return;
    const g = geo.current;
    const f = dockFrame(v, g);
    const s = el.style;
    s.width = `${f.width.toFixed(2)}px`;
    s.height = `${f.height.toFixed(2)}px`;
    s.bottom = `${f.bottom.toFixed(2)}px`;
    s.borderRadius = f.radius.map((r) => `${r.toFixed(2)}px`).join(" ");
    s.setProperty("--hx-cw", `${g.boxW}px`);
    s.setProperty("--hx-cb", `${f.contentBottom.toFixed(2)}px`);
    s.setProperty("--hx-cs", f.contentScale.toFixed(4));
    s.setProperty("--hx-c", f.contentOpacity.toFixed(3));
    s.setProperty("--hx-cf", blur(f.contentBlur));
    s.setProperty("--hx-fill", f.fill.toFixed(3));
    s.setProperty("--hx-hair", f.hairline.toFixed(3));
    s.setProperty("--hx-rim", f.rim.toFixed(3));
    s.setProperty("--hx-s", f.status.toFixed(3));
  }, []);
  useMotionValueEvent(u, "change", paint);

  /** Reads the chip and the box. Called while the box is out of flow, i.e. while the bar and the chip are laid out as in the closed state. */
  const measure = React.useCallback(() => {
    const stage = stageRef.current;
    const box = boxRef.current;
    const content = contentRef.current;
    const chip = chipRef.current?.querySelector<HTMLElement>(".ogb-inner") ?? chipRef.current;
    if (!stage || !box || !content || !chip) return;
    const width = stage.clientWidth;
    box.style.setProperty("--hx-cw", `${width}px`); // the box is measured at the width it will have
    const stageRect = stage.getBoundingClientRect();
    const chipRect = chip.getBoundingClientRect();
    const chipH = chip.offsetHeight;
    // the chip is scaled while it fades, which moves its edges but not its centre
    const centreY = (chipRect.top + chipRect.bottom) / 2;
    const chipRadius = parseFloat(getComputedStyle(chip).borderTopLeftRadius);
    const boxRadius = parseFloat(getComputedStyle(content.querySelector(".ppc-stage") ?? content).borderTopLeftRadius);
    geo.current = {
      chipW: chip.offsetWidth,
      chipH,
      chipBottom: Math.max(0, stageRect.bottom - (centreY + chipH / 2)),
      chipRadius: Math.min(Number.isFinite(chipRadius) && chipRadius > 0 ? chipRadius : chipH / 2, chipH / 2),
      boxW: width,
      boxH: content.offsetHeight,
      boxRadius: Number.isFinite(boxRadius) && boxRadius > 0 ? boxRadius : 22,
    };
  }, []);

  // Track the room the bar and the box live in (a resize mid-move just re-aims the shape).
  React.useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      geo.current = { ...geo.current, boxW: el.clientWidth };
      paint(u.get());
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [paint, u]);

  // The store flag is the single source of truth; the phase follows it (and keeps the box mounted while it closes).
  React.useLayoutEffect(() => {
    setPhase((cur) => (open ? (cur === "open" || cur === "opening" ? cur : "opening") : cur === "closed" || cur === "closing" ? cur : "closing"));
    if (!open) setHistoryOpen(false);
  }, [open]);

  // A move: read the geometry (only when starting from an end — a half-way turn keeps the shape it has), then play
  // `u` towards the target. Opening and closing differ only in the direction (and a little in speed).
  React.useLayoutEffect(() => {
    if (phase !== "opening" && phase !== "closing") return;
    const from = u.get();
    if (from < 0.001 || from > 0.999 || geo.current.boxH === 0) measure();
    paint(from);
    const opening = phase === "opening";
    const target = opening ? 1 : 0;
    const distance = Math.abs(target - from);
    const controls = animate(
      u,
      target,
      reduce || distance === 0
        ? INSTANT
        : opening
          ? { duration: DOCK_OPEN_SECONDS * distance, ease: "linear" }
          : { duration: DOCK_CLOSE_SECONDS * Math.max(0.4, distance), ease: [...DOCK_CLOSE_EASE] },
    );
    let cancelled = false;
    void controls.then(() => {
      if (!cancelled) setPhase(opening ? "open" : "closed");
    });
    if (opening) setFocusTick((n) => n + 1);
    return () => {
      cancelled = true;
      controls.stop();
    };
  }, [phase, u, reduce, measure, paint]);

  // Settled: plain CSS lays the box out again (a layout effect, so there is no frame in between).
  React.useLayoutEffect(() => {
    if (phase === "open") boxRef.current?.removeAttribute("style");
  }, [phase]);

  // Once the bar is back, hand focus to the chip so keyboard users keep their place.
  React.useEffect(() => {
    if (prevPhase.current === "closing" && phase === "closed") {
      const active = document.activeElement;
      if (!active || active === document.body) stackRef.current?.querySelector<HTMLElement>("[data-studio-ai-chip]")?.focus({ preventScroll: true });
    }
    prevPhase.current = phase;
  }, [phase]);

  // The hidden bar must not be reachable by keyboard / pointer while the box is up.
  React.useEffect(() => {
    barRef.current?.toggleAttribute("inert", phase !== "closed");
  }, [phase]);

  // Escape closes the box. It is caught on the way down (capture) because the site's composer handles Escape itself
  // while its text is empty — it blurs the field and prevents the default — which would swallow the key before it
  // reached the dock. (Not while a word is being composed in an IME: there Escape belongs to the IME.)
  const onKeyDownCapture = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || !open || e.defaultPrevented || e.nativeEvent.isComposing) return;
    // an open menu (the model picker) takes its own Escape first
    if (menuIsOpen()) return;
    e.stopPropagation();
    setOpen(false);
  };

  const chipDot = ai.busy || (draftPending && !open);
  const mounted = phase !== "closed";
  const settled = phase === "open";

  return (
    <div
      ref={stackRef}
      data-studio-dock=""
      data-phase={phase}
      className="relative isolate w-full max-w-[36rem]"
      style={{ marginBottom: keyboard }}
      onKeyDownCapture={onKeyDownCapture}
    >
      {/* brand-coloured bloom that swells at mid-flight */}
      <motion.div aria-hidden="true" className="hx-ai-bloom pointer-events-none absolute inset-x-[-6%] bottom-[-14px] -z-10 h-[150%]" style={{ opacity: bloom }} />

      {/* ── the chip: above the bar while closed; swallowed by the shape while it opens ── */}
      <div className="pointer-events-none relative z-[3] flex w-full justify-center pb-2">
        <motion.div
          ref={chipRef}
          data-studio-chip-layer=""
          className={cn("relative", phase === "closed" ? "pointer-events-auto" : "pointer-events-none")}
          style={{ opacity: chipOpacity, filter: chipFilter, scale: chipScale, visibility: settled ? "hidden" : "visible" }}
        >
          <GlassButton
            variant="pill"
            size="xs"
            active={open}
            data-studio-ai-chip=""
            aria-expanded={open}
            aria-controls={mounted ? CHAT_ID : undefined}
            title={t("studio.ai.title")}
            aria-label={t("studio.ai.title")}
            onClick={() => setOpen(!open)}
            className="@max-[640px]:[&>.ogb-inner]:h-8! @max-[640px]:[&>.ogb-inner]:px-4! @max-[640px]:[&>.ogb-inner]:text-[12px]!"
          >
            {t("studio.ai.chip")}
            {chipDot ? <span aria-hidden="true" className="hx-ai-dot ms-1.5" /> : null}
          </GlassButton>
        </motion.div>
      </div>

      {/* ── stage: the bar and — at rest — the box share one grid cell, anchored to the bottom. The track is pinned
          to the stack width (minmax(0,1fr)): an implicit `auto` track would grow to fit the widest content (the
          suggestion chips) and push the box off-screen. While it moves, the box leaves the grid (see index.css). ── */}
      <div ref={stageRef} className="relative grid w-full grid-cols-[minmax(0,1fr)] items-end justify-items-center">
        <motion.div
          ref={barRef}
          data-studio-bar-layer=""
          className="col-start-1 row-start-1 flex w-full justify-center"
          style={{ opacity: barOpacity, filter: barFilter, scale: barScale, transformOrigin: "50% 100%", visibility: settled ? "hidden" : "visible" }}
        >
          <ViewportBar onFit={onFit} />
        </motion.div>

        {mounted ? (
          <div
            ref={boxRef}
            id={CHAT_ID}
            role="region"
            aria-label={t("studio.ai.title")}
            data-studio-ai-chat=""
            data-mode={settled ? "rest" : "morph"}
            data-busy={ai.busy ? "true" : "false"}
            className="hx-ai-box hx-ai-rim"
          >
            <div className="hx-ai-clip">
              <span aria-hidden="true" className="hx-ai-surface" />
              <div ref={contentRef} className="hx-ai-content">
                <AiComposer ai={ai} historyOpen={historyOpen} onToggleHistory={() => setHistoryOpen((v) => !v)} onClose={() => setOpen(false)} focusSignal={focusTick} />
              </div>
            </div>
            <AiStatusZone ai={ai} historyOpen={historyOpen} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
