// @vitest-environment jsdom
// Unit tests for the universal icon system: registry index + search, lazy
// set loading, VNode rendering with fallbacks, SVG sanitization, custom icon
// persistence, iconStyle validation/emission and picker prefs.
import { describe, expect, it } from "vitest";
import type { CustomIcon } from "../src/features/studio/engine/types";
import {
  CATEGORIES,
  ICON_INDEX,
  ICON_SETS,
  addCustomIcon,
  collectDocIconKeys,
  ensureIconKeys,
  getIconPreview,
  getSetMeta,
  isKnownIconKey,
  isSetLoaded,
  loadIconSet,
  registerCustomIcons,
  removeCustomIcon,
  renderIconVNode,
  sanitizeCustomIconList,
  sanitizeSvgIcon,
  searchIcons,
} from "../src/features/studio/engine/iconRegistry";
import { STUDIO_ICONS } from "../src/features/studio/engine/icons";
import {
  createDocument,
  insertSpec,
  parseDocument,
  sanitizeIconStyle,
  serializeDocument,
  setIconStyle,
  withDefaults,
} from "../src/features/studio/engine/document";
import { generateNodeCss } from "../src/features/studio/engine/render";
import { getFavoriteIcons, getRecentIcons, pushRecentIcon, toggleFavoriteIcon } from "../src/features/studio/panels/iconPrefs";

const SAFE_SVG = '<svg viewBox="0 0 24 24"><path d="M4 4h16v16H4z" fill="currentColor"/></svg>';

describe("registry data", () => {
  it("ships a broad, fully-attributed index", () => {
    expect(ICON_INDEX.length).toBeGreaterThan(1000);
    expect(ICON_SETS).toHaveLength(12);
    const keys = new Set(ICON_INDEX.map((e) => e.k));
    expect(keys.size).toBe(ICON_INDEX.length);
    for (const set of ICON_SETS) {
      expect(set.license, set.id).toBeTruthy();
      expect(set.attribution, set.id).toBeTruthy();
      expect(set.homepage, set.id).toBeTruthy();
      expect(set.count, set.id).toBeGreaterThan(0);
    }
    expect(CATEGORIES.length).toBeGreaterThan(8);
    for (const entry of ICON_INDEX) {
      expect(entry.kw, entry.k).toBeTruthy();
      expect(entry.c, entry.k).toBeTruthy();
      expect(getSetMeta(entry.s), entry.s).toBeDefined();
    }
  });

  it("keeps every bundled legacy name resolvable (lucide compatibility)", () => {
    for (const name of Object.keys(STUDIO_ICONS)) {
      expect(isKnownIconKey(name), name).toBe(true);
    }
    expect(isKnownIconKey("tabler:home")).toBe(true);
    expect(isKnownIconKey("custom:cicon_x1")).toBe(true);
    expect(isKnownIconKey("nope:not-real")).toBe(false);
  });
});

describe("search", () => {
  it("matches names, keywords and categories", () => {
    const byName = searchIcons({ query: "sparkles", limit: 5 });
    expect(byName.some((e) => e.k === "sparkles")).toBe(true);
    const byKeyword = searchIcons({ query: "cog", limit: 20 });
    expect(byKeyword.some((e) => /settings|cog|gear/.test(`${e.k} ${e.kw}`))).toBe(true);
    const byCategory = searchIcons({ category: "arrows", limit: 200 });
    expect(byCategory.length).toBeGreaterThan(5);
    expect(byCategory.every((e) => e.c === "arrows")).toBe(true);
  });

  it("hides brand marks from mixed searches but exposes them separately", () => {
    const mixed = searchIcons({ query: "github", limit: 50 });
    expect(mixed.every((e) => e.s !== "simple-icons")).toBe(true);
    const brands = searchIcons({ query: "github", includeBrands: true, limit: 50 });
    expect(brands.some((e) => e.s === "simple-icons")).toBe(true);
    const setScoped = searchIcons({ sets: ["simple-icons"], query: "docker", limit: 10 });
    expect(setScoped.every((e) => e.s === "simple-icons")).toBe(true);
  });

  it("ranks exact prefix matches first and respects the limit", () => {
    const results = searchIcons({ query: "arrow-right", limit: 7 });
    expect(results.length).toBeGreaterThan(0);
    expect(results.length).toBeLessThanOrEqual(7);
    expect(results[0]!.n.startsWith("arrow-right")).toBe(true);
  });
});

