// Harnex Studio — component registry.
//
// Each definition declares: library metadata, nesting rules, default subtree,
// inspector content fields, and a renderer that returns a neutral VNode.

import { STUDIO_ICONS } from "./icons";
import { escapeHtml, sanitizeElementId, sanitizeHref, sanitizeMediaSrc } from "./sanitize";
import type { NodeSpec, StudioNode } from "./types";
import { h, SLOT, type VChild, type VNode } from "./vnode";

export type ComponentCategory = "layout" | "basic" | "forms" | "data" | "interactive" | "advanced" | "media" | "custom";

export type FieldKind = "text" | "textarea" | "url" | "media" | "select" | "number" | "boolean" | "icon" | "items";

export interface FieldDef {
  key: string;
  label: string;
  kind: FieldKind;
  options?: { value: string; label: string }[];
  /** For `items`: names of the two columns. */
  columns?: [string, string];
  placeholder?: string;
}

export interface RenderContext {
  mode: "canvas" | "export";
  /** Sanitizes custom HTML (DOMPurify in the browser). */
  sanitizeHtml: (html: string) => string;
}

export interface ComponentDef {
  type: string;
  label: string;
  category: ComponentCategory;
  /** lucide-react icon name used by the library UI. */
  icon: string;
  description: string;
  container: boolean;
  /** Optional extra nesting constraint for children. */
  accepts?: (childType: string) => boolean;
  /** Restrict where this component may be dropped. */
  allowedParents?: string[];
  fields: FieldDef[];
  defaults: () => NodeSpec;
  render: (node: StudioNode, ctx: RenderContext) => VNode;
  /** Prop edited inline on double-click. */
  textProp?: string;
}

/** A library entry that inserts a prebuilt subtree of primitives. */
export interface TemplateDef {
  id: string;
  label: string;
  category: ComponentCategory;
  icon: string;
  description: string;
  build: () => NodeSpec;
}

// ---------------------------------------------------------------------------
// Design tokens inherited from the OpenHarnex design system (src/index.css)
// ---------------------------------------------------------------------------
export const TOKENS = {
  primary: "#5a45f2",
  primarySoft: "rgba(90, 69, 242, 0.09)",
  accent: "#0e9bab",
  foreground: "#0b1020",
  foregroundSoft: "#2a3147",
  muted: "#5c6478",
  faint: "#8b92a6",
  background: "#f6f7fb",
  surface1: "#ffffff",
  surface2: "#f2f4fa",
  border: "rgba(9, 12, 25, 0.1)",
  radius: "16px",
  radiusSm: "12px",
  font: "\"Inter Variable\", Inter, ui-sans-serif, system-ui, sans-serif",
  shadow: "0 8px 24px rgba(20, 28, 60, 0.12)",
  glass: "rgba(255, 255, 255, 0.62)",
  success: "#0f9d69",
} as const;

const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const num = (value: unknown, fallback: number): number => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export interface ItemRow {
  a: string;
  b: string;
}

export function readItems(value: unknown): ItemRow[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === "object")
    .slice(0, 30)
    .map((item) => ({ a: str(item.a).slice(0, 500), b: str(item.b).slice(0, 2000) }));
}

function baseAttrs(node: StudioNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  const elementId = sanitizeElementId(node.props.elementId);
  if (elementId) attrs.id = elementId;
  return attrs;
}

function iconSvg(name: string, size = 24): VNode {
  const geometry = STUDIO_ICONS[name] ?? STUDIO_ICONS.sparkles ?? [];
  return h(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    },
    geometry.map(([tag, attrs]) => h(tag, { ...attrs })),
  );
}

function youtubeId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return null;
    if (/(^|\.)youtube\.com$/.test(parsed.hostname)) return parsed.searchParams.get("v");
    if (parsed.hostname === "youtu.be") return parsed.pathname.slice(1) || null;
  } catch {
    return null;
  }
  return null;
}

const containerAttrs = (node: StudioNode, tag = "div"): VNode => h(tag, baseAttrs(node), [SLOT]);

const INLINE_ONLY = new Set(["button", "link"]);
const LEAF_FIELDS_ID: FieldDef = { key: "elementId", label: "Element ID", kind: "text", placeholder: "hero" };

