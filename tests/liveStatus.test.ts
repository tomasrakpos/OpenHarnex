// Two-stage live status: "Thinking…" before the first chunk, then the dynamic
// action (model <status> tag → stream signals → prompt verb/object fallback).
import { describe, expect, it } from "vitest";
import {
  deriveTaskStatus,
  getStatusPhase,
  parseStatusTags,
  resolveLiveStatus,
  sanitizeStatus,
  stripStatusTags,
} from "../src/lib/liveStatus";
import { createStreamSafetySanitizer } from "../src/lib/streamSanitizer";
import { CORE_SYSTEM_BLOCK, LIVE_STATUS_RULE, injectSkillSystemPrompt } from "../functions/api/_lib/skills/injection";
import { enrichChatInputsWithCodeState } from "../src/lib/iterativePayload";

describe("Stage 1 — instant Thinking", () => {
  it("is 'thinking' from send until the first stream chunk, for any prompt", () => {
    expect(getStatusPhase({ isStreaming: true, content: "", reasoning: "" })).toBe("thinking");
    expect(getStatusPhase({ isStreaming: true })).toBe("thinking");
    for (const prompt of ["برام لندینگ پیج بساز", "build me a shop", "سلام"]) {
      expect(resolveLiveStatus({ phase: "thinking", userPrompt: prompt, lang: "fa" })).toBe("در حال فکر کردن…");
      expect(resolveLiveStatus({ phase: "thinking", userPrompt: prompt, lang: "en" })).toBe("Thinking…");
    }
  });

  it("is idle when nothing is streaming", () => {
    expect(getStatusPhase({ isStreaming: false, content: "x" })).toBe("idle");
  });
});

describe("Stage 2 — switch to the dynamic action", () => {
  it("first text, reasoning, or a status tag alone switches to 'action'", () => {
    expect(getStatusPhase({ isStreaming: true, content: "ح" })).toBe("action");
    expect(getStatusPhase({ isStreaming: true, content: "", reasoning: "planning" })).toBe("action");
    // The tag is stripped from content, so content can still be empty.
    expect(getStatusPhase({ isStreaming: true, content: "", liveStatus: "در حال ساخت فروشگاه…" })).toBe("action");
  });

  it("a model <status> tag wins over every heuristic", () => {
    const status = resolveLiveStatus({
      phase: "action",
      userPrompt: "برام لندینگ پیج بساز",
      lang: "fa",
      liveStatus: "در حال ساخت فروشگاه…",
      streamText: "```html index.html\n<html>",
    });
    expect(status).toBe("در حال ساخت فروشگاه…");
  });

  it("without a tag, derives the task from the user's verbs and keywords", () => {
    expect(resolveLiveStatus({ phase: "action", userPrompt: "برام لندینگ پیج بساز", lang: "fa" })).toBe("در حال ساخت لندینگ پیج…");
    expect(deriveTaskStatus("یه فروشگاه اینترنتی با سبد خرید بساز")).toBe("در حال ساخت فروشگاه اینترنتی…");
    expect(deriveTaskStatus("لطفا کدهای سبد خرید رو بنویس")).toBe("در حال نوشتن کدهای سبد خرید…");
    expect(deriveTaskStatus("می‌خوام یه سایت فروشگاهی بسازی")).toBe("در حال ساخت سایت فروشگاهی…");
    expect(deriveTaskStatus("مشکل فرم ورود رو درست کن")).toBe("در حال رفع مشکل فرم ورود…");
    expect(deriveTaskStatus("build me a landing page with a pricing table")).toBe("Building a landing page…");
    expect(deriveTaskStatus("Please write the checkout code for my store")).toBe("Writing the checkout code…");
    expect(deriveTaskStatus("fix it")).toBeNull();
    expect(deriveTaskStatus("قیمت دلار چنده؟")).toBeNull();
  });

  it("falls back to the curated rules, ending in 'preparing the answer'", () => {
    expect(resolveLiveStatus({ phase: "action", userPrompt: "سلام خوبی؟", lang: "fa" })).toBe("در حال آماده‌سازی پاسخ…");
    expect(resolveLiveStatus({ phase: "action", userPrompt: "hi there", lang: "en" })).toBe("Preparing the answer…");
  });

  it("live stream signals still apply when the model sent no tag", () => {
    const status = resolveLiveStatus({
      phase: "action",
      userPrompt: "make it nicer",
      lang: "en",
      streamText: "Sure.\n\n```js cart.js\nconst x = 1;",
    });
    expect(status).toBe("Coding cart.js…");
  });
});

