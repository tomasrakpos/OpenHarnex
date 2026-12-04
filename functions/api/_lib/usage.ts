// Shared server logic usage; update API callers when changing its contract.
import { isMissingRpcError } from "./credits";
import { eq, sbJson, SupabaseRequestError, type SupabaseEnv } from "./supabase";
import type { AppSettingsRow, ProfileRow } from "./auth";

export interface UsageTotals {
  input: number;
  output: number;
}

/**
 * Usage totals could not be read. A configured token limit cannot be enforced
 * without them, so the caller must refuse the request instead of pretending the
 * user has used nothing (which let every limited account through during a
 * database hiccup).
 */
export class UsageUnavailableError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "UsageUnavailableError";
    this.cause = cause;
  }
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function estimateMessageTokens(messages: unknown): number {
  if (!Array.isArray(messages)) return 0;
  let chars = 0;
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") chars += content.length;
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
          chars += ((part as { text: string }).text).length;
        }
      }
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}

export function dayStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

function isMissingColumnError(error: unknown): boolean {
  if (error instanceof SupabaseRequestError && error.code === "42703") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /column .* does not exist|42703|PGRST204/i.test(message);
}

export async function usageSince(env: SupabaseEnv, userId: string, since: Date): Promise<UsageTotals> {
  try {
    const result = await sbJson<{ input_tokens?: number; output_tokens?: number }[]>(
      env,
      "rpc/user_usage_totals",
      {
        method: "POST",
        body: JSON.stringify({ p_user: userId, p_since: since.toISOString() }),
      },
    );
    const row = Array.isArray(result) ? result[0] : (result as { input_tokens?: number; output_tokens?: number });
    return { input: Number(row?.input_tokens ?? 0), output: Number(row?.output_tokens ?? 0) };
  } catch (error) {
    if (!isMissingRpcError(error)) {
      throw new UsageUnavailableError("Usage totals are temporarily unavailable.", error);
    }
    // The RPC has not been created yet (pre-0001 deployment): read the table.
  }

  const baseQuery = `usage_events?select=prompt_tokens,completion_tokens&user_id=${eq(userId)}&created_at=gte.${encodeURIComponent(
    since.toISOString(),
  )}`;
  const sum = (rows: { prompt_tokens: number | null; completion_tokens: number | null }[]): UsageTotals =>
    rows.reduce(
      (total, row) => ({
        input: total.input + Number(row.prompt_tokens ?? 0),
        output: total.output + Number(row.completion_tokens ?? 0),
      }),
      { input: 0, output: 0 },
    );
  try {
    // Site-billed usage only: BYOK rows never count against a token quota.
    return sum(
      await sbJson<{ prompt_tokens: number | null; completion_tokens: number | null }[]>(
        env,
        `${baseQuery}&billing_source=eq.site`,
      ),
    );
  } catch (error) {
    if (!isMissingColumnError(error)) {
      throw new UsageUnavailableError("Usage totals are temporarily unavailable.", error);
    }
  }
  try {
    return sum(
      await sbJson<{ prompt_tokens: number | null; completion_tokens: number | null }[]>(env, baseQuery),
    );
  } catch (error) {
    throw new UsageUnavailableError("Usage totals are temporarily unavailable.", error);
  }
}

export interface QuotaResult {
  allowed: boolean;
  reason?: "blocked" | "daily" | "monthly";
  dailyUsed: number;
  monthlyUsed: number;
  dailyLimit: number | null;
  monthlyLimit: number | null;
}

export function limitsFor(profile: ProfileRow, settings: AppSettingsRow): { daily: number | null; monthly: number | null } {
  return {
    daily: profile.daily_token_limit ?? settings.default_daily_token_limit ?? null,
    monthly: profile.monthly_token_limit ?? settings.default_monthly_token_limit ?? null,
  };
}

export async function checkQuota(
  env: SupabaseEnv,
  profile: ProfileRow,
  settings: AppSettingsRow,
): Promise<QuotaResult> {
  const limits = limitsFor(profile, settings);
  if (profile.status !== "active") {
    return { allowed: false, reason: "blocked", dailyUsed: 0, monthlyUsed: 0, dailyLimit: limits.daily, monthlyLimit: limits.monthly };
  }
  // Nothing to enforce: skip the two database round trips entirely.
  if (limits.daily === null && limits.monthly === null) {
    return { allowed: true, dailyUsed: 0, monthlyUsed: 0, dailyLimit: null, monthlyLimit: null };
  }
  // Throws UsageUnavailableError when a limit exists but usage cannot be read:
  // the caller answers 503 instead of letting a limited account through.
  const [day, month] = await Promise.all([
    usageSince(env, profile.id, dayStart()),
    usageSince(env, profile.id, monthStart()),
  ]);
  const dailyUsed = day.input + day.output;
  const monthlyUsed = month.input + month.output;
  if (limits.daily !== null && dailyUsed >= limits.daily) {
    return { allowed: false, reason: "daily", dailyUsed, monthlyUsed, dailyLimit: limits.daily, monthlyLimit: limits.monthly };
  }
  if (limits.monthly !== null && monthlyUsed >= limits.monthly) {
    return { allowed: false, reason: "monthly", dailyUsed, monthlyUsed, dailyLimit: limits.daily, monthlyLimit: limits.monthly };
  }
  return { allowed: true, dailyUsed, monthlyUsed, dailyLimit: limits.daily, monthlyLimit: limits.monthly };
}

