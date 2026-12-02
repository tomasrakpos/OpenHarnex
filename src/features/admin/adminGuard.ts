/**
 * Admin route guard decisions for `/admin`.
 *
 * The dashboard is rendered only after the server has confirmed the admin
 * token (`GET /api/admin/diagnostics` answered 2xx). Everything else keeps the
 * page on the bare password form or sends the visitor back to `/`.
 */

import { ApiError } from "@/lib/api";

/** Fired by `apiFetch` when any `/api/admin/*` call is rejected as unauthorized. */
export const ADMIN_UNAUTHORIZED_EVENT = "openharnex:admin-unauthorized";

export type LoginFailure =
  /** Wrong password / unauthorized: leave the admin route entirely. */
  | { kind: "redirect" }
  /** Not an authorization failure (rate limit, not configured, offline): stay on the form. */
  | { kind: "message"; reason: "rate_limited" | "not_configured" | "other"; message?: string };

export function classifyLoginFailure(error: unknown): LoginFailure {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) return { kind: "redirect" };
    if (error.status === 429) return { kind: "message", reason: "rate_limited" };
    if (error.code === "admin_not_configured" || error.status === 503) {
      return { kind: "message", reason: "not_configured" };
    }
    return { kind: "message", reason: "other", message: error.message };
  }
  return { kind: "message", reason: "other" };
}

export type VerifyFailure =
  /** The server rejected the stored token: clear it and leave `/admin`. */
  | "redirect"
  /** The server could not be asked (offline / 5xx): stay locked, never show the dashboard. */
  | "locked";

export function classifyVerifyFailure(error: unknown): VerifyFailure {
  if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return "redirect";
  return "locked";
}

/** Milliseconds until the token expires (0 when already expired / invalid). */
export function msUntilExpiry(expiresAt: string, now = Date.now()): number {
  const at = new Date(expiresAt).getTime();
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, at - now);
}

/** Leave the admin route without keeping `/admin` in history. */
export function redirectHome(): void {
  window.location.replace("/");
}
