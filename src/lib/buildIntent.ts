/**
 * B7 — Intent routing: chat (default) vs build.
 *
 * The builder skill, file protocol and preview contract must only be injected
 * for an explicit BUILD request. A greeting ("سلام"), small talk ("خوبی؟"), a
 * general question, or a question ABOUT a thing ("یه سایت چیه؟" = "what is a
 * website?") is CHAT and must get a normal answer — never "what do you want, a
 * website or…?", never website talk, never the heavy builder prompt.
 *
 * Dependency-free so the Cloudflare Functions server and the browser share the
 * exact same routing decision. Conservative: only an explicit build imperative,
 * a clear build request, or an edit follow-up on an existing project is "build";
 * everything else defaults to "chat".
 */

export type BuildIntent = "chat" | "build";

export interface BuildIntentResult {
  intent: BuildIntent;
  /** Why the router decided (for logs/tests; never user-facing). */
  reason: string;
}

export interface BuildIntentOptions {
  /** An existing project/code state is present (follow-up edits are builds). */
  hasProject?: boolean;
}

/** Strong imperatives that explicitly ask to build/create/design something. */
const BUILD_IMPERATIVE_RE =
  /(?:\b(?:build|create|design|develop|implement|generate|code|scaffold|prototype)\b|(?:بساز|بسازیم|بسازم|طراحی\s*کن|طراحی\s*کنیم|درست\s*کن|ایجاد\s*کن|کدنویسی\s*کن|پیاده‌سازی\s*کن|کد\s*بزن|بنویس))/i;

