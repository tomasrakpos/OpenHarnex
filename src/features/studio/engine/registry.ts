// Harnex Studio — component registry.
//
// Each definition declares: library metadata, nesting rules, default subtree,
// inspector content fields, and a renderer that returns a neutral VNode.

import { STUDIO_ICONS } from "./icons";
import { escapeHtml, sanitizeElementId, sanitizeHref, sanitizeMediaSrc } from "./sanitize";
import type { NodeSpec, StudioNode } from "./types";
import { h, SLOT, type VChild, type VNode } from "./vnode";

export type ComponentCategory = "layout" | "basic" | "interactive" | "advanced" | "media" | "custom";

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
    category: "interactive",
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
    category: "interactive",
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
];

export const LIBRARY_CATEGORIES: { id: ComponentCategory; label: string }[] = [
  { id: "layout", label: "Layout" },
  { id: "basic", label: "Basic" },
  { id: "interactive", label: "Interactive" },
  { id: "advanced", label: "Advanced" },
  { id: "media", label: "Media" },
  { id: "custom", label: "Custom" },
];

/** Escaped plain-text fallback used where DOMPurify is unavailable (tests, SSR). */
export function escapeOnlySanitizer(html: string): string {
  return escapeHtml(html);
}
