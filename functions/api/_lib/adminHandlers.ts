/**
 * Admin API for the standalone `/admin` page.
 *
 * Two independent doors, both verified server-side on every request:
 *   1. the panel password (`ADMIN_PASSWORD`, token in `x-admin-key`), and
 *   2. a Supabase session whose role is admin (`ADMIN_EMAILS` / `profiles.role`).
 *
 * Provider keys are encrypted with the master key and never returned to the
 * browser — only counts and health.
 *
 *   POST   /api/admin/login
 *   GET    /api/admin/diagnostics
 *   GET    /api/admin/providers
 *   POST   /api/admin/providers
 *   PATCH  /api/admin/providers/:id
 *   DELETE /api/admin/providers/:id
 *   POST   /api/admin/providers/:id/keys
 *   DELETE /api/admin/providers/:id/keys/:keyId
 *   POST   /api/admin/providers/:id/test
 *   POST   /api/admin/providers/verify
 *   PATCH  /api/admin/models/:id
 *   GET    /api/admin/users
 *   PATCH  /api/admin/users/:id
 *   GET    /api/admin/usage
 *   GET    /api/admin/settings
 *   PATCH  /api/admin/settings
 *   GET    /api/admin/pricing
 *   POST   /api/admin/pricing
 *   PATCH  /api/admin/pricing/:id
 *   DELETE /api/admin/pricing/:id
 *   PATCH  /api/admin/pricing/policies/:providerId
 *   PATCH  /api/admin/pricing/settings
 *   GET    /api/admin/pricing/usage
 */

import { decryptSecret, encryptSecret } from "./crypto";
import { getSettings, requireAdmin, type AuthEnv } from "./auth";
import {
  handleAdminLogin,
  verifyAdminToken,
  type AdminAuthEnv,
} from "./adminAuth";
import { inspectProvider, type ProviderInspectResult } from "./providerInspector";
import {
  callWithRotation,
  getProvider,
  listProviderKeys,
  summarizeProvider,
  type ApiFormat,
  type ProviderRow,
  type RotationEnv,
} from "./providerKeys";
import {
  createAdminRouter,
  deleteAdminRouter,
  listAdminRouters,
  syncAdminProviderRouters,
  updateAdminRouter,
} from "./routersHandler";
import { normalizeModelMultiplier, resolveModelWeight, roundCredits } from "./credits";
import { authHeadersFor } from "./upstream";
import {
  broadcastCatalogChange,
  eq,
  sbJson,
  serviceKeyKind,
  supabaseConfigured,
  SupabaseRequestError,
} from "./supabase";
import { validateProviderBaseUrl, normalizeProviderBaseUrl, type ProviderFormat } from "./urlGuard";
import { apiHeaders, clientIp, jsonError, readJsonBody, rejectedOrigin } from "../security";
import { checkRateLimit } from "./rateLimit";
import { runInBackground, type HandlerContext } from "./background";
import { sanitizeExtraHeaders } from "./extraHeaders";
import {
  createPricing,
  deletePricing,
  listPricing,
  pricingUsage,
  updateBillingSettings,
  updatePricing,
  upsertProviderPolicy,
} from "./adminPricing";

export type AdminEnv = AuthEnv &
  AdminAuthEnv &
  RotationEnv & {
    MASTER_ENCRYPTION_KEY?: string;
  };

/** True when PostgREST reports a missing column (pre-0011 schema cache). */
function mentionsMissingPoolColumn(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /is_public_selectable|is_active_for_router|last_health_|admin_audit_logs|schema cache|PGRST20[34]/i.test(text);
}

/** Who performed an admin action. Derived from the session, never from the body. */
interface AdminActor {
  mode: "session" | "password";
  id: string | null;
  email: string | null;
}

const AUDIT_SECRET_KEY_RE = /key|secret|token|password|cipher|authorization|credential/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** What Postgres accepts as a `uuid` literal (any 8-4-4-4-12 hex string). */
const PG_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Request bodies can carry provider API keys, so only a redacted, bounded
 * summary is ever written to the audit trail.
 */
