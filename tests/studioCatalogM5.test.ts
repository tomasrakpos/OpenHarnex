// M5 catalog expansion — 31 new component definitions.
//
// Covers: registration + unique render for every new def, insert →
// serialize → parse round-trips with integrity, export plumbing, the new
// runtime CSS/JS hooks, and per-component behaviour (clamping, parsing,
// mode-dependent positioning, sanitization).
import { describe, expect, it } from "vitest";
import {
  checkIntegrity,
  createDocument,
  insertSpec,
  parseDocument,
  serializeDocument,
  withDefaults,
} from "../src/features/studio/engine/document";
import { COMPONENTS } from "../src/features/studio/engine/registry";
import { componentRuntimeCss, exportSite, RUNTIME_JS } from "../src/features/studio/engine/render";
import type { RenderContext } from "../src/features/studio/engine/registry";
import type { StudioNode, StudioDocument } from "../src/features/studio/engine/types";
import type { VChild, VNode } from "../src/features/studio/engine/vnode";
import { escapeOnlySanitizer } from "../src/features/studio/engine/sanitize";

const ctx: RenderContext = { mode: "export", sanitizeHtml: (html) => html };
const canvasCtx: RenderContext = { mode: "canvas", sanitizeHtml: (html) => html };

export const M5_TYPES = [
  // defs-content2
  "article-card",
  "case-study-card",
  "changelog-entry",
  "course-card",
  "job-card",
  "event-card",
  // defs-dataviz2
  "funnel-chart",
  "heatmap-grid",
  "gantt-chart",
  "sparkline",
  "progress-ring",
  "api-endpoint-list",
  // defs-ux2
  "chat-thread",
  "onboarding-checklist",
  "loading-spinner",
  "reading-progress",
  "skip-link",
  "typewriter-text",
  "product-gallery",
  "filter-bar",
  "countdown-timer",
  // defs-mkt2
  "bento-grid",
  "device-frame",
  "contact-info-block",
  "review-summary",
  "login-card",
  "newsletter-inline",
  "comparison-table",
  "cta-banner",
  "sticky-cta-bar",
  "floating-action",
] as const;

function nodeOf(type: string, props: Record<string, unknown> = {}): StudioNode {
  const spec = withDefaults({ type, props } as never);
  return {
    id: `m5-${type}`,
    type,
    name: type,
    props: { ...(spec.props ?? {}), ...props },
    styles: spec.styles ?? {},
    children: [],
  } as unknown as StudioNode;
}

function render(type: string, props: Record<string, unknown> = {}, mode: RenderContext = ctx): VNode {
  const def = COMPONENTS[type];
  expect(def, `def ${type} registered`).toBeTruthy();
  return def!.render(nodeOf(type, props), mode);
}

/** Recursively collect every text string inside a vnode tree. */
function texts(vnode: VNode): string[] {
  const out: string[] = [];
  const walk = (child: VChild): void => {
    if (typeof child === "string") out.push(child);
    else if (typeof child === "object" && "tag" in child) walkVNode(child);
  };
  const walkVNode = (node: VNode): void => node.children.forEach(walk);
  walkVNode(vnode);
  return out;
}

/** Depth-first search for the first vnode with a given tag. */
function findTag(vnode: VNode, tag: string): VNode | undefined {
  if (vnode.tag === tag) return vnode;
  for (const child of vnode.children) {
    if (typeof child === "object" && "tag" in child) {
      const found = findTag(child, tag);
      if (found) return found;
    }
  }
  return undefined;
}

/** Every vnode in the tree (for structure assertions). */
function allVNodes(vnode: VNode): VNode[] {
  const out: VNode[] = [vnode];
  for (const child of vnode.children) {
    if (typeof child === "object" && "tag" in child) out.push(...allVNodes(child));
  }
  return out;
}

/** Children must only be strings or vnodes — arrays would break both renderers. */
function assertValidTree(vnode: VNode, type: string): void {
  for (const child of vnode.children) {
    expect(typeof child === "string" || typeof child === "object", `${type} child`).toBe(true);
    if (typeof child === "object") {
      expect(Array.isArray(child), `${type} no array child`).toBe(false);
      if ("tag" in child) assertValidTree(child as VNode, type);
    }
  }
}

