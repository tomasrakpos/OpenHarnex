// Shared logic codefiles; change this helper here and update callers if its contract changes.
import { looksIncompleteCode } from "@/lib/codeCompleteness";
import type { VirtualFile } from "@/lib/types";

export interface CodeBlock {
  language: string;
  filename?: string;
  content: string;
}

const FENCE = /```([^\n`]*)\n([\s\S]*?)```/g;

const LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "jsx",
  ts: "typescript",
  tsx: "tsx",
  py: "python",
  rb: "ruby",
  rs: "rust",
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  yml: "yaml",
  md: "markdown",
  c: "c",
  h: "c",
  cpp: "cpp",
  "c++": "cpp",
  hpp: "cpp",
  cs: "csharp",
  go: "go",
  java: "java",
  php: "php",
  sql: "sql",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  json: "json",
  txt: "text",
  text: "text",
  plaintext: "text",
};

export function languageFromExtension(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return LANGUAGE_ALIASES[ext] ?? ext ?? "text";
}

function filenameFromInfo(info: string): { language?: string; filename?: string } {
  const tokens = info.trim().split(/\s+/).filter(Boolean);
  let filename: string | undefined;
  let language: string | undefined;
  for (const token of tokens) {
    if (/[./]/.test(token) && !/^https?:/i.test(token) && /\.[a-z0-9]{1,8}$/i.test(token)) {
      filename = token.replace(/^["'`]|["'`]$/g, "");
    } else if (!language) {
      language = token.toLowerCase();
    }
  }
  return { language, filename };
}

function filenameFromComment(content: string): string | undefined {
  const firstLines = content.split("\n").slice(0, 2).join("\n");
  const html = /<!--\s*(?:file(?:name)?\s*[:=]\s*)?([\w./@-]+\.[a-z0-9]{1,8})\s*-->/i.exec(firstLines);
  if (html?.[1]) return html[1];
  const line = /^\s*(?:\/\/|#|--|;|\/\*)\s*(?:file(?:name)?\s*[:=]\s*)?([\w./@-]+\.[a-z0-9]{1,8})\s*(?:\*\/)?\s*$/im.exec(
    firstLines,
  );
  return line?.[1];
}

export function extractCodeBlocks(markdown: string): CodeBlock[] {
  const blocks: CodeBlock[] = [];
  FENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCE.exec(markdown)) !== null) {
    const info = match[1] ?? "";
    const content = match[2] ?? "";
    const parsed = filenameFromInfo(info);
    const filename = parsed.filename ?? filenameFromComment(content);
    const language = parsed.language ?? (filename ? languageFromExtension(filename) : "text");
    blocks.push({ language: LANGUAGE_ALIASES[language] ?? language, filename, content });
  }
  return blocks;
}

const DEFAULT_NAMES: Record<string, string> = {
  html: "index.html",
  css: "styles.css",
  javascript: "script.js",
  jsx: "App.jsx",
  tsx: "App.tsx",
  typescript: "index.ts",
  json: "data.json",
  python: "main.py",
  bash: "script.sh",
  sql: "query.sql",
  markdown: "README.md",
  text: "notes.txt",
};

export interface ArtifactBuildStep {
  id: string;
  label: string;
  status: "done" | "active" | "pending";
}

export interface StreamingProjectExtraction {
  files: VirtualFile[];
  /** Non-null when the model is mid-stream inside an unclosed code fence. */
  inProgressFile: string | null;
}

export interface ChatArtifactSplit {
  /** Clean prose appearing before the project plan/code (never raw code or <plan> tags). */
  beforeText: string;
  /** Clean prose appearing after the project code blocks (never raw code). */
  afterText: string;
  /** Extracted project files (including any currently streaming open fence). */
  files: VirtualFile[];
  /** True when code or plan is actively streaming. */
  isBuilding: boolean;
  /** Whether a <plan> block or code fence (open or closed) has started in this message. */
  hasCode: boolean;
  /** Display title extracted from HTML <title> or primary filename. */
  title: string;
  /** Live total line count across extracted files. */
  totalLines: number;
  /** Live human-readable build steps (pending → active → done). */
  steps: ArtifactBuildStep[];
  /** Count of completed tasks. */
  completedSteps: number;
}