function sanitizeForAudit(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[truncated]";
  if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 200)}…` : value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => sanitizeForAudit(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      out[key] = AUDIT_SECRET_KEY_RE.test(key) ? "[redacted]" : sanitizeForAudit(item, depth + 1);
    }
    return out;
  }
  return null;
}

/**
 * A stable, low-cardinality name for an admin action (no ids, so rows group by
 * scope): `admin.providers.create`, `admin.providers.keys.add`,
 * `admin.credits.adjust`, `admin.users.update`, and so on.
 */
function adminAuditScope(method: string, parts: string[]): string {
  const [first, id, third, fourth] = parts;
  if (first === "providers" && (id === "verify" || id === "test")) return `admin.providers.${id}`;
  if (first === "providers" && third === "models" && fourth === "bulk") return "admin.providers.models.bulk";
  if (first === "credits" && id) return `admin.credits.${id}`;
  if (first === "settings") return "admin.settings.write";
  const verb =
    method === "POST" ? "create" : method === "PATCH" || method === "PUT" ? "update" : method === "DELETE" ? "delete" : method.toLowerCase();
  if (first === "providers" && third === "keys") return `admin.providers.keys.${fourth ? "remove" : "add"}`;
  return `admin.${first ?? "root"}.${verb}`.slice(0, 120);
}

/**
 * One audit row for every mutating admin request: who, what, the outcome, and a
 * redacted summary of the body. Written in the background so it never delays or
 * fails the response.
 */
async function writeAdminRequestAudit(
  env: AdminEnv,
  actor: AdminActor,
  method: string,
  parts: string[],
  status: number,
  rawBody: string,
): Promise<void> {
  let parsed: unknown = null;
  if (rawBody && rawBody.length <= 200_000) {
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      parsed = null;
    }
  }
  const route = parts.join("/");
  await logAdminAudit(env, {
    scope: adminAuditScope(method, parts),
    level: status >= 500 ? "error" : status >= 400 ? "warn" : "info",
    providerId: parts[0] === "providers" && parts[1] && UUID_RE.test(parts[1]) ? parts[1] : null,
    userId: parts[0] === "users" && parts[1] && UUID_RE.test(parts[1]) ? parts[1] : null,
    message: `${method} /api/admin/${route} -> ${status}`,
    metadata: {
      actor: { mode: actor.mode, id: actor.id, email: actor.email },
      status,
      body: sanitizeForAudit(parsed),
    },
  });
}

/** Best-effort admin audit trail; never throws. */
async function logAdminAudit(
  env: AdminEnv,
  entry: {
    scope: string;
    level?: "info" | "warn" | "error";
    providerId?: string | null;
    userId?: string | null;
    message: string;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await sbJson(env, "admin_audit_logs", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify([
        {
          scope: entry.scope,
          level: entry.level ?? "warn",
          provider_id: entry.providerId ?? null,
          router_id: null,
          user_id: entry.userId ?? null,
          message: entry.message.slice(0, 500),
          metadata: entry.metadata ?? {},
        },
      ]),
    });
  } catch {
    // Table arrives with migration 0011; stay silent pre-migration.
  }
}

type PoolHealth = "online" | "degraded" | "offline";

/** Map a live inspection probe onto the 🟢/🟡/🔴 badge the admin panel shows. */
export function healthFromInspection(result: ProviderInspectResult): { status: PoolHealth; latencyMs: number | null } {
  const keyHealth = result.keyHealth;
  const latency =
    (typeof keyHealth.latencyMs === "number" ? keyHealth.latencyMs : null) ??
    (typeof result.summary.chatLatencyMs === "number" ? result.summary.chatLatencyMs : null) ??
    (typeof result.summary.modelsLatencyMs === "number" ? result.summary.modelsLatencyMs : null);
  const chatOk = keyHealth.ok || keyHealth.status === "healthy" || keyHealth.status === "free_only";
  if (!chatOk) return { status: "offline", latencyMs: latency };
  if (keyHealth.status === "rate_limited") return { status: "degraded", latencyMs: latency };
  if (latency !== null && latency > 2_000) return { status: "degraded", latencyMs: latency }; // slow upstream
  return { status: "online", latencyMs: latency };
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, max = 500): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function bool(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function intOrNull(value: unknown, max = 1_000_000_000): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(max, Math.floor(value)));
}

function inList(ids: readonly string[]): string {
  return `in.(${ids.map((id) => `"${id.replace(/"/g, "")}"`).join(",")})`;
}

function one<T>(value: T | T[] | null | undefined): T | null {
  if (Array.isArray(value)) return (value[0] as T | undefined) ?? null;
  return (value as T | null | undefined) ?? null;
}

function json(request: Request, env: AdminEnv, data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: apiHeaders(request, env, { "Content-Type": "application/json; charset=utf-8" }),
  });
}

interface CatalogRow {
  id: string;
  provider_id: string;
  upstream_id: string;
  display_name: string;
  context_window: number | null;
  capabilities: string[] | null;
  tier: string | null;
  pricing?: "free" | "paid" | "unknown" | null;
  enabled: boolean;
  upstream_verified: boolean;
  site_paid?: boolean;
  created_at: string;
  updated_at: string;
}

const MAX_DISCOVERED_MODELS = 500;

/* -------------------------------------------------------------------------- */
/* Providers                                                                  */
/* -------------------------------------------------------------------------- */

async function listProviders(request: Request, env: AdminEnv): Promise<Response> {
  const [providers, catalogStats] = await Promise.all([
    sbJson<ProviderRow[]>(env, "providers?select=*&order=created_at.asc"),
    sbJson<
      Array<{
        provider_id: string;
        pricing?: string | null;
        tier: string | null;
        site_paid?: boolean;
        upstream_verified: boolean;
      }>
    >(
      env,
      "catalog_models?select=provider_id,pricing,tier,site_paid,upstream_verified&limit=5000",
    ).catch(() => []),
  ]);

  const counts = new Map<string, { total: number; free: number }>();
  for (const row of catalogStats) {
    const entry = counts.get(row.provider_id) ?? { total: 0, free: 0 };
    entry.total += 1;
    const pricing = row.site_paid
      ? "paid"
      : row.pricing === "free" || row.pricing === "paid" || row.pricing === "unknown"
        ? row.pricing
        : row.tier === "free"
          ? "free"
          : "unknown";
    if (row.upstream_verified && !row.site_paid && pricing === "free") {
      entry.free += 1;
    }
    counts.set(row.provider_id, entry);
  }

  const summaries = await Promise.all(
    providers.map(async (provider) => {
      const stat = counts.get(provider.id) ?? { total: 0, free: 0 };
      try {
        const keys = await listProviderKeys(env, provider.id);
        return { ...summarizeProvider(provider, keys), freeModelCount: stat.free, totalModelCount: stat.total };
      } catch {
        return { ...summarizeProvider(provider, []), freeModelCount: stat.free, totalModelCount: stat.total };
      }
    }),
  );
  return json(request, env, { providers: summaries });
}

async function createProvider(request: Request, env: AdminEnv): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;

  const name = str(body.name, 80).trim();
  if (!name) return jsonError(request, env, 400, "Enter a display name.");
  const format = str(body.apiFormat, 20) || "openai";
  if (!["openai", "anthropic", "gemini", "custom"].includes(format)) {
    return jsonError(request, env, 400, "Unsupported API format.");
  }
  const baseCheck = validateProviderBaseUrl(str(body.baseUrl, 500), format as ProviderFormat);
  if (!baseCheck.ok) return jsonError(request, env, 400, baseCheck.message);

  const authHeader =
    str(body.authHeader, 80).trim() ||
    (format === "anthropic" ? "x-api-key" : format === "gemini" ? "x-goog-api-key" : "Authorization");
  const authPrefix =
    body.authPrefix === undefined || body.authPrefix === null
      ? format === "anthropic" || format === "gemini"
        ? ""
        : "Bearer "
      : str(body.authPrefix, 40);

  const rawKeys = Array.isArray(body.keys)
    ? body.keys.map((entry) => (typeof entry === "string" ? entry.trim() : isObject(entry) ? str(entry.key, 500).trim() : ""))
    : [];
  const labels = Array.isArray(body.keys)
    ? body.keys.map((entry) => (isObject(entry) ? str(entry.label, 60) : ""))
    : [];
  const keys = rawKeys.filter(Boolean).slice(0, 50);

  // Check the encryption material *before* inserting the provider row. Otherwise
  // the insert succeeds, key storage throws, and the panel is left with an
  // orphan provider that can never be used (and retries create duplicates).
  if (keys.length > 0 && !(env.MASTER_ENCRYPTION_KEY ?? "").trim()) {
    return jsonError(request, env, 503, "The server is missing MASTER_ENCRYPTION_KEY.");
  }

  const requestedPublic = bool(body.isPublicSelectable);
  const requestedRouter = bool(body.isActiveForRouter);
  const legacyEnabled = bool(body.enabled);
  const poolRow = {
    name,
    base_url: baseCheck.url.toString().replace(/\/+$/, ""),
    api_format: format,
    auth_header: authHeader,
    auth_prefix: authPrefix,
    extra_headers: sanitizeExtraHeaders(body.extraHeaders),
    icon: str(body.icon, 60) || null,
    color: str(body.color, 20) || null,
    notes: str(body.notes, 500) || null,
    enabled: requestedPublic ?? legacyEnabled ?? true,
    is_public_selectable: requestedPublic ?? legacyEnabled ?? true,
    is_active_for_router: requestedRouter ?? true,
  };
  let rows: ProviderRow[] = [];
  try {
    rows = await sbJson<ProviderRow[]>(env, "providers", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify([poolRow]),
    });
  } catch (error) {
    // Pre-0011 deployments without the pool columns: fall back to the legacy shape.
    if (!mentionsMissingPoolColumn(error)) throw error;
    const { is_public_selectable: _pub, is_active_for_router: _router, ...legacyRow } = poolRow;
    rows = await sbJson<ProviderRow[]>(env, "providers", {
      method: "POST",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify([legacyRow]),
    });
  }
  const provider = rows[0];
  if (!provider) return jsonError(request, env, 500, "Could not create the provider.");

  if (keys.length > 0) {
    try {
      await insertKeys(env, provider.id, keys, labels);
    } catch {
      // Roll back the half-created provider so a retry starts clean.
      try {
        await sbJson(env, `providers?id=${eq(provider.id)}`, {
          method: "DELETE",
          headers: { Prefer: "return=minimal" },
        });
      } catch {
        // Best effort; the failure below is what the admin needs to see.
      }
      return jsonError(request, env, 500, "Could not store the provider keys; the provider was not created.");
    }
  }
  await broadcastCatalogChange(env);
  return json(request, env, { provider: summarizeProvider(provider, keys.length ? await listProviderKeys(env, provider.id) : []) }, 201);
}

async function insertKeys(env: AdminEnv, providerId: string, keys: string[], labels: string[]): Promise<void> {
  const master = (env.MASTER_ENCRYPTION_KEY ?? "").trim();
  if (!master) throw new Error("MASTER_ENCRYPTION_KEY is not configured.");
  const payload = [];
  for (let index = 0; index < keys.length; index += 1) {
    const key = keys[index] ?? "";
    if (!key) continue;
    payload.push({
      provider_id: providerId,
      ciphertext: await encryptSecret(master, key),
      label: labels[index]?.trim() || null,
      enabled: true,
    });
  }
  if (payload.length === 0) return;
  await sbJson(env, "provider_keys", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(payload),
  });
}

async function updateProvider(request: Request, env: AdminEnv, id: string): Promise<Response> {
  const existing = await getProvider(env, id);
  if (!existing) return jsonError(request, env, 404, "Provider not found.");
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.name === "string") {
    const name = str(body.name, 80).trim();
    if (!name) return jsonError(request, env, 400, "Enter a display name.");
    patch.name = name;
  }
  if (typeof body.baseUrl === "string") {
    const format = (typeof body.apiFormat === "string" ? body.apiFormat : existing.api_format) as ProviderFormat;
    const check = validateProviderBaseUrl(body.baseUrl, format);
    if (!check.ok) return jsonError(request, env, 400, check.message);
    patch.base_url = check.url.toString().replace(/\/+$/, "");
  }
  if (typeof body.apiFormat === "string" && ["openai", "anthropic", "gemini", "custom"].includes(body.apiFormat)) {
    patch.api_format = body.apiFormat;
  }
  if (typeof body.authHeader === "string") patch.auth_header = str(body.authHeader, 80).trim();
  if (typeof body.authPrefix === "string") patch.auth_prefix = str(body.authPrefix, 40);
  if (isObject(body.extraHeaders)) patch.extra_headers = sanitizeExtraHeaders(body.extraHeaders);
  if (typeof body.icon === "string") patch.icon = str(body.icon, 60) || null;
  if (typeof body.color === "string") patch.color = str(body.color, 20) || null;
  if (typeof body.notes === "string") patch.notes = str(body.notes, 500) || null;
  const enabled = bool(body.enabled);
  if (enabled !== undefined) {
    patch.enabled = enabled;
    patch.is_public_selectable = enabled; // keep legacy flag mirrored
  }
  const isPublicSelectable = bool(body.isPublicSelectable) ?? bool((body as Record<string, unknown>).isPublic);
  if (isPublicSelectable !== undefined) {
    patch.is_public_selectable = isPublicSelectable;
    patch.enabled = isPublicSelectable; // every legacy reader follows the same flag
  }
  const isActiveForRouter = bool(body.isActiveForRouter);
  if (isActiveForRouter !== undefined) patch.is_active_for_router = isActiveForRouter;

  let rows: ProviderRow[] = [];
  try {
    rows = await sbJson<ProviderRow[]>(env, `providers?id=${eq(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(patch),
    });
  } catch (error) {
    if (!mentionsMissingPoolColumn(error)) throw error;
    const { is_public_selectable: _pub, is_active_for_router: _router, last_health_status: _s, last_health_latency_ms: _l, last_health_checked_at: _c, ...legacyPatch } = patch as Record<string, unknown>;
    rows = await sbJson<ProviderRow[]>(env, `providers?id=${eq(id)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(legacyPatch),
    });
  }
  const provider = rows[0];
  if (!provider) return jsonError(request, env, 500, "Could not update the provider.");
  await broadcastCatalogChange(env);
  return json(request, env, { provider: summarizeProvider(provider, await listProviderKeys(env, id)) });
}

async function deleteProvider(request: Request, env: AdminEnv, id: string): Promise<Response> {
  const existing = await getProvider(env, id);
  if (!existing) return jsonError(request, env, 404, "Provider not found.");
  await sbJson(env, `providers?id=${eq(id)}`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
  await broadcastCatalogChange(env);
  return json(request, env, { deleted: true });
}

async function deleteAllProviders(request: Request, env: AdminEnv): Promise<Response> {
  await sbJson(env, "providers?id=not.is.null", {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
  await broadcastCatalogChange(env);
  return json(request, env, { deleted: true });
}

async function addKeys(request: Request, env: AdminEnv, providerId: string): Promise<Response> {
  const provider = await getProvider(env, providerId);
  if (!provider) return jsonError(request, env, 404, "Provider not found.");
  if (!(env.MASTER_ENCRYPTION_KEY ?? "").trim()) {
    return jsonError(request, env, 503, "The server is missing MASTER_ENCRYPTION_KEY.");
  }
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const raw = Array.isArray(parsed.value.keys) ? parsed.value.keys : [];
  const labels = Array.isArray(parsed.value.labels) ? parsed.value.labels : [];
  const keys = raw.map((entry) => str(entry, 500).trim()).filter(Boolean).slice(0, 50);
  if (keys.length === 0) return jsonError(request, env, 400, "Paste at least one key.");
  await insertKeys(
    env,
    providerId,
    keys,
    keys.map((_, index) => str(labels[index], 60)),
  );
  await broadcastCatalogChange(env);
  const rows = await listProviderKeys(env, providerId);
  return json(request, env, { provider: summarizeProvider(provider, rows) });
}

async function removeKey(request: Request, env: AdminEnv, providerId: string, keyId: string): Promise<Response> {
  const provider = await getProvider(env, providerId);
  if (!provider) return jsonError(request, env, 404, "Provider not found.");
  await sbJson(env, `provider_keys?id=${eq(keyId)}&provider_id=${eq(providerId)}`, {
    method: "DELETE",
    headers: { Prefer: "return=minimal" },
  });
  await broadcastCatalogChange(env);
  const rows = await listProviderKeys(env, providerId);
  return json(request, env, { provider: summarizeProvider(provider, rows) });
}

/* -------------------------------------------------------------------------- */
/* Pre-save live verification (POST /api/admin/providers/verify)              */
/* -------------------------------------------------------------------------- */

/**
 * Ultra-light live check the admin panel runs BEFORE persisting a provider:
 * a 1-token probe against the provider with the would-be credentials. Returns
 * 🟢/🟡/🔴 plus the upstream key-health detail; nothing is written to the
 * catalog. When `providerId` refers to an existing provider the health stamp
 * is persisted (best-effort) and an `admin_audit_logs` row is recorded.
 */
const VERIFY_LIMIT = 20;
const VERIFY_WINDOW_MS = 60_000;

async function verifyProvider(request: Request, env: AdminEnv, ctx: HandlerContext = {}): Promise<Response> {
  // Verification makes the server perform outbound requests with a caller-
  // supplied URL and key, so it is the most abusable admin endpoint. Cap it per
  // IP independently of the login limit (an already-authenticated panel could
  // otherwise be driven into scanning or hammering upstreams for free).
  const limit = await checkRateLimit(
    request,
    env,
    "admin-provider-verify",
    clientIp(request, env),
    VERIFY_LIMIT,
    VERIFY_WINDOW_MS,
  );
  if (!limit.ok) {
    return jsonError(request, env, 429, `Too many verification attempts. Try again in ${limit.retryAfter}s.`, "rate_limited", {
      "Retry-After": String(limit.retryAfter),
    });
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;

  const providerId = str(body.providerId, 80).trim() || null;
  const existing = providerId ? await getProvider(env, providerId) : null;
  if (providerId && !existing) return jsonError(request, env, 404, "Provider not found.");

  const format = str(body.apiFormat, 20) || existing?.api_format || "openai";
  if (!["openai", "anthropic", "gemini", "custom"].includes(format)) {
    return jsonError(request, env, 400, "Unsupported API format.");
  }
  const baseInput = str(body.baseUrl, 500).trim() || existing?.base_url || "";
  const baseCheck = validateProviderBaseUrl(baseInput, format as ProviderFormat);
  if (!baseCheck.ok) return jsonError(request, env, 400, baseCheck.message);
  const baseUrl = baseCheck.url.toString().replace(/\/+$/, "");

  const authHeader =
    str(body.authHeader, 80).trim() ||
    existing?.auth_header ||
    (format === "anthropic" ? "x-api-key" : format === "gemini" ? "x-goog-api-key" : "Authorization");
  const authPrefix =
    body.authPrefix === undefined || body.authPrefix === null
      ? existing?.auth_prefix ?? (format === "anthropic" || format === "gemini" ? "" : "Bearer ")
      : str(body.authPrefix, 40);
  // Custom headers are forwarded to the upstream provider during the probe, so
  // they pass through the same block-list as saved provider headers.
  const extraHeaders = isObject(body.extraHeaders)
    ? sanitizeExtraHeaders(body.extraHeaders)
    : sanitizeExtraHeaders(existing?.extra_headers ?? {});

  // Inline (pre-save) keys win; otherwise probe the stored keys of the provider.
  const inlineKeys = Array.isArray(body.keys)
    ? body.keys.map((entry) => str(entry, 500).trim()).filter(Boolean).slice(0, 5)
    : [];
  const plainKeys = [...inlineKeys];
  if (plainKeys.length === 0 && existing) {
    const rows = (await listProviderKeys(env, existing.id)).filter((key) => key.enabled).slice(0, 5);
    const master = (env.MASTER_ENCRYPTION_KEY ?? "").trim();
    if (master) {
      for (const row of rows) {
        try {
          plainKeys.push(await decryptSecret(master, row.ciphertext));
        } catch {
          // Skip unreadable keys; the remaining ones decide the badge.
        }
      }
    }
  }
  if (plainKeys.length === 0) {
    return jsonError(request, env, 400, "Add at least one API key to verify the connection.", "no_key");
  }

  const started = Date.now();
  let best: ProviderInspectResult | null = null;
  for (const key of plainKeys) {
    let res: ProviderInspectResult | null = null;
    try {
      res = await inspectProvider({
        baseUrl,
        apiKey: key,
        format: format as ApiFormat,
        authHeader: authHeader || undefined,
        authPrefix: authPrefix ?? undefined,
        extraHeaders: extraHeaders as Record<string, string>,
        maxModels: 20,
        verifyKeyLive: true,
      });
    } catch {
      res = null;
    }
    if (!res) continue;
    if (!best || (res.keyHealth.ok && !best.keyHealth.ok)) best = res;
    if (res.keyHealth.ok && res.models.length > 0) break;
  }

  const testedAt = new Date().toISOString();
  const keyHealth: ProviderInspectResult["keyHealth"] = best?.keyHealth ?? {
    status: "unreachable",
    ok: false,
    latencyMs: null,
    message: "The provider did not respond.",
  };
  const health = best
    ? healthFromInspection(best)
    : { status: "offline" as PoolHealth, latencyMs: Date.now() - started };

  if (existing) {
    try {
      await sbJson(env, `providers?id=${eq(existing.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          last_health_status: health.status,
          last_health_latency_ms: health.latencyMs,
          last_health_checked_at: testedAt,
        }),
      });
    } catch {
      // Pre-0011 schema without the health columns — badge just won't persist.
    }
    runInBackground(ctx, logAdminAudit(env, {
      scope: "provider.verify",
      level: health.status === "offline" ? "error" : health.status === "degraded" ? "warn" : "info",
      providerId: existing.id,
      message: keyHealth.message || "Provider verification finished.",
      metadata: {
        status: health.status,
        latencyMs: health.latencyMs,
        format,
        baseUrl,
        keyStatus: keyHealth.status,
        httpStatus: keyHealth.httpStatus ?? null,
      },
    }));
  }

  return json(request, env, {
    status: health.status,
    latencyMs: health.latencyMs,
    testedAt,
    message: keyHealth.message,
    keyHealth,
    summary: best?.summary ?? {
      totalModels: 0,
      freeCount: 0,
      paidCount: 0,
      unknownCount: 0,
      modelsLatencyMs: null,
      chatLatencyMs: null,
    },
    models: (best?.models ?? []).slice(0, 20).map((model) => ({
      id: model.id,
      displayName: model.displayName,
      tier: model.tier,
    })),
  });
}

