/**
 * Centralized server-side 21st.dev MCP & external open-source registry handler (`/api/twentyfirst/*`).
 *
 * Security & architecture:
 * - Reads `API_KEY_21ST` / `TWENTYFIRST_TOKEN` strictly from server-side environment secrets.
 * - Never accepts, reads, logs, or returns browser-supplied 21st.dev API keys.
 * - Validates all outbound registry URLs with SSRF protections (`isPrivateHost`).
 * - Provides real MCP protocol diagnostics (`get_usage` / `tools/list`), bounded timeouts,
 *   rate limiting, in-memory TTL caching, and safe error classification.
 */

import { apiHeaders, clientIp, jsonError, rateLimit, readJsonBody, rejectedOrigin, type SecurityEnv } from "../security";
import { isPrivateHost } from "./urlGuard";

export interface TwentyFirstEnv extends SecurityEnv {
  API_KEY_21ST?: string;
  TWENTYFIRST_TOKEN?: string;
  TWENTYFIRST_BASE_URL?: string;
}

export type TwentyFirstDiagnosticStatus =
  | "connected"
  | "not_configured"
  | "invalid_credentials"
  | "rate_limited"
  | "network_error"
  | "service_unavailable";

export interface TwentyFirstDiagnosticResult {
  configured: boolean;
  source: "server" | "none";
  status: TwentyFirstDiagnosticStatus;
  authValid: boolean;
  message: string;
  latencyMs: number | null;
  retryAfterSec: number | null;
  usage: Record<string, unknown> | null;
  checkedAt: number;
}

const DEFAULT_21ST_BASE = "https://21st.dev";
const SVGL_API_BASE = "https://api.svgl.app";
const UPSTREAM_TIMEOUT_MS = 12_000;
const DIAGNOSTIC_TIMEOUT_MS = 8_000;
const MAX_CACHE_ENTRIES = 120;

interface CacheEntry<T> {
  at: number;
  ttlMs: number;
  value: T;
}

const serverCaches = {
  diagnostics: new Map<string, CacheEntry<TwentyFirstDiagnosticResult>>(),
  search: new Map<string, CacheEntry<unknown>>(),
  component: new Map<string, CacheEntry<unknown>>(),
  logos: new Map<string, CacheEntry<unknown>>(),
  registry: new Map<string, CacheEntry<unknown>>(),
};

export function clearTwentyFirstServerCaches(): void {
  serverCaches.diagnostics.clear();
  serverCaches.search.clear();
  serverCaches.component.clear();
  serverCaches.logos.clear();
  serverCaches.registry.clear();
}

function cacheGet<T>(map: Map<string, CacheEntry<T>>, key: string): T | null {
  const hit = map.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > hit.ttlMs) {
    map.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
  if (map.size >= MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { at: Date.now(), ttlMs, value });
}

function base21stUrl(env: TwentyFirstEnv): string {
  const raw = (env.TWENTYFIRST_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (raw && /^https:\/\/[a-z0-9.-]+$/i.test(raw)) return raw;
  return DEFAULT_21ST_BASE;
}

function cleanKey(raw: string | undefined | null): string | null {
  const val = (raw ?? "").trim();
  // Mirror @21st-dev/cli: retired `an_...` keys are ignored so they don't shadow valid keys.
  if (!val || val.startsWith("an_")) return null;
  return val.slice(0, 512);
}

/**
 * Resolves the centralized 21st.dev API key strictly from server environment secrets.
 * Browser headers are intentionally ignored.
 */
function resolveServerApiKey(env: TwentyFirstEnv): { key: string | null; source: "server" | "none" } {
  const serverKey = cleanKey(env.API_KEY_21ST) || cleanKey(env.TWENTYFIRST_TOKEN);
  if (serverKey) return { key: serverKey, source: "server" };
  return { key: null, source: "none" };
}

function keyFingerprint(key: string | null): string {
  if (!key) return "none";
  // Simple non-reversible bucket so diagnostics cache invalidates if server env changes without storing the secret.
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `k_${(h >>> 0).toString(36)}_${key.length}`;
}

function jsonOk(request: Request, env: TwentyFirstEnv, payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: apiHeaders(request, env, { "Content-Type": "application/json; charset=utf-8" }),
  });
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = UPSTREAM_TIMEOUT_MS): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

