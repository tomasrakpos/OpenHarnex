/**
 * Provider usage adapters: every reported token lands in exactly one billable
 * category, with the semantics the provider documents.
 *
 * The shapes below are the providers' own documented examples:
 *   - OpenRouter Chat Completions `usage` (cached reads AND cache writes are
 *     part of `prompt_tokens`),
 *   - OpenAI `prompt_tokens_details.cached_tokens` (cached reads inside
 *     `prompt_tokens`),
 *   - Anthropic Messages (`input_tokens` excludes cache read/creation),
 *   - Gemini `usageMetadata` (thoughts outside `candidatesTokenCount`,
 *     tool-use prompt tokens outside `promptTokenCount`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { pricingKey, settleBillableRequest, type BillableRequest } from "../functions/api/_lib/billing";
import { Decimal } from "../functions/api/_lib/decimal";
import { calculateCost, parseBillingSettings, parsePricingRow } from "../functions/api/_lib/pricing";
import { adaptUsage, emptyUsage, mergeUsages, StreamUsageTracker } from "../functions/api/_lib/usageAdapters";
import { createBillingState, pricingRow } from "./helpers/billing";

const ENV = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

/** $3 in / $15 out / $0.30 cached / $3.75 cache write per million tokens. */
function model(overrides: Partial<Parameters<typeof pricingRow>[0]> = {}) {
  const parsed = parsePricingRow(
    pricingRow({ providerId: "p1", upstreamId: "m1", input: "3.00", output: "15.00", cached: "0.30", cacheWrite: "3.75", ...overrides }),
  );
  expect(parsed).not.toBeNull();
  return parsed!;
}

const lineOf = (cost: ReturnType<typeof calculateCost>, category: string) =>
  cost.lines.find((line) => line.category === category);

