// Harnex Studio catalog — marketing section component definitions.
//
// Pattern inspiration only: shadcn logo-cloud, MUI containers, daisyUI stats,
// react-bits social proof rows. Original native renderers.

import type { ComponentDef } from "../registry";
import { sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

const EYEBROW = "font-size:13px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;";
const SECTION_TITLE = "font-size:clamp(24px,3.4vw,34px);font-weight:800;letter-spacing:-0.025em;line-height:1.15;margin:0;";

// ---------------------------------------------------------------------------
// Logo cloud
// ---------------------------------------------------------------------------
const logoCloudDef: ComponentDef = {
  type: "logo-cloud",
  label: "Logo Cloud",
  category: "marketing",
  icon: "Cloud",
  description: "Trusted-by logo / brand strip",
  keywords: ["logo", "brands", "cloud", "trusted", "social proof"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "logos", label: "Logos (name / image URL)", kind: "items", columns: ["Name", "Image URL (optional)"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "logo-cloud",
    props: {
      title: "Powering design teams at",
      logos: [
        { a: "Northwind", b: "" },
        { a: "Acme Corp", b: "" },
        { a: "Globex", b: "" },
        { a: "Initech", b: "" },
        { a: "Umbra", b: "" },
        { a: "Stark Industries", b: "" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "26px",
          width: "100%",
          padding: "56px 24px",
          "text-align": "center",
        },
      },
    },
  }),
  render: (node) => {
    const logos = readItems(node.props.logos).slice(0, 12);
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("span", { style: `${EYEBROW}color:${TOKENS.faint};` }, [str(node.props.title)]));
    children.push(
      h(
        "div",
        { style: "display:flex;flex-wrap:wrap;gap:14px 40px;align-items:center;justify-content:center;" },
        logos.map((l) => {
          const src = sanitizeMediaSrc(l.b);
          return src
            ? h("img", { src, alt: l.a, loading: "lazy", style: "height:28px;width:auto;object-fit:contain;opacity:0.65;filter:grayscale(1);" })
            : h("span", { style: `font-size:17px;font-weight:800;letter-spacing:-0.01em;color:${TOKENS.foreground};opacity:0.45;` }, [l.a]);
        }),
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Stats row
// ---------------------------------------------------------------------------
const statsRowDef: ComponentDef = {
  type: "stats-row",
  label: "Stats Row",
  category: "marketing",
  icon: "TrendingUp",
  description: "KPI numbers with captions",
  keywords: ["stats", "kpis", "numbers", "metrics", "proof"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "stats", label: "Stats (value / label)", kind: "items", columns: ["Value", "Label"] },
    {
      key: "theme",
      label: "Theme",
      kind: "select",
      options: [
        { value: "light", label: "Light" },
        { value: "dark", label: "Dark" },
      ],
    },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "stats-row",
    props: {
      title: "Results our customers see",
      stats: [
        { a: "3.2×", b: "Faster shipping" },
        { a: "87%", b: "Less busywork" },
        { a: "12k", b: "Pages built" },
        { a: "4.9★", b: "Customer rating" },
      ],
      theme: "light",
    },
    styles: {
      base: {
        default: {
          display: "grid",
          "grid-template-columns": "repeat(auto-fit,minmax(160px,1fr))",
          gap: "18px",
          width: "100%",
          padding: "56px 24px",
          "border-radius": "22px",
        },
      },
    },
  }),
  render: (node) => {
    const stats = readItems(node.props.stats).slice(0, 8);
    const dark = str(node.props.theme) === "dark";
    const children: VNode["children"] = [];
    if (str(node.props.title))
      children.push(h("div", { style: `grid-column:1/-1;text-align:center;${SECTION_TITLE}color:${dark ? "#fff" : TOKENS.foreground};` }, [str(node.props.title)]));
    children.push(
      ...stats.map((s) =>
        h("div", { style: `display:flex;flex-direction:column;gap:4px;align-items:center;text-align:center;padding:18px 10px;border-radius:16px;background:${dark ? "rgba(255,255,255,0.05)" : TOKENS.surface2};` }, [
          h("span", { style: `font-size:34px;font-weight:800;letter-spacing:-0.03em;color:${dark ? "#fff" : TOKENS.primary};` }, [s.a]),
          h("span", { style: `font-size:13px;font-weight:600;color:${dark ? "rgba(255,255,255,0.65)" : TOKENS.muted};` }, [s.b]),
        ]),
      ),
    );
    const attrs = { ...baseAttrs(node), ...(dark ? { style: "background-color:#0b1020;" } : { style: `background-color:${TOKENS.surface1};border:1px solid ${TOKENS.border};` }) };
    return h("div", attrs, children);
  },
};

// ---------------------------------------------------------------------------
// Value props
// ---------------------------------------------------------------------------
const valuePropsDef: ComponentDef = {
  type: "value-props",
  label: "Value Props",
  category: "marketing",
  icon: "BadgeCheck",
  description: "Icon + title + copy benefit list",
  keywords: ["benefits", "value", "features", "list", "marketing"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Benefits (title / text)", kind: "items", columns: ["Title", "Text"] },
    { key: "columns", label: "Columns (1–3)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "value-props",
    props: {
      title: "Why teams choose Harnex",
      columns: 3,
      items: [
        { a: "Native components", b: "Every block is a real, editable component — not an image or locked iframe." },
        { a: "Design system in sync", b: "Tokens, spacing and typography stay consistent across every page." },
        { a: "Export without surprises", b: "The exported site matches the canvas pixel for pixel." },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "32px",
          width: "100%",
          padding: "72px 24px",
          "max-width": "1120px",
          margin: "0 auto",
        },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).slice(0, 9);
    const cols = Math.min(3, Math.max(1, Math.round(num(node.props.columns, 3))));
    const icons = ["zap", "shield-check", "rocket", "sparkles", "circle-check", "globe"];
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("h2", { style: `${SECTION_TITLE}text-align:center;` }, [str(node.props.title)]));
    children.push(
      h(
        "div",
        { style: `display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:26px;` },
        items.map((it, i) =>
          h("div", { style: "display:flex;flex-direction:column;gap:10px;align-items:flex-start;" }, [
            h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;border-radius:13px;background:${TOKENS.primarySoft};color:${TOKENS.primary};` }, [iconSvg(icons[i % icons.length]!, 21)]),
            h("h3", { style: "font-size:16.5px;font-weight:700;margin:0;" }, [it.a]),
            h("p", { style: `font-size:14px;line-height:1.6;color:${TOKENS.muted};margin:0;` }, [it.b]),
          ]),
        ),
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Social proof bar
// ---------------------------------------------------------------------------
const socialProofDef: ComponentDef = {
  type: "social-proof-bar",
  label: "Social Proof Bar",
  category: "marketing",
  icon: "Users",
  description: "Avatars + rating + endorsement",
  keywords: ["social proof", "avatars", "rating", "endorsement", "trust"],
  container: false,
  fields: [
    { key: "text", label: "Message", kind: "text" },
    { key: "rating", label: "Rating (0–5)", kind: "number" },
    { key: "count", label: "Count text", kind: "text", placeholder: "from 2,300 reviews" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "social-proof-bar",
    props: {
      text: "Loved by designers and engineers alike",
      rating: 5,
      count: "from 2,300 reviews",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "align-items": "center",
          gap: "16px",
          "flex-wrap": "wrap",
          width: "100%",
          padding: "22px 26px",
          "border-radius": "18px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": TOKENS.shadow,
        },
      },
    },
  }),
  render: (node) => {
    const rating = Math.min(5, Math.max(0, num(node.props.rating, 5)));
    const rounded = Math.round(rating);
    const faces = [
      "https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=80&q=80",
      "https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=80&q=80",
      "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=80&q=80",
      "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=80&q=80",
    ];
    const avatars = h(
      "div",
      { style: "display:flex;flex:none;" },
      faces.map((src, i) =>
        h("img", { src, alt: "", loading: "lazy", style: `width:36px;height:36px;border-radius:9999px;object-fit:cover;border:2px solid ${TOKENS.surface1};margin-inline-start:${i === 0 ? "0" : "-10px"};` }),
      ),
    );
    return h("div", baseAttrs(node), [
      avatars,
      h("div", { style: "display:flex;flex-direction:column;gap:2px;flex:1;min-width:180px;" }, [
        h("span", { style: "font-size:13px;color:#f59e0b;letter-spacing:1.5px;", "aria-label": `${rating} out of 5` }, ["★★★★★".slice(0, rounded) + "☆☆☆☆☆".slice(0, 5 - rounded)]),
        h("strong", { style: "font-size:14.5px;" }, [str(node.props.text, "Loved by teams")]),
      ]),
      ...(str(node.props.count) ? [h("span", { style: `font-size:12.5px;color:${TOKENS.faint};font-weight:500;` }, [str(node.props.count)])] : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Integrations grid
// ---------------------------------------------------------------------------
const integrationsGridDef: ComponentDef = {
  type: "integrations-grid",
  label: "Integrations Grid",
  category: "marketing",
  icon: "Blocks",
  description: "Grid of tool / integration tiles",
  keywords: ["integrations", "tools", "grid", "plugins", "connectors"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Integrations (name / category)", kind: "items", columns: ["Name", "Category"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "integrations-grid",
    props: {
      title: "Plugs into your stack",
      items: [
        { a: "Slack", b: "ChatOps" },
        { a: "Figma", b: "Design" },
        { a: "GitHub", b: "Code" },
        { a: "Notion", b: "Docs" },
        { a: "Linear", b: "Issues" },
        { a: "Supabase", b: "Database" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "28px",
          width: "100%",
          padding: "72px 24px",
          "max-width": "960px",
          margin: "0 auto",
        },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).slice(0, 12);
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("h2", { style: `${SECTION_TITLE}text-align:center;` }, [str(node.props.title)]));
    children.push(
      h(
        "div",
        { style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;" },
        items.map((it) =>
          h(
            "div",
            { style: `display:flex;flex-direction:column;gap:6px;padding:16px;border-radius:14px;border:1px solid ${TOKENS.border};background:${TOKENS.surface1};` },
            [
              h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;background:${TOKENS.primarySoft};color:${TOKENS.primary};` }, [iconSvg("puzzle", 17)]),
              h("strong", { style: "font-size:14px;" }, [it.a]),
              ...(it.b ? [h("span", { style: `font-size:11.5px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${TOKENS.faint};` }, [it.b])] : []),
            ],
          ),
        ),
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

export const MARKETING_DEFS: ComponentDef[] = [logoCloudDef, statsRowDef, valuePropsDef, socialProofDef, integrationsGridDef];
