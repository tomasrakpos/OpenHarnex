/**
 * Development-only admin preview.
 *
 * `/admin` is the standalone admin page: it asks for the admin password, which
 * the dev server verifies. While there is no Supabase project configured (or
 * you simply want to click through the UI), this module answers the data calls
 * the panel makes.
 *
 * Hard rules:
 * - It is compiled out of production: every entry point starts with
 *   `if (!import.meta.env.DEV) return false`. `vite build` replaces that with
 *   `false`, so a deployed `/admin` still requires the real admin password.
 * - Every API call goes to the dev server's shared preview store
 *   (`/api/dev-admin/state`, a JSON file), not to the browser. A provider added
 *   in one browser is therefore visible to every other browser on the same
 *   machine, exactly like a real deployment backed by a database.
 * - It answers only while the address is `/admin`; the public site's catalog
 *   reads the same store through `devCatalogModels()`.
 * - "Exit preview" deletes the store.
 */

import type { RequestOptions } from "@/lib/api";
import { normalizeBaseUrl } from "@/lib/normalize";
import {
  filterFreeEligibleModels,
  normalizeModelPricing,
  validateRouterName,
  type ModelPricingClass,
} from "@/lib/routerEngine";
import type { ApiFormat, Provider } from "@/lib/types";

/** Older preview builds kept state in the browser; migrate it once. */
const LEGACY_KEY = "openharnex.devAdmin.data.v3";
const STORE_URL = "/api/dev-admin/state";

function canUsePreview(): boolean {
  if (!import.meta.env.DEV) return false;
  if (typeof window === "undefined") return false;
  // Real database configured on the server: exercise it, never sample data.
  if (typeof __SERVER_DB__ !== "undefined" && __SERVER_DB__) return false;
  return true;
}

/** True when the dev preview should answer API calls instead of the server. */
export function devAdminPreview(): boolean {
  if (!canUsePreview()) return false;
  try {
    // The admin page answers its own API calls from the shared dev store. The
    // public site reads the same store through `devCatalogModels()`.
    return window.location.pathname.startsWith("/admin");
  } catch {
    return false;
  }
}

export async function disableDevAdminPreview(): Promise<void> {
  try {
    window.localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Ignore storage failures.
  }
  try {
    await fetch(STORE_URL, { method: "DELETE", cache: "no-store" });
  } catch {
    // The store lives on the dev server; nothing to clean up if it is gone.
  }
}

export interface DevCatalogModel {
  id: string;
  displayName: string;
  capabilities: string[];
  contextWindow?: number;
  tier: "free" | "paid" | "unknown";
  /** Upstream model id used for the actual request. */
  upstreamId: string;
  /** Visible, but reserved: the picker shows a Paid badge and blocks it. */
  paid: boolean;
}

/**
 * Catalog exposed to the public site while the admin panel is running on
 * preview data. Without this, a provider added in local preview could never
 * reach the chat model picker.
 *
 * Returns `null` when preview data does not exist (or when a real Supabase
 * project is configured), so the normal server catalog stays authoritative.
 */
export async function devCatalogModels(): Promise<DevCatalogModel[] | null> {
  if (!import.meta.env.DEV) return null;
  if (serverHasDb()) return null;
  const state = await readStateIfPresent();
  if (!state) return null;

  const models: DevCatalogModel[] = [];
  for (const provider of state.providers) {
    if (!provider.enabled) continue;
    for (const model of state.models[provider.id] ?? []) {
      if (!model.enabled) continue;
      const pricing: ModelPricingClass = model.paid
        ? "paid"
        : normalizeModelPricing(model.pricing);
      models.push({
        id: `${provider.id}:${model.upstream_id}`,
        displayName: model.display_name,
        capabilities: ["text"],
        ...(model.context_window ? { contextWindow: model.context_window } : {}),
        tier: pricing,
        upstreamId: model.upstream_id,
        paid: model.paid === true,
      });
    }
  }
  return models;
}

export interface DevPublicRouter {
  id: string;
  ownerScope: "public";
  providerId: string | null;
  providerIds: string[];
  providerName: string;
  providerNames?: string[];
  name: string;
  type: "free";
  enabled: boolean;
  activeMemberCount: number;
  memberModelIds: string[];
  capabilities: string[];
  billingSource: "site";
  consumesCredits: true;
  createdAt: string;
  updatedAt: string;
}

export interface DevRouterTarget {
  routerId: string;
  routerName: string;
  members: Array<{
    id: string;
    upstreamId: string;
    displayName: string;
    provider: Provider;
    apiKeys: string[];
    providerName: string;
  }>;
}

