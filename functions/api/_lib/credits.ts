// Server-only token-based credit engine: formula, atomic reservations, commit/release,
// one-time signup grant, and friendly credits_exhausted responses.
//
// Security invariant:
//   * Credits are calculated and deducted strictly on the server using service_role RPCs.
//   * Client-supplied credit amounts or weights are never accepted.
//   * No API keys, tokens, or secrets are ever logged or returned.

import { apiHeaders, type SecurityEnv } from "../security";
import { Decimal } from "./decimal";
import { eq, sbJson, SupabaseRequestError, type SupabaseEnv } from "./supabase";

export const DEFAULT_SIGNUP_CREDITS = 5;
export const DEFAULT_MODEL_WEIGHT = 1;
/** Smallest chargeable amount. Replaces the old 0.5 "step" rounding entirely. */
export const DEFAULT_MIN_CREDITS_PER_REQUEST = 0.01;
/** Ceiling for a single request. Calibrated so 5 credits buy a real session. */
export const DEFAULT_MAX_CREDITS_PER_REQUEST = 2;
/** Price per 1k *input* tokens, in credits. Admin-editable in app_settings. */
export const DEFAULT_INPUT_RATE = 0.01;
/** Price per 1k *output* tokens, in credits. Admin-editable in app_settings. */
export const DEFAULT_OUTPUT_RATE = 0.2;
/** Cached prompt tokens are billed at this fraction of the input rate. */
export const CACHED_INPUT_RATE_FACTOR = 0.1;
/** Billing precision. Balances are numeric(12,4); everything is rounded here. */
export const CREDIT_DECIMALS = 4;
export const DEFAULT_RESERVATION_MAX_TOKENS = 4096;
const MAX_RESERVATION_TOKENS_CAP = 32_768;
/** Output tokens assumed for a short request (a normal chat answer). */
const RESERVATION_OUTPUT_FLOOR = 1500;
/** The hold grows with the conversation: this fraction of the prompt. */
const RESERVATION_OUTPUT_FRACTION = 0.25;

/**
 * Task weight lookup strictly derived from the selected skill (not ad-hoc guessing).
 * - Normal chat: 1.0
 * - Project building (website / game): 1.5
 * - Image analysis (`vision` / `image_analysis`, or chat messages containing images): 1.2
 * - Deep thinking / research (`deep_thinking`): 1.5
 * - Unrecognized/other skill: defaults explicitly to 1.0
 */
export const TASK_WEIGHTS: Readonly<Record<string, number>> = {
  chat: 1.0,
  website: 1.5,
  game: 1.5,
  deep_thinking: 1.5,
  vision: 1.2,
  image_analysis: 1.2,
  other: 1.0,
};

export interface CreditPolicy {
  signupCredits: number;
  minCreditsPerRequest: number;
  maxCreditsPerRequest: number;
  /** Credits per 1k input tokens (before model multiplier / task weight). */
  inputRate: number;
  /** Credits per 1k output tokens (before model multiplier / task weight). */
  outputRate: number;
}

export interface CreditSettingsLike {
  default_signup_credits?: number | string | null;
  min_credits_per_request?: number | string | null;
  max_credits_per_request?: number | string | null;
  credit_input_rate?: number | string | null;
  credit_output_rate?: number | string | null;
}

/**
 * Rounds to the billing precision (4 decimals). Kept as the single conversion
 * point: balances/ledger/reservations are numeric(12,4), so nothing in this file
 * may leak a value with more precision than that.
 */
export function roundCredits(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** CREDIT_DECIMALS;
  return Math.round(value * factor) / factor;
}

