// Harnex Studio catalog — basic UI element & button definitions.
//
// Original native definitions built on the shared engine (VNode renderers,
// NodeSpec defaults, inspector fields). Pattern inspiration only: shadcn/ui
// (badge, kbd, separator, label), MUI (chips, avatar group, rating), daisyUI
// (rating, status, badge), MagicUI/react-bits (pill & counter treatments).
//
// Convention: root visuals live in `defaults().styles` (class-based CSS the
// inspector keeps editing). Prop-driven variants use runtime `hs-*` classes.

import type { ComponentDef } from "../registry";
import { sanitizeHref, sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Tag / chip
// ---------------------------------------------------------------------------
const TAG_VARIANTS = ["soft", "solid", "outline", "success", "warning", "danger"] as const;

const tagDef: ComponentDef = {
  type: "tag",
  label: "Tag",
  category: "basic",
  icon: "Tag",
  description: "Compact label chip with optional icon",
  keywords: ["chip", "pill", "label", "badge"],
  container: false,
  textProp: "text",
  fields: [
    { key: "text", label: "Label", kind: "text" },
    { key: "icon", label: "Icon", kind: "icon" },
    {
      key: "variant",
      label: "Variant",
      kind: "select",
      options: TAG_VARIANTS.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })),
    },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "tag",
    props: { text: "New", icon: "sparkles", variant: "soft" },
    styles: {
      base: {
        default: {
          display: "inline-flex",
          "align-items": "center",
          gap: "6px",
          padding: "4px 11px",
          "border-radius": "9999px",
          "font-size": "12.5px",
          "font-weight": "600",
          "line-height": "1.4",
          "white-space": "nowrap",
          width: "fit-content",
          border: "1px solid transparent",
        },
      },
    },
  }),
  render: (node) => {
    const variant = str(node.props.variant, "soft");
    const cls = `hs-tag hs-tag-${TAG_VARIANTS.includes(variant as (typeof TAG_VARIANTS)[number]) ? variant : "soft"}`;
    const children: VNode["children"] = [];
    const iconName = str(node.props.icon);
    if (iconName) children.push(iconSvg(iconName, 13));
    children.push(str(node.props.text, "Tag"));
    return h("span", { ...baseAttrs(node), class: cls }, children);
  },
};

// ---------------------------------------------------------------------------
// Counter (numeric badge)
// ---------------------------------------------------------------------------
const counterDef: ComponentDef = {
  type: "counter",
  label: "Counter",
  category: "basic",
  icon: "CircleDot",
  description: "Numeric badge for notifications & nav",
  keywords: ["badge", "notification", "count", "pill"],
  container: false,
  fields: [
    { key: "value", label: "Value", kind: "number" },
    {
      key: "tone",
      label: "Tone",
      kind: "select",
      options: [
        { value: "primary", label: "Primary" },
        { value: "success", label: "Success" },
        { value: "danger", label: "Danger" },
        { value: "neutral", label: "Neutral" },
      ],
    },
    { key: "max", label: "Cap at (99 = 99+)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "counter",
    props: { value: 12, tone: "primary", max: 99 },
    styles: {
      base: {
        default: {
          display: "inline-flex",
          "align-items": "center",
          "justify-content": "center",
          "min-width": "20px",
          height: "20px",
          padding: "0 6px",
          "border-radius": "9999px",
          color: "#ffffff",
          "font-size": "11px",
          "font-weight": "700",
          "font-variant-numeric": "tabular-nums",
          "line-height": "1",
          width: "fit-content",
        },
      },
    },
  }),
  render: (node) => {
    const tone = str(node.props.tone, "primary");
    const tones = ["primary", "success", "danger", "neutral"];
    const max = Math.max(1, num(node.props.max, 99));
    const raw = Math.max(0, Math.round(num(node.props.value, 0)));
    const label = raw > max ? `${max}+` : String(raw);
    return h("span", { ...baseAttrs(node), class: `hs-counter hs-counter-${tones.includes(tone) ? tone : "primary"}` }, [label]);
  },
};

