/**
 * Contextual action status (spec 8.1): replaces the static «در حال فکر
 * کردن...» with a short, intent-matched phrase derived from the user's last
 * message, in the UI's language. Deterministic, zero network cost; the caller
 * re-derives it per send, so the text can never go stale.
 */

export type ActionStatusMode = "chat" | "website" | "game" | "search";

type Lang = "en" | "fa";

interface IntentRule {
  fa: string;
  en: string;
  pattern: RegExp;
}

const RULES: IntentRule[] = [
  { pattern: /(ناوبر|نوبار|هدر\s*و?\s*منو|navbar|nav\s*bar|navigation|top\s*bar|header)/i, fa: "در حال طراحی و کدنویسی نوبار…", en: "Designing and coding the navbar…" },
  { pattern: /(چت‌?روم|چت\s*روم|chatroom|chat\s*room)/i, fa: "در حال طراحی و کدنویسی سیستم چت‌روم…", en: "Designing and coding the chatroom…" },
  { pattern: /(لاگین|(?:\b|صفحه\s*|فرم\s*)ورود|ثبت\s*نام|sign\s*-?in|sign\s*-?up|login|auth(entication|orize)?)/i, fa: "در حال پیاده‌سازی احراز هویت و فرم ورود…", en: "Building the auth flow and login form…" },
  { pattern: /(فرم|form).{0,24}(خراب|مشکل|خطا|عیب|bug|fix|error|broken)|(?:خراب|مشکل|خطا|fix|bug|debug).{0,24}(فرم|form)/i, fa: "در حال بررسی و عیب‌یابی فرم…", en: "Inspecting and fixing the form…" },
  { pattern: /(اطلاعات|داده|محتوا).{0,16}(از|این)\s*(آدرس|سایت|صفحه|لینک)|(?:آدرس|سایت|صفحه|لینک).{0,16}(اطلاعات|داده|محتوا)|scrap(e|ing)|crawl|extract.{0,16}(url|page|site)|fetch.{0,16}(page|url)/i, fa: "در حال واکشی و تحلیل اطلاعات از آدرس مقصد…", en: "Fetching and analyzing the page…" },
  { pattern: /(داشبورد|admin\s*panel|dashboard|ادمین)/i, fa: "در حال ساخت داشبورد و پنل مدیریت…", en: "Building the dashboard and admin panel…" },
  { pattern: /(hero|هیرو|بنر اصلی)/i, fa: "در حال طراحی بخش هیرو…", en: "Designing the hero section…" },
  { pattern: /(فوتر|footer)/i, fa: "در حال کدنویسی فوتر…", en: "Coding the footer…" },
  { pattern: /(سبد\s*خرید|checkout|cart)/i, fa: "در حال پیاده‌سازی سبد خرید و پرداخت…", en: "Implementing the cart and checkout…" },
  { pattern: /(dark\s*mode|دارک\s*مود|تم\s*شب|تاریک)/i, fa: "در حال پیاده‌سازی حالت تاریک…", en: "Implementing dark mode…" },
  { pattern: /(api|endpoint|end\s*point)/i, fa: "در حال طراحی و اتصال API…", en: "Designing and wiring the API…" },
  { pattern: /(دیتابیس|database|db\b|مدل\s*داده|migration)/i, fa: "در حال طراحی ساختار دیتابیس…", en: "Designing the database schema…" },
  { pattern: /(تحقیق|سرچ\s*کن|پیدا\s*کن|جستجوی|در\s*وب|search\s*the\s*web|research|look\s*up)/i, fa: "در حال جستجو و تحلیل نتایج وب…", en: "Searching and analyzing web results…" },
  { pattern: /(جستجو|search)/i, fa: "در حال پیاده‌سازی جستجو…", en: "Implementing search…" },
  { pattern: /(کارت\s*قیمت|pricing\s*table|price\s*card|تعرفه)/i, fa: "در حال طراحی جدول قیمت‌گذاری…", en: "Designing the pricing section…" },
  { pattern: /(قیمت|دلار|یورو|پوند|ارز|سکه|طلا|بیت‌?کوین|بیتکوین|bitcoin|ethereum|dollar|euro|crypto|stock\s*price)/i, fa: "در حال استعلام نرخ و اطلاعات مالی…", en: "Fetching rates and financial data…" },
  { pattern: /(امتیاز|اسکور|score|leaderboard|رتبه‌بندی)/i, fa: "در حال پیاده‌سازی لاجیک امتیازدهی…", en: "Implementing the scoring logic…" },
  { pattern: /(کاراکتر|پلیر|شخصیت|character|player)/i, fa: "در حال طراحی کنترل‌های کاراکتر…", en: "Designing the character controls…" },
  { pattern: /(دکمه|button|کارت|card\b)/i, fa: "در حال افزودن کامپوننت‌های درخواستی…", en: "Adding the requested components…" },
  { pattern: /(بازی|game|arcade|platformer|pac)/i, fa: "در حال ساخت و پیاده‌سازی بازی…", en: "Building and wiring the game…" },
  { pattern: /(لاگینگ|لاگین)/i, fa: "در حال پیاده‌سازی ورود…", en: "Implementing sign-in…" },
  { pattern: /(چت|chat\s*bot|پیام\s*رسان)/i, fa: "در حال پیاده‌سازی چت…", en: "Implementing the chat experience…" },
  { pattern: /(سایت|لندینگ|وب\s*سایت|landing|وبسایت|صفحه\s*فرود|web\s*site|web\s*page)/i, fa: "در حال طراحی و ساخت وب‌سایت…", en: "Designing and building the website…" },
  { pattern: /(رفع\s*باق|عیب\s*یابی|باگ|bug\s*fix|debug|خطا|error|crash)/i, fa: "در حال بررسی و رفع مشکل…", en: "Investigating and fixing the problem…" },
  { pattern: /(بهینه|optimize|performance|سرعت|لود\s*سریع)/i, fa: "در حال بهینه‌سازی و افزایش کارایی…", en: "Optimizing performance…" },
  { pattern: /(تست|test|spec|unit\s*test)/i, fa: "در حال نوشتن تست‌ها…", en: "Writing the tests…" },
  { pattern: /(انیمیشن|animation|motion|افکت)/i, fa: "در حال افزودن انیمیشن و حرکت…", en: "Adding motion and animation…" },
  { pattern: /(استایل|style|css|رنگ|color|فونت|font)/i, fa: "در حال تنظیم استایل و ظاهر…", en: "Fine-tuning the styling…" },
  { pattern: /(توضیح|explain|چیست|چطور\s*کار)/i, fa: "در حال بررسی و آماده‌سازی توضیح…", en: "Looking into it and preparing the explanation…" },
  { pattern: /(ترجمه|translate)/i, fa: "در حال ترجمه…", en: "Translating…" },
];

