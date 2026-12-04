// Harnex Studio — design tokens.
//
// Tokens are document-level design decisions (colors, type, spacing, radius,
// shadows, borders) exposed to the whole project as engine-reserved CSS
// variables `--hs-tok-<slug>`. The --hs- prefix is already blocked for user
// cssVars by sanitizeCssVars, so user code can never shadow a token.
//
// Everything here is pure + immutable: ops return a new StudioDocument.
// Renaming a token rewrites every var() reference; deleting can inline the
// raw value so no dangling references survive.

import { sanitizeCssValue } from "./sanitize";
import { TOKEN_KINDS, type DesignToken, type StudioDocument, type TokenKind } from "./types";

const TOKEN_VAR_PREFIX = "--hs-tok-";
const MAX_TOKENS = 200;
const VAR_NAME_RE = /^--hs-tok-[a-z0-9-]{1,60}$/;

let idCounter = 0;
function tokenId(): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `tok_${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

/** Lowercase, diacritic-free, dash-separated slug (max 40 chars). */
export function slugifyTokenName(name: string): string {
  const slug = String(name)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "token";
}

/** Unique variable name for a token name, deduplicating against other tokens. */
export function tokenVarName(name: string, tokens: DesignToken[], selfId?: string): string {
  const base = `${TOKEN_VAR_PREFIX}${slugifyTokenName(name)}`;
  const taken = new Set(tokens.filter((t) => t.id !== selfId).map((t) => t.varName));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export function isValidTokenKind(kind: unknown): kind is TokenKind {
  return TOKEN_KINDS.includes(kind as TokenKind);
}

/** Validates one untrusted token; returns null when unusable. */
export function sanitizeToken(raw: unknown, siblings: DesignToken[] = []): DesignToken | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<DesignToken>;
  const name = typeof r.name === "string" ? r.name.trim().slice(0, 40) : "";
  if (!name || !/[a-z0-9]/i.test(name)) return null;
  if (!isValidTokenKind(r.kind)) return null;
  const value = typeof r.value === "string" ? sanitizeCssValue(r.value.slice(0, 300)) : null;
  if (!value) return null;
  const id = typeof r.id === "string" && /^tok_[\w-]{1,40}$/.test(r.id) ? r.id : tokenId();
  // Keep a stored varName when it is well-formed and not taken by a sibling;
  // renaming only happens through updateToken, which rewrites references.
  const siblingsVars = new Set(siblings.filter((t) => t.id !== id).map((t) => t.varName));
  const storedVar = typeof r.varName === "string" && VAR_NAME_RE.test(r.varName) ? r.varName : "";
  const varName = storedVar && !siblingsVars.has(storedVar) ? storedVar : tokenVarName(name, siblings.filter((t) => t.id !== id), id);
  return { id, name, kind: r.kind, value, varName };
}

/** Validates a whole token list (import / storage), deduplicating varNames. */
export function sanitizeTokenList(raw: unknown): DesignToken[] {
  if (!Array.isArray(raw)) return [];
  const out: DesignToken[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.slice(0, MAX_TOKENS * 2)) {
    if (out.length >= MAX_TOKENS) break;
    const token = sanitizeToken(item, out);
    if (!token || seenIds.has(token.id)) continue;
    seenIds.add(token.id);
    out.push(token);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Reference rewriting
// ---------------------------------------------------------------------------

/** Replaces every `var( OLD )` occurrence in a string (fallbacks included). */
export function replaceVarRefs(input: string, varName: string, replacement: string): string {
  if (!input.includes(varName)) return input;
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Function replacer: token values may contain $ patterns ($&, $1, …).
  return input.replace(new RegExp(`var\\(\\s*${escaped}\\s*(,[^()]*)?\\)`, "g"), () => replacement);
}

type WalkHit = (value: string) => string;

function walkStrings(value: unknown, depth: number, hit: WalkHit): unknown {
  if (depth > 3) return value;
  if (typeof value === "string") return hit(value);
  if (Array.isArray(value)) return value.map((v) => walkStrings(v, depth + 1, hit));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walkStrings(v, depth + 1, hit);
    return out;
  }
  return value;
}

/**
 * Maps every user-content string in the document (node styles, cssVars,
 * props, page custom CSS) through `transform`. Immutable; the single
 * traversal shared by rename-rewrite and delete-inline.
 */
export function mapDocStrings(doc: StudioDocument, transform: (value: string) => string): StudioDocument {
  // Intentionally loose: we only rebuild the same shapes with transformed strings.
  type Loose = Record<string, unknown>;
  const nodes: Loose = {};
  for (const [id, node] of Object.entries(doc.nodes)) {
    const styles: Loose = {};
    for (const [bp, states] of Object.entries(node.styles ?? {})) {
      const nextStates: Loose = {};
      for (const [state, decl] of Object.entries((states ?? {}) as Loose)) {
        nextStates[state] = Object.fromEntries(
          Object.entries((decl ?? {}) as Loose).map(([prop, value]) => [prop, transform(String(value))]),
        );
      }
      styles[bp] = nextStates;
    }
    const cssVars = node.cssVars
      ? Object.fromEntries(Object.entries(node.cssVars).map(([k, v]) => [k, transform(v)]))
      : node.cssVars;
    nodes[id] = {
      ...node,
      styles,
      cssVars,
      props: walkStrings(node.props, 0, transform) as Record<string, unknown>,
    };
  }
  const settings = { ...doc.settings, customCss: transform(doc.settings.customCss ?? "") };
  return { ...doc, nodes: nodes as StudioDocument["nodes"], settings };
}

/**
 * Rewrites a CSS variable name everywhere user content can reference it:
 * node styles, cssVars, props, and the page's custom CSS. Immutable.
 */
export function rewriteVarRefs(doc: StudioDocument, oldVar: string, newVar: string): StudioDocument {
  return mapDocStrings(doc, (value) => replaceVarRefs(value, oldVar, `var(${newVar})`));
}

// ---------------------------------------------------------------------------
// Document operations
// ---------------------------------------------------------------------------

export function listTokens(doc: StudioDocument): DesignToken[] {
  return doc.tokens ?? [];
}

export function getToken(doc: StudioDocument, id: string): DesignToken | undefined {
  return listTokens(doc).find((t) => t.id === id);
}

/** Adds a token; returns null when name/value are invalid. */
export function addToken(doc: StudioDocument, spec: { name: string; kind: TokenKind; value: string }): { doc: StudioDocument; token: DesignToken } | null {
  const tokens = listTokens(doc);
  if (tokens.length >= MAX_TOKENS) return null;
  const name = spec.name.trim().slice(0, 40);
  if (!name) return null;
  const value = sanitizeCssValue(spec.value.trim().slice(0, 300));
  if (!value || !isValidTokenKind(spec.kind)) return null;
  const token: DesignToken = {
    id: tokenId(),
    name,
    kind: spec.kind,
    value,
    varName: tokenVarName(name, tokens),
  };
  return { doc: { ...doc, tokens: [...tokens, token], updatedAt: Date.now() }, token };
}

/**
 * Patches a token. Renaming recomputes the variable name and rewrites every
 * reference so nothing breaks. Returns the doc unchanged when the patch is a
 * no-op or invalid.
 */
export function updateToken(doc: StudioDocument, id: string, patch: Partial<Pick<DesignToken, "name" | "kind" | "value">>): StudioDocument {
  const tokens = listTokens(doc);
  const index = tokens.findIndex((t) => t.id === id);
  if (index < 0) return doc;
  const current = tokens[index]!;
  let next = current;
  if (typeof patch.name === "string") {
    const name = patch.name.trim().slice(0, 40);
    if (name && name !== current.name) next = { ...next, name };
  }
  if (patch.kind && isValidTokenKind(patch.kind)) next = { ...next, kind: patch.kind };
  if (typeof patch.value === "string") {
    const value = sanitizeCssValue(patch.value.trim().slice(0, 300));
    if (value) next = { ...next, value };
  }
  if (next === current) return doc;

  const renamed = next.name !== current.name;
  const newVarName = renamed ? tokenVarName(next.name, tokens, id) : current.varName;
  if (renamed && newVarName !== current.varName) {
    const others = tokens.map((t, i) => (i === index ? { ...next, varName: newVarName } : t));
    const rewritten = rewriteVarRefs({ ...doc, tokens: others }, current.varName, newVarName);
    return { ...rewritten, updatedAt: Date.now() };
  }
  const others = tokens.map((t, i) => (i === index ? next : t));
  return { ...doc, tokens: others, updatedAt: Date.now() };
}

/**
 * Removes a token. With `inline` (default) every var() reference is replaced
 * by the token's raw value; otherwise references are left as-is.
 */
export function removeToken(doc: StudioDocument, id: string, opts: { inline?: boolean } = {}): StudioDocument {
  const tokens = listTokens(doc);
  const token = tokens.find((t) => t.id === id);
  if (!token) return doc;
  const remaining = tokens.filter((t) => t.id !== id);
  const inlined = opts.inline === false ? doc : mapDocStrings(doc, (value) => replaceVarRefs(value, token.varName, token.value));
  return { ...inlined, tokens: remaining, updatedAt: Date.now() };
}

export interface TokenUsage {
  nodeId: string;
  nodeName: string;
  prop: string;
}

/** Every style/cssVar/property reference to a token's variable (capped 200). */
export function tokenUsages(doc: StudioDocument, token: DesignToken): TokenUsage[] {
  const out: TokenUsage[] = [];
  const needle = token.varName;
  const visit = (node: StudioDocument["nodes"][string], value: string, prop: string) => {
    if (out.length >= 200 || !value.includes(needle)) return;
    out.push({ nodeId: node.id, nodeName: node.name, prop });
  };
  for (const node of Object.values(doc.nodes)) {
    for (const [bp, states] of Object.entries(node.styles)) {
      for (const [state, decl] of Object.entries(states ?? {})) {
        for (const [prop, value] of Object.entries(decl ?? {})) visit(node, value, `${bp}/${state}/${prop}`);
      }
    }
    for (const [name, value] of Object.entries(node.cssVars ?? {})) visit(node, value, `cssVars:${name}`);
    const walk = (value: unknown, path: string, depth: number) => {
      if (depth > 2 || typeof value !== "string") return;
      visit(node, value, `props:${path}`);
    };
    for (const [k, v] of Object.entries(node.props ?? {})) {
      if (typeof v === "string") walk(v, k, 0);
      else if (Array.isArray(v)) v.forEach((item, i) => walk(item, `${k}[${i}]`, 1));
    }
  }
  if ((doc.settings.customCss ?? "").includes(needle)) {
    out.push({ nodeId: doc.rootId, nodeName: "Page settings", prop: "customCss" });
  }
  return out;
}

/** The `:root { … }` block emitting all tokens; empty string when none. */
export function tokensRootCss(doc: StudioDocument): string {
  const tokens = listTokens(doc);
  if (!tokens.length) return "";
  const lines = tokens.map((t) => `  ${t.varName}: ${t.value};`);
  return `/* ==== Design tokens ==== */\n:root {\n${lines.join("\n")}\n}`;
}