interface McpToolResponse {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

type McpCallOutcome =
  | { ok: true; result: McpToolResponse; latencyMs: number }
  | {
      ok: false;
      status: number;
      code: TwentyFirstDiagnosticStatus | "mcp_error";
      message: string;
      latencyMs: number;
      retryAfterSec: number | null;
    };

function parseRetryAfter(res: Response): number | null {
  const raw = res.headers.get("Retry-After");
  if (!raw) return null;
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? Math.min(3600, Math.ceil(sec)) : null;
}

async function call21stMcp(
  baseUrl: string,
  apiKey: string,
  method: "tools/call" | "tools/list",
  params: Record<string, unknown>,
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<McpCallOutcome> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetchWithTimeout(
      `${baseUrl}/api/mcp`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "x-api-key": apiKey,
          "x-21st-client": "openharnex-studio",
          "x-21st-client-version": "2.0.0",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params,
        }),
      },
      timeoutMs,
    );
  } catch (err) {
    const latencyMs = Date.now() - started;
    const isAbort = err instanceof Error && (err.name === "AbortError" || /abort|timeout/i.test(err.message));
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      code: "network_error",
      message: isAbort
        ? "Connection to 21st.dev timed out. Native and open-source components remain available."
        : "Network error reaching 21st.dev MCP service. Native and open-source components remain available.",
      latencyMs,
      retryAfterSec: null,
    };
  }

  const latencyMs = Date.now() - started;

  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      code: "invalid_credentials",
      message: "21st.dev rejected the centralized server API key (invalid or revoked credentials).",
      latencyMs,
      retryAfterSec: null,
    };
  }

  if (res.status === 429) {
    const retryAfterSec = parseRetryAfter(res);
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: retryAfterSec
        ? `21st.dev rate limit reached. Try again in ${retryAfterSec}s.`
        : "21st.dev rate limit reached. Try again shortly.",
      latencyMs,
      retryAfterSec,
    };
  }

  const body = (await res.json().catch(() => null)) as
    | { result?: McpToolResponse; error?: { message?: string; code?: number } }
    | null;

  if (res.status >= 500) {
    return {
      ok: false,
      status: 503,
      code: "service_unavailable",
      message: `21st.dev service is temporarily unavailable (HTTP ${res.status}).`,
      latencyMs,
      retryAfterSec: null,
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      code: "service_unavailable",
      message: body?.error?.message || `21st.dev MCP request failed (HTTP ${res.status}).`,
      latencyMs,
      retryAfterSec: null,
    };
  }

  if (!body || typeof body !== "object") {
    return {
      ok: false,
      status: 502,
      code: "service_unavailable",
      message: "21st.dev MCP returned a malformed response.",
      latencyMs,
      retryAfterSec: null,
    };
  }

  if (body.error) {
    const msg = body.error.message || "21st.dev MCP protocol error.";
    const lower = msg.toLowerCase();
    const code: Extract<McpCallOutcome, { ok: false }>["code"] =
      /unauth|invalid.*key|forbidden|credential|token/i.test(lower)
        ? "invalid_credentials"
        : /rate|quota|limit|too many/i.test(lower)
          ? "rate_limited"
          : "mcp_error";
    return {
      ok: false,
      status: code === "invalid_credentials" ? 401 : code === "rate_limited" ? 429 : 502,
      code,
      message: msg,
      latencyMs,
      retryAfterSec: null,
    };
  }

  return { ok: true, result: body.result ?? {}, latencyMs };
}

