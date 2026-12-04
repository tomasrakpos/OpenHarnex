/**
 * Model pricing registry and credit conversion.
 *
 * The pricing of a request is the pricing of the model that actually answered,
 * looked up by `(provider_id, upstream_id)`. There is deliberately no default
 * price: a model without an enabled registry row cannot be billed, and the
 * caller must refuse the request rather than invent a charge.
 *
 * Money is computed with `Decimal` (exact fixed point). The formula is:
 *
 *   cost_usd = Σ tokens(category) × price_per_million(category) / 1_000_000
 *   credits  = round_to_quantum(
 *                cost_usd × credits_per_usd × (1 + margin%/100) × (1 + provider_adjustment%/100)
 *                × credit_multiplier                    // per model: 2 = premium, 0.5 = cheap
 *              )
 *   credits  = max(credits, min_request_credits)        // only when cost_usd > 0
 *
 * A category the provider reported but the registry does not price is billed at
 * a documented fallback (input price for input-side categories, output price for
 * reasoning, the higher of the two for unknown categories) and the charge is
 * flagged as uncertain. It is never dropped, and never silently priced.
 */

import { Decimal, tokenCost } from "./decimal";
import { emptyUsage, INPUT_PRICED_OTHER_CATEGORIES, type NormalizedUsage } from "./usageAdapters";

export const PRICING_CURRENCY = "USD" as const;
export const DEFAULT_CREDITS_PER_USD = "100";
export const DEFAULT_CREDIT_QUANTUM = "0.000001";
export const DEFAULT_ESTIMATE_CHARS_PER_TOKEN = "2.5";
export const DEFAULT_MISSING_USAGE_POLICY = "estimate_conservative" as const;
/**
 * Tokens assumed per attached image when usage is missing or a hold is sized.
 * A documented estimate (a high-detail image is ~2,500 tokens), never recorded
 * as actual usage.
 */
export const IMAGE_TOKEN_ALLOWANCE = 2_500;

export const MAX_PRICE_PER_MTOK = Decimal.from("100000");
export const MAX_CREDITS_PER_USD = Decimal.from("1000000");
export const MAX_MARGIN_PERCENT = Decimal.from("1000");
export const MAX_MIN_REQUEST_CREDITS = Decimal.from("1000000");
/** A per-model credit multiplier is a business knob, not a price: 0.01 – 100. */
export const MAX_CREDIT_MULTIPLIER = Decimal.from("100");
/** `numeric(18,6)` / `numeric(14,6)` in Postgres. */
export const PRICE_DECIMALS = 6;
export const CREDIT_DECIMALS = 6;

export type MissingUsagePolicy = "estimate_conservative" | "charge_reservation" | "release";
export const MISSING_USAGE_POLICIES: readonly MissingUsagePolicy[] = [
  "estimate_conservative",
  "charge_reservation",
  "release",
];

export function isMissingUsagePolicy(value: unknown): value is MissingUsagePolicy {
  return typeof value === "string" && (MISSING_USAGE_POLICIES as readonly string[]).includes(value);
}

export interface ModelPricing {
  id: string;
  providerId: string;
  /** `catalog_models.id` when the price is attached to a catalog row. */
  modelId: string | null;
  /** The exact model id sent to the provider. */
  upstreamId: string;
  inputPerMtok: Decimal;
  outputPerMtok: Decimal;
  /** null = not configured; reported cached tokens then fall back to the input price (flagged). */
  cachedInputPerMtok: Decimal | null;
  cacheWritePerMtok: Decimal | null;
  reasoningPerMtok: Decimal | null;
  otherPerMtok: Record<string, Decimal>;
  currency: typeof PRICING_CURRENCY;
  pricingSource: string;
  lastVerifiedAt: string | null;
  enabled: boolean;
  /** Trust the provider's own USD cost (OpenRouter `usage.cost`) over the registry. */
  useProviderReportedCost: boolean;
  /**
   * What the model is worth to the site, on top of the USD conversion:
   * 2 = twice the base rate, 0.5 = half, 1 = exactly the registry price.
   */
  creditMultiplier: Decimal;
  notes: string | null;
}

