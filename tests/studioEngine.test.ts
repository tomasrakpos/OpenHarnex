import { describe, expect, it } from "vitest";
import {
  checkIntegrity,
  createDocument,
  duplicateNodes,
  insertSpec,
  moveNodes,
  parseDocument,
  removeExternalComponent,
  removeNodes,
  resolveDecl,
  serializeDocument,
  setProps,
  setStyles,
  styleSource,
  toSpec,
  updateNode,
  updateSettings,
  withDefaults,
  wrapNodes,
} from "../src/features/studio/engine/document";
import { applyAiPatch, extractJson, parseAiPatch } from "../src/features/studio/engine/aiPatch";
import { applyStudioStyles } from "../src/features/studio/state/store";
import { canAccept, COMPONENTS, TEMPLATES } from "../src/features/studio/engine/registry";
import { exportComponent, exportSite, generateNodeCss } from "../src/features/studio/engine/render";
import { escapeOnlySanitizer, parseDeclarations, sanitizeCssValue, sanitizeCssVars, sanitizeHref, sanitizeStylesheet } from "../src/features/studio/engine/sanitize";
import type { StudioDocument } from "../src/features/studio/engine/types";

const escape = (html: string) => html.replace(/</g, "&lt;");

function docWithSection(): { doc: StudioDocument; section: string; heading: string; button: string } {
  let doc = createDocument("Test");
  const s = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
  doc = s.doc;
  const h = insertSpec(doc, withDefaults({ type: "heading" }), s.id);
  doc = h.doc;
  const b = insertSpec(doc, withDefaults({ type: "button" }), s.id);
  return { doc: b.doc, section: s.id, heading: h.id, button: b.id };
}

