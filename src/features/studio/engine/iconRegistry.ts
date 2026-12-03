// Harnex Studio — universal icon registry.
//
// Eager: a compact search index + per-set metadata (iconData/meta.ts).
// Lazy:  per-set body chunks loaded on demand via dynamic import — the initial
//        bundle never pays for icons nobody picked, and everything ships
//        locally (no remote API, safe offline after first load).
//
// Resolution order for a key: custom icons → loaded set cache → bundled
// STUDIO_ICONS geometry → sparkles fallback. Rendering produces VNodes whose
// raw-HTML child carries the (generation-time sanitized) icon body.

import { STUDIO_ICONS } from "./icons";
import { CATEGORIES, ICON_INDEX, ICON_SETS, type IconIndexEntry, type IconSetMeta } from "./iconData/meta";
import { sanitizeCssValue } from "./sanitize";
import type { CustomIcon } from "./types";
import { h, type VNode } from "./vnode";

export type { IconIndexEntry, IconSetMeta };
export { CATEGORIES, ICON_INDEX, ICON_SETS };

// ---------------------------------------------------------------------------
// Lazy set loading
// ---------------------------------------------------------------------------

type SetModule = { setIcons: Record<string, { b: string; v: string }> };

const LOADERS: Record<string, () => Promise<SetModule>> = {
  lucide: () => import("./iconData/lucide"),
  tabler: () => import("./iconData/tabler"),
  ph: () => import("./iconData/ph"),
  heroicons: () => import("./iconData/heroicons"),
  ri: () => import("./iconData/ri"),
  iconoir: () => import("./iconData/iconoir"),
  radix: () => import("./iconData/radix"),
  carbon: () => import("./iconData/carbon"),
  fluent: () => import("./iconData/fluent"),
  mdi: () => import("./iconData/mdi"),
  bi: () => import("./iconData/bi"),
  "simple-icons": () => import("./iconData/simple-icons"),
};

const bodyCache = new Map<string, { b: string; v: string }>();
const loadedSets = new Set<string>();
const loadingSets = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

function notify() {
  for (const fn of [...listeners]) fn();
}

