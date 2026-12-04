// Harnex Studio — static renderer: generated CSS, HTML and runtime JS.
//
// Used by: the canvas (CSS only, editor mode), the sandboxed preview and the
// exporter. Pure string generation; no DOM.

import { getDef, type RenderContext } from "./registry";
import { escapeHtml, escapeInlineScript, sanitizeStylesheet } from "./sanitize";
import { STYLE_STATES } from "./types";
import { tokensRootCss } from "./tokens";
import type { Breakpoint, NodeAnimation, StudioDocument, StudioNode, StyleDecl, StyleState } from "./types";
import { isRaw, isSlot, VOID_TAGS, type VChild, type VNode } from "./vnode";

export const nodeClass = (id: string) => `hs-${id}`;

const STATE_SELECTOR: Record<Exclude<StyleState, "default">, (cls: string) => string> = {
  hover: (c) => `.${c}:hover`,
  active: (c) => `.${c}:active`,
  focus: (c) => `.${c}:focus`,
  focusVisible: (c) => `.${c}:focus-visible`,
  disabled: (c) => `.${c}:disabled, .${c}[aria-disabled="true"]`,
  // Semantic states have no CSS pseudo-class; they target ARIA/data-state
  // conventions so authors can also trigger them from real markup.
  selected: (c) => `.${c}[data-state="selected"], .${c}[aria-selected="true"], .${c}[aria-current]`,
  expanded: (c) => `.${c}[data-state="expanded"], .${c}[aria-expanded="true"], .${c}[open]`,
  collapsed: (c) => `.${c}[data-state="collapsed"], .${c}[aria-expanded="false"]`,
  loading: (c) => `.${c}[data-state="loading"], .${c}[aria-busy="true"]`,
  error: (c) => `.${c}[data-state="error"], .${c}[aria-invalid="true"]`,
  success: (c) => `.${c}[data-state="success"]`,
};

const STATE_ATTR: Record<StyleState, string> = {
  default: "default",
  hover: "hover",
  active: "active",
  focus: "focus",
  focusVisible: "focus-visible",
  disabled: "disabled",
  selected: "selected",
  expanded: "expanded",
  collapsed: "collapsed",
  loading: "loading",
  error: "error",
  success: "success",
};

function declBlock(decl: StyleDecl, important = false): string {
  return Object.entries(decl)
    .map(([prop, value]) => `${prop}: ${value}${important ? " !important" : ""};`)
    .join(" ");
}

export interface CssOptions {
  mode: "canvas" | "export";
  /** Canvas: show this state's styles on these nodes (editor state preview). */
  forcedState?: { ids: string[]; state: StyleState };
  /** Canvas: play the animation of this node once. */
  animationPreview?: { id: string; nonce: number };
}

function mediaFor(doc: StudioDocument, bp: Breakpoint): string | null {
  if (bp === "tablet") return `@media (max-width: ${doc.settings.tabletMax}px)`;
  if (bp === "mobile") return `@media (max-width: ${doc.settings.mobileMax}px)`;
  return null;
}

/** Exact range for a breakpoint (used by responsive visibility). */
function rangeFor(doc: StudioDocument, bp: Breakpoint): string {
  const { tabletMax, mobileMax } = doc.settings;
  if (bp === "base") return `@media (min-width: ${tabletMax + 1}px)`;
  if (bp === "tablet") return `@media (min-width: ${mobileMax + 1}px) and (max-width: ${tabletMax}px)`;
  return `@media (max-width: ${mobileMax}px)`;
}

// ---------------------------------------------------------------------------
// Animations
// ---------------------------------------------------------------------------
function presetFrom(animation: NodeAnimation): string {
  const d = animation.distance;
  switch (animation.preset) {
    case "fade":
      return "opacity: 0;";
    case "slide-up":
      return `opacity: 0; transform: translateY(${d}px);`;
    case "slide-down":
      return `opacity: 0; transform: translateY(-${d}px);`;
    case "slide-left":
      return `opacity: 0; transform: translateX(${d}px);`;
    case "slide-right":
      return `opacity: 0; transform: translateX(-${d}px);`;
    case "scale":
      return "opacity: 0; transform: scale(0.88);";
    case "rotate":
      return "opacity: 0; transform: rotate(-10deg) scale(0.96);";
    case "blur":
      return "opacity: 0; filter: blur(14px);";
    default:
      return "";
  }
}

export function keyframesCss(name: string, animation: NodeAnimation): string {
  if (animation.preset === "custom" && animation.keyframes?.length) {
    const frames = animation.keyframes
      .map((k) => {
        const transforms: string[] = [];
        if (k.x !== undefined || k.y !== undefined) transforms.push(`translate(${k.x ?? 0}px, ${k.y ?? 0}px)`);
        if (k.scale !== undefined) transforms.push(`scale(${k.scale})`);
        if (k.rotate !== undefined) transforms.push(`rotate(${k.rotate}deg)`);
        const parts: string[] = [];
        if (transforms.length) parts.push(`transform: ${transforms.join(" ")};`);
        if (k.opacity !== undefined) parts.push(`opacity: ${Math.min(1, Math.max(0, k.opacity))};`);
        if (k.blur !== undefined) parts.push(`filter: blur(${Math.max(0, k.blur)}px);`);
        return `${k.offset}% { ${parts.join(" ")} }`;
      })
      .join(" ");
    return `@keyframes ${name} { ${frames} }`;
  }
  return `@keyframes ${name} { from { ${presetFrom(animation)} } to { opacity: 1; transform: none; filter: none; } }`;
}

function animationShorthand(name: string, a: NodeAnimation, extraDelay = 0): string {
  const iterations = a.iterations === 0 ? "infinite" : String(a.iterations);
  return `${name} ${a.duration}ms ${a.easing} ${a.delay + extraDelay}ms ${iterations} ${a.direction} both`;
}

