// Harnex Studio catalog — navigation component definitions.
//
// Pattern inspiration only: MagicUI dock, daisyUI steps, Mantine nav,
// Flowbite drawer, Aceternity floating nav (re-implemented natively).
//
// Convention: root visuals live in `defaults().styles`; prop-driven variants
// use runtime `hs-*` classes (see componentRuntimeCss in render.ts).

import type { ComponentDef } from "../registry";
import { sanitizeHref } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Dock nav (floating icon dock)
// ---------------------------------------------------------------------------
const dockNavDef: ComponentDef = {
  type: "dock-nav",
  label: "Dock Nav",
  category: "navigation",
  icon: "GalleryVerticalEnd",
  description: "Floating icon dock with hover scale",
  keywords: ["dock", "navbar", "icons", "floating", "macos"],
  container: false,
  fields: [
    { key: "items", label: "Dock items (label / icon name)", kind: "items", columns: ["Label", "Icon"] },
    { key: "active", label: "Active label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "dock-nav",
    props: {
      active: "Home",
      items: [
        { a: "Home", b: "house" },
        { a: "Projects", b: "layers" },
        { a: "Analytics", b: "chart-column" },
        { a: "Messages", b: "message-circle" },
        { a: "Settings", b: "settings" },
      ],
    },
    styles: { base: { default: { display: "flex", "justify-content": "center", width: "100%" } } },
  }),
  render: (node, ctx) => {
    const items = readItems(node.props.items).slice(0, 8);
    const active = str(node.props.active);
    return h(
      "nav",
      { ...baseAttrs(node), class: "hs-dock", "aria-label": "Dock" },
      items.map((it) => {
        const isActive = it.a === active;
        return h(
          "button",
          {
            type: "button",
            ...canvasTab(ctx.mode),
            "aria-label": it.a,
            ...(isActive ? { class: "is-active", "aria-current": "page" as const } : {}),
            title: it.a,
          },
          [iconSvg(it.b || "circle-dot", 19), ...(isActive ? [h("span", { class: "hs-dock-dot" })] : [])],
        );
      }),
    );
  },
};

