/**
 * Provider-specific usage adapters.
 *
 * Every upstream reports token usage in its own shape and with its own
 * semantics. The billing engine must never guess, so each format is adapted
 * here into ONE normalized structure with explicit "was this actually reported"
 * flags:
 *
 *   OpenAI-compatible  `prompt_tokens` INCLUDES cached tokens;
 *                      `completion_tokens` INCLUDES reasoning tokens;
 *                      cached tokens live in `prompt_tokens_details.cached_tokens`.
 *   OpenRouter         same as OpenAI plus `cache_read_input_tokens`,
 *                      `cache_creation_input_tokens`, the Chat Completions
 *                      `prompt_tokens_details.cache_write_tokens` and a USD
 *                      `cost`. `prompt_tokens` is the whole prompt: cached
 *                      reads and cache writes are both part of it.
 *   Anthropic          `input_tokens` EXCLUDES `cache_read_input_tokens` and
 *                      `cache_creation_input_tokens`; thinking is inside
 *                      `output_tokens`.
 *   Gemini             `promptTokenCount` INCLUDES `cachedContentTokenCount`;
 *                      `candidatesTokenCount` EXCLUDES `thoughtsTokenCount`,
 *                      which is billed as output; `toolUsePromptTokenCount` is
 *                      reported outside `promptTokenCount` and is billed as
 *                      input (except for Search grounding, whose retrieved
 *                      tokens are excluded), so it is kept as its own category.
 *
 * Nothing here invents a token count: a category that was not reported stays
 * `0` with its flag `false`, and the settlement layer decides (explicitly, and
 * with an audit flag) what to do about it.
 */

import { Decimal } from "./decimal";
import type { ApiFormat } from "./providerKeys";

export type UsageSource = "actual" | "partial" | "estimated" | "none";

/** Which categories the provider actually reported. */
export interface UsageFields {
  input: boolean;
  output: boolean;
  cached: boolean;
  cacheWrite: boolean;
  reasoning: boolean;
  cost: boolean;
}

export interface NormalizedUsage {
  /** Fresh (non-cached, non-cache-write, non-audio) input tokens. */
  inputTokens: number;
  /** Output tokens, excluding reasoning that is reported separately. */
  outputTokens: number;
  /** Prompt tokens served from the provider cache. */
  cachedInputTokens: number;
  /** Prompt tokens written to the provider cache (Anthropic cache creation). */
  cacheWriteInputTokens: number;
  /**
   * Reasoning tokens. When `reasoningIncludedInOutput` is true they are a
   * subset of `outputTokens` and must NOT be billed again.
   */
  reasoningTokens: number;
  reasoningIncludedInOutput: boolean;
  /** Billable categories carved out of input/output (e.g. audio tokens). */
  otherTokens: Record<string, number>;
  /** Reported numbers that must never be billed (subsets, totals). */
  informational: Record<string, number>;
  /** USD cost the provider itself reported (OpenRouter `usage.cost`). */
  reportedCostUsd: Decimal | null;
  fields: UsageFields;
  /** `actual` only when BOTH input and output were reported. */
  source: UsageSource;
}

/**
 * `otherTokens` categories that are part of the prompt the provider processed.
 * They are counted in `usage_events.prompt_tokens`.
 */
export const PROMPT_SIDE_OTHER_CATEGORIES: readonly string[] = ["audio_input", "tool_use_input"];
/** `otherTokens` categories that are part of the completion. */
export const COMPLETION_SIDE_OTHER_CATEGORIES: readonly string[] = ["audio_output"];
/**
 * Categories the provider bills at its input rate. Without a configured
 * `other_prices` entry their fallback is the model's input price (flagged
 * uncertain), never the higher of input and output.
 */
export const INPUT_PRICED_OTHER_CATEGORIES: readonly string[] = ["tool_use_input"];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A reported token count: finite, non-negative, integral. Otherwise "absent". */
function count(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

function firstCount(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = count(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function obj(value: unknown): Json | null {
  return isObject(value) ? value : null;
}

export function emptyUsage(): NormalizedUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    reasoningTokens: 0,
    reasoningIncludedInOutput: true,
    otherTokens: {},
    informational: {},
    reportedCostUsd: null,
    fields: { input: false, output: false, cached: false, cacheWrite: false, reasoning: false, cost: false },
    source: "none",
  };
}

function finish(usage: NormalizedUsage): NormalizedUsage {
  const { input, output } = usage.fields;
  usage.source = input && output ? "actual" : input || output ? "partial" : "none";
  return usage;
}

/** Adds `value` under `key` when it is a positive reported number. */
function put(target: Record<string, number>, key: string, value: number | null): void {
  if (value !== null && value > 0) target[key] = value;
}

export interface UsageAdapterContext {
  /** Provider base URL; used to recognise OpenRouter's extra usage fields. */
  baseUrl?: string | null;
}

export function isOpenRouter(baseUrl?: string | null): boolean {
  if (!baseUrl) return false;
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
  } catch {
    return /(?:^|\/\/)(?:[\w-]+\.)?openrouter\.ai(?:[:/]|$)/i.test(baseUrl);
  }
}

