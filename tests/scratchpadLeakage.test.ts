import { describe, expect, it } from "vitest";
import {
  buildModeASystemPrompt,
  FOLLOW_UP_SUGGESTIONS_BLOCK,
} from "../functions/api/_lib/skills";
import type { SkillSelectionResult } from "../functions/api/_lib/skills/types";
import { extractFollowUpSuggestions } from "../src/lib/followUpSuggestions";
import {
  createStreamSafetySanitizer,
  sanitizeScratchpadLeakage,
} from "../src/lib/streamSanitizer";

function makeWebsiteSelection(): SkillSelectionResult {
  return {
    category: "website",
    selected: [
      {
        id: "taste-skill",
        name: "taste-skill",
        category: "website",
        priority: 1,
        core: true,
        content: "# Taste Skill\nHigh-craft layout rules.",
        tokens: 12,
        truncated: false,
      },
      {
        id: "impeccable",
        name: "impeccable",
        category: "website",
        priority: 2,
        core: true,
        content: "# Impeccable\nTypography and spacing.",
        tokens: 10,
        truncated: false,
      },
    ],
    candidateMetadata: [],
    totalTokens: 22,
    maxTokens: 14000,
    mode: "direct",
    skippedDueToBudget: [],
  };
}

describe("Chain-of-Thought & Scratchpad Anti-Leakage", () => {
  it("1. injects strict CRITICAL OUTPUT RULE silent-thinking instructions in buildModeASystemPrompt", () => {
    const prompt = buildModeASystemPrompt(makeWebsiteSelection());
    expect(prompt).toContain(
      'CRITICAL OUTPUT RULE: NEVER output your internal thoughts, scratchpad deliberations, translation of the user\'s prompt, or meta-commentary about which skill, file, or rule you are following',
    );
    expect(prompt).toContain('"The user says..."');
    expect(prompt).toContain('"Given the context, I\'m supposed to use SKILL 1..."');
    expect(prompt).toContain('"Let me draft..."');
    expect(prompt).toContain(
      "Your thinking must be completely silent. Start your response IMMEDIATELY with the Persian conversational answer and the code/files.",
    );
  });

  it("2. enforces silent generation in FOLLOW_UP_SUGGESTIONS_BLOCK (no word-count calculations out loud)", () => {
    expect(FOLLOW_UP_SUGGESTIONS_BLOCK).toContain("<openbeni-suggestions>");
    expect(FOLLOW_UP_SUGGESTIONS_BLOCK).toMatch(/word-count calculations/i);
    expect(FOLLOW_UP_SUGGESTIONS_BLOCK).toMatch(/silently/i);
    expect(FOLLOW_UP_SUGGESTIONS_BLOCK).toMatch(/ONLY the final `<openbeni-suggestions>` tag/i);
  });

  it("3. strips 'The user says...' and 'Given the context...' scratchpad token-by-token during live streaming without a single flash", () => {
    const rawResponse = [
      'The user says: "یک صفحه لاگین مدرن بساز" which means build a modern login page.\n',
      "Given the context, I'm supposed to use SKILL 1: taste-skill and SKILL 2: impeccable.\n",
      "Rules:\n- Do NOT greet with سلام.\n- Output clean Persian + complete HTML.\n",
      "Let me draft the response now.\n\n",
      "طراحی صفحه ورود مدرن با اعتبارسنجی هم‌زمان و پشتیبانی راست‌به‌چپ آماده شد:\n\n",
      "```html index.html\n<!doctype html>\n<html lang=\"fa\" dir=\"rtl\"><body>فرم ورود</body></html>\n```\n\n",
      "Now let me generate 3 follow-up suggestions, each at most 8 words:\n",
      '1. "افزودن حالت تاریک و روشن" (5 words)\n',
      '2. "اتصال فرم به سرور" (4 words)\n',
      '3. "افزودن ورود با گوگل" (4 words)\n',
      '<openbeni-suggestions>["افزودن حالت تاریک و روشن","اتصال فرم به سرور","افزودن ورود با گوگل"]</openbeni-suggestions>',
    ].join("");

    const sanitizer = createStreamSafetySanitizer();
    // Stream in tiny 4-character chunks to verify zero flicker at every frame
    for (let i = 0; i < rawResponse.length; i += 4) {
      const chunk = rawResponse.slice(i, i + 4);
      const liveVisible = sanitizer.push(chunk);
      expect(liveVisible).not.toContain("The user says");
      expect(liveVisible).not.toContain("Given the context");
      expect(liveVisible).not.toContain("SKILL 1");
      expect(liveVisible).not.toContain("Let me draft");
      expect(liveVisible).not.toContain("Now let me generate 3 follow-up suggestions");
      expect(liveVisible).not.toContain("(5 words)");
    }

    const finalized = sanitizer.finalize(rawResponse);
    expect(finalized.startsWith("طراحی صفحه ورود مدرن")).toBe(true);
    expect(finalized).toContain("```html index.html");
    expect(finalized).not.toContain("The user says");
    expect(finalized).not.toContain("Given the context");
    expect(finalized).not.toContain("Now let me generate");

    const { text, suggestions } = extractFollowUpSuggestions(finalized);
    expect(text.startsWith("طراحی صفحه ورود مدرن")).toBe(true);
    expect(text).toContain("```html index.html");
    expect(text).not.toContain("openbeni-suggestions");
    expect(suggestions).toEqual([
      "افزودن حالت تاریک و روشن",
      "اتصال فرم به سرور",
      "افزودن ورود با گوگل",
    ]);
  });

  it("4. ignores echoed Persian prompt lines right under 'The user says:' when followed by more scratchpad", () => {
    const raw = [
      "The user says:",
      "یک بازی پک‌من بساز",
      "Given the context, active skill category is game. I should build an HTML5 canvas arcade game.",
      "",
      "بازی آرکید پک‌من با کنترل کیبورد و لمس آماده اجراست:",
      "",
      "```html index.html",
      "<canvas id='game'></canvas>",
      "```",
    ].join("\n");

    const cleaned = sanitizeScratchpadLeakage(raw, { isStreaming: false });
    expect(cleaned.startsWith("بازی آرکید پک‌من")).toBe(true);
    expect(cleaned).not.toContain("یک بازی پک‌من بساز");
    expect(cleaned).not.toContain("Given the context");
  });

  it("5. strips <think> and <scratchpad> tags while preserving <plan> and normal English/Persian replies", () => {
    const withThink =
      "<think>\nThe user wants a portfolio.\n</think>\n<plan>\n- ساخت هدر\n</plan>\n\n```html index.html\n<h1>Hi</h1>\n```";
    expect(sanitizeScratchpadLeakage(withThink)).toBe(
      "<plan>\n- ساخت هدر\n</plan>\n\n```html index.html\n<h1>Hi</h1>\n```",
    );

    // Normal English technical replies starting with "The ..." must NEVER be stripped
    const normalUiReply = "The user interface uses CSS Grid with responsive breakpoints.";
    const s = createStreamSafetySanitizer();
    s.push("The");
    s.push(" user ");
    const afterDiverge = s.push("interface uses CSS Grid with responsive breakpoints.");
    expect(afterDiverge).toBe(normalUiReply);
    expect(s.finalize()).toBe(normalUiReply);

    // Normal Persian reply streams from chunk 1 with zero delay
    const faSanitizer = createStreamSafetySanitizer();
    expect(faSanitizer.push("ساختار ")).toBe("ساختار ");
    expect(faSanitizer.push("پروژه آماده شد.")).toBe("ساختار پروژه آماده شد.");
  });
});

