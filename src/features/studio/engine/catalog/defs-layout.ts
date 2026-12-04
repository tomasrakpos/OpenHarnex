// Harnex Studio catalog — layout frame component definitions.
//
// Pattern inspiration only: webflow section frames, daisyUI stack,
// Mantine SimpleGrid, magicui bento-grid.
//
// Root visuals live in `defaults().styles` (class-based CSS the inspector can
// keep editing). Prop-derived geometry is inlined ONLY when it differs from
// the default, so responsive overrides and inspector edits stay effective.

import type { ComponentDef } from "../registry";
import { h, SLOT, type VChild } from "../vnode";
import { baseAttrs, LEAF_FIELDS_ID, num, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Aspect ratio frame
// ---------------------------------------------------------------------------
const ASPECT_DEFAULT = "16/9";

const aspectFrameDef: ComponentDef = {
  type: "aspect-frame",
  label: "Aspect Frame",
  category: "layout",
  icon: "Frame",
  description: "Fixed aspect-ratio clipping container",
  keywords: ["aspect", "ratio", "frame", "responsive", "clip"],
  container: true,
  fields: [
    {
      key: "ratio",
      label: "Ratio",
      kind: "select",
      options: [
        { value: "1/1", label: "Square (1:1)" },
        { value: "4/3", label: "Landscape (4:3)" },
        { value: "16/9", label: "Wide (16:9)" },
        { value: "21/9", label: "Cinema (21:9)" },
        { value: "3/4", label: "Portrait (3:4)" },
        { value: "9/16", label: "Story (9:16)" },
      ],
    },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "aspect-frame",
    props: { ratio: ASPECT_DEFAULT },
    styles: {
      base: {
        default: {
          width: "100%",
          "aspect-ratio": ASPECT_DEFAULT,
          position: "relative",
          overflow: "hidden",
          "border-radius": TOKENS.radius,
          background: TOKENS.surface2,
        },
      },
    },
  }),
  render: (node) => {
    const ratio = str(node.props.ratio, ASPECT_DEFAULT);
    const attrs = { ...baseAttrs(node), ...(ratio !== ASPECT_DEFAULT ? { style: `aspect-ratio:${ratio};` } : {}) };
    return h("div", attrs, [SLOT] as VChild[]);
  },
};

