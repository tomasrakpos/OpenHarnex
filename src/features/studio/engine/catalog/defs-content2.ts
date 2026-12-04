// Harnex Studio catalog — content & business card expansion (M5).
//
// Adds: article card, case-study card, changelog entry, course card, job
// card, event card. Content-type units that the existing catalog does not
// cover (product/feature/profile/testimonial cards serve other purposes).
// Original renderers; inline styles only, no runtime CSS dependencies.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, readItems, str, TOKENS } from "./helpers";

const metaIcon = (name: string, text: string): VNode =>
  h("span", { style: "display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#5c6478;" }, [
    h("span", { style: "display:inline-flex;flex:none;" }, [iconSvg(name, 13)]),
    text,
  ]);

// ---------------------------------------------------------------------------
// Article card (editorial: image, category, title, excerpt, author meta)
// ---------------------------------------------------------------------------
const articleCardDef: ComponentDef = {
  type: "article-card",
  label: "Article Card",
  category: "cards",
  icon: "File",
  description: "Blog post card with category, excerpt & author",
  keywords: ["article", "blog", "post", "editorial", "news", "card", "excerpt"],
  container: false,
  fields: [
    { key: "image", label: "Cover image", kind: "media" },
    { key: "category", label: "Category", kind: "text" },
    { key: "title", label: "Title", kind: "text" },
    { key: "excerpt", label: "Excerpt", kind: "textarea" },
    { key: "author", label: "Author", kind: "text" },
    { key: "date", label: "Date", kind: "text" },
    { key: "readTime", label: "Read time", kind: "text", placeholder: "6 min read" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "article-card",
    props: {
      image: "https://picsum.photos/seed/hs-article/640/400",
      category: "Design",
      title: "Designing calm interfaces for busy teams",
      excerpt: "Small decisions about spacing, color and motion add up to software that feels quiet and focused.",
      author: "Sara Kim",
      date: "Dec 1, 2026",
      readTime: "6 min read",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          overflow: "hidden",
          "border-radius": "18px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": "0 10px 30px rgba(20,28,60,0.07)",
          width: "100%",
          "max-width": "380px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const image = str(node.props.image);
    const title = str(node.props.title, "Article title");
    const excerpt = str(node.props.excerpt);
    const author = str(node.props.author);
    const date = str(node.props.date);
    const readTime = str(node.props.readTime);
    return h("article", baseAttrs(node), [
      ...(image
        ? [
            h("a", { href: "#", style: "display:block;overflow:hidden;", ...canvasTab(ctx.mode) }, [
              h("img", { src: image, alt: title, style: "display:block;width:100%;aspect-ratio:16/10;object-fit:cover;" }, []),
            ]),
          ]
        : []),
      h("div", { style: "display:flex;flex-direction:column;gap:9px;padding:18px 20px 20px;" }, [
        h("div", { style: "display:flex;align-items:center;gap:8px;" }, [
          ...(str(node.props.category)
            ? [
                h(
                  "span",
                  {
                    style: "padding:3px 10px;border-radius:9999px;background:rgba(90,69,242,0.09);color:#5a45f2;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;",
                  },
                  [str(node.props.category)],
                ),
              ]
            : []),
          ...(readTime ? [metaIcon("clock", readTime)] : []),
        ]),
        h("h3", { style: "margin:0;font-size:17px;font-weight:800;letter-spacing:-0.015em;line-height:1.35;color:#0b1020;" }, [title]),
        ...(excerpt ? [h("p", { style: "margin:0;font-size:13.5px;line-height:1.6;color:#5c6478;" }, [excerpt])] : []),
        ...(author || date
          ? [
              h("div", { style: "display:flex;align-items:center;gap:8px;margin-top:4px;" }, [
                h(
                  "span",
                  {
                    style: "display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:9999px;background:linear-gradient(135deg,#0e9bab,#5a45f2);color:#fff;font-size:11px;font-weight:700;flex:none;",
                  },
                  [(author || "?").slice(0, 1).toUpperCase()],
                ),
                h("span", { style: "display:flex;flex-direction:column;line-height:1.25;" }, [
                  ...(author ? [h("strong", { style: "font-size:12px;font-weight:700;color:#0b1020;" }, [author])] : []),
                  ...(date ? [h("span", { style: "font-size:11px;color:#8b92a6;" }, [date])] : []),
                ]),
              ]),
            ]
          : []),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Case study card (client, challenge, metrics, outcome)
// ---------------------------------------------------------------------------
const caseStudyCardDef: ComponentDef = {
  type: "case-study-card",
  label: "Case Study Card",
  category: "cards",
  icon: "Award",
  description: "Client success story with result metrics",
  keywords: ["case study", "client", "success", "metrics", "portfolio", "results"],
  container: false,
  fields: [
    { key: "client", label: "Client", kind: "text" },
    { key: "industry", label: "Industry", kind: "text" },
    { key: "title", label: "Headline", kind: "text" },
    { key: "summary", label: "Summary", kind: "textarea" },
    { key: "metrics", label: "Metrics", kind: "items", columns: ["Value", "Label"] },
    { key: "linkLabel", label: "Link label", kind: "text", placeholder: "Read the story" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "case-study-card",
    props: {
      client: "Northwind",
      industry: "Logistics",
      title: "How Northwind cut delivery quoting time by 80%",
      summary: "A manual quoting process was slowing every deal. We automated pricing rules and gave the sales team a single workspace.",
      metrics: [
        { a: "-80%", b: "Quoting time" },
        { a: "3.2×", b: "Deal velocity" },
        { a: "+27%", b: "Win rate" },
      ],
      linkLabel: "Read the story",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "14px",
          padding: "26px",
          "border-radius": "20px",
          background: TOKENS.dark,
          color: "#fff",
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const metrics = readItems(node.props.metrics).filter((m) => m.a);
    const linkLabel = str(node.props.linkLabel);
    return h("article", { ...baseAttrs(node), style: "display:flex;flex-direction:column;gap:14px;padding:26px;border-radius:20px;background:#0b1020;color:#fff;width:100%;" }, [
      h("div", { style: "display:flex;align-items:center;gap:9px;" }, [
        h(
          "span",
          { style: "display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9px;background:rgba(255,255,255,0.1);flex:none;" },
          [iconSvg("award", 15)],
        ),
        h("span", { style: "display:flex;flex-direction:column;line-height:1.2;" }, [
          h("strong", { style: "font-size:13.5px;font-weight:700;" }, [str(node.props.client, "Client")]),
          ...(str(node.props.industry) ? [h("span", { style: "font-size:11.5px;color:rgba(255,255,255,0.55);" }, [str(node.props.industry)])] : []),
        ]),
      ]),
      h("h3", { style: "margin:0;font-size:18px;font-weight:800;letter-spacing:-0.015em;line-height:1.35;" }, [str(node.props.title, "Case study headline")]),
      ...(str(node.props.summary) ? [h("p", { style: "margin:0;font-size:13.5px;line-height:1.6;color:rgba(255,255,255,0.72);" }, [str(node.props.summary)])] : []),
      ...(metrics.length
        ? [
            h(
              "div",
              { style: "display:flex;gap:22px;flex-wrap:wrap;padding-top:6px;border-top:1px solid rgba(255,255,255,0.12);margin-top:4px;" },
              metrics.slice(0, 4).map((metric, i) =>
                h("div", { style: "display:flex;flex-direction:column;gap:1px;padding-top:12px;" }, [
                  h("strong", { style: "font-size:21px;font-weight:800;letter-spacing:-0.02em;color:#fff;" }, [metric.a]),
                  h("span", { style: "font-size:11.5px;color:rgba(255,255,255,0.55);" }, [metric.b]),
                ]),
              ),
            ),
          ]
        : []),
      ...(linkLabel
        ? [
            h(
              "a",
              {
                href: "#",
                style: "display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:700;color:#a5b4fc;text-decoration:none;margin-top:2px;",
                ...canvasTab(ctx.mode),
              },
              [linkLabel, iconSvg("arrow-right", 14)],
            ),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Changelog entry (version, date, typed change list)
// ---------------------------------------------------------------------------
const CHANGELOG_TYPES: Record<string, string> = {
  added: "rgba(15,157,105,0.14)",
  fixed: "rgba(90,69,242,0.12)",
  changed: "rgba(245,158,11,0.16)",
  removed: "rgba(239,68,68,0.12)",
};

const changelogEntryDef: ComponentDef = {
  type: "changelog-entry",
  label: "Changelog Entry",
  category: "cards",
  icon: "GitCommitVertical",
  description: "Versioned release note with typed changes",
  keywords: ["changelog", "release", "version", "notes", "updates", "what's new"],
  container: false,
  fields: [
    { key: "version", label: "Version", kind: "text", placeholder: "v2.4.0" },
    { key: "date", label: "Date", kind: "text" },
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Changes", kind: "items", columns: ["Type (added/fixed/changed/removed)", "Change"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "changelog-entry",
    props: {
      version: "v2.4.0",
      date: "Dec 1, 2026",
      title: "Faster exports and a new icon registry",
      items: [
        { a: "added", b: "Universal icon registry with 12 libraries" },
        { a: "added", b: "Design tokens panel" },
        { a: "fixed", b: "Undo history losing style edits on rapid typing" },
        { a: "changed", b: "Export bundle is ~30% smaller" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "12px",
          padding: "24px",
          "border-radius": "18px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
        },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).filter((i) => i.b);
    return h("article", baseAttrs(node), [
      h("div", { style: "display:flex;align-items:center;gap:10px;flex-wrap:wrap;" }, [
        h(
          "span",
          { style: "padding:4px 12px;border-radius:9999px;background:#0b1020;color:#fff;font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;" },
          [str(node.props.version, "v1.0.0")],
        ),
        ...(str(node.props.date) ? [h("span", { style: "font-size:12px;color:#8b92a6;" }, [str(node.props.date)])] : []),
      ]),
      h("h3", { style: "margin:0;font-size:16.5px;font-weight:800;letter-spacing:-0.015em;color:#0b1020;" }, [str(node.props.title, "Release title")]),
      ...(items.length
        ? [
            h(
              "ul",
              { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;" },
              items.slice(0, 8).map((item, i) => {
                const type = item.a.trim().toLowerCase();
                const tone = CHANGELOG_TYPES[type] ?? "rgba(9,12,25,0.06)";
                return h("li", { style: "display:flex;align-items:baseline;gap:9px;font-size:13.5px;color:#2a3147;line-height:1.5;" }, [
                  h(
                    "span",
                    { style: `flex:none;padding:2px 9px;border-radius:6px;background:${tone};font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#2a3147;` },
                    [type || "note"],
                  ),
                  h("span", {}, [item.b]),
                ]);
              }),
            ),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Course card (learning: image, meta, rating, price)
// ---------------------------------------------------------------------------
const courseCardDef: ComponentDef = {
  type: "course-card",
  label: "Course Card",
  category: "cards",
  icon: "Lightbulb",
  description: "Course / workshop card with meta and price",
  keywords: ["course", "class", "learning", "education", "workshop", "tutorial", "card"],
  container: false,
  fields: [
    { key: "image", label: "Image", kind: "media" },
    { key: "title", label: "Title", kind: "text" },
    { key: "instructor", label: "Instructor", kind: "text" },
    { key: "level", label: "Level", kind: "text", placeholder: "Intermediate" },
    { key: "duration", label: "Duration", kind: "text", placeholder: "4h 30m" },
    { key: "lessons", label: "Lessons", kind: "text", placeholder: "24 lessons" },
    { key: "price", label: "Price", kind: "text", placeholder: "$49" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "course-card",
    props: {
      image: "https://picsum.photos/seed/hs-course/640/400",
      title: "Motion design for product interfaces",
      instructor: "Mia Chen",
      level: "Intermediate",
      duration: "4h 30m",
      lessons: "24 lessons",
      price: "$49",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          overflow: "hidden",
          "border-radius": "18px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
          "max-width": "380px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const image = str(node.props.image);
    const title = str(node.props.title, "Course title");
    const meta: Array<[string, string]> = [
      ["trending-up", str(node.props.level)],
      ["clock", str(node.props.duration)],
      ["layers", str(node.props.lessons)],
    ];
    return h("article", baseAttrs(node), [
      ...(image
        ? [
            h("div", { style: "position:relative;overflow:hidden;" }, [
              h("img", { src: image, alt: title, style: "display:block;width:100%;aspect-ratio:16/10;object-fit:cover;" }, []),
              ...(str(node.props.level)
                ? [
                    h(
                      "span",
                      { style: "position:absolute;left:10px;top:10px;padding:4px 11px;border-radius:9999px;background:rgba(11,16,32,0.72);color:#fff;font-size:11px;font-weight:700;backdrop-filter:blur(4px);" },
                      [str(node.props.level)],
                    ),
                  ]
                : []),
            ]),
          ]
        : []),
      h("div", { style: "display:flex;flex-direction:column;gap:9px;padding:18px 20px 20px;" }, [
        h("h3", { style: "margin:0;font-size:16.5px;font-weight:800;letter-spacing:-0.015em;line-height:1.35;color:#0b1020;" }, [title]),
        ...(str(node.props.instructor) ? [h("span", { style: "font-size:12.5px;color:#5c6478;" }, [`By ${str(node.props.instructor)}`])] : []),
        h("div", { style: "display:flex;gap:14px;flex-wrap:wrap;" }, meta.filter(([, v]) => v).map(([icon, value]) => metaIcon(icon, value))),
        h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:4px;" }, [
          h("span", { style: "font-size:17px;font-weight:800;color:#0b1020;" }, [str(node.props.price, "Free")]),
          h(
            "button",
            { type: "button", style: "padding:9px 18px;border-radius:10px;border:0;background:#5a45f2;color:#fff;font:inherit;font-size:13px;font-weight:700;cursor:pointer;", ...canvasTab(ctx.mode) },
            ["Enroll"],
          ),
        ]),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Job card (role, company, meta, apply)
// ---------------------------------------------------------------------------
const jobCardDef: ComponentDef = {
  type: "job-card",
  label: "Job Card",
  category: "cards",
  icon: "Users",
  description: "Open role with location, type & salary",
  keywords: ["job", "career", "hiring", "role", "position", "opening", "apply"],
  container: false,
  fields: [
    { key: "role", label: "Role", kind: "text" },
    { key: "company", label: "Company", kind: "text" },
    { key: "location", label: "Location", kind: "text" },
    { key: "type", label: "Employment type", kind: "text", placeholder: "Full-time" },
    { key: "salary", label: "Salary", kind: "text", placeholder: "$120k – $160k" },
    { key: "applyLabel", label: "Apply button", kind: "text", placeholder: "Apply now" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "job-card",
    props: {
      role: "Senior Product Designer",
      company: "Harnex",
      location: "Remote (EU)",
      type: "Full-time",
      salary: "€90k – €120k",
      applyLabel: "Apply now",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "12px",
          padding: "22px",
          "border-radius": "16px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const meta: Array<[string, string]> = [
      ["map-pin", str(node.props.location)],
      ["clock", str(node.props.type)],
      ["credit-card", str(node.props.salary)],
    ];
    return h("article", baseAttrs(node), [
      h("div", { style: "display:flex;align-items:flex-start;justify-content:space-between;gap:12px;" }, [
        h("div", { style: "display:flex;flex-direction:column;gap:2px;min-width:0;" }, [
          h("h3", { style: "margin:0;font-size:16.5px;font-weight:800;letter-spacing:-0.015em;color:#0b1020;" }, [str(node.props.role, "Role")]),
          h("span", { style: "font-size:13px;font-weight:600;color:#5a45f2;" }, [str(node.props.company, "Company")]),
        ]),
        h(
          "span",
          { style: "flex:none;display:inline-flex;align-items:center;justify-content:center;width:38px;height:38px;border-radius:11px;background:rgba(90,69,242,0.09);color:#5a45f2;" },
          [iconSvg("users", 18)],
        ),
      ]),
      h("div", { style: "display:flex;gap:14px;flex-wrap:wrap;" }, meta.filter(([, v]) => v).map(([icon, value]) => metaIcon(icon, value))),
      h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:2px;" }, [
        h("span", { style: "font-size:11.5px;color:#8b92a6;" }, ["Posted recently"]),
        h(
          "button",
          { type: "button", style: "padding:9px 18px;border-radius:10px;border:1.5px solid rgba(9,12,25,0.14);background:transparent;color:#0b1020;font:inherit;font-size:13px;font-weight:700;cursor:pointer;", ...canvasTab(ctx.mode) },
          [str(node.props.applyLabel, "Apply")],
        ),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Event card (date badge, details, register)
// ---------------------------------------------------------------------------
const eventCardDef: ComponentDef = {
  type: "event-card",
  label: "Event Card",
  category: "cards",
  icon: "Ticket",
  description: "Event / webinar promo with date badge",
  keywords: ["event", "webinar", "conference", "meetup", "workshop", "ticket", "register"],
  container: false,
  fields: [
    { key: "month", label: "Month", kind: "text", placeholder: "DEC" },
    { key: "day", label: "Day", kind: "text", placeholder: "12" },
    { key: "title", label: "Title", kind: "text" },
    { key: "time", label: "Time", kind: "text", placeholder: "17:00 CET" },
    { key: "location", label: "Location", kind: "text", placeholder: "Online" },
    { key: "price", label: "Price", kind: "text", placeholder: "Free" },
    { key: "ctaLabel", label: "CTA label", kind: "text", placeholder: "Save my spot" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "event-card",
    props: {
      month: "DEC",
      day: "12",
      title: "Design systems that scale — live workshop",
      time: "17:00 CET",
      location: "Online",
      price: "Free",
      ctaLabel: "Save my spot",
    },
    styles: {
      base: {
        default: {
          display: "flex",
          gap: "16px",
          padding: "20px",
          "border-radius": "18px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) =>
    h("article", baseAttrs(node), [
      h("div", { style: "display:flex;gap:16px;align-items:flex-start;" }, [
        h(
          "div",
          { style: "flex:none;display:flex;flex-direction:column;align-items:center;justify-content:center;width:62px;height:66px;border-radius:14px;background:linear-gradient(135deg,#5a45f2,#7c3aed);color:#fff;gap:0;" },
          [
            h("span", { style: "font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;opacity:0.85;" }, [str(node.props.month, "JAN")]),
            h("span", { style: "font-size:22px;font-weight:800;line-height:1.1;" }, [str(node.props.day, "1")]),
          ],
        ),
        h("div", { style: "display:flex;flex-direction:column;gap:6px;min-width:0;flex:1;" }, [
          h("h3", { style: "margin:0;font-size:16px;font-weight:800;letter-spacing:-0.015em;line-height:1.35;color:#0b1020;" }, [str(node.props.title, "Event title")]),
          h("div", { style: "display:flex;gap:13px;flex-wrap:wrap;" }, [
            ...(str(node.props.time) ? [metaIcon("clock", str(node.props.time))] : []),
            ...(str(node.props.location) ? [metaIcon("map-pin", str(node.props.location))] : []),
          ]),
          h("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:4px;" }, [
            h("span", { style: "font-size:13px;font-weight:700;color:#0f9d69;" }, [str(node.props.price, "Free")]),
            h(
              "button",
              { type: "button", style: "padding:8px 16px;border-radius:9px;border:0;background:#0b1020;color:#fff;font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;", ...canvasTab(ctx.mode) },
              [str(node.props.ctaLabel, "Register")],
            ),
          ]),
        ]),
      ]),
    ]),
};

export const CONTENT2_DEFS: ComponentDef[] = [articleCardDef, caseStudyCardDef, changelogEntryDef, courseCardDef, jobCardDef, eventCardDef];