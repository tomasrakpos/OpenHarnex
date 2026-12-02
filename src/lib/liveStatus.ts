/**
 * Two-stage live status for streaming replies.
 *
 *   Stage 1 — "thinking": the message was sent but no stream bytes have
 *   arrived yet → a localized «در حال فکر کردن…» / "Thinking…".
 *   Stage 2 — "action": the first stream chunk (text, reasoning, or a status
 *   tag) arrived → the concrete task, resolved in this order:
 *     a) the latest `<status>…</status>` tag the model emitted (hidden from chat),
 *     b) live stream signals (file being written, reasoning keywords),
 *     c) a verb/object extraction from the user's message
 *        («برام لندینگ پیج بساز» → «در حال ساخت لندینگ پیج…»),
 *     d) the curated keyword rules, ending in «در حال آماده‌سازی پاسخ…».
 *
 * Pure and deterministic; no network.
 */

import {
  extractDynamicStreamStatus,
  generateActionStatus,
  stripContextNoise,
  type ActionStatusMode,
} from "@/lib/actionStatus";

type Lang = "en" | "fa";

export type StatusPhase = "idle" | "thinking" | "action";

export const MAX_STATUS_CHARS = 80;

// ---------------------------------------------------------------------------
// <status> tag protocol
// ---------------------------------------------------------------------------

const COMPLETE_TAG_RE = /<status\b[^>]*>([\s\S]*?)<\/status\s*>[ \t]*\n?/gi;
/**
 * Opener whose line has not finished yet (still streaming) or was never
 * closed — including a half-typed closer ("…</sta") at the end of the line.
 */
const OPEN_TAG_RE = /<status\b[^>]*>([^\n<]*)(<(?:\/(?:s(?:t(?:a(?:t(?:u(?:s)?)?)?)?)?)?\s*)?)?(\n|$)/i;
/** A tag opener being typed at the very end of the stream: "<", "<st", "<status". */
const TRAILING_OPENER_RE = /<(?:s(?:t(?:a(?:t(?:u(?:s)?)?)?)?)?)?$/i;

export interface StatusTagParse {
  /** Content with every status tag (complete, unclosed, or half-typed) removed. */
  text: string;
  /** Latest status the model announced, sanitized; null when none. */
  status: string | null;
}

