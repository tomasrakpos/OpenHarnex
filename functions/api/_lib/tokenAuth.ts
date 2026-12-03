/**
 * Authentication with a personal API token (`Authorization: Bearer oh_…`).
 *
 * Only the endpoints that import this module accept a token; every other
 * handler goes through `resolveAuth`, which refuses `oh_` credentials outright.
 * That keeps a leaked token down to two capabilities: read the model catalog
 * and send a chat message as its owner.
 */
import type { HandlerContext } from "./background";
import { buildAuthContext, type AuthContext, type AuthEnv } from "./auth";
import {
  apiTokenRateKey,
  bearerCredential,
  looksLikeApiToken,
  lookupApiTokenHash,
  sha256Hex,
  touchApiToken,
  type ApiTokenRow,
} from "./apiTokens";
import { enforceRateLimit, type RateLimitEnv } from "./rateLimit";
import { supabaseConfigured } from "./supabase";
import { clientIp, jsonError } from "../security";

export type TokenAuthEnv = AuthEnv & RateLimitEnv;

/** Requests one token may make per minute, across both endpoints. */
export const API_TOKEN_LIMIT = 30;
export const API_TOKEN_WINDOW_MS = 60_000;
/** Wrong/revoked tokens one client address may try per minute before it is locked out. */
export const API_TOKEN_FAILURE_LIMIT = 10;
export const API_TOKEN_FAILURE_WINDOW_MS = 60_000;

export type TokenAuthResult =
  /** No API token was presented: the caller decides whether a session is required. */
  | { status: "none" }
  | { status: "ok"; context: AuthContext; token: ApiTokenRow }
  /** A token was presented and refused: send this response unchanged. */
  | { status: "rejected"; response: Response };

export async function resolveApiTokenAuth(
  request: Request,
  env: TokenAuthEnv,
  ctx?: HandlerContext,
): Promise<TokenAuthResult> {
  const credential = bearerCredential(request);
  if (!looksLikeApiToken(credential)) return { status: "none" };

  if (!supabaseConfigured(env)) {
    // No database means no accounts and no tokens. Say so plainly instead of
    // reporting a transient outage for every request.
    return {
      status: "rejected",
      response: jsonError(request, env, 401, "API tokens are not available on this deployment.", "invalid_token"),
    };
  }

  // The bucket key is derived from the hash: the secret itself is never used
  // as a key, so neither isolate memory nor the shared counter table can leak it.
  const hash = await sha256Hex(credential);

  // Counted before the database is touched, so a runaway script holding a valid
  // token cannot turn every request into a lookup.
  const tokenLimited = await enforceRateLimit(
    request,
    env,
    "api-token",
    apiTokenRateKey(hash),
    API_TOKEN_LIMIT,
    API_TOKEN_WINDOW_MS,
    "Too many requests for this API token.",
  );
  if (tokenLimited) return { status: "rejected", response: tokenLimited };

  const lookup = await lookupApiTokenHash(env, hash);
  if (lookup.status === "unavailable") {
    // Fail closed: without a database answer we cannot tell a valid token from
    // a forged one, and answering 401 would make a transient outage look like
    // a revoked credential to every client.
    return {
      status: "rejected",
      response: jsonError(request, env, 503, "Token verification is temporarily unavailable.", "auth_unavailable", {
        "Retry-After": "15",
      }),
    };
  }

  if (lookup.status !== "ok") {
    // Brute-forcing tokens is the only way to get past the 256-bit secret, so
    // wrong guesses are throttled per client address, not per guess.
    const failureLimited = await enforceRateLimit(
      request,
      env,
      "api-token-invalid",
      clientIp(request, env),
      API_TOKEN_FAILURE_LIMIT,
      API_TOKEN_FAILURE_WINDOW_MS,
      "Too many failed token attempts. Please wait a moment.",
    );
    if (failureLimited) return { status: "rejected", response: failureLimited };
    const revoked = lookup.status === "revoked";
    return {
      status: "rejected",
      response: jsonError(
        request,
        env,
        401,
        revoked ? "This API token has been revoked." : "Invalid API token.",
        revoked ? "token_revoked" : "invalid_token",
      ),
    };
  }

  const context = await buildAuthContext(env, { id: lookup.token.user_id, email: "" }, ctx, { provision: false });
  if (!context) {
    // The token row survived its profile (should be impossible: the foreign key
    // cascades), so treat the credential as unusable rather than minting an account.
    return {
      status: "rejected",
      response: jsonError(request, env, 401, "Invalid API token.", "invalid_token"),
    };
  }

  touchApiToken(env, lookup.token, ctx);
  return { status: "ok", context, token: lookup.token };
}
