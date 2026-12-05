/**
 * Output-length handling, shared by the browser (own-key chats) and the edge functions (site models).
 * Dependency-free on purpose: `functions/` imports it.
 *
 * Why this exists: every chat used to ask the model for at most 4096 tokens. A login form fits in that; a login
 * form plus a chat room does not. The model was cut off in the middle of a file, the app stored the half-written
 * file as a finished answer, and the preview showed a blank page. "Fixing" it asked for the same 4096 tokens
 * again, so it was cut off at the same place again.
 */

/** The factory default for the "max tokens" setting. It is a default, not a deliberate choice. */
export const DEFAULT_CHAT_MAX_TOKENS = 4096;

/** What a request that writes or edits a project asks for when the setting is still at its default. */
export const BUILD_MAX_OUTPUT_TOKENS = 16_384;

/** The most the site's edge functions accept in one request. */
export const MAX_OUTPUT_TOKENS_CEILING = 32_768;

/** A length nearly every model accepts: what the server falls back to when a provider refuses ours without a number. */
export const SAFE_OUTPUT_TOKENS = 8_192;

/** `finish_reason` values (OpenAI, Anthropic, Gemini and compatible gateways) that mean "stopped at the length limit". */
const LIMIT_FINISH_REASONS = new Set([
  "length",
  "max_tokens",
  "max_output_tokens",
  "max_completion_tokens",
  "model_length",
  "output_limit",
]);

export function isOutputLimitFinish(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return LIMIT_FINISH_REASONS.has(reason.trim().toLowerCase());
}

/**
 * The output budget for one request. Plain chat keeps whatever the user set. A build/edit request treats the
 * untouched default (4096) as "not set" and uses a budget a whole page fits in; a larger value the user chose on
 * purpose is respected.
 */
export function buildOutputBudget(setting: number | undefined, isBuild: boolean): number {
  const base = typeof setting === "number" && Number.isFinite(setting) && setting > 0 ? Math.floor(setting) : DEFAULT_CHAT_MAX_TOKENS;
  if (!isBuild) return base;
  const wanted = base <= DEFAULT_CHAT_MAX_TOKENS ? BUILD_MAX_OUTPUT_TOKENS : base;
  return Math.min(MAX_OUTPUT_TOKENS_CEILING, wanted);
}

/* ------------------------------------------------------------------ */
/* Limits learned from provider errors                                  */
/* ------------------------------------------------------------------ */

const learnedLimits = new Map<string, number>();

/** The output limit a provider/model pair told us about (undefined until it has refused a request). */
export function learnedOutputLimit(key: string): number | undefined {
  return learnedLimits.get(key);
}

export function rememberOutputLimit(key: string, limit: number): void {
  if (!Number.isFinite(limit) || limit < MIN_PLAUSIBLE_LIMIT) return;
  learnedLimits.set(key, Math.floor(limit));
}

/** Test hook. */
export function forgetLearnedOutputLimits(): void {
  learnedLimits.clear();
}

const MIN_PLAUSIBLE_LIMIT = 256;

function toLimit(raw: string | undefined): number | null {
  if (!raw) return null;
  const value = Number(raw.replace(/[,_\s]/g, ""));
  return Number.isFinite(value) && value >= MIN_PLAUSIBLE_LIMIT ? Math.floor(value) : null;
}

/**
 * Reads the allowed output length out of a "max_tokens is too large" style error. Providers word it differently:
 *
 *   OpenAI     "max_tokens is too large: 16384. This model supports at most 4096 completion tokens"
 *   Anthropic  "max_tokens: 16384 > 8192, which is the maximum allowed number of output tokens for ..."
 *   Groq/Mistral "max_tokens must be less than or equal to 8192"
 *   DeepSeek   "Invalid max_tokens value, the valid range of max_tokens is [1, 8192]"
 *   Gemini     "maxOutputTokens ... must be less than or equal to 8192" / "between 1 and 8192"
 *   Context    "maximum context length is 8192 tokens. However, you requested 16500 tokens (4096 in the messages ..."
 *
 * Returns null when the text is not a length complaint, so callers never retry blindly.
 */
