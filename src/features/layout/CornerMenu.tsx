// layout feature: CornerMenu; change its UI/flow here and keep related state/API calls in sync.
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown } from "lucide-react";
import * as React from "react";
import { createPortal } from "react-dom";
import { attachOutsideDismiss } from "@/lib/outsideDismiss";
import {
  SORT_CLOSE_EASE,
  SORT_CLOSE_MS,
  SORT_OPEN_EASE,
  SORT_OPEN_MS,
} from "@/lib/sortMenuMotion";
import { cn } from "@/lib/utils";

/**
 * CornerMenu — a round button in the top-left corner that morphs into a card
 * of navigation items and grows downward using pure GPU-composited transitions
 * (`translate3d` / `scale3d` + `opacity` on the compositor thread at 60fps+).
 *
 * Keep the layout LTR everywhere — Persian labels keep RTL reading direction
 * (`rtl` class / `dir="rtl"`) inside an LTR row, never mirrored.
 */

export type CornerIconComponent = React.ComponentType<{
  className?: string;
  strokeWidth?: string | number;
}>;

/** Exact SVG icons from Sidebar v2.html */
export function SidebarTriggerGlyph({ className }: { className?: string }) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M4 7h16M4 12h16M4 17h10" />
    </svg>
  );
}

export function SidebarNewIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" />
    </svg>
  );
}

export function SidebarSearchIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3" />
    </svg>
  );
}

export function SidebarProjectsIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <rect x="14" y="14" width="7" height="7" rx="2" />
    </svg>
  );
}

export function SidebarConnectionsIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="6" cy="5" r="2.5" />
      <circle cx="6" cy="19" r="2.5" />
      <circle cx="18" cy="12" r="2.5" />
      <path d="M6 7.5v9M8.3 6.2c5 .5 7.2 2.3 7.2 3.8" />
    </svg>
  );
}

export function SidebarAutoIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

