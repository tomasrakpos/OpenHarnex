// Harnex Studio catalog — e-commerce component definitions.
//
// Pattern inspiration only: daisyUI chat/badge/progress, MUI commerce
// patterns, Flowbite product cards. Original native renderers.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Cart summary
// ---------------------------------------------------------------------------
const cartSummaryDef: ComponentDef = {
  type: "cart-summary",
  label: "Cart Summary",
  category: "ecommerce",
  icon: "ShoppingCart",
  description: "Order lines + totals panel",
  keywords: ["cart", "summary", "checkout", "totals", "order"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "lines", label: "Lines (item / price)", kind: "items", columns: ["Item", "Price"] },
    { key: "shipping", label: "Shipping", kind: "text", placeholder: "$5.00" },
    { key: "tax", label: "Tax", kind: "text", placeholder: "$8.40" },
    { key: "total", label: "Total", kind: "text", placeholder: "$102.40" },
    { key: "cta", label: "Button label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "cart-summary",
    props: {
      title: "Order summary",
      lines: [
        { a: "Aurora Desk Lamp × 1", b: "$89.00" },
        { a: "Desk Mat × 1", b: "$24.00" },
      ],
      shipping: "$5.00",
      tax: "$8.40",
      total: "$126.40",
      cta: "Checkout",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "14px",
          padding: "24px",
          "border-radius": "18px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": TOKENS.shadow,
          width: "100%",
          "max-width": "420px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const lines = readItems(node.props.lines).slice(0, 10);
    const row = (label: string, value: string, strong = false): VNode =>
      h("div", { style: `display:flex;justify-content:space-between;gap:12px;font-size:${strong ? "16px" : "13.5px"};font-weight:${strong ? 800 : 500};color:${strong ? TOKENS.foreground : TOKENS.muted};` }, [
        h("span", {}, [label]),
        h("span", { style: strong ? "" : `font-variant-numeric:tabular-nums;color:${TOKENS.foregroundSoft};` }, [value]),
      ]);
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("strong", { style: `font-size:15px;font-weight:700;` }, [str(node.props.title)]));
    children.push(h("div", { style: "display:flex;flex-direction:column;gap:9px;" }, lines.map((l) => row(l.a, l.b))));
    children.push(h("hr", { style: `border:0;border-top:1px solid ${TOKENS.border};margin:2px 0;` }));
    if (str(node.props.shipping)) children.push(row("Shipping", str(node.props.shipping)));
    if (str(node.props.tax)) children.push(row("Tax", str(node.props.tax)));
    if (str(node.props.total)) children.push(row("Total", str(node.props.total), true));
    children.push(
      h(
        "button",
        {
          type: "button",
          ...canvasTab(ctx.mode),
          style: `display:inline-flex;align-items:center;justify-content:center;gap:8px;margin-top:4px;padding:13px 20px;border-radius:13px;border:0;background:${TOKENS.primary};color:#fff;font:inherit;font-size:14.5px;font-weight:700;cursor:pointer;box-shadow:0 8px 20px rgba(90,69,242,0.3);`,
        },
        [iconSvg("credit-card", 16), str(node.props.cta, "Checkout")],
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Coupon box
// ---------------------------------------------------------------------------
const couponBoxDef: ComponentDef = {
  type: "coupon-box",
  label: "Coupon Box",
  category: "ecommerce",
  icon: "Ticket",
  description: "Discount code input + apply",
  keywords: ["coupon", "discount", "promo", "code", "voucher"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "placeholder", label: "Placeholder", kind: "text" },
    { key: "buttonLabel", label: "Button label", kind: "text" },
    { key: "note", label: "Note", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "coupon-box",
    props: {
      title: "Have a coupon?",
      placeholder: "Enter code (e.g. WELCOME10)",
      buttonLabel: "Apply",
      note: "One coupon per order. Excludes sale items.",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "20px",
          "border-radius": "16px",
          border: `1.5px dashed ${TOKENS.border}`,
          "background-color": TOKENS.surface2,
          width: "100%",
          "max-width": "420px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("strong", { style: "font-size:14px;font-weight:700;" }, [str(node.props.title)]));
    children.push(
      h("div", { style: "display:flex;gap:8px;" }, [
        h("input", {
          type: "text",
          ...canvasTab("canvas"),
          placeholder: str(node.props.placeholder, "Code"),
          style: `flex:1;min-width:0;padding:11px 14px;border-radius:11px;border:1.5px solid ${TOKENS.border};background:${TOKENS.surface1};font:inherit;font-size:13.5px;outline:none;color:${TOKENS.foreground};text-transform:uppercase;`,
        }),
        h("button", { type: "button", ...canvasTab(ctx.mode), style: `padding:11px 18px;border-radius:11px;border:0;background:${TOKENS.foreground};color:#fff;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer;white-space:nowrap;` }, [str(node.props.buttonLabel, "Apply")]),
      ]),
    );
    if (str(node.props.note)) children.push(h("span", { style: `font-size:12px;color:${TOKENS.faint};` }, [str(node.props.note)]));
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Free shipping meter
// ---------------------------------------------------------------------------
const shippingMeterDef: ComponentDef = {
  type: "shipping-meter",
  label: "Free Shipping Meter",
  category: "ecommerce",
  icon: "Truck",
  description: "Progress toward a threshold",
  keywords: ["shipping", "free", "progress", "threshold", "cart"],
  container: false,
  fields: [
    { key: "current", label: "Cart total", kind: "number" },
    { key: "threshold", label: "Free shipping at", kind: "number" },
    { key: "currency", label: "Currency symbol", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "shipping-meter",
    props: { current: 68, threshold: 90, currency: "$" },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "10px",
          padding: "18px 20px",
          "border-radius": "16px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
          "max-width": "420px",
        },
      },
    },
  }),
  render: (node) => {
    const current = Math.max(0, num(node.props.current, 0));
    const threshold = Math.max(1, num(node.props.threshold, 100));
    const cur = str(node.props.currency, "$");
    const pct = Math.min(100, Math.round((current / threshold) * 100));
    const done = current >= threshold;
    return h("div", baseAttrs(node), [
      h("div", { style: `display:flex;align-items:center;gap:9px;font-size:13.5px;font-weight:600;color:${done ? TOKENS.success : TOKENS.foregroundSoft};` }, [
        iconSvg(done ? "circle-check" : "truck", 17),
        done ? `You've unlocked ${cur}${threshold} free shipping!` : `Add ${cur}${(threshold - current).toFixed(2)} more for free shipping`,
      ]),
      h("div", { style: `height:9px;border-radius:9999px;background:${TOKENS.surface2};overflow:hidden;` }, [
        h("div", { style: `height:100%;width:${pct}%;border-radius:9999px;background:linear-gradient(90deg,${TOKENS.primary},${TOKENS.accent});` }),
      ]),
      h("span", { style: `font-size:12px;color:${TOKENS.faint};font-variant-numeric:tabular-nums;` }, [`${cur}${current.toFixed(2)} of ${cur}${threshold.toFixed(2)}`]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Stock indicator
// ---------------------------------------------------------------------------
const stockIndicatorDef: ComponentDef = {
  type: "stock-indicator",
  label: "Stock Indicator",
  category: "ecommerce",
  icon: "PackageCheck",
  description: "Availability dot + low-stock bar",
  keywords: ["stock", "inventory", "availability", "sold", "badge"],
  container: false,
  fields: [
    {
      key: "status",
      label: "Status",
      kind: "select",
      options: [
        { value: "in", label: "In stock" },
        { value: "low", label: "Low stock" },
        { value: "out", label: "Out of stock" },
      ],
    },
    { key: "text", label: "Custom text", kind: "text", placeholder: "e.g. Only 3 left" },
    { key: "count", label: "Units left (for bar)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "stock-indicator",
    props: { status: "low", text: "", count: 4 },
    styles: { base: { default: { display: "inline-flex", "flex-direction": "column", gap: "7px", width: "fit-content" } } },
  }),
  render: (node) => {
    const status = str(node.props.status, "in");
    const safe: "in" | "low" | "out" = status === "low" || status === "out" ? status : "in";
    const colors = { in: TOKENS.success, low: "#f59e0b", out: "#ef4444" } as const;
    const labels = { in: "In stock — ships today", low: "Low stock", out: "Out of stock" } as const;
    const count = Math.max(0, Math.round(num(node.props.count, 0)));
    const children: VNode["children"] = [
      h("span", { style: `display:inline-flex;align-items:center;gap:8px;font-size:13px;font-weight:700;color:${colors[safe]};` }, [
        h("span", { style: `width:8px;height:8px;border-radius:9999px;background:${colors[safe]};box-shadow:0 0 0 3px ${colors[safe]}22;flex:none;` }),
        str(node.props.text) || labels[safe],
      ]),
    ];
    if (safe === "low" && count > 0) {
      children.push(
        h("div", { style: `height:6px;border-radius:9999px;background:${TOKENS.surface2};overflow:hidden;max-width:160px;` }, [
          h("div", { style: `height:100%;width:${Math.min(100, count * 10)}%;border-radius:9999px;background:${colors.low};` }),
        ]),
      );
    }
    return h("div", baseAttrs(node), children);
  },
};

export const ECOMMERCE_DEFS: ComponentDef[] = [cartSummaryDef, couponBoxDef, shippingMeterDef, stockIndicatorDef];