// ---------------------------------------------------------------------------
// Gradient divider
// ---------------------------------------------------------------------------
const gradientDividerDef: ComponentDef = {
  type: "gradient-divider",
  label: "Gradient Divider",
  category: "layout",
  icon: "Minus",
  description: "Fading gradient separator line",
  keywords: ["divider", "separator", "gradient", "line", "hr"],
  container: false,
  fields: [
    { key: "width", label: "Width (%)", kind: "number" },
    { key: "thickness", label: "Thickness (px)", kind: "number" },
    {
      key: "style",
      label: "Fade style",
      kind: "select",
      options: [
        { value: "edges", label: "Fade at both edges" },
        { value: "center", label: "Fade to center" },
        { value: "solid", label: "Solid" },
      ],
    },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "gradient-divider",
    props: { width: 100, thickness: 2, style: "edges" },
    styles: { base: { default: { display: "flex", width: "100%", padding: "8px 0", "justify-content": "center" } } },
  }),
  render: (node) => {
    const w = Math.min(100, Math.max(10, Math.round(num(node.props.width, 100))));
    const t = Math.min(12, Math.max(1, Math.round(num(node.props.thickness, 2))));
    const style = str(node.props.style, "edges");
    const bg =
      style === "solid"
        ? TOKENS.border
        : style === "center"
          ? `linear-gradient(90deg, transparent, ${TOKENS.border}, transparent)`
          : `linear-gradient(90deg, transparent, ${TOKENS.border} 18%, ${TOKENS.border} 82%, transparent)`;
    return h("div", baseAttrs(node), [
      h("hr", { style: `width:${w}%;height:${t}px;border:0;border-radius:9999px;background:${bg};margin:0;`, "aria-hidden": "true" }),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Split pane
// ---------------------------------------------------------------------------
const SPLIT_DEFAULT_RATIO = "1:1";
const SPLIT_DEFAULT_GAP = 24;

const splitPaneDef: ComponentDef = {
  type: "split-pane",
  label: "Split Pane",
  category: "layout",
  icon: "Columns2",
  description: "Two-column responsive frame",
  keywords: ["split", "columns", "two", "frame", "layout"],
  container: true,
  fields: [
    {
      key: "ratio",
      label: "Column ratio",
      kind: "select",
      options: [
        { value: "1:1", label: "50 / 50" },
        { value: "1:2", label: "33 / 67" },
        { value: "2:1", label: "67 / 33" },
        { value: "1:3", label: "25 / 75" },
        { value: "3:1", label: "75 / 25" },
      ],
    },
    { key: "gap", label: "Gap (px)", kind: "number" },
    { key: "align", label: "Vertical align", kind: "select", options: [{ value: "start", label: "Top" }, { value: "center", label: "Center" }, { value: "stretch", label: "Stretch" }] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "split-pane",
    props: { ratio: SPLIT_DEFAULT_RATIO, gap: SPLIT_DEFAULT_GAP, align: "stretch" },
    styles: {
      base: { default: { display: "grid", "grid-template-columns": "1fr 1fr", gap: `${SPLIT_DEFAULT_GAP}px`, "align-items": "stretch", width: "100%" } },
      mobile: { default: { "grid-template-columns": "minmax(0, 1fr)" } },
    },
  }),
  render: (node) => {
    const ratio = str(node.props.ratio, SPLIT_DEFAULT_RATIO);
    const gap = Math.min(96, Math.max(0, Math.round(num(node.props.gap, SPLIT_DEFAULT_GAP))));
    const align = str(node.props.align, "stretch");
    const inline: string[] = [];
    if (ratio !== SPLIT_DEFAULT_RATIO) {
      const [a, b] = ratio.split(":").map((n) => Math.max(1, Number(n) || 1));
      inline.push(`grid-template-columns:${a}fr ${b}fr`);
    }
    if (gap !== SPLIT_DEFAULT_GAP) inline.push(`gap:${gap}px`);
    if (align !== "stretch") inline.push(`align-items:${align}`);
    const attrs = { ...baseAttrs(node), ...(inline.length ? { style: `${inline.join(";")};` } : {}) };
    return h("div", attrs, [SLOT] as VChild[]);
  },
};

// ---------------------------------------------------------------------------
// Card grid (auto-fit)
// ---------------------------------------------------------------------------
const CARDGRID_DEFAULT_MIN = 240;
const CARDGRID_DEFAULT_GAP = 18;

const cardGridDef: ComponentDef = {
  type: "card-grid",
  label: "Card Grid",
  category: "layout",
  icon: "LayoutGrid",
  description: "Auto-fitting responsive card grid",
  keywords: ["grid", "cards", "auto-fit", "responsive", "tiles"],
  container: true,
  fields: [
    { key: "minCol", label: "Min column width (px)", kind: "number" },
    { key: "gap", label: "Gap (px)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "card-grid",
    props: { minCol: CARDGRID_DEFAULT_MIN, gap: CARDGRID_DEFAULT_GAP },
    styles: {
      base: {
        default: {
          display: "grid",
          "grid-template-columns": `repeat(auto-fit,minmax(${CARDGRID_DEFAULT_MIN}px,1fr))`,
          gap: `${CARDGRID_DEFAULT_GAP}px`,
          width: "100%",
        },
      },
    },
  }),
  render: (node) => {
    const minCol = Math.min(600, Math.max(120, Math.round(num(node.props.minCol, CARDGRID_DEFAULT_MIN))));
    const gap = Math.min(96, Math.max(0, Math.round(num(node.props.gap, CARDGRID_DEFAULT_GAP))));
    const inline: string[] = [];
    if (minCol !== CARDGRID_DEFAULT_MIN) inline.push(`grid-template-columns:repeat(auto-fit,minmax(${minCol}px,1fr))`);
    if (gap !== CARDGRID_DEFAULT_GAP) inline.push(`gap:${gap}px`);
    const attrs = { ...baseAttrs(node), ...(inline.length ? { style: `${inline.join(";")};` } : {}) };
    return h("div", attrs, [SLOT] as VChild[]);
  },
};

// ---------------------------------------------------------------------------
// Full-bleed section
// ---------------------------------------------------------------------------
const FULLBLEED_DEFAULT_BG = "linear-gradient(160deg,#111731,#1c1145 55%,#0d2b33)";
const FULLBLEED_DEFAULT_MINH = 320;

const fullBleedDef: ComponentDef = {
  type: "full-bleed",
  label: "Full-Bleed Section",
  category: "layout",
  icon: "RectangleHorizontal",
  description: "Edge-to-edge background section",
  keywords: ["full", "bleed", "section", "background", "edge"],
  container: true,
  fields: [
    { key: "minHeight", label: "Min height (px)", kind: "number" },
    { key: "background", label: "Background", kind: "text", placeholder: "e.g. #0e1224 or linear-gradient(…)" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "full-bleed",
    props: { minHeight: FULLBLEED_DEFAULT_MINH, background: FULLBLEED_DEFAULT_BG },
    styles: {
      base: {
        default: {
          width: "100%",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
          "flex-direction": "column",
          gap: "16px",
          padding: "64px 24px",
          "min-height": `${FULLBLEED_DEFAULT_MINH}px`,
          background: FULLBLEED_DEFAULT_BG,
        },
      },
    },
  }),
  render: (node) => {
    const bg = str(node.props.background, FULLBLEED_DEFAULT_BG);
    const minH = Math.max(0, Math.round(num(node.props.minHeight, FULLBLEED_DEFAULT_MINH)));
    const inline: string[] = [];
    if (bg !== FULLBLEED_DEFAULT_BG) inline.push(`background:${bg}`);
    if (minH !== FULLBLEED_DEFAULT_MINH) inline.push(`min-height:${minH}px`);
    const attrs = { ...baseAttrs(node), ...(inline.length ? { style: `${inline.join(";")};` } : {}) };
    return h("div", attrs, [SLOT] as VChild[]);
  },
};

export const LAYOUT_DEFS: ComponentDef[] = [aspectFrameDef, gradientDividerDef, splitPaneDef, cardGridDef, fullBleedDef];
