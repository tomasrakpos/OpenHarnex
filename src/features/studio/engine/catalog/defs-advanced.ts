// Harnex Studio catalog — advanced / developer-facing components.
//
// Pattern inspiration only: MagicUI terminal & code-comparison, daisyUI
// mockup-window, react-bits Stepper/Masonry, shadcn command & file-tree.
// Original native renderers.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, iconSvg, LEAF_FIELDS_ID, readItems, str, TOKENS } from "./helpers";

// ---------------------------------------------------------------------------
// Code window (macOS-style)
// ---------------------------------------------------------------------------
const codeWindowDef: ComponentDef = {
  type: "code-window",
  label: "Code Window",
  category: "advanced",
  icon: "Code2",
  description: "Browser-chrome window with code",
  keywords: ["code", "window", "macos", "snippet", "developer"],
  container: false,
  fields: [
    { key: "title", label: "Window title", kind: "text", placeholder: "App.tsx" },
    { key: "lines", label: "Code lines", kind: "items", columns: ["Line", ""] },
    { key: "language", label: "Language tag", kind: "text", placeholder: "tsx" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "code-window",
    props: {
      title: "hero.tsx",
      language: "tsx",
      lines: [
        { a: "import { Hero } from \"@harnex/ui\";", b: "" },
        { a: "", b: "" },
        { a: "export default function Page() {", b: "" },
        { a: "  return <Hero title=\"Ship faster\" cta=\"Start\" />;", b: "" },
        { a: "}", b: "" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          width: "100%",
          "max-width": "560px",
          "border-radius": "14px",
          overflow: "hidden",
          "box-shadow": "0 24px 60px -20px rgba(8,10,25,0.5)",
          border: "1px solid rgba(255,255,255,0.08)",
        },
      },
    },
  }),
  render: (node) => {
    const lines = readItems(node.props.lines).slice(0, 24);
    const title = str(node.props.title, "code.tsx");
    const children: VNode["children"] = [
      h("div", { style: "display:flex;align-items:center;gap:8px;padding:11px 14px;background:#1a1f38;border-bottom:1px solid rgba(255,255,255,0.07);" }, [
        ...["#ff5f57", "#febc2e", "#28c840"].map((c) => h("span", { style: `width:11px;height:11px;border-radius:9999px;background:${c};flex:none;` })),
        h("span", { style: "flex:1;text-align:center;font-size:12px;color:rgba(255,255,255,0.55);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;" }, [title]),
        ...(str(node.props.language) ? [h("span", { style: "font-size:10.5px;font-weight:700;color:rgba(255,255,255,0.4);border:1px solid rgba(255,255,255,0.14);padding:2px 7px;border-radius:6px;" }, [str(node.props.language)])] : []),
      ]),
      h(
        "pre",
        { style: "margin:0;padding:16px 18px;background:#12162b;overflow-x:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;line-height:1.75;color:#d7dcf5;" },
        [
          h("code", {}, lines.map((l, i) => h("span", { style: "display:block;white-space:pre;" }, [
            h("span", { style: "display:inline-block;width:2ch;margin-right:14px;color:rgba(255,255,255,0.25);user-select:none;text-align:right;" }, [String(i + 1)]),
            l.a || " ",
          ]))),
        ],
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Terminal window
// ---------------------------------------------------------------------------
const terminalWindowDef: ComponentDef = {
  type: "terminal-window",
  label: "Terminal Window",
  category: "advanced",
  icon: "Terminal",
  description: "CLI session mock with prompts",
  keywords: ["terminal", "cli", "command", "shell", "developer"],
  container: false,
  fields: [
    { key: "title", label: "Window title", kind: "text", placeholder: "bash" },
    { key: "lines", label: "Lines ($ command / output)", kind: "items", columns: ["Command", "Output"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "terminal-window",
    props: {
      title: "bash — harnex",
      lines: [
        { a: "npx harnex init", b: "✔ Project scaffolded in 1.2s" },
        { a: "npx harnex add hero stats", b: "✔ 2 components added" },
        { a: "npm run build", b: "✔ Built in 4.8s → dist/" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          width: "100%",
          "max-width": "560px",
          "border-radius": "14px",
          overflow: "hidden",
          "box-shadow": "0 24px 60px -20px rgba(8,10,25,0.5)",
          border: "1px solid rgba(255,255,255,0.08)",
        },
      },
    },
  }),
  render: (node) => {
    const lines = readItems(node.props.lines).slice(0, 16);
    const children: VNode["children"] = [
      h("div", { style: "display:flex;align-items:center;gap:8px;padding:11px 14px;background:#1a1f38;border-bottom:1px solid rgba(255,255,255,0.07);" }, [
        ...["#ff5f57", "#febc2e", "#28c840"].map((c) => h("span", { style: `width:11px;height:11px;border-radius:9999px;background:${c};flex:none;` })),
        h("span", { style: "flex:1;text-align:center;font-size:12px;color:rgba(255,255,255,0.55);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;" }, [str(node.props.title, "terminal")]),
      ]),
      h(
        "div",
        { style: "padding:16px 18px;background:#0c0f1f;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;line-height:1.8;overflow-x:auto;" },
        lines.flatMap((l) => [
          h("div", { style: "color:#7dd3fc;white-space:pre-wrap;" }, [`$ ${l.a}`]),
          ...(l.b ? [h("div", { style: "color:rgba(255,255,255,0.6);white-space:pre-wrap;margin-bottom:6px;" }, [l.b])] : []),
        ]),
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Command palette
// ---------------------------------------------------------------------------
const commandPaletteDef: ComponentDef = {
  type: "command-palette",
  label: "Command Palette",
  category: "advanced",
  icon: "Command",
  description: "⌘K search dialog mock",
  keywords: ["command", "palette", "cmdk", "search", "shortcut"],
  container: false,
  fields: [
    { key: "placeholder", label: "Placeholder", kind: "text" },
    { key: "items", label: "Results (label / hint)", kind: "items", columns: ["Label", "Hint"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "command-palette",
    props: {
      placeholder: "Type a command…",
      items: [
        { a: "Insert hero section", b: "Hero" },
        { a: "Toggle dark mode", b: "Theme" },
        { a: "Export site", b: "Build" },
        { a: "Invite teammate", b: "Team" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          width: "100%",
          "max-width": "460px",
          "border-radius": "16px",
          overflow: "hidden",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          "box-shadow": "0 30px 70px -24px rgba(20,28,60,0.4)",
        },
      },
    },
  }),
  render: (node, ctx) => {
    const items = readItems(node.props.items).slice(0, 10);
    const children: VNode["children"] = [
      h("div", { style: `display:flex;align-items:center;gap:10px;padding:13px 16px;border-bottom:1px solid ${TOKENS.border};` }, [
        h("span", { style: `color:${TOKENS.faint};flex:none;display:inline-flex;` }, [iconSvg("search", 16)]),
        h("input", {
          type: "text",
          ...canvasTab("canvas"),
          placeholder: str(node.props.placeholder, "Search…"),
          style: `flex:1;min-width:0;border:0;outline:none;background:transparent;font:inherit;font-size:14px;color:${TOKENS.foreground};`,
        }),
        h("kbd", { style: `font-size:10.5px;font-weight:700;color:${TOKENS.faint};border:1px solid ${TOKENS.border};border-radius:6px;padding:2px 6px;background:${TOKENS.surface2};` }, ["ESC"]),
      ]),
      h(
        "ul",
        { style: "list-style:none;margin:0;padding:6px;display:flex;flex-direction:column;gap:2px;max-height:260px;overflow-y:auto;" },
        items.map((it, i) =>
          h("li", {}, [
            h(
              "button",
              {
                type: "button",
                ...canvasTab(ctx.mode),
                style: `display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;padding:9px 11px;border:0;border-radius:10px;background:${i === 0 ? TOKENS.primarySoft : "transparent"};font:inherit;font-size:13.5px;color:${TOKENS.foregroundSoft};cursor:pointer;text-align:start;`,
              },
              [
                h("span", { style: "display:inline-flex;align-items:center;gap:9px;" }, [iconSvg("chevron-right", 14), it.a]),
                ...(it.b ? [h("span", { style: `font-size:11px;font-weight:600;color:${TOKENS.faint};background:${TOKENS.surface2};padding:2px 8px;border-radius:9999px;` }, [it.b])] : []),
              ],
            ),
          ]),
        ),
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// File tree
// ---------------------------------------------------------------------------
const fileTreeDef: ComponentDef = {
  type: "file-tree",
  label: "File Tree",
  category: "advanced",
  icon: "FolderTree",
  description: "Project explorer list",
  keywords: ["file", "tree", "explorer", "folders", "project"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "items", label: "Entries (name / kind: folder|file)", kind: "items", columns: ["Name", "Type (folder/file)"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "file-tree",
    props: {
      title: "src",
      items: [
        { a: "components", b: "folder" },
        { a: "hero.tsx", b: "file" },
        { a: "stats.tsx", b: "file" },
        { a: "lib", b: "folder" },
        { a: "utils.ts", b: "file" },
        { a: "styles.css", b: "file" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          width: "100%",
          "max-width": "360px",
          "border-radius": "14px",
          "background-color": TOKENS.surface1,
          border: `1px solid ${TOKENS.border}`,
          overflow: "hidden",
        },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).slice(0, 20);
    const children: VNode["children"] = [];
    if (str(node.props.title))
      children.push(
        h("div", { style: `display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid ${TOKENS.border};background:${TOKENS.surface2};` }, [
          h("span", { style: `color:${TOKENS.primary};display:inline-flex;` }, [iconSvg("folder", 15)]),
          h("strong", { style: "font-size:12.5px;letter-spacing:0.02em;" }, [str(node.props.title)]),
        ]),
      );
    children.push(
      h(
        "ul",
        { style: "list-style:none;margin:0;padding:8px;display:flex;flex-direction:column;gap:1px;" },
        items.map((it) => {
          const isFolder = it.b.trim().toLowerCase() === "folder";
          return h("li", {}, [
            h(
              "span",
              { style: `display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;font-size:13px;color:${TOKENS.foregroundSoft};cursor:default;` },
              [
                h("span", { style: `display:inline-flex;color:${isFolder ? "#f59e0b" : TOKENS.faint};` }, [iconSvg(isFolder ? "folder" : "file", 15)]),
                it.a,
              ],
            ),
          ]);
        }),
      ),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// JSON viewer
// ---------------------------------------------------------------------------
const jsonViewerDef: ComponentDef = {
  type: "json-viewer",
  label: "JSON Viewer",
  category: "advanced",
  icon: "Braces",
  description: "Key/value data table",
  keywords: ["json", "viewer", "data", "keys", "config"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text", placeholder: "config.json" },
    { key: "items", label: "Entries (key / value)", kind: "items", columns: ["Key", "Value"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "json-viewer",
    props: {
      title: "config.json",
      items: [
        { a: "theme", b: "\"midnight\"" },
        { a: "radius", b: "16" },
        { a: "i18n", b: "[\"en\", \"es\"]" },
        { a: "features.darkMode", b: "true" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          "flex-direction": "column",
          width: "100%",
          "max-width": "480px",
          "border-radius": "14px",
          overflow: "hidden",
          border: "1px solid rgba(255,255,255,0.08)",
          "background-color": "#12162b",
        },
      },
    },
  }),
  render: (node) => {
    const items = readItems(node.props.items).slice(0, 20);
    const mono = "ui-monospace,SFMono-Regular,Menlo,monospace";
    const children: VNode["children"] = [];
    if (str(node.props.title)) children.push(h("div", { style: `padding:10px 14px;border-bottom:1px solid rgba(255,255,255,0.07);font-family:${mono};font-size:12px;color:rgba(255,255,255,0.55);` }, [str(node.props.title)]));
    children.push(
      h("div", { style: `padding:12px 16px;font-family:${mono};font-size:12.5px;line-height:1.9;overflow-x:auto;` }, [
        h("span", { style: "color:rgba(255,255,255,0.4);" }, ["{"]),
        ...items.map((it, i) =>
          h("span", { style: "display:block;padding-inline-start:18px;" }, [
            h("span", { style: "color:#7dd3fc;" }, [it.a]),
            h("span", { style: "color:rgba(255,255,255,0.4);" }, [": "]),
            h("span", { style: "color:#fbbf24;" }, [it.b]),
            ...(i < items.length - 1 ? [h("span", { style: "color:rgba(255,255,255,0.4);" }, [","])] : []),
          ]),
        ),
        h("span", { style: "color:rgba(255,255,255,0.4);" }, ["}"]),
      ]),
    );
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Kanban board
// ---------------------------------------------------------------------------
const kanbanBoardDef: ComponentDef = {
  type: "kanban-board",
  label: "Kanban Board",
  category: "advanced",
  icon: "Kanban",
  description: "Column board with task cards",
  keywords: ["kanban", "board", "tasks", "columns", "trello"],
  container: false,
  fields: [
    { key: "columns", label: "Columns (name / accent)", kind: "items", columns: ["Column", "Accent color"] },
    { key: "cards", label: "Cards (title / column name)", kind: "items", columns: ["Card", "Column"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "kanban-board",
    props: {
      columns: [
        { a: "Backlog", b: "#5c6478" },
        { a: "In progress", b: "#5a45f2" },
        { a: "Done", b: "#0f9d69" },
      ],
      cards: [
        { a: "Design catalog previews", b: "Backlog" },
        { a: "Ship inspector v2", b: "In progress" },
        { a: "Migrate templates", b: "In progress" },
        { a: "Remove legacy import", b: "Done" },
      ],
    },
    styles: {
      base: {
        default: {
          display: "flex",
          gap: "14px",
          width: "100%",
          "overflow-x": "auto",
          padding: "4px",
          "align-items": "flex-start",
        },
      },
    },
  }),
  render: (node) => {
    const columns = readItems(node.props.columns).slice(0, 5);
    const cards = readItems(node.props.cards).slice(0, 30);
    const children: VNode["children"] = columns.map((col) => {
      const colCards = cards.filter((c) => c.b.trim() === col.a.trim());
      return h("div", { style: `flex:1;min-width:190px;display:flex;flex-direction:column;gap:9px;padding:13px;border-radius:15px;background:${TOKENS.surface2};` }, [
        h("div", { style: "display:flex;align-items:center;gap:8px;padding:2px 4px 4px;" }, [
          h("span", { style: `width:9px;height:9px;border-radius:9999px;background:${col.b || TOKENS.primary};flex:none;` }),
          h("strong", { style: `font-size:12.5px;font-weight:700;color:${TOKENS.foregroundSoft};flex:1;` }, [col.a]),
          h("span", { style: `font-size:11px;font-weight:700;color:${TOKENS.faint};background:${TOKENS.surface1};border-radius:9999px;padding:1px 7px;` }, [String(colCards.length)]),
        ]),
        ...colCards.map((c) =>
          h("div", { style: `padding:11px 13px;border-radius:11px;background:${TOKENS.surface1};border:1px solid ${TOKENS.border};box-shadow:0 2px 8px rgba(20,28,60,0.06);` }, [
            h("span", { style: `font-size:13px;font-weight:600;color:${TOKENS.foregroundSoft};line-height:1.4;` }, [c.a]),
          ]),
        ),
      ]);
    });
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Pricing toggle
// ---------------------------------------------------------------------------
const pricingToggleDef: ComponentDef = {
  type: "pricing-toggle",
  label: "Pricing Toggle",
  category: "advanced",
  icon: "RefreshCw",
  description: "Monthly / yearly billing switch",
  keywords: ["pricing", "toggle", "billing", "switch", "yearly"],
  container: false,
  fields: [
    { key: "left", label: "Left label", kind: "text" },
    { key: "right", label: "Right label", kind: "text" },
    { key: "badge", label: "Savings badge", kind: "text", placeholder: "Save 20%" },
    { key: "active", label: "Active side", kind: "select", options: [{ value: "left", label: "Left" }, { value: "right", label: "Right" }] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "pricing-toggle",
    props: { left: "Monthly", right: "Yearly", badge: "Save 20%", active: "right" },
    styles: { base: { default: { display: "flex", "align-items": "center", gap: "12px", width: "100%", "justify-content": "center", "flex-wrap": "wrap" } } },
  }),
  render: (node, ctx) => {
    const active = str(node.props.active, "right") === "left" ? "left" : "right";
    const seg = (label: string, side: "left" | "right"): VNode =>
      h(
        "button",
        {
          type: "button",
          ...canvasTab(ctx.mode),
          "aria-pressed": active === side,
          style: `padding:9px 20px;border-radius:9999px;border:0;font:inherit;font-size:13.5px;font-weight:700;cursor:pointer;background:${active === side ? TOKENS.primary : "transparent"};color:${active === side ? "#fff" : TOKENS.muted};box-shadow:${active === side ? "0 6px 16px rgba(90,69,242,0.3)" : "none"};transition:all 150ms ease;`,
        },
        [label],
      );
    return h("div", baseAttrs(node), [
      h("div", { style: `display:inline-flex;padding:4px;border-radius:9999px;background:${TOKENS.surface2};border:1px solid ${TOKENS.border};` }, [
        seg(str(node.props.left, "Monthly"), "left"),
        seg(str(node.props.right, "Yearly"), "right"),
      ]),
      ...(str(node.props.badge) ? [h("span", { style: `padding:4px 11px;border-radius:9999px;background:rgba(15,157,105,0.12);color:#0b6e4a;font-size:12px;font-weight:700;` }, [str(node.props.badge)])] : []),
    ]);
  },
};

export const ADVANCED_DEFS: ComponentDef[] = [codeWindowDef, terminalWindowDef, commandPaletteDef, fileTreeDef, jsonViewerDef, kanbanBoardDef, pricingToggleDef];
