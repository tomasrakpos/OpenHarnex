// "Design a login form" -> "add a chat room" -> "this is a white page, fix it" -> "still white":
// what the model is shown at every step, built by the real request builders.
import { beforeEach, describe, expect, it, vi } from "vitest";

const storedVersions = vi.hoisted(() => ({ rows: [] as unknown[] }));
vi.mock("@/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/db")>();
  const table = (rows?: () => unknown[]) => ({
    put: vi.fn(async () => undefined),
    bulkPut: vi.fn(async () => undefined),
    update: vi.fn(async () => 1),
    get: vi.fn(async () => undefined),
    where: () => ({ equals: () => ({ toArray: async () => rows?.() ?? [], sortBy: async () => [], delete: async () => 0, modify: async () => 0 }) }),
  });
  return { ...real, db: { messages: table(), chats: table(), versions: table(() => storedVersions.rows), attachments: table(), transaction: async (_m: string, _t: unknown, fn: () => unknown) => fn() } };
});
vi.mock("@/lib/urlRouter", () => ({ navigateToConversation: vi.fn(), navigateToLobby: vi.fn(), parseChatIdFromPath: () => null }));

import { buildApiInputs, useChatsStore } from "../src/stores/chats";
import { enrichChatInputsWithCodeState, resolveLatestCodeState } from "../src/lib/iterativePayload";
import { useAuthStore } from "../src/stores/auth";
import { useProvidersStore } from "../src/stores/providers";
import type { AIModel, Attachment, Chat, Message, Provider } from "../src/lib/types";

const provider = { id: "p1", name: "P", baseUrl: "https://api.example.com/v1", apiFormat: "openai", enabled: true, favorite: false, order: 0, auth: { header: "Authorization", prefix: "Bearer " }, extraHeaders: {}, timeoutMs: 45000, useProxy: false, paths: {}, hasKey: true, createdAt: 1, updatedAt: 1 } as unknown as Provider;
const model = { id: "m1", providerId: "p1", modelId: "vendor/model", displayName: "M", enabled: true, locked: false, favorite: false, order: 0, capabilities: [], tier: "free", pricingTier: "free", source: "preset", createdAt: 1, updatedAt: 1 } as unknown as AIModel;
const noAttachments = new Map<string, Attachment>();

let n = 0;
const msg = (o: Partial<Message>): Message => ({ id: `m${n++}`, chatId: "c1", role: "user", content: "", parentId: null, attachments: [], createdAt: 1000 + n, status: "completed", ...o });

function css(rules: number): string {
  let out = "";
  for (let i = 0; i < rules; i += 1) out += `.card-${i} { display: flex; gap: ${8 + (i % 5) * 4}px; padding: ${12 + (i % 4) * 4}px; border-radius: ${6 + (i % 3) * 4}px; transition: transform .2s ease; }\n`;
  return out;
}
function js(fns: number, tag: string): string {
  let out = "";
  for (let i = 0; i < fns; i += 1) out += `function ${tag}${i}(event) {\n  const el = document.querySelector('#item-${i}');\n  if (!el) return;\n  el.classList.toggle('active');\n}\n`;
  return out;
}
const page = (size: number, marker: string) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${marker}</title><style>\n${css(Math.round(size / 330))}</style></head><body><form id="login"></form><script>\n${js(Math.round(size / 700), "h")}</script></body></html>\n`;
const asHtml = (content: string) => `Done!\n\n\`\`\`html index.html\n${content}\`\`\`\n`;

const LOGIN = page(9_000, "LOGIN-PAGE-MARKER");
const FULL = page(30_000, "CHAT-PAGE-MARKER");
const CUT = FULL.slice(0, Math.floor(FULL.length * 0.5)); // what a 4096-token answer could hold: no </html>

const u1 = msg({ role: "user", content: "Design a login form" });
const a1 = msg({ role: "assistant", content: asHtml(LOGIN), parentId: u1.id });
const u2 = msg({ role: "user", content: "after the login form add a chat room", parentId: a1.id });

async function requestFor(thread: Message[], m: AIModel = model) {
  const inputs = await buildApiInputs([...thread], noAttachments, provider, m);
  const code = await resolveLatestCodeState("c1", thread);
  return enrichChatInputsWithCodeState([{ role: "system", content: "" }, ...inputs], code);
}
const count = (messages: Array<{ content: string }>, needle: string) => messages.reduce((total, m) => total + m.content.split(needle).length - 1, 0);

