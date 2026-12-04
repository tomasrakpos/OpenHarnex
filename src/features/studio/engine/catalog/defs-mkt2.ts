// Harnex Studio catalog — marketing, commerce & layout expansion (M5).
//
// Adds: bento grid, device frame, contact info block, review summary, login
// card, newsletter inline, comparison table, CTA banner, sticky CTA bar,
// floating action button. comparison-table / cta-banner fill the component
// gap for concepts that previously only existed as section templates
// (same precedent as hero-split, which ships as both component and
// template). Original renderers, inline styles only.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Bento grid (asymmetric feature cells, first cell featured)
// ---------------------------------------------------------------------------
const bentoGridDef: ComponentDef = {
  type: "bento-grid",
  label: "Bento Grid",
  category: "layout",
  icon: "LayoutGrid",
  description: "Asymmetric grid with a featured cell",
  keywords: ["bento", "grid", "features", "layout", "showcase", "asymmetric", "cells"],
  container: false,
  fields: [
    { key: "cells", label: "Cells", kind: "items", columns: ["Title", "Text"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "bento-grid",
    props: {
      cells: [
        { a: "One canvas, every breakpoint", b: "Edit desktop, tablet and mobile without touching desktop values." },
        { a: "Universal icons", b: "1,076 icons across 12 libraries, searchable and swappable in place." },
        { a: "Design tokens", b: "Colors, spacing and radius as live CSS variables." },
        { a: "Clean export", b: "Ship the HTML and CSS you see — no runtime required." },
        { a: "Undo everything", b: "Full history on every edit." },
      ],
    },
    styles: { base: { default: { width: "100%" } } },
  }),
  render: (node) => {
    const cells = readItems(node.props.cells).filter((c) => c.a);
    return h(
      "div",
      { ...baseAttrs(node), style: "display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;width:100%;" },
      cells.map((cell, i) => {
        const featured = i === 0 && cells.length > 2;
        return h(
          "div",
          {
            style: featured
              ? "grid-column:span 2;grid-row:span 2;display:flex;flex-direction:column;justify-content:flex-end;gap:8px;min-height:240px;padding:26px;border-radius:22px;background:linear-gradient(135deg,#5a45f2,#7c3aed 60%,#0e9bab);color:#fff;"
              : "display:flex;flex-direction:column;gap:6px;min-height:150px;padding:22px;border-radius:18px;background:#fff;border:1px solid rgba(9,12,25,0.09);",
          },
          [
            h("strong", { style: featured ? "font-size:21px;font-weight:800;letter-spacing:-0.02em;line-height:1.25;" : "font-size:14.5px;font-weight:700;color:#0b1020;" }, [cell.a]),
            ...(cell.b
              ? [h("span", { style: featured ? "font-size:13.5px;line-height:1.55;color:rgba(255,255,255,0.82);max-width:46ch;" : "font-size:12.5px;line-height:1.55;color:#5c6478;" }, [cell.b])]
              : []),
          ],
        );
      }),
    );
  },
};

// ---------------------------------------------------------------------------
// Device frame (phone / laptop / browser chrome around an image)
// ---------------------------------------------------------------------------
const deviceFrameDef: ComponentDef = {
  type: "device-frame",
  label: "Device Frame",
  category: "media",
  icon: "Smartphone",
  description: "Screenshot inside phone, laptop or browser",
  keywords: ["device", "mockup", "phone", "laptop", "browser", "screenshot", "frame", "iphone"],
  container: false,
  fields: [
    { key: "device", label: "Device", kind: "select", options: [
        { value: "phone", label: "Phone" },
        { value: "laptop", label: "Laptop" },
        { value: "browser", label: "Browser" },
      ] },
    { key: "image", label: "Screenshot", kind: "media" },
    { key: "url", label: "Browser URL", kind: "text", placeholder: "https://yoursite.com" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "device-frame",
    props: { device: "browser", image: "https://picsum.photos/seed/hs-device/960/600", url: "https://yoursite.com" },
    styles: { base: { default: { display: "flex", "justify-content": "center", width: "100%" } } },
  }),
  render: (node) => {
    const device = str(node.props.device, "browser");
    const image = str(node.props.image);
    const img = image
      ? h("img", { src: image, alt: "Screenshot", style: "display:block;width:100%;height:100%;object-fit:cover;background:#f2f4fa;" }, [])
      : h("div", { style: "display:flex;align-items:center;justify-content:center;width:100%;height:100%;min-height:180px;background:#f2f4fa;color:#8b92a6;font-size:13px;" }, ["Add an image"]);
    if (device === "phone") {
      return h("div", { ...baseAttrs(node), style: "display:flex;justify-content:center;width:100%;" }, [
        h("div", { style: "position:relative;width:250px;padding:12px;border-radius:40px;background:#0b1020;box-shadow:0 24px 60px rgba(11,16,32,0.35);" }, [
          h("div", { style: "position:absolute;top:20px;left:50%;transform:translateX(-50%);width:84px;height:22px;border-radius:9999px;background:#0b1020;z-index:2;" }, []),
          h("div", { style: "height:430px;border-radius:30px;overflow:hidden;background:#f2f4fa;" }, [img]),
        ]),
      ]);
    }
    if (device === "laptop") {
      return h("div", { ...baseAttrs(node), style: "display:flex;flex-direction:column;align-items:center;width:100%;" }, [
        h("div", { style: "width:100%;max-width:640px;padding:14px 14px 0;border-radius:18px 18px 0 0;background:#0b1020;box-shadow:0 24px 60px rgba(11,16,32,0.3);" }, [
          h("div", { style: "aspect-ratio:16/10;border-radius:8px;overflow:hidden;background:#f2f4fa;" }, [img]),
        ]),
        h("div", { style: "width:112%;max-width:760px;height:16px;border-radius:0 0 14px 14px;background:linear-gradient(#1a2038,#0b1020);box-shadow:0 14px 30px rgba(11,16,32,0.3);" }, []),
      ]);
    }
    return h("div", { ...baseAttrs(node), style: "display:flex;justify-content:center;width:100%;" }, [
      h("div", { style: "width:100%;max-width:680px;border-radius:14px;overflow:hidden;background:#fff;border:1px solid rgba(9,12,25,0.12);box-shadow:0 20px 50px rgba(20,28,60,0.16);" }, [
        h("div", { style: "display:flex;align-items:center;gap:8px;padding:10px 14px;background:#f2f4fa;border-bottom:1px solid rgba(9,12,25,0.08);" }, [
          h("span", { style: "display:flex;gap:5px;flex:none;" }, [
            h("span", { style: "width:10px;height:10px;border-radius:9999px;background:#ef4444;" }, []),
            h("span", { style: "width:10px;height:10px;border-radius:9999px;background:#f59e0b;" }, []),
            h("span", { style: "width:10px;height:10px;border-radius:9999px;background:#0f9d69;" }, []),
          ]),
          h("span", { style: "flex:1;min-width:0;padding:5px 12px;border-radius:8px;background:#fff;border:1px solid rgba(9,12,25,0.08);font-size:11.5px;color:#5c6478;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, [str(node.props.url, "https://yoursite.com")]),
        ]),
        h("div", { style: "aspect-ratio:16/10;background:#f2f4fa;" }, [img]),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Contact info block (icon rows parsed from labels)
// ---------------------------------------------------------------------------
const CONTACT_ICON_RULES: Array<[RegExp, string]> = [
  [/address|location|visit|office/i, "map-pin"],
  [/phone|tel|call|whatsapp/i, "phone"],
  [/mail|email|e-mail/i, "mail"],
  [/hour|time|open|schedule/i, "clock"],
  [/web|site|url|http/i, "globe"],
];

const contactInfoBlockDef: ComponentDef = {
  type: "contact-info-block",
  label: "Contact Info",
  category: "cards",
  icon: "MapPin",
  description: "Address, phone, email & hours with icons",
  keywords: ["contact", "address", "phone", "email", "hours", "location", "footer", "info"],
  container: false,
  fields: [
    { key: "heading", label: "Heading", kind: "text" },
    { key: "items", label: "Details", kind: "items", columns: ["Label", "Value"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "contact-info-block",
    props: {
      heading: "Get in touch",
      items: [
        { a: "Address", b: "1 Market Street, San Francisco, CA" },
        { a: "Phone", b: "+1 (555) 010-2030" },
        { a: "Email", b: "hello@yoursite.com" },
        { a: "Hours", b: "Mon–Fri, 9:00–18:00" },
      ],
    },
    styles: {
      base: {
        default: { display: "flex", "flex-direction": "column", gap: "14px", width: "100%" },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).filter((i) => i.a || i.b);
    return h("div", baseAttrs(node), [
      ...(str(node.props.heading) ? [h("strong", { style: "font-size:16.5px;font-weight:800;letter-spacing:-0.015em;color:#0b1020;" }, [str(node.props.heading)])] : []),
      h("ul", { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px;" }, items.map((item, i) => {
        const icon = CONTACT_ICON_RULES.find(([re]) => re.test(item.a))?.[1] ?? "info";
        return h("li", { style: "display:flex;align-items:flex-start;gap:11px;" }, [
          h(
            "span",
            { style: "flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:10px;background:rgba(90,69,242,0.09);color:#5a45f2;" },
            [iconSvg(icon, 16)],
          ),
          h("span", { style: "display:flex;flex-direction:column;line-height:1.35;min-width:0;" }, [
            h("span", { style: "font-size:11.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#8b92a6;" }, [item.a]),
            h("span", { style: "font-size:13.5px;color:#2a3147;" }, [item.b]),
          ]),
        ]);
      })),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Review summary (aggregate rating + distribution)
// ---------------------------------------------------------------------------
const reviewSummaryDef: ComponentDef = {
  type: "review-summary",
  label: "Review Summary",
  category: "ecommerce",
  icon: "Star",
  description: "Average rating with star distribution bars",
  keywords: ["review", "summary", "rating", "stars", "distribution", "aggregate", "product"],
  container: false,
  fields: [
    { key: "average", label: "Average", kind: "number" },
    { key: "count", label: "Total reviews", kind: "number" },
    { key: "distribution", label: "Distribution", kind: "items", columns: ["Stars", "Count"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "review-summary",
    props: {
      average: 4.7,
      count: 1284,
      distribution: [
        { a: "5", b: "980" },
        { a: "4", b: "210" },
        { a: "3", b: "64" },
        { a: "2", b: "18" },
        { a: "1", b: "12" },
      ],
    },
    styles: {
      base: {
        default: { display: "flex", gap: "26px", "align-items": "center", "flex-wrap": "wrap", width: "100%", padding: "22px", "border-radius": "18px", background: "#fff", border: `1px solid ${TOKENS.border}` },
      },
    },
  }),
  render: (node) => {
    const average = Math.max(0, Math.min(5, num(node.props.average, 4.7)));
    const count = Math.max(0, Math.min(9999999, Math.round(num(node.props.count, 0))));
    const rows = readItems(node.props.distribution)
      .map((row) => {
        const stars = Math.max(1, Math.min(5, Math.round(num(row.a, 5))));
        const value = Math.max(0, Math.round(num(row.b, 0)));
        return { stars, value };
      })
      .filter((row) => row.value > 0);
    const max = Math.max(1, ...rows.map((r) => r.value));
    const stars = (filled: number, size = 16): VNode[] => {
      const out: VNode[] = [];
      for (let i = 1; i <= 5; i++) {
        out.push(h("span", { style: `display:inline-flex;color:${i <= filled ? "#f59e0b" : "rgba(9,12,25,0.16)"};` }, [iconSvg("star", size)]));
      }
      return out;
    };
    return h("div", baseAttrs(node), [
      h("div", { style: "display:flex;flex-direction:column;gap:6px;align-items:center;flex:none;" }, [
        h("span", { style: "font-size:38px;font-weight:800;letter-spacing:-0.03em;color:#0b1020;line-height:1;" }, [average.toFixed(1)]),
        h("div", { style: "display:inline-flex;" }, stars(Math.round(average))),
        h("span", { style: "font-size:12px;color:#8b92a6;" }, [`${count.toLocaleString("en-US")} reviews`]),
      ]),
      h("div", { style: "flex:1;min-width:200px;display:flex;flex-direction:column;gap:6px;" }, rows.slice(0, 5).map((row, i) =>
        h("div", { style: "display:flex;align-items:center;gap:9px;" }, [
          h("span", { style: "flex:none;width:12px;font-size:12px;font-weight:700;color:#5c6478;text-align:right;" }, [String(row.stars)]),
          h("span", { style: "flex:none;display:inline-flex;color:#f59e0b;" }, [iconSvg("star", 12)]),
          h("div", { style: "flex:1;height:8px;border-radius:9999px;background:rgba(9,12,25,0.07);overflow:hidden;" }, [
            h("div", { style: `height:100%;width:${Math.round((row.value / max) * 100)}%;border-radius:9999px;background:#f59e0b;` }, []),
          ]),
          h("span", { style: "flex:none;width:42px;font-size:11.5px;color:#8b92a6;text-align:right;font-variant-numeric:tabular-nums;" }, [String(row.value)]),
        ]),
      )),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Login card (email + password; hooks into the export form runtime)
// ---------------------------------------------------------------------------
const loginCardDef: ComponentDef = {
  type: "login-card",
  label: "Login Card",
  category: "forms",
  icon: "LogIn",
  description: "Sign-in card with social providers",
  keywords: ["login", "sign in", "auth", "account", "password", "form", "signin"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "subtitle", label: "Subtitle", kind: "text" },
    { key: "submitLabel", label: "Submit label", kind: "text", placeholder: "Sign in" },
    { key: "showSocial", label: "Show social buttons", kind: "boolean" },
    { key: "socialLabels", label: "Social labels (comma separated)", kind: "text", placeholder: "Google, GitHub, Apple" },
    { key: "forgotLabel", label: "Forgot password label", kind: "text", placeholder: "Forgot password?" },
    { key: "signupText", label: "Signup prompt", kind: "text", placeholder: "New here? Create an account" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "login-card",
    props: {
      title: "Welcome back",
      subtitle: "Sign in to your workspace",
      submitLabel: "Sign in",
      showSocial: true,
      socialLabels: "Google, GitHub, Apple",
      forgotLabel: "Forgot password?",
      signupText: "New here? Create an account",
    },
    styles: {
      base: {
        default: { width: "100%", "max-width": "400px", display: "flex", "justify-content": "center" },
      },
    },
  }),
  render: (node, ctx) => {
    const socials = str(node.props.socialLabels, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 3);
    return h("div", { ...baseAttrs(node), style: "width:100%;max-width:400px;display:flex;justify-content:center;" }, [
      h("form", {
        class: "hs-field",
        "data-hs-form": "1",
        "data-hs-success": "Welcome back!",
        style: "width:100%;display:flex;flex-direction:column;gap:13px;padding:30px;border-radius:22px;background:#fff;border:1px solid rgba(9,12,25,0.1);box-shadow:0 18px 44px rgba(20,28,60,0.1);",
      }, [
        h("div", { style: "display:flex;flex-direction:column;gap:4px;" }, [
          h("strong", { style: "font-size:19px;font-weight:800;letter-spacing:-0.02em;color:#0b1020;" }, [str(node.props.title, "Welcome back")]),
          ...(str(node.props.subtitle) ? [h("span", { style: "font-size:13px;color:#5c6478;" }, [str(node.props.subtitle)])] : []),
        ]),
        ...(node.props.showSocial && socials.length
          ? [
              h("div", { style: "display:flex;gap:8px;" }, socials.map((label, i) =>
                h(
                  "button",
                  {
                    type: "button",
                    style: "flex:1;padding:9px 6px;border-radius:10px;border:1.5px solid rgba(9,12,25,0.13);background:#fff;color:#2a3147;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;",
                    ...canvasTab(ctx.mode),
                  },
                  [label],
                ),
              )),
              h("div", { style: "display:flex;align-items:center;gap:10px;color:#8b92a6;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;" }, [
                h("span", { style: "flex:1;height:1px;background:rgba(9,12,25,0.1);" }, []),
                "or",
                h("span", { style: "flex:1;height:1px;background:rgba(9,12,25,0.1);" }, []),
              ]),
            ]
          : []),
        h("label", { style: "display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;color:#2a3147;" }, [
          "Email",
          h("input", { type: "email", name: "email", placeholder: "you@example.com", autocomplete: "email", style: "padding:11px 14px;border-radius:11px;border:1.5px solid rgba(9,12,25,0.14);background:#fff;font:inherit;font-size:13.5px;color:#0b1020;outline:none;", ...canvasTab(ctx.mode) }),
        ]),
        h("label", { style: "display:flex;flex-direction:column;gap:5px;font-size:12.5px;font-weight:600;color:#2a3147;" }, [
          "Password",
          h("input", { type: "password", name: "password", placeholder: "••••••••", autocomplete: "current-password", style: "padding:11px 14px;border-radius:11px;border:1.5px solid rgba(9,12,25,0.14);background:#fff;font:inherit;font-size:13.5px;color:#0b1020;outline:none;", ...canvasTab(ctx.mode) }),
        ]),
        ...(str(node.props.forgotLabel)
          ? [h("a", { href: "#", style: "align-self:flex-end;font-size:12px;font-weight:600;color:#5a45f2;text-decoration:none;", ...canvasTab(ctx.mode) }, [str(node.props.forgotLabel)])]
          : []),
        h(
          "button",
          { type: "submit", style: "padding:12px;border-radius:11px;border:0;background:#5a45f2;color:#fff;font:inherit;font-size:14px;font-weight:700;cursor:pointer;box-shadow:0 8px 20px rgba(90,69,242,0.3);", ...canvasTab(ctx.mode) },
          [str(node.props.submitLabel, "Sign in")],
        ),
        ...(str(node.props.signupText)
          ? [h("p", { style: "margin:0;text-align:center;font-size:12.5px;color:#5c6478;" }, [str(node.props.signupText)])]
          : []),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Newsletter inline (heading + email row + privacy note)
// ---------------------------------------------------------------------------
const newsletterInlineDef: ComponentDef = {
  type: "newsletter-inline",
  label: "Newsletter Inline",
  category: "forms",
  icon: "Mail",
  description: "Email capture row: field + subscribe",
  keywords: ["newsletter", "subscribe", "email", "signup", "mailing", "form", "capture"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "placeholder", label: "Placeholder", kind: "text" },
    { key: "button", label: "Button label", kind: "text" },
    { key: "privacy", label: "Privacy note", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "newsletter-inline",
    props: {
      title: "Get design tips in your inbox",
      placeholder: "you@example.com",
      button: "Subscribe",
      privacy: "No spam — unsubscribe anytime.",
    },
    styles: { base: { default: { width: "100%" } } },
  }),
  render: (node, ctx) =>
    h("div", { ...baseAttrs(node), style: "display:flex;flex-direction:column;gap:12px;width:100%;" }, [
      ...(str(node.props.title) ? [h("strong", { style: "font-size:15.5px;font-weight:700;color:#0b1020;" }, [str(node.props.title)])] : []),
      h("form", {
        class: "hs-field",
        "data-hs-form": "1",
        "data-hs-success": "You're subscribed!",
        style: "display:flex;gap:8px;flex-wrap:wrap;",
      }, [
        h("input", {
          type: "email",
          name: "email",
          placeholder: str(node.props.placeholder, "you@example.com"),
          autocomplete: "email",
          style: "flex:1;min-width:180px;padding:11px 14px;border-radius:11px;border:1.5px solid rgba(9,12,25,0.14);background:#fff;font:inherit;font-size:13.5px;color:#0b1020;outline:none;",
          ...canvasTab(ctx.mode),
        }),
        h(
          "button",
          { type: "submit", style: "padding:11px 22px;border-radius:11px;border:0;background:#5a45f2;color:#fff;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer;box-shadow:0 6px 16px rgba(90,69,242,0.28);", ...canvasTab(ctx.mode) },
          [str(node.props.button, "Subscribe")],
        ),
      ]),
      ...(str(node.props.privacy) ? [h("span", { style: "font-size:12px;color:#8b92a6;" }, [str(node.props.privacy)])] : []),
    ]),
};

// ---------------------------------------------------------------------------
// Comparison table (feature × plan grid)
// ---------------------------------------------------------------------------
const comparisonTableDef: ComponentDef = {
  type: "comparison-table",
  label: "Comparison Table",
  category: "marketing",
  icon: "Table",
  description: "Feature × plan comparison grid",
  keywords: ["comparison", "plans", "features", "pricing", "table", "versus", "compare"],
  container: false,
  fields: [
    { key: "plans", label: "Plan names", kind: "items", columns: ["Plan", ""] },
    { key: "rows", label: "Feature rows", kind: "items", columns: ["Feature", "Values (comma separated)"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "comparison-table",
    props: {
      plans: [
        { a: "Free", b: "" },
        { a: "Pro", b: "" },
        { a: "Team", b: "" },
      ],
      rows: [
        { a: "Projects", b: "1, unlimited, unlimited" },
        { a: "Custom domains", b: "no, yes, yes" },
        { a: "Priority support", b: "no, no, yes" },
      ],
    },
    styles: {
      base: {
        default: { width: "100%", "border-radius": "16px", overflow: "hidden", border: `1px solid ${TOKENS.border}`, background: "#fff" },
      },
    },
  }),
  render: (node) => {
    const plans = readItems(node.props.plans).filter((p) => p.a);
    const rows = readItems(node.props.rows).filter((r) => r.a);
    const cell = (value: string): VNode => {
      const v = value.trim().toLowerCase();
      if (v === "yes" || v === "✓") return h("span", { style: "display:inline-flex;color:#0f9d69;" }, [iconSvg("check", 15)]);
      if (v === "no" || v === "✗" || v === "-") return h("span", { style: "display:inline-flex;color:#c3c8d6;" }, [iconSvg("minus", 15)]);
      return h("span", { style: "font-weight:600;color:#2a3147;font-size:13px;" }, [value.trim()]);
    };
    return h("table", { ...baseAttrs(node), class: "hs-table" }, [
      h("thead", {}, [
        h("tr", {}, [
          h("th", { style: "width:34%;" }, ["Feature"]),
          ...plans.map((plan, i) => h("th", {}, [plan.a])),
        ]),
      ]),
      h(
        "tbody",
        {},
        rows.map((row, i) =>
          h("tr", {}, [
            h("td", { style: "font-weight:600;color:#0b1020;" }, [row.a]),
            ...row.b
              .split(",")
              .slice(0, Math.max(plans.length, 1))
              .map((value, j) => h("td", {}, [cell(value)])),
          ]),
        ),
      ),
    ]);
  },
};

// ---------------------------------------------------------------------------
// CTA banner (full-width gradient call-to-action band)
// ---------------------------------------------------------------------------
const ctaBannerDef: ComponentDef = {
  type: "cta-banner",
  label: "CTA Banner",
  category: "marketing",
  icon: "Megaphone",
  description: "Gradient call-to-action band with buttons",
  keywords: ["cta", "banner", "call to action", "signup", "promo", "conversion", "band"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    { key: "primary", label: "Primary button", kind: "text" },
    { key: "secondary", label: "Secondary button", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "cta-banner",
    props: {
      title: "Ready to build something great?",
      text: "Start free — no credit card required. Upgrade whenever you're ready.",
      primary: "Get started",
      secondary: "Talk to sales",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "16px",
          padding: "48px 32px",
          "border-radius": "24px",
          background: "linear-gradient(120deg, #5a45f2, #7c3aed 55%, #0e9bab)",
          color: "#fff",
          "text-align": "center",
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) =>
    h("div", baseAttrs(node), [
      h("strong", { style: "font-size:24px;font-weight:800;letter-spacing:-0.02em;" }, [str(node.props.title, "Call to action")]),
      ...(str(node.props.text) ? [h("p", { style: "margin:0;font-size:14.5px;opacity:0.88;max-width:52ch;line-height:1.6;" }, [str(node.props.text)])] : []),
      h("div", { style: "display:flex;gap:10px;flex-wrap:wrap;justify-content:center;margin-top:6px;" }, [
        ...(str(node.props.primary)
          ? [
              h(
                "button",
                {
                  type: "button",
                  style: "padding:11px 22px;border-radius:12px;border:0;background:#fff;color:#3b2bd6;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer;box-shadow:0 8px 20px rgba(11,16,32,0.22);",
                  ...canvasTab(ctx.mode),
                },
                [str(node.props.primary)],
              ),
            ]
          : []),
        ...(str(node.props.secondary)
          ? [
              h(
                "button",
                {
                  type: "button",
                  style: "padding:11px 22px;border-radius:12px;border:1.5px solid rgba(255,255,255,0.55);background:transparent;color:#fff;font:inherit;font-size:13.5px;font-weight:600;cursor:pointer;",
                  ...canvasTab(ctx.mode),
                },
                [str(node.props.secondary)],
              ),
            ]
          : []),
      ]),
    ]),
};

// ---------------------------------------------------------------------------
// Sticky CTA bar (floating pill; sticky on canvas, fixed on export)
// ---------------------------------------------------------------------------
const stickyCtaBarDef: ComponentDef = {
  type: "sticky-cta-bar",
  label: "Sticky CTA Bar",
  category: "marketing",
  icon: "MousePointerClick",
  description: "Floating bottom call-to-action bar",
  keywords: ["sticky", "cta", "bar", "floating", "bottom", "conversion", "banner"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "text" },
    { key: "button", label: "Button label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "sticky-cta-bar",
    props: { title: "Harnex Pro", text: "Unlock every component and export without limits.", button: "Upgrade" },
    styles: { base: { default: { width: "100%" } } },
  }),
  render: (node, ctx) => {
    const floating = ctx.mode === "canvas" ? "position:sticky;bottom:16px;" : "position:fixed;bottom:16px;left:50%;transform:translateX(-50%);z-index:9990;";
    return h("div", { ...baseAttrs(node), style: `${floating}width:${ctx.mode === "canvas" ? "100%" : "min(680px, calc(100vw - 32px))"};` }, [
      h("div", {
        style: "display:flex;align-items:center;gap:14px;padding:13px 14px 13px 22px;border-radius:18px;background:rgba(11,16,32,0.92);border:1px solid rgba(255,255,255,0.12);box-shadow:0 18px 44px rgba(8,10,25,0.4);backdrop-filter:blur(12px);flex-wrap:wrap;",
      }, [
        h("div", { style: "display:flex;flex-direction:column;gap:1px;flex:1;min-width:180px;" }, [
          ...(str(node.props.title) ? [h("strong", { style: "font-size:13.5px;font-weight:700;color:#fff;" }, [str(node.props.title)])] : []),
          ...(str(node.props.text) ? [h("span", { style: "font-size:12px;color:rgba(255,255,255,0.65);" }, [str(node.props.text)])] : []),
        ]),
        h(
          "button",
          { type: "button", style: "flex:none;padding:10px 20px;border-radius:11px;border:0;background:#fff;color:#0b1020;font:inherit;font-size:13px;font-weight:700;cursor:pointer;", ...canvasTab(ctx.mode) },
          [str(node.props.button, "Upgrade")],
        ),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Floating action button
// ---------------------------------------------------------------------------
const floatingActionDef: ComponentDef = {
  type: "floating-action",
  label: "Floating Action",
  category: "buttons",
  icon: "Sparkles",
  description: "Circular action button pinned to a corner",
  keywords: ["floating", "fab", "action", "button", "corner", "mobile", "quick"],
  container: false,
  fields: [
    { key: "icon", label: "Icon", kind: "icon" },
    { key: "label", label: "Accessible label", kind: "text", placeholder: "New project" },
    { key: "corner", label: "Corner", kind: "select", options: [
        { value: "bottom-right", label: "Bottom right" },
        { value: "bottom-left", label: "Bottom left" },
        { value: "top-right", label: "Top right" },
      ] },
    { key: "size", label: "Size (px)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "floating-action",
    props: { icon: "plus", label: "New project", corner: "bottom-right", size: 56 },
    styles: { base: { default: { width: "100%" } } },
  }),
  render: (node, ctx) => {
    const size = Math.max(40, Math.min(88, Math.round(num(node.props.size, 56))));
    const corner = str(node.props.corner, "bottom-right");
    const vertical = corner.startsWith("top") ? "top:20px;" : "bottom:20px;";
    const horizontal = corner.endsWith("left") ? "left:20px;" : "right:20px;";
    const position = ctx.mode === "canvas" ? "absolute" : "fixed";
    return h("div", { ...baseAttrs(node), style: `width:100%;position:relative;min-height:${size + 40}px;` }, [
      h(
        "button",
        {
          type: "button",
          "aria-label": str(node.props.label, "Action"),
          title: str(node.props.label, "Action"),
          style: `position:${position};${vertical}${horizontal}z-index:9990;display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;border:0;background:linear-gradient(135deg,#5a45f2,#7c3aed);color:#fff;cursor:pointer;box-shadow:0 12px 28px rgba(90,69,242,0.45);`,
          ...canvasTab(ctx.mode),
        },
        [iconSvg(str(node.props.icon, "plus"), Math.round(size * 0.42))],
      ),
    ]);
  },
};

export const MKT2_DEFS: ComponentDef[] = [
  bentoGridDef,
  deviceFrameDef,
  contactInfoBlockDef,
  reviewSummaryDef,
  loginCardDef,
  newsletterInlineDef,
  comparisonTableDef,
  ctaBannerDef,
  stickyCtaBarDef,
  floatingActionDef,
];