export interface BillingSettings {
  /** Credit-to-cost conversion: how many credits one USD of provider cost is worth. */
  creditsPerUsd: Decimal;
  /** Business margin on top of cost, in percent (20 = +20%). */
  marginPercent: Decimal;
  /** Minimum billable precision: every charge is a multiple of this. */
  creditQuantum: Decimal;
  /** Optional floor per request; 0 disables it. */
  minRequestCredits: Decimal;
  missingUsagePolicy: MissingUsagePolicy;
  /** Chars per token used by the documented conservative fallback estimate. */
  estimateCharsPerToken: Decimal;
}

export interface ProviderBillingPolicy {
  providerId: string;
  missingUsagePolicy: MissingUsagePolicy | null;
  /** Provider-specific price adjustment in percent (e.g. a gateway fee). */
  priceAdjustmentPercent: Decimal;
  minRequestCredits: Decimal | null;
  notes: string | null;
}

export type PriceSource = "configured" | "fallback_input" | "fallback_output" | "fallback_max" | "provider_reported";

export interface CostLine {
  category: string;
  tokens: number;
  pricePerMtok: Decimal;
  costUsd: Decimal;
  priceSource: PriceSource;
}

export interface CostBreakdown {
  costUsd: Decimal;
  lines: CostLine[];
  flags: string[];
  /** True when a reported category had to be priced with a fallback. */
  uncertain: boolean;
}

