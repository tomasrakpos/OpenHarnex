/**
 * Minimal Supabase REST/Auth client for Cloudflare Pages Functions.
 *
 * We deliberately avoid bundling a full client in the worker: these helpers
 * only need `fetch`, and using the service-role key here means RLS is bypassed
 * intentionally. The browser gets a separate anon-key client.
 */

export interface SupabaseEnv {
  SUPABASE_URL?: string;
  SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
}

export function supabaseUrl(env: SupabaseEnv): string {
  return (env.SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
}

export function supabaseConfigured(env: SupabaseEnv): boolean {
  return Boolean(supabaseUrl(env) && (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim());
}

/**
 * The public key used for calls that must carry a caller's own JWT.
 *
 * `SUPABASE_ANON_KEY` is the intended key, but a deployment can legitimately
 * have only the service key wired in (for example when the anon key was never
 * added to the Pages project). In that case `/auth/v1/user` still needs an
 * `apikey` header, so fall back to the service key instead of failing every
 * authenticated request with a 401 and leaving signed-in users with no profile.
 */
export function supabasePublicKey(env: SupabaseEnv): string {
  return (env.SUPABASE_ANON_KEY ?? "").trim() || (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
}

/**
 * Legacy Supabase keys (`anon` / `service_role`) are JWTs ("eyJ…"). The new
 * `sb_secret_…` / `sb_publishable_…` keys are opaque and are NOT JWTs.
 */
export function isLegacyJwtKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.startsWith("eyJ") && trimmed.split(".").length === 3;
}

/**
 * Headers for a service-role REST/Realtime call.
 *
 * The key always goes in `apikey`. `Authorization: Bearer <key>` is added only
 * for a legacy JWT service_role key: Supabase rejects an opaque `sb_secret_…`
 * key in the Bearer slot (it is not a JWT), which previously made every admin
 * database read fail — empty user list, empty usage, "unconnected" providers.
 * See https://supabase.com/docs/guides/api/api-keys.
 */
export function supabaseServiceHeaders(env: SupabaseEnv): Headers {
  const key = (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const headers = new Headers({
    apikey: key,
    "Content-Type": "application/json",
  });
  if (isLegacyJwtKey(key)) headers.set("Authorization", `Bearer ${key}`);
  return headers;
}

/** Non-secret description of the configured service key, for diagnostics. */
export function serviceKeyKind(env: SupabaseEnv): "missing" | "secret" | "legacy_jwt" | "publishable" | "unknown" {
  const key = (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  if (!key) return "missing";
  if (key.startsWith("sb_secret_")) return "secret";
  if (key.startsWith("sb_publishable_")) return "publishable";
  if (isLegacyJwtKey(key)) return "legacy_jwt";
  return "unknown";
}

/**
 * A failed PostgREST call. `message` keeps the upstream text (never the key);
 * `status` / `code` let handlers return an actionable error instead of a
 * generic 500.
 */
export class SupabaseRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly hint: string | null;
  constructor(message: string, status: number, code: string | null = null, hint: string | null = null) {
    super(message);
    this.name = "SupabaseRequestError";
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

const serviceHeaders = supabaseServiceHeaders;

const SB_REST_TIMEOUT_MS = 10_000;
const SB_AUTH_TIMEOUT_MS = 8_000;
const SB_BROADCAST_TIMEOUT_MS = 2_500;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const callerSignal = init.signal;
  const onAbort = () => controller.abort();
  callerSignal?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener("abort", onAbort);
  }
}

/** Service-role REST call. Never expose the response of a secrets table. */
export async function sbFetch(
  env: SupabaseEnv,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const url = `${supabaseUrl(env)}/rest/v1/${path.replace(/^\/+/, "")}`;
  const headers = serviceHeaders(env);
  if (init.headers) new Headers(init.headers).forEach((value, key) => headers.set(key, value));
  return fetchWithTimeout(url, { ...init, headers, cache: "no-store" }, SB_REST_TIMEOUT_MS);
}

export async function sbJson<T>(
  env: SupabaseEnv,
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await sbFetch(env, path, init);
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const body = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
    const message =
      typeof body.message === "string"
        ? body.message
        : `Supabase request failed (${response.status}).`;
    throw new SupabaseRequestError(
      message,
      response.status,
      typeof body.code === "string" ? body.code : null,
      typeof body.hint === "string" ? body.hint : null,
    );
  }
  return payload as T;
}

export function eq(value: string | number | boolean): string {
  return `eq.${encodeURIComponent(String(value))}`;
}

/** Authenticate a browser bearer token against Supabase Auth. */
export async function verifyAccessToken(
  request: Request,
  env: SupabaseEnv,
): Promise<{ id: string; email: string; displayName?: string } | null> {
  const header = request.headers.get("Authorization") ?? "";
  const token = header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
  if (!token || !supabaseUrl(env)) return null;
  const apiKey = supabasePublicKey(env);
  if (!apiKey) return null;
  try {
    const response = await fetchWithTimeout(
      `${supabaseUrl(env)}/auth/v1/user`,
      {
        headers: { apikey: apiKey, Authorization: `Bearer ${token}` },
        cache: "no-store",
      },
      SB_AUTH_TIMEOUT_MS,
    );
    if (!response.ok) return null;
    const user = (await response.json()) as {
      id?: string;
      email?: string;
      user_metadata?: { display_name?: string; full_name?: string };
    };
    if (!user.id || !user.email) return null;
    return {
      id: user.id,
      email: user.email.toLowerCase(),
      displayName: user.user_metadata?.display_name ?? user.user_metadata?.full_name,
    };
  } catch {
    return null;
  }
}

export function adminEmails(env: SupabaseEnv & { ADMIN_EMAILS?: string }): string[] {
  return (env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Broadcast catalog change to connected clients via Supabase Realtime.
 * Bounded to 2.5s and swallows errors so handlers can safely `await` it
 * before returning (Cloudflare Workers cancels un-awaited floating fetches).
 */
export async function broadcastCatalogChange(env: SupabaseEnv): Promise<void> {
  if (!supabaseConfigured(env)) return;
  try {
    await fetchWithTimeout(
      `${supabaseUrl(env)}/realtime/v1/api/broadcast`,
      {
        method: "POST",
        headers: serviceHeaders(env),
        body: JSON.stringify({
          messages: [{ topic: "catalog", event: "catalog-changed", payload: { at: Date.now() } }],
        }),
        cache: "no-store",
      },
      SB_BROADCAST_TIMEOUT_MS,
    );
  } catch {
    // Realtime is best-effort; clients also poll on focus.
  }
}
