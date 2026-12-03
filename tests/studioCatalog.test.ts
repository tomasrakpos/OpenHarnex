// Catalog invariants: unique ids, real counts, category coverage, and a
// render smoke test over every definition and template.
import { describe, expect, it } from "vitest";
import {
  CATALOG,
  CATALOG_COUNT,
  COMPONENTS,
  getDef,
  LIBRARY_CATEGORIES,
  TEMPLATES,
  type CatalogEntry,
} from "../src/features/studio/engine/registry";
import { LIBRARY_ICONS } from "../src/features/studio/panels/libraryIcons";
import type { NodeSpec, StudioNode } from "../src/features/studio/engine/types";
import type { RenderContext } from "../src/features/studio/engine/registry";

const exportCtx: RenderContext = { mode: "export", sanitizeHtml: (html) => html };

function nodeFrom(spec: NodeSpec): StudioNode {
  return {
    id: `test-${spec.type}`,
    type: spec.type,
    name: spec.name,
    props: spec.props ?? {},
    styles: spec.styles ?? {},
    children: [],
  } as unknown as StudioNode;
}

describe("studio catalog", () => {
  it("exposes a large, unique, insertable catalog", () => {
    expect(CATALOG.length).toBeGreaterThanOrEqual(120);
    expect(CATALOG_COUNT).toBe(CATALOG.length);
    const ids = CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    // Displayed count must equal the real number of insertable entries.
    expect(CATALOG.length).toBe(Object.keys(COMPONENTS).length + TEMPLATES.length);
    // Exact delivery counts: 169 unique component defs + 25 section templates
    // (138 before the M5 expansion, which added 31 genuinely unique comps).
    expect(Object.keys(COMPONENTS)).toHaveLength(169);
    expect(new Set(Object.keys(COMPONENTS)).size).toBe(169);
    expect(TEMPLATES).toHaveLength(25);
    expect(CATALOG).toHaveLength(194);
    expect(CATALOG.filter((entry) => entry.kind === "component")).toHaveLength(169);
    expect(CATALOG.filter((entry) => entry.kind === "template")).toHaveLength(25);
  });

  it("keeps every component type registered exactly once", () => {
    const types = Object.keys(COMPONENTS);
    expect(new Set(types).size).toBe(types.length);
    for (const def of Object.values(COMPONENTS)) {
      expect(getDef(def.type)).toBe(def);
      expect(def.type).toBeTruthy();
      expect(def.label).toBeTruthy();
      expect(def.description).toBeTruthy();
    }
  });

  it("maps every entry onto a declared category", () => {
    const declared = new Set(LIBRARY_CATEGORIES.map((c) => c.id));
    for (const entry of CATALOG) {
      expect(declared.has(entry.category), `${entry.id} → ${entry.category}`).toBe(true);
    }
  });

  it("uses library icons that actually exist", () => {
    for (const entry of CATALOG) {
      expect(LIBRARY_ICONS[entry.icon], `${entry.id} icon "${entry.icon}"`).toBeTruthy();
    }
  });

  it("renders every component definition without throwing", () => {
    for (const def of Object.values(COMPONENTS)) {
      const node = nodeFrom(def.defaults());
      const vnode = def.render(node, exportCtx);
      expect(vnode.tag, def.type).toBeTruthy();
      expect(Array.isArray(vnode.children), def.type).toBe(true);
    }
  });

  it("builds every template without throwing", () => {
    for (const template of TEMPLATES) {
      const spec = template.build();
      expect(spec.type, template.id).toBeTruthy();
    }
  });

  it("has no preview-only or placeholder entries", () => {
    for (const entry of CATALOG as CatalogEntry[]) {
      expect(entry.id.startsWith("comp:") || entry.id.startsWith("tpl:")).toBe(true);
      expect(entry.label.toLowerCase()).not.toContain("placeholder");
      expect(entry.description.toLowerCase()).not.toContain("coming soon");
    }
  });
});
