// Harnex Studio catalog — hero section component definitions.
//
// Pattern inspiration only: shadcn hero blocks, daisyUI hero, Aceternity
// hero-parallax, react-bits split heroes. Original native renderers.
//
// Convention: root visuals live in `defaults().styles`; content is prop-driven.

import type { ComponentDef } from "../registry";
import { sanitizeMediaSrc } from "../sanitize";
import { h, type VNode } from "../vnode";
import { baseAttrs, iconSvg, LEAF_FIELDS_ID, readItems, str, TOKENS } from "./helpers";

const H1 = "font-size:clamp(32px,5.4vw,54px);font-weight:800;line-height:1.08;letter-spacing:-0.03em;margin:0;";
const SUB = "font-size:clamp(15px,1.6vw,18px);line-height:1.6;margin:0;max-width:56ch;";
const PILL = "display:inline-flex;align-items:center;gap:7px;padding:6px 14px;border-radius:9999px;font-size:12.5px;font-weight:600;";

const ctaButtons = (primary: string, secondary: string, ghost: boolean): VNode =>
  h("div", { style: "display:flex;flex-wrap:wrap;gap:12px;margin-top:6px;" }, [
    h(
      "a",
      {
        href: "#",
        style: ghost
          ? `display:inline-flex;align-items:center;gap:8px;padding:13px 26px;border-radius:9999px;background:#fff;color:${TOKENS.dark};font-size:15px;font-weight:700;text-decoration:none;box-shadow:0 10px 26px rgba(8,10,25,0.25);`
          : `display:inline-flex;align-items:center;gap:8px;padding:13px 26px;border-radius:9999px;background:${TOKENS.primary};color:#fff;font-size:15px;font-weight:600;text-decoration:none;box-shadow:0 10px 26px rgba(90,69,242,0.35);`,
      },
      [primary, iconSvg("arrow-right", 16)],
    ),
    ...(secondary
      ? [
          h(
            "a",
            {
              href: "#",
              style: `display:inline-flex;align-items:center;gap:8px;padding:13px 26px;border-radius:9999px;border:1px solid ${ghost ? "rgba(255,255,255,0.35)" : TOKENS.border};background:transparent;color:${ghost ? "#fff" : TOKENS.foreground};font-size:15px;font-weight:600;text-decoration:none;`,
            },
            [secondary],
          ),
        ]
      : []),
  ]);