/** "make/make me a …", "add a …", "I want a …" request phrasings. */
const BUILD_REQUEST_RE =
  /(?:\b(?:make|add|write|give)\s+(?:me\s+)?(?:a|an|the|some)\b|\b(?:i\s+want|i\s+need|i'?d\s+like|can\s+you|could\s+you|please)\b.*\b(?:website|site|page|app|game|form|dashboard|landing|portfolio|component|ui)\b|(?:برام|برای\s*من|می\s*خوام|میخوام|می\s*خواهم|لطفاً?|می\s*تونی|میشه).*(?:وب\s*سایت|وبسایت|سایت|بازی|صفحه|فرم|داشبورد|پورتفولیو|اپ|برنامه|کامپوننت))/i;

/** Project nouns (a build target). */
const PROJECT_NOUN_RE =
  /(?:\b(?:website|web[- ]?app|web[- ]?site|site|landing(?:\s*page)?|portfolio|dashboard|homepage|web\s*page|game|games|platformer|shooter|tetris|snake|rpg|form|login|signup|component|ui|app|application|page)\b|وب\s*سایت|وبسایت|سایت|بازی|صفحه|فرم|داشبورد|پورتفولیو|اپلیکیشن|برنامه|کامپوننت)/i;

/** Edit imperatives used in follow-ups on an existing project. */
const EDIT_VERB_RE =
  /(?:\b(?:add|change|modify|edit|fix|update|remove|delete|rename|move|resize|recolor|restyle|redesign|tweak|adjust|make)\b|اضافه|تغییر|حذف|پاک|جابه‌جا|بزرگ\s*تر|کوچک\s*تر|قرمز|آبی|سبز|زرد|مشکی|سفید|سرمه‌ای|نقره‌ای|طلایی|بنفش|نارنجی|صورتی|خاکستری|طوسی|فیروزه‌ای|یشمی|تیره|روشن|گرم|سرد|زیباتر|بهتر|اصلاح|ویرایش|(?:^|\s)(?:کن|کنیم|بکن)(?:\s|$))/i;

/** Questions ABOUT a thing (not a request to build it). */
const QUESTION_ABOUT_RE =
  /(?:چیه|چیست|چی\s*هست|معنی|معنای|توضیح\s*بده|توضیح\s*بدید|فرق|تفاوت|\bwhat\s+(?:is|are|was|were)\b|\bwhat'?s\b|\bwhy\b|\bhow\s+(?:does|do|is|are|can|to)\b|\bexplain\b|\bdefine\b|\bmeaning\s+of\b|\bdifference\s+between\b)/i;

/** Pure greetings / small talk (Persian + English). */
const GREETING_RE =
  /^(?:سلام|درود|هی|های|hello|hi|hey|yo|good\s+(?:morning|afternoon|evening)|خوبی|چطوری|چه\s*خبر|احوال|وقت\s*بخیر|صبح\s*بخیر|عصر\s*بخیر|شب\s*بخیر|ارادت|ممنون|مرسی|تشکر|thanks|thank\s*you|bye|خداحافظ|فعلا|بای)(?:[\s!!.؟?،,~]*|(?:\s+(?:دوست|داداش|عزیز|من|جان|آقا|خانم|همه|بچه\s*ها| guys| there| friend| buddy| mate))*)$/i;

/** Short social / how-are-you turns. */
const SMALL_TALK_RE =
  /^(?:خوبی|چطوری|چه\s*خبر|چطور\s*می\s*گذره|how\s+are\s+you|how'?s\s+it\s+going|how\s+is\s+your\s+day|what'?s\s+up|how\s+do\s+you\s+do|nice\s+to\s+meet\s+you)(?:[\s!!.؟?،,~]*)$/i;

function latestUserText(messages: ReadonlyArray<{ role: string; content: unknown }>): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i];
    if (!m || m.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    if (Array.isArray(m.content)) {
      return m.content
        .map((part) =>
          part && typeof part === "object" && "text" in part && typeof (part as { text?: unknown }).text === "string"
            ? (part as { text: string }).text
            : "",
        )
        .join("\n");
    }
  }
  return "";
}

/** Strip the surgical element-edit marker so it does not skew intent. */
function normalize(text: string): string {
  return text.replace(/\[OPENBENI_ELEMENT_EDIT\]/gi, " ").replace(/\s+/g, " ").trim();
}

/**
 * True when the turn is an explicit build request: a build imperative, a clear
 * "make me a website" request, or an edit follow-up on an existing project.
 * A question ABOUT a thing ("یه سایت چیه؟") is never a build.
 */
export function detectBuildIntent(
  messages: ReadonlyArray<{ role: string; content: unknown }>,
  options: BuildIntentOptions = {},
): boolean {
  const text = normalize(latestUserText(messages));
  if (!text) return Boolean(options.hasProject);
  const questionAbout = QUESTION_ABOUT_RE.test(text);
  if (BUILD_IMPERATIVE_RE.test(text)) return true;
  if (BUILD_REQUEST_RE.test(text)) return true;
  // A project noun with a request phrasing but no question marker.
  if (PROJECT_NOUN_RE.test(text) && !questionAbout && /(?:برام|برای\s*من|می\s*خوام|میخوام|لطفاً?|i\s+want|i\s+need|can\s+you|could\s+you|please|build|make|create)/i.test(text)) {
    return true;
  }
  // Follow-up edit on an existing project.
  if (options.hasProject && EDIT_VERB_RE.test(text) && !questionAbout) return true;
  // An edit imperative even without stored project state ("دکمه را قرمز کن").
  if (/(?:دکمه|button|رنگ|color|بخش|section|فونت|font|پس\s*زمینه|background|لینک|link|منو|menu|هدر|header|فوتر|footer|کارت|card|تصویر|image|عکس|photo|جدول|table|فرم|form|صفحه|page|سایت|site|بازی|game)/i.test(text) && EDIT_VERB_RE.test(text) && !questionAbout) {
    return true;
  }
  // An active project + a non-question, non-greeting turn is an edit context
  // (the user is iterating on the project). A genuine question or greeting stays
  // chat even mid-project.
  if (options.hasProject && !questionAbout && !GREETING_RE.test(text) && !SMALL_TALK_RE.test(text)) {
    return true;
  }
  return false;
}

/**
 * True for a clear greeting / small-talk / short simple question with no build
 * signal. Used to skip the paid LLM classifier for obvious chat (B-2 / C5).
 * Complex or analytical questions are NOT simple chat — they fall through to
 * the classifier so deep_thinking still routes correctly.
 */
export function isSimpleChatTurn(text: string): boolean {
  const t = normalize(text);
  if (!t) return true;
  if (detectBuildIntent([{ role: "user", content: t }])) return false;
  if (GREETING_RE.test(t) || SMALL_TALK_RE.test(t)) return true;
  // A short question (<= 80 chars) that is not a build request is simple chat.
  if (t.length <= 80 && /[؟?]$/.test(t)) return true;
  // Very short social statements (<= 24 chars) with no project noun.
  if (t.length <= 24 && !PROJECT_NOUN_RE.test(t)) return true;
  return false;
}

/**
 * The shared chat-vs-build decision. `build` only on an explicit signal;
 * otherwise `chat` (the product default).
 */
export function classifyBuildIntent(
  messages: ReadonlyArray<{ role: string; content: unknown }>,
  options: BuildIntentOptions = {},
): BuildIntentResult {
  const text = normalize(latestUserText(messages));
  if (detectBuildIntent(messages, options)) {
    return { intent: "build", reason: options.hasProject ? "build_or_edit" : "explicit_build" };
  }
  if (!text) return { intent: "chat", reason: "empty" };
  if (GREETING_RE.test(text) || SMALL_TALK_RE.test(text)) return { intent: "chat", reason: "greeting" };
  if (QUESTION_ABOUT_RE.test(text)) return { intent: "chat", reason: "question_about" };
  return { intent: "chat", reason: "default_chat" };
}