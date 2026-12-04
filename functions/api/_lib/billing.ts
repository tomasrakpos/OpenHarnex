/**
 * Dynamic token-based billing: registry lookup, safe reservation, settlement.
 *
 * Flow of one site-billed request:
 *   1. `loadBillingContext` reads the pricing registry for the exact
 *      `(provider, upstream model)` pairs the request may reach.
 *   2. `requirePricing` refuses the request when any of them has no enabled
 *      price. There is no default charge.
 *   3. `estimateReservationHold` sizes two amounts at that model's prices: the
 *      safe maximum (input plus the full output allowance) that the
 *      reservation asks for, and the realistic estimate that the balance must
 *      cover for the request to start.
 *   4. After the provider answers, `planSettlement` turns the reported usage
 *      into an exact charge (or an explicit, flagged fallback) and
 *      `settleReservation` commits it atomically with the ledger and the usage
 *      event.
 */

import { runInBackground, type HandlerContext } from "./background";
import { Decimal } from "./decimal";
import {
  calculateCost,
  convertCostToCredits,
  conservativeTokenEstimate,
  parseBillingSettings,
  parsePricingRow,
  parseProviderPolicy,
  type BillingSettings,
  type CostBreakdown,
  type CreditConversion,
  type MissingUsagePolicy,
  type ModelPricing,
  type ProviderBillingPolicy,
} from "./pricing";
import {
  commitCreditReservation,
  isMissingRpcError,
  releaseCreditReservation,
  retryReleaseInBackground,
  withRetries,
  type CreditReservationHandle,
} from "./credits";
import { sbJson, SupabaseRequestError, type SupabaseEnv } from "./supabase";
import { recordUsage, toRpcUsage, type UsageRecord } from "./usage";
import {
  COMPLETION_SIDE_OTHER_CATEGORIES,
  mergeUsages,
  PROMPT_SIDE_OTHER_CATEGORIES,
  type NormalizedUsage,
  type UsageSource,
} from "./usageAdapters";

export interface BillingTarget {
  providerId: string;
  /** The exact model id sent upstream. */
  upstreamId: string;
  modelId?: string | null;
}

export function pricingKey(providerId: string, upstreamId: string): string {
  return `${providerId}\u0000${upstreamId}`;
}

/**
 * A request cannot be priced. Either the registry is not installed, or a model
 * the request may reach has no enabled entry. The caller must answer 503 — it
 * must never fall back to a fixed charge.
 */
export class PricingUnavailableError extends Error {
  readonly missing: string[];
  readonly registryMissing: boolean;
  constructor(message: string, options: { missing?: string[]; registryMissing?: boolean } = {}) {
    super(message);
    this.name = "PricingUnavailableError";
    this.missing = options.missing ?? [];
    this.registryMissing = options.registryMissing ?? false;
  }
}

export interface BillingContext {
  settings: BillingSettings;
  policies: Map<string, ProviderBillingPolicy>;
  pricing: Map<string, ModelPricing>;
}

function isMissingTableError(error: unknown): boolean {
  if (error instanceof SupabaseRequestError) {
    if (error.status === 404 || error.code === "PGRST205" || error.code === "42P01" || error.code === "42703") return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /could not find the table|relation .* does not exist|schema cache|PGRST20[45]/i.test(message);
}

function inList(ids: readonly string[]): string {
  return `in.(${ids.map((id) => `"${id.replace(/"/g, "")}"`).join(",")})`;
}

/**
 * Loads the pricing registry and provider policies for the given targets.
 * Throws `PricingUnavailableError` when the registry tables are not installed.
 */