export interface CreditConversion {
  credits: Decimal;
  costUsd: Decimal;
  creditsPerUsd: Decimal;
  marginPercent: Decimal;
  adjustmentPercent: Decimal;
  /** creditsPerUsd × margin × provider adjustment. */
  effectiveCreditsPerUsd: Decimal;
  /** The answering model's credit multiplier (1 when none applies). */
  creditMultiplier: Decimal;
  quantum: Decimal;
  minRequestApplied: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  // Control characters would break logs and audit rows.
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return null;
  return trimmed;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Reads a `model_pricing` row. Returns null when it cannot be billed with. */
export function parsePricingRow(row: unknown): ModelPricing | null {
  if (!isObject(row)) return null;
  const id = nonEmptyString(row.id, 80);
  const providerId = nonEmptyString(row.provider_id, 80);
  const upstreamId = nonEmptyString(row.upstream_id, 200);
  const input = Decimal.fromDb(row.input_price_per_mtok);
  const output = Decimal.fromDb(row.output_price_per_mtok);
  const pricingSource = nonEmptyString(row.pricing_source, 200);
  if (!id || !providerId || !upstreamId || !input || !output || !pricingSource) return null;
  if (input.isNegative() || output.isNegative()) return null;
  if (row.currency !== undefined && row.currency !== null && row.currency !== PRICING_CURRENCY) return null;
  // A row written before migration 0019 has no multiplier: exactly the price.
  const creditMultiplier = Decimal.fromDb(row.credit_multiplier) ?? Decimal.one();
  if (!creditMultiplier.isPositive() || creditMultiplier.gt(MAX_CREDIT_MULTIPLIER)) return null;
  const other: Record<string, Decimal> = {};
  if (isObject(row.other_prices)) {
    for (const [key, value] of Object.entries(row.other_prices)) {
      const price = Decimal.fromDb(value);
      if (OTHER_CATEGORY_RE.test(key) && price && !price.isNegative()) other[key] = price;
    }
  }
  return {
    id,
    providerId,
    modelId: nonEmptyString(row.model_id, 80),
    upstreamId,
    inputPerMtok: input,
    outputPerMtok: output,
    cachedInputPerMtok: Decimal.fromDb(row.cached_input_price_per_mtok),
    cacheWritePerMtok: Decimal.fromDb(row.cache_write_price_per_mtok),
    reasoningPerMtok: Decimal.fromDb(row.reasoning_price_per_mtok),
    otherPerMtok: other,
    currency: PRICING_CURRENCY,
    pricingSource,
    lastVerifiedAt: nonEmptyString(row.last_verified_at, 80),
    enabled: row.enabled !== false,
    useProviderReportedCost: row.use_provider_reported_cost === true,
    creditMultiplier,
    notes: nonEmptyString(row.notes, 500),
  };
}

const OTHER_CATEGORY_RE = /^[a-z][a-z0-9_]{0,39}$/;

function settingDecimal(value: unknown, fallback: string): Decimal {
  const parsed = Decimal.fromDb(value);
  return parsed ?? Decimal.from(fallback);
}

/**
 * Reads the conversion settings from `app_settings`. A row that predates
 * migration 0018 gets the documented defaults for the conversion itself, which
 * is safe: without a pricing registry no request can be billed at all.
 */
export function parseBillingSettings(row: unknown): BillingSettings {
  const settings = isObject(row) ? row : {};
  const creditsPerUsd = settingDecimal(settings.credits_per_usd, DEFAULT_CREDITS_PER_USD);
  const marginPercent = settingDecimal(settings.billing_margin_percent, "0");
  const creditQuantum = settingDecimal(settings.billing_credit_quantum, DEFAULT_CREDIT_QUANTUM);
  const minRequestCredits = settingDecimal(settings.billing_min_request_credits, "0");
  const charsPerToken = settingDecimal(settings.billing_estimate_chars_per_token, DEFAULT_ESTIMATE_CHARS_PER_TOKEN);
  return {
    creditsPerUsd: creditsPerUsd.isPositive() ? creditsPerUsd : Decimal.from(DEFAULT_CREDITS_PER_USD),
    marginPercent: marginPercent.isNegative() ? Decimal.zero() : marginPercent,
    creditQuantum: creditQuantum.isPositive() ? creditQuantum : Decimal.from(DEFAULT_CREDIT_QUANTUM),
    minRequestCredits: minRequestCredits.isNegative() ? Decimal.zero() : minRequestCredits,
    missingUsagePolicy: isMissingUsagePolicy(settings.billing_missing_usage_policy)
      ? settings.billing_missing_usage_policy
      : DEFAULT_MISSING_USAGE_POLICY,
    estimateCharsPerToken: charsPerToken.isPositive() ? charsPerToken : Decimal.from(DEFAULT_ESTIMATE_CHARS_PER_TOKEN),
  };
}

export function parseProviderPolicy(row: unknown): ProviderBillingPolicy | null {
  if (!isObject(row)) return null;
  const providerId = nonEmptyString(row.provider_id, 80);
  if (!providerId) return null;
  const adjustment = Decimal.fromDb(row.price_adjustment_percent) ?? Decimal.zero();
  return {
    providerId,
    missingUsagePolicy: isMissingUsagePolicy(row.missing_usage_policy) ? row.missing_usage_policy : null,
    priceAdjustmentPercent: adjustment,
    minRequestCredits: Decimal.fromDb(row.min_request_credits),
    notes: nonEmptyString(row.notes, 500),
  };
}

const UNCERTAIN_PRICE_FLAGS = /_price_unset/;

/**
 * Monetary cost of one normalized usage figure at one model's prices.
 * Every billable category the provider reported appears as its own line.
 */
export function calculateCost(pricing: ModelPricing, usage: NormalizedUsage): CostBreakdown {
  const lines: CostLine[] = [];
  const flags: string[] = [];
  const push = (category: string, tokens: number, pricePerMtok: Decimal, priceSource: PriceSource) => {
    if (tokens <= 0) return;
    lines.push({ category, tokens, pricePerMtok, costUsd: tokenCost(tokens, pricePerMtok), priceSource });
  };

  if (pricing.useProviderReportedCost && usage.reportedCostUsd && usage.fields.cost) {
    const totalTokens =
      usage.inputTokens +
      usage.outputTokens +
      usage.cachedInputTokens +
      usage.cacheWriteInputTokens +
      (usage.reasoningIncludedInOutput ? 0 : usage.reasoningTokens) +
      Object.values(usage.otherTokens).reduce((sum, value) => sum + value, 0);
    return {
      costUsd: usage.reportedCostUsd,
      lines: [
        {
          category: "provider_reported",
          tokens: totalTokens,
          pricePerMtok: Decimal.zero(),
          costUsd: usage.reportedCostUsd,
          priceSource: "provider_reported",
        },
      ],
      flags: ["provider_reported_cost"],
      uncertain: false,
    };
  }

  push("input", usage.inputTokens, pricing.inputPerMtok, "configured");
  push("output", usage.outputTokens, pricing.outputPerMtok, "configured");

  if (usage.cachedInputTokens > 0) {
    if (pricing.cachedInputPerMtok) {
      push("cached_input", usage.cachedInputTokens, pricing.cachedInputPerMtok, "configured");
    } else {
      flags.push("cached_price_unset");
      push("cached_input", usage.cachedInputTokens, pricing.inputPerMtok, "fallback_input");
    }
  }
  if (usage.cacheWriteInputTokens > 0) {
    if (pricing.cacheWritePerMtok) {
      push("cache_write", usage.cacheWriteInputTokens, pricing.cacheWritePerMtok, "configured");
    } else {
      flags.push("cache_write_price_unset");
      push("cache_write", usage.cacheWriteInputTokens, pricing.inputPerMtok, "fallback_input");
    }
  }
  // Reasoning is billed only when the provider reports it OUTSIDE the output
  // count (Gemini thoughts). When it is a subset of `output_tokens` it is
  // already paid for and must not be added again.
  if (!usage.reasoningIncludedInOutput && usage.reasoningTokens > 0) {
    if (pricing.reasoningPerMtok) {
      push("reasoning", usage.reasoningTokens, pricing.reasoningPerMtok, "configured");
    } else {
      flags.push("reasoning_price_unset");
      push("reasoning", usage.reasoningTokens, pricing.outputPerMtok, "fallback_output");
    }
  }
  for (const [category, tokens] of Object.entries(usage.otherTokens)) {
    if (tokens <= 0) continue;
    const configured = pricing.otherPerMtok[category];
    if (configured) {
      push(category, tokens, configured, "configured");
    } else {
      flags.push(`other_price_unset:${category}`);
      if (INPUT_PRICED_OTHER_CATEGORIES.includes(category)) {
        // The provider bills these tokens at its input rate.
        push(category, tokens, pricing.inputPerMtok, "fallback_input");
      } else {
        push(category, tokens, Decimal.max(pricing.inputPerMtok, pricing.outputPerMtok), "fallback_max");
      }
    }
  }

  const costUsd = Decimal.sum(lines.map((line) => line.costUsd));
  return { costUsd, lines, flags, uncertain: flags.some((flag) => UNCERTAIN_PRICE_FLAGS.test(flag)) };
}

/**
 * Converts a monetary cost into credits with the configured rate, margin,
 * provider adjustment and the model's own credit multiplier.
 */
export function convertCostToCredits(
  costUsd: Decimal,
  settings: BillingSettings,
  policy?: ProviderBillingPolicy | null,
  creditMultiplier?: Decimal | null,
): CreditConversion {
  const hundred = Decimal.from(100);
  const adjustmentPercent = policy?.priceAdjustmentPercent ?? Decimal.zero();
  const marginFactor = Decimal.one().add(settings.marginPercent.div(hundred));
  const adjustmentFactor = Decimal.one().add(adjustmentPercent.div(hundred));
  const effectiveCreditsPerUsd = settings.creditsPerUsd.mul(marginFactor).mul(adjustmentFactor);
  // What a model is worth to the site is a business decision on top of the
  // conversion: a premium model can cost twice the base rate, a cheap one half.
  const multiplier = creditMultiplier ?? Decimal.one();
  const raw = costUsd.mul(effectiveCreditsPerUsd).mul(multiplier);
  let credits = raw.quantize(settings.creditQuantum, "half_up");
  const minRequestCredits = policy?.minRequestCredits ?? settings.minRequestCredits;
  let minRequestApplied = false;
  // A free request stays free: the floor only applies to a real cost.
  if (!costUsd.isZero() && credits.lt(minRequestCredits)) {
    credits = minRequestCredits;
    minRequestApplied = true;
  }
  return {
    credits,
    costUsd,
    creditsPerUsd: settings.creditsPerUsd,
    marginPercent: settings.marginPercent,
    adjustmentPercent,
    effectiveCreditsPerUsd,
    creditMultiplier: multiplier,
    quantum: settings.creditQuantum,
    minRequestApplied,
  };
}

export interface HoldEstimate {
  credits: Decimal;
  costUsd: Decimal;
}

/** Output tokens a normal answer needs, whatever the request looks like. */
export const RESERVATION_OUTPUT_FLOOR = 256;
/** The expected answer grows with the conversation: this fraction of the prompt. */
export const RESERVATION_OUTPUT_FRACTION = 0.25;

/**
 * Output tokens a request is *expected* to need: a normal answer that grows with
 * the conversation, never more than the caller allowed.
 *
 * The worst case (`max_tokens`, 4096 by default) is the right size for the
 * reservation but the wrong size for deciding whether a small balance may send
 * at all: at a real output price it locks a two-credit account out of a
 * one-line "hello". This estimate is what the balance must cover to start.
 */
export function expectedOutputTokens(inputTokens: number, maxOutputTokens: number): number {
  const cap = Math.max(0, Math.floor(Number.isFinite(maxOutputTokens) ? maxOutputTokens : 0));
  const prompt = Math.max(0, Math.floor(Number.isFinite(inputTokens) ? inputTokens : 0));
  const realistic = Math.max(RESERVATION_OUTPUT_FLOOR, Math.ceil(prompt * RESERVATION_OUTPUT_FRACTION));
  return Math.min(cap, realistic);
}

/**
 * The safe maximum a request can cost: the (conservative) input estimate plus
 * the caller's full output allowance, priced at the model's own rates. The hold
 * is rounded UP to the credit quantum so it can never be smaller than the
 * worst case it is meant to cover.
 */
export function estimateReservationHold(
  pricing: ModelPricing,
  settings: BillingSettings,
  policy: ProviderBillingPolicy | null | undefined,
  input: { inputTokens: number; maxOutputTokens: number },
): HoldEstimate {
  const usage: NormalizedUsage = {
    ...emptyUsage(),
    inputTokens: Math.max(0, Math.floor(input.inputTokens)),
    outputTokens: Math.max(0, Math.floor(input.maxOutputTokens)),
    fields: { input: true, output: true, cached: false, cacheWrite: false, reasoning: false, cost: false },
    source: "actual",
  };
  const cost = calculateCost(pricing, usage);
  // The multiplier sizes the hold exactly as it sizes the charge, so a
  // multiplier can never make a charge larger than what was reserved.
  const conversion = convertCostToCredits(cost.costUsd, settings, policy, pricing.creditMultiplier);
  return { credits: conversion.credits.quantize(settings.creditQuantum, "up"), costUsd: cost.costUsd };
}

/**
 * Documented conservative token estimate: `ceil(chars / charsPerToken)`.
 * Used only for sizing a hold and for the explicit missing-usage fallback, and
 * always recorded as an estimate — never as actual usage.
 */
export function conservativeTokenEstimate(chars: number, charsPerToken: Decimal): number {
  const whole = Number.isFinite(chars) ? Math.max(0, Math.floor(chars)) : 0;
  if (whole === 0) return 0;
  if (charsPerToken.isZero() || charsPerToken.isNegative()) return whole;
  // Exact ceiling of chars / charsPerToken in fixed point (no float division).
  const total = Decimal.from(whole);
  let steps = total.div(charsPerToken).round(0, "down");
  if (total.sub(steps.mul(charsPerToken)).isPositive()) steps = steps.add(Decimal.one());
  return steps.toNumber();
}

// ---------------------------------------------------------------------------
// Admin input validation
// ---------------------------------------------------------------------------

export interface PricingInput {
  providerId: string;
  modelId: string | null;
  upstreamId: string;
  inputPerMtok: Decimal;
  outputPerMtok: Decimal;
  cachedInputPerMtok: Decimal | null;
  cacheWritePerMtok: Decimal | null;
  reasoningPerMtok: Decimal | null;
  otherPerMtok: Record<string, Decimal>;
  pricingSource: string;
  lastVerifiedAt: string | null;
  enabled: boolean;
  useProviderReportedCost: boolean;
  /** Per-model credit multiplier; 1 when the admin does not set one. */
  creditMultiplier: Decimal;
  notes: string | null;
}

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function parsePrice(
  raw: unknown,
  field: string,
  errors: string[],
  { required }: { required: boolean },
): Decimal | null {
  if (raw === undefined || raw === null || raw === "") {
    if (required) errors.push(`${field} is required.`);
    return null;
  }
  if (typeof raw !== "string" && typeof raw !== "number") {
    errors.push(`${field} must be a number.`);
    return null;
  }
  let price: Decimal;
  try {
    price = Decimal.from(raw);
  } catch {
    errors.push(`${field} must be a decimal number.`);
    return null;
  }
  if (price.isNegative()) {
    errors.push(`${field} cannot be negative.`);
    return null;
  }
  if (price.gt(MAX_PRICE_PER_MTOK)) {
    errors.push(`${field} cannot exceed ${MAX_PRICE_PER_MTOK.toString()} per million tokens.`);
    return null;
  }
  return price.round(PRICE_DECIMALS, "half_up");
}

/** Validates an admin-supplied pricing entry. Never coerces a bad value to zero. */
export function validatePricingInput(raw: unknown): ValidationResult<PricingInput> {
  const errors: string[] = [];
  if (!isObject(raw)) return { ok: false, errors: ["The request body must be a JSON object."] };
  const providerId = typeof raw.providerId === "string" ? raw.providerId.trim() : "";
  if (!UUID_RE.test(providerId)) errors.push("providerId must be a provider UUID.");
  const upstreamId = nonEmptyString(raw.upstreamId, 200);
  if (!upstreamId) errors.push("upstreamId (the exact model id) is required.");
  const modelId = raw.modelId === null || raw.modelId === undefined || raw.modelId === "" ? null : nonEmptyString(raw.modelId, 80);
  if (raw.modelId !== null && raw.modelId !== undefined && raw.modelId !== "" && !modelId) {
    errors.push("modelId must be a model UUID or null.");
  }
  const inputPerMtok = parsePrice(raw.inputPerMtok, "inputPerMtok", errors, { required: true });
  const outputPerMtok = parsePrice(raw.outputPerMtok, "outputPerMtok", errors, { required: true });
  const cachedInputPerMtok = parsePrice(raw.cachedInputPerMtok, "cachedInputPerMtok", errors, { required: false });
  const cacheWritePerMtok = parsePrice(raw.cacheWritePerMtok, "cacheWritePerMtok", errors, { required: false });
  const reasoningPerMtok = parsePrice(raw.reasoningPerMtok, "reasoningPerMtok", errors, { required: false });

  const otherPerMtok: Record<string, Decimal> = {};
  if (raw.otherPrices !== undefined && raw.otherPrices !== null) {
    if (!isObject(raw.otherPrices)) {
      errors.push("otherPrices must be an object of category → price per million tokens.");
    } else if (Object.keys(raw.otherPrices).length > 20) {
      errors.push("otherPrices cannot have more than 20 categories.");
    } else {
      for (const [category, value] of Object.entries(raw.otherPrices)) {
        if (!OTHER_CATEGORY_RE.test(category)) {
          errors.push(`otherPrices category "${category.slice(0, 40)}" must match ${OTHER_CATEGORY_RE.source}.`);
          continue;
        }
        const price = parsePrice(value, `otherPrices.${category}`, errors, { required: true });
        if (price) otherPerMtok[category] = price;
      }
    }
  }

  const pricingSource = nonEmptyString(raw.pricingSource, 200);
  if (!pricingSource) errors.push("pricingSource is required (where this price comes from).");

  let lastVerifiedAt: string | null = null;
  if (raw.lastVerifiedAt !== undefined && raw.lastVerifiedAt !== null && raw.lastVerifiedAt !== "") {
    if (typeof raw.lastVerifiedAt !== "string" || Number.isNaN(Date.parse(raw.lastVerifiedAt))) {
      errors.push("lastVerifiedAt must be an ISO-8601 timestamp or null.");
    } else {
      lastVerifiedAt = new Date(raw.lastVerifiedAt).toISOString();
    }
  }

  const enabled = raw.enabled === undefined ? true : raw.enabled;
  if (typeof enabled !== "boolean") errors.push("enabled must be a boolean.");
  const useProviderReportedCost = raw.useProviderReportedCost === undefined ? false : raw.useProviderReportedCost;
  if (typeof useProviderReportedCost !== "boolean") errors.push("useProviderReportedCost must be a boolean.");

  // Optional: an omitted multiplier is 1 (exactly the registry price). A value
  // that is present is never coerced: it has to be a positive decimal.
  let creditMultiplier = Decimal.one();
  if (raw.creditMultiplier !== undefined && raw.creditMultiplier !== null && raw.creditMultiplier !== "") {
    if (typeof raw.creditMultiplier !== "string" && typeof raw.creditMultiplier !== "number") {
      errors.push("creditMultiplier must be a number.");
    } else {
      try {
        const parsed = Decimal.from(raw.creditMultiplier);
        if (!parsed.isPositive() || parsed.gt(MAX_CREDIT_MULTIPLIER)) {
          errors.push(`creditMultiplier must be greater than 0 and at most ${MAX_CREDIT_MULTIPLIER.toString()}.`);
        } else {
          creditMultiplier = parsed.round(3, "half_up");
        }
      } catch {
        errors.push("creditMultiplier must be a decimal number.");
      }
    }
  }
  const notes = raw.notes === null || raw.notes === undefined || raw.notes === "" ? null : nonEmptyString(raw.notes, 500);
  if (raw.notes !== null && raw.notes !== undefined && raw.notes !== "" && !notes) {
    errors.push("notes must be a string of at most 500 characters.");
  }
  if (raw.currency !== undefined && raw.currency !== PRICING_CURRENCY) {
    errors.push(`currency must be "${PRICING_CURRENCY}".`);
  }

  if (errors.length > 0 || !upstreamId || !inputPerMtok || !outputPerMtok || !pricingSource) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      providerId,
      modelId,
      upstreamId,
      inputPerMtok,
      outputPerMtok,
      cachedInputPerMtok,
      cacheWritePerMtok,
      reasoningPerMtok,
      otherPerMtok,
      pricingSource,
      lastVerifiedAt,
      enabled: enabled as boolean,
      useProviderReportedCost: useProviderReportedCost as boolean,
      creditMultiplier,
      notes,
    },
  };
}