function mockRouterProviderIds(router: Pick<MockRouter, "provider_id" | "provider_ids">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [...(router.provider_ids ?? []), router.provider_id]) {
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

function buildDevRuntimeProvider(providerRow: MockProvider): Provider {
  const format = (providerRow.api_format as ApiFormat) || "openai";
  const auth = authConfig(format);
  const now = Date.now();
  return {
    id: `dev-admin:${providerRow.id}`,
    name: "OpenHarnex",
    baseUrl: providerRow.base_url,
    apiFormat: format,
    auth: {
      header: providerRow.auth_header ?? auth.header,
      prefix: providerRow.auth_prefix ?? auth.prefix,
    },
    extraHeaders: {},
    timeoutMs: 30_000,
    useProxy: false,
    enabled: true,
    favorite: false,
    order: 0,
    paths: {},
    hasKey: true,
    createdAt: now,
    updatedAt: now,
  };
}

function summarizeMockRouter(
  state: MockState,
  router: MockRouter,
  forPublicSite = false,
): DevPublicRouter {
  const pIds = mockRouterProviderIds(router);
  const attachedProviders = pIds
    .map((pid) => state.providers.find((p) => p.id === pid))
    .filter((p): p is MockProvider => Boolean(p));
  const pNames = attachedProviders.map((p) => p.name);

  // Admin free routers stay active on verified free models across ALL attached
  // enabled providers — even when individual models are hidden (`enabled = false`).
  let pos = 0;
  const candidates = attachedProviders.flatMap((provider) => {
    if (!provider.enabled) return [];
    return (state.models[provider.id] ?? []).map((m) => ({
      id: m.id,
      modelId: m.upstream_id,
      displayName: m.display_name,
      pricing: m.paid ? ("paid" as const) : normalizeModelPricing(m.pricing),
      enabled: m.upstream_verified,
      locked: m.paid === true,
      position: pos++,
    }));
  });
  const eligible = filterFreeEligibleModels(candidates);

  return {
    id: router.id,
    ownerScope: "public",
    providerId: forPublicSite ? null : (pIds[0] ?? null),
    providerIds: forPublicSite ? [] : pIds,
    providerName: forPublicSite ? "OpenHarnex" : (pNames.join(" + ") || "OpenHarnex"),
    providerNames: forPublicSite ? [] : pNames,
    name: router.name,
    type: router.type,
    enabled: router.enabled,
    activeMemberCount: eligible.length,
    memberModelIds: forPublicSite ? [] : eligible.map((m) => m.id),
    capabilities: ["text"],
    billingSource: "site",
    consumesCredits: true,
    createdAt: router.created_at,
    updatedAt: router.updated_at,
  };
}

/** Public admin routers exposed to the main site in local DEV preview mode. */
export async function devPublicRouters(): Promise<DevPublicRouter[] | null> {
  if (!import.meta.env.DEV) return null;
  if (serverHasDb()) return null;
  const state = await readStateIfPresent();
  if (!state) return null;
  return (state.routers ?? [])
    .filter((r) => r.enabled)
    .map((r) => summarizeMockRouter(state, r, true));
}

/** Resolves a dev admin public router into runnable per-member providers + keys + eligible free models. */
export async function devRouterTarget(routerId: string): Promise<DevRouterTarget | null> {
  if (!import.meta.env.DEV) return null;
  if (serverHasDb()) return null;
  const state = await readStateIfPresent();
  if (!state) return null;
  const router = (state.routers ?? []).find((r) => r.id === routerId && r.enabled);
  if (!router) return null;

  const pIds = mockRouterProviderIds(router);
  const members: DevRouterTarget["members"] = [];
  let pos = 0;

  for (const pid of pIds) {
    const providerRow = state.providers.find((p) => p.id === pid && p.enabled);
    if (!providerRow) continue;
    const apiKeys = providerRow.keys
      .filter((k) => k.enabled && typeof k.secret === "string" && k.secret.trim().length > 0)
      .map((k) => (k.secret ?? "").trim());
    if (apiKeys.length === 0) continue;

    const eligible = filterFreeEligibleModels(
      (state.models[providerRow.id] ?? []).map((m) => ({
        id: m.id,
        modelId: m.upstream_id,
        displayName: m.display_name,
        pricing: m.paid ? ("paid" as const) : normalizeModelPricing(m.pricing),
        enabled: m.upstream_verified,
        locked: m.paid === true,
        position: pos++,
      })),
    );
    if (eligible.length === 0) continue;

    const runtimeProvider = buildDevRuntimeProvider(providerRow);
    for (const m of eligible) {
      members.push({
        id: m.id,
        upstreamId: m.modelId,
        displayName: m.displayName ?? m.modelId,
        provider: runtimeProvider,
        apiKeys,
        providerName: providerRow.name,
      });
    }
  }

  if (members.length === 0) return null;

  return {
    routerId: router.id,
    routerName: router.name,
    members,
  };
}

function serverHasDb(): boolean {
  return typeof __SERVER_DB__ !== "undefined" && __SERVER_DB__;
}

function authConfig(format: ApiFormat): { header: string; prefix: string } {
  if (format === "anthropic") return { header: "x-api-key", prefix: "" };
  if (format === "gemini") return { header: "x-goog-api-key", prefix: "" };
  return { header: "Authorization", prefix: "Bearer " };
}

export interface DevUserModelUsage {
  model: string;
  provider: string;
  source: "admin" | "default";
  messages: number;
  tokens: number;
  lastUsedAt: string;
}

/**
 * Resolve a preview catalog model to a real provider + all enabled keys so
 * chat works end-to-end on localhost (including key rotation!), exactly like
 * server models do in production.
 */
export async function devChatTarget(
  upstreamId: string,
  catalogModelId?: string,
): Promise<{
  provider: Provider;
  apiKey: string;
  apiKeys: string[];
  modelDisplayName: string;
  providerName: string;
} | null> {
  if (!import.meta.env.DEV || serverHasDb()) return null;
  const state = await readStateIfPresent();
  if (!state) return null;
  const preferredProviderId = catalogModelId?.startsWith("srv:")
    ? catalogModelId.slice(4).split(":")[0]
    : undefined;
  const ordered = preferredProviderId
    ? [
        ...state.providers.filter((row) => row.id === preferredProviderId),
        ...state.providers.filter((row) => row.id !== preferredProviderId),
      ]
    : state.providers;
  for (const row of ordered) {
    if (!row.enabled) continue;
    const model = (state.models[row.id] ?? []).find(
      (entry) => entry.upstream_id === upstreamId && entry.enabled && !entry.paid,
    );
    if (!model) continue;
    const apiKeys = row.keys
      .filter((entry) => entry.enabled && entry.secret && entry.secret.trim().length > 0)
      .map((entry) => entry.secret!.trim());
    if (apiKeys.length === 0) continue;
    const format = (row.api_format as ApiFormat) || "openai";
    const normalized = normalizeBaseUrl(row.base_url, format);
    return {
      apiKey: apiKeys[0]!,
      apiKeys,
      modelDisplayName: model.display_name || model.upstream_id,
      providerName: row.name,
      provider: {
        id: row.id,
        name: row.name,
        baseUrl: normalized.valid ? normalized.baseUrl : row.base_url.replace(/\/+$/, ""),
        apiFormat: format,
        auth: {
          header: row.auth_header || authConfig(format).header,
          prefix: row.auth_prefix ?? authConfig(format).prefix,
        },
        extraHeaders: {},
        timeoutMs: 120_000,
        useProxy: false,
        enabled: true,
        favorite: false,
        order: 0,
        paths: {},
        hasKey: true,
        createdAt: 0,
        updatedAt: 0,
      },
    };
  }
  return null;
}

/**
 * Sync a signed-in public-site user's online presence into the shared dev store
 * and return whether an admin has blocked them.
 */
export async function syncDevUserPresence(input: {
  id: string;
  email: string;
  displayName?: string | null;
}): Promise<{ blocked: boolean }> {
  if (!import.meta.env.DEV || serverHasDb()) return { blocked: false };
  const state = await readState();
  const now = new Date().toISOString();
  let user = state.users.find((u) => u.id === input.id || (input.email && u.email === input.email));
  if (!user) {
    user = {
      id: input.id,
      email: input.email || `${input.id}@openharnex.local`,
      display_name: input.displayName ?? input.email.split("@")[0] ?? "Member",
      role: "user",
      status: "active",
      daily_token_limit: state.settings.default_daily_token_limit,
      monthly_token_limit: state.settings.default_monthly_token_limit,
      created_at: now,
      last_seen_at: now,
      totalTokens: 0,
      requests: 0,
      messagesSent: 0,
      modelsUsed: [],
    };
    state.users.unshift(user);
  } else {
    user.last_seen_at = now;
    if (input.displayName && !user.display_name) user.display_name = input.displayName;
  }
  await persist(state);
  return { blocked: user.status === "blocked" };
}

/** Check directly against the shared dev store whether the user is currently blocked. */
export async function checkDevUserBlocked(userId: string, email?: string | null): Promise<boolean> {
  if (!import.meta.env.DEV || serverHasDb()) return false;
  const state = await readStateIfPresent();
  if (!state) return false;
  const user = state.users.find((u) => u.id === userId || (email && u.email === email));
  return user?.status === "blocked";
}

/** Record a sent message + model usage from the public site into the shared dev store. */
export async function recordDevUserMessage(input: {
  userId: string;
  email: string;
  displayName?: string | null;
  modelName: string;
  providerName: string;
  source: "admin" | "default";
  tokens: number;
}): Promise<void> {
  if (!import.meta.env.DEV || serverHasDb()) return;
  const state = await readState();
  const now = new Date().toISOString();
  let user = state.users.find((u) => u.id === input.userId || (input.email && u.email === input.email));
  if (!user) {
    user = {
      id: input.userId,
      email: input.email || `${input.userId}@openharnex.local`,
      display_name: input.displayName ?? input.email.split("@")[0] ?? "Member",
      role: "user",
      status: "active",
      daily_token_limit: state.settings.default_daily_token_limit,
      monthly_token_limit: state.settings.default_monthly_token_limit,
      created_at: now,
      last_seen_at: now,
      totalTokens: 0,
      requests: 0,
      messagesSent: 0,
      modelsUsed: [],
    };
    state.users.unshift(user);
  }
  user.last_seen_at = now;
  user.requests = (user.requests || 0) + 1;
  user.messagesSent = Math.max(user.messagesSent || 0, user.requests);
  user.totalTokens = (user.totalTokens || 0) + Math.max(0, Math.round(input.tokens));
  if (!Array.isArray(user.modelsUsed)) user.modelsUsed = [];
  const existing = user.modelsUsed.find(
    (entry) => entry.model === input.modelName && entry.source === input.source,
  );
  if (existing) {
    existing.messages += 1;
    existing.tokens += Math.max(0, Math.round(input.tokens));
    existing.lastUsedAt = now;
  } else {
    user.modelsUsed.push({
      model: input.modelName,
      provider: input.providerName,
      source: input.source,
      messages: 1,
      tokens: Math.max(0, Math.round(input.tokens)),
      lastUsedAt: now,
    });
  }
  user.modelsUsed.sort((a, b) => b.messages - a.messages || b.tokens - a.tokens);
  await persist(state);
}

/* -------------------------------------------------------------------------- */
/* Sample data                                                                */
/* -------------------------------------------------------------------------- */

interface MockKey {
  id: string;
  label: string | null;
  enabled: boolean;
  status: "ok" | "cooling" | "disabled";
  cooldownUntil: string | null;
  failCount: number;
  lastError: string | null;
  /** Preview-only: used to call the real upstream from localhost. */
  secret?: string;
}

interface MockProvider {
  id: string;
  name: string;
  base_url: string;
  api_format: string;
  auth_header?: string;
  auth_prefix?: string;
  enabled: boolean;
  is_public_selectable?: boolean;
  is_active_for_router?: boolean;
  last_health_status?: "online" | "degraded" | "offline" | null;
  last_health_latency_ms?: number | null;
  last_health_checked_at?: string | null;
  keyCount: number;
  healthyKeys: number;
  keys: MockKey[];
}

interface MockModel {
  id: string;
  display_name: string;
  upstream_id: string;
  enabled: boolean;
  upstream_verified: boolean;
  context_window: number | null;
  /** Show a Paid badge in the public picker; users cannot run it. */
  paid: boolean;
  /** Explicit pricing classification ('free' | 'paid' | 'unknown'); never guessed. */
  pricing: ModelPricingClass;
}

interface MockRouter {
  id: string;
  provider_id: string;
  provider_ids?: string[];
  name: string;
  type: "free";
  enabled: boolean;
  created_at: string;
  updated_at: string;
}

interface MockUser {
  id: string;
  email: string;
  display_name: string | null;
  role: "user" | "admin";
  status: "active" | "blocked";
  daily_token_limit: number | null;
  monthly_token_limit: number | null;
  created_at: string;
  last_seen_at: string;
  totalTokens: number;
  requests: number;
  messagesSent?: number;
  modelsUsed?: DevUserModelUsage[];
}

interface MockPrice {
  id: string;
  provider_id: string;
  model_id: string | null;
  upstream_id: string;
  input_per_mtok: string;
  output_per_mtok: string;
  cached_input_per_mtok: string | null;
  cache_write_per_mtok: string | null;
  reasoning_per_mtok: string | null;
  pricing_source: string;
  last_verified_at: string | null;
  enabled: boolean;
  use_provider_reported_cost: boolean;
  notes: string | null;
  updated_at: string;
}

interface MockBilling {
  credits_per_usd: string;
  billing_margin_percent: string;
  billing_credit_quantum: string;
  billing_min_request_credits: string;
  billing_missing_usage_policy: string;
  billing_estimate_chars_per_token: string;
  policies: Record<
    string,
    { missing_usage_policy: string | null; price_adjustment_percent: string; min_request_credits: string | null }
  >;
}

interface MockState {
  providers: MockProvider[];
  models: Record<string, MockModel[]>;
  routers: MockRouter[];
  users: MockUser[];
  settings: {
    signup_open: boolean;
    default_daily_token_limit: number | null;
    default_monthly_token_limit: number | null;
  };
  /** Dynamic token billing preview (migration 0018); filled in for old stores. */
  pricing: MockPrice[];
  billing: MockBilling;
}

function sampleBilling(): MockBilling {
  return {
    credits_per_usd: "100.000000",
    billing_margin_percent: "0.000",
    billing_credit_quantum: "0.000001",
    billing_min_request_credits: "0.000000",
    billing_missing_usage_policy: "estimate_conservative",
    billing_estimate_chars_per_token: "2.50",
    policies: {},
  };
}

function iso(daysAgo: number, hour = 12): string {
  return new Date(Date.now() - daysAgo * 86_400_000 - hour * 3_600_000).toISOString();
}

function enrichMockUser(user: MockUser) {
  const now = Date.now();
  const lastSeenMs = user.last_seen_at ? Date.parse(user.last_seen_at) : Number.NaN;
  const online = Number.isFinite(lastSeenMs) && now - lastSeenMs <= 5 * 60_000;
  const offlineDays = Number.isFinite(lastSeenMs)
    ? Math.max(0, Math.floor((now - lastSeenMs) / 86_400_000))
    : null;
  return {
    ...user,
    online,
    offlineDays,
    messagesSent: user.messagesSent ?? user.requests ?? 0,
    modelsUsed: Array.isArray(user.modelsUsed) ? user.modelsUsed : [],
  };
}

function sampleState(): MockState {
  return {
    // No providers: the panel preview starts from the same empty state as a
    // real fresh install.
    providers: [],
    models: {},
    routers: [],
    users: [
      {
        id: "mock-u1",
        email: "admin@example.com",
        display_name: "Site Admin",
        role: "admin",
        status: "active",
        daily_token_limit: null,
        monthly_token_limit: null,
        created_at: iso(120),
        last_seen_at: new Date().toISOString(),
        totalTokens: 184_320,
        requests: 412,
        messagesSent: 412,
        modelsUsed: [
          { model: "OpenHarnex Default", provider: "OpenHarnex", source: "default", messages: 264, tokens: 112_400, lastUsedAt: new Date().toISOString() },
          { model: "Claude 3.7 Sonnet", provider: "Admin Provider", source: "admin", messages: 148, tokens: 71_920, lastUsedAt: iso(0, 1) },
        ],
      },
      {
        id: "mock-u2",
        email: "sara@example.com",
        display_name: "Sara",
        role: "user",
        status: "active",
        daily_token_limit: 50_000,
        monthly_token_limit: 600_000,
        created_at: iso(64),
        last_seen_at: iso(1),
        totalTokens: 92_140,
        requests: 208,
        messagesSent: 208,
        modelsUsed: [
          { model: "GPT-4o Mini", provider: "Admin Provider", source: "admin", messages: 132, tokens: 58_400, lastUsedAt: iso(1) },
          { model: "OpenHarnex Default", provider: "OpenHarnex", source: "default", messages: 76, tokens: 33_740, lastUsedAt: iso(2) },
        ],
      },
      {
        id: "mock-u3",
        email: "reza@example.com",
        display_name: "Reza",
        role: "user",
        status: "active",
        daily_token_limit: null,
        monthly_token_limit: null,
        created_at: iso(31),
        last_seen_at: iso(4),
        totalTokens: 41_880,
        requests: 96,
        messagesSent: 96,
        modelsUsed: [
          { model: "OpenHarnex Default", provider: "OpenHarnex", source: "default", messages: 64, tokens: 27_100, lastUsedAt: iso(4) },
          { model: "DeepSeek R1", provider: "Admin Provider", source: "admin", messages: 32, tokens: 14_780, lastUsedAt: iso(5) },
        ],
      },
      {
        id: "mock-u4",
        email: "abuse@example.com",
        display_name: "Abuse Test",
        role: "user",
        status: "blocked",
        daily_token_limit: 5000,
        monthly_token_limit: 50_000,
        created_at: iso(12),
        last_seen_at: iso(9),
        totalTokens: 61_200,
        requests: 130,
        messagesSent: 130,
        modelsUsed: [
          { model: "OpenHarnex Default", provider: "OpenHarnex", source: "default", messages: 130, tokens: 61_200, lastUsedAt: iso(9) },
        ],
      },
      {
        id: "mock-u5",
        email: "nima@example.com",
        display_name: "Nima",
        role: "user",
        status: "active",
        daily_token_limit: null,
        monthly_token_limit: null,
        created_at: iso(4),
        last_seen_at: iso(0, 2),
        totalTokens: 8_640,
        requests: 21,
        messagesSent: 21,
        modelsUsed: [
          { model: "Web Design (Mock Test)", provider: "OpenHarnex", source: "default", messages: 21, tokens: 8_640, lastUsedAt: iso(0, 2) },
        ],
      },
    ],
    settings: { signup_open: true, default_daily_token_limit: 100_000, default_monthly_token_limit: 1_500_000 },
    pricing: [],
    billing: sampleBilling(),
  };
}

/**
 * Preview state lives on the dev server, so every browser sees the same
 * providers. There is no client-side copy: every read asks the store, which
 * keeps two open browsers in sync without a reload.
 */
function normalizeState(value: unknown): MockState | null {
  const parsed = value as MockState | null;
  if (!parsed || !Array.isArray(parsed.providers) || !Array.isArray(parsed.users)) return null;
  if (!Array.isArray(parsed.routers)) parsed.routers = [];
  if (!Array.isArray(parsed.pricing)) parsed.pricing = [];
  if (!parsed.billing || typeof parsed.billing !== "object") parsed.billing = sampleBilling();
  else if (!parsed.billing.policies || typeof parsed.billing.policies !== "object") parsed.billing.policies = {};
  for (const provider of parsed.providers) {
    for (const model of parsed.models?.[provider.id] ?? []) {
      if (typeof model.paid !== "boolean") model.paid = false;
      if (model.pricing !== "free" && model.pricing !== "paid" && model.pricing !== "unknown") {
        model.pricing = model.paid ? "paid" : "unknown";
      }
    }
  }
  const defaults = new Map(sampleState().users.map((u) => [u.id, u]));
  for (const user of parsed.users) {
    if (typeof user.messagesSent !== "number") user.messagesSent = user.requests ?? 0;
    if (!Array.isArray(user.modelsUsed)) {
      const fallback = defaults.get(user.id);
      user.modelsUsed = fallback?.modelsUsed ?? [];
    }
  }
  return parsed;
}

async function fetchState(): Promise<MockState | null> {
  try {
    const response = await fetch(STORE_URL, { cache: "no-store" });
    if (!response.ok) return null;
    const payload = (await response.json().catch(() => null)) as { state?: unknown } | null;
    return normalizeState(payload?.state ?? null);
  } catch {
    return null;
  }
}

async function persist(state: MockState): Promise<void> {
  try {
    await fetch(STORE_URL, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(state),
      cache: "no-store",
    });
  } catch {
    // The panel keeps working for the current request even if the store fails.
  }
}

