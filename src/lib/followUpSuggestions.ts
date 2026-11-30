// Suggested follow-up actions ("Lovable-style" UX).
//
// The skill-injected system prompt instructs the model to end code/design
// replies with a machine-readable footer:
//
//   <openbeni-suggestions>["Add mobile drawer","Debounce search","..."]</openbeni-suggestions>
//
// The footer is never meant for human eyes: this module extracts the raw JSON
// array, sanitizes it (max 3 short strings), and returns the message content
// with the footer removed — including a trailing *partial* footer while the
// stream is still in flight, so users never see the raw tag.

import { sanitizeScratchpadLeakage } from "@/lib/streamSanitizer";

const COMPLETE_TAG_RE =
  /<openbeni-suggestions\b[^>]*>([\s\S]*?)<\/openbeni-suggestions\s*>/gi;
const PARTIAL_TRAILING_TAG_RE = /<openbeni-suggestions\b[\s\S]*$/i;

const MAX_SUGGESTIONS = 3;
const MAX_SUGGESTION_LENGTH = 140;

export interface FollowUpSuggestionsResult {
  /** Message content with the footer (complete or in-flight partial) removed. */
  text: string;
  /** Up to 3 sanitized, de-duplicated suggestions (empty when absent/malformed). */
  suggestions: string[];
}

function sanitizeItem(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let value = raw.replace(/\s+/g, " ").trim();
  // Strip leading bullets/numbering the model may add despite instructions.
  value = value.replace(/^(?:[-*•–]|\d{1,2}[.)])\s+/, "").trim();
  // Collapse accidental wrapping quotes.
  value = value.replace(/^["'«»]+|["'«»]+$/g, "").trim();
  if (value.length < 3) return null;
  if (value.length > MAX_SUGGESTION_LENGTH) {
    value = `${value.slice(0, MAX_SUGGESTION_LENGTH - 1).trimEnd()}…`;
  }
  return value;
}

function parseSuggestionsJson(inner: string): unknown[] {
  const trimmed = inner.trim();
  const attempts = [trimmed];
  // Tolerate single quotes and trailing commas — models get close but not always exact.
  attempts.push(trimmed.replace(/'/g, '"').replace(/,\s*([\]}])/g, "$1"));
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown;
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // try next strategy
    }
  }
  return [];
}

/**
 * Splits a raw assistant message into its human-readable text and the
 * sanitized follow-up suggestions embedded in the footer tag.
 */
export function extractFollowUpSuggestions(
  content: string,
): FollowUpSuggestionsResult {
  if (!content) {
    return { text: content, suggestions: [] };
  }
  if (!content.includes("<openbeni-suggestions")) {
    const cleaned = sanitizeScratchpadLeakage(content, { isStreaming: false });
    return { text: cleaned, suggestions: [] };
  }

  let inner: string | null = null;
  for (const match of content.matchAll(COMPLETE_TAG_RE)) {
    inner = match[1] ?? null; // keep the LAST complete footer
  }

  const withoutComplete = content.replace(COMPLETE_TAG_RE, "");
  const withoutPartial = withoutComplete.replace(PARTIAL_TRAILING_TAG_RE, "");
  const text = sanitizeScratchpadLeakage(withoutPartial, { isStreaming: false })
    .replace(/[ \t]+\n/g, "\n")
    .trimEnd();

  let suggestions: string[] = [];
  if (inner !== null) {
    const seen = new Set<string>();
    for (const raw of parseSuggestionsJson(inner)) {
      const item = sanitizeItem(raw);
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      suggestions.push(item);
      if (suggestions.length >= MAX_SUGGESTIONS) break;
    }
  }

  return { text, suggestions };
}

/** Convenience helper for export paths: drop the footer entirely. */
export function stripFollowUpSuggestions(content: string): string {
  return extractFollowUpSuggestions(content).text;
}

/**
 * Phase 11.3: Contextual fallback generator ensuring every completed reply
 * displays 3 actionable Follow-up Suggestion Chips even when the upstream LLM
 * did not emit `<openbeni-suggestions>`.
 */
export function deriveFallbackFollowUpSuggestions(
  assistantContent: string,
  userPrompt = "",
  uiLang: "en" | "fa" = "fa",
): string[] {
  const combined = `${userPrompt}\n${assistantContent}`;
  const isFa = uiLang === "fa" || /[\u0600-\u06FF]/.test(userPrompt || assistantContent);
  const hasCode = /```(?:html|tsx|jsx|ts|js|css)/i.test(assistantContent);
  const isGame = /(canvas|requestAnimationFrame|بازی|اسکور|score|player)/i.test(combined);
  const isAuth = /(لاگین|ورود|ثبت‌?نام|login|signup|auth)/i.test(combined);
  const isChatroom = /(چت‌?روم|پیام‌?رسان|chatroom|messenger)/i.test(combined);

  if (isGame) {
    return isFa
      ? ["افزودن جدول امتیازات و رکورد", "اضافه کردن افکت صوتی و ذرات", "افزودن مرحله بعدی و افزایش سختی"]
      : ["Add high-score leaderboard", "Add sound & particle effects", "Add progressive difficulty levels"];
  }

  if (isChatroom) {
    return isFa
      ? ["افزودن وضعیت آنلاین و تایپینگ", "امکان ارسال فایل و ایموجی", "اضافه کردن جستجو در پیام‌ها"]
      : ["Add online & typing indicators", "Support emoji & file attachments", "Add instant message search"];
  }

  if (isAuth && hasCode) {
    return isFa
      ? ["افزودن اعتبارسنجی هم‌زمان فیلدها", "اضافه کردن دکمه ورود با گوگل", "ساخت داشبورد کاربری پس از ورود"]
      : ["Add live form validation", "Add Continue with Google button", "Build post-login user dashboard"];
  }

  if (hasCode) {
    return isFa
      ? ["ریسپانسیو کامل موبایل و تبلت", "افزودن حالت تاریک و روشن", "بهبود انیمیشن‌ها و جزئیات بصری"]
      : ["Polish mobile & tablet layout", "Add dark/light theme toggle", "Enhance micro-interactions & animations"];
  }

  return isFa
    ? ["توضیح بیشتر با مثال عملی", "خلاصه‌سازی نکات کلیدی", "ارائه کد یا پیاده‌سازی گام‌به‌گام"]
    : ["Give a practical example", "Summarize the key takeaways", "Provide step-by-step implementation"];
}