export function subscribeIcons(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function isSetLoaded(setId: string): boolean {
  return loadedSets.has(setId);
}

/** Loads one set's chunk (idempotent). Resolves false when the set is unknown. */
export function loadIconSet(setId: string): Promise<boolean> {
  if (loadedSets.has(setId)) return Promise.resolve(true);
  const pending = loadingSets.get(setId);
  if (pending) return pending;
  const loader = LOADERS[setId];
  if (!loader) return Promise.resolve(false);
  const task = loader()
    .then((mod) => {
      const prefix = setId === "simple-icons" ? "simple-icons:" : `${setId}:`;
      for (const [name, entry] of Object.entries(mod.setIcons)) {
        bodyCache.set(setId === "lucide" ? name : `${prefix}${name}`, entry);
      }
      loadedSets.add(setId);
      loadingSets.delete(setId);
      notify();
      return true;
    })
    .catch(() => {
      loadingSets.delete(setId);
      return false;
    });
  loadingSets.set(setId, task);
  return task;
}

/** Preloads every set referenced by the given registry keys. */
export async function ensureIconKeys(keys: Iterable<string>): Promise<void> {
  const sets = new Set<string>();
  for (const key of keys) {
    const setId = keySetOf(key);
    if (setId && setId !== "custom") sets.add(setId);
  }
  await Promise.all([...sets].map((setId) => loadIconSet(setId)));
}

function keySetOf(key: string): string | null {
  if (key.startsWith("custom:")) return "custom";
  const colon = key.indexOf(":");
  if (colon > 0) {
    const setId = key.slice(0, colon);
    return LOADERS[setId] ? setId : null;
  }
  return "lucide"; // bare names are the lucide compatibility set
}

// ---------------------------------------------------------------------------
// Index / search
// ---------------------------------------------------------------------------

const keySet = new Set(ICON_INDEX.map((e) => e.k));
export function isKnownIconKey(key: string): boolean {
  return keySet.has(key) || key.startsWith("custom:") || key in STUDIO_ICONS;
}

export interface IconSearchOptions {
  query?: string;
  /** Restrict to these set ids (explicit sets bypass the brands exclusion). */
  sets?: string[];
  category?: string;
  /** Brand marks (simple-icons) are hidden from mixed searches by default. */
  includeBrands?: boolean;
  limit?: number;
}

export function searchIcons(options: IconSearchOptions = {}): IconIndexEntry[] {
  const { query = "", sets, category, includeBrands = false, limit = 120 } = options;
  const q = query.trim().toLowerCase().normalize("NFKD");
  const allowed = sets && sets.length ? new Set(sets) : null;
  const out: { entry: IconIndexEntry; rank: number }[] = [];
  for (const entry of ICON_INDEX) {
    if (allowed && !allowed.has(entry.s)) continue;
    if (!allowed && !includeBrands && ICON_SETS.find((s) => s.id === entry.s)?.brands) continue;
    if (category && entry.c !== category) continue;
    let rank = -1;
    if (q) {
      const name = `${entry.s}:${entry.n}`.toLowerCase();
      const bare = entry.n.toLowerCase();
      if (bare.startsWith(q) || name.startsWith(q)) rank = 0;
      else if (bare.includes(q) || name.includes(q)) rank = 1;
      else if (entry.kw.toLowerCase().includes(q)) rank = 2;
      else continue;
    }
    out.push({ entry, rank });
  }
  // lucide (compat set) first, then rank, then key.
  out.sort((a, b) => {
    const la = a.entry.s === "lucide" ? 0 : 1;
    const lb = b.entry.s === "lucide" ? 0 : 1;
    return la - lb || a.rank - b.rank || a.entry.k.localeCompare(b.entry.k);
  });
  return out.slice(0, limit).map((x) => x.entry);
}

/** Index entries for one set (picker browsing without a query). */
export function listSetIcons(setId: string): IconIndexEntry[] {
  return ICON_INDEX.filter((e) => e.s === setId);
}

export function getSetMeta(setId: string): IconSetMeta | undefined {
  return ICON_SETS.find((s) => s.id === setId);
}

// ---------------------------------------------------------------------------
// Custom icons (user-uploaded SVG, stored on the document)
// ---------------------------------------------------------------------------

interface CustomEntry {
  id: string;
  name: string;
  inner: string;
  rootAttrs: Record<string, string>;
}

const customCache = new Map<string, CustomEntry>();

/**
 * Splits a sanitized <svg> string into root attributes + inner markup.
 * Returns null when the markup is not a usable SVG.
 */
export function splitSvgRoot(svg: string): { rootAttrs: Record<string, string>; inner: string } | null {
  if (typeof svg !== "string" || !svg.trim() || svg.length > 20_000) return null;
  const doc = new DOMParser().parseFromString(svg.trim(), "image/svg+xml");
  if (doc.querySelector("parsererror")) return null;
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") return null;
  const rootAttrs: Record<string, string> = {};
  for (const attr of ["viewBox", "width", "height", "fill", "stroke", "class"] as const) {
    const value = root.getAttribute(attr);
    if (value) rootAttrs[attr === "class" ? "class" : attr] = value.slice(0, 120);
  }
  return { rootAttrs, inner: root.innerHTML };
}

// Whitelist-based SVG sanitizer for user uploads.
const SAFE_SVG_TAGS = new Set([
  "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
  "defs", "use", "mask", "clippath", "lineargradient", "radialgradient", "stop", "title", "desc",
]);
const SAFE_SVG_ATTRS = new Set([
  "d", "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap",
  "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stroke-opacity", "opacity",
  "x", "y", "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "width", "height",
  "points", "transform", "viewBox", "xmlns", "id", "offset", "stop-color", "stop-opacity",
  "gradientUnits", "gradientTransform", "mask", "clip-path", "clipRule", "color",
  "patternUnits", "patternContentUnits", "fx", "fy", "fr",
]);
const SAFE_ATTR_RE = /^[a-zA-Z][\w:-]*$/;

/**
 * Sanitizes a user-provided SVG: whitelist elements/attributes, drop scripts,
 * event handlers, external references, foreignObject, <image> and style
 * attributes. Internal <use href="#id"> refs are kept when the id is defined
 * inside the same document. Returns sanitized markup or null.
 */
export function sanitizeSvgIcon(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().slice(0, 20_000);
  if (!/^<[!\s]*svg[\s>]/i.test(trimmed) && !trimmed.startsWith("<svg")) return null;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(trimmed, "image/svg+xml");
  } catch {
    return null;
  }
  if (doc.querySelector("parsererror")) return null;
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== "svg") return null;

  const allowedIds = new Set<string>();
  const walk = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    if (!SAFE_SVG_TAGS.has(tag)) {
      el.remove();
      return;
    }
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      const value = attr.value;
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "style") {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name === "href" || name === "xlink:href" || name === "src") {
        if (tag === "use" && /^#[\w-]+$/.test(value.trim())) {
          allowedIds.add(value.trim().slice(1));
        } else {
          el.removeAttribute(attr.name);
        }
        continue;
      }
      if (name === "id") {
        if (/^[\w-]{1,64}$/.test(value)) allowedIds.add(value);
        else el.removeAttribute(attr.name);
        continue;
      }
      if (!SAFE_SVG_ATTRS.has(attr.name) && !SAFE_SVG_ATTRS.has(name)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (/javascript:|expression\(|@import|url\s*\(/i.test(value)) {
        el.removeAttribute(attr.name);
      }
    }
    for (const child of [...el.children]) walk(child);
  };
  walk(root);

  // Drop <use> refs whose target is not defined inside the document.
  for (const use of [...root.querySelectorAll("use")]) {
    const href = use.getAttribute("href") ?? use.getAttribute("xlink:href") ?? "";
    const target = href.trim().startsWith("#") ? href.trim().slice(1) : "";
    // ids are validated as [\w-]+ above, so quoting is sufficient — no CSS.escape.
    if (!target || !root.querySelector(`[id="${target}"]`)) use.remove();
  }

  const serializer = new XMLSerializer();
  const out = serializer.serializeToString(root);
  // Belt & braces: the serialized result must not contain any rejected vector.
  if (/<script|\son[a-z]+\s*=|javascript:|foreignObject|@import|url\s*\(|<image\b/i.test(out)) return null;
  return out;
}

let customIdCounter = 0;
function customId(): string {
  customIdCounter = (customIdCounter + 1) % 1000;
  return `cicon_${Date.now().toString(36)}${customIdCounter.toString(36)}`;
}

/** Validates + sanitizes one custom icon record (import/storage path). */
export function sanitizeCustomIcon(raw: unknown): CustomIcon | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<CustomIcon>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 40) : "";
  if (!name) return null;
  const svg = sanitizeSvgIcon(r.svg);
  if (!svg) return null;
  const id = typeof r.id === "string" && /^cicon_[\w-]{1,40}$/.test(r.id) ? r.id : customId();
  return { id, name, svg, createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now() };
}

