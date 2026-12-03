/**
 * Personal user API token endpoints:
 *   GET    /api/tokens      List the signed-in user's active tokens (prefix + metadata only)
 *   POST   /api/tokens      Create a new token (full secret returned once)
 *   DELETE /api/tokens/:id  Revoke a token owned by the signed-in user
 *
 * These endpoints are session-only: `resolveAuth` refuses an `oh_…` credential,
 * so a personal token can never list, create or revoke tokens — including itself.
 */
import { resolveAuth, type AuthEnv } from "./auth";
import type { HandlerContext } from "./background";
import { generateApiToken, type ApiTokenRow } from "./apiTokens";
import { eq, sbJson, supabaseConfigured } from "./supabase";
import { apiHeaders, clientIp, jsonError, readJsonBody, rejectedOrigin } from "../security";
import { enforceRateLimit, type RateLimitEnv } from "./rateLimit";

export interface PublicUserToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export const MAX_TOKENS_PER_USER = 10;

function toPublic(row: ApiTokenRow): PublicUserToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function json(request: Request, env: AuthEnv, data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ data }), {
    status,
    headers: apiHeaders(request, env, { "Content-Type": "application/json; charset=utf-8" }),
  });
}

const unavailable = (request: Request, env: AuthEnv): Response =>
  jsonError(request, env, 503, "Token service is temporarily unavailable. Please try again.", "tokens_unavailable", {
    "Retry-After": "15",
  });

export async function handleTokens(
  request: Request,
  env: AuthEnv & RateLimitEnv = {},
  ctx: HandlerContext = {},
): Promise<Response> {
  if (request.method === "OPTIONS") {
    if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: apiHeaders(request, env) });
  }
  if (rejectedOrigin(request, env)) return jsonError(request, env, 403, "Origin not allowed.");
  if (!supabaseConfigured(env)) {
    return jsonError(request, env, 503, "User accounts are not configured on this server.");
  }

  const limited = await enforceRateLimit(
    request,
    env,
    "user-tokens",
    clientIp(request, env),
    60,
    60_000,
    "Too many requests. Please wait a moment.",
  );
  if (limited) return limited;

  const auth = await resolveAuth(request, env, ctx);
  if (!auth) return jsonError(request, env, 401, "Sign in to manage tokens.");
  if (auth.profile.status !== "active") return jsonError(request, env, 403, "This account is blocked.");

  const url = new URL(request.url);
  const parts = url.pathname.replace(/^\/api\/tokens\/?/, "").split("/").filter(Boolean);
  const tokenId = parts[0];
  const method = request.method.toUpperCase();

  if (!tokenId && method === "GET") {
    try {
      const rows = await sbJson<ApiTokenRow[]>(
        env,
        `user_tokens?select=id,user_id,name,token_prefix,created_at,last_used_at,revoked_at&user_id=${eq(
          auth.profile.id,
        )}&revoked_at=is.null&order=created_at.desc`,
      );
      return json(request, env, { tokens: rows.map(toPublic) });
    } catch {
      // An unreadable list must not be reported as "you have no tokens": that
      // would invite the owner to recreate tokens while the originals still work.
      return unavailable(request, env);
    }
  }

  if (!tokenId && method === "POST") {
    const parsed = await readJsonBody(request);
    if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) {
      return jsonError(request, env, 400, "Invalid request body.");
    }
    const rawName = (parsed.value as { name?: unknown }).name;
    const name = typeof rawName === "string" ? rawName.trim().slice(0, 64) : "";
    if (!name) return jsonError(request, env, 400, "Enter a name for the token.");

    // Fail closed on the cap: if the count cannot be read, do not mint a token
    // that might exceed it.
    let existing: Pick<ApiTokenRow, "id">[];
    try {
      existing = await sbJson<Pick<ApiTokenRow, "id">[]>(
        env,
        `user_tokens?select=id&user_id=${eq(auth.profile.id)}&revoked_at=is.null`,
      );
    } catch {
      return unavailable(request, env);
    }
    if (existing.length >= MAX_TOKENS_PER_USER) {
      return jsonError(request, env, 400, `You can have up to ${MAX_TOKENS_PER_USER} active tokens.`);
    }

    // Only the SHA-256 of the secret is stored; the plaintext leaves this
    // process exactly once, in the response below.
    const generated = await generateApiToken();

    try {
      const rows = await sbJson<ApiTokenRow[]>(env, "user_tokens", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify([
          {
            user_id: auth.profile.id,
            name,
            token_prefix: generated.prefix,
            token_hash: generated.hash,
          },
        ]),
      });
      const created = rows[0];
      if (!created) return jsonError(request, env, 500, "Could not create token.");
      return json(request, env, { token: toPublic(created), secret: generated.secret }, 201);
    } catch {
      return jsonError(request, env, 500, "Could not create token.");
    }
  }

  if (tokenId && method === "DELETE") {
    try {
      // Revoke instead of erasing: the row stays as a record that this
      // credential existed and when it was retired. `revoked_at=is.null` makes
      // the call idempotent, and the owner filter keeps it scoped to the caller.
      await sbJson(env, `user_tokens?id=${eq(tokenId)}&user_id=${eq(auth.profile.id)}&revoked_at=is.null`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ revoked_at: new Date().toISOString() }),
      });
    } catch {
      // A revocation that did not happen must not be reported as done.
      return unavailable(request, env);
    }
    return json(request, env, { deleted: true, revoked: true });
  }

  return jsonError(request, env, 405, "Method not allowed.");
}
