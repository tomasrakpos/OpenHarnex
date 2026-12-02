// Harnex Studio — structured AI element editing.
//
// The model never returns HTML or a whole page. It returns a JSON patch of
// typed operations; every operation is validated against an explicit scope
// (the selected nodes and their descendants) and applied through the same
// sanitizing engine functions the UI uses.

import {
  collectSubtree,
  insertSpec,
  moveNodes,
  removeNodes,
  sanitizeAnimation,
  setProps,
  setStyles,
  StudioOpError,
  toSpec,
  updateNode,
  validateSpec,
} from "./document";
import { COMPONENTS, TOKENS } from "./registry";
import { ALLOWED_CSS_PROPERTIES } from "./sanitize";
import { BREAKPOINTS, STYLE_STATES, type Breakpoint, type NodeSpec, type StudioDocument, type StyleState } from "./types";

export const MAX_AI_OPERATIONS = 120;

export type AiOperation =
  | { op: "setStyles"; id: string; breakpoint?: Breakpoint; state?: StyleState; styles: Record<string, string | null> }
  | { op: "setProps"; id: string; props: Record<string, unknown> }
  | { op: "setAnimation"; id: string; animation: unknown }
  | { op: "rename"; id: string; name: string }
  | { op: "setResponsiveHidden"; id: string; breakpoint: Breakpoint; hidden: boolean }
  | { op: "insert"; parentId: string; index?: number; node: NodeSpec }
  | { op: "remove"; id: string }
  | { op: "move"; id: string; parentId: string; index: number };

export interface AiPatch {
  summary: string;
  operations: AiOperation[];
}

export interface AiScope {
  /** Nodes the user selected (patch roots). */
  rootIds: string[];
  /** Allow structural changes (insert/remove/move) inside the scope. */
  allowStructure: boolean;
}

/** Context object sent to the model (no secrets, no unrelated page content). */
export function buildAiContext(doc: StudioDocument, scope: AiScope, breakpoint: Breakpoint) {
  const selection = scope.rootIds
    .map((id) => {
      const node = doc.nodes[id];
      if (!node) return null;
      const parent = node.parent ? doc.nodes[node.parent] : null;
      return {
        id,
        type: node.type,
        parent: parent ? { id: parent.id, type: parent.type } : null,
        subtree: specWithIds(doc, id, 0),
      };
    })
    .filter(Boolean);
  return {
    breakpoint,
    breakpoints: { tablet: `max-width ${doc.settings.tabletMax}px`, mobile: `max-width ${doc.settings.mobileMax}px` },
    designTokens: TOKENS,
    allowStructure: scope.allowStructure,
    components: Object.values(COMPONENTS)
      .filter((d) => d.type !== "page")
      .map((d) => ({ type: d.type, container: d.container, props: d.fields.map((f) => f.key) })),
    selection,
  };
}

interface SpecWithId extends NodeSpec {
  id: string;
  children?: SpecWithId[];
}

function specWithIds(doc: StudioDocument, id: string, depth: number): SpecWithId | null {
  const node = doc.nodes[id];
  if (!node || depth > 12) return null;
  const spec = toSpec(doc, id)!;
  return {
    id,
    type: spec.type,
    name: spec.name,
    props: spec.props,
    styles: spec.styles,
    ...(spec.animation ? { animation: spec.animation } : {}),
    ...(spec.responsiveHidden ? { responsiveHidden: spec.responsiveHidden } : {}),
    children: node.children.map((c) => specWithIds(doc, c, depth + 1)).filter((c): c is SpecWithId => !!c),
  };
}

