// Harnex Studio catalog — data visualization expansion (M5).
//
// Adds: funnel chart, heatmap grid, gantt chart, sparkline, progress ring,
// API endpoint list. The catalog already treats chart types as separate
// components (bar/line/donut), so these follow the same granularity. Pure
// inline styles + SVG — no runtime CSS or JS dependencies.

import type { ComponentDef } from "../registry";
import { h, type VNode } from "../vnode";
import { baseAttrs, canvasTab, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

const CHART_COLORS = ["#5a45f2", "#0e9bab", "#7c3aed", "#f59e0b", "#0f9d69", "#ef4444"];

// ---------------------------------------------------------------------------
// Funnel chart (stage → value, proportional centered bars)
// ---------------------------------------------------------------------------
const funnelChartDef: ComponentDef = {
  type: "funnel-chart",
  label: "Funnel Chart",
  category: "dashboard",
  icon: "ChartColumn",
  description: "Conversion funnel with proportional stages",
  keywords: ["funnel", "conversion", "stages", "chart", "analytics", "pipeline"],
  container: false,
  fields: [
    { key: "stages", label: "Stages", kind: "items", columns: ["Stage", "Value"] },
    { key: "showPercent", label: "Show conversion %", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "funnel-chart",
    props: {
      showPercent: true,
      stages: [
        { a: "Visitors", b: "24,800" },
        { a: "Sign-ups", b: "9,120" },
        { a: "Activated", b: "4,380" },
        { a: "Paying", b: "1,240" },
      ],
    },
    styles: {
      base: {
        default: { display: "flex", "flex-direction": "column", gap: "8px", width: "100%" },
      },
    },
  }),
  render: (node) => {
    const stages = readItems(node.props.stages).filter((s) => s.a);
    const values = stages.map((s) => {
      const n = Number.parseFloat(s.b.replace(/[^0-9.\-]/g, ""));
      return Number.isFinite(n) ? Math.max(0, n) : 0;
    });
    const max = Math.max(1, ...values);
    return h("div", { ...baseAttrs(node), style: "display:flex;flex-direction:column;gap:8px;width:100%;" }, stages.map((stage, i) => {
      const pct = Math.round((values[i]! / max) * 100);
      const color = CHART_COLORS[i % CHART_COLORS.length]!;
      const prev = i > 0 ? values[i - 1]! : 0;
      const conv = i > 0 && prev > 0 ? Math.round((values[i]! / prev) * 100) : null;
      return h("div", { style: "display:flex;flex-direction:column;gap:3px;" }, [
        h("div", { style: "display:flex;justify-content:space-between;gap:10px;font-size:12.5px;" }, [
          h("span", { style: "font-weight:600;color:#2a3147;" }, [stage.a]),
          h("span", { style: "color:#5c6478;font-variant-numeric:tabular-nums;" }, [
            stage.b || String(values[i]),
            ...(node.props.showPercent && conv !== null ? [` · ${conv}%`] : []),
          ]),
        ]),
        h("div", { style: "height:30px;border-radius:9px;background:rgba(9,12,25,0.05);overflow:hidden;" }, [
          h("div", { style: `height:100%;width:${pct}%;margin:0 auto;border-radius:9px;background:${color};transition:width 200ms ease;` }, []),
        ]),
      ]);
    }));
  },
};

// ---------------------------------------------------------------------------
// Heatmap grid (contribution-style, deterministic from seed)
// ---------------------------------------------------------------------------
function seedRandom(seed: string, index: number): number {
  let hval = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hval ^= seed.charCodeAt(i);
    hval = Math.imul(hval, 16777619);
  }
  hval ^= index;
  hval = Math.imul(hval, 16777619);
  hval ^= hval >>> 13;
  return ((hval >>> 0) % 1000) / 1000;
}

