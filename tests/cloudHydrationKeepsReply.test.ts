// Regression — a finished reply must survive cloud hydration.
//
// Reported symptom: with a provider added by API key, the answer appeared, then
// vanished seconds later and the bubble turned into "response interrupted" /
// "unknown error". In the live database every such attempt was left as
// `status:"streaming"` with 0 characters: the browser-side (BYOK) reply path
// wrote the final message only to Dexie, never to PostgreSQL. `hydrateUserData`
// then mapped that blank cloud row over the finished local message and the
// loader flagged the result as `error.interrupted`.
//
// These tests pin the mapping rule: an empty cloud body may never overwrite a
// finished local reply; a cloud body with real content still wins.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cloudDtoToMessage } from "@/lib/cloudDb";
import { flagInterruptedMessages } from "@/lib/interrupted";
import type { Message } from "@/lib/types";

const row = (over: Record<string, unknown> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  conversation_id: "22222222-2222-4222-8222-222222222222",
  parent_id: null,
  role: "assistant" as const,
  content: "",
  reasoning: null,
  files: [],
  status: "streaming" as const,
  tokens_used: 0,
  model_id: "claude-haiku-5.5",
  created_at: "2026-12-03T09:59:39.298Z",
  ...over,
});

const localFinished: Message = {
  id: "11111111-1111-4111-8111-111111111111",
  chatId: "22222222-2222-4222-8222-222222222222",
  role: "assistant",
  content: "سلام! چطور می‌توانم کمک کنم؟",
  parentId: null,
  attachments: [],
  status: "completed",
  stats: { latencyMs: 1200, tokensIn: 20, tokensOut: 12, finishReason: "stop" },
  createdAt: Date.parse("2026-12-03T09:59:39.298Z"),
};

describe("cloud hydration never deletes a finished reply", () => {
  it("keeps the local text when the cloud row is still an empty streaming placeholder", () => {
    const merged = cloudDtoToMessage(row() as never, localFinished);
    expect(merged.content).toBe(localFinished.content);
    expect(merged.status).toBe("completed");
    expect(merged.stats).toEqual(localFinished.stats);
    expect(merged.error).toBeUndefined();
  });

  it("keeps the local text when the cloud row is an empty error row", () => {
    const merged = cloudDtoToMessage(row({ status: "error" }) as never, localFinished);
    expect(merged.content).toBe(localFinished.content);
    expect(merged.status).toBe("completed");
  });

  it("still adopts cloud content when the server actually has the reply", () => {
    const merged = cloudDtoToMessage(
      row({ content: "پاسخ از سرور", status: "completed", tokens_used: 42 }) as never,
      localFinished,
    );
    expect(merged.content).toBe("پاسخ از سرور");
    expect(merged.status).toBe("completed");
  });

  it("an empty local placeholder is still replaced by the cloud reply (normal hydration)", () => {
    const localStreaming: Message = { ...localFinished, content: "", status: "streaming", stats: undefined };
    const merged = cloudDtoToMessage(row({ content: "متن کامل", status: "completed" }) as never, localStreaming);
    expect(merged.content).toBe("متن کامل");
    expect(merged.status).toBe("completed");
  });

  it("a genuinely interrupted local reply with text is not blanked either", () => {
    const interrupted: Message = {
      ...localFinished,
      status: "interrupted",
      error: { kind: "unknown", message: "error.interrupted" },
    };
    const merged = cloudDtoToMessage(row() as never, interrupted);
    expect(merged.content).toBe(localFinished.content);
  });

  it("an empty cloud row for an empty local row stays empty (no invented text)", () => {
    const localEmpty: Message = { ...localFinished, content: "", status: "completed" };
    const merged = cloudDtoToMessage(row({ status: "completed" }) as never, localEmpty);
    expect(merged.content).toBe("");
  });
});

// Structural guard: every place that finalises an assistant message must also
// mirror it to PostgreSQL. Adding a new generation path that only writes Dexie
// is exactly how the "reply vanishes on reload" bug was introduced.
describe("every final assistant write is mirrored to the cloud", () => {
  it("each db.messages.put(finished|failed) is followed by upsertCloudMessage", () => {
    const source = readFileSync(new URL("../src/stores/chats.ts", import.meta.url), "utf8");
    const lines = source.split("\n");
    const missing: string[] = [];
    lines.forEach((line, index) => {
      if (!/await db\.messages\.put\((?:finished|failed)\);/.test(line)) return;
      const window = lines.slice(index, index + 12).join("\n");
      if (!window.includes("upsertCloudMessage(")) missing.push(`line ${index + 1}: ${line.trim()}`);
    });
    expect(missing).toEqual([]);
  });
});

// Regression — a finished reply must not be relabelled as an interruption.
//
// The finished-message objects in three generation paths (two router paths and
// the BYOK path) never set `status`, so they inherited `"streaming"` from the
// placeholder they spread. The text, `stats` and the cloud row were all correct,
// yet the loader saw `status === "streaming"` and stamped `error.interrupted`:
// the answer stayed on screen with a bogus "قطع شد" line under it.
describe("a delivered reply is never flagged as interrupted", () => {
  const delivered: Message = {
    id: "33333333-3333-4333-8333-333333333333",
    chatId: "44444444-4444-4444-8444-444444444444",
    role: "assistant",
    content: "پاسخ کامل مدل",
    parentId: null,
    attachments: [],
    status: "streaming",
    stats: { latencyMs: 900, tokensIn: 10, tokensOut: 5, finishReason: "stop" },
    createdAt: 1,
  };

  it("promotes a completed body left as `streaming` instead of flagging it", async () => {
    const [message] = await flagInterruptedMessages([delivered]);
    expect(message!.status).toBe("completed");
    expect(message!.error).toBeUndefined();
  });

  it("still flags an empty streaming placeholder (a real interruption)", async () => {
    const [message] = await flagInterruptedMessages([{ ...delivered, content: "", stats: undefined }]);
    expect(message!.status).toBe("interrupted");
    expect(message!.error?.message).toBe("error.interrupted");
  });

  it("still flags a body with text but no stats (nothing settled the stream)", async () => {
    const [message] = await flagInterruptedMessages([{ ...delivered, stats: undefined }]);
    expect(message!.status).toBe("interrupted");
  });

  it("never rewrites an in-flight message that is the active stream", async () => {
    const [message] = await flagInterruptedMessages([{ ...delivered, content: "…", stats: undefined }], delivered.id);
    expect(message!.status).toBe("streaming");
  });
});
