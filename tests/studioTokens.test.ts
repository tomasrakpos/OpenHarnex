// Unit tests for design tokens: validation, CSS-variable naming, rename
// rewriting, delete inlining, usage inspection, export emission and
// persistence round-trips.
import { describe, expect, it } from "vitest";
import {
  addToken,
  getToken,
  listTokens,
  removeToken,
  replaceVarRefs,
  sanitizeTokenList,
  tokenUsages,
  tokenVarName,
  tokensRootCss,
  slugifyTokenName,
  updateToken,
} from "../src/features/studio/engine/tokens";
import {
  checkIntegrity,
  createDocument,
  insertSpec,
  parseDocument,
  serializeDocument,
  setProps,
  setStyles,
  withDefaults,
  updateNode,
} from "../src/features/studio/engine/document";
import { generateNodeCss } from "../src/features/studio/engine/render";

function docWithButton() {
  let doc = createDocument("Tokens");
  const { doc: d2, id } = insertSpec(doc, withDefaults({ type: "button" }), doc.rootId);
  return { doc: d2, id };
}

describe("token naming", () => {
  it("slugifies names for CSS variables", () => {
    expect(slugifyTokenName("Brand Primary")).toBe("brand-primary");
    expect(slugifyTokenName("  Surface / Hover  ")).toBe("surface-hover");
    expect(slugifyTokenName("!!!")).toBe("token");
    expect(slugifyTokenName("a".repeat(80))).toHaveLength(40);
  });

  it("deduplicates variable names across tokens", () => {
    const base = [{ id: "tok_a", name: "brand", kind: "color" as const, value: "#000", varName: "--hs-tok-brand" }];
    expect(tokenVarName("Brand", base)).toBe("--hs-tok-brand-2");
    expect(tokenVarName("Brand", [], "tok_a")).toBe("--hs-tok-brand");
  });
});

describe("token CRUD", () => {
  it("adds, updates values and removes tokens", () => {
    let doc = createDocument("T");
    const added = addToken(doc, { name: "brand primary", kind: "color", value: "#5a45f2" });
    expect(added).not.toBeNull();
    doc = added!.doc;
    const token = added!.token;
    expect(token.varName).toBe("--hs-tok-brand-primary");
    expect(getToken(doc, token.id)!.value).toBe("#5a45f2");

    doc = updateToken(doc, token.id, { value: "#111111" });
    expect(getToken(doc, token.id)!.value).toBe("#111111");

    doc = removeToken(doc, token.id);
    expect(listTokens(doc)).toHaveLength(0);
  });

  it("rejects invalid names, kinds and values", () => {
    const doc = createDocument("T");
    expect(addToken(doc, { name: "  ", kind: "color", value: "#000" })).toBeNull();
    expect(addToken(doc, { name: "bad", kind: "weird" as never, value: "#000" })).toBeNull();
    expect(addToken(doc, { name: "bad", kind: "color", value: "red; } html {" })).toBeNull();
    expect(addToken(doc, { name: "url", kind: "color", value: "url(javascript:alert(1))" })).toBeNull();
  });

  it("rename rewrites every var() reference (replace globally)", () => {
    const { doc: seed, id } = docWithButton();
    let doc = addToken(seed, { name: "brand", kind: "color", value: "#5a45f2" })!.doc;
    const token = listTokens(doc)[0]!;
    doc = setStyles(doc, [id], "base", "default", { color: `var(${token.varName})` });
    doc = setStyles(doc, [id], "base", "hover", { "background-color": `var(${token.varName}, #eee)` });
    doc = updateNode(doc, id, { cssVars: { "--local": `var(${token.varName})` } });
    doc = updateToken(doc, token.id, { name: "primary" });

    const renamed = listTokens(doc)[0]!;
    expect(renamed.varName).toBe("--hs-tok-primary");
    expect(doc.nodes[id]!.styles.base!.default!.color).toBe("var(--hs-tok-primary)");
    expect(doc.nodes[id]!.styles.base!.hover!["background-color"]).toBe("var(--hs-tok-primary)");
    expect(doc.nodes[id]!.cssVars!["--local"]).toBe("var(--hs-tok-primary)");
  });

  it("delete inlines the raw value by default and can keep references", () => {
    const { doc: seed, id } = docWithButton();
    let doc = addToken(seed, { name: "ghost", kind: "shadow", value: "0 2px 8px rgba(0,0,0,.2)" })!.doc;
    const token = listTokens(doc)[0]!;
    doc = setStyles(doc, [id], "base", "default", { "box-shadow": `var(${token.varName})` });

    const inlined = removeToken(doc, token.id);
    expect(inlined.nodes[id]!.styles.base!.default!["box-shadow"]).toBe("0 2px 8px rgba(0,0,0,.2)");

    const kept = removeToken(doc, token.id, { inline: false });
    expect(kept.nodes[id]!.styles.base!.default!["box-shadow"]).toBe(`var(${token.varName})`);
  });

  it("counts usages across styles, cssVars, props and custom CSS", () => {
    const { doc: seed, id } = docWithButton();
    let doc = addToken(seed, { name: "ink", kind: "color", value: "#111" })!.doc;
    const token = listTokens(doc)[0]!;
    doc = setStyles(doc, [id], "base", "default", { color: `var(${token.varName})` });
    doc = setStyles(doc, [id], "mobile", "hover", { color: `var(${token.varName})` });
    doc = updateNode(doc, id, { cssVars: { "--x": `var(${token.varName})` } });
    doc = setProps(doc, id, { hint: `uses var(${token.varName}) here` });
    doc = { ...doc, settings: { ...doc.settings, customCss: `a { color: var(${token.varName}); }` } };

    const usages = tokenUsages(doc, token);
    const props = usages.map((u) => u.prop);
    expect(props).toContain("base/default/color");
    expect(props).toContain("mobile/hover/color");
    expect(props).toContain("cssVars:--x");
    expect(props).toContain("props:hint");
    expect(props).toContain("customCss");
    expect(usages).toHaveLength(5);
  });
});

