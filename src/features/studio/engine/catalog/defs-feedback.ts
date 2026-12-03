// Harnex Studio catalog — feedback state component definitions.
//
// Pattern inspiration only: shadcn empty states, MUI Alert, daisyUI
// loading, react-bits error cards. Original native renderers.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Empty state
// ---------------------------------------------------------------------------
const emptyStateDef: ComponentDef = {
  type: "empty-state",
  label: "Empty State",
  category: "feedback",
  icon: "Inbox",
  description: "Friendly 'nothing here yet' panel",
  keywords: ["empty", "placeholder", "no results", "onboarding", "state"],
  container: false,
  fields: [
    { key: "icon", label: "Icon", kind: "icon" },
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    { key: "cta", label: "Button label", kind: "text", placeholder: "Create item" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "empty-state",
    props: {
      icon: "folder",
      title: "Nothing here yet",
      text: "When you create your first project it will show up right here. Get started in under a minute.",
      cta: "Create project",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "12px",
          padding: "48px 28px",
          "border-radius": "20px",
          "border-style": "dashed",
          "border-width": "1.5px",
          "border-color": TOKENS.border,
          "background-color": TOKENS.surface2,
          "text-align": "center",
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) =>
    h("div", baseAttrs(node), [
      h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:58px;height:58px;border-radius:17px;background:${TOKENS.surface1};color:${TOKENS.primary};box-shadow:0 6px 18px rgba(20,28,60,0.08);` }, [iconSvg(str(node.props.icon, "folder"), 26)]),
      h("strong", { style: "font-size:16.5px;font-weight:700;" }, [str(node.props.title, "Empty")]),
      ...(str(node.props.text) ? [h("p", { style: `font-size:13.5px;line-height:1.6;color:${TOKENS.muted};margin:0;max-width:42ch;` }, [str(node.props.text)])] : []),
      ...(str(node.props.cta)
        ? [
            h(
              "button",
              { type: "button", ...canvasTab(ctx.mode), style: `margin-top:6px;display:inline-flex;align-items:center;gap:8px;padding:11px 20px;border-radius:11px;border:0;background:${TOKENS.primary};color:#fff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;box-shadow:0 6px 16px rgba(90,69,242,0.28);` },
              [iconSvg("plus", 15), str(node.props.cta)],
            ),
          ]
        : []),
    ]),
};

// ---------------------------------------------------------------------------
// Error state
// ---------------------------------------------------------------------------
const errorStateDef: ComponentDef = {
  type: "error-state",
  label: "Error State",
  category: "feedback",
  icon: "ShieldAlert",
  description: "Failure panel with retry action",
  keywords: ["error", "failure", "retry", "state", "problem"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    { key: "retry", label: "Retry label", kind: "text" },
    { key: "code", label: "Error code", kind: "text", placeholder: "ERR-500" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "error-state",
    props: {
      title: "Something went wrong",
      text: "We couldn't load this section. Check your connection and try again — if the problem persists, contact support.",
      retry: "Try again",
      code: "ERR-500",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "12px",
          padding: "44px 28px",
          "border-radius": "20px",
          "background-color": "rgba(239,68,68,0.05)",
          border: "1px solid rgba(239,68,68,0.22)",
          "text-align": "center",
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const children: VNode["children"] = [
      h("span", { style: "display:inline-flex;align-items:center;justify-content:center;width:58px;height:58px;border-radius:17px;background:rgba(239,68,68,0.1);color:#ef4444;" }, [iconSvg("x-circle", 26)]),
      h("strong", { style: "font-size:16.5px;font-weight:700;color:#991b1b;" }, [str(node.props.title, "Error")]),
      ...(str(node.props.text) ? [h("p", { style: `font-size:13.5px;line-height:1.6;color:${TOKENS.muted};margin:0;max-width:46ch;` }, [str(node.props.text)])] : []),
    ];
    if (str(node.props.retry)) {
      children.push(
        h(
          "button",
          { type: "button", ...canvasTab(ctx.mode), style: `margin-top:6px;display:inline-flex;align-items:center;gap:8px;padding:11px 20px;border-radius:11px;border:1px solid rgba(239,68,68,0.35);background:transparent;color:#b91c1c;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;` },
          [iconSvg("refresh-cw", 15), str(node.props.retry)],
        ),
      );
    }
    if (str(node.props.code)) children.push(h("code", { style: `font-size:11.5px;color:${TOKENS.faint};background:${TOKENS.surface2};padding:3px 9px;border-radius:7px;` }, [str(node.props.code)]));
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Maintenance card
// ---------------------------------------------------------------------------
const maintenanceCardDef: ComponentDef = {
  type: "maintenance-card",
  label: "Maintenance Card",
  category: "feedback",
  icon: "Wrench",
  description: "Under-construction notice panel",
  keywords: ["maintenance", "construction", "wip", "coming soon", "notice"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    { key: "eta", label: "ETA badge", kind: "text", placeholder: "Back by Friday" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "maintenance-card",
    props: {
      title: "We're polishing this page",
      text: "Maintenance in progress — new components and fixes land here. Thanks for your patience.",
      eta: "Back by Friday",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          gap: "16px",
          "align-items": "flex-start",
          padding: "26px",
          "border-radius": "20px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": TOKENS.shadow,
          width: "100%",
          "max-width": "520px",
        },
      },
    },
  }),
  render: (node) =>
    h("div", baseAttrs(node), [
      h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:50px;height:50px;border-radius:15px;background:rgba(245,158,11,0.12);color:#d97706;flex:none;` }, [iconSvg("settings", 23)]),
      h("div", { style: "display:flex;flex-direction:column;gap:6px;min-width:0;" }, [
        h("strong", { style: "font-size:16px;font-weight:700;" }, [str(node.props.title, "Maintenance")]),
        ...(str(node.props.text) ? [h("p", { style: `font-size:13.5px;line-height:1.6;color:${TOKENS.muted};margin:0;` }, [str(node.props.text)])] : []),
        ...(str(node.props.eta) ? [h("span", { style: `align-self:flex-start;display:inline-flex;align-items:center;gap:6px;padding:4px 11px;border-radius:9999px;background:${TOKENS.primarySoft};color:${TOKENS.primary};font-size:12px;font-weight:700;` }, [iconSvg("clock", 12), str(node.props.eta)])] : []),
      ]),
    ]),
};

export const FEEDBACK_DEFS: ComponentDef[] = [emptyStateDef, errorStateDef, maintenanceCardDef];
