// Tests for interrupted-stream recovery (interrupted.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "@/lib/types";

const put = vi.fn<(m: Message) => Promise<string>>(() => Promise.resolve("id"));
vi.mock("@/db", () => ({
  db: { messages: { put: (m: Message) => put(m) } },
}));

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    id: overrides.id ?? "msg-1",
    chatId: "chat-1",
    role: "assistant",
    content: "partial reply…",
    parentId: null,
    attachments: [],
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

beforeEach(() => {
  put.mockClear();
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("flagInterruptedMessages", () => {
  it("flags assistant messages without stats (interrupted streams) and persists the flag", async () => {
    const { flagInterruptedMessages } = await import("@/lib/interrupted");
    const input = [makeMessage()];
    const [out] = await flagInterruptedMessages(input);
    expect(out.error?.message).toBe("error.interrupted");
    expect(out.error?.kind).toBe("unknown");
    expect(out.content).toBe("partial reply…"); // partial text preserved
    expect(put).toHaveBeenCalledTimes(1);
  });

  it("leaves finished messages (with stats) untouched", async () => {
    const { flagInterruptedMessages } = await import("@/lib/interrupted");
    const finished = makeMessage({
      stats: {
        latencyMs: 1000,
        tokensIn: 10,
        tokensOut: 20,
        finishReason: "stop",
      },
    });
    const [out] = await flagInterruptedMessages([finished]);
    expect(out.error).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });

  it("leaves messages that already carry an error untouched", async () => {
    const { flagInterruptedMessages } = await import("@/lib/interrupted");
    const failed = makeMessage({ error: { kind: "rate-limit", message: "error.rateLimit" } });
    const [out] = await flagInterruptedMessages([failed]);
    expect(out.error?.kind).toBe("rate-limit");
    expect(put).not.toHaveBeenCalled();
  });

  it("ignores user and system messages", async () => {
    const { flagInterruptedMessages } = await import("@/lib/interrupted");
    const [userOut, systemOut] = await flagInterruptedMessages([
      makeMessage({ id: "u", role: "user" }),
      makeMessage({ id: "s", role: "system" }),
    ]);
    expect(userOut.error).toBeUndefined();
    expect(systemOut.error).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });

  it("never flags the assistant message that is actively streaming right now", async () => {
    const { flagInterruptedMessages } = await import("@/lib/interrupted");
    const active = makeMessage({ id: "live" });
    const [out] = await flagInterruptedMessages([active], "live");
    expect(out.error).toBeUndefined();
    expect(put).not.toHaveBeenCalled();
  });
});
