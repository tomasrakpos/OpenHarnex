import { describe, expect, it } from "vitest";
import {
  buildModeASystemPrompt,
  buildModeBSystemPrompt,
  FOLLOW_UP_SUGGESTIONS_BLOCK,
  SKILL_INJECTION_MARKER,
} from "../functions/api/_lib/skills";
import type { SkillSelectionResult } from "../functions/api/_lib/skills/types";
import {
  extractFollowUpSuggestions,
  stripFollowUpSuggestions,
} from "../src/lib/followUpSuggestions";

function makeSelection(category: "website" | "game" | "chat" | "deep_thinking"): SkillSelectionResult {
  return {
    category,
    selected: [
      {
        id: "taste-skill",
        name: "taste-skill",
        category,
        priority: 1,
        core: true,
        content: "# Taste\nSignature skill body",
        tokens: 8,
        truncated: false,
      },
    ],
    candidateMetadata: [],
    totalTokens: 8,
    maxTokens: 14000,
    mode: "direct",
    skippedDueToBudget: [],
  };
}

describe("follow-up suggestions — parser", () => {
  it("extracts 3 suggestions and strips the footer from the visible text", () => {
    const raw =
      'Here is your landing page.\n\n<openbeni-suggestions>["Add a mobile drawer","Debounce the search box","Connect a Supabase table"]</openbeni-suggestions>';
    const { text, suggestions } = extractFollowUpSuggestions(raw);
    expect(suggestions).toEqual([
      "Add a mobile drawer",
      "Debounce the search box",
      "Connect a Supabase table",
    ]);
    expect(text).toBe("Here is your landing page.");
    expect(text).not.toContain("openbeni-suggestions");
  });

  it("handles multi-line JSON footers and Persian text", () => {
    const raw =
      'نتیجه آماده است.\n<openbeni-suggestions>\n["هدر را سرمه‌ای کن","جستجوی لحظه‌ای اضافه کن","به Supabase وصلش کن"]\n</openbeni-suggestions>\n';
    const { text, suggestions } = extractFollowUpSuggestions(raw);
    expect(suggestions).toHaveLength(3);
    expect(suggestions[0]).toBe("هدر را سرمه‌ای کن");
    expect(text).toBe("نتیجه آماده است.");
  });

  it("returns empty suggestions and strips the footer when the JSON is malformed", () => {
    const raw = 'Done.\n<openbeni-suggestions>[not valid json</openbeni-suggestions>';
    const { text, suggestions } = extractFollowUpSuggestions(raw);
    expect(suggestions).toEqual([]);
    expect(text).toBe("Done.");
  });

  it("hides a trailing in-flight partial footer while streaming", () => {
    const raw = 'Here is the game.\n<openbeni-suggestions>["Add double';
    const { text, suggestions } = extractFollowUpSuggestions(raw);
    expect(suggestions).toEqual([]);
    expect(text).toBe("Here is the game.");
  });

  it("caps at 3 unique suggestions and normalizes bullet prefixes", () => {
    const raw =
      'Ship it.\n<openbeni-suggestions>["- First step","1. Second step","• Third step","Fourth step","first step"]</openbeni-suggestions>';
    const { suggestions } = extractFollowUpSuggestions(raw);
    expect(suggestions).toEqual(["First step", "Second step", "Third step"]);
  });

  it("passes content through untouched when no footer exists", () => {
    const raw = "Plain answer with `code` and a list.\n- one\n- two";
    const { text, suggestions } = extractFollowUpSuggestions(raw);
    expect(text).toBe(raw);
    expect(suggestions).toEqual([]);
  });

  it("stripFollowUpSuggestions removes only the footer (export path)", () => {
    const raw =
      'Body text.\n\n<openbeni-suggestions>["a next step","another next step","third next step"]</openbeni-suggestions>';
    expect(stripFollowUpSuggestions(raw)).toBe("Body text.");
  });
});

describe("follow-up suggestions — system prompt injection", () => {
  it("Mode A appends the suggestions instruction for website and game only", () => {
    for (const category of ["website", "game"] as const) {
      const prompt = buildModeASystemPrompt(makeSelection(category));
      expect(prompt).toContain(SKILL_INJECTION_MARKER);
      expect(prompt).toContain(FOLLOW_UP_SUGGESTIONS_BLOCK);
      expect(prompt).toContain("<openbeni-suggestions>");
    }
    for (const category of ["chat", "deep_thinking"] as const) {
      const prompt = buildModeASystemPrompt(makeSelection(category));
      expect(prompt).toContain(SKILL_INJECTION_MARKER);
      expect(prompt).not.toContain(FOLLOW_UP_SUGGESTIONS_BLOCK);
    }
  });

  function makeMeta(id: string, category: "website" | "game" | "chat") {
    return {
      id,
      name: id,
      description: `${id} description`,
      license: "MIT",
      category,
      priority: 1,
      core: true,
      tags: [category],
      estimatedTokens: 100,
      skillPath: `${id}/SKILL.md`,
      references: [],
    };
  }

  it("Mode B appends the suggestions instruction for website and game only", () => {
    const websitePrompt = buildModeBSystemPrompt({
      ...makeSelection("website"),
      candidateMetadata: [makeMeta("taste-skill", "website")],
    });
    expect(websitePrompt).toContain(FOLLOW_UP_SUGGESTIONS_BLOCK);

    const gamePrompt = buildModeBSystemPrompt({
      ...makeSelection("game"),
      candidateMetadata: [makeMeta("arcade-game-loops", "game")],
    });
    expect(gamePrompt).toContain(FOLLOW_UP_SUGGESTIONS_BLOCK);

    const chatPrompt = buildModeBSystemPrompt({
      ...makeSelection("chat"),
      candidateMetadata: [makeMeta("natural-chat", "chat")],
    });
    expect(chatPrompt).toContain("read_skill");
    expect(chatPrompt).not.toContain(FOLLOW_UP_SUGGESTIONS_BLOCK);
  });
});