// ---------------------------------------------------------------------------
// Hero — split image
// ---------------------------------------------------------------------------
const heroSplitDef: ComponentDef = {
  type: "hero-split",
  label: "Hero · Split Image",
  category: "hero",
  icon: "SplitSquareHorizontal",
  description: "Copy left, visual right hero",
  keywords: ["hero", "split", "image", "landing", "saas"],
  container: false,
  fields: [
    { key: "eyebrow", label: "Eyebrow", kind: "text" },
    { key: "title", label: "Title", kind: "textarea" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "primaryCta", label: "Primary button", kind: "text" },
    { key: "secondaryCta", label: "Secondary button", kind: "text" },
    { key: "image", label: "Image", kind: "media" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "hero-split",
    props: {
      eyebrow: "New · Winter release",
      title: "Design faster with native components",
      subtitle: "Harnex Studio gives your team a living design system — insert, customize and ship real components, not flattened screenshots.",
      primaryCta: "Start building",
      secondaryCta: "View docs",
      image: "https://images.unsplash.com/photo-1551288049-bebda4e38f71?w=1000&q=80",
    },
    styles: {
      base: {
        default: {
          display: "grid",
          "grid-template-columns": "1.05fr 0.95fr",
          gap: "48px",
          "align-items": "center",
          width: "100%",
          padding: "72px 32px",
          "background-color": TOKENS.background,
        },
      },
      mobile: { default: { "grid-template-columns": "minmax(0, 1fr)", padding: "48px 20px" } },
    },
  }),
  render: (node) => {
    const img = sanitizeMediaSrc(node.props.image);
    const children: VNode["children"] = [
      h("div", { style: "display:flex;flex-direction:column;gap:18px;align-items:flex-start;" }, [
        ...(str(node.props.eyebrow) ? [h("span", { style: `${PILL}background:${TOKENS.primarySoft};color:${TOKENS.primary};` }, [iconSvg("sparkles", 13), str(node.props.eyebrow)])] : []),
        h("h1", { style: H1 }, [str(node.props.title, "Hero title")]),
        ...(str(node.props.subtitle) ? [h("p", { style: `color:${TOKENS.muted};${SUB}` }, [str(node.props.subtitle)])] : []),
        ctaButtons(str(node.props.primaryCta, "Get started"), str(node.props.secondaryCta), false),
      ]),
      img
        ? h("div", { style: "position:relative;" }, [
            h("img", { src: img, alt: str(node.props.title, "Hero"), loading: "lazy", style: "width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:22px;box-shadow:0 30px 70px -20px rgba(20,28,60,0.35);display:block;" }),
          ])
        : h("div", { style: `width:100%;aspect-ratio:4/3;border-radius:22px;background:linear-gradient(135deg,${TOKENS.primarySoft},rgba(14,155,171,0.18));` }),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Hero — video background
// ---------------------------------------------------------------------------
const heroVideoDef: ComponentDef = {
  type: "hero-video",
  label: "Hero · Video Background",
  category: "hero",
  icon: "Video",
  description: "Centered hero over a video backdrop",
  keywords: ["hero", "video", "background", "cinematic", "landing"],
  container: false,
  fields: [
    { key: "video", label: "Video URL (mp4)", kind: "media" },
    { key: "poster", label: "Poster image", kind: "media" },
    { key: "title", label: "Title", kind: "textarea" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "primaryCta", label: "Primary button", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "hero-video",
    props: {
      video: "",
      poster: "https://images.unsplash.com/photo-1519681393784-d120267933ba?w=1400&q=80",
      title: "Move at the speed of thought",
      subtitle: "A cinematic backdrop, a single message, one obvious next step.",
      primaryCta: "Watch the film",
    },
    styles: {
      base: {
        default: {
          position: "relative",
          display: "flex",
          "align-items": "center",
          "justify-content": "center",
          width: "100%",
          "min-height": "520px",
          padding: "96px 24px",
          overflow: "hidden",
          "background-color": TOKENS.dark,
          "background-image": "linear-gradient(180deg, rgba(11,16,32,0.55), rgba(11,16,32,0.85))",
          "background-size": "cover",
          "background-position": "center",
        },
      },
    },
  }),
  render: (node) => {
    const poster = sanitizeMediaSrc(node.props.poster);
    const children: VNode["children"] = [
      h("div", { style: "position:relative;display:flex;flex-direction:column;gap:20px;align-items:center;text-align:center;max-width:760px;" }, [
        h("h1", { style: `${H1}color:#fff;` }, [str(node.props.title, "Hero title")]),
        ...(str(node.props.subtitle) ? [h("p", { style: `${SUB}color:rgba(255,255,255,0.78);` }, [str(node.props.subtitle)])] : []),
        ctaButtons(str(node.props.primaryCta, "Get started"), "", true),
      ]),
    ];
    const attrs = poster ? { ...baseAttrs(node), style: `background-image:linear-gradient(180deg, rgba(11,16,32,0.55), rgba(11,16,32,0.85)), url("${poster}");` } : baseAttrs(node);
    return h("div", attrs, children);
  },
};

// ---------------------------------------------------------------------------
// Hero — email capture
// ---------------------------------------------------------------------------
const heroFormDef: ComponentDef = {
  type: "hero-form",
  label: "Hero · Email Capture",
  category: "hero",
  icon: "Mail",
  description: "Waitlist / newsletter hero with input",
  keywords: ["hero", "newsletter", "waitlist", "email", "capture"],
  container: false,
  fields: [
    { key: "eyebrow", label: "Eyebrow", kind: "text" },
    { key: "title", label: "Title", kind: "textarea" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "placeholder", label: "Input placeholder", kind: "text" },
    { key: "buttonLabel", label: "Button label", kind: "text" },
    { key: "note", label: "Footnote", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "hero-form",
    props: {
      eyebrow: "Early access",
      title: "Be first in line",
      subtitle: "Join 4,200 makers building with Harnex Studio. No spam — one email when we launch.",
      placeholder: "you@company.com",
      buttonLabel: "Join waitlist",
      note: "Free during beta · Cancel anytime",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "18px",
          width: "100%",
          padding: "88px 24px",
          "text-align": "center",
          "background-color": TOKENS.surface1,
        },
      },
    },
  }),
  render: (node) => {
    const children: VNode["children"] = [
      ...(str(node.props.eyebrow) ? [h("span", { style: `${PILL}background:${TOKENS.primarySoft};color:${TOKENS.primary};` }, [str(node.props.eyebrow)])] : []),
      h("h1", { style: H1 }, [str(node.props.title, "Hero title")]),
      ...(str(node.props.subtitle) ? [h("p", { style: `color:${TOKENS.muted};${SUB}` }, [str(node.props.subtitle)])] : []),
      h("div", { style: "display:flex;gap:10px;flex-wrap:wrap;justify-content:center;width:100%;max-width:480px;margin-top:8px;" }, [
        h("input", { type: "email", placeholder: str(node.props.placeholder, "you@example.com"), style: `flex:1;min-width:220px;padding:14px 18px;border-radius:14px;border:1.5px solid ${TOKENS.border};background:${TOKENS.surface1};font:inherit;font-size:14.5px;outline:none;color:${TOKENS.foreground};` }),
        h("button", { type: "button", style: `padding:14px 24px;border-radius:14px;border:0;background:${TOKENS.primary};color:#fff;font:inherit;font-size:14.5px;font-weight:600;cursor:pointer;box-shadow:0 8px 20px rgba(90,69,242,0.3);white-space:nowrap;` }, [str(node.props.buttonLabel, "Join")]),
      ]),
      ...(str(node.props.note) ? [h("span", { style: `font-size:12.5px;color:${TOKENS.faint};` }, [str(node.props.note)])] : []),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Hero — with stats
// ---------------------------------------------------------------------------
const heroStatsDef: ComponentDef = {
  type: "hero-stats",
  label: "Hero · With Stats",
  category: "hero",
  icon: "BarChart3",
  description: "Headline hero with proof metrics",
  keywords: ["hero", "stats", "metrics", "proof", "landing"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "textarea" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "stats", label: "Stats (value / label)", kind: "items", columns: ["Value", "Label"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "hero-stats",
    props: {
      title: "Trusted by teams that ship",
      subtitle: "From two-person startups to public companies — Harnex keeps design and code in sync.",
      stats: [
        { a: "12k+", b: "Sites shipped" },
        { a: "99.9%", b: "Uptime SLA" },
        { a: "4.9/5", b: "Avg. rating" },
        { a: "38%", b: "Faster delivery" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "20px",
          width: "100%",
          padding: "88px 24px",
          "text-align": "center",
          background: "linear-gradient(180deg,#f6f7fb,#eef0fb)",
        },
      },
    },
  }),
  render: (node) => {
    const stats = readItems(node.props.stats).slice(0, 6);
    const children: VNode["children"] = [
      h("h1", { style: H1 }, [str(node.props.title, "Hero title")]),
      ...(str(node.props.subtitle) ? [h("p", { style: `color:${TOKENS.muted};${SUB}` }, [str(node.props.subtitle)])] : []),
    ];
    if (stats.length) {
      children.push(
        h(
          "div",
          { style: "display:flex;gap:36px;flex-wrap:wrap;justify-content:center;margin-top:22px;" },
          stats.map((s) =>
            h("div", { style: "display:flex;flex-direction:column;gap:2px;min-width:110px;" }, [
              h("span", { style: "font-size:32px;font-weight:800;letter-spacing:-0.03em;color:#5a45f2;" }, [s.a]),
              h("span", { style: `font-size:13px;font-weight:600;color:${TOKENS.muted};` }, [s.b]),
            ]),
          ),
        ),
      );
    }
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Hero — announcement style
// ---------------------------------------------------------------------------
const heroAnnouncementDef: ComponentDef = {
  type: "hero-announcement",
  label: "Hero · Announcement",
  category: "hero",
  icon: "Megaphone",
  description: "Launch badge + headline + CTAs",
  keywords: ["hero", "announcement", "launch", "badge", "landing"],
  container: false,
  fields: [
    { key: "badge", label: "Badge text", kind: "text" },
    { key: "title", label: "Title", kind: "textarea" },
    { key: "subtitle", label: "Subtitle", kind: "textarea" },
    { key: "primaryCta", label: "Primary button", kind: "text" },
    { key: "linkCta", label: "Text link", kind: "text" },
    { key: "dark", label: "Dark theme", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "hero-announcement",
    props: {
      badge: "v2.0 is live",
      title: "The component engine, rebuilt",
      subtitle: "160+ native components, a real inspector, and export that matches the canvas — pixel for pixel.",
      primaryCta: "Explore the catalog",
      linkCta: "Read the changelog →",
      dark: true,
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          "align-items": "center",
          gap: "20px",
          width: "100%",
          padding: "104px 24px",
          "text-align": "center",
          "background-color": TOKENS.dark,
        },
      },
    },
  }),
  render: (node) => {
    const dark = node.props.dark !== false;
    const children: VNode["children"] = [
      ...(str(node.props.badge)
        ? [
            h("span", {
              style: `${PILL}${dark ? "background:rgba(255,255,255,0.08);color:#c4b5fd;border:1px solid rgba(255,255,255,0.14);" : `background:${TOKENS.primarySoft};color:${TOKENS.primary};`}`,
            }, [iconSvg("rocket", 13), str(node.props.badge)]),
          ]
        : []),
      h("h1", { style: `${H1}color:${dark ? "#fff" : TOKENS.foreground};max-width:18ch;` }, [str(node.props.title, "Announcement")]),
      ...(str(node.props.subtitle) ? [h("p", { style: `${SUB}color:${dark ? "rgba(255,255,255,0.72)" : TOKENS.muted};` }, [str(node.props.subtitle)])] : []),
      h("div", { style: "display:flex;flex-direction:column;gap:14px;align-items:center;margin-top:10px;" }, [
        h(
          "a",
          {
            href: "#",
            style: `display:inline-flex;align-items:center;gap:8px;padding:14px 28px;border-radius:9999px;background:${dark ? "#fff" : TOKENS.primary};color:${dark ? TOKENS.dark : "#fff"};font-size:15px;font-weight:700;text-decoration:none;box-shadow:0 12px 30px ${dark ? "rgba(0,0,0,0.35)" : "rgba(90,69,242,0.35)"};`,
          },
          [str(node.props.primaryCta, "Get started"), iconSvg("arrow-right", 16)],
        ),
        ...(str(node.props.linkCta) ? [h("a", { href: "#", style: `font-size:13.5px;font-weight:600;color:${dark ? "rgba(255,255,255,0.75)" : TOKENS.primary};text-decoration:none;` }, [str(node.props.linkCta)])] : []),
      ]),
    ];
    const attrs = { ...baseAttrs(node), ...(dark ? {} : { style: `background-color:${TOKENS.background};` }) };
    return h("div", attrs, children);
  },
};

export const HERO_DEFS: ComponentDef[] = [heroSplitDef, heroVideoDef, heroFormDef, heroStatsDef, heroAnnouncementDef];