/** Rounds to the 2-decimal precision of legacy `numeric(12,2)` deployments. */
export function roundCreditsLegacy(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

/**
 * Human-readable credit number. Keeps up to 4 decimals but trims trailing zeros,
 * e.g. 3 -> "3", 0.125 -> "0.125", 0.0004 -> "0.0004".
 */
export function formatCreditNumber(value: number): string {
  const rounded = roundCredits(Math.max(0, value));
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(CREDIT_DECIMALS).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * UI-facing credit amount (2 decimals, never lossy-looking): anything below
 * 0.01 that is actually non-zero renders as "<0.01" so a real charge is never
 * displayed as "0".
 */
export function formatCreditDisplay(value: number): string {
  const safe = Math.max(0, roundCredits(Number(value) || 0));
  if (safe > 0 && safe < 0.01) return "<0.01";
  const two = Math.round(safe * 100) / 100;
  if (Number.isInteger(two)) return String(two);
  return two.toFixed(2).replace(/0$/, "");
}

/**
 * Display form of a dynamic-billing credit amount (up to 6 decimals, trailing
 * zeros trimmed): 0.027 -> "0.027", 3 -> "3", 0.000001 -> "0.000001".
 */
export function formatCredits(value: number | string | Decimal): string {
  let decimal: Decimal;
  try {
    decimal = value instanceof Decimal ? value : Decimal.from(value);
  } catch {
    return "0";
  }
  const text = decimal.round(6, "half_up").toFixed(6);
  return text.replace(/0+$/, "").replace(/\.$/, "") || "0";
}

function parseNonNegativeNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

export function extractCreditPolicy(settings?: CreditSettingsLike | null): CreditPolicy {
  const signup = parseNonNegativeNumber(settings?.default_signup_credits) ?? DEFAULT_SIGNUP_CREDITS;
  const minReq =
    parseNonNegativeNumber(settings?.min_credits_per_request) ?? DEFAULT_MIN_CREDITS_PER_REQUEST;
  const rawMax =
    parseNonNegativeNumber(settings?.max_credits_per_request) ?? DEFAULT_MAX_CREDITS_PER_REQUEST;
  const maxReq = Math.max(minReq, rawMax);
  // A zero rate would make every request free; only a *configured* positive value
  // overrides the default.
  const inputRate = positiveOr(settings?.credit_input_rate, DEFAULT_INPUT_RATE);
  const outputRate = positiveOr(settings?.credit_output_rate, DEFAULT_OUTPUT_RATE);
  return {
    signupCredits: roundCredits(signup),
    minCreditsPerRequest: roundCredits(minReq),
    maxCreditsPerRequest: roundCredits(maxReq),
    inputRate: roundCredits(inputRate),
    outputRate: roundCredits(outputRate),
  };
}

function positiveOr(value: unknown, fallback: number): number {
  const parsed = parseNonNegativeNumber(value);
  return parsed !== null && parsed > 0 ? parsed : fallback;
}

/** Multiplier bounds for `catalog_models.model_weight` (admin-editable). */
export const MIN_MODEL_MULTIPLIER = 0.05;
export const MAX_MODEL_MULTIPLIER = 20;

/**
 * Clamps an admin-supplied model multiplier into the supported range.
 * Returns null when the value is not a usable number so callers can reject it
 * instead of silently billing the wrong amount.
 */
export function normalizeModelMultiplier(value: unknown): number | null {
  const parsed = parseNonNegativeNumber(value);
  if (parsed === null || parsed <= 0) return null;
  return roundCredits(Math.min(MAX_MODEL_MULTIPLIER, Math.max(MIN_MODEL_MULTIPLIER, parsed)));
}

/**
 * Resolves a model's billing multiplier. Defaults explicitly to 1 when no
 * multiplier is configured on the catalog model, and clamps into
 * [0.05, 20] so a bad row can never zero out or explode billing.
 */
export function resolveModelWeight(weight: number | string | null | undefined): number {
  const normalized = normalizeModelMultiplier(weight);
  return normalized === null ? DEFAULT_MODEL_WEIGHT : normalized;
}

/**
 * Resolves task weight strictly from the selected skill (plus explicit image attachments
 * for image-analysis tasks when the active skill is normal chat/other).
 */
export function resolveTaskWeight(
  skill: string | null | undefined,
  options?: { hasImages?: boolean },
): number {
  const normalized = (skill ?? "").trim().toLowerCase();
  if (normalized === "website" || normalized === "game") return TASK_WEIGHTS.website;
  if (normalized === "deep_thinking") return TASK_WEIGHTS.deep_thinking;
  if (normalized === "vision" || normalized === "image_analysis") return TASK_WEIGHTS.vision;
  if (options?.hasImages) return TASK_WEIGHTS.vision;
  return TASK_WEIGHTS[normalized] ?? 1.0;
}

/**
 * Detects whether any message in the request carries image content (for image-analysis weight).
 */
export function hasImagesInMessages(messages: unknown): boolean {
  if (!Array.isArray(messages)) return false;
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const record = msg as { hasImages?: unknown; content?: unknown };
    if (record.hasImages === true) return true;
    if (Array.isArray(record.content)) {
      for (const part of record.content) {
        if (!part || typeof part !== "object") continue;
        const type = (part as { type?: unknown }).type;
        if (type === "image_url" || type === "image" || type === "input_image") return true;
      }
    }
  }
  return false;
}

/**
 * Fallback token estimator when an upstream provider omits `usage`:
 * divides character length by 4 (ceiling).
 */
export function estimateTokensFromLength(textOrChars: string | number): number {
  const chars = typeof textOrChars === "number" ? textOrChars : textOrChars.length;
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  return Math.ceil(chars / 4);
}

export interface CreditCalculationInput {
  /** Fresh (non-cached) prompt tokens. */
  tokensIn: number;
  tokensOut: number;
  /**
   * Prompt tokens the provider served from its cache (OpenAI `prompt_tokens_details.cached_tokens`,
   * Anthropic `cache_read_input_tokens`, OpenRouter `cache_read_input_tokens`). Billed at
   * CACHED_INPUT_RATE_FACTOR of the input rate. Never added on top of `tokensIn`.
   */
  tokensCached?: number | null;
  /** `catalog_models.model_weight`, i.e. the admin-set multiplier (0.05–20). */
  modelWeight?: number | null;
  taskWeight?: number | null;
  policy?: Partial<CreditPolicy>;
}

export interface CreditBreakdown {
  credits: number;
  inputCredits: number;
  outputCredits: number;
  cachedCredits: number;
  /** Unclamped, unrounded cost — useful for diagnostics and tests. */
  raw: number;
  tokensIn: number;
  tokensCached: number;
  tokensOut: number;
  modelMultiplier: number;
  taskWeight: number;
  clamped: "none" | "min" | "max";
}

/**
 * The billing formula. One place, no step rounding:
 *
 *   credits = (freshInput/1000 × inputRate + cached/1000 × inputRate × 0.1
 *              + output/1000 × outputRate) × modelMultiplier × taskWeight
 *
 * then clamped to [minCreditsPerRequest, maxCreditsPerRequest] and rounded to
 * 4 decimals (the precision of `numeric(12,4)`). A request that produced no
 * tokens at all is free — the reservation covers aborted/errored streams.
 */
export function calculateCreditBreakdown(input: CreditCalculationInput): CreditBreakdown {
  const tokensCached = Math.max(0, Math.floor(Number(input.tokensCached) || 0));
  const rawIn = Math.max(0, Math.floor(Number(input.tokensIn) || 0));
  // Providers that report a *total* prompt count including cached tokens must not
  // be billed twice, so cached is always carved out of the input figure.
  const tokensIn = Math.max(0, rawIn - Math.min(rawIn, tokensCached));
  const tokensOut = Math.max(0, Math.floor(Number(input.tokensOut) || 0));

  const modelMultiplier = resolveModelWeight(input.modelWeight);
  const taskWeight =
    typeof input.taskWeight === "number" && Number.isFinite(input.taskWeight) && input.taskWeight > 0
      ? input.taskWeight
      : 1.0;

  const inputRate = positiveOr(input.policy?.inputRate, DEFAULT_INPUT_RATE);
  const outputRate = positiveOr(input.policy?.outputRate, DEFAULT_OUTPUT_RATE);
  const minCredits = roundCredits(Math.max(0, input.policy?.minCreditsPerRequest ?? DEFAULT_MIN_CREDITS_PER_REQUEST));
  const maxCredits = roundCredits(
    Math.max(minCredits, input.policy?.maxCreditsPerRequest ?? DEFAULT_MAX_CREDITS_PER_REQUEST),
  );

  const scale = modelMultiplier * taskWeight;
  const inputCredits = (tokensIn / 1000) * inputRate * scale;
  const cachedCredits = (tokensCached / 1000) * inputRate * CACHED_INPUT_RATE_FACTOR * scale;
  const outputCredits = (tokensOut / 1000) * outputRate * scale;
  const raw = inputCredits + cachedCredits + outputCredits;

  const noTokens = tokensIn + tokensCached + tokensOut <= 0;
  let credits = raw;
  let clamped: CreditBreakdown["clamped"] = "none";
  if (noTokens || raw <= 0) {
    credits = 0;
  } else if (raw > maxCredits) {
    credits = maxCredits;
    clamped = "max";
  } else if (raw < minCredits) {
    credits = minCredits;
    clamped = "min";
  }

  return {
    credits: roundCredits(credits),
    inputCredits: roundCredits(inputCredits),
    outputCredits: roundCredits(outputCredits),
    cachedCredits: roundCredits(cachedCredits),
    raw,
    tokensIn,
    tokensCached,
    tokensOut,
    modelMultiplier,
    taskWeight,
    clamped,
  };
}

export function calculateTokenCredits(input: CreditCalculationInput): number {
  return calculateCreditBreakdown(input).credits;
}

export interface ReservationEstimateInput {
  promptTokens: number;
  maxTokens?: number | null;
  modelWeight?: number | null;
  taskWeight?: number | null;
  policy?: Partial<CreditPolicy>;
}

/**
 * Estimates the credits to *hold* before sending the upstream request.
 *
 * The hold must cover a realistic reply, not the theoretical worst case: locking
 * `max_tokens` worth of output made a one-line "hello" reserve the full cap and
 * made a 5-credit account look empty. So the output estimate is
 *
 *   min(max_tokens, max(RESERVATION_OUTPUT_FLOOR, promptTokens × 0.25))
 *
 * i.e. at least a normal answer, growing with the conversation, never more than
 * the caller allowed. The hold is always settled down to the actual cost and the
 * remainder released (see commit/release), so an over-estimate costs nothing but
 * a momentarily lower available balance.
 */
export function estimateReservationCredits(input: ReservationEstimateInput): number {
  const promptTokens = Math.max(1, Math.floor(Number(input.promptTokens) || 0));
  const configuredMax =
    typeof input.maxTokens === "number" && Number.isFinite(input.maxTokens) && input.maxTokens > 0
      ? Math.min(Math.floor(input.maxTokens), MAX_RESERVATION_TOKENS_CAP)
      : DEFAULT_RESERVATION_MAX_TOKENS;
  const realisticOutput = Math.max(
    RESERVATION_OUTPUT_FLOOR,
    Math.ceil(promptTokens * RESERVATION_OUTPUT_FRACTION),
  );
  const outputEstimate = Math.max(1, Math.min(configuredMax, realisticOutput));
  const estimated = calculateTokenCredits({
    tokensIn: promptTokens,
    tokensOut: outputEstimate,
    modelWeight: input.modelWeight,
    taskWeight: input.taskWeight,
    policy: input.policy,
  });
  // Always hold at least the configured minimum so the request cannot be settled
  // for less than the floor, and never more than the per-request cap.
  const minCredits = roundCredits(
    Math.max(0, input.policy?.minCreditsPerRequest ?? DEFAULT_MIN_CREDITS_PER_REQUEST),
  );
  return roundCredits(Math.max(minCredits, estimated));
}

/**
 * Caps a hold at what the user actually has available, so a request is never
 * rejected merely because the *estimate* exceeded the balance while the real
 * cost would fit. Returns 0 when nothing is available.
 */
export function capReservationToBalance(estimated: number, availableBalance: number): number {
  const estimate = Math.max(0, roundCredits(Number(estimated) || 0));
  const available = Math.max(0, roundCredits(Number(availableBalance) || 0));
  return roundCredits(Math.min(estimate, available));
}

/**
 * `required` is the realistic cost of the request (input plus a normal answer),
 * not the safe maximum: it is the amount the balance must cover to start.
 *
 * `totalBalance` is the balance before the holds of requests that are still
 * running. When it is larger than `remaining`, those credits are reserved, not
 * spent, and the message says so instead of "you used all your credits".
 */
export function creditsExhaustedMessage(remaining: number, required?: number, totalBalance?: number): string {
  const formatted = formatCreditNumber(remaining);
  const needed =
    typeof required === "number" && Number.isFinite(required) && required > 0
      ? ` This request needs about ${formatCredits(required)} credits.`
      : "";
  if (
    typeof totalBalance === "number" &&
    Number.isFinite(totalBalance) &&
    roundCredits(remaining) < roundCredits(totalBalance)
  ) {
    return (
      `Your credits are reserved by a request that is still running ` +
      `(${formatted} of ${formatCreditNumber(Math.max(0, totalBalance))} available).${needed} ` +
      "Wait for it to finish, then try again."
    );
  }
  if (roundCredits(remaining) <= 0) {
    return `You have used all your credits (${formatted} credits remaining).${needed} Add your own provider key or contact the administrator to continue.`;
  }
  return `You don't have enough credits for this request (${formatted} credits remaining).${needed} Add your own provider key or contact the administrator to continue.`;
}

export function creditsExhaustedResponse(
  request: Request,
  env: SecurityEnv,
  remaining: number,
  required?: number,
  totalBalance?: number,
): Response {
  const safeRemaining = roundCredits(Math.max(0, remaining));
  const message = creditsExhaustedMessage(safeRemaining, required, totalBalance);
  const safeRequired =
    typeof required === "number" && Number.isFinite(required) && required > 0 ? required : undefined;
  return new Response(
    JSON.stringify({
      error: {
        message,
        code: "credits_exhausted",
        status: 402,
        remaining: safeRemaining,
        ...(safeRequired !== undefined ? { required: safeRequired } : {}),
      },
    }),
    {
      status: 402,
      headers: apiHeaders(request, env, {
        "Content-Type": "application/json; charset=utf-8",
        "X-Credits-Remaining": formatCreditNumber(safeRemaining),
      }),
    },
  );
}

// ---------------------------------------------------------------------------
// Server-side Supabase RPC wrappers (service_role ONLY)
// ---------------------------------------------------------------------------

export interface EnsureCreditsResult {
  balance: number;
  granted: boolean;
}

export interface CreditReservationHandle {
  ok: boolean;
  reservationId: string | null;
  reservedAmount: number;
  availableBalance: number;
  balance: number;
  /** True when the deployment has not yet applied 0007_token_credits.sql and fell back to legacy mode. */
  legacy?: boolean;
}

export interface CommitCreditsInput {
  actualAmount: number;
  reason?: "chat_usage" | "chat_stream_partial" | string;
  modelId?: string | null;
  tokensIn: number;
  tokensOut: number;
}

export interface CommitCreditsResult {
  charged: number;
  balance: number | null;
  /**
   * True when the charge could not be confirmed. The reservation is still open
   * and `retryCommitInBackground` will settle it; the caller must not report a
   * confirmed amount, and must never fall back to a second, non-atomic charge.
   */
  pending?: boolean;
}

function firstRow<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * The credit RPCs exist but could not be used (network error, timeout, 5xx,
 * permission problem). Billing fails closed on this: silently dropping to the
 * non-atomic legacy path would let concurrent requests overdraw a balance, and
 * falling back after a lost commit response would charge the user twice.
 */
export class CreditEngineUnavailableError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "CreditEngineUnavailableError";
    this.cause = cause;
  }
}