export function generateActionStatus(
  userPrompt: string,
  lang: Lang = "en",
  mode: ActionStatusMode = "chat",
): string {
  // Strip any injected codebase snapshots, summaries, code fences, or XML tags
  // so keywords from earlier turns never leak into the current turn's status.
  const stripped = stripContextNoise(userPrompt);
  const text = stripped || (userPrompt || "").trim();
  const fa = lang === "fa" || /[\u0600-\u06FF]/.test(text);
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return fa ? rule.fa : rule.en;
    }
  }
  // Gentle fallbacks: obvious code topic first, then the workspace mode.
  if (/```/.test(userPrompt || "") || /(کد|code|function|component|کامپوننت)/i.test(text)) {
    return fa ? "در حال نوشتن و پیاده‌سازی کد…" : "Writing the code…";
  }
  if (mode === "website") {
    return fa ? "در حال توسعه ساختار و اعمال تغییرات روی پروژه…" : "Building and applying changes to the project…";
  }
  if (mode === "game") {
    return fa ? "در حال توسعه منطق بازی و قوانین فیزیک…" : "Developing the game logic and physics…";
  }
  if (mode === "search") {
    return fa ? "در حال جستجو و تحلیل نتایج وب…" : "Searching and analyzing web results…";
  }
  return fa ? "در حال آماده‌سازی پاسخ…" : "Preparing the answer…";
}

export function stripContextNoise(raw: string): string {
  if (!raw) return "";
  let s = raw;
  // Remove `=== CURRENT ACTIVE CODE STATE === ... ---` or `[CURRENT CODE STATE] ...` snapshots
  s = s.replace(/===\s*CURRENT ACTIVE CODE STATE\s*===[\s\S]*?(?:\n---\n|$)/g, " ");
  s = s.replace(/\[CURRENT CODE STATE\][\s\S]*?(?:\[USER REQUEST\]|$)/g, " ");
  s = s.replace(/Current project files \(edit THESE exact files[\s\S]*?(?:\n\nUser request:|$)/g, " ");
  s = s.replace(/\[Earlier conversation summary[\s\S]*?\]/g, " ");
  s = s.replace(/```[\s\S]*?```/g, " ");
  s = s.replace(/<[^>]+>/g, " ");
  return s.replace(/\s+/g, " ").trim();
}

const THOUGHT_BLOCK_RE = /<(?:thought|thinking)>([\s\S]*?)(?:<\/(?:thought|thinking)>|$)/i;
const OPEN_CODE_FENCE_RE = /```[a-zA-Z0-9_-]*\s+([^\s`\n]+\.[a-zA-Z0-9]+)\s*\n/g;

/**
 * Dynamically extracts a real-time action status from:
 * 1. Active code fence file header in the model's streamed tokens (e.g. `ChatRoom.tsx`),
 * 2. Model `<thought>` / `reasoning` tokens (e.g. «در حال طراحی چت‌روم», «در حال استعلام قیمت بیت‌کوین»),
 * 3. Current turn's stripped `userPrompt` (never cached across turns).
 */
export function extractDynamicStreamStatus(params: {
  userPrompt: string;
  reasoning?: string;
  streamText?: string;
  lang?: Lang;
  mode?: ActionStatusMode;
  /** Optional replacement for the step-3 prompt-rule fallback. */
  fallback?: string;
}): string {
  const cleanPrompt = stripContextNoise(params.userPrompt);
  const streamText = params.streamText ?? "";
  const thoughtMatch = THOUGHT_BLOCK_RE.exec(streamText);
  const liveThought = `${params.reasoning ?? ""} ${thoughtMatch?.[1] ?? ""}`.trim();
  const fa =
    params.lang === "fa" ||
    /[\u0600-\u06FF]/.test(cleanPrompt) ||
    /[\u0600-\u06FF]/.test(liveThought);

  // 1. Check if the stream is currently writing a named file fence
  let latestFile: string | null = null;
  OPEN_CODE_FENCE_RE.lastIndex = 0;
  let fenceMatch: RegExpExecArray | null;
  while ((fenceMatch = OPEN_CODE_FENCE_RE.exec(streamText)) !== null) {
    if (fenceMatch[1]) latestFile = fenceMatch[1];
  }
  if (latestFile) {
    return fa ? `در حال کدنویسی ${latestFile}…` : `Coding ${latestFile}…`;
  }

  // 2. Inspect `<thought>` / reasoning tokens for specific live intent signals
  if (liveThought) {
    if (/(بیت‌?کوین|بیتکوین|bitcoin|\bbtc\b)/i.test(`${cleanPrompt} ${liveThought}`)) {
      return fa ? "در حال استعلام قیمت بیت‌کوین…" : "Checking Bitcoin price and market data…";
    }
    if (/(چت‌?روم|چت\s*روم|chat\s*room|chatroom)/i.test(`${cleanPrompt} ${liveThought}`)) {
      return fa ? "در حال طراحی چت‌روم…" : "Designing the chatroom…";
    }
    for (const rule of RULES) {
      if (rule.pattern.test(liveThought)) {
        return fa ? rule.fa : rule.en;
      }
    }
  }

  // 3. Deterministic fresh derivation from the current turn's prompt
  if (params.fallback) return params.fallback;
  return generateActionStatus(cleanPrompt || params.userPrompt, fa ? "fa" : "en", params.mode ?? "chat");
}