/** Serializes a validated entry for PostgREST (`numeric` columns travel as strings). */
export function pricingInputToRow(input: PricingInput): Record<string, unknown> {
  const other: Record<string, string> = {};
  for (const [category, price] of Object.entries(input.otherPerMtok)) other[category] = price.toFixed(PRICE_DECIMALS);
  return {
    provider_id: input.providerId,
    model_id: input.modelId,
    upstream_id: input.upstreamId,
    input_price_per_mtok: input.inputPerMtok.toFixed(PRICE_DECIMALS),
    output_price_per_mtok: input.outputPerMtok.toFixed(PRICE_DECIMALS),
    cached_input_price_per_mtok: input.cachedInputPerMtok ? input.cachedInputPerMtok.toFixed(PRICE_DECIMALS) : null,
    cache_write_price_per_mtok: input.cacheWritePerMtok ? input.cacheWritePerMtok.toFixed(PRICE_DECIMALS) : null,
    reasoning_price_per_mtok: input.reasoningPerMtok ? input.reasoningPerMtok.toFixed(PRICE_DECIMALS) : null,
    other_prices: other,
    currency: PRICING_CURRENCY,
    pricing_source: input.pricingSource,
    last_verified_at: input.lastVerifiedAt,
    enabled: input.enabled,
    use_provider_reported_cost: input.useProviderReportedCost,
    credit_multiplier: input.creditMultiplier.toFixed(3),
    notes: input.notes,
    updated_at: new Date().toISOString(),
  };
}