/** PostgREST "function not found" (PGRST202 / 404): the deployment predates the RPC. */
export function isMissingRpcError(error: unknown): boolean {
  if (error instanceof SupabaseRequestError) {
    if (error.status === 404 || error.code === "PGRST202") return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /PGRST202|could not find the function|schema cache|function .* does not exist/i.test(message);
}

/** Worth retrying: timeouts, network failures, 408, 429 and 5xx. */
export function isRetryableError(error: unknown): boolean {
  if (error instanceof SupabaseRequestError) {
    return error.status >= 500 || error.status === 408 || error.status === 429;
  }
  // fetch/abort/parse failures are not SupabaseRequestError and are transient.
  return true;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs `fn`, retrying transient failures after each delay in `backoffMs`. */
export async function withRetries<T>(fn: () => Promise<T>, backoffMs: readonly number[]): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= backoffMs.length; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (isMissingRpcError(error) || !isRetryableError(error)) break;
      const wait = backoffMs[attempt];
      if (wait !== undefined) await delay(wait);
    }
  }
  throw lastError;
}

/** The commit and release RPCs are idempotent in SQL, so a retry is always safe. */
const COMMIT_BACKOFF_MS = [250, 750] as const;
const RELEASE_BACKOFF_MS = [250, 750] as const;
/** Late retries after the response was already sent (kept under 30 s of waitUntil budget). */
const LATE_COMMIT_BACKOFF_MS = [2_000, 5_000, 10_000] as const;