export interface UsageRecord {
  user_id: string;
  provider_id: string | null;
  model_id: string | null;
  model_name: string;
  provider_name: string;
  prompt_tokens: number;
  completion_tokens: number;
  status: string;
  latency_ms?: number;
  billing_source?: "site" | "byok";
  credits_charged?: number | string;
  user_provider_id?: string | null;
  // ---- migration 0018: auditable dynamic billing -------------------------
  /** Idempotency key: a retried settlement writes the same row once. */
  request_id?: string | null;
  /** The exact model id the provider was asked for. */
  upstream_model_id?: string | null;
  pricing_id?: string | null;
  reservation_id?: string | null;
  cached_tokens?: number;
  reasoning_tokens?: number;
  cache_write_tokens?: number;
  other_tokens?: Record<string, number>;
  /** Monetary amounts travel as exact decimal strings. */
  cost_usd?: string | number | null;
  provider_reported_cost_usd?: string | number | null;
  estimated_cost_usd?: string | number | null;
  estimated_credits?: string | number | null;
  credits_per_usd?: string | number | null;
  margin_percent?: string | number | null;
  price_adjustment_percent?: string | number | null;
  /** The answering model's credit multiplier at settlement time (0019). */
  credit_multiplier?: string | number | null;
  usage_source?: "actual" | "partial" | "estimated" | "none";
  settlement_status?: "settled" | "uncertain" | "released" | "pending" | "failed" | "not_billed";
  billing_flags?: string[];
}

/** Columns added by 0018; stripped when the deployment predates them. */
const BILLING_COLUMNS = [
  "request_id",
  "upstream_model_id",
  "pricing_id",
  "reservation_id",
  "cached_tokens",
  "reasoning_tokens",
  "cache_write_tokens",
  "other_tokens",
  "cost_usd",
  "provider_reported_cost_usd",
  "estimated_cost_usd",
  "estimated_credits",
  "credits_per_usd",
  "margin_percent",
  "price_adjustment_percent",
  "usage_source",
  "settlement_status",
  "billing_flags",
] as const;

/** Column added by 0019; stripped when the deployment predates it. */
const MULTIPLIER_COLUMNS = ["credit_multiplier"] as const;

/** Columns added by 0005; stripped on older schemas. */
const SOURCE_COLUMNS = ["billing_source", "credits_charged", "user_provider_id"] as const;

/** JSON payload for a usage row (REST insert or the `p_usage` RPC argument). */
export function toRpcUsage(record: UsageRecord): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) payload[key] = value;
  }
  return payload;
}

function without(payload: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (!keys.includes(key)) out[key] = value;
  }
  return out;
}

/** The column a "missing column" error names, when it names one. */
function missingColumnName(error: unknown): string | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const postgres = /column\s+"([^"]+)"/i.exec(message);
  if (postgres?.[1]) return postgres[1];
  const postgrest = /could not find the '([^']+)' column/i.exec(message);
  return postgrest?.[1] ?? null;
}

/**
 * Inserts one usage row. A row with a `request_id` is inserted idempotently, so
 * a retried settlement cannot produce a second record for the same request.
 *
 * Columns a deployment has not added yet are stripped one reported group at a
 * time (0018 billing columns, then the 0005 source columns) rather than
 * failing the chat response.
 */
export async function recordUsage(env: SupabaseEnv, record: UsageRecord): Promise<void> {
  const payload = toRpcUsage(record);
  const stripped = new Set<string>();
  const idemPotent = typeof payload.request_id === "string" && payload.request_id.length > 0;

  const send = async (body: Record<string, unknown>) => {
    // The conflict target only exists once 0018 is installed.
    const conflict = idemPotent && !stripped.has("request_id");
    return sbJson(env, conflict ? "usage_events?on_conflict=request_id" : "usage_events", {
      method: "POST",
      headers: { Prefer: conflict ? "resolution=ignore-duplicates,return=minimal" : "return=minimal" },
      body: JSON.stringify([body]),
    });
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await send(without(payload, [...stripped]));
      return;
    } catch (error) {
      if (!isMissingColumnError(error)) {
        // A transient failure must not produce a second row for the same request.
        console.warn(`[usage] usage_events insert failed: ${describe(error)}`);
        return;
      }
      const column = missingColumnName(error);
      if (column && SOURCE_COLUMNS.includes(column as (typeof SOURCE_COLUMNS)[number])) {
        // The 0005 columns arrived together.
        for (const key of SOURCE_COLUMNS) stripped.add(key);
      } else if (column && MULTIPLIER_COLUMNS.includes(column as (typeof MULTIPLIER_COLUMNS)[number])) {
        stripped.add(column);
      } else if (column && BILLING_COLUMNS.includes(column as (typeof BILLING_COLUMNS)[number])) {
        stripped.add(column);
      } else {
        // The error does not say which column: drop every 0018/0019 column at once.
        for (const key of [...BILLING_COLUMNS, ...MULTIPLIER_COLUMNS]) stripped.add(key);
      }
    }
  }

  // Last resort: the bare columns every schema has.
  try {
    await send(without(payload, [...BILLING_COLUMNS, ...MULTIPLIER_COLUMNS, ...SOURCE_COLUMNS]));
  } catch (error) {
    // Usage accounting must never break the chat response; make it visible.
    console.warn(`[usage] usage_events insert failed: ${describe(error)}`);
  }
}

function describe(error: unknown): string {
  if (error instanceof SupabaseRequestError) return `${error.status} ${error.code ?? ""} ${error.message}`.trim();
  return error instanceof Error ? error.message : String(error);
}
