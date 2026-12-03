/**
 * Shared security helpers for the same-origin API endpoints.
 *
 * Used by both the Cloudflare Pages Functions and the Vite dev middleware, so
 * behaviour cannot drift between development and production.
 */

export interface SecurityEnv {
  ALLOWED_ORIGIN?: string;
  /**
   * Set to `true`/`1` when the deployment sits behind a reverse proxy that
   * rewrites `x-real-ip` / `x-forwarded-for` (nginx, Caddy, Fly, a container
   * runtime…). Only then are those headers trusted for rate-limit bucketing.
   */
  TRUST_PROXY?: string;
  /** Set automatically by Vercel (`VERCEL=1`); enables its edge-provided client IP header. */
  VERCEL?: string;
}

/** Request headers the browser may send through the same-origin endpoints. */
export const ALLOWED_REQUEST_HEADERS = [
  "accept",
  "authorization",
  "content-type",
  "http-referer",
  "x-title",
  "x-openrouter-title",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "anthropic-version",
  "anthropic-beta",
  "anthropic-dangerous-direct-browser-access",
  "openai-organization",
  "openai-project",
  "x-admin-key",
  "x-proxy-token",
  "x-requested-with",
].join(", ");

const LOCAL_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "http://localhost:4173", "http://127.0.0.1:4173"];

function parseOrigins(env: SecurityEnv): string[] {
  return (env.ALLOWED_ORIGIN ?? "")
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * CORS is limited to the configured site. With no configuration, the request's
 * own origin (same-origin deployment) plus the two Vite dev origins are
 * allowed. There is no wildcard fallback.
 */
/**
 * True when the Origin header names the very host serving this request. A site
 * calling its own API is never a cross-site request, so this is always allowed
 * (a custom domain, its www/apex twin served by the same deployment, or a
 * `*.pages.dev` preview URL each match their own host).
 */
export function isSameOriginRequest(request: Request, origin: string): boolean {
  let requestUrl: URL;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return false;
  }
  if (origin === requestUrl.origin) return true;
  // Behind TLS-terminating reverse proxies (e.g. e2b.app, Cloudflare Tunnel,
  // nginx) that forward plain HTTP without X-Forwarded-Proto, the browser's
  // Origin is https://<host> while request.url sees http://<host>. Matching
  // the exact host over https:// is strictly same-origin.
  try {
    const originUrl = new URL(origin);
    return originUrl.protocol === "https:" && originUrl.host.toLowerCase() === requestUrl.host.toLowerCase();
  } catch {
    // Malformed Origin header — reject.
    return false;
  }
}

export function allowedOrigin(request: Request, env: SecurityEnv): string | null {
  const origin = request.headers.get("Origin");
  if (!origin) return null;
  // Same-origin first: previously a configured ALLOWED_ORIGIN that missed the
  // exact deployed origin (www vs apex, a *.pages.dev preview, trailing
  // differences) made every admin/API call from the site itself fail with 403.
  if (isSameOriginRequest(request, origin)) return origin;
  const configured = parseOrigins(env);
  if (configured.length > 0) return configured.includes(origin) ? origin : null;
  if (LOCAL_ORIGINS.includes(origin)) return origin;
  return null;
}

export function rejectedOrigin(request: Request, env: SecurityEnv): boolean {
  const origin = request.headers.get("Origin");
  return Boolean(origin && !allowedOrigin(request, env));
}

export function apiHeaders(request: Request, env: SecurityEnv, extra?: Record<string, string>): Headers {
  const headers = new Headers({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    Vary: "Origin",
    ...extra,
  });
  const origin = allowedOrigin(request, env);
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    headers.set(
      "Access-Control-Allow-Headers",
      ALLOWED_REQUEST_HEADERS,
    );
    headers.set(
      "Access-Control-Expose-Headers",
      "X-OpenHarnex-Proxy, X-Billing-Source, X-Credits-Charged, X-Credits-Remaining, X-Preview-Intent, X-Preview-Category, X-Skill-Category, X-Skill-Id, X-Skill-Source, X-Skill-Mode, X-Skill-Names, X-Skill-Tokens",
    );
    headers.set("Access-Control-Max-Age", "600");
  }
  return headers;
}

