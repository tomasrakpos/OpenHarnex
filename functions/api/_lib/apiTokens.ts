/**
 * Personal API tokens (`oh_…`).
 *
 * A token is a 256-bit random secret shown to its owner exactly once. Only its
 * SHA-256 is stored, so a database leak cannot recover a usable credential, and
 * verification is an exact index lookup on that hash (no partial comparison, so
 * nothing about the secret leaks through timing).
 *
 * A token authenticates exactly two endpoints — `POST /api/chat` and
 * `GET /api/models` — and nothing else. Management endpoints (`/api/tokens`,
 * `/api/conversations`, `/api/user-providers`, `/api/admin`, …) stay
 * session-only, so a leaked token can never read or change account data.
 */
import { runInBackground, type HandlerContext } from "./background";
import { eq, sbJson, type SupabaseEnv } from "./supabase";

export const API_TOKEN_PREFIX = "oh_";
/** 32 random bytes, base64url: 256 bits of entropy. */
const API_TOKEN_BYTES = 32;
/**
 * `oh_` + 43 base64url characters (32 bytes). The 32-character form is what
 * tokens minted before the move to 32 bytes look like and stays valid, so an
 * existing token keeps working. Anything else is rejected before any lookup.
 */
const API_TOKEN_RE = /^oh_(?:[A-Za-z0-9_-]{32}|[A-Za-z0-9_-]{43})$/;
/** `last_used_at` is refreshed at most this often, to keep writes off the hot path. */
const LAST_USED_REFRESH_MS = 5 * 60_000;

export interface ApiTokenRow {
  id: string;
  user_id: string;
  name: string;
  token_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface GeneratedApiToken {
  /** Shown to the owner once; never stored and never logged. */
  secret: string;
  hash: string;
  /** Display hint for the token list, e.g. `oh_aB3xY9…k2Qv`. */
  prefix: string;
}

/** True only for a syntactically complete token, so junk never reaches the database. */
export function looksLikeApiToken(value: string | null | undefined): boolean {
  return typeof value === "string" && API_TOKEN_RE.test(value);
}

/** The credential from `Authorization: Bearer …` ("" when absent or malformed). */
export function bearerCredential(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

function randomBase64Url(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let binary = "";
  for (const byte of buf) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Unsalted SHA-256 is the right primitive here: the input is a 256-bit random
 * secret (not a guessable password), so there is nothing to brute-force, and a
 * salt would make the token impossible to look up.
 */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function tokenPrefix(secret: string): string {
  return `${secret.slice(0, 10)}…${secret.slice(-4)}`;
}

export async function generateApiToken(): Promise<GeneratedApiToken> {
  const secret = `${API_TOKEN_PREFIX}${randomBase64Url(API_TOKEN_BYTES)}`;
  return { secret, hash: await sha256Hex(secret), prefix: tokenPrefix(secret) };
}

export type ApiTokenLookup =
  | { status: "ok"; token: ApiTokenRow; hash: string }
  | { status: "invalid" }
  | { status: "revoked"; token: ApiTokenRow }
  /** The database could not answer: fail closed rather than treat the caller as anonymous. */
  | { status: "unavailable" };

export async function lookupApiToken(env: SupabaseEnv, secret: string): Promise<ApiTokenLookup> {
  if (!looksLikeApiToken(secret)) return { status: "invalid" };
  return lookupApiTokenHash(env, await sha256Hex(secret));
}

/** Same lookup for a caller that already has the hash (e.g. to rate-limit first). */
export async function lookupApiTokenHash(env: SupabaseEnv, hash: string): Promise<ApiTokenLookup> {
  try {
    const rows = await sbJson<ApiTokenRow[]>(
      env,
      `user_tokens?select=id,user_id,name,token_prefix,created_at,last_used_at,revoked_at&token_hash=${eq(hash)}&limit=1`,
    );
    const token = rows[0];
    if (!token) return { status: "invalid" };
    if (token.revoked_at) return { status: "revoked", token };
    return { status: "ok", token, hash };
  } catch {
    return { status: "unavailable" };
  }
}

/**
 * Rate-limit bucket for a presented token. It is derived from the hash, never
 * from the secret, so the limiter's keys cannot be used to recover a token.
 */
export function apiTokenRateKey(hash: string): string {
  return `token:${hash.slice(0, 16)}`;
}

/**
 * Stamps `last_used_at` after the response, and at most once every five
 * minutes: the conditional filter makes a redundant write a no-op even when
 * two requests race.
 */
export function touchApiToken(env: SupabaseEnv, token: ApiTokenRow, ctx?: HandlerContext): void {
  const last = token.last_used_at ? Date.parse(token.last_used_at) : Number.NaN;
  if (Number.isFinite(last) && Date.now() - last < LAST_USED_REFRESH_MS) return;
  const cutoff = encodeURIComponent(new Date(Date.now() - LAST_USED_REFRESH_MS).toISOString());
  const now = new Date().toISOString();
  runInBackground(
    ctx,
    sbJson(env, `user_tokens?id=${eq(token.id)}&or=(last_used_at.is.null,last_used_at.lt.${cutoff})`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ last_used_at: now }),
    }).then(() => undefined),
  );
}