/* -------------------------------------------------------------------------- */
/* Connection + model tests                                                  */
/* -------------------------------------------------------------------------- */

interface UpstreamModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
}

async function fetchUpstreamModels(
  env: AdminEnv,
  provider: ProviderRow,
  keys: Awaited<ReturnType<typeof listProviderKeys>>,
  ctx: HandlerContext = {},
): Promise<{ ok: true; models: UpstreamModel[] } | { ok: false; message: string }> {
  const format = provider.api_format ?? "openai";
  const base = normalizeProviderBaseUrl(provider.base_url, format);
  const url = `${base}/models`;
  const outcome = await callWithRotation(
    env,
    provider,
    keys,
    (apiKey) => Promise.resolve({
      url,
      init: {
        method: "GET",
        headers: {
          ...authHeadersFor(provider, apiKey),
          ...(format === "anthropic" ? { "anthropic-version": "2023-06-01" } : {}),
        },
      },
    }),
    (line) => console.warn(`[admin-test] ${line}`),
    { ctx },
  );
  if (!outcome.response) return { ok: false, message: outcome.failure?.message ?? "The provider did not respond." };

  const payload = await outcome.response.json().catch(() => null);
  const root = (payload ?? {}) as Json;
  const list = Array.isArray(root.data)
    ? root.data
    : Array.isArray(root.models)
      ? root.models
      : Array.isArray(payload)
        ? (payload as unknown[])
        : [];
  const models: UpstreamModel[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Json;
    const id = str(row.id, 200) || str(row.name, 200);
    if (!id) continue;
    const cleanId = format === "gemini" ? id.replace(/^models\//, "") : id;
    models.push({
      id: cleanId,
      displayName: str(row.display_name, 120) || str(row.displayName, 120) || undefined,
      contextWindow:
        typeof row.context_length === "number"
          ? row.context_length
          : typeof row.input_token_limit === "number"
            ? row.input_token_limit
            : undefined,
    });
  }
  if (models.length === 0) return { ok: false, message: "The provider returned no models." };
  return { ok: true, models };
}

async function runProviderTest(
  request: Request,
  env: AdminEnv,
  providerId: string,
  ctx: HandlerContext = {},
): Promise<Response> {
  const provider = await getProvider(env, providerId);
  if (!provider) return jsonError(request, env, 404, "Provider not found.");
  const keys = await listProviderKeys(env, providerId);
  const usable = keys.filter((key) => key.enabled);
  if (usable.length === 0) return jsonError(request, env, 400, "Add at least one key before testing.");

  const master = env.MASTER_ENCRYPTION_KEY?.trim() ?? "";
  let inspection: ProviderInspectResult | null = null;
  let healthyKeysCount = 0;

  if (master) {
    for (const keyRow of usable.slice(0, 5)) {
      let plainKey = "";
      try {
        plainKey = await decryptSecret(master, keyRow.ciphertext);
      } catch {
        continue;
      }
      const res = await inspectProvider({
        baseUrl: provider.base_url,
        apiKey: plainKey,
        format: provider.api_format ?? "openai",
        authHeader: provider.auth_header ?? undefined,
        authPrefix: provider.auth_prefix ?? undefined,
        extraHeaders: provider.extra_headers ?? {},
        maxModels: MAX_DISCOVERED_MODELS,
        verifyKeyLive: true,
      });
      if (res.keyHealth.ok) healthyKeysCount += 1;
      if (!inspection || (res.models.length > 0 && (!inspection.ok || res.keyHealth.ok))) {
        inspection = res;
      }
      // Stop early once we have a verified healthy key + full model catalog.
      if (res.keyHealth.ok && res.models.length > 0 && usable.length === 1) break;
    }
  }

  // Fallback to legacy fetchUpstreamModels if decryption wasn't possible in tests
  if (!inspection) {
    const listing = await fetchUpstreamModels(env, provider, usable, ctx);
    if (!listing.ok) return jsonError(request, env, 502, listing.message, "test_failed");
    const fallbackModels = listing.models.slice(0, MAX_DISCOVERED_MODELS).map((entry) => ({
      id: entry.id,
      displayName: entry.displayName ?? entry.id,
      contextWindow: entry.contextWindow,
      capabilities: ["text"],
      tier: "unknown" as const,
      tierSource: "unknown" as const,
    }));
    inspection = {
      ok: true,
      format: provider.api_format ?? "openai",
      baseUrl: provider.base_url,
      keyHealth: { status: "healthy", ok: true, latencyMs: null, message: "Models discovered." },
      summary: {
        totalModels: fallbackModels.length,
        freeCount: 0,
        paidCount: 0,
        unknownCount: fallbackModels.length,
        modelsLatencyMs: null,
        chatLatencyMs: null,
      },
      models: fallbackModels,
    };
  }

  if (inspection.models.length === 0) {
    const httpStatus = inspection.keyHealth.httpStatus;
    const errStatus =
      httpStatus === 401 || httpStatus === 403
        ? httpStatus
        : httpStatus === 404
          ? 404
          : httpStatus === 408 || httpStatus === 504
            ? 504
            : 502;
    const errCode =
      httpStatus === 401 || httpStatus === 403
        ? "auth_failed"
        : httpStatus === 404
          ? "not_found"
          : httpStatus === 408 || httpStatus === 504
            ? "timeout"
            : "test_failed";
    return jsonError(
      request,
      env,
      errStatus,
      inspection.keyHealth.message || inspection.error || "The provider did not respond.",
      errCode,
    );
  }

  const discovered = inspection.models.slice(0, MAX_DISCOVERED_MODELS);

  let existing: CatalogRow[] = [];
  try {
    existing = await sbJson<CatalogRow[]>(
      env,
      `catalog_models?select=*&provider_id=${eq(providerId)}&limit=1000`,
    );
  } catch {
    existing = [];
  }
  const previous = new Map(existing.map((row) => [row.upstream_id, row]));

  const rows = discovered.map((entry) => {
    const old = previous.get(entry.id);
    // Strict pricing classification: NEVER guess "free" when provider metadata
    // or official pricing policy returned "unknown".
    const detectedPricing: "free" | "paid" | "unknown" =
      entry.tier === "free" || entry.tier === "paid" || entry.tier === "unknown"
        ? entry.tier
        : "unknown";
    const effectivePricing: "free" | "paid" | "unknown" = old?.site_paid ? "paid" : detectedPricing;
    return {
      provider_id: providerId,
      upstream_id: entry.id,
      // Preserve an admin's custom display name across re-tests instead of
      // silently overwriting it with the upstream model ID.
      display_name: old?.display_name || entry.displayName || entry.id,
      context_window: entry.contextWindow ?? old?.context_window ?? null,
      capabilities: entry.capabilities.length > 0 ? entry.capabilities : ["text"],
      tier: effectivePricing,
      pricing: effectivePricing,
      enabled: old ? old.enabled : true,
      site_paid: old?.site_paid ?? false,
      upstream_verified: true,
    };
  });

  if (rows.length > 0) {
    let saved = false;
    let saveError = "";
    try {
      await sbJson(env, "catalog_models?on_conflict=provider_id,upstream_id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows),
      });
      saved = true;
    } catch (err1) {
      saveError = err1 instanceof Error ? err1.message : "Database write failed.";
      // Fallback 1: deployments before 0006_free_model_routers.sql (no `pricing` column)
      try {
        const legacyRows = rows.map(({ pricing: _p, ...rest }) => rest);
        await sbJson(env, "catalog_models?on_conflict=provider_id,upstream_id", {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(legacyRows),
        });
        saved = true;
      } catch (err2) {
        saveError = err2 instanceof Error ? err2.message : saveError;
        // Fallback 2: deployments before 0002_model_visibility.sql (no `site_paid` or `pricing`)
        try {
          const minimalRows = rows.map(({ pricing: _p, site_paid: _s, ...rest }) => rest);
          await sbJson(env, "catalog_models?on_conflict=provider_id,upstream_id", {
            method: "POST",
            headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
            body: JSON.stringify(minimalRows),
          });
          saved = true;
        } catch (err3) {
          saveError = err3 instanceof Error ? err3.message : saveError;
        }
      }
    }
    if (!saved) {
      return jsonError(
        request,
        env,
        500,
        `Discovered ${rows.length} model(s), but failed to save them to the database: ${saveError}`,
        "catalog_save_failed",
      );
    }
    await syncAdminProviderRouters(env, providerId);
    await broadcastCatalogChange(env);
  }

  const catalog = await sbJson<CatalogRow[]>(
    env,
    `catalog_models?select=*&provider_id=${eq(providerId)}&order=display_name.asc`,
  );
  return json(request, env, {
    tested: discovered.length,
    healthy: inspection.keyHealth.ok ? discovered.length : 0,
    healthyKeys: healthyKeysCount,
    totalKeys: usable.length,
    keyHealth: inspection.keyHealth,
    summary: inspection.summary,
    results: discovered.map((entry) => ({
      id: entry.id,
      ok: inspection!.keyHealth.ok,
      tier: entry.tier,
      pricing: entry.tier,
      tierSource: entry.tierSource,
    })),
    models: catalog.map(normalizeCatalogRow),
  });
}

function normalizeCatalogRow(row: CatalogRow): CatalogRow & { paid: boolean; pricing: "free" | "paid" | "unknown" } {
  const pricing: "free" | "paid" | "unknown" = row.site_paid
    ? "paid"
    : row.pricing === "free" || row.pricing === "paid" || row.pricing === "unknown"
      ? row.pricing
      : row.tier === "free" || row.tier === "paid"
        ? row.tier
        : "unknown";
  return {
    ...row,
    pricing,
    paid: Boolean(row.site_paid || pricing === "paid"),
  };
}

async function bulkUpdateProviderModels(
  request: Request,
  env: AdminEnv,
  providerId: string,
): Promise<Response> {
  const provider = await getProvider(env, providerId);
  if (!provider) return jsonError(request, env, 404, "Provider not found.");
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const action = str(parsed.value.action, 30);
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (action === "show_all") patch.enabled = true;
  else if (action === "hide_all") patch.enabled = false;
  else if (action === "free_all") {
    patch.site_paid = false;
    patch.tier = "free";
    patch.pricing = "free";
  } else if (action === "paid_all") {
    patch.site_paid = true;
    patch.tier = "paid";
    patch.pricing = "paid";
  } else {
    return jsonError(request, env, 400, "Unsupported bulk action.");
  }

  try {
    await sbJson(env, `catalog_models?provider_id=${eq(providerId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(patch),
    });
  } catch {
    // Fallback for older schemas without site_paid or pricing
    const { site_paid: _ignored, pricing: _p, ...fallbackPatch } = patch;
    await sbJson(env, `catalog_models?provider_id=${eq(providerId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify(fallbackPatch),
    });
  }
  await syncAdminProviderRouters(env, providerId);
  await broadcastCatalogChange(env);
  const catalog = await sbJson<CatalogRow[]>(
    env,
    `catalog_models?select=*&provider_id=${eq(providerId)}&order=display_name.asc`,
  );
  return json(request, env, { models: catalog.map(normalizeCatalogRow) });
}

async function updateModel(request: Request, env: AdminEnv, modelId: string): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.displayName === "string") {
    const displayName = str(body.displayName, 120).trim();
    if (!displayName) return jsonError(request, env, 400, "Enter a display name.");
    patch.display_name = displayName;
  }
  const enabled = bool(body.enabled);
  if (enabled !== undefined) patch.enabled = enabled;
  const paid = bool(body.paid);
  if (paid !== undefined) {
    patch.site_paid = paid;
    patch.tier = paid ? "paid" : "free";
    patch.pricing = paid ? "paid" : "free";
  }
  if (body.pricing === "free" || body.pricing === "paid" || body.pricing === "unknown") {
    patch.pricing = body.pricing;
    patch.tier = body.pricing;
    patch.site_paid = body.pricing === "paid";
  }
  const rawWeight = body.modelWeight ?? body.model_weight;
  if (rawWeight !== undefined && rawWeight !== null && rawWeight !== "") {
    // The credit multiplier is admin-editable but bounded: 0.05x .. 20x.
    // Out-of-range input is REJECTED (not silently clamped) so the admin sees
    // exactly what was refused; normalizeModelMultiplier is the clamp used when
    // READING a stored value.
    const parsedWeight = typeof rawWeight === "string" ? Number(rawWeight) : rawWeight;
    const normalized =
      typeof parsedWeight === "number" && Number.isFinite(parsedWeight) && parsedWeight >= 0.05 && parsedWeight <= 20
        ? normalizeModelMultiplier(parsedWeight)
        : null;
    if (normalized === null) {
      return jsonError(
        request,
        env,
        400,
        "The credit multiplier must be a number between 0.05 and 20.",
        "invalid_model_weight",
      );
    }
    patch.model_weight = normalized;
  }

  let rows: CatalogRow[];
  try {
    rows = await sbJson<CatalogRow[]>(env, `catalog_models?id=${eq(modelId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(patch),
    });
  } catch {
    const { site_paid: _ignored, pricing: _p, model_weight: _w, ...fallbackPatch } = patch;
    rows = await sbJson<CatalogRow[]>(env, `catalog_models?id=${eq(modelId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify(fallbackPatch),
    });
  }
  if (!rows[0]) return jsonError(request, env, 404, "Model not found.");
  await syncAdminProviderRouters(env, rows[0].provider_id);
  await broadcastCatalogChange(env);
  return json(request, env, { model: normalizeCatalogRow(rows[0]) });
}

/* -------------------------------------------------------------------------- */
/* Users                                                                      */
/* -------------------------------------------------------------------------- */

interface UsageSummaryRow {
  user_id: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  requests: number | null;
}

interface UserModelUsageEvent {
  user_id: string;
  provider_id?: string | null;
  model_name: string | null;
  provider_name: string | null;
  billing_source?: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  created_at: string;
}

export interface AdminUserModelUsage {
  model: string;
  provider: string;
  source: "admin" | "default";
  messages: number;
  tokens: number;
  lastUsedAt: string;
}

const ONLINE_WINDOW_MS = 5 * 60_000;

async function listUsers(request: Request, env: AdminEnv): Promise<Response> {
  const [profiles, summaries, events, adminProviders] = await Promise.all([
    sbJson<Record<string, unknown>[]>(env, "profiles?select=*&order=created_at.desc&limit=1000"),
    sbJson<UsageSummaryRow[]>(env, "user_usage_summary?select=*").catch(() => [] as UsageSummaryRow[]),
    sbJson<UserModelUsageEvent[]>(
      env,
      "usage_events?select=user_id,provider_id,model_name,provider_name,prompt_tokens,completion_tokens,created_at&order=created_at.desc&limit=50000",
    ).catch(() => [] as UserModelUsageEvent[]),
    sbJson<{ id: string; name: string }[]>(env, "providers?select=id,name").catch(
      () => [] as { id: string; name: string }[],
    ),
  ]);

  const adminProviderIds = new Set(adminProviders.map((p) => p.id));
  const byUser = new Map(summaries.map((row) => [row.user_id, row]));
  const modelsByUser = new Map<string, Map<string, AdminUserModelUsage>>();
  const countByUser = new Map<string, { messages: number; tokens: number; latestAt: string }>();

  for (const ev of events) {
    const uid = String(ev.user_id ?? "");
    if (!uid) continue;
    const tokens = Number(ev.prompt_tokens ?? 0) + Number(ev.completion_tokens ?? 0);
    const modelName = (ev.model_name ?? "").trim() || "Unknown model";
    const providerName = (ev.provider_name ?? "").trim() || "OpenHarnex";
    const isAdminProvider = Boolean(ev.provider_id && adminProviderIds.has(ev.provider_id));
    const source: "admin" | "default" = isAdminProvider ? "admin" : "default";

    const totals = countByUser.get(uid) ?? { messages: 0, tokens: 0, latestAt: "" };
    totals.messages += 1;
    totals.tokens += tokens;
    if (ev.created_at && ev.created_at > totals.latestAt) totals.latestAt = ev.created_at;
    countByUser.set(uid, totals);

    let modelMap = modelsByUser.get(uid);
    if (!modelMap) {
      modelMap = new Map<string, AdminUserModelUsage>();
      modelsByUser.set(uid, modelMap);
    }
    const key = `${source}::${modelName}`;
    const existing = modelMap.get(key) ?? {
      model: modelName,
      provider: providerName,
      source,
      messages: 0,
      tokens: 0,
      lastUsedAt: ev.created_at,
    };
    existing.messages += 1;
    existing.tokens += tokens;
    if (ev.created_at && ev.created_at > existing.lastUsedAt) existing.lastUsedAt = ev.created_at;
    modelMap.set(key, existing);
  }

  const now = Date.now();
  const data = profiles.map((profile) => {
    const id = String(profile.id);
    const usage = byUser.get(id);
    const evCount = countByUser.get(id);
    const input = Number(usage?.prompt_tokens ?? 0);
    const output = Number(usage?.completion_tokens ?? 0);
    const totalTokens = Math.max(input + output, evCount?.tokens ?? 0);
    const requests = Math.max(Number(usage?.requests ?? 0), evCount?.messages ?? 0);

    const rawLastSeen = typeof profile.last_seen_at === "string" ? profile.last_seen_at : "";
    const effectiveLastSeen =
      evCount?.latestAt && (!rawLastSeen || evCount.latestAt > rawLastSeen)
        ? evCount.latestAt
        : rawLastSeen;
    const lastSeenMs = effectiveLastSeen ? Date.parse(effectiveLastSeen) : Number.NaN;
    const online = Number.isFinite(lastSeenMs) && now - lastSeenMs <= ONLINE_WINDOW_MS;
    const offlineDays = Number.isFinite(lastSeenMs)
      ? Math.max(0, Math.floor((now - lastSeenMs) / 86_400_000))
      : null;

    const modelsUsed = [...(modelsByUser.get(id)?.values() ?? [])].sort(
      (a, b) => b.messages - a.messages || b.tokens - a.tokens,
    );

    return {
      ...profile,
      last_seen_at: effectiveLastSeen || rawLastSeen,
      online,
      offlineDays,
      inputTokens: input,
      outputTokens: output,
      totalTokens,
      requests,
      messagesSent: requests,
      modelsUsed,
    };
  });
  return json(request, env, { users: data });
}

async function updateUser(request: Request, env: AdminEnv, userId: string): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;
  const patch: Record<string, unknown> = {};
  if (typeof body.status === "string") {
    if (body.status !== "active" && body.status !== "blocked") {
      return jsonError(request, env, 400, "Invalid status.");
    }
    patch.status = body.status;
  }
  if (body.displayName !== undefined) patch.display_name = str(body.displayName, 80) || null;
  const daily = intOrNull(body.dailyTokenLimit);
  if (daily !== undefined) patch.daily_token_limit = daily;
  const monthly = intOrNull(body.monthlyTokenLimit);
  if (monthly !== undefined) patch.monthly_token_limit = monthly;
  if (Object.keys(patch).length === 0) return jsonError(request, env, 400, "Nothing to update.");

  const rows = await sbJson<Record<string, unknown>[]>(env, `profiles?id=${eq(userId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify(patch),
  });
  if (!rows[0]) return jsonError(request, env, 404, "User not found.");
  return json(request, env, { user: rows[0] });
}

/* -------------------------------------------------------------------------- */
/* Usage stats                                                                */
/* -------------------------------------------------------------------------- */

interface UsageRow {
  user_id: string;
  model_name: string | null;
  provider_name: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  status: string | null;
  created_at: string;
}

async function usageStats(request: Request, env: AdminEnv): Promise<Response> {
  const days = Math.max(1, Math.min(90, Number(new URL(request.url).searchParams.get("days") ?? 30) || 30));
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const rows = await sbJson<UsageRow[]>(
    env,
    `usage_events?select=user_id,model_name,provider_name,prompt_tokens,completion_tokens,status,created_at&created_at=gte.${encodeURIComponent(
      since,
    )}&order=created_at.asc&limit=50000`,
  );

  const daily = new Map<string, { date: string; input: number; output: number }>();
  const byModel = new Map<string, { model: string; tokens: number; requests: number }>();
  const byProvider = new Map<string, { provider: string; tokens: number; requests: number }>();
  const byUser = new Map<string, { userId: string; tokens: number; requests: number }>();
  let errors = 0;

  for (const row of rows) {
    const input = Number(row.prompt_tokens ?? 0);
    const output = Number(row.completion_tokens ?? 0);
    const tokens = input + output;
    const date = row.created_at.slice(0, 10);
    const day = daily.get(date) ?? { date, input: 0, output: 0 };
    day.input += input;
    day.output += output;
    daily.set(date, day);

    const modelKey = row.model_name ?? "unknown";
    const model = byModel.get(modelKey) ?? { model: modelKey, tokens: 0, requests: 0 };
    model.tokens += tokens;
    model.requests += 1;
    byModel.set(modelKey, model);

    const providerKey = row.provider_name ?? "unknown";
    const provider = byProvider.get(providerKey) ?? { provider: providerKey, tokens: 0, requests: 0 };
    provider.tokens += tokens;
    provider.requests += 1;
    byProvider.set(providerKey, provider);

    const user = byUser.get(row.user_id) ?? { userId: row.user_id, tokens: 0, requests: 0 };
    user.tokens += tokens;
    user.requests += 1;
    byUser.set(row.user_id, user);

    if (row.status && row.status !== "ok") errors += 1;
  }

  return json(request, env, {
    days,
    totals: {
      requests: rows.length,
      tokens: rows.reduce((sum, row) => sum + Number(row.prompt_tokens ?? 0) + Number(row.completion_tokens ?? 0), 0),
      errors,
    },
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)),
    byModel: [...byModel.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
    byProvider: [...byProvider.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
    topUsers: [...byUser.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 10),
  });
}

/* -------------------------------------------------------------------------- */
/* Settings                                                                   */
/* -------------------------------------------------------------------------- */

async function readSettings(request: Request, env: AdminEnv): Promise<Response> {
  return json(request, env, { settings: await getSettings(env) });
}

async function writeSettings(request: Request, env: AdminEnv): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) return jsonError(request, env, 400, "Invalid request body.");
  const body = parsed.value;
  const patch: Record<string, unknown> = { id: true, updated_at: new Date().toISOString() };
  const signupOpen = bool(body.signupOpen);
  if (signupOpen !== undefined) patch.signup_open = signupOpen;
  const daily = intOrNull(body.defaultDailyTokenLimit);
  if (daily !== undefined) patch.default_daily_token_limit = daily;
  const monthly = intOrNull(body.defaultMonthlyTokenLimit);
  if (monthly !== undefined) patch.default_monthly_token_limit = monthly;
  const rawSignupCredits = body.defaultSignupCredits ?? body.default_signup_credits;
  if (typeof rawSignupCredits === "number" && Number.isFinite(rawSignupCredits) && rawSignupCredits >= 0) {
    patch.default_signup_credits = Math.round(rawSignupCredits * 100) / 100;
  }
  const rawMinCredits = body.minCreditsPerRequest ?? body.min_credits_per_request;
  if (typeof rawMinCredits === "number" && Number.isFinite(rawMinCredits) && rawMinCredits >= 0) {
    patch.min_credits_per_request = Math.round(rawMinCredits * 100) / 100;
  }
  const rawMaxCredits = body.maxCreditsPerRequest ?? body.max_credits_per_request;
  if (typeof rawMaxCredits === "number" && Number.isFinite(rawMaxCredits) && rawMaxCredits >= 0) {
    patch.max_credits_per_request = Math.round(rawMaxCredits * 100) / 100;
  }
  // Per-1k-token rates are 4dp: 0.0001 is a valid price, 0 is not (a free model
  // must be configured as such explicitly, never by a zeroed rate).
  const rawInputRate = body.creditInputRate ?? body.credit_input_rate;
  if (rawInputRate !== undefined && rawInputRate !== null && rawInputRate !== "") {
    const rate = Number(rawInputRate);
    if (!Number.isFinite(rate) || rate < 0.0001 || rate > 100) {
      return jsonError(request, env, 400, "The input rate must be between 0.0001 and 100 credits per 1k tokens.", "invalid_input_rate");
    }
    patch.credit_input_rate = roundCredits(rate);
  }
  const rawOutputRate = body.creditOutputRate ?? body.credit_output_rate;
  if (rawOutputRate !== undefined && rawOutputRate !== null && rawOutputRate !== "") {
    const rate = Number(rawOutputRate);
    if (!Number.isFinite(rate) || rate < 0.0001 || rate > 100) {
      return jsonError(request, env, 400, "The output rate must be between 0.0001 and 100 credits per 1k tokens.", "invalid_output_rate");
    }
    patch.credit_output_rate = roundCredits(rate);
  }

  let rows: Record<string, unknown>[];
  try {
    rows = await sbJson<Record<string, unknown>[]>(env, "app_settings?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([patch]),
    });
  } catch {
    const {
      default_signup_credits: _s,
      min_credits_per_request: _min,
      max_credits_per_request: _max,
      credit_input_rate: _ir,
      credit_output_rate: _or,
      ...legacyPatch
    } = patch;
    rows = await sbJson<Record<string, unknown>[]>(env, "app_settings?on_conflict=id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify([legacyPatch]),
    });
  }
  return json(request, env, { settings: rows[0] ?? (await getSettings(env)) });
}

/* -------------------------------------------------------------------------- */
/* Credits (per-user adjust, bulk reset, ledger)                              */
/* -------------------------------------------------------------------------- */

/**
 * One credit-mutating RPC call. The RPC is `security definer`, granted only to
 * service_role, and does the whole thing in ONE transaction: row locks, ledger
 * write, mirror update. The handler never writes a balance itself, so there is
 * still exactly ONE write path for credits (migration 0015's invariant).
 */
async function callCreditDeltaRpc(
  env: AdminEnv,
  fn: string,
  body: Record<string, unknown>,
): Promise<CreditRpcResult[]> {
  return await sbJson<CreditRpcResult[]>(env, `rpc/${fn}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export interface CreditRpcResult {
  user_id: string;
  old_balance: number | string | null;
  new_balance: number | string | null;
  delta: number | string | null;
  applied: boolean | null;
}

function num(value: number | string | null | undefined): number {
  const parsed = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function creditsError(
  request: Request,
  env: AdminEnv,
  status: number,
  message: string,
  code: string,
): Response {
  return jsonError(request, env, status, message, code);
}

/** Amount parser: absolute value, 4dp, capped so a typo cannot empty a ledger. */
function parseCreditAmount(raw: unknown): number | null {
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return roundCredits(Math.min(value, MAX_ADMIN_CREDIT_DELTA));
}

const MAX_ADMIN_CREDIT_DELTA = 1_000_000;

/**
 * GET /api/admin/credits/overview
 * Settings the panel needs (rates, caps), plus the recent admin adjustments and
 * the drift report, so the page renders in one round trip.
 */
async function creditsOverview(request: Request, env: AdminEnv): Promise<Response> {
  const [settings, ledger, drift] = await Promise.all([
    getSettings(env).catch(() => null),
    sbJson<Record<string, unknown>[]>(
      env,
      "credit_ledger?select=id,user_id,delta,reason,tokens_in,tokens_out,created_at&order=created_at.desc&limit=50",
    ).catch(() => [] as Record<string, unknown>[]),
    sbJson<Record<string, unknown>[]>(env, "rpc/credit_mirror_drift", { method: "POST", body: "{}" }).catch(
      () => [] as Record<string, unknown>[],
    ),
  ]);

  const adminRows = ledger.filter((row) =>
    String(row.reason ?? "").startsWith("admin_"),
  );
  const userIds = [...new Set(adminRows.map((row) => String(row.user_id ?? "")))].filter(Boolean);
  let emails = new Map<string, string>();
  if (userIds.length > 0) {
    const profiles = await sbJson<{ id: string; email: string }[]>(
      env,
      `profiles?select=id,email&id=${inList(userIds)}`,
    ).catch(() => [] as { id: string; email: string }[]);
    emails = new Map(profiles.map((row) => [row.id, row.email]));
  }

  return json(request, env, {
    settings: settings ?? null,
    recentAdjustments: adminRows.slice(0, 25).map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      email: emails.get(String(row.user_id)) ?? null,
      delta: num(row.delta as number | string | null),
      reason: String(row.reason ?? ""),
      createdAt: String(row.created_at ?? ""),
    })),
    drift: drift.map((row) => ({
      userId: String(row.user_id),
      email: row.email ?? null,
      profileCredits: num(row.profile_credits as number | string | null),
      ledgerBalance: num(row.ledger_balance as number | string | null),
      delta: num(row.delta as number | string | null),
    })),
  });
}

/**
 * POST /api/admin/credits/adjust
 * body: { userId | email, mode: "add" | "deduct" | "set", amount, reason, requestId? }
 * A reason is mandatory: every row in the ledger has to explain itself.
 */
async function adjustUserCredits(request: Request, env: AdminEnv, actor: AdminActor): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) {
    return creditsError(request, env, 400, "Invalid request body.", "invalid_body");
  }
  const body = parsed.value;

  const mode = String(body.mode ?? "").trim();
  if (mode !== "add" && mode !== "deduct" && mode !== "set") {
    return creditsError(request, env, 400, 'Choose a mode: "add", "deduct" or "set".', "invalid_mode");
  }

  const reason = str(body.reason, 300).trim();
  if (reason.length < 3) {
    return creditsError(request, env, 400, "A reason of at least 3 characters is required.", "reason_required");
  }

  const amount = mode === "set" ? parseCreditAmountOrZero(body.amount) : parseCreditAmount(body.amount);
  if (amount === null) {
    return creditsError(request, env, 400, "Enter an amount greater than 0.", "invalid_amount");
  }

  // Exactly one target: an id (authoritative) or an email (resolved here).
  let userId = str(body.userId, 60).trim();
  const email = str(body.email, 200).trim().toLowerCase();
  if (!userId && email) {
    const rows = await sbJson<{ id: string; email: string }[]>(
      env,
      `profiles?select=id,email&email=${eq(email)}&limit=1`,
    ).catch(() => [] as { id: string; email: string }[]);
    userId = rows[0]?.id ?? "";
    if (!userId) return creditsError(request, env, 404, "No account uses that email.", "user_not_found");
  }
  if (!userId) {
    return creditsError(request, env, 400, "Choose a user (id or email).", "user_required");
  }

  // `p_request_id` is a `uuid` parameter. The panel used to send
  // `adjust-<timestamp>`, which made Postgres reject the whole call with 22P02
  // before any credit moved, so only a real UUID is forwarded; anything else is
  // dropped (the parameter is unused by the RPC anyway). This keeps a stale
  // cached bundle working.
  const requestId = str(body.requestId, 80).trim();
  const requestUuid = PG_UUID_RE.test(requestId) ? requestId : null;
  const results = await callCreditDeltaRpc(env, "admin_adjust_user_credits", {
    p_user: userId,
    p_mode: mode,
    p_amount: amount,
    p_reason: reason,
    // The acting admin comes from the verified session. A body-supplied id was
    // forgeable, so it is ignored.
    p_admin: actor.id,
    p_request_id: requestUuid,
  });
  const row = results[0];
  if (!row) {
    return creditsError(request, env, 404, "That account has no credit balance row.", "user_not_found");
  }

  return json(request, env, {
    userId,
    oldBalance: num(row.old_balance),
    newBalance: num(row.new_balance),
    delta: num(row.delta),
    applied: row.applied !== false,
  });
}

function parseCreditAmountOrZero(raw: unknown): number | null {
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return roundCredits(Math.min(value, MAX_ADMIN_CREDIT_DELTA));
}

/**
 * POST /api/admin/credits/bulk
 * body: { mode: "reset_all" | "top_up_below" | "deduct_all", amount, reason,
 *         batchId, confirm, dryRun? }
 *
 * Two clearly separated reset modes. Both are one transaction inside the RPC
 * (all rows or none), idempotent per `batchId`, and never leave a negative
 * balance: a reservation in flight is respected by the ledger-backed path.
 */
async function bulkAdjustCredits(request: Request, env: AdminEnv, actor: AdminActor): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) {
    return creditsError(request, env, 400, "Invalid request body.", "invalid_body");
  }
  const body = parsed.value;

  const mode = String(body.mode ?? "").trim();
  if (mode !== "reset_all" && mode !== "top_up_below" && mode !== "deduct_all") {
    return creditsError(
      request,
      env,
      400,
      'Choose a bulk mode: "reset_all", "top_up_below" or "deduct_all".',
      "invalid_mode",
    );
  }

  const reason = str(body.reason, 300).trim();
  if (reason.length < 3) {
    return creditsError(request, env, 400, "A reason of at least 3 characters is required.", "reason_required");
  }

  const amount = mode === "reset_all" ? parseCreditAmountOrZero(body.amount) : parseCreditAmount(body.amount);
  if (amount === null) {
    return creditsError(request, env, 400, "Enter an amount greater than 0.", "invalid_amount");
  }

  const batchId = str(body.batchId, 80).trim();
  if (!batchId) {
    return creditsError(request, env, 400, "A batch id is required so the run stays idempotent.", "batch_id_required");
  }

  const dryRun = body.dryRun === true;
  if (!dryRun) {
    // Typed confirmation: destructive bulk writes need an explicit word, not a click.
    const confirm = str(body.confirm, 40).trim().toUpperCase();
    if (mode === "deduct_all" ? confirm !== "DEDUCT" : confirm !== "RESET") {
      return creditsError(
        request,
        env,
        400,
        `Type ${mode === "deduct_all" ? "DEDUCT" : "RESET"} to confirm this bulk change.`,
        "confirmation_required",
      );
    }
  }

  const results = await callCreditDeltaRpc(env, "admin_bulk_adjust_credits", {
    p_mode: mode,
    p_amount: amount,
    p_reason: reason,
    p_admin: actor.id,
    p_batch_id: batchId,
    p_dry_run: dryRun,
  });

  const rows = results.map((row) => ({
    userId: row.user_id,
    oldBalance: num(row.old_balance),
    newBalance: num(row.new_balance),
    delta: num(row.delta),
    applied: row.applied !== false,
  }));
  const changed = rows.filter((row) => row.delta !== 0);

  return json(request, env, {
    mode,
    amount,
    dryRun,
    batchId,
    // Preview (dryRun) reports how many accounts WOULD change; a real run
    // reports both totals from the same logic.
    affected: changed.length,
    totalUsers: rows.length,
    totalDelta: roundCredits(rows.reduce((sum, row) => sum + row.delta, 0)),
    changes: dryRun ? changed.slice(0, 200) : undefined,
  });
}

/** GET /api/admin/credits/ledger?userId=&limit= — recent credit movements. */
async function creditsLedger(request: Request, env: AdminEnv): Promise<Response> {
  const url = new URL(request.url);
  const userId = str(url.searchParams.get("userId"), 60).trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "50") || 50, 1), 200);
  const query =
    `credit_ledger?select=id,user_id,delta,reason,tokens_in,tokens_out,created_at` +
    `${userId ? `&user_id=${eq(userId)}` : ""}&order=created_at.desc&limit=${limit}`;
  const rows = await sbJson<Record<string, unknown>[]>(env, query);
  return json(request, env, {
    entries: rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      delta: num(row.delta as number | string | null),
      reason: String(row.reason ?? ""),
      tokensIn: Number(row.tokens_in ?? 0),
      tokensOut: Number(row.tokens_out ?? 0),
      createdAt: String(row.created_at ?? ""),
    })),
  });
}

/**
 * POST /api/admin/credits/suggest-multiplier
 * body: { modelId, referenceModelId?, providerSlug? }
 *
 * Suggests a credit multiplier from the provider's published per-token prices
 * relative to a reference model. It NEVER writes model_weight: the admin has to
 * confirm and save, so a silent price change can never re-price the catalog.
 */
async function suggestMultiplier(request: Request, env: AdminEnv): Promise<Response> {
  const parsed = await readJsonBody(request);
  if (!parsed.ok || !isObject(parsed.value)) {
    return creditsError(request, env, 400, "Invalid request body.", "invalid_body");
  }
  const body = parsed.value;
  const modelId = str(body.modelId, 80).trim();
  if (!modelId) return creditsError(request, env, 400, "Choose a model first.", "model_required");

  const rows = await sbJson<CatalogPriceRow[]>(
    env,
    `catalog_models?select=id,display_name,upstream_id,model_weight,site_paid,pricing,providers(name,api_format,base_url)&id=${eq(modelId)}&limit=1`,
  ).catch(() => [] as CatalogPriceRow[]);
  const model = rows[0];
  if (!model) return creditsError(request, env, 404, "Model not found.", "model_not_found");

  const provider = one(model.providers);
  const referenceId = str(body.referenceModelId, 80).trim();
  let reference = model;
  if (referenceId && referenceId !== modelId) {
    const refRows = await sbJson<CatalogPriceRow[]>(
      env,
      `catalog_models?select=id,display_name,upstream_id,model_weight,site_paid,pricing&id=${eq(referenceId)}&limit=1`,
    ).catch(() => [] as CatalogPriceRow[]);
    if (refRows[0]) reference = refRows[0];
  }

  const priceTable = await fetchOpenRouterPrices(provider?.base_url ?? null).catch(
    () => null as Map<string, { prompt: number; completion: number }> | null,
  );

  const targetPrice = priceTable
    ? (priceTable.get(model.upstream_id) ?? priceTable.get(model.upstream_id.split("/").pop() ?? ""))
    : undefined;
  const referencePrice = priceTable
    ? (priceTable.get(reference.upstream_id) ?? priceTable.get(reference.upstream_id.split("/").pop() ?? ""))
    : undefined;
  const referenceMultiplier = resolveModelWeight(reference.model_weight);

  // Without live prices, fall back to the model's existing multiplier and say so.
  if (!targetPrice || !referencePrice) {
    return json(request, env, {
      modelId,
      referenceModelId: reference.id,
      referenceMultiplier,
      suggestedMultiplier: referenceMultiplier,
      priceSource: "none",
      confidence: "none",
      note: "No published prices were available for one of the two models; existing multiplier kept.",
    });
  }

  const blended = (price: { prompt: number; completion: number }) => price.prompt * 0.25 + price.completion * 0.75;
  const ratio = blended(targetPrice) / Math.max(blended(referencePrice), 1e-9);
  const suggested = normalizeModelMultiplier(roundToTwoDecimals(referenceMultiplier * ratio));

  // Never guess outside the supported range, and never round a real price to 0.
  const clamped = suggested === null ? referenceMultiplier : Math.min(20, Math.max(0.05, suggested));

  return json(request, env, {
    modelId,
    referenceModelId: reference.id,
    referenceMultiplier,
    suggestedMultiplier: clamped,
    priceSource: "openrouter",
    confidence: priceTable ? "high" : "low",
    prices: {
      model: targetPrice,
      reference: referencePrice,
    },
    note: "Suggestion only — press Save on the model to apply it.",
  });
}

function roundToTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

interface CatalogPriceRow {
  id: string;
  display_name: string;
  upstream_id: string;
  model_weight?: number | string | null;
  site_paid?: boolean | null;
  pricing?: string | null;
  providers?: { name?: string; api_format?: string; base_url?: string } | { name?: string; api_format?: string; base_url?: string }[] | null;
}

/** Public OpenRouter price list (no key needed). Cached for a few minutes. */
let priceTableCache: { at: number; table: Map<string, { prompt: number; completion: number }> } | null = null;

async function fetchOpenRouterPrices(
  providerBaseUrl: string | null,
): Promise<Map<string, { prompt: number; completion: number }>> {
  const now = Date.now();
  if (priceTableCache && now - priceTableCache.at < 10 * 60_000) {
    return priceTableCache.table;
  }
  const url = providerBaseUrl && /openrouter/i.test(providerBaseUrl)
    ? `${providerBaseUrl.replace(/\/+$/, "")}/models`
    : "https://openrouter.ai/api/v1/models";
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`price_list_${response.status}`);
  const payload = (await response.json()) as { data?: { id?: string; pricing?: { prompt?: string; completion?: string } }[] };
  const table = new Map<string, { prompt: number; completion: number }>();
  for (const entry of payload.data ?? []) {
    const id = String(entry.id ?? "");
    if (!id) continue;
    const prompt = Number(entry.pricing?.prompt ?? 0);
    const completion = Number(entry.pricing?.completion ?? 0);
    if (!Number.isFinite(prompt) || !Number.isFinite(completion)) continue;
    table.set(id, { prompt, completion });
  }
  priceTableCache = { at: now, table };
  return table;
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

interface CheckResult {
  ok: boolean;
  detail: string;
  latencyMs?: number;
}

/**
 * Turn a failed Supabase call into a safe, actionable admin error. The service
 * key is never part of the message (PostgREST does not echo it back).
 */
export function describeSupabaseFailure(error: unknown): { status: number; code: string; message: string } | null {
  if (!(error instanceof SupabaseRequestError)) return null;
  const upstream = error.message.slice(0, 200);
  if (error.status === 401 || error.status === 403) {
    return {
      status: 502,
      code: "supabase_auth_failed",
      message:
        `Supabase rejected the server key (HTTP ${error.status}${error.code ? `, ${error.code}` : ""}). ` +
        "Set SUPABASE_SERVICE_ROLE_KEY to the project's secret key (sb_secret_…) or legacy service_role key, " +
        "for both Production and Preview, then redeploy.",
    };
  }
  if (error.code === "22P02") {
    // A value that does not fit its column type (for example a non-UUID in a
    // `uuid` parameter): the caller's input, not a database outage.
    return {
      status: 400,
      code: "invalid_identifier",
      message: `The database rejected a malformed identifier (22P02): ${upstream}`,
    };
  }
  if (error.status === 404 || error.code === "PGRST205" || error.code === "42P01" || error.code === "42703") {
    return {
      status: 502,
      code: "supabase_schema_missing",
      message: `The database schema is incomplete (${error.code ?? `HTTP ${error.status}`}: ${upstream}). Run supabase/migrations 0001–0013 in order.`,
    };
  }
  return {
    status: 502,
    code: "supabase_error",
    message: `Database request failed (HTTP ${error.status}${error.code ? `, ${error.code}` : ""}): ${upstream}`,
  };
}

async function pingTable(env: AdminEnv, table: string, column = "id"): Promise<CheckResult> {
  const started = Date.now();
  try {
    await sbJson<unknown[]>(env, `${table}?select=${column}&limit=1`);
    return { ok: true, detail: "reachable", latencyMs: Date.now() - started };
  } catch (error) {
    const described = describeSupabaseFailure(error);
    const message = described?.message ?? (error instanceof Error ? error.message : "unreachable");
    return { ok: false, detail: message.slice(0, 300), latencyMs: Date.now() - started };
  }
}

/**
 * Small end-to-end health check for the admin panel: proves the browser reached
 * this handler, the handler reached Postgres, and the key material needed to
 * store provider keys is present.
 */
async function diagnostics(request: Request, env: AdminEnv, authMode: string): Promise<Response> {
  const configured = supabaseConfigured(env);
  let database: CheckResult & { tables?: Record<string, CheckResult> } = {
    ok: false,
    detail: configured ? "not checked" : "SUPABASE_* is not configured",
  };

  if (configured) {
    const [providers, models, settings, usage, profiles, credits] = await Promise.all([
      pingTable(env, "providers"),
      pingTable(env, "catalog_models"),
      pingTable(env, "app_settings"),
      pingTable(env, "usage_events"),
      pingTable(env, "profiles"),
      pingTable(env, "user_credits", "user_id"),
    ]);
    const all = [providers, models, settings, usage, profiles, credits];
    database = {
      ok: all.every((check) => check.ok),
      detail: all.every((check) => check.ok)
        ? "connected"
        : (all.find((check) => !check.ok)?.detail ?? "unreachable"),
      latencyMs: providers.latencyMs,
      tables: {
        providers,
        catalog_models: models,
        app_settings: settings,
        usage_events: usage,
        profiles,
        user_credits: credits,
      },
    };
  }

  let counts: { providers?: number; models?: number; enabledModels?: number } = {};
  if (database.ok) {
    try {
      const [providerRows, modelRows] = await Promise.all([
        sbJson<{ id: string }[]>(env, "providers?select=id"),
        sbJson<{ enabled: boolean }[]>(env, "catalog_models?select=enabled"),
      ]);
      counts = {
        providers: providerRows.length,
        models: modelRows.length,
        enabledModels: modelRows.filter((row) => row.enabled).length,
      };
    } catch {
      // Counts are informative only.
    }
  }

  return json(request, env, {
    ok: database.ok,
    authMode,
    checks: {
      adminAuth: { ok: true, detail: authMode },
      // Only the key *type* is reported, never any part of the key.
      serviceKey: {
        ok: ["secret", "legacy_jwt"].includes(serviceKeyKind(env)),
        detail: serviceKeyKind(env),
      },
      database,
      encryption: {
        ok: Boolean((env.MASTER_ENCRYPTION_KEY ?? "").trim()),
        detail: (env.MASTER_ENCRYPTION_KEY ?? "").trim()
          ? "MASTER_ENCRYPTION_KEY is set"
          : "MASTER_ENCRYPTION_KEY is missing: provider keys cannot be stored",
      },
    },
    counts,
    checkedAt: new Date().toISOString(),
  });
}

/* -------------------------------------------------------------------------- */
/* Router                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Accepts either the panel password token or a Supabase admin session.
 * Returns the auth mode on success, or the response to send as-is.
 */
async function adminGate(
  request: Request,
  env: AdminEnv,
  ctx: HandlerContext = {},
): Promise<{ authMode: string; actor: AdminActor } | { response: Response }> {
  const token = request.headers.get("x-admin-key");
  if (token) {
    if (await verifyAdminToken(env, token)) {
      // The shared password identifies no individual; the audit row says so.
      return { authMode: "password", actor: { mode: "password", id: null, email: null } };
    }
    return { response: jsonError(request, env, 401, "The admin session expired. Sign in again.", "admin_token_invalid") };
  }

  const gate = await requireAdmin(request, env, ctx);
  if ("response" in gate) {
    // With no Supabase project, explain the password door instead of a bare 401.
    if (!supabaseConfigured(env) && (env.ADMIN_PASSWORD ?? "").trim()) {
      return {
        response: jsonError(request, env, 401, "Sign in with the admin password.", "admin_password_required"),
      };
    }
    return { response: gate.response };
  }
  return {
    authMode: "session",
    actor: { mode: "session", id: gate.context.profile.id, email: gate.context.profile.email },
  };
}

export async function handleAdmin(request: Request, env: AdminEnv = {}, ctx: HandlerContext = {}): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");

  const url = new URL(request.url);
  const parts = url.pathname
    .replace(/^\/api\/admin\/?/, "")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  const method = request.method;

  // The password door itself must stay open (it is rate-limited inside).
  if (parts.length === 1 && parts[0] === "login" && method === "POST") {
    return handleAdminLogin(request, env);
  }

  const gate = await adminGate(request, env, ctx);
  if ("response" in gate) return gate.response;

  // Snapshot the body for the audit trail before a handler consumes it.
  const readOnly = method === "GET" || method === "HEAD";
  const auditBody = readOnly ? Promise.resolve("") : request.clone().text().catch(() => "");

  let response: Response;
  try {
    response = await routeAdmin(request, env, ctx, gate);
  } catch (error) {
    const message = error instanceof Error ? error.message : "The admin request failed.";
    console.error(`[admin] ${message.slice(0, 300)}`);
    const described = describeSupabaseFailure(error);
    response = described
      ? jsonError(request, env, described.status, described.message, described.code)
      : jsonError(request, env, 500, "The admin request failed. Check the server logs.");
  }

  if (!readOnly) {
    runInBackground(ctx, auditBody.then((raw) => writeAdminRequestAudit(env, gate.actor, method, parts, response.status, raw)));
  }
  return response;
}

async function routeAdmin(
  request: Request,
  env: AdminEnv,
  ctx: HandlerContext,
  gate: { authMode: string; actor: AdminActor },
): Promise<Response> {
  const url = new URL(request.url);
  const parts = url.pathname
    .replace(/^\/api\/admin\/?/, "")
    .replace(/\/+$/, "")
    .split("/")
    .filter(Boolean);
  const method = request.method;

  {
    const [first, id, third, fourth] = parts;

    if (first === "providers" && id === "verify" && !third && method === "POST") {
      return await verifyProvider(request, env, ctx);
    }

    if (first === "diagnostics" && method === "GET") {
      return await diagnostics(request, env, gate.authMode);
    }

    // Every route below reads or writes Postgres through the service-role REST
    // client. Without SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY that client
    // cannot even form a URL, which used to surface as an opaque 500. Return an
    // actionable 503 instead so the panel can explain the local setup problem.
    const databaseRoute =
      first === "providers" ||
      first === "models" ||
      first === "routers" ||
      first === "users" ||
      first === "usage" ||
      first === "credits" ||
      first === "pricing" ||
      first === "settings";
    if (databaseRoute && !supabaseConfigured(env)) {
      return jsonError(
        request,
        env,
        503,
        "The server is not connected to Supabase. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, then restart the server.",
        "supabase_not_configured",
      );
    }

    if (first === "providers") {
      if (!id) {
        if (method === "GET") return await listProviders(request, env);
        if (method === "POST") return await createProvider(request, env);
        if (method === "DELETE") return await deleteAllProviders(request, env);
      }
      if (id && !third) {
        if (method === "PATCH") return await updateProvider(request, env, id);
        if (method === "DELETE") return await deleteProvider(request, env, id);
      }
      if (id && third === "keys" && !fourth) {
        if (method === "POST") return await addKeys(request, env, id);
      }
      if (id && third === "keys" && fourth) {
        if (method === "DELETE") return await removeKey(request, env, id, fourth);
      }
      if (id && third === "test" && method === "POST") {
        return await runProviderTest(request, env, id, ctx);
      }
      if (id && third === "models" && !fourth && method === "GET") {
        const models = await sbJson<CatalogRow[]>(
          env,
          `catalog_models?select=*&provider_id=${eq(id)}&order=display_name.asc`,
        );
        return json(request, env, { models: models.map(normalizeCatalogRow) });
      }
      if (id && third === "models" && fourth === "bulk" && method === "POST") {
        return await bulkUpdateProviderModels(request, env, id);
      }
    }

    if (first === "models" && id && method === "PATCH") {
      return await updateModel(request, env, id);
    }

    if (first === "routers") {
      if (!id && method === "GET") return await listAdminRouters(request, env);
      if (!id && method === "POST") return await createAdminRouter(request, env);
      if (id && method === "PATCH") return await updateAdminRouter(request, env, id);
      if (id && method === "DELETE") return await deleteAdminRouter(request, env, id);
    }

    if (first === "users") {
      if (!id && method === "GET") return await listUsers(request, env);
      if (id && method === "PATCH") return await updateUser(request, env, id);
    }

    if (first === "credits") {
      if (!id && method === "GET") return await creditsOverview(request, env);
      if (id === "overview" && method === "GET") return await creditsOverview(request, env);
      if (id === "ledger" && method === "GET") return await creditsLedger(request, env);
      if (id === "adjust" && method === "POST") return await adjustUserCredits(request, env, gate.actor);
      if (id === "bulk" && method === "POST") return await bulkAdjustCredits(request, env, gate.actor);
      if (id === "suggest-multiplier" && method === "POST") return await suggestMultiplier(request, env);
    }

    // Dynamic billing registry (migration 0018). Every mutation is audited.
    if (first === "pricing") {
      if (!id && method === "GET") return await listPricing(request, env);
      if (!id && method === "POST") return await createPricing(request, env, gate.actor);
      if (id === "usage" && !third && method === "GET") return await pricingUsage(request, env);
      if (id === "settings" && !third && (method === "PATCH" || method === "POST")) {
        return await updateBillingSettings(request, env, gate.actor);
      }
      if (id === "policies" && third && !fourth && (method === "PATCH" || method === "PUT" || method === "POST")) {
        return await upsertProviderPolicy(request, env, gate.actor, third);
      }
      // A malformed id is a bad request (400), not an unknown route: the
      // handlers validate it themselves.
      if (id && !third && method === "PATCH") {
        return await updatePricing(request, env, gate.actor, id);
      }
      if (id && !third && method === "DELETE") {
        return await deletePricing(request, env, gate.actor, id);
      }
    }

    if (first === "usage" && method === "GET") return await usageStats(request, env);
    if (first === "settings") {
      if (method === "GET") return await readSettings(request, env);
      if (method === "PATCH" || method === "POST") return await writeSettings(request, env);
    }

    return jsonError(request, env, 404, "Not found.");
  }
}