export interface BillingSettingsInput {
  creditsPerUsd?: Decimal;
  marginPercent?: Decimal;
  creditQuantum?: Decimal;
  minRequestCredits?: Decimal;
  missingUsagePolicy?: MissingUsagePolicy;
  estimateCharsPerToken?: Decimal;
}

/** Validates the conversion/fallback settings an administrator may change. */
export function validateBillingSettingsInput(raw: unknown): ValidationResult<BillingSettingsInput> {
  const errors: string[] = [];
  if (!isObject(raw)) return { ok: false, errors: ["The request body must be a JSON object."] };
  const value: BillingSettingsInput = {};
  const number = (field: string, key: string): Decimal | null | undefined => {
    if (raw[key] === undefined) return undefined;
    if (raw[key] === null || raw[key] === "") {
      errors.push(`${field} cannot be empty.`);
      return null;
    }
    try {
      return Decimal.from(raw[key] as string | number);
    } catch {
      errors.push(`${field} must be a decimal number.`);
      return null;
    }
  };

  const creditsPerUsd = number("creditsPerUsd", "creditsPerUsd");
  if (creditsPerUsd) {
    if (!creditsPerUsd.isPositive() || creditsPerUsd.gt(MAX_CREDITS_PER_USD)) {
      errors.push(`creditsPerUsd must be greater than 0 and at most ${MAX_CREDITS_PER_USD.toString()}.`);
    } else {
      value.creditsPerUsd = creditsPerUsd.round(PRICE_DECIMALS, "half_up");
    }
  }
  const marginPercent = number("billingMarginPercent", "billingMarginPercent");
  if (marginPercent) {
    if (marginPercent.isNegative() || marginPercent.gt(MAX_MARGIN_PERCENT)) {
      errors.push(`billingMarginPercent must be between 0 and ${MAX_MARGIN_PERCENT.toString()}.`);
    } else {
      value.marginPercent = marginPercent.round(3, "half_up");
    }
  }
  const creditQuantum = number("billingCreditQuantum", "billingCreditQuantum");
  if (creditQuantum) {
    if (!creditQuantum.isPositive() || creditQuantum.gt(Decimal.one())) {
      errors.push("billingCreditQuantum must be greater than 0 and at most 1 credit.");
    } else if (!creditQuantum.round(CREDIT_DECIMALS, "half_up").eq(creditQuantum)) {
      errors.push(`billingCreditQuantum cannot have more than ${CREDIT_DECIMALS} decimals.`);
    } else {
      value.creditQuantum = creditQuantum;
    }
  }
  const minRequestCredits = number("billingMinRequestCredits", "billingMinRequestCredits");
  if (minRequestCredits) {
    if (minRequestCredits.isNegative() || minRequestCredits.gt(MAX_MIN_REQUEST_CREDITS)) {
      errors.push(`billingMinRequestCredits must be between 0 and ${MAX_MIN_REQUEST_CREDITS.toString()}.`);
    } else {
      value.minRequestCredits = minRequestCredits.round(CREDIT_DECIMALS, "half_up");
    }
  }
  if (raw.billingMissingUsagePolicy !== undefined) {
    if (!isMissingUsagePolicy(raw.billingMissingUsagePolicy)) {
      errors.push(`billingMissingUsagePolicy must be one of: ${MISSING_USAGE_POLICIES.join(", ")}.`);
    } else {
      value.missingUsagePolicy = raw.billingMissingUsagePolicy;
    }
  }
  const estimateCharsPerToken = number("billingEstimateCharsPerToken", "billingEstimateCharsPerToken");
  if (estimateCharsPerToken) {
    if (estimateCharsPerToken.lt(Decimal.one()) || estimateCharsPerToken.gt(Decimal.from(8))) {
      errors.push("billingEstimateCharsPerToken must be between 1 and 8.");
    } else {
      value.estimateCharsPerToken = estimateCharsPerToken.round(2, "half_up");
    }
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

export function billingSettingsInputToPatch(input: BillingSettingsInput): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (input.creditsPerUsd) patch.credits_per_usd = input.creditsPerUsd.toFixed(PRICE_DECIMALS);
  if (input.marginPercent) patch.billing_margin_percent = input.marginPercent.toFixed(3);
  if (input.creditQuantum) patch.billing_credit_quantum = input.creditQuantum.toFixed(CREDIT_DECIMALS);
  if (input.minRequestCredits) patch.billing_min_request_credits = input.minRequestCredits.toFixed(CREDIT_DECIMALS);
  if (input.missingUsagePolicy) patch.billing_missing_usage_policy = input.missingUsagePolicy;
  if (input.estimateCharsPerToken) patch.billing_estimate_chars_per_token = input.estimateCharsPerToken.toFixed(2);
  return patch;
}