export async function loadBillingContext(
  env: SupabaseEnv,
  targets: readonly BillingTarget[],
  settingsRow: unknown,
): Promise<BillingContext> {
  const settings = parseBillingSettings(settingsRow);
  const pricing = new Map<string, ModelPricing>();
  const policies = new Map<string, ProviderBillingPolicy>();
  const providerIds = [...new Set(targets.map((target) => target.providerId).filter(Boolean))];
  if (providerIds.length === 0) return { settings, policies, pricing };

  let rows: unknown[];
  let policyRows: unknown[];
  try {
    [rows, policyRows] = await Promise.all([
      sbJson<unknown[]>(env, `model_pricing?select=*&provider_id=${inList(providerIds)}&enabled=eq.true`),
      sbJson<unknown[]>(env, `provider_billing_policies?select=*&provider_id=${inList(providerIds)}`),
    ]);
  } catch (error) {
    if (isMissingTableError(error)) {
      throw new PricingUnavailableError(
        "The model pricing registry is not installed (migration 0018). No request can be billed until it is.",
        { registryMissing: true },
      );
    }
    throw error;
  }
  for (const row of rows) {
    const entry = parsePricingRow(row);
    if (entry && entry.enabled) pricing.set(pricingKey(entry.providerId, entry.upstreamId), entry);
  }
  for (const row of policyRows) {
    const policy = parseProviderPolicy(row);
    if (policy) policies.set(policy.providerId, policy);
  }
  return { settings, policies, pricing };
}

/** The price of one target, or a refusal. Never a default. */
export function requirePricing(context: BillingContext, target: BillingTarget): ModelPricing {
  const entry = context.pricing.get(pricingKey(target.providerId, target.upstreamId));
  if (!entry) {
    throw new PricingUnavailableError(
      `No enabled pricing is configured for model "${target.upstreamId}" on this provider.`,
      { missing: [`${target.providerId}:${target.upstreamId}`] },
    );
  }
  return entry;
}

export function policyFor(context: BillingContext, providerId: string): ProviderBillingPolicy | null {
  return context.policies.get(providerId) ?? null;
}

export function effectiveMissingUsagePolicy(
  settings: BillingSettings,
  policy: ProviderBillingPolicy | null,
): MissingUsagePolicy {
  return policy?.missingUsagePolicy ?? settings.missingUsagePolicy;
}

// ---------------------------------------------------------------------------
// Settlement planning (pure)
// ---------------------------------------------------------------------------

export interface SettlementInput {
  /** What the provider reported (may be empty). */
  reported: NormalizedUsage;
  /** Conservative server-side estimate of the request's input tokens. */
  inputEstimateTokens: number;
  /** Characters of reply (and reasoning) text actually delivered. */
  outputChars: number;
  interrupted: boolean;
  streamError?: string | null;
  /** False when the upstream never produced a response (network error / non-2xx). */
  upstreamResponded: boolean;
}

export interface SettlementPlan {
  action: "settle" | "release";
  /** The usage the charge is based on: reported values plus explicit fallbacks. */
  usage: NormalizedUsage;
  usageSource: UsageSource;
  settlementStatus: "settled" | "uncertain" | "released";
  cost: CostBreakdown | null;
  conversion: CreditConversion | null;
  credits: Decimal;
  flags: string[];
  policy: MissingUsagePolicy;
}

function cloneUsage(usage: NormalizedUsage): NormalizedUsage {
  return {
    ...usage,
    otherTokens: { ...usage.otherTokens },
    informational: { ...usage.informational },
    fields: { ...usage.fields },
  };
}

function billableTokens(usage: NormalizedUsage): number {
  const other = Object.values(usage.otherTokens).reduce((sum, value) => sum + value, 0);
  return (
    usage.inputTokens +
    usage.outputTokens +
    usage.cachedInputTokens +
    usage.cacheWriteInputTokens +
    (usage.reasoningIncludedInOutput ? 0 : usage.reasoningTokens) +
    other
  );
}

/**
 * Decides what a completed (or interrupted) request costs.
 *
 * Rules:
 *   - Reported usage is used as-is. A reported `0` output while text was
 *     delivered is treated as NOT reported (a broken upstream must not make
 *     replies free).
 *   - A missing category is filled with the documented conservative estimate
 *     and recorded as `partial`/`estimated`, never as `actual`.
 *   - What happens then is the explicit, configurable policy:
 *       `estimate_conservative` charge the estimate, mark the settlement uncertain;
 *       `charge_reservation`   charge the pre-request estimate, mark it uncertain;
 *       `release`              charge nothing, mark it uncertain.
 *   - A price fallback for a reported category also makes the settlement
 *     uncertain.
 *   - An upstream that never responded costs nothing.
 */
