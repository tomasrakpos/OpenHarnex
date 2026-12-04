// Harnex Studio catalog — background & motion effect definitions.
//
// Pattern inspiration only: MagicUI (grid backgrounds, shimmer button,
// border-beam), react-bits backgrounds (aurora, spotlight), Aceternity
// background-boxes & wobble card. Pure CSS — no scripts, no WebGL.
//
// Convention: root visuals live in `defaults().styles`; effect variants use
// runtime `hs-*` classes (see componentRuntimeCss in render.ts).

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, LEAF_FIELDS_ID, num, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Gradient mesh background
// ---------------------------------------------------------------------------
const MESH_BG =
  "radial-gradient(at 18% 22%, rgba(90,69,242,0.35) 0px, transparent 55%), radial-gradient(at 82% 18%, rgba(14,155,171,0.3) 0px, transparent 50%), radial-gradient(at 65% 85%, rgba(245,158,11,0.22) 0px, transparent 45%), radial-gradient(at 25% 80%, rgba(168,85,247,0.25) 0px, transparent 50%)";

const gradientMeshDef: ComponentDef = {
  type: "gradient-mesh",
  label: "Gradient Mesh",
  category: "effects",
  icon: "Palette",
  description: "Soft multi-blob gradient backdrop",
  keywords: ["gradient", "mesh", "aurora", "background", "blobs"],
  container: true,
  fields: [
    { key: "minHeight", label: "Min height (px)", kind: "number" },
    { key: "title", label: "Title (optional)", kind: "text" },
    { key: "text", label: "Text (optional)", kind: "textarea" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "gradient-mesh",
    props: { minHeight: 360, title: "", text: "" },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          "justify-content": "center",
          gap: "14px",
          width: "100%",
          "min-height": "360px",
          padding: "48px 24px",
          "text-align": "center",
          "background-color": "#0b1020",
          "background-image": MESH_BG,
        },
      },
    },
  }),
  render: (node) => {
    const minH = Math.max(80, Math.round(num(node.props.minHeight, 360)));
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("h2", { style: "font-size:clamp(24px,3.4vw,36px);font-weight:800;letter-spacing:-0.02em;color:#fff;margin:0;position:relative;" }, [str(node.props.title)]));
    if (str(node.props.text)) children.push(h("p", { style: "font-size:15px;line-height:1.6;color:rgba(255,255,255,0.75);margin:0;max-width:52ch;position:relative;" }, [str(node.props.text)]));
    const attrs = { ...baseAttrs(node), ...(minH !== 360 ? { style: `min-height:${minH}px;` } : {}) };
    return h("div", attrs, children);
  },
};

// ---------------------------------------------------------------------------
// Noise texture overlay
// ---------------------------------------------------------------------------
const NOISE_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='140' height='140'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.5'/%3E%3C/svg%3E";