/**
 * Ensures the user has an authoritative row in `user_credits` (one-time signup grant
 * with `reason = 'signup_grant'` enforced by primary key on `user_id`).
 */
async function insertSignupGrantFallback(
  env: SupabaseEnv,
  userId: string,
  amount: number,
): Promise<number | null> {
  const grant = roundCredits(Math.max(0, amount));
  if (grant <= 0) return null;
  try {
    const inserted = await sbJson<Array<{ balance?: number | string }> | { balance?: number | string }>(
      env,
      "user_credits?on_conflict=user_id",
      {
        method: "POST",
        headers: { Prefer: "return=representation,resolution=ignore-duplicates" },
        body: JSON.stringify([
          {
            user_id: userId,
            balance: grant,
            updated_at: new Date().toISOString(),
          },
        ]),
      },
    );
    const row = firstRow(inserted);
    const balance = parseNonNegativeNumber(row?.balance);
    if (balance === null) return null; // Row already existed; do not grant or log again.
    try {
      await sbJson(env, "credit_ledger", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify([
          {
            user_id: userId,
            delta: balance,
            reason: "signup_grant",
            model_id: null,
            tokens_in: 0,
            tokens_out: 0,
          },
        ]),
      });
    } catch {
      // The balance is authoritative; a missing audit row must not block sign-in.
    }
    return roundCredits(balance);
  } catch {
    // Older schema without user_credits, or service_role cannot write it.
    return null;
  }
}

