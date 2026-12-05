import { beforeEach, describe, expect, it } from "vitest";
import {
  BUILD_MAX_OUTPUT_TOKENS,
  DEFAULT_CHAT_MAX_TOKENS,
  MAX_OUTPUT_TOKENS_CEILING,
  buildOutputBudget,
  forgetLearnedOutputLimits,
  isOutputLimitFinish,
  learnedOutputLimit,
  parseMaxTokensLimit,
  rememberOutputLimit,
  withLoweredMaxTokens,
} from "../src/lib/outputLimit";
import { countFences, endsInsideCodeFence, looksIncompleteCode } from "../src/lib/codeCompleteness";

describe("isOutputLimitFinish", () => {
  it("recognises the length-limit finish reasons of every provider format", () => {
    for (const reason of ["length", "max_tokens", "MAX_TOKENS", "max_output_tokens", "model_length", " Length "]) {
      expect(isOutputLimitFinish(reason), reason).toBe(true);
    }
  });
  it("does not mistake a normal stop, a block or nothing for a cut-off", () => {
    for (const reason of ["stop", "end_turn", "STOP", "tool_calls", "content_filter", "SAFETY", "aborted", "", undefined, null]) {
      expect(isOutputLimitFinish(reason as string | null | undefined), String(reason)).toBe(false);
    }
  });
});

describe("buildOutputBudget", () => {
  it("leaves plain chat exactly as the user set it", () => {
    expect(buildOutputBudget(4096, false)).toBe(4096);
    expect(buildOutputBudget(1000, false)).toBe(1000);
  });
  it("gives a build or an edit room for a whole page when the setting is still the factory default", () => {
    expect(buildOutputBudget(DEFAULT_CHAT_MAX_TOKENS, true)).toBe(BUILD_MAX_OUTPUT_TOKENS);
    expect(buildOutputBudget(2048, true)).toBe(BUILD_MAX_OUTPUT_TOKENS);
    expect(buildOutputBudget(undefined, true)).toBe(BUILD_MAX_OUTPUT_TOKENS);
  });
  it("respects a larger value the user chose, up to what the edge accepts", () => {
    expect(buildOutputBudget(24_000, true)).toBe(24_000);
    expect(buildOutputBudget(200_000, true)).toBe(MAX_OUTPUT_TOKENS_CEILING);
  });
});

describe("parseMaxTokensLimit (wording as the providers document it)", () => {
  const cases: Array<[string, string, number | null]> = [
    ["OpenAI", "max_tokens is too large: 16384. This model supports at most 4096 completion tokens, whereas you provided 16384.", 4096],
    ["OpenAI (new)", "Invalid 'max_tokens': integer above maximum value. Expected a value <= 16384, but got 32768 instead.", 16384],
    ["Anthropic", "max_tokens: 16384 > 8192, which is the maximum allowed number of output tokens for claude-3-5-haiku-20241022", 8192],
    ["Groq", "`max_tokens` must be less than or equal to `8192`, the maximum value for `max_tokens` is less than the `context_window` for this model", 8192],
    ["DeepSeek", "Invalid max_tokens value, the valid range of max_tokens is [1, 8192]", 8192],
    ["Gemini", "Unable to submit request because it has a maxOutputTokens value of 16384 but the supported range is from 1 (inclusive) to 8193 (exclusive).", 8192],
    ["context (OpenAI)", "This model's maximum context length is 8192 tokens. However, you requested 16500 tokens (4116 in the messages, 12384 in the completion). Please reduce the length.", 8192 - 4116 - 64],
    ["context (OpenRouter)", "This endpoint's maximum context length is 32768 tokens. However, you requested about 40000 tokens (24000 of text input, 16000 in the output).", 32768 - 24000 - 64],
    ["not about length", "Invalid API key provided.", null],
    ["max_tokens but no number", "max_tokens must be a positive integer", null],
    ["empty", "", null],
  ];
  for (const [name, text, expected] of cases) {
    it(name, () => expect(parseMaxTokensLimit(text)).toBe(expected));
  }
  it("ignores implausibly small numbers (a number from some other sentence)", () => {
    expect(parseMaxTokensLimit("max_tokens must be less than or equal to 8")).toBeNull();
  });
});

