// Harnex Studio — pure document operations.
//
// Every function takes a document and returns a NEW document (structural
// sharing; untouched nodes keep identity). No React, no DOM, no globals.

import { canAccept, COMPONENTS, getDef } from "./registry";
import {
  sanitizeAttributes,
  sanitizeCssVars,
  sanitizeClassList,
  sanitizeCssProperty,
  sanitizeCssValue,
  sanitizeStylesheet,
} from "./sanitize";
import { sanitizeTokenList } from "./tokens";
import { sanitizeCustomIconList, sanitizeIconColor } from "./iconRegistry";
import type { CustomIcon, IconStyle } from "./types";
import {
  BREAKPOINTS,
  STYLE_STATES,
  type Breakpoint,
  type DocumentSettings,
  type ImportedComponentAsset,
  type ImportedComponentFile,
  type ImportedPropDef,
  type NodeAnimation,
  type NodeSpec,
  type NodeStyles,
  type StudioDocument,
  type StudioNode,
  type StyleDecl,
  type StyleState,
} from "./types";

export const MAX_NODES = 2500;
const MAX_DEPTH = 40;

let idCounter = 0;
export function createId(): string {
  idCounter = (idCounter + 1) % 1_000_000;
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `n${random}${idCounter.toString(36)}`;
}

export const DEFAULT_SETTINGS: DocumentSettings = {
  title: "Untitled site",
  tabletMax: 991,
  mobileMax: 640,
  customCss: "",
  customJs: "",
  bodyBackground: "#f6f7fb",
  fontFamily: "\"Inter Variable\", Inter, ui-sans-serif, system-ui, sans-serif",
};

export const DEFAULT_ANIMATION: NodeAnimation = {
  preset: "fade",
  trigger: "inView",
  duration: 600,
  delay: 0,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  iterations: 1,
  direction: "normal",
  distance: 24,
  stagger: 0,
};

export function createDocument(name = "Untitled site"): StudioDocument {
  const rootId = createId();
  const now = Date.now();
  return {
    version: 1,
    id: createId(),
    name,
    rootId,
    nodes: {
      [rootId]: {
        id: rootId,
        type: "page",
        name: "Page",
        parent: null,
        children: [],
        props: {},
        styles: {
          base: {
            default: {
              display: "flex",
              "flex-direction": "column",
              "min-height": "100%",
            },
          },
        },
      },
    },
    settings: { ...DEFAULT_SETTINGS, title: name },
    createdAt: now,
    updatedAt: now,
  };
}