export async function ensureUserCredits(
  env: SupabaseEnv,
  userId: string,
  signupCredits = DEFAULT_SIGNUP_CREDITS,
  fallbackProfileCredits?: number | null,
): Promise<EnsureCreditsResult> {
  try {
    const raw = await sbJson<
      Array<{ balance?: number | string; granted?: boolean }> | { balance?: number | string; granted?: boolean }
    >(env, "rpc/ensure_user_credits", {
      method: "POST",
      body: JSON.stringify({
        p_user: userId,
        p_signup_credits: roundCredits(Math.max(0, signupCredits)),
      }),
    });
    const row = firstRow(raw);
    const balance = parseNonNegativeNumber(row?.balance);
    if (balance !== null) {
      return { balance: roundCredits(balance), granted: Boolean(row?.granted) };
    }
  } catch {
    // Fall back to direct table access or legacy profile credits on older schemas.
  }

  // If the SQL function is missing but the tables exist, replicate the one-time
  // grant idempotently with service_role instead of silently returning 0.
  // Do NOT resurrect an explicit zero balance: a profile with 0 credits has
  // already spent them (or was blocked/drained), and must not receive 5 again.
  const mayGrant = fallbackProfileCredits === null || fallbackProfileCredits === undefined || fallbackProfileCredits > 0;
  const directGrant = mayGrant ? await insertSignupGrantFallback(env, userId, signupCredits) : null;
  if (directGrant !== null) return { balance: directGrant, granted: true };

  try {
    const rows = await sbJson<Array<{ balance?: number | string }>>(
      env,
      `user_credits?select=balance&user_id=${eq(userId)}&limit=1`,
    );
    const balance = parseNonNegativeNumber(rows[0]?.balance);
    if (balance !== null) {
      return { balance: roundCredits(balance), granted: false };
    }
  } catch {
    // Older schema without user_credits table.
  }

  const legacy = parseNonNegativeNumber(fallbackProfileCredits);
  return {
    balance: roundCredits(legacy !== null ? legacy : Math.max(0, signupCredits)),
    granted: false,
  };
}

