/**
 * B3 — server-side integration: pipeNormalizedStream must filter the content
 * channel for EVERY provider format before bytes leave the edge, while keeping
 * file fences, tool_calls, usage, finish_reason, [DONE] and the terminal
 * billing frame intact. Billing counts RAW upstream chars (the provider charges
 * for everything generated, including the planning we hide).
 */
import { describe, expect, it } from "vitest";
import { pipeNormalizedStream, type StreamStats, type StreamSettlement } from "../functions/api/_lib/upstream";

const LEAK_1 =
  "That's a lot in styles-8; maybe split: keep styles-8 for control, and add new styles-9.css for the form.";
const LEAK_2 = "Now write the actual HTML content for the login page.";
const LEAK_3 = "Let me now write the password field and the submit button.";

function streamFrom(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function openAiEvent(content: string, extra: Record<string, unknown> = {}): string {
  return `data: ${JSON.stringify({ id: "chatcmpl-1", model: "gpt-test", created: 1, choices: [{ delta: { content }, index: 0 }], ...extra })}\n\n`;
}

async function collect(
  format: "openai" | "anthropic" | "gemini" | "custom",
  chunks: string[],
  buildMode: boolean,
): Promise<{ text: string; reasoning: string; raw: string; stats: StreamStats; frames: string[] }> {
  let stats: StreamStats = { textChars: 0 };
  const stream = pipeNormalizedStream(
    format,
    streamFrom(chunks),
    async (s): Promise<StreamSettlement> => {
      stats = s;
      return { charged: 0.02, balance: 4.98, billingSource: "site", usageSource: "actual", settlementStatus: "settled" };
    },
    undefined,
    { buildMode },
  );
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    raw += decoder.decode(value, { stream: true });
  }
  raw += decoder.decode();
  // Parse the OpenAI-shaped output the client consumes.
  let text = "";
  let reasoning = "";
  const frames: string[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    for (const line of block.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      frames.push(data);
      try {
        const parsed = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }> };
        const delta = parsed.choices?.[0]?.delta;
        if (typeof delta?.content === "string") text += delta.content;
        if (typeof delta?.reasoning_content === "string") reasoning += delta.reasoning_content;
      } catch {
        /* billing frame etc. */
      }
    }
  }
  return { text, reasoning, raw, stats, frames };
}