const heatmapGridDef: ComponentDef = {
  type: "heatmap-grid",
  label: "Heatmap Grid",
  category: "dashboard",
  icon: "Grid3x3",
  description: "Contribution-style activity heatmap",
  keywords: ["heatmap", "contributions", "activity", "grid", "calendar", "intensity"],
  container: false,
  fields: [
    { key: "weeks", label: "Weeks", kind: "number" },
    { key: "seed", label: "Seed", kind: "text" },
    { key: "cellSize", label: "Cell size (px)", kind: "number" },
    { key: "label", label: "Title", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "heatmap-grid",
    props: { weeks: 18, seed: "harnex", cellSize: 13, label: "Activity this year" },
    styles: { base: { default: { display: "inline-flex", "flex-direction": "column", gap: "8px" } } },
  }),
  render: (node) => {
    const weeks = Math.max(4, Math.min(53, Math.round(num(node.props.weeks, 18))));
    const cell = Math.max(8, Math.min(24, Math.round(num(node.props.cellSize, 13))));
    const seed = str(node.props.seed, "seed");
    const levels = ["rgba(9,12,25,0.06)", "rgba(90,69,242,0.22)", "rgba(90,69,242,0.42)", "rgba(90,69,242,0.66)", "#5a45f2"];
    const columns: VNode[] = [];
    for (let w = 0; w < weeks; w++) {
      const cells: VNode[] = [];
      for (let d = 0; d < 7; d++) {
        const r = seedRandom(seed, w * 7 + d);
        const level = r > 0.82 ? 4 : r > 0.62 ? 3 : r > 0.42 ? 2 : r > 0.24 ? 1 : 0;
        cells.push(
          h("div", {
            style: `width:${cell}px;height:${cell}px;border-radius:4px;background:${levels[level]};`,
            title: `Week ${w + 1}, day ${d + 1}`,
          }, []),
        );
      }
      columns.push(h("div", { style: "display:flex;flex-direction:column;gap:4px;" }, cells));
    }
    return h("div", { ...baseAttrs(node), style: "display:inline-flex;flex-direction:column;gap:8px;" }, [
      ...(str(node.props.label) ? [h("span", { style: "font-size:12.5px;font-weight:700;color:#2a3147;" }, [str(node.props.label)])] : []),
      h("div", { style: "display:flex;gap:4px;" }, columns),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Gantt chart (task bars across a time range)
// ---------------------------------------------------------------------------
const ganttChartDef: ComponentDef = {
  type: "gantt-chart",
  label: "Gantt Chart",
  category: "dashboard",
  icon: "Kanban",
  description: "Timeline bars per task across days",
  keywords: ["gantt", "timeline", "tasks", "schedule", "project", "planning", "bars"],
  container: false,
  fields: [
    { key: "tasks", label: "Tasks", kind: "items", columns: ["Task", "Start day, length (days)"] },
    { key: "totalDays", label: "Total days", kind: "number" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "gantt-chart",
    props: {
      totalDays: 20,
      tasks: [
        { a: "Discovery", b: "0,4" },
        { a: "Design", b: "3,6" },
        { a: "Build", b: "7,8" },
        { a: "QA & polish", b: "13,5" },
        { a: "Launch", b: "18,2" },
      ],
    },
    styles: {
      base: {
        default: { display: "flex", "flex-direction": "column", gap: "8px", width: "100%", padding: "18px", "border-radius": "16px", background: "#fff", border: `1px solid ${TOKENS.border}` },
      },
    },
  }),
  render: (node) => {
    const tasks = readItems(node.props.tasks).filter((t) => t.a);
    const total = Math.max(2, Math.min(120, Math.round(num(node.props.totalDays, 20))));
    return h("div", { ...baseAttrs(node), style: "display:flex;flex-direction:column;gap:8px;width:100%;" }, tasks.map((task, i) => {
      const [startRaw, lenRaw] = task.b.split(",").map((part) => Number.parseInt(part.trim(), 10));
      const start = Math.max(0, Math.min(total - 1, Number.isFinite(startRaw) ? startRaw : 0));
      const length = Math.max(1, Math.min(total - start, Number.isFinite(lenRaw) ? lenRaw : 2));
      const left = (start / total) * 100;
      const width = (length / total) * 100;
      const color = CHART_COLORS[i % CHART_COLORS.length]!;
      return h("div", { style: "display:flex;align-items:center;gap:10px;" }, [
        h("span", { style: "flex:none;width:110px;font-size:12px;font-weight:600;color:#2a3147;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, [task.a]),
        h("div", { style: "position:relative;flex:1;height:22px;border-radius:7px;background:rgba(9,12,25,0.045);" }, [
          h("div", {
            style: `position:absolute;top:3px;bottom:3px;left:${left}%;width:${width}%;border-radius:5px;background:${color};box-shadow:0 2px 6px rgba(20,28,60,0.18);`,
            title: `${task.a}: day ${start + 1}–${start + length}`,
          }, []),
        ]),
      ]);
    }));
  },
};

// ---------------------------------------------------------------------------
// Sparkline (tiny inline trend, SVG)
// ---------------------------------------------------------------------------
const sparklineDef: ComponentDef = {
  type: "sparkline",
  label: "Sparkline",
  category: "dashboard",
  icon: "TrendingUp",
  description: "Mini inline trend line from comma values",
  keywords: ["sparkline", "trend", "mini", "chart", "inline", "metrics"],
  container: false,
  fields: [
    { key: "values", label: "Values (comma separated)", kind: "text", placeholder: "4, 8, 6, 9, 7, 12" },
    { key: "color", label: "Line color", kind: "text", placeholder: "#5a45f2" },
    { key: "height", label: "Height (px)", kind: "number" },
    { key: "fill", label: "Area fill", kind: "boolean" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "sparkline",
    props: { values: "4, 8, 6, 9, 7, 12, 10, 15, 13, 18", color: "#5a45f2", height: 44, fill: true },
    styles: { base: { default: { display: "inline-flex", width: "100%", "max-width": "260px" } } },
  }),
  render: (node) => {
    const values = str(node.props.values, "4, 8, 6, 9")
      .split(",")
      .map((part) => Number.parseFloat(part.trim()))
      .filter((n) => Number.isFinite(n))
      .slice(0, 60);
    const list = values.length >= 2 ? values : [0, 1];
    const height = Math.max(24, Math.min(120, Math.round(num(node.props.height, 44))));
    const color = /^#[0-9a-fA-F]{3,8}$/.test(str(node.props.color)) ? str(node.props.color, "#5a45f2") : "#5a45f2";
    const min = Math.min(...list);
    const max = Math.max(...list);
    const span = max - min || 1;
    const points = list.map((v, i) => `${(i / (list.length - 1)) * 100},${100 - ((v - min) / span) * 88 - 6}`);
    const attrs = { viewBox: "0 0 100 100", preserveAspectRatio: "none", style: `display:block;width:100%;height:${height}px;overflow:visible;` };
    return h("div", { ...baseAttrs(node), style: `display:inline-flex;width:100%;max-width:260px;` }, [
      h("svg", attrs, [
        ...(node.props.fill
          ? [h("polygon", { points: `0,100 ${points.join(" ")} 100,100`, fill: color, "fill-opacity": "0.12", stroke: "none" }, [])]
          : []),
        h("polyline", { points: points.join(" "), fill: "none", stroke: color, "stroke-width": "2.5", "stroke-linecap": "round", "stroke-linejoin": "round", "vector-effect": "non-scaling-stroke" }, []),
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Progress ring (circular determinate progress, SVG)
// ---------------------------------------------------------------------------
const progressRingDef: ComponentDef = {
  type: "progress-ring",
  label: "Progress Ring",
  category: "dashboard",
  icon: "Gauge",
  description: "Circular progress gauge with center label",
  keywords: ["progress", "ring", "circle", "gauge", "percent", "circular", "loader"],
  container: false,
  fields: [
    { key: "value", label: "Percent", kind: "number" },
    { key: "size", label: "Size (px)", kind: "number" },
    { key: "thickness", label: "Thickness (px)", kind: "number" },
    { key: "color", label: "Color", kind: "text", placeholder: "#5a45f2" },
    { key: "label", label: "Center label", kind: "text", placeholder: "64%" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "progress-ring",
    props: { value: 64, size: 120, thickness: 10, color: "#5a45f2", label: "" },
    styles: { base: { default: { display: "inline-flex" } } },
  }),
  render: (node) => {
    const value = Math.max(0, Math.min(100, Math.round(num(node.props.value, 64))));
    const size = Math.max(48, Math.min(240, Math.round(num(node.props.size, 120))));
    const thickness = Math.max(2, Math.min(32, Math.round(num(node.props.thickness, 10))));
    const color = /^#[0-9a-fA-F]{3,8}$/.test(str(node.props.color)) ? str(node.props.color, "#5a45f2") : "#5a45f2";
    const radius = 50 - thickness / 2;
    const circumference = 2 * Math.PI * radius;
    const dash = (value / 100) * circumference;
    const label = str(node.props.label) || `${value}%`;
    return h("div", { ...baseAttrs(node), style: "display:inline-flex;position:relative;", role: "img", "aria-label": `${value}% complete` }, [
      h("svg", { viewBox: "0 0 100 100", style: `display:block;width:${size}px;height:${size}px;transform:rotate(-90deg);` }, [
        h("circle", { cx: "50", cy: "50", r: String(radius), fill: "none", stroke: "rgba(9,12,25,0.08)", "stroke-width": String(thickness) }, []),
        h("circle", {
          cx: "50",
          cy: "50",
          r: String(radius),
          fill: "none",
          stroke: color,
          "stroke-width": String(thickness),
          "stroke-linecap": "round",
          "stroke-dasharray": `${dash} ${circumference}`,
        }, []),
      ]),
      h("span", { style: `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:${Math.round(size * 0.2)}px;font-weight:800;color:#0b1020;letter-spacing:-0.02em;` }, [label]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// API endpoint list (method badge + path + description)
// ---------------------------------------------------------------------------
const METHOD_COLORS: Record<string, [string, string]> = {
  GET: ["rgba(15,157,105,0.13)", "#0b6e4a"],
  POST: ["rgba(90,69,242,0.12)", "#2d2380"],
  PUT: ["rgba(245,158,11,0.16)", "#92400e"],
  PATCH: ["rgba(245,158,11,0.16)", "#92400e"],
  DELETE: ["rgba(239,68,68,0.12)", "#991b1b"],
};

const apiEndpointListDef: ComponentDef = {
  type: "api-endpoint-list",
  label: "API Endpoint List",
  category: "advanced",
  icon: "Braces",
  description: "REST endpoint rows with method badges",
  keywords: ["api", "endpoint", "rest", "docs", "reference", "method", "developer"],
  container: false,
  fields: [
    { key: "endpoints", label: "Endpoints", kind: "items", columns: ["Endpoint (METHOD /path)", "Description"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "api-endpoint-list",
    props: {
      endpoints: [
        { a: "GET /v1/documents", b: "List all documents in the workspace" },
        { a: "POST /v1/documents", b: "Create a new document" },
        { a: "PATCH /v1/documents/:id", b: "Update document content or settings" },
        { a: "DELETE /v1/documents/:id", b: "Permanently remove a document" },
      ],
    },
    styles: {
      base: {
        default: { display: "flex", "flex-direction": "column", width: "100%", "border-radius": "14px", overflow: "hidden", border: `1px solid ${TOKENS.border}`, background: "#fff" },
      },
    },
  }),
  render: (node, ctx) => {
    const endpoints = readItems(node.props.endpoints).filter((e) => e.a);
    return h("div", baseAttrs(node), endpoints.map((endpoint, i) => {
      const match = endpoint.a.match(/^\s*(GET|POST|PUT|PATCH|DELETE)\s+(\S+)\s*$/i);
      const method = (match ? match[1] : "GET").toUpperCase();
      const path = match ? match[2]! : endpoint.a;
      const [bg, fg] = METHOD_COLORS[method] ?? METHOD_COLORS.GET!;
      return h(
        "div",
        { style: "display:flex;align-items:center;gap:12px;padding:13px 16px;border-bottom:1px solid rgba(9,12,25,0.06);flex-wrap:wrap;" },
        [
          h("span", { style: `flex:none;min-width:58px;text-align:center;padding:4px 9px;border-radius:7px;background:${bg};color:${fg};font-size:11px;font-weight:800;letter-spacing:0.04em;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;` }, [method]),
          h("code", { style: "font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;color:#0b1020;font-weight:600;" }, [path]),
          ...(str(endpoint.b) ? [h("span", { style: "font-size:12.5px;color:#5c6478;flex:1;min-width:120px;", ...canvasTab(ctx.mode) }, [str(endpoint.b)])] : []),
        ],
      );
    }));
  },
};

export const DATAVIZ2_DEFS: ComponentDef[] = [funnelChartDef, heatmapGridDef, ganttChartDef, sparklineDef, progressRingDef, apiEndpointListDef];