/**
 * Atomically reserves up to `estimatedAmount` credits in `credit_reservations`
 * using the Postgres `reserve_user_credits` RPC (`FOR UPDATE` row lock).
 */
/** A credit amount may be given exactly (Decimal/string) or as a JS number. */
export type CreditAmount = number | string | Decimal;

/**
 * Normalizes an amount to the database precision (6 decimals since 0018)
 * without ever going negative. Authoritative amounts are passed as strings so
 * Postgres stores exactly what was computed.
 */
function toCreditDecimal(value: CreditAmount): Decimal {
  const parsed = value instanceof Decimal ? value : Decimal.from(value);
  const rounded = parsed.round(6, "half_up");
  return rounded.isNegative() ? Decimal.zero() : rounded;
}

function decimalToNumber(value: unknown, fallback = 0): number {
  const parsed = Decimal.fromDb(value);
  return parsed === null ? fallback : parsed.toNumber();
}

export async function reserveUserCredits(
  env: SupabaseEnv,
  userId: string,
  estimatedAmount: CreditAmount,
  minRequired: CreditAmount = DEFAULT_MIN_CREDITS_PER_REQUEST,
  fallbackProfileCredits?: number | null,
  requestId?: string | null,
): Promise<CreditReservationHandle> {
  const safeMin = toCreditDecimal(minRequired);
  const safeEstimated = Decimal.max(safeMin, toCreditDecimal(estimatedAmount));

  type ReserveRow =
    | Array<{
        ok?: boolean;
        reservation_id?: string | null;
        reserved_amount?: number | string;
        available_balance?: number | string;
        balance?: number | string;
      }>
    | {
        ok?: boolean;
        reservation_id?: string | null;
        reserved_amount?: number | string;
        available_balance?: number | string;
        balance?: number | string;
      };
  const callReserveRpc = (withRequestId: boolean) =>
    sbJson<ReserveRow>(env, "rpc/reserve_user_credits", {
      method: "POST",
      body: JSON.stringify({
        p_user: userId,
        p_amount: safeEstimated.toFixed(6),
        p_min_required: safeMin.toFixed(6),
        ...(withRequestId && requestId ? { p_request_id: requestId } : {}),
      }),
    });
  const unwrap = (raw: ReserveRow): CreditReservationHandle | null => {
    const row = firstRow(raw);
    if (row && typeof row.ok === "boolean") {
      // Display mirrors: the authoritative amounts stay in Postgres.
      const balance = decimalToNumber(row.balance);
      const availableBalance = decimalToNumber(row.available_balance);
      const reservedAmount = decimalToNumber(row.reserved_amount);
      return {
        ok: row.ok,
        reservationId: typeof row.reservation_id === "string" ? row.reservation_id : null,
        reservedAmount,
        availableBalance,
        balance,
      };
    }
    return null;
  };
  try {
    const raw = await callReserveRpc(true);
    const handle = unwrap(raw);
    if (handle) return handle;
  } catch (err) {
    if (requestId && isMissingRpcError(err)) {
      // Pre-0011 deployments only mount the 3-arg reserve RPC; the 4-arg call
      // fails with PGRST202. Retry without p_request_id so idempotency is lost
      // but billing keeps working, instead of silently dropping to legacy mode.
      try {
        const raw = await callReserveRpc(false);
        const handle = unwrap(raw);
        if (handle) return handle;
      } catch (retryErr) {
        if (!isMissingRpcError(retryErr)) {
          throw new CreditEngineUnavailableError("The credit service is temporarily unavailable.", retryErr);
        }
        // The RPC is not mounted at all: fall back for pre-0007 deployments.
      }
    } else if (!isMissingRpcError(err)) {
      // The RPC exists but failed. Refuse the request instead of switching to
      // the non-atomic legacy path, which cannot hold credits concurrently.
      throw new CreditEngineUnavailableError("The credit service is temporarily unavailable.", err);
    }
  }

  const legacyBalance = roundCredits(parseNonNegativeNumber(fallbackProfileCredits) ?? 0);
  const legacyMin = safeMin.toNumber();
  if (legacyBalance < legacyMin) {
    return {
      ok: false,
      reservationId: null,
      reservedAmount: 0,
      availableBalance: legacyBalance,
      balance: legacyBalance,
      legacy: true,
    };
  }
  const held = roundCredits(Math.min(safeEstimated.toNumber(), legacyBalance));
  return {
    ok: true,
    reservationId: null,
    reservedAmount: held,
    availableBalance: roundCredits(Math.max(0, legacyBalance - held)),
    balance: legacyBalance,
    legacy: true,
  };
}

