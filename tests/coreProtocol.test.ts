// Lean core prompt, zero-raw-code-in-chat protocol, history/iterative-edit
// context and context-aware follow-up suggestions.
import { describe, expect, it } from "vitest";
import {
  CONTINUITY_MARKER,
  CORE_PROMPT_MARKER,
  CORE_SYSTEM_BLOCK,
  FOLLOW_UP_SUGGESTIONS_BLOCK,
  SKILL_INJECTION_MARKER,
  injectSkillSystemPrompt,
} from "../functions/api/_lib/skills/injection";
import { LEAN_CORE_SYSTEM_PROMPT, PLAIN_CHAT_SYSTEM_PROMPT } from "../src/lib/coreSystemPrompt";
import {
  ITERATIVE_SYSTEM_DIRECTIVE,
  buildChatPayload,
  enrichChatInputsWithCodeState,
  resolveLatestCodeState,
} from "../src/lib/iterativePayload";
import {
  extractProjectFiles,
  looksLikeWebProject,
  mergeProjectFileVersions,
  splitChatAndArtifact,
} from "../src/lib/codefiles";
import { deriveFallbackFollowUpSuggestions, extractFollowUpSuggestions } from "../src/lib/followUpSuggestions";
import type { Message } from "../src/lib/types";

const count = (hay: string, needle: string) => hay.split(needle).length - 1;

let seq = 0;
function msg(role: "user" | "assistant", content: string): Message {
  seq += 1;
  return { id: `m${seq}`, chatId: "c1", role, content, parentId: null, attachments: [], createdAt: seq };
}

const PAGE_V1 = [
  "حتماً، لندینگ آماده است.",
  "```html index.html",
  '<!doctype html><html lang="fa" dir="rtl"><head><title>Shop</title><link rel="stylesheet" href="styles.css"></head>',
  '<body><button class="cta">خرید</button><section id="hero">Hero</section></body></html>',
  "```",
  "```css styles.css",
  ".cta{background:blue}",
  "```",
].join("\n");

describe("lean core system prompt", () => {
  it("is the exact specified text", () => {
    expect(LEAN_CORE_SYSTEM_PROMPT.startsWith("You are OpenHarnex Builder, an expert full-stack product engineer and UI designer.")).toBe(true);
    for (const line of [
      "1. Output Protocol: NEVER output project code, HTML, CSS, or JS into the conversational chat text.",
      "2. Continuity: When asked to edit or add features, ALWAYS preserve existing code and incrementally modify the project rather than rebuilding from scratch.",
      "NO gaudy purple/cyan neon gradients, NO fake glassmorphism cards.",
      "For icons, use clean SVG or Lucide icons instead of emojis.",
      'set dir="rtl" and include Vazirmatn font (via Google Fonts / CDN)',
      "4. Always include 2-3 short, actionable follow-up suggestions at the end of your chat response.",
    ]) {
      expect(LEAN_CORE_SYSTEM_PROMPT).toContain(line);
    }
  });

  it("server paths: core is the base of the system message, before continuity and skills", () => {
    const out = injectSkillSystemPrompt(
      [{ role: "user" as const, content: "یک سایت بساز" }],
      `${SKILL_INJECTION_MARKER}\nActive skill category: website`,
    );
    const sys = String(out[0]?.content);
    expect(out[0]?.role).toBe("system");
    expect(sys.startsWith(CORE_PROMPT_MARKER)).toBe(true);
    expect(sys).toContain(LEAN_CORE_SYSTEM_PROMPT);
    expect(sys.indexOf(CORE_PROMPT_MARKER)).toBeLessThan(sys.indexOf(CONTINUITY_MARKER));
    expect(sys.indexOf(CONTINUITY_MARKER)).toBeLessThan(sys.indexOf(SKILL_INJECTION_MARKER));
  });

  it("BYOK build path carries the core prompt too, and client+server never duplicate it", () => {
    const byok = enrichChatInputsWithCodeState([{ role: "user", content: "یک سایت بساز" }], null);
    expect(String(byok[0]?.content)).toContain(LEAN_CORE_SYSTEM_PROMPT);
    const again = enrichChatInputsWithCodeState(byok, null);
    const server = injectSkillSystemPrompt(again, "");
    const joined = server.map((m) => String(m.content)).join("\n");
    expect(count(joined, CORE_PROMPT_MARKER)).toBe(1);
    expect(server.filter((m) => m.role === "system")).toHaveLength(1);
    expect(count(joined, CONTINUITY_MARKER)).toBe(1);
  });

  it("BYOK plain chat gets the short chat prompt, NOT the builder protocol or anti-greeting", () => {
    const byok = enrichChatInputsWithCodeState([{ role: "user", content: "سلام" }], null);
    const sys = String(byok[0]?.content);
    expect(sys).toContain(PLAIN_CHAT_SYSTEM_PROMPT);
    expect(sys).not.toContain(LEAN_CORE_SYSTEM_PROMPT);
    expect(sys).not.toContain("اکیداً ممنوع است در ابتدای پیام‌ها");
    expect(sys).not.toContain("Harnex Agent");
  });

  it("explains the file-block format the frontend parser understands", () => {
    expect(CORE_SYSTEM_BLOCK).toContain("```html index.html");
    const sample = "Done.\n\n```html index.html\n<!doctype html><html><body>x</body></html>\n```";
    expect(extractProjectFiles(sample)[0]?.path).toBe("index.html");
  });
});