describe("usage adapters", () => {
  it("OpenRouter: cache reads and cache writes are both carved out of prompt_tokens", () => {
    const usage = adaptUsage(
      "openai",
      {
        prompt_tokens: 1300,
        completion_tokens: 60,
        total_tokens: 1360,
        prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 300, audio_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0 },
        cost: 0.012,
        cost_details: { upstream_inference_cost: 0.011 },
      },
      { baseUrl: "https://openrouter.ai/api/v1" },
    );

    expect(usage.inputTokens).toBe(100);
    expect(usage.cachedInputTokens).toBe(900);
    expect(usage.cacheWriteInputTokens).toBe(300);
    expect(usage.outputTokens).toBe(60);
    expect(usage.fields).toMatchObject({ input: true, output: true, cached: true, cacheWrite: true, cost: true });
    expect(usage.source).toBe("actual");
    expect(usage.reportedCostUsd?.toFixed(3)).toBe("0.012");
    expect(usage.informational.upstream_inference_cost_micro).toBe(11_000);

    // 100 x $3 + 60 x $15 + 900 x $0.30 + 300 x $3.75 = $0.002595.
    const cost = calculateCost(model(), usage);
    expect(cost.flags).toEqual([]);
    expect(cost.uncertain).toBe(false);
    expect(cost.costUsd.toFixed(12)).toBe("0.002595000000");
    expect(lineOf(cost, "cache_write")).toMatchObject({ tokens: 300, priceSource: "configured" });

    // Without a cache-write price the tokens fall back to the input price and
    // the charge is flagged — never billed at the wrong price silently.
    const unpriced = calculateCost(model({ cacheWrite: null }), usage);
    expect(unpriced.flags).toEqual(["cache_write_price_unset"]);
    expect(unpriced.uncertain).toBe(true);
    expect(lineOf(unpriced, "cache_write")).toMatchObject({ tokens: 300, priceSource: "fallback_input" });
    expect(unpriced.costUsd.toFixed(12)).toBe("0.002370000000");
  });

  it("OpenAI: cached tokens stay inside prompt_tokens and nothing else is invented", () => {
    const usage = adaptUsage("openai", {
      prompt_tokens: 3000,
      completion_tokens: 200,
      prompt_tokens_details: { cached_tokens: 2000 },
    });
    expect(usage.inputTokens).toBe(1000);
    expect(usage.cachedInputTokens).toBe(2000);
    expect(usage.cacheWriteInputTokens).toBe(0);
    expect(usage.fields.cacheWrite).toBe(false);
    expect(usage.otherTokens).toEqual({});
    expect(usage.source).toBe("actual");
  });

  it("Anthropic: cache read and creation are NOT part of input_tokens", () => {
    const usage = adaptUsage("anthropic", {
      input_tokens: 50,
      output_tokens: 300,
      cache_read_input_tokens: 100_000,
      cache_creation_input_tokens: 2000,
    });
    expect(usage.inputTokens).toBe(50);
    expect(usage.cachedInputTokens).toBe(100_000);
    expect(usage.cacheWriteInputTokens).toBe(2000);
    expect(usage.outputTokens).toBe(300);
    expect(usage.reasoningIncludedInOutput).toBe(true);
  });

  it("Gemini: tool-use prompt tokens are their own billable category, never dropped", () => {
    // Google's documented example: prompt 27, tool-use 10,309, thinking 31,
    // output 45, total 10,412.
    const usage = adaptUsage("gemini", {
      promptTokenCount: 27,
      toolUsePromptTokenCount: 10_309,
      thoughtsTokenCount: 31,
      candidatesTokenCount: 45,
      totalTokenCount: 10_412,
    });
    expect(usage.inputTokens).toBe(27);
    expect(usage.outputTokens).toBe(45);
    expect(usage.reasoningTokens).toBe(31);
    expect(usage.reasoningIncludedInOutput).toBe(false);
    expect(usage.otherTokens).toEqual({ tool_use_input: 10_309 });
    expect(usage.source).toBe("actual");
    expect(usage.informational.total_tokens).toBe(10_412);

    // Unpriced: the documented fallback is the input rate (Google bills these
    // tokens as input) and the charge is flagged uncertain, because Search
    // grounding is the documented exception.
    const unpriced = calculateCost(model({ reasoning: "15.00" }), usage);
    expect(unpriced.flags).toEqual(["other_price_unset:tool_use_input"]);
    expect(unpriced.uncertain).toBe(true);
    expect(lineOf(unpriced, "tool_use_input")).toMatchObject({ tokens: 10_309, priceSource: "fallback_input" });
    // 27 x $3 + 45 x $15 + 31 x $15 + 10,309 x $3 = $0.032148.
    expect(unpriced.costUsd.toFixed(12)).toBe("0.032148000000");

    // Priced explicitly: no flag, no uncertainty from this category.
    const priced = calculateCost(
      model({ reasoning: "15.00", otherPrices: { tool_use_input: "3.00" } }),
      usage,
    );
    expect(priced.flags).toEqual([]);
    expect(priced.uncertain).toBe(false);
    expect(priced.costUsd.toFixed(12)).toBe("0.032148000000");
    expect(lineOf(priced, "tool_use_input")).toMatchObject({ priceSource: "configured" });

    // A plain reply reports no such category at all.
    expect(adaptUsage("gemini", { promptTokenCount: 10, candidatesTokenCount: 5 }).otherTokens).toEqual({});
  });

  it("stream trackers keep the last reported value per field", () => {
    const openRouter = new StreamUsageTracker("openai", { baseUrl: "https://openrouter.ai/api/v1" });
    openRouter.observe("openai", { choices: [{ delta: { content: "hi" } }] });
    expect(openRouter.snapshot().source).toBe("none");
    openRouter.observe("openai", {
      choices: [],
      usage: { prompt_tokens: 1300, completion_tokens: 60, prompt_tokens_details: { cached_tokens: 900, cache_write_tokens: 300 } },
    });
    const snapshot = openRouter.snapshot();
    expect(snapshot).toMatchObject({ inputTokens: 100, cachedInputTokens: 900, cacheWriteInputTokens: 300, outputTokens: 60 });
    expect(snapshot.source).toBe("actual");

    const gemini = new StreamUsageTracker("gemini");
    gemini.observe("gemini", { usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1 } });
    gemini.observe("gemini", {
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2, toolUsePromptTokenCount: 7 },
    });
    expect(gemini.snapshot()).toMatchObject({
      inputTokens: 10,
      outputTokens: 5,
      reasoningTokens: 2,
      otherTokens: { tool_use_input: 7 },
    });

    // Anthropic documents the input (and cache) tokens only in `message_start`
    // and the final output count only in `message_delta`.
    const anthropic = new StreamUsageTracker("anthropic");
    anthropic.observe("anthropic", {
      type: "message_start",
      message: { usage: { input_tokens: 40, output_tokens: 1, cache_read_input_tokens: 900, cache_creation_input_tokens: 30 } },
    });
    anthropic.observe("anthropic", { type: "message_delta", usage: { output_tokens: 120 } });
    const anthropicUsage = anthropic.snapshot();
    expect(anthropicUsage).toMatchObject({
      inputTokens: 40,
      cachedInputTokens: 900,
      cacheWriteInputTokens: 30,
      outputTokens: 120,
      source: "actual",
    });
    expect(anthropicUsage.fields.input).toBe(true);
  });

  it("merging two usages sums every category exactly once", () => {
    const a = adaptUsage("gemini", {
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      thoughtsTokenCount: 5,
      toolUsePromptTokenCount: 9,
    });
    const b = adaptUsage("openai", {
      prompt_tokens: 200,
      completion_tokens: 30,
      completion_tokens_details: { reasoning_tokens: 10 },
    });
    const merged = mergeUsages(a, b);
    expect(merged).toMatchObject({
      inputTokens: 300,
      outputTokens: 50,
      // Gemini thoughts are outside the output count; OpenAI reasoning is inside it.
      reasoningTokens: 5,
      reasoningIncludedInOutput: false,
      otherTokens: { tool_use_input: 9 },
    });
    expect(merged.informational.reasoning_included_in_output).toBe(10);
    expect(mergeUsages(emptyUsage(), emptyUsage()).source).toBe("none");
  });
});

