/**
 * APISet Pro — optional CORS proxy for Cloudflare Workers.
 *
 * Deploy this when a provider does not send CORS headers for browser calls
 * (OpenAI, Anthropic, most OpenAI-compatible gateways). The app sends:
 *
 *   GET https://<worker>/?url=https%3A%2F%2Fapi.openai.com%2Fv1%2Fmodels
 *
 * Features
 * - Streaming-safe: the upstream body is piped straight through, so SSE works.
 * - Host allowlist via ALLOWED_HOSTS (comma separated, `*.example.com` wildcards).
 * - Blocks localhost / RFC1918 targets unless they are explicitly allowlisted.
 * - Never forwards cookies, origin, referer, the proxy token, or Cloudflare headers.
 * - Shared secret via PROXY_TOKEN (sent as the `x-proxy-token` header), compared
 *   in constant time; without it the worker only answers local requests.
 * - Per-address rate limits on requests and on failed token attempts.
 * - Request bodies are capped (12 MB) and upstream connects time out after 30 s.
 * - CORS: with ALLOWED_ORIGIN set, only those origins get a CORS header; any
 *   other browser origin is refused with 403 instead of being echoed back.
 *
 * Environment variables (Settings → Variables in the Cloudflare dashboard):
 *   ALLOWED_HOSTS   "api.openai.com,api.anthropic.com,*.openrouter.ai"
 *                   Leave unset to allow any public host. Always set it in
 *                   production so the worker cannot be abused as an open proxy.
 *   ALLOWED_ORIGIN  "https://apiset-pro.pages.dev" (default: any origin)
 *   PROXY_TOKEN     shared secret; required for every non-local request
 *
 * Deploy:
 *   npx wrangler deploy --config worker/wrangler.toml
 */
import { timingSafeEqualString } from "../functions/api/_lib/constantTime";
import { clientIp, rateLimit, rateLimitPeek } from "../functions/api/security";
import { isPrivateHost } from "../functions/api/_lib/urlGuard";

interface Env {
  ALLOWED_HOSTS?: string;
  ALLOWED_ORIGIN?: string;
  PROXY_TOKEN?: string;
}

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Request headers we never forward upstream. */
const DROP_REQUEST_HEADERS = new Set([
  ...HOP_BY_HOP,
  "host",
  "content-length",
  "accept-encoding",
  "cookie",
  "cookie2",
  "origin",
  "referer",
  "forwarded",
  "via",
  "x-real-ip",
  "true-client-ip",
  // The shared secret authenticates the caller to *this* worker. Forwarding it
  // would hand it to every provider the worker is pointed at.
  "x-proxy-token",
  "cf-connecting-ip",
  "cf-ipcountry",
  "cf-ray",
  "cf-visitor",
  "cdn-loop",
]);

/** Response headers that must be recomputed or are unsafe to expose. */
const DROP_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP,
  "content-encoding",
  "content-length",
  "set-cookie",
  "set-cookie2",
  "alt-svc",
  "strict-transport-security",
]);

const ALLOW_HEADERS = [
  "accept",
  "authorization",
  "content-type",
  "x-api-key",
  "api-key",
  "x-goog-api-key",
  "anthropic-version",
  "anthropic-beta",
  "anthropic-dangerous-direct-browser-access",
  "openai-organization",
  "openai-project",
  "x-proxy-token",
].join(", ");

const ALLOWED_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"];

/** Requests one address may make per minute. */
const PROXY_LIMIT = 120;
const PROXY_WINDOW_MS = 60_000;
/** Wrong proxy tokens one address may try per minute. */
const AUTH_FAILURE_LIMIT = 20;
const AUTH_FAILURE_WINDOW_MS = 60_000;
/** Upper bound for a proxied request body (images are sent as base64). */
const MAX_BODY_BYTES = 12 * 1024 * 1024;
/** Time allowed for the upstream to send response headers; an open SSE stream is not cut. */
const CONNECT_TIMEOUT_MS = 30_000;

// Shared, IPv6-aware SSRF host check (bundled by wrangler/esbuild).

