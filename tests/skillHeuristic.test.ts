import { describe, expect, it } from "vitest";
import { inferSkillFromText, inferSkillFromMessages } from "../src/lib/skillHeuristic";

describe("inferSkillFromText", () => {
  it("routes an explicit Persian game request to game", () => {
    expect(inferSkillFromText("برام یک بازی ساده بساز")).toBe("game");
    expect(inferSkillFromText("یک بازی فضایی با کانواس بساز")).toBe("game");
  });

  it("routes explicit English game requests to game", () => {
    expect(inferSkillFromText("Build me a small arcade game")).toBe("game");
    expect(inferSkillFromText("make a tetris clone")).toBe("game");
  });

  it("routes explicit website requests to website", () => {
    expect(inferSkillFromText("برای من یک وب‌سایت بساز")).toBe("website");
    expect(inferSkillFromText("design a landing page for my product")).toBe("website");
  });

  it("returns null for ordinary conversation", () => {
    expect(inferSkillFromText("سلام، حالت چطوره؟")).toBeNull();
    expect(inferSkillFromText("what is the capital of France?")).toBeNull();
  });

  it("prefers the higher-signal family on ties between game and website", () => {
    // two game mentions beat one website mention
    expect(inferSkillFromText("build a game for my website, a game with levels")).toBe("game");
  });
});

describe("inferSkillFromMessages", () => {
  it("keys off the latest user message", () => {
    const messages = [
      { role: "user", content: "برام یک بازی بساز" },
      { role: "assistant", content: "..." },
      { role: "user", content: "دکمه پرش را اضافه کن" },
    ];
    // follow-up has no keyword; earlier explicit turn carries the signal
    expect(inferSkillFromMessages(messages)).toBe("game");
  });

  it("does not flip to website from an older assistant statement", () => {
    const messages = [
      { role: "assistant", content: "این وب‌سایت است" },
      { role: "user", content: "یک بازی بساز" },
    ];
    expect(inferSkillFromMessages(messages)).toBe("game");
  });

  it("returns null when no user turn mentions a project", () => {
    const messages = [
      { role: "user", content: "سلام" },
      { role: "user", content: "خوبی؟" },
    ];
    expect(inferSkillFromMessages(messages)).toBeNull();
  });
});