// ---------------------------------------------------------------------------
// Stepper
// ---------------------------------------------------------------------------
const stepperDef: ComponentDef = {
  type: "stepper",
  label: "Stepper",
  category: "navigation",
  icon: "ListChecks",
  description: "Numbered progress steps",
  keywords: ["steps", "stepper", "wizard", "progress", "onboarding"],
  container: false,
  fields: [
    { key: "steps", label: "Steps (title / description)", kind: "items", columns: ["Title", "Description"] },
    { key: "current", label: "Current step (1-based)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "stepper",
    props: {
      current: 2,
      steps: [
        { a: "Account", b: "Create your profile" },
        { a: "Workspace", b: "Invite your team" },
        { a: "Billing", b: "Pick a plan" },
        { a: "Launch", b: "Publish your site" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "list-style": "none",
          margin: "0",
          padding: "0",
          gap: "0",
          width: "100%",
          "flex-wrap": "wrap",
        },
      },
    },
  }),
  render: (node) => {
    const steps = readItems(node.props.steps).slice(0, 6);
    const current = Math.min(steps.length || 1, Math.max(1, Math.round(num(node.props.current, 1))));
    const children: VNode["children"] = steps.map((s, i) => {
      const idx = i + 1;
      const done = idx < current;
      const active = idx === current;
      const circleBg = done ? "rgba(15,157,105,0.12)" : active ? TOKENS.primary : TOKENS.surface2;
      const circleFg = done || active ? "#fff" : TOKENS.muted;
      return h("div", { style: "flex:1;min-width:120px;display:flex;flex-direction:column;align-items:center;gap:8px;position:relative;padding:0 6px;" }, [
        ...(i > 0
          ? [h("span", { "aria-hidden": "true", style: `position:absolute;top:17px;right:50%;width:100%;height:2px;background:${idx <= current ? "rgba(15,157,105,0.5)" : TOKENS.border};` })]
          : []),
        h(
          "span",
          { style: `display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:9999px;background:${circleBg};color:${circleFg};font-size:13px;font-weight:700;position:relative;z-index:1;${active ? `box-shadow:0 0 0 4px ${TOKENS.primarySoft};` : ""}` },
          done ? [iconSvg("check", 16)] : [String(idx)],
        ),
        h("span", { style: "display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center;" }, [
          h("span", { style: `font-size:13px;font-weight:${active ? 700 : 600};color:${active || done ? TOKENS.foreground : TOKENS.muted};` }, [s.a]),
          ...(s.b ? [h("span", { style: `font-size:11.5px;color:${TOKENS.faint};line-height:1.35;` }, [s.b])] : []),
        ]),
      ]);
    });
    return h("ol", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Table of contents
// ---------------------------------------------------------------------------
const tocDef: ComponentDef = {
  type: "toc",
  label: "Table of Contents",
  category: "navigation",
  icon: "List",
  description: "Anchor-linked contents list",
  keywords: ["toc", "contents", "outline", "anchors", "docs"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Entries (text / anchor)", kind: "items", columns: ["Text", "#anchor"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "toc",
    props: {
      title: "On this page",
      items: [
        { a: "Introduction", b: "#introduction" },
        { a: "Getting started", b: "#getting-started" },
        { a: "Configuration", b: "#configuration" },
        { a: "Deployment", b: "#deployment" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "16px 18px",
          "border-radius": "16px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
          "max-width": "280px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const items = readItems(node.props.items).slice(0, 12);
    return h("nav", { ...baseAttrs(node), "aria-label": str(node.props.title, "Table of contents") }, [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:12px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${TOKENS.faint};` }, [str(node.props.title)])] : []),
      h(
        "ul",
        { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px;" },
        items.map((it) =>
          h("li", {}, [
            h(
              "a",
              {
                ...canvasTab(ctx.mode),
                href: sanitizeHref(it.b),
                style: `display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:8px;font-size:13.5px;color:${TOKENS.foregroundSoft};text-decoration:none;`,
              },
              [h("span", { style: `width:5px;height:5px;border-radius:9999px;background:${TOKENS.primary};flex:none;opacity:0.7;` }), it.a],
            ),
          ]),
        ),
      ),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Back to top
// ---------------------------------------------------------------------------
const backToTopDef: ComponentDef = {
  type: "back-to-top",
  label: "Back to Top",
  category: "navigation",
  icon: "ArrowUp",
  description: "Floating scroll-to-top button",
  keywords: ["back", "top", "scroll", "float", "button"],
  container: false,
  fields: [
    { key: "label", label: "Tooltip", kind: "text" },
    { key: "size", label: "Size (px)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "back-to-top",
    props: { label: "Back to top", size: 46 },
    styles: { base: { default: { display: "flex", "justify-content": "flex-end", width: "100%" } } },
  }),
  render: (node, ctx) => {
    const size = Math.min(96, Math.max(32, Math.round(num(node.props.size, 46))));
    return h("div", baseAttrs(node), [
      h(
        "button",
        {
          type: "button",
          ...canvasTab(ctx.mode),
          "aria-label": str(node.props.label, "Back to top"),
          title: str(node.props.label, "Back to top"),
          style: `display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;border:1px solid ${TOKENS.border};background:${TOKENS.surface1};color:${TOKENS.foregroundSoft};cursor:pointer;box-shadow:0 10px 26px rgba(20,28,60,0.16);`,
        },
        [iconSvg("arrow-up", 18)],
      ),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Mobile tab bar
// ---------------------------------------------------------------------------
const mobileTabBarDef: ComponentDef = {
  type: "mobile-tab-bar",
  label: "Mobile Tab Bar",
  category: "navigation",
  icon: "Smartphone",
  description: "Bottom navigation bar for apps",
  keywords: ["mobile", "tabs", "bottom", "navigation", "app"],
  container: false,
  fields: [
    { key: "items", label: "Tabs (label / icon)", kind: "items", columns: ["Label", "Icon"] },
    { key: "active", label: "Active label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "mobile-tab-bar",
    props: {
      active: "Feed",
      items: [
        { a: "Feed", b: "house" },
        { a: "Search", b: "search" },
        { a: "Add", b: "plus" },
        { a: "Alerts", b: "bell" },
        { a: "Profile", b: "user" },
      ],
    },
    styles: { base: { default: { width: "100%", "max-width": "420px" } } },
  }),
  render: (node, ctx) => {
    const items = readItems(node.props.items).slice(0, 6);
    const active = str(node.props.active);
    return h(
      "nav",
      { ...baseAttrs(node), class: "hs-tabbar", "aria-label": "Tabs" },
      items.map((it) => {
        const isActive = it.a === active;
        return h(
          "button",
          {
            type: "button",
            ...canvasTab(ctx.mode),
            "aria-label": it.a,
            ...(isActive ? { class: "is-active", "aria-current": "page" as const } : {}),
          },
          [iconSvg(it.b || "circle-dot", 20), h("span", {}, [it.a])],
        );
      }),
    );
  },
};

// ---------------------------------------------------------------------------
// Footer (mini)
// ---------------------------------------------------------------------------
const footerMiniDef: ComponentDef = {
  type: "footer-mini",
  label: "Mini Footer",
  category: "navigation",
  icon: "PanelBottom",
  description: "Compact one-row footer",
  keywords: ["footer", "mini", "compact", "links", "bottom"],
  container: false,
  fields: [
    { key: "brand", label: "Brand", kind: "text" },
    { key: "links", label: "Links (text / href)", kind: "items", columns: ["Text", "URL"] },
    { key: "copyright", label: "Copyright", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "footer-mini",
    props: {
      brand: "Harnex",
      copyright: "© 2026 Harnex Inc.",
      links: [
        { a: "Privacy", b: "/privacy" },
        { a: "Terms", b: "/terms" },
        { a: "Contact", b: "/contact" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "align-items": "center",
          "justify-content": "space-between",
          gap: "18px",
          "flex-wrap": "wrap",
          padding: "18px 24px",
          "border-top": `1px solid ${TOKENS.border}`,
          "background-color": TOKENS.surface1,
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const links = readItems(node.props.links).slice(0, 8);
    return h("footer", baseAttrs(node), [
      h("span", { style: `display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [
        h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border-radius:7px;background:${TOKENS.primary};color:#fff;font-size:12px;` }, ["H"]),
        str(node.props.brand, "Brand"),
      ]),
      h("nav", { "aria-label": "Footer", style: "display:flex;align-items:center;gap:18px;flex-wrap:wrap;" }, links.map((l) => h("a", { ...canvasTab(ctx.mode), href: sanitizeHref(l.b), style: `font-size:13px;color:${TOKENS.muted};text-decoration:none;` }, [l.a]))),
      ...(str(node.props.copyright) ? [h("span", { style: `font-size:12px;color:${TOKENS.faint};` }, [str(node.props.copyright)])] : []),
    ]);
  },
};

export const NAVIGATION_DEFS: ComponentDef[] = [dockNavDef, stepperDef, tocDef, backToTopDef, mobileTabBarDef, footerMiniDef];
