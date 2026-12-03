// Unit tests for the Design-inspector helpers: breadcrumbs, the static
// accessibility audit, and the reset-styles engine operation.
import { describe, expect, it } from "vitest";
import {
  createDocument,
  insertSpec,
  resetToDefaultStyles,
  setStyles,
  updateNode,
  withDefaults,
} from "../src/features/studio/engine/document";
import { a11yIssues, accessibleName, breadcrumbPath } from "../src/features/studio/panels/inspectorHelpers";
import { matchesQuery } from "../src/features/studio/ui/propSearch";
import type { StudioDocument, StudioNode } from "../src/features/studio/engine/types";

function fakeDoc(nodes: Record<string, StudioNode>, rootId: string): StudioDocument {
  return {
    version: 1,
    id: "test",
    name: "test",
    rootId,
    nodes,
    settings: { title: "", tabletMax: 834, mobileMax: 430, customCss: "", customJs: "", bodyBackground: "#fff", fontFamily: "Inter" },
    createdAt: 0,
    updatedAt: 0,
  } as StudioDocument;
}

function node(partial: Partial<StudioNode> & { id: string; type: string }): StudioNode {
  return {
    name: partial.name ?? partial.type,
    parent: null,
    children: [],
    props: {},
    styles: {},
    ...partial,
  } as StudioNode;
}

describe("breadcrumbPath", () => {
  it("returns the root → node chain in order", () => {
    const root = node({ id: "root1", type: "page" });
    const section = node({ id: "sec1", type: "section", parent: "root1" });
    const heading = node({ id: "h1", type: "heading", parent: "sec1", name: "Hero title" });
    const doc = fakeDoc({ root1: root, sec1: section, h1: heading }, "root1");
    expect(breadcrumbPath(doc, "h1").map((c) => c.id)).toEqual(["root1", "sec1", "h1"]);
    expect(breadcrumbPath(doc, "h1").at(-1)!.name).toBe("Hero title");
    expect(breadcrumbPath(doc, "root1")).toHaveLength(1);
  });

  it("terminates on broken parents", () => {
    const orphan = node({ id: "x1", type: "text", parent: "missing" });
    const doc = fakeDoc({ x1: orphan }, "x1");
    expect(breadcrumbPath(doc, "x1").map((c) => c.id)).toEqual(["x1"]);
  });
});

describe("a11yIssues", () => {
  it("flags images without alt text", () => {
    const doc = fakeDoc({}, "root1");
    expect(a11yIssues(doc, node({ id: "i1", type: "image", props: { src: "https://x/y.png" } }))).toContainEqual({ code: "img.missingAlt", level: "error" });
    expect(a11yIssues(doc, node({ id: "i1", type: "image", props: { alt: "A chart" } }))).toHaveLength(0);
    expect(a11yIssues(doc, node({ id: "i1", type: "image", attributes: { "aria-label": "chart" } }))).toHaveLength(0);
  });

  it("flags interactive controls without an accessible name", () => {
    const doc = fakeDoc({}, "root1");
    expect(a11yIssues(doc, node({ id: "b1", type: "button", props: { text: "" } }))).toContainEqual({ code: "control.missingName", level: "error" });
    expect(a11yIssues(doc, node({ id: "b1", type: "button", props: { text: "Save" } }))).toHaveLength(0);
    const iconOnly = node({ id: "b2", type: "button", children: ["c1"] });
    const child = node({ id: "c1", type: "icon", parent: "b2" });
    expect(a11yIssues(fakeDoc({ b2: iconOnly, c1: child }, "b2"), iconOnly)).toContainEqual({ code: "control.missingName", level: "error" });
  });

  it("flags unlabeled form fields, empty headings, positive tabindex and nameless roles", () => {
    const doc = fakeDoc({}, "root1");
    expect(a11yIssues(doc, node({ id: "f1", type: "input" }))).toContainEqual({ code: "form.missingLabel", level: "warning" });
    expect(a11yIssues(doc, node({ id: "f1", type: "input", props: { placeholder: "Email" } }))).toHaveLength(0);
    expect(a11yIssues(doc, node({ id: "h1", type: "heading", props: { text: "" } }))).toContainEqual({ code: "heading.empty", level: "warning" });
    expect(a11yIssues(doc, node({ id: "d1", type: "container", attributes: { tabindex: "5" } }))).toContainEqual({ code: "attr.positiveTabindex", level: "warning" });
    expect(a11yIssues(doc, node({ id: "d1", type: "container", attributes: { role: "button" } }))).toContainEqual({
      code: "attr.interactiveRoleNoName",
      level: "error",
    });
  });
});

describe("accessibleName", () => {
  it("prefers aria-label, then text props, then node name", () => {
    const doc = fakeDoc({}, "root1");
    expect(accessibleName(doc, node({ id: "a", type: "button", name: "Button", attributes: { "aria-label": "Close" } }))).toBe("Close");
    expect(accessibleName(doc, node({ id: "a", type: "button", name: "Button", props: { text: "Send" } }))).toBe("Send");
    expect(accessibleName(doc, node({ id: "a", type: "group", name: "Group" }))).toBe("Group");
  });
});

describe("resetToDefaultStyles", () => {
  it("restores component defaults and discards user edits", () => {
    let doc = createDocument("t");
    const first = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
    doc = first.doc;
    const id = first.id;
    const freshStyles = structuredClone(doc.nodes[id]!.styles);
    doc = setStyles(doc, [id], "base", "default", { color: "#111111" });
    doc = setStyles(doc, [id], "mobile", "default", { padding: "0px" });
    doc = setStyles(doc, [id], "base", "hover", { color: "#444444" });
    const reset = resetToDefaultStyles(doc, [id]);
    expect(reset.nodes[id]!.styles).toEqual(freshStyles);
    // Idempotent: an unchanged document is returned as-is.
    expect(resetToDefaultStyles(reset, [id])).toBe(reset);
  });

  it("does not disturb other nodes or hidden/locked flags", () => {
    let doc = createDocument("t");
    const first = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
    doc = first.doc;
    const id = first.id;
    const second = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
    doc = second.doc;
    const other = second.id;
    const otherStyles = structuredClone(doc.nodes[other]!.styles);
    doc = setStyles(doc, [id], "mobile", "default", { color: "#333333" });
    doc = updateNode(doc, id, { locked: true, hidden: true });
    const reset = resetToDefaultStyles(doc, [id]);
    expect(reset.nodes[id]!.locked).toBe(true);
    expect(reset.nodes[id]!.hidden).toBe(true);
    expect(reset.nodes[other]!.styles).toEqual(otherStyles);
  });
});

describe("matchesQuery (property search)", () => {
  it("matches empty queries, labels and keywords case-insensitively", () => {
    expect(matchesQuery("", "Anything")).toBe(true);
    expect(matchesQuery("  ", "Anything")).toBe(true);
    expect(matchesQuery("radius", "Radius")).toBe(true);
    expect(matchesQuery("LETTER SPACING", "Tracking", ["letter spacing", "kerning"])).toBe(true);
    expect(matchesQuery("z-index", "Z-index", ["stacking order"])).toBe(true);
    expect(matchesQuery("nonexistent", "Radius", ["corner"])).toBe(false);
  });
});
