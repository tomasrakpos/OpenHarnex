// Harnex Studio — static renderer: generated CSS, HTML and runtime JS.
//
// Used by: the canvas (CSS only, editor mode), the sandboxed preview and the
// exporter. Pure string generation; no DOM.

import { getDef, type RenderContext } from "./registry";
import { escapeHtml, escapeInlineScript, sanitizeStylesheet } from "./sanitize";
import type { Breakpoint, NodeAnimation, StudioDocument, StudioNode, StyleDecl, StyleState } from "./types";
import { compileTwentyFirstSandboxHtml } from "../twentyfirst/sandboxCompiler";
import { isRaw, isSlot, VOID_TAGS, type VChild, type VNode } from "./vnode";

export const nodeClass = (id: string) => `hs-${id}`;

const STATE_SELECTOR: Record<Exclude<StyleState, "default">, (cls: string) => string> = {
  hover: (c) => `.${c}:hover`,
  active: (c) => `.${c}:active`,
  focus: (c) => `.${c}:focus`,
  focusVisible: (c) => `.${c}:focus-visible`,
  disabled: (c) => `.${c}:disabled, .${c}[aria-disabled="true"]`,
};

const STATE_ATTR: Record<StyleState, string> = {
  default: "default",
  hover: "hover",
  active: "active",
  focus: "focus",
  focusVisible: "focus-visible",
  disabled: "disabled",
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

export function generateNodeCss(doc: StudioDocument, options: CssOptions): string {
  const nodes = visibleNodes(doc);
  const base: string[] = [];
  const media: Record<Breakpoint, string[]> = { base: [], tablet: [], mobile: [] };
  const visibility: string[] = [];
  const animations: string[] = [];
  const forced = new Set(options.forcedState?.ids ?? []);

  for (const node of nodes) {
    const cls = nodeClass(node.id);
    for (const bp of ["base", "tablet", "mobile"] as const) {
      const states = node.styles[bp];
      if (!states) continue;
      const target = bp === "base" ? base : media[bp];
      if (states.default && Object.keys(states.default).length) target.push(`.${cls} { ${declBlock(states.default)} }`);
      for (const state of ["hover", "active", "focus", "focusVisible", "disabled"] as const) {
        const decl = states[state];
        if (!decl || !Object.keys(decl).length) continue;
        if (options.mode === "export") {
          target.push(`${STATE_SELECTOR[state](cls)} { ${declBlock(decl)} }`);
        } else {
          // Editor: site-interaction states never fire from the editor cursor;
          // they are previewed explicitly via data-hs-state (state editor).
          target.push(`.${cls}[data-hs-state="${STATE_ATTR[state]}"] { ${declBlock(decl)} }`);
          if (state === "disabled") target.push(`.${cls}:disabled, .${cls}[aria-disabled="true"] { ${declBlock(decl)} }`);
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

  const parts = [base.join("\n")];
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
  if (ctx.mode === "export" && node.type === "component-21st") {
    const assetId = typeof node.props.assetId === "string" ? node.props.assetId : "";
    const asset = assetId ? doc.externalComponents?.[assetId] : undefined;
    if (asset) {
      const minH = Math.max(48, Number(node.props.minHeight) || 160);
      const srcDoc = compileTwentyFirstSandboxHtml({
        asset,
        instanceId: node.id,
        componentProps: (node.props.componentProps as Record<string, unknown> | undefined) ?? {},
        variantName: typeof node.props.variantName === "string" ? node.props.variantName : "",
        themeMode: node.props.themeMode === "dark" || node.props.themeMode === "light" ? node.props.themeMode : "auto",
        preferDemo: true,
        interactive: true,
      });
      const frameHtml = `<iframe title="${escapeHtml(asset.name)}" sandbox="allow-scripts" data-hs-21st-frame="${escapeHtml(node.id)}" srcdoc="${escapeHtml(srcDoc)}" style="width:100%;min-height:${minH}px;height:${minH}px;border:0;display:block;background:transparent;"></iframe>`;
      const open = `<${vnode.tag}${attrsToHtml({ ...vnode.attrs, ...extra })}>`;
      return `${open}${frameHtml}</${vnode.tag}>`;
    }
  }
  void slot;
  return vnodeToHtml(vnode, slot, indent, extra);
}

export function generateBodyHtml(doc: StudioDocument, ctx: RenderContext): string {
  return nodeToHtml(doc, doc.rootId, ctx, 0);
}

/** Generated runtime: only wires up interactions declared in the document. */
export const RUNTIME_JS = `(function () {
  "use strict";
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var inView = document.querySelectorAll('[data-hs-trigger="inView"]');
  if ("IntersectionObserver" in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) { entry.target.classList.add("hs-play"); io.unobserve(entry.target); }
      });
    }, { threshold: 0.15 });
    inView.forEach(function (el) { io.observe(el); });
  } else {
    inView.forEach(function (el) { el.classList.add("hs-play"); });
  }
  document.querySelectorAll('[data-hs-trigger="click"]').forEach(function (el) {
    el.addEventListener("click", function () {
      el.classList.remove("hs-play"); void el.offsetWidth; el.classList.add("hs-play");
    });
  });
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
  window.addEventListener("message", function (ev) {
    if (!ev.data || ev.data.__hx21 !== true || ev.data.type !== "height") return;
    var f = document.querySelector('[data-hs-21st-frame="' + String(ev.data.instanceId || "").replace(/"/g, "") + '"]');
    if (f && typeof ev.data.height === "number" && ev.data.height >= 40) {
      f.style.height = Math.round(ev.data.height) + "px";
    }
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
  const head = `<meta charset="utf-8">\n    <meta name="viewport" content="width=device-width, initial-scale=1">\n    <title>${title}</title>\n    <meta name="generator" content="OpenHarnex Harnex Studio">\n    ${FONT_LINK}`;
  const html = `<!doctype html>\n<html lang="en">\n  <head>\n    ${head}\n    <link rel="stylesheet" href="styles.css">\n  </head>\n  <body>\n${body}\n    <script src="script.js" defer></script>\n  </body>\n</html>\n`;
  const singleFile = `<!doctype html>\n<html lang="en">\n  <head>\n    ${head}\n    <style>\n${css.replace(/<\/style/gi, "<\\/style")}\n    </style>\n  </head>\n  <body>\n${body}\n    <script>\n${escapeInlineScript(js)}\n    </script>\n  </body>\n</html>\n`;
  return { html, css, js, singleFile };
}

/** Single-component export (selected subtree as an HTML fragment + its CSS). */
export function exportComponent(doc: StudioDocument, id: string, sanitizeHtml: (html: string) => string): { html: string; css: string } {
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
  return { html: nodeToHtml(doc, id, ctx, 0), css: generateNodeCss(subDoc, { mode: "export" }) };
}

/** Exports imported 21st.dev component source files, dependencies, and license attribution for ZIP bundles. */
export function exportTwentyFirstBundle(doc: StudioDocument): {
  files: Array<{ path: string; content: string }>;
  dependencies: Record<string, string>;
  attribution: string;
} {
  const assets = Object.values(doc.externalComponents ?? {});
  if (!assets.length) return { files: [], dependencies: {}, attribution: "" };

  const files: Array<{ path: string; content: string }> = [];
  const dependencies: Record<string, string> = {
    react: "^18.3.1",
    "react-dom": "^18.3.1",
  };
  const attributionLines = [
    "# Third-Party Component Attribution (21st.dev Ecosystem)",
    "",
    "This project includes React/Tailwind components imported via Harnex Studio:",
    "",
  ];

  for (const asset of assets) {
    const folder = asset.id.replace(/[^a-z0-9-_]+/gi, "-").toLowerCase();
    for (const f of asset.files) {
      const cleanRel = f.path.replace(/^\/+/, "");
      files.push({
        path: `components/21st/${folder}/${cleanRel}`,
        content: f.content,
      });
    }
    for (const [pkg, ver] of Object.entries(asset.dependencies ?? {})) {
      if (!dependencies[pkg]) dependencies[pkg] = ver;
    }
    attributionLines.push(
      `- **${asset.name}** (${asset.ref})${asset.author ? ` by ${asset.author}` : ""} — ${asset.license || "See 21st.dev listing"}${asset.url ? ` (${asset.url})` : ""}`,
    );
  }

  return {
    files,
    dependencies,
    attribution: attributionLines.join("\n") + "\n",
  };
}