/** Normalizes a model-provided status into a short single line. */
export function sanitizeStatus(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let s = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/[`*_#>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^["'«»]+|["'«»]+$/g, "").trim();
  if (s.length < 2) return null;
  if (s.length > MAX_STATUS_CHARS) s = `${s.slice(0, MAX_STATUS_CHARS - 1).trimEnd()}…`;
  return s;
}

function parseProse(segment: string, isTail: boolean, streaming: boolean): { text: string; status: string | null } {
  let status: string | null = null;
  let text = segment.replace(COMPLETE_TAG_RE, (_m, inner: string) => {
    status = sanitizeStatus(inner) ?? status;
    return "";
  });
  // Unclosed opener: hide it. If its line already ended (or the stream is
  // over), the line is the status; otherwise the model is still typing it.
  for (let guard = 0; guard < 4; guard += 1) {
    const m = OPEN_TAG_RE.exec(text);
    if (!m) break;
    const lineEnded = m[3] === "\n";
    if (lineEnded || !streaming || !isTail) status = sanitizeStatus(m[1]) ?? status;
    text = text.slice(0, m.index) + text.slice(m.index + m[0].length);
  }
  if (isTail && streaming) text = text.replace(TRAILING_OPENER_RE, "");
  return { text, status };
}

/**
 * Extracts `<status>` tags from model output and removes them from the text.
 * Tags inside fenced code blocks are left untouched (they may be real markup).
 */
export function parseStatusTags(raw: string, opts: { streaming?: boolean } = {}): StatusTagParse {
  if (!raw || !/<s/i.test(raw) && !(opts.streaming && raw.endsWith("<"))) return { text: raw ?? "", status: null };
  const streaming = !!opts.streaming;
  const parts = raw.split("```");
  let status: string | null = null;
  let removedAtStart = false;
  for (let i = 0; i < parts.length; i += 2) {
    const isTail = i === parts.length - 1;
    const before = parts[i]!;
    const parsed = parseProse(before, isTail, streaming);
    if (i === 0 && parsed.text !== before && /^\s*<status\b/i.test(before)) removedAtStart = true;
    parts[i] = parsed.text;
    if (parsed.status) status = parsed.status;
  }
  let text = parts.join("```");
  if (removedAtStart) text = text.replace(/^\s+/, "");
  return { text, status };
}

/** Text with status tags removed (convenience for display/persistence). */
export function stripStatusTags(raw: string, opts: { streaming?: boolean } = {}): string {
  return parseStatusTags(raw, opts).text;
}

// ---------------------------------------------------------------------------
// Phase
// ---------------------------------------------------------------------------

export function getStatusPhase(input: {
  isStreaming: boolean;
  content?: string | null;
  reasoning?: string | null;
  liveStatus?: string | null;
}): StatusPhase {
  if (!input.isStreaming) return "idle";
  const started = !!(input.content && input.content.length) || !!input.reasoning?.trim() || !!input.liveStatus?.trim();
  return started ? "action" : "thinking";
}

// ---------------------------------------------------------------------------
// Verb / object task extraction (fallback when the model sent no tag)
// ---------------------------------------------------------------------------

const FA_VERBS: { re: RegExp; gerund: string }[] = [
  { re: /(?:بسازی[دن]?|بسازید|بسازین|بسازش|بساز)(?=$|[\s.!؟?،,])/, gerund: "ساخت" },
  { re: /طراحی\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "طراحی" },
  { re: /پیاده[\s\u200c]*سازی\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "پیاده‌سازی" },
  { re: /(?:کد\s*(?:بزن|بنویس)|بنویسی[دن]?|بنویس)(?=$|[\s.!؟?،,])/, gerund: "نوشتن" },
  { re: /اضافه\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "افزودن" },
  { re: /ایجاد\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "ایجاد" },
  { re: /(?:رفع|حل|فیکس)\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "رفع" },
  { re: /درست\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "ساخت" },
  { re: /بهینه(?:[\s\u200c]*سازی)?\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "بهینه‌سازی" },
  { re: /ترجمه\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "ترجمهٔ" },
  { re: /خلاصه\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "خلاصه‌سازی" },
  { re: /توضیح\s*(?:بده|بدی|بدید|بدین)(?=$|[\s.!؟?،,])/, gerund: "توضیح" },
  { re: /(?:تحلیل|بررسی)\s*(?:ب?کن(?:ی|ید|ین)?)(?=$|[\s.!؟?،,])/, gerund: "بررسی" },
];

const FA_FILLERS =
  /^(?:لطفا|لطفاً|میشه|می‌شه|می\s*شه|می‌تونی|میتونی|می\s*تونی|می‌خوام|میخوام|می‌خواهم|میخواهم|می\s*خوام|برام|برامون|واسم|واسمون|برای\s*من|برای\s*ما|یه|یک|یک\s*عدد|یه\s*دونه|حالا|الان|خب|خوب|سلام|هی|داداش|رفیق|اول|بعد|همچنین|و)\s+/;
const FA_INLINE_NOISE = /\s+(?:برام|برامون|واسم|واسمون|برای\s*من|برای\s*ما|لطفا|لطفاً)(?=\s|$)/g;
const FA_PREPOSITIONS = /^(?:با|که|برای|در|به|از|تا|مثل|شبیه)$/;
const FA_FIX_HINT = /(مشکل|باگ|خطا|ارور|اشکال)/;

const EN_VERBS: Record<string, string> = {
  build: "Building",
  create: "Creating",
  make: "Making",
  design: "Designing",
  write: "Writing",
  code: "Coding",
  implement: "Implementing",
  add: "Adding",
  fix: "Fixing",
  debug: "Debugging",
  refactor: "Refactoring",
  optimize: "Optimizing",
  optimise: "Optimizing",
  translate: "Translating",
  summarize: "Summarizing",
  summarise: "Summarizing",
  explain: "Explaining",
  generate: "Generating",
};
const EN_VERB_RE = new RegExp(`\\b(${Object.keys(EN_VERBS).join("|")})\\b\\s+(?:me\\s+|us\\s+)?(.+)`, "i");
const EN_STOP_RE = /\s(?:with|for|that|which|using|so|where|where|to\s+make|and\s+then|then|in\s+(?:react|html|css|js|javascript|typescript|python|vue|tailwind))\b|[,.;:!?\n(]/i;
const EN_LEADING_RE = /^(?:please\s+|a\s+|an\s+|the\s+|my\s+|our\s+|some\s+|new\s+)+/i;

const MAX_OBJECT_WORDS = 5;
const MAX_OBJECT_CHARS = 42;

function clampWords(words: string[]): string {
  let out = words.slice(0, MAX_OBJECT_WORDS).join(" ");
  if (out.length > MAX_OBJECT_CHARS) out = out.slice(0, MAX_OBJECT_CHARS).replace(/\s+\S*$/, "");
  return out.trim();
}

function deriveFa(text: string): string | null {
  for (const { re, gerund } of FA_VERBS) {
    const m = re.exec(text);
    if (!m) continue;
    // Clause that ends at the verb.
    let clause = text.slice(0, m.index);
    const cut = Math.max(clause.lastIndexOf("،"), clause.lastIndexOf(","), clause.lastIndexOf("."), clause.lastIndexOf("؟"), clause.lastIndexOf("?"), clause.lastIndexOf("!"), clause.lastIndexOf("\n"));
    if (cut >= 0) clause = clause.slice(cut + 1);
    clause = ` ${clause.replace(/\s+/g, " ").trim()}`.replace(FA_INLINE_NOISE, "").trim();
    for (let i = 0; i < 6; i += 1) {
      const next = clause.replace(FA_FILLERS, "");
      if (next === clause) break;
      clause = next;
    }
    clause = clause.replace(/\s*(?:را|رو|ُ)$/, "").trim();
    if (!clause) return null;
    let words = clause.split(" ");
    if (words.length > 3) {
      const p = words.findIndex((w, i) => i > 0 && FA_PREPOSITIONS.test(w));
      if (p > 0) words = words.slice(0, p);
    }
    const object = clampWords(words);
    if (!object || /^(?:اینو|این|اون|آن|همین|اینا|اینها)$/.test(object)) return null;
    const g = gerund === "ساخت" && FA_FIX_HINT.test(object) && /درست/.test(m[0]) ? "رفع" : gerund;
    return `در حال ${g} ${object}…`;
  }
  return null;
}

function deriveEn(text: string): string | null {
  const m = EN_VERB_RE.exec(text);
  if (!m) return null;
  const gerund = EN_VERBS[m[1]!.toLowerCase()]!;
  let rest = m[2]!;
  const stop = EN_STOP_RE.exec(rest);
  if (stop) rest = rest.slice(0, stop.index);
  const article = /^(a|an|the)\s/i.exec(rest.replace(/^please\s+/i, ""))?.[1]?.toLowerCase();
  rest = rest.replace(EN_LEADING_RE, "").replace(/\s+/g, " ").trim();
  if (!rest || /^(it|this|that|them|these|those)$/i.test(rest)) return null;
  const object = clampWords(rest.split(" "));
  if (!object) return null;
  return `${gerund} ${article ? `${article} ` : ""}${object}…`;
}

/**
 * Light verb/object extraction from the user's message.
 * «برام لندینگ پیج بساز» → «در حال ساخت لندینگ پیج…»;
 * "build me a landing page with pricing" → "Building a landing page…".
 * Returns null when no clear task verb is present.
 */
export function deriveTaskStatus(prompt: string): string | null {
  const text = stripContextNoise(prompt ?? "");
  if (!text) return null;
  return /[\u0600-\u06FF]/.test(text) ? deriveFa(text) : deriveEn(text);
}

// ---------------------------------------------------------------------------
// Resolver
// ---------------------------------------------------------------------------

export function thinkingLabel(lang: Lang): string {
  return lang === "fa" ? "در حال فکر کردن…" : "Thinking…";
}

export function resolveLiveStatus(input: {
  phase: StatusPhase;
  userPrompt: string;
  lang: Lang;
  mode?: ActionStatusMode;
  liveStatus?: string | null;
  reasoning?: string;
  streamText?: string;
}): string {
  if (input.phase === "thinking") return thinkingLabel(input.lang);
  const tagged = sanitizeStatus(input.liveStatus);
  if (tagged) return tagged;
  const fallback = deriveTaskStatus(input.userPrompt) ?? undefined;
  if (input.reasoning || input.streamText) {
    return extractDynamicStreamStatus({
      userPrompt: input.userPrompt,
      reasoning: input.reasoning,
      streamText: input.streamText,
      lang: input.lang,
      mode: input.mode ?? "chat",
      fallback,
    });
  }
  return fallback ?? generateActionStatus(input.userPrompt, input.lang, input.mode ?? "chat");
}