export function planSettlement(
  pricing: ModelPricing,
  settings: BillingSettings,
  providerPolicy: ProviderBillingPolicy | null,
  input: SettlementInput,
  hold: { credits: Decimal },
): SettlementPlan {
  const policy = effectiveMissingUsagePolicy(settings, providerPolicy);
  const flags: string[] = [];
  const usage = cloneUsage(input.reported);

  if (!input.upstreamResponded) {
    return {
      action: "release",
      usage,
      usageSource: "none",
      settlementStatus: "released",
      cost: null,
      conversion: null,
      credits: Decimal.zero(),
      flags: ["upstream_no_response"],
      policy,
    };
  }

  if (input.interrupted) flags.push("interrupted");
  if (input.streamError) flags.push("stream_error");

  const hasContent = input.outputChars > 0;
  // A chat request always has input tokens, so a reported `0` is not a
  // measurement: it is treated as not reported and estimated explicitly.
  const inputReported = usage.fields.input && usage.inputTokens > 0;
  // A provider that says "0 output tokens" while text was delivered is not
  // believed; an empty reply that reports 0 is.
  const outputReported = usage.fields.output && (usage.outputTokens > 0 || !hasContent);
  const missingInput = !inputReported;
  const missingOutput = !outputReported;

  if (missingInput) {
    usage.inputTokens = Math.max(0, Math.floor(input.inputEstimateTokens));
    flags.push("missing_usage:input");
  }
  if (missingOutput) {
    usage.outputTokens = conservativeTokenEstimate(input.outputChars, settings.estimateCharsPerToken);
    flags.push("missing_usage:output");
  }

  let usageSource: UsageSource;
  if (!missingInput && !missingOutput) usageSource = "actual";
  else if (missingInput && missingOutput) usageSource = billableTokens(usage) > 0 ? "estimated" : "none";
  else usageSource = "partial";

  if (usageSource === "actual") {
    const cost = calculateCost(pricing, usage);
    const conversion = convertCostToCredits(cost.costUsd, settings, providerPolicy, pricing.creditMultiplier);
    if (cost.uncertain) flags.push(...cost.flags);
    if (conversion.minRequestApplied) flags.push("min_request_charge");
    return {
      action: "settle",
      usage,
      usageSource,
      settlementStatus: cost.uncertain ? "uncertain" : "settled",
      cost,
      conversion,
      credits: conversion.credits,
      flags,
      policy,
    };
  }

  if (policy === "release") {
    flags.push("policy:release");
    return {
      action: "release",
      usage,
      usageSource,
      settlementStatus: "uncertain",
      cost: null,
      conversion: null,
      credits: Decimal.zero(),
      flags,
      policy,
    };
  }

  if (policy === "charge_reservation") {
    flags.push("policy:charge_reservation");
    return {
      action: "settle",
      usage,
      usageSource,
      settlementStatus: "uncertain",
      cost: null,
      conversion: null,
      credits: hold.credits,
      flags,
      policy,
    };
  }

  // estimate_conservative
  flags.push("policy:estimate_conservative");
  const cost = calculateCost(pricing, usage);
  const conversion = convertCostToCredits(cost.costUsd, settings, providerPolicy, pricing.creditMultiplier);
  if (cost.uncertain) flags.push(...cost.flags);
  if (conversion.minRequestApplied) flags.push("min_request_charge");
  return {
    action: "settle",
    usage,
    usageSource,
    settlementStatus: "uncertain",
    cost,
    conversion,
    credits: conversion.credits,
    flags,
    policy,
  };
}

// ---------------------------------------------------------------------------
// Settlement (database)
// ---------------------------------------------------------------------------

