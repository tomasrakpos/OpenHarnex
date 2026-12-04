/**
 * B7 — intent routing acceptance tests (audit v2 §5.2 B7).
 * chat is the default; only an explicit build request or an edit follow-up on an
 * existing project is "build". "یه سایت چیه؟" (what is a website?) is CHAT.
 */
import { describe, expect, it } from "vitest";
import {
  classifyBuildIntent,
  detectBuildIntent,
  isSimpleChatTurn,
} from "../src/lib/buildIntent";

const u = (content: string) => [{ role: "user", content }];

describe("B7 routing: the spec's exact examples", () => {
  it('"سلام" is chat (a greeting, not a build)', () => {
    expect(classifyBuildIntent(u("سلام")).intent).toBe("chat");
  });
  it('"خوبی؟" is chat', () => {
    expect(classifyBuildIntent(u("خوبی؟")).intent).toBe("chat");
  });
  it("a general question is chat", () => {
    expect(classifyBuildIntent(u("what's the capital of France?")).intent).toBe("chat");
    expect(classifyBuildIntent(u("پایتخت فرانسه کجاست؟")).intent).toBe("chat");
  });
  it('"برام فرم لاگین بساز" is build', () => {
    expect(classifyBuildIntent(u("برام فرم لاگین بساز")).intent).toBe("build");
  });
  it('"یه سایت چیه؟" is CHAT, not build (a question about websites)', () => {
    expect(classifyBuildIntent(u("یه سایت چیه؟")).intent).toBe("chat");
    expect(detectBuildIntent(u("یه سایت چیه؟"))).toBe(false);
  });
  it("a follow-up edit on an existing project is build", () => {
    expect(classifyBuildIntent(u("دکمه را قرمز کن"), { hasProject: true }).intent).toBe("build");
    expect(classifyBuildIntent(u("add a contact section"), { hasProject: true }).intent).toBe("build");
    expect(classifyBuildIntent(u("make the hero darker"), { hasProject: true }).intent).toBe("build");
  });
});

describe("B7 routing: build signals (Persian + English)", () => {
  const buildCases = [
    "یک وب‌سایت فروشگاهی بساز",
    "برام یک بازی بساز",
    "طراحی کن یک لندینگ پیج",
    "Build a high-craft SaaS landing page with smooth React animations inspired by Stripe",
    "Help me build a 2D platformer game in Godot with GDScript character movement",
    "Build a portfolio website",
    "make me a login form",
    "create a dashboard for my sales",
    "I want a website for my bakery",
    "can you build a snake game?",
    "یه چت روم بساز",
    "یک لوگوی سه بعدی برای برندم بساز",
  ];
  for (const text of buildCases) {
    it(`build: ${text.slice(0, 48)}`, () => {
      expect(classifyBuildIntent(u(text)).intent).toBe("build");
    });
  }
});

describe("B7 routing: chat defaults and edge cases", () => {
  const chatCases = [
    "سلام",
    "سلام دوست من",
    "درود",
    "hi",
    "hey there",
    "good morning",
    "خوبی؟",
    "چطوری؟",
    "how are you?",
    "what's up?",
    "ممنون",
    "thanks!",
    "یه سایت چیه؟",
    "what is a website?",
    "what's a landing page?",
    "explain the difference between flexbox and grid",
    "چرا آسمان آبی است؟",
    "معنی responsive چیست؟",
    "what's the capital of France?",
    "translate hello to Persian",
  ];
  for (const text of chatCases) {
    it(`chat: ${text.slice(0, 48)}`, () => {
      expect(classifyBuildIntent(u(text)).intent).toBe("chat");
    });
  }

  it("an empty conversation defaults to chat", () => {
    expect(classifyBuildIntent([]).intent).toBe("chat");
    expect(classifyBuildIntent(u("")).intent).toBe("chat");
  });

  it("uses the LATEST user turn, not an older build request", () => {
    const messages = [
      { role: "user", content: "برام یک سایت بساز" },
      { role: "assistant", content: "```html index.html\n<!doctype html><html><body>hi</body></html>\n```" },
      { role: "user", content: "what is CSS?" },
    ];
    // No project flag passed and the latest turn is a question → chat.
    expect(classifyBuildIntent(messages).intent).toBe("chat");
  });

  it("the surgical element-edit marker does not skew intent", () => {
    expect(
      classifyBuildIntent(u("[OPENBENI_ELEMENT_EDIT] make the button blue"), { hasProject: true }).intent,
    ).toBe("build");
  });
});

describe("B7: isSimpleChatTurn skips the paid classifier only for obvious chat", () => {
  it("greetings and short social turns are simple chat", () => {
    expect(isSimpleChatTurn("سلام")).toBe(true);
    expect(isSimpleChatTurn("Hey there! How's your day going?")).toBe(true);
    expect(isSimpleChatTurn("خوبی؟")).toBe(true);
    expect(isSimpleChatTurn("thanks")).toBe(true);
  });
  it("a short general question is simple chat", () => {
    expect(isSimpleChatTurn("what's the capital of France?")).toBe(true);
    expect(isSimpleChatTurn("یه سایت چیه؟")).toBe(true);
  });
  it("a build request is NOT simple chat", () => {
    expect(isSimpleChatTurn("برام فرم لاگین بساز")).toBe(false);
    expect(isSimpleChatTurn("Build a portfolio website")).toBe(false);
  });
  it("a complex analytical question is NOT simple chat (falls through to deep_thinking)", () => {
    expect(
      isSimpleChatTurn(
        "Analyze the distributed consensus trade-offs between Raft, Multi-Paxos, and deterministic state-machine replication under WAN tail-latency spikes.",
      ),
    ).toBe(false);
  });
});