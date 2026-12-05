import { describe, expect, it } from "vitest";
import { UNTERMINATED_FINISH, endsMidFile, recordedFinishReason, replyIsCutOff } from "../src/lib/cutOff";

const page = (tail: string) => `Added the chat room.\n\n\`\`\`html index.html\n<!doctype html><html><body><div id="app"></div>${tail}`;
const reply = (content: string, finishReason?: string, status: "completed" | "interrupted" | "error" | "streaming" = "completed") => ({
  role: "assistant" as const,
  content,
  status,
  stats: finishReason === undefined ? undefined : { finishReason },
});

describe("recordedFinishReason", () => {
  it("keeps a real finish reason", () => {
    expect(recordedFinishReason({ finishReason: "stop", terminated: true, text: "x" })).toBe("stop");
    expect(recordedFinishReason({ finishReason: "length", terminated: true, text: "x" })).toBe("length");
  });
  it("marks a stream that just stopped, but only when it produced text", () => {
    expect(recordedFinishReason({ terminated: false, text: "half a page" })).toBe(UNTERMINATED_FINISH);
    expect(recordedFinishReason({ terminated: false, text: "   " })).toBeUndefined();
    expect(recordedFinishReason({ terminated: true, text: "ok" })).toBeUndefined();
    expect(recordedFinishReason({ text: "older server, no flag" })).toBeUndefined();
  });
});

describe("endsMidFile", () => {
  it("is true for a reply that stops inside an unfinished file", () => {
    expect(endsMidFile(page("<script>function go() {"))).toBe(true);
    expect(endsMidFile(page(""))).toBe(true);
  });
  it("is false for a complete file whose closing fence was forgotten", () => {
    expect(endsMidFile(page("</body></html>"))).toBe(false);
  });
  it("is false when every fence is closed, and for plain text", () => {
    expect(endsMidFile(`${page("</body></html>")}\n\`\`\`\nDone.`)).toBe(false);
    expect(endsMidFile("Just an answer, no code at all.")).toBe(false);
    expect(endsMidFile("")).toBe(false);
  });
});

describe("replyIsCutOff", () => {
  it("a reply that stopped at the length limit is cut off, wherever it stopped", () => {
    expect(replyIsCutOff(reply(page("<script>let a"), "length"))).toBe(true);
    expect(replyIsCutOff(reply("A long essay that ran out of room", "max_tokens"))).toBe(true);
  });
  it("an unterminated stream is cut off only when it plainly stops in the middle of a file", () => {
    expect(replyIsCutOff(reply(page("<script>let a"), UNTERMINATED_FINISH))).toBe(true);
    expect(replyIsCutOff(reply("Sure, here is the answer.", UNTERMINATED_FINISH))).toBe(false);
    expect(replyIsCutOff(reply(`${page("</body></html>")}\n\`\`\`\nDone.`, UNTERMINATED_FINISH))).toBe(false);
  });
  it("a normal stop, a user stop, an empty reply, a live stream and a user message are never cut off", () => {
    expect(replyIsCutOff(reply(page("<script>let a"), "stop"))).toBe(false);
    expect(replyIsCutOff(reply(page("<script>let a"), "aborted"))).toBe(false);
    expect(replyIsCutOff(reply("", "length"))).toBe(false);
    expect(replyIsCutOff(reply(page("<script>let a"), "length", "streaming"))).toBe(false);
    expect(replyIsCutOff({ ...reply(page("<script>let a"), "length"), role: "user" as never })).toBe(false);
  });
  it("a reply without any recorded ending is left alone (older replies, plain answers)", () => {
    expect(replyIsCutOff(reply(page("<script>let a")))).toBe(false);
  });
});

import { CONTINUATION_TAIL_CHARS, buildContinuationThread } from "../src/lib/cutOff";
import type { Message } from "../src/lib/types";

const msg = (over: Partial<Message>): Message => ({ id: "m", chatId: "c", role: "user", content: "", parentId: null, attachments: [], createdAt: 1, ...over });

describe("buildContinuationThread", () => {
  const request = msg({ id: "u1", content: "after the login form add a chat room" });

  it("puts the end of the cut-off reply and the instruction into the user's own message (roles keep alternating)", () => {
    const thread = buildContinuationThread([msg({ id: "u0", content: "design a login form" }), msg({ id: "a0", role: "assistant", content: "done" }), request], "```html index.html\n<script>function send() {", "c");
    expect(thread.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const last = thread[thread.length - 1]!;
    expect(last.id).toBe("u1");
    expect(last.content.startsWith("after the login form add a chat room")).toBe(true);
    expect(last.content).toContain("function send() {");
    expect(last.content).toContain("Write ONLY what is missing");
  });

  it("shows only the end of a long reply, not all of it", () => {
    const partial = `START-MARKER${"x".repeat(CONTINUATION_TAIL_CHARS * 3)}END-MARKER`;
    const last = buildContinuationThread([request], partial, "c").at(-1)!;
    expect(last.content).toContain("END-MARKER");
    expect(last.content).not.toContain("START-MARKER");
    expect(last.content).toContain("earlier part omitted");
    expect(last.content.length).toBeLessThan(CONTINUATION_TAIL_CHARS + 1500);
  });

  it("does not touch the original thread or the stored messages", () => {
    const parent = [request];
    buildContinuationThread(parent, "partial", "c");
    expect(parent[0]!.content).toBe("after the login form add a chat room");
  });

  it("adds its own user message when the thread does not end with one", () => {
    const thread = buildContinuationThread([msg({ id: "a", role: "assistant", content: "hi" })], "partial", "c");
    expect(thread.map((m) => m.role)).toEqual(["assistant", "user"]);
  });
});