export function parseMaxTokensLimit(message: string | null | undefined): number | null {
  if (!message) return null;
  const text = message.replace(/\s+/g, " ");
  if (!/max(?:imum)?[_ ]?(?:completion[_ ])?tokens|max_output_tokens|maxoutputtokens|completion tokens|output tokens|context length/i.test(text)) {
    return null;
  }

  const direct: RegExp[] = [
    /supports? at most [`'"]?([\d,_]+)/i,
    /at most [`'"]?([\d,_]+)[`'"]? (?:completion |output )?tokens/i,
    /> [`'"]?([\d,_]+)[`'"]?,? which is the maximum allowed/i,
    /maximum allowed number of output tokens[^\d]{0,40}([\d,_]+)/i,
    /(?:less than|lower than|smaller than) or equal to [`'"]?([\d,_]+)/i,
    /expected a value <= [`'"]?([\d,_]+)/i,
    /valid range of max_tokens is \[\s*\d+\s*,\s*([\d,_]+)\s*\]/i,
    /range[^\d]{0,30}\d+\s*(?:,|-|to|and)\s*([\d,_]+)/i,
    /between \d+ and [`'"]?([\d,_]+)/i,
    /max(?:imum)?[_ ]?(?:completion[_ ])?tokens[^\d]{0,24}(?:is|of|=|:)\s*([\d,_]+)[^\d]{0,12}(?:max|limit|allowed)/i,
  ];
  for (const pattern of direct) {
    const hit = toLimit(pattern.exec(text)?.[1]);
    if (hit) return hit;
  }
  // Gemini: "supported range is from 1 (inclusive) to 8193 (exclusive)".
  const exclusive = toLimit(/to ([\d,_]+) \(exclusive\)/i.exec(text)?.[1]);
  if (exclusive) return exclusive - 1;

  // "maximum context length is C ... (P in the messages ...": what is left for the answer.
  const context = /maximum context length is ([\d,_]+)/i.exec(text)?.[1];
  const prompt =
    /\(\s*([\d,_]+) in the (?:messages|prompt|input)/i.exec(text)?.[1] ??
    /\(\s*([\d,_]+) of text input/i.exec(text)?.[1] ??
    /([\d,_]+) in the (?:messages|prompt|input)/i.exec(text)?.[1];
  const windowSize = toLimit(context);
  const promptSize = Number(prompt?.replace(/[,_\s]/g, ""));
  if (windowSize && Number.isFinite(promptSize) && promptSize > 0) {
    const left = windowSize - promptSize - 64;
    return left >= MIN_PLAUSIBLE_LIMIT ? left : null;
  }
  return null;
}

/** The error is about the output length, even if it does not say what the limit is. */
export function complainsAboutOutputLength(message: string | null | undefined): boolean {
  if (!message) return false;
  return /max(?:imum)?[_ ]?(?:completion[_ ])?tokens|max_output_tokens|maxoutputtokens|completion tokens|output tokens|context length/i.test(message);
}

/**
 * Lowers the output length field of an already serialised request body. Handles the three request shapes:
 * `max_tokens` (OpenAI, Anthropic, most gateways), `max_completion_tokens`, and Gemini's
 * `generationConfig.maxOutputTokens`. Returns null when nothing needed lowering (so nothing is re-sent).
 */
export function withLoweredMaxTokens(body: string, limit: number): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const root = parsed as Record<string, unknown>;
  let changed = false;
  for (const key of ["max_tokens", "max_completion_tokens"]) {
    const value = root[key];
    if (typeof value === "number" && value > limit) {
      root[key] = limit;
      changed = true;
    }
  }
  const config = root.generationConfig;
  if (config && typeof config === "object") {
    const gen = config as Record<string, unknown>;
    if (typeof gen.maxOutputTokens === "number" && gen.maxOutputTokens > limit) {
      gen.maxOutputTokens = limit;
      changed = true;
    }
  }
  return changed ? JSON.stringify(root) : null;
}