describe("studio document model", () => {
  it("inserts, nests and keeps integrity", () => {
    const { doc, section, heading, button } = docWithSection();
    expect(doc.nodes[section]!.children).toEqual([heading, button]);
    expect(doc.nodes[heading]!.parent).toBe(section);
    expect(checkIntegrity(doc)).toEqual([]);
  });

  it("enforces nesting rules", () => {
    const { doc, heading, section } = docWithSection();
    expect(canAccept("heading", "text")).toBe(false);
    expect(canAccept("container", "section")).toBe(false);
    expect(() => insertSpec(doc, { type: "text" }, heading)).toThrow(/cannot be placed/);
    expect(() => insertSpec(doc, { type: "section" }, section)).toThrow(/cannot be placed/);
    expect(() => insertSpec(doc, { type: "page" }, doc.rootId)).toThrow();
    expect(() => insertSpec(doc, { type: "nope" }, section)).toThrow();
  });

  it("moves, reorders and refuses cycles", () => {
    const { doc, section, heading, button } = docWithSection();
    const reordered = moveNodes(doc, [button], section, 0);
    expect(reordered.nodes[section]!.children).toEqual([button, heading]);
    const c = insertSpec(reordered, withDefaults({ type: "container" }), section);
    const moved = moveNodes(c.doc, [heading], c.id, 0);
    expect(moved.nodes[c.id]!.children).toEqual([heading]);
    expect(checkIntegrity(moved)).toEqual([]);
    expect(() => moveNodes(moved, [c.id], c.id, 0)).toThrow(/into itself/);
    const stack = insertSpec(moved, withDefaults({ type: "stack" }), c.id);
    expect(() => moveNodes(stack.doc, [c.id], stack.id, 0)).toThrow(/into itself/);
  });

  it("duplicates deep subtrees with fresh ids and removes subtrees", () => {
    const { doc, section } = docWithSection();
    const dup = duplicateNodes(doc, [section]);
    const copy = dup.ids[0]!;
    expect(copy).not.toBe(section);
    expect(dup.doc.nodes[copy]!.children).toHaveLength(2);
    expect(dup.doc.nodes[copy]!.children.some((id) => doc.nodes[id])).toBe(false);
    expect(checkIntegrity(dup.doc)).toEqual([]);
    const removed = removeNodes(dup.doc, [copy]);
    expect(Object.keys(removed.nodes)).toHaveLength(Object.keys(doc.nodes).length);
    expect(checkIntegrity(removed)).toEqual([]);
  });

  it("does not delete or move locked elements", () => {
    const { doc, section, heading } = docWithSection();
    const locked = updateNode(doc, section, { locked: true });
    expect(removeNodes(locked, [heading])).toBe(locked);
    expect(() => moveNodes(locked, [heading], locked.rootId, 0)).toThrow(/locked/);
  });

  it("wraps siblings in a group", () => {
    const { doc, section, heading, button } = docWithSection();
    const wrapped = wrapNodes(doc, [heading, button]);
    expect(wrapped.doc.nodes[section]!.children).toEqual([wrapped.id]);
    expect(wrapped.doc.nodes[wrapped.id]!.children).toEqual([heading, button]);
  });

  it("sanitizes props and styles", () => {
    const { doc, heading } = docWithSection();
    const next = setStyles(doc, [heading], "base", "default", {
      color: "red",
      "font-size": "20px; } body { display:none",
      behavior: "url(x.htc)",
      background: "url(javascript:alert(1))",
      "background-image": "url(https://example.com/a.png)",
    });
    const decl = next.nodes[heading]!.styles.base!.default!;
    expect(decl.color).toBe("red");
    expect(decl["font-size"]).toBe("40px");
    expect(decl.behavior).toBeUndefined();
    expect(decl.background).toBeUndefined();
    expect(decl["background-image"]).toBe("url(https://example.com/a.png)");
    const withProps = setProps(next, heading, { text: "Hi", "bad key": 1, fn: (() => 1) as unknown as string });
    expect(withProps.nodes[heading]!.props.text).toBe("Hi");
    expect(withProps.nodes[heading]!.props["bad key"]).toBeUndefined();
    expect(withProps.nodes[heading]!.props.fn).toBeUndefined();
  });

  it("resolves responsive cascade and reports inheritance", () => {
    const { doc, heading } = docWithSection();
    let next = setStyles(doc, [heading], "base", "default", { color: "blue" });
    next = setStyles(next, [heading], "mobile", "default", { color: "green" });
    const node = next.nodes[heading]!;
    expect(resolveDecl(node, "base", "default").color).toBe("blue");
    expect(resolveDecl(node, "tablet", "default").color).toBe("blue");
    expect(resolveDecl(node, "mobile", "default").color).toBe("green");
    expect(styleSource(node, "tablet", "default", "color")).toEqual({ kind: "inherited", from: "base", state: "default" });
    expect(styleSource(node, "mobile", "default", "color")).toEqual({ kind: "set" });
    expect(styleSource(node, "base", "default", "outline")).toEqual({ kind: "unset" });
    // Mobile override does not alter desktop
    expect(node.styles.base!.default!.color).toBe("blue");
  });

  it("serializes and restores with stable ids", () => {
    const { doc, heading } = docWithSection();
    const animated = updateNode(doc, heading, { animation: { preset: "slide-up", trigger: "inView", duration: 500, delay: 0, easing: "ease-out", iterations: 1, direction: "normal", distance: 20, stagger: 0 } });
    const restored = parseDocument(serializeDocument(animated));
    expect(restored.rootId).toBe(animated.rootId);
    expect(Object.keys(restored.nodes).sort()).toEqual(Object.keys(animated.nodes).sort());
    expect(restored.nodes[heading]!.animation?.preset).toBe("slide-up");
    expect(checkIntegrity(restored)).toEqual([]);
  });

  it("rejects malicious imports", () => {
    expect(() => parseDocument("{}")).toThrow();
    const { doc, heading } = docWithSection();
    const raw = JSON.parse(serializeDocument(doc)) as StudioDocument;
    raw.nodes[heading]!.styles = { base: { default: { color: "red;}</style><script>alert(1)</script>" } } };
    raw.nodes[heading]!.children = [raw.rootId];
    (raw.nodes[heading] as unknown as { type: string }).type = "heading";
    raw.settings.customCss = "@import url(evil.css); </style><script>x</script> body{color:red}";
    const parsed = parseDocument(raw);
    expect(parsed.nodes[heading]!.styles.base?.default?.color).toBeUndefined();
    expect(parsed.nodes[heading]!.children).toEqual([]);
    expect(parsed.settings.customCss).not.toMatch(/@import|<\/style|<script/i);
  });

  it("all templates instantiate into valid trees", () => {
    for (const template of TEMPLATES) {
      const doc = createDocument();
      const result = insertSpec(doc, template.build(), doc.rootId);
      expect(checkIntegrity(result.doc), template.id).toEqual([]);
    }
    for (const def of Object.values(COMPONENTS)) {
      if (def.type === "page") continue;
      const doc = createDocument();
      const parent = def.allowedParents?.includes("page") || canAccept("page", def.type) ? doc.rootId : null;
      expect(parent, def.type).not.toBeNull();
      expect(() => insertSpec(doc, withDefaults({ type: def.type }), parent!)).not.toThrow();
    }
  });

  it("validates breakpoint settings", () => {
    const doc = updateSettings(createDocument(), { tabletMax: 100, mobileMax: 5000 });
    expect(doc.settings.tabletMax).toBe(480);
    expect(doc.settings.mobileMax).toBe(479);
  });
});