export interface SettleRequest {
  reservation: CreditReservationHandle;
  userId: string;
  credits: Decimal;
  reason: string;
  modelId: string | null;
  tokensIn: number;
  tokensOut: number;
  settlementStatus: "settled" | "uncertain";
  /** Server-minted id of the attempt (never a client-supplied value). */
  requestId: string | null;
  /** Usage event written in the same transaction as the charge. */
  usage: UsageRecord | null;
}

export interface SettleResult {
  charged: Decimal;
  balance: Decimal | null;
  settlementStatus: string;
  replayed: boolean;
  /** True when the charge could not be confirmed; a background retry will settle it. */
  pending: boolean;
}

interface SettleRow {
  charged?: number | string | null;
  balance?: number | string | null;
  settlement_status?: string | null;
  replayed?: boolean | null;
}

function firstRow<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

const LATE_SETTLE_BACKOFF_MS = [2_000, 5_000, 10_000] as const;
/** The settle RPC is idempotent, so a transient failure is retried at once. */
const SETTLE_BACKOFF_MS = [250, 750] as const;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Audit trail for settlements that needed a late retry. Never carries content. */
async function writeSettlementAudit(
  env: SupabaseEnv,
  entry: { scope: string; level: "info" | "warn" | "error"; userId: string; message: string; metadata: Record<string, unknown> },
): Promise<void> {
  try {
    await sbJson(env, "admin_audit_logs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          scope: entry.scope,
          level: entry.level,
          provider_id: null,
          router_id: null,
          user_id: entry.userId,
          message: entry.message.slice(0, 500),
          metadata: entry.metadata,
        },
      ]),
    });
  } catch {
    // The audit table is best effort; the charge itself is already durable.
  }
}

/**
 * Commits the exact charge for a reservation. The `settle_credit_reservation`
 * RPC locks the reservation, charges at most the balance, writes the ledger
 * row and the usage event in ONE transaction, and answers a replay with the
 * amount it already charged — so a retry can never charge twice.
 */
export async function settleReservation(env: SupabaseEnv, request: SettleRequest): Promise<SettleResult> {
  const { reservation } = request;
  if (!reservation.reservationId || reservation.legacy) {
    return settleLegacy(env, request);
  }
  const body = {
    p_reservation_id: reservation.reservationId,
    p_actual_amount: request.credits.toFixed(6),
    p_reason: request.reason,
    p_model_id: request.modelId,
    p_tokens_in: Math.max(0, Math.floor(request.tokensIn)),
    p_tokens_out: Math.max(0, Math.floor(request.tokensOut)),
    p_settlement_status: request.settlementStatus,
    p_request_id: request.requestId,
    p_usage: request.usage ? toRpcUsage(request.usage) : {},
  };
  try {
    const raw = await withRetries(
      () =>
        sbJson<SettleRow | SettleRow[]>(env, "rpc/settle_credit_reservation", {
          method: "POST",
          body: JSON.stringify(body),
        }),
      SETTLE_BACKOFF_MS,
    );
    const row = firstRow(raw);
    const charged = Decimal.fromDb(row?.charged);
    if (!row || charged === null) {
      return { charged: Decimal.zero(), balance: null, settlementStatus: "pending", replayed: false, pending: true };
    }
    return {
      charged,
      balance: Decimal.fromDb(row.balance),
      settlementStatus: typeof row.settlement_status === "string" ? row.settlement_status : request.settlementStatus,
      replayed: row.replayed === true,
      pending: false,
    };
  } catch (error) {
    if (isMissingRpcError(error)) {
      // Pre-0018 database: the pricing registry is required for dynamic
      // billing, so this is only reachable while a migration is half applied.
      return settleLegacy(env, request);
    }
    // The charge may or may not have been applied. Never charge a second time
    // through another path; the RPC is idempotent, so a later retry is safe.
    return { charged: Decimal.zero(), balance: null, settlementStatus: "pending", replayed: false, pending: true };
  }
}

