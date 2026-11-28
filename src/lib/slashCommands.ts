/**
 * Slash commands for the prompt composer (spec 8.5): built-in engineering
 * shortcuts plus user-defined commands derived from the user's system
 * presets (Settings → Prompts). Deterministic and fully local.
 */
import { fuzzyScore } from "@/lib/fuzzy";


export interface SlashCommand {
  /** Kebab-case name without the leading slash, e.g. "fix". */
  name: string;
  description: { en: string; fa: string };
  /** Text inserted into the composer when the command is picked. */
  template: string;
  /** True for commands derived from user presets (shown with a badge). */
  custom?: boolean;
}

export const SLASH_BUILTINS: SlashCommand[] = [
  {
    name: "fix",
    description: { en: "Find and fix the bug/error", fa: "بررسی و رفع باگ یا خطا" },
    template: "بررسی کن چرا این مشکل/خطا رخ می‌دهد، علت اصلی را پیدا کن و آن را رفع کن. لطفاً بگو چه چیزی اشتباه بود:\n\n",
  },
  {
    name: "review",
    description: { en: "Code review with concrete suggestions", fa: "بازبینی کد با پیشنهادهای مشخص" },
    template: "این کد را بازبینی کن: خطاهای منطقی، مشکلات امنیتی، خوانایی و عملکرد را بررسی کن و پیشنهادهای مشخص و قابل‌اعمال بده:\n\n",
  },
  {
    name: "dark",
    description: { en: "Add dark mode support", fa: "افزودن حالت تاریک" },
    template: "حالت تاریک (dark mode) را به این پروژه اضافه کن؛ رنگ‌ها از طراحی موجود پیروی کنند و سوییچ تغییر تم گذاشته شود:\n\n",
  },
  {
    name: "component",
    description: { en: "Build a reusable component", fa: "ساخت یک کامپوننت قابل استفاده مجدد" },
    template: "یک کامپوننت قابل استفاده مجدد بساز که:\n- پراپ‌های تایپ‌دار و واضح داشته باشد\n- استایلِ آن با بقیه پروژه هماهنگ باشد\n\n",
  },
  {
    name: "refactor",
    description: { en: "Refactor without behavior change", fa: "بازآرایی بدون تغییر رفتار" },
    template: "این کد را بازآرایی (refactor) کن بدون اینکه رفتار آن تغییر کند: نام‌گذاری، ساختار، حذف تکرار و سادگی بهتر:\n\n",
  },
  {
    name: "tests",
    description: { en: "Write tests for the code", fa: "نوشتن تست برای کد" },
    template: "برای این کد تست‌های کامل بنویس (happy path، حالت‌های لبه و خطاها):\n\n",
  },
  {
    name: "explain",
    description: { en: "Explain how the code works", fa: "توضیح نحوه کار کد" },
    template: "این کد را مرحله‌به‌مرحله و به‌زبان ساده توضیح بده:\n\n",
  },
  {
    name: "docs",
    description: { en: "Write documentation/comments", fa: "نوشتن مستندات و کامنت" },
    template: "برای این کد مستندات و کامنت‌های واضح بنویس:\n\n",
  },
  {
    name: "optimize",
    description: { en: "Optimize performance", fa: "بهینه‌سازی عملکرد و سرعت" },
    template: "عملکرد این کد را بهینه کن؛ گلوگاه‌ها را شناسایی کن و سریع‌ترین نسخه را با توضیح ارائه بده:\n\n",
  },
  {
    name: "responsive",
    description: { en: "Make the UI responsive", fa: "واکنش‌گرا کردن رابط کاربری" },
    template: "این رابط کاربری را برای موبایل، تبلت و دسکتاپ واکنش‌گرا (responsive) کن:\n\n",
  },
  {
    name: "a11y",
    description: { en: "Accessibility pass (ARIA, contrast, keyboard)", fa: "بهبود دسترس‌پذیری (ARIA، کنتراست، کیبورد)" },
    template: "این رابط را از نظر دسترس‌پذیری بررسی و اصلاح کن: ARIA، کنتراست رنگ، ناوبری کیبورد و فوکوس:\n\n",
  },
];

function kebabCase(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9\u0600-\u06FF-]/g, "")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

/** User presets become slash commands; name comes from the preset's name. */
export function presetsToCommands(
  presets: { id: string; name: string; prompt: string }[],
): SlashCommand[] {
  const seen = new Set(SLASH_BUILTINS.map((cmd) => cmd.name));
  const out: SlashCommand[] = [];
  for (const preset of presets) {
    const name = kebabCase(preset.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push({
      name,
      description: { en: preset.name, fa: preset.name },
      template: preset.prompt,
      custom: true,
    });
  }
  return out;
}

export function listSlashCommands(
  presets: { id: string; name: string; prompt: string }[],
  query: string,
): SlashCommand[] {
  const all = [...presetsToCommands(presets), ...SLASH_BUILTINS];
  const q = query.trim();
  if (!q) return all;
  return all
    .map((cmd) => ({
      cmd,
      score: Math.max(
        fuzzyScore(q, cmd.name),
        fuzzyScore(q, cmd.description.en),
        fuzzyScore(q, cmd.description.fa),
      ),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.cmd);
}

/** Filter a prebuilt command list by the raw query typed after "/". */
export function filterSlashCommands(commands: SlashCommand[], query: string): SlashCommand[] {
  const q = query.trim();
  if (!q) return commands;
  return commands
    .map((cmd) => ({
      cmd,
      score: Math.max(
        fuzzyScore(q, cmd.name),
        fuzzyScore(q, cmd.description.en),
        fuzzyScore(q, cmd.description.fa),
      ),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.cmd);
}