describe("zero raw code in the chat bubble", () => {
  it("file blocks go to the artifact (preview/files), the bubble keeps only prose", () => {
    const reply = `${PAGE_V1}\n\nدکمه خرید و بخش هیرو اضافه شد.`;
    expect(looksLikeWebProject(reply)).toBe(true); // triggers the card + auto preview
    const split = splitChatAndArtifact(reply, false, "fa");
    expect(split.hasCode).toBe(true);
    expect(split.files.map((f) => f.path)).toEqual(["index.html", "styles.css"]);
    const bubble = `${split.beforeText}\n${split.afterText}`;
    expect(bubble).toContain("حتماً، لندینگ آماده است.");
    expect(bubble).toContain("دکمه خرید و بخش هیرو اضافه شد.");
    for (const leak of ["```", "<!doctype", "<button", ".cta{", "background:"]) expect(bubble).not.toContain(leak);
  });

  it("while streaming, an open file fence never leaks into the bubble", () => {
    const partial = "در حال ساخت…\n\n```html index.html\n<!doctype html><html><body><button>";
    const split = splitChatAndArtifact(partial, true, "fa");
    expect(split.isBuilding).toBe(true);
    expect(`${split.beforeText}${split.afterText}`).not.toContain("<button");
  });
});

describe("history & iterative edits", () => {
  it("a partial edit (only styles.css) keeps the rest of the project", () => {
    const merged = mergeProjectFileVersions(extractProjectFiles(PAGE_V1), [
      { path: "styles.css", language: "css", content: ".cta{background:red}" },
    ]);
    expect(merged.map((f) => f.path)).toEqual(["index.html", "styles.css"]);
    expect(merged[1]?.content).toContain("red");
    expect(merged[0]?.content).toContain('<section id="hero">');
  });

  it("a brand-new complete page drops unrelated stale entry files, keeps referenced assets", () => {
    const merged = mergeProjectFileVersions(extractProjectFiles(PAGE_V1), [
      { path: "game.html", language: "html", content: '<!doctype html><html><head><link href="styles.css"></head><body><canvas></canvas></body></html>' },
    ]);
    expect(merged.map((f) => f.path).sort()).toEqual(["game.html", "styles.css"]);
  });

  it("React partial edits merge per path", () => {
    const merged = mergeProjectFileVersions(
      [
        { path: "src/App.tsx", language: "tsx", content: "import Hero from './Hero'" },
        { path: "src/Hero.tsx", language: "tsx", content: "v1" },
      ],
      [{ path: "src/Hero.tsx", language: "tsx", content: "v2" }],
    );
    expect(merged).toEqual([
      { path: "src/App.tsx", language: "tsx", content: "import Hero from './Hero'" },
      { path: "src/Hero.tsx", language: "tsx", content: "v2" },
    ]);
  });

  it("«دکمه را قرمز کن»: the model receives the full current project + previous turns", async () => {
    const thread = [
      msg("user", "یک لندینگ فروشگاهی بساز"),
      msg("assistant", PAGE_V1),
      msg("user", "یه بخش تماس اضافه کن"),
      msg("assistant", "بخش تماس اضافه شد.\n```css styles.css\n.cta{background:blue}\n#contact{padding:2rem}\n```"),
      msg("user", "دکمه را قرمز کن"),
    ];
    const state = await resolveLatestCodeState("c1", thread);
    expect(state?.version).toBe(2);
    expect(state?.files.map((f) => f.path)).toEqual(["index.html", "styles.css"]);
    expect(state?.previewType).toBe("html");

    const payload = await buildChatPayload("c1", "دکمه را قرمز کن", thread);
    const sys = String(payload[0]?.content);
    expect(sys).toContain(LEAN_CORE_SYSTEM_PROMPT);
    expect(sys).toContain(ITERATIVE_SYSTEM_DIRECTIVE);
    expect(sys).toContain("[CURRENT CODE STATE]");
    expect(sys).toContain('<button class="cta">خرید</button>'); // from turn 1
    expect(sys).toContain("#contact{padding:2rem}"); // from turn 2
    expect(payload.map((m) => m.content)).toContain("یه بخش تماس اضافه کن");
    expect(payload[payload.length - 1]?.content).toBe("دکمه را قرمز کن");
    expect(count(payload.map((m) => m.content).join("\n"), "دکمه را قرمز کن")).toBe(1);
  });

  it("the edit rules say: change only the requested part, keep everything else", () => {
    expect(CORE_SYSTEM_BLOCK).toMatch(/Change ONLY what the user asked for/);
    expect(CORE_SYSTEM_BLOCK).toMatch(/files you do not output stay as they are/);
  });
});