/**
 * B4 (file-sprawl root fix): a repeated path inside one reply is the model
 * re-emitting the SAME file, not a request for a sibling. The newest non-empty
 * content wins; unnamed CSS fragments are additive and concatenate. Empty
 * blocks never create or wipe a file. `-N` role duplicates (`styles-2.css`)
 * collapse onto their existing base file (`styles.css`).
 */
const ROLE_DUPLICATE_RE = /^(.*)-\d+(\.[A-Za-z0-9]+)$/;

/** Redirects `base-N.ext` onto `base.ext` when that base exists in the project. */
export function redirectRoleDuplicatePath(path: string, existingPaths: ReadonlySet<string>): string {
  const match = ROLE_DUPLICATE_RE.exec(path);
  if (!match) return path;
  const base = `${match[1]}${match[2]}`;
  return existingPaths.has(base) ? base : path;
}

function blocksToVirtualFiles(blocks: CodeBlock[]): VirtualFile[] {
  const byPath = new Map<string, VirtualFile>();
  blocks.forEach((block, index) => {
    // A fence with no language info (or `text`) that is plainly an HTML document
    // is HTML — the preview must be able to mount it as index.html.
    const htmlish = block.language === "text" && /<!doctype html|<html[\s>]/i.test(block.content);
    const effective = htmlish ? { ...block, language: "html" } : block;
    const path = (effective.filename ?? DEFAULT_NAMES[effective.language] ?? `snippet-${index + 1}.txt`).replace(/^\.?\//, "");
    // An empty emission is never a file: it must not create one or wipe a good one.
    if (!effective.content.trim()) return;
    const existing = byPath.get(path);
    if (existing) {
      // Unnamed CSS fragments are additive (the model split one stylesheet
      // across fences); everything else is a full replacement of the same file.
      const additive = !effective.filename && effective.language === "css";
      existing.content = additive ? `${existing.content}\n${effective.content}` : effective.content;
      return;
    }
    byPath.set(path, { path, language: effective.language, content: effective.content });
  });
  // Collapse model-emitted `-N` siblings onto their base file (newest wins).
  const ordered = [...byPath.values()];
  const paths = new Set(byPath.keys());
  const files: VirtualFile[] = [];
  const indexByPath = new Map<string, number>();
  for (const file of ordered) {
    const target = redirectRoleDuplicatePath(file.path, paths);
    if (target !== file.path && byPath.has(target)) {
      const baseIdx = indexByPath.get(target);
      // Only a LATER `-N` emission replaces the base; when the base comes
      // later it is itself the newest content and wins on its own turn.
      if (baseIdx !== undefined) {
        files[baseIdx] = { ...files[baseIdx]!, content: file.content };
      }
      continue;
    }
    indexByPath.set(file.path, files.length);
    files.push(file);
  }
  return files;
}

/**
 * Salvages a raw HTML document that the model emitted WITHOUT fences:
 * from the first `<!doctype html`/`<html` to the last `</html>` (or end of
 * the message when the reply was truncated). Returns null when no document
 * marker exists.
 */
function extractRawHtmlDocument(markdown: string): string | null {
  const lower = markdown.toLowerCase();
  const doctype = lower.indexOf("<!doctype html");
  const htmlTag = lower.indexOf("<html");
  let start = -1;
  if (doctype >= 0 && (htmlTag < 0 || doctype <= htmlTag)) start = doctype;
  else if (htmlTag >= 0) start = htmlTag;
  if (start < 0) return null;
  const end = lower.lastIndexOf("</html>");
  const doc = end > start ? markdown.slice(start, end + 7) : markdown.slice(start);
  return doc.trim().length >= 80 ? doc : null;
}

const HTML_DOCUMENT_RE = /<!doctype html|<html[\s>]|<head[\s>]|<body[\s>]/i;
const NAMED_WEB_FILE_RE = /```[a-z0-9_+-]*[ \t]+[^\n`]*?[\w./-]+\.(?:html?|jsx|tsx|vue|svelte)\b/i;

/**
 * True when an assistant reply is building a runnable WEB project (website,
 * app, game) rather than answering with an illustrative snippet. Used to keep
 * project code out of the chat bubble even when the backend intent check was
 * unavailable. Deliberately strict: a lone `<button>` / Python / SQL snippet
 * in an ordinary answer stays a normal code block.
 */