async function runMcpDiagnostics(
  baseUrl: string,
  auth: { key: string | null; source: "server" | "none" },
  bypassCache = false,
): Promise<TwentyFirstDiagnosticResult> {
  if (!auth.key) {
    return {
      configured: false,
      source: "none",
      status: "not_configured",
      authValid: false,
      message:
        "21st.dev server API key is not configured. Harnex Native and open-source components work without a key.",
      latencyMs: null,
      retryAfterSec: null,
      usage: null,
      checkedAt: Date.now(),
    };
  }

  const cacheKey = `${baseUrl}|${keyFingerprint(auth.key)}`;
  if (!bypassCache) {
    const cached = cacheGet(serverCaches.diagnostics, cacheKey);
    if (cached) return cached;
  }

  // Primary probe: official 21st.dev MCP `get_usage` tool
  const usageCheck = await call21stMcp(
    baseUrl,
    auth.key,
    "tools/call",
    { name: "get_usage", arguments: {} },
    DIAGNOSTIC_TIMEOUT_MS,
  );

  let result: TwentyFirstDiagnosticResult;
  if (usageCheck.ok) {
    if (!usageCheck.result.isError) {
      result = {
        configured: true,
        source: "server",
        status: "connected",
        authValid: true,
        message: "Connected to 21st.dev MCP via centralized server credentials.",
        latencyMs: usageCheck.latencyMs,
        retryAfterSec: null,
        usage: usageCheck.result.structuredContent ?? null,
        checkedAt: Date.now(),
      };
    } else {
      const text = usageCheck.result.content?.find((c) => c.type === "text")?.text || "21st.dev returned an MCP error.";
      const isAuth = /unauth|invalid.*key|forbidden/i.test(text);
      const isRate = /rate|quota|limit/i.test(text);
      result = {
        configured: true,
        source: "server",
        status: isAuth ? "invalid_credentials" : isRate ? "rate_limited" : "service_unavailable",
        authValid: false,
        message: text,
        latencyMs: usageCheck.latencyMs,
        retryAfterSec: null,
        usage: null,
        checkedAt: Date.now(),
      };
    }
  } else if (usageCheck.code === "mcp_error") {
    // Fallback probe: `tools/list` in case `get_usage` is unsupported by upstream MCP schema
    const listCheck = await call21stMcp(baseUrl, auth.key, "tools/list", {}, DIAGNOSTIC_TIMEOUT_MS);
    if (listCheck.ok) {
      result = {
        configured: true,
        source: "server",
        status: "connected",
        authValid: true,
        message: "Connected to 21st.dev MCP via centralized server credentials.",
        latencyMs: listCheck.latencyMs,
        retryAfterSec: null,
        usage: null,
        checkedAt: Date.now(),
      };
    } else {
      result = {
        configured: true,
        source: "server",
        status: listCheck.code === "mcp_error" ? "service_unavailable" : listCheck.code,
        authValid: false,
        message: listCheck.message,
        latencyMs: listCheck.latencyMs,
        retryAfterSec: listCheck.retryAfterSec,
        usage: null,
        checkedAt: Date.now(),
      };
    }
  } else {
    result = {
      configured: true,
      source: "server",
      status: usageCheck.code,
      authValid: false,
      message: usageCheck.message,
      latencyMs: usageCheck.latencyMs,
      retryAfterSec: usageCheck.retryAfterSec,
      usage: null,
      checkedAt: Date.now(),
    };
  }

  cacheSet(serverCaches.diagnostics, cacheKey, result, result.status === "connected" ? 45_000 : 15_000);
  return result;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : fallback;
}

function normalizeSearchItem(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const id = r.id ?? r.demo_id ?? r.demoId ?? r.slug ?? r.url;
  const name = asString(r.name) || asString(r.title) || asString(r.slug);
  if (!id && !name) return null;

  const author =
    typeof r.author === "string"
      ? r.author
      : r.author && typeof r.author === "object"
        ? asString((r.author as Record<string, unknown>).username) || asString((r.author as Record<string, unknown>).name)
        : asString(r.username);

  const slug = asString(r.slug) || asString(r.component_slug) || asString(r.componentSlug);
  const url = asString(r.url) || asString(r.componentUrl) || (author && slug ? `https://21st.dev/${author}/${slug}` : "");
  const installCommand =
    asString(r.installCommand) ||
    asString(r.install_command) ||
    (author && slug ? `npx shadcn@latest add "https://21st.dev/r/${author}/${slug}"` : "");

  const registryUrl =
    asString(r.registryUrl) ||
    asString(r.registry_url) ||
    (author && slug ? `https://21st.dev/r/${encodeURIComponent(author)}/${encodeURIComponent(slug)}` : "");

  const price = typeof r.price === "number" ? r.price : 0;
  const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string").slice(0, 12) : [];

  return {
    id: String(id ?? name),
    name: name || String(id),
    slug,
    author,
    demoName: asString(r.demoName) || asString(r.demo_name),
    description: asString(r.description),
    previewImage: asString(r.previewImage) || asString(r.preview_image) || asString(r.preview_url) || asString(r.image),
    videoUrl: asString(r.videoUrl) || asString(r.video_url),
    url,
    registryUrl,
    installCommand,
    type: asString(r.type, "component"),
    category: asString(r.category) || tags[0] || "other",
    tags,
    price,
    isPaid: Boolean(r.isPaid ?? r.is_paid ?? price > 0),
    downloads: typeof r.downloads === "number" ? r.downloads : typeof r.likes_count === "number" ? r.likes_count : undefined,
    sourceLabel: "21st.dev",
  };
}

function isAllowedRegistryUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:") return null;
    if (isPrivateHost(parsed.hostname)) return null;
    return parsed;
  } catch {
    return null;
  }
}

interface RawRegistryFile {
  path?: string;
  target?: string;
  content?: string;
  type?: string;
}

interface RawRegistryPayload {
  name?: string;
  title?: string;
  description?: string;
  author?: string;
  license?: string;
  dependencies?: string[];
  devDependencies?: string[];
  registryDependencies?: string[];
  files?: RawRegistryFile[];
  cssVars?: Record<string, Record<string, string>>;
  tailwind?: Record<string, unknown>;
}

