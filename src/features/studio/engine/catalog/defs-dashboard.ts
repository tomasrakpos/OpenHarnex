// Harnex Studio catalog — dashboard & analytics component definitions.
//
// Pattern inspiration only: Mantine charts, MUI (LinearProgress, Stepper,
// Timeline), Tremor-style metric/bar/line/donut compositions, daisyUI
// radialprogress/stat. Pure SVG/CSS renderers — no chart libraries.

import type { ComponentDef } from "../registry";
import { h } from "../vnode";
import { baseAttrs, iconSvg, LEAF_FIELDS_ID, num, readItems, str, TOKENS } from "./helpers";

const PALETTE = ["#5a45f2", "#0e9bab", "#f59e0b", "#ef4444", "#10b981", "#a855f7", "#3b82f6", "#f97316"];
const PANEL_STYLE: Record<string, string> = {
  display: "flex",
  "flex-direction": "column",
  gap: "14px",
  padding: "20px",
  "border-radius": "18px",
  "background-color": TOKENS.surface1,
  border: `1px solid ${TOKENS.border}`,
  "box-shadow": "0 8px 24px rgba(20,28,60,0.07)",
};

// ---------------------------------------------------------------------------
// Bar chart
// ---------------------------------------------------------------------------
const barChartDef: ComponentDef = {
  type: "bar-chart",
  label: "Bar Chart",
  category: "dashboard",
  icon: "ChartColumn",
  description: "Vertical bar chart from label/value rows",
  keywords: ["chart", "bars", "analytics", "graph", "stats"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "data", label: "Bars (label / value)", kind: "items", columns: ["Label", "Value"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "bar-chart",
    props: {
      title: "Monthly revenue",
      data: [
        { a: "Jan", b: "42" },
        { a: "Feb", b: "58" },
        { a: "Mar", b: "51" },
        { a: "Apr", b: "74" },
        { a: "May", b: "66" },
        { a: "Jun", b: "89" },
      ],
    },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "480px" } } },
  }),
  render: (node) => {
    const rows = readItems(node.props.data).slice(0, 12);
    const values = rows.map((r) => Math.max(0, num(r.b, 0)));
    const max = Math.max(1, ...values);
    const children = [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title)])] : []),
      h(
        "div",
        { style: "display:flex;align-items:flex-end;gap:10px;height:170px;padding-top:8px;" },
        rows.map((r, i) =>
          h("div", { style: "flex:1;display:flex;flex-direction:column;align-items:center;gap:7px;height:100%;justify-content:flex-end;min-width:0;" }, [
            h("span", { style: `font-size:11px;font-weight:700;color:${TOKENS.muted};font-variant-numeric:tabular-nums;` }, [String(Math.round(num(r.b, 0)))]),
            h("div", {
              style: `width:100%;max-width:44px;height:${Math.max(4, Math.round((Math.max(0, num(r.b, 0)) / max) * 100))}%;border-radius:8px 8px 3px 3px;background:linear-gradient(180deg, ${PALETTE[i % PALETTE.length]}, ${PALETTE[i % PALETTE.length]}bb);`,
              role: "img",
              "aria-label": `${r.a}: ${r.b}`,
            }),
            h("span", { style: `font-size:11.5px;color:${TOKENS.muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;` }, [r.a]),
          ]),
        ),
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Donut chart
// ---------------------------------------------------------------------------
const donutChartDef: ComponentDef = {
  type: "donut-chart",
  label: "Donut Chart",
  category: "dashboard",
  icon: "PieChart",
  description: "Donut chart with legend",
  keywords: ["chart", "donut", "pie", "analytics", "share"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "centerLabel", label: "Center label", kind: "text" },
    { key: "data", label: "Segments (label / value)", kind: "items", columns: ["Label", "Value"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "donut-chart",
    props: {
      title: "Traffic sources",
      centerLabel: "48.2k",
      data: [
        { a: "Organic", b: "44" },
        { a: "Direct", b: "26" },
        { a: "Referral", b: "18" },
        { a: "Social", b: "12" },
      ],
    },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "420px" } } },
  }),
  render: (node) => {
    const rows = readItems(node.props.data).slice(0, 8);
    const values = rows.map((r) => Math.max(0, num(r.b, 0)));
    const total = values.reduce((a, b) => a + b, 0) || 1;
    const R = 54;
    const C = 2 * Math.PI * R;
    let offset = 0;
    const segments = values.map((v, i) => {
      const frac = v / total;
      const dash = frac * C;
      const el = h("circle", {
        cx: "70",
        cy: "70",
        r: String(R),
        fill: "none",
        stroke: PALETTE[i % PALETTE.length]!,
        "stroke-width": "17",
        "stroke-dasharray": `${dash.toFixed(2)} ${(C - dash).toFixed(2)}`,
        "stroke-dashoffset": String(-offset),
        transform: "rotate(-90 70 70)",
      });
      offset += dash;
      return el;
    });
    const children = [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title)])] : []),
      h(
        "div",
        { style: "display:flex;align-items:center;gap:22px;flex-wrap:wrap;" },
        [
          h(
            "div",
            { style: "position:relative;width:140px;height:140px;flex:none;" },
            [
              h("svg", { viewBox: "0 0 140 140", width: "140", height: "140", role: "img", "aria-label": str(node.props.title, "Donut chart") }, [
                h("circle", { cx: "70", cy: "70", r: String(R), fill: "none", stroke: TOKENS.surface2, "stroke-width": "17" }),
                ...segments,
              ]),
              ...(str(node.props.centerLabel)
                ? [h("span", { style: `position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:19px;font-weight:800;color:${TOKENS.foreground};letter-spacing:-0.02em;` }, [str(node.props.centerLabel)])]
                : []),
            ],
          ),
          h(
            "ul",
            { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px;flex:1;min-width:120px;" },
            rows.map((r, i) =>
              h("li", { style: "display:flex;align-items:center;gap:9px;font-size:13px;color:#2a3147;" }, [
                h("span", { style: `width:10px;height:10px;border-radius:3px;flex:none;background:${PALETTE[i % PALETTE.length]};` }),
                h("span", { style: "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, [r.a]),
                h("strong", { style: "font-variant-numeric:tabular-nums;color:#0b1020;" }, [`${Math.round((Math.max(0, num(r.b, 0)) / total) * 100)}%`]),
              ]),
            ),
          ),
        ],
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Line chart
// ---------------------------------------------------------------------------
const lineChartDef: ComponentDef = {
  type: "line-chart",
  label: "Line Chart",
  category: "dashboard",
  icon: "Activity",
  description: "Trend line with area fill",
  keywords: ["chart", "line", "trend", "analytics", "graph"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "data", label: "Points (label / value)", kind: "items", columns: ["Label", "Value"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "line-chart",
    props: {
      title: "Weekly active users",
      data: [
        { a: "Mon", b: "32" },
        { a: "Tue", b: "41" },
        { a: "Wed", b: "38" },
        { a: "Thu", b: "52" },
        { a: "Fri", b: "49" },
        { a: "Sat", b: "64" },
        { a: "Sun", b: "71" },
      ],
    },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "520px" } } },
  }),
  render: (node) => {
    const rows = readItems(node.props.data).slice(0, 24);
    const values = rows.map((r) => Math.max(0, num(r.b, 0)));
    const max = Math.max(1, ...values);
    const min = Math.min(...(values.length ? values : [0]));
    const W = 320;
    const H = 120;
    const PX = 8;
    const PY = 10;
    const span = Math.max(1, max - min);
    const pt = (i: number, v: number) => {
      const x = rows.length === 1 ? W / 2 : PX + (i * (W - PX * 2)) / (rows.length - 1);
      const y = H - PY - ((v - min) / span) * (H - PY * 2);
      return [Number(x.toFixed(1)), Number(y.toFixed(1))] as const;
    };
    const points = values.map((v, i) => pt(i, v));
    const line = points.map(([x, y]) => `${x},${y}`).join(" ");
    const area = `${PX},${H - PY} ${line} ${W - PX},${H - PY}`;
    const children = [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title)])] : []),
      h(
        "svg",
        { viewBox: `0 0 ${W} ${H + 18}`, width: "100%", role: "img", "aria-label": str(node.props.title, "Line chart"), style: "display:block;overflow:visible;" },
        [
          h("polygon", { points: area, fill: "url(#hs-line-fill)" }),
          h("defs", {}, [
            h("linearGradient", { id: "hs-line-fill", x1: "0", y1: "0", x2: "0", y2: "1" }, [
              h("stop", { offset: "0%", "stop-color": "rgba(90,69,242,0.28)" }),
              h("stop", { offset: "100%", "stop-color": "rgba(90,69,242,0)" }),
            ]),
          ]),
          h("polyline", { points: line, fill: "none", stroke: TOKENS.primary, "stroke-width": "2.5", "stroke-linecap": "round", "stroke-linejoin": "round" }),
          ...points.map(([x, y], i) => h("circle", { cx: String(x), cy: String(y), r: "3", fill: "#fff", stroke: TOKENS.primary, "stroke-width": "2" })),
          ...rows.map((r, i) => {
            const [x] = points[i]!;
            return h("text", { x: String(x), y: String(H + 13), "text-anchor": "middle", "font-size": "9.5", fill: TOKENS.muted }, [r.a]);
          }),
        ],
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Activity feed
// ---------------------------------------------------------------------------
const activityFeedDef: ComponentDef = {
  type: "activity-feed",
  label: "Activity Feed",
  category: "dashboard",
  icon: "GitCommitVertical",
  description: "Event list with icons & timestamps",
  keywords: ["activity", "feed", "events", "log", "history"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "events", label: "Events (title / meta)", kind: "items", columns: ["Event", "Meta"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "activity-feed",
    props: {
      title: "Recent activity",
      events: [
        { a: "Aria published the pricing page", b: "12 min ago" },
        { a: "David merged 3 components", b: "1 h ago" },
        { a: "New signup: studio@acme.co", b: "3 h ago" },
        { a: "Weekly analytics report ready", b: "Yesterday" },
      ],
    },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "440px" } } },
  }),
  render: (node) => {
    const events = readItems(node.props.events).slice(0, 12);
    const icons = ["circle-check", "sparkles", "user", "info", "zap", "trending-up"];
    const children = [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title)])] : []),
      h(
        "ul",
        { style: "list-style:none;margin:0;padding:0;display:flex;flex-direction:column;" },
        events.map((ev, i) =>
          h("li", { style: "display:flex;gap:12px;align-items:flex-start;padding:9px 0;position:relative;" }, [
            h("span", { style: `display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:9px;background:${TOKENS.primarySoft};color:${TOKENS.primary};flex:none;` }, [iconSvg(icons[i % icons.length]!, 14)]),
            h("span", { style: "display:flex;flex-direction:column;gap:1px;min-width:0;" }, [
              h("span", { style: `font-size:13.5px;font-weight:600;color:${TOKENS.foregroundSoft};line-height:1.4;` }, [ev.a]),
              ...(ev.b ? [h("span", { style: `font-size:12px;color:${TOKENS.faint};` }, [ev.b])] : []),
            ]),
            ...(i < events.length - 1 ? [h("span", { style: `position:absolute;inset-inline-start:14px;top:41px;bottom:-9px;width:2px;background:${TOKENS.border};` })] : []),
          ]),
        ),
      ),
    ];
    return h("div", baseAttrs(node), children);
  },
};

// ---------------------------------------------------------------------------
// Calendar widget
// ---------------------------------------------------------------------------
const calendarWidgetDef: ComponentDef = {
  type: "calendar-widget",
  label: "Calendar",
  category: "dashboard",
  icon: "CalendarDays",
  description: "Month grid with highlighted day",
  keywords: ["calendar", "month", "dates", "schedule", "agenda"],
  container: false,
  fields: [
    { key: "year", label: "Year", kind: "number" },
    { key: "month", label: "Month (1–12)", kind: "number" },
    { key: "selected", label: "Selected day", kind: "number" },
    { key: "title", label: "Title", kind: "text" },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "calendar-widget",
    props: { year: 2026, month: 12, selected: 3, title: "December 2026" },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "340px" } } },
  }),
  render: (node) => {
    const year = Math.min(9999, Math.max(1900, Math.round(num(node.props.year, 2026))));
    const month = Math.min(12, Math.max(1, Math.round(num(node.props.month, 1))));
    const selected = Math.round(num(node.props.selected, 0));
    const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7; // Monday-first
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const monthName = new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
    const cells: ReturnType<typeof h>[] = [];
    for (let i = 0; i < firstWeekday; i++) cells.push(h("span"));
    for (let d = 1; d <= daysInMonth; d++) {
      const isSel = d === selected;
      cells.push(
        h(
          "span",
          {
            style: `display:flex;align-items:center;justify-content:center;height:34px;border-radius:10px;font-size:12.5px;font-weight:${isSel ? 700 : 500};color:${isSel ? "#fff" : TOKENS.foregroundSoft};background:${isSel ? TOKENS.primary : "transparent"};${isSel ? "box-shadow:0 4px 12px rgba(90,69,242,0.35);" : ""}`,
          },
          [String(d)],
        ),
      );
    }
    return h("div", baseAttrs(node), [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title, `${monthName} ${year}`)])] : []),
      h("div", { style: "display:grid;grid-template-columns:repeat(7,1fr);gap:2px;text-align:center;" }, [
        ...["M", "T", "W", "T", "F", "S", "S"].map((d, i) => h("span", { style: `font-size:10.5px;font-weight:700;color:${TOKENS.faint};padding:4px 0;` }, [d])),
        ...cells,
      ]),
    ]);
  },
};

