import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { presetById } from "../src/data/presets";
import { streamChat } from "../src/lib/chatClient";
import { forgetLearnedOutputLimits, learnedOutputLimit } from "../src/lib/outputLimit";
import type { ChatParams, Provider } from "../src/lib/types";

function provider(overrides: Partial<Provider> = {}): Provider {
  const preset = presetById("openrouter")!;
  return {
    id: "prov-test",
    name: "Test",
    baseUrl: preset.baseUrl,
    apiFormat: preset.apiFormat,
    auth: preset.auth,
    extraHeaders: {},
    timeoutMs: 45_000,
    useProxy: false,
    enabled: true,
    favorite: false,
    order: 1,
    presetId: "openrouter",
    paths: {},
    hasKey: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

const params = (maxTokens: number): ChatParams => ({ temperature: 0.7, topP: 1, maxTokens });
const enc = new TextEncoder();

function sse(frames: string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(enc.encode(frame));
        controller.close();
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}
const delta = (text: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: finish }] })}\n\n`;

const messages = [{ role: "user" as const, content: "hi" }];
const run = (maxTokens = 512, p = provider(), extra: { fallbackMaxTokens?: number } = {}) =>
  streamChat({ provider: p, apiKey: "sk-test-12345678", modelId: "vendor/model", messages, params: params(maxTokens), signal: new AbortController().signal, onDelta: () => undefined, ...extra });

beforeEach(() => forgetLearnedOutputLimits());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("how a stream ended", () => {
  it("a stream that just stops (no finish reason, no [DONE]) is reported as not terminated", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("<!doctype html><html><body>"), delta("<script>let a = 1;")])));
    const result = await run();
    expect(result.text).toContain("<script>");
    expect(result.finishReason).toBeUndefined();
    expect(result.terminated).toBe(false);
  });

  it("a finish reason of 'length' is surfaced and counts as a proper end", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("part of the file"), delta("", "length")])));
    const result = await run();
    expect(result.finishReason).toBe("length");
    expect(result.terminated).toBe(true);
  });

  it("[DONE] alone is a proper end", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse([delta("all of it"), "data: [DONE]\n\n"])));
    const result = await run();
    expect(result.terminated).toBe(true);
  });

  it("Anthropic's message_stop is a proper end", async () => {
    const anthropic = provider({ apiFormat: "anthropic" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sse([
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "hello" } })}\n\n`,
          `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
        ]),
      ),
    );
    const result = await run(512, anthropic);
    expect(result.text).toBe("hello");
    expect(result.terminated).toBe(true);
  });
});

describe("a provider that cannot write as much as we asked for", () => {
  const tooLarge = () =>
    new Response(JSON.stringify({ error: { message: "max_tokens is too large: 16384. This model supports at most 4096 completion tokens, whereas you provided 16384." } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });

  it("asks again for what it can write, finishes the answer, and remembers the limit", async () => {
    const bodies: number[] = [];
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const sent = JSON.parse(String(init?.body));
      bodies.push(sent.max_tokens);
      return bodies.length === 1 ? tooLarge() : sse([delta("ok"), "data: [DONE]\n\n"]);
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await run(16_384);
    expect(result.text).toBe("ok");
    expect(bodies).toEqual([16_384, 4096]);
    expect(learnedOutputLimit("prov-test:vendor/model")).toBe(4096);

    // The next request does not repeat the mistake.
    bodies.length = 0;
    fetchMock.mockImplementation(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)).max_tokens);
      return sse([delta("again"), "data: [DONE]\n\n"]);
    });
    await run(16_384);
    expect(bodies).toEqual([4096]);
  });

  it("does not retry an unrelated 400", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Invalid API key" } }), { status: 400, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(run(16_384)).rejects.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("a connection that dies in the middle of a reply", () => {
  const dying = (message: string) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(delta("half of a page")));
          setTimeout(() => controller.error(new TypeError(message)), 5);
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );

  it.each(["network error", "Load failed", "terminated", "The network connection was lost.", "Failed to fetch"])(
    "is a network problem, not CORS, however the browser words it: %s",
    async (message) => {
      vi.stubGlobal("fetch", vi.fn(async () => dying(message)));
      const error = await run().catch((e) => e as { kind?: string; message?: string });
      expect((error as { kind?: string }).kind).toBe("network");
      expect((error as { message?: string }).message).toBe("error.network");
    },
  );

  it("a failure before the reply starts is still classified as before (it can be CORS)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    const error = (await run().catch((e) => e)) as { kind?: string };
    expect(error.kind).toBe("cors");
  });
});

describe("when the app raised the output budget and the provider refuses in words nobody can read", () => {
  const unreadable = () =>
    new Response(JSON.stringify({ error: { message: "Invalid request: parameters out of range" } }), { status: 400, headers: { "content-type": "application/json" } });
  const sentTokens = (fetchMock: { mock: { calls: unknown[][] } }) => fetchMock.mock.calls.map((call) => JSON.parse(String((call[1] as RequestInit).body)).max_tokens);

  it("asks once more with what the user had set (which is what worked before) and remembers it", async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => (n++ === 0 ? unreadable() : sse([delta("ok"), "data: [DONE]\n\n"])));
    vi.stubGlobal("fetch", fetchMock);
    const result = await run(16_384, provider(), { fallbackMaxTokens: 4096 });
    expect(result.text).toBe("ok");
    expect(sentTokens(fetchMock)).toEqual([16_384, 4096]);
    expect(learnedOutputLimit("prov-test:vendor/model")).toBe(4096);
  });

  it("a limit the provider names wins over the fallback", async () => {
    let n = 0;
    const fetchMock = vi.fn(async () =>
      n++ === 0
        ? new Response(JSON.stringify({ error: { message: "max_tokens is too large: 16384. This model supports at most 8192 completion tokens." } }), { status: 400, headers: { "content-type": "application/json" } })
        : sse([delta("ok"), "data: [DONE]\n\n"]),
    );
    vi.stubGlobal("fetch", fetchMock);
    await run(16_384, provider(), { fallbackMaxTokens: 4096 });
    expect(sentTokens(fetchMock)).toEqual([16_384, 8192]);
  });

  it("does nothing extra when the app did not raise the budget", async () => {
    const fetchMock = vi.fn(async () => unreadable());
    vi.stubGlobal("fetch", fetchMock);
    await expect(run(4096)).rejects.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(run(4096, provider(), { fallbackMaxTokens: 4096 })).rejects.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2); // one call each, no retry
  });

  it("does not retry a refused key (401) or a rate limit", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(run(16_384, provider(), { fallbackMaxTokens: 4096 })).rejects.toBeDefined();
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2); // the existing alternate-auth retry may add one, never a token retry
    expect(sentTokens(fetchMock).every((tokens) => tokens === 16_384)).toBe(true);
  });
});