/**
 * OpenAI-compatible usage (`openai`, `custom`, and every gateway that copies
 * the shape: OpenRouter, Groq, Together, DeepSeek, xAI, Mistral, Fireworks…).
 */
function adaptOpenAICompatible(raw: Json, ctx?: UsageAdapterContext): NormalizedUsage {
  const usage = emptyUsage();
  const promptDetails = obj(raw.prompt_tokens_details);
  const completionDetails = obj(raw.completion_tokens_details);

  const prompt = firstCount(raw.prompt_tokens, raw.input_tokens);
  const completion = firstCount(raw.completion_tokens, raw.output_tokens);
  const cached = firstCount(
    promptDetails?.cached_tokens,
    raw.cache_read_input_tokens,
    raw.cached_tokens,
    // DeepSeek: prompt_tokens = cache hit + cache miss.
    raw.prompt_cache_hit_tokens,
  );
  const cacheWrite = firstCount(
    raw.cache_creation_input_tokens,
    promptDetails?.cache_creation_tokens,
    // OpenRouter Chat Completions: `prompt_tokens_details.cache_write_tokens`.
    promptDetails?.cache_write_tokens,
  );
  const reasoning = firstCount(completionDetails?.reasoning_tokens, raw.reasoning_tokens);
  const audioIn = count(promptDetails?.audio_tokens);
  const audioOut = count(completionDetails?.audio_tokens);

  // Audio tokens are billed at audio rates, so they are carved out of the
  // text totals and priced through `other_prices`.
  const carved = (cached ?? 0) + (cacheWrite ?? 0) + (audioIn ?? 0);
  if (prompt !== null) {
    usage.fields.input = true;
    usage.inputTokens = Math.max(0, prompt - carved);
  }
  if (completion !== null) {
    usage.fields.output = true;
    usage.outputTokens = Math.max(0, completion - (audioOut ?? 0));
  }
  if (cached !== null) {
    usage.fields.cached = true;
    // A provider that reports more cached than prompt tokens is inconsistent;
    // never let that produce a negative fresh-input figure.
    usage.cachedInputTokens = prompt !== null ? Math.min(cached, prompt) : cached;
  }
  if (cacheWrite !== null) {
    usage.fields.cacheWrite = true;
    usage.cacheWriteInputTokens = prompt !== null ? Math.min(cacheWrite, Math.max(0, prompt - usage.cachedInputTokens)) : cacheWrite;
  }
  if (reasoning !== null) {
    usage.fields.reasoning = true;
    // OpenAI-style: reasoning is part of completion_tokens.
    usage.reasoningTokens = reasoning;
    usage.reasoningIncludedInOutput = true;
  }
  put(usage.otherTokens, "audio_input", audioIn);
  put(usage.otherTokens, "audio_output", audioOut);
  put(usage.informational, "total_tokens", count(raw.total_tokens));
  put(usage.informational, "accepted_prediction_tokens", count(completionDetails?.accepted_prediction_tokens));
  put(usage.informational, "rejected_prediction_tokens", count(completionDetails?.rejected_prediction_tokens));

  if (isOpenRouter(ctx?.baseUrl) || raw.cost !== undefined) {
    const cost = Decimal.fromDb(raw.cost);
    if (cost !== null && !cost.isNegative()) {
      usage.reportedCostUsd = cost;
      usage.fields.cost = true;
    }
    const details = obj(raw.cost_details);
    const upstreamCost = Decimal.fromDb(details?.upstream_inference_cost);
    if (upstreamCost !== null && !upstreamCost.isNegative()) {
      usage.informational.upstream_inference_cost_micro = Math.round(upstreamCost.mul(Decimal.from(1_000_000)).toNumber());
    }
  }
  return finish(usage);
}