// ---------------------------------------------------------------------------
// Component definitions
// ---------------------------------------------------------------------------
const defs: ComponentDef[] = [
  {
    type: "page",
    label: "Page",
    category: "layout",
    icon: "File",
    description: "Document root",
    container: true,
    fields: [],
    defaults: () => ({ type: "page" }),
    render: () => h("div", { class: "hs-page" }, [SLOT]),
  },
  {
    type: "section",
    label: "Section",
    category: "layout",
    icon: "RectangleHorizontal",
    description: "Full-width page band",
    container: true,
    allowedParents: ["page", "modal"],
    fields: [LEAF_FIELDS_ID, { key: "backgroundVideo", label: "Background video (https .mp4)", kind: "media" }],
    defaults: () => ({
      type: "section",
      styles: {
        base: {
          default: {
            position: "relative",
            padding: "72px 24px",
            display: "flex",
            "flex-direction": "column",
            "align-items": "center",
            gap: "24px",
          },
        },
        mobile: { default: { padding: "48px 16px" } },
      },
    }),
    render: (node) => {
      const video = sanitizeMediaSrc(node.props.backgroundVideo);
      const children: VChild[] = [];
      if (video) {
        children.push(
          h("video", {
            class: "hs-bg-video",
            src: video,
            autoplay: true,
            muted: true,
            loop: true,
            playsinline: true,
            "aria-hidden": "true",
          }),
        );
      }
      children.push(SLOT);
      return h("section", baseAttrs(node), children);
    },
  },
  {
    type: "container",
    label: "Container",
    category: "layout",
    icon: "Square",
    description: "Centered max-width wrapper",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "container",
      styles: {
        base: { default: { width: "100%", "max-width": "1120px", margin: "0 auto", padding: "16px" } },
      },
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "flex",
    label: "Flexbox",
    category: "layout",
    icon: "Columns3",
    description: "Horizontal flex row",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "flex",
      styles: {
        base: {
          default: { display: "flex", "flex-direction": "row", "align-items": "center", gap: "16px", padding: "8px", "flex-wrap": "wrap" },
        },
      },
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "grid",
    label: "Grid",
    category: "layout",
    icon: "LayoutGrid",
    description: "CSS grid",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "grid",
      styles: {
        base: { default: { display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "16px", width: "100%" } },
        tablet: { default: { "grid-template-columns": "repeat(2, minmax(0, 1fr))" } },
        mobile: { default: { "grid-template-columns": "minmax(0, 1fr)" } },
      },
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "columns",
    label: "Columns",
    category: "layout",
    icon: "Columns2",
    description: "Two equal columns",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "columns",
      styles: {
        base: { default: { display: "grid", "grid-template-columns": "1fr 1fr", gap: "24px", width: "100%" } },
        mobile: { default: { "grid-template-columns": "1fr" } },
      },
      children: [
        { type: "stack", name: "Column 1", styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "12px", "min-height": "80px" } } } },
        { type: "stack", name: "Column 2", styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "12px", "min-height": "80px" } } } },
      ],
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "stack",
    label: "Stack",
    category: "layout",
    icon: "Rows3",
    description: "Vertical flex column",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "stack",
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "12px", padding: "8px" } } },
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "spacer",
    label: "Spacer",
    category: "layout",
    icon: "MoveVertical",
    description: "Empty vertical space",
    container: false,
    fields: [],
    defaults: () => ({ type: "spacer", styles: { base: { default: { height: "48px", width: "100%" } } } }),
    render: (node) => h("div", { ...baseAttrs(node), "aria-hidden": "true" }),
  },
  // ---- basic -------------------------------------------------------------
  {
    type: "text",
    label: "Text",
    category: "basic",
    icon: "Type",
    description: "Inline text block",
    container: false,
    textProp: "text",
    fields: [{ key: "text", label: "Text", kind: "textarea" }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "text",
      props: { text: "Text block" },
      styles: { base: { default: { "font-size": "16px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node) => ({ ...h("div", baseAttrs(node), [str(node.props.text)]), textProp: "text" }),
  },
  {
    type: "heading",
    label: "Heading",
    category: "basic",
    icon: "Heading1",
    description: "H1–H6 title",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Text", kind: "textarea" },
      {
        key: "level",
        label: "Level",
        kind: "select",
        options: ["1", "2", "3", "4", "5", "6"].map((v) => ({ value: v, label: `H${v}` })),
      },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "heading",
      props: { text: "A clear, confident headline", level: "2" },
      styles: {
        base: {
          default: {
            "font-size": "40px",
            "font-weight": "700",
            "line-height": "1.15",
            "letter-spacing": "-0.02em",
            color: TOKENS.foreground,
            margin: "0",
          },
        },
        mobile: { default: { "font-size": "30px" } },
      },
    }),
    render: (node) => {
      const level = Math.min(6, Math.max(1, Math.round(num(node.props.level, 2))));
      return { ...h(`h${level}`, baseAttrs(node), [str(node.props.text)]), textProp: "text" };
    },
  },
  {
    type: "paragraph",
    label: "Paragraph",
    category: "basic",
    icon: "Pilcrow",
    description: "Body copy",
    container: false,
    textProp: "text",
    fields: [{ key: "text", label: "Text", kind: "textarea" }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "paragraph",
      props: { text: "Write a short paragraph that explains the value of this section in one or two sentences." },
      styles: { base: { default: { "font-size": "17px", "line-height": "1.6", color: TOKENS.muted, margin: "0", "max-width": "640px" } } },
    }),
    render: (node) => ({ ...h("p", baseAttrs(node), [str(node.props.text)]), textProp: "text" }),
  },
  {
    type: "button",
    label: "Button",
    category: "basic",
    icon: "RectangleEllipsis",
    description: "Call-to-action button",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Label", kind: "text" },
      { key: "href", label: "Link (optional)", kind: "url", placeholder: "https://…" },
      { key: "newTab", label: "Open in new tab", kind: "boolean" },
      { key: "disabled", label: "Disabled", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "button",
      props: { text: "Get started", href: "" },
      styles: {
        base: {
          default: {
            display: "inline-flex",
            "align-items": "center",
            "justify-content": "center",
            gap: "8px",
            padding: "12px 22px",
            "border-radius": "9999px",
            border: "0",
            "background-color": TOKENS.primary,
            color: "#ffffff",
            "font-size": "15px",
            "font-weight": "600",
            cursor: "pointer",
            "text-decoration": "none",
            transition: "transform 180ms ease, box-shadow 180ms ease, background-color 180ms ease",
            "box-shadow": "0 6px 18px rgba(90, 69, 242, 0.28)",
          },
          hover: { transform: "translateY(-1px) scale(1.02)", "box-shadow": "0 10px 26px rgba(90, 69, 242, 0.34)" },
          active: { transform: "scale(0.98)" },
          focusVisible: { outline: "3px solid rgba(90, 69, 242, 0.45)", "outline-offset": "2px" },
          disabled: { opacity: "0.5", cursor: "not-allowed" },
        },
      },
    }),
    render: (node, ctx) => {
      const href = str(node.props.href).trim();
      const attrs: Record<string, string | boolean> = { ...baseAttrs(node) };
      if (href) {
        attrs.href = sanitizeHref(href);
        if (node.props.newTab) {
          attrs.target = "_blank";
          attrs.rel = "noopener noreferrer";
        }
        if (node.props.disabled) attrs["aria-disabled"] = "true";
        return { ...h("a", attrs, [str(node.props.text)]), textProp: "text" };
      }
      attrs.type = "button";
      if (node.props.disabled) attrs.disabled = true;
      if (ctx.mode === "canvas") attrs.tabindex = "-1";
      return { ...h("button", attrs, [str(node.props.text)]), textProp: "text" };
    },
  },
  {
    type: "link",
    label: "Link",
    category: "basic",
    icon: "Link",
    description: "Text hyperlink",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Text", kind: "text" },
      { key: "href", label: "URL", kind: "url" },
      { key: "newTab", label: "Open in new tab", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "link",
      props: { text: "Learn more", href: "#" },
      styles: {
        base: {
          default: { color: TOKENS.primary, "font-weight": "500", "text-decoration": "none" },
          hover: { "text-decoration": "underline", "text-underline-offset": "4px" },
        },
      },
    }),
    render: (node) => {
      const attrs: Record<string, string | boolean> = { ...baseAttrs(node), href: sanitizeHref(node.props.href) };
      if (node.props.newTab) {
        attrs.target = "_blank";
        attrs.rel = "noopener noreferrer";
      }
      return { ...h("a", attrs, [str(node.props.text)]), textProp: "text" };
    },
  },
  {
    type: "image",
    label: "Image",
    category: "basic",
    icon: "Image",
    description: "Responsive image",
    container: false,
    fields: [
      { key: "src", label: "Image URL (https)", kind: "media" },
      { key: "alt", label: "Alt text", kind: "text" },
      { key: "lazy", label: "Lazy load", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "image",
      props: {
        src: "https://images.unsplash.com/photo-1498050108023-c5249f4df085?w=1200&q=80",
        alt: "Laptop on a desk",
        lazy: true,
      },
      styles: {
        base: { default: { width: "100%", "max-width": "640px", height: "auto", "border-radius": TOKENS.radius, display: "block", "object-fit": "cover" } },
      },
    }),
    render: (node) => {
      const src = sanitizeMediaSrc(node.props.src);
      return h("img", {
        ...baseAttrs(node),
        src: src || "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
        alt: str(node.props.alt),
        ...(node.props.lazy ? { loading: "lazy" } : {}),
        draggable: "false",
      });
    },
  },
  {
    type: "video",
    label: "Video",
    category: "media",
    icon: "Clapperboard",
    description: "MP4 or YouTube player",
    container: false,
    fields: [
      { key: "src", label: "Video URL (https .mp4 or YouTube)", kind: "media" },
      { key: "poster", label: "Poster image URL", kind: "media" },
      { key: "autoplay", label: "Autoplay (muted)", kind: "boolean" },
      { key: "loop", label: "Loop", kind: "boolean" },
      { key: "controls", label: "Show controls", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "video",
      props: { src: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", controls: true },
      styles: { base: { default: { width: "100%", "max-width": "720px", "aspect-ratio": "16 / 9", "border-radius": TOKENS.radius, overflow: "hidden", border: "0", display: "block" } } },
    }),
    render: (node, ctx) => {
      const raw = str(node.props.src).trim();
      const yt = youtubeId(raw);
      if (yt && /^[\w-]{6,20}$/.test(yt)) {
        return h("iframe", {
          ...baseAttrs(node),
          src: `https://www.youtube-nocookie.com/embed/${yt}`,
          title: "Video",
          allow: "accelerometer; encrypted-media; gyroscope; picture-in-picture",
          allowfullscreen: true,
          loading: "lazy",
          ...(ctx.mode === "canvas" ? { style: "pointer-events:none" } : {}),
        });
      }
      const src = sanitizeMediaSrc(raw);
      const poster = sanitizeMediaSrc(node.props.poster);
      return h("video", {
        ...baseAttrs(node),
        ...(src ? { src } : {}),
        ...(poster ? { poster } : {}),
        ...(node.props.controls !== false ? { controls: true } : {}),
        ...(node.props.autoplay ? { autoplay: true, muted: true, playsinline: true } : {}),
        ...(node.props.loop ? { loop: true } : {}),
      });
    },
  },
  {
    type: "icon",
    label: "Icon",
    category: "basic",
    icon: "Star",
    description: "Vector icon",
    container: false,
    fields: [
      { key: "icon", label: "Icon", kind: "icon" },
      { key: "size", label: "Size (px)", kind: "number" },
      { key: "label", label: "Accessible label", kind: "text" },
    ],
    defaults: () => ({
      type: "icon",
      props: { icon: "sparkles", size: 28 },
      styles: { base: { default: { color: TOKENS.primary, display: "inline-flex" } } },
    }),
    render: (node) => {
      const size = Math.min(256, Math.max(8, num(node.props.size, 24)));
      const label = str(node.props.label);
      return h("span", { ...baseAttrs(node), ...(label ? { role: "img", "aria-label": label } : {}) }, [
        iconSvg(str(node.props.icon, "sparkles"), size),
      ]);
    },
  },
  {
    type: "divider",
    label: "Divider",
    category: "basic",
    icon: "Minus",
    description: "Horizontal rule",
    container: false,
    fields: [],
    defaults: () => ({
      type: "divider",
      styles: { base: { default: { width: "100%", height: "1px", border: "0", "background-color": TOKENS.border, margin: "16px 0" } } },
    }),
    render: (node) => h("hr", baseAttrs(node)),
  },
  // ---- interactive ---------------------------------------------------------
  {
    type: "dropdown",
    label: "Dropdown",
    category: "interactive",
    icon: "ChevronDown",
    description: "Disclosure menu",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "items", label: "Menu items", kind: "items", columns: ["Label", "URL"] },
    ],
    defaults: () => ({
      type: "dropdown",
      props: { label: "Products", items: [{ a: "Studio", b: "#" }, { a: "Models", b: "#" }, { a: "Pricing", b: "#" }] },
      styles: { base: { default: { position: "relative", display: "inline-block" } } },
    }),
    render: (node) =>
      h("details", { ...baseAttrs(node), class: "hs-dropdown" }, [
        h("summary", {}, [str(node.props.label, "Menu")]),
        h(
          "div",
          { class: "hs-dropdown-menu" },
          readItems(node.props.items).map((item) => h("a", { href: sanitizeHref(item.b) }, [item.a])),
        ),
      ]),
  },
  {
    type: "modal",
    label: "Modal",
    category: "interactive",
    icon: "PanelTop",
    description: "Dialog opened by a button",
    container: true,
    fields: [
      { key: "trigger", label: "Trigger label", kind: "text" },
      { key: "closeLabel", label: "Close label", kind: "text" },
    ],
    defaults: (): NodeSpec => ({
      type: "modal",
      props: { trigger: "Open dialog", closeLabel: "Close" },
      children: [
        { type: "heading", props: { text: "Dialog title", level: "3" }, styles: { base: { default: { "font-size": "22px", "font-weight": "700", margin: "0", color: TOKENS.foreground } } } },
        { type: "paragraph", props: { text: "Dialog content goes here." }, styles: { base: { default: { color: TOKENS.muted, margin: "0" } } } },
      ],
    }),
    render: (node, ctx) =>
      h("div", { ...baseAttrs(node), class: "hs-modal-wrap" }, [
        h("button", { type: "button", class: "hs-modal-trigger", "data-hs-modal-open": "1", ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }, [
          str(node.props.trigger, "Open"),
        ]),
        h("dialog", { class: "hs-modal", ...(ctx.mode === "canvas" ? { open: true, "data-hs-canvas": "1" } : {}) }, [
          h("div", { class: "hs-modal-body" }, [SLOT]),
          h("button", { type: "button", class: "hs-modal-close", "data-hs-modal-close": "1" }, [str(node.props.closeLabel, "Close")]),
        ]),
      ]),
  },
  {
    type: "accordion",
    label: "Accordion",
    category: "interactive",
    icon: "ListCollapse",
    description: "Expandable FAQ items",
    container: false,
    fields: [{ key: "items", label: "Items", kind: "items", columns: ["Question", "Answer"] }],
    defaults: () => ({
      type: "accordion",
      props: {
        items: [
          { a: "What is Harnex Studio?", b: "A visual website builder built into OpenHarnex." },
          { a: "Can I export my site?", b: "Yes — HTML, CSS, JS and the project JSON." },
          { a: "Does AI edit only what I select?", b: "Yes. Changes are validated and scoped to your selection." },
        ],
      },
      styles: { base: { default: { width: "100%", "max-width": "720px", display: "flex", "flex-direction": "column", gap: "8px" } } },
    }),
    render: (node) =>
      h(
        "div",
        { ...baseAttrs(node), class: "hs-accordion" },
        readItems(node.props.items).map((item, index) =>
          h("details", index === 0 ? { open: true } : {}, [h("summary", {}, [item.a]), h("div", { class: "hs-accordion-body" }, [item.b])]),
        ),
      ),
  },
  {
    type: "tabs",
    label: "Tabs",
    category: "interactive",
    icon: "PanelsTopLeft",
    description: "Tabbed panels",
    container: false,
    fields: [
      { key: "items", label: "Tabs", kind: "items", columns: ["Tab", "Content"] },
      { key: "active", label: "Tab shown in editor", kind: "number" },
    ],
    defaults: () => ({
      type: "tabs",
      props: {
        active: 0,
        items: [
          { a: "Design", b: "Arrange sections visually with precise control." },
          { a: "Animate", b: "Add scroll, hover and click animations." },
          { a: "Export", b: "Download clean HTML, CSS and JS." },
        ],
      },
      styles: { base: { default: { width: "100%", "max-width": "720px" } } },
    }),
    render: (node) => {
      const items = readItems(node.props.items);
      const active = Math.min(Math.max(0, Math.round(num(node.props.active, 0))), Math.max(0, items.length - 1));
      return h("div", { ...baseAttrs(node), class: "hs-tabs", "data-hs-tabs": "1" }, [
        h(
          "div",
          { class: "hs-tabs-list", role: "tablist" },
          items.map((item, index) =>
            h("button", { type: "button", role: "tab", "data-hs-tab": String(index), "aria-selected": index === active ? "true" : "false" }, [item.a]),
          ),
        ),
        ...items.map((item, index) =>
          h("div", { class: "hs-tab-panel", role: "tabpanel", "data-hs-panel": String(index), ...(index === active ? {} : { hidden: true }) }, [item.b]),
        ),
      ]);
    },
  },
  {
    type: "tooltip",
    label: "Tooltip",
    category: "interactive",
    icon: "MessageSquareText",
    description: "Text with hover hint",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Text", kind: "text" },
      { key: "tip", label: "Tooltip", kind: "text" },
    ],
    defaults: () => ({
      type: "tooltip",
      props: { text: "Hover me", tip: "Helpful hint" },
      styles: { base: { default: { color: TOKENS.foreground, "text-decoration": "underline dotted", "text-underline-offset": "4px" } } },
    }),
    render: (node) => ({
      ...h("span", { ...baseAttrs(node), class: "hs-tooltip", "data-tip": str(node.props.tip), tabindex: "0" }, [str(node.props.text)]),
      textProp: "text",
    }),
  },
  {
    type: "navigation",
    label: "Navigation",
    category: "interactive",
    icon: "Menu",
    description: "Brand + links bar",
    container: false,
    fields: [
      { key: "brand", label: "Brand", kind: "text" },
      { key: "items", label: "Links", kind: "items", columns: ["Label", "URL"] },
      { key: "cta", label: "Button label", kind: "text" },
      { key: "ctaHref", label: "Button URL", kind: "url" },
    ],
    defaults: () => ({
      type: "navigation",
      props: {
        brand: "Harnex",
        items: [{ a: "Features", b: "#features" }, { a: "Pricing", b: "#pricing" }, { a: "FAQ", b: "#faq" }],
        cta: "Sign up",
        ctaHref: "#",
      },
      styles: {
        base: {
          default: {
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            gap: "16px",
            width: "100%",
            padding: "14px 24px",
            "background-color": TOKENS.glass,
            "backdrop-filter": "blur(14px) saturate(140%)",
            "border-bottom": `1px solid ${TOKENS.border}`,
            position: "sticky",
            top: "0",
            "z-index": "20",
          },
        },
      },
    }),
    render: (node) =>
      h("nav", { ...baseAttrs(node), class: "hs-nav" }, [
        h("a", { class: "hs-nav-brand", href: "#" }, [str(node.props.brand, "Brand")]),
        h(
          "div",
          { class: "hs-nav-links" },
          readItems(node.props.items).map((item) => h("a", { href: sanitizeHref(item.b) }, [item.a])),
        ),
        ...(str(node.props.cta) ? [h("a", { class: "hs-nav-cta", href: sanitizeHref(node.props.ctaHref) }, [str(node.props.cta)])] : []),
      ]),
  },
  {
    type: "form",
    label: "Form",
    category: "forms",
    icon: "ClipboardList",
    description: "Form container",
    container: true,
    accepts: (child) => child !== "form" && child !== "section",
    fields: [
      { key: "action", label: "Submit URL (https, optional)", kind: "url" },
      { key: "success", label: "Success message", kind: "text" },
    ],
    defaults: () => ({
      type: "form",
      props: { success: "Thanks — we'll be in touch." },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "12px", width: "100%", "max-width": "420px" } } },
      children: [
        { type: "input", props: { label: "Email", inputType: "email", placeholder: "you@example.com", name: "email" } },
        { type: "button", props: { text: "Subscribe" } },
      ],
    }),
    render: (node) => {
      const action = str(node.props.action).trim();
      const safe = action ? sanitizeHref(action) : "";
      return h(
        "form",
        {
          ...baseAttrs(node),
          "data-hs-form": "1",
          "data-hs-success": str(node.props.success),
          ...(safe.startsWith("https://") ? { action: safe, method: "post" } : {}),
        },
        [SLOT],
      );
    },
  },
  {
    type: "input",
    label: "Input",
    category: "forms",
    icon: "TextCursorInput",
    description: "Labeled form field",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "name", label: "Field name", kind: "text" },
      {
        key: "inputType",
        label: "Type",
        kind: "select",
        options: ["text", "email", "tel", "number", "password", "url", "textarea"].map((v) => ({ value: v, label: v })),
      },
      { key: "placeholder", label: "Placeholder", kind: "text" },
      { key: "required", label: "Required", kind: "boolean" },
    ],
    defaults: () => ({
      type: "input",
      props: { label: "Name", inputType: "text", placeholder: "Jane Doe", name: "name" },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "6px", width: "100%", "font-size": "14px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node, ctx) => {
      const type = str(node.props.inputType, "text");
      const name = str(node.props.name).replace(/[^\w-]/g, "").slice(0, 40) || node.id.slice(0, 8);
      const fieldAttrs: Record<string, string | boolean> = {
        name,
        placeholder: str(node.props.placeholder),
        ...(node.props.required ? { required: true } : {}),
        ...(ctx.mode === "canvas" ? { tabindex: "-1", readonly: true } : {}),
      };
      const field =
        type === "textarea"
          ? h("textarea", { ...fieldAttrs, rows: "4" })
          : h("input", { ...fieldAttrs, type: ["text", "email", "tel", "number", "password", "url"].includes(type) ? type : "text" });
      return h("label", { ...baseAttrs(node), class: "hs-field" }, [h("span", {}, [str(node.props.label)]), field]);
    },
  },
  // ---- expanded layout ----------------------------------------------------
  {
    type: "box",
    label: "Box / Card",
    category: "layout",
    icon: "SquareDashed",
    description: "Free styled container card",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "box",
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "column",
            gap: "12px",
            padding: "24px",
            "border-radius": TOKENS.radius,
            "background-color": TOKENS.surface1,
            border: `1px solid ${TOKENS.border}`,
            "box-shadow": TOKENS.shadow,
            "min-height": "100px",
          },
        },
      },
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "columns3",
    label: "3 Columns",
    category: "layout",
    icon: "Columns3",
    description: "Three equal columns",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "columns3",
      styles: {
        base: { default: { display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "20px", width: "100%" } },
        tablet: { default: { "grid-template-columns": "repeat(2, minmax(0, 1fr))" } },
        mobile: { default: { "grid-template-columns": "1fr" } },
      },
      children: [1, 2, 3].map((n) => ({
        type: "stack",
        name: `Column ${n}`,
        styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "12px", "min-height": "80px" } } },
      })),
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "sidebar-layout",
    label: "Sidebar Split",
    category: "layout",
    icon: "SplitSquareHorizontal",
    description: "Sidebar + main content",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "sidebar-layout",
      styles: {
        base: { default: { display: "grid", "grid-template-columns": "260px minmax(0, 1fr)", gap: "24px", width: "100%", "align-items": "start" } },
        mobile: { default: { "grid-template-columns": "1fr" } },
      },
      children: [
        { type: "stack", name: "Sidebar", styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "10px", padding: "16px", "border-radius": TOKENS.radius, "background-color": TOKENS.surface2, "min-height": "160px" } } } },
        { type: "stack", name: "Main", styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "16px", "min-height": "160px" } } } },
      ],
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "center",
    label: "Center Frame",
    category: "layout",
    icon: "Box",
    description: "Horizontally & vertically centered box",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "center",
      styles: { base: { default: { display: "flex", "flex-direction": "column", "align-items": "center", "justify-content": "center", gap: "12px", padding: "32px", width: "100%", "min-height": "160px" } } },
    }),
    render: (node) => containerAttrs(node),
  },
  // ---- expanded basic -----------------------------------------------------
  {
    type: "glass-button",
    label: "Glass Button",
    category: "basic",
    icon: "MousePointerClick",
    description: "Frosted liquid-glass CTA button",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Label", kind: "text" },
      { key: "href", label: "Link (optional)", kind: "url", placeholder: "https://…" },
      { key: "newTab", label: "Open in new tab", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "glass-button",
      props: { text: "Explore Studio", href: "" },
      styles: {
        base: {
          default: {
            display: "inline-flex",
            "align-items": "center",
            "justify-content": "center",
            gap: "8px",
            padding: "11px 22px",
            "border-radius": "9999px",
            border: "1px solid rgba(255, 255, 255, 0.35)",
            "background-image": "linear-gradient(135deg, rgba(90, 69, 242, 0.28), rgba(14, 155, 171, 0.2))",
            "backdrop-filter": "blur(14px) saturate(160%)",
            "-webkit-backdrop-filter": "blur(14px) saturate(160%)",
            color: TOKENS.foreground,
            "font-size": "14px",
            "font-weight": "600",
            cursor: "pointer",
            "text-decoration": "none",
            "box-shadow": "inset 0 1px 0 rgba(255,255,255,0.55), 0 8px 24px rgba(90, 69, 242, 0.22)",
            transition: "transform 180ms ease, box-shadow 180ms ease",
          },
          hover: { transform: "translateY(-1px) scale(1.02)", "box-shadow": "inset 0 1px 0 rgba(255,255,255,0.7), 0 12px 28px rgba(90, 69, 242, 0.3)" },
        },
      },
    }),
    render: (node, ctx) => {
      const href = str(node.props.href).trim();
      if (href) {
        return {
          ...h("a", { ...baseAttrs(node), href: sanitizeHref(href), ...(node.props.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {}) }, [str(node.props.text)]),
          textProp: "text",
        };
      }
      return { ...h("button", { ...baseAttrs(node), type: "button", ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }, [str(node.props.text)]), textProp: "text" };
    },
  },
  {
    type: "icon-button",
    label: "Icon Button",
    category: "basic",
    icon: "CircleDot",
    description: "Circular action button",
    container: false,
    fields: [
      { key: "icon", label: "Icon", kind: "icon" },
      { key: "label", label: "Aria label", kind: "text" },
      { key: "href", label: "Link (optional)", kind: "url" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "icon-button",
      props: { icon: "arrow-up-right", label: "Action", href: "" },
      styles: {
        base: {
          default: {
            display: "inline-flex",
            "align-items": "center",
            "justify-content": "center",
            width: "42px",
            height: "42px",
            "border-radius": "9999px",
            border: `1px solid ${TOKENS.border}`,
            "background-color": TOKENS.surface1,
            color: TOKENS.foreground,
            cursor: "pointer",
            "box-shadow": "0 4px 12px rgba(20, 28, 60, 0.08)",
            transition: "transform 160ms ease, border-color 160ms ease",
          },
          hover: { transform: "scale(1.06)", "border-color": TOKENS.primary },
        },
      },
    }),
    render: (node, ctx) => {
      const href = str(node.props.href).trim();
      const ic = iconSvg(str(node.props.icon, "arrow-up-right"), 18);
      const label = str(node.props.label, "Action");
      if (href) return h("a", { ...baseAttrs(node), href: sanitizeHref(href), "aria-label": label }, [ic]);
      return h("button", { ...baseAttrs(node), type: "button", "aria-label": label, ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }, [ic]);
    },
  },
  {
    type: "button-group",
    label: "Button Group",
    category: "basic",
    icon: "MoreHorizontal",
    description: "Primary & secondary actions",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: (): NodeSpec => ({
      type: "button-group",
      styles: { base: { default: { display: "flex", "flex-wrap": "wrap", gap: "10px", "align-items": "center" } } },
      children: [
        { type: "button", props: { text: "Get started", href: "" } },
        {
          type: "button",
          props: { text: "Learn more", href: "" },
          styles: {
            base: {
              default: {
                display: "inline-flex",
                "align-items": "center",
                "justify-content": "center",
                padding: "12px 22px",
                "border-radius": "9999px",
                border: `1px solid ${TOKENS.border}`,
                "background-color": TOKENS.surface1,
                color: TOKENS.foreground,
                "font-size": "15px",
                "font-weight": "600",
                cursor: "pointer",
              },
            },
          },
        },
      ],
    }),
    render: (node) => containerAttrs(node),
  },
  {
    type: "badge",
    label: "Badge / Pill",
    category: "basic",
    icon: "Tag",
    description: "Status pill or label",
    container: false,
    textProp: "text",
    fields: [{ key: "text", label: "Text", kind: "text" }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "badge",
      props: { text: "New release" },
      styles: {
        base: {
          default: {
            display: "inline-flex",
            "align-items": "center",
            gap: "6px",
            padding: "5px 12px",
            "border-radius": "9999px",
            "background-color": TOKENS.primarySoft,
            color: TOKENS.primary,
            "font-size": "12px",
            "font-weight": "600",
            "letter-spacing": "0.02em",
          },
        },
      },
    }),
    render: (node) => ({ ...h("span", baseAttrs(node), [str(node.props.text, "Badge")]), textProp: "text" }),
  },
  {
    type: "blockquote",
    label: "Blockquote",
    category: "basic",
    icon: "Quote",
    description: "Highlighted quote with author",
    container: false,
    textProp: "text",
    fields: [
      { key: "text", label: "Quote", kind: "textarea" },
      { key: "author", label: "Author", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "blockquote",
      props: { text: "Design is not just what it looks like and feels like. Design is how it works.", author: "Steve Jobs" },
      styles: {
        base: {
          default: {
            margin: "0",
            padding: "18px 22px",
            "border-left": `4px solid ${TOKENS.primary}`,
            "background-color": TOKENS.surface2,
            "border-radius": "0 14px 14px 0",
            "font-size": "17px",
            "font-style": "italic",
            color: TOKENS.foreground,
            "max-width": "640px",
          },
        },
      },
    }),
    render: (node) => {
      const author = str(node.props.author).trim();
      return {
        ...h("blockquote", baseAttrs(node), [
          h("p", { style: "margin:0" }, [str(node.props.text)]),
          ...(author ? [h("footer", { style: "margin-top:8px;font-style:normal;font-size:13px;color:#5c6478;font-weight:600" }, [`— ${author}`])] : []),
        ]),
        textProp: "text",
      };
    },
  },
  {
    type: "list",
    label: "Feature List",
    category: "basic",
    icon: "ListChecks",
    description: "Checklist or bullet items",
    container: false,
    fields: [
      { key: "items", label: "Items", kind: "items", columns: ["Item", "Subtext"] },
      { key: "ordered", label: "Numbered list", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "list",
      props: {
        ordered: false,
        items: [
          { a: "Visual drag & drop editor", b: "Move & resize freely" },
          { a: "Responsive breakpoints", b: "Desktop, tablet & mobile" },
          { a: "Clean HTML & CSS export", b: "Zero lock-in" },
        ],
      },
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "column",
            gap: "10px",
            margin: "0",
            padding: "0",
            "list-style": "none",
            "font-size": "15px",
            color: TOKENS.foregroundSoft,
          },
        },
      },
    }),
    render: (node) => {
      const ordered = Boolean(node.props.ordered);
      const tag = ordered ? "ol" : "ul";
      const items = readItems(node.props.items);
      return h(
        tag,
        { ...baseAttrs(node), class: "hs-list" },
        items.map((item, idx) =>
          h("li", { class: "hs-list-item" }, [
            h("span", { class: "hs-list-marker" }, [ordered ? `${idx + 1}.` : "✓"]),
            h("span", {}, [
              h("strong", {}, [item.a]),
              ...(item.b ? [h("span", { class: "hs-list-sub" }, [` — ${item.b}`])] : []),
            ]),
          ]),
        ),
      );
    },
  },
  {
    type: "avatar",
    label: "Avatar",
    category: "basic",
    icon: "UserCircle",
    description: "Circular profile photo",
    container: false,
    fields: [
      { key: "src", label: "Photo URL (https)", kind: "media" },
      { key: "name", label: "Name / Alt", kind: "text" },
      { key: "status", label: "Online dot", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "avatar",
      props: { src: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=300&q=80", name: "Sara", status: true },
      styles: { base: { default: { position: "relative", display: "inline-block", width: "52px", height: "52px" } } },
    }),
    render: (node) => {
      const src = sanitizeMediaSrc(node.props.src);
      return h("div", { ...baseAttrs(node), class: "hs-avatar" }, [
        h("img", {
          src: src || "data:image/gif;base64,R0lGODlhAQABAAAAACw=",
          alt: str(node.props.name, "User"),
          draggable: "false",
        }),
        ...(node.props.status ? [h("span", { class: "hs-avatar-dot", "aria-hidden": "true" })] : []),
      ]);
    },
  },
  {
    type: "code-block",
    label: "Code Block",
    category: "basic",
    icon: "Code2",
    description: "Monospace code snippet",
    container: false,
    textProp: "code",
    fields: [{ key: "code", label: "Code", kind: "textarea" }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "code-block",
      props: { code: 'const studio = createHarnex({\n  mode: "visual",\n  export: ["html", "css", "js"]\n});' },
      styles: {
        base: {
          default: {
            margin: "0",
            padding: "16px 20px",
            "border-radius": "14px",
            "background-color": "#0f172a",
            color: "#e2e8f0",
            "font-family": '"JetBrains Mono Variable", ui-monospace, monospace',
            "font-size": "13px",
            "line-height": "1.6",
            overflow: "auto",
            "max-width": "100%",
          },
        },
      },
    }),
    render: (node) => ({ ...h("pre", baseAttrs(node), [h("code", {}, [str(node.props.code)])]), textProp: "code" }),
  },
  {
    type: "kbd",
    label: "Shortcut Key",
    category: "basic",
    icon: "Keyboard",
    description: "Keyboard shortcut cap",
    container: false,
    textProp: "text",
    fields: [{ key: "text", label: "Keys", kind: "text" }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "kbd",
      props: { text: "⌘ K" },
      styles: {
        base: {
          default: {
            display: "inline-flex",
            "align-items": "center",
            padding: "3px 8px",
            "border-radius": "7px",
            "background-color": TOKENS.surface2,
            border: `1px solid ${TOKENS.border}`,
            "box-shadow": "0 2px 0 rgba(9,12,25,0.08)",
            "font-family": '"JetBrains Mono Variable", ui-monospace, monospace',
            "font-size": "12px",
            "font-weight": "600",
            color: TOKENS.foreground,
          },
        },
      },
    }),
    render: (node) => ({ ...h("kbd", baseAttrs(node), [str(node.props.text, "⌘K")]), textProp: "text" }),
  },
  // ---- expanded forms -----------------------------------------------------
  {
    type: "textarea",
    label: "Textarea",
    category: "forms",
    icon: "FormInput",
    description: "Multi-line text input",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "name", label: "Field name", kind: "text" },
      { key: "placeholder", label: "Placeholder", kind: "text" },
      { key: "rows", label: "Rows", kind: "number" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "textarea",
      props: { label: "Message", name: "message", placeholder: "Tell us about your project…", rows: 4 },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "6px", width: "100%", "font-size": "14px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node, ctx) =>
      h("label", { ...baseAttrs(node), class: "hs-field" }, [
        h("span", {}, [str(node.props.label, "Message")]),
        h("textarea", {
          name: str(node.props.name, "message"),
          rows: String(Math.max(2, Math.min(16, num(node.props.rows, 4)))),
          placeholder: str(node.props.placeholder),
          ...(ctx.mode === "canvas" ? { tabindex: "-1", readonly: true } : {}),
        }),
      ]),
  },
  {
    type: "select",
    label: "Select Box",
    category: "forms",
    icon: "ChevronDown",
    description: "Dropdown select control",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "name", label: "Field name", kind: "text" },
      { key: "items", label: "Options", kind: "items", columns: ["Label", "Value"] },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "select",
      props: {
        label: "Plan",
        name: "plan",
        items: [{ a: "Starter", b: "starter" }, { a: "Pro", b: "pro" }, { a: "Enterprise", b: "enterprise" }],
      },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "6px", width: "100%", "font-size": "14px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node, ctx) =>
      h("label", { ...baseAttrs(node), class: "hs-field" }, [
        h("span", {}, [str(node.props.label, "Select")]),
        h(
          "select",
          { name: str(node.props.name, "select"), ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) },
          readItems(node.props.items).map((opt) => h("option", { value: opt.b || opt.a }, [opt.a])),
        ),
      ]),
  },
  {
    type: "checkbox",
    label: "Checkbox",
    category: "forms",
    icon: "CheckSquare",
    description: "Checkbox toggle with label",
    container: false,
    textProp: "label",
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "checked", label: "Checked by default", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "checkbox",
      props: { label: "I agree to the terms and conditions", checked: true },
      styles: { base: { default: { display: "inline-flex", "align-items": "center", gap: "10px", "font-size": "14px", color: TOKENS.foregroundSoft, cursor: "pointer" } } },
    }),
    render: (node, ctx) => ({
      ...h("label", { ...baseAttrs(node), class: "hs-check" }, [
        h("input", { type: "checkbox", ...(node.props.checked ? { checked: true } : {}), ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }),
        h("span", {}, [str(node.props.label, "Checkbox")]),
      ]),
      textProp: "label",
    }),
  },
  {
    type: "switch",
    label: "Switch",
    category: "forms",
    icon: "ToggleRight",
    description: "Modern pill toggle switch",
    container: false,
    textProp: "label",
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "checked", label: "On by default", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "switch",
      props: { label: "Enable notifications", checked: true },
      styles: { base: { default: { display: "inline-flex", "align-items": "center", gap: "10px", "font-size": "14px", color: TOKENS.foregroundSoft, cursor: "pointer" } } },
    }),
    render: (node, ctx) => ({
      ...h("label", { ...baseAttrs(node), class: "hs-switch" }, [
        h("input", { type: "checkbox", ...(node.props.checked ? { checked: true } : {}), ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }),
        h("span", { class: "hs-switch-track", "aria-hidden": "true" }, [h("span", { class: "hs-switch-thumb" })]),
        h("span", {}, [str(node.props.label, "Toggle")]),
      ]),
      textProp: "label",
    }),
  },
  {
    type: "radio-group",
    label: "Radio Group",
    category: "forms",
    icon: "CircleDot",
    description: "Single-choice radio list",
    container: false,
    fields: [
      { key: "label", label: "Group label", kind: "text" },
      { key: "name", label: "Field name", kind: "text" },
      { key: "items", label: "Options", kind: "items", columns: ["Label", "Value"] },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "radio-group",
      props: {
        label: "Billing cycle",
        name: "billing",
        items: [{ a: "Monthly", b: "monthly" }, { a: "Yearly (Save 20%)", b: "yearly" }],
      },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px", border: "0", padding: "0", margin: "0", "font-size": "14px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node, ctx) => {
      const name = str(node.props.name, "radio") || node.id.slice(0, 8);
      return h("fieldset", { ...baseAttrs(node), class: "hs-radio-group" }, [
        h("legend", { class: "hs-radio-legend" }, [str(node.props.label, "Choose one")]),
        ...readItems(node.props.items).map((opt, idx) =>
          h("label", { class: "hs-check" }, [
            h("input", {
              type: "radio",
              name,
              value: opt.b || opt.a,
              ...(idx === 0 ? { checked: true } : {}),
              ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}),
            }),
            h("span", {}, [opt.a]),
          ]),
        ),
      ]);
    },
  },
  {
    type: "range-slider",
    label: "Range Slider",
    category: "forms",
    icon: "SlidersHorizontal",
    description: "Interactive slider control",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "min", label: "Min", kind: "number" },
      { key: "max", label: "Max", kind: "number" },
      { key: "value", label: "Default value", kind: "number" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "range-slider",
      props: { label: "Budget ($k)", min: 0, max: 100, value: 60 },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "6px", width: "100%", "font-size": "14px", color: TOKENS.foregroundSoft } } },
    }),
    render: (node, ctx) =>
      h("label", { ...baseAttrs(node), class: "hs-field" }, [
        h("span", {}, [str(node.props.label, "Range")]),
        h("input", {
          type: "range",
          min: String(num(node.props.min, 0)),
          max: String(num(node.props.max, 100)),
          value: String(num(node.props.value, 50)),
          style: "padding:0;accent-color:#5a45f2",
          ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}),
        }),
      ]),
  },
  {
    type: "search-bar",
    label: "Search Bar",
    category: "forms",
    icon: "Search",
    description: "Search input with action button",
    container: false,
    fields: [
      { key: "placeholder", label: "Placeholder", kind: "text" },
      { key: "buttonText", label: "Button label", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "search-bar",
      props: { placeholder: "Search docs, templates, components…", buttonText: "Search" },
      styles: { base: { default: { display: "flex", "align-items": "center", gap: "8px", width: "100%", "max-width": "480px", padding: "6px", "border-radius": "9999px", border: `1px solid ${TOKENS.border}`, "background-color": TOKENS.surface1, "box-shadow": "0 4px 16px rgba(20,28,60,0.06)" } } },
    }),
    render: (node, ctx) =>
      h("div", { ...baseAttrs(node), class: "hs-search-bar" }, [
        h("input", {
          type: "search",
          placeholder: str(node.props.placeholder, "Search…"),
          ...(ctx.mode === "canvas" ? { tabindex: "-1", readonly: true } : {}),
        }),
        h("button", { type: "button", class: "hs-search-btn", ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }, [str(node.props.buttonText, "Search")]),
      ]),
  },
  {
    type: "file-upload",
    label: "File Upload",
    category: "forms",
    icon: "UploadCloud",
    description: "Drag-and-drop upload zone",
    container: false,
    fields: [
      { key: "title", label: "Title", kind: "text" },
      { key: "hint", label: "Hint", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "file-upload",
      props: { title: "Drop files here or click to browse", hint: "PNG, JPG, PDF up to 10 MB" },
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "column",
            "align-items": "center",
            "justify-content": "center",
            gap: "6px",
            padding: "28px 20px",
            "border-radius": TOKENS.radius,
            border: "1.5px dashed rgba(90, 69, 242, 0.35)",
            "background-color": TOKENS.primarySoft,
            "text-align": "center",
            width: "100%",
          },
        },
      },
    }),
    render: (node, ctx) =>
      h("label", { ...baseAttrs(node), class: "hs-upload" }, [
        iconSvg("cloud", 26),
        h("strong", { style: "font-size:14px;color:#0b1020" }, [str(node.props.title, "Upload file")]),
        h("span", { style: "font-size:12px;color:#5c6478" }, [str(node.props.hint, "")]),
        h("input", { type: "file", style: "display:none", ...(ctx.mode === "canvas" ? { disabled: true } : {}) }),
      ]),
  },
  // ---- data & display -----------------------------------------------------
  {
    type: "table",
    label: "Table",
    category: "data",
    icon: "Table",
    description: "Structured data table",
    container: false,
    fields: [
      { key: "headers", label: "Headers (comma-separated)", kind: "text" },
      { key: "items", label: "Rows (Col 1 | Col 2,Col 3)", kind: "items", columns: ["Name / Col 1", "Remaining cells (comma)"] },
      { key: "striped", label: "Striped rows", kind: "boolean" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "table",
      props: {
        headers: "Feature, Starter, Pro, Enterprise",
        striped: true,
        items: [
          { a: "Projects", b: "3, Unlimited, Unlimited" },
          { a: "Custom Domain", b: "—, Included, Included" },
          { a: "AI Assistant", b: "Basic, Priority, Dedicated" },
          { a: "Export HTML/CSS", b: "Yes, Yes, Yes" },
        ],
      },
      styles: {
        base: {
          default: {
            width: "100%",
            "border-radius": TOKENS.radius,
            overflow: "auto",
            border: `1px solid ${TOKENS.border}`,
            "background-color": TOKENS.surface1,
            "box-shadow": "0 4px 16px rgba(20, 28, 60, 0.06)",
          },
        },
      },
    }),
    render: (node) => {
      const headers = str(node.props.headers, "Column 1, Column 2")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const rows = readItems(node.props.items);
      return h("div", { ...baseAttrs(node), class: node.props.striped ? "hs-table-wrap hs-table-striped" : "hs-table-wrap" }, [
        h("table", { class: "hs-table" }, [
          h("thead", {}, [h("tr", {}, headers.map((col) => h("th", {}, [col])))]),
          h(
            "tbody",
            {},
            rows.map((r) => {
              const rest = r.b ? r.b.split(",").map((s) => s.trim()) : [];
              const cells = [r.a, ...rest];
              while (cells.length < headers.length) cells.push("—");
              return h("tr", {}, cells.slice(0, Math.max(headers.length, cells.length)).map((c) => h("td", {}, [c])));
            }),
          ),
        ]),
      ]);
    },
  },
  {
    type: "stat-card",
    label: "Stat / KPI",
    category: "data",
    icon: "BarChart3",
    description: "Metric card with trend",
    container: false,
    textProp: "value",
    fields: [
      { key: "label", label: "Metric label", kind: "text" },
      { key: "value", label: "Value", kind: "text" },
      { key: "delta", label: "Trend badge", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "stat-card",
      props: { label: "Monthly Revenue", value: "$48,920", delta: "+18.4%" },
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "column",
            gap: "6px",
            padding: "20px",
            "border-radius": TOKENS.radius,
            "background-color": TOKENS.surface1,
            border: `1px solid ${TOKENS.border}`,
            "box-shadow": TOKENS.shadow,
            "min-width": "200px",
          },
        },
      },
    }),
    render: (node) => ({
      ...h("div", { ...baseAttrs(node), class: "hs-stat-card" }, [
        h("span", { class: "hs-stat-label" }, [str(node.props.label, "Metric")]),
        h("div", { class: "hs-stat-row" }, [
          h("strong", { class: "hs-stat-value" }, [str(node.props.value, "0")]),
          ...(str(node.props.delta) ? [h("span", { class: "hs-stat-delta" }, [str(node.props.delta)])] : []),
        ]),
      ]),
      textProp: "value",
    }),
  },
  {
    type: "progress",
    label: "Progress Bar",
    category: "data",
    icon: "Activity",
    description: "Percentage progress indicator",
    container: false,
    fields: [
      { key: "label", label: "Label", kind: "text" },
      { key: "value", label: "Percent (0-100)", kind: "number" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "progress",
      props: { label: "Project completion", value: 72 },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px", width: "100%", "max-width": "420px" } } },
    }),
    render: (node) => {
      const pct = Math.min(100, Math.max(0, num(node.props.value, 65)));
      return h("div", { ...baseAttrs(node), class: "hs-progress" }, [
        h("div", { class: "hs-progress-head" }, [h("span", {}, [str(node.props.label, "Progress")]), h("span", {}, [`${pct}%`])]),
        h("div", { class: "hs-progress-track", role: "progressbar", "aria-valuenow": String(pct), "aria-valuemin": "0", "aria-valuemax": "100" }, [
          h("div", { class: "hs-progress-fill", style: `width:${pct}%` }),
        ]),
      ]);
    },
  },
  {
    type: "alert",
    label: "Alert Banner",
    category: "data",
    icon: "AlertCircle",
    description: "Info, success, or warning callout",
    container: false,
    textProp: "text",
    fields: [
      { key: "title", label: "Title", kind: "text" },
      { key: "text", label: "Message", kind: "textarea" },
      {
        key: "tone",
        label: "Tone",
        kind: "select",
        options: ["info", "success", "warning", "danger"].map((v) => ({ value: v, label: v })),
      },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "alert",
      props: { title: "Heads up", text: "You can drag any component freely or double-click to edit text.", tone: "info" },
      styles: { base: { default: { width: "100%", "max-width": "640px" } } },
    }),
    render: (node) => {
      const tone = ["info", "success", "warning", "danger"].includes(str(node.props.tone)) ? str(node.props.tone) : "info";
      return {
        ...h("div", { ...baseAttrs(node), class: `hs-alert hs-alert-${tone}`, role: "alert" }, [
          h("strong", {}, [str(node.props.title, "Notice")]),
          h("p", {}, [str(node.props.text)]),
        ]),
        textProp: "text",
      };
    },
  },
  {
    type: "timeline",
    label: "Timeline",
    category: "data",
    icon: "GitCommitVertical",
    description: "Vertical steps or roadmap",
    container: false,
    fields: [{ key: "items", label: "Steps", kind: "items", columns: ["Title", "Description"] }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "timeline",
      props: {
        items: [
          { a: "Step 1 · Plan", b: "Drop sections and structure your page." },
          { a: "Step 2 · Customize", b: "Adjust colors, glass effects, and spacing." },
          { a: "Step 3 · Export", b: "Download clean static HTML, CSS & JS." },
        ],
      },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "16px", width: "100%", "max-width": "560px" } } },
    }),
    render: (node) =>
      h(
        "div",
        { ...baseAttrs(node), class: "hs-timeline" },
        readItems(node.props.items).map((item) =>
          h("div", { class: "hs-timeline-item" }, [
            h("span", { class: "hs-timeline-dot", "aria-hidden": "true" }),
            h("div", { class: "hs-timeline-content" }, [h("strong", {}, [item.a]), ...(item.b ? [h("p", {}, [item.b])] : [])]),
          ]),
        ),
      ),
  },
  {
    type: "skeleton",
    label: "Skeleton Loader",
    category: "data",
    icon: "Loader",
    description: "Placeholder loading shimmer block",
    container: false,
    fields: [LEAF_FIELDS_ID],
    defaults: () => ({
      type: "skeleton",
      styles: { base: { default: { width: "100%", height: "80px", "border-radius": "14px", "background-image": "linear-gradient(90deg, #e2e8f0 25%, #f1f5f9 50%, #e2e8f0 75%)" } } },
    }),
    render: (node) => h("div", { ...baseAttrs(node), class: "hs-skeleton", "aria-hidden": "true" }),
  },
  // ---- expanded interactive & navigation ----------------------------------
  {
    type: "sidebar-nav",
    label: "Sidebar Menu",
    category: "interactive",
    icon: "PanelLeft",
    description: "Vertical navigation menu",
    container: false,
    fields: [
      { key: "title", label: "Heading", kind: "text" },
      { key: "items", label: "Links", kind: "items", columns: ["Label", "URL"] },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "sidebar-nav",
      props: {
        title: "Workspace",
        items: [
          { a: "Overview", b: "#overview" },
          { a: "Analytics", b: "#analytics" },
          { a: "Customers", b: "#customers" },
          { a: "Settings", b: "#settings" },
        ],
      },
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "column",
            gap: "4px",
            padding: "14px",
            width: "240px",
            "border-radius": TOKENS.radius,
            "background-color": TOKENS.surface1,
            border: `1px solid ${TOKENS.border}`,
          },
        },
      },
    }),
    render: (node) =>
      h("nav", { ...baseAttrs(node), class: "hs-sidenav" }, [
        ...(str(node.props.title) ? [h("div", { class: "hs-sidenav-title" }, [str(node.props.title)])] : []),
        ...readItems(node.props.items).map((item, i) =>
          h("a", { href: sanitizeHref(item.b), class: i === 0 ? "is-active" : "" }, [item.a]),
        ),
      ]),
  },
  {
    type: "breadcrumb",
    label: "Breadcrumb",
    category: "interactive",
    icon: "ChevronsRight",
    description: "Page hierarchy trail",
    container: false,
    fields: [{ key: "items", label: "Trail", kind: "items", columns: ["Label", "URL"] }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "breadcrumb",
      props: { items: [{ a: "Home", b: "#" }, { a: "Studio", b: "#" }, { a: "Components", b: "" }] },
      styles: { base: { default: { display: "flex", "align-items": "center", gap: "8px", "font-size": "13px", color: TOKENS.muted } } },
    }),
    render: (node) => {
      const items = readItems(node.props.items);
      const children: VChild[] = [];
      items.forEach((item, idx) => {
        if (idx > 0) children.push(h("span", { "aria-hidden": "true", style: "opacity:0.45" }, ["/"]));
        children.push(
          item.b && idx < items.length - 1
            ? h("a", { href: sanitizeHref(item.b), style: "color:inherit;text-decoration:none" }, [item.a])
            : h("span", { style: "color:#0b1020;font-weight:600" }, [item.a]),
        );
      });
      return h("nav", { ...baseAttrs(node), "aria-label": "Breadcrumb" }, children);
    },
  },
  {
    type: "pagination",
    label: "Pagination",
    category: "interactive",
    icon: "Navigation",
    description: "Page number controls",
    container: false,
    fields: [
      { key: "pages", label: "Total pages", kind: "number" },
      { key: "active", label: "Active page", kind: "number" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "pagination",
      props: { pages: 5, active: 2 },
      styles: { base: { default: { display: "inline-flex", "align-items": "center", gap: "6px" } } },
    }),
    render: (node) => {
      const total = Math.min(10, Math.max(2, Math.round(num(node.props.pages, 5))));
      const active = Math.min(total, Math.max(1, Math.round(num(node.props.active, 1))));
      return h("nav", { ...baseAttrs(node), class: "hs-pagination", "aria-label": "Pagination" }, [
        h("a", { href: "#prev", class: "hs-page-btn" }, ["‹"]),
        ...Array.from({ length: total }, (_, i) =>
          h("a", { href: `#page-${i + 1}`, class: i + 1 === active ? "hs-page-btn is-active" : "hs-page-btn" }, [String(i + 1)]),
        ),
        h("a", { href: "#next", class: "hs-page-btn" }, ["›"]),
      ]);
    },
  },
  {
    type: "drawer",
    label: "Drawer / Sheet",
    category: "interactive",
    icon: "PanelRightOpen",
    description: "Slide-over side drawer",
    container: true,
    fields: [
      { key: "trigger", label: "Trigger button", kind: "text" },
      { key: "title", label: "Drawer title", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: (): NodeSpec => ({
      type: "drawer",
      props: { trigger: "Open drawer", title: "Quick Panel" },
      children: [
        { type: "paragraph", props: { text: "Add navigation, filters, or cart items inside this drawer." } },
      ],
    }),
    render: (node, ctx) =>
      h("div", { ...baseAttrs(node), class: "hs-drawer-wrap" }, [
        h("button", { type: "button", class: "hs-modal-trigger", "data-hs-drawer-open": "1", ...(ctx.mode === "canvas" ? { tabindex: "-1" } : {}) }, [
          str(node.props.trigger, "Open drawer"),
        ]),
        h("aside", { class: "hs-drawer", ...(ctx.mode === "canvas" ? { "data-hs-canvas": "1" } : {}) }, [
          h("div", { class: "hs-drawer-head" }, [
            h("strong", {}, [str(node.props.title, "Panel")]),
            h("button", { type: "button", class: "hs-drawer-close", "data-hs-drawer-close": "1" }, ["×"]),
          ]),
          h("div", { class: "hs-drawer-body" }, [SLOT]),
        ]),
      ]),
  },
  {
    type: "popover",
    label: "Popover",
    category: "interactive",
    icon: "MessageCircle",
    description: "Toggleable floating card",
    container: false,
    fields: [
      { key: "trigger", label: "Button text", kind: "text" },
      { key: "title", label: "Popover title", kind: "text" },
      { key: "body", label: "Popover body", kind: "textarea" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "popover",
      props: { trigger: "More info", title: "Pro Tip", body: "Click to inspect or customize this floating card." },
      styles: { base: { default: { position: "relative", display: "inline-block" } } },
    }),
    render: (node) =>
      h("details", { ...baseAttrs(node), class: "hs-dropdown" }, [
        h("summary", {}, [str(node.props.trigger, "Info")]),
        h("div", { class: "hs-dropdown-menu", style: "min-width:240px;padding:12px" }, [
          h("strong", { style: "font-size:13px;margin-bottom:4px" }, [str(node.props.title)]),
          h("span", { style: "font-size:12.5px;color:#5c6478" }, [str(node.props.body)]),
        ]),
      ]),
  },
  {
    type: "carousel",
    label: "Carousel Strip",
    category: "interactive",
    icon: "GalleryHorizontal",
    description: "Horizontal scrollable cards",
    container: true,
    fields: [LEAF_FIELDS_ID],
    defaults: (): NodeSpec => ({
      type: "carousel",
      styles: {
        base: {
          default: {
            display: "flex",
            "flex-direction": "row",
            gap: "16px",
            overflow: "auto",
            padding: "8px 4px 16px",
            width: "100%",
          },
        },
      },
      children: [1, 2, 3, 4].map((n) => ({
        type: "box",
        name: `Slide ${n}`,
        styles: {
          base: {
            default: {
              "min-width": "260px",
              flex: "0 0 auto",
              padding: "20px",
              "border-radius": TOKENS.radius,
              "background-color": TOKENS.surface1,
              border: `1px solid ${TOKENS.border}`,
              "box-shadow": TOKENS.shadow,
              display: "flex",
              "flex-direction": "column",
              gap: "8px",
            },
          },
        },
        children: [
          { type: "badge", props: { text: `Slide 0${n}` } },
          { type: "heading", props: { text: `Featured item ${n}`, level: "4" }, styles: { base: { default: { "font-size": "18px", "font-weight": "700", margin: "0" } } } },
          { type: "paragraph", props: { text: "Horizontal scroll container ready for cards or photos." } },
        ],
      })),
    }),
    render: (node) => h("div", { ...baseAttrs(node), class: "hs-carousel" }, [SLOT]),
  },
  {
    type: "marquee",
    label: "Tag Strip",
    category: "interactive",
    icon: "ArrowLeftRight",
    description: "Row of highlight pills",
    container: false,
    fields: [{ key: "items", label: "Tags", kind: "items", columns: ["Label", "URL"] }, LEAF_FIELDS_ID],
    defaults: () => ({
      type: "marquee",
      props: { items: [{ a: "Fast", b: "#" }, { a: "Responsive", b: "#" }, { a: "Liquid Glass", b: "#" }, { a: "Zero Lock-in", b: "#" }, { a: "AI Ready", b: "#" }] },
      styles: { base: { default: { display: "flex", "flex-wrap": "wrap", gap: "10px", "align-items": "center", "justify-content": "center", width: "100%" } } },
    }),
    render: (node) =>
      h(
        "div",
        { ...baseAttrs(node), class: "hs-marquee" },
        readItems(node.props.items).map((item) => h("span", { class: "hs-marquee-pill" }, [item.a])),
      ),
  },
  {
    type: "footer-nav",
    label: "Footer Bar",
    category: "interactive",
    icon: "PanelBottom",
    description: "Compact copyright + links footer",
    container: false,
    fields: [
      { key: "brand", label: "Brand / Copyright", kind: "text" },
      { key: "items", label: "Links", kind: "items", columns: ["Label", "URL"] },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "footer-nav",
      props: {
        brand: "© 2026 OpenHarnex",
        items: [{ a: "Privacy", b: "#privacy" }, { a: "Terms", b: "#terms" }, { a: "Contact", b: "#contact" }],
      },
      styles: {
        base: {
          default: {
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            "flex-wrap": "wrap",
            gap: "16px",
            width: "100%",
            padding: "24px",
            "border-top": `1px solid ${TOKENS.border}`,
            "font-size": "13.5px",
            color: TOKENS.muted,
          },
        },
      },
    }),
    render: (node) =>
      h("footer", baseAttrs(node), [
        h("span", {}, [str(node.props.brand, "© OpenHarnex")]),
        h("div", { class: "hs-nav-links" }, readItems(node.props.items).map((item) => h("a", { href: sanitizeHref(item.b) }, [item.a]))),
      ]),
  },
  // ---- expanded media -----------------------------------------------------
  {
    type: "audio",
    label: "Audio Player",
    category: "media",
    icon: "Volume2",
    description: "HTML5 audio player",
    container: false,
    fields: [
      { key: "src", label: "Audio URL (https)", kind: "media" },
      { key: "title", label: "Track title", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "audio",
      props: { src: "https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3", title: "Audio Track" },
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px", padding: "14px", "border-radius": TOKENS.radius, "background-color": TOKENS.surface1, border: `1px solid ${TOKENS.border}`, width: "100%", "max-width": "380px" } } },
    }),
    render: (node) => {
      const src = sanitizeMediaSrc(node.props.src);
      return h("div", baseAttrs(node), [
        ...(str(node.props.title) ? [h("strong", { style: "font-size:13px" }, [str(node.props.title)])] : []),
        h("audio", { controls: true, style: "width:100%", ...(src ? { src } : {}) }),
      ]);
    },
  },
  {
    type: "svg-shape",
    label: "Shape / Blob",
    category: "media",
    icon: "Shapes",
    description: "Decorative geometric SVG shape",
    container: false,
    fields: [
      {
        key: "shape",
        label: "Shape",
        kind: "select",
        options: ["circle", "ring", "blob", "star", "pill"].map((v) => ({ value: v, label: v })),
      },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "svg-shape",
      props: { shape: "blob" },
      styles: { base: { default: { width: "140px", height: "140px", color: TOKENS.primary, display: "inline-flex" } } },
    }),
    render: (node) => {
      const shape = str(node.props.shape, "blob");
      const child: VNode =
        shape === "circle"
          ? h("circle", { cx: "50", cy: "50", r: "45", fill: "currentColor" })
          : shape === "ring"
            ? h("circle", { cx: "50", cy: "50", r: "38", fill: "none", stroke: "currentColor", "stroke-width": "10" })
            : shape === "pill"
              ? h("rect", { x: "5", y: "25", width: "90", height: "50", rx: "25", fill: "currentColor" })
              : shape === "star"
                ? h("polygon", { points: "50,5 63,36 96,38 70,59 78,92 50,74 22,92 30,59 4,38 37,36", fill: "currentColor" })
                : h("path", { d: "M47.5,-59.8C60.9,-50.3,70.7,-34.8,74.8,-17.8C78.9,-0.8,77.3,17.8,68.2,31.9C59.2,46,42.7,55.6,25.4,62.3C8.2,69,-9.8,72.8,-26.4,67.8C-43,62.8,-58.1,49,-66.3,31.9C-74.5,14.8,-75.7,-5.6,-68.7,-22.7C-61.7,-39.8,-46.4,-53.5,-30.5,-62.3C-14.6,-71.1,1.9,-75,18.2,-71.3C34.5,-67.7,34.1,-69.3,47.5,-59.8Z", transform: "translate(50 50) scale(0.62)", fill: "currentColor" });
      return h("svg", { ...baseAttrs(node), viewBox: "0 0 100 100", "aria-hidden": "true" }, [child]);
    },
  },
  {
    type: "map-card",
    label: "Location Card",
    category: "media",
    icon: "MapPin",
    description: "Address & map preview card",
    container: false,
    fields: [
      { key: "place", label: "Place name", kind: "text" },
      { key: "address", label: "Address", kind: "text" },
      LEAF_FIELDS_ID,
    ],
    defaults: () => ({
      type: "map-card",
      props: { place: "OpenHarnex HQ", address: "548 Market St, San Francisco, CA" },
      styles: {
        base: {
          default: {
            padding: "20px",
            "border-radius": TOKENS.radius,
            "background-image": "linear-gradient(135deg, rgba(90,69,242,0.12), rgba(14,155,171,0.12))",
            border: `1px solid ${TOKENS.border}`,
            display: "flex",
            "align-items": "center",
            gap: "14px",
            width: "100%",
            "max-width": "380px",
          },
        },
      },
    }),
    render: (node) =>
      h("div", baseAttrs(node), [
        h("span", { style: "display:grid;place-items:center;width:44px;height:44px;border-radius:12px;background:#5a45f2;color:#fff;flex:none" }, [iconSvg("map-pin", 20)]),
        h("div", {}, [
          h("strong", { style: "display:block;font-size:15px;color:#0b1020" }, [str(node.props.place, "Location")]),
          h("span", { style: "font-size:13px;color:#5c6478" }, [str(node.props.address, "")]),
        ]),
      ]),
  },
  // ---- custom ----------------------------------------------------------------
  {
    type: "html",
    label: "Custom HTML",
    category: "custom",
    icon: "CodeXml",
    description: "Sanitized custom markup",
    container: false,
    fields: [],
    defaults: () => ({
      type: "html",
      props: { html: "<div style=\"padding:16px;border:1px dashed #8b92a6;border-radius:12px\">Custom HTML</div>" },
    }),
    render: (node, ctx) => h("div", baseAttrs(node), [{ html: ctx.sanitizeHtml(str(node.props.html)) }]),
  },
  {
    type: "component-21st",
    label: "21st.dev Component",
    category: "custom",
    icon: "Blocks",
    description: "Isolated React & Tailwind component imported from 21st.dev",
    container: false,
    fields: [],
    defaults: () => ({
      type: "component-21st",
      name: "21st.dev Component",
      props: {
        assetId: "",
        componentProps: {},
        variantName: "",
        themeMode: "auto",
        minHeight: 160,
      },
      styles: {
        base: {
          default: {
            width: "100%",
            position: "relative",
          },
        },
      },
    }),
    render: (node) => {
      const assetId = str(node.props.assetId);
      const minH = Math.max(48, num(node.props.minHeight, 160));
      return h(
        "div",
        {
          ...baseAttrs(node),
          "data-hs-21st-node": "1",
          "data-hs-21st-asset": assetId,
          style: `position: relative; width: 100%; min-height: ${minH}px;`,
        },
        [
          h(
            "div",
            {
              "data-hs-21st-fallback": "1",
              style:
                "display: flex; align-items: center; justify-content: center; min-height: inherit; padding: 16px; border-radius: 12px; border: 1px dashed rgba(90, 69, 242, 0.28); background: rgba(90, 69, 242, 0.03); color: #5c6478; font-size: 12.5px; font-weight: 500;",
            },
            [assetId ? `${node.name} (${assetId})` : "Select a component from the 21st.dev Library"],
          ),
        ],
      );
    },
  },
];