export function looksLikeWebProject(markdown: string): boolean {
  if (!markdown || (!markdown.includes("<") && !markdown.includes("```"))) return false;
  if (/<plan>/i.test(markdown)) return true;
  if (NAMED_WEB_FILE_RE.test(markdown)) return true;
  const { files } = extractStreamingProjectFiles(markdown);
  if (files.some((f) => (f.language === "html" || /\.html?$/i.test(f.path)) && HTML_DOCUMENT_RE.test(f.content))) {
    return true;
  }
  const langs = new Set(files.map((f) => f.language));
  if (langs.has("html") && (langs.has("css") || langs.has("javascript"))) return true;
  return files.length === 0 && extractRawHtmlDocument(markdown) !== null;
}

function isHtmlFile(file: VirtualFile): boolean {
  return file.language === "html" || /\.html?$/i.test(file.path);
}

function basename(path: string): string {
  return path.split("/").pop() ?? path;
}

/**
 * Applies one assistant turn's files on top of the current project (newest
 * wins per path) so an incremental edit that only returns the changed files
 * (e.g. just `styles.css`) never drops the rest of the project. Previous file
 * order is kept (the entry file stays first) and brand-new files are appended.
 *
 * A turn that ships a complete HTML page starts a fresh page project: earlier
 * files survive only when that page still references them (stylesheets,
 * scripts, linked pages), so switching to an unrelated project leaves no
 * stale entry files behind.
 */
export function mergeProjectFileVersions(previous: readonly VirtualFile[], next: readonly VirtualFile[]): VirtualFile[] {
  // B4: normalize the incoming turn before merging — empty emissions never
  // wipe a good file, and a model-emitted `styles-N.css` updates the existing
  // `styles.css` instead of accumulating siblings.
  const existingPaths = new Set([...previous.map((f) => f.path), ...next.map((f) => f.path)]);
  const normalizedByPath = new Map<string, VirtualFile>();
  for (const file of next) {
    if (!file.content.trim()) continue;
    const path = redirectRoleDuplicatePath(file.path, existingPaths);
    // A file the reply was cut off in must not replace a complete earlier version of itself: that is how a
    // working page turned into a blank one. Without an earlier version it is all there is, so it is kept (flagged).
    if (file.partial && previous.some((old) => old.path === path && !old.partial)) continue;
    normalizedByPath.set(path, { ...file, path });
  }
  const normalized = [...normalizedByPath.values()];
  if (normalized.length === 0) return [...previous];
  if (previous.length === 0) return normalized;
  const nextByPath = new Map(normalized.map((f) => [f.path, f] as const));
  const completePage = normalized.some((f) => isHtmlFile(f) && HTML_DOCUMENT_RE.test(f.content));
  const pageSource = completePage ? normalized.filter(isHtmlFile).map((f) => f.content).join("\n") : "";
  const base = completePage
    ? previous.filter((f) => nextByPath.has(f.path) || pageSource.includes(basename(f.path)))
    : previous;
  const seen = new Set(base.map((f) => f.path));
  return [...base.map((f) => nextByPath.get(f.path) ?? f), ...normalized.filter((f) => !seen.has(f.path))];
}

export function extractProjectFiles(markdown: string): VirtualFile[] {
  // A reply that was truncated mid-build (e.g. output token limit) ends inside
  // an unterminated fence: salvage the in-progress file so the preview still
  // mounts the latest project state instead of showing "nothing to preview".
  const { files, inProgressFile } = extractStreamingProjectFiles(markdown);
  if (files.length > 0) {
    if (!inProgressFile) return files;
    // The reply ended inside this file's fence: flag it when it really looks unfinished (not just a forgotten ```).
    return files.map((file) =>
      file.path === inProgressFile && looksIncompleteCode(file.content, file.language) ? { ...file, partial: true } : file,
    );
  }
  // The model emitted a bare HTML document without any fences at all.
  const raw = extractRawHtmlDocument(markdown);
  return raw ? [{ path: "index.html", language: "html", content: raw }] : [];
}

/**
 * Streaming-aware project file extractor.
 * Parses all completed fenced blocks PLUS a currently open trailing fence
 * (e.g. ```html index.html\n<!doctype... without closing ``` yet) so the
 * preview workspace and files tab update live while the model is streaming.
 */
