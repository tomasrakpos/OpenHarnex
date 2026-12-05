// Tests for buildApiInputs compaction: oversized site-building threads must
// stay sendable (server caps: 32k/message, 160k total) while keeping the
// latest project snapshot in context.
import { describe, expect, it } from "vitest";
import { buildApiInputs } from "@/stores/chats";
import type { Attachment, Message, Provider, AIModel } from "@/lib/types";

const provider = {} as Provider;
const model = {} as AIModel;
const noAttachments = new Map<string, Attachment>();

function msg(overrides: Partial<Message>): Message {
  return {
    id: overrides.id ?? Math.random().toString(36).slice(2),
    chatId: "chat",
    role: "user",
    content: "",
    parentId: null,
    attachments: [],
    createdAt: Date.now(),
    ...overrides,
  };
}

function bigSite(size: number): string {
  const body = "x".repeat(size);
  return `Here is your site!\n\n\`\`\`html index.html\n<!doctype html><html><body>\n${body}\n</body></html>\n\`\`\``;
}

describe("buildApiInputs compaction", () => {
  it("pins the latest project files before the user's message even in small threads (iterative building)", async () => {
    const thread = [
      msg({ role: "user", content: "build me a site" }),
      msg({ role: "assistant", content: "sure! ```html index.html\n<p>hi</p>\n```" }),
      msg({ role: "user", content: "add a chatroom after the login form" }),
    ];
    const out = await buildApiInputs(thread, noAttachments, provider, model);
    const finalUser = out[out.length - 1]!;
    expect(finalUser.role).toBe("user");
    expect(finalUser.content).toContain("add a chatroom after the login form");
    expect(finalUser.content).toContain("=== CURRENT ACTIVE CODE STATE ===");
    expect(finalUser.content).toContain("index.html");
    expect(finalUser.content).toContain("<p>hi</p>");
    expect(finalUser.content).toContain("DO NOT rewrite from scratch");
  });

  it("leaves plain chat threads (no project files in history) untouched", async () => {
    const thread = [
      msg({ role: "user", content: "hello" }),
      msg({ role: "assistant", content: "hi! how can I help?" }),
      msg({ role: "user", content: "tell me a joke" }),
    ];
    const out = await buildApiInputs(thread, noAttachments, provider, model);
    expect(out.map((m) => m.content)).toEqual(thread.map((m) => m.content));
  });

  it("slims an oversized assistant message; the latest project is shown in full, split across messages that each stay under the server's 32k", async () => {
    const thread = [
      msg({ role: "user", content: "build me a site" }),
      msg({ role: "assistant", content: bigSite(34_000) }),
      msg({ role: "user", content: "change the hero headline to red" }),
    ];
    const out = await buildApiInputs(thread, noAttachments, provider, model);
    const assistant = out.find((m) => m.role === "assistant");
    expect(assistant).toBeDefined();
    expect(assistant!.content.length).toBeLessThan(2_000); // giant code block slimmed (the project travels once, below)
    const finalUser = out[out.length - 1]!;
    expect(finalUser.role).toBe("user");
    expect(finalUser.content).toContain("change the hero headline to red"); // newest intent verbatim
    // A 34 KB file used to be cut at 22 KB with a note; now the model sees all of it, in parts.
    const userText = out.filter((m) => m.role === "user").map((m) => m.content).join("\n");
    expect(userText).toContain("=== CURRENT ACTIVE CODE STATE ===");
    expect(userText).toContain("DO NOT rewrite from scratch");
    expect(userText).toContain("index.html");
    expect(userText).toContain("x".repeat(20_000));
    expect(userText).toContain("</body></html>"); // the end of the file is there too
    expect(userText).not.toContain("file truncated by context compaction");
    for (const m of out) expect(m.content.length).toBeLessThanOrEqual(30_000);
  });

  it("drops oldest turns when the whole thread exceeds the total budget, keeping the final user message", async () => {
    const thread: Message[] = [];
    for (let i = 0; i < 12; i += 1) {
      thread.push(msg({ role: "user", content: `question ${i} ${"q".repeat(4_000)}` }));
      thread.push(msg({ role: "assistant", content: `answer ${i} ${"a".repeat(9_000)}` }));
    }
    thread.push(msg({ role: "user", content: "FINAL QUESTION: tweak the button" }));
    const out = await buildApiInputs(thread, noAttachments, provider, model);
    const total = out.reduce((n, m) => n + m.content.length, 0);
    expect(total).toBeLessThanOrEqual(140_000);
    expect(out[out.length - 1]!.content).toContain("FINAL QUESTION");
    expect(out.length).toBeLessThan(thread.length);
  });
});