/** Anthropic Messages usage: cache tokens are NOT part of `input_tokens`. */
function adaptAnthropic(raw: Json): NormalizedUsage {
  const usage = emptyUsage();
  const input = count(raw.input_tokens);
  const output = count(raw.output_tokens);
  const cached = count(raw.cache_read_input_tokens);
  const creation = obj(raw.cache_creation);
  const cacheWrite = firstCount(
    raw.cache_creation_input_tokens,
    creation
      ? (() => {
          const short = count(creation.ephemeral_5m_input_tokens);
          const long = count(creation.ephemeral_1h_input_tokens);
          if (short === null && long === null) return null;
          return (short ?? 0) + (long ?? 0);
        })()
      : null,
  );
  if (input !== null) {
    usage.fields.input = true;
    usage.inputTokens = input;
  }
  if (output !== null) {
    usage.fields.output = true;
    usage.outputTokens = output;
  }
  if (cached !== null) {
    usage.fields.cached = true;
    usage.cachedInputTokens = cached;
  }
  if (cacheWrite !== null) {
    usage.fields.cacheWrite = true;
    usage.cacheWriteInputTokens = cacheWrite;
  }
  // Anthropic does not report thinking tokens separately: they are inside
  // `output_tokens`, so there is nothing to carve out or double count.
  usage.reasoningIncludedInOutput = true;
  const serverToolUse = obj(raw.server_tool_use);
  put(usage.informational, "web_search_requests", count(serverToolUse?.web_search_requests));
  return finish(usage);
}

/** Gemini `usageMetadata`: thoughts are separate from candidates. */
function adaptGemini(raw: Json): NormalizedUsage {
  const usage = emptyUsage();
  const prompt = count(raw.promptTokenCount);
  const candidates = count(raw.candidatesTokenCount);
  const cached = count(raw.cachedContentTokenCount);
  const thoughts = count(raw.thoughtsTokenCount);
  const toolUse = count(raw.toolUsePromptTokenCount);

  if (prompt !== null) {
    usage.fields.input = true;
    usage.inputTokens = Math.max(0, prompt - (cached ?? 0));
  }
  if (candidates !== null) {
    usage.fields.output = true;
    usage.outputTokens = candidates;
  }
  if (cached !== null) {
    usage.fields.cached = true;
    usage.cachedInputTokens = prompt !== null ? Math.min(cached, prompt) : cached;
  }
  if (thoughts !== null) {
    usage.fields.reasoning = true;
    usage.reasoningTokens = thoughts;
    // Gemini reports thoughts outside `candidatesTokenCount`; they are billed
    // as output (at the reasoning price when one is configured).
    usage.reasoningIncludedInOutput = false;
  }
  // Tool-use prompt tokens (URL context, file search, tool retrieval) are
  // outside `promptTokenCount` yet billed as input; Search grounding is the
  // documented exception (its retrieved tokens are excluded). `usageMetadata`
  // alone cannot tell the tools apart, so the tokens get their own category:
  // priced from `other_prices.tool_use_input`, otherwise at the input price
  // and flagged uncertain — never dropped.
  put(usage.otherTokens, "tool_use_input", toolUse);
  put(usage.informational, "total_tokens", count(raw.totalTokenCount));
  return finish(usage);
}

/**
 * Adapts the `usage` object of a non-streaming response.
 * `format` is the provider's API format, never a guess from the payload.
 */
export function adaptUsage(format: ApiFormat, raw: unknown, ctx?: UsageAdapterContext): NormalizedUsage {
  if (!isObject(raw)) return emptyUsage();
  if (format === "anthropic") return adaptAnthropic(raw);
  if (format === "gemini") return adaptGemini(raw);
  return adaptOpenAICompatible(raw, ctx);
}

/**
 * Accumulates usage across the events of one SSE stream.
 *
 * Per-format rules:
 *   - Anthropic: `message_start` carries input + cache tokens; only
 *     `message_delta` carries the FINAL output count, so an output figure seen
 *     in `message_start` is ignored (it is a placeholder, usually 1).
 *   - Gemini: every chunk repeats cumulative `usageMetadata`; the latest wins.
 *   - OpenAI-compatible: the final chunk carries `usage` when the caller asked
 *     for it (`stream_options.include_usage`); a provider that ignores the
 *     option simply never reports anything, which stays `source: "none"`.
 */
export class StreamUsageTracker {
  private readonly format: ApiFormat;
  private readonly ctx?: UsageAdapterContext;
  private usage: NormalizedUsage = emptyUsage();

  constructor(format: ApiFormat, ctx?: UsageAdapterContext) {
    this.format = format;
    this.ctx = ctx;
  }

