// Shared server logic modelsHandler; update API callers when changing its contract.
import { sbJson, supabaseConfigured, type SupabaseEnv } from "./supabase";
import { apiHeaders, jsonError, clientIp, rejectedOrigin, type SecurityEnv } from "../security";
import { enforceRateLimit } from "./rateLimit";
import type { HandlerContext } from "./background";
import { resolveApiTokenAuth } from "./tokenAuth";

export type ModelsEnv = SupabaseEnv &
  SecurityEnv & {
    ADMIN_EMAILS?: string;
    RATE_LIMIT_BACKEND?: string;
  };

interface CatalogRow {
  id: string;
  display_name: string;
  context_window: number | null;
  capabilities: string[] | null;
  tier: string | null;
  pricing?: string | null;
  upstream_verified: boolean;
  site_paid?: boolean;
  providers: { enabled?: boolean; is_public_selectable?: boolean | null } | null;
}

export interface PublicModel {
  id: string;
  displayName: string;
  providerName: "OpenHarnex";
  capabilities: string[];
  contextWindow?: number;
  tier: "free" | "paid" | "unknown";
  pricing: "free" | "paid" | "unknown";
  paid?: boolean;
  billingSource: "site";
  consumesCredits: true;
}

export async function handleModels(request: Request, env: ModelsEnv = {}, ctx: HandlerContext = {}): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
  if (request.method !== "GET") return jsonError(request, env, 405, "Method not allowed.");

  const limited = await enforceRateLimit(request, env, "models", clientIp(request, env), 120, 60_000, "Too many requests.");
  if (limited) return limited;

  // The catalog itself is public. When a personal API token is presented it must
  // be valid — a wrong or revoked token gets 401 instead of an anonymous 200, so
  // a client can tell a bad credential from an empty catalog, and the token's
  // usage is recorded. Requests without a token cost nothing extra.
  const tokenAuth = await resolveApiTokenAuth(request, env, ctx);
  if (tokenAuth.status === "rejected") return tokenAuth.response;

  let rows: CatalogRow[] = [];
  if (!supabaseConfigured(env)) {
    // The server holds no service-role key, so there is no database to read.
    // Answer with an empty catalog instead of a 500: the site stays usable and
    // `/api/admin/diagnostics` explains what is missing.
    return new Response(JSON.stringify({ data: [], meta: { at: Date.now(), version: 1, configured: false } }), {
      status: 200,
      headers: apiHeaders(request, env, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      }),
    });
  }
  // Public picker visibility: `providers.is_public_selectable` (migration 0011).
  // Router availability is intentionally NOT consulted here — a provider can be
  // hidden from users while remaining active for the router failover chain.
  // Any failure (e.g. pre-0011 schema without the column) falls back to the
  // legacy `enabled` flag so the catalog never breaks.
  const baseSelect =
    "catalog_models?select=id,display_name,context_window,capabilities,tier,pricing,upstream_verified,site_paid,providers!inner";
  try {
    rows = await sbJson<CatalogRow[]>(
      env,
      `${baseSelect}(is_public_selectable)&enabled=eq.true&upstream_verified=eq.true&providers.is_public_selectable=eq.true&order=display_name.asc`,
    );
  } catch {
    try {
      rows = await sbJson<CatalogRow[]>(
        env,
        `${baseSelect}(enabled)&enabled=eq.true&upstream_verified=eq.true&providers.enabled=eq.true&order=display_name.asc`,
      );
    } catch {
      try {
        rows = await sbJson<CatalogRow[]>(
          env,
          "catalog_models?select=id,display_name,context_window,capabilities,tier,upstream_verified,site_paid,providers!inner(enabled)&enabled=eq.true&upstream_verified=eq.true&providers.enabled=eq.true&order=display_name.asc",
        );
      } catch {
        rows = await sbJson<CatalogRow[]>(
          env,
          "catalog_models?select=id,display_name,context_window,capabilities,tier,upstream_verified,providers!inner(enabled)&enabled=eq.true&upstream_verified=eq.true&providers.enabled=eq.true&order=display_name.asc",
        );
      }
    }
  }

  const data: PublicModel[] = rows.map((row) => {
    const resolvedPricing: "free" | "paid" | "unknown" = row.site_paid
      ? "paid"
      : row.pricing === "free" || row.pricing === "paid" || row.pricing === "unknown"
        ? row.pricing
        : row.tier === "free" || row.tier === "paid"
          ? row.tier
          : "unknown";
    return {
      id: row.id,
      displayName: row.display_name,
      providerName: "OpenHarnex",
      capabilities: Array.isArray(row.capabilities) ? row.capabilities : ["text"],
      ...(row.context_window ? { contextWindow: row.context_window } : {}),
      tier: resolvedPricing,
      pricing: resolvedPricing,
      ...(row.site_paid ? { paid: true } : {}),
      billingSource: "site",
      consumesCredits: true,
    };
  });

  return new Response(JSON.stringify({ data, meta: { at: Date.now(), version: 1 } }), {
    status: 200,
    headers: apiHeaders(request, env, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    }),
  });
}
