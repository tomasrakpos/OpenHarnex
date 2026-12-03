/**
 * Shared `extra_headers` sanitizer for every place a provider's custom headers
 * enter the system: admin pool providers (create / patch / verify) and
 * user-owned BYOK providers.
 *
 * Custom headers are forwarded verbatim to an upstream provider, so they are an
 * injection surface. Two classes are always dropped:
 *
 *  - transport/framing headers the runtime owns (`host`, `content-length`,
 *    `transfer-encoding`, `connection`) — forwarding them lets a caller
 *    desynchronize the request or point the connection elsewhere;
 *  - credential/identity-bearing headers (`cookie`, `authorization`, `x-api-key`,
 *    `proxy-authorization`, `*-token`, `x-forwarded-*`, `forwarded`, `via`, …)
 *    plus hop-by-hop headers — these either leak our own credentials upstream,
 *    leak the caller's, or let one provider impersonate the client IP.
 *
 * `authorization` is blocked because the provider's auth header is configured
 * separately (`auth_header` / `auth_prefix` / encrypted key); allowing it in
 * `extra_headers` would silently override the real key.
 */

const FORBIDDEN_EXTRA_HEADERS = new Set([
  // Transport / framing.
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "upgrade",
  "te",
  "trailer",
  // Credentials and cookies.
  "cookie",
  "cookie2",
  "set-cookie",
  "authorization",
  "proxy-authorization",
  "authentication",
  "www-authenticate",
  "proxy-authenticate",
  "api-key",
  "apikey",
  "x-api-key",
  "x-goog-api-key",
  // Identity / proxy topology.
  "forwarded",
  "via",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "x-client-ip",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "true-client-ip",
  // Response / cache control that must stay ours.
  "content-encoding",
  "accept-encoding",
]);

/** Header names ending in these suffixes are credentials; never forwarded. */
const FORBIDDEN_SUFFIXES = ["-authorization", "-token", "-secret", "-password", "-key", "-cookie"];

/** Header names with these prefixes belong to proxy/CDN identity handling. */
const FORBIDDEN_PREFIXES = ["x-forwarded-", "cf-", "x-vercel-", "x-real-"];

/** Accepts any casing; header names are case-insensitive. */
export function isForbiddenHeader(name: string): boolean {
  const lower = name.trim().toLowerCase();
  if (!lower) return true;
  if (FORBIDDEN_EXTRA_HEADERS.has(lower)) return true;
  if (FORBIDDEN_PREFIXES.some((prefix) => lower.startsWith(prefix))) return true;
  if (FORBIDDEN_SUFFIXES.some((suffix) => lower.endsWith(suffix))) return true;
  return false;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Keep at most 20 simple `Name: value` pairs, dropping forbidden names, control
 * characters and embedded newlines. The result is always safe to hand to
 * `fetch()` as request headers.
 */
export function sanitizeExtraHeaders(value: unknown): Record<string, string> {
  if (!isObject(value)) return {};
  const out: Record<string, string> = {};
  let count = 0;
  for (const [rawKey, rawVal] of Object.entries(value)) {
    if (count >= 20) break;
    const key = rawKey.trim().slice(0, 80);
    if (!key || !/^[a-zA-Z0-9-]+$/.test(key)) continue;
    if (isForbiddenHeader(key)) continue;
    if (typeof rawVal !== "string") continue;
    // Newlines would split one header into two requests on some runtimes.
    if (/[\r\n\0]/.test(rawVal)) continue;
    out[key] = rawVal.trim().slice(0, 500);
    count += 1;
  }
  return out;
}