  observe(format: ApiFormat, event: unknown): void {
    if (!isObject(event)) return;
    if (format === "anthropic") {
      const type = event.type;
      if (type === "message_start") {
        const message = obj(event.message);
        // `message_start` is the only event that carries the input (and cache)
        // tokens, so they must be accepted here; its output figure is a
        // placeholder and stays ignored.
        this.merge(adaptAnthropic(obj(message?.usage) ?? {}), { input: true, output: false });
      } else if (type === "message_delta") {
        this.merge(adaptAnthropic(obj(event.usage) ?? {}), { input: true, output: true });
      }
      return;
    }
    if (format === "gemini") {
      const metadata = obj(event.usageMetadata);
      if (metadata) this.merge(adaptGemini(metadata), { input: true, output: true });
      return;
    }
    const usage = obj(event.usage);
    if (usage) this.merge(adaptOpenAICompatible(usage, this.ctx), { input: true, output: true });
  }

  /** Latest reported value wins per field; a later event never clears a field. */
  private merge(next: NormalizedUsage, accept: { input?: boolean; output?: boolean }): void {
    const current = this.usage;
    if (next.fields.input && accept.input) {
      current.fields.input = true;
      current.inputTokens = next.inputTokens;
    }
    if (next.fields.output && accept.output) {
      current.fields.output = true;
      current.outputTokens = next.outputTokens;
    }
    if (next.fields.cached) {
      current.fields.cached = true;
      current.cachedInputTokens = next.cachedInputTokens;
    }
    if (next.fields.cacheWrite) {
      current.fields.cacheWrite = true;
      current.cacheWriteInputTokens = next.cacheWriteInputTokens;
    }
    if (next.fields.reasoning) {
      current.fields.reasoning = true;
      current.reasoningTokens = next.reasoningTokens;
      current.reasoningIncludedInOutput = next.reasoningIncludedInOutput;
    }
    if (next.fields.cost && next.reportedCostUsd) {
      current.fields.cost = true;
      current.reportedCostUsd = next.reportedCostUsd;
    }
    for (const [key, value] of Object.entries(next.otherTokens)) current.otherTokens[key] = value;
    for (const [key, value] of Object.entries(next.informational)) current.informational[key] = value;
    finish(current);
  }

  snapshot(): NormalizedUsage {
    return {
      ...this.usage,
      otherTokens: { ...this.usage.otherTokens },
      informational: { ...this.usage.informational },
      fields: { ...this.usage.fields },
    };
  }
}

/** Adds two normalized usages (e.g. a Mode B tool round plus the final answer). */
export function mergeUsages(a: NormalizedUsage, b: NormalizedUsage): NormalizedUsage {
  const sum = (x: number, y: number) => x + y;
  const other: Record<string, number> = { ...a.otherTokens };
  for (const [key, value] of Object.entries(b.otherTokens)) other[key] = sum(other[key] ?? 0, value);
  const informational: Record<string, number> = { ...a.informational };
  for (const [key, value] of Object.entries(b.informational)) informational[key] = sum(informational[key] ?? 0, value);
  const fields: UsageFields = {
    input: a.fields.input && b.fields.input,
    output: a.fields.output && b.fields.output,
    cached: a.fields.cached || b.fields.cached,
    cacheWrite: a.fields.cacheWrite || b.fields.cacheWrite,
    reasoning: a.fields.reasoning || b.fields.reasoning,
    cost: a.fields.cost || b.fields.cost,
  };
  // Reasoning that is included in output must not be added twice: only the
  // separately reported part is summed as its own category.
  const separateReasoning = (u: NormalizedUsage) => (u.reasoningIncludedInOutput ? 0 : u.reasoningTokens);
  // Reasoning that sits inside `outputTokens` is recorded for the audit trail
  // only; it is never added to the billable reasoning figure.
  put(
    informational,
    "reasoning_included_in_output",
    (a.reasoningIncludedInOutput ? a.reasoningTokens : 0) + (b.reasoningIncludedInOutput ? b.reasoningTokens : 0),
  );
  const merged: NormalizedUsage = {
    inputTokens: sum(a.inputTokens, b.inputTokens),
    outputTokens: sum(a.outputTokens, b.outputTokens),
    cachedInputTokens: sum(a.cachedInputTokens, b.cachedInputTokens),
    cacheWriteInputTokens: sum(a.cacheWriteInputTokens, b.cacheWriteInputTokens),
    reasoningTokens: sum(separateReasoning(a), separateReasoning(b)),
    reasoningIncludedInOutput: false,
    otherTokens: other,
    informational,
    reportedCostUsd:
      a.reportedCostUsd && b.reportedCostUsd ? a.reportedCostUsd.add(b.reportedCostUsd) : a.reportedCostUsd ?? b.reportedCostUsd,
    fields,
    source: "none",
  };
  return finish(merged);
}