const noiseOverlayDef: ComponentDef = {
  type: "noise-overlay",
  label: "Noise Texture",
  category: "effects",
  icon: "Waves",
  description: "Subtle film-grain texture panel",
  keywords: ["noise", "grain", "texture", "film", "overlay"],
  container: true,
  fields: [
    { key: "minHeight", label: "Min height (px)", kind: "number" },
    { key: "intensity", label: "Opacity (0–1)", kind: "number" },
    { key: "baseColor", label: "Base color", kind: "text", placeholder: "#111731" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "noise-overlay",
    props: { minHeight: 280, intensity: 0.35, baseColor: "#111731" },
    styles: {
      base: {
        default: {
          position: "relative",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
          width: "100%",
          "min-height": "280px",
          padding: "40px 24px",
          "background-color": "#111731",
          "background-image": `url("${NOISE_SVG}")`,
          "background-repeat": "repeat",
        },
      },
    },
  }),
  render: (node) => {
    const minH = Math.max(80, Math.round(num(node.props.minHeight, 280)));
    const intensity = Math.min(1, Math.max(0, num(node.props.intensity, 0.35)));
    const base = str(node.props.baseColor, "#111731");
    const inline: string[] = [];
    if (minH !== 280) inline.push(`min-height:${minH}px`);
    if (base !== "#111731") inline.push(`background-color:${base}`);
    const attrs = { ...baseAttrs(node), ...(inline.length ? { style: `${inline.join(";")};` } : {}) };
    return h("div", attrs, [
      h("div", { "aria-hidden": "true", style: `position:absolute;inset:0;background-image:url("${NOISE_SVG}");opacity:${intensity};pointer-events:none;border-radius:inherit;` }),
      h("div", { style: "position:relative;color:rgba(255,255,255,0.85);font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;" }, ["Noise texture"]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Grid background
// ---------------------------------------------------------------------------
const gridBgDef: ComponentDef = {
  type: "grid-background",
  label: "Grid Background",
  category: "effects",
  icon: "Grid3x3",
  description: "Blueprint line or dot grid",
  keywords: ["grid", "dots", "lines", "blueprint", "background"],
  container: true,
  fields: [
    { key: "minHeight", label: "Min height (px)", kind: "number" },
    { key: "cell", label: "Cell size (px)", kind: "number" },
    { key: "style", label: "Style", kind: "select", options: [{ value: "lines", label: "Lines" }, { value: "dots", label: "Dots" }] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "grid-background",
    props: { minHeight: 300, cell: 32, style: "lines" },
    styles: {
      base: {
        default: {
          position: "relative",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
          width: "100%",
          "min-height": "300px",
          padding: "40px 24px",
          "background-color": TOKENS.background,
          "background-image":
            "linear-gradient(rgba(90,69,242,0.10) 1px, transparent 1px), linear-gradient(90deg, rgba(90,69,242,0.10) 1px, transparent 1px)",
          "background-size": "32px 32px",
        },
      },
    },
  }),
  render: (node) => {
    const minH = Math.max(80, Math.round(num(node.props.minHeight, 300)));
    const cell = Math.min(120, Math.max(8, Math.round(num(node.props.cell, 32))));
    const dots = str(node.props.style) === "dots";
    const bg = dots
      ? `radial-gradient(rgba(90,69,242,0.22) 1.2px, transparent 1.2px)`
      : `linear-gradient(rgba(90,69,242,0.10) 1px, transparent 1px), linear-gradient(90deg, rgba(90,69,242,0.10) 1px, transparent 1px)`;
    const inline: string[] = [`background-image:${bg}`, `background-size:${cell}px ${cell}px`];
    if (minH !== 300) inline.push(`min-height:${minH}px`);
    return h("div", { ...baseAttrs(node), style: `${inline.join(";")};` }, [
      h("span", { style: `font-size:13px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:${TOKENS.faint};` }, [dots ? "Dot grid" : "Line grid"]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Spotlight card
// ---------------------------------------------------------------------------
const spotlightCardDef: ComponentDef = {
  type: "spotlight-card",
  label: "Spotlight Card",
  category: "effects",
  icon: "Lightbulb",
  description: "Card with radial glow highlight",
  keywords: ["spotlight", "glow", "card", "highlight", "hover"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "spotlight-card",
    props: {
      title: "Spotlight",
      text: "A soft radial glow draws the eye — pair it with dark sections for maximum contrast.",
    },
    styles: {
      base: {
        default: {
          position: "relative",
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "30px 26px",
          "border-radius": "20px",
          overflow: "hidden",
          width: "100%",
          "max-width": "400px",
          "background-color": "#12142b",
          border: "1px solid rgba(255,255,255,0.09)",
        },
      },
    },
  }),
  render: (node) =>
    h("div", { ...baseAttrs(node), class: "hs-spotlight" }, [
      h("h3", { style: "font-size:18px;font-weight:700;color:#fff;margin:0;position:relative;" }, [str(node.props.title, "Spotlight")]),
      h("p", { style: "font-size:14px;line-height:1.6;color:rgba(255,255,255,0.7);margin:0;position:relative;" }, [str(node.props.text, "Glowing card.")]),
    ]),
};

// ---------------------------------------------------------------------------
// Border glow card
// ---------------------------------------------------------------------------
const borderGlowDef: ComponentDef = {
  type: "border-glow",
  label: "Border Glow Card",
  category: "effects",
  icon: "SquareDashed",
  description: "Gradient border highlight card",
  keywords: ["border", "glow", "gradient", "card", "shine"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "border-glow",
    props: {
      title: "Glowing border",
      text: "A gradient edge frames the content — the MagicUI / Aceternity signature look, rebuilt with plain CSS.",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "30px 26px",
          "border-radius": "20px",
          width: "100%",
          "max-width": "400px",
        },
      },
    },
  }),
  render: (node) =>
    h("div", { ...baseAttrs(node), class: "hs-border-glow" }, [
      h("h3", { style: "font-size:18px;font-weight:700;margin:0;color:inherit;" }, [str(node.props.title, "Border glow")]),
      h("p", { style: "font-size:14px;line-height:1.6;margin:0;opacity:0.75;" }, [str(node.props.text, "Gradient border.")]),
    ]),
};

// ---------------------------------------------------------------------------
// Shimmer text
// ---------------------------------------------------------------------------
const shimmerTextDef: ComponentDef = {
  type: "shimmer-text",
  label: "Shimmer Text",
  category: "effects",
  icon: "Type",
  description: "Animated gradient headline",
  keywords: ["shimmer", "gradient", "text", "animated", "headline"],
  container: false,
  fields: [
    { key: "text", label: "Text", kind: "text" },
    { key: "size", label: "Font size (px)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "shimmer-text",
    props: { text: "Make it shine", size: 44 },
    styles: { base: { default: { display: "flex", width: "100%", "justify-content": "center" } } },
  }),
  render: (node) => {
    const size = Math.min(120, Math.max(14, Math.round(num(node.props.size, 44))));
    return h("div", baseAttrs(node), [
      h("span", { class: "hs-shimmer-text", style: `font-size:${size}px;` }, [str(node.props.text, "Shimmer")]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Gradient text (static)
// ---------------------------------------------------------------------------
const gradientTextDef: ComponentDef = {
  type: "gradient-text",
  label: "Gradient Text",
  category: "effects",
  icon: "Paintbrush",
  description: "Static gradient-filled headline",
  keywords: ["gradient", "text", "headline", "color", "clip"],
  container: false,
  fields: [
    { key: "text", label: "Text", kind: "text" },
    { key: "size", label: "Font size (px)", kind: "number" },
    {
      key: "palette",
      label: "Palette",
      kind: "select",
      options: [
        { value: "violet", label: "Violet → Cyan" },
        { value: "sunset", label: "Orange → Pink" },
        { value: "forest", label: "Green → Teal" },
      ],
    },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "gradient-text",
    props: { text: "Color outside the lines", size: 44, palette: "violet" },
    styles: { base: { default: { display: "flex", width: "100%", "justify-content": "center" } } },
  }),
  render: (node) => {
    const size = Math.min(120, Math.max(14, Math.round(num(node.props.size, 44))));
    const palette = str(node.props.palette, "violet");
    const colors =
      palette === "sunset"
        ? "linear-gradient(92deg,#f97316,#ec4899)"
        : palette === "forest"
          ? "linear-gradient(92deg,#10b981,#0e9bab)"
          : "linear-gradient(92deg,#5a45f2,#0e9bab 60%,#a855f7)";
    return h("div", baseAttrs(node), [
      h("span", { class: "hs-gradient-text", style: `font-size:${size}px;background-image:${colors};` }, [str(node.props.text, "Gradient")]),
    ]);
  },
};

export const EFFECTS_DEFS: ComponentDef[] = [gradientMeshDef, noiseOverlayDef, gridBgDef, spotlightCardDef, borderGlowDef, shimmerTextDef, gradientTextDef];