async function fetchRegistryItem(
  _baseUrl: string,
  targetUrl: string,
  apiKey: string | null,
): Promise<{ ok: true; data: RawRegistryPayload } | { ok: false; status: number; code: string; message: string }> {
  const checked = isAllowedRegistryUrl(targetUrl);
  if (!checked) {
    return { ok: false, status: 400, code: "invalid_registry_url", message: "Invalid or unsafe registry URL." };
  }

  // Attach centralized server 21st API key ONLY when calling 21st.dev itself.
  const is21stHost = checked.hostname === "21st.dev" || checked.hostname.endsWith(".21st.dev");
  const headers: Record<string, string> = { Accept: "application/json" };
  let fetchUrl = checked.toString();
  if (is21stHost && apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["x-api-key"] = apiKey;
    if (!checked.searchParams.has("api_key") && checked.pathname.startsWith("/r/")) {
      const copy = new URL(fetchUrl);
      copy.searchParams.set("api_key", apiKey);
      fetchUrl = copy.toString();
    }
  }

  let res: Response;
  try {
    res = await fetchWithTimeout(fetchUrl, { method: "GET", headers });
  } catch (err) {
    const isAbort = err instanceof Error && (err.name === "AbortError" || /abort|timeout/i.test(err.message));
    return {
      ok: false,
      status: isAbort ? 504 : 502,
      code: "network_error",
      message: isAbort ? "Registry request timed out." : "Network error fetching registry component.",
    };
  }
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      status: res.status,
      code: "invalid_credentials",
      message: "Registry rejected server credentials or requires authentication.",
    };
  }
  if (res.status === 429) {
    return {
      ok: false,
      status: 429,
      code: "rate_limited",
      message: "Upstream registry rate limit reached.",
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      status: res.status >= 500 ? 503 : res.status,
      code: res.status >= 500 ? "service_unavailable" : "registry_error",
      message: `Registry returned HTTP ${res.status}.`,
    };
  }
  const data = (await res.json().catch(() => null)) as RawRegistryPayload | null;
  if (!data || typeof data !== "object") {
    return { ok: false, status: 502, code: "service_unavailable", message: "Registry returned invalid JSON." };
  }
  return { ok: true, data };
}

function normalizeFileRole(path: string, type?: string): "component" | "demo" | "style" | "util" {
  const lower = path.toLowerCase();
  if (lower.endsWith(".css")) return "style";
  if (lower.includes("demo")) return "demo";
  if (lower.includes("/lib/") || lower.endsWith("utils.ts") || lower.endsWith("utils.tsx")) return "util";
  if (type && type.includes("style")) return "style";
  return "component";
}

