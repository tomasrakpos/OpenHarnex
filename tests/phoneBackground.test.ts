// The phone-in-your-pocket scenario, end to end through the real store and the real stream client:
// the connection dies in the middle of a reply (the user switched apps), and the reply is finished by itself.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/db/vault", () => ({ getProviderKey: async () => "sk-test-key-123456", saveProviderKey: async () => undefined, removeProviderKey: async () => undefined }));
vi.mock("@/lib/urlRouter", () => ({ navigateToConversation: vi.fn(), navigateToLobby: vi.fn(), parseChatIdFromPath: () => null }));

import { useChatsStore } from "../src/stores/chats";
import { useAuthStore } from "../src/stores/auth";
import { useProvidersStore } from "../src/stores/providers";
import type { AIModel, Chat, Message, Provider } from "../src/lib/types";

const provider = { id: "p1", name: "P", baseUrl: "https://api.example.com/v1", apiFormat: "openai", enabled: true, favorite: false, order: 0, auth: { header: "Authorization", prefix: "Bearer " }, extraHeaders: {}, timeoutMs: 45000, useProxy: false, paths: {}, hasKey: true, createdAt: 1, updatedAt: 1 } as unknown as Provider;
const model = { id: "m1", providerId: "p1", modelId: "vendor/model", displayName: "M", enabled: true, locked: false, favorite: false, order: 0, capabilities: [], tier: "free", pricingTier: "free", source: "preset", createdAt: 1, updatedAt: 1 } as unknown as AIModel;
const chat: Chat = { id: "c1", title: "t", providerId: "p1", modelId: "m1", systemPrompt: "", params: { temperature: 0.7, topP: 1, maxTokens: 4096 }, currentLeafId: "a1", createdAt: 1, updatedAt: 1, pinned: false } as unknown as Chat;

const enc = new TextEncoder();
const frame = (text: string, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: finish }] })}\n\n`;

const u1: Message = { id: "u1", chatId: "c1", role: "user", content: "Design a login form", parentId: null, attachments: [], createdAt: 1, status: "completed" };
const a1: Message = { id: "a1", chatId: "c1", role: "assistant", content: "Done.\n\n```html index.html\n<!doctype html><html><body><form id=\"login\"></form></body></html>\n```\n", parentId: "u1", attachments: [], createdAt: 2, status: "completed", stats: { finishReason: "stop" } };

const FIRST_HALF = "Added the chat room.\n\n```html index.html\n<!doctype html><html><body><form id=\"login\"></form><div id=\"chat\"></div>\n<script>\nfunction send(msg) {\n  if (!msg) {";
const SECOND_HALF = "\n    return;\n  }\n  document.getElementById('chat').append(msg);\n}\n</script></body></html>\n```\nDone.";

let providerCalls: Array<{ messages: Array<{ role: string; content: string }> }> = [];

/** A provider whose first answer is cut off by a dying connection, and whose second answer completes it. */
function installNetwork(script: Array<"drop" | "ok-rest" | "ok-full">) {
  providerCalls = [];
  let n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/preview-intent")) return new Response(JSON.stringify({ needsPreview: true, category: "website" }), { status: 200, headers: { "content-type": "application/json" } });
      if (!url.includes("api.example.com")) return new Response("{}", { status: 404 });
      providerCalls.push(JSON.parse(String(init?.body)));
      const step = script[Math.min(n, script.length - 1)]!;
      n += 1;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (step === "drop") {
            controller.enqueue(enc.encode(frame(FIRST_HALF)));
            // The phone froze the connection: the read fails part-way through the reply.
            setTimeout(() => controller.error(new TypeError("network error")), 5);
            return;
          }
          controller.enqueue(enc.encode(frame(step === "ok-rest" ? SECOND_HALF : FIRST_HALF + SECOND_HALF)));
          controller.enqueue(enc.encode(frame("", "stop")));
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }),
  );
}