export function jsonError(
  request: Request,
  env: SecurityEnv,
  status: number,
  message: string,
  code?: string,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = apiHeaders(request, env, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  return new Response(JSON.stringify({ error: { message, ...(code ? { code } : {}), status } }), {
    status,
    headers,
  });
}

/** Loose IPv4/IPv6 shape check: keeps spoofed junk out of the bucket keys. */
function normalizeAddress(value: string | null | undefined): string | null {
  const trimmed = (value ?? "").trim();
  if (!trimmed || trimmed.length > 64) return null;
  return /^[0-9a-fA-F:.]{3,64}$/.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** Last address of a comma-separated forwarding chain (the hop the edge observed). */
function lastAddress(header: string | null): string | null {
  if (!header) return null;
  const parts = header.split(",");
  return normalizeAddress(parts[parts.length - 1]);
}

function truthy(value: string | undefined): boolean {
  const normalized = (value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

/**
 * Client address for rate limiting.
 *
 * Only headers the hosting edge is known to overwrite are trusted:
 *   1. Cloudflare sets `cf-connecting-ip` and strips any client-supplied value.
 *   2. Vercel sets `x-vercel-forwarded-for`; it is honoured only when the
 *      runtime marks itself with `VERCEL=1` so that a client cannot inject the
 *      header against a Cloudflare or self-hosted deployment.
 *   3. `x-real-ip` / `x-forwarded-for` are spoofable and are read only when
 *      `TRUST_PROXY` is enabled for deployments behind a trusted proxy.
 *
 * When nothing can be trusted (local dev, an unrecognised runtime) every caller
 * shares the single `unknown-client` bucket. That used to be the case on
 * Vercel too, which turned every per-IP limit into a site-wide one.
 *
 * Production note: isolate memory is per-colo and short lived. `enforceRateLimit`
 * (functions/api/_lib/rateLimit.ts) can back the limiter with a shared Supabase
 * counter; Cloudflare Rate Limiting rules are the other option.
 */
export function clientIp(request: Request, env: SecurityEnv = {}): string {
  const cloudflare = normalizeAddress(request.headers.get("cf-connecting-ip"));
  if (cloudflare) return cloudflare;

  if (truthy(env.VERCEL)) {
    const vercel = lastAddress(request.headers.get("x-vercel-forwarded-for"));
    if (vercel) return vercel;
  }

  if (truthy(env.TRUST_PROXY)) {
    const real = normalizeAddress(request.headers.get("x-real-ip"));
    if (real) return real;
    const forwarded = lastAddress(request.headers.get("x-forwarded-for"));
    if (forwarded) return forwarded;
  }

  return "unknown-client";
}

interface Bucket {
  stamps: number[];
  lastSeen: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10_000;

/**
 * Sliding-window limiter kept in isolate memory. It is a cheap abuse guard in
 * front of the upstream quota; the real quota still lives at the provider.
 */
export function rateLimit(scope: string, ip: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const now = Date.now();
  const id = `${scope}:${ip}`;
  let bucket = buckets.get(id);
  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) {
      for (const [key, value] of buckets) {
        if (now - value.lastSeen > windowMs * 4) buckets.delete(key);
      }
    }
    bucket = { stamps: [], lastSeen: now };
    buckets.set(id, bucket);
  }
  bucket.lastSeen = now;
  bucket.stamps = bucket.stamps.filter((stamp) => now - stamp < windowMs);
  if (bucket.stamps.length >= limit) {
    const oldest = bucket.stamps[0] ?? now;
    return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
  }
  bucket.stamps.push(now);
  return { ok: true, retryAfter: 0 };
}

/**
 * The decision `rateLimit` would give for this key *without* recording the
 * call. Use it to lock a caller out once a failure budget is spent (for example
 * after too many wrong shared secrets), so the next attempt is refused even if
 * it happens to be correct.
 */
export function rateLimitPeek(scope: string, ip: string, limit: number, windowMs: number): { ok: boolean; retryAfter: number } {
  const bucket = buckets.get(`${scope}:${ip}`);
  if (!bucket) return { ok: true, retryAfter: 0 };
  const now = Date.now();
  const stamps = bucket.stamps.filter((stamp) => now - stamp < windowMs);
  if (stamps.length >= limit) {
    const oldest = stamps[0] ?? now;
    return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000)) };
  }
  return { ok: true, retryAfter: 0 };
}

/** Cap request bodies before parsing fresh JSON into memory. */
export const MAX_BODY_BYTES = 512 * 1024;

export async function readJsonBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: "too-large" | "invalid" }> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return { ok: false, reason: "too-large" };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) return { ok: false, reason: "too-large" };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}
