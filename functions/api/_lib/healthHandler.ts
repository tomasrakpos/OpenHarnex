// GET /api/health — liveness + dependency readiness probe for uptime monitors.
// Never returns secrets, versions of dependencies, or configuration values;
// only booleans and coarse status strings.
import { apiHeaders, type SecurityEnv } from "../security";
import { supabaseConfigured, supabasePublicKey, supabaseUrl, type SupabaseEnv } from "./supabase";

export type HealthEnv = SecurityEnv &
  SupabaseEnv & {
    MASTER_ENCRYPTION_KEY?: string;
    ADMIN_SESSION_SECRET?: string;
  };

const HEALTH_TIMEOUT_MS = 2500;

type CheckStatus = "ok" | "degraded" | "unconfigured";

async function probeSupabase(env: HealthEnv): Promise<CheckStatus> {
  if (!supabaseConfigured(env)) return "unconfigured";
  const apiKey = supabasePublicKey(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(`${supabaseUrl(env)}/auth/v1/health`, {
      headers: apiKey ? { apikey: apiKey } : {},
      cache: "no-store",
      signal: controller.signal,
    });
    await res.body?.cancel();
    return res.ok ? "ok" : "degraded";
  } catch {
    return "degraded";
  } finally {
    clearTimeout(timer);
  }
}

export async function handleHealth(request: Request, env: HealthEnv = {}): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(JSON.stringify({ error: { message: "Method not allowed.", status: 405 } }), {
      status: 405,
      headers: apiHeaders(request, env, { "Content-Type": "application/json; charset=utf-8", Allow: "GET, HEAD" }),
    });
  }
  const started = Date.now();
  const database = await probeSupabase(env);
  const checks = {
    database,
    encryption: (env.MASTER_ENCRYPTION_KEY ?? "").trim() ? "ok" : "unconfigured",
    adminSessions: (env.ADMIN_SESSION_SECRET ?? "").trim() ? "ok" : "unconfigured",
  } as const;
  const status = database === "degraded" ? "degraded" : "ok";
  const body = {
    status,
    time: new Date().toISOString(),
    latencyMs: Date.now() - started,
    checks,
  };
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status: status === "ok" ? 200 : 503,
    headers: apiHeaders(request, env, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    }),
  });
}