/** Pre-0018 fallback: the legacy commit RPC plus a separate usage row. */
async function settleLegacy(env: SupabaseEnv, request: SettleRequest): Promise<SettleResult> {
  const committed = await commitCreditReservation(env, request.userId, request.reservation, {
    actualAmount: request.credits.toNumber(),
    reason: request.reason,
    modelId: request.modelId,
    tokensIn: request.tokensIn,
    tokensOut: request.tokensOut,
  });
  if (request.usage) {
    await recordUsage(env, {
      ...request.usage,
      credits_charged: committed.charged,
      settlement_status: committed.pending ? "pending" : request.settlementStatus,
    });
  }
  return {
    charged: Decimal.from(committed.charged),
    balance: committed.balance === null ? null : Decimal.from(committed.balance),
    settlementStatus: committed.pending ? "pending" : request.settlementStatus,
    replayed: false,
    pending: committed.pending === true,
  };
}

/**
 * Settles a charge that could not be confirmed while the response was being
 * produced. Safe after the response: the RPC is idempotent.
 */
export async function retrySettleInBackground(env: SupabaseEnv, request: SettleRequest): Promise<boolean> {
  const reservationId = request.reservation.reservationId;
  if (!reservationId || request.reservation.legacy) return false;
  for (const wait of LATE_SETTLE_BACKOFF_MS) {
    await delay(wait);
    try {
      const result = await settleReservation(env, request);
      if (!result.pending) {
        await writeSettlementAudit(env, {
          scope: "billing.commit_recovered",
          level: "info",
          userId: request.userId,
          message: "A credit settlement that could not be confirmed during the request was recovered.",
          metadata: {
            reservation_id: reservationId,
            request_id: request.requestId,
            charged: result.charged.toFixed(6),
            settlement_status: result.settlementStatus,
            replayed: result.replayed,
          },
        });
        return true;
      }
    } catch {
      // Keep trying with the next delay.
    }
  }
  await writeSettlementAudit(env, {
    scope: "billing.settle_failed",
    level: "error",
    userId: request.userId,
    message: "A credit settlement could not be confirmed after every retry.",
    metadata: { reservation_id: reservationId, request_id: request.requestId },
  });
  console.error(
    `[billing] reservation ${reservationId} could not be settled after retries; ` +
      "it will be released by the stale-reservation sweeper",
  );
  return false;
}

// ---------------------------------------------------------------------------
// One request, end to end
// ---------------------------------------------------------------------------

/** An extra upstream call made on behalf of a request (classifier, Mode B round). */
export interface AuxiliaryCall {
  providerId: string;
  upstreamId: string;
  usage: NormalizedUsage;
}

export interface BillableRequest {
  userId: string;
  reservation: CreditReservationHandle;
  /** The model that actually answered. */
  pricing: ModelPricing;
  context: BillingContext;
  providerPolicy: ProviderBillingPolicy | null;
  providerId: string;
  providerName: string;
  modelId: string | null;
  modelName: string;
  /**
   * Server-minted id of this attempt: the reservation's idempotency key and
   * the idempotency key of the usage record. It is never taken from the
   * client, so a client cannot reuse one id to get an upstream call for free.
   */
  requestId: string;
  /**
   * The realistic cost of the request (input plus a normal answer). It is what
   * the balance had to cover to start, what `charge_reservation` charges when
   * no usage is reported, and what the usage row records as the estimate.
   */
  hold: { credits: Decimal; costUsd: Decimal };
  /**
   * True when the reservation had to be capped at the available balance because
   * that was less than the safe maximum. The final charge is still bounded by
   * the balance, and the row is flagged so the case is visible.
   */
  holdCapped?: boolean;
  inputEstimateTokens: number;
  startedAt: number;
}

export interface RequestOutcome extends Omit<SettlementInput, "inputEstimateTokens"> {
  /** `usage_events.status`: ok | empty | error | interrupted | rejected */
  status: string;
  auxiliary?: AuxiliaryCall[];
}

