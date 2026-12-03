/**
 * Phase E — resuming a reply that was cut off by a refresh.
 *
 * Two halves must both be in place for "partial text survives a reload":
 *
 *   1. server — the client posts an interrupt beacon on pagehide/unload, and the
 *      handler PATCHes the message row to `status="interrupted"` WITH the text
 *      generated so far (otherwise the row stays `streaming` and empty);
 *   2. client — the store flushes the partial reply to IndexedDB every second
 *      and once more on pagehide, and flags stale rows as interrupted.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

describe("server-side interrupt persistence", () => {
  const src = read("functions/api/_lib/conversationsHandler.ts");

  it("marks the streaming message interrupted and stores the partial content", () => {
    const block = src.slice(
      src.indexOf('if (sub === "interrupt" && request.method === "POST")'),
      src.indexOf("if (sub === \"artifacts\")"),
    );
    expect(block).toContain('status: "interrupted"');
    expect(block).toContain("if (partialContent !== undefined) patch.content = partialContent;");
    // Scoped to the caller's conversation so a beacon cannot touch other users' rows.
    expect(block).toContain("conversation_id=${eq(conversationId)}");
  });

  it("marks every still-streaming row of the conversation when no id is given", () => {
    const block = src.slice(
      src.indexOf('if (sub === "interrupt" && request.method === "POST")'),
      src.indexOf("if (sub === \"artifacts\")"),
    );
    expect(block).toContain("messages?conversation_id=${eq(conversationId)}&status=eq.streaming");
  });
});

describe("client-side interrupt beacon", () => {
  const store = read("src/stores/chats.ts");
  const cloudDb = read("src/lib/cloudDb.ts");

  it("sends the beacon on pagehide/visibilitychange while streaming", () => {
    const flush = store.slice(store.indexOf("function flushOnLeave(): void {"), store.indexOf('window.addEventListener("pagehide", flushOnLeave);'));
    expect(flush).toContain("flushPartialToDexie");
    expect(flush).toContain("sendCloudInterruptBeacon(streaming.chatId");
    expect(flush).toContain("content: streaming.content || partial?.content");
    expect(store).toContain('window.addEventListener("pagehide", flushOnLeave);');
    expect(store).toContain('document.addEventListener("visibilitychange"');
  });

  it("uses sendBeacon with a fetch keepalive fallback and the stream's access token", () => {
    expect(cloudDb).toContain("navigator.sendBeacon(endpoint, blob)");
    expect(cloudDb).toContain("keepalive: true");
    expect(cloudDb).toContain("access_token=${encodeURIComponent(token)}");
    expect(store).toContain("activeStreamAccessToken");
  });
});

describe("interrupted rows are surfaced after a reload", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("flags an assistant row that has partial content but never finished", async () => {
    const put = vi.fn(async () => "id");
    vi.doMock("@/db", () => ({ db: { messages: { put } } }));
    const { flagInterruptedMessages } = await import("@/lib/interrupted");

    const [row] = await flagInterruptedMessages([
      {
        id: "m1",
        chatId: "c1",
        role: "assistant",
        content: "the first half of the answer",
        parentId: null,
        attachments: [],
        createdAt: 1,
        status: "streaming",
      } as Parameters<typeof flagInterruptedMessages>[0][number],
    ]);

    // Partial text is preserved, not replaced with an empty bubble.
    expect(row?.content).toBe("the first half of the answer");
    expect(row?.status).toBe("interrupted");
    expect(row?.error?.message).toBe("error.interrupted");
    vi.doUnmock("@/db");
  });
});