describe("what the model sees, step by step", () => {
  it("step 2 (add a chat room): the login page is sent once, in full, with the request after it", async () => {
    const request = await requestFor([u1, a1, u2]);
    expect(count(request, "LOGIN-PAGE-MARKER")).toBe(1);
    const last = request[request.length - 1]!;
    expect(last.content).toContain("after the login form add a chat room");
    expect(last.content).toContain("LOGIN-PAGE-MARKER");
    for (const m of request) expect(m.content.length).toBeLessThanOrEqual(30_000);
    // The system message no longer repeats the project (it only names the rule that refers to it).
    expect(request[0]!.content).not.toContain("File: index.html (Version");
    expect(request[0]!.content).not.toContain("LOGIN-PAGE-MARKER");
  });

  it("the project history tells a model that joins late what was asked and built", async () => {
    const a2 = msg({ role: "assistant", content: asHtml(FULL), parentId: u2.id });
    const u3 = msg({ role: "user", content: "make the send button green", parentId: a2.id });
    const request = await requestFor([u1, a1, u2, a2, u3]);
    const last = request[request.length - 1]!.content;
    expect(last).toContain("PROJECT HISTORY");
    expect(last).toContain('"Design a login form" → wrote index.html');
    expect(last).toContain('"after the login form add a chat room" → wrote index.html');
    expect(count(request, "CHAT-PAGE-MARKER")).toBe(1);
    expect(count(request, "LOGIN-PAGE-MARKER")).toBe(0); // the old version is not sent again
  });

  it("step 3 ('this is a white page, fix it'): the reply that was cut off never becomes the base; the last complete page does", async () => {
    const a2 = msg({ role: "assistant", content: `Added the chat room.\n\n\`\`\`html index.html\n${CUT}`, parentId: u2.id, stats: { finishReason: "length" } });
    const u3 = msg({ role: "user", content: "this is a white page, please fix it", parentId: a2.id });
    const request = await requestFor([u1, a1, u2, a2, u3]);

    const last = request[request.length - 1]!.content;
    expect(last).toContain("this is a white page, please fix it");
    expect(last).toContain("LOGIN-PAGE-MARKER"); // the last COMPLETE page
    expect(last).toContain("</html>");
    expect(count(request, "CHAT-PAGE-MARKER")).toBe(0); // the half-written page is not offered as "the current project"
    // ... and the half-written page is not sent three times either: its code is not in the old answer.
    expect(request.find((m) => m.role === "assistant" && m.content.includes("Added the chat room"))!.content.length).toBeLessThan(2_000);
    const state = await resolveLatestCodeState("c1", [u1, a1, u2, a2, u3]);
    expect(state?.files[0]?.content).toContain("</html>");
  });

  it("a 25-turn project chat keeps every request visible (no silent 15-message cut)", async () => {
    const thread: Message[] = [];
    let parent: string | null = null;
    for (let i = 1; i <= 25; i += 1) {
      const user = msg({ role: "user", content: `request number ${i}`, parentId: parent });
      const assistant = msg({ role: "assistant", content: i === 1 ? asHtml(LOGIN) : `Handled request ${i}.`, parentId: user.id });
      thread.push(user, assistant);
      parent = assistant.id;
    }
    thread.push(msg({ role: "user", content: "request number 26", parentId: parent }));
    const request = await requestFor(thread);
    const everything = request.map((m) => m.content).join("\n");
    for (const i of [1, 2, 8, 14, 25, 26]) expect(everything).toContain(`request number ${i}`);
    expect(request.filter((m) => m.role !== "system").length).toBeGreaterThan(40);
  });

  it("a small-window model switched in halfway gets a request that fits it, and still learns what was built", async () => {
    const small = { ...model, contextWindow: 8_000 } as AIModel;
    const a2 = msg({ role: "assistant", content: asHtml(FULL), parentId: u2.id });
    const filler: Message[] = [];
    let parent = a2.id;
    for (let i = 0; i < 20; i += 1) {
      const user = msg({ role: "user", content: `tweak number ${i} ${"details ".repeat(150)}`, parentId: parent });
      const assistant = msg({ role: "assistant", content: `Tweaked ${i}. ${"notes ".repeat(120)}`, parentId: user.id });
      filler.push(user, assistant);
      parent = assistant.id;
    }
    const final = msg({ role: "user", content: "now rename the form id", parentId: parent });
    const request = await requestFor([u1, a1, u2, a2, ...filler, final], small);
    const total = request.reduce((sum, m) => sum + m.content.length, 0);
    expect(total).toBeLessThan(30_000 + 24_000 + 6_000);
    for (const m of request) expect(m.content.length).toBeLessThanOrEqual(30_000);
    const last = request[request.length - 1]!.content;
    expect(last).toContain("now rename the form id");
    expect(last).toContain("PROJECT HISTORY");
    expect(last).toContain("Design a login form");
    expect(last).toContain("index.html");
  });
});