describe("lazy loading + rendering", () => {
  it("loads set chunks on demand and previews bodies", async () => {
    expect(isSetLoaded("tabler")).toBe(false);
    expect(getIconPreview("tabler:home")).toBeNull();
    await loadIconSet("tabler");
    expect(isSetLoaded("tabler")).toBe(true);
    const preview = getIconPreview("tabler:home");
    expect(preview).not.toBeNull();
    expect(preview!.viewBox).toMatch(/^0 0 \d+ \d+$/);
    expect(preview!.html).toContain("<");
    // idempotent + unknown sets resolve false
    await expect(loadIconSet("tabler")).resolves.toBe(true);
    await expect(loadIconSet("does-not-exist")).resolves.toBe(false);
  });

  it("ensureIconKeys preloads every referenced set (bare keys → lucide)", async () => {
    await ensureIconKeys(["sparkles", "ph:house", "custom:cicon_1"]);
    expect(isSetLoaded("lucide")).toBe(true);
    expect(isSetLoaded("ph")).toBe(true);
    expect(getIconPreview("sparkles")).not.toBeNull();
    expect(getIconPreview("ph:house")).not.toBeNull();
  });

  it("renders registry icons, bundled fallback and sparkles for unknown keys", async () => {
    await ensureIconKeys(["sparkles"]);
    const loaded = renderIconVNode("sparkles", 20);
    expect(loaded.tag).toBe("svg");
    expect(loaded.attrs.width).toBe("20");
    const child = loaded.children[0] as { html?: string };
    expect(child.html).toContain("<");

    const fallback = renderIconVNode("definitely:not-an-icon", 16);
    expect(fallback.tag).toBe("svg");
    // sparkles geometry exists → raw or geometry children, never empty crash
    expect(fallback.children.length).toBeGreaterThan(0);
  });

  it("collects icon keys from document props for preloading", () => {
    let doc = createDocument("Icons");
    const r1 = insertSpec(doc, withDefaults({ type: "feature-card" }), doc.rootId);
    doc = r1.doc;
    doc = insertSpec(doc, withDefaults({ type: "tag" }), doc.rootId).doc;
    // set a registry key on the feature card
    const cardId = r1.id;
    doc.nodes[cardId]!.props.icon = "tabler:home";
    doc.nodes[doc.rootId]!.props.decoration = "sparkles";
    const keys = collectDocIconKeys(doc);
    expect(keys).toContain("tabler:home");
    expect(keys).toContain("sparkles");
  });
});

describe("SVG sanitization", () => {
  it("accepts clean SVGs and normalizes them", () => {
    const out = sanitizeSvgIcon(SAFE_SVG);
    expect(out).toContain("<svg");
    expect(out).toContain("currentColor");
    expect(out).not.toMatch(/<script/i);
  });

  it("rejects dangerous uploads at the gate and non-SVG input at the sanitizer", () => {
    const doc: { customIcons: CustomIcon[] } = { customIcons: [] };
    // Upload gate rejects vectors outright (clear UX) instead of silent strip.
    expect(addCustomIcon(doc, "a", '<svg><script>alert(1)</script></svg>')).toBeNull();
    expect(addCustomIcon(doc, "b", '<svg onload="alert(1)"><path d="M0 0"/></svg>')).toBeNull();
    expect(addCustomIcon(doc, "c", '<svg><image href="https://evil/x.png"/></svg>')).toBeNull();
    expect(addCustomIcon(doc, "d", '<svg><use href="https://evil/x.svg#y"/></svg>')).toBeNull();
    expect(addCustomIcon(doc, "e", '<svg><path style="background:url(javascript:alert(1))" d="M0 0"/></svg>')).toBeNull();
    expect(addCustomIcon(doc, "f", "<html></html>")).toBeNull();
    // Sanitizer still refuses non-SVG documents.
    expect(sanitizeSvgIcon("not svg at all")).toBeNull();
    expect(sanitizeSvgIcon(null)).toBeNull();
    expect(sanitizeSvgIcon("<html></html>")).toBeNull();
  });

  it("strips dangerous parts but keeps safe geometry", () => {
    const out = sanitizeSvgIcon('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><script>alert(1)</script><path onclick="evil()" d="M4 4h16v16H4z" fill="currentColor"/></svg>');
    // script element removed by the whitelist walk; result must be clean
    expect(out).not.toContain("<script");
    expect(out).not.toContain("onclick");
    if (out) expect(out).toContain("M4 4h16v16H4z");
  });

  it("keeps internal <use> references when the target is defined locally", () => {
    const inner = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><path id="p1" d="M0 0h2v2H0z"/></defs><use href="#p1"/></svg>';
    const out = sanitizeSvgIcon(inner);
    expect(out).not.toBeNull();
    expect(out).toContain("#p1");
  });
});

