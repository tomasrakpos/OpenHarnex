// Harnex Studio — input sanitizers shared by the inspector, the AI patch
// validator, the importer and the exporters. Pure functions, no DOM.

/** CSS properties the editor (and the AI) may write. Anything else is dropped. */
export const ALLOWED_CSS_PROPERTIES = new Set<string>([
  // layout
  "display", "width", "height", "min-width", "max-width", "min-height", "max-height", "box-sizing",
  "flex-direction", "flex-wrap", "align-items", "align-content", "align-self", "justify-content", "justify-items",
  "justify-self", "place-items", "place-content", "gap", "row-gap", "column-gap", "flex", "flex-grow",
  "flex-shrink", "flex-basis", "order", "grid-template-columns", "grid-template-rows", "grid-column",
  "grid-row", "grid-auto-flow", "grid-auto-rows", "grid-auto-columns", "aspect-ratio", "object-fit",
  "object-position", "overflow", "overflow-x", "overflow-y",
  "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  // position
  "position", "top", "right", "bottom", "left", "inset", "z-index",
  // typography
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align",
  "text-decoration", "text-decoration-color", "text-decoration-line", "text-decoration-style",
  "text-decoration-thickness", "text-underline-offset", "text-transform", "color",
  "text-shadow", "white-space", "word-break", "word-spacing", "text-wrap", "text-indent",
  "text-overflow", "overflow-wrap", "list-style", "vertical-align",
  "writing-mode", "direction", "font-variant-numeric", "font-feature-settings", "font-variation-settings",
  // background
  "background", "background-color", "background-image", "background-position", "background-size",
  "background-repeat", "background-attachment", "background-clip", "background-origin",
  "background-blend-mode", "-webkit-background-clip", "-webkit-text-fill-color",
  // borders
  "border", "border-width", "border-style", "border-color", "border-top", "border-right", "border-bottom",
  "border-left", "border-radius", "border-top-left-radius", "border-top-right-radius",
  "border-bottom-right-radius", "border-bottom-left-radius", "outline", "outline-offset",
  "outline-width", "outline-style", "outline-color",
  // effects
  "box-shadow", "opacity", "filter", "backdrop-filter", "-webkit-backdrop-filter", "mix-blend-mode",
  "cursor", "pointer-events", "user-select", "visibility",
  // transform
  "transform", "transform-origin", "translate", "scale", "rotate", "transform-box",
  "backface-visibility", "perspective", "perspective-origin",
  // transition
  "transition", "transition-property", "transition-duration", "transition-delay",
  "transition-timing-function",
  // misc
  "content", "isolation", "accent-color", "caret-color", "resize", "place-self",
  "scroll-behavior", "overscroll-behavior", "text-rendering",
]);

const MAX_VALUE_LENGTH = 600;

/**
 * Returns a safe CSS value or null. Blocks anything that could escape the
 * declaration (`;`, `{`, `}`, `<`), legacy script vectors (`expression(`,
 * `javascript:`, `behavior`, `-moz-binding`) and non-image url() targets.
 */
export function sanitizeCssValue(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const value = String(raw).trim();
  if (!value || value.length > MAX_VALUE_LENGTH) return null;
  if (/[;{}<>\\]/.test(value)) return null;
  if (/\/\*|\*\//.test(value)) return null;
  const lower = value.toLowerCase();
  if (/expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import/.test(lower)) return null;
  // url(...) is allowed only for https / data:image targets.
  const urlRe = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = urlRe.exec(value))) {
    if (!isSafeAssetUrl(match[2] ?? "")) return null;
  }
  return value;
}

export function sanitizeCssProperty(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const prop = raw.trim().toLowerCase();
  if (!/^-?[a-z][a-z-]*$/.test(prop)) return null;
  return ALLOWED_CSS_PROPERTIES.has(prop) ? prop : null;
}

/** https:, data:image/* (non-SVG) and same-document anchors. */
export function isSafeAssetUrl(raw: string): boolean {
  const url = raw.trim();
  if (!url) return false;
  if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(url)) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Links may also be http(s), mailto:, tel:, #anchors or site-relative paths. */
export function sanitizeHref(raw: unknown): string {
  if (typeof raw !== "string") return "#";
  const url = raw.trim();
  if (!url) return "#";
  if (url.startsWith("#") && /^#[\w-]*$/.test(url)) return url;
  if (/^\/(?!\/)[\w\-./?=&%#]*$/.test(url)) return url;
  if (/^mailto:[^\s<>"']+$/i.test(url) || /^tel:[+\d\s()-]+$/i.test(url)) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    // fall through
  }
  return "#";
}

export function sanitizeMediaSrc(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return isSafeAssetUrl(raw) ? raw.trim() : "";
}

const CLASS_RE = /^[a-zA-Z_][\w-]{0,63}$/;
export function sanitizeClassList(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\s+/) : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === "string" && CLASS_RE.test(item) && !item.startsWith("hs-") && !out.includes(item)) {
      out.push(item);
    }
    if (out.length >= 20) break;
  }
  return out;
}

const CSS_VAR_NAME_RE = /^--(?!hs-)[a-z][a-z0-9-]{0,40}$/;
const CSS_VAR_COUNT_MAX = 40;
/** Custom CSS variables on a node — --name keys only, engine's own --hs-* names blocked. */
export function sanitizeCssVars(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim().toLowerCase();
    if (!CSS_VAR_NAME_RE.test(name)) continue;
    if (typeof value !== "string" || value.length > 300) continue;
    if (!sanitizeCssValue(value)) continue;
    out[name] = value;
    if (Object.keys(out).length >= CSS_VAR_COUNT_MAX) break;
  }
  return out;
}

const ATTR_NAME_RE = /^(data-[a-z][\w-]{0,40}|aria-[a-z]{2,30}|role|title|lang|dir|tabindex)$/;
export function sanitizeAttributes(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim().toLowerCase();
    if (!ATTR_NAME_RE.test(name) || name.startsWith("data-hs")) continue;
    if (typeof value !== "string" && typeof value !== "number") continue;
    out[name] = String(value).slice(0, 300);
    if (Object.keys(out).length >= 20) break;
  }
  return out;
}

export function sanitizeElementId(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const id = raw.trim();
  return /^[a-zA-Z][\w-]{0,63}$/.test(id) ? id : "";
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Parses a block of "prop: value;" declarations (custom element CSS) into a
 * validated declaration map. Unknown properties / unsafe values are dropped and
 * reported.
 */
export function parseDeclarations(raw: string): { styles: Record<string, string>; rejected: string[] } {
  const styles: Record<string, string> = {};
  const rejected: string[] = [];
  const cleaned = raw.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const chunk of cleaned.split(";")) {
    const trimmed = chunk.trim();
    if (!trimmed) continue;
    const idx = trimmed.indexOf(":");
    if (idx <= 0) {
      rejected.push(trimmed);
      continue;
    }
    const prop = sanitizeCssProperty(trimmed.slice(0, idx));
    const value = sanitizeCssValue(trimmed.slice(idx + 1));
    if (!prop || value === null) {
      rejected.push(trimmed);
      continue;
    }
    styles[prop] = value;
  }
  return { styles, rejected };
}

/**
 * Sanitizes page-level custom CSS: strips @import, `</style`, and
 * javascript/expression vectors. Selectors are left as written.
 */
export function sanitizeStylesheet(raw: string): string {
  return raw
    .slice(0, 50_000)
    .replace(/<\/?style/gi, "")
    .replace(/<\/?script/gi, "")
    .replace(/@import[^;]*;?/gi, "")
    .replace(/expression\s*\(/gi, "")
    .replace(/javascript:/gi, "")
    .replace(/behavior\s*:/gi, "")
    .replace(/-moz-binding/gi, "");
}

/** Prevents `</script>` from terminating an inline script block early. */
export function escapeInlineScript(raw: string): string {
  return raw.slice(0, 100_000).replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
}