async function readStateIfPresent(): Promise<MockState | null> {
  const stored = await fetchState();
  if (stored) return stored;
  // One-time migration: providers created before the shared store existed are
  // still in this browser's localStorage.
  try {
    const raw = window.localStorage.getItem(LEGACY_KEY);
    if (raw) {
      window.localStorage.removeItem(LEGACY_KEY);
      const migrated = normalizeState(JSON.parse(raw) as unknown);
      if (migrated) {
        await persist(migrated);
        return migrated;
      }
    }
  } catch {
    // Ignore unreadable legacy state.
  }
  return null;
}

async function readState(): Promise<MockState> {
  const existing = await readStateIfPresent();
  if (existing) return existing;
  const fresh = sampleState();
  await persist(fresh);
  return fresh;
}

/* -------------------------------------------------------------------------- */
/* Fake usage series                                                          */
/* -------------------------------------------------------------------------- */

function usageStats(days: number, state: MockState) {
  const activeUsers = state.users.filter((user) => user.status === "active");
  const daily: { date: string; input: number; output: number }[] = [];
  const models = Object.values(state.models).flat();
  const perModel = new Map<string, { model: string; tokens: number; requests: number }>();
  const perProvider = new Map<string, { provider: string; tokens: number; requests: number }>();
  const perUser = new Map<string, { userId: string; tokens: number; requests: number }>();

  let totalRequests = 0;
  let totalTokens = 0;

  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const date = new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
    // Deterministic-ish wave so the chart looks plausible without randomness
    // across reloads of the same day.
    const wave = 0.6 + 0.4 * Math.sin((days - offset) / 3.1);
    const input = Math.round(9_000 * wave) + (offset % 5) * 400;
    const output = Math.round(input * 1.7);
    daily.push({ date, input, output });
    totalRequests += Math.round(28 * wave) + 4;
    totalTokens += input + output;

    for (const [index, model] of models.entries()) {
      if (!model.enabled) continue;
      const share = (index + 1) / (models.length + 1);
      const tokens = Math.round((input + output) * share * 0.5);
      const entry = perModel.get(model.display_name) ?? { model: model.display_name, tokens: 0, requests: 0 };
      entry.tokens += tokens;
      entry.requests += Math.round(6 * wave) + 1;
      perModel.set(model.display_name, entry);
    }

    for (const provider of state.providers) {
      if (!provider.enabled) continue;
      const entry = perProvider.get(provider.name) ?? { provider: provider.name, tokens: 0, requests: 0 };
      entry.tokens += Math.round((input + output) * 0.6);
      entry.requests += Math.round(14 * wave) + 2;
      perProvider.set(provider.name, entry);
    }

    for (const [index, user] of activeUsers.entries()) {
      const entry = perUser.get(user.id) ?? { userId: user.id, tokens: 0, requests: 0 };
      entry.tokens += Math.round(((input + output) / (index + 2)) * 0.4);
      entry.requests += Math.max(1, Math.round((6 * wave) / (index + 1)));
      perUser.set(user.id, entry);
    }
  }

  return {
    days,
    totals: {
      requests: totalRequests,
      tokens: state.users.reduce((sum, user) => sum + user.totalTokens, 0) + totalTokens,
      errors: Math.round(totalRequests * 0.03),
    },
    daily,
    byModel: [...perModel.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
    byProvider: [...perProvider.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
    topUsers: [...perUser.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 10),
  };
}

/* -------------------------------------------------------------------------- */
/* Router                                                                     */
/* -------------------------------------------------------------------------- */

function fail(status: number, message: string): never {
  const error = new Error(message) as Error & { status?: number };
  error.status = status;
  throw error;
}

function str(value: unknown, max = 500): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function summarise(provider: MockProvider, models: MockModel[] = []): MockProvider & {
  freeModelCount: number;
  totalModelCount: number;
} {
  const healthy = provider.keys.filter((key) => key.status === "ok").length;
  const keys = provider.keys.map(({ secret: _secret, ...rest }) => rest);
  const freeModelCount = models.filter(
    (m) => m.upstream_verified && !m.paid && normalizeModelPricing(m.pricing) === "free",
  ).length;
  return {
    ...provider,
    keys,
    keyCount: provider.keys.length,
    healthyKeys: healthy,
    freeModelCount,
    totalModelCount: models.length,
  };
}

function makeKey(providerId: string, index: number, secret: string): MockKey {
  return {
    id: `${providerId}-k${Date.now().toString(36)}${index}`,
    label: null,
    enabled: true,
    status: "ok",
    cooldownUntil: null,
    failCount: 0,
    lastError: null,
    secret,
  };
}

/* -------------------------------------------------------------------------- */
/* Real upstream discovery (dev only)                                         */
/* -------------------------------------------------------------------------- */

interface DiscoveredModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
}