describe("custom icons", () => {
  it("validates, registers and previews custom icons", () => {
    const doc = { customIcons: [] as ReturnType<typeof sanitizeCustomIconList> };
    const result = addCustomIcon(doc, "my-logo", SAFE_SVG);
    expect(result).not.toBeNull();
    const icon = result!.icon;
    expect(icon.name).toBe("my-logo");
    registerCustomIcons([icon]);
    const preview = getIconPreview(`custom:${icon.id}`);
    expect(preview).not.toBeNull();
    expect(preview!.html).toContain("path");
    expect(removeCustomIcon({ customIcons: [icon] }, icon.id)).toHaveLength(0);
  });

  it("rejects unsafe uploads and enforces limits", () => {
    const doc = { customIcons: [] };
    expect(addCustomIcon(doc, "evil", '<svg><script>alert(1)</script></svg>')).toBeNull();
    const full = { customIcons: Array.from({ length: 100 }, (_, i) => ({ id: `cicon_x${i}`, name: `t${i}`, svg: SAFE_SVG, createdAt: 0 })) };
    expect(addCustomIcon(full, "one-too-many", SAFE_SVG)).toBeNull();
  });

  it("persists custom icons + iconStyle through save/reload", () => {
    let doc = createDocument("Custom");
    const r = insertSpec(doc, withDefaults({ type: "feature-card" }), doc.rootId);
    doc = r.doc;
    const added = addCustomIcon(doc, "brand", SAFE_SVG);
    expect(added).not.toBeNull();
    doc = { ...doc, customIcons: [...(doc.customIcons ?? []), added!.icon] };
    doc.nodes[r.id]!.props.icon = `custom:${added!.icon.id}`;
    doc = setIconStyle(doc, r.id, { size: 32, color: "#5a45f2", flipH: true, strokeWidth: 1.5, rotate: 999 });

    const reloaded = parseDocument(JSON.parse(serializeDocument(doc)));
    expect(reloaded.customIcons).toHaveLength(1);
    expect(reloaded.customIcons![0]!.name).toBe("brand");
    expect(reloaded.nodes[r.id]!.props.icon).toBe(`custom:${added!.icon.id}`);
    // rotate is clamped to [-180, 180]
    expect(reloaded.nodes[r.id]!.iconStyle).toEqual({ size: 32, color: "#5a45f2", flipH: true, strokeWidth: 1.5, rotate: 180 });
    expect(sanitizeCustomIconList([{ id: "bad", name: "", svg: SAFE_SVG }])).toHaveLength(0);
  });
});

describe("iconStyle", () => {
  it("clamps numbers, rejects bad colors, drops empties", () => {
    expect(sanitizeIconStyle({ size: 500, strokeWidth: -3, rotate: "x", pad: 4 })).toEqual({ size: 96, strokeWidth: 0.25, pad: 4 });
    expect(sanitizeIconStyle({ color: "url(javascript:alert(1))" })).toBeUndefined();
    expect(sanitizeIconStyle({ color: "var(--hs-tok-brand)" })).toEqual({ color: "var(--hs-tok-brand)" });
    expect(sanitizeIconStyle({})).toBeUndefined();
    expect(sanitizeIconStyle(null)).toBeUndefined();
  });

  it("emits CSS only for components that own an icon field", () => {
    let doc = createDocument("Style");
    const card = insertSpec(doc, withDefaults({ type: "feature-card" }), doc.rootId);
    doc = card.doc;
    const section = insertSpec(doc, withDefaults({ type: "section" }), doc.rootId);
    doc = section.doc;
    doc = setIconStyle(doc, card.id, { size: 28, color: "#ff0000", pad: 6, bg: "#eeeeee", radius: 8, rotate: 45, flipV: true, strokeWidth: 1.25 });

    const css = generateNodeCss(doc, { mode: "export" });
    expect(css).toContain(`.hs-${card.id} svg { width: 28px; height: 28px; color: #ff0000;`);
    expect(css).toContain("padding: 6px");
    expect(css).toContain("transform: rotate(45deg) scaleY(-1)");
    expect(css).toContain(`svg [stroke-width] { stroke-width: 1.25; }`);
    // the section has no icon field → no svg rules for it
    expect(css).not.toContain(`.hs-${section.id} svg`);

    // canvas mode emits the same rules
    const canvasCss = generateNodeCss(doc, { mode: "canvas" });
    expect(canvasCss).toContain(`.hs-${card.id} svg`);
  });

  it("setIconStyle(null) clears the style", () => {
    let doc = createDocument("Clear");
    const card = insertSpec(doc, withDefaults({ type: "feature-card" }), doc.rootId);
    doc = setIconStyle(card.doc, card.id, { size: 40 });
    expect(doc.nodes[card.id]!.iconStyle).toEqual({ size: 40 });
    doc = setIconStyle(doc, card.id, null);
    expect(doc.nodes[card.id]!.iconStyle).toBeUndefined();
  });
});

describe("picker prefs", () => {
  it("keeps recents deduplicated and capped", () => {
    localStorage.clear();
    pushRecentIcon("a");
    pushRecentIcon("b");
    pushRecentIcon("a");
    expect(getRecentIcons()).toEqual(["a", "b"]);
    for (let i = 0; i < 30; i += 1) pushRecentIcon(`k${i}`);
    expect(getRecentIcons()).toHaveLength(12);
    expect(getRecentIcons()[0]).toBe("k29");
  });

  it("toggles favorites", () => {
    localStorage.clear();
    toggleFavoriteIcon("sparkles");
    expect(getFavoriteIcons()).toContain("sparkles");
    toggleFavoriteIcon("sparkles");
    expect(getFavoriteIcons()).not.toContain("sparkles");
  });
});