export const COMPONENTS: Record<string, ComponentDef> = Object.fromEntries(defs.map((def) => [def.type, def]));

export function getDef(type: string): ComponentDef | undefined {
  return COMPONENTS[type];
}

/** Nesting rules: true when `childType` may be placed inside `parentType`. */
export function canAccept(parentType: string, childType: string): boolean {
  const parent = COMPONENTS[parentType];
  const child = COMPONENTS[childType];
  if (!parent || !child || !parent.container) return false;
  if (childType === "page") return false;
  if (child.allowedParents && !child.allowedParents.includes(parentType)) return false;
  if (parent.accepts && !parent.accepts(childType)) return false;
  if (INLINE_ONLY.has(parentType)) return false;
  if (parentType === "modal" && childType === "modal") return false;
  return true;
}

// ---------------------------------------------------------------------------
// Templates (prebuilt editable subtrees)
// ---------------------------------------------------------------------------
const heading = (text: string, size: string, extra: Record<string, string> = {}, level = "2"): NodeSpec => ({
  type: "heading",
  props: { text, level },
  styles: {
    base: { default: { "font-size": size, "font-weight": "700", "line-height": "1.15", "letter-spacing": "-0.02em", color: TOKENS.foreground, margin: "0", ...extra } },
  },
});
const para = (text: string, extra: Record<string, string> = {}): NodeSpec => ({
  type: "paragraph",
  props: { text },
  styles: { base: { default: { "font-size": "16px", "line-height": "1.6", color: TOKENS.muted, margin: "0", ...extra } } },
});
const card = (children: NodeSpec[], extra: Record<string, string> = {}, name = "Card"): NodeSpec => ({
  type: "stack",
  name,
  styles: {
    base: {
      default: {
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
        padding: "24px",
        "border-radius": TOKENS.radius,
        "background-color": TOKENS.surface1,
        border: `1px solid ${TOKENS.border}`,
        "box-shadow": TOKENS.shadow,
        transition: "transform 200ms ease, box-shadow 200ms ease",
        ...extra,
      },
      hover: { transform: "translateY(-2px)", "box-shadow": "0 14px 32px rgba(20, 28, 60, 0.16)" },
    },
  },
  children,
});
const icon = (name: string): NodeSpec => ({
  type: "icon",
  props: { icon: name, size: 22 },
  styles: {
    base: {
      default: {
        color: TOKENS.primary,
        display: "inline-flex",
        "align-items": "center",
        "justify-content": "center",
        width: "44px",
        height: "44px",
        "border-radius": TOKENS.radiusSm,
        "background-color": TOKENS.primarySoft,
      },
    },
  },
});
const button = (text: string, variant: "primary" | "ghost" = "primary"): NodeSpec => {
  const base = COMPONENTS.button!.defaults();
  if (variant === "ghost") {
    const styles = structuredClone(base.styles ?? {});
    styles.base = styles.base ?? {};
    styles.base.default = {
      ...(styles.base.default ?? {}),
      "background-color": "transparent",
      color: TOKENS.foreground,
      border: `1px solid ${TOKENS.border}`,
      "box-shadow": "none",
    };
    styles.base.hover = { "background-color": TOKENS.surface2 };
    return { ...base, props: { text, href: "" }, styles };
  }
  return { ...base, props: { text, href: "" } };
};
const section = (children: NodeSpec[], extra: Record<string, string> = {}, name = "Section"): NodeSpec => {
  const base = COMPONENTS.section!.defaults();
  return {
    ...base,
    name,
    styles: { ...base.styles, base: { default: { ...(base.styles?.base?.default ?? {}), ...extra } } },
    children,
  };
};
const grid = (children: NodeSpec[], cols = 3, name = "Grid"): NodeSpec => {
  const base = COMPONENTS.grid!.defaults();
  return {
    ...base,
    name,
    styles: {
      ...base.styles,
      base: { default: { ...(base.styles?.base?.default ?? {}), "grid-template-columns": `repeat(${cols}, minmax(0, 1fr))`, "max-width": "1120px" } },
    },
    children,
  };
};
const eyebrow = (text: string): NodeSpec => ({
  type: "text",
  props: { text },
  styles: {
    base: {
      default: {
        "font-size": "13px",
        "font-weight": "600",
        "letter-spacing": "0.08em",
        "text-transform": "uppercase",
        color: TOKENS.primary,
        padding: "6px 12px",
        "border-radius": "9999px",
        "background-color": TOKENS.primarySoft,
      },
    },
  },
});

