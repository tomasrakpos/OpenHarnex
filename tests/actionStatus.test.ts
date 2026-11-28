import { describe, expect, it } from "vitest";
import { generateActionStatus } from "../src/lib/actionStatus";

describe("generateActionStatus", () => {
  it("matches the spec examples", () => {
    expect(generateActionStatus("یک ناوبر آبی بساز", "fa")).toBe("در حال طراحی و کدنویسی نوبار…");
    expect(generateActionStatus("از این سایت اطلاعات دربیار", "fa")).toBe("در حال واکشی و تحلیل اطلاعات از آدرس مقصد…");
    expect(generateActionStatus("مشکل این فرم رو حل کن", "fa")).toContain("فرم");
  });

  it("produces English statuses for English prompts", () => {
    expect(generateActionStatus("Build a blue navbar", "en")).toBe("Designing and coding the navbar…");
    expect(generateActionStatus("Scrape this page and extract the data", "en")).toBe("Fetching and analyzing the page…");
    expect(generateActionStatus("fix the login form", "en")).toBe("Building the auth flow and login form…");
  });

  it("auto-detects Persian from the prompt even when UI language is English", () => {
    expect(generateActionStatus("یک بازی پک‌من بساز", "en")).toBe("در حال ساخت و پیاده‌سازی بازی…");
  });

  it("matches finance, research, chatroom, scoring and character intents", () => {
    expect(generateActionStatus("قیمت دلار چند شد؟", "fa")).toBe("در حال استعلام نرخ و اطلاعات مالی…");
    expect(generateActionStatus("what is the bitcoin price", "en")).toBe("Fetching rates and financial data…");
    expect(generateActionStatus("در مورد react تحقیق کن", "fa")).toBe("در حال جستجو و تحلیل نتایج وب…");
    expect(generateActionStatus("یک چتروم به پروژه اضافه کن", "fa")).toBe("در حال طراحی و کدنویسی سیستم چت‌روم…");
    expect(generateActionStatus("add leaderboard and score logic", "en")).toBe("Implementing the scoring logic…");
    expect(generateActionStatus("دکمه های کاراکتر رو بساز", "fa")).toBe("در حال طراحی کنترل‌های کاراکتر…");
  });

  it("uses mode-aware fallbacks for website and game builds", () => {
    expect(generateActionStatus("make it pop", "en", "website")).toBe("Building and applying changes to the project…");
    expect(generateActionStatus("make it pop", "en", "game")).toBe("Developing the game logic and physics…");
    expect(generateActionStatus("اینو بهتر کن", "fa", "website")).toBe("در حال توسعه ساختار و اعمال تغییرات روی پروژه…");
  });

  it("falls back to calm generic statuses instead of the old static phrase", () => {
    expect(generateActionStatus("hello there", "en")).toBe("Preparing the answer…");
    expect(generateActionStatus("سلام", "fa")).toBe("در حال آماده‌سازی پاسخ…");
    expect(generateActionStatus("write a function that sorts users", "en")).toBe("Writing the code…");
  });
});
