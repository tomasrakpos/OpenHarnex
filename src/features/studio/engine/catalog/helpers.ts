// Harnex Studio — shared catalog helpers.
//
// Single source of truth for design tokens, small prop readers and the
// prebuilt-subtree builders used by component definitions AND by the catalog
// template modules. Kept free of any import from `registry.ts` so catalog
// modules can use it without circular imports.

import { STUDIO_ICONS } from "../icons";
import { sanitizeElementId } from "../sanitize";
import type { NodeSpec, StudioNode } from "../types";
import { h, SLOT, type VNode } from "../vnode";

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
  dark: "#0b1020",
  darkSurface: "#141a2e",
  darkBorder: "rgba(255, 255, 255, 0.09)",
} as const;

export const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
export const num = (value: unknown, fallback: number): number => {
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

export function baseAttrs(node: StudioNode): Record<string, string> {
  const attrs: Record<string, string> = {};
  const elementId = sanitizeElementId(node.props.elementId);
  if (elementId) attrs.id = elementId;
  return attrs;
}

export function iconSvg(name: string, size = 24): VNode {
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

export function youtubeId(url: string): string | null {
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

export const containerAttrs = (node: StudioNode, tag = "div"): VNode => h(tag, baseAttrs(node), [SLOT]);

/** Canvas-mode helper: keeps interactive primitives from stealing focus in the editor. */
export const canvasTab = (ctxMode: "canvas" | "export"): Record<string, string> => (ctxMode === "canvas" ? { tabindex: "-1" } : {});

/** Shared inspector field: stable anchor id for anchor links / deep links. */
export const LEAF_FIELDS_ID: { key: string; label: string; kind: "text"; placeholder: string } = {
  key: "elementId",
  label: "Element ID",
  kind: "text",
  placeholder: "hero",
};

// ---------------------------------------------------------------------------
// Prebuilt-subtree builders (templates & composite defaults)
// ---------------------------------------------------------------------------

/** Base section spec — single source of truth shared with the `section` definition. */
export function sectionSpec(): NodeSpec {
  return {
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
  };
}

export const section = (children: NodeSpec[], extra: Record<string, string> = {}, name = "Section"): NodeSpec => ({
  ...sectionSpec(),
  name,
  styles: { ...sectionSpec().styles, base: { default: { ...sectionSpec().styles!.base!.default, ...extra } } },
  children,
});

/** Base grid spec — single source of truth shared with the `grid` definition. */
export function gridSpec(): NodeSpec {
  return {
    type: "grid",
    styles: {
      base: { default: { display: "grid", "grid-template-columns": "repeat(3, minmax(0, 1fr))", gap: "16px", width: "100%" } },
      tablet: { default: { "grid-template-columns": "repeat(2, minmax(0, 1fr))" } },
      mobile: { default: { "grid-template-columns": "minmax(0, 1fr)" } },
    },
  };
}

export const grid = (children: NodeSpec[], cols = 3, name = "Grid"): NodeSpec => {
  const base = gridSpec();
  return {
    ...base,
    name,
    styles: {
      ...base.styles,
      base: { default: { ...base.styles!.base!.default, "grid-template-columns": `repeat(${cols}, minmax(0, 1fr))`, "max-width": "1120px" } },
    },
    children,
  };
};

/** Base button spec — single source of truth shared with the `button` definition. */
export function buttonSpec(): NodeSpec {
  return {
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
  };
}

export const button = (text: string, variant: "primary" | "ghost" = "primary"): NodeSpec => {
  const base = buttonSpec();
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

export const card = (children: NodeSpec[], extra: Record<string, string> = {}, name = "Card"): NodeSpec => ({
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

export const stack = (children: NodeSpec[], extra: Record<string, string> = {}, name = "Stack"): NodeSpec => ({
  type: "stack",
  name,
  styles: {
    base: {
      default: {
        display: "flex",
        "flex-direction": "column",
        gap: "12px",
        ...extra,
      },
    },
  },
  children,
});

export const iconTile = (name: string, size = 22): NodeSpec => ({
  type: "icon",
  props: { icon: name, size },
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

export const heading = (text: string, size: string, extra: Record<string, string> = {}, level = "2"): NodeSpec => ({
  type: "heading",
  props: { text, level },
  styles: {
    base: { default: { "font-size": size, "font-weight": "700", "line-height": "1.15", "letter-spacing": "-0.02em", color: TOKENS.foreground, margin: "0", ...extra } },
  },
});

export const para = (text: string, extra: Record<string, string> = {}): NodeSpec => ({
  type: "paragraph",
  props: { text },
  styles: { base: { default: { "font-size": "16px", "line-height": "1.6", color: TOKENS.muted, margin: "0", ...extra } } },
});

export const eyebrow = (text: string): NodeSpec => ({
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

export const imageSpec = (src: string, alt: string, extra: Record<string, string> = {}): NodeSpec => ({
  type: "image",
  props: { src, alt },
  styles: {
    base: {
      default: {
        width: "100%",
        "aspect-ratio": "16 / 9",
        "object-fit": "cover",
        "border-radius": TOKENS.radiusSm,
        ...extra,
      },
    },
  },
});

/** Deterministic Unsplash placeholder used across catalog defaults. */
export const demoImage = (id: string, width = 900): string =>
  `https://images.unsplash.com/photo-${id}?w=${width}&q=80`;