export interface SettlementSummary {
  charged: Decimal;
  balance: Decimal | null;
  usageSource: UsageSource;
  /** settled | uncertain | released | pending */
  settlementStatus: string;
  pending: boolean;
}

/**
 * Settles one site-billed request: plans the charge from the provider's usage,
 * commits it (or releases the hold), writes the auditable usage record, and
 * schedules an idempotent retry when the database could not confirm the
 * charge. Never charges twice and never reports an unconfirmed amount.
 */
export async function settleBillableRequest(
  env: SupabaseEnv,
  ctx: HandlerContext | undefined,
  request: BillableRequest,
  outcome: RequestOutcome,
): Promise<SettlementSummary> {
  const { pricing, context } = request;
  const settings = context.settings;
  const mainKey = pricingKey(pricing.providerId, pricing.upstreamId);

  // Extra upstream calls: the same model's tokens join the request's usage; a
  // different model is priced with its own registry row, and a model without
  // one is flagged instead of being billed at the wrong price.
  let reported = outcome.reported;
  const auxFlags: string[] = [];
  const auxTokens: Record<string, number> = {};
  let auxCost = Decimal.zero();
  let auxCredits = Decimal.zero();
  let auxUncertain = false;
  let auxPromptTokens = 0;
  let auxCompletionTokens = 0;
  for (const call of outcome.auxiliary ?? []) {
    if (call.usage.source === "none") {
      auxFlags.push(`auxiliary_usage_missing:${call.upstreamId}`);
      auxUncertain = true;
      continue;
    }
    const key = pricingKey(call.providerId, call.upstreamId);
    if (key === mainKey) {
      reported = mergeUsages(reported, call.usage);
      continue;
    }
    // Real tokens stay in the row's totals even when the price is missing.
    const callInput = call.usage.inputTokens + call.usage.cachedInputTokens;
    const callOutput = call.usage.outputTokens;
    auxPromptTokens += callInput;
    auxCompletionTokens += callOutput;
    const auxPricing = context.pricing.get(key);
    if (!auxPricing) {
      auxFlags.push(`auxiliary_price_unset:${call.upstreamId}`);
      auxUncertain = true;
      continue;
    }
    const cost = calculateCost(auxPricing, call.usage);
    if (cost.uncertain) {
      auxFlags.push(...cost.flags.map((flag) => `auxiliary_${flag}`));
      auxUncertain = true;
    }
    auxCost = auxCost.add(cost.costUsd);
    // Each auxiliary model is converted at its own multiplier.
    auxCredits = auxCredits.add(
      convertCostToCredits(cost.costUsd, settings, request.providerPolicy, auxPricing.creditMultiplier).credits,
    );
    auxTokens[`aux/${call.upstreamId}/input`] = callInput;
    auxTokens[`aux/${call.upstreamId}/output`] = callOutput;
  }

  const plan = planSettlement(
    pricing,
    settings,
    request.providerPolicy,
    { ...outcome, reported, inputEstimateTokens: request.inputEstimateTokens },
    request.hold,
  );
  const flags = [...plan.flags, ...auxFlags];
  if (request.holdCapped) flags.push("hold_capped_to_balance");
  const usage = plan.usage;
  // `prompt_tokens` keeps its meaning (every prompt token the provider
  // processed); the per-category columns carry the split.
  const sumOther = (categories: readonly string[]): number =>
    categories.reduce((sum, category) => sum + (usage.otherTokens[category] ?? 0), 0);
  // Auxiliary calls on another model keep their per-category detail in
  // `other_tokens`; like every other category they are part of the totals.
  const promptTokens =
    usage.inputTokens +
    usage.cachedInputTokens +
    usage.cacheWriteInputTokens +
    sumOther(PROMPT_SIDE_OTHER_CATEGORIES) +
    auxPromptTokens;
  const completionTokens =
    usage.outputTokens +
    (usage.reasoningIncludedInOutput ? 0 : usage.reasoningTokens) +
    sumOther(COMPLETION_SIDE_OTHER_CATEGORIES) +
    auxCompletionTokens;
  const adjustment = request.providerPolicy?.priceAdjustmentPercent ?? Decimal.zero();

  const usageRecord: UsageRecord = {
    user_id: request.userId,
    provider_id: request.providerId,
    model_id: request.modelId,
    model_name: request.modelName,
    provider_name: request.providerName,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    status: outcome.status,
    latency_ms: Date.now() - request.startedAt,
    billing_source: "site",
    request_id: request.requestId,
    upstream_model_id: pricing.upstreamId,
    pricing_id: pricing.id,
    reservation_id: request.reservation.reservationId,
    cached_tokens: usage.cachedInputTokens,
    reasoning_tokens: usage.reasoningTokens,
    cache_write_tokens: usage.cacheWriteInputTokens,
    other_tokens: { ...usage.otherTokens, ...auxTokens },
    provider_reported_cost_usd: usage.reportedCostUsd ? usage.reportedCostUsd.toFixed(12) : null,
    estimated_cost_usd: request.hold.costUsd.toFixed(12),
    estimated_credits: request.hold.credits.toFixed(6),
    credits_per_usd: settings.creditsPerUsd.toFixed(6),
    margin_percent: settings.marginPercent.toFixed(3),
    price_adjustment_percent: adjustment.toFixed(3),
    credit_multiplier: pricing.creditMultiplier.toFixed(3),
    usage_source: plan.usageSource,
    billing_flags: flags,
  };

  if (plan.action === "release") {
    const balance = await releaseCreditReservation(env, request.reservation);
    if (balance === null) runInBackground(ctx, retryReleaseInBackground(env, request.reservation));
    const settlementStatus = plan.settlementStatus === "uncertain" ? "uncertain" : "released";
    await recordUsage(env, {
      ...usageRecord,
      credits_charged: "0.000000",
      cost_usd: "0",
      settlement_status: settlementStatus,
    });
    return {
      charged: Decimal.zero(),
      balance: balance === null ? null : Decimal.from(balance),
      usageSource: plan.usageSource,
      settlementStatus,
      pending: false,
    };
  }

  let credits = plan.credits;
  // `charge_reservation` has no cost breakdown: the amount is the hold itself.
  let costUsd: Decimal | null = plan.cost ? plan.cost.costUsd : null;
  if (!auxCost.isZero()) {
    costUsd = (costUsd ?? Decimal.zero()).add(auxCost);
    credits = credits.add(auxCredits);
  }
  // The reservation is a hold, not a ceiling: a capped hold (or a second
  // request spending the same balance) can leave a charge above what was
  // reserved. It is recorded so the case is visible, never silently dropped.
  if (credits.toNumber() > request.reservation.reservedAmount + 1e-9 && !flags.includes("charge_exceeds_reservation")) {
    flags.push("charge_exceeds_reservation");
  }
  const settlementStatus: "settled" | "uncertain" =
    plan.settlementStatus === "uncertain" || auxUncertain ? "uncertain" : "settled";

  const settleRequest: SettleRequest = {
    reservation: request.reservation,
    userId: request.userId,
    credits,
    reason: "chat_usage",
    modelId: request.modelId,
    tokensIn: promptTokens,
    tokensOut: completionTokens,
    settlementStatus,
    requestId: request.requestId,
    usage: {
      ...usageRecord,
      credits_charged: credits.toFixed(6),
      cost_usd: costUsd ? costUsd.toFixed(12) : null,
      settlement_status: settlementStatus,
    },
  };

  const result = await settleReservation(env, settleRequest);
  if (result.pending) {
    runInBackground(ctx, retrySettleInBackground(env, settleRequest));
    return {
      charged: Decimal.zero(),
      balance: null,
      usageSource: plan.usageSource,
      settlementStatus: "pending",
      pending: true,
    };
  }
  return {
    charged: result.charged,
    balance: result.balance,
    usageSource: plan.usageSource,
    settlementStatus: result.settlementStatus,
    pending: false,
  };
}