export const TEMPLATES: TemplateDef[] = [
  {
    id: "hero",
    label: "Hero section",
    category: "advanced",
    icon: "Sparkles",
    description: "Headline, copy and CTAs",
    build: () =>
      section(
        [
          eyebrow("New · Harnex Studio"),
          heading("Build beautiful sites without leaving your workspace", "56px", { "text-align": "center", "max-width": "820px" }, "1"),
          para("Design visually, refine with AI, and export clean code — all inside OpenHarnex.", { "text-align": "center", "font-size": "19px" }),
          {
            type: "flex",
            name: "Actions",
            styles: { base: { default: { display: "flex", gap: "12px", "flex-wrap": "wrap", "justify-content": "center" } } },
            children: [button("Start building"), button("See examples", "ghost")],
          },
        ],
        { padding: "112px 24px", "text-align": "center", "background-image": "radial-gradient(60% 50% at 50% 0%, rgba(90,69,242,0.14), transparent)" },
        "Hero",
      ),
  },
  {
    id: "features",
    label: "Feature section",
    category: "advanced",
    icon: "LayoutGrid",
    description: "Three feature cards",
    build: () =>
      section(
        [
          heading("Everything you need", "36px", { "text-align": "center" }),
          para("Powerful building blocks with precise control.", { "text-align": "center" }),
          grid([
            card([icon("layers"), heading("Visual editing", "20px", {}, "3"), para("Drag, drop and nest components on a live canvas.")]),
            card([icon("sparkles"), heading("AI refinements", "20px", {}, "3"), para("Select any element and describe the change.")]),
            card([icon("code"), heading("Clean export", "20px", {}, "3"), para("Download HTML, CSS and JavaScript.")]),
          ]),
        ],
        {},
        "Features",
      ),
  },
  {
    id: "cards",
    label: "Cards",
    category: "advanced",
    icon: "SquareStack",
    description: "Grid of image cards",
    build: () =>
      grid(
        [1, 2, 3].map((n) =>
          card(
            [
              {
                type: "image",
                props: { src: `https://images.unsplash.com/photo-${["1517694712202-14dd9538aa97", "1522202176988-66273c2fd55f", "1551288049-bebda4e38f71"][n - 1]}?w=800&q=80`, alt: `Card ${n}`, lazy: true },
                styles: { base: { default: { width: "100%", height: "180px", "object-fit": "cover", "border-radius": TOKENS.radiusSm, display: "block" } } },
              },
              heading(`Card title ${n}`, "19px", {}, "3"),
              para("Short supporting description for this card."),
              { type: "link", props: { text: "Read more →", href: "#" }, styles: COMPONENTS.link!.defaults().styles },
            ],
            { padding: "16px" },
          ),
        ),
        3,
        "Cards",
      ),
  },
  {
    id: "pricing",
    label: "Pricing table",
    category: "advanced",
    icon: "BadgeDollarSign",
    description: "Three pricing tiers",
    build: () =>
      section(
        [
          heading("Simple pricing", "36px", { "text-align": "center" }),
          grid(
            [
              ["Starter", "$0", "For personal projects", false],
              ["Pro", "$19", "For growing teams", true],
              ["Scale", "$49", "For organizations", false],
            ].map(([name, price, sub, featured]) =>
              card(
                [
                  heading(String(name), "18px", { color: featured ? TOKENS.primary : TOKENS.foreground }, "3"),
                  heading(String(price), "40px", {}, "4"),
                  para(String(sub)),
                  { type: "divider", styles: COMPONENTS.divider!.defaults().styles },
                  ...["Unlimited pages", "Custom domains", "AI edits"].map((f) => ({
                    type: "flex",
                    styles: { base: { default: { display: "flex", gap: "8px", "align-items": "center" } } },
                    children: [
                      { type: "icon", props: { icon: "check", size: 18 }, styles: { base: { default: { color: TOKENS.success, display: "inline-flex" } } } },
                      { type: "text", props: { text: f }, styles: { base: { default: { "font-size": "15px", color: TOKENS.foregroundSoft } } } },
                    ],
                  }) as NodeSpec),
                  button(featured ? "Choose Pro" : "Get started", featured ? "primary" : "ghost"),
                ],
                featured ? { border: `2px solid ${TOKENS.primary}` } : {},
                `${name} plan`,
              ),
            ),
          ),
        ],
        {},
        "Pricing",
      ),
  },
  {
    id: "testimonials",
    label: "Testimonials",
    category: "advanced",
    icon: "Quote",
    description: "Customer quotes",
    build: () =>
      section(
        [
          heading("Loved by builders", "36px", { "text-align": "center" }),
          grid(
            [
              ["“We shipped our landing page in an afternoon.”", "Sara K. · Founder"],
              ["“The AI edits respect our design system.”", "Omid R. · Designer"],
              ["“Export is clean enough to hand to engineering.”", "Lena M. · PM"],
            ].map(([quote, who]) =>
              card([icon("quote"), para(quote, { "font-size": "17px", color: TOKENS.foreground }), { type: "text", props: { text: who }, styles: { base: { default: { "font-size": "14px", color: TOKENS.faint } } } }]),
            ),
          ),
        ],
        { "background-color": TOKENS.surface2 },
        "Testimonials",
      ),
  },
  {
    id: "stats",
    label: "Statistics",
    category: "advanced",
    icon: "ChartColumn",
    description: "Key numbers row",
    build: () =>
      grid(
        [
          ["99.9%", "Uptime"],
          ["12k+", "Sites built"],
          ["4.9/5", "Average rating"],
          ["150ms", "Median latency"],
        ].map(([value, label]) =>
          card([heading(value, "34px", { color: TOKENS.primary }, "3"), para(label)], { "text-align": "center", "align-items": "center" }, "Stat"),
        ),
        4,
        "Statistics",
      ),
  },
  {
    id: "product-grid",
    label: "Product grid",
    category: "advanced",
    icon: "ShoppingBag",
    description: "Shop items with price",
    build: () =>
      grid(
        ["1523275335684-37898b6baf30", "1505740420928-5e560c06d30e", "1572635196237-14b3f281503f", "1542291026-7eec264c27ff"].map((photo, i) =>
          card(
            [
              {
                type: "image",
                props: { src: `https://images.unsplash.com/photo-${photo}?w=600&q=80`, alt: `Product ${i + 1}`, lazy: true },
                styles: { base: { default: { width: "100%", "aspect-ratio": "1 / 1", "object-fit": "cover", "border-radius": TOKENS.radiusSm, display: "block" } } },
              },
              heading(`Product ${i + 1}`, "17px", {}, "3"),
              { type: "text", props: { text: `$${(29 + i * 20).toFixed(2)}` }, styles: { base: { default: { "font-weight": "600", color: TOKENS.primary } } } },
              button("Add to cart"),
            ],
            { padding: "14px" },
            "Product",
          ),
        ),
        4,
        "Products",
      ),
  },
  {
    id: "dashboard",
    label: "Dashboard",
    category: "advanced",
    icon: "LayoutDashboard",
    description: "KPI cards + panel",
    build: () => ({
      type: "stack",
      name: "Dashboard",
      styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "16px", width: "100%", "max-width": "1120px", padding: "16px" } } },
      children: [
        heading("Overview", "26px"),
        grid(
          [
            ["Revenue", "$48.2k", "trending-up"],
            ["Users", "3,912", "users"],
            ["Sessions", "21.4k", "chart-column"],
          ].map(([label, value, ic]) => card([icon(ic!), para(label!), heading(value!, "28px", {}, "3")], {}, "KPI")),
        ),
        card([heading("Activity", "18px", {}, "3"), para("Connect your data source to populate this panel."), { type: "spacer", styles: { base: { default: { height: "120px" } } } }], {}, "Panel"),
      ],
    }),
  },
  {
    id: "gallery",
    label: "Image gallery",
    category: "media",
    icon: "Images",
    description: "Grid of images",
    build: () =>
      grid(
        ["1500530855697-b586d89ba3ee", "1470071459604-3b5ec3a7fe05", "1441974231531-c6227db76b6e", "1469474968028-56623f02e42e", "1501785888041-af3ef285b470", "1426604966848-d7adac402bff"].map((photo, i) => ({
          type: "image",
          props: { src: `https://images.unsplash.com/photo-${photo}?w=800&q=80`, alt: `Gallery image ${i + 1}`, lazy: true },
          styles: {
            base: {
              default: { width: "100%", "aspect-ratio": "4 / 3", "object-fit": "cover", "border-radius": TOKENS.radiusSm, display: "block", transition: "transform 300ms ease" },
              hover: { transform: "scale(1.02)" },
            },
          },
        })),
        3,
        "Gallery",
      ),
  },
  {
    id: "background-image",
    label: "Background image",
    category: "media",
    icon: "ImagePlus",
    description: "Section with photo background",
    build: () =>
      section(
        [heading("Section over an image", "40px", { color: "#ffffff", "text-align": "center" }), para("Use overlays to keep text readable.", { color: "rgba(255,255,255,0.85)", "text-align": "center" })],
        {
          padding: "120px 24px",
          "background-image": "linear-gradient(rgba(11,16,32,0.55), rgba(11,16,32,0.55)), url(https://images.unsplash.com/photo-1519681393784-d120267933ba?w=1600&q=80)",
          "background-size": "cover",
          "background-position": "center",
        },
        "Background image",
      ),
  },
  {
    id: "background-video",
    label: "Background video",
    category: "media",
    icon: "Film",
    description: "Section with looping video",
    build: () => {
      const spec = section(
        [heading("Motion in the background", "40px", { color: "#ffffff", "text-align": "center", position: "relative" }), para("Muted, looping, and behind your content.", { color: "rgba(255,255,255,0.85)", "text-align": "center", position: "relative" })],
        { padding: "120px 24px", overflow: "hidden", "background-color": "#0b1020" },
        "Background video",
      );
      spec.props = { backgroundVideo: "https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4" };
      return spec;
    },
  },
  // ---- expanded section & block templates ---------------------------------
  {
    id: "navbar-glass",
    label: "Glass Navbar",
    category: "interactive",
    icon: "PanelTop",
    description: "Floating frosted navigation header",
    build: () => ({
      type: "navigation",
      name: "Glass Navbar",
      props: {
        brand: "OpenHarnex",
        items: [{ a: "Studio", b: "#studio" }, { a: "Templates", b: "#templates" }, { a: "Pricing", b: "#pricing" }, { a: "Docs", b: "#docs" }],
        cta: "Launch App",
        ctaHref: "#",
      },
      styles: {
        base: {
          default: {
            display: "flex",
            "align-items": "center",
            "justify-content": "space-between",
            gap: "16px",
            width: "100%",
            "max-width": "1080px",
            margin: "12px auto",
            padding: "12px 22px",
            "border-radius": "9999px",
            "background-color": TOKENS.glass,
            "backdrop-filter": "blur(18px) saturate(160%)",
            border: "1px solid rgba(255,255,255,0.6)",
            "box-shadow": "0 8px 32px rgba(20, 28, 60, 0.08)",
            position: "sticky",
            top: "12px",
            "z-index": "20",
          },
        },
      },
    }),
  },
  {
    id: "hero-split",
    label: "Split Hero",
    category: "advanced",
    icon: "PanelsTopLeft",
    description: "Two-column hero with visual card",
    build: () =>
      section(
        [
          grid(
            [
              {
                type: "stack",
                name: "Hero Copy",
                styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "18px", "align-items": "flex-start" } } },
                children: [
                  { type: "badge", props: { text: "Studio 2.0 · Liquid Glass" } },
                  heading("Design & ship pages with total freedom.", "46px"),
                  para("Drag any component, resize on the canvas, style with glass presets, and export clean HTML/CSS/JS."),
                  { type: "button-group" },
                ],
              },
              {
                type: "image",
                props: { src: "https://images.unsplash.com/photo-1618005182384-a83a8bd57fbe?w=900&q=80", alt: "Abstract gradient glass" },
                styles: { base: { default: { width: "100%", "aspect-ratio": "4 / 3", "object-fit": "cover", "border-radius": "20px", "box-shadow": TOKENS.shadow } } },
              },
            ],
            2,
            "Hero Grid",
          ),
        ],
        { padding: "72px 24px" },
        "Split Hero",
      ),
  },
  {
    id: "bento-grid",
    label: "Bento Grid",
    category: "layout",
    icon: "LayoutGrid",
    description: "Asymmetric showcase cards",
    build: () =>
      section(
        [
          heading("Everything in one place", "34px", { "text-align": "center" }),
          grid(
            [
              card([{ type: "stat-card", props: { label: "Build Speed", value: "10× faster", delta: "+320%" } }, para("Visual layout without writing boilerplate CSS.")], {}, "Bento 1"),
              card([{ type: "badge", props: { text: "Direct Manipulation" } }, heading("Move & Resize", "22px", {}, "3"), para("Drag edges, corners, and layers right on the canvas.")], {}, "Bento 2"),
              card([{ type: "badge", props: { text: "Zero Lock-in" } }, heading("Clean Code", "22px", {}, "3"), para("Export semantic HTML, CSS, and interactive JS anytime.")], {}, "Bento 3"),
            ],
            3,
            "Bento Cards",
          ),
        ],
        { padding: "64px 24px" },
        "Bento Grid",
      ),
  },
  {
    id: "faq-section",
    label: "FAQ Section",
    category: "advanced",
    icon: "HelpCircle",
    description: "Heading + expandable questions",
    build: () =>
      section(
        [
          heading("Frequently asked questions", "34px", { "text-align": "center" }),
          para("Everything you need to know about building with Harnex Studio.", { "text-align": "center" }),
          {
            type: "accordion",
            props: {
              items: [
                { a: "Can I resize and move elements directly?", b: "Yes — select any element to drag, resize from all 8 handles, rotate, or adjust radius." },
                { a: "Is the exported code production-ready?", b: "Yes, Studio outputs responsive HTML5, scoped CSS variables, and lightweight vanilla JS." },
                { a: "Can I customize colors, glass, and shadows?", b: "Every color, gradient, shadow, border, and font size can be tuned visually." },
              ],
            },
          },
        ],
        { padding: "64px 24px", "align-items": "center" },
        "FAQ Section",
      ),
  },
  {
    id: "cta-banner",
    label: "CTA Banner",
    category: "advanced",
    icon: "Megaphone",
    description: "Gradient call-to-action card",
    build: () =>
      section(
        [
          card(
            [
              heading("Ready to craft your next interface?", "32px", { color: "#ffffff", "text-align": "center" }),
              para("Start from a blank page or drop in dozens of ready-to-edit sections.", { color: "rgba(255,255,255,0.85)", "text-align": "center" }),
              { type: "button-group" },
            ],
            {
              "background-image": "linear-gradient(135deg, #5a45f2, #0e9bab)",
              "align-items": "center",
              padding: "48px 32px",
              "border-radius": "24px",
            },
            "CTA Card",
          ),
        ],
        { padding: "48px 24px" },
        "CTA Banner",
      ),
  },
  {
    id: "contact-form",
    label: "Contact Form",
    category: "forms",
    icon: "Mail",
    description: "Name, email & message form card",
    build: () =>
      card(
        [
          heading("Get in touch", "24px", {}, "3"),
          para("Send us a note and our team will reply within one business day."),
          {
            type: "form",
            props: { success: "Message sent! We'll get back to you soon." },
            children: [
              { type: "input", props: { label: "Full Name", inputType: "text", placeholder: "Alex Morgan", name: "name" } },
              { type: "input", props: { label: "Email Address", inputType: "email", placeholder: "alex@company.com", name: "email" } },
              { type: "textarea", props: { label: "Message", name: "message", placeholder: "How can we help?", rows: 4 } },
              { type: "button", props: { text: "Send Message" } },
            ],
          },
        ],
        { "max-width": "480px", width: "100%" },
        "Contact Form",
      ),
  },
  {
    id: "login-card",
    label: "Login Card",
    category: "forms",
    icon: "LogIn",
    description: "Sign-in card with remember me",
    build: () =>
      card(
        [
          heading("Welcome back", "24px", {}, "3"),
          para("Sign in to continue to your workspace."),
          {
            type: "form",
            props: { success: "Signed in!" },
            children: [
              { type: "input", props: { label: "Email", inputType: "email", placeholder: "you@domain.com", name: "email" } },
              { type: "input", props: { label: "Password", inputType: "password", placeholder: "••••••••", name: "password" } },
              { type: "checkbox", props: { label: "Remember me for 30 days", checked: true } },
              { type: "button", props: { text: "Sign In" } },
            ],
          },
        ],
        { "max-width": "400px", width: "100%" },
        "Login Card",
      ),
  },
  {
    id: "team-grid",
    label: "Team Grid",
    category: "advanced",
    icon: "Users",
    description: "3-column team member cards",
    build: () =>
      section(
        [
          heading("Meet the team", "34px", { "text-align": "center" }),
          grid(
            [
              ["Aria Chen", "Design Lead", "1534528741775-53994a69daeb"],
              ["David Park", "Founding Engineer", "1507003211169-0a1dd7228f2d"],
              ["Nadia Patel", "Product Architect", "1517841905240-472988babdf9"],
            ].map(([name, role, photo]) =>
              card(
                [
                  { type: "avatar", props: { src: `https://images.unsplash.com/photo-${photo}?w=300&q=80`, name: name!, status: true } },
                  heading(name!, "18px", {}, "3"),
                  para(role!),
                ],
                { "align-items": "center", "text-align": "center" },
                name!,
              ),
            ),
            3,
            "Team Members",
          ),
        ],
        { padding: "64px 24px" },
        "Team Grid",
      ),
  },
  {
    id: "comparison-table",
    label: "Plan Matrix",
    category: "data",
    icon: "Table",
    description: "Feature comparison table section",
    build: () =>
      section(
        [
          heading("Compare plans", "32px", { "text-align": "center" }),
          { type: "table" },
        ],
        { padding: "56px 24px" },
        "Plan Matrix",
      ),
  },
  {
    id: "newsletter",
    label: "Newsletter Box",
    category: "forms",
    icon: "Mail",
    description: "Compact email signup card",
    build: () =>
      card(
        [
          { type: "badge", props: { text: "Weekly Digest" } },
          heading("Stay in the loop", "22px", {}, "3"),
          para("Product updates, design tips, and release notes — zero spam."),
          { type: "form" },
        ],
        { "max-width": "460px", width: "100%" },
        "Newsletter",
      ),
  },
  {
    id: "social-proof",
    label: "Metrics Strip",
    category: "data",
    icon: "Award",
    description: "4-column KPI showcase",
    build: () =>
      grid(
        [
          ["Active Creators", "42,000+", "+24%"],
          ["Pages Published", "180k", "+41%"],
          ["Avg Lighthouse", "99 / 100", "Fast"],
          ["Uptime SLA", "99.98%", "Verified"],
        ].map(([label, value, delta]) => ({
          type: "stat-card",
          props: { label: label!, value: value!, delta: delta! },
        })),
        4,
        "Metrics Strip",
      ),
  },
  {
    id: "kanban-preview",
    label: "Board Columns",
    category: "data",
    icon: "Kanban",
    description: "3-column task board layout",
    build: () =>
      grid(
        [
          ["To Do", "Wireframe hero", "Pick color palette"],
          ["In Progress", "Responsive navbar", "Liquid glass cards"],
          ["Done", "Export bundle", "Mobile preview"],
        ].map(([col, t1, t2]) =>
          card(
            [
              { type: "badge", props: { text: col! } },
              card([heading(t1!, "15px", {}, "4"), para("Assigned · High priority")], { padding: "14px" }, t1!),
              card([heading(t2!, "15px", {}, "4"), para("Updated today")], { padding: "14px" }, t2!),
            ],
            { "background-color": TOKENS.surface2 },
            col!,
          ),
        ),
        3,
        "Kanban Board",
      ),
  },
  {
    id: "music-player",
    label: "Media Card",
    category: "media",
    icon: "Music",
    description: "Cover image + audio player",
    build: () =>
      card(
        [
          {
            type: "image",
            props: { src: "https://images.unsplash.com/photo-1511671782779-c97d3d27a1d4?w=600&q=80", alt: "Studio session" },
            styles: { base: { default: { width: "100%", "aspect-ratio": "16 / 9", "object-fit": "cover", "border-radius": "12px" } } },
          },
          heading("Ambient Focus Mix", "18px", {}, "3"),
          { type: "audio" },
        ],
        { "max-width": "380px", width: "100%" },
        "Media Card",
      ),
  },
  {
    id: "footer-full",
    label: "Full Footer",
    category: "advanced",
    icon: "PanelBottom",
    description: "Multi-column footer with links",
    build: () =>
      section(
        [
          grid(
            [
              {
                type: "stack",
                name: "Brand",
                styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "10px" } } },
                children: [heading("OpenHarnex", "20px", {}, "3"), para("Visual website & interface builder powered by clean web standards.")],
              },
              {
                type: "stack",
                name: "Product",
                styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px" } } },
                children: [heading("Product", "15px", {}, "4"), { type: "link", props: { text: "Studio", href: "#" } }, { type: "link", props: { text: "Templates", href: "#" } }],
              },
              {
                type: "stack",
                name: "Resources",
                styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px" } } },
                children: [heading("Resources", "15px", {}, "4"), { type: "link", props: { text: "Documentation", href: "#" } }, { type: "link", props: { text: "Changelog", href: "#" } }],
              },
            ],
            3,
            "Footer Columns",
          ),
          { type: "footer-nav" },
        ],
        { padding: "56px 24px 32px", "border-top": `1px solid ${TOKENS.border}` },
        "Full Footer",
      ),
  },
];

export const LIBRARY_CATEGORIES: { id: ComponentCategory; label: string }[] = [
  { id: "layout", label: "Layout" },
  { id: "basic", label: "Basic" },
  { id: "forms", label: "Forms" },
  { id: "data", label: "Data" },
  { id: "interactive", label: "Interactive" },
  { id: "advanced", label: "Sections" },
  { id: "media", label: "Media" },
  { id: "custom", label: "Custom" },
];

/** Escaped plain-text fallback used where DOMPurify is unavailable (tests, SSR). */
export function escapeOnlySanitizer(html: string): string {
  return escapeHtml(html);
}