export const STUDIO_AI_SYSTEM_PROMPT = `You are the element editor inside Harnex Studio, a visual website builder.
You receive a JSON context describing ONLY the user's selected element(s) and an instruction.
Return ONLY one JSON object (no prose, no markdown fences) with this exact shape:
{"summary": "<one short sentence>", "operations": [ ... ]}

Allowed operations:
- {"op":"setStyles","id":"<node id>","breakpoint":"base|tablet|mobile","state":"default|hover|active|focus|focusVisible|disabled","styles":{"<css-property>":"<value>" | null}}
- {"op":"setProps","id":"<node id>","props":{"<prop>": <string|number|boolean|[{"a":"","b":""}]>}}
- {"op":"setAnimation","id":"<node id>","animation":{"preset":"fade|slide-up|slide-down|slide-left|slide-right|scale|rotate|blur","trigger":"load|inView|hover|click","duration":600,"delay":0,"easing":"ease-out","iterations":1,"direction":"normal","distance":24,"stagger":0} | null}
- {"op":"rename","id":"<node id>","name":"<layer name>"}
- {"op":"setResponsiveHidden","id":"<node id>","breakpoint":"base|tablet|mobile","hidden":true}
- {"op":"insert","parentId":"<container id>","index":0,"node":{"type":"<component>","name":"","props":{},"styles":{"base":{"default":{}}},"children":[]}}   (only if allowStructure)
- {"op":"remove","id":"<node id>"}   (only if allowStructure)
- {"op":"move","id":"<node id>","parentId":"<container id>","index":0}   (only if allowStructure)

Rules:
- Only touch ids that appear in the context selection (or nodes you insert inside it). Never edit anything else.
- Never recreate the page or the selection; make the minimal changes that satisfy the instruction.
- Styles use kebab-case CSS properties and plain values (no "!important", no ";", no url() except https images).
- "breakpoint":"base" is desktop and cascades down; use tablet/mobile only for responsive overrides.
- Respect the provided designTokens (colors, radius, font) unless the user asks otherwise.
- Use only component types listed in "components"; only containers may have children.`;

/** Extracts the first JSON object from a model reply (tolerates code fences / prose). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1]! : text;
  const start = candidate.indexOf("{");
  if (start < 0) throw new StudioOpError("The model did not return JSON");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return JSON.parse(candidate.slice(start, i + 1));
    }
  }
  throw new StudioOpError("The model returned incomplete JSON");
}

/** Shape validation (does not touch the document). */
export function parseAiPatch(raw: unknown): AiPatch {
  if (!raw || typeof raw !== "object") throw new StudioOpError("Patch must be an object");
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.operations)) throw new StudioOpError("Patch is missing operations");
  if (r.operations.length === 0) throw new StudioOpError("The model proposed no changes");
  if (r.operations.length > MAX_AI_OPERATIONS) throw new StudioOpError("Patch has too many operations");
  const ops: AiOperation[] = r.operations.map((value, i) => {
    if (!value || typeof value !== "object") throw new StudioOpError(`Operation ${i + 1} is invalid`);
    const o = value as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    switch (o.op) {
      case "setStyles": {
        const breakpoint = (o.breakpoint ?? "base") as Breakpoint;
        const state = (o.state ?? "default") as StyleState;
        if (!BREAKPOINTS.includes(breakpoint)) throw new StudioOpError(`Operation ${i + 1}: bad breakpoint`);
        if (!STYLE_STATES.includes(state)) throw new StudioOpError(`Operation ${i + 1}: bad state`);
        if (!o.styles || typeof o.styles !== "object") throw new StudioOpError(`Operation ${i + 1}: styles missing`);
        const styles: Record<string, string | null> = {};
        for (const [k, v] of Object.entries(o.styles as Record<string, unknown>)) {
          const prop = k.trim().toLowerCase();
          if (!ALLOWED_CSS_PROPERTIES.has(prop)) continue;
          styles[prop] = v === null ? null : typeof v === "string" || typeof v === "number" ? String(v) : null;
        }
        return { op: "setStyles", id, breakpoint, state, styles };
      }
      case "setProps":
        if (!o.props || typeof o.props !== "object") throw new StudioOpError(`Operation ${i + 1}: props missing`);
        return { op: "setProps", id, props: o.props as Record<string, unknown> };
      case "setAnimation":
        return { op: "setAnimation", id, animation: o.animation ?? null };
      case "rename":
        return { op: "rename", id, name: String(o.name ?? "") };
      case "setResponsiveHidden": {
        const breakpoint = o.breakpoint as Breakpoint;
        if (!BREAKPOINTS.includes(breakpoint)) throw new StudioOpError(`Operation ${i + 1}: bad breakpoint`);
        return { op: "setResponsiveHidden", id, breakpoint, hidden: !!o.hidden };
      }
      case "insert": {
        const errors = validateSpec(o.node);
        if (errors.length) throw new StudioOpError(`Operation ${i + 1}: ${errors[0]}`);
        return { op: "insert", parentId: String(o.parentId ?? ""), index: typeof o.index === "number" ? o.index : undefined, node: o.node as NodeSpec };
      }
      case "remove":
        return { op: "remove", id };
      case "move":
        return { op: "move", id, parentId: String(o.parentId ?? ""), index: Number(o.index) || 0 };
      default:
        throw new StudioOpError(`Operation ${i + 1}: unsupported "${String(o.op)}"`);
    }
  });
  return { summary: typeof r.summary === "string" ? r.summary.slice(0, 300) : "", operations: ops };
}