function allowedHosts(env: Env): string[] {
  return (env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

let warnedOpenAllowlist = false;

function warnOnOpenAllowlist(env: Env): void {
  if (warnedOpenAllowlist || allowedHosts(env).length > 0) return;
  warnedOpenAllowlist = true;
  console.warn(
    "[proxy] ALLOWED_HOSTS is not set: every public host is reachable through this worker. Set it before using the proxy in production.",
  );
}

function hostMatches(host: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) {
    const suffix = pattern.slice(1); // ".example.com"
    return host.endsWith(suffix) && host.length > suffix.length;
  }
  return host === pattern;
}

/** `null` means "any origin" (ALLOWED_ORIGIN unset or `*`). */
function configuredOrigins(env: Env): string[] | null {
  const configured = (env.ALLOWED_ORIGIN ?? "").trim();
  if (!configured || configured === "*") return null;
  return configured
    .split(",")
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * The value for `Access-Control-Allow-Origin`, or `null` when the caller gets
 * no CORS header at all. An origin that is not on the list is never replaced by
 * a default one: the previous fallback returned the first configured origin for
 * every caller, which made the policy look configured while the browser was the
 * only thing enforcing it.
 */
function corsOrigin(request: Request, env: Env): string | null {
  const allowed = configuredOrigins(env);
  if (allowed === null) return "*";
  const origin = request.headers.get("Origin");
  // No Origin header: a server-side caller, not a browser. CORS does not apply.
  if (!origin) return null;
  return allowed.includes(origin) ? origin : null;
}

function originRejected(request: Request, env: Env): boolean {
  return Boolean(request.headers.get("Origin")) && corsOrigin(request, env) === null;
}

function baseHeaders(request: Request, env: Env): Headers {
  const headers = new Headers();
  const origin = corsOrigin(request, env);
  if (origin) headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", ALLOWED_METHODS.join(", ") + ", OPTIONS");
  headers.set("Access-Control-Allow-Headers", ALLOW_HEADERS);
  headers.set("Access-Control-Max-Age", "86400");
  headers.set("Access-Control-Expose-Headers", "Content-Type");
  headers.set("Vary", "Origin");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return headers;
}

function json(
  request: Request,
  env: Env,
  status: number,
  message: string,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = baseHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  return new Response(JSON.stringify({ error: { message, status } }), { status, headers });
}

function isLocalRequest(request: Request): boolean {
  const host = new URL(request.url).hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

async function authorized(request: Request, env: Env): Promise<boolean> {
  const expected = (env.PROXY_TOKEN ?? "").trim();
  if (!expected) return isLocalRequest(request);
  const provided = request.headers.get("x-proxy-token") ?? "";
  if (!provided) return false;
  return timingSafeEqualString(provided, expected);
}

interface TargetCheck {
  status: number;
  message: string;
}

/**
 * One policy for the initial URL and for every redirect destination.
 * Redirects are followed manually so a public host cannot bounce us into
 * loopback or RFC1918 space (SSRF).
 */
function checkTarget(target: URL, env: Env): TargetCheck | null {
  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return { status: 400, message: "Only http(s) targets are supported." };
  }
  if (target.username || target.password) {
    return { status: 400, message: "Credentials in the target URL are not allowed. Send an auth header instead." };
  }

  const allowlist = allowedHosts(env);
  const host = target.hostname.toLowerCase();
  if (allowlist.length > 0) {
    if (!allowlist.some((pattern) => hostMatches(host, pattern))) {
      return { status: 403, message: `Host ${host} is not in ALLOWED_HOSTS.` };
    }
  } else if (isPrivateHost(host)) {
    return {
      status: 403,
      message:
        "Private and loopback hosts are blocked. Add the host to ALLOWED_HOSTS only if you really need it.",
    };
  }

  if (target.protocol === "http:" && !allowlist.some((pattern) => hostMatches(host, pattern))) {
    return { status: 400, message: "Plain http is only allowed for explicitly allowlisted hosts." };
  }
  return null;
}

/**
 * Aborts if the upstream has not sent response headers in time. The timer is
 * cleared once headers arrive so a long-running SSE stream is never cut.
 */
async function fetchWithConnectTimeout(
  url: string,
  init: RequestInit,
  clientSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CONNECT_TIMEOUT_MS);

  const onClientAbort = () => controller.abort();
  if (clientSignal) {
    if (clientSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      clientSignal.addEventListener("abort", onClientAbort, { once: true });
    }
  }

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    return response;
  } catch (err) {
    clearTimeout(timer);
    if (timedOut) throw new Error(`Upstream timed out after ${Math.round(CONNECT_TIMEOUT_MS / 1000)}s.`);
    throw err;
  } finally {
    clientSignal?.removeEventListener("abort", onClientAbort);
  }
}