describe("B3 server: openai format (was a raw passthrough)", () => {
  it("drops the exact leaked planning, keeps fences + Persian, preserves [DONE] and billing", async () => {
    const chunks = [
      openAiEvent("حتماً، فرم لاگین را می‌سازم.\n"),
      openAiEvent("```css styles.css\n.form { display: grid; }\n```\n"),
      openAiEvent(LEAK_1 + "\n"),
      openAiEvent(LEAK_2 + "\n"),
      openAiEvent("```html index.html\n<!doctype html><html><body><form>Login</form></body></html>\n```\n"),
      openAiEvent(LEAK_3 + "\n"),
      openAiEvent("فرم لاگین آماده است.\n"),
      "data: [DONE]\n\n",
    ];
    const { text, raw, stats } = await collect("openai", chunks, true);
    expect(text).not.toContain("styles-8");
    expect(text).not.toContain("styles-9");
    expect(text).not.toContain("Now write the actual HTML");
    expect(text).not.toContain("Let me now write the password field");
    expect(text).toContain("حتماً، فرم لاگین را می‌سازم.");
    expect(text).toContain("فرم لاگین آماده است.");
    expect(text).toContain("```css styles.css\n.form { display: grid; }\n```");
    expect(text).toContain("<form>Login</form>");
    expect(raw).toContain("data: [DONE]");
    expect(raw).toContain("event: billing");
    expect(raw.indexOf("event: billing")).toBeGreaterThan(raw.indexOf("data: [DONE]"));
    // Billing counts RAW chars: the hidden planning is still paid for.
    expect(stats.textChars).toBeGreaterThan(text.length);
  });

  it("preserves id/model/created/usage/finish_reason/tool_calls on re-emitted chunks", async () => {
    const chunks = [
      `data: ${JSON.stringify({ id: "chatcmpl-9", model: "gpt-x", created: 42, choices: [{ delta: { tool_calls: [{ id: "call_1", function: { name: "read_skill", arguments: "{}" } }] }, index: 0 }] })}\n\n`,
      openAiEvent("سلام\n"),
      `data: ${JSON.stringify({ id: "chatcmpl-9", model: "gpt-x", created: 42, choices: [{ delta: {}, finish_reason: "stop", index: 0 }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const { raw, stats } = await collect("openai", chunks, true);
    expect(raw).toContain('"id":"chatcmpl-9"');
    expect(raw).toContain('"model":"gpt-x"');
    expect(raw).toContain('"created":42');
    expect(raw).toContain('"tool_calls"');
    expect(raw).toContain('"read_skill"');
    expect(raw).toContain('"finish_reason":"stop"');
    expect(raw).toContain('"prompt_tokens":10');
    expect(stats.promptTokens).toBe(10);
    expect(stats.completionTokens).toBe(5);
  });

  it("reasoning_content stays a separate channel (never filtered into prose)", async () => {
    const chunks = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "internal chain of thought" } }] })}\n\n`,
      openAiEvent("پاسخ نهایی.\n"),
      "data: [DONE]\n\n",
    ];
    const { text, reasoning } = await collect("openai", chunks, true);
    expect(reasoning).toBe("internal chain of thought");
    expect(text).toContain("پاسخ نهایی.");
    expect(text).not.toContain("internal chain of thought");
  });

  it("a fence marker split across two SSE events still passes the file intact", async () => {
    const chunks = [
      openAiEvent("``"),
      openAiEvent("`css styles.css\n.a{}\n``"),
      openAiEvent("`\n"),
      openAiEvent("سلام\n"),
      "data: [DONE]\n\n",
    ];
    const { text } = await collect("openai", chunks, true);
    expect(text).toContain("```css styles.css\n.a{}\n```");
    expect(text).toContain("سلام");
  });

  it("a mid-stream provider error is surfaced and scrubbed, not passed raw", async () => {
    const chunks = [
      openAiEvent("شروع.\n"),
      `data: ${JSON.stringify({ error: { message: "upstream failed sk-ant-ABCDEF1234567890abcdef" } })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const { raw, stats } = await collect("openai", chunks, true);
    expect(stats.streamError).toBeTruthy();
    expect(raw).toContain("[redacted]");
    expect(raw).not.toContain("sk-ant-ABCDEF1234567890abcdef");
  });

  it("still closes, and delivers the text, when the upstream never sends [DONE] (it does not invent one: the browser must be able to see the stream was cut)", async () => {
    const chunks = [openAiEvent("پاسخ بدون DONE.\n")];
    const { raw, text } = await collect("openai", chunks, true);
    expect(raw).not.toContain("data: [DONE]");
    expect(text).toContain("پاسخ بدون DONE.");
  });

  it("does add the [DONE] clients expect when the upstream reported a finish reason but forgot [DONE]", async () => {
    const chunks = [openAiEvent("تمام.\n"), `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`];
    const { raw } = await collect("openai", chunks, true);
    expect(raw).toContain("data: [DONE]");
  });
});

describe("B3 server: anthropic format", () => {
  it("filters content_block_delta text and keeps thinking on the reasoning channel", async () => {
    const chunks = [
      `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 7 } } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "secret reasoning" } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: LEAK_2 + "\n" } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "```html index.html\n<!doctype html><html><body>Hi</body></html>\n```\n" } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "آماده است.\n" } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } })}\n\n`,
    ];
    const { text, reasoning, raw, stats } = await collect("anthropic", chunks, true);
    expect(text).not.toContain("Now write the actual HTML");
    expect(text).toContain("<body>Hi</body>");
    expect(text).toContain("آماده است.");
    expect(reasoning).toBe("secret reasoning");
    expect(raw).toContain("data: [DONE]");
    expect(stats.promptTokens).toBe(7);
    expect(stats.completionTokens).toBe(9);
  });
});

describe("B3 server: gemini format", () => {
  it("filters candidate text and keeps thought parts on the reasoning channel", async () => {
    const chunks = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: LEAK_1 + "\n" }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "```css styles.css\n.b{}\n```\n" }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "تمام شد.\n" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 } })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "hidden thought", thought: true }] }, finishReason: "STOP" }] })}\n\n`,
    ];
    const { text, raw } = await collect("gemini", chunks, true);
    expect(text).not.toContain("styles-8");
    expect(text).toContain(".b{}");
    expect(text).toContain("تمام شد.");
    expect(text).not.toContain("hidden thought");
    expect(raw).toContain("data: [DONE]");
  });
});

describe("B3 server: stream never stalls on no-output chunks", () => {
  it("an anthropic stream of only message_start/ping still closes (no hang) and still reports usage; it was cut, so it gets no made-up ending", async () => {
    const chunks = [
      `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 7 } } })}\n\n`,
      `data: ${JSON.stringify({ type: "ping" })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_stop" })}\n\n`,
    ];
    const { raw, stats } = await collect("anthropic", chunks, true);
    expect(raw).not.toContain("data: [DONE]");
    expect(stats.promptTokens).toBe(7);
  });

  it("an anthropic stream that ends with message_stop closes with [DONE], even with no text at all", async () => {
    const chunks = [
      `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 7 } } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
    ];
    const { raw, stats } = await collect("anthropic", chunks, true);
    expect(raw).toContain("data: [DONE]");
    expect(stats.promptTokens).toBe(7);
  });

  it("a fully-suppressed planning reply still terminates (no hang, empty prose)", async () => {
    const chunks = [
      openAiEvent(LEAK_1 + "\n"),
      openAiEvent(LEAK_2 + "\n"),
      openAiEvent(LEAK_3 + "\n"),
      "data: [DONE]\n\n",
    ];
    const { text, raw } = await collect("openai", chunks, true);
    expect(text).toBe("");
    expect(raw).toContain("data: [DONE]");
  });
});

describe("B3 server: chat mode (buildMode=false)", () => {
  it("still drops a leading scratchpad but streams a normal answer", async () => {
    const chunks = [
      openAiEvent("Let me analyze the user's request carefully.\n"),
      openAiEvent("The answer is 42.\n"),
      "data: [DONE]\n\n",
    ];
    const { text } = await collect("openai", chunks, false);
    expect(text).not.toContain("Let me analyze");
    expect(text).toContain("The answer is 42.");
  });
});