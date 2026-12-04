// Harnex Studio catalog — UX, AI & utility expansion (M5).
//
// Adds: chat thread, onboarding checklist, loading spinner, reading
// progress, skip link, typewriter text, product gallery, filter bar,
// countdown timer. Interactive ones (gallery, countdown, reading progress)
// extend the export runtime in render.ts (RUNTIME_JS + componentRuntimeCss);
// on canvas they render their initial static state, same as modal/drawer.

import type { ComponentDef } from "../registry";
import { h } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Chat thread (conversation container around message bubbles)
// ---------------------------------------------------------------------------
const USER_SIDE = /^(you|me|user|customer|client)$/i;

const chatThreadDef: ComponentDef = {
  type: "chat-thread",
  label: "Chat Thread",
  category: "ai",
  icon: "MessageSquareText",
  description: "Conversation view with aligned bubbles",
  keywords: ["chat", "thread", "conversation", "messages", "ai", "support", "dialog"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "messages", label: "Messages", kind: "items", columns: ["Sender", "Message"] },
    { key: "inputPlaceholder", label: "Input placeholder", kind: "text", placeholder: "Type a message…" },
    { key: "showInput", label: "Show input row", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "chat-thread",
    props: {
      title: "Support chat",
      showInput: true,
      inputPlaceholder: "Type a message…",
      messages: [
        { a: "AI", b: "Hi! How can I help you today?" },
        { a: "You", b: "I need help exporting my document." },
        { a: "AI", b: "Open the Code panel and pick HTML — the export includes everything." },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "12px",
          padding: "20px",
          "border-radius": "20px",
          background: TOKENS.surface2,
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
          "max-width": "520px",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const messages = readItems(node.props.messages).filter((m) => m.b);
    const inputPlaceholder = str(node.props.inputPlaceholder, "Type a message…");
    return h("div", baseAttrs(node), [
      ...(str(node.props.title)
        ? [
            h("div", { style: "display:flex;align-items:center;gap:9px;" }, [
              h("span", { style: "width:9px;height:9px;border-radius:9999px;background:#0f9d69;flex:none;" }, []),
              h("strong", { style: "font-size:13.5px;font-weight:700;color:#0b1020;" }, [str(node.props.title)]),
            ]),
          ]
        : []),
      h("div", { style: "display:flex;flex-direction:column;gap:10px;" }, messages.map((message, i) => {
        const mine = USER_SIDE.test(message.a.trim());
        return h("div", { style: `display:flex;justify-content:${mine ? "flex-end" : "flex-start"};` }, [
          h("div", { style: `max-width:82%;display:flex;flex-direction:column;gap:3px;align-items:${mine ? "flex-end" : "flex-start"};` }, [
            ...(!mine && message.a
              ? [h("span", { style: "font-size:11px;font-weight:700;color:#5c6478;padding-inline:4px;" }, [message.a])]
              : []),
            h(
              "div",
              {
                style: mine
                  ? "padding:10px 15px;border-radius:16px 16px 4px 16px;background:#5a45f2;color:#fff;font-size:13.5px;line-height:1.5;box-shadow:0 4px 14px rgba(90,69,242,0.25);"
                  : "padding:10px 15px;border-radius:16px 16px 16px 4px;background:#fff;border:1px solid rgba(9,12,25,0.09);color:#2a3147;font-size:13.5px;line-height:1.5;",
              },
              [message.b],
            ),
          ]),
        ]);
      })),
      ...(node.props.showInput
        ? [
            h("div", { style: "display:flex;align-items:center;gap:8px;padding:7px 7px 7px 16px;border-radius:9999px;background:#fff;border:1px solid rgba(9,12,25,0.12);" }, [
              h("input", {
                type: "text",
                placeholder: inputPlaceholder,
                style: "flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:13.5px;color:#0b1020;",
                ...canvasTab(ctx.mode),
              }),
              h(
                "span",
                { style: "flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:9999px;background:#5a45f2;color:#fff;" },
                [iconSvg("send", 15)],
              ),
            ]),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Onboarding checklist (tasks + overall progress)
// ---------------------------------------------------------------------------
const onboardingChecklistDef: ComponentDef = {
  type: "onboarding-checklist",
  label: "Onboarding Checklist",
  category: "feedback",
  icon: "ListChecks",
  description: "Setup tasks with completion progress",
  keywords: ["onboarding", "checklist", "tasks", "setup", "getting started", "progress"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "tasks", label: "Tasks", kind: "items", columns: ["Task", "Done (yes/no)"] },
    { key: "ctaLabel", label: "CTA label", kind: "text", placeholder: "Continue setup" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "onboarding-checklist",
    props: {
      title: "Get your workspace ready",
      ctaLabel: "Continue setup",
      tasks: [
        { a: "Create your first project", b: "yes" },
        { a: "Invite a teammate", b: "yes" },
        { a: "Connect your repository", b: "no" },
        { a: "Publish your site", b: "no" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          gap: "14px",
          padding: "24px",
          "border-radius": "18px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const tasks = readItems(node.props.tasks).filter((t) => t.a);
    const doneCount = tasks.filter((t) => /^(yes|true|1|x|done)$/i.test(t.b.trim())).length;
    const pct = tasks.length ? Math.round((doneCount / tasks.length) * 100) : 0;
    return h("div", baseAttrs(node), [
      h("div", { style: "display:flex;align-items:baseline;justify-content:space-between;gap:10px;" }, [
        h("strong", { style: "font-size:15.5px;font-weight:800;letter-spacing:-0.015em;color:#0b1020;" }, [str(node.props.title, "Checklist")]),
        h("span", { style: "font-size:12px;font-weight:700;color:#5a45f2;" }, [`${doneCount}/${tasks.length}`]),
      ]),
      h("div", { style: "height:6px;border-radius:9999px;background:rgba(9,12,25,0.07);overflow:hidden;" }, [
        h("div", { style: `height:100%;width:${pct}%;border-radius:9999px;background:linear-gradient(90deg,#5a45f2,#0e9bab);` }, []),
      ]),
      h("ul", { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:9px;" }, tasks.map((task, i) => {
        const done = /^(yes|true|1|x|done)$/i.test(task.b.trim());
        return h("li", { style: "display:flex;align-items:center;gap:10px;font-size:13.5px;" }, [
          h(
            "span",
            {
              style: done
                ? "flex:none;display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;border-radius:9999px;background:#0f9d69;color:#fff;"
                : "flex:none;display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;border-radius:9999px;border:1.5px solid rgba(9,12,25,0.2);background:transparent;color:transparent;",
            },
            [iconSvg("check", 12)],
          ),
          h("span", { style: done ? "color:#8b92a6;text-decoration:line-through;" : "color:#2a3147;font-weight:500;" }, [task.a]),
        ]);
      })),
      ...(str(node.props.ctaLabel)
        ? [
            h(
              "button",
              { type: "button", style: "align-self:flex-start;padding:10px 20px;border-radius:11px;border:0;background:#5a45f2;color:#fff;font:inherit;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 6px 16px rgba(90,69,242,0.28);", ...canvasTab(ctx.mode) },
              [str(node.props.ctaLabel)],
            ),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Loading spinner (uses the existing .hs-spin runtime animation)
// ---------------------------------------------------------------------------
const loadingSpinnerDef: ComponentDef = {
  type: "loading-spinner",
  label: "Loading Spinner",
  category: "feedback",
  icon: "Loader",
  description: "Rotating arc spinner with optional label",
  keywords: ["spinner", "loading", "loader", "busy", "waiting", "progress"],
  container: false,
  fields: [
    { key: "size", label: "Size (px)", kind: "number" },
    { key: "thickness", label: "Thickness (px)", kind: "number" },
    { key: "color", label: "Color", kind: "text", placeholder: "#5a45f2" },
    { key: "label", label: "Label", kind: "text", placeholder: "Loading…" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "loading-spinner",
    props: { size: 36, thickness: 4, color: "#5a45f2", label: "Loading…" },
    styles: { base: { default: { display: "inline-flex", "align-items": "center", gap: "10px" } } },
  }),
  render: (node) => {
    const size = Math.max(16, Math.min(96, Math.round(num(node.props.size, 36))));
    const thickness = Math.max(2, Math.min(16, Math.round(num(node.props.thickness, 4))));
    const color = /^#[0-9a-fA-F]{3,8}$/.test(str(node.props.color)) ? str(node.props.color, "#5a45f2") : "#5a45f2";
    return h("div", { ...baseAttrs(node), role: "status", "aria-label": str(node.props.label, "Loading"), style: "display:inline-flex;align-items:center;gap:10px;" }, [
      h("span", {
        class: "hs-spin",
        style: `display:inline-block;width:${size}px;height:${size}px;border-radius:9999px;border:${thickness}px solid rgba(9,12,25,0.1);border-top-color:${color};flex:none;`,
      }, []),
      ...(str(node.props.label) ? [h("span", { style: "font-size:13px;color:#5c6478;" }, [str(node.props.label)])] : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Reading progress (fixed top bar; export runtime drives the width)
// ---------------------------------------------------------------------------
const readingProgressDef: ComponentDef = {
  type: "reading-progress",
  label: "Reading Progress",
  category: "effects",
  icon: "Activity",
  description: "Top bar that fills as the page scrolls",
  keywords: ["reading", "progress", "scroll", "bar", "article", "indicator"],
  container: false,
  fields: [
    { key: "color", label: "Color", kind: "text", placeholder: "#5a45f2" },
    { key: "height", label: "Height (px)", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "reading-progress",
    props: { color: "#5a45f2", height: 3 },
    styles: { base: { default: { width: "100%" } } },
  }),
  render: (node) => {
    const color = /^#[0-9a-fA-F]{3,8}$/.test(str(node.props.color)) ? str(node.props.color, "#5a45f2") : "#5a45f2";
    const height = Math.max(2, Math.min(12, Math.round(num(node.props.height, 3))));
    // Initial 25% width previews the bar on canvas; export runtime replaces it
    // with the real scroll percentage immediately.
    return h("div", {
      ...baseAttrs(node),
      class: "hs-reading-progress",
      "data-hs-reading-progress": "1",
      style: `position:fixed;top:0;left:0;height:${height}px;width:25%;background:${color};z-index:9998;pointer-events:none;`,
    }, []);
  },
};

// ---------------------------------------------------------------------------
// Skip link (accessibility; visually hidden until keyboard focus)
// ---------------------------------------------------------------------------
const skipLinkDef: ComponentDef = {
  type: "skip-link",
  label: "Skip Link",
  category: "basic",
  icon: "Navigation",
  description: "Hidden 'skip to content' link for keyboard users",
  keywords: ["skip", "accessibility", "a11y", "keyboard", "focus", "navigation"],
  container: false,
  fields: [
    { key: "target", label: "Target (element ID)", kind: "text", placeholder: "main" },
    { key: "label", label: "Label", kind: "text", placeholder: "Skip to content" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "skip-link",
    props: { target: "main", label: "Skip to content" },
    styles: { base: { default: { display: "contents" } } },
  }),
  render: (node) => {
    const rawTarget = str(node.props.target, "main").replace(/^#/, "").trim();
    const target = /^[A-Za-z][\w-]*$/.test(rawTarget) ? `#${rawTarget}` : "#main";
    return h("a", { ...baseAttrs(node), class: "hs-skip-link", href: target }, [str(node.props.label, "Skip to content")]);
  },
};

// ---------------------------------------------------------------------------
// Typewriter text (CSS steps reveal + blinking caret)
// ---------------------------------------------------------------------------
const typewriterTextDef: ComponentDef = {
  type: "typewriter-text",
  label: "Typewriter Text",
  category: "effects",
  icon: "Type",
  description: "Text that types itself out with a caret",
  keywords: ["typewriter", "typing", "text", "animation", "hero", "caret", "effect"],
  container: false,
  fields: [
    { key: "text", label: "Text", kind: "text" },
    { key: "speed", label: "Duration (s)", kind: "number" },
    { key: "size", label: "Font size (px)", kind: "number" },
    { key: "caret", label: "Show caret", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "typewriter-text",
    props: { text: "Build interfaces, not just pages.", speed: 3, size: 30, caret: true },
    styles: { base: { default: { display: "inline-flex" } } },
  }),
  render: (node) => {
    const text = str(node.props.text, "Typing…").slice(0, 200);
    const chars = Math.max(1, text.length);
    const speed = Math.max(0.4, Math.min(20, num(node.props.speed, 3)));
    const size = Math.max(12, Math.min(96, Math.round(num(node.props.size, 30))));
    const caret = node.props.caret !== false;
    const typing = `hs-typing ${speed}s steps(${chars}, end) forwards`;
    const animation = caret ? `${typing}, hs-caret-blink 900ms step-end infinite` : typing;
    return h("span", {
      ...baseAttrs(node),
      class: "hs-typewriter",
      style: `display:inline-block;max-width:100%;overflow:hidden;white-space:nowrap;width:${chars}ch;font-size:${size}px;font-weight:800;letter-spacing:-0.02em;color:#0b1020;animation:${animation};${caret ? "border-right:2px solid #5a45f2;padding-right:3px;" : ""}vertical-align:bottom;`,
    }, [text]);
  },
};

// ---------------------------------------------------------------------------
// Product gallery (main image + clickable thumbnails)
// ---------------------------------------------------------------------------
const productGalleryDef: ComponentDef = {
  type: "product-gallery",
  label: "Product Gallery",
  category: "media",
  icon: "Images",
  description: "Main image with thumbnail switcher",
  keywords: ["gallery", "product", "images", "thumbnails", "photos", "showcase"],
  container: false,
  fields: [
    { key: "images", label: "Images", kind: "items", columns: ["Image URL", "Caption"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "product-gallery",
    props: {
      images: [
        { a: "https://picsum.photos/seed/hs-gal1/720/480", b: "Front view" },
        { a: "https://picsum.photos/seed/hs-gal2/720/480", b: "Detail" },
        { a: "https://picsum.photos/seed/hs-gal3/720/480", b: "In use" },
        { a: "https://picsum.photos/seed/hs-gal4/720/480", b: "Packaging" },
      ],
    },
    styles: { base: { default: { display: "flex", "flex-direction": "column", gap: "10px", width: "100%" } } },
  }),
  render: (node, ctx) => {
    const images = readItems(node.props.images).filter((img) => img.b);
    const first = images[0];
    return h("div", { ...baseAttrs(node), class: "hs-gallery", "data-hs-gallery": "1", style: "display:flex;flex-direction:column;gap:10px;width:100%;" }, [
      h("div", { style: "position:relative;border-radius:16px;overflow:hidden;border:1px solid rgba(9,12,25,0.1);background:#f2f4fa;" }, [
        h("img", {
          "data-hs-gallery-main": "1",
          src: first?.b ?? "",
          alt: first?.a ?? "Product image",
          style: "display:block;width:100%;aspect-ratio:3/2;object-fit:cover;",
        }, []),
      ]),
      ...(images.length > 1
        ? [
            h(
              "div",
              { class: "hs-gallery-thumbs", style: "display:flex;gap:8px;overflow-x:auto;padding-bottom:4px;" },
              images.map((img, i) =>
                h(
                  "button",
                  {
                    type: "button",
                    ...(i === 0 ? { class: "hs-gallery-thumb is-active" } : { class: "hs-gallery-thumb" }),
                    "data-hs-gallery-thumb": "1",
                    "data-src": img.b,
                    "aria-label": img.a || `Image ${i + 1}`,
                    title: img.a,
                    style: "flex:none;padding:0;border:0;background:transparent;border-radius:10px;overflow:hidden;cursor:pointer;",
                    ...canvasTab(ctx.mode),
                  },
                  [
                    h("img", {
                      src: img.b,
                      alt: "",
                      style: "display:block;width:72px;height:52px;object-fit:cover;",
                    }, []),
                  ],
                ),
              ),
            ),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Filter bar (search + chips + sort; static markup)
// ---------------------------------------------------------------------------
const filterBarDef: ComponentDef = {
  type: "filter-bar",
  label: "Filter Bar",
  category: "forms",
  icon: "SlidersHorizontal",
  description: "Search, filter chips and sort toolbar",
  keywords: ["filter", "toolbar", "search", "sort", "chips", "table", "list controls"],
  container: false,
  fields: [
    { key: "placeholder", label: "Search placeholder", kind: "text" },
    { key: "filters", label: "Filter chips", kind: "items", columns: ["Label", ""] },
    { key: "sortOptions", label: "Sort options (comma separated)", kind: "text", placeholder: "Newest, Popular, A–Z" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "filter-bar",
    props: {
      placeholder: "Search results…",
      sortOptions: "Newest, Popular, A–Z",
      filters: [
        { a: "All", b: "" },
        { a: "Design", b: "" },
        { a: "Engineering", b: "" },
        { a: "Marketing", b: "" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "align-items": "center",
          gap: "8px",
          padding: "10px 12px",
          "border-radius": "14px",
          background: "#fff",
          border: `1px solid ${TOKENS.border}`,
          width: "100%",
          "flex-wrap": "wrap",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const filters = readItems(node.props.filters).filter((f) => f.a);
    const sorts = str(node.props.sortOptions, "Newest")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);
    return h("div", { ...baseAttrs(node), role: "search" }, [
      h("span", { style: "display:inline-flex;align-items:center;gap:7px;flex:1;min-width:150px;padding:8px 12px;border-radius:10px;background:#f2f4fa;color:#5c6478;" }, [
        iconSvg("search", 15),
        h("input", {
          type: "search",
          placeholder: str(node.props.placeholder, "Search…"),
          style: "flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:13px;color:#0b1020;",
          ...canvasTab(ctx.mode),
        }),
      ]),
      h(
        "div",
        { style: "display:flex;gap:6px;flex-wrap:wrap;" },
        filters.map((filter, i) =>
          h(
            "button",
            {
              type: "button",
              ...(i === 0 ? { style: "padding:7px 14px;border-radius:9999px;border:1.5px solid #5a45f2;background:rgba(90,69,242,0.09);color:#5a45f2;font:inherit;font-size:12.5px;font-weight:700;cursor:pointer;" } : { style: "padding:7px 14px;border-radius:9999px;border:1.5px solid rgba(9,12,25,0.12);background:transparent;color:#5c6478;font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;" }),
              ...canvasTab(ctx.mode),
            },
            [filter.a],
          ),
        ),
      ),
      ...(sorts.length
        ? [
            h(
              "select",
              { "aria-label": "Sort by", style: "padding:8px 12px;border-radius:10px;border:1.5px solid rgba(9,12,25,0.12);background:#fff;font:inherit;font-size:12.5px;color:#2a3147;cursor:pointer;", ...canvasTab(ctx.mode) },
              sorts.map((sort, i) => h("option", { ...(i === 0 ? { selected: "" } : {}) }, [sort])),
            ),
          ]
        : []),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Countdown timer (static tiles; export runtime counts down live)
// ---------------------------------------------------------------------------
const countdownTimerDef: ComponentDef = {
  type: "countdown-timer",
  label: "Countdown Timer",
  category: "marketing",
  icon: "CalendarDays",
  description: "Days/hours/minutes/seconds launch countdown",
  keywords: ["countdown", "timer", "launch", "coming soon", "deadline", "event"],
  container: false,
  fields: [
    { key: "target", label: "Target date (ISO)", kind: "text", placeholder: "2026-12-31T00:00:00" },
    { key: "label", label: "Label", kind: "text", placeholder: "Launching in" },
    { key: "days", label: "Fallback days", kind: "number" },
    { key: "hours", label: "Fallback hours", kind: "number" },
    { key: "minutes", label: "Fallback minutes", kind: "number" },
    { key: "seconds", label: "Fallback seconds", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "countdown-timer",
    props: { target: "2026-12-31T00:00:00", label: "Launching in", days: 28, hours: 6, minutes: 42, seconds: 10 },
    styles: { base: { default: { display: "inline-flex", "flex-direction": "column", gap: "10px", "align-items": "center" } } },
  }),
  render: (node) => {
    const target = str(node.props.target).trim();
    const validTarget = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?/.test(target);
    const clampUnit = (value: unknown, max: number): number => Math.max(0, Math.min(max, Math.round(num(value, 0))));
    const tiles: Array<[string, number]> = [
      ["days", clampUnit(node.props.days, 999)],
      ["hours", clampUnit(node.props.hours, 23)],
      ["mins", clampUnit(node.props.minutes, 59)],
      ["secs", clampUnit(node.props.seconds, 59)],
    ];
    return h("div", {
      ...baseAttrs(node),
      ...(validTarget ? { "data-hs-countdown": target } : {}),
      style: "display:inline-flex;flex-direction:column;gap:10px;align-items:center;",
    }, [
      ...(str(node.props.label) ? [h("span", { style: "font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.09em;color:#8b92a6;" }, [str(node.props.label)])] : []),
      h("div", { style: "display:flex;gap:10px;" }, tiles.map(([unit, value]) =>
        h("div", { style: "display:flex;flex-direction:column;align-items:center;gap:4px;" }, [
          h(
            "span",
            {
              "data-hs-cd": unit,
              style: "display:inline-flex;align-items:center;justify-content:center;min-width:64px;padding:12px 10px;border-radius:14px;background:#0b1020;color:#fff;font-size:26px;font-weight:800;letter-spacing:-0.02em;font-variant-numeric:tabular-nums;",
            },
            [String(value).padStart(2, "0")],
          ),
          h("span", { style: "font-size:10.5px;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:#8b92a6;" }, [
            unit === "days" ? "Days" : unit === "hours" ? "Hours" : unit === "mins" ? "Minutes" : "Seconds",
          ]),
        ]),
      )),
    ]);
  },
};

export const UX2_DEFS: ComponentDef[] = [
  chatThreadDef,
  onboardingChecklistDef,
  loadingSpinnerDef,
  readingProgressDef,
  skipLinkDef,
  typewriterTextDef,
  productGalleryDef,
  filterBarDef,
  countdownTimerDef,
];
