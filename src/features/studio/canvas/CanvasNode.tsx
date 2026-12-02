// React renderer for the canvas: turns the neutral VNode from each component
// definition into React elements inside the isolated iframe document.

import * as React from "react";
import { getDef, type RenderContext } from "../engine/registry";
import { nodeClass } from "../engine/render";
import type { StudioDocument } from "../engine/types";
import { isRaw, isSlot, VOID_TAGS, type VChild, type VNode } from "../engine/vnode";
import { useStudioStore } from "../state/store";

const ATTR_MAP: Record<string, string> = {
  class: "className",
  for: "htmlFor",
  tabindex: "tabIndex",
  readonly: "readOnly",
  autoplay: "autoPlay",
  playsinline: "playsInline",
  allowfullscreen: "allowFullScreen",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
  maxlength: "maxLength",
  srcset: "srcSet",
};

function styleObject(css: string): React.CSSProperties {
  const out: Record<string, string> = {};
  for (const part of css.split(";")) {
    const [k, v] = part.split(":");
    if (!k || !v) continue;
    out[k.trim().replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = v.trim();
  }
  return out as React.CSSProperties;
}

function toReactProps(attrs: Record<string, string | boolean>): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false || /^on/i.test(name)) continue;
    if (name === "style" && typeof value === "string") {
      props.style = styleObject(value);
      continue;
    }
    props[ATTR_MAP[name] ?? name] = value === true ? true : value;
  }
  return props;
}

const pickDoc = (s: ReturnType<typeof useStudioStore.getState>): StudioDocument =>
  s.aiDraft ? (s.aiDraft.showBefore ? s.aiDraft.before : s.aiDraft.after) : s.doc;

export const CanvasRenderContext = React.createContext<RenderContext>({ mode: "canvas", sanitizeHtml: (h) => h });

function renderChildren(children: VChild[], slot: React.ReactNode, keyPrefix: string): React.ReactNode[] {
  return children.map((child, i) => {
    if (typeof child === "string") return child;
    if (isSlot(child)) return <React.Fragment key={`${keyPrefix}-slot`}>{slot}</React.Fragment>;
    if (isRaw(child)) return <span key={`${keyPrefix}-raw-${i}`} dangerouslySetInnerHTML={{ __html: child.html }} />;
    return renderVNode(child, slot, `${keyPrefix}-${i}`);
  });
}

function renderVNode(vnode: VNode, slot: React.ReactNode, key: string, extra?: Record<string, unknown>): React.ReactElement {
  const props: Record<string, unknown> = { ...toReactProps(vnode.attrs), ...(extra ?? {}), key };
  if (VOID_TAGS.has(vnode.tag)) return React.createElement(vnode.tag, props);
  const onlyRaw = vnode.children.length === 1 && isRaw(vnode.children[0]!);
  if (onlyRaw) {
    props.dangerouslySetInnerHTML = { __html: (vnode.children[0] as { html: string }).html };
    return React.createElement(vnode.tag, props);
  }
  return React.createElement(vnode.tag, props, ...renderChildren(vnode.children, slot, key));
}

const STATE_ATTR: Record<string, string> = {
  hover: "hover",
  active: "active",
  focus: "focus",
  focusVisible: "focus-visible",
  disabled: "disabled",
};

export const CanvasNode = React.memo(function CanvasNode({ id }: { id: string }) {
  const node = useStudioStore((s) => pickDoc(s).nodes[id]);
  const forcedState = useStudioStore((s) => (s.editState !== "default" && s.selection.includes(id) ? s.editState : null));
  const editing = useStudioStore((s) => s.editingTextId === id);
  const hasVisibleChildren = useStudioStore((s) => {
    const doc = pickDoc(s);
    const n = doc.nodes[id];
    return !!n && n.children.some((c) => !doc.nodes[c]?.hidden);
  });
  const ctx = React.useContext(CanvasRenderContext);
  const [generation, setGeneration] = React.useState(0);
  const wasEditing = React.useRef(false);
  React.useEffect(() => {
    // contentEditable mutates the DOM React rendered; remount after editing.
    if (wasEditing.current && !editing) setGeneration((g) => g + 1);
    wasEditing.current = editing;
  }, [editing]);

  const vnode = React.useMemo(() => {
    if (!node) return null;
    const def = getDef(node.type);
    return def ? def.render(node, ctx) : null;
  }, [node, ctx]);

  if (!node || node.hidden || !vnode) return null;
  const def = getDef(node.type);
  const slot = node.children.map((child) => <CanvasNode key={child} id={child} />);
  const classes = [nodeClass(node.id), typeof vnode.attrs.class === "string" ? vnode.attrs.class : "", ...(node.classes ?? [])]
    .filter(Boolean)
    .join(" ");
  const extra: Record<string, unknown> = {
    ...(node.attributes ?? {}),
    className: classes,
    "data-hs-id": node.id,
  };
  if (forcedState) extra["data-hs-state"] = STATE_ATTR[forcedState];
  if (def?.container && !hasVisibleChildren) extra["data-hs-empty"] = node.type === "page" ? "page" : "1";
  if (node.locked) extra["data-hs-locked"] = "1";
  if (editing && vnode.textProp) {
    extra.contentEditable = "plaintext-only";
    extra.suppressContentEditableWarning = true;
    extra["data-hs-editing"] = "1";
  }
  return renderVNode(vnode, slot, `${node.id}-${generation}`, extra);
});