interface UpstreamErrorBody {
  error?: { message?: string };
  message?: string;
}

/** Headers that the same-origin dev proxy forwards to the provider. */
function upstreamHeaders(provider: MockProvider, apiKey: string): Record<string, string> {
  const format = (provider.api_format as ApiFormat) || "openai";
  const config = {
    header: provider.auth_header || authConfig(format).header,
    prefix: provider.auth_prefix ?? authConfig(format).prefix,
  };
  const headers: Record<string, string> = {};
  if (config.header) headers[config.header] = `${config.prefix}${apiKey}`;
  if (format === "anthropic") headers["anthropic-version"] = "2023-06-01";
  return headers;
}

/**
 * Ask the provider for its real model list through `/api/proxy`.
 *
 * Local preview has no server database, so the browser performs the request
 * (via the same-origin proxy to avoid CORS). The result replaces the old fake
 * "Fast Chat"/"Reasoning" placeholders with the provider's actual models.
 */
async function discoverModels(
  provider: MockProvider,
): Promise<{ ok: true; models: DiscoveredModel[] } | { ok: false; message: string }> {
  const key = provider.keys.find((entry) => entry.enabled && entry.secret)?.secret;
  if (!key) return { ok: false, message: "Add at least one key before testing." };
  const format = (provider.api_format as ApiFormat) || "openai";
  const normalized = normalizeBaseUrl(provider.base_url, format);
  const base = (normalized.valid ? normalized.baseUrl : provider.base_url).replace(/\/+$/, "");
  const url = `${base}/models`;
  let response: Response;
  try {
    response = await fetch(url, {
      headers: upstreamHeaders(provider, key),
      cache: "no-store",
    });
  } catch {
    try {
      response = await fetch(`/api/proxy?url=${encodeURIComponent(url)}`, {
        headers: upstreamHeaders(provider, key),
        cache: "no-store",
      });
    } catch {
      return { ok: false, message: "Could not reach the provider. Check the Base URL." };
    }
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as UpstreamErrorBody | null;
    const detail = payload?.error?.message ?? payload?.message ?? "";
    return {
      ok: false,
      message: `The provider returned HTTP ${response.status}${detail ? `: ${detail}` : ""}`,
    };
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  const list = Array.isArray(payload?.data)
    ? (payload.data as unknown[])
    : Array.isArray(payload?.models)
      ? (payload.models as unknown[])
      : Array.isArray(payload)
        ? (payload as unknown[])
        : [];
  const models: DiscoveredModel[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const id = str(row.id, 200) || str(row.name, 200);
    if (!id) continue;
    models.push({
      id: format === "gemini" ? id.replace(/^models\//, "") : id,
      displayName:
        str(row.display_name, 120) ||
        str(row.displayName, 120) ||
        (format !== "gemini" && str(row.name, 120) !== id ? str(row.name, 120) : "") ||
        undefined,
      contextWindow:
        typeof row.context_length === "number"
          ? row.context_length
          : typeof row.input_token_limit === "number"
            ? row.input_token_limit
            : undefined,
    });
  }
  if (models.length === 0) return { ok: false, message: "The provider returned no models." };
  models.sort((a, b) => a.id.localeCompare(b.id));
  return { ok: true, models };
}

function modelIdFor(providerId: string, upstreamId: string): string {
  return `${providerId}-${upstreamId.replace(/[^a-zA-Z0-9._-]/g, "_")}`.slice(0, 120);
}

/**
 * Answers a mocked request, or returns `undefined` so the caller falls through
 * to the real network path.
 */
export async function devAdminMock<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T | undefined> {
  if (!devAdminPreview()) return undefined;
  if (!path.startsWith("/api/")) return undefined;

  const method = (options.method ?? (options.body === undefined ? "GET" : "POST")).toUpperCase();
  const url = new URL(path, window.location.origin);
  const segments = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const body = asRecord(options.body);
  const state = await readState();

  /* Session + config are read at boot, before the panel mounts. */
  if (segments[0] === "config") {
    return {
      accountsEnabled: true,
      signupOpen: state.settings.signup_open,
      devPreview: true,
    } as T;
  }

  if (segments[0] === "session") {
    return {
      id: "mock-u1",
      email: "admin@example.com",
      displayName: "Site Admin",
      role: "admin",
      status: "active",
      dailyTokenLimit: null,
      monthlyTokenLimit: null,
      createdAt: iso(120),
      lastSeenAt: new Date().toISOString(),
      isAdmin: true,
    } as T;
  }

  // The chat picker reads the real catalog through `devCatalogModels()`.
  if (segments[0] === "models") return [] as T;
  if (segments[0] === "auth") return { session: null, message: null } as T;
  if (segments[0] === "chat") return undefined;

  if (segments[0] !== "admin") return undefined;

  const [, area, id, third, fourth] = segments;
  const save = () => persist(state);

  if (area === "diagnostics") {
    const models = Object.values(state.models).flat();
    return {
      ok: true,
      authMode: "preview",
      checks: {
        adminAuth: { ok: true, detail: "Local preview" },
        database: { ok: true, detail: "Shared dev store (.dev-admin)", latencyMs: 0 },
        encryption: { ok: true, detail: "Not used in preview" },
      },
      counts: {
        providers: state.providers.length,
        models: models.length,
        enabledModels: models.filter((model) => model.enabled).length,
      },
      checkedAt: new Date().toISOString(),
    } as T;
  }

  if (area === "providers") {
    // Pre-save live verification: same probe as production (via /api/provider-inspect),
    // mapped onto the 🟢/🟡/🔴 badge. Persists a health stamp when providerId is set.
    if (id === "verify" && method === "POST") {
      const providerId = typeof body.providerId === "string" && body.providerId.trim() ? body.providerId.trim() : null;
      const target = providerId ? state.providers.find((row) => row.id === providerId) : undefined;
      if (providerId && !target) fail(404, "Provider not found.");

      const inlineKeys = Array.isArray(body.keys)
        ? (body.keys as unknown[]).map((entry) => str(entry, 500).trim()).filter(Boolean).slice(0, 5)
        : [];
      const storedKey = target?.keys.find((key) => key.enabled)?.secret?.trim() ?? "";
      const probeKey = inlineKeys[0] ?? storedKey;
      if (!probeKey) fail(400, "Add at least one API key to verify the connection.");

      const format = (str(body.apiFormat, 20) || target?.api_format || "openai") as string;
      const baseUrl =
        (str(body.baseUrl, 500).trim() || target?.base_url || "").replace(/\/+$/, "") ||
        "https://example.com/v1";
      const started = Date.now();
      const inspectRes = await fetch("/api/provider-inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl,
          apiKey: probeKey,
          format,
          authHeader: str(body.authHeader, 80) || target?.auth_header || undefined,
          authPrefix: typeof body.authPrefix === "string" ? str(body.authPrefix, 40) : target?.auth_prefix ?? undefined,
          verifyKeyLive: true,
        }),
        cache: "no-store",
      }).catch(() => null);

      let keyHealth: Record<string, unknown> = {
        status: "unreachable",
        ok: false,
        latencyMs: null,
        message: "The provider did not respond.",
      };
      let summary = {
        totalModels: 0,
        freeCount: 0,
        paidCount: 0,
        unknownCount: 0,
        modelsLatencyMs: null as number | null,
        chatLatencyMs: null as number | null,
      };
      let models: Array<{ id: string; displayName?: string; tier?: string }> = [];
      if (inspectRes && inspectRes.ok) {
        const data = (await inspectRes.json().catch(() => null)) as {
          ok?: boolean;
          keyHealth?: typeof keyHealth;
          summary?: typeof summary;
          models?: typeof models;
          error?: string;
        } | null;
        if (data) {
          keyHealth = data.keyHealth ?? keyHealth;
          summary = data.summary ?? summary;
          models = Array.isArray(data.models) ? data.models : [];
        }
      } else if (inspectRes) {
        const data = (await inspectRes.json().catch(() => null)) as { error?: string; message?: string } | null;
        keyHealth = {
          ...keyHealth,
          message: data?.error || data?.message || `The provider returned HTTP ${inspectRes.status}.`,
        };
      }

      const khLatency = typeof keyHealth.latencyMs === "number" ? keyHealth.latencyMs : null;
      const latency = khLatency ?? summary.chatLatencyMs ?? summary.modelsLatencyMs ?? null;
      const khStatus = String(keyHealth.status ?? "");
      const chatOk = Boolean(keyHealth.ok) || khStatus === "healthy" || khStatus === "free_only";
      const status: "online" | "degraded" | "offline" = !chatOk
        ? "offline"
        : khStatus === "rate_limited" || (latency !== null && latency > 2000)
          ? "degraded"
          : "online";
      const testedAt = new Date().toISOString();
      if (target) {
        target.last_health_status = status;
        target.last_health_latency_ms = latency ?? Math.round(Date.now() - started);
        target.last_health_checked_at = testedAt;
        if (body.isPublicSelectable !== undefined && typeof body.isPublicSelectable === "boolean") {
          target.is_public_selectable = body.isPublicSelectable;
          target.enabled = body.isPublicSelectable;
        }
        if (body.isActiveForRouter !== undefined && typeof body.isActiveForRouter === "boolean") {
          target.is_active_for_router = body.isActiveForRouter;
        }
        await save();
      }
      return {
        status,
        latencyMs: latency ?? Math.round(Date.now() - started),
        testedAt,
        message: typeof keyHealth.message === "string" ? keyHealth.message : "",
        keyHealth,
        summary,
        models: models.slice(0, 20).map((model) => ({
          id: model.id,
          displayName: model.displayName ?? model.id,
          tier: model.tier ?? "unknown",
        })),
      } as T;
    }
    if (!id) {
      if (method === "GET") {
        return {
          providers: state.providers.map((p) => summarise(p, state.models[p.id] ?? [])),
        } as T;
      }
      if (method === "DELETE") {
        state.providers = [];
        state.models = {};
        state.routers = [];
        await save();
        return { deleted: true } as T;
      }
      if (method === "POST") {
        const name = str(body.name, 80).trim() || "Untitled provider";
        const format = (str(body.apiFormat, 20) || "openai") as ApiFormat;
        const rawBase = str(body.baseUrl, 500) || "https://example.com/v1";
        const normalized = normalizeBaseUrl(rawBase, format);
        const provider: MockProvider = {
          id: `mock-${Date.now().toString(36)}`,
          name,
          base_url: normalized.valid ? normalized.baseUrl : rawBase.replace(/\/+$/, ""),
          api_format: format,
          auth_header: str(body.authHeader, 80) || authConfig(format as ApiFormat).header,
          auth_prefix:
            typeof body.authPrefix === "string" ? str(body.authPrefix, 40) : authConfig(format as ApiFormat).prefix,
          enabled: true,
          is_public_selectable: true,
          is_active_for_router: true,
          last_health_status: null,
          last_health_latency_ms: null,
          last_health_checked_at: null,
          keyCount: 0,
          healthyKeys: 0,
          keys: [],
        };
        const rawKeys = Array.isArray(body.keys) ? (body.keys as unknown[]) : [];
        rawKeys
          .map((entry) => (typeof entry === "string" ? entry : asRecord(entry).key))
          .map((entry) => str(entry, 500).trim())
          .filter(Boolean)
          .slice(0, 50)
          .forEach((secret, index) => provider.keys.push(makeKey(provider.id, index, secret)));
        state.providers.push(provider);
        state.models[provider.id] = [];
        await save();
        return { provider: summarise(provider) } as T;
      }
    }

    const provider = state.providers.find((row) => row.id === id);
    if (!provider) fail(404, "Provider not found.");

    if (!third) {
      if (method === "PATCH") {
        if (typeof body.name === "string" && body.name.trim()) provider.name = str(body.name, 80).trim();
        if (typeof body.apiFormat === "string") provider.api_format = body.apiFormat;
        if (typeof body.baseUrl === "string" && body.baseUrl.trim()) {
          const rawBase = str(body.baseUrl, 500);
          const normalized = normalizeBaseUrl(rawBase, (provider.api_format as ApiFormat) || "openai");
          provider.base_url = normalized.valid ? normalized.baseUrl : rawBase.replace(/\/+$/, "");
        }
        if (typeof body.enabled === "boolean") {
          provider.enabled = body.enabled;
          provider.is_public_selectable = body.enabled;
        }
        if (typeof body.isPublicSelectable === "boolean") {
          provider.is_public_selectable = body.isPublicSelectable;
          provider.enabled = body.isPublicSelectable;
        }
        if (typeof body.isActiveForRouter === "boolean") {
          provider.is_active_for_router = body.isActiveForRouter;
        }
        await save();
        return { provider: summarise(provider) } as T;
      }
      if (method === "DELETE") {
        state.providers = state.providers.filter((row) => row.id !== id);
        delete state.models[id!];
        const nextRouters: MockRouter[] = [];
        for (const r of state.routers ?? []) {
          const remaining = mockRouterProviderIds(r).filter((pid) => pid !== id);
          if (remaining.length === 0) continue;
          nextRouters.push({
            ...r,
            provider_id: remaining[0]!,
            provider_ids: remaining,
          });
        }
        state.routers = nextRouters;
        await save();
        return { deleted: true } as T;
      }
    }

    if (third === "models" && !fourth && method === "GET") {
      return { models: state.models[id] ?? [] } as T;
    }

    if (third === "models" && fourth === "bulk" && method === "POST") {
      const action = str(body.action, 30);
      const list = state.models[id] ?? [];
      for (const m of list) {
        if (action === "show_all") m.enabled = true;
        else if (action === "hide_all") m.enabled = false;
        else if (action === "free_all") {
          m.paid = false;
          m.pricing = "free";
        } else if (action === "paid_all") {
          m.paid = true;
          m.pricing = "paid";
        }
      }
      await save();
      return { models: list } as T;
    }

    if (third === "keys") {
      if (!fourth && method === "POST") {
        const raw = Array.isArray(body.keys) ? (body.keys as unknown[]) : [];
        raw
          .map((entry) => str(entry, 500).trim())
          .filter(Boolean)
          .slice(0, 50)
          .forEach((secret, index) => provider.keys.push(makeKey(provider.id, index, secret)));
        await save();
        return { provider: summarise(provider) } as T;
      }
      if (fourth && method === "DELETE") {
        provider.keys = provider.keys.filter((key) => key.id !== fourth);
        await save();
        return { provider: summarise(provider) } as T;
      }
    }

    if (third === "test" && method === "POST") {
      // Run the real backend smart inspector (live 1-token key health probe +
      // pricing-aware Free vs Paid classifier) so local /admin matches production 1:1.
      const firstKey = provider.keys.find((k) => k.enabled)?.secret?.trim() ?? "";
      if (!firstKey) fail(400, "Add at least one key before testing.");

      const inspectRes = await fetch("/api/provider-inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: provider.base_url,
          apiKey: firstKey,
          format: provider.api_format,
          authHeader: provider.auth_header ?? undefined,
          authPrefix: provider.auth_prefix ?? undefined,
          verifyKeyLive: true,
        }),
        cache: "no-store",
      }).catch(() => null);

      if (inspectRes && inspectRes.ok) {
        const data = (await inspectRes.json()) as {
          ok: boolean;
          keyHealth: {
            status: string;
            ok: boolean;
            httpStatus?: number;
            latencyMs: number | null;
            testedModel?: string;
            freeModelsUsable?: boolean;
            message: string;
          };
          summary: {
            totalModels: number;
            freeCount: number;
            paidCount: number;
            unknownCount: number;
            modelsLatencyMs: number | null;
            chatLatencyMs: number | null;
          };
          models: Array<{
            id: string;
            displayName: string;
            contextWindow?: number;
            tier: "free" | "paid" | "unknown";
            tierSource: string;
          }>;
          error?: string;
        };

        if (data.models.length === 0) {
          fail(502, data.keyHealth.message || data.error || "The provider returned no models.");
        }

        const existing = new Map((state.models[id] ?? []).map((model) => [model.upstream_id, model]));
        const models: MockModel[] = data.models.map((entry) => {
          const previous = existing.get(entry.id);
          const pricing: ModelPricingClass =
            previous && previous.paid
              ? "paid"
              : entry.tier === "free" || entry.tier === "paid" || entry.tier === "unknown"
                ? entry.tier
                : "unknown";
          return {
            id: previous?.id ?? modelIdFor(id!, entry.id),
            display_name: entry.displayName || previous?.display_name || entry.id,
            upstream_id: entry.id,
            enabled: previous?.enabled ?? true,
            upstream_verified: true,
            context_window: entry.contextWindow ?? previous?.context_window ?? null,
            paid: pricing === "paid",
            pricing,
          };
        });
        state.models[id!] = models;
        await save();
        return {
          tested: models.length,
          healthy: data.keyHealth.ok ? models.length : 0,
          keyHealth: data.keyHealth,
          summary: data.summary,
          results: data.models.map((m) => ({
            id: m.id,
            ok: data.keyHealth.ok,
            tier: m.tier,
            pricing: m.tier,
            tierSource: m.tierSource,
          })),
          models,
        } as T;
      }

      // Fallback if /api/provider-inspect is unavailable — NEVER guess "free"
      const listing = await discoverModels(provider);
      if (!listing.ok) fail(502, listing.message);
      const existing = new Map((state.models[id] ?? []).map((model) => [model.upstream_id, model]));
      const models: MockModel[] = listing.models.map((entry) => {
        const previous = existing.get(entry.id);
        const pricing: ModelPricingClass = previous?.pricing ?? (previous?.paid ? "paid" : "unknown");
        return {
          id: previous?.id ?? modelIdFor(id!, entry.id),
          display_name: entry.displayName || previous?.display_name || entry.id,
          upstream_id: entry.id,
          enabled: previous?.enabled ?? true,
          upstream_verified: true,
          context_window: entry.contextWindow ?? previous?.context_window ?? null,
          paid: pricing === "paid",
          pricing,
        };
      });
      state.models[id!] = models;
      await save();
      return {
        tested: models.length,
        healthy: models.length,
        results: models.map((model) => ({ id: model.upstream_id, ok: true, pricing: model.pricing })),
        models,
      } as T;
    }

    fail(404, "Not found.");
  }

  if (area === "models" && id && method === "PATCH") {
    for (const list of Object.values(state.models)) {
      const model = list.find((row) => row.id === id);
      if (!model) continue;
      if (typeof body.enabled === "boolean") model.enabled = body.enabled;
      if (typeof body.paid === "boolean") {
        model.paid = body.paid;
        model.pricing = body.paid ? "paid" : "free";
      }
      if (body.pricing === "free" || body.pricing === "paid" || body.pricing === "unknown") {
        model.pricing = body.pricing;
        model.paid = body.pricing === "paid";
      }
      if (typeof body.displayName === "string" && body.displayName.trim()) {
        model.display_name = str(body.displayName, 120).trim();
      }
      await save();
      return { model } as T;
    }
    fail(404, "Model not found.");
  }

  if (area === "routers") {
    state.routers = state.routers ?? [];
    if (!id && method === "GET") {
      return { routers: state.routers.map((r) => summarizeMockRouter(state, r)) } as T;
    }
    if (!id && method === "POST") {
      const rawIds = [
        ...(Array.isArray(body.providerIds) ? (body.providerIds as unknown[]).map((v) => str(v, 80).trim()) : []),
        str(body.providerId, 80).trim(),
      ].filter(Boolean);
      const providerIds = [...new Set(rawIds)];
      if (providerIds.length === 0) fail(400, "At least one provider is required.");
      const attached = providerIds
        .map((pid) => state.providers.find((p) => p.id === pid))
        .filter((p): p is MockProvider => Boolean(p));
      if (attached.length === 0) fail(404, "Provider not found.");

      const allModelNames = Object.values(state.models)
        .flat()
        .flatMap((m) => [m.upstream_id, m.display_name]);
      const check = validateRouterName(str(body.name, 80), {
        existingRouterNames: state.routers.map((r) => r.name),
        existingModelNames: allModelNames,
      });
      if (!check.ok) fail(400, check.message ?? "Invalid router name.");

      let pos = 0;
      const eligible = filterFreeEligibleModels(
        attached.flatMap((p) =>
          (state.models[p.id] ?? []).map((m) => ({
            id: m.id,
            modelId: m.upstream_id,
            displayName: m.display_name,
            pricing: m.paid ? ("paid" as const) : normalizeModelPricing(m.pricing),
            enabled: m.upstream_verified,
            locked: m.paid === true,
            position: pos++,
          })),
        ),
      );
      if (eligible.length === 0) {
        fail(400, "The selected provider(s) have no verified free models available for a free router.");
      }

      const validIds = attached.map((p) => p.id);
      const nowIso = new Date().toISOString();
      const created: MockRouter = {
        id: `mock-router-${Date.now().toString(36)}`,
        provider_id: validIds[0]!,
        provider_ids: validIds,
        name: check.normalized,
        type: "free",
        enabled: true,
        created_at: nowIso,
        updated_at: nowIso,
      };
      state.routers.push(created);
      await save();
      return { router: summarizeMockRouter(state, created) } as T;
    }
    if (id && method === "PATCH") {
      const router = state.routers.find((r) => r.id === id);
      if (!router) fail(404, "Router not found.");
      if (typeof body.name === "string") {
        const allModelNames = Object.values(state.models)
          .flat()
          .flatMap((m) => [m.upstream_id, m.display_name]);
        const check = validateRouterName(body.name, {
          existingRouterNames: state.routers.filter((r) => r.id !== id).map((r) => r.name),
          existingModelNames: allModelNames,
        });
        if (!check.ok) fail(400, check.message ?? "Invalid router name.");
        router.name = check.normalized;
      }
      if (typeof body.enabled === "boolean") router.enabled = body.enabled;
      router.updated_at = new Date().toISOString();
      await save();
      return { router: summarizeMockRouter(state, router) } as T;
    }
    if (id && method === "DELETE") {
      state.routers = state.routers.filter((r) => r.id !== id);
      await save();
      return { deleted: true } as T;
    }
  }

  if (area === "users") {
    if (!id && method === "GET") return { users: state.users.map(enrichMockUser) } as T;
    const user = state.users.find((row) => row.id === id);
    if (!user) fail(404, "User not found.");
    if (method === "PATCH") {
      if (body.status === "active" || body.status === "blocked") user.status = body.status;
      if (body.dailyTokenLimit === null || typeof body.dailyTokenLimit === "number") {
        user.daily_token_limit = body.dailyTokenLimit as number | null;
      }
      if (body.monthlyTokenLimit === null || typeof body.monthlyTokenLimit === "number") {
        user.monthly_token_limit = body.monthlyTokenLimit as number | null;
      }
      if (typeof body.displayName === "string") user.display_name = str(body.displayName, 80) || null;
      await save();
      return { user: enrichMockUser(user) } as T;
    }
  }

  if (area === "usage" && method === "GET") {
    const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days") ?? 30) || 30));
    return usageStats(days, state) as T;
  }

  // Dynamic token billing (migration 0018). The preview keeps the registry in
  // the shared dev store so two open browsers see the same prices.
  if (area === "pricing") {
    const pricing = state.pricing;
    const billing = state.billing;
    const providerName = (providerId: string) =>
      state.providers.find((provider) => provider.id === providerId)?.name ?? null;
    const modelName = (modelId: string | null) =>
      modelId ? (Object.values(state.models).flat().find((model) => model.id === modelId)?.display_name ?? null) : null;
    const catalog = state.providers.flatMap((provider) =>
      (state.models[provider.id] ?? []).map((model) => ({ provider, model })),
    );
    const serialize = (row: MockPrice) => ({
      id: row.id,
      providerId: row.provider_id,
      providerName: providerName(row.provider_id),
      modelId: row.model_id,
      modelName: modelName(row.model_id),
      upstreamId: row.upstream_id,
      inputPerMtok: row.input_per_mtok,
      outputPerMtok: row.output_per_mtok,
      cachedInputPerMtok: row.cached_input_per_mtok,
      cacheWritePerMtok: row.cache_write_per_mtok,
      reasoningPerMtok: row.reasoning_per_mtok,
      otherPrices: {},
      currency: "USD",
      pricingSource: row.pricing_source,
      lastVerifiedAt: row.last_verified_at,
      enabled: row.enabled,
      useProviderReportedCost: row.use_provider_reported_cost,
      notes: row.notes,
      createdAt: row.updated_at,
      updatedAt: row.updated_at,
    });
    const text = (value: unknown, fallback: string) =>
      typeof value === "string" && value.trim() ? str(value, 40).trim() : fallback;

    if (!id && method === "GET") {
      const priced = new Set(pricing.map((row) => `${row.provider_id}\u0000${row.upstream_id}`));
      return {
        entries: pricing.map(serialize),
        unpricedModels: catalog
          .filter(({ provider, model }) => !priced.has(`${provider.id}\u0000${model.upstream_id}`))
          .map(({ provider, model }) => ({
            modelId: model.id,
            providerId: provider.id,
            providerName: provider.name,
            upstreamId: model.upstream_id,
            displayName: model.display_name,
            enabled: model.enabled,
            sitePaid: model.paid,
          })),
        providers: state.providers.map((provider) => ({
          id: provider.id,
          name: provider.name,
          enabled: provider.enabled,
        })),
        policies: Object.entries(billing.policies).map(([providerId, policy]) => ({
          providerId,
          providerName: providerName(providerId),
          missingUsagePolicy: policy.missing_usage_policy,
          priceAdjustmentPercent: policy.price_adjustment_percent,
          minRequestCredits: policy.min_request_credits,
          notes: null,
          updatedAt: null,
        })),
        settings: {
          creditsPerUsd: billing.credits_per_usd,
          marginPercent: billing.billing_margin_percent,
          creditQuantum: billing.billing_credit_quantum,
          minRequestCredits: billing.billing_min_request_credits,
          missingUsagePolicy: billing.billing_missing_usage_policy,
          estimateCharsPerToken: billing.billing_estimate_chars_per_token,
        },
      } as T;
    }

    if (!id && method === "POST") {
      const providerId = text(body.providerId, "");
      const upstreamId = text(body.upstreamId, "");
      if (!providerId || !upstreamId) fail(400, "Provider and upstream model id are required.");
      if (pricing.some((row) => row.provider_id === providerId && row.upstream_id === upstreamId)) {
        fail(409, "A price for this provider and model already exists.");
      }
      const row: MockPrice = {
        id: `mock-price-${pricing.length + 1}-${Date.now().toString(36)}`,
        provider_id: providerId,
        model_id: typeof body.modelId === "string" && body.modelId ? body.modelId : null,
        upstream_id: upstreamId,
        input_per_mtok: text(body.inputPerMtok, "0"),
        output_per_mtok: text(body.outputPerMtok, "0"),
        cached_input_per_mtok: typeof body.cachedInputPerMtok === "string" ? body.cachedInputPerMtok : null,
        cache_write_per_mtok: typeof body.cacheWritePerMtok === "string" ? body.cacheWritePerMtok : null,
        reasoning_per_mtok: typeof body.reasoningPerMtok === "string" ? body.reasoningPerMtok : null,
        pricing_source: text(body.pricingSource, "preview"),
        last_verified_at: typeof body.lastVerifiedAt === "string" ? body.lastVerifiedAt : null,
        enabled: body.enabled !== false,
        use_provider_reported_cost: body.useProviderReportedCost === true,
        notes: typeof body.notes === "string" ? body.notes : null,
        updated_at: new Date().toISOString(),
      };
      pricing.unshift(row);
      await save();
      return { entry: serialize(row) } as T;
    }

    if (id === "settings" && (method === "PATCH" || method === "POST")) {
      billing.credits_per_usd = text(body.creditsPerUsd, billing.credits_per_usd);
      billing.billing_margin_percent = text(body.billingMarginPercent, billing.billing_margin_percent);
      billing.billing_credit_quantum = text(body.billingCreditQuantum, billing.billing_credit_quantum);
      billing.billing_min_request_credits = text(body.billingMinRequestCredits, billing.billing_min_request_credits);
      billing.billing_missing_usage_policy = text(body.billingMissingUsagePolicy, billing.billing_missing_usage_policy);
      billing.billing_estimate_chars_per_token = text(
        body.billingEstimateCharsPerToken,
        billing.billing_estimate_chars_per_token,
      );
      await save();
      return { settings: billing } as T;
    }

    if (id === "usage" && method === "GET") {
      const settlement = url.searchParams.get("settlement") ?? "";
      const events = [
        { id: "mock-ev-1", model: "gpt-4o-mini", provider: "OpenHarnex", in: 1280, out: 412, cached: 0, reasoning: 0, cost: "0.000439", credits: "0.043900", usageSource: "actual", settlementStatus: "settled", flags: [] },
        { id: "mock-ev-2", model: "gpt-4o-mini", provider: "OpenHarnex", in: 412, out: 0, cached: 1024, reasoning: 0, cost: "0.000072", credits: "0.007200", usageSource: "actual", settlementStatus: "settled", flags: [] },
        { id: "mock-ev-3", model: "claude-haiku-5.5", provider: "open", in: 2380, out: 96, cached: 0, reasoning: 0, cost: "0.000000", credits: "0.136800", usageSource: "estimated", settlementStatus: "uncertain", flags: ["interrupted", "missing_usage:output", "policy:estimate_conservative"] },
        { id: "mock-ev-4", model: "deepseek-v4.1-flash-1017", provider: "harnex", in: 0, out: 0, cached: 0, reasoning: 0, cost: "0.000000", credits: "0.000000", usageSource: "none", settlementStatus: "released", flags: [] },
      ].filter((event) => !settlement || event.settlementStatus === settlement);
      const total = (pick: (event: (typeof events)[number]) => string) =>
        events.reduce((sum, event) => sum + Number(pick(event)), 0);
      return {
        days: 30,
        limit: 100,
        totals: {
          requests: events.length,
          costUsd: total((event) => event.cost).toFixed(12),
          estimatedCostUsd: total((event) => event.cost).toFixed(12),
          credits: total((event) => event.credits).toFixed(6),
          estimatedCredits: total((event) => event.credits).toFixed(6),
          actual: events.filter((event) => event.usageSource === "actual").length,
          partial: 0,
          estimated: events.filter((event) => event.usageSource === "estimated").length,
          uncertain: events.filter((event) => event.settlementStatus === "uncertain").length,
        },
        byModel: [],
        events: events.map((event, index) => ({
          id: event.id,
          userId: state.users[index % state.users.length]?.id ?? "mock-u1",
          providerName: event.provider,
          modelName: event.model,
          upstreamModelId: event.model,
          promptTokens: event.in,
          completionTokens: event.out,
          cachedTokens: event.cached,
          reasoningTokens: event.reasoning,
          cacheWriteTokens: 0,
          costUsd: event.cost,
          estimatedCostUsd: event.cost,
          estimatedCredits: event.credits,
          creditsCharged: event.credits,
          creditsPerUsd: billing.credits_per_usd,
          marginPercent: billing.billing_margin_percent,
          priceAdjustmentPercent: "0.000",
          usageSource: event.usageSource,
          settlementStatus: event.settlementStatus,
          billingFlags: event.flags,
          status: event.settlementStatus === "released" ? "error" : "ok",
          latencyMs: 850 + index * 120,
          createdAt: iso(index, 3),
        })),
      } as T;
    }

    if (id === "policies" && third && method === "PATCH") {
      if (!state.providers.some((provider) => provider.id === third)) fail(404, "Provider not found.");
      const policy = billing.policies[third] ?? {
        missing_usage_policy: null,
        price_adjustment_percent: "0.000",
        min_request_credits: null,
      };
      policy.missing_usage_policy =
        typeof body.missingUsagePolicy === "string" && body.missingUsagePolicy ? body.missingUsagePolicy : null;
      policy.price_adjustment_percent = text(body.priceAdjustmentPercent, policy.price_adjustment_percent);
      policy.min_request_credits =
        typeof body.minRequestCredits === "string" && body.minRequestCredits ? body.minRequestCredits : null;
      billing.policies[third] = policy;
      await save();
      return { policy: { providerId: third, ...policy } } as T;
    }

    if (id && (method === "PATCH" || method === "DELETE")) {
      const index = pricing.findIndex((row) => row.id === id);
      if (index < 0) fail(404, "Price not found.");
      if (method === "DELETE") {
        const [removed] = pricing.splice(index, 1);
        await save();
        return { deleted: removed.id } as T;
      }
      const row = pricing[index]!;
      if (typeof body.upstreamId === "string" && body.upstreamId.trim()) row.upstream_id = body.upstreamId.trim();
      if (typeof body.inputPerMtok === "string") row.input_per_mtok = body.inputPerMtok;
      if (typeof body.outputPerMtok === "string") row.output_per_mtok = body.outputPerMtok;
      const optionalText = (value: unknown) => (typeof value === "string" && value.trim() ? value : null);
      if ("cachedInputPerMtok" in body) row.cached_input_per_mtok = optionalText(body.cachedInputPerMtok);
      if ("cacheWritePerMtok" in body) row.cache_write_per_mtok = optionalText(body.cacheWritePerMtok);
      if ("reasoningPerMtok" in body) row.reasoning_per_mtok = optionalText(body.reasoningPerMtok);
      if (typeof body.pricingSource === "string") row.pricing_source = body.pricingSource;
      if ("lastVerifiedAt" in body) row.last_verified_at = optionalText(body.lastVerifiedAt);
      if (typeof body.enabled === "boolean") row.enabled = body.enabled;
      if (typeof body.useProviderReportedCost === "boolean") {
        row.use_provider_reported_cost = body.useProviderReportedCost;
      }
      if ("notes" in body) row.notes = optionalText(body.notes);
      row.updated_at = new Date().toISOString();
      await save();
      return { entry: serialize(row) } as T;
    }
  }

  if (area === "settings") {
    if (method === "GET") return { settings: state.settings } as T;
    if (method === "PATCH" || method === "POST") {
      if (typeof body.signupOpen === "boolean") state.settings.signup_open = body.signupOpen;
      if (body.defaultDailyTokenLimit === null || typeof body.defaultDailyTokenLimit === "number") {
        state.settings.default_daily_token_limit = body.defaultDailyTokenLimit as number | null;
      }
      if (body.defaultMonthlyTokenLimit === null || typeof body.defaultMonthlyTokenLimit === "number") {
        state.settings.default_monthly_token_limit = body.defaultMonthlyTokenLimit as number | null;
      }
      await save();
      return { settings: state.settings } as T;
    }
  }

  return undefined;
}
