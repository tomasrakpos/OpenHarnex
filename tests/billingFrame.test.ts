// Client-side contract for the server's terminal `event: billing` frame and the
// 4-decimal credit display. The frame is what lets the UI show the exact charge
// ("−0.12") under a reply and set the gauge to the settled balance.
import { describe, expect, it, vi, afterEach } from "vitest";
import { SSEDecoder } from "@/lib/sse";
import { streamServerChat } from "@/lib/serverChat";
import { formatCreditsDisplay } from "@/lib/tokens";

vi.mock("@/lib/supabase", () => ({
  currentAccessToken: async () => "test-token",
  getSupabaseAsync: async () => null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function run(options?: { jsonBody?: unknown }) {
  const onDelta = vi.fn();
  return streamServerChat({
    modelId: "site-model-1",
    messages: [{ role: "user", content: "hi" }],
    params: { temperature: 0.2, topP: 1, maxTokens: 512 },
    signal: new AbortController().signal,
    onDelta,
  });
}

describe("credit billing frame", () => {
  it("reads the terminal billing event after [DONE] without polluting the reply text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n',
          "data: [DONE]\n\n",
          'event: billing\ndata: {"billing":{"charged":0.011,"balance":4.989,"source":"site"}}\n\n',
        ]),
      ),
    );

    const result = await run();
    expect(result.text).toBe("hello");
    expect(result.billing).toEqual({ charged: 0.011, balance: 4.989, source: "site" });
  });

  it("ignores a malformed billing frame instead of failing the stream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
          'event: billing\ndata: not-json\n\n',
        ]),
      ),
    );

    const result = await run();
    expect(result.text).toBe("ok");
    expect(result.billing).toBeUndefined();
  });

  it("keeps working when the server sends no billing frame at all", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sseResponse(['data: {"choices":[{"delta":{"content":"legacy"}}]}\n\n'])),
    );

    const result = await run();
    expect(result.text).toBe("legacy");
    expect(result.billing).toBeUndefined();
  });

  it("reads the top-level billing field of a non-streamed JSON reply", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: "answer" } }],
              usage: { prompt_tokens: 100, completion_tokens: 50 },
              billing: { charged: 0.011, balance: 4.989, source: "site" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );

    const result = await run();
    expect(result.text).toBe("answer");
    expect(result.billing?.charged).toBe(0.011);
  });

  it("keeps the billing event separate from reply deltas in the SSE decoder", () => {
    const decoder = new SSEDecoder();
    const events = decoder.push(
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\nevent: billing\ndata: {"billing":{"charged":0.5}}\n\n',
    );
    expect(events).toHaveLength(2);
    expect(events[0]?.event).toBeUndefined();
    expect(events[1]?.event).toBe("billing");
  });
});

describe("credit display formatting", () => {
  it("shows two decimals and '<0.01' for tiny real charges", () => {
    expect(formatCreditsDisplay(0.12)).toBe("0.12");
    expect(formatCreditsDisplay(0.125)).toBe("0.13");
    expect(formatCreditsDisplay(0.004)).toBe("<0.01");
    expect(formatCreditsDisplay(0.0099)).toBe("<0.01");
    expect(formatCreditsDisplay(0)).toBe("0");
    expect(formatCreditsDisplay(-1)).toBe("0");
    expect(formatCreditsDisplay(Number.NaN)).toBe("0");
    expect(formatCreditsDisplay(1.005)).toBe("1.01");
  });
});