export function extractStreamingProjectFiles(markdown: string): StreamingProjectExtraction {
  const blocks: CodeBlock[] = [];
  let cursor = 0;
  FENCE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = FENCE.exec(markdown)) !== null) {
    const info = match[1] ?? "";
    const content = match[2] ?? "";
    const parsed = filenameFromInfo(info);
    const filename = parsed.filename ?? filenameFromComment(content);
    const language = parsed.language ?? (filename ? languageFromExtension(filename) : "text");
    blocks.push({ language: LANGUAGE_ALIASES[language] ?? language, filename, content });
    cursor = match.index + match[0].length;
  }

  let inProgressFile: string | null = null;
  const tail = markdown.slice(cursor);
  const openFence = /```([^\n`]*)(?:\n([\s\S]*))?$/.exec(tail);
  if (openFence) {
    const info = openFence[1] ?? "";
    const content = openFence[2] ?? "";
    const parsed = filenameFromInfo(info);
    const filename = parsed.filename ?? filenameFromComment(content);
    const language = parsed.language ?? (filename ? languageFromExtension(filename) : "text");
    const normLang = LANGUAGE_ALIASES[language] ?? language;
    const block: CodeBlock = { language: normLang, filename, content };
    blocks.push(block);
    inProgressFile = (block.filename ?? DEFAULT_NAMES[block.language] ?? `snippet-${blocks.length}.txt`).replace(
      /^\.?\//,
      "",
    );
  }

  return { files: blocksToVirtualFiles(blocks), inProgressFile };
}

/**
 * Extracts explicit `@step:` task markers in ANY programming language's native
 * comment syntax:
 * - HTML/XML:  `<!-- @step: ... -->`
 * - CSS/C:     `/* @step: ... *\/`
 * - JS/TS/Go/Rust/Java/C++/Swift/PHP: `// @step: ...`
 * - Python/Ruby/Bash/YAML/R:          `# @step: ...`
 * - SQL/Lua/Haskell:                  `-- @step: ...`
 */