/**
 * Atomically commits the actual calculated credits for a reservation, writes
 * the `credit_ledger` entry, and releases any unspent portion of the reservation.
 */
export async function commitCreditReservation(
  env: SupabaseEnv,
  userId: string,
  reservation: CreditReservationHandle,
  input: CommitCreditsInput,
): Promise<CommitCreditsResult> {
  const actualAmount = roundCredits(Math.max(0, input.actualAmount));
  const tokensIn = Math.max(0, Math.floor(Number(input.tokensIn) || 0));
  const tokensOut = Math.max(0, Math.floor(Number(input.tokensOut) || 0));

  if (reservation.reservationId && !reservation.legacy) {
    type CommitRow =
      | Array<{ charged?: number | string; balance?: number | string }>
      | { charged?: number | string; balance?: number | string };
    const callCommit = () =>
      sbJson<CommitRow>(env, "rpc/commit_credit_reservation", {
        method: "POST",
        body: JSON.stringify({
          p_reservation_id: reservation.reservationId,
          p_actual_amount: actualAmount,
          p_reason: input.reason ?? "chat_usage",
          p_model_id: input.modelId ?? null,
          p_tokens_in: tokensIn,
          p_tokens_out: tokensOut,
        }),
      });
    let lastError: unknown = null;
    try {
      const raw = await withRetries(callCommit, COMMIT_BACKOFF_MS);
      const row = firstRow(raw);
      const charged = parseNonNegativeNumber(row?.charged);
      const balance = parseNonNegativeNumber(row?.balance);
      if (charged !== null) {
        return {
          charged: roundCredits(charged),
          balance: balance !== null ? roundCredits(balance) : null,
        };
      }
      // Unreadable row: nothing was confirmed. Treat it like a failed call.
      lastError = new Error("commit_credit_reservation returned no row");
    } catch (error) {
      lastError = error;
    }

    if (!isMissingRpcError(lastError)) {
      // The reservation may or may not have been charged. Never fall through to
      // `consume_user_credit`: that would charge a second time if the first
      // commit succeeded and lost only its response. The RPC is idempotent, so
      // the caller can retry later; until then the hold stays open.
      return { charged: 0, balance: null, pending: true };
    }
    // RPC not mounted (pre-0007 deployment): use the legacy path below.
  }

  // Legacy fallback (deployments before 0007_token_credits.sql)
  if (actualAmount <= 0) {
    return { charged: 0, balance: reservation.balance };
  }
  try {
    const remaining = await sbJson<number | null>(env, "rpc/consume_user_credit", {
      method: "POST",
      body: JSON.stringify({ p_user: userId, p_amount: actualAmount }),
    });
    const parsedRemaining = parseNonNegativeNumber(remaining);
    return {
      charged: actualAmount,
      balance: parsedRemaining !== null ? roundCredits(parsedRemaining) : null,
    };
  } catch {
    return { charged: 0, balance: null };
  }
}

