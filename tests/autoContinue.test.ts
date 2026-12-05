// The flow that fixes "it answers, the page is blank, I ask to fix it, it is blank again":
// a reply cut off by the length limit (or a connection that just ended inside a file) is finished by the app.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>();
  const table = () => ({
    put: vi.fn(async () => undefined),
    bulkPut: vi.fn(async () => undefined),
    update: vi.fn(async () => 1),
    get: vi.fn(async () => undefined),
    where: () => ({ equals: () => ({ toArray: async () => [], sortBy: async () => [], delete: async () => 0, modify: async () => 0 }) }),
  });
  return { ...real, db: { messages: table(), chats: table(), versions: table(), attachments: table(), transaction: async (_m: string, _t: unknown, fn: () => unknown) => fn() } };
});

import { useChatsStore } from "../src/stores/chats";
import { useProvidersStore } from "../src/stores/providers";
import type { AIModel, Chat, Message, Provider } from "../src/lib/types";

const provider = { id: "p1", name: "P", baseUrl: "https://api.example.com/v1", apiFormat: "openai", enabled: true, favorite: false, order: 0, auth: { header: "Authorization", prefix: "Bearer " }, extraHeaders: {}, timeoutMs: 45000, useProxy: false, paths: {}, hasKey: true, createdAt: 1, updatedAt: 1 } as unknown as Provider;
const model = { id: "m1", providerId: "p1", modelId: "vendor/model", displayName: "M", enabled: true, locked: false, favorite: false, order: 0, capabilities: [], tier: "free", pricingTier: "free", source: "preset", createdAt: 1, updatedAt: 1 } as unknown as AIModel;
const chat: Chat = { id: "c1", title: "t", providerId: "p1", modelId: "m1", systemPrompt: "", params: { temperature: 0.7, topP: 1, maxTokens: 4096 }, currentLeafId: "a1", createdAt: 1, updatedAt: 1, pinned: false } as unknown as Chat;

const user: Message = { id: "u1", chatId: "c1", role: "user", content: "after the login form add a chat room", parentId: null, attachments: [], createdAt: 1, status: "completed" };
const cutOff = (finishReason: string, content: string): Message => ({
  id: "a1", chatId: "c1", role: "assistant", content, parentId: "u1", attachments: [], createdAt: 2, status: "completed", stats: { finishReason },
});

const HALF = "Added the chat room.\n\n```html index.html\n<!doctype html><html><body><div id=\"app\"></div><script>\nfunction send(msg) {\n  if (!msg) {";
const REST = "\n    return;\n  }\n  log(msg);\n}\n</script></body></html>\n```\nDone.";

type Call = { thread: Message[]; seed?: { content?: string } };

/** A stand-in for one streaming attempt: appends what the "model" wrote and records how it ended. */
function installFakeModel(replies: Array<{ text: string; finish: string }>) {
  const calls: Call[] = [];
  let n = 0;
  useChatsStore.setState({
    streamOnce: vi.fn(async (_chat, _provider, _model, thread, assistantId, seed) => {
      calls.push({ thread, seed });
      const reply = replies[Math.min(n, replies.length - 1)]!;
      n += 1;
      useChatsStore.setState((state) => ({
        messages: state.messages.map((m) =>
          m.id === assistantId ? { ...m, content: `${seed?.content ?? ""}${reply.text}`, status: "completed" as const, stats: { finishReason: reply.finish } } : m,
        ),
        streaming: null,
      }));
    }),
  });
  return calls;
}

beforeEach(() => {
  useProvidersStore.setState({ providers: [provider], models: [model] });
  useChatsStore.setState({ chats: [chat], activeChatId: "c1", messages: [user, cutOff("length", HALF)], streaming: null, error: null });
});