describe("<status> tag protocol — never shown in chat", () => {
  it("extracts and strips a complete tag at the start", () => {
    const r = parseStatusTags("<status>در حال ساخت فروشگاه…</status>\n\nحتماً! این فروشگاه شماست.");
    expect(r.status).toBe("در حال ساخت فروشگاه…");
    expect(r.text).toBe("حتماً! این فروشگاه شماست.");
  });

  it("hides a half-typed tag while streaming (no flicker of raw markup)", () => {
    for (const partial of ["<", "<st", "<status", "<status>", "<status>در حال سا"]) {
      const r = parseStatusTags(partial, { streaming: true });
      expect(r.text, partial).toBe("");
      expect(r.status, partial).toBeNull();
    }
    expect(parseStatusTags("متن <stat", { streaming: true }).text).toBe("متن ");
  });

  it("the latest tag wins; tags inside code fences are left alone", () => {
    const raw = "<status>Planning…</status>\nIntro\n```html index.html\n<status>real markup</status>\n```\n<status>Writing styles…</status>\nDone";
    const r = parseStatusTags(raw);
    expect(r.status).toBe("Writing styles…");
    expect(r.text).toContain("<status>real markup</status>");
    expect(r.text.startsWith("Intro")).toBe(true);
    expect(r.text).not.toContain("Planning…");
  });

  it("an unclosed tag never swallows the answer", () => {
    const r = parseStatusTags("<status>در حال ساخت سایت…\nحتماً! این هم سایت.");
    expect(r.status).toBe("در حال ساخت سایت…");
    expect(r.text).toBe("حتماً! این هم سایت.");
  });

  it("sanitizes status text (single line, no markup, capped)", () => {
    expect(sanitizeStatus("  **در حال**\n ساخت `کد`  ")).toBe("در حال ساخت کد");
    expect(sanitizeStatus("x".repeat(200))!.length).toBeLessThanOrEqual(80);
    expect(sanitizeStatus("")).toBeNull();
    expect(stripStatusTags("no tags here")).toBe("no tags here");
  });

  it("stream sanitizer strips tags chunk by chunk and exposes the live status", () => {
    const s = createStreamSafetySanitizer();
    const chunks = ["<sta", "tus>در حال ساخت", " فروشگاه…</sta", "tus>\n\nحتماً!", " این فروشگاه شماست."];
    const seen: string[] = [];
    for (const c of chunks) seen.push(s.push(c));
    for (const v of seen) expect(v).not.toMatch(/<\/?sta|status>/);
    expect(s.getLiveStatus()).toBe("در حال ساخت فروشگاه…");
    expect(seen.at(-1)).toBe("حتماً! این فروشگاه شماست.");
    expect(s.finalize()).toBe("حتماً! این فروشگاه شماست.");
    s.reset();
    expect(s.getLiveStatus()).toBeNull();
  });

  it("the model is instructed to send the tag on server AND BYOK BUILD paths", () => {
    expect(CORE_SYSTEM_BLOCK).toContain(LIVE_STATUS_RULE);
    // B7: the live-status protocol is a BUILD contract; plain chat does not get it.
    const server = injectSkillSystemPrompt([{ role: "user" as const, content: "یک سایت بساز" }], "");
    expect(String(server[0]?.content)).toContain(LIVE_STATUS_RULE);
    const byok = enrichChatInputsWithCodeState([{ role: "user", content: "یک سایت بساز" }], null);
    expect(String(byok[0]?.content)).toContain(LIVE_STATUS_RULE);
    expect(LIVE_STATUS_RULE).toMatch(/<status>.*<\/status>/);
    const chat = injectSkillSystemPrompt([{ role: "user" as const, content: "سلام" }], "", { intent: "chat" });
    expect(String(chat[0]?.content)).not.toContain(LIVE_STATUS_RULE);
  });
});