// ---------------------------------------------------------------------------
// Avatar group
// ---------------------------------------------------------------------------
const avatarGroupDef: ComponentDef = {
  type: "avatar-group",
  label: "Avatar Group",
  category: "basic",
  icon: "Users",
  description: "Stacked team/member avatars",
  keywords: ["avatars", "team", "stack", "members"],
  container: false,
  fields: [
    { key: "members", label: "Members", kind: "items", columns: ["Name", "Image URL (optional)"] },
    { key: "size", label: "Size (px)", kind: "number" },
    { key: "overflowText", label: "Overflow label", kind: "text", placeholder: "+9" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "avatar-group",
    props: {
      members: [
        { a: "Aria Chen", b: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=120&q=80" },
        { a: "David Park", b: "https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=120&q=80" },
        { a: "Nadia Patel", b: "https://images.unsplash.com/photo-1517841905240-472988babdf9?w=120&q=80" },
        { a: "Leo Martins", b: "" },
      ],
      size: 36,
      overflowText: "+9",
    },
    styles: { base: { default: { display: "inline-flex", "align-items": "center", width: "fit-content" } } },
  }),
  render: (node) => {
    const size = Math.min(96, Math.max(20, num(node.props.size, 36)));
    const members = readItems(node.props.members).slice(0, 8);
    const initials = (name: string) =>
      name
        .split(/\s+/)
        .slice(0, 2)
        .map((w) => w.charAt(0).toUpperCase())
        .join("") || "?";
    const circles: VNode["children"] = members.map((m, i) => {
      const src = sanitizeMediaSrc(m.b);
      const child: VNode["children"] = src
        ? [h("img", { src, alt: str(m.a, `Member ${i + 1}`), style: "width:100%;height:100%;object-fit:cover;border-radius:9999px;display:block;" })]
        : [str(initials(m.a))];
      return h(
        "span",
        {
          style: `display:inline-flex;align-items:center;justify-content:center;width:${size}px;height:${size}px;border-radius:9999px;border:2px solid ${TOKENS.surface1};background:${i % 2 ? "linear-gradient(135deg,#0e9bab,#5a45f2)" : "linear-gradient(135deg,#5a45f2,#a855f7)"};color:#fff;font-size:${Math.round(size * 0.38)}px;font-weight:700;margin-inline-start:${i === 0 ? "0" : `-${Math.round(size * 0.3)}px`};overflow:hidden;box-shadow:0 2px 6px rgba(20,28,60,0.18);`,
          title: m.a,
        },
        child,
      );
    });
    const overflow = str(node.props.overflowText);
    if (overflow) {
      circles.push(
        h(
          "span",
          {
            style: `display:inline-flex;align-items:center;justify-content:center;min-width:${size}px;height:${size}px;padding:0 6px;border-radius:9999px;border:2px solid ${TOKENS.surface1};background:${TOKENS.surface2};color:${TOKENS.muted};font-size:${Math.round(size * 0.34)}px;font-weight:700;margin-inline-start:-${Math.round(size * 0.3)}px;`,
          },
          [overflow],
        ),
      );
    }
    return h("span", baseAttrs(node), circles);
  },
};

// ---------------------------------------------------------------------------
// Rating (stars)
// ---------------------------------------------------------------------------
const ratingDef: ComponentDef = {
  type: "rating",
  label: "Rating",
  category: "basic",
  icon: "Star",
  description: "Star rating with halves & count",
  keywords: ["stars", "review", "score", "rate"],
  container: false,
  fields: [
    { key: "value", label: "Rating (0–5)", kind: "number" },
    { key: "size", label: "Star size (px)", kind: "number" },
    { key: "count", label: "Review count text", kind: "text", placeholder: "1,204 reviews" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "rating",
    props: { value: 4.5, size: 18, count: "1,204 reviews" },
    styles: { base: { default: { display: "inline-flex", "align-items": "center", gap: "8px", width: "fit-content" } } },
  }),
  render: (node) => {
    const value = Math.min(5, Math.max(0, num(node.props.value, 5)));
    const size = Math.min(48, Math.max(10, num(node.props.size, 18)));
    const count = str(node.props.count);
    const star = (fill: boolean, color: string): VNode => {
      const svg = iconSvg("star", size);
      svg.attrs.fill = fill ? color : "none";
      svg.attrs.stroke = fill ? color : TOKENS.border;
      return svg;
    };
    const stars: VNode[] = [];
    for (let i = 0; i < 5; i++) {
      const full = value >= i + 1;
      const half = !full && value > i;
      if (full) {
        stars.push(star(true, "#f59e0b"));
      } else if (half) {
        stars.push(
          h(
            "span",
            { style: `position:relative;display:inline-block;width:${size}px;height:${size}px;flex:none;` },
            [star(false, TOKENS.border), h("span", { style: "position:absolute;inset:0;width:50%;overflow:hidden;display:inline-block;color:#f59e0b;" }, [star(true, "#f59e0b")])],
          ),
        );
      } else {
        stars.push(star(false, TOKENS.border));
      }
    }
    const children: VNode["children"] = [h("span", { style: "display:inline-flex;align-items:center;gap:3px;" }, stars)];
    if (count) children.push(h("span", { style: `font-size:${Math.max(11, size - 4)}px;color:${TOKENS.muted};font-weight:500;white-space:nowrap;` }, [count]));
    return h("span", { ...baseAttrs(node), role: "img", "aria-label": `${value} out of 5 stars` }, children);
  },
};

// ---------------------------------------------------------------------------
// Section heading (eyebrow + title + subtitle composite)
// ---------------------------------------------------------------------------
const sectionHeadingDef: ComponentDef = {
  type: "section-heading",
  label: "Section Heading",
  category: "basic",
  icon: "Heading1",
  description: "Eyebrow, title & subtitle block",
  keywords: ["heading", "title", "eyebrow", "subtitle"],
  container: false,
  fields: [
    { key: "eyebrow", label: "Eyebrow", kind: "text" },
    { key: "title", label: "Title", kind: "text" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "align", label: "Align", kind: "select", options: [{ value: "left", label: "Left" }, { value: "center", label: "Center" }] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "section-heading",
    props: {
      eyebrow: "Why Harnex",
      title: "Everything you need to ship",
      subtitle: "A focused toolkit for building modern interfaces — without the busywork.",
      align: "center",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "12px",
          "align-items": "center",
          "text-align": "center",
          width: "100%",
          "max-width": "640px",
          margin: "0 auto",
        },
      },
    },
  }),
  render: (node) => {
    const centered = str(node.props.align, "center") !== "left";
    const children: VNode["children"] = [];
    const eyebrowText = str(node.props.eyebrow);
    if (eyebrowText)
      children.push(
        h(
          "span",
          { style: `display:inline-block;font-size:12.5px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:${TOKENS.primary};background:${TOKENS.primarySoft};padding:5px 12px;border-radius:9999px;` },
          [eyebrowText],
        ),
      );
    children.push(h("h2", { style: "font-size:clamp(26px,4vw,36px);font-weight:800;line-height:1.15;letter-spacing:-0.025em;margin:0;" }, [str(node.props.title, "Section title")]));
    const subtitle = str(node.props.subtitle);
    if (subtitle) children.push(h("p", { style: `font-size:16px;line-height:1.6;color:${TOKENS.muted};margin:0;max-width:56ch;${centered ? "margin-inline:auto;" : ""}` }, [subtitle]));
    const attrs = {
      ...baseAttrs(node),
      ...(centered ? {} : { style: "align-items:flex-start;text-align:start;" }),
    };
    return h("div", attrs, children);
  },
};