export function sanitizeCustomIconList(raw: unknown): CustomIcon[] {
  if (!Array.isArray(raw)) return [];
  const out: CustomIcon[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 200)) {
    const icon = sanitizeCustomIcon(item);
    if (!icon || seen.has(icon.id)) continue;
    seen.add(icon.id);
    out.push(icon);
    if (out.length >= 100) break;
  }
  return out;
}

// Upload gate: user files containing any of these vectors are rejected
// outright (with a clear message) instead of being silently stripped — the
// sanitizer below remains the safety net for everything that passes.
const UNSAFE_UPLOAD_RE = /<script|\son[a-z]+\s*=|javascript:|foreignObject|<image\b|href\s*=\s*["']?(https?:|\/\/)|@import|url\s*\(/i;

export function addCustomIcon(doc: { customIcons?: CustomIcon[] }, name: string, svgRaw: string): { icon: CustomIcon; list: CustomIcon[] } | null {
  if (typeof svgRaw !== "string" || UNSAFE_UPLOAD_RE.test(svgRaw)) return null;
  const svg = sanitizeSvgIcon(svgRaw);
  if (!svg) return null;
  const list = doc.customIcons ?? [];
  if (list.length >= 100) return null;
  const icon: CustomIcon = { id: customId(), name: name.trim().slice(0, 40) || "custom icon", svg, createdAt: Date.now() };
  return { icon, list: [...list, icon] };
}

export function removeCustomIcon(doc: { customIcons?: CustomIcon[] }, id: string): CustomIcon[] {
  return (doc.customIcons ?? []).filter((icon) => icon.id !== id);
}

/** Syncs the runtime cache with a document's custom icons. */
export function registerCustomIcons(icons: CustomIcon[] | undefined): void {
  customCache.clear();
  for (const icon of icons ?? []) {
    const split = splitSvgRoot(icon.svg);
    if (!split) continue;
    customCache.set(`custom:${icon.id}`, { id: icon.id, name: icon.name, inner: split.inner, rootAttrs: split.rootAttrs });
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export interface IconPreview {
  /** Inner SVG markup (safe — generation-sanitized or upload-sanitized). */
  html: string;
  viewBox: string;
}

/**
 * Synchronous preview markup for the picker/canvas. Returns null when the
 * icon's set chunk has not loaded yet (callers await ensureIconKeys first).
 */
export function getIconPreview(key: string): IconPreview | null {
  const custom = customCache.get(key);
  if (custom) {
    return { html: custom.inner, viewBox: custom.rootAttrs.viewBox ?? "0 0 24 24" };
  }
  const cached = bodyCache.get(key);
  if (cached) return { html: cached.b, viewBox: cached.v };
  return null;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Renders an icon key as a VNode. Unknown/unloaded keys fall back to the
 * bundled geometry (STUDIO_ICONS) and finally to sparkles, so a missing chunk
 * can never produce a blank icon.
 */
export function renderIconVNode(key: string, size = 24): VNode {
  const preview = getIconPreview(key);
  if (preview) {
    return h(
      "svg",
      { xmlns: SVG_NS, width: String(size), height: String(size), viewBox: preview.viewBox, "aria-hidden": "true" },
      [{ html: preview.html }],
    );
  }
  const geometry = STUDIO_ICONS[key] ?? STUDIO_ICONS.sparkles ?? [];
  return h(
    "svg",
    { xmlns: SVG_NS, width: String(size), height: String(size), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" },
    geometry.map(([tag, attrs]) => h(tag, { ...attrs })),
  );
}

/** Registry keys referenced by document props (for preloading). */
export function collectDocIconKeys(doc: { nodes: Record<string, { props: Record<string, unknown> }> }): string[] {
  const out = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 2) return;
    if (typeof value === "string") {
      if (isKnownIconKey(value)) out.add(value);
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (value && typeof value === "object") {
      for (const v of Object.values(value as Record<string, unknown>)) visit(v, depth + 1);
    }
  };
  for (const node of Object.values(doc.nodes)) visit(node.props, 0);
  return [...out];
}

/** Validates a color-ish icon style value (used by iconStyle sanitization). */
export function sanitizeIconColor(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().slice(0, 120);
  if (!value) return undefined;
  const clean = sanitizeCssValue(value);
  if (!clean || /url\s*\(/i.test(clean)) return undefined;
  return clean;
}