describe("studio renderer / export", () => {
  it("generates per-breakpoint and per-state CSS", () => {
    const { doc, button } = docWithSection();
    const css = generateNodeCss(doc, { mode: "export" });
    expect(css).toContain(`.hs-${button}:hover`);
    expect(css).toContain(`.hs-${button}:focus-visible`);
    expect(css).toMatch(/@media \(max-width: 640px\)/);
    const canvasCss = generateNodeCss(doc, { mode: "canvas" });
    expect(canvasCss).not.toContain(":hover");
    expect(canvasCss).toContain(`[data-hs-state="hover"]`);
  });

  it("exports escaped HTML with generated and user code separated", () => {
    let { doc, heading, button } = docWithSection();
    doc = setProps(doc, heading, { text: "<img src=x onerror=alert(1)>" });
    doc = setProps(doc, button, { href: "javascript:alert(1)", text: "Go" });
    doc = updateSettings(doc, { customJs: "console.log('</script><script>alert(1)</script>')", customCss: ".x{color:red}" });
    const bundle = exportSite(doc, escape);
    expect(bundle.html).not.toContain("<img src=x");
    expect(bundle.html).toContain("&lt;img src=x");
    expect(bundle.html).not.toContain("javascript:");
    expect(bundle.css).toContain("Generated by Harnex Studio");
    expect(bundle.css).toContain("User CSS");
    expect(bundle.js).toContain("User JavaScript");
    expect(bundle.singleFile.match(/<\/script>/gi)?.length).toBe(1);
  });

  it("omits editor-hidden nodes and emits responsive visibility", () => {
    let { doc, heading, button } = docWithSection();
    doc = updateNode(doc, heading, { hidden: true });
    doc = updateNode(doc, button, { responsiveHidden: { mobile: true } });
    const bundle = exportSite(doc, escape);
    expect(bundle.html).not.toContain(`hs-${heading}`);
    expect(bundle.css).toContain(`@media (max-width: 640px) { .hs-${button} { display: none !important; } }`);
  });

  it("emits animations with triggers and stagger", () => {
    let { doc, section } = docWithSection();
    doc = updateNode(doc, section, { animation: { preset: "fade", trigger: "inView", duration: 400, delay: 0, easing: "ease", iterations: 1, direction: "normal", distance: 0, stagger: 100 } });
    const bundle = exportSite(doc, escape);
    expect(bundle.css).toContain(`@keyframes hs-anim-${section}`);
    expect(bundle.css).toContain(`> :nth-child(2)`);
    expect(bundle.css).toContain("100ms");
    expect(bundle.html).toContain('data-hs-trigger="inView"');
  });

  it("exports a single component", () => {
    const { doc, button } = docWithSection();
    const out = exportComponent(doc, button, escape);
    expect(out.html).toContain(`hs-${button}`);
    expect(out.css).toContain(`.hs-${button}`);
  });
});