// ---------------------------------------------------------------------------
// CTA inline (title + buttons row)
// ---------------------------------------------------------------------------
const ctaInlineDef: ComponentDef = {
  type: "cta-inline",
  label: "CTA Row",
  category: "buttons",
  icon: "MousePointerClick",
  description: "Compact call-to-action with buttons",
  keywords: ["cta", "call to action", "buttons", "conversion"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Text", kind: "textarea" },
    { key: "primaryLabel", label: "Primary button", kind: "text" },
    { key: "secondaryLabel", label: "Secondary button", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "cta-inline",
    props: {
      title: "Ready to build?",
      text: "Start free — no credit card required.",
      primaryLabel: "Get started",
      secondaryLabel: "Talk to sales",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-wrap": "wrap",
          "align-items": "center",
          "justify-content": "space-between",
          gap: "16px",
          padding: "22px 24px",
          "border-radius": "18px",
          border: "1px solid rgba(90,69,242,0.18)",
          background: "linear-gradient(120deg, rgba(90,69,242,0.07), rgba(14,155,171,0.07))",
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const text = str(node.props.text);
    const secondary = str(node.props.secondaryLabel);
    const copy = h(
      "div",
      { style: "display:flex;flex-direction:column;gap:4px;flex:1 1 260px;" },
      [
        h("h3", { style: "font-size:20px;font-weight:700;letter-spacing:-0.02em;margin:0;" }, [str(node.props.title, "Call to action")]),
        ...(text ? [h("p", { style: `font-size:14px;color:${TOKENS.muted};margin:0;` }, [text])] : []),
      ],
    );
    const btnBase = "display:inline-flex;align-items:center;justify-content:center;padding:11px 20px;border-radius:9999px;font-size:14px;font-weight:600;cursor:pointer;border:0;white-space:nowrap;";
    const buttons = h(
      "div",
      { style: "display:flex;flex-wrap:wrap;gap:10px;flex:none;" },
      [
        h("button", { type: "button", ...canvasTab(ctx.mode), style: `${btnBase}background:${TOKENS.primary};color:#fff;box-shadow:0 6px 18px rgba(90,69,242,0.28);` }, [str(node.props.primaryLabel, "Get started")]),
        ...(secondary ? [h("button", { type: "button", ...canvasTab(ctx.mode), style: `${btnBase}background:transparent;color:${TOKENS.foreground};border:1px solid ${TOKENS.border};` }, [secondary])] : []),
      ],
    );
    return h("div", baseAttrs(node), [copy, buttons]);
  },
};

// ---------------------------------------------------------------------------
// Announcement banner
// ---------------------------------------------------------------------------
const ANNOUNCE_THEMES = ["primary", "dark", "soft"] as const;

const announcementDef: ComponentDef = {
  type: "announcement-banner",
  label: "Announcement Bar",
  category: "feedback",
  icon: "Megaphone",
  description: "Top banner with link & dismiss",
  keywords: ["banner", "announce", "promo", "topbar"],
  container: false,
  fields: [
    { key: "text", label: "Message", kind: "text" },
    { key: "linkLabel", label: "Link label", kind: "text" },
    { key: "linkHref", label: "Link URL", kind: "url" },
    { key: "theme", label: "Theme", kind: "select", options: ANNOUNCE_THEMES.map((v) => ({ value: v, label: v[0]!.toUpperCase() + v.slice(1) })) },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "announcement-banner",
    props: { text: "Harnex Studio 2.0 is here — 160+ native components.", linkLabel: "Read the changelog", linkHref: "#", theme: "primary" },
    styles: {
      base: {
        default: {
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
          gap: "12px",
          "flex-wrap": "wrap",
          padding: "10px 40px 10px 16px",
          "font-size": "13.5px",
          "font-weight": "500",
          position: "relative",
          "text-align": "center",
          width: "100%",
        },
      },
    },
  }),
  render: (node) => {
    const theme = str(node.props.theme, "primary");
    const cls = `hs-announce hs-announce-${ANNOUNCE_THEMES.includes(theme as (typeof ANNOUNCE_THEMES)[number]) ? theme : "primary"}`;
    return h(
      "div",
      { ...baseAttrs(node), class: cls },
      [
        h("span", {}, [str(node.props.text, "Announcement")]),
        h("a", { href: sanitizeHref(node.props.linkHref) }, [str(node.props.linkLabel, "Learn more")]),
        h("span", { class: "hs-announce-close", "aria-hidden": "true" }, [iconSvg("x", 15)]),
      ],
    );
  },
};

// ---------------------------------------------------------------------------
// Cookie consent banner
// ---------------------------------------------------------------------------
const cookieBannerDef: ComponentDef = {
  type: "cookie-banner",
  label: "Cookie Banner",
  category: "feedback",
  icon: "ShieldCheck",
  description: "Consent banner with accept/decline",
  keywords: ["cookie", "consent", "privacy", "gdpr"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "text", label: "Message", kind: "textarea" },
    { key: "acceptLabel", label: "Accept label", kind: "text" },
    { key: "declineLabel", label: "Decline label", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "cookie-banner",
    props: {
      title: "We value your privacy",
      text: "We use cookies to analyze traffic and improve your experience. You can opt out at any time.",
      acceptLabel: "Accept all",
      declineLabel: "Decline",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "14px",
          padding: "20px",
          "border-radius": "18px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": "0 16px 40px rgba(20,28,60,0.14)",
          width: "100%",
          "max-width": "520px",
          margin: "0 auto",
        },
      },
    },
  }),
  render: (node, ctx) =>
    h(
      "div",
      { ...baseAttrs(node), role: "region", "aria-label": "Cookie consent" },
      [
        h("div", { style: "display:flex;gap:12px;align-items:flex-start;" }, [
          h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:11px;background:${TOKENS.primarySoft};color:${TOKENS.primary};flex:none;` }, [iconSvg("shield-check", 19)]),
          h("div", { style: "display:flex;flex-direction:column;gap:4px;" }, [
            h("strong", { style: "font-size:15px;" }, [str(node.props.title, "Privacy")]),
            h("p", { style: `font-size:13px;line-height:1.55;color:${TOKENS.muted};margin:0;` }, [str(node.props.text, "Cookie message")]),
          ]),
        ]),
        h("div", { style: "display:flex;gap:10px;justify-content:flex-end;" }, [
          h("button", { type: "button", ...canvasTab(ctx.mode), style: `padding:9px 16px;border-radius:9999px;border:1px solid ${TOKENS.border};background:transparent;color:${TOKENS.foregroundSoft};font-size:13px;font-weight:600;cursor:pointer;` }, [str(node.props.declineLabel, "Decline")]),
          h("button", { type: "button", ...canvasTab(ctx.mode), style: `padding:9px 18px;border-radius:9999px;border:0;background:${TOKENS.primary};color:#fff;font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 6px 16px rgba(90,69,242,0.3);` }, [str(node.props.acceptLabel, "Accept all")]),
        ]),
      ],
    ),
};

export const BASIC_DEFS: ComponentDef[] = [tagDef, counterDef, avatarGroupDef, ratingDef, sectionHeadingDef, ctaInlineDef, announcementDef, cookieBannerDef];