function parseMcpComponentText(text: string): Array<{ path: string; content: string; role: "component" | "demo" | "style" | "util" }> {
  const files: Array<{ path: string; content: string; role: "component" | "demo" | "style" | "util" }> = [];
  const blockRe =
    /(?:\/\/\s*([^\n]+\.(?:tsx|ts|jsx|js|css))|#+\s*([^\n]+\.(?:tsx|ts|jsx|js|css)))?\s*```(?:tsx|ts|jsx|js|css)?\n([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  let idx = 0;
  while ((match = blockRe.exec(text)) !== null) {
    const content = (match[3] ?? "").trim();
    if (!content) continue;
    const rawPath = (
      match[1] ||
      match[2] ||
      (idx === 0 ? "components/ui/component.tsx" : `components/ui/demo-${idx}.tsx`)
    ).trim();
    files.push({
      path: rawPath.replace(/^\/+/, ""),
      content,
      role: normalizeFileRole(rawPath),
    });
    idx++;
  }
  return files;
}

export async function handleTwentyFirst(request: Request, env: TwentyFirstEnv = {}): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");

  const ipLimit = rateLimit("twentyfirst", clientIp(request), 90, 60_000);
  if (!ipLimit.ok) {
    return jsonError(request, env, 429, "Too many requests. Please wait before retrying.", "rate_limited", {
      "Retry-After": String(ipLimit.retryAfter),
    });
  }

  const url = new URL(request.url);
  const subPath = url.pathname.replace(/^\/api\/twentyfirst\/?/, "").replace(/\/+$/, "");
  const baseUrl = base21stUrl(env);
  const auth = resolveServerApiKey(env);

  // 1. GET /api/twentyfirst/diagnostics (live MCP protocol check; never assumes key == valid)
  if (request.method === "GET" && subPath === "diagnostics") {
    const diagLimit = rateLimit("twentyfirst_diag", clientIp(request), 20, 60_000);
    if (!diagLimit.ok) {
      return jsonError(request, env, 429, "Diagnostic check rate limited.", "rate_limited", {
        "Retry-After": String(diagLimit.retryAfter),
      });
    }
    const fresh = url.searchParams.get("fresh") === "1";
    const diag = await runMcpDiagnostics(baseUrl, auth, fresh);
    return jsonOk(request, env, {
      ...diag,
      endpoints: {
        mcp: `${baseUrl}/api/mcp`,
        registry: `${baseUrl}/r`,
        svgl: SVGL_API_BASE,
      },
    });
  }

  // 1b. GET /api/twentyfirst/status
  if (request.method === "GET" && (subPath === "" || subPath === "status")) {
    const shouldDiagnose = url.searchParams.get("diagnose") === "1" || url.searchParams.get("checkUsage") === "1";
    if (shouldDiagnose) {
      const diag = await runMcpDiagnostics(baseUrl, auth, url.searchParams.get("fresh") === "1");
      return jsonOk(request, env, {
        ...diag,
        endpoints: {
          mcp: `${baseUrl}/api/mcp`,
          registry: `${baseUrl}/r`,
          svgl: SVGL_API_BASE,
        },
      });
    }
    const cachedDiag = auth.key
      ? cacheGet(serverCaches.diagnostics, `${baseUrl}|${keyFingerprint(auth.key)}`)
      : null;
    return jsonOk(request, env, {
      configured: auth.source === "server",
      source: auth.source,
      status: !auth.key ? "not_configured" : cachedDiag?.status ?? "unverified",
      authValid: cachedDiag ? cachedDiag.authValid : null,
      usage: cachedDiag?.usage ?? null,
      latencyMs: cachedDiag?.latencyMs ?? null,
      message: !auth.key
        ? "21st.dev server API key is not configured. Harnex Native and open-source components remain available."
        : cachedDiag?.message ?? "Server key present; run diagnostics to verify live MCP connectivity.",
      endpoints: {
        mcp: `${baseUrl}/api/mcp`,
        registry: `${baseUrl}/r`,
        svgl: SVGL_API_BASE,
      },
    });
  }

  // 1c. GET /api/twentyfirst/deps (serverless production fallback; Vite dev plugin handles local package.json)
  if (request.method === "GET" && subPath === "deps") {
    return jsonOk(request, env, {
      devInstallerAvailable: false,
      reactVersion: "18.3.1",
      dependencies: {},
    });
  }

  // 2. GET /api/twentyfirst/logos (SVGL open-source SVG catalog, zero key required)
  if (request.method === "GET" && subPath === "logos") {
    const q = (url.searchParams.get("search") ?? "").trim().slice(0, 80);
    const limit = Math.min(48, Math.max(1, Number(url.searchParams.get("limit") ?? "24") || 24));
    const cacheKey = `${q.toLowerCase()}|${limit}`;
    const cached = cacheGet(serverCaches.logos, cacheKey);
    if (cached) return jsonOk(request, env, cached);

    const target = q ? `${SVGL_API_BASE}?search=${encodeURIComponent(q)}` : `${SVGL_API_BASE}?limit=${limit}`;
    try {
      const res = await fetchWithTimeout(target, { headers: { Accept: "application/json" } });
      if (res.status === 404) {
        const empty = { results: [] };
        cacheSet(serverCaches.logos, cacheKey, empty, 120_000);
        return jsonOk(request, env, empty);
      }
      if (res.status === 429) {
        return jsonError(request, env, 429, "SVGL logo service rate limit reached.", "rate_limited");
      }
      if (!res.ok) {
        return jsonError(request, env, 502, `SVGL logo service returned HTTP ${res.status}.`, "service_unavailable");
      }
      const raw = (await res.json().catch(() => [])) as unknown;
      const items = Array.isArray(raw) ? raw.slice(0, limit) : [];
      const payload = { results: items };
      cacheSet(serverCaches.logos, cacheKey, payload, 300_000);
      return jsonOk(request, env, payload);
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonError(
        request,
        env,
        isAbort ? 504 : 502,
        isAbort ? "Logo service request timed out." : "Network error contacting SVGL logo service.",
        "network_error",
      );
    }
  }

  // 3. GET /api/twentyfirst/registry?namespace=<ns> (public/open-source community namespace lookup)
  if (request.method === "GET" && subPath === "registry") {
    const ns = (url.searchParams.get("namespace") ?? "").trim().replace(/^@/, "");
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(ns)) {
      return jsonError(request, env, 400, "Invalid registry namespace.", "invalid_namespace");
    }
    const cacheKey = `${baseUrl}|${ns.toLowerCase()}`;
    const cached = cacheGet(serverCaches.registry, cacheKey);
    if (cached) return jsonOk(request, env, cached);

    try {
      const res = await fetchWithTimeout(`${baseUrl}/api/registry/${encodeURIComponent(ns)}/items`, {
        headers: {
          Accept: "application/json",
          ...(auth.key ? { "x-api-key": auth.key } : {}),
        },
      });
      if (res.status === 404) {
        return jsonError(request, env, 404, `No registry called @${ns} was found.`, "not_found");
      }
      if (res.status === 429) {
        return jsonError(request, env, 429, "Registry lookup rate limit reached.", "rate_limited");
      }
      if (!res.ok) {
        return jsonError(request, env, 502, `Registry lookup failed (HTTP ${res.status}).`, "service_unavailable");
      }
      const data = (await res.json().catch(() => ({}))) as { items?: unknown[] };
      const items = Array.isArray(data.items)
        ? data.items
            .map((item) => {
              if (!item || typeof item !== "object") return null;
              const obj = item as Record<string, unknown>;
              const slug = asString(obj.slug) || asString(obj.name);
              if (!slug) return null;
              return {
                id: `${ns}/${slug}`,
                name: asString(obj.title) || asString(obj.name) || slug,
                slug,
                author: ns,
                description: asString(obj.description),
                previewImage: asString(obj.previewImage) || asString(obj.preview_image),
                url: `${baseUrl}/${ns}/${slug}`,
                registryUrl: `${baseUrl}/r/${encodeURIComponent(ns)}/${encodeURIComponent(slug)}`,
                installCommand: `npx shadcn@latest add "https://21st.dev/r/${ns}/${slug}"`,
                type: "component",
                category: asString(obj.category) || "other",
                tags: Array.isArray(obj.tags) ? obj.tags : [],
                price: 0,
                isPaid: false,
                sourceLabel: "Open Source Registry",
              };
            })
            .filter(Boolean)
        : [];
      const payload = { namespace: ns, results: items };
      cacheSet(serverCaches.registry, cacheKey, payload, 300_000);
      return jsonOk(request, env, payload);
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return jsonError(
        request,
        env,
        isAbort ? 504 : 502,
        isAbort ? "Registry lookup timed out." : "Network error reaching registry.",
        "network_error",
      );
    }
  }

  if (request.method !== "POST") return jsonError(request, env, 405, "Method not allowed.");
  const parsed = await readJsonBody(request);
  if (!parsed.ok) return jsonError(request, env, parsed.reason === "too-large" ? 413 : 400, "Invalid request body.");
  if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
    return jsonError(request, env, 400, "Expected JSON object body.", "invalid_body");
  }
  const body = parsed.value as Record<string, unknown>;

  // 4. POST /api/twentyfirst/search (centralized server-side 21st.dev MCP search)
  if (subPath === "search") {
    if (!auth.key) {
      return jsonError(
        request,
        env,
        503,
        "21st.dev catalog search requires a centralized server API key (`API_KEY_21ST`). Harnex Native and open-source components remain available.",
        "not_configured",
      );
    }
    const query = asString(body.query).trim().slice(0, 180) || "ui component";
    const type = asString(body.type, "component");
    const limit = Math.min(40, Math.max(1, Number(body.limit ?? 24) || 24));
    const args: Record<string, unknown> = {
      query,
      type: ["component", "theme", "template", "all"].includes(type) ? type : "component",
      limit,
    };
    if (typeof body.tag === "string" && body.tag.trim()) args.tag = body.tag.trim().slice(0, 60);
    if (typeof body.color === "string" && body.color.trim()) args.color = body.color.trim().slice(0, 30);
    if (typeof body.sort === "string" && body.sort.trim()) args.sort = body.sort.trim().slice(0, 30);
    if (typeof body.author === "string" && body.author.trim()) args.author = body.author.trim().slice(0, 60);
    if (typeof body.free === "boolean") args.free = body.free;

    const searchCacheKey = `${baseUrl}|${keyFingerprint(auth.key)}|${JSON.stringify(args)}`;
    const cached = cacheGet(serverCaches.search, searchCacheKey);
    if (cached) return jsonOk(request, env, cached);

    const mcp = await call21stMcp(baseUrl, auth.key, "tools/call", { name: "search", arguments: args });
    if (!mcp.ok) {
      return jsonError(
        request,
        env,
        mcp.status,
        mcp.message,
        mcp.code,
        mcp.retryAfterSec ? { "Retry-After": String(mcp.retryAfterSec) } : {},
      );
    }
    if (mcp.result.isError) {
      const msg = mcp.result.content?.find((c) => c.type === "text")?.text || "21st.dev search failed.";
      return jsonError(request, env, 502, msg, "mcp_tool_error");
    }

    const rawResults = Array.isArray(mcp.result.structuredContent?.results)
      ? mcp.result.structuredContent!.results
      : [];
    const results = rawResults.map(normalizeSearchItem).filter(Boolean);
    const payload = {
      query,
      total: results.length,
      results,
      quota: mcp.result.structuredContent?.quota ?? null,
    };
    cacheSet(serverCaches.search, searchCacheKey, payload, 180_000);
    return jsonOk(request, env, payload);
  }

  // 5. POST /api/twentyfirst/component
  if (subPath === "component") {
    const id = body.id !== undefined && body.id !== null ? String(body.id).trim().slice(0, 200) : "";
    const author = asString(body.author).trim().slice(0, 80);
    const slug = asString(body.slug).trim().slice(0, 120);
    const explicitRegistryUrl = asString(body.registryUrl).trim().slice(0, 500);

    // Path A: Direct shadcn / 21st / open-source registry JSON URL (works for public registries with or without server key)
    const directUrl =
      explicitRegistryUrl ||
      (author && slug ? `${baseUrl}/r/${encodeURIComponent(author)}/${encodeURIComponent(slug)}` : "");

    if (directUrl && !id) {
      const compCacheKey = `reg|${directUrl}|${auth.key ? "auth" : "anon"}`;
      const cached = cacheGet(serverCaches.component, compCacheKey);
      if (cached) return jsonOk(request, env, cached);

      const visited = new Set<string>();
      const allFiles: Array<{ path: string; content: string; role: "component" | "demo" | "style" | "util" }> = [];
      const deps = new Set<string>();
      const devDeps = new Set<string>();
      const regDeps = new Set<string>();
      const cssVars: Record<string, string> = {};
      let primaryMeta: RawRegistryPayload | null = null;

      const queue: Array<{ url: string; depth: number }> = [{ url: directUrl, depth: 0 }];
      while (queue.length > 0 && visited.size < 12) {
        const next = queue.shift()!;
        if (visited.has(next.url) || next.depth > 3) continue;
        visited.add(next.url);

        const fetched = await fetchRegistryItem(baseUrl, next.url, auth.key);
        if (!fetched.ok) {
          if (next.depth === 0) {
            return jsonError(request, env, fetched.status, fetched.message, fetched.code);
          }
          continue;
        }
        const item = fetched.data;
        if (!primaryMeta) primaryMeta = item;
        for (const d of item.dependencies ?? []) if (typeof d === "string") deps.add(d);
        for (const d of item.devDependencies ?? []) if (typeof d === "string") devDeps.add(d);
        for (const rd of item.registryDependencies ?? []) {
          if (typeof rd !== "string") continue;
          regDeps.add(rd);
          if (/^https:\/\//i.test(rd)) queue.push({ url: rd, depth: next.depth + 1 });
          else if (/^[a-z0-9-]+\/[a-z0-9-]+$/i.test(rd)) {
            queue.push({ url: `${baseUrl}/r/${rd}`, depth: next.depth + 1 });
          }
        }
        if (item.cssVars && typeof item.cssVars === "object") {
          for (const scope of Object.values(item.cssVars)) {
            if (scope && typeof scope === "object") {
              for (const [k, v] of Object.entries(scope)) {
                if (typeof v === "string") cssVars[k] = v;
              }
            }
          }
        }
        for (const f of item.files ?? []) {
          const p = (f.target || f.path || "").replace(/^\/+/, "");
          if (!p || typeof f.content !== "string") continue;
          if (!allFiles.some((existing) => existing.path === p)) {
            allFiles.push({
              path: p,
              content: f.content,
              role: normalizeFileRole(p, f.type),
            });
          }
        }
      }

      if (!primaryMeta || allFiles.length === 0) {
        return jsonError(request, env, 404, "No component source files found in registry payload.", "empty_component");
      }

      const payload = {
        id: id || `${author || "registry"}/${slug || primaryMeta.name || "component"}`,
        name: primaryMeta.title || primaryMeta.name || slug || "Imported Component",
        author: primaryMeta.author || author,
        slug: slug || primaryMeta.name || "",
        description: primaryMeta.description || "",
        license: primaryMeta.license || "MIT / Community Registry",
        url: author && slug ? `${baseUrl}/${author}/${slug}` : directUrl,
        dependencies: Array.from(deps),
        devDependencies: Array.from(devDeps),
        registryDependencies: Array.from(regDeps),
        cssVars,
        files: allFiles,
        locked: false,
      };
      cacheSet(serverCaches.component, compCacheKey, payload, 300_000);
      return jsonOk(request, env, payload);
    }

    // Path B: Centralized server-side 21st.dev MCP `get_component` (by search demo ID)
    if (!auth.key) {
      return jsonError(
        request,
        env,
        503,
        "21st.dev server API key is not configured for MCP component retrieval. Public registry URLs and Harnex Native components remain available.",
        "not_configured",
      );
    }
    if (!id) {
      return jsonError(request, env, 400, "Provide a component id or registryUrl.", "missing_id");
    }

    const mcpCacheKey = `mcp|${baseUrl}|${keyFingerprint(auth.key)}|${id}`;
    const cached = cacheGet(serverCaches.component, mcpCacheKey);
    if (cached) return jsonOk(request, env, cached);

    const mcp = await call21stMcp(baseUrl, auth.key, "tools/call", { name: "get_component", arguments: { id } });
    if (!mcp.ok) {
      return jsonError(
        request,
        env,
        mcp.status,
        mcp.message,
        mcp.code,
        mcp.retryAfterSec ? { "Retry-After": String(mcp.retryAfterSec) } : {},
      );
    }

    const sc = (mcp.result.structuredContent ?? {}) as Record<string, unknown>;
    const text = mcp.result.content?.find((c) => c.type === "text")?.text ?? "";
    if (sc.locked) {
      return jsonOk(request, env, {
        id,
        locked: true,
        upgradeUrl: asString(sc.upgradeUrl, `${baseUrl}/pricing`),
        message: text || "Component retrieval quota reached or paid component locked.",
        quota: sc.quota ?? null,
      });
    }
    if (sc.found === false || mcp.result.isError) {
      return jsonError(request, env, 404, text || "Component not found on 21st.dev.", "not_found");
    }

    const compObj = (sc.component && typeof sc.component === "object" ? sc.component : sc) as Record<string, unknown>;
    let files: Array<{ path: string; content: string; role: "component" | "demo" | "style" | "util" }> = [];
    if (Array.isArray(sc.files)) {
      files = (sc.files as RawRegistryFile[])
        .filter((f) => typeof f.content === "string")
        .map((f, i) => {
          const p = (f.target || f.path || `components/ui/component-${i}.tsx`).replace(/^\/+/, "");
          return { path: p, content: f.content!, role: normalizeFileRole(p, f.type) };
        });
    }
    const componentCode = asString(compObj.code) || asString(sc.code);
    const demoCode = asString(compObj.demoCode) || asString(compObj.demo_code) || asString(sc.demoCode);
    if (!files.length && componentCode) {
      files.push({
        path: `components/ui/${asString(compObj.slug, "component")}.tsx`,
        content: componentCode,
        role: "component",
      });
    }
    if (demoCode && !files.some((f) => f.role === "demo")) {
      files.push({
        path: `components/ui/${asString(compObj.slug, "component")}.demo.tsx`,
        content: demoCode,
        role: "demo",
      });
    }
    if (!files.length && text) {
      files = parseMcpComponentText(text);
    }

    const deps = Array.isArray(sc.dependencies)
      ? (sc.dependencies as string[])
      : Array.isArray(compObj.dependencies)
        ? (compObj.dependencies as string[])
        : [];
    const regDeps = Array.isArray(sc.registryDependencies)
      ? (sc.registryDependencies as string[])
      : Array.isArray(compObj.registryDependencies)
        ? (compObj.registryDependencies as string[])
        : [];

    const payload = {
      id,
      name: asString(compObj.name) || asString(sc.name) || `Component ${id}`,
      author: asString(compObj.author) || author,
      slug: asString(compObj.slug) || slug,
      description: asString(compObj.description) || asString(sc.description),
      license: asString(compObj.license, "See 21st.dev component license"),
      url: asString(compObj.url) || asString(sc.url) || (author && slug ? `${baseUrl}/${author}/${slug}` : baseUrl),
      dependencies: deps,
      registryDependencies: regDeps,
      files,
      demoCode,
      rawText: files.length ? undefined : text,
      quota: sc.quota ?? null,
      locked: false,
    };
    cacheSet(serverCaches.component, mcpCacheKey, payload, 300_000);
    return jsonOk(request, env, payload);
  }

  // 6. POST /api/twentyfirst/theme
  if (subPath === "theme") {
    if (!auth.key) {
      return jsonError(
        request,
        env,
        503,
        "21st.dev server API key is not configured for theme retrieval.",
        "not_configured",
      );
    }
    const id = asString(body.id).trim().slice(0, 120);
    if (!id) return jsonError(request, env, 400, "Theme id is required.", "missing_id");
    const mcp = await call21stMcp(baseUrl, auth.key, "tools/call", { name: "get_theme", arguments: { id } });
    if (!mcp.ok) return jsonError(request, env, mcp.status, mcp.message, mcp.code);
    const sc = (mcp.result.structuredContent ?? {}) as Record<string, unknown>;
    const text = mcp.result.content?.find((c) => c.type === "text")?.text ?? "";
    if (sc.found === false || mcp.result.isError) {
      return jsonError(request, env, 404, text || "Theme not found.", "not_found");
    }
    return jsonOk(request, env, {
      id,
      name: asString(sc.name, "21st Theme"),
      css: asString(sc.css) || text,
      url: asString(sc.url),
    });
  }

  return jsonError(request, env, 404, `Unknown /api/twentyfirst route: ${subPath}`);
}
