// Reusable UI primitive morph-menu; powered by shared SortMenu GPU open/close physics.
import { Check, Search } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { normalizeSearchText, windowMenuItems } from "@/lib/menuWindow";
import { attachOutsideDismiss } from "@/lib/outsideDismiss";
import {
  SORT_CLOSE_MS,
  SORT_OPEN_MS,
  sampleSortMenuClose,
  sampleSortMenuOpen,
  type SortMenuFrameSample,
} from "@/lib/sortMenuMotion";
import { cn } from "@/lib/utils";

const FINAL_RADIUS = 28;

export type MorphMenuItem = {
  id: string;
  label: React.ReactNode;
  icon?: React.ReactNode;
  meta?: React.ReactNode;
  /** Optional small non-interactive section caption rendered immediately above this row. */
  sectionHeader?: React.ReactNode;
  checked?: boolean;
  disabled?: boolean;
  /** Plain text used by the optional search box (label is a ReactNode). */
  searchText?: string;
  onSelect: () => void;
};

export type MorphMenuSearch = {
  placeholder: string;
  emptyLabel: string;
  /** Rows rendered before the user types (default 15). */
  initialCount?: number;
  /** Max rows rendered for a query (default 60). */
  maxResults?: number;
  /** "Show more" button text for the collapsed view. */
  moreLabel: (hidden: number) => string;
  /** Hint when a query has more matches than are rendered. */
  refineLabel: (shown: number, total: number) => string;
};

export type MorphMenuTriggerProps = {
  ref: React.Ref<HTMLButtonElement>;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => void;
  "aria-expanded": boolean;
  "aria-haspopup": "menu";
  "aria-controls": string;
  "data-morph-trigger": string;
};

type Rect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
};