describe("replaceVarRefs", () => {
  it("handles spacing, fallbacks and $-safe replacements", () => {
    expect(replaceVarRefs("var(--hs-tok-a)", "--hs-tok-a", "red")).toBe("red");
    expect(replaceVarRefs("var( --hs-tok-a , #fff )", "--hs-tok-a", "blue")).toBe("blue");
    expect(replaceVarRefs("var(--hs-tok-ab)", "--hs-tok-a", "x")).toBe("var(--hs-tok-ab)");
    expect(replaceVarRefs("var(--hs-tok-a)", "--hs-tok-a", "$&$1")).toBe("$&$1");
    expect(replaceVarRefs("no refs here", "--hs-tok-a", "x")).toBe("no refs here");
  });
});

describe("token sanitization + persistence", () => {
  it("sanitizeTokenList drops malformed entries and caps the list", () => {
    const tokens = sanitizeTokenList([
      { id: "tok_1", name: "ok", kind: "color", value: "#abc", varName: "--hs-tok-ok" },
      { id: "tok_2", name: "", kind: "color", value: "#abc" },
      { id: "tok_3", name: "bad kind", kind: "nope", value: "#abc" },
      { id: "tok_4", name: "bad value", kind: "color", value: "}; evil {" },
      null,
      "string",
    ]);
    expect(tokens).toHaveLength(1);
    expect(tokens[0]!.varName).toBe("--hs-tok-ok");

    const many = Array.from({ length: 500 }, (_, i) => ({ id: `tok_${i}`, name: `t${i}`, kind: "spacing", value: `${i}px` }));
    expect(sanitizeTokenList(many).length).toBeLessThanOrEqual(200);
  });

  it("survives serialize → parse round-trips and ignores legacy documents", () => {
    const { doc: seed, id } = docWithButton();
    let doc = addToken(seed, { name: "space", kind: "spacing", value: "24px" })!.doc;
    doc = setStyles(doc, [id], "base", "default", { padding: "var(--hs-tok-space)" });

    const reloaded = parseDocument(JSON.parse(serializeDocument(doc)));
    expect(listTokens(reloaded)).toHaveLength(1);
    expect(listTokens(reloaded)[0]!.varName).toBe("--hs-tok-space");
    expect(reloaded.nodes[id]!.styles.base!.default!.padding).toBe("var(--hs-tok-space)");
    expect(checkIntegrity(reloaded)).toEqual([]);

    // Legacy document without tokens loads fine.
    const legacy = JSON.parse(serializeDocument(doc));
    delete legacy.tokens;
    const legacyDoc = parseDocument(legacy);
    expect(listTokens(legacyDoc)).toHaveLength(0);
  });
});

describe("token CSS emission", () => {
  it("emits a :root block only when tokens exist", () => {
    const doc = createDocument("T");
    expect(tokensRootCss(doc)).toBe("");
    expect(generateNodeCss(doc, { mode: "export" })).not.toContain("Design tokens");

    let withTokens = addToken(doc, { name: "brand", kind: "color", value: "#5a45f2" })!.doc;
    withTokens = addToken(withTokens, { name: "radius-lg", kind: "radius", value: "16px" })!.doc;
    const root = tokensRootCss(withTokens);
    expect(root).toContain(":root {");
    expect(root).toContain("--hs-tok-brand: #5a45f2;");
    expect(root).toContain("--hs-tok-radius-lg: 16px;");

    const css = generateNodeCss(withTokens, { mode: "canvas" });
    expect(css).toContain("--hs-tok-brand: #5a45f2;");
  });
});