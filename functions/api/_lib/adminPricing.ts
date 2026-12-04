/**
 * Admin API for the dynamic billing registry (migration 0018).
 *
 * Every route is behind the admin gate (panel password or admin session) and
 * every mutation writes a dedicated audit row with the before/after values, on
 * top of the generic per-request admin audit trail.
 *
 *   GET    /api/admin/pricing                    registry, policies, settings
 *   POST   /api/admin/pricing                    create a price
 *   PATCH  /api/admin/pricing/:id                replace a price
 *   DELETE /api/admin/pricing/:id                remove a price
 *   PATCH  /api/admin/pricing/policies/:provider provider policy (upsert)
 *   PATCH  /api/admin/pricing/settings           conversion, margin, quantum, fallback
 *   GET    /api/admin/pricing/usage              actual usage, charges, estimate vs actual
 *
 * Prices are validated as exact decimals and stored as `numeric` strings; no
 * value is ever coerced to zero or rounded to a "default" price.
 */

import { Decimal } from "./decimal";
import {
  billingSettingsInputToPatch,
  isMissingUsagePolicy,
  MISSING_USAGE_POLICIES,
  parseBillingSettings,
  pricingInputToRow,
  validateBillingSettingsInput,
  validatePricingInput,
  type ModelPricing,
} from "./pricing";
import { eq, sbJson, SupabaseRequestError, type SupabaseEnv } from "./supabase";
import { apiHeaders, jsonError, readJsonBody, type SecurityEnv } from "../security";

export interface PricingAdminActor {
  mode: "session" | "password";
  id: string | null;
  email: string | null;
}

type Env = SupabaseEnv & SecurityEnv;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(request: Request, env: Env, data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: apiHeaders(request, env, { "Content-Type": "application/json; charset=utf-8" }),
  });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The registry tables are not installed (migration 0018 not applied). */
function isMissingRegistry(error: unknown): boolean {
  if (error instanceof SupabaseRequestError) {
    if (error.code === "PGRST205" || error.code === "42P01" || error.code === "42703" || error.code === "PGRST204") {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /could not find the table|relation .* does not exist|schema cache|could not find the .* column/i.test(message);
}

const registryMissing = (request: Request, env: Env) =>
  jsonError(
    request,
    env,
    503,
    "The model pricing registry is not installed. Apply migration 0018_dynamic_token_billing.sql, then reload.",
    "pricing_registry_missing",
  );

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function decimalText(value: unknown, places: number): string | null {
  const parsed = Decimal.fromDb(value);
  return parsed === null ? null : parsed.round(places, "half_up").toFixed(places);
}

interface CatalogModelRow {
  id: string;
  provider_id: string;
  upstream_id: string;
  display_name: string | null;
  enabled: boolean;
  upstream_verified: boolean;
  site_paid: boolean | null;
}

interface ProviderRow {
  id: string;
  name: string | null;
  enabled: boolean;
}

interface PricingRow {
  id: string;
  provider_id: string;
  model_id: string | null;
  upstream_id: string;
  input_price_per_mtok: string | number;
  output_price_per_mtok: string | number;
  cached_input_price_per_mtok: string | number | null;
  cache_write_price_per_mtok: string | number | null;
  reasoning_price_per_mtok: string | number | null;
  other_prices: Record<string, string | number> | null;
  currency: string;
  pricing_source: string;
  last_verified_at: string | null;
  enabled: boolean;
  use_provider_reported_cost: boolean;
  credit_multiplier: string | number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

function serializeEntry(
  row: PricingRow,
  providers: Map<string, string>,
  models: Map<string, string>,
): Record<string, unknown> {
  const other: Record<string, string> = {};
  for (const [category, price] of Object.entries(row.other_prices ?? {})) {
    const parsed = decimalText(price, 6);
    if (parsed !== null) other[category] = parsed;
  }
  return {
    id: row.id,
    providerId: row.provider_id,
    providerName: providers.get(row.provider_id) ?? null,
    modelId: row.model_id,
    modelName: row.model_id ? (models.get(row.model_id) ?? null) : null,
    upstreamId: row.upstream_id,
    inputPerMtok: decimalText(row.input_price_per_mtok, 6),
    outputPerMtok: decimalText(row.output_price_per_mtok, 6),
    cachedInputPerMtok: decimalText(row.cached_input_price_per_mtok, 6),
    cacheWritePerMtok: decimalText(row.cache_write_price_per_mtok, 6),
    reasoningPerMtok: decimalText(row.reasoning_price_per_mtok, 6),
    otherPrices: other,
    currency: row.currency,
    pricingSource: row.pricing_source,
    lastVerifiedAt: row.last_verified_at,
    enabled: row.enabled === true,
    useProviderReportedCost: row.use_provider_reported_cost === true,
    creditMultiplier: decimalText(row.credit_multiplier, 3) ?? "1.000",
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Only the fields an audit row needs: no ids of other users, no content. */
function auditView(entry: Record<string, unknown>): Record<string, unknown> {
  return {
    providerId: entry.providerId,
    upstreamId: entry.upstreamId,
    inputPerMtok: entry.inputPerMtok,
    outputPerMtok: entry.outputPerMtok,
    cachedInputPerMtok: entry.cachedInputPerMtok,
    cacheWritePerMtok: entry.cacheWritePerMtok,
    reasoningPerMtok: entry.reasoningPerMtok,
    otherPrices: entry.otherPrices,
    pricingSource: entry.pricingSource,
    lastVerifiedAt: entry.lastVerifiedAt,
    enabled: entry.enabled,
    useProviderReportedCost: entry.useProviderReportedCost,
    creditMultiplier: entry.creditMultiplier,
  };
}

async function logPricingAudit(
  env: Env,
  actor: PricingAdminActor,
  entry: {
    scope: string;
    providerId?: string | null;
    message: string;
    metadata: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await sbJson(env, "admin_audit_logs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          scope: entry.scope,
          level: "warn",
          provider_id: entry.providerId ?? null,
          router_id: null,
          user_id: actor.id,
          message: entry.message.slice(0, 500),
          metadata: {
            actor: { mode: actor.mode, id: actor.id, email: actor.email },
            ...entry.metadata,
          },
        },
      ]),
    });
  } catch (error) {
    // The audit table is best effort: the price change itself is durable and is
    // never rolled back because of it. A missing audit row must still be
    // visible in the server logs.
    console.warn(`[admin] pricing audit write failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function loadLookups(env: Env): Promise<{
  providers: Map<string, string>;
  models: Map<string, string>;
}> {
  const [providerRows, modelRows] = await Promise.all([
    sbJson<{ id: string; name: string | null }[]>(env, "providers?select=id,name&limit=1000"),
    sbJson<{ id: string; display_name: string | null }[]>(
      env,
      "catalog_models?select=id,display_name&limit=10000",
    ),
  ]);
  return {
    providers: new Map(providerRows.map((row) => [row.id, row.name ?? ""])),
    models: new Map(modelRows.map((row) => [row.id, row.display_name ?? ""])),
  };
}

async function readEntry(env: Env, id: string): Promise<PricingRow | null> {
  const rows = await sbJson<PricingRow[]>(env, `model_pricing?select=*&id=${eq(id)}&limit=1`);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------------------
// GET /api/admin/pricing
// ---------------------------------------------------------------------------
export async function listPricing(request: Request, env: Env): Promise<Response> {
  let entries: PricingRow[];
  let policies: Record<string, unknown>[];
  let settingsRows: Record<string, unknown>[];
  let catalog: CatalogModelRow[];
  let providerRows: ProviderRow[];
  try {
    [entries, policies, settingsRows, catalog, providerRows] = await Promise.all([
      sbJson<PricingRow[]>(env, "model_pricing?select=*&order=updated_at.desc&limit=5000"),
      sbJson<Record<string, unknown>[]>(env, "provider_billing_policies?select=*&limit=1000"),
      sbJson<Record<string, unknown>[]>(env, "app_settings?select=*&limit=1"),
      sbJson<CatalogModelRow[]>(
        env,
        "catalog_models?select=id,provider_id,upstream_id,display_name,enabled,upstream_verified,site_paid&order=display_name.asc&limit=10000",
      ),
      sbJson<ProviderRow[]>(env, "providers?select=id,name,enabled&order=name.asc&limit=1000"),
    ]);
  } catch (error) {
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }

  const providers = new Map(providerRows.map((row) => [row.id, row.name ?? ""]));
  const providerEnabled = new Map(providerRows.map((row) => [row.id, row.enabled === true]));
  const models = new Map(catalog.map((row) => [row.id, row.display_name ?? ""]));
  const priced = new Set(entries.map((row) => `${row.provider_id}\u0000${row.upstream_id}`));
  const settings = parseBillingSettings(settingsRows[0]);

  return json(request, env, {
    entries: entries.map((row) => serializeEntry(row, providers, models)),
    // Models a site request can actually reach that have no price: they cannot
    // be billed and are refused at request time until a price is configured.
    // A model that is disabled, not verified, reserved for paid plans or on a
    // disabled provider is refused before billing for that reason, so it is
    // not listed here (a price for it would never be used).
    unpricedModels: catalog
      .filter(
        (row) =>
          row.enabled === true &&
          row.upstream_verified === true &&
          row.site_paid !== true &&
          providerEnabled.get(row.provider_id) === true &&
          !priced.has(`${row.provider_id}\u0000${row.upstream_id}`),
      )
      .map((row) => ({
        modelId: row.id,
        providerId: row.provider_id,
        providerName: providers.get(row.provider_id) ?? null,
        upstreamId: row.upstream_id,
        displayName: row.display_name,
        enabled: row.enabled === true,
        sitePaid: row.site_paid === true,
      })),
    providers: providerRows.map((row) => ({ id: row.id, name: row.name, enabled: row.enabled === true })),
    policies: policies.map((row) => ({
      providerId: row.provider_id,
      providerName: providers.get(String(row.provider_id)) ?? null,
      missingUsagePolicy: row.missing_usage_policy ?? null,
      priceAdjustmentPercent: decimalText(row.price_adjustment_percent, 3) ?? "0.000",
      minRequestCredits: decimalText(row.min_request_credits, 6),
      notes: row.notes ?? null,
      updatedAt: row.updated_at ?? null,
    })),
    settings: {
      creditsPerUsd: settings.creditsPerUsd.toFixed(6),
      marginPercent: settings.marginPercent.toFixed(3),
      creditQuantum: settings.creditQuantum.toFixed(6),
      minRequestCredits: settings.minRequestCredits.toFixed(6),
      missingUsagePolicy: settings.missingUsagePolicy,
      estimateCharsPerToken: settings.estimateCharsPerToken.toFixed(2),
    },
  });
}

// ---------------------------------------------------------------------------
// POST /api/admin/pricing
// ---------------------------------------------------------------------------
export async function createPricing(request: Request, env: Env, actor: PricingAdminActor): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const validation = validatePricingInput(parsed.value);
  if (!validation.ok) {
    return jsonError(request, env, 400, validation.errors.join(" "), "invalid_pricing");
  }
  let rows: PricingRow[];
  try {
    rows = await sbJson<PricingRow[]>(env, "model_pricing", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify([pricingInputToRow(validation.value)]),
    });
  } catch (error) {
    if (error instanceof SupabaseRequestError && error.code === "23505") {
      return jsonError(
        request,
        env,
        409,
        "A price already exists for this provider and model id. Edit that entry instead.",
        "pricing_exists",
      );
    }
    if (error instanceof SupabaseRequestError && error.code === "23503") {
      return jsonError(request, env, 400, "The provider or catalog model does not exist.", "pricing_unknown_reference");
    }
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }
  const { providers, models } = await loadLookups(env);
  const entry = serializeEntry(rows[0]!, providers, models);
  await logPricingAudit(env, actor, {
    scope: "billing.pricing.create",
    providerId: String(entry.providerId),
    message: `Price created for ${entry.providerName ?? entry.providerId} / ${entry.upstreamId}.`,
    metadata: { pricingId: entry.id, after: auditView(entry) },
  });
  return json(request, env, { entry }, 201);
}

// ---------------------------------------------------------------------------
// PATCH /api/admin/pricing/:id   (full replacement of the editable fields)
// ---------------------------------------------------------------------------
export async function updatePricing(
  request: Request,
  env: Env,
  actor: PricingAdminActor,
  id: string,
): Promise<Response> {
  if (!UUID_RE.test(id)) return jsonError(request, env, 400, "Invalid pricing id.");
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const validation = validatePricingInput(parsed.value);
  if (!validation.ok) {
    return jsonError(request, env, 400, validation.errors.join(" "), "invalid_pricing");
  }

  let before: PricingRow | null;
  let rows: PricingRow[];
  try {
    before = await readEntry(env, id);
    if (!before) return jsonError(request, env, 404, "Pricing entry not found.", "pricing_not_found");
    rows = await sbJson<PricingRow[]>(env, `model_pricing?id=${eq(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(pricingInputToRow(validation.value)),
    });
  } catch (error) {
    if (error instanceof SupabaseRequestError && error.code === "23505") {
      return jsonError(
        request,
        env,
        409,
        "Another price already exists for this provider and model id.",
        "pricing_exists",
      );
    }
    if (error instanceof SupabaseRequestError && error.code === "23503") {
      return jsonError(request, env, 400, "The provider or catalog model does not exist.", "pricing_unknown_reference");
    }
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }
  if (!rows[0]) return jsonError(request, env, 404, "Pricing entry not found.", "pricing_not_found");

  const { providers, models } = await loadLookups(env);
  const entry = serializeEntry(rows[0], providers, models);
  await logPricingAudit(env, actor, {
    scope: "billing.pricing.update",
    providerId: String(entry.providerId),
    message: `Price updated for ${entry.providerName ?? entry.providerId} / ${entry.upstreamId}.`,
    metadata: {
      pricingId: entry.id,
      before: auditView(serializeEntry(before, providers, models)),
      after: auditView(entry),
    },
  });
  return json(request, env, { entry });
}

// ---------------------------------------------------------------------------
// DELETE /api/admin/pricing/:id
// ---------------------------------------------------------------------------
export async function deletePricing(
  request: Request,
  env: Env,
  actor: PricingAdminActor,
  id: string,
): Promise<Response> {
  if (!UUID_RE.test(id)) return jsonError(request, env, 400, "Invalid pricing id.");
  let before: PricingRow | null;
  try {
    before = await readEntry(env, id);
    if (!before) return jsonError(request, env, 404, "Pricing entry not found.", "pricing_not_found");
    await sbJson(env, `model_pricing?id=${eq(id)}`, {
      method: "DELETE",
      headers: { Prefer: "return=minimal" },
    });
  } catch (error) {
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }
  const { providers, models } = await loadLookups(env);
  const entry = serializeEntry(before, providers, models);
  await logPricingAudit(env, actor, {
    scope: "billing.pricing.delete",
    providerId: String(entry.providerId),
    message: `Price removed for ${entry.providerName ?? entry.providerId} / ${entry.upstreamId}. Requests for this model are refused until a price exists.`,
    metadata: { pricingId: entry.id, before: auditView(entry) },
  });
  return json(request, env, { deleted: true, id });
}

// ---------------------------------------------------------------------------
// PATCH /api/admin/pricing/policies/:providerId
// ---------------------------------------------------------------------------
export async function upsertProviderPolicy(
  request: Request,
  env: Env,
  actor: PricingAdminActor,
  providerId: string,
): Promise<Response> {
  if (!UUID_RE.test(providerId)) return jsonError(request, env, 400, "Invalid provider id.");
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;

  let missingUsagePolicy: string | null = null;
  if (body.missingUsagePolicy !== undefined && body.missingUsagePolicy !== null && body.missingUsagePolicy !== "") {
    if (!isMissingUsagePolicy(body.missingUsagePolicy)) {
      return jsonError(
        request,
        env,
        400,
        `missingUsagePolicy must be null or one of: ${MISSING_USAGE_POLICIES.join(", ")}.`,
        "invalid_policy",
      );
    }
    missingUsagePolicy = body.missingUsagePolicy;
  }

  let adjustment = Decimal.zero();
  if (body.priceAdjustmentPercent !== undefined && body.priceAdjustmentPercent !== null && body.priceAdjustmentPercent !== "") {
    try {
      adjustment = Decimal.from(body.priceAdjustmentPercent as string | number);
    } catch {
      return jsonError(request, env, 400, "priceAdjustmentPercent must be a decimal number.", "invalid_policy");
    }
    if (adjustment.lt(Decimal.from(-100)) || adjustment.gt(Decimal.from(1000))) {
      return jsonError(request, env, 400, "priceAdjustmentPercent must be between -100 and 1000.", "invalid_policy");
    }
    adjustment = adjustment.round(3, "half_up");
  }

  let minRequestCredits: Decimal | null = null;
  if (body.minRequestCredits !== undefined && body.minRequestCredits !== null && body.minRequestCredits !== "") {
    try {
      minRequestCredits = Decimal.from(body.minRequestCredits as string | number);
    } catch {
      return jsonError(request, env, 400, "minRequestCredits must be a decimal number.", "invalid_policy");
    }
    if (minRequestCredits.isNegative() || minRequestCredits.gt(Decimal.from(1_000_000))) {
      return jsonError(request, env, 400, "minRequestCredits must be between 0 and 1000000.", "invalid_policy");
    }
    minRequestCredits = minRequestCredits.round(6, "half_up");
  }

  const notes = body.notes === null || body.notes === undefined || body.notes === "" ? null : text(body.notes);
  if (body.notes !== null && body.notes !== undefined && body.notes !== "" && !notes) {
    return jsonError(request, env, 400, "notes must be a string.", "invalid_policy");
  }

  const row = {
    provider_id: providerId,
    missing_usage_policy: missingUsagePolicy,
    price_adjustment_percent: adjustment.toFixed(3),
    min_request_credits: minRequestCredits ? minRequestCredits.toFixed(6) : null,
    notes,
    updated_at: new Date().toISOString(),
  };

  let rows: Record<string, unknown>[];
  try {
    rows = await sbJson<Record<string, unknown>[]>(env, "provider_billing_policies?on_conflict=provider_id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([row]),
    });
  } catch (error) {
    if (error instanceof SupabaseRequestError && error.code === "23503") {
      return jsonError(request, env, 400, "The provider does not exist.", "policy_unknown_provider");
    }
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }

  await logPricingAudit(env, actor, {
    scope: "billing.policy.update",
    providerId,
    message: "Provider billing policy updated.",
    metadata: { after: row },
  });
  return json(request, env, { policy: rows[0] ?? row });
}

// ---------------------------------------------------------------------------
// PATCH /api/admin/pricing/settings
// ---------------------------------------------------------------------------
export async function updateBillingSettings(
  request: Request,
  env: Env,
  actor: PricingAdminActor,
): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const validation = validateBillingSettingsInput(parsed.value);
  if (!validation.ok) {
    return jsonError(request, env, 400, validation.errors.join(" "), "invalid_billing_settings");
  }
  const patch = billingSettingsInputToPatch(validation.value);
  if (Object.keys(patch).length === 0) {
    return jsonError(request, env, 400, "No billing setting was provided.", "invalid_billing_settings");
  }

  let before: Record<string, unknown> | undefined;
  let rows: Record<string, unknown>[];
  try {
    const existing = await sbJson<Record<string, unknown>[]>(env, "app_settings?select=*&limit=1");
    before = existing[0];
    rows = await sbJson<Record<string, unknown>[]>(env, "app_settings?id=eq.true", {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
    });
  } catch (error) {
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }
  if (!rows[0]) return jsonError(request, env, 404, "The settings row does not exist.", "settings_missing");

  const settings = parseBillingSettings(rows[0]);
  await logPricingAudit(env, actor, {
    scope: "billing.settings.update",
    message: "Credit conversion / margin settings updated.",
    metadata: {
      before: before
        ? {
            creditsPerUsd: before.credits_per_usd ?? null,
            marginPercent: before.billing_margin_percent ?? null,
            creditQuantum: before.billing_credit_quantum ?? null,
            minRequestCredits: before.billing_min_request_credits ?? null,
            missingUsagePolicy: before.billing_missing_usage_policy ?? null,
            estimateCharsPerToken: before.billing_estimate_chars_per_token ?? null,
          }
        : null,
      after: {
        creditsPerUsd: settings.creditsPerUsd.toFixed(6),
        marginPercent: settings.marginPercent.toFixed(3),
        creditQuantum: settings.creditQuantum.toFixed(6),
        minRequestCredits: settings.minRequestCredits.toFixed(6),
        missingUsagePolicy: settings.missingUsagePolicy,
        estimateCharsPerToken: settings.estimateCharsPerToken.toFixed(2),
      },
    },
  });
  return json(request, env, {
    settings: {
      creditsPerUsd: settings.creditsPerUsd.toFixed(6),
      marginPercent: settings.marginPercent.toFixed(3),
      creditQuantum: settings.creditQuantum.toFixed(6),
      minRequestCredits: settings.minRequestCredits.toFixed(6),
      missingUsagePolicy: settings.missingUsagePolicy,
      estimateCharsPerToken: settings.estimateCharsPerToken.toFixed(2),
    },
  });
}

// ---------------------------------------------------------------------------
// GET /api/admin/pricing/usage
// ---------------------------------------------------------------------------
interface BillingUsageRow {
  id: string;
  user_id: string;
  provider_id: string | null;
  provider_name: string | null;
  model_id: string | null;
  model_name: string | null;
  upstream_model_id: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  reasoning_tokens: number | null;
  cache_write_tokens: number | null;
  cost_usd: string | number | null;
  provider_reported_cost_usd: string | number | null;
  estimated_cost_usd: string | number | null;
  estimated_credits: string | number | null;
  credits_charged: string | number | null;
  credits_per_usd: string | number | null;
  margin_percent: string | number | null;
  price_adjustment_percent: string | number | null;
  credit_multiplier: string | number | null;
  usage_source: string | null;
  settlement_status: string | null;
  billing_flags: unknown;
  status: string | null;
  latency_ms: number | null;
  created_at: string;
}

const USAGE_COLUMNS = [
  "id",
  "user_id",
  "provider_id",
  "provider_name",
  "model_id",
  "model_name",
  "upstream_model_id",
  "prompt_tokens",
  "completion_tokens",
  "cached_tokens",
  "reasoning_tokens",
  "cache_write_tokens",
  "cost_usd",
  "provider_reported_cost_usd",
  "estimated_cost_usd",
  "estimated_credits",
  "credits_charged",
  "credits_per_usd",
  "margin_percent",
  "price_adjustment_percent",
  "credit_multiplier",
  "usage_source",
  "settlement_status",
  "billing_flags",
  "status",
  "latency_ms",
  "created_at",
].join(",");

function sumDecimals(values: (Decimal | null)[]): Decimal {
  return Decimal.sum(values.filter((value): value is Decimal => value !== null));
}

export async function pricingUsage(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days") ?? 30) || 30));
  const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit") ?? 200) || 200));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const settlement = text(url.searchParams.get("settlement"));
  const usageSource = text(url.searchParams.get("usageSource"));
  const providerId = text(url.searchParams.get("providerId"));
  const userId = text(url.searchParams.get("userId"));

  let query = `usage_events?select=${USAGE_COLUMNS}&created_at=gte.${encodeURIComponent(since)}&order=created_at.desc&limit=${limit}`;
  if (settlement) query += `&settlement_status=${eq(settlement)}`;
  if (usageSource) query += `&usage_source=${eq(usageSource)}`;
  if (providerId && UUID_RE.test(providerId)) query += `&provider_id=${eq(providerId)}`;
  if (userId && UUID_RE.test(userId)) query += `&user_id=${eq(userId)}`;

  let rows: BillingUsageRow[];
  try {
    rows = await sbJson<BillingUsageRow[]>(env, query);
  } catch (error) {
    if (isMissingRegistry(error)) return registryMissing(request, env);
    throw error;
  }

  const events = rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    providerId: row.provider_id,
    providerName: row.provider_name,
    modelId: row.model_id,
    modelName: row.model_name,
    upstreamModelId: row.upstream_model_id,
    promptTokens: Number(row.prompt_tokens ?? 0),
    completionTokens: Number(row.completion_tokens ?? 0),
    cachedTokens: Number(row.cached_tokens ?? 0),
    reasoningTokens: Number(row.reasoning_tokens ?? 0),
    cacheWriteTokens: Number(row.cache_write_tokens ?? 0),
    costUsd: decimalText(row.cost_usd, 12),
    providerReportedCostUsd: decimalText(row.provider_reported_cost_usd, 12),
    estimatedCostUsd: decimalText(row.estimated_cost_usd, 12),
    estimatedCredits: decimalText(row.estimated_credits, 6),
    creditsCharged: decimalText(row.credits_charged, 6) ?? "0.000000",
    creditsPerUsd: decimalText(row.credits_per_usd, 6),
    marginPercent: decimalText(row.margin_percent, 3),
    priceAdjustmentPercent: decimalText(row.price_adjustment_percent, 3),
    creditMultiplier: decimalText(row.credit_multiplier, 3),
    usageSource: row.usage_source,
    settlementStatus: row.settlement_status,
    billingFlags: Array.isArray(row.billing_flags) ? row.billing_flags : [],
    status: row.status,
    latencyMs: row.latency_ms,
    createdAt: row.created_at,
  }));

  const byModel = new Map<
    string,
    { model: string; requests: number; costUsd: Decimal; credits: Decimal; estimatedCredits: Decimal; uncertain: number }
  >();
  for (const row of rows) {
    const key = row.upstream_model_id ?? row.model_name ?? "unknown";
    const entry = byModel.get(key) ?? {
      model: key,
      requests: 0,
      costUsd: Decimal.zero(),
      credits: Decimal.zero(),
      estimatedCredits: Decimal.zero(),
      uncertain: 0,
    };
    entry.requests += 1;
    entry.costUsd = entry.costUsd.add(Decimal.fromDb(row.cost_usd) ?? Decimal.zero());
    entry.credits = entry.credits.add(Decimal.fromDb(row.credits_charged) ?? Decimal.zero());
    entry.estimatedCredits = entry.estimatedCredits.add(Decimal.fromDb(row.estimated_credits) ?? Decimal.zero());
    if (row.settlement_status === "uncertain") entry.uncertain += 1;
    byModel.set(key, entry);
  }

  return json(request, env, {
    days,
    limit,
    // Totals and byModel describe the returned page; `truncated` says the page
    // is not the whole window.
    truncated: rows.length >= limit,
    totals: {
      requests: rows.length,
      costUsd: sumDecimals(rows.map((row) => Decimal.fromDb(row.cost_usd))).toFixed(12),
      estimatedCostUsd: sumDecimals(rows.map((row) => Decimal.fromDb(row.estimated_cost_usd))).toFixed(12),
      credits: sumDecimals(rows.map((row) => Decimal.fromDb(row.credits_charged))).toFixed(6),
      estimatedCredits: sumDecimals(rows.map((row) => Decimal.fromDb(row.estimated_credits))).toFixed(6),
      actual: rows.filter((row) => row.usage_source === "actual").length,
      partial: rows.filter((row) => row.usage_source === "partial").length,
      estimated: rows.filter((row) => row.usage_source === "estimated").length,
      uncertain: rows.filter((row) => row.settlement_status === "uncertain").length,
    },
    byModel: [...byModel.values()]
      .sort((a, b) => b.credits.cmp(a.credits))
      .slice(0, 25)
      .map((entry) => ({
        model: entry.model,
        requests: entry.requests,
        costUsd: entry.costUsd.toFixed(12),
        credits: entry.credits.toFixed(6),
        estimatedCredits: entry.estimatedCredits.toFixed(6),
        uncertain: entry.uncertain,
      })),
    events,
  });
}

/** Exposed for tests: the shape a registry row must have to be billable. */
export type { ModelPricing };
