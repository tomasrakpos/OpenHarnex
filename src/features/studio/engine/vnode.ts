// Neutral element description produced by component definitions and consumed
// by both renderers (React canvas and the static HTML exporter), so the canvas
// and the exported site are generated from exactly the same structure.

export interface VSlot {
  slot: true;
}

export interface VRawHtml {
  /** Already-sanitized HTML (custom HTML component only). */
  html: string;
}

export type VChild = VNode | string | VSlot | VRawHtml;

export interface VNode {
  tag: string;
  attrs: Record<string, string | boolean>;
  children: VChild[];
  /** Marks the element whose text is edited on double-click (canvas only). */
  textProp?: string;
}

export function h(tag: string, attrs: Record<string, string | boolean> = {}, children: VChild[] = []): VNode {
  return { tag, attrs, children };
}

export const SLOT: VSlot = { slot: true };

export function isSlot(child: VChild): child is VSlot {
  return typeof child === "object" && child !== null && "slot" in child;
}

export function isRaw(child: VChild): child is VRawHtml {
  return typeof child === "object" && child !== null && "html" in child;
}

export const VOID_TAGS = new Set(["img", "hr", "br", "input", "source", "meta", "link"]);
