// The edge relay (pipeNormalizedStream) must tell the browser the truth about how an answer ended:
//  - a finished answer ends with [DONE] / a finish reason, as before;
//  - a stream that was cut (the provider hung up, a network drop between the edge and the provider) is NOT given a
//    made-up clean ending, so the app can finish the reply instead of storing half a page as an answer;
//  - a real `max_tokens` / `MAX_TOKENS` finish reason is not overwritten by a later synthetic "stop";
//  - a long silence produces keep-alive comments, never extra data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STREAM_HEARTBEAT_MS, pipeNormalizedStream } from "../functions/api/_lib/upstream";

const enc = new TextEncoder();
const dec = new TextDecoder();

function upstreamOf(chunks: string[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
}

async function relay(format: "openai" | "anthropic" | "gemini" | "custom", chunks: string[]): Promise<string> {
  const stream = pipeNormalizedStream(format, upstreamOf(chunks), async () => undefined, undefined, { buildMode: false });
  const reader = stream.getReader();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out;
}

const openai = (content: string, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish, index: 0 }] })}\n\n`;
const anthropicDelta = (text: string) => `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}\n\n`;
const anthropicStop = (reason: string) => `event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 12 } })}\n\n`;
const anthropicEnd = `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`;
const gemini = (text: string, finish?: string) => `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, ...(finish ? { finishReason: finish } : {}) }] })}\n\n`;

const finishReasons = (raw: string): string[] =>
  [...raw.matchAll(/"finish_reason":"([^"]+)"/g)].map((m) => m[1]!);
const doneCount = (raw: string) => (raw.match(/data: \[DONE\]/g) ?? []).length;

describe("openai-format upstream", () => {
  it("a finished answer still ends with [DONE]", async () => {
    const raw = await relay("openai", [openai("hello"), openai("", "stop"), "data: [DONE]\n\n"]);
    expect(doneCount(raw)).toBe(1);
    expect(finishReasons(raw)).toEqual(["stop"]);
  });

  it("a finish reason without [DONE] (some gateways) still gets the [DONE] clients expect", async () => {
    const raw = await relay("openai", [openai("hello"), openai("", "length")]);
    expect(doneCount(raw)).toBe(1);
    expect(finishReasons(raw)).toEqual(["length"]);
  });

  it("a stream that was cut gets NO made-up [DONE]", async () => {
    const raw = await relay("openai", [openai("<!doctype html><html><body><script>function go() {")]);
    expect(raw).toContain("function go()");
    expect(doneCount(raw)).toBe(0);
    expect(finishReasons(raw)).toEqual([]);
  });
});

describe("anthropic-format upstream", () => {
  it("max_tokens is passed on and not overwritten by a synthetic stop", async () => {
    const raw = await relay("anthropic", [anthropicDelta("part one"), anthropicStop("max_tokens"), anthropicEnd]);
    expect(finishReasons(raw)).toEqual(["max_tokens"]);
    expect(doneCount(raw)).toBe(1);
    expect(raw).toContain('"completion_tokens":12'); // usage still travels
  });

  it("a normal end_turn is still reported once", async () => {
    const raw = await relay("anthropic", [anthropicDelta("done"), anthropicStop("end_turn"), anthropicEnd]);
    expect(finishReasons(raw)).toEqual(["end_turn"]);
    expect(doneCount(raw)).toBe(1);
  });

  it("a stream that was cut gets neither a finish reason nor [DONE]", async () => {
    const raw = await relay("anthropic", [anthropicDelta("half an answer")]);
    expect(raw).toContain("half an answer");
    expect(finishReasons(raw)).toEqual([]);
    expect(doneCount(raw)).toBe(0);
  });

  it("message_stop alone (no stop_reason frame) counts as an ending", async () => {
    const raw = await relay("anthropic", [anthropicDelta("done"), anthropicEnd]);
    expect(doneCount(raw)).toBe(1);
    expect(finishReasons(raw)).toEqual(["stop"]);
  });
});

describe("gemini-format upstream", () => {
  it("MAX_TOKENS is passed on and not overwritten", async () => {
    const raw = await relay("gemini", [gemini("some code"), gemini("", "MAX_TOKENS")]);
    expect(finishReasons(raw)).toEqual(["MAX_TOKENS"]);
    expect(doneCount(raw)).toBe(1);
  });

  it("a stream that was cut gets no made-up ending", async () => {
    const raw = await relay("gemini", [gemini("some code")]);
    expect(finishReasons(raw)).toEqual([]);
    expect(doneCount(raw)).toBe(0);
  });
});

describe("custom gateways keep their old behaviour (they have no ending of their own)", () => {
  it("still end with a stop and [DONE]", async () => {
    const raw = await relay("custom", [`data: ${JSON.stringify({ text: "hi" })}\n\n`]);
    expect(finishReasons(raw)).toEqual(["stop"]);
    expect(doneCount(raw)).toBe(1);
  });
});

describe("heartbeat during a long silence", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends comment lines while the upstream is quiet, and exactly the same data as without them", async () => {
    let release: (() => void) | undefined;
    const upstream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(enc.encode(openai("before the pause")));
        await new Promise<void>((resolve) => (release = resolve));
        controller.enqueue(enc.encode(openai("after the pause")));
        controller.enqueue(enc.encode(openai("", "stop")));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    const stream = pipeNormalizedStream("openai", upstream, async () => undefined, undefined, { buildMode: false });
    const reader = stream.getReader();
    let out = "";
    const pump = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        out += dec.decode(value, { stream: true });
      }
    })();

    await vi.advanceTimersByTimeAsync(STREAM_HEARTBEAT_MS * 3 + 500);
    const beatsDuringPause = (out.match(/: keepalive/g) ?? []).length;
    expect(beatsDuringPause).toBeGreaterThanOrEqual(2);
    expect(out).toContain("before the pause");
    expect(out).not.toContain("after the pause");

    release!();
    await vi.advanceTimersByTimeAsync(10);
    await pump;
    expect(out).toContain("after the pause");
    expect((out.match(/before the pause/g) ?? []).length).toBe(1);
    expect(doneCount(out)).toBe(1);
  });

  it("sends nothing extra when the upstream keeps talking", async () => {
    const raw = await relay("openai", [openai("a"), openai("b"), openai("", "stop"), "data: [DONE]\n\n"]);
    expect(raw).not.toContain("keepalive");
  });

  it("stops beating once the consumer has gone (no write to a closed stream)", async () => {
    const upstream = new ReadableStream<Uint8Array>({ start() {} }); // never produces anything
    const stream = pipeNormalizedStream("openai", upstream, async () => undefined, undefined, { buildMode: false });
    const reader = stream.getReader();
    const first = reader.read();
    await vi.advanceTimersByTimeAsync(STREAM_HEARTBEAT_MS + 100);
    await first; // the first beat
    await reader.cancel();
    await vi.advanceTimersByTimeAsync(STREAM_HEARTBEAT_MS * 5);
    // Reaching this line without an unhandled rejection is the assertion.
    expect(true).toBe(true);
  });
});