async function handle(request: Request, env: Env): Promise<Response> {
  const requestUrl = new URL(request.url);
  warnOnOpenAllowlist(env);

  // CORS preflight never sees the target URL in some browsers, so answer early.
  if (request.method === "OPTIONS") {
    if (originRejected(request, env)) return json(request, env, 403, "Origin not allowed.");
    return new Response(null, { status: 204, headers: baseHeaders(request, env) });
  }

  if (originRejected(request, env)) return json(request, env, 403, "Origin not allowed.");

  if (!(env.PROXY_TOKEN ?? "").trim() && !isLocalRequest(request)) {
    return json(
      request,
      env,
      503,
      "The proxy is disabled on this deployment. Set PROXY_TOKEN on the server before using /api/proxy.",
    );
  }

  const ip = clientIp(request, env);
  const limited = rateLimit("worker-proxy", ip, PROXY_LIMIT, PROXY_WINDOW_MS);
  if (!limited.ok) {
    return json(request, env, 429, "Too many proxy requests. Please wait a moment.", {
      "Retry-After": String(limited.retryAfter),
    });
  }

  // An address that has spent its failure budget is locked out for the rest of
  // the window, even if the next token it presents happens to be correct.
  const lockedOut = rateLimitPeek("worker-proxy-auth", ip, AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW_MS);
  if (!lockedOut.ok) {
    return json(request, env, 429, "Too many failed proxy token attempts. Please wait a moment.", {
      "Retry-After": String(lockedOut.retryAfter),
    });
  }

  if (!(await authorized(request, env))) {
    // Every wrong guess costs one attempt from this address's failure budget.
    const failures = rateLimit("worker-proxy-auth", ip, AUTH_FAILURE_LIMIT, AUTH_FAILURE_WINDOW_MS);
    if (!failures.ok) {
      return json(request, env, 429, "Too many failed proxy token attempts. Please wait a moment.", {
        "Retry-After": String(failures.retryAfter),
      });
    }
    return json(request, env, 401, "Missing or invalid proxy token.");
  }

  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.includes(method)) {
    return json(request, env, 405, "Method not allowed.");
  }

  const raw = requestUrl.searchParams.get("url");
  if (!raw) {
    return json(request, env, 400, "Missing ?url= parameter. Usage: /?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fmodels");
  }

  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return json(request, env, 400, "The ?url= parameter is not a valid absolute URL.");
  }

  if (target.protocol !== "https:" && target.protocol !== "http:") {
    return json(request, env, 400, "Only http(s) targets are supported.");
  }
  const initialCheck = checkTarget(target, env);
  if (initialCheck) return json(request, env, initialCheck.status, initialCheck.message);

  const headers = new Headers();
  for (const [key, value] of request.headers) {
    const lower = key.toLowerCase();
    if (DROP_REQUEST_HEADERS.has(lower)) continue;
    if (lower.startsWith("cf-") || lower.startsWith("sec-") || lower.startsWith("x-forwarded-")) continue;
    headers.set(key, value);
  }

  const hasBody = method !== "GET" && method !== "HEAD";
  let bodyBuffer: ArrayBuffer | undefined;
  if (hasBody) {
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return json(request, env, 413, "Request body is too large.");
    }
    bodyBuffer = await request.arrayBuffer();
    if (bodyBuffer.byteLength > MAX_BODY_BYTES) {
      return json(request, env, 413, "Request body is too large.");
    }
  }

  let upstream: Response | null = null;
  let current = target;
  let currentMethod = method;
  let currentBody = bodyBuffer;
  let currentHeaders = headers;
  const MAX_REDIRECTS = 3;

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      upstream = await fetchWithConnectTimeout(
        current.toString(),
        {
          method: currentMethod,
          headers: currentHeaders,
          body: currentMethod === "GET" || currentMethod === "HEAD" ? undefined : currentBody,
          redirect: "manual",
        },
        request.signal,
      );

      const isRedirect = [301, 302, 303, 307, 308].includes(upstream.status);
      if (!isRedirect) break;

      const location = upstream.headers.get("location");
      if (!location) break;
      if (hop === MAX_REDIRECTS) {
        await upstream.body?.cancel();
        return json(request, env, 502, "Too many upstream redirects.");
      }

      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        await upstream.body?.cancel();
        return json(request, env, 502, "The upstream returned an invalid redirect location.");
      }

      const redirectCheck = checkTarget(next, env);
      if (redirectCheck) {
        await upstream.body?.cancel();
        return json(request, env, redirectCheck.status, redirectCheck.message);
      }

      // A redirect to another host must not carry the caller's credentials.
      if (next.hostname.toLowerCase() !== current.hostname.toLowerCase()) {
        const sanitized = new Headers(currentHeaders);
        for (const name of ["authorization", "x-api-key", "api-key", "x-goog-api-key", "x-proxy-token"]) {
          sanitized.delete(name);
        }
        currentHeaders = sanitized;
      }

      const switchToGet =
        upstream.status === 303 ||
        ((upstream.status === 301 || upstream.status === 302) && currentMethod === "POST");
      if (switchToGet) {
        currentMethod = "GET";
        currentBody = undefined;
      }

      await upstream.body?.cancel();
      current = next;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upstream request failed.";
    return json(request, env, 502, `Could not reach ${current.host}: ${message}`);
  }

  if (!upstream) {
    return json(request, env, 502, "The upstream request did not complete.");
  }

  const responseHeaders = baseHeaders(request, env);
  for (const [key, value] of upstream.headers) {
    const lower = key.toLowerCase();
    if (DROP_RESPONSE_HEADERS.has(lower)) continue;
    // The upstream must not be able to widen or replace our CORS policy.
    if (lower.startsWith("cf-") || lower.startsWith("access-control-") || lower.startsWith("cross-origin-")) continue;
    responseHeaders.set(key, value);
  }
  // Keep the upstream content type (important for text/event-stream) but force
  // no buffering through any intermediary.
  responseHeaders.set("X-Accel-Buffering", "no");
  responseHeaders.set("Cache-Control", "no-store");

  const body = method === "HEAD" || upstream.status === 204 || upstream.status === 304 ? null : upstream.body;
  return new Response(body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unexpected proxy error.";
      return json(request, env, 500, message);
    }
  },
};