describe("studio AI patches", () => {
  it("extracts JSON from fenced replies", () => {
    expect(extractJson('Sure!\n```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: "}" } });
    expect(() => extractJson("no json")).toThrow();
  });

  it("applies scoped style/prop changes", () => {
    const { doc, section, heading } = docWithSection();
    const patch = parseAiPatch({
      summary: "Bigger heading",
      operations: [
        { op: "setStyles", id: heading, styles: { "font-size": "64px", "evil-prop": "x" } },
        { op: "setStyles", id: heading, breakpoint: "mobile", styles: { "font-size": "36px" } },
        { op: "setProps", id: heading, props: { text: "New", onclick: "alert(1)" } },
      ],
    });
    const result = applyAiPatch(doc, patch, { rootIds: [section], allowStructure: false });
    const node = result.doc.nodes[heading]!;
    expect(node.styles.base!.default!["font-size"]).toBe("64px");
    expect(node.styles.mobile!.default!["font-size"]).toBe("36px");
    expect(node.props.text).toBe("New");
    expect(node.props.onclick).toBeUndefined();
    expect(result.touched).toEqual([heading]);
  });

  it("rejects out-of-scope and structural changes", () => {
    const { doc, heading, button, section } = docWithSection();
    const outside = parseAiPatch({ operations: [{ op: "setStyles", id: button, styles: { color: "red" } }] });
    expect(() => applyAiPatch(doc, outside, { rootIds: [heading], allowStructure: false })).toThrow(/outside the selection/);
    const structural = parseAiPatch({ operations: [{ op: "insert", parentId: section, node: { type: "paragraph", props: { text: "x" } } }] });
    expect(() => applyAiPatch(doc, structural, { rootIds: [section], allowStructure: false })).toThrow(/not allowed/);
    const ok = applyAiPatch(doc, structural, { rootIds: [section], allowStructure: true });
    expect(ok.doc.nodes[section]!.children).toHaveLength(3);
    expect(() => parseAiPatch({ operations: [{ op: "replacePage" }] })).toThrow(/unsupported/);
    expect(() => parseAiPatch({ operations: [{ op: "insert", parentId: section, node: { type: "script" } }] })).toThrow();
  });

  it("leaves the original document untouched (preview before accept)", () => {
    const { doc, heading } = docWithSection();
    const before = serializeDocument(doc);
    applyAiPatch(doc, parseAiPatch({ operations: [{ op: "rename", id: heading, name: "Title" }] }), { rootIds: [heading], allowStructure: false });
    expect(serializeDocument(doc)).toBe(before);
  });
});

describe("studio sanitizers", () => {
  it("blocks CSS and URL injection", () => {
    expect(sanitizeCssValue("expression(alert(1))")).toBeNull();
    expect(sanitizeCssValue("red</style>")).toBeNull();
    expect(sanitizeCssValue("url(data:image/svg+xml;base64,AAA)")).toBeNull();
    expect(sanitizeCssValue("linear-gradient(red, blue)")).toBe("linear-gradient(red, blue)");
    expect(sanitizeHref("javascript:alert(1)")).toBe("#");
    expect(sanitizeHref("mailto:a@b.co")).toBe("mailto:a@b.co");
    expect(sanitizeHref("/pricing#top")).toBe("/pricing#top");
    expect(sanitizeStylesheet("a{} </style><script>")).not.toMatch(/<\/style|<script/);
    const parsed = parseDeclarations("color: red; behavior: url(x); padding: 4px 8px; bad");
    expect(parsed.styles).toEqual({ color: "red", padding: "4px 8px" });
    expect(parsed.rejected).toHaveLength(2);
  });

  it("syncs mobile/tablet edits across desktop and tablet by default without reverting", () => {
    const { doc, button } = docWithSection();
    // Simulate an existing mobile override + base color
    let next = setStyles(doc, [button], "base", "default", { color: "#111111", "font-size": "15px" });
    next = setStyles(next, [button], "mobile", "default", { color: "#222222" });

    // Editing in mobile mode with responsiveOverride=false persists to base/tablet/mobile
    next = applyStudioStyles(next, [button], "mobile", "default", { color: "#ea580c", "border-radius": "20px" }, false);
    const node = next.nodes[button]!;
    expect(resolveDecl(node, "mobile", "default").color).toBe("#ea580c");
    expect(resolveDecl(node, "tablet", "default").color).toBe("#ea580c");
    expect(resolveDecl(node, "base", "default").color).toBe("#ea580c");
    expect(resolveDecl(node, "base", "default")["border-radius"]).toBe("20px");

    // Opting into responsiveOverride=true isolates edits to mobile only
    next = applyStudioStyles(next, [button], "mobile", "default", { "font-size": "13px" }, true);
    const updated = next.nodes[button]!;
    expect(resolveDecl(updated, "mobile", "default")["font-size"]).toBe("13px");
    expect(resolveDecl(updated, "tablet", "default")["font-size"]).toBe("15px");
    expect(resolveDecl(updated, "base", "default")["font-size"]).toBe("15px");
  });
});

describe("studio advanced node fields (cssVars / attributes)", () => {
  it("sanitizes custom CSS variables and blocks engine internals", () => {
    expect(sanitizeCssVars({ "--brand": "#5a45f2", "--shadow-x": "2px", "--hs-x": "no", "brand": "no", "--1bad": "x", "--ok;": "x" })).toEqual({
      "--brand": "#5a45f2",
      "--shadow-x": "2px",
    });
    expect(sanitizeCssVars({ "--evil": "red; } body { display:none" })).toEqual({});
    expect(sanitizeCssVars(null)).toEqual({});
  });

  it("emits node cssVars in generated CSS and round-trips through toSpec", () => {
    const { doc, heading } = docWithSection();
    const patched = updateNode(doc, heading, { cssVars: { "--brand": "#5a45f2" }, attributes: { "data-testid": "hero-title" } });
    expect(patched.nodes[heading]!.cssVars).toEqual({ "--brand": "#5a45f2" });
    const cls = `.hs-${heading}`;
    const css = generateNodeCss(patched, { mode: "export" });
    expect(css).toContain(`${cls} { --brand: #5a45f2; }`);
    const spec = toSpec(patched, heading);
    expect(spec?.cssVars).toEqual({ "--brand": "#5a45f2" });
    expect(spec?.attributes).toEqual({ "data-testid": "hero-title" });
    // invalid names never persist
    const cleared = updateNode(patched, heading, { cssVars: { "--hs-no": "x" } });
    expect(cleared.nodes[heading]!.cssVars).toBeUndefined();
    const { html } = exportComponent(patched, heading, escapeOnlySanitizer);
    expect(html).toContain("data-testid");
  });
});

describe("legacy document compatibility (post 21st.dev removal)", () => {
  it("loads previously saved documents: assets persist, retired node types drop gracefully", () => {
    const legacy = {
      version: 1,
      id: "doc-legacy",
      name: "Legacy Project",
      rootId: "root1",
      nodes: {
        root1: { id: "root1", type: "page", name: "Page", parent: null, children: ["sec1", "old21"], props: {}, styles: {} },
        sec1: { id: "sec1", type: "section", name: "Section", parent: "root1", children: ["txt1"], props: {}, styles: {} },
        txt1: { id: "txt1", type: "text", name: "Text", parent: "sec1", children: [], props: { text: "Still here" }, styles: {} },
        old21: {
          id: "old21",
          type: "component-21st",
          name: "Old Widget",
          parent: "root1",
          children: [],
          props: { assetId: "asset1", variantName: "glass", themeMode: "dark", componentProps: { title: "Persisted Title" } },
          styles: { base: { default: {} } },
        },
      },
      settings: { title: "Legacy", tabletMax: 834, mobileMax: 430, customCss: "", customJs: "", bodyBackground: "#ffffff", fontFamily: "Inter" },
      externalComponents: {
        asset1: {
          id: "asset1",
          source: "21st.dev", // legacy source value — must normalize, not crash
          ref: "demo/glow-card",
          name: "GlowCard",
          author: "demo",
          license: "MIT",
          files: [{ path: "components/ui/glow-card.tsx", content: "export default function GlowCard() { return null; }", role: "component" }],
          entryPath: "components/ui/glow-card.tsx",
          dependencies: { "framer-motion": "^11" },
          registryDependencies: [],
          propSchema: [{ key: "title", label: "Title", type: "string", defaultValue: "Hi" }],
          variants: ["glass"],
          installedAt: 1700000000000,
        },
      },
      createdAt: 1690000000000,
      updatedAt: 1700000000000,
    };

    const doc = parseDocument(legacy);
    expect(checkIntegrity(doc)).toEqual([]);
    // Retired node type is dropped gracefully; the rest of the document survives.
    expect(doc.nodes["old21"]).toBeUndefined();
    expect(doc.nodes["root1"]!.children).toEqual(["sec1"]);
    expect(doc.nodes["txt1"]!.props.text).toBe("Still here");
    // Legacy imported asset survives for display/removal; source normalizes.
    const asset = doc.externalComponents?.["asset1"];
    expect(asset?.name).toBe("GlowCard");
    expect(asset?.source).toBe("manual");
    expect(asset?.files).toHaveLength(1);
    // The asset can still be removed from the project.
    const removed = removeExternalComponent(doc, "asset1");
    expect(removed.externalComponents?.["asset1"]).toBeUndefined();

    // Stable round-trip after migration.
    const again = parseDocument(JSON.parse(serializeDocument(doc)));
    expect(checkIntegrity(again)).toEqual([]);
    expect(Object.keys(again.nodes).sort()).toEqual(Object.keys(doc.nodes).sort());
  });
});