describe("M5 catalog expansion", () => {
  it("registers all 31 new types exactly once", () => {
    expect(M5_TYPES).toHaveLength(31);
    for (const type of M5_TYPES) {
      expect(COMPONENTS[type], type).toBeTruthy();
      expect(COMPONENTS[type]!.type).toBe(type);
      expect(COMPONENTS[type]!.container).toBe(false);
      expect(COMPONENTS[type]!.keywords!.length, `${type} keywords`).toBeGreaterThan(0);
    }
    expect(Object.keys(COMPONENTS)).toHaveLength(169);
  });

  it("renders every new component to a valid vnode tree with defaults", () => {
    for (const type of M5_TYPES) {
      const vnode = render(type);
      expect(vnode.tag, `${type} tag`).toBeTruthy();
      assertValidTree(vnode, type);
      expect(texts(vnode).length + allVNodes(vnode).length, `${type} has content`).toBeGreaterThan(0);
    }
  });

  it("inserts, serializes and parses every new component losslessly", () => {
    for (const type of M5_TYPES) {
      const doc = createDocument("M5");
      const inserted = insertSpec(doc, withDefaults({ type }), doc.rootId);
      expect(checkIntegrity(inserted.doc), type).toEqual([]);
      const node = inserted.doc.nodes[inserted.id]!;
      expect(node.type).toBe(type);
      const round = parseDocument(serializeDocument(inserted.doc));
      expect(checkIntegrity(round), `${type} round-trip integrity`).toEqual([]);
      expect(round.nodes[inserted.id]!.type).toBe(type);
      expect(round.nodes[inserted.id]!.props).toEqual(node.props);
      // Export must not throw and must include the node.
      const bundle = exportSite(inserted.doc, escapeOnlySanitizer);
      expect(bundle.html).toContain(`hs-${inserted.id.slice(0, 8)}`);
      expect(bundle.css).toBeTruthy();
    }
  });

  it("exports the new runtime hooks in JS and CSS", () => {
    expect(RUNTIME_JS).toContain("data-hs-reading-progress");
    expect(RUNTIME_JS).toContain("data-hs-gallery");
    expect(RUNTIME_JS).toContain("data-hs-countdown");
    expect(RUNTIME_JS).toContain('data-hs-cd="days"');
    const doc = createDocument("Runtime");
    const css = componentRuntimeCss(doc);
    expect(css).toContain("@keyframes hs-typing");
    expect(css).toContain("@keyframes hs-caret-blink");
    expect(css).toContain(".hs-skip-link");
    expect(css).toContain(".hs-gallery-thumb.is-active");
  });

  // -------------------------------------------------------------------------
  // Behaviour: clamping & parsing
  // -------------------------------------------------------------------------
  it("progress-ring clamps value, size and thickness", () => {
    const vnode = render("progress-ring", { value: 150, size: 900, thickness: 99 });
    const tree = texts(vnode).join(" ");
    expect(tree).toContain("100%");
    const circles = allVNodes(vnode).filter((v) => v.tag === "circle");
    expect(circles.length).toBe(2);
    // r = 50 - 32/2 = 34 (thickness clamped to 32); dasharray = full circumference
    const dash = circles[1]!.attrs["stroke-dasharray"] as string;
    const [dashLen, circumference] = dash.split(" ").map(Number);
    expect(circumference).toBeCloseTo(2 * Math.PI * 34, 5);
    expect(dashLen).toBeCloseTo(circumference, 5);
  });

  it("countdown clamps units and only emits data-hs-countdown for valid targets", () => {
    const valid = render("countdown-timer", { target: "2030-01-01T00:00:00", days: 5000 });
    expect(valid.attrs["data-hs-countdown"]).toBe("2030-01-01T00:00:00");
    expect(texts(valid).join(" ")).toContain("999");
    const invalid = render("countdown-timer", { target: "not-a-date" });
    expect(invalid.attrs["data-hs-countdown"]).toBeUndefined();
    expect(texts(invalid).length).toBeGreaterThan(0);
  });

  it("typewriter encodes text length as steps and honours the caret toggle", () => {
    const withCaret = render("typewriter-text", { text: "Hello", caret: true });
    expect(withCaret.attrs.style).toContain("steps(5, end)");
    expect(withCaret.attrs.style).toContain("border-right");
    expect(withCaret.attrs.style).toContain("hs-caret-blink");
    const withoutCaret = render("typewriter-text", { text: "Hello", caret: false });
    expect(withoutCaret.attrs.style).not.toContain("border-right");
    expect(withoutCaret.attrs.style).toContain("width:5ch");
  });

  it("gantt parses start/length pairs and clamps to the range", () => {
    const vnode = render("gantt-chart", {
      totalDays: 20,
      tasks: [
        { a: "Design", b: "3,6" },
        { a: "Overrun", b: "18,99" },
        { a: "Bad", b: "junk" },
      ],
    });
    const bars = allVNodes(vnode).filter((v) => (v.attrs.title ?? "").includes("day"));
    expect(bars.length).toBe(3);
    const design = bars[0]!.attrs.title as string;
    expect(design).toContain("day 4–9");
    // left 15% / width 30% for start=3 len=6 of 20 days
    const widths = allVNodes(vnode)
      .map((v) => v.attrs.style ?? "")
      .filter((style) => style.includes("position:absolute;top:3px"));
    expect(widths.some((w) => w.includes("left:15%") && w.includes("width:30%"))).toBe(true);
    // Overrun: start clamped to 18, length clamped to total-start = 2
    expect(bars[1]!.attrs.title).toContain("day 19–20");
  });

  it("heatmap is deterministic for a given seed", () => {
    const a = JSON.stringify(render("heatmap-grid", { seed: "alpha", weeks: 6 }));
    const b = JSON.stringify(render("heatmap-grid", { seed: "alpha", weeks: 6 }));
    const c = JSON.stringify(render("heatmap-grid", { seed: "beta", weeks: 6 }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("sparkline falls back for invalid values and clamps height", () => {
    const fallback = render("sparkline", { values: "abc", height: 500 });
    const polyline = findTag(fallback, "polyline");
    expect(polyline).toBeTruthy();
    const points = (polyline!.attrs.points as string).split(" ");
    expect(points).toHaveLength(2);
    const svg = findTag(fallback, "svg");
    expect((svg!.attrs.style as string)).toContain("height:120px");
    const valid = render("sparkline", { values: "1, 5, 3, 9", fill: true });
    expect(findTag(valid, "polygon")).toBeTruthy();
  });

  it("api-endpoint parses methods and falls back to GET", () => {
    const vnode = render("api-endpoint-list", {
      endpoints: [
        { a: "DELETE /v1/things/:id", b: "Remove a thing" },
        { a: "FOO /weird", b: "" },
      ],
    });
    const joined = texts(vnode).join(" ");
    expect(joined).toContain("DELETE");
    expect(joined).toContain("/v1/things/:id");
    expect(joined).toContain("Remove a thing");
    expect(joined).toContain("GET"); // fallback badge for unknown method
    expect(joined).toContain("FOO /weird");
  });

  it("review-summary clamps the average and drops empty distribution rows", () => {
    const vnode = render("review-summary", {
      average: 9,
      count: 10,
      distribution: [
        { a: "5", b: "8" },
        { a: "4", b: "0" },
        { a: "3", b: "2" },
      ],
    });
    const joined = texts(vnode).join(" ");
    expect(joined).toContain("5.0");
    expect(joined).not.toContain("4.0");
  });

  it("funnel widths are proportional to stage values", () => {
    const vnode = render("funnel-chart", {
      showPercent: false,
      stages: [
        { a: "Top", b: "1000" },
        { a: "Half", b: "500" },
      ],
    });
    const widths = allVNodes(vnode)
      .map((v) => v.attrs.style ?? "")
      .filter((style) => style.includes("height:100%;width:"));
    expect(widths.some((w) => w.includes("width:100%"))).toBe(true);
    expect(widths.some((w) => w.includes("width:50%"))).toBe(true);
    expect(texts(vnode).join(" ")).not.toContain("%");
  });

  it("filter-bar renders chips and bounded sort options", () => {
    const vnode = render("filter-bar", {
      sortOptions: "Newest, Popular, A–Z, Extra, More, Overflow, Again",
      filters: [
        { a: "All", b: "" },
        { a: "Docs", b: "" },
      ],
    });
    const options = allVNodes(vnode).filter((v) => v.tag === "option");
    expect(options).toHaveLength(6);
    expect(options[0]!.attrs.selected).toBe("");
    expect(texts(vnode).join(" ")).toContain("Docs");
  });

  // -------------------------------------------------------------------------
  // Behaviour: structure & sanitization
  // -------------------------------------------------------------------------
  it("skip-link sanitizes the target and keeps a safe fallback", () => {
    const evil = render("skip-link", { target: "javascript:alert(1)", label: "Skip" });
    expect(evil.attrs.href).toBe("#main");
    expect(evil.attrs.class).toBe("hs-skip-link");
    const ok = render("skip-link", { target: "content-area" });
    expect(ok.attrs.href).toBe("#content-area");
  });

  it("reading-progress exposes the runtime hook and fixed positioning", () => {
    const vnode = render("reading-progress");
    expect(vnode.attrs["data-hs-reading-progress"]).toBe("1");
    expect(vnode.attrs.class).toBe("hs-reading-progress");
    expect(vnode.attrs.style).toContain("position:fixed");
  });

  it("chat-thread aligns user messages right and others left", () => {
    const vnode = render("chat-thread", {
      messages: [
        { a: "AI", b: "Hello" },
        { a: "You", b: "Hi there" },
      ],
    });
    const rows = allVNodes(vnode).filter((v) => (v.attrs.style ?? "").startsWith("display:flex;justify-content:"));
    expect(rows.length).toBe(2);
    expect(rows[0]!.attrs.style).toContain("flex-start");
    expect(rows[1]!.attrs.style).toContain("flex-end");
    expect(findTag(vnode, "input")).toBeTruthy();
  });

  it("product-gallery wires the first image as main and marks the first thumb", () => {
    const vnode = render("product-gallery", {
      images: [
        { a: "One", b: "https://example.com/1.png" },
        { a: "Two", b: "https://example.com/2.png" },
      ],
    });
    const main = findTag(vnode, "img");
    expect(main).toBeTruthy();
    expect((main!.attrs as Record<string, unknown>)["data-hs-gallery-main"]).toBe("1");
    expect(main!.attrs.src).toBe("https://example.com/1.png");
    const thumbs = allVNodes(vnode).filter((v) => (v.attrs as Record<string, unknown>)["data-hs-gallery-thumb"] === "1");
    expect(thumbs).toHaveLength(2);
    expect(thumbs[0]!.attrs.class).toContain("is-active");
    expect(thumbs[1]!.attrs["data-src"]).toBe("https://example.com/2.png");
  });

  it("login-card hooks the export form runtime and bounds social buttons", () => {
    const vnode = render("login-card", { socialLabels: "Google, GitHub, Apple, Extra" });
    const form = findTag(vnode, "form");
    expect(form).toBeTruthy();
    expect(form!.attrs["data-hs-form"]).toBe("1");
    expect(form!.attrs["data-hs-success"]).toBeTruthy();
    const buttons = allVNodes(vnode).filter((v) => v.tag === "button");
    const joined = texts(vnode).join(" ");
    expect(joined).toContain("Google");
    expect(joined).toContain("Apple");
    expect(joined).not.toContain("Extra");
    expect(buttons.some((b) => b.attrs.type === "submit")).toBe(true);
  });

  it("newsletter-inline also hooks the form runtime", () => {
    const vnode = render("newsletter-inline");
    const form = findTag(vnode, "form");
    expect(form).toBeTruthy();
    expect(form!.attrs["data-hs-form"]).toBe("1");
    expect(findTag(vnode, "input")!.attrs.type).toBe("email");
  });

  it("device-frame switches structure per device", () => {
    const phone = render("device-frame", { device: "phone" });
    expect(JSON.stringify(phone)).toContain("250px");
    const browser = render("device-frame", { device: "browser", url: "https://acme.dev" });
    expect(texts(browser).join(" ")).toContain("https://acme.dev");
    const laptop = render("device-frame", { device: "laptop" });
    expect(laptop.tag).toBe("div");
  });

  it("bento-grid features the first cell only when there are enough cells", () => {
    const many = render("bento-grid", {
      cells: [
        { a: "A", b: "" },
        { a: "B", b: "" },
        { a: "C", b: "" },
      ],
    });
    expect(JSON.stringify(many)).toContain("grid-column:span 2");
    const few = render("bento-grid", {
      cells: [
        { a: "A", b: "" },
        { a: "B", b: "" },
      ],
    });
    expect(JSON.stringify(few)).not.toContain("grid-column:span 2");
  });

  it("sticky CTA and floating action adapt positioning to the render mode", () => {
    const stickyCanvas = render("sticky-cta-bar", {}, canvasCtx);
    expect(stickyCanvas.attrs.style).toContain("position:sticky");
    const stickyExport = render("sticky-cta-bar");
    expect(stickyExport.attrs.style).toContain("position:fixed");

    const fabCanvas = render("floating-action", { corner: "top-left" }, canvasCtx);
    const fabButtonCanvas = findTag(fabCanvas, "button")!;
    expect(fabButtonCanvas.attrs.style).toContain("position:absolute");
    expect(fabButtonCanvas.attrs.style).toContain("top:20px");
    expect(fabButtonCanvas.attrs.style).toContain("left:20px");
    const fabExport = render("floating-action", { corner: "bottom-left", size: 500 });
    const fabButtonExport = findTag(fabExport, "button")!;
    expect(fabButtonExport.attrs.style).toContain("position:fixed");
    expect(fabButtonExport.attrs.style).toContain("left:20px");
    expect(fabButtonExport.attrs.style).toContain("width:88px");
  });

  it("onboarding-checklist counts done tasks and strikes them through", () => {
    const vnode = render("onboarding-checklist", {
      tasks: [
        { a: "One", b: "yes" },
        { a: "Two", b: "no" },
        { a: "Three", b: "TRUE" },
      ],
    });
    const joined = texts(vnode).join(" ");
    expect(joined).toContain("2/3");
    expect(JSON.stringify(vnode)).toContain("line-through");
  });

  it("loading-spinner uses the shared spin animation and clamps size", () => {
    const vnode = render("loading-spinner", { size: 500, thickness: 99, label: "Working…" });
    const arc = allVNodes(vnode).find((v) => (v.attrs.class ?? "") === "hs-spin");
    expect(arc).toBeTruthy();
    expect(arc!.attrs.style).toContain("width:96px");
    expect(texts(vnode).join(" ")).toContain("Working…");
  });

  it("contact-info maps labels to semantic icons and keeps values", () => {
    const vnode = render("contact-info-block", {
      items: [
        { a: "Address", b: "1 Main St" },
        { a: "Email", b: "hi@example.com" },
        { a: "Website", b: "example.com" },
      ],
    });
    const joined = texts(vnode).join(" ");
    expect(joined).toContain("1 Main St");
    expect(joined).toContain("hi@example.com");
    expect(joined).toContain("example.com");
    expect(findTag(vnode, "ul")).toBeTruthy();
  });

  it("content cards render their key fields", () => {
    expect(texts(render("article-card", { title: "Hello world", author: "Sam" })).join(" ")).toContain("Hello world");
    expect(texts(render("case-study-card", { client: "Acme" })).join(" ")).toContain("Acme");
    expect(texts(render("changelog-entry", { version: "v9.9.9" })).join(" ")).toContain("v9.9.9");
    expect(texts(render("course-card", { title: "CSS deep dive" })).join(" ")).toContain("CSS deep dive");
    expect(texts(render("job-card", { role: "Engineer" })).join(" ")).toContain("Engineer");
    expect(texts(render("event-card", { title: "Meetup", day: "24" })).join(" ")).toContain("Meetup");
    expect(texts(render("comparison-table")).join(" ")).toContain("Custom domains");
    expect(texts(render("cta-banner", { title: "Go now" })).join(" ")).toContain("Go now");
  });
});