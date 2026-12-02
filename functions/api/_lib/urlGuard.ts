/**
 * SSRF guard shared by the admin API and the server-side chat proxy.
 *
 * Only public https targets are allowed. Redirects are followed manually and
 * every hop is re-validated, so a public host cannot bounce the server into
 * loopback / RFC1918 space.
 */

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa"];
const BLOCKED_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "metadata", "metadata.google.internal"]);

function isPrivateIpv4Octets(a: number, b: number, c: number): boolean {
  return (
    a === 0 || // "this" network
    a === 10 || // RFC1918
    a === 127 || // loopback
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // RFC1918
    (a === 192 && b === 168) || // RFC1918
    (a === 100 && b >= 64 && b <= 127) || // CGNAT
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  );
}

function parseIpv4(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (parts.some((n) => n > 255)) return null;
  return parts as [number, number, number, number];
}

/** Parses an IPv6 literal (without brackets) into 8 16-bit groups, or null. */
export function parseIpv6(input: string): number[] | null {
  let host = input.split("%")[0] ?? ""; // drop zone id
  if (!host.includes(":")) return null;
  let tail: number[] = [];
  const lastColon = host.lastIndexOf(":");
  const maybeV4 = host.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    const v4 = parseIpv4(maybeV4);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    host = host.slice(0, lastColon + 1) + "0:0";
  }
  const halves = host.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = parseGroups(halves[0] ?? "");
  const rest = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
  if (!head || !rest) return null;
  let groups: number[];
  if (halves.length === 2) {
    const fill = 8 - head.length - rest.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array<number>(fill).fill(0), ...rest];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  if (tail.length === 2) {
    groups[6] = tail[0] as number;
    groups[7] = tail[1] as number;
  }
  return groups;
}

function isPrivateIpv6(g: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const embeddedV4 = (hi: number, lo: number) => isPrivateIpv4Octets(hi >> 8, hi & 0xff, lo >> 8);
  const firstFourZero = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0;
  // ::, ::1, IPv4-compatible ::a.b.c.d, IPv4-mapped ::ffff:a.b.c.d and
  // IPv4-translated ::ffff:0:a.b.c.d. No public provider is reached this way,
  // so every form is blocked regardless of the embedded address.
  if (firstFourZero && g4 === 0 && (g5 === 0 || g5 === 0xffff)) return true;
  if (firstFourZero && g4 === 0xffff && g5 === 0) return true;
  void g6;
  void g7;
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
  if (g0 === 0x64 && g1 === 0xff9b) return true;
  // 6to4 2002::/16 embeds an IPv4 address in groups 1-2
  if (g0 === 0x2002) return embeddedV4(g1, g2);
  // Teredo 2001:0::/32 and documentation 2001:db8::/32
  if (g0 === 0x2001 && (g1 === 0 || g1 === 0xdb8)) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10 (deprecated)
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/**
 * True for hosts the server must never contact: loopback, RFC1918, CGNAT,
 * link-local / cloud-metadata, multicast, internal DNS suffixes, and every
 * IPv6 encoding of those (IPv4-mapped, compatible, NAT64, 6to4, ULA,
 * link-local). Unparseable IPv6-looking hosts fail closed.
 *
 * Note: this is a lexical check. DNS names that resolve to private addresses
 * cannot be detected from a Worker (no resolver API); see the engineering
 * report for the residual risk.
 */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.includes(":")) {
    const groups = parseIpv6(host);
    return groups ? isPrivateIpv6(groups) : true;
  }
  const v4 = parseIpv4(host);
  if (v4) return isPrivateIpv4Octets(v4[0], v4[1], v4[2]);
  // Non-canonical numeric forms (e.g. "0x7f.1", "2130706433") are normalized
  // by WHATWG URL parsing, but callers may pass raw strings: fail closed.
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]*|\d+))*$/i.test(host)) return true;
  return false;
}

/** Ensures a fetch target is https on the default port and not private. */
export function assertPublicHttpsTarget(target: URL): void {
  if (target.protocol !== "https:") throw new Error("Upstream target must use https://.");
  if (target.username || target.password) throw new Error("Credentials in the upstream URL are not allowed.");
  if (target.port && target.port !== "443") throw new Error("Only the default https port is allowed.");
  if (isPrivateHost(target.hostname)) throw new Error("The upstream target is a blocked private host.");
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; message: string };

/** API shapes that share the provider URL rules. */
export type ProviderFormat = "openai" | "anthropic" | "gemini" | "custom";

const ENDPOINT_SUFFIXES = [
  "/chat/completions",
  "/completions",
  "/messages",
  "/responses",
  "/models",
  "/generatecontent",
  "/streamgeneratecontent",
  "/embeddings",
  "/images/generations",
];

const KNOWN_HOST_API_PREFIX: Record<string, string> = {
  "coarena.ai": "/api/v1",
  "www.coarena.ai": "/api/v1",
  "openrouter.ai": "/api/v1",
  "www.openrouter.ai": "/api/v1",
  "api.numes.ai": "/api/v1",
  "numes.ai": "/api/v1",
  "www.numes.ai": "/api/v1",
  "api.groq.com": "/openai/v1",
};

const CANONICAL_API_HOST_REWRITE: Record<string, string> = {
  "numes.ai": "api.numes.ai",
  "www.numes.ai": "api.numes.ai",
};

/**
 * Canonical provider base URL, mirroring `src/lib/normalize.ts` so a provider
 * saved by the admin panel and one saved in the browser resolve the same
 * endpoint. The server used to store the raw string, which turned
 * `https://api.openai.com` into `https://api.openai.com/chat/completions`
 * (a 404 the chat surfaced as "model unavailable").
 *
 * Rules: drop query/hash, collapse duplicate slashes, strip a pasted endpoint
 * (`/v1/chat/completions`, `/models`, …), collapse `/v1/v1`, apply canonical
 * prefixes for hosts whose API lives under `/api/v1` or `/openai/v1`, and add
 * the default version segment when the URL has no path.
 */
export function normalizeProviderBaseUrl(raw: string, format: ProviderFormat = "openai"): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return raw.trim().replace(/\/+$/, "");
  }

  let path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  const lower = path.toLowerCase();
  for (const suffix of ENDPOINT_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      path = path.slice(0, path.length - suffix.length);
      break;
    }
  }
  path = path.replace(/\/models\/[^/]+:(?:stream)?generatecontent$/i, "");
  path = path.replace(/\/(v1beta|v1|v2|v3)\/\1\b/gi, "/$1");

  const rewrittenHost = CANONICAL_API_HOST_REWRITE[url.hostname.toLowerCase()];
  if (rewrittenHost && format !== "custom") {
    url.hostname = rewrittenHost;
  }

  const hostPrefix = KNOWN_HOST_API_PREFIX[url.hostname.toLowerCase()];
  if (hostPrefix && format !== "custom") {
    const cleanLower = path.toLowerCase();
    if (!cleanLower || cleanLower === "/" || cleanLower === "/v1" || cleanLower === "/api" || cleanLower === "/openai") {
      path = hostPrefix;
    }
  }

  if (!path || path === "/") {
    path = format === "gemini" ? "/v1beta" : format === "custom" ? "" : "/v1";
  }
  path = path.replace(/\/+$/, "");

  url.pathname = path || "/";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export function validateProviderBaseUrl(raw: string, format: ProviderFormat = "openai"): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, message: "The base URL is not a valid absolute URL." };
  }
  if (url.protocol !== "https:") return { ok: false, message: "The base URL must use https://." };
  if (url.username || url.password) {
    return { ok: false, message: "Credentials in the base URL are not allowed." };
  }
  if (isPrivateHost(url.hostname)) {
    return { ok: false, message: "Private, loopback and link-local hosts are not allowed." };
  }
  if (url.port && url.port !== "443") {
    return { ok: false, message: "Only the default https port is allowed." };
  }
  return { ok: true, url: new URL(normalizeProviderBaseUrl(raw, format)) };
}

const AUTH_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"];

export interface SafeFetchOptions {
  maxRedirects?: number;
  timeoutMs?: number;
}

/**
 * fetch() with manual, re-validated redirects. Auth headers are dropped when a
 * redirect crosses to a different host. Throws on an unsafe target.
 */
export async function safeFetch(
  target: URL,
  init: RequestInit,
  options: SafeFetchOptions = {},
): Promise<Response> {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 60_000;
  let current = target;
  let currentInit: RequestInit = { ...init };
  let headers = new Headers(init.headers);
  const callerSignal = init.signal;
  // Validate the initial target too, not only redirect hops: provider rows can
  // be edited outside the save-time validator (raw PostgREST, legacy rows).
  assertPublicHttpsTarget(target);

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (callerSignal?.aborted) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onCallerAbort = () => controller.abort();
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    let response: Response;
    try {
      response = await fetch(current.toString(), {
        ...currentInit,
        headers,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error(`Upstream request timed out after ${Math.round(timeoutMs / 1000)}s.`);
        timeoutErr.name = "TimeoutError";
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }

    if (![301, 302, 303, 307, 308].includes(response.status)) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    if (hop === maxRedirects) {
      await response.body?.cancel();
      throw new Error("Too many upstream redirects.");
    }

    const next = new URL(location, current);
    if (next.protocol !== "https:" || isPrivateHost(next.hostname)) {
      await response.body?.cancel();
      throw new Error("The upstream redirected to a blocked or insecure host.");
    }

    if (next.hostname !== current.hostname) {
      const sanitized = new Headers(headers);
      for (const name of AUTH_HEADERS) sanitized.delete(name);
      headers = sanitized;
    }

    if (
      response.status === 303 ||
      ((response.status === 301 || response.status === 302) && currentInit.method === "POST")
    ) {
      currentInit = { ...currentInit, method: "GET", body: undefined };
    }

    await response.body?.cancel();
    current = next;
  }

  throw new Error("Too many upstream redirects.");
}