function extractExplicitSteps(content: string): string[] {
  const steps: string[] = [];
  const regex =
    /(?:<!--\s*@step:\s*([^>]*?)\s*-->|\/\*\s*@step:\s*([^*]*?)\s*\*\/|(?:^|\n)\s*(?:\/\/|#|--)\s*@step:\s*([^\n]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null) {
    const label = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (label && !steps.includes(label)) steps.push(label);
  }
  return steps;
}

/**
 * Extracts planned tasks from `<plan>...</plan>` (both complete and currently
 * streaming open `<plan>` blocks) and returns the cleaned prose without tags.
 */
function extractPlanBlock(
  prose: string,
  isStreaming: boolean,
): { cleaned: string; plannedTasks: string[]; hasPlan: boolean; planClosed: boolean } {
  const openMatch = /<plan\b[^>]*>/i.exec(prose);
  if (!openMatch) {
    // Prevent partial `<p`, `<pl`, `<pla`, `<plan` from flickering at stream tail.
    const cleaned = isStreaming
      ? prose.replace(/<\/?p(?:l(?:a(?:n)?)?)?$/i, "").replace(/`{1,2}$/, "").trimEnd()
      : prose.trim();
    return { cleaned, plannedTasks: [], hasPlan: false, planClosed: false };
  }

  const startIdx = openMatch.index;
  const bodyStart = startIdx + openMatch[0].length;
  const rest = prose.slice(bodyStart);
  const closeMatch = /<\/plan\s*>/i.exec(rest);
  const planClosed = Boolean(closeMatch);
  const planBody = closeMatch ? rest.slice(0, closeMatch.index) : rest;
  const afterPlan = closeMatch ? rest.slice(closeMatch.index + closeMatch[0].length) : "";

  const lines = planBody.split(/\r?\n/);
  const plannedTasks: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i] ?? "";
    // Skip a half-streamed last line if the <plan> tag isn't closed yet and has < 3 chars.
    const cleanedLine = rawLine
      .replace(/^\s*(?:[-*•+]|\d+[.)]|\[\s*[xX ]?\s*\])\s*/, "")
      .replace(/<\/?p(?:l(?:a(?:n)?)?)?$/i, "")
      .trim();
    if (!cleanedLine) continue;
    if (!planClosed && isStreaming && i === lines.length - 1 && cleanedLine.length < 3) continue;
    if (!plannedTasks.includes(cleanedLine)) plannedTasks.push(cleanedLine);
  }

  const beforePlan = prose.slice(0, startIdx).trim();
  const trailingProse = afterPlan
    .replace(isStreaming ? /`{1,2}$/ : /$^/, "")
    .trim();
  const cleaned = [beforePlan, trailingProse].filter(Boolean).join("\n\n").trim();

  return { cleaned, plannedTasks, hasPlan: true, planClosed };
}

function normalizeStepKey(label: string): string {
  return label
    .toLowerCase()
    .replace(/[`'"()[\]{}.,:;!?،؛\-–—_/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function deriveBuildSteps(
  plannedTasks: string[],
  files: VirtualFile[],
  inProgressFile: string | null,
  isBuilding: boolean,
  hasCode: boolean,
  lang: "en" | "fa",
): ArtifactBuildStep[] {
  const combined = files.map((f) => f.content).join("\n");
  const explicit = extractExplicitSteps(combined);

  // Case 1: Model provided a dynamic `<plan>...</plan>` tailored to the user's request.
  if (plannedTasks.length > 0) {
    if (!isBuilding) {
      // Finished building: mark all planned tasks (+ any extra executed steps) done.
      const seen = new Set(plannedTasks.map(normalizeStepKey));
      const all = [...plannedTasks];
      for (const step of explicit) {
        const key = normalizeStepKey(step);
        if (!seen.has(key)) {
          seen.add(key);
          all.push(step);
        }
      }
      return all.map((label, idx) => ({
        id: `plan-${idx}`,
        label,
        status: "done",
      }));
    }

    // Streaming live: figure out which planned task is currently active!
    let activeIdx = -1;
    if (explicit.length > 0) {
      const latestStep = explicit[explicit.length - 1] ?? "";
      const latestKey = normalizeStepKey(latestStep);
      const exactMatch = plannedTasks.findIndex((task) => {
        const taskKey = normalizeStepKey(task);
        return (
          taskKey === latestKey ||
          (taskKey.length > 4 && latestKey.includes(taskKey)) ||
          (latestKey.length > 4 && taskKey.includes(latestKey))
        );
      });
      activeIdx =
        exactMatch >= 0
          ? exactMatch
          : Math.min(plannedTasks.length - 1, explicit.length - 1);
    } else if (hasCode) {
      activeIdx = 0;
    }

    const steps: ArtifactBuildStep[] = plannedTasks.map((label, idx) => {
      if (activeIdx === -1) {
        // Still streaming the `<plan>` list itself before code begins.
        return {
          id: `plan-${idx}`,
          label,
          status: idx === plannedTasks.length - 1 ? "active" : "pending",
        };
      }
      if (idx < activeIdx) return { id: `plan-${idx}`, label, status: "done" };
      if (idx === activeIdx) return { id: `plan-${idx}`, label, status: "active" };
      return { id: `plan-${idx}`, label, status: "pending" };
    });

    // If the model emitted an extra step beyond its original plan, surface it cleanly.
    const plannedKeys = new Set(plannedTasks.map(normalizeStepKey));
    explicit.forEach((step, idx) => {
      const key = normalizeStepKey(step);
      const matchesAny =
        plannedKeys.has(key) ||
        plannedTasks.some((t) => {
          const tk = normalizeStepKey(t);
          return (tk.length > 4 && key.includes(tk)) || (key.length > 4 && tk.includes(key));
        });
      if (!matchesAny && explicit.length > plannedTasks.length) {
        steps.push({
          id: `extra-${idx}`,
          label: step,
          status: idx === explicit.length - 1 ? "active" : "done",
        });
      }
    });

    return steps;
  }

  // Case 2: Model emitted `@step:` markers directly inside the code without `<plan>`.
  if (explicit.length > 0) {
    return explicit.map((label, idx) => ({
      id: `step-${idx}`,
      label,
      status: isBuilding && idx === explicit.length - 1 ? "active" : "done",
    }));
  }

  // Case 3: Graceful fallback for any model that writes plain code without markers.
  const rawSteps: string[] = [];
  const isFa = lang === "fa";

  if (files.length === 0) {
    rawSteps.push(isFa ? "برنامه‌ریزی ساختار و اجزای پروژه" : "Planning layout and components");
  } else {
    for (const file of files) {
      const lower = file.content.toLowerCase();
      if (file.language === "html" || file.path.endsWith(".html")) {
        rawSteps.push(isFa ? `ساخت ساختار اصلی صفحه (${file.path})` : `Creating page structure (${file.path})`);
        if (lower.includes("<style")) {
          rawSteps.push(isFa ? "طراحی استایل، رنگ‌ها و چیدمان ریسپانسیو" : "Styling layout, theme, and responsive UI");
        }
        if (lower.includes("<body")) {
          rawSteps.push(isFa ? "پیاده‌سازی اجزای رابط کاربری" : "Building interactive UI elements");
        }
        if (lower.includes("<script")) {
          rawSteps.push(isFa ? "افزودن منطق و تعامل‌های صفحه" : "Adding interactive logic and handlers");
        }
      } else if (file.language === "css" || file.path.endsWith(".css")) {
        rawSteps.push(isFa ? `تنظیم استایل‌ها (${file.path})` : `Writing styles (${file.path})`);
      } else {
        rawSteps.push(isFa ? `ساخت فایل ${file.path}` : `Writing ${file.path}`);
      }
    }
  }

  const unique = Array.from(new Set(rawSteps));
  return unique.map((label, idx) => ({
    id: `auto-${idx}`,
    label,
    status: (isBuilding || Boolean(inProgressFile)) && idx === unique.length - 1 ? "active" : "done",
  }));
}

function extractArtifactTitle(files: VirtualFile[], lang: "en" | "fa"): string {
  for (const file of files) {
    if (file.language === "html" || file.path.endsWith(".html")) {
      const match = /<title[^>]*>([^<]+)<\/title>/i.exec(file.content);
      const raw = match?.[1]?.trim();
      if (raw) return raw;
    }
  }
  if (files[0]?.path) return files[0].path;
  return lang === "fa" ? "پیش‌نمایش پروژه" : "Project Preview";
}

/**
 * Splits a project-building assistant reply into clean conversational prose
 * (before & after) and structured workspace artifact data so raw code fences
 * and `<plan>` tags never pollute the chat stream.
 */
export function splitChatAndArtifact(
  markdown: string,
  isStreaming: boolean,
  lang: "en" | "fa" = "en",
): ChatArtifactSplit {
  const { files, inProgressFile } = extractStreamingProjectFiles(markdown);

  // Locate first fence start and last closed fence end.
  const firstFenceIdx = markdown.indexOf("```");
  const hasFence = firstFenceIdx !== -1;

  const rawBefore = hasFence ? markdown.slice(0, firstFenceIdx) : markdown;
  const { cleaned: beforeText, plannedTasks, hasPlan } = extractPlanBlock(rawBefore, isStreaming);

  let afterText = "";
  if (hasFence && !inProgressFile) {
    FENCE.lastIndex = 0;
    let lastEnd = firstFenceIdx;
    let match: RegExpExecArray | null;
    while ((match = FENCE.exec(markdown)) !== null) {
      lastEnd = match.index + match[0].length;
    }
    afterText = markdown.slice(lastEnd).trim();
  }

  const hasCode = hasFence || hasPlan;
  const totalLines = files.reduce(
    (sum, f) => sum + (f.content ? f.content.split("\n").length : 0),
    0,
  );
  const isBuilding =
    isStreaming && (Boolean(inProgressFile) || !hasFence || files.length === 0 || !afterText);
  const title = extractArtifactTitle(files, lang);
  const steps = deriveBuildSteps(plannedTasks, files, inProgressFile, isBuilding, hasFence, lang);
  const completedSteps = steps.filter((s) => s.status === "done").length;

  return {
    beforeText,
    afterText,
    files,
    isBuilding,
    hasCode,
    title,
    totalLines,
    steps,
    completedSteps,
  };
}

export function fileTree(files: VirtualFile[]): { name: string; path: string; children: TreeNode[]; file?: VirtualFile }[] {
  interface MutableNode {
    name: string;
    path: string;
    children: Map<string, MutableNode>;
    file?: VirtualFile;
  }
  const root = new Map<string, MutableNode>();
  for (const file of files) {
    const parts = file.path.split("/").filter(Boolean);
    let level = root;
    let acc = "";
    parts.forEach((part, index) => {
      acc = acc ? `${acc}/${part}` : part;
      const isLeaf = index === parts.length - 1;
      let node = level.get(part);
      if (!node) {
        node = { name: part, path: acc, children: new Map() };
        level.set(part, node);
      }
      if (isLeaf) node.file = file;
      level = node.children;
    });
  }
  const convert = (map: Map<string, MutableNode>): TreeNode[] =>
    [...map.values()]
      .sort((a, b) => (a.file ? 1 : 0) - (b.file ? 1 : 0) || a.name.localeCompare(b.name))
      .map((node) => ({
        name: node.name,
        path: node.path,
        children: convert(node.children),
        file: node.file,
      }));
  return convert(root);
}

export interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  file?: VirtualFile;
}