function touch(doc: StudioDocument, nodes: Record<string, StudioNode>): StudioDocument {
  return { ...doc, nodes, updatedAt: Date.now() };
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------
export function getAncestors(doc: StudioDocument, id: string): string[] {
  const out: string[] = [];
  let cursor = doc.nodes[id]?.parent ?? null;
  let guard = 0;
  while (cursor && guard++ < MAX_DEPTH + 5) {
    out.push(cursor);
    cursor = doc.nodes[cursor]?.parent ?? null;
  }
  return out;
}

export function isDescendant(doc: StudioDocument, id: string, ancestorId: string): boolean {
  return getAncestors(doc, id).includes(ancestorId);
}

export function collectSubtree(doc: StudioDocument, id: string): string[] {
  const out: string[] = [];
  const stack = [id];
  while (stack.length) {
    const current = stack.pop()!;
    const node = doc.nodes[current];
    if (!node) continue;
    out.push(current);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push(node.children[i]!);
  }
  return out;
}

export function depthOf(doc: StudioDocument, id: string): number {
  return getAncestors(doc, id).length;
}

function subtreeHeight(doc: StudioDocument, id: string): number {
  const node = doc.nodes[id];
  if (!node || node.children.length === 0) return 0;
  return 1 + Math.max(...node.children.map((child) => subtreeHeight(doc, child)));
}

function specHeight(spec: NodeSpec): number {
  if (!spec.children?.length) return 0;
  return 1 + Math.max(...spec.children.map(specHeight));
}

function specSize(spec: NodeSpec): number {
  return 1 + (spec.children ?? []).reduce((sum, child) => sum + specSize(child), 0);
}

/** Drops ids whose ancestor is also in the list (keeps top-most selections). */
export function topLevelOnly(doc: StudioDocument, ids: string[]): string[] {
  const set = new Set(ids);
  return ids.filter((id) => doc.nodes[id] && !getAncestors(doc, id).some((a) => set.has(a)));
}

/** True when `id` or any ancestor is locked. */
export function isLockedDeep(doc: StudioDocument, id: string): boolean {
  if (doc.nodes[id]?.locked) return true;
  return getAncestors(doc, id).some((a) => doc.nodes[a]?.locked);
}

// ---------------------------------------------------------------------------
// Style helpers
// ---------------------------------------------------------------------------
/** Desktop-first cascade order for a breakpoint. */
export function cascadeFor(bp: Breakpoint): Breakpoint[] {
  const index = BREAKPOINTS.indexOf(bp);
  return BREAKPOINTS.slice(0, index + 1) as Breakpoint[];
}

export function resolveDecl(node: StudioNode, bp: Breakpoint, state: StyleState): StyleDecl {
  const out: StyleDecl = {};
  for (const level of cascadeFor(bp)) {
    Object.assign(out, node.styles[level]?.default ?? {});
    if (state !== "default") Object.assign(out, node.styles[level]?.[state] ?? {});
  }
  return out;
}

export type StyleSource = { kind: "set" } | { kind: "inherited"; from: Breakpoint; state: StyleState } | { kind: "unset" };

/** Where the value shown for `prop` at (bp, state) comes from. */
export function styleSource(node: StudioNode, bp: Breakpoint, state: StyleState, prop: string): StyleSource {
  if (node.styles[bp]?.[state]?.[prop] !== undefined) return { kind: "set" };
  const order = cascadeFor(bp).reverse();
  for (const level of order) {
    if (state !== "default" && level !== bp && node.styles[level]?.[state]?.[prop] !== undefined) {
      return { kind: "inherited", from: level, state };
    }
    if (node.styles[level]?.default?.[prop] !== undefined && !(level === bp && state === "default")) {
      return { kind: "inherited", from: level, state: "default" };
    }
  }
  return { kind: "unset" };
}

function cleanStyles(styles: NodeStyles): NodeStyles {
  const out: NodeStyles = {};
  for (const bp of BREAKPOINTS) {
    const states = styles[bp];
    if (!states) continue;
    for (const state of STYLE_STATES) {
      const decl = states[state];
      if (!decl || Object.keys(decl).length === 0) continue;
      out[bp] = out[bp] ?? {};
      out[bp]![state] = decl;
    }
  }
  return out;
}

/** Validates every declaration; unknown properties and unsafe values are dropped. */
export function sanitizeStyles(raw: unknown): NodeStyles {
  const out: NodeStyles = {};
  if (!raw || typeof raw !== "object") return out;
  for (const bp of BREAKPOINTS) {
    const states = (raw as Record<string, unknown>)[bp];
    if (!states || typeof states !== "object") continue;
    for (const state of STYLE_STATES) {
      const decl = (states as Record<string, unknown>)[state];
      if (!decl || typeof decl !== "object") continue;
      const clean: StyleDecl = {};
      for (const [prop, value] of Object.entries(decl as Record<string, unknown>)) {
        const safeProp = sanitizeCssProperty(prop);
        const safeValue = sanitizeCssValue(value);
        if (safeProp && safeValue !== null) clean[safeProp] = safeValue;
      }
      if (Object.keys(clean).length) {
        out[bp] = out[bp] ?? {};
        out[bp]![state] = clean;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Spec <-> nodes
// ---------------------------------------------------------------------------
export function sanitizeAnimation(raw: unknown): NodeAnimation | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const a = raw as Record<string, unknown>;
  const presets = ["none", "fade", "slide-up", "slide-down", "slide-left", "slide-right", "scale", "rotate", "blur", "custom"];
  const triggers = ["load", "inView", "hover", "click"];
  const directions = ["normal", "reverse", "alternate", "alternate-reverse"];
  const clamp = (v: unknown, min: number, max: number, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
  };
  const preset = presets.includes(String(a.preset)) ? (String(a.preset) as NodeAnimation["preset"]) : "fade";
  if (preset === "none") return undefined;
  const easing = sanitizeCssValue(a.easing) ?? DEFAULT_ANIMATION.easing;
  const keyframes = Array.isArray(a.keyframes)
    ? a.keyframes
        .filter((k): k is Record<string, unknown> => !!k && typeof k === "object")
        .slice(0, 12)
        .map((k) => {
          const frame: NonNullable<NodeAnimation["keyframes"]>[number] = { offset: clamp(k.offset, 0, 100, 0) };
          for (const key of ["opacity", "x", "y", "scale", "rotate", "blur"] as const) {
            if (k[key] !== undefined && Number.isFinite(Number(k[key]))) frame[key] = clamp(k[key], -5000, 5000, 0);
          }
          return frame;
        })
        .sort((x, y) => x.offset - y.offset)
    : undefined;
  return {
    preset,
    trigger: triggers.includes(String(a.trigger)) ? (String(a.trigger) as NodeAnimation["trigger"]) : "inView",
    duration: clamp(a.duration, 50, 20000, DEFAULT_ANIMATION.duration),
    delay: clamp(a.delay, 0, 20000, 0),
    easing: /^[a-z-]+(\([\d.,\s-]+\))?$/i.test(easing) ? easing : DEFAULT_ANIMATION.easing,
    iterations: Math.round(clamp(a.iterations, 0, 100, 1)),
    direction: directions.includes(String(a.direction)) ? (String(a.direction) as NodeAnimation["direction"]) : "normal",
    distance: clamp(a.distance, 0, 2000, DEFAULT_ANIMATION.distance),
    stagger: clamp(a.stagger, 0, 5000, 0),
    ...(keyframes && keyframes.length ? { keyframes } : {}),
  };
}

function sanitizeProps(raw: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-zA-Z][\w]{0,40}$/.test(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, 20_000);
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
    else if (typeof value === "boolean") out[key] = value;
    else if (Array.isArray(value)) {
      out[key] = value
        .slice(0, 30)
        .filter((item) => item && typeof item === "object")
        .map((item) => ({ a: String((item as Record<string, unknown>).a ?? "").slice(0, 500), b: String((item as Record<string, unknown>).b ?? "").slice(0, 2000) }));
    } else if (key === "componentProps" && value && typeof value === "object") {
      const cleanNested: Record<string, string | number | boolean> = {};
      for (const [nk, nv] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
        if (!/^[a-zA-Z_][\w]{0,40}$/.test(nk) || nk === "__proto__" || nk === "constructor" || nk === "prototype") continue;
        if (typeof nv === "string") cleanNested[nk] = nv.slice(0, 4000);
        else if (typeof nv === "number" && Number.isFinite(nv)) cleanNested[nk] = nv;
        else if (typeof nv === "boolean") cleanNested[nk] = nv;
      }
      out[key] = cleanNested;
    }
  }
  return out;
}

/** Validates a portable spec tree. Returns the list of problems (empty = valid). */
export function validateSpec(spec: unknown, path = "root", depth = 0): string[] {
  const errors: string[] = [];
  if (!spec || typeof spec !== "object") return [`${path}: not an object`];
  const s = spec as NodeSpec;
  if (typeof s.type !== "string" || !COMPONENTS[s.type]) errors.push(`${path}: unknown component type "${String(s.type)}"`);
  if (s.type === "page") errors.push(`${path}: a page cannot be inserted`);
  if (depth > MAX_DEPTH) errors.push(`${path}: nesting too deep`);
  if (s.children !== undefined) {
    if (!Array.isArray(s.children)) errors.push(`${path}.children: must be an array`);
    else {
      const def = getDef(s.type);
      s.children.forEach((child, i) => {
        if (def && child && typeof child === "object" && typeof child.type === "string" && COMPONENTS[child.type] && !canAccept(s.type, child.type)) {
          errors.push(`${path}.children[${i}]: "${child.type}" cannot be placed inside "${s.type}"`);
        }
        errors.push(...validateSpec(child, `${path}.children[${i}]`, depth + 1));
      });
    }
  }
  return errors;
}

/** Instantiates a spec into fresh nodes under `parent`. Returns the new root id. */
const ID_RE = /^[a-zA-Z][\w-]{2,40}$/;

const ICON_STYLE_LIMITS: Record<"size" | "strokeWidth" | "rotate" | "pad" | "radius", [number, number]> = {
  size: [8, 96],
  strokeWidth: [0.25, 8],
  rotate: [-180, 180],
  pad: [0, 32],
  radius: [0, 48],
};

/** Validates a node's icon appearance; undefined when nothing usable remains. */
export function sanitizeIconStyle(raw: unknown): IconStyle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const out: IconStyle = {};
  const nums: Record<string, number> = {};
  for (const [key, [min, max]] of Object.entries(ICON_STYLE_LIMITS)) {
    const value = r[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      nums[key] = Math.min(max, Math.max(min, Math.round(value * 100) / 100));
    }
  }
  if (nums.size !== undefined) out.size = nums.size;
  if (nums.strokeWidth !== undefined) out.strokeWidth = nums.strokeWidth;
  if (nums.rotate !== undefined) out.rotate = nums.rotate;
  if (nums.pad !== undefined) out.pad = nums.pad;
  if (nums.radius !== undefined) out.radius = nums.radius;
  for (const key of ["flipH", "flipV"] as const) {
    if (typeof r[key] === "boolean") out[key] = r[key] as boolean;
  }
  const color = sanitizeIconColor(r.color);
  if (color) out.color = color;
  const bg = sanitizeIconColor(r.bg);
  if (bg) out.bg = bg;
  return Object.keys(out).length ? out : undefined;
}

function instantiate(nodes: Record<string, StudioNode>, spec: NodeSpec, parent: string, preserveIds = false): string {
  const def = getDef(spec.type);
  const defaults = def ? def.defaults() : { type: spec.type };
  const wanted = (spec as NodeSpec & { id?: unknown }).id;
  const id = preserveIds && typeof wanted === "string" && ID_RE.test(wanted) && !nodes[wanted] ? wanted : createId();
  const node: StudioNode = {
    id,
    type: spec.type,
    name: (typeof spec.name === "string" && spec.name.trim().slice(0, 80)) || def?.label || spec.type,
    parent,
    children: [],
    props: sanitizeProps({ ...(spec.props ? {} : defaults.props), ...(spec.props ?? {}) }),
    styles: sanitizeStyles(spec.styles ?? defaults.styles ?? {}),
  };
  const animation = sanitizeAnimation(spec.animation);
  if (animation) node.animation = animation;
  if (spec.responsiveHidden) {
    const rh: StudioNode["responsiveHidden"] = {};
    for (const bp of BREAKPOINTS) if (spec.responsiveHidden[bp]) rh[bp] = true;
    if (Object.keys(rh).length) node.responsiveHidden = rh;
  }
  const attrs = sanitizeAttributes(spec.attributes);
  if (Object.keys(attrs).length) node.attributes = attrs;
  const classes = sanitizeClassList(spec.classes);
  if (classes.length) node.classes = classes;
  const cssVars = sanitizeCssVars(spec.cssVars);
  if (Object.keys(cssVars).length) node.cssVars = cssVars;
  const iconStyle = sanitizeIconStyle(spec.iconStyle);
  if (iconStyle) node.iconStyle = iconStyle;
  nodes[id] = node;
  const childSpecs = spec.children ?? (spec.props === undefined && spec.styles === undefined ? defaults.children : undefined) ?? [];
  for (const child of childSpecs) {
    if (!canAccept(spec.type, child.type)) continue;
    node.children.push(instantiate(nodes, child, id, preserveIds));
  }
  return id;
}

/** Fills a spec that only names a type with the component's defaults. */
export function withDefaults(spec: NodeSpec): NodeSpec {
  const def = getDef(spec.type);
  if (!def) return spec;
  const base = def.defaults();
  return {
    ...base,
    ...spec,
    props: { ...(base.props ?? {}), ...(spec.props ?? {}) },
    styles: spec.styles ?? base.styles,
    children: spec.children ?? base.children,
  };
}

export function toSpec(doc: StudioDocument, id: string): NodeSpec | null {
  const node = doc.nodes[id];
  if (!node) return null;
  const spec: NodeSpec = {
    type: node.type,
    name: node.name,
    props: structuredClone(node.props),
    styles: structuredClone(node.styles),
  };
  if (node.animation) spec.animation = structuredClone(node.animation);
  if (node.responsiveHidden) spec.responsiveHidden = { ...node.responsiveHidden };
  if (node.attributes) spec.attributes = { ...node.attributes };
  if (node.classes) spec.classes = [...node.classes];
  if (node.cssVars) spec.cssVars = { ...node.cssVars };
  if (node.iconStyle) spec.iconStyle = { ...node.iconStyle };
  spec.children = node.children.map((child) => toSpec(doc, child)).filter((c): c is NodeSpec => !!c);
  return spec;
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
export class StudioOpError extends Error {}

export function insertSpec(
  doc: StudioDocument,
  spec: NodeSpec,
  parentId: string,
  index?: number,
  options: { preserveIds?: boolean } = {},
): { doc: StudioDocument; id: string } {
  const parent = doc.nodes[parentId];
  if (!parent) throw new StudioOpError("Parent not found");
  if (!canAccept(parent.type, spec.type)) {
    throw new StudioOpError(`${getDef(spec.type)?.label ?? spec.type} cannot be placed inside ${getDef(parent.type)?.label ?? parent.type}`);
  }
  if (isLockedDeep(doc, parentId)) throw new StudioOpError("Target is locked");
  const errors = validateSpec(spec);
  if (errors.length) throw new StudioOpError(errors[0]!);
  if (Object.keys(doc.nodes).length + specSize(spec) > MAX_NODES) throw new StudioOpError("Document node limit reached");
  if (depthOf(doc, parentId) + 1 + specHeight(spec) > MAX_DEPTH) throw new StudioOpError("Nesting too deep");
  const nodes = { ...doc.nodes };
  const id = instantiate(nodes, spec, parentId, options.preserveIds);
  const children = [...parent.children];
  const at = index === undefined ? children.length : Math.max(0, Math.min(index, children.length));
  children.splice(at, 0, id);
  nodes[parentId] = { ...parent, children };
  return { doc: touch(doc, nodes), id };
}

export function removeNodes(doc: StudioDocument, ids: string[]): StudioDocument {
  const targets = topLevelOnly(doc, ids).filter((id) => id !== doc.rootId && !isLockedDeep(doc, id));
  if (!targets.length) return doc;
  const nodes = { ...doc.nodes };
  for (const id of targets) {
    const node = nodes[id];
    if (!node) continue;
    const parent = node.parent ? nodes[node.parent] : undefined;
    if (parent) nodes[parent.id] = { ...parent, children: parent.children.filter((c) => c !== id) };
    for (const sub of collectSubtree({ ...doc, nodes }, id)) delete nodes[sub];
  }
  return touch(doc, nodes);
}

export function duplicateNodes(doc: StudioDocument, ids: string[]): { doc: StudioDocument; ids: string[] } {
  let next = doc;
  const created: string[] = [];
  for (const id of topLevelOnly(doc, ids)) {
    const node = next.nodes[id];
    if (!node || !node.parent || id === doc.rootId) continue;
    const spec = toSpec(next, id);
    if (!spec) continue;
    if (spec.name) spec.name = `${spec.name} copy`;
    const parent = next.nodes[node.parent]!;
    const result = insertSpec(next, spec, parent.id, parent.children.indexOf(id) + 1);
    next = result.doc;
    created.push(result.id);
  }
  return { doc: next, ids: created };
}

/** Moves nodes under `targetParentId` at `index` (index is in the target's current child list). */
export function moveNodes(doc: StudioDocument, ids: string[], targetParentId: string, index: number): StudioDocument {
  const target = doc.nodes[targetParentId];
  if (!target) throw new StudioOpError("Target not found");
  const moving = topLevelOnly(doc, ids).filter((id) => id !== doc.rootId);
  for (const id of moving) {
    const node = doc.nodes[id]!;
    if (id === targetParentId || isDescendant(doc, targetParentId, id)) throw new StudioOpError("Cannot move an element into itself");
    if (!canAccept(target.type, node.type)) {
      throw new StudioOpError(`${getDef(node.type)?.label ?? node.type} cannot be placed inside ${getDef(target.type)?.label ?? target.type}`);
    }
    if (isLockedDeep(doc, id)) throw new StudioOpError("Element is locked");
    if (depthOf(doc, targetParentId) + 1 + subtreeHeight(doc, id) > MAX_DEPTH) throw new StudioOpError("Nesting too deep");
  }
  if (isLockedDeep(doc, targetParentId)) throw new StudioOpError("Target is locked");
  if (!moving.length) return doc;
  const nodes = { ...doc.nodes };
  // Adjust index for items removed from before it in the same parent.
  let at = index;
  for (const id of moving) {
    const node = nodes[id]!;
    if (node.parent === targetParentId && target.children.indexOf(id) < index) at -= 1;
  }
  for (const id of moving) {
    const node = nodes[id]!;
    const parent = nodes[node.parent!]!;
    nodes[parent.id] = { ...parent, children: parent.children.filter((c) => c !== id) };
  }
  const fresh = nodes[targetParentId]!;
  const children = [...fresh.children];
  at = Math.max(0, Math.min(at, children.length));
  children.splice(at, 0, ...moving);
  nodes[targetParentId] = { ...fresh, children };
  for (const id of moving) nodes[id] = { ...nodes[id]!, parent: targetParentId };
  return touch(doc, nodes);
}

export function updateNode(
  doc: StudioDocument,
  id: string,
  patch: Partial<Pick<StudioNode, "name" | "hidden" | "locked" | "responsiveHidden" | "animation" | "attributes" | "classes" | "cssVars" | "iconStyle">>,
): StudioDocument {
  const node = doc.nodes[id];
  if (!node) return doc;
  const next: StudioNode = { ...node };
  if (patch.name !== undefined) next.name = patch.name.slice(0, 80) || node.name;
  if (patch.hidden !== undefined) next.hidden = patch.hidden || undefined;
  if (patch.locked !== undefined) next.locked = patch.locked || undefined;
  if ("responsiveHidden" in patch) next.responsiveHidden = patch.responsiveHidden;
  if ("animation" in patch) next.animation = patch.animation ? sanitizeAnimation(patch.animation) : undefined;
  if ("attributes" in patch) next.attributes = patch.attributes ? sanitizeAttributes(patch.attributes) : undefined;
  if ("classes" in patch) next.classes = patch.classes ? sanitizeClassList(patch.classes) : undefined;
  if ("cssVars" in patch) {
    const vars = patch.cssVars ? sanitizeCssVars(patch.cssVars) : undefined;
    next.cssVars = vars && Object.keys(vars).length ? vars : undefined;
  }
  if ("iconStyle" in patch) {
    const style = sanitizeIconStyle(patch.iconStyle);
    next.iconStyle = style;
  }
  return touch(doc, { ...doc.nodes, [id]: next });
}

/** Sets (or clears with null) a node's icon appearance. */
export function setIconStyle(doc: StudioDocument, id: string, style: IconStyle | null): StudioDocument {
  if (!doc.nodes[id]) return doc;
  return updateNode(doc, id, { iconStyle: style ?? undefined });
}

export function setProps(doc: StudioDocument, id: string, props: Record<string, unknown>): StudioDocument {
  const node = doc.nodes[id];
  if (!node) return doc;
  const merged = sanitizeProps({ ...node.props, ...props });
  for (const [key, value] of Object.entries(props)) if (value === undefined) delete merged[key];
  return touch(doc, { ...doc.nodes, [id]: { ...node, props: merged } });
}

/**
 * Sets (or clears, with value "" / null) declarations on several nodes at a
 * breakpoint + state. Invalid properties/values are ignored.
 */
export function setStyles(
  doc: StudioDocument,
  ids: string[],
  bp: Breakpoint,
  state: StyleState,
  decl: Record<string, string | null>,
): StudioDocument {
  const nodes = { ...doc.nodes };
  let changed = false;
  for (const id of ids) {
    const node = nodes[id];
    if (!node) continue;
    const styles: NodeStyles = structuredClone(node.styles);
    const target: StyleDecl = { ...(styles[bp]?.[state] ?? {}) };
    // Only count properties that actually change, so no-op writes (same value,
    // or removing something absent) return the identical document and the
    // store's commit() short-circuits instead of churning history/renders.
    let nodeChanged = false;
    for (const [rawProp, rawValue] of Object.entries(decl)) {
      const prop = sanitizeCssProperty(rawProp);
      if (!prop) continue;
      if (rawValue === null || rawValue === "") {
        if (target[prop] !== undefined) {
          delete target[prop];
          nodeChanged = true;
        }
      } else {
        const value = sanitizeCssValue(rawValue);
        if (value === null) continue;
        if (target[prop] !== value) {
          target[prop] = value;
          nodeChanged = true;
        }
      }
    }
    if (!nodeChanged) continue;
    styles[bp] = { ...(styles[bp] ?? {}), [state]: target };
    nodes[id] = { ...node, styles: cleanStyles(styles) };
    changed = true;
  }
  return changed ? touch(doc, nodes) : doc;
}

export function replaceStyles(doc: StudioDocument, id: string, styles: NodeStyles): StudioDocument {
  const node = doc.nodes[id];
  if (!node) return doc;
  return touch(doc, { ...doc.nodes, [id]: { ...node, styles: cleanStyles(sanitizeStyles(styles)) } });
}

/**
 * "Reset styles" quick action: restores the selected nodes to their component
 * definitions' default styles (including the responsive defaults baked in at
 * insert time), discarding user edits. Nodes without a registered def are
 * skipped; the document is returned unchanged when nothing differs.
 */
export function resetToDefaultStyles(doc: StudioDocument, ids: string[]): StudioDocument {
  const nodes = { ...doc.nodes };
  let changed = false;
  for (const id of ids) {
    const node = nodes[id];
    if (!node) continue;
    const def = getDef(node.type);
    if (!def) continue;
    const styles = cleanStyles(sanitizeStyles(def.defaults().styles ?? {}));
    if (JSON.stringify(styles) === JSON.stringify(node.styles)) continue;
    nodes[id] = { ...node, styles };
    changed = true;
  }
  return changed ? touch(doc, nodes) : doc;
}

export function updateSettings(doc: StudioDocument, patch: Partial<DocumentSettings>): StudioDocument {
  const settings = { ...doc.settings, ...patch };
  settings.tabletMax = Math.round(Math.min(2000, Math.max(480, Number(settings.tabletMax) || DEFAULT_SETTINGS.tabletMax)));
  settings.mobileMax = Math.round(Math.min(settings.tabletMax - 1, Math.max(240, Number(settings.mobileMax) || DEFAULT_SETTINGS.mobileMax)));
  settings.customCss = sanitizeStylesheet(String(settings.customCss ?? ""));
  settings.customJs = String(settings.customJs ?? "").slice(0, 100_000);
  settings.bodyBackground = sanitizeCssValue(settings.bodyBackground) ?? DEFAULT_SETTINGS.bodyBackground;
  settings.fontFamily = sanitizeCssValue(settings.fontFamily) ?? DEFAULT_SETTINGS.fontFamily;
  settings.title = String(settings.title ?? "").slice(0, 120);
  return { ...doc, settings, updatedAt: Date.now() };
}

export function renameDocument(doc: StudioDocument, name: string): StudioDocument {
  const clean = name.trim().slice(0, 80);
  return clean ? { ...doc, name: clean, updatedAt: Date.now() } : doc;
}

function sanitizeImportedAsset(raw: unknown): ImportedComponentAsset | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<ImportedComponentAsset>;
  if (typeof r.id !== "string" || !/^[\w.:/-]{1,120}$/.test(r.id)) return null;
  if (typeof r.name !== "string" || !r.name.trim()) return null;
  if (!Array.isArray(r.files) || r.files.length === 0) return null;
  const files: ImportedComponentFile[] = r.files
    .filter((f): f is ImportedComponentFile => !!f && typeof f === "object" && typeof f.path === "string" && typeof f.content === "string")
    .slice(0, 24)
    .map((f) => ({
      path: f.path.replace(/^\/+/, "").slice(0, 200),
      content: f.content.slice(0, 150_000),
      role: f.role === "demo" || f.role === "style" || f.role === "util" ? f.role : "component",
    }));
  if (!files.length) return null;
  const propSchema: ImportedPropDef[] = Array.isArray(r.propSchema)
    ? r.propSchema
        .filter((p): p is ImportedPropDef => !!p && typeof p === "object" && typeof p.key === "string" && typeof p.label === "string")
        .slice(0, 40)
        .map((p) => ({
          key: p.key.slice(0, 64),
          label: p.label.slice(0, 80),
          type:
            p.type === "number" ||
            p.type === "boolean" ||
            p.type === "color" ||
            p.type === "select" ||
            p.type === "textarea" ||
            p.type === "url"
              ? p.type
              : "string",
          ...(p.defaultValue !== undefined ? { defaultValue: p.defaultValue } : {}),
          ...(Array.isArray(p.options)
            ? { options: p.options.filter((o): o is string => typeof o === "string").slice(0, 24) }
            : {}),
          ...(typeof p.description === "string" ? { description: p.description.slice(0, 200) } : {}),
        }))
    : [];
  const dependencies: Record<string, string> = {};
  if (r.dependencies && typeof r.dependencies === "object") {
    for (const [k, v] of Object.entries(r.dependencies).slice(0, 60)) {
      if (typeof v === "string" && k.length <= 100) dependencies[k] = v.slice(0, 40);
    }
  }
  const cssVars: Record<string, string> = {};
  if (r.cssVars && typeof r.cssVars === "object") {
    for (const [k, v] of Object.entries(r.cssVars).slice(0, 80)) {
      const cleanVal = sanitizeCssValue(v);
      if (cleanVal && /^--?[\w-]{1,64}$/.test(k)) cssVars[k] = cleanVal;
    }
  }
  return {
    id: r.id,
    source:
      r.source === "harnex-native" || r.source === "shadcn-url" || r.source === "svgl" || r.source === "manual"
        ? r.source
        : "manual",
    ref: typeof r.ref === "string" ? r.ref.slice(0, 200) : r.id,
    name: r.name.trim().slice(0, 80),
    ...(typeof r.description === "string" ? { description: r.description.slice(0, 500) } : {}),
    ...(typeof r.author === "string" ? { author: r.author.slice(0, 80) } : {}),
    ...(typeof r.category === "string" ? { category: r.category.slice(0, 60) } : {}),
    ...(typeof r.url === "string" ? { url: r.url.slice(0, 300) } : {}),
    ...(typeof r.license === "string" ? { license: r.license.slice(0, 120) } : {}),
    files,
    entryPath: typeof r.entryPath === "string" && r.entryPath ? r.entryPath.slice(0, 200) : files[0]!.path,
    ...(typeof r.demoPath === "string" ? { demoPath: r.demoPath.slice(0, 200) } : {}),
    dependencies,
    registryDependencies: Array.isArray(r.registryDependencies)
      ? r.registryDependencies.filter((d): d is string => typeof d === "string").slice(0, 30)
      : [],
    ...(Object.keys(cssVars).length ? { cssVars } : {}),
    ...(typeof r.customCss === "string" ? { customCss: sanitizeStylesheet(r.customCss) } : {}),
    propSchema,
    ...(Array.isArray(r.variants) ? { variants: r.variants.filter((v): v is string => typeof v === "string").slice(0, 20) } : {}),
    installedAt: typeof r.installedAt === "number" ? r.installedAt : Date.now(),
  };
}

export function removeExternalComponent(doc: StudioDocument, assetId: string): StudioDocument {
  if (!doc.externalComponents?.[assetId]) return doc;
  const next = { ...doc.externalComponents };
  delete next[assetId];
  return {
    ...doc,
    externalComponents: Object.keys(next).length ? next : undefined,
    updatedAt: Date.now(),
  };
}

/** Wraps nodes (same parent) in a new container. Returns the wrapper id. */
export function wrapNodes(doc: StudioDocument, ids: string[], type = "stack"): { doc: StudioDocument; id: string } {
  const targets = topLevelOnly(doc, ids);
  const first = doc.nodes[targets[0] ?? ""];
  if (!first?.parent) throw new StudioOpError("Nothing to wrap");
  if (targets.some((id) => doc.nodes[id]?.parent !== first.parent)) throw new StudioOpError("Select siblings to group");
  const parent = doc.nodes[first.parent]!;
  const index = Math.min(...targets.map((id) => parent.children.indexOf(id)));
  const inserted = insertSpec(doc, { ...withDefaults({ type }), children: [] }, parent.id, index);
  const moved = moveNodes(inserted.doc, targets, inserted.id, 0);
  return { doc: moved, id: inserted.id };
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------
export function serializeDocument(doc: StudioDocument): string {
  return JSON.stringify(doc);
}

/**
 * Validates an untrusted project (file import / storage) and rebuilds it from
 * scratch through the sanitizing instantiate() path, so nothing unvalidated
 * reaches the renderer.
 */
export function parseDocument(json: string | unknown): StudioDocument {
  const raw = typeof json === "string" ? (JSON.parse(json) as unknown) : json;
  if (!raw || typeof raw !== "object") throw new StudioOpError("Invalid project file");
  const r = raw as Partial<StudioDocument>;
  if (r.version !== 1) throw new StudioOpError("Unsupported project version");
  if (!r.nodes || typeof r.nodes !== "object" || typeof r.rootId !== "string") throw new StudioOpError("Project is missing its node tree");
  const rawNodes = r.nodes as Record<string, StudioNode>;
  const root = rawNodes[r.rootId];
  if (!root || root.type !== "page") throw new StudioOpError("Project root must be a page");
  if (Object.keys(rawNodes).length > MAX_NODES) throw new StudioOpError("Project is too large");

  const seen = new Set<string>();
  const toNodeSpec = (id: string, depth: number): NodeSpec | null => {
    if (seen.has(id) || depth > MAX_DEPTH) return null;
    seen.add(id);
    const n = rawNodes[id];
    if (!n || typeof n !== "object" || !COMPONENTS[n.type]) return null;
    const spec: NodeSpec & { id?: string } = {
      id,
      type: n.type,
      name: typeof n.name === "string" ? n.name : undefined,
      props: n.props ?? {},
      styles: n.styles ?? {},
      animation: n.animation,
      responsiveHidden: n.responsiveHidden,
      attributes: n.attributes,
      classes: n.classes,
      cssVars: n.cssVars,
      iconStyle: n.iconStyle,
      children: Array.isArray(n.children)
        ? n.children
            .map((c) => (typeof c === "string" ? toNodeSpec(c, depth + 1) : null))
            .filter((c): c is NodeSpec => !!c && canAccept(n.type, c.type))
        : [],
    };
    (spec as NodeSpec & { hidden?: boolean; locked?: boolean }).hidden = !!n.hidden;
    (spec as NodeSpec & { hidden?: boolean; locked?: boolean }).locked = !!n.locked;
    return spec;
  };

  const fresh = createDocument(typeof r.name === "string" && r.name.trim() ? r.name.trim().slice(0, 80) : "Imported site");
  let doc: StudioDocument = { ...fresh, id: typeof r.id === "string" && /^[\w-]{1,64}$/.test(r.id) ? r.id : fresh.id };
  if (ID_RE.test(r.rootId)) {
    const rootNode = { ...doc.nodes[doc.rootId]!, id: r.rootId };
    doc = { ...doc, rootId: r.rootId, nodes: { [r.rootId]: rootNode } };
  }
  doc = replaceStyles(doc, doc.rootId, root.styles ?? {});
  const rootSpecChildren = (Array.isArray(root.children) ? root.children : [])
    .map((c) => toNodeSpec(c, 1))
    .filter((c): c is NodeSpec => !!c);

  const applyFlags = (d: StudioDocument, id: string, spec: NodeSpec): StudioDocument => {
    const flags = spec as NodeSpec & { hidden?: boolean; locked?: boolean };
    let next = d;
    if (flags.hidden || flags.locked) next = updateNode(next, id, { hidden: flags.hidden, locked: false });
    const node = next.nodes[id]!;
    node.children.forEach((childId, i) => {
      const childSpec = spec.children?.filter((c) => canAccept(spec.type, c.type))[i];
      if (childSpec) next = applyFlags(next, childId, childSpec);
    });
    if (flags.locked) next = updateNode(next, id, { locked: true });
    return next;
  };

  for (const spec of rootSpecChildren) {
    if (!canAccept("page", spec.type)) continue;
    const result = insertSpec(doc, spec, doc.rootId, undefined, { preserveIds: true });
    doc = applyFlags(result.doc, result.id, spec);
  }
  if (r.settings && typeof r.settings === "object") doc = updateSettings(doc, r.settings);
  if (r.externalComponents && typeof r.externalComponents === "object") {
    const ext: Record<string, ImportedComponentAsset> = {};
    for (const [k, v] of Object.entries(r.externalComponents).slice(0, 100)) {
      const clean = sanitizeImportedAsset(v);
      if (clean && clean.id === k) ext[k] = clean;
    }
    if (Object.keys(ext).length) doc = { ...doc, externalComponents: ext };
  }
  if (Array.isArray(r.tokens)) {
    const tokens = sanitizeTokenList(r.tokens);
    if (tokens.length) doc = { ...doc, tokens };
  }
  if (Array.isArray(r.customIcons)) {
    const customIcons: CustomIcon[] = sanitizeCustomIconList(r.customIcons);
    if (customIcons.length) doc = { ...doc, customIcons };
  }
  doc.createdAt = typeof r.createdAt === "number" ? r.createdAt : doc.createdAt;
  return doc;
}

/** Structural invariants check (used by tests and before saving). */
export function checkIntegrity(doc: StudioDocument): string[] {
  const problems: string[] = [];
  const root = doc.nodes[doc.rootId];
  if (!root) return ["missing root"];
  const reachable = new Set(collectSubtree(doc, doc.rootId));
  for (const [id, node] of Object.entries(doc.nodes)) {
    if (node.id !== id) problems.push(`${id}: id mismatch`);
    if (!reachable.has(id)) problems.push(`${id}: orphan`);
    for (const child of node.children) {
      if (doc.nodes[child]?.parent !== id) problems.push(`${child}: parent pointer mismatch`);
    }
    if (node.parent && !doc.nodes[node.parent]?.children.includes(id)) problems.push(`${id}: not listed by parent`);
  }
  return problems;
}