// Regression — a COMPLETED reply must never be sanitized away to nothing.
//
// Reported symptom: the model's answer appeared for a couple of seconds, then the
// bubble was replaced by "response interrupted / unknown error" and the text was
// gone. The server had in fact finished and billed the reply; the client threw it
// away because the final sanitize pass returned "" when the whole reply happened
// to look like an English scratchpad with no line it recognised as the answer.
describe("a finished reply is never reduced to an empty message", () => {
  it("keeps the raw text when the stripper finds no recognised answer line", () => {
    const reply = "The user is asking for help. Here is a good answer: hello";
    const visible = sanitizeScratchpadLeakage(reply, { isStreaming: false });
    expect(visible.length).toBeGreaterThan(0);
    expect(visible).toContain("Here is a good answer");
  });

  it("still hides that same preamble while the reply is streaming", () => {
    const reply = "The user is asking for help. Here is a good answer: hello";
    expect(sanitizeScratchpadLeakage(reply, { isStreaming: true })).toBe("");
  });

  it("a real scratchpad followed by an answer is still trimmed to the answer", () => {
    const reply = "The user says: build a login form\n\nGiven the context, I should use HTML.\n\nSure, here is your login form.";
    const visible = sanitizeScratchpadLeakage(reply, { isStreaming: false });
    expect(visible).toContain("here is your login form");
    expect(visible).not.toContain("The user says");
  });

  it("finalize() of the streaming sanitizer is non-empty for a completed mixed reply", () => {
    const sanitizer = createStreamSafetySanitizer();
    sanitizer.push("The user is asking for help. ");
    sanitizer.push("Here is a good answer: hello");
    expect(sanitizer.finalize().length).toBeGreaterThan(0);
  });

  it("an actually empty completion still stays empty (no invented text)", () => {
    expect(sanitizeScratchpadLeakage("", { isStreaming: false })).toBe("");
    // Whitespace-only output carries no answer: it must not become a message.
    expect(sanitizeScratchpadLeakage("   \n  ", { isStreaming: false }).trim()).toBe("");
  });
});