describe("withLoweredMaxTokens", () => {
  it("lowers max_tokens, max_completion_tokens and Gemini's maxOutputTokens, and nothing else", () => {
    const openai = JSON.parse(withLoweredMaxTokens(JSON.stringify({ model: "m", max_tokens: 16384, stream: true }), 8192)!);
    expect(openai).toEqual({ model: "m", max_tokens: 8192, stream: true });
    const newer = JSON.parse(withLoweredMaxTokens(JSON.stringify({ max_completion_tokens: 20000 }), 8192)!);
    expect(newer.max_completion_tokens).toBe(8192);
    const gemini = JSON.parse(withLoweredMaxTokens(JSON.stringify({ generationConfig: { maxOutputTokens: 16384, temperature: 0.2 } }), 8192)!);
    expect(gemini.generationConfig).toEqual({ maxOutputTokens: 8192, temperature: 0.2 });
  });
  it("returns null when the request is already within the limit or is not JSON (so nothing is re-sent for no reason)", () => {
    expect(withLoweredMaxTokens(JSON.stringify({ max_tokens: 4096 }), 8192)).toBeNull();
    expect(withLoweredMaxTokens("not json", 8192)).toBeNull();
  });
});

describe("learned limits", () => {
  beforeEach(() => forgetLearnedOutputLimits());
  it("remembers what a model refused, per provider and model", () => {
    rememberOutputLimit("p1:small", 4096);
    expect(learnedOutputLimit("p1:small")).toBe(4096);
    expect(learnedOutputLimit("p1:other")).toBeUndefined();
  });
  it("ignores nonsense", () => {
    rememberOutputLimit("p:x", 3);
    expect(learnedOutputLimit("p:x")).toBeUndefined();
  });
});

describe("looksIncompleteCode", () => {
  const html = (body: string, tail = "</body></html>") => `<!doctype html><html><head><title>t</title></head><body>${body}${tail}`;

  it("a page that never reaches </html> is cut off, a complete one is not", () => {
    expect(looksIncompleteCode(html("<p>hi</p>", ""), "html")).toBe(true);
    expect(looksIncompleteCode(html("<p>hi</p>"), "html")).toBe(false);
  });
  it("an unclosed <script> or <style> block is cut off even when </html> was typed", () => {
    expect(looksIncompleteCode(html("<script>let a = 1;"), "html")).toBe(true);
    expect(looksIncompleteCode(html("<style>.a{color:red}", "</style></body></html>"), "html")).toBe(false);
  });
  it("braces inside strings and comments do not fool it", () => {
    expect(looksIncompleteCode('const a = "{";\n// }\nfunction f() { return `}`; }\n', "javascript")).toBe(false);
    expect(looksIncompleteCode("body{margin:0}\n/* { */\n.a{color:red}", "css")).toBe(false);
  });
  it("an unbalanced script or stylesheet is cut off", () => {
    expect(looksIncompleteCode("function f() {\n  if (a) {\n    go();\n", "javascript")).toBe(true);
    expect(looksIncompleteCode(".a { color: red; }\n.b { color:", "css")).toBe(true);
    expect(looksIncompleteCode("const x = foo(1,\n", "javascript")).toBe(true);
    expect(looksIncompleteCode("const total = a +", "javascript")).toBe(true);
  });
  it("unknown languages and empty files are never flagged", () => {
    expect(looksIncompleteCode("print('x'", "python")).toBe(false);
    expect(looksIncompleteCode("", "html")).toBe(false);
  });
});

describe("fence counting", () => {
  it("an odd number of fences means a code block is still open", () => {
    expect(countFences("a ```js\ncode\n``` b")).toBe(2);
    expect(endsInsideCodeFence("```html index.html\n<p>")).toBe(true);
    expect(endsInsideCodeFence("```html index.html\n<p>\n```")).toBe(false);
  });
});
