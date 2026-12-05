/**
 * Does a piece of generated source look like it stops in the middle?
 *
 * Used for the one place where guessing is safe: a file whose code fence was never closed (the reply ended
 * inside it). Such a file is either complete (the model only forgot the closing fence) or cut off. These checks
 * separate the two without running anything. Dependency-free (shared with the edge functions).
 */

const HTML_LANGS = new Set(["html", "htm"]);
const BRACE_LANGS = new Set([
  "css",
  "scss",
  "less",
  "javascript",
  "js",
  "jsx",
  "typescript",
  "ts",
  "tsx",
  "json",
  "java",
  "c",
  "cpp",
  "csharp",
  "go",
  "rust",
  "php",
  "swift",
  "kotlin",
]);

/** Removes strings, comments and regex-ish noise so brace counting is not fooled by `"{"` or `// }`. */
function stripNoise(source: string, language: string): string {
  let out = source;
  if (language === "css" || language === "scss" || language === "less") {
    out = out.replace(/\/\*[\s\S]*?\*\//g, "");
    out = out.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
    return out;
  }
  out = out.replace(/\/\*[\s\S]*?\*\//g, "");
  out = out.replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
  out = out.replace(/`(?:[^`\\]|\\[\s\S])*`/g, "``");
  out = out.replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');
  return out;
}

function depth(source: string, open: string, close: string): number {
  let count = 0;
  for (const ch of source) {
    if (ch === open) count += 1;
    else if (ch === close) count -= 1;
  }
  return count;
}

/** Rough count of `<script>` / `<style>` blocks that were opened and never closed. */
function unclosedBlock(html: string, tag: "script" | "style"): boolean {
  const opens = (html.match(new RegExp(`<${tag}\\b`, "gi")) ?? []).length;
  const closes = (html.match(new RegExp(`</${tag}\\s*>`, "gi")) ?? []).length;
  return opens > closes;
}

/**
 * True when `content` (a file in `language`) most likely ends before the file is finished.
 * Conservative on purpose: a false "complete" only costs one missed auto-continue, a false "cut off" would throw
 * away a good file, so when in doubt this says false.
 */
export function looksIncompleteCode(content: string, language: string): boolean {
  const text = content.trimEnd();
  if (!text) return false;
  const lang = language.trim().toLowerCase();

  if (HTML_LANGS.has(lang) || /^\s*<!doctype html|^\s*<html[\s>]/i.test(text)) {
    const hasDoc = /<!doctype html|<html[\s>]/i.test(text);
    if (hasDoc && !/<\/html\s*>\s*$/i.test(text)) return true;
    if (unclosedBlock(text, "script") || unclosedBlock(text, "style")) return true;
    return false;
  }

  if (BRACE_LANGS.has(lang)) {
    const clean = stripNoise(text, lang === "scss" || lang === "less" ? "css" : lang);
    if (depth(clean, "{", "}") > 0) return true;
    if (lang !== "css" && lang !== "scss" && lang !== "less" && lang !== "json") {
      if (depth(clean, "(", ")") > 0 || depth(clean, "[", "]") > 0) return true;
    }
    if (lang === "json" && depth(clean, "[", "]") > 0) return true;
    // Ends on an operator or an opening token: the next word was never written.
    if (/[,(\[{=+\-*/&|?:.<]\s*$/.test(clean.trimEnd()) && lang !== "css") return true;
    return false;
  }

  return false;
}

/** How many ``` fences a text contains. Odd means a code block is still open. */
export function countFences(text: string): number {
  return (text.match(/```/g) ?? []).length;
}

export function endsInsideCodeFence(text: string): boolean {
  return countFences(text) % 2 === 1;
}