/** Deterministic hue (0-359) from a label, identical to Sidebar v2.html. */
export function sidebarHue(label: string): number {
  let h = 0;
  for (const c of label) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

const isPersianText = (text: string) => /[\u0600-\u06FF]/.test(text);

export interface CornerMenuItem {
  id: string;
  label: string;
  icon?: CornerIconComponent;
  /** Single-character project tile (`.pt` from Sidebar v2.html). */
  tile?: string;
  /** Minimal glowing dot indicator (`.dot` from Sidebar v2.html) for chat rows. */
  dot?: boolean;
  /** Row visual variant: compact `chat` row with gradient fade mask, or muted `more` row. */
  variant?: "default" | "chat" | "more";
  /** URL to navigate to. Rendered as an anchor instead of a button. */
  href?: string;
  /** Action to run. Closes the menu first unless `keepOpen` is true. */
  onClick?: () => void;
  /** Keep the menu open when clicking this item (e.g. inline search toggle, "Show all"). */
  keepOpen?: boolean;
  /** Highlight as the current destination. */
  active?: boolean;
  /** Hue (0–360) for the hover glow. Defaults to deterministic hue from label or 262. */
  hue?: number;
  /** Trailing three-dots menu actions for this item (e.g. chat pin/rename/delete). */
  menuItems?: CornerMenuItem[];
  /** Accessible label for the trailing menu trigger. */
  menuLabel?: string;
  /** Optional inline expandable submenu panel rendered below this item. */
  submenu?: React.ReactNode;
}

export interface CornerMenuSection {
  id: string;
  /** Optional small heading above the group. */
  title?: string;
  items: CornerMenuItem[];
  /** Empty-state text shown when `items` is empty (e.g. during inline search). */
  emptyText?: string;
}

export interface CornerMenuProps {
  sections: CornerMenuSection[];
  /** Accessible name of the trigger and the menu. */
  label?: string;
  className?: string;
  /** Which edge of the trigger the card grows from. Defaults to the left one. */
  anchor?: "left" | "right";
  /** Icon inside the round trigger. Defaults to the Sidebar v2.html 3-line glyph. */
  icon?: CornerIconComponent;
  /** Optional brand row pinned above the items, e.g. the site logo. */
  header?: React.ReactNode;
  /** Optional pinned footer below the scrollable items (e.g. AccountCard). */
  footer?: React.ReactNode | ((close: () => void) => React.ReactNode);
  /** Control the open animation from another trigger while keeping this menu's anchor. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Hide the built-in trigger when another button controls the menu. */
  hideTrigger?: boolean;
  /** Inline search box (`.sbox` from Sidebar v2.html) rendered below the first section. */
  searchOpen?: boolean;
  onSearchOpenChange?: (open: boolean) => void;
  searchQuery?: string;
  onSearchQueryChange?: (query: string) => void;
  searchPlaceholder?: string;
}

const SETTLED_F_R = 869;
const SETTLED_F_B = 668;
const TRIGGER_SIZE = 48;

const openCoordinators = new Map<string, () => void>();

function closeOtherCornerMenus(selfId: string) {
  for (const [id, close] of openCoordinators) {
    if (id !== selfId) close();
  }
}

const CSS = `
.cm-scrim{position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:35;cursor:pointer;touch-action:manipulation;display:none}
.cm-root{position:relative;width:48px;height:48px;z-index:40;flex:none}
.cm-root-proxy{position:absolute}
.cm-trigger{position:absolute;inset:0;display:grid;place-items:center;padding:0;border-radius:50%;cursor:pointer;
  border:1px solid var(--border-strong,var(--border));
  background:color-mix(in oklab,var(--foreground) 5%,transparent);
  color:var(--foreground)}
.cm-trigger:focus-visible{outline:2px solid #8f84ff;outline-offset:-2px}
.cm-trigger-proxy{opacity:0!important;pointer-events:none!important}
.cm-icon{display:grid;place-items:center}
.cm-card{position:absolute;left:0;top:0;opacity:0;overflow:hidden;pointer-events:none;display:none;
  border:1px solid var(--border-strong,var(--border));
  background:linear-gradient(180deg,color-mix(in oklab,var(--foreground) 6%,transparent),color-mix(in oklab,var(--foreground) 1.5%,transparent)),var(--surface-1);
  box-shadow:inset 0 1px 0 rgba(255,255,255,.22),0 24px 48px rgba(0,0,0,.45)}
.cm-cont{position:absolute;left:0;top:0;padding:14px 10px 12px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;
  color:var(--foreground);font:inherit}
.cm-cont::-webkit-scrollbar{display:none}
.cm-cont-footer{display:flex;flex-direction:column;overflow:visible}
.cm-scroll{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none}
.cm-scroll::-webkit-scrollbar{display:none}
.cm-footer{flex:none;position:relative;z-index:20;padding-top:10px;margin-top:6px;border-top:1px solid var(--border)}
.cm-brand{display:flex;align-items:center;gap:10px;padding:2px 10px 11px;margin-bottom:4px;border-bottom:1px solid var(--border)}
.cm-nav{display:flex;flex-direction:column;gap:2px}
.cm-sec{margin:18px 0 6px;padding:0 10px;color:var(--muted-foreground);font-size:13px;font-weight:400}
.cm-sec:first-child{margin-top:4px}
.cm-row-wrap{position:relative}
.cm-row{position:relative;display:flex;align-items:center;width:100%;border-radius:10px;transition:background .14s ease}
.cm-row:hover,.cm-row:focus-within{background:color-mix(in oklab,var(--foreground) 5.5%,transparent)}
.cm-row[data-active="true"]{background:color-mix(in oklab,var(--foreground) 8%,transparent)}
.cm-row[data-actions-open="true"]{background:color-mix(in oklab,var(--foreground) 8.5%,transparent)}
.cm-item{display:flex;align-items:center;gap:12px;flex:1;min-width:0;width:100%;height:40px;padding:0 10px;border:0;border-radius:10px;
  background:none;cursor:pointer;text-align:left;color:inherit;font:inherit;font-size:14.5px;line-height:1.4;text-decoration:none;transition:background .15s}
.cm-item:hover{background:color-mix(in oklab,var(--foreground) 6%,transparent)}
.cm-item[aria-current="true"]{background:color-mix(in oklab,var(--foreground) 9%,transparent)}
.cm-row .cm-item,.cm-row .cm-item:hover,.cm-row .cm-item[aria-current="true"]{background:transparent;padding-right:34px}
.cm-item:focus-visible{outline:2px solid #8f84ff;outline-offset:-2px}
.cm-item-chat{height:36px}
.cm-item-more{color:var(--muted-foreground);height:34px;font-size:13.5px}
.cm-item-more:hover{color:var(--foreground)}
.cm-label{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cm-label-rtl{direction:rtl;text-align:left}
.cm-item-chat .cm-label{text-overflow:clip;-webkit-mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent);mask-image:linear-gradient(to right,#000 calc(100% - 28px),transparent)}
.cm-item-chat .cm-label-rtl{-webkit-mask-image:linear-gradient(to right,transparent,#000 28px);mask-image:linear-gradient(to right,transparent,#000 28px);text-align:right}
/* Plain by default, coloured + glowing only on hover / focus / press (exact Sidebar v2.html) */
.cm-chip{width:28px;height:28px;border-radius:9px;display:grid;place-items:center;flex:none;transition:background .2s,box-shadow .2s}
.cm-chip svg{width:18px;height:18px;stroke:var(--muted-foreground);fill:none;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round;transition:stroke .2s}
.cm-pt{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;font-size:12px;font-weight:600;flex:none;
  background:color-mix(in oklab,var(--foreground) 8%,var(--surface-2));color:var(--muted-foreground);border:1px solid var(--border);
  transition:background .2s,box-shadow .2s,color .2s,border-color .2s}
.cm-dot{width:7px;height:7px;border-radius:50%;margin:0 10px 0 7px;flex:none;background:var(--muted-foreground);opacity:.6;
  transition:background .2s,box-shadow .2s,opacity .2s}
.cm-item:hover .cm-chip,.cm-item:focus-visible .cm-chip,.cm-item:active .cm-chip{
  background:linear-gradient(145deg,hsl(var(--cm-h) 90% 64%),hsl(var(--cm-h) 80% 42%));
  box-shadow:0 0 14px hsl(var(--cm-h) 90% 55% / .5),inset 0 1px 0 rgba(255,255,255,.4)}
.cm-item:hover .cm-chip svg,.cm-item:focus-visible .cm-chip svg,.cm-item:active .cm-chip svg{stroke:#fff}
.cm-item:hover .cm-pt,.cm-item:focus-visible .cm-pt,.cm-item:active .cm-pt{
  background:linear-gradient(145deg,hsl(var(--cm-h) 80% 58%),hsl(var(--cm-h) 70% 38%));
  border-color:transparent;color:#fff;box-shadow:0 0 12px hsl(var(--cm-h) 85% 55% / .4)}
.cm-item:hover .cm-dot,.cm-item:focus-visible .cm-dot,.cm-item:active .cm-dot{
  background:hsl(var(--cm-h) 90% 62%);opacity:1;box-shadow:0 0 10px hsl(var(--cm-h) 90% 60% / .8)}
/* Inline search box (exact Sidebar v2.html .sbox) */
.cm-sbox{margin:6px 0 4px}
.cm-sbox input{width:100%;height:38px;border-radius:10px;border:1px solid var(--border-strong,var(--border));
  background:transparent;color:var(--foreground);padding:0 12px;outline:none;font:inherit;font-size:13.5px}
.cm-sbox input::placeholder{color:var(--muted-foreground)}
.cm-sbox input:focus{border-color:#8f84ff}
.cm-empty{padding:6px 10px;color:var(--muted-foreground);font-size:13px}
/* Subtle trailing three-dots & floating context popover */
.cm-more{position:absolute;right:5px;top:50%;transform:translateY(-50%);display:grid;place-items:center;
  width:26px;height:26px;padding:0;border:0;border-radius:7px;background:transparent;
  color:var(--muted-foreground);cursor:pointer;opacity:0;
  transition:background .14s ease,opacity .14s ease,color .14s ease}
.cm-row:hover .cm-more,.cm-row:focus-within .cm-more,.cm-more[aria-expanded="true"]{opacity:.72}
.cm-more:hover,.cm-more[aria-expanded="true"]{opacity:1;color:var(--foreground);background:color-mix(in oklab,var(--foreground) 8%,transparent)}
@media(hover:none){.cm-more{opacity:.58}}
.cm-more:focus-visible{outline:2px solid #8f84ff;outline-offset:-1px;opacity:1}
.cm-more svg{width:15px;height:15px;display:block}
.cm-ctx-menu{position:fixed;z-index:95;width:168px;padding:5px;border-radius:13px;
  border:1px solid var(--border-strong,var(--border));
  background:color-mix(in oklab,var(--surface-1) 96%,transparent);
  backdrop-filter:blur(22px) saturate(165%);-webkit-backdrop-filter:blur(22px) saturate(165%);
  box-shadow:0 12px 30px -8px rgba(0,0,0,.26),0 2px 8px rgba(0,0,0,.08),inset 0 1px 0 rgba(255,255,255,.14);
  color:var(--foreground);font-family:var(--font-sans,system-ui,-apple-system,sans-serif);user-select:none;
  will-change:transform,opacity}
@media(max-width:768px),(hover:none) and (pointer:coarse){
  .cm-card,.cm-ctx-menu{
    backdrop-filter:none!important;
    -webkit-backdrop-filter:none!important;
  }
  .dark .cm-card,.dark .cm-ctx-menu{
    background:rgba(23,23,23,.90)!important;
    box-shadow:inset 0 1px 0 rgba(255,255,255,.12),0 16px 32px rgba(0,0,0,.42);
  }
  :root:not(.dark) .cm-card,:root:not(.dark) .cm-ctx-menu{
    background:rgba(250,250,252,.94)!important;
    box-shadow:0 14px 28px rgba(0,0,0,.14);
  }
}
html[data-perf-tier="low"] .cm-card,
html[data-perf-tier="low"] .cm-ctx-menu,
html.low-end-device .cm-card,
html.low-end-device .cm-ctx-menu{
  backdrop-filter:none!important;
  -webkit-backdrop-filter:none!important;
}
.cm-ctx-inner{display:flex;flex-direction:column;gap:1px}
.cm-ctx-sep{height:1px;margin:4px 6px;background:var(--border)}
.cm-ctx-btn{display:flex;align-items:center;gap:9px;width:100%;height:33px;padding:0 9px;border:0;border-radius:8px;
  background:transparent;cursor:pointer;color:var(--foreground);font:inherit;font-size:13px;font-weight:450;
  letter-spacing:-.005em;text-align:start;white-space:nowrap;transition:background .12s ease,color .12s ease}
.cm-ctx-btn:hover,.cm-ctx-btn:focus-visible{background:color-mix(in oklab,var(--foreground) 7%,transparent);outline:none}
.cm-ctx-btn:active{background:color-mix(in oklab,var(--foreground) 10.5%,transparent)}
.cm-ctx-btn svg{width:14.5px;height:14.5px;flex:none;color:var(--muted-foreground);transition:color .12s ease}
.cm-ctx-btn:hover svg{color:var(--foreground)}
.cm-ctx-btn[data-danger="true"]{color:var(--destructive)}
.cm-ctx-btn[data-danger="true"] svg{color:var(--destructive);opacity:.9}
.cm-ctx-btn[data-danger="true"]:hover,.cm-ctx-btn[data-danger="true"]:focus-visible{background:var(--destructive-soft);color:var(--destructive)}
.cm-ctx-btn span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
.cm-chev{width:15px;height:15px;flex:none;color:var(--muted-foreground);transition:transform .2s ease}
.cm-item[aria-expanded="true"] .cm-chev{transform:rotate(180deg)}
.cm-subpanel{margin:2px 6px 6px;padding:6px 8px 8px;border-radius:12px;background:color-mix(in oklab,var(--foreground) 4%,transparent);border:1px solid var(--border)}
@media(prefers-reduced-motion:reduce){
  .cm-item,.cm-chip,.cm-chip svg,.cm-pt,.cm-dot,.cm-more,.cm-ctx-btn,.cm-chev{transition:none!important}
}
`;

let stylesInjected = false;
function ensureCornerMenuStyles() {
  if (stylesInjected || typeof document === "undefined") return;
  const existing = document.getElementById("cm-styles");
  if (existing) {
    existing.textContent = CSS;
  } else {
    const tag = document.createElement("style");
    tag.id = "cm-styles";
    tag.textContent = CSS;
    document.head.appendChild(tag);
  }
  stylesInjected = true;
}

export const CornerMenu = React.memo(function CornerMenu({
  sections,
  label,
  className,
  anchor = "left",
  icon: TriggerIcon = SidebarTriggerGlyph,
  header,
  footer,
  open,
  onOpenChange,
  hideTrigger = false,
  searchOpen = false,
  onSearchOpenChange,
  searchQuery = "",
  onSearchQueryChange,
  searchPlaceholder,
}: CornerMenuProps) {
  const [expanded, setExpanded] = React.useState(false);
  const reducedMotion = useReducedMotion();
  const menuId = React.useId();
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const contRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement | null>(null);
  const iconRef = React.useRef<HTMLSpanElement | null>(null);
  const scrimRef = React.useRef<HTMLDivElement | null>(null);
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const ctxMenuRef = React.useRef<HTMLDivElement | null>(null);
  const ctxTriggerElRef = React.useRef<HTMLButtonElement | null>(null);
  const hasOpenCtxRef = React.useRef(false);
  const closeCtxRef = React.useRef<() => void>(() => undefined);

  const stateRef = React.useRef<"closed" | "opening" | "open" | "closing">("closed");
  const settleTimerRef = React.useRef<number>(0);
  const sizeRef = React.useRef({ width: 300, height: 600 });

  const openPropRef = React.useRef(open);
  openPropRef.current = open;
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const anchorRef = React.useRef(anchor);
  anchorRef.current = anchor;
  const hideTriggerRef = React.useRef(hideTrigger);
  hideTriggerRef.current = hideTrigger;
  const hasFooterRef = React.useRef(Boolean(footer));
  hasFooterRef.current = Boolean(footer);
  const searchOpenRef = React.useRef(searchOpen);
  searchOpenRef.current = searchOpen;
  const onSearchOpenChangeRef = React.useRef(onSearchOpenChange);
  onSearchOpenChangeRef.current = onSearchOpenChange;
  const onSearchQueryChangeRef = React.useRef(onSearchQueryChange);
  onSearchQueryChangeRef.current = onSearchQueryChange;
  const resetSubmenusRef = React.useRef<() => void>(() => undefined);

  const apiRef = React.useRef<{
    toggle: () => void;
    open: () => void;
    close: () => void;
    syncOpen: (open: boolean) => void;
  }>({
    toggle: () => undefined,
    open: () => undefined,
    close: () => undefined,
    syncOpen: () => undefined,
  });

  React.useLayoutEffect(() => {
    ensureCornerMenuStyles();
  }, []);

  React.useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
    }
  }, [searchOpen]);

  React.useEffect(() => {
    const root = rootRef.current;
    const card = cardRef.current;
    const cont = contRef.current;
    const trigger = triggerRef.current;
    const icon = iconRef.current;
    const scrim = scrimRef.current;
    if (!root || !card || !cont || !trigger || !icon || !scrim) return;

    const setOpenDom = (isOpen: boolean) => {
      trigger.setAttribute("aria-expanded", String(isOpen));
      card.style.pointerEvents = isOpen ? "auto" : "none";
      scrim.style.pointerEvents = isOpen ? "auto" : "none";
      card.inert = !isOpen;
    };

    const setOpen = (isOpen: boolean) => {
      setOpenDom(isOpen);
      setExpanded(isOpen);
    };

    let measured = false;
    let settledDrift = 0;
    let settledTop = 0;

    const measure = () => {
      const top = root.getBoundingClientRect().top;
      const width = Math.min(300, window.innerWidth - 32);
      const height = Math.min(640, Math.max(320, window.innerHeight - Math.max(32, top + 20)));
      sizeRef.current = { width, height };
      const k = width / 556;
      const ky = height / 595;
      // Preserve exact settled open coordinates, dimensions, and radius.
      settledDrift = -(SETTLED_F_R - 836) * k * 0.3;
      settledTop = (734 - SETTLED_F_B - 45) * ky * 0.5;
      const isRight = anchorRef.current === "right";
      const cardLeft = isRight ? TRIGGER_SIZE - (settledDrift + width) : settledDrift;
      const originX = TRIGGER_SIZE * 0.5 - cardLeft;
      const originY = TRIGGER_SIZE * 0.5 - settledTop;

      card.style.left = `${cardLeft}px`;
      card.style.top = `${settledTop}px`;
      card.style.width = `${width}px`;
      card.style.height = `${height}px`;
      card.style.borderRadius = "22.5px";
      card.style.transformOrigin = `${originX.toFixed(2)}px ${originY.toFixed(2)}px`;
      cont.style.width = `${width}px`;
      cont.style.height = `${height}px`;
      cont.style.transformOrigin = `${originX.toFixed(2)}px ${originY.toFixed(2)}px`;
      measured = true;
    };

    const getClosedScale = () => {
      const { width: FW, height: FH } = sizeRef.current;
      const sx = Math.max(0.14, TRIGGER_SIZE / Math.max(1, FW));
      const sy = Math.max(0.08, TRIGGER_SIZE / Math.max(1, FH));
      return { sx: sx.toFixed(4), sy: sy.toFixed(4) };
    };

    const clearTransitions = () => {
      card.style.transition = "";
      cont.style.transition = "";
      scrim.style.transition = "";
      trigger.style.transition = "";
      icon.style.transition = "";
    };

    const settleVisuals = (isOpen: boolean) => {
      clearTransitions();
      card.style.willChange = "";
      card.style.contain = "";
      cont.style.willChange = "";
      scrim.style.willChange = "";
      trigger.style.willChange = "";
      icon.style.willChange = "";
      if (isOpen) {
        card.style.display = "block";
        scrim.style.display = "block";
        card.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
        card.style.opacity = "1";
        scrim.style.opacity = "0.45";
        cont.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
        cont.style.opacity = "1";
        trigger.style.opacity = "0";
        icon.style.opacity = "0";
        icon.style.transform = "translate3d(0,0,0) scale3d(0.85,0.85,1)";
        card.style.overflow = hasFooterRef.current ? "visible" : "hidden";
      } else {
        const { sx, sy } = getClosedScale();
        card.style.overflow = "hidden";
        card.style.display = "none";
        scrim.style.display = "none";
        card.style.transform = `translate3d(0,0,0) scale3d(${sx},${sy},1)`;
        card.style.opacity = "0";
        scrim.style.opacity = "0";
        cont.style.transform = "translate3d(0,0,0) scale3d(0.92,0.92,1)";
        cont.style.opacity = "0";
        trigger.style.opacity = "1";
        icon.style.opacity = "1";
        icon.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
      }
    };

    const focusFirstItem = () => {
      const first = cont.querySelector<HTMLElement>("[data-corner-item]");
      first?.focus({ preventScroll: true });
    };

    /**
     * Pure compositor-thread 60fps+ hardware-accelerated open/close transition.
     * Eliminates 30fps JS `requestAnimationFrame` keyframe loops on mobile.
     */
    const start = (kind: "open" | "close") => {
      if (settleTimerRef.current) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = 0;
      }

      if (kind === "open") {
        if (!measured) measure();
        card.style.display = "block";
        scrim.style.display = "block";
      } else {
        resetSubmenusRef.current();
        if (document.activeElement instanceof HTMLElement && cont.contains(document.activeElement)) {
          document.activeElement.blur();
        }
      }

      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const isOpen = kind === "open";
        stateRef.current = isOpen ? "open" : "closed";
        settleVisuals(isOpen);
        setOpen(isOpen);
        if (isOpen) focusFirstItem();
        return;
      }

      const { sx, sy } = getClosedScale();
      const durationMs = kind === "open" ? Math.min(260, SORT_OPEN_MS) : Math.min(180, SORT_CLOSE_MS);
      const easeCss =
        kind === "open"
          ? "cubic-bezier(0.22, 1, 0.36, 1)"
          : "cubic-bezier(0.32, 0, 0.15, 1)";

      card.style.overflow = "hidden";
      card.style.willChange = "transform, opacity";
      card.style.contain = "layout style paint";
      cont.style.willChange = "transform, opacity";
      scrim.style.willChange = "opacity";
      trigger.style.willChange = "opacity";
      icon.style.willChange = "transform, opacity";

      if (kind === "open") {
        if (stateRef.current === "closed") {
          clearTransitions();
          card.style.transform = `translate3d(0,0,0) scale3d(${sx},${sy},1)`;
          card.style.opacity = "0";
          cont.style.transform = "translate3d(0,0,0) scale3d(0.92,0.92,1)";
          cont.style.opacity = "0";
          scrim.style.opacity = "0";
          // Commit starting GPU layer state before triggering compositor transition
          void card.offsetWidth;
        }
        stateRef.current = "opening";
        setOpenDom(true);
        card.style.transition = `transform ${durationMs}ms ${easeCss}, opacity ${Math.round(durationMs * 0.45)}ms ease-out`;
        cont.style.transition = `transform ${durationMs}ms ${easeCss}, opacity ${Math.round(durationMs * 0.65)}ms ease-out 20ms`;
        scrim.style.transition = `opacity ${durationMs}ms ease-out`;
        trigger.style.transition = `opacity 120ms ease-out`;
        icon.style.transition = `transform 160ms ${easeCss}, opacity 120ms ease-out`;

        card.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
        card.style.opacity = "1";
        cont.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
        cont.style.opacity = "1";
        scrim.style.opacity = "0.45";
        trigger.style.opacity = "0";
        icon.style.opacity = "0";
        icon.style.transform = "translate3d(0,0,0) scale3d(0.85,0.85,1)";
      } else {
        stateRef.current = "closing";
        card.style.pointerEvents = "none";
        scrim.style.pointerEvents = "none";

        card.style.transition = `transform ${durationMs}ms ${easeCss}, opacity ${Math.round(durationMs * 0.55)}ms ease-in ${Math.round(durationMs * 0.35)}ms`;
        cont.style.transition = `transform ${durationMs}ms ${easeCss}, opacity ${Math.round(durationMs * 0.5)}ms ease-in`;
        scrim.style.transition = `opacity ${durationMs}ms ease-in`;
        trigger.style.transition = `opacity 140ms ease-out 40ms`;
        icon.style.transition = `transform 170ms ${easeCss}, opacity 140ms ease-out 40ms`;

        card.style.transform = `translate3d(0,0,0) scale3d(${sx},${sy},1)`;
        card.style.opacity = "0";
        cont.style.transform = "translate3d(0,0,0) scale3d(0.92,0.92,1)";
        cont.style.opacity = "0";
        scrim.style.opacity = "0";
        trigger.style.opacity = "1";
        icon.style.opacity = "1";
        icon.style.transform = "translate3d(0,0,0) scale3d(1,1,1)";
      }

      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = 0;
        const isOpen = kind === "open";
        stateRef.current = isOpen ? "open" : "closed";
        settleVisuals(isOpen);
        setOpen(isOpen);
        if (isOpen) {
          focusFirstItem();
        } else {
          if (searchOpenRef.current) {
            onSearchOpenChangeRef.current?.(false);
            onSearchQueryChangeRef.current?.("");
          }
          if (!hideTriggerRef.current) trigger.focus({ preventScroll: true });
        }
      }, durationMs + 16);
    };

    const toggleInternal = () => {
      if (stateRef.current === "closed" || stateRef.current === "closing") {
        closeOtherCornerMenus(menuId);
        start("open");
      } else {
        start("close");
      }
    };

    const show = () => {
      if (stateRef.current === "open" || stateRef.current === "opening") return;
      closeOtherCornerMenus(menuId);
      start("open");
    };

    const hide = () => {
      if (stateRef.current === "closed" || stateRef.current === "closing") return;
      start("close");
    };

    const toggle = () => {
      if (openPropRef.current !== undefined) {
        const currentlyOpen = stateRef.current === "open" || stateRef.current === "opening";
        onOpenChangeRef.current?.(!currentlyOpen);
        return;
      }
      toggleInternal();
    };

    const close = () => {
      if (openPropRef.current !== undefined) {
        onOpenChangeRef.current?.(false);
        return;
      }
      if (stateRef.current === "open" || stateRef.current === "opening") {
        start("close");
      }
    };

    apiRef.current = { toggle, open: show, close, syncOpen: (isOpen) => (isOpen ? show() : hide()) };
    openCoordinators.set(menuId, close);

    const onKeyDown = (event: KeyboardEvent) => {
      if (stateRef.current !== "open" && stateRef.current !== "opening") return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (hasOpenCtxRef.current) {
          closeCtxRef.current();
        } else if (searchOpenRef.current && onSearchOpenChangeRef.current) {
          onSearchOpenChangeRef.current(false);
          onSearchQueryChangeRef.current?.("");
        } else {
          close();
        }
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "k" &&
        onSearchOpenChangeRef.current
      ) {
        event.preventDefault();
        onSearchOpenChangeRef.current(true);
        requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }));
      }
    };

    const onResize = () => {
      closeCtxRef.current();
      if (stateRef.current === "open") {
        measure();
        settleVisuals(true);
      } else {
        measured = false;
      }
    };

    const onScrim = () => {
      if (stateRef.current === "open" || stateRef.current === "opening") close();
    };

    const detachOutside = attachOutsideDismiss({
      isActive: () => stateRef.current === "open" || stateRef.current === "opening",
      isInside: (target, path) => {
        const ctxEl = ctxMenuRef.current;
        return (
          card.contains(target) ||
          trigger.contains(target) ||
          Boolean(ctxEl && ctxEl.contains(target)) ||
          Boolean(
            path &&
              (path.includes(card) ||
                path.includes(trigger) ||
                Boolean(ctxEl && path.includes(ctxEl))),
          )
        );
      },
      onDismiss: close,
    });

    measure();
    settleVisuals(false);
    setOpen(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    scrim.addEventListener("click", onScrim);

    return () => {
      detachOutside();
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = 0;
      openCoordinators.delete(menuId);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
      scrim.removeEventListener("click", onScrim);
    };
  }, [menuId]);

  React.useEffect(() => {
    if (open === undefined) return;
    apiRef.current.syncOpen(open);
  }, [open]);

  const [actionMenu, setActionMenu] = React.useState<{
    itemId: string;
    menuLabel: string;
    items: CornerMenuItem[];
    left: number;
    top?: number;
    bottom?: number;
    originX: "left" | "right";
    originY: "top" | "bottom";
  } | null>(null);
  const [openSubmenuId, setOpenSubmenuId] = React.useState<string | null>(null);

  hasOpenCtxRef.current = Boolean(actionMenu);
  closeCtxRef.current = () => {
    ctxTriggerElRef.current = null;
    setActionMenu(null);
  };
  resetSubmenusRef.current = () => {
    ctxTriggerElRef.current = null;
    setActionMenu(null);
    setOpenSubmenuId(null);
  };

  React.useEffect(() => {
    if (!expanded) {
      ctxTriggerElRef.current = null;
      setActionMenu(null);
      setOpenSubmenuId(null);
    }
  }, [expanded]);

  React.useEffect(() => {
    if (!actionMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (ctxMenuRef.current?.contains(target)) return;
      if (ctxTriggerElRef.current?.contains(target)) return;
      ctxTriggerElRef.current = null;
      setActionMenu(null);
    };
    const onScroll = (e: Event) => {
      if (ctxMenuRef.current && e.target instanceof Node && ctxMenuRef.current.contains(e.target)) {
        return;
      }
      ctxTriggerElRef.current = null;
      setActionMenu(null);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [actionMenu]);

  const toggleActionMenu = (
    item: CornerMenuItem,
    buttonEl: HTMLButtonElement,
  ) => {
    if (!item.menuItems?.length) return;
    if (actionMenu?.itemId === item.id) {
      ctxTriggerElRef.current = null;
      setActionMenu(null);
      return;
    }
    ctxTriggerElRef.current = buttonEl;
    const rect = buttonEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const MENU_W = 168;
    const estH = item.menuItems.length * 34 + 18;

    let left: number;
    let originX: "left" | "right";
    if (rect.left - 4 + MENU_W <= vw - 12) {
      left = Math.max(10, Math.round(rect.left - 4));
      originX = "left";
    } else {
      left = Math.max(10, Math.min(vw - MENU_W - 10, Math.round(rect.right - MENU_W)));
      originX = "right";
    }

    const spaceBelow = vh - rect.bottom;
    const flipUp = spaceBelow < estH + 14 && rect.top > spaceBelow;
    if (flipUp) {
      setActionMenu({
        itemId: item.id,
        menuLabel: item.menuLabel ?? "More",
        items: item.menuItems,
        left,
        bottom: Math.round(vh - rect.top + 5),
        originX,
        originY: "bottom",
      });
    } else {
      setActionMenu({
        itemId: item.id,
        menuLabel: item.menuLabel ?? "More",
        items: item.menuItems,
        left,
        top: Math.round(rect.bottom + 5),
        originX,
        originY: "top",
      });
    }
  };

  const activate = (item: CornerMenuItem) => {
    ctxTriggerElRef.current = null;
    setActionMenu(null);
    if (!item.keepOpen) {
      apiRef.current.close();
    }
    item.onClick?.();
  };

  const runItemAction = (item: CornerMenuItem) => {
    ctxTriggerElRef.current = null;
    setActionMenu(null);
    if (!item.keepOpen) {
      apiRef.current.close();
    }
    item.onClick?.();
  };

  const renderLead = (item: CornerMenuItem) => {
    if (item.icon) {
      const Icon = item.icon;
      return (
        <span className="cm-chip">
          <Icon strokeWidth={1.6} />
        </span>
      );
    }
    if (item.tile) {
      return <span className="cm-pt">{item.tile}</span>;
    }
    if (item.dot) {
      return <span className="cm-dot" />;
    }
    return null;
  };

  const renderedSections = sections.map((section, sectionIdx) => (
    <React.Fragment key={section.id}>
      <div role="group" aria-label={section.title ?? section.id}>
        {section.title ? <div className="cm-sec">{section.title}</div> : null}
        <div className="cm-nav">
          {section.items.length === 0 && section.emptyText ? (
            <div className="cm-empty" dir="auto">
              {section.emptyText}
            </div>
          ) : (
            section.items.map((item) => {
              const itemHue = item.hue ?? sidebarHue(item.label);
              const rtl = isPersianText(item.label);
              const itemClass = cn(
                "cm-item",
                item.variant === "chat" && "cm-item-chat",
                item.variant === "more" && "cm-item-more",
              );
              const itemStyle = { "--cm-h": itemHue } as React.CSSProperties;
              const content = (
                <>
                  {renderLead(item)}
                  <span className={cn("cm-label", rtl && "cm-label-rtl")} dir={rtl ? "rtl" : "ltr"}>
                    {item.label}
                  </span>
                </>
              );

              if (item.menuItems?.length) {
                const isTrayOpen = actionMenu?.itemId === item.id;
                return (
                  <div key={item.id} className="cm-row-wrap">
                    <div
                      className="cm-row"
                      data-active={item.active ? "true" : undefined}
                      data-actions-open={isTrayOpen ? "true" : undefined}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        data-corner-item=""
                        aria-current={item.active ? "true" : undefined}
                        className={itemClass}
                        style={itemStyle}
                        onClick={() => activate(item)}
                      >
                        {content}
                      </button>
                      <button
                        type="button"
                        className="cm-more"
                        aria-label={item.menuLabel ?? "More"}
                        aria-haspopup="menu"
                        aria-expanded={isTrayOpen}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleActionMenu(item, e.currentTarget);
                        }}
                      >
                        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                          <circle cx="5.5" cy="12" r="1.65" />
                          <circle cx="12" cy="12" r="1.65" />
                          <circle cx="18.5" cy="12" r="1.65" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              }

              if (item.submenu) {
                const subOpen = openSubmenuId === item.id;
                return (
                  <div key={item.id}>
                    <button
                      type="button"
                      role="menuitem"
                      data-corner-item=""
                      aria-expanded={subOpen}
                      className={itemClass}
                      style={itemStyle}
                      onClick={() => setOpenSubmenuId((cur) => (cur === item.id ? null : item.id))}
                    >
                      {content}
                      <ChevronDown className="cm-chev" aria-hidden="true" />
                    </button>
                    <AnimatePresence initial={false}>
                      {subOpen ? (
                        <motion.div
                          key={`${item.id}-sub`}
                          initial={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0, scale: 0.94 }}
                          animate={
                            reducedMotion
                              ? { opacity: 1 }
                              : {
                                  height: "auto",
                                  opacity: 1,
                                  scale: 1,
                                  transition: { duration: 0.21, ease: SORT_OPEN_EASE },
                                }
                          }
                          exit={
                            reducedMotion
                              ? { opacity: 0 }
                              : {
                                  height: 0,
                                  opacity: 0,
                                  scale: 0.94,
                                  transition: { duration: 0.155, ease: SORT_CLOSE_EASE },
                                }
                          }
                          style={{ overflow: "hidden", transformOrigin: "top center" }}
                        >
                          <div className="cm-subpanel">{item.submenu}</div>
                        </motion.div>
                      ) : null}
                    </AnimatePresence>
                  </div>
                );
              }

              if (item.href) {
                return (
                  <a
                    key={item.id}
                    href={item.href}
                    role="menuitem"
                    data-corner-item=""
                    aria-current={item.active ? "true" : undefined}
                    className={itemClass}
                    style={itemStyle}
                    onClick={() => apiRef.current.close()}
                  >
                    {content}
                  </a>
                );
              }

              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  data-corner-item=""
                  aria-current={item.active ? "true" : undefined}
                  className={itemClass}
                  style={itemStyle}
                  onClick={() => activate(item)}
                >
                  {content}
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Inline search box (`.sbox` from Sidebar v2.html) right after the top nav section */}
      {sectionIdx === 0 && searchOpen && onSearchQueryChange ? (
        <div className="cm-sbox">
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            autoComplete="off"
            dir="auto"
          />
        </div>
      ) : null}
    </React.Fragment>
  ));

  const renderedFooter = typeof footer === "function" ? footer(() => apiRef.current.close()) : footer;

  const activeCtxItems = React.useMemo(() => {
    if (!actionMenu) return null;
    for (const sec of sections) {
      for (const it of sec.items) {
        if (it.id === actionMenu.itemId && it.menuItems?.length) {
          return it.menuItems;
        }
      }
    }
    return actionMenu.items;
  }, [actionMenu, sections]);

  const ctxRtl = Boolean(activeCtxItems?.[0] && isPersianText(activeCtxItems[0].label));

  return (
    <>
      <div ref={scrimRef} className="cm-scrim" aria-hidden="true" />
      <div ref={rootRef} className={cn("cm-root", hideTrigger && "cm-root-proxy", className)} dir="ltr">
        <button
          ref={triggerRef}
          type="button"
          className={cn("cm-trigger", hideTrigger && "cm-trigger-proxy")}
          tabIndex={hideTrigger ? -1 : undefined}
          aria-hidden={hideTrigger || undefined}
          aria-label={label ?? "Menu"}
          aria-haspopup="menu"
          aria-expanded={expanded}
          aria-controls={menuId}
          onClick={() => apiRef.current.toggle()}
        >
          <span ref={iconRef} className="cm-icon" aria-hidden="true">
            <TriggerIcon className="size-5" strokeWidth={2} />
          </span>
        </button>
        <div
          ref={cardRef}
          id={menuId}
          role="menu"
          aria-label={label ?? "Menu"}
          className="cm-card"
        >
          <div
            ref={contRef}
            className={cn("cm-cont", footer && "cm-cont-footer")}
            dir="ltr"
          >
            {header ? <div className="cm-brand">{header}</div> : null}
            {footer ? (
              <>
                <div className="cm-scroll">{renderedSections}</div>
                <div className="cm-footer">{renderedFooter}</div>
              </>
            ) : (
              renderedSections
            )}
          </div>
        </div>
      </div>
      {typeof document !== "undefined"
        ? createPortal(
            <AnimatePresence>
              {actionMenu && activeCtxItems ? (
                <motion.div
                  ref={ctxMenuRef}
                  key={actionMenu.itemId}
                  role="menu"
                  aria-label={actionMenu.menuLabel}
                  dir={ctxRtl ? "rtl" : "ltr"}
                  className="cm-ctx-menu"
                  initial={
                    reducedMotion
                      ? { opacity: 0 }
                      : { opacity: 0, scaleX: 0.56, scaleY: 0.24 }
                  }
                  animate={
                    reducedMotion
                      ? { opacity: 1 }
                      : {
                          opacity: 1,
                          scaleX: 1,
                          scaleY: 1,
                          transition: {
                            scaleX: { duration: 0.3, ease: SORT_OPEN_EASE },
                            scaleY: { duration: 0.21, ease: SORT_OPEN_EASE },
                            opacity: { duration: 0.065, ease: "easeOut" },
                          },
                        }
                  }
                  exit={
                    reducedMotion
                      ? { opacity: 0 }
                      : {
                          opacity: 0,
                          scaleX: 0.56,
                          scaleY: 0.24,
                          transition: {
                            scaleX: { duration: 0.18, ease: SORT_CLOSE_EASE },
                            scaleY: { duration: 0.155, delay: 0.02, ease: SORT_CLOSE_EASE },
                            opacity: { duration: 0.065, delay: 0.115, ease: "easeIn" },
                          },
                        }
                  }
                  style={{
                    left: actionMenu.left,
                    top: actionMenu.top,
                    bottom: actionMenu.bottom,
                    transformOrigin: `${actionMenu.originY} ${actionMenu.originX}`,
                  }}
                >
                  <motion.div
                    className="cm-ctx-inner"
                    initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.6 }}
                    animate={
                      reducedMotion
                        ? { opacity: 1 }
                        : {
                            opacity: 1,
                            scale: 1,
                            transition: {
                              scale: { duration: 0.295, ease: SORT_OPEN_EASE },
                              opacity: { duration: 0.21, delay: 0.025, ease: SORT_OPEN_EASE },
                            },
                          }
                    }
                    exit={
                      reducedMotion
                        ? { opacity: 0 }
                        : {
                            opacity: 0,
                            scale: 0.6,
                            transition: {
                              scale: { duration: 0.17, ease: SORT_CLOSE_EASE },
                              opacity: { duration: 0.085, ease: SORT_CLOSE_EASE },
                            },
                          }
                    }
                    style={{
                      transformOrigin: `${actionMenu.originY} ${actionMenu.originX}`,
                    }}
                  >
                    {activeCtxItems.map((action, idx) => {
                      const AIcon = action.icon;
                      const isDanger = action.hue === 0;
                      const showSep = isDanger && idx > 0;
                      return (
                        <React.Fragment key={action.id}>
                          {showSep ? <div className="cm-ctx-sep" role="separator" /> : null}
                          <button
                            type="button"
                            role="menuitem"
                            data-danger={isDanger ? "true" : undefined}
                            className="cm-ctx-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              runItemAction(action);
                            }}
                          >
                            {AIcon ? <AIcon strokeWidth={1.65} /> : null}
                            <span dir="auto">{action.label}</span>
                          </button>
                        </React.Fragment>
                      );
                    })}
                  </motion.div>
                </motion.div>
              ) : null}
            </AnimatePresence>,
            document.body,
          )
        : null}
    </>
  );
});
