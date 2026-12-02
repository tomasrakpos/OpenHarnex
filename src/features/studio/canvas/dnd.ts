// Harnex Studio — drag payloads and drop-target geometry for the canvas.

import { isDescendant, isLockedDeep } from "../engine/document";
import { canAccept } from "../engine/registry";
import type { NodeSpec, StudioDocument } from "../engine/types";

export type DragPayload = { kind: "spec"; spec: NodeSpec; label: string } | { kind: "move"; ids: string[] };

/** dataTransfer contents are not readable during dragover, so the payload lives here. */
let currentPayload: DragPayload | null = null;
export const DRAG_MIME = "application/x-harnex-studio";

export function setDragPayload(payload: DragPayload | null): void {
  currentPayload = payload;
}
export function getDragPayload(): DragPayload | null {
  return currentPayload;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DropTarget {
  parentId: string;
  index: number;
  /** Insertion line (null = drop into an empty container). */
  line: Rect | null;
  /** Outline of the receiving container. */
  container: Rect;
}

export function elementFor(idoc: Document, id: string): HTMLElement | null {
  return idoc.querySelector<HTMLElement>(`[data-hs-id="${CSS.escape(id)}"]`);
}

export function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  const win = el.ownerDocument.defaultView;
  const sx = win?.scrollX ?? 0;
  const sy = win?.scrollY ?? 0;
  return { x: r.left + sx, y: r.top + sy, w: r.width, h: r.height };
}

function axisOf(el: HTMLElement | null, childRects: Rect[]): "h" | "v" {
  if (!el) return "v";
  const cs = el.ownerDocument.defaultView?.getComputedStyle(el);
  if (!cs) return "v";
  if (cs.display.includes("flex")) return cs.flexDirection.startsWith("row") ? "h" : "v";
  if (cs.display.includes("grid") && childRects.length >= 2) {
    return Math.abs(childRects[0]!.y - childRects[1]!.y) < Math.min(childRects[0]!.h, childRects[1]!.h) / 2 ? "h" : "v";
  }
  return "v";
}

function payloadTypes(doc: StudioDocument, payload: DragPayload): string[] {
  if (payload.kind === "spec") return [payload.spec.type];
  return payload.ids.map((id) => doc.nodes[id]?.type).filter((t): t is string => !!t);
}

function visibleChildRects(doc: StudioDocument, idoc: Document, parentId: string): { id: string; rect: Rect }[] {
  const out: { id: string; rect: Rect }[] = [];
  for (const child of doc.nodes[parentId]?.children ?? []) {
    const el = elementFor(idoc, child);
    if (!el) continue;
    const rect = rectOf(el);
    if (rect.w === 0 && rect.h === 0) continue;
    out.push({ id: child, rect });
  }
  return out;
}

function insideTarget(doc: StudioDocument, idoc: Document, parentId: string, x: number, y: number): DropTarget | null {
  const parentEl = elementFor(idoc, parentId);
  if (!parentEl) return null;
  const container = rectOf(parentEl);
  const children = visibleChildRects(doc, idoc, parentId);
  const allChildren = doc.nodes[parentId]!.children;
  if (!children.length) return { parentId, index: allChildren.length, line: null, container };
  const rects = children.map((c) => c.rect);
  const axis = axisOf(parentEl, rects);
  let visibleIndex = children.length;
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i]!;
    const before = axis === "v" ? y < r.y + r.h / 2 : y < r.y || (y <= r.y + r.h && x < r.x + r.w / 2);
    if (before) {
      visibleIndex = i;
      break;
    }
  }
  const index = visibleIndex < children.length ? allChildren.indexOf(children[visibleIndex]!.id) : allChildren.length;
  const ref = rects[Math.min(visibleIndex, rects.length - 1)]!;
  const atEnd = visibleIndex >= rects.length;
  const line: Rect =
    axis === "v"
      ? { x: ref.x, y: (atEnd ? ref.y + ref.h : ref.y) - 1, w: ref.w, h: 2 }
      : { x: (atEnd ? ref.x + ref.w : ref.x) - 1, y: ref.y, w: 2, h: ref.h };
  return { parentId, index, line, container };
}

/**
 * Finds where a drop at (x, y) would land, starting from the element under the
 * pointer and walking up until a container accepts every dragged type.
 */
export function computeDrop(
  doc: StudioDocument,
  idoc: Document,
  startId: string | null,
  x: number,
  y: number,
  payload: DragPayload,
): DropTarget | null {
  const types = payloadTypes(doc, payload);
  if (!types.length) return null;
  const moving = payload.kind === "move" ? payload.ids : [];
  const accepts = (pid: string | null): pid is string => {
    if (!pid) return false;
    const parent = doc.nodes[pid];
    if (!parent) return false;
    if (moving.some((m) => m === pid || isDescendant(doc, pid, m))) return false;
    if (isLockedDeep(doc, pid)) return false;
    return types.every((t) => canAccept(parent.type, t));
  };

  let id: string | null = startId && doc.nodes[startId] ? startId : doc.rootId;
  let guard = 0;
  while (id && guard++ < 60) {
    const node: StudioDocument["nodes"][string] = doc.nodes[id]!;
    const el = elementFor(idoc, id);
    const rect = el ? rectOf(el) : null;
    const parentId = node.parent;
    if (accepts(id) && rect) {
      // Near the edge of a nested container → insert as a sibling instead.
      let nearEdge = false;
      if (parentId && accepts(parentId) && id !== doc.rootId) {
        const parentEl = elementFor(idoc, parentId);
        const axis = axisOf(parentEl, visibleChildRects(doc, idoc, parentId).map((c) => c.rect));
        const edge = Math.min(14, (axis === "v" ? rect.h : rect.w) * 0.2);
        nearEdge = axis === "v" ? y < rect.y + edge || y > rect.y + rect.h - edge : x < rect.x + edge || x > rect.x + rect.w - edge;
      }
      if (!nearEdge) return insideTarget(doc, idoc, id, x, y);
    }
    if (parentId && accepts(parentId) && rect) {
      const parentEl = elementFor(idoc, parentId);
      const siblings = visibleChildRects(doc, idoc, parentId);
      const axis = axisOf(parentEl, siblings.map((c) => c.rect));
      const after = axis === "v" ? y > rect.y + rect.h / 2 : x > rect.x + rect.w / 2;
      const index = doc.nodes[parentId]!.children.indexOf(id) + (after ? 1 : 0);
      const line: Rect =
        axis === "v"
          ? { x: rect.x, y: (after ? rect.y + rect.h : rect.y) - 1, w: rect.w, h: 2 }
          : { x: (after ? rect.x + rect.w : rect.x) - 1, y: rect.y, w: 2, h: rect.h };
      return { parentId, index, line, container: parentEl ? rectOf(parentEl) : rect };
    }
    id = parentId;
  }
  return null;
}