describe("finishing a cut-off reply", () => {
  it("keeps asking the model to carry on until the file is complete, and stitches the pieces into one reply", async () => {
    const calls = installFakeModel([{ text: REST, finish: "stop" }]);
    await useChatsStore.getState().finishCutOffReply("a1");

    expect(calls).toHaveLength(1);
    const final = useChatsStore.getState().messages.find((m) => m.id === "a1")!;
    expect(final.content).toBe(HALF + REST);
    expect(final.stats?.finishReason).toBe("stop");
    // The model was shown the end of what it wrote, as part of the user's own request.
    const last = calls[0]!.thread.at(-1)!;
    expect(last.role).toBe("user");
    expect(last.content).toContain("after the login form add a chat room");
    expect(last.content).toContain("if (!msg) {");
    expect(calls[0]!.seed?.content).toBe(HALF);
  });

  it("goes more than one round when the model runs out of room again, then stops", async () => {
    const calls = installFakeModel([
      { text: "\n    return;\n  }\n  render(history); // the part of the chat handler that was still missing\n  const rest = (", finish: "length" },
      { text: "msg);\n}\n</script></body></html>\n```\nDone.", finish: "stop" },
    ]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls).toHaveLength(2);
    expect(useChatsStore.getState().messages.find((m) => m.id === "a1")!.stats?.finishReason).toBe("stop");
  });

  it("gives up after a few rounds instead of paying for ever", async () => {
    const calls = installFakeModel([{ text: "\n// more and more and more code that never ends\n", finish: "length" }]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls.length).toBeGreaterThan(1);
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  it("stops when a round adds nothing (no progress)", async () => {
    const calls = installFakeModel([{ text: "", finish: "length" }]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls).toHaveLength(1);
  });

  it("leaves a reply that finished normally alone", async () => {
    useChatsStore.setState({ messages: [user, cutOff("stop", HALF + REST)] });
    const calls = installFakeModel([{ text: "unused", finish: "stop" }]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls).toHaveLength(0);
  });

  it("does not continue a reply the user stopped", async () => {
    useChatsStore.setState({ messages: [user, cutOff("aborted", HALF)] });
    const calls = installFakeModel([{ text: REST, finish: "stop" }]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls).toHaveLength(0);
  });

  it("continues a connection that just ended inside a file, but not a plain answer that lacked an ending", async () => {
    const callsA = installFakeModel([{ text: REST, finish: "stop" }]);
    useChatsStore.setState({ messages: [user, cutOff("unterminated", HALF)] });
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(callsA).toHaveLength(1);

    useChatsStore.setState({ messages: [user, cutOff("unterminated", "Sure, here is how it works: you add a form.")] });
    const callsB = installFakeModel([{ text: "x", finish: "stop" }]);
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(callsB).toHaveLength(0);
  });

  it("does not keep going once the user has moved to another chat", async () => {
    const calls = installFakeModel([{ text: REST, finish: "stop" }]);
    useChatsStore.setState({ activeChatId: "other" });
    await useChatsStore.getState().finishCutOffReply("a1");
    expect(calls).toHaveLength(0);
  });
});

describe("the manual Continue button", () => {
  it("also finishes the reply completely (it loops like the automatic one)", async () => {
    const calls = installFakeModel([
      { text: "\n    return;\n  }\n  log(", finish: "length" },
      { text: "msg);\n}\n</script></body></html>\n```\nDone.", finish: "stop" },
    ]);
    await useChatsStore.getState().continueMessage("a1");
    expect(calls).toHaveLength(2);
    expect(useChatsStore.getState().messages.find((m) => m.id === "a1")!.stats?.finishReason).toBe("stop");
  });
});

describe("streamInto (what send and regenerate call)", () => {
  it("finishes a reply that was cut off by the length limit without the user doing anything", async () => {
    useChatsStore.setState({
      messages: [user, { id: "a1", chatId: "c1", role: "assistant", content: "", parentId: "u1", attachments: [], createdAt: 2, status: "streaming" }],
    });
    const calls = installFakeModel([
      { text: HALF, finish: "length" },
      { text: REST, finish: "stop" },
    ]);
    await useChatsStore.getState().streamInto(chat, provider, model, [user], "a1");

    expect(calls).toHaveLength(2);
    const final = useChatsStore.getState().messages.find((m) => m.id === "a1")!;
    expect(final.content).toBe(HALF + REST);
    expect(final.stats?.finishReason).toBe("stop");
  });

  it("does nothing extra for a reply that finished normally", async () => {
    useChatsStore.setState({
      messages: [user, { id: "a1", chatId: "c1", role: "assistant", content: "", parentId: "u1", attachments: [], createdAt: 2, status: "streaming" }],
    });
    const calls = installFakeModel([{ text: "All done.", finish: "stop" }]);
    await useChatsStore.getState().streamInto(chat, provider, model, [user], "a1");
    expect(calls).toHaveLength(1);
  });
});