describe("a stored 'latest version' does not beat the thread", () => {
  it("a version that holds only the files of the last partial edit (the old behaviour) cannot hide the rest of the project", async () => {
    storedVersions.rows = [{ id: "v9", chatId: "c1", messageId: "x", label: "v9", files: [{ path: "chat.js", language: "javascript", content: "ONLY-THE-LAST-EDIT()" }], version: 9, filePath: "chat.js", codeContent: "ONLY-THE-LAST-EDIT()", previewType: "html", isCurrent: true, createdAt: 99 }];
    try {
      const a2 = msg({ role: "assistant", content: asHtml(FULL), parentId: u2.id });
      const u3 = msg({ role: "user", content: "make the send button green", parentId: a2.id });
      const request = await requestFor([u1, a1, u2, a2, u3]);
      expect(count(request, "CHAT-PAGE-MARKER")).toBe(1);
      expect(count(request, "ONLY-THE-LAST-EDIT")).toBe(0);
      const state = await resolveLatestCodeState("c1", [u1, a1, u2, a2, u3]);
      expect(state?.files.map((f) => f.path)).toEqual(["index.html"]);
    } finally {
      storedVersions.rows = [];
    }
  });

  it("with no code in the thread at all, a stored version is still used (nothing is lost)", async () => {
    storedVersions.rows = [{ id: "v1", chatId: "c1", messageId: "x", label: "v1", files: [{ path: "index.html", language: "html", content: "STORED-ONLY-PAGE" }], version: 1, filePath: "index.html", codeContent: "STORED-ONLY-PAGE", previewType: "html", isCurrent: true, createdAt: 1 }];
    try {
      const state = await resolveLatestCodeState("c1", [msg({ role: "user", content: "hello" })]);
      expect(state?.codeContent).toBe("STORED-ONLY-PAGE");
    } finally {
      storedVersions.rows = [];
    }
  });
});

describe("send() attaches the new message to the real tip of the conversation", () => {
  const chat: Chat = {
    id: "c1", title: "t", providerId: "p1", modelId: "m1", systemPrompt: "",
    params: { temperature: 0.7, topP: 1, maxTokens: 4096 },
    // A stale pointer (it points at the user's question, not at the reply that followed it), as a sync or a reload can leave it.
    currentLeafId: u1.id, createdAt: 1, updatedAt: 1, pinned: false,
  } as unknown as Chat;

  beforeEach(() => {
    useProvidersStore.setState({ providers: [provider], models: [model] });
    useAuthStore.setState({ signedIn: true } as never);
  });

  it("the previous reply stays in the thread the model is given", async () => {
    useChatsStore.setState({ chats: [chat], activeChatId: "c1", messages: [u1, a1], streaming: null, error: null, attachments: [] });
    const seen: Message[][] = [];
    useChatsStore.setState({ streamInto: vi.fn(async (_c, _p, _m, thread) => void seen.push(thread)) });
    await useChatsStore.getState().send("add a chat room please");

    expect(seen).toHaveLength(1);
    const roles = seen[0]!.map((m) => m.role);
    expect(roles).toEqual(["user", "assistant", "user"]); // before the fix: ["user", "user"], the reply was gone
    expect(seen[0]![1]!.id).toBe(a1.id);
    expect(seen[0]![2]!.content).toBe("add a chat room please");
  });
});
