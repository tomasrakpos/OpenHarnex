import { describe, expect, it } from "vitest";
import { FUZZY_MIN_SCORE, fuzzyScore, normalizeSearchText } from "../src/lib/fuzzy";

describe("normalizeSearchText", () => {
  it("unifies Persian/Arabic letter variants and strips diacritics + tatweel/ZWNJ", () => {
    expect(normalizeSearchText("کتاب")).toBe("کتاب");
    expect(normalizeSearchText("كيفيت")).toBe("کیفیت");
    expect(normalizeSearchText("نمی‌شود")).toBe("نمیشود");
    expect(normalizeSearchText("کشــور")).toBe("کشور");
    expect(normalizeSearchText("کامپیوترِ شخصی")).toBe("کامپیوتر شخصی");
    expect(normalizeSearchText("مُعَلِّم")).toBe("معلم");
    expect(normalizeSearchText("  Hello   World ")).toBe("hello world");
  });
});

describe("fuzzyScore", () => {
  it("scores exact/prefix/substring matches above zero", () => {
    expect(fuzzyScore("landing page", "landing page")).toBe(100);
    expect(fuzzyScore("land", "landing page redesign")).toBeGreaterThanOrEqual(80);
    expect(fuzzyScore("page", "landing page redesign")).toBeGreaterThan(0);
  });

  it("matches Persian queries regardless of ZWNJ usage", () => {
    expect(fuzzyScore("نمیشود", "این کار نمی‌شود انجام شود")).toBeGreaterThan(0);
    expect(fuzzyScore("نمی‌شود", "این کار نمیشود انجام شود")).toBeGreaterThan(0);
  });

  it("returns 0 for unrelated junk", () => {
    expect(fuzzyScore("zzzqqq", "landing page redesign")).toBe(0);
    expect(fuzzyScore("پرتقال", "design system tokens")).toBe(0);
  });

  it("requires at least FUZZY_MIN_SCORE for a real hit", () => {
    expect(fuzzyScore("design tokens", "full design tokens spec")).toBeGreaterThanOrEqual(FUZZY_MIN_SCORE);
  });

  it("ranks more relevant targets higher", () => {
    const targetA = fuzzyScore("dashboard", "analytics dashboard for sales");
    const targetB = fuzzyScore("dashboard", "database migration checklist");
    expect(targetA).toBeGreaterThan(targetB);
  });
});