function animationCss(doc: StudioDocument, node: StudioNode, options: CssOptions): string {
  const a = node.animation;
  if (!a || a.preset === "none") return "";
  const cls = nodeClass(node.id);
  const name = `hs-anim-${node.id}`;
  const out: string[] = [keyframesCss(name, a)];
  const targets: { selector: string; delay: number }[] = [];
  if (a.stagger > 0 && node.children.length) {
    const visible = node.children.filter((c) => !doc.nodes[c]?.hidden);
    visible.forEach((_, i) => targets.push({ selector: `.${cls} > :nth-child(${i + 1})`, delay: i * a.stagger }));
  } else {
    targets.push({ selector: `.${cls}`, delay: 0 });
  }

  if (options.mode === "canvas") {
    if (options.animationPreview?.id !== node.id) return "";
    // Nonce in the name restarts the animation on every preview click.
    const previewName = `${name}-p${options.animationPreview.nonce}`;
    out[0] = keyframesCss(previewName, { ...a, iterations: a.iterations === 0 ? 2 : a.iterations });
    for (const t of targets) out.push(`${t.selector} { animation: ${animationShorthand(previewName, { ...a, iterations: a.iterations === 0 ? 2 : a.iterations }, t.delay)}; }`);
    return out.join("\n");
  }

  for (const t of targets) {
    const shorthand = animationShorthand(name, a, t.delay);
    if (a.trigger === "load") out.push(`${t.selector} { animation: ${shorthand}; }`);
    else if (a.trigger === "inView") {
      out.push(`.${cls}[data-hs-trigger="inView"]${t.selector.slice(cls.length + 1)} { animation: ${shorthand}; animation-play-state: paused; }`);
      out.push(`.${cls}.hs-play${t.selector.slice(cls.length + 1)} { animation-play-state: running; }`);
    } else if (a.trigger === "hover") {
      out.push(`.${cls}:hover${t.selector.slice(cls.length + 1)} { animation: ${shorthand}; }`);
    } else if (a.trigger === "click") {
      out.push(`.${cls}.hs-play${t.selector.slice(cls.length + 1)} { animation: ${shorthand}; }`);
    }
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// CSS
// ---------------------------------------------------------------------------
export function visibleNodes(doc: StudioDocument): StudioNode[] {
  const out: StudioNode[] = [];
  const walk = (id: string) => {
    const node = doc.nodes[id];
    if (!node || node.hidden) return;
    out.push(node);
    node.children.forEach(walk);
  };
  walk(doc.rootId);
  return out;
}

/**
 * CSS for a node's iconStyle. Only nodes whose component actually owns an
 * icon field are styled, so decorative svgs elsewhere are never touched.
 * Presentation attributes lose to CSS rules, which is what makes size/color/
 * stroke overrides work on third-party icon bodies.
 */
function iconStyleCss(node: StudioNode): string {
  const style = node.iconStyle;
  if (!style || !Object.keys(style).length) return "";
  const def = getDef(node.type);
  const hasIconField = !!def?.fields.some((f) => f.kind === "icon");
  if (!hasIconField) return "";
  const svgRules: string[] = [];
  if (style.size) svgRules.push(`width: ${style.size}px`, `height: ${style.size}px`);
  if (style.color) svgRules.push(`color: ${style.color}`);
  if (style.pad) svgRules.push(`padding: ${style.pad}px`, "box-sizing: content-box");
  if (style.bg) svgRules.push(`background: ${style.bg}`);
  if (style.radius !== undefined) svgRules.push(`border-radius: ${style.radius}px`);
  const transforms = `${style.rotate ? `rotate(${style.rotate}deg)` : ""}${style.flipH ? " scaleX(-1)" : ""}${style.flipV ? " scaleY(-1)" : ""}`;
  if (transforms) svgRules.push(`transform: ${transforms.trim()}`);
  const parts: string[] = [];
  if (svgRules.length) parts.push(`svg { ${svgRules.join("; ")} }`);
  if (style.strokeWidth) parts.push(`svg [stroke-width] { stroke-width: ${style.strokeWidth}; }`);
  return parts.join(" ");
}

export function generateNodeCss(doc: StudioDocument, options: CssOptions): string {
  const nodes = visibleNodes(doc);
  const base: string[] = [];
  const media: Record<Breakpoint, string[]> = { base: [], tablet: [], mobile: [] };
  const visibility: string[] = [];
  const animations: string[] = [];
  const forced = new Set(options.forcedState?.ids ?? []);

  for (const node of nodes) {
    const cls = nodeClass(node.id);
    const varBlock = node.cssVars && Object.keys(node.cssVars).length ? declBlock(node.cssVars) : "";
    if (varBlock) base.push(`.${cls} { ${varBlock} }`);
    const iconCss = iconStyleCss(node);
    if (iconCss) base.push(`.${cls} ${iconCss}`);
    for (const bp of ["base", "tablet", "mobile"] as const) {
      const states = node.styles[bp];
      if (!states) continue;
      const target = bp === "base" ? base : media[bp];
      if (states.default && Object.keys(states.default).length) target.push(`.${cls} { ${declBlock(states.default)} }`);
      for (const state of STYLE_STATES) {
        if (state === "default") continue;
        const decl = states[state];
        if (!decl || !Object.keys(decl).length) continue;
        if (options.mode === "export") {
          target.push(`${STATE_SELECTOR[state](cls)} { ${declBlock(decl)} }`);
        } else {
          // Editor: site-interaction states never fire from the editor cursor;
          // they are previewed explicitly via data-hs-state (state editor).
          target.push(`.${cls}[data-hs-state="${STATE_ATTR[state]}"] { ${declBlock(decl)} }`);
          if (state === "disabled") {
            target.push(`.${cls}:disabled, .${cls}[aria-disabled="true"] { ${declBlock(decl)} }`);
          }
        }
      }
    }
    for (const bp of ["base", "tablet", "mobile"] as const) {
      if (node.responsiveHidden?.[bp]) visibility.push(`${rangeFor(doc, bp)} { .${cls} { display: none !important; } }`);
    }
    const anim = animationCss(doc, node, options);
    if (anim) animations.push(anim);
  }
  void forced;

  const tokenBlock = tokensRootCss(doc);
  const parts = [tokenBlock, base.join("\n")].filter(Boolean);
  for (const bp of ["tablet", "mobile"] as const) {
    if (media[bp].length) parts.push(`${mediaFor(doc, bp)} {\n${media[bp].join("\n")}\n}`);
  }
  if (visibility.length) parts.push(visibility.join("\n"));
  if (animations.length) parts.push(animations.join("\n"));
  if (options.mode === "export") {
    parts.push("@media (prefers-reduced-motion: reduce) { [class*=\"hs-\"] { animation: none !important; transition: none !important; } }");
  }
  return parts.filter(Boolean).join("\n\n");
}

/** Built-in styles for interactive primitives (generated code). */
export function componentRuntimeCss(doc: StudioDocument): string {
  return `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: ${doc.settings.fontFamily}; background: ${doc.settings.bodyBackground}; color: #0b1020; -webkit-font-smoothing: antialiased; line-height: 1.5; }
img, video { max-width: 100%; }
.hs-page { min-height: 100vh; }
.hs-bg-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; z-index: 0; pointer-events: none; }
.hs-bg-video ~ * { position: relative; z-index: 1; }
.hs-dropdown { position: relative; }
.hs-dropdown > summary { list-style: none; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 9999px; background: rgba(255,255,255,0.7); border: 1px solid rgba(9,12,25,0.1); font-weight: 500; }
.hs-dropdown > summary::-webkit-details-marker { display: none; }
.hs-dropdown > summary::after { content: ""; width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(45deg) translateY(-2px); }
.hs-dropdown-menu { position: absolute; top: calc(100% + 6px); left: 0; min-width: 180px; padding: 6px; border-radius: 12px; background: #fff; border: 1px solid rgba(9,12,25,0.1); box-shadow: 0 12px 30px rgba(20,28,60,0.16); display: flex; flex-direction: column; z-index: 30; }
.hs-dropdown-menu a { padding: 8px 10px; border-radius: 8px; color: inherit; text-decoration: none; }
.hs-dropdown-menu a:hover { background: rgba(90,69,242,0.08); }
.hs-modal-trigger, .hs-modal-close { display: inline-flex; align-items: center; justify-content: center; padding: 10px 18px; border-radius: 9999px; border: 0; background: #5a45f2; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
.hs-modal-close { background: rgba(9,12,25,0.06); color: inherit; margin-top: 16px; }
.hs-modal { border: 0; border-radius: 16px; padding: 24px; width: min(520px, calc(100vw - 32px)); box-shadow: 0 24px 60px rgba(20,28,60,0.28); }
.hs-modal::backdrop { background: rgba(11,16,32,0.45); backdrop-filter: blur(4px); }
.hs-modal[data-hs-canvas] { position: relative; display: block; margin: 12px 0 0; inset: auto; box-shadow: 0 8px 24px rgba(20,28,60,0.12); outline: 1px dashed rgba(90,69,242,0.5); }
.hs-modal-body { display: flex; flex-direction: column; gap: 12px; }
.hs-accordion details { border: 1px solid rgba(9,12,25,0.1); border-radius: 12px; background: #fff; padding: 0 16px; }
.hs-accordion summary { cursor: pointer; padding: 14px 0; font-weight: 600; list-style: none; display: flex; justify-content: space-between; gap: 12px; }
.hs-accordion summary::-webkit-details-marker { display: none; }
.hs-accordion summary::after { content: "+"; color: #5a45f2; font-weight: 700; }
.hs-accordion details[open] summary::after { content: "–"; }
.hs-accordion-body { padding: 0 0 14px; color: #5c6478; }
.hs-tabs-list { display: inline-flex; gap: 4px; padding: 4px; border-radius: 9999px; background: rgba(9,12,25,0.05); margin-bottom: 14px; }
.hs-tabs-list button { border: 0; background: transparent; font: inherit; padding: 8px 16px; border-radius: 9999px; cursor: pointer; color: #5c6478; }
.hs-tabs-list button[aria-selected="true"] { background: #fff; color: #0b1020; box-shadow: 0 2px 8px rgba(20,28,60,0.1); }
.hs-tab-panel { color: #2a3147; }
.hs-tooltip { position: relative; cursor: help; }
.hs-tooltip::after { content: attr(data-tip); position: absolute; left: 50%; bottom: calc(100% + 8px); transform: translateX(-50%) translateY(4px); white-space: nowrap; padding: 6px 10px; border-radius: 8px; background: #0b1020; color: #fff; font-size: 12px; opacity: 0; pointer-events: none; transition: opacity 150ms ease, transform 150ms ease; }
.hs-tooltip:hover::after, .hs-tooltip:focus-visible::after { opacity: 1; transform: translateX(-50%) translateY(0); }
.hs-nav-brand { font-weight: 700; font-size: 18px; color: inherit; text-decoration: none; }
.hs-nav-links { display: flex; gap: 20px; flex-wrap: wrap; }
.hs-nav-links a { color: #5c6478; text-decoration: none; font-weight: 500; }
.hs-nav-links a:hover { color: #0b1020; }
.hs-nav-cta { padding: 9px 16px; border-radius: 9999px; background: #5a45f2; color: #fff; text-decoration: none; font-weight: 600; }
@media (max-width: ${doc.settings.mobileMax}px) { .hs-nav-links { display: none; } }
.hs-field input, .hs-field textarea, .hs-field select { font: inherit; padding: 11px 14px; border-radius: 12px; border: 1px solid rgba(9,12,25,0.14); background: #fff; color: #0b1020; outline: none; transition: border-color 150ms ease, box-shadow 150ms ease; }
.hs-field input:focus, .hs-field textarea:focus, .hs-field select:focus { border-color: #5a45f2; box-shadow: 0 0 0 3px rgba(90,69,242,0.18); }
.hs-form-success { padding: 12px 14px; border-radius: 12px; background: rgba(15,157,105,0.1); color: #0b6e4a; font-weight: 500; }
.hs-list-item { display: flex; align-items: baseline; gap: 10px; }
.hs-list-marker { color: #5a45f2; font-weight: 700; flex: none; }
.hs-list-sub { color: #5c6478; font-weight: 400; }
.hs-avatar img { width: 100%; height: 100%; object-fit: cover; border-radius: 9999px; display: block; border: 2px solid #fff; box-shadow: 0 4px 12px rgba(20,28,60,0.12); }
.hs-avatar-dot { position: absolute; right: 1px; bottom: 1px; width: 12px; height: 12px; border-radius: 9999px; background: #10b981; border: 2px solid #fff; }
.hs-check { display: inline-flex; align-items: center; gap: 8px; cursor: pointer; }
.hs-check input { width: 16px; height: 16px; accent-color: #5a45f2; }
.hs-switch input { position: absolute; opacity: 0; pointer-events: none; }
.hs-switch-track { width: 42px; height: 24px; border-radius: 9999px; background: rgba(9,12,25,0.16); padding: 2px; display: inline-flex; align-items: center; transition: background 180ms ease; flex: none; }
.hs-switch-thumb { width: 20px; height: 20px; border-radius: 9999px; background: #fff; box-shadow: 0 2px 5px rgba(9,12,25,0.2); transition: transform 180ms ease; }
.hs-switch input:checked + .hs-switch-track { background: #5a45f2; }
.hs-switch input:checked + .hs-switch-track .hs-switch-thumb { transform: translateX(18px); }
.hs-radio-legend { font-weight: 600; color: #0b1020; margin-bottom: 4px; }
.hs-search-bar input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; padding: 6px 12px; font: inherit; color: #0b1020; }
.hs-search-btn { border: 0; padding: 8px 16px; border-radius: 9999px; background: #5a45f2; color: #fff; font: inherit; font-weight: 600; font-size: 13px; cursor: pointer; }
.hs-upload { cursor: pointer; transition: border-color 150ms ease, background 150ms ease; }
.hs-upload:hover { border-color: #5a45f2; }
.hs-table { width: 100%; border-collapse: collapse; text-align: left; font-size: 14px; }
.hs-table th { padding: 12px 16px; font-weight: 600; color: #0b1020; background: rgba(9,12,25,0.03); border-bottom: 1px solid rgba(9,12,25,0.09); }
.hs-table td { padding: 11px 16px; color: #2a3147; border-bottom: 1px solid rgba(9,12,25,0.06); }
.hs-table-striped tbody tr:nth-child(even) { background: rgba(9,12,25,0.02); }
.hs-stat-label { font-size: 13px; color: #5c6478; font-weight: 500; }
.hs-stat-row { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.hs-stat-value { font-size: 28px; font-weight: 700; letter-spacing: -0.02em; color: #0b1020; }
.hs-stat-delta { font-size: 12px; font-weight: 600; padding: 3px 8px; border-radius: 9999px; background: rgba(15,157,105,0.12); color: #0b6e4a; }
.hs-progress-head { display: flex; justify-content: space-between; font-size: 13px; font-weight: 600; color: #2a3147; }
.hs-progress-track { height: 8px; border-radius: 9999px; background: rgba(9,12,25,0.08); overflow: hidden; }
.hs-progress-fill { height: 100%; border-radius: 9999px; background: linear-gradient(90deg, #5a45f2, #0e9bab); }
.hs-alert { padding: 14px 18px; border-radius: 14px; border: 1px solid; display: flex; flex-direction: column; gap: 4px; }
.hs-alert p { margin: 0; font-size: 13.5px; opacity: 0.9; }
.hs-alert-info { background: rgba(90,69,242,0.08); border-color: rgba(90,69,242,0.22); color: #2d2380; }
.hs-alert-success { background: rgba(15,157,105,0.1); border-color: rgba(15,157,105,0.25); color: #0b6e4a; }
.hs-alert-warning { background: rgba(245,158,11,0.12); border-color: rgba(245,158,11,0.3); color: #92400e; }
.hs-alert-danger { background: rgba(239,68,68,0.1); border-color: rgba(239,68,68,0.26); color: #991b1b; }
.hs-timeline-item { position: relative; padding-left: 24px; display: flex; flex-direction: column; gap: 2px; }
.hs-timeline-item::before { content: ""; position: absolute; left: 5px; top: 18px; bottom: -18px; width: 2px; background: rgba(90,69,242,0.18); }
.hs-timeline-item:last-child::before { display: none; }
.hs-timeline-dot { position: absolute; left: 0; top: 5px; width: 12px; height: 12px; border-radius: 9999px; background: #5a45f2; box-shadow: 0 0 0 4px rgba(90,69,242,0.14); }
.hs-timeline-content p { margin: 2px 0 0; font-size: 13.5px; color: #5c6478; }
.hs-skeleton { background-size: 200% 100%; animation: hs-shimmer 1.6s infinite linear; }
@keyframes hs-shimmer { from { background-position: 200% 0; } to { background-position: -200% 0; } }
.hs-sidenav-title { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; color: #5c6478; padding: 4px 10px 6px; }
.hs-sidenav a { padding: 8px 10px; border-radius: 9px; color: #2a3147; text-decoration: none; font-size: 14px; font-weight: 500; }
.hs-sidenav a:hover { background: rgba(9,12,25,0.04); }
.hs-sidenav a.is-active { background: rgba(90,69,242,0.1); color: #5a45f2; font-weight: 600; }
.hs-page-btn { display: inline-flex; align-items: center; justify-content: center; min-width: 34px; height: 34px; padding: 0 10px; border-radius: 9px; border: 1px solid rgba(9,12,25,0.12); background: #fff; color: #2a3147; text-decoration: none; font-size: 13px; font-weight: 600; }
.hs-page-btn.is-active { background: #5a45f2; color: #fff; border-color: #5a45f2; }
.hs-drawer { position: fixed; top: 0; right: 0; bottom: 0; width: min(360px, 90vw); background: #fff; box-shadow: -12px 0 40px rgba(20,28,60,0.18); padding: 20px; z-index: 60; transform: translateX(100%); transition: transform 220ms ease; display: flex; flex-direction: column; gap: 14px; }
.hs-drawer.is-open { transform: translateX(0); }
.hs-drawer[data-hs-canvas] { position: relative; transform: none; width: 100%; max-width: 340px; margin-top: 12px; border-radius: 14px; border: 1px dashed rgba(90,69,242,0.45); box-shadow: 0 8px 24px rgba(20,28,60,0.1); }
.hs-drawer-head { display: flex; align-items: center; justify-content: space-between; }
.hs-drawer-close { border: 0; background: rgba(9,12,25,0.06); width: 28px; height: 28px; border-radius: 9999px; font-size: 16px; cursor: pointer; }
.hs-marquee-pill { padding: 8px 16px; border-radius: 9999px; background: rgba(255,255,255,0.78); border: 1px solid rgba(9,12,25,0.1); font-size: 13px; font-weight: 600; color: #2a3147; }

/* ---- catalog expansion runtime classes (variants; element styles win) ---- */
.hs-tag.hs-tag-soft { background: rgba(90,69,242,0.09); color: #5a45f2; border-color: transparent; }
.hs-tag.hs-tag-solid { background: #5a45f2; color: #fff; border-color: transparent; }
.hs-tag.hs-tag-outline { background: transparent; color: #2a3147; border-color: rgba(9,12,25,0.14); }
.hs-tag.hs-tag-success { background: rgba(15,157,105,0.12); color: #0b6e4a; border-color: transparent; }
.hs-tag.hs-tag-warning { background: rgba(245,158,11,0.14); color: #92400e; border-color: transparent; }
.hs-tag.hs-tag-danger { background: rgba(239,68,68,0.12); color: #991b1b; border-color: transparent; }
.hs-counter.hs-counter-primary { background: #5a45f2; }
.hs-counter.hs-counter-success { background: #0f9d69; }
.hs-counter.hs-counter-danger { background: #ef4444; }
.hs-counter.hs-counter-neutral { background: #5c6478; }
.hs-announce { color: #fff; }
.hs-announce.hs-announce-primary { background: linear-gradient(90deg, #5a45f2, #7c3aed); }
.hs-announce.hs-announce-dark { background: #0b1020; }
.hs-announce.hs-announce-soft { background: rgba(90,69,242,0.09); color: #2d2380; }
.hs-announce a { color: inherit; font-weight: 700; text-decoration: underline; text-underline-offset: 3px; white-space: nowrap; }
.hs-announce.hs-announce-soft a { color: #5a45f2; }
.hs-announce-close { position: absolute; inset-inline-end: 12px; top: 50%; transform: translateY(-50%); opacity: 0.7; display: inline-flex; }
.hs-pricing.is-highlighted { border: 1.5px solid #5a45f2 !important; box-shadow: 0 20px 48px -16px rgba(90,69,242,0.35) !important; }
.hs-toast { display: flex; gap: 11px; align-items: flex-start; padding: 14px 16px; border-radius: 14px; border: 1px solid transparent; box-shadow: 0 8px 24px rgba(20,28,60,0.08); }
.hs-toast.hs-toast-info { background: rgba(90,69,242,0.07); border-color: rgba(90,69,242,0.25); color: #2d2380; }
.hs-toast.hs-toast-success { background: rgba(15,157,105,0.08); border-color: rgba(15,157,105,0.28); color: #0b6e4a; }
.hs-toast.hs-toast-warning { background: rgba(245,158,11,0.1); border-color: rgba(245,158,11,0.32); color: #92400e; }
.hs-toast.hs-toast-danger { background: rgba(239,68,68,0.08); border-color: rgba(239,68,68,0.3); color: #991b1b; }
.hs-toast strong, .hs-toast p { margin: 0; color: inherit; }
.hs-toast-ico { display: inline-flex; flex: none; padding-top: 1px; }
.hs-toast-info .hs-toast-ico, .hs-toast-info .hs-toast-action { color: #5a45f2; }
.hs-toast-success .hs-toast-ico, .hs-toast-success .hs-toast-action { color: #0f9d69; }
.hs-toast-warning .hs-toast-ico, .hs-toast-warning .hs-toast-action { color: #d97706; }
.hs-toast-danger .hs-toast-ico, .hs-toast-danger .hs-toast-action { color: #ef4444; }
.hs-toast .hs-toast-action { border: 0; background: transparent; font: inherit; font-size: 12.5px; font-weight: 700; cursor: pointer; padding: 2px 0; align-self: flex-start; }
.hs-toast .hs-toast-close { margin-inline-start: auto; opacity: 0.5; display: inline-flex; align-self: flex-start; color: inherit; }
.hs-glass { border: 1px solid rgba(255,255,255,0.55); box-shadow: 0 18px 44px rgba(20,28,60,0.18), inset 0 1px 0 rgba(255,255,255,0.5); color: #0b1020; }
.hs-glass.hs-glass-light { background-color: rgba(255,255,255,0.55); }
.hs-glass.hs-glass-dark { background-color: rgba(11,16,32,0.45); border-color: rgba(255,255,255,0.16); color: #fff; }
.hs-glass.hs-glass-primary { background-color: rgba(90,69,242,0.28); border-color: rgba(255,255,255,0.3); color: #fff; }
.hs-msg { display: flex; gap: 10px; width: 100%; justify-content: flex-start; }
.hs-msg.hs-msg-user { justify-content: flex-end; }
.hs-msg.hs-msg-system { justify-content: center; }
.hs-msg.hs-msg-system span { padding: 5px 13px; border-radius: 9999px; background: #f2f4fa; color: #5c6478; font-size: 12px; font-weight: 500; }
.hs-msg-col { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; max-width: 82%; }
.hs-msg-col-user { align-items: flex-end; }
.hs-msg-meta { display: flex; gap: 8px; align-items: baseline; }
.hs-msg-meta strong { font-size: 12px; font-weight: 700; color: #0b1020; }
.hs-msg-meta span { font-size: 11px; color: #8b92a6; }
.hs-msg-bubble { max-width: 100%; padding: 12px 16px; border-radius: 18px 18px 18px 4px; background: #fff; border: 1px solid rgba(9,12,25,0.1); color: #2a3147; font-size: 14px; line-height: 1.55; box-shadow: 0 4px 14px rgba(20,28,60,0.06); white-space: pre-wrap; }
.hs-msg-bubble-user { border-radius: 18px 18px 4px 18px; background: #5a45f2; border-color: transparent; color: #fff; box-shadow: 0 6px 18px rgba(90,69,242,0.25); }
.hs-msg-avatar { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 9999px; flex: none; align-self: flex-end; background: linear-gradient(135deg, #0e9bab, #5a45f2); color: #fff; }
.hs-msg-avatar-user { background: linear-gradient(135deg, #5a45f2, #7c3aed); }
.hs-prompt { display: flex; flex-direction: column; gap: 10px; padding: 14px; border-radius: 20px; border: 1.5px solid rgba(9,12,25,0.1); background: #fff; box-shadow: 0 12px 32px rgba(20,28,60,0.1); }
.hs-prompt-input { border: 0; outline: none; resize: none; background: transparent; font: inherit; font-size: 14px; line-height: 1.5; color: #0b1020; min-height: 48px; }
.hs-prompt-model { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 9999px; background: #f2f4fa; color: #2a3147; font-size: 12px; font-weight: 600; }
.hs-prompt-icon { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; border-radius: 9px; border: 1px solid rgba(9,12,25,0.1); background: #fff; color: #5c6478; cursor: pointer; flex: none; }
.hs-prompt-send { display: inline-flex; align-items: center; gap: 7px; padding: 9px 16px; border-radius: 11px; border: 0; background: #5a45f2; color: #fff; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 16px rgba(90,69,242,0.3); flex: none; }
.hs-thinking { display: inline-flex; align-items: center; gap: 10px; padding: 9px 15px; border-radius: 9999px; background: #f2f4fa; }
.hs-thinking-dark { background: rgba(255,255,255,0.08); }
.hs-thinking-dot { width: 7px; height: 7px; border-radius: 9999px; background: #5a45f2; display: inline-block; animation: hs-thinking 1.2s infinite ease-in-out; }
.hs-thinking-dark .hs-thinking-dot { background: #fff; }
.hs-thinking-label { font-size: 12.5px; font-weight: 500; color: #5c6478; }
.hs-thinking-dark .hs-thinking-label { color: rgba(255,255,255,0.85); }
@keyframes hs-thinking { 0%, 60%, 100% { opacity: 0.35; transform: translateY(0); } 30% { opacity: 1; transform: translateY(-3px); } }
.hs-tool { display: inline-flex; align-items: center; gap: 9px; padding: 8px 14px; border-radius: 12px; border: 1px solid transparent; }
.hs-tool.hs-tool-running { background: rgba(90,69,242,0.09); border-color: rgba(90,69,242,0.22); color: #2d2380; }
.hs-tool.hs-tool-done { background: rgba(15,157,105,0.09); border-color: rgba(15,157,105,0.25); color: #0b6e4a; }
.hs-tool.hs-tool-error { background: rgba(239,68,68,0.08); border-color: rgba(239,68,68,0.26); color: #991b1b; }
.hs-tool-ico { display: inline-flex; flex: none; }
.hs-spin { animation: hs-spin 1s linear infinite; }
@keyframes hs-spin { to { transform: rotate(360deg); } }
.hs-dock { display: inline-flex; align-items: flex-end; gap: 6px; padding: 10px 14px; border-radius: 22px; background: rgba(17,20,40,0.78); border: 1px solid rgba(255,255,255,0.12); box-shadow: 0 20px 50px rgba(8,10,25,0.45); backdrop-filter: blur(14px); }
.hs-dock button { position: relative; display: inline-flex; align-items: center; justify-content: center; width: 44px; height: 44px; border-radius: 14px; border: 0; cursor: pointer; color: rgba(255,255,255,0.65); background: rgba(255,255,255,0.06); transition: transform 150ms ease, background 150ms ease; }
.hs-dock button:hover { transform: translateY(-4px) scale(1.08); color: #fff; }
.hs-dock button.is-active { background: linear-gradient(135deg, #5a45f2, #7c3aed); color: #fff; box-shadow: 0 8px 20px rgba(90,69,242,0.45); }
.hs-dock-dot { position: absolute; bottom: -7px; left: 50%; transform: translateX(-50%); width: 4px; height: 4px; border-radius: 9999px; background: #fff; }
.hs-tabbar { display: flex; align-items: center; justify-content: space-around; padding: 10px 8px; border-radius: 20px; background: #fff; border: 1px solid rgba(9,12,25,0.1); box-shadow: 0 14px 34px rgba(20,28,60,0.14); }
.hs-tabbar button { display: inline-flex; flex-direction: column; align-items: center; gap: 3px; padding: 6px 14px; border: 0; background: transparent; cursor: pointer; color: #8b92a6; border-radius: 12px; font: inherit; }
.hs-tabbar button.is-active { color: #5a45f2; }
.hs-tabbar button span { font-size: 10.5px; font-weight: 500; }
.hs-tabbar button.is-active span { font-weight: 700; }
.hs-spotlight::before { content: ""; position: absolute; inset: -40%; background: radial-gradient(circle at 30% 20%, rgba(124,58,237,0.4), transparent 45%), radial-gradient(circle at 75% 70%, rgba(14,155,171,0.3), transparent 45%); pointer-events: none; }
.hs-spotlight:hover::before { opacity: 1; }
.hs-border-glow { position: relative; border: 1px solid transparent; background: linear-gradient(#12142b, #12142b) padding-box, linear-gradient(120deg, #5a45f2, #0e9bab 45%, #f59e0b 90%) border-box; color: #fff; }
.hs-shimmer-text { display: inline-block; font-weight: 800; letter-spacing: -0.02em; background: linear-gradient(100deg, #5a45f2 20%, #0e9bab 40%, #f59e0b 60%, #5a45f2 80%); background-size: 200% auto; -webkit-background-clip: text; background-clip: text; color: transparent; animation: hs-shimmer-text 3.2s linear infinite; }
@keyframes hs-shimmer-text { to { background-position: 200% center; } }
.hs-gradient-text { display: inline-block; font-weight: 800; letter-spacing: -0.02em; -webkit-background-clip: text; background-clip: text; color: transparent; }

/* ---- M5 expansion runtime classes ---- */
.hs-skip-link { position: absolute; left: -9999px; top: 12px; z-index: 9999; padding: 10px 18px; border-radius: 10px; background: #0b1020; color: #fff; font-weight: 600; text-decoration: none; }
.hs-skip-link:focus { left: 12px; }
.hs-gallery-thumbs img { transition: transform 150ms ease; }
.hs-gallery-thumbs button:hover img { transform: translateY(-2px); }
.hs-gallery-thumb.is-active { outline: 2px solid #5a45f2; outline-offset: 2px; }
@keyframes hs-typing { from { width: 0; } }
@keyframes hs-caret-blink { 50% { border-color: transparent; } }
`.trim();
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------
function attrsToHtml(attrs: Record<string, string | boolean>): string {
  const out: string[] = [];
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || value === undefined || value === null) continue;
    if (!/^[a-zA-Z_:][\w:.-]*$/.test(name) || /^on/i.test(name)) continue;
    if (value === true) out.push(name);
    else out.push(`${name}="${escapeHtml(String(value))}"`);
  }
  return out.length ? ` ${out.join(" ")}` : "";
}

function vchildToHtml(child: VChild, slot: string, indent: string): string {
  if (typeof child === "string") return escapeHtml(child);
  if (isSlot(child)) return slot;
  if (isRaw(child)) return child.html;
  return vnodeToHtml(child, slot, indent);
}

function vnodeToHtml(vnode: VNode, slot: string, indent: string, extra?: Record<string, string | boolean>): string {
  const attrs = { ...vnode.attrs, ...(extra ?? {}) };
  const open = `<${vnode.tag}${attrsToHtml(attrs)}>`;
  if (VOID_TAGS.has(vnode.tag)) return open;
  const inner = vnode.children.map((c) => vchildToHtml(c, slot, indent)).join("");
  return `${open}${inner}</${vnode.tag}>`;
}

function nodeToHtml(doc: StudioDocument, id: string, ctx: RenderContext, depth: number): string {
  const node = doc.nodes[id];
  if (!node || node.hidden) return "";
  const def = getDef(node.type);
  if (!def) return "";
  const vnode = def.render(node, ctx);
  const indent = "  ".repeat(depth);
  const childHtml = node.children.map((c) => nodeToHtml(doc, c, ctx, depth + 1)).filter(Boolean);
  let slot = childHtml.length ? `\n${childHtml.map((h) => `${indent}  ${h}`).join("\n")}\n${indent}` : "";
  const classes = [nodeClass(node.id), ...(typeof vnode.attrs.class === "string" ? [vnode.attrs.class] : []), ...(node.classes ?? [])];
  const extra: Record<string, string | boolean> = { ...(node.attributes ?? {}), class: classes.join(" ") };
  if (node.animation && node.animation.preset !== "none" && (node.animation.trigger === "inView" || node.animation.trigger === "click")) {
    extra["data-hs-trigger"] = node.animation.trigger;
  }
  void slot;
  return vnodeToHtml(vnode, slot, indent, extra);
}

export function generateBodyHtml(doc: StudioDocument, ctx: RenderContext): string {
  return nodeToHtml(doc, doc.rootId, ctx, 0);
}

/** Generated runtime: only wires up interactions declared in the document. */
/**
 * JS-dependent animation trigger wiring (inView + click). Kept separate from
 * the rest of the runtime so single-component exports can inline just this
 * snippet when their subtree uses JS-gated animations (M7 animation parity).
 *
 * IO options: threshold 0 + a bottom rootMargin. The old `threshold: 0.15`
 * could never fire for elements taller than ~6.7 viewports (their maximum
 * intersection ratio stays below 0.15), leaving inView animations paused on
 * the invisible `from` frame forever.
 */
export const RUNTIME_TRIGGER_JS = `(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var inView = document.querySelectorAll('[data-hs-trigger="inView"]');
  if ("IntersectionObserver" in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) { entry.target.classList.add("hs-play"); io.unobserve(entry.target); }
      });
    }, { threshold: 0, rootMargin: "0px 0px -10% 0px" });
    inView.forEach(function (el) { io.observe(el); });
  } else {
    inView.forEach(function (el) { el.classList.add("hs-play"); });
  }
  document.querySelectorAll('[data-hs-trigger="click"]').forEach(function (el) {
    el.addEventListener("click", function () {
      el.classList.remove("hs-play"); void el.offsetWidth; el.classList.add("hs-play");
    });
  });
})();`;

export const RUNTIME_JS = `${RUNTIME_TRIGGER_JS}
(function () {
  "use strict";
  document.querySelectorAll("[data-hs-modal-open]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var dialog = btn.parentElement && btn.parentElement.querySelector("dialog");
      if (dialog && dialog.showModal) dialog.showModal();
    });
  });
  document.querySelectorAll("[data-hs-modal-close]").forEach(function (btn) {
    btn.addEventListener("click", function () { var d = btn.closest("dialog"); if (d) d.close(); });
  });
  document.querySelectorAll("[data-hs-drawer-open]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var drawer = btn.parentElement && btn.parentElement.querySelector(".hs-drawer");
      if (drawer) drawer.classList.add("is-open");
    });
  });
  document.querySelectorAll("[data-hs-drawer-close]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var drawer = btn.closest(".hs-drawer");
      if (drawer) drawer.classList.remove("is-open");
    });
  });
  document.querySelectorAll("[data-hs-tabs]").forEach(function (root) {
    root.querySelectorAll("[data-hs-tab]").forEach(function (tab) {
      tab.addEventListener("click", function () {
        var index = tab.getAttribute("data-hs-tab");
        root.querySelectorAll("[data-hs-tab]").forEach(function (t) { t.setAttribute("aria-selected", t === tab ? "true" : "false"); });
        root.querySelectorAll("[data-hs-panel]").forEach(function (p) { p.hidden = p.getAttribute("data-hs-panel") !== index; });
      });
    });
  });
  document.querySelectorAll("[data-hs-form]").forEach(function (form) {
    if (form.getAttribute("action")) return;
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var msg = document.createElement("div");
      msg.className = "hs-form-success";
      msg.textContent = form.getAttribute("data-hs-success") || "Thanks!";
      form.replaceWith(msg);
    });
  });
  // ---- M5: reading progress bar ----
  var rpBar = document.querySelector("[data-hs-reading-progress]");
  if (rpBar) {
    var rpUpdate = function () {
      var scrollable = document.documentElement.scrollHeight - window.innerHeight;
      var pct = scrollable > 0 ? Math.min(100, Math.max(0, (window.scrollY / scrollable) * 100)) : 0;
      rpBar.style.width = pct + "%";
    };
    window.addEventListener("scroll", rpUpdate, { passive: true });
    rpUpdate();
  }
  // ---- M5: product gallery thumbnails ----
  document.querySelectorAll("[data-hs-gallery]").forEach(function (gallery) {
    var main = gallery.querySelector("[data-hs-gallery-main]");
    var thumbs = gallery.querySelectorAll("[data-hs-gallery-thumb]");
    thumbs.forEach(function (thumb) {
      thumb.addEventListener("click", function () {
        var src = thumb.getAttribute("data-src");
        if (main && src) main.setAttribute("src", src);
        thumbs.forEach(function (other) { other.classList.remove("is-active"); });
        thumb.classList.add("is-active");
      });
    });
  });
  // ---- M5: countdown timer ----
  document.querySelectorAll("[data-hs-countdown]").forEach(function (root) {
    var target = Date.parse(root.getAttribute("data-hs-countdown") || "");
    if (!isFinite(target)) return;
    var cells = {
      days: root.querySelector('[data-hs-cd="days"]'),
      hours: root.querySelector('[data-hs-cd="hours"]'),
      mins: root.querySelector('[data-hs-cd="mins"]'),
      secs: root.querySelector('[data-hs-cd="secs"]')
    };
    var pad = function (n) { return n < 10 ? "0" + n : String(n); };
    var tick = function () {
      var left = Math.max(0, target - Date.now());
      var total = Math.floor(left / 1000);
      if (cells.days) cells.days.textContent = pad(Math.floor(total / 86400));
      if (cells.hours) cells.hours.textContent = pad(Math.floor((total % 86400) / 3600));
      if (cells.mins) cells.mins.textContent = pad(Math.floor((total % 3600) / 60));
      if (cells.secs) cells.secs.textContent = pad(total % 60);
    };
    tick();
    setInterval(tick, 1000);
  });
})();`;

export interface ExportBundle {
  html: string;
  css: string;
  js: string;
  /** Single self-contained HTML file (CSS + JS inlined). */
  singleFile: string;
}

const FONT_LINK = '<link rel="preconnect" href="https://fonts.googleapis.com">\n    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap">';

/**
 * No-JS graceful degradation (M7 parity): inView elements are emitted with
 * `animation-play-state: paused` waiting for the IntersectionObserver to add
 * `.hs-play`. Without JS they would stay frozen on the invisible `from`
 * frame forever — the noscript override simply lets them play.
 */
const NOSCRIPT_FALLBACK = `<noscript><style>[data-hs-trigger="inView"], [data-hs-trigger="inView"] * { animation-play-state: running !important; }</style></noscript>`;

export function exportSite(doc: StudioDocument, sanitizeHtml: (html: string) => string): ExportBundle {
  const ctx: RenderContext = { mode: "export", sanitizeHtml };
  const body = generateBodyHtml(doc, ctx);
  const generatedCss = `${componentRuntimeCss(doc)}\n\n/* ---- Element styles ---- */\n${generateNodeCss(doc, { mode: "export" })}`;
  const userCss = sanitizeStylesheet(doc.settings.customCss).trim();
  const css = `/* ==== Generated by Harnex Studio — edits here are overwritten on re-export ==== */\n${generatedCss}\n${
    userCss ? `\n/* ==== User CSS (Page settings → Custom code) ==== */\n${userCss}\n` : ""
  }`;
  const userJs = doc.settings.customJs.trim();
  const js = `/* ==== Generated by Harnex Studio runtime ==== */\n${RUNTIME_JS}\n${
    userJs ? `\n/* ==== User JavaScript (Page settings → Custom code) ==== */\ntry {\n${userJs}\n} catch (error) { console.error("[user script]", error); }\n` : ""
  }`;
  const title = escapeHtml(doc.settings.title || doc.name);
  const head = `<meta charset="utf-8">\n    <meta name="viewport" content="width=device-width, initial-scale=1">\n    <title>${title}</title>\n    <meta name="generator" content="OpenHarnex Harnex Studio">\n    ${FONT_LINK}\n    ${NOSCRIPT_FALLBACK}`;
  const html = `<!doctype html>\n<html lang="en">\n  <head>\n    ${head}\n    <link rel="stylesheet" href="styles.css">\n  </head>\n  <body>\n${body}\n    <script src="script.js" defer></script>\n  </body>\n</html>\n`;
  const singleFile = `<!doctype html>\n<html lang="en">\n  <head>\n    ${head}\n    <style>\n${css.replace(/<\/style/gi, "<\\/style")}\n    </style>\n  </head>\n  <body>\n${body}\n    <script>\n${escapeInlineScript(js)}\n    </script>\n  </body>\n</html>\n`;
  return { html, css, js, singleFile };
}

/** Single-component export (selected subtree as an HTML fragment + its CSS). */
export function exportComponent(doc: StudioDocument, id: string, sanitizeHtml: (html: string) => string): { html: string; css: string; js: string } {
  const ctx: RenderContext = { mode: "export", sanitizeHtml };
  const ids = new Set<string>();
  const walk = (nid: string) => {
    const n = doc.nodes[nid];
    if (!n || n.hidden) return;
    ids.add(nid);
    n.children.forEach(walk);
  };
  walk(id);
  const subDoc: StudioDocument = {
    ...doc,
    rootId: id,
    nodes: Object.fromEntries(Object.entries(doc.nodes).filter(([k]) => ids.has(k))),
  };
  // JS-gated animations (inView/click) need the trigger wiring to run; inline
  // just that snippet so the downloaded component file is self-contained.
  const needsTriggerJs = Object.values(subDoc.nodes).some(
    (n) => n.animation && n.animation.preset !== "none" && (n.animation.trigger === "inView" || n.animation.trigger === "click"),
  );
  return {
    html: nodeToHtml(doc, id, ctx, 0),
    css: generateNodeCss(subDoc, { mode: "export" }),
    js: needsTriggerJs ? RUNTIME_TRIGGER_JS : "",
  };
}