// ---------------------------------------------------------------------------
// Uptime bars
// ---------------------------------------------------------------------------
const uptimeBarsDef: ComponentDef = {
  type: "uptime-bars",
  label: "Uptime Bars",
  category: "dashboard",
  icon: "Gauge",
  description: "30-day status strip per service",
  keywords: ["uptime", "status", "monitor", "sla", "bars"],
  container: false,
  fields: [
    { key: "title", label: "Title", kind: "text" },
    { key: "services", label: "Services (name / states)", kind: "items", columns: ["Service", "States (30 chars: . ok, , degraded, x out)"] },
    LEAF_FIELDS_ID,
  ],
  defaults: () => ({
    type: "uptime-bars",
    props: {
      title: "System status — last 30 days",
      services: [
        { a: "API", b: ".............................." },
        { a: "Web app", b: ".............................." },
        { a: "Database", b: ",........................." },
      ],
    },
    styles: { base: { default: { ...PANEL_STYLE, width: "100%", "max-width": "520px" } } },
  }),
  render: (node) => {
    const services = readItems(node.props.services).slice(0, 8);
    const children = [
      ...(str(node.props.title) ? [h("strong", { style: `font-size:14px;font-weight:700;color:${TOKENS.foreground};` }, [str(node.props.title)])] : []),
      ...services.map((svc) => {
        const states = svc.b.padEnd(30, ".").slice(0, 30);
        return h("div", { style: "display:flex;align-items:center;gap:12px;" }, [
          h("span", { style: `font-size:12.5px;font-weight:600;color:${TOKENS.foregroundSoft};width:86px;flex:none;` }, [svc.a]),
          h(
            "span",
            { style: "display:flex;gap:3px;flex:1;min-width:0;" },
            states.split("").map((ch, i) =>
              h("span", { title: `${svc.a} · day ${i + 1}`,
                style: `flex:1;height:22px;border-radius:4px;background:${ch === "x" ? "#ef4444" : ch === "," ? "#f59e0b" : "rgba(15,157,105,0.55)"};`,
              }),
            ),
          ),
        ]);
      }),
    ];
    return h("div", baseAttrs(node), children);
  },
};

export const DASHBOARD_DEFS: ComponentDef[] = [barChartDef, donutChartDef, lineChartDef, activityFeedDef, calendarWidgetDef, uptimeBarsDef];