/**
 * Applies a patch to a copy of the document. Throws on the first operation that
 * violates the scope or the engine rules — partial patches are never applied.
 */
export function applyAiPatch(doc: StudioDocument, patch: AiPatch, scope: AiScope): { doc: StudioDocument; touched: string[] } {
  const allowed = new Set<string>();
  for (const root of scope.rootIds) for (const id of collectSubtree(doc, root)) allowed.add(id);
  const touched = new Set<string>();
  let next = doc;
  const requireScope = (id: string, i: number) => {
    if (!allowed.has(id) || !next.nodes[id]) throw new StudioOpError(`Operation ${i + 1} targets an element outside the selection`);
  };
  const requireStructure = (i: number) => {
    if (!scope.allowStructure) throw new StudioOpError(`Operation ${i + 1} changes structure, which was not allowed`);
  };
  patch.operations.forEach((op, i) => {
    switch (op.op) {
      case "setStyles":
        requireScope(op.id, i);
        next = setStyles(next, [op.id], op.breakpoint ?? "base", op.state ?? "default", op.styles);
        touched.add(op.id);
        break;
      case "setProps": {
        requireScope(op.id, i);
        const def = COMPONENTS[next.nodes[op.id]!.type];
        const keys = new Set(def?.fields.map((f) => f.key) ?? []);
        const props = Object.fromEntries(Object.entries(op.props).filter(([k]) => keys.has(k)));
        next = setProps(next, op.id, props);
        touched.add(op.id);
        break;
      }
      case "setAnimation":
        requireScope(op.id, i);
        next = updateNode(next, op.id, { animation: op.animation ? sanitizeAnimation(op.animation) : undefined });
        touched.add(op.id);
        break;
      case "rename":
        requireScope(op.id, i);
        next = updateNode(next, op.id, { name: op.name });
        touched.add(op.id);
        break;
      case "setResponsiveHidden": {
        requireScope(op.id, i);
        const current = { ...(next.nodes[op.id]!.responsiveHidden ?? {}) };
        if (op.hidden) current[op.breakpoint] = true;
        else delete current[op.breakpoint];
        next = updateNode(next, op.id, { responsiveHidden: Object.keys(current).length ? current : undefined });
        touched.add(op.id);
        break;
      }
      case "insert": {
        requireStructure(i);
        requireScope(op.parentId, i);
        const result = insertSpec(next, op.node, op.parentId, op.index);
        next = result.doc;
        for (const id of collectSubtree(next, result.id)) allowed.add(id);
        touched.add(result.id);
        break;
      }
      case "remove":
        requireStructure(i);
        requireScope(op.id, i);
        if (scope.rootIds.includes(op.id) && scope.rootIds.length === 1 && !next.nodes[op.id]?.parent) {
          throw new StudioOpError("Cannot remove the page");
        }
        next = removeNodes(next, [op.id]);
        break;
      case "move":
        requireStructure(i);
        requireScope(op.id, i);
        requireScope(op.parentId, i);
        next = moveNodes(next, [op.id], op.parentId, op.index);
        touched.add(op.id);
        break;
    }
  });
  return { doc: next, touched: [...touched].filter((id) => next.nodes[id]) };
}