describe("settlement record", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prompt_tokens and completion_tokens count every prompt/completion token, including tool use and thoughts", async () => {
    const billing = createBillingState({ balance: 5 });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
        const handled = billing.handle(restPath, init);
        if (handled) return handled;
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );

    const pricing = model();
    const request: BillableRequest = {
      userId: "user-1",
      reservation: { ok: true, reservationId: "res-1", reservedAmount: 5, availableBalance: 0, balance: 5 },
      pricing,
      context: {
        settings: parseBillingSettings({}),
        policies: new Map(),
        pricing: new Map([[pricingKey("p1", "m1"), pricing]]),
      },
      providerPolicy: null,
      providerId: "p1",
      providerName: "Provider",
      modelId: null,
      modelName: "Model",
      requestId: "123e4567-e89b-42d3-a456-4266554400aa",
      hold: { credits: Decimal.from(5), costUsd: Decimal.from("0.05") },
      inputEstimateTokens: 30,
      startedAt: Date.now(),
    };
    const reported = adaptUsage("gemini", {
      promptTokenCount: 27,
      toolUsePromptTokenCount: 10_309,
      thoughtsTokenCount: 31,
      candidatesTokenCount: 45,
    });

    const summary = await settleBillableRequest(ENV, {}, request, {
      reported,
      outputChars: 180,
      interrupted: false,
      upstreamResponded: true,
      status: "ok",
    });

    expect(summary.usageSource).toBe("actual");
    // The fallback price for the tool-use category makes the charge uncertain.
    expect(summary.settlementStatus).toBe("uncertain");
    expect(billing.settleCalls).toHaveLength(1);
    const usage = billing.settleCalls[0]!.usage!;
    expect(usage.prompt_tokens).toBe(27 + 10_309);
    expect(usage.completion_tokens).toBe(45 + 31);
    expect(usage.reasoning_tokens).toBe(31);
    expect(usage.other_tokens).toEqual({ tool_use_input: 10_309 });
    expect(usage.billing_flags).toEqual(["reasoning_price_unset", "other_price_unset:tool_use_input"]);
  });
});