describe("context-aware follow-up suggestions", () => {
  const words = (s: string) => s.trim().split(/\s+/).length;
  const GAME_WORDS = /(امتیاز|مرحله|رکورد|سختی|leaderboard|score|level|difficulty)/i;
  const threeLogo =
    "```html index.html\n<!doctype html><html><body><canvas id=c></canvas><script src=\"three.min.js\"></script><script>const r=new THREE.WebGLRenderer();function loop(){requestAnimationFrame(loop)}loop()</script></body></html>\n```";

  it("a 3D logo (canvas + requestAnimationFrame) never gets game chips", () => {
    const fa = deriveFallbackFollowUpSuggestions(threeLogo, "یک لوگوی سه بعدی برای برندم بساز", "fa");
    expect(fa).toEqual(["افزودن انیمیشن چرخش", "تغییر نورپردازی سه‌بعدی", "تنظیم رنگ‌های متریال"]);
    const en = deriveFallbackFollowUpSuggestions(threeLogo, "make a 3d logo for my brand", "en");
    for (const chip of [...fa, ...en]) expect(chip).not.toMatch(GAME_WORDS);
  });

  it("a website/landing page gets website chips", () => {
    expect(deriveFallbackFollowUpSuggestions(PAGE_V1, "برام لندینگ پیج بساز", "fa")).toEqual([
      "طراحی بخش نظرات مشتریان",
      "افزودن دارک‌مود",
      "اتصال فرم تماس",
    ]);
  });

  it("no hard-coded game fallbacks: a game without model chips gets neutral options", () => {
    const game = "```html index.html\n<!doctype html><html><body><canvas></canvas><script>let score=0;requestAnimationFrame(()=>{})</script></body></html>\n```";
    const chips = deriveFallbackFollowUpSuggestions(game, "یک بازی مار بساز", "fa");
    expect(chips).toEqual(["تغییر تم رنگی", "طراحی نسخه موبایل", "افزودن انیمیشن‌های تعاملی"]);
    for (const chip of chips) expect(chip).not.toMatch(GAME_WORDS);
  });

  it("every fallback set has 2–3 chips under 6 words, in both languages", () => {
    const cases: [string, string][] = [
      [threeLogo, "logo"],
      [PAGE_V1, "landing page"],
      ["```html index.html\n<!doctype html><html><body><form>login</form></body></html>\n```", "login page"],
      ["```js app.js\nconst a=1\n```", "something"],
      ["plain answer", "what is css?"],
      ["plain answer", "یه چت روم بساز"],
    ];
    for (const [content, prompt] of cases) {
      for (const lang of ["fa", "en"] as const) {
        const chips = deriveFallbackFollowUpSuggestions(content, prompt, lang);
        expect(chips.length).toBeGreaterThanOrEqual(2);
        expect(chips.length).toBeLessThanOrEqual(3);
        for (const chip of chips) expect(words(chip), chip).toBeLessThan(6);
      }
    }
  });

  it("model-provided chips win and are hidden from the bubble", () => {
    const r = extractFollowUpSuggestions('لوگو آماده است.\n<openbeni-suggestions>["افزودن انیمیشن چرخش","تغییر نورپردازی"]</openbeni-suggestions>');
    expect(r.text).toBe("لوگو آماده است.");
    expect(r.suggestions).toEqual(["افزودن انیمیشن چرخش", "تغییر نورپردازی"]);
  });

  it("the prompt asks for 2–3 product-specific chips under 6 words, game ideas only for games", () => {
    for (const block of [FOLLOW_UP_SUGGESTIONS_BLOCK, CORE_SYSTEM_BLOCK]) {
      expect(block).toMatch(/2 or 3/);
      expect(block).toMatch(/under 6 words/);
      expect(block).toMatch(/ONLY (?:for an actual game|when it really is a game)/);
    }
    expect(FOLLOW_UP_SUGGESTIONS_BLOCK).not.toMatch(/exactly 3 suggestions/);
  });
});
