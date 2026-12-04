// Harnex Studio catalog — form & input component definitions.
//
// Pattern inspiration only: shadcn/ui input-otp & field, daisyUI otp/range/
// validator, Flowbite input-counter, react-bits PromptBar/CurvedInput.

import type { ComponentDef } from "../registry";
import { h } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// OTP / verification code input
// ---------------------------------------------------------------------------
const otpInputDef: ComponentDef = {
  type: "otp-input",
  label: "OTP Input",
  category: "forms",
  icon: "Keyboard",
  description: "Verification code boxes",
  keywords: ["otp", "verification", "code", "2fa"],
  container: false,
  fields: [
    { key: "digits", label: "Digits", kind: "number" },
    { key: "label", label: "Label", kind: "text" },
    { key: "helper", label: "Helper text", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "otp-input",
    props: { digits: 6, label: "Verification code", helper: "We sent a 6-digit code to your email." },
    styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "10px", width: "100%", "max-width": "360px" } } },
  }),  render: (node) => {
    const digits = Math.min(10, Math.max(3, Math.round(num(node.props.digits, 6))));
    const boxes: ReturnType<typeof h>[] = [];
    for (let i = 0; i < digits; i++) {
      boxes.push(
        h("input", {
          ...canvasTab("canvas"),
          type: "text",
          inputmode: "numeric",
          autocomplete: i === 0 ? "one-time-code" : "off",
          maxlength: "1",
          "aria-label": `Digit ${i + 1}`,
          style: `width:44px;height:52px;text-align:center;font-size:20px;font-weight:700;border-radius:12px;border:1.5px solid ${TOKENS.border};background:${TOKENS.surface1};color:${TOKENS.foreground};outline:none;`,
        }),
      );
    }
    const children = [
      ...(str(node.props.label) ? [h("label", { style: `font-size:13px;font-weight:600;color:${TOKENS.foregroundSoft};` }, [str(node.props.label)])] : []),
      h("div", { style: "display:flex;gap:8px;flex-wrap:wrap;" }, boxes),
      ...(str(node.props.helper) ? [h("p", { style: `font-size:12.5px;color:${TOKENS.muted};margin:0;` }, [str(node.props.helper)])] : []),
    ];
    return h("div", { ...baseAttrs(node) }, children);
  },
};

// ---------------------------------------------------------------------------
// Tags input (chips editor, visual)
// ---------------------------------------------------------------------------
const tagsInputDef: ComponentDef = {
  type: "tags-input",
  label: "Tags Input",
  category: "forms",
  icon: "Tag",
  description: "Chip-style tag editor field",
  keywords: ["tags", "chips", "keywords", "input"],
  container: false,
  fields: [
    { key: "label", label: "Label", kind: "text" },
    { key: "tags", label: "Tags", kind: "items", columns: ["Tag", ""] },
    { key: "placeholder", label: "Placeholder", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "tags-input",
    props: {
      label: "Topics",
      tags: [
        { a: "Design", b: "" },
        { a: "Engineering", b: "" },
        { a: "Product", b: "" },
      ],
      placeholder: "Add a topic…",
    },
    styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "8px", width: "100%", "max-width": "420px" } } },
  }),
  render: (node) => {
    const tags = readItems(node.props.tags).map((t) => t.a).filter(Boolean).slice(0, 12);
    const chips = tags.map(
      (t) =>
        h(
          "span",
          { style: `display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:9px;background:${TOKENS.primarySoft};color:${TOKENS.primary};font-size:12.5px;font-weight:600;` },
          [t, h("span", { style: "display:inline-flex;opacity:0.7;" }, [iconSvg("x", 12)])],
        ),
    );
    return h("div", { ...baseAttrs(node) }, [
      ...(str(node.props.label) ? [h("label", { style: `font-size:13px;font-weight:600;color:${TOKENS.foregroundSoft};` }, [str(node.props.label)])] : []),
      h(
        "div",
        { style: `display:flex;flex-wrap:wrap;gap:7px;padding:10px 12px;border-radius:13px;border:1.5px solid ${TOKENS.border};background:${TOKENS.surface1};min-height:48px;align-items:center;` },
        [
          ...chips,
          h("input", {
            ...canvasTab("canvas"),
            type: "text",
            placeholder: str(node.props.placeholder, "Add…"),
            style: "flex:1;min-width:90px;border:0;outline:none;background:transparent;font:inherit;font-size:13.5px;color:#0b1020;",
          }),
        ],
      ),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Quantity stepper
// ---------------------------------------------------------------------------
const quantityStepperDef: ComponentDef = {
  type: "quantity-stepper",
  label: "Quantity Stepper",
  category: "ecommerce",
  icon: "SlidersHorizontal",
  description: "Minus / value / plus control",
  keywords: ["quantity", "counter", "stepper", "cart"],
  container: false,
  fields: [
    { key: "value", label: "Quantity", kind: "number" },
    { key: "min", label: "Min", kind: "number" },
    { key: "max", label: "Max", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "quantity-stepper",
    props: { value: 1, min: 1, max: 99 },
    styles: {
      base: {
        default: {
          display: "inline-flex",
          "align-items": "center",
          gap: "2px",
          padding: "4px",
          "border-radius": "12px",
          border: `1.5px solid ${TOKENS.border}`,
          "background-color": TOKENS.surface1,
          width: "fit-content",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const btn = (glyph: string, label: string) =>
      h(
        "button",
        { type: "button", ...canvasTab(ctx.mode), "aria-label": label, style: `display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border:0;background:transparent;color:${TOKENS.foregroundSoft};cursor:pointer;border-radius:9px;` },
        [iconSvg(glyph, 15)],
      );
    return h("div", baseAttrs(node), [
      btn("minus", "Decrease quantity"),
      h("span", { style: `min-width:34px;text-align:center;font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;` }, [String(Math.round(num(node.props.value, 1)))]),
      btn("plus", "Increase quantity"),
    ]);
  },
};

export const FORMS_DEFS: ComponentDef[] = [otpInputDef, tagsInputDef, quantityStepperDef];
