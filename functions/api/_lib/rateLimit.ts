/**
 * Rate limiting for the API handlers.
 *
 * Two layers:
 *   1. The isolate-local sliding window in `../security` — free, instant, and
 *      the first line of defence. It is per-colo/per-isolate, so a distributed
 *      attacker or a busy deployment can exceed it.
 *   2. An optional shared counter in Supabase (`public.check_rate_limit`, added
 *      by migration 0017) for the scopes that cost money or can be abused
 *      anonymously. Enabled with `RATE_LIMIT_BACKEND=supabase` (critical
 *      scopes) or `supabase-all` (every scope).
 *
 * The shared counter fails open: if the RPC is missing or unreachable the
 * in-memory result stands, so a database hiccup can never take the API down.
 */

import { clientIp, jsonError, rateLimit, type SecurityEnv } from "../security";
import { sbJson, supabaseConfigured, type SupabaseEnv } from "./supabase";

export interface RateLimitEnv extends SupabaseEnv, SecurityEnv {
  /**
   * `memory` (default), `supabase` (shared counter for the critical scopes
   * below) or `supabase-all` (shared counter for every scope).
   */
  RATE_LIMIT_BACKEND?: string;
}

/**
 * Scopes that spend money, hand out credentials, or are reachable without a
 * session. These get the shared counter when `RATE_LIMIT_BACKEND=supabase`.
 */
export const CRITICAL_SCOPES = new Set([
  "server-chat",
  "server-chat-user",
  "api-token",
  "api-token-invalid",
  "coarena-chat",
  "coarena-models",
  "coarena-status",
  "proxy",
  "preview-intent",
  "provider-inspect",
  "provider-inspect-anon",
  "auth-signup",
  "auth-login",
  "auth-reset",
  "auth-reset-email",
  "admin-login",
  "admin-provider-verify",
]);

export type RateLimitDecision = { ok: true; retryAfter: 0 } | { ok: false; retryAfter: number };

export function distributedLimiterEnabled(env: RateLimitEnv, scope: string): boolean {
  const backend = (env.RATE_LIMIT_BACKEND ?? "").trim().toLowerCase();
  if (backend === "supabase-all") return supabaseConfigured(env);
  if (backend === "supabase") return supabaseConfigured(env) && CRITICAL_SCOPES.has(scope);
  return false;
}

interface SharedDecision {
  allowed: boolean;
  retry_after: number;
}

let warnedMissingRpc = false;

/** Ask the shared counter whether this key may proceed. Fails open. */
async function sharedDecision(
  env: RateLimitEnv,
  scope: string,
  key: string,
  limit: number,
  windowMs: number,
): Promise<SharedDecision | null> {
  try {
    const rows = await sbJson<SharedDecision[]>(env, "rpc/check_rate_limit", {
      method: "POST",
      body: JSON.stringify({
        p_scope: scope,
        p_key: key,
        p_limit: limit,
        p_window_seconds: Math.max(1, Math.ceil(windowMs / 1000)),
      }),
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    if (!row || typeof row.allowed !== "boolean") return null;
    return { allowed: row.allowed, retry_after: Number(row.retry_after) || 0 };
  } catch (error) {
    if (!warnedMissingRpc) {
      warnedMissingRpc = true;
      const message = error instanceof Error ? error.message : String(error);
      // Most likely cause: migration 0017 has not been applied. Keep the
      // in-memory limiter as the only gate instead of failing every request.
      console.warn(`[rate-limit] shared counter unavailable, falling back to memory: ${message}`);
    }
    return null;
  }
}

/**
 * Count one request against `scope` and decide whether it may proceed.
 * `key` defaults to the platform-verified client address.
 */
export async function checkRateLimit(
  request: Request,
  env: RateLimitEnv,
  scope: string,
  key: string | undefined,
  limit: number,
  windowMs: number,
): Promise<RateLimitDecision> {
  const bucketKey = key ?? clientIp(request, env);
  const local = rateLimit(scope, bucketKey, limit, windowMs);
  if (!local.ok) return { ok: false, retryAfter: local.retryAfter };

  if (!distributedLimiterEnabled(env, scope)) return { ok: true, retryAfter: 0 };

  const shared = await sharedDecision(env, scope, bucketKey, limit, windowMs);
  if (!shared) return { ok: true, retryAfter: 0 };
  if (shared.allowed) return { ok: true, retryAfter: 0 };
  return {
    ok: false,
    retryAfter: shared.retry_after > 0 ? shared.retry_after : Math.max(1, Math.ceil(windowMs / 1000)),
  };
}

/**
 * Convenience wrapper for handlers: returns a ready-to-send 429 response
 * (with `Retry-After`) when the caller is over the limit, or `null` otherwise.
 */
export async function enforceRateLimit(
  request: Request,
  env: RateLimitEnv,
  scope: string,
  key: string | undefined,
  limit: number,
  windowMs: number,
  message: string,
): Promise<Response | null> {
  const decision = await checkRateLimit(request, env, scope, key, limit, windowMs);
  if (decision.ok) return null;
  return jsonError(request, env, 429, message, "rate_limited", {
    "Retry-After": String(decision.retryAfter),
  });
}

/** Test-only: forget that the shared-counter warning was already emitted. */
export function resetRateLimitWarnings(): void {
  warnedMissingRpc = false;
}