const lastAssistant = () => useChatsStore.getState().messages.filter((m) => m.role === "assistant").at(-1)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  useProvidersStore.setState({ providers: [provider], models: [model] });
  useAuthStore.setState({ signedIn: true } as never);
  useChatsStore.setState({ chats: [chat], activeChatId: "c1", messages: [u1, a1], streaming: null, error: null, attachments: [] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the connection dies in the middle of a reply", () => {
  it("the user comes back and the reply is finished by itself, in one piece", async () => {
    installNetwork(["drop", "ok-rest"]);
    const sending = useChatsStore.getState().send("after the login form add a chat room");
    await vi.advanceTimersByTimeAsync(50);
    await sending;

    // Right after the drop: what was written is kept, nothing is lost.
    expect(lastAssistant().content).toContain("function send(msg) {");
    expect(lastAssistant().content).not.toContain("document.getElementById('chat')");
    expect(providerCalls).toHaveLength(1);

    // The user is back (the page is visible and online): no tap needed.
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(50);

    expect(providerCalls).toHaveLength(2);
    const final = lastAssistant();
    expect(final.content).toBe(FIRST_HALF + SECOND_HALF);
    expect(final.status).toBe("completed");
    expect(final.stats?.finishReason).toBe("stop");
    expect(final.error).toBeUndefined();
    // The second request showed the model how its reply ended, as part of the user's own request.
    const continuation = providerCalls[1]!.messages.filter((m) => m.role === "user").at(-1)!.content;
    expect(continuation).toContain("after the login form add a chat room");
    expect(continuation).toContain("function send(msg) {");
    expect(continuation).toContain("Write ONLY what is missing");
  });

  it("gives up after a few tries and leaves the Continue button (a real outage must not loop)", async () => {
    installNetwork(["drop"]);
    const sending = useChatsStore.getState().send("after the login form add a chat room");
    await vi.advanceTimersByTimeAsync(50);
    await sending;
    for (let i = 0; i < 12; i += 1) await vi.advanceTimersByTimeAsync(10_000);
    // 1 original + at most 3 automatic tries
    expect(providerCalls.length).toBeLessThanOrEqual(4);
    expect(providerCalls.length).toBeGreaterThanOrEqual(2);
    expect(lastAssistant().content).toContain("function send(msg) {");
    expect(lastAssistant().status).not.toBe("streaming");
  });

  it("does not resume a reply when the user has sent something new in the meantime", async () => {
    installNetwork(["drop", "ok-full"]);
    const sending = useChatsStore.getState().send("after the login form add a chat room");
    await vi.advanceTimersByTimeAsync(50);
    await sending;
    expect(providerCalls).toHaveLength(1);
    // The user types something else before the app resumed anything.
    const second = useChatsStore.getState().send("never mind, make the page blue");
    await vi.advanceTimersByTimeAsync(2_500);
    await second;
    await vi.advanceTimersByTimeAsync(10_000);
    // The new message is answered; the old reply was not continued on top of it.
    const userMessages = providerCalls.map((c) => c.messages.filter((m) => m.role === "user").at(-1)!.content);
    expect(userMessages.filter((text) => text.includes("Write ONLY what is missing")).length).toBe(0);
  });
});

describe("a reply the model cut off at its length limit", () => {
  it("is finished without any tap, and a build request asked for room for a whole page", async () => {
    providerCalls = [];
    let n = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/api/preview-intent")) return new Response(JSON.stringify({ needsPreview: true, category: "website" }), { status: 200, headers: { "content-type": "application/json" } });
        providerCalls.push(JSON.parse(String(init?.body)));
        const first = n === 0;
        n += 1;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(enc.encode(frame(first ? FIRST_HALF : SECOND_HALF)));
              controller.enqueue(enc.encode(frame("", first ? "length" : "stop")));
              controller.enqueue(enc.encode("data: [DONE]\n\n"));
              controller.close();
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        );
      }),
    );
    const sending = useChatsStore.getState().send("after the login form add a chat room");
    await vi.advanceTimersByTimeAsync(100);
    await sending;
    await vi.advanceTimersByTimeAsync(500);

    expect(providerCalls).toHaveLength(2);
    expect((providerCalls[0] as unknown as { max_tokens: number }).max_tokens).toBeGreaterThanOrEqual(16_384); // not 4096
    expect(lastAssistant().content).toBe(FIRST_HALF + SECOND_HALF);
    expect(lastAssistant().stats?.finishReason).toBe("stop");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";

describe("the automatic resume is tied to the user coming back", () => {
  const store = readFileSync(path.resolve(__dirname, "../src/stores/chats.ts"), "utf8");
  it("listens for the page becoming visible, the network returning, and a page restored from the back/forward cache", () => {
    expect(store).toContain('document.addEventListener("visibilitychange", nudge)');
    expect(store).toContain('window.addEventListener("online", nudge)');
    expect(store).toContain('window.addEventListener("pageshow", nudge)');
  });
  it("only nudges while the page is actually visible", () => {
    expect(store).toMatch(/const nudge = \(\) => \{\s*if \(document\.visibilityState === "visible"\) resumeCoordinator\.nudge\(\);/);
  });
});
