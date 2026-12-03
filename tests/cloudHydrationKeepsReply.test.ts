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
import { describe, expect, it } from "vitest";
import { cloudDtoToMessage } from "@/lib/cloudDb";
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