export type MorphMenuProps = {
  items: MorphMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Render the real trigger. Spread every prop onto the button. */
  trigger: (props: MorphMenuTriggerProps) => React.ReactElement;
  /** Accessible name of the menu. */
  label: string;
  /** Optional small caption inside the card. */
  heading?: React.ReactNode;
  align?: "start" | "end" | "center";
  width?: number;
  sideOffset?: number;
  className?: string;
  /**
   * Long lists: show only the top rows plus a search box, and render at most
   * `maxResults` matches. Only active when there are more items than
   * `initialCount`; short menus render exactly as before.
   */
  search?: MorphMenuSearch;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

const MorphMenuRow = React.memo(function MorphMenuRow({
  item,
  onSelect,
}: {
  item: MorphMenuItem;
  onSelect: (item: MorphMenuItem) => void;
}) {
  const [pressed, setPressed] = React.useState(false);

  const select = () => {
    if (item.disabled) return;
    setPressed(false);
    onSelect(item);
  };

  const radio = item.checked !== undefined;

  return (
    <button
      type="button"
      role={radio ? "menuitemradio" : "menuitem"}
      aria-checked={radio ? Boolean(item.checked) : undefined}
      aria-disabled={item.disabled || undefined}
      disabled={item.disabled}
      tabIndex={-1}
      onPointerDown={() => {
        if (!item.disabled) setPressed(true);
      }}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      onClick={select}
      className={cn(
        "flex min-h-11 w-full touch-manipulation items-center gap-2.5 rounded-[10px] px-3 py-2.5 text-left text-[13px] leading-5 transition-colors duration-150",
        "text-[var(--muted-foreground)] hover:bg-[var(--surface-2)] hover:text-foreground",
        "focus-visible:bg-[var(--surface-2)] focus-visible:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]",
        item.checked && "text-foreground",
        item.disabled && "pointer-events-none opacity-40",
      )}
      style={{
        opacity: pressed ? 0.55 : 1,
        transition: pressed ? "none" : "opacity 180ms cubic-bezier(.22,1,.36,1)",
        contentVisibility: "auto",
        containIntrinsicSize: "auto 44px",
      }}
    >
      {item.icon ? (
        <span className="grid size-4 shrink-0 place-items-center text-[var(--faint)]" aria-hidden="true">
          {item.icon}
        </span>
      ) : null}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      {item.meta ? (
        <span className="max-w-[45%] shrink-0 truncate text-[11px] text-[var(--faint)]">{item.meta}</span>
      ) : null}
      {item.checked ? (
        <Check size={14} strokeWidth={2} className="shrink-0 text-[var(--primary)]" aria-hidden="true" />
      ) : null}
    </button>
  );
});

export function MorphMenu({
  items,
  open,
  onOpenChange,
  trigger,
  label,
  heading,
  align = "end",
  width = 280,
  sideOffset = 10,
  className,
  search,
}: MorphMenuProps) {
  const uid = React.useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const menuId = `${uid}-menu`;

  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const contentRef = React.useRef<HTMLDivElement | null>(null);
  const listRef = React.useRef<HTMLDivElement | null>(null);

  const [mounted, setMounted] = React.useState(false);
  const rectsRef = React.useRef<{ start: Rect; end: Rect } | null>(null);
  const phaseRef = React.useRef<"closed" | "opening" | "open" | "closing">("closed");
  const animRef = React.useRef<number | null>(null);
  const progressRef = React.useRef<number>(0);

  const reduced = React.useMemo(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    [],
  );

  /* ---- optional search / windowing ---- */
  const initialCount = search?.initialCount ?? 15;
  const searchable = Boolean(search) && items.length > initialCount;
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = React.useState("");
  const [extra, setExtra] = React.useState(0);
  // Typing stays responsive: filtering re-renders at lower priority.
  const deferredQuery = React.useDeferredValue(query);
  const haystacks = React.useMemo(
    () =>
      searchable
        ? items.map((item) =>
            normalizeSearchText(item.searchText ?? (typeof item.label === "string" ? item.label : "")),
          )
        : [],
    [items, searchable],
  );
  const windowed = React.useMemo(
    () =>
      searchable
        ? windowMenuItems(
            items,
            haystacks,
            deferredQuery,
            { initialCount, extra, maxResults: search?.maxResults ?? 60 },
            (item) => Boolean(item.checked),
          )
        : { rows: items, hidden: 0, searching: false, total: items.length },
    [searchable, items, haystacks, deferredQuery, initialCount, extra, search?.maxResults],
  );
  React.useEffect(() => {
    if (open) return;
    setQuery("");
    setExtra(0);
  }, [open]);

  /** Pure GPU-composited SortMenu frame: zero layout/width/height/blur reflows per frame. */
  const applySortFrame = React.useCallback((sample: SortMenuFrameSample) => {
    const card = cardRef.current;
    const content = contentRef.current;
    const rects = rectsRef.current;
    if (!card || !content || !rects) return;

    const { start, end } = rects;
    const w = Math.max(4, start.width + (end.width - start.width) * sample.progW);
    const h = Math.max(4, start.height + (end.height - start.height) * sample.progH);
    const x = start.left + (end.left - start.left) * sample.progW;
    const y = start.top + (end.top - start.top) * sample.progH;
    const sx = Math.max(0.04, w / Math.max(1, end.width));
    const sy = Math.max(0.04, h / Math.max(1, end.height));

    progressRef.current = (sample.progW + sample.progH) * 0.5;
    card.style.visibility = sample.shellOpacity > 0.004 ? "visible" : "hidden";
    card.style.opacity = sample.shellOpacity.toFixed(4);
    card.style.pointerEvents = sample.shellOpacity >= 0.45 ? "auto" : "none";
    card.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;

    content.style.opacity = sample.contentOpacity.toFixed(4);
    content.style.transform = `scale(${sample.contentScale.toFixed(4)})`;

    if (triggerRef.current) {
      triggerRef.current.style.opacity =
        sample.triggerOpacity >= 0.995 ? "" : sample.triggerOpacity.toFixed(4);
    }
  }, []);

  const settleVisuals = React.useCallback((isOpen: boolean) => {
    const card = cardRef.current;
    const content = contentRef.current;
    const rects = rectsRef.current;
    if (card) {
      card.style.willChange = "";
    }
    if (content) {
      content.style.willChange = "";
    }
    if (isOpen && card && content && rects) {
      progressRef.current = 1;
      card.style.visibility = "visible";
      card.style.opacity = "1";
      card.style.pointerEvents = "auto";
      card.style.transform = `translate3d(${rects.end.left.toFixed(2)}px, ${rects.end.top.toFixed(2)}px, 0)`;
      content.style.opacity = "1";
      content.style.transform = "scale(1)";
      if (triggerRef.current) {
        triggerRef.current.style.opacity = "0";
      }
    } else {
      progressRef.current = 0;
      if (triggerRef.current) {
        triggerRef.current.style.opacity = "";
      }
    }
  }, []);

  const finish = React.useCallback(
    (kind: "open" | "close") => {
      animRef.current = null;
      const isOpen = kind === "open";
      phaseRef.current = isOpen ? "open" : "closed";
      settleVisuals(isOpen);

      if (isOpen) {
        // Desktop: type-to-search right away. Touch: never pop the keyboard
        // uninvited; focus the selected row like before.
        const finePointer =
          typeof window !== "undefined" && window.matchMedia?.("(pointer: fine)").matches === true;
        if (searchRef.current && finePointer) {
          searchRef.current.focus({ preventScroll: true });
          return;
        }
        const first =
          cardRef.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
          cardRef.current?.querySelector<HTMLElement>('[role="menuitem"], [role="menuitemradio"]');
        first?.focus({ preventScroll: true });
      } else {
        if (cardRef.current?.contains(document.activeElement)) {
          triggerRef.current?.focus({ preventScroll: true });
        }
        rectsRef.current = null;
        setMounted(false);
      }
    },
    [settleVisuals],
  );

  const start = React.useCallback(
    (kind: "open" | "close") => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
      if (kind === "open") setMounted(true);
      if (!rectsRef.current) return;

      if (reduced) {
        finish(kind);
        return;
      }

      const card = cardRef.current;
      const content = contentRef.current;
      if (card) card.style.willChange = "transform, opacity";
      if (content) content.style.willChange = "transform, opacity";

      const curP = progressRef.current;
      const offsetMs =
        kind === "open"
          ? curP > 0.01 && curP < 0.99
            ? curP * SORT_OPEN_MS * 0.55
            : 0
          : curP > 0.01 && curP < 0.99
            ? (1 - curP) * SORT_CLOSE_MS * 0.65
            : 0;

      const duration = kind === "open" ? SORT_OPEN_MS : SORT_CLOSE_MS;
      const t0 = performance.now();
      phaseRef.current = kind === "open" ? "opening" : "closing";

      // Paint frame 0 synchronously so the trigger morph begins on the very same paint.
      applySortFrame(kind === "open" ? sampleSortMenuOpen(offsetMs) : sampleSortMenuClose(offsetMs));

      const tick = (now: number) => {
        const elapsed = Math.max(0, now - t0) + offsetMs;
        if (elapsed >= duration) {
          animRef.current = null;
          finish(kind);
          return;
        }
        applySortFrame(kind === "open" ? sampleSortMenuOpen(elapsed) : sampleSortMenuClose(elapsed));
        animRef.current = requestAnimationFrame(tick);
      };

      animRef.current = requestAnimationFrame(tick);
    },
    [applySortFrame, finish, reduced],
  );

  React.useEffect(() => {
    const el = triggerRef.current;
    if (!el) return;
    el.style.touchAction = "manipulation";
    return () => {
      if (animRef.current) {
        cancelAnimationFrame(animRef.current);
        animRef.current = null;
      }
      el.style.opacity = "";
      el.style.touchAction = "";
    };
  }, []);

  const measure = React.useCallback(() => {
    const card = cardRef.current;
    const triggerEl = triggerRef.current;
    if (!card || !triggerEl) return false;
    const trigger = triggerEl.getBoundingClientRect();
    const vv = window.visualViewport;
    const viewportWidth = vv?.width ?? window.innerWidth;
    const viewportHeight = vv?.height ?? window.innerHeight;
    const offsetX = vv?.offsetLeft ?? 0;
    const offsetY = vv?.offsetTop ?? 0;
    const margin = 12;
    const widthPx = Math.max(180, Math.min(width, viewportWidth - margin * 2));

    card.style.transformOrigin = "0px 0px";
    card.style.transform = "translate3d(0px, 0px, 0)";
    card.style.height = "auto";
    card.style.width = `${widthPx}px`;
    card.style.borderRadius = `${FINAL_RADIUS}px`;
    if (contentRef.current) {
      contentRef.current.style.position = "relative";
      contentRef.current.style.width = "100%";
      contentRef.current.style.height = "auto";
      contentRef.current.style.opacity = "1";
      contentRef.current.style.transform = "none";
      contentRef.current.style.filter = "none";
    }
    if (listRef.current) listRef.current.style.filter = "none";

    const naturalHeight = card.offsetHeight;
    const maxHeight = Math.max(48, Math.round(viewportHeight * 0.72));
    const startRect: Rect = {
      left: trigger.left,
      top: trigger.top,
      right: trigger.right,
      bottom: trigger.bottom,
      width: trigger.width,
      height: trigger.height,
    };

    let left =
      align === "end"
        ? trigger.right - widthPx
        : align === "start"
          ? trigger.left
          : trigger.left + trigger.width / 2 - widthPx / 2;
    left = clamp(left, offsetX + margin, Math.max(offsetX + margin, offsetX + viewportWidth - widthPx - margin));

    const above = trigger.top - sideOffset - (offsetY + margin);
    const below = offsetY + viewportHeight - margin - (trigger.bottom + sideOffset);
    let heightPx = Math.min(naturalHeight, maxHeight);
    let top: number;
    if (heightPx <= above) {
      top = trigger.top - sideOffset - heightPx;
    } else if (heightPx <= below) {
      top = trigger.bottom + sideOffset;
    } else if (above >= below) {
      heightPx = Math.max(48, Math.min(maxHeight, above));
      top = trigger.top - sideOffset - heightPx;
    } else {
      heightPx = Math.max(48, Math.min(maxHeight, below));
      top = trigger.bottom + sideOffset;
    }
    top = clamp(top, offsetY + margin, Math.max(offsetY + margin, offsetY + viewportHeight - heightPx - margin));

    card.style.width = `${widthPx}px`;
    card.style.height = `${heightPx}px`;

    rectsRef.current = {
      start: startRect,
      end: { left, top, right: left + widthPx, bottom: top + heightPx, width: widthPx, height: heightPx },
    };

    if (contentRef.current) {
      contentRef.current.style.position = "absolute";
      contentRef.current.style.left = "0px";
      contentRef.current.style.top = "0px";
      contentRef.current.style.width = `${widthPx}px`;
      contentRef.current.style.height = `${heightPx}px`;
      contentRef.current.style.transformOrigin = "center center";
    }
    return true;
  }, [align, sideOffset, width]);

  // Recalculate on rotation, window resize and the mobile keyboard opening.
  React.useEffect(() => {
    if (!open) return;
    const update = () => {
      if (phaseRef.current !== "open") return;
      rectsRef.current = null;
      if (measure()) settleVisuals(true);
    };
    const vv = window.visualViewport;
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    vv?.addEventListener("resize", update);
    vv?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
      vv?.removeEventListener("resize", update);
      vv?.removeEventListener("scroll", update);
    };
  }, [open, measure, settleVisuals]);

  // Drive the controlled `open` prop into the animation state machine with instant reversal.
  React.useLayoutEffect(() => {
    if (!open && !mounted) return;
    if (open && !cardRef.current) return;
    if (!rectsRef.current && !measure()) return;

    const target = open ? "open" : "close";
    const phase = phaseRef.current;

    if (target === "open" && (phase === "open" || phase === "opening")) return;
    if (target === "close" && (phase === "closed" || phase === "closing")) {
      if (phase === "closed") setMounted(false);
      return;
    }
    start(target);
  }, [open, mounted, measure, start]);

  // Open/close immediately without waiting for mid-flight frames to drain.
  const toggle = React.useCallback(() => {
    onOpenChange(!open);
  }, [onOpenChange, open]);

  // Outside click / tap closes reliably across mobile and desktop (including iframe taps).
  React.useEffect(() => {
    if (!open) return;
    return attachOutsideDismiss({
      isInside: (target, path) =>
        Boolean(
          cardRef.current?.contains(target) ||
            triggerRef.current?.contains(target) ||
            (path &&
              ((cardRef.current && path.includes(cardRef.current)) ||
                (triggerRef.current && path.includes(triggerRef.current)))),
        ),
      onDismiss: () => onOpenChange(false),
    });
  }, [open, onOpenChange]);

  // Escape closes and returns focus to the trigger.
  React.useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onOpenChange(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [open, onOpenChange]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      onOpenChange(false);
      return;
    }
    const inSearch = event.target === searchRef.current;
    // Typing on a focused row jumps into the search box.
    if (
      searchRef.current &&
      !inSearch &&
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      searchRef.current.focus({ preventScroll: true });
      return;
    }
    if (inSearch && (event.key === "Home" || event.key === "End")) return;
    if (inSearch && event.key === "Enter") {
      event.preventDefault();
      const firstRow = cardRef.current?.querySelector<HTMLElement>(
        '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])',
      );
      firstRow?.click();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nodes = Array.from(
      cardRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? [],
    ).filter((node) => !node.hasAttribute("disabled"));
    if (!nodes.length) return;
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    let next = 0;
    if (event.key === "ArrowDown") next = at < 0 ? 0 : (at + 1) % nodes.length;
    if (event.key === "ArrowUp") next = at < 0 ? nodes.length - 1 : (at - 1 + nodes.length) % nodes.length;
    if (event.key === "End") next = nodes.length - 1;
    nodes[next]?.focus({ preventScroll: true });
  };

  const handleSelect = React.useCallback(
    (item: MorphMenuItem) => {
      item.onSelect();
      onOpenChange(false);
    },
    [onOpenChange],
  );

  const hidden = !open && !mounted;
  if (hidden && typeof document === "undefined") return null;

  const panel = (
    <div
      ref={cardRef}
      id={menuId}
      role="menu"
      aria-label={label}
      data-morph-menu=""
      onKeyDown={onKeyDown}
      className={cn(
        "fixed left-0 top-0 z-[80] overflow-hidden border border-[var(--border-strong)]",
        "bg-[color-mix(in_oklab,var(--surface-1)_99%,transparent)]",
        "shadow-[0_18px_50px_-20px_rgba(0,0,0,.55)]",
        className,
      )}
      style={{
        visibility: "hidden",
        borderRadius: FINAL_RADIUS,
        transformOrigin: "0px 0px",
        touchAction: "manipulation",
        contain: "layout style paint",
      }}
    >
      <div
        ref={contentRef}
        className="flex h-full w-full flex-col p-1.5"
        style={{
          transformOrigin: "center center",
          contain: "layout style paint",
        }}
      >
        {heading ? (
          <p className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--faint)]">
            {heading}
          </p>
        ) : null}
        {searchable && search ? (
          <label className="mb-1 flex shrink-0 items-center gap-2 rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)] px-2.5">
            <Search size={13} strokeWidth={1.9} className="shrink-0 text-[var(--faint)]" aria-hidden="true" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={search.placeholder}
              aria-label={search.placeholder}
              dir="auto"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="h-9 min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-[var(--faint)]"
            />
          </label>
        ) : null}
        <div
          ref={listRef}
          className="min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain"
          style={{ touchAction: "pan-y" }}
        >
          {windowed.searching && windowed.rows.length === 0 && search ? (
            <p className="px-3 py-6 text-center text-[12px] text-[var(--faint)]" role="status">
              {search.emptyLabel}
            </p>
          ) : null}
          {windowed.rows.map((item, idx) => (
            <React.Fragment key={item.id}>
              {item.sectionHeader && !windowed.searching ? (
                <div
                  role="presentation"
                  className={cn(
                    "px-2.5 pb-1 text-[10px] font-semibold tracking-[0.04em] text-[var(--faint)]",
                    idx > 0 ? "mt-1.5 border-t border-[var(--border)] pt-2" : "pt-1",
                  )}
                >
                  {item.sectionHeader}
                </div>
              ) : null}
              <MorphMenuRow item={item} onSelect={handleSelect} />
            </React.Fragment>
          ))}
          {searchable && search && windowed.hidden > 0 ? (
            windowed.searching ? (
              <p className="px-3 pb-1 pt-2 text-center text-[11px] text-[var(--faint)]" role="status">
                {search.refineLabel(windowed.rows.length, windowed.total)}
              </p>
            ) : (
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setExtra((value) => value + 40)}
                className="mt-1 flex min-h-10 w-full items-center justify-center rounded-[10px] px-3 text-[12px] font-medium text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface-2)] hover:text-foreground"
              >
                {search.moreLabel(windowed.hidden)}
              </button>
            )
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <style>{`[data-morph-trigger]{position:relative;touch-action:manipulation}[data-morph-trigger]:not(.ogb-btn)::after{content:"";position:absolute;inset:-7px 0;border-radius:999px}`}</style>
      {trigger({
        ref: triggerRef,
        onClick: (event) => {
          event.preventDefault();
          event.stopPropagation();
          toggle();
        },
        onPointerDown: (event) => event.stopPropagation(),
        "aria-expanded": open,
        "aria-haspopup": "menu",
        "aria-controls": menuId,
        "data-morph-trigger": "",
      })}
      {typeof document !== "undefined" && (open || mounted) ? createPortal(panel, document.body) : null}
    </>
  );
}

export { SORT_OPEN_MS as MORPH_MENU_OPEN_MS, SORT_CLOSE_MS as MORPH_MENU_CLOSE_MS };