/**
 * Releases an active reservation without deducting any credits.
 */
export async function releaseCreditReservation(
  env: SupabaseEnv,
  reservation: CreditReservationHandle,
): Promise<number | null> {
  if (!reservation.reservationId || reservation.legacy) {
    return reservation.balance;
  }
  try {
    const balance = await withRetries(
      () =>
        sbJson<number | string | null>(env, "rpc/release_credit_reservation", {
          method: "POST",
          body: JSON.stringify({ p_reservation_id: reservation.reservationId }),
        }),
      RELEASE_BACKOFF_MS,
    );
    const parsed = Decimal.fromDb(balance);
    return parsed === null ? null : parsed.toNumber();
  } catch {
    // The hold stays open until `release_stale_credit_reservations` sweeps it
    // (30 minutes), which only reduces the user's available balance.
    return null;
  }
}

/**
 * Settles a reservation whose commit could not be confirmed while the response
 * was being produced. Safe to run after the response: the RPC is idempotent.
 * Returns true once the charge is confirmed.
 */
export async function retryCommitInBackground(
  env: SupabaseEnv,
  userId: string,
  reservation: CreditReservationHandle,
  input: CommitCreditsInput,
): Promise<boolean> {
  if (!reservation.reservationId || reservation.legacy) return false;
  for (const wait of LATE_COMMIT_BACKOFF_MS) {
    await delay(wait);
    try {
      const result = await commitCreditReservation(env, userId, reservation, input);
      if (!result.pending) return true;
    } catch {
      // Keep trying with the next delay.
    }
  }
  console.error(
    `[credits] reservation ${reservation.reservationId} could not be settled after retries; ` +
      "it will be released by the stale-reservation sweeper",
  );
  return false;
}

/**
 * Retries a release whose first attempt failed. The RPC only touches a hold
 * that is still `reserved`, so a late call can never undo a commit.
 */
export async function retryReleaseInBackground(
  env: SupabaseEnv,
  reservation: CreditReservationHandle,
): Promise<boolean> {
  if (!reservation.reservationId || reservation.legacy) return false;
  for (const wait of LATE_COMMIT_BACKOFF_MS) {
    await delay(wait);
    const balance = await releaseCreditReservation(env, reservation);
    if (balance !== null) return true;
  }
  console.error(
    `[credits] reservation ${reservation.reservationId} could not be released after retries; ` +
      "the stale-reservation sweeper will free it",
  );
  return false;
}

/**
 * Releases holds abandoned by clients that never settled (crash, lost response).
 * Meant for a cron or an opportunistic background call; returns null when the
 * RPC is unavailable so callers can ignore it.
 */
export async function releaseStaleReservations(env: SupabaseEnv): Promise<number | null> {
  try {
    const released = await sbJson<number | string | null>(env, "rpc/release_stale_credit_reservations", {
      method: "POST",
      body: JSON.stringify({}),
    });
    const parsed = Number(released);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
