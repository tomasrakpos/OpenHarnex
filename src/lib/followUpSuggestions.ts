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
 * Fallback chips for a completed reply whose model sent no
 * `<openbeni-suggestions>` footer. Chips follow the product that was actually
 * built (logo/3D graphic, website, auth, chat app); everything else gets
 * neutral options. There are deliberately NO game-specific fallbacks (levels,
 * scores, leaderboards): those must come from the model itself, and only for
 * an actual game — never for a canvas-based logo or animation.
 * Each chip is under 6 words.
 */
export function deriveFallbackFollowUpSuggestions(
  assistantContent: string,
  userPrompt = "",
  uiLang: "en" | "fa" = "fa",
): string[] {
  const prompt = userPrompt || "";
  const combined = `${prompt}\n${assistantContent}`;
  const isFa = uiLang === "fa" || /[\u0600-\u06FF]/.test(prompt || assistantContent);
  const pick = (fa: string[], en: string[]) => (isFa ? fa : en);
  const hasCode = /```(?:html|tsx|jsx|ts|js|javascript|css)\b/i.test(assistantContent);

  // What the user asked for decides the product type; the generated code only
  // fills in when the prompt is not explicit.
  const askedLogoOrGraphic = /(لوگو|نشان\s*تجاری|آیکون|گرافیک|logo|emblem|icon\b|graphic|mascot)/i.test(prompt);
  const askedWebsite = /(سایت|وب‌?سایت|لندینگ|صفحه|فروشگاه|پورتفولیو|وبلاگ|website|landing|web\s*page|homepage|portfolio|store|shop|blog)/i.test(prompt);
  const is3D = /(سه[\s‌]?بعدی|\b3d\b|three(?:\.js)?|webgl|THREE\.)/i.test(combined);
  const isAuth = /(لاگین|ورود|ثبت[\s‌]?نام|login|sign\s*-?up|signin|auth)/i.test(prompt);
  const isChatroom = /(چت[\s‌]?روم|پیام[\s‌]?رسان|chatroom|messenger|chat app)/i.test(prompt);

  if (askedLogoOrGraphic || (is3D && !askedWebsite && hasCode)) {
    return is3D
      ? pick(["افزودن انیمیشن چرخش", "تغییر نورپردازی سه‌بعدی", "تنظیم رنگ‌های متریال"], ["Add a rotation animation", "Change the 3D lighting", "Tune the material colours"])
      : pick(["افزودن انیمیشن ورود", "ساخت نسخه تک‌رنگ", "تغییر پالت رنگی"], ["Add an intro animation", "Make a monochrome version", "Try another colour palette"]);
  }

  if (isChatroom) {
    return pick(
      ["افزودن وضعیت آنلاین و تایپینگ", "امکان ارسال فایل و ایموجی", "جستجو در پیام‌ها"],
      ["Add online & typing indicators", "Support files and emoji", "Add message search"],
    );
  }

  if (isAuth && hasCode) {
    return pick(
      ["اعتبارسنجی هم‌زمان فیلدها", "افزودن ورود با گوگل", "ساخت داشبورد بعد از ورود"],
      ["Add live form validation", "Add Google sign-in", "Build the post-login dashboard"],
    );
  }

  if (askedWebsite && hasCode) {
    return pick(
      ["طراحی بخش نظرات مشتریان", "افزودن دارک‌مود", "اتصال فرم تماس"],
      ["Add a testimonials section", "Add dark mode", "Connect the contact form"],
    );
  }

  if (hasCode) {
    return pick(
      ["تغییر تم رنگی", "طراحی نسخه موبایل", "افزودن انیمیشن‌های تعاملی"],
      ["Change the colour theme", "Design the mobile version", "Add interactive animations"],
    );
  }

  return pick(
    ["توضیح بیشتر با مثال عملی", "خلاصه‌سازی نکات کلیدی", "پیاده‌سازی گام‌به‌گام"],
    ["Give a practical example", "Summarize the key points", "Show it step by step"],
  );
}
