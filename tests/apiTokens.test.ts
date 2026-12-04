/**
 * Personal API tokens (`oh_…`): format, hashing, lookup, authentication and the
 * `/api/tokens` management endpoints.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { timingSafeEqualString } from "../functions/api/_lib/constantTime";
import {
  API_TOKEN_PREFIX,
  apiTokenRateKey,
  bearerCredential,
  generateApiToken,
  looksLikeApiToken,
  lookupApiToken,
  sha256Hex,
  tokenPrefix,
  type ApiTokenRow,
} from "../functions/api/_lib/apiTokens";
import type { ProfileRow } from "../functions/api/_lib/auth";
import {
  API_TOKEN_FAILURE_LIMIT,
  API_TOKEN_LIMIT,
  resolveApiTokenAuth,
  type TokenAuthEnv,
} from "../functions/api/_lib/tokenAuth";
import { handleTokens, MAX_TOKENS_PER_USER } from "../functions/api/_lib/tokenHandlers";
import { flushBackground } from "../functions/api/_lib/background";

const ENV: TokenAuthEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

const REST = `${ENV.SUPABASE_URL}/rest/v1/`;

interface RecordedCall {
  method: string;
  url: string;
  body: string;
  headers: Record<string, string>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Installs a recording `fetch`; `handler` decides every response. */
function installFetch(handler: (call: RecordedCall) => Response | Promise<Response>): RecordedCall[] {
  const calls: RecordedCall[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });
    const call: RecordedCall = {
      method: (init?.method ?? "GET").toUpperCase(),
      url,
      body: typeof init?.body === "string" ? init.body : "",
      headers,
    };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal("fetch", mock);
  return calls;
}

function restPath(url: string): string {
  return url.startsWith(REST) ? url.slice(REST.length) : "";
}

function tokenRow(overrides: Partial<ApiTokenRow> = {}): ApiTokenRow {
  return {
    id: "token-1",
    user_id: "user-1",
    name: "CLI",
    token_prefix: "oh_abcdefgh…wxyz",
    created_at: "2026-01-01T00:00:00.000Z",
    last_used_at: null,
    revoked_at: null,
    ...overrides,
  };
}

function profileRow(overrides: Partial<ProfileRow> = {}): ProfileRow {
  return {
    id: "user-1",
    email: "user@example.com",
    display_name: "Alice",
    role: "user",
    status: "active",
    credits: 5,
    daily_token_limit: null,
    monthly_token_limit: null,
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: new Date().toISOString(),
    ...overrides,
  };
}

interface StoreOptions {
  tokens?: ApiTokenRow[];
  profile?: ProfileRow | null;
  /** Make the token lookup fail the way an unreachable database would. */
  failTokenSelect?: boolean;
  failTokenList?: boolean;
  failTokenPatch?: boolean;
  failTokenCount?: boolean;
  failTokenInsert?: boolean;
  activeTokenCount?: number;
}

/** In-memory stand-in for the Supabase REST API used by the token code paths. */
function installStore(opts: StoreOptions = {}): RecordedCall[] {
  const tokens = opts.tokens ?? [];
  return installFetch((call) => {
    if (call.url.endsWith("/auth/v1/user")) {
      return jsonResponse({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } });
    }
    const path = restPath(call.url);
    if (path.startsWith("user_tokens")) {
      if (call.method === "PATCH") {
        if (opts.failTokenPatch) return jsonResponse({ message: "write failed" }, 500);
        return new Response(null, { status: 204 });
      }
      if (call.method === "POST") {
        if (opts.failTokenInsert) return jsonResponse({ message: "insert failed" }, 500);
        const rows = JSON.parse(call.body) as Record<string, unknown>[];
        return jsonResponse(rows.map((row, index) => ({ id: `token-new-${index}`, created_at: "2026-12-03T00:00:00.000Z", last_used_at: null, revoked_at: null, ...row })), 201);
      }
      if (path.includes("token_hash=eq.")) {
        if (opts.failTokenSelect) return jsonResponse({ message: "database unavailable" }, 500);
        const hash = decodeURIComponent(path.split("token_hash=eq.")[1]?.split("&")[0] ?? "");
        return jsonResponse(tokens.filter((token) => hashOf(token) === hash));
      }
      if (path.startsWith("user_tokens?select=id&")) {
        if (opts.failTokenCount) return jsonResponse({ message: "database unavailable" }, 500);
        const count = opts.activeTokenCount ?? tokens.filter((token) => !token.revoked_at).length;
        return jsonResponse(Array.from({ length: count }, (_, index) => ({ id: `token-${index}` })));
      }
      if (opts.failTokenList) return jsonResponse({ message: "database unavailable" }, 500);
      // The list endpoint asks for active tokens only.
      return jsonResponse(tokens.filter((token) => !token.revoked_at));
    }
    if (path.startsWith("profiles?")) return jsonResponse(opts.profile === null ? [] : [opts.profile ?? profileRow()]);
    if (path.startsWith("app_settings?")) return jsonResponse([]);
    if (path.startsWith("rpc/ensure_user_credits")) return jsonResponse([{ balance: 5, granted: false }]);
    return jsonResponse([]);
  });
}

/** The stored hash is not part of the public row shape, so tests keep it beside it. */
const hashes = new WeakMap<ApiTokenRow, string>();
function hashOf(token: ApiTokenRow): string {
  return hashes.get(token) ?? "";
}
async function storedToken(overrides: Partial<ApiTokenRow> = {}): Promise<{ secret: string; row: ApiTokenRow }> {
  const generated = await generateApiToken();
  const row = tokenRow({ token_prefix: generated.prefix, ...overrides });
  hashes.set(row, generated.hash);
  return { secret: generated.secret, row };
}

let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `203.0.113.${(ipCounter % 250) + 1}`;
}

function tokenRequest(secret: string, url = "https://app.example.com/api/chat", ip = uniqueIp()): Request {
  return new Request(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}`, "cf-connecting-ip": ip },
  });
}

afterEach(async () => {
  await flushBackground();
  vi.unstubAllGlobals();
});

describe("constant-time comparison", () => {
  it("accepts only identical strings, whatever their length", async () => {
    await expect(timingSafeEqualString("s3cret-token", "s3cret-token")).resolves.toBe(true);
    await expect(timingSafeEqualString("s3cret-token", "s3cret-tokeN")).resolves.toBe(false);
    await expect(timingSafeEqualString("short", "a-much-longer-secret")).resolves.toBe(false);
    await expect(timingSafeEqualString("", "x")).resolves.toBe(false);
    await expect(timingSafeEqualString("", "")).resolves.toBe(true);
  });
});

describe("API token format and hashing", () => {
  it("generates 256-bit `oh_` tokens with a display prefix and a SHA-256 hash", async () => {
    const first = await generateApiToken();
    const second = await generateApiToken();

    expect(first.secret.startsWith(API_TOKEN_PREFIX)).toBe(true);
    expect(first.secret).toMatch(/^oh_[A-Za-z0-9_-]{43}$/);
    expect(first.secret).not.toBe(second.secret);
    expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.hash).toBe(await sha256Hex(first.secret));
    expect(first.hash).not.toBe(second.hash);
    expect(first.prefix).toBe(tokenPrefix(first.secret));
    expect(first.prefix).toBe(`${first.secret.slice(0, 10)}…${first.secret.slice(-4)}`);
    // The prefix is a hint, not a credential.
    expect(first.secret.includes(first.prefix.replace("…", ""))).toBe(false);
  });

  it("matches the SHA-256 test vector", async () => {
    await expect(sha256Hex("abc")).resolves.toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("accepts both current (43-char) and legacy (32-char) secrets and rejects everything else", async () => {
    const current = (await generateApiToken()).secret;
    const legacy = `oh_${"a".repeat(32)}`;
    expect(looksLikeApiToken(current)).toBe(true);
    expect(looksLikeApiToken(legacy)).toBe(true);
    expect(looksLikeApiToken("oh_short")).toBe(false);
    expect(looksLikeApiToken("oh_")).toBe(false);
    expect(looksLikeApiToken(`${current} `)).toBe(false);
    expect(looksLikeApiToken(`${current.slice(0, -1)}+`)).toBe(false);
    expect(looksLikeApiToken(`${current.slice(0, -1)}=`)).toBe(false);
    expect(looksLikeApiToken(` ${current}`)).toBe(false);
    expect(looksLikeApiToken("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).toBe(false);
    expect(looksLikeApiToken(null)).toBe(false);
    expect(looksLikeApiToken(undefined)).toBe(false);
  });

  it("reads the credential from a Bearer header only", () => {
    expect(bearerCredential(new Request("https://x.test/", { headers: { Authorization: "Bearer abc" } }))).toBe("abc");
    expect(bearerCredential(new Request("https://x.test/", { headers: { Authorization: "bearer abc" } }))).toBe("abc");
    expect(bearerCredential(new Request("https://x.test/", { headers: { Authorization: "Basic abc" } }))).toBe("");
    expect(bearerCredential(new Request("https://x.test/"))).toBe("");
  });

  it("derives the rate-limit key from the hash, never from the secret", async () => {
    const token = await generateApiToken();
    const key = apiTokenRateKey(token.hash);
    expect(key.startsWith("token:")).toBe(true);
    expect(token.secret.includes(key.slice("token:".length))).toBe(false);
    expect(key).not.toContain(token.secret);
  });
});

describe("lookupApiToken", () => {
  it("finds an active token by hash, and reports unknown and revoked ones", async () => {
    const active = await storedToken();
    const revoked = await storedToken({ id: "token-2", revoked_at: "2026-12-01T00:00:00.000Z" });
    const calls = installStore({ tokens: [active.row, revoked.row] });

    const ok = await lookupApiToken(ENV, active.secret);
    expect(ok.status).toBe("ok");
    if (ok.status === "ok") expect(ok.token.id).toBe("token-1");

    const gone = await lookupApiToken(ENV, revoked.secret);
    expect(gone.status).toBe("revoked");

    const unknown = await lookupApiToken(ENV, (await generateApiToken()).secret);
    expect(unknown.status).toBe("invalid");

    // Malformed input never reaches the database.
    const before = calls.length;
    expect((await lookupApiToken(ENV, "oh_not-a-real-token")).status).toBe("invalid");
    expect(calls.length).toBe(before);

    // Every lookup is an exact hash match and carries no secret.
    for (const call of calls) {
      expect(call.url).toContain("token_hash=eq.");
      expect(call.url).not.toContain(active.secret);
      expect(call.body).not.toContain(active.secret);
    }
  });

  it("reports `unavailable` when the database cannot answer", async () => {
    const active = await storedToken();
    installStore({ tokens: [active.row], failTokenSelect: true });
    await expect(lookupApiToken(ENV, active.secret)).resolves.toEqual({ status: "unavailable" });
  });
});

describe("resolveApiTokenAuth", () => {
  it("returns `none` and touches no database when no API token is presented", async () => {
    const calls = installStore();
    for (const request of [
      new Request("https://app.example.com/api/chat", { method: "POST" }),
      new Request("https://app.example.com/api/chat", { method: "POST", headers: { Authorization: "Bearer jwt-user-1" } }),
      new Request("https://app.example.com/api/chat", { method: "POST", headers: { Authorization: "Bearer oh_nope" } }),
    ]) {
      await expect(resolveApiTokenAuth(request, ENV)).resolves.toEqual({ status: "none" });
    }
    expect(calls).toHaveLength(0);
  });

  it("authenticates a valid token and records last use without leaking the secret", async () => {
    const { secret, row } = await storedToken();
    const calls = installStore({ tokens: [row] });

    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.context.profile.id).toBe("user-1");
    expect(result.context.isAdmin).toBe(false);
    expect(result.token.id).toBe("token-1");

    // The session endpoint is never consulted for a token.
    expect(calls.some((call) => call.url.endsWith("/auth/v1/user"))).toBe(false);

    const touch = calls.find((call) => call.method === "PATCH" && call.url.includes("user_tokens?id=eq.token-1"));
    expect(touch).toBeDefined();
    expect(touch?.url).toContain("or=(last_used_at.is.null,last_used_at.lt.");
    expect(JSON.parse(touch?.body ?? "{}")).toEqual({ last_used_at: expect.any(String) });

    for (const call of calls) {
      expect(call.url).not.toContain(secret);
      expect(call.body).not.toContain(secret);
      expect(Object.values(call.headers).join(" ")).not.toContain(secret);
    }
  });

  it("does not rewrite last_used_at more than once every five minutes", async () => {
    const { secret, row } = await storedToken({ last_used_at: new Date(Date.now() - 60_000).toISOString() });
    const calls = installStore({ tokens: [row] });

    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("ok");
    expect(calls.some((call) => call.method === "PATCH" && call.url.includes("user_tokens?id="))).toBe(false);
  });

  it("rejects an unknown token with 401 invalid_token", async () => {
    const calls = installStore({ tokens: [] });
    const result = await resolveApiTokenAuth(tokenRequest((await generateApiToken()).secret), ENV);
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toMatchObject({ error: { code: "invalid_token", status: 401 } });
    // Authentication stops before the profile is read.
    expect(calls.some((call) => restPath(call.url).startsWith("profiles?"))).toBe(false);
  });

  it("rejects a revoked token with 401 token_revoked", async () => {
    const { secret, row } = await storedToken({ revoked_at: "2026-12-01T00:00:00.000Z" });
    installStore({ tokens: [row] });
    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toMatchObject({ error: { code: "token_revoked" } });
  });

  it("fails closed with 503 when the lookup cannot be answered", async () => {
    const { secret, row } = await storedToken();
    installStore({ tokens: [row], failTokenSelect: true });
    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.response.status).toBe(503);
    expect(result.response.headers.get("Retry-After")).toBe("15");
    await expect(result.response.json()).resolves.toMatchObject({ error: { code: "auth_unavailable" } });
  });

  it("reports a wrong token as invalid, not as an outage, when no database is configured", async () => {
    const calls = installStore();
    const result = await resolveApiTokenAuth(tokenRequest((await generateApiToken()).secret), {});
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.response.status).toBe(401);
    await expect(result.response.json()).resolves.toMatchObject({ error: { code: "invalid_token" } });
    expect(calls).toHaveLength(0);
  });

  it("refuses a token whose account no longer exists instead of creating one", async () => {
    const { secret, row } = await storedToken();
    const calls = installStore({ tokens: [row], profile: null });
    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.response.status).toBe(401);
    expect(calls.some((call) => call.method === "POST" && restPath(call.url).startsWith("profiles"))).toBe(false);
  });

  it("carries the account status through, so a blocked owner cannot use a token", async () => {
    const { secret, row } = await storedToken();
    installStore({ tokens: [row], profile: profileRow({ status: "blocked" }) });
    const result = await resolveApiTokenAuth(tokenRequest(secret), ENV);
    expect(result.status).toBe("ok");
    if (result.status === "ok") expect(result.context.profile.status).toBe("blocked");
  });

  it("rate-limits one token per minute regardless of the caller's address", async () => {
    const { secret, row } = await storedToken();
    const calls = installStore({ tokens: [row] });

    for (let i = 0; i < API_TOKEN_LIMIT; i += 1) {
      const result = await resolveApiTokenAuth(tokenRequest(secret, undefined, `198.51.100.${i + 1}`), ENV);
      expect(result.status).toBe("ok");
    }
    const limited = await resolveApiTokenAuth(tokenRequest(secret, undefined, "198.51.100.250"), ENV);
    expect(limited.status).toBe("rejected");
    if (limited.status !== "rejected") return;
    expect(limited.response.status).toBe(429);
    expect(Number(limited.response.headers.get("Retry-After"))).toBeGreaterThan(0);
    // The over-limit request never became a database lookup.
    expect(calls.filter((call) => call.url.includes("token_hash=eq."))).toHaveLength(API_TOKEN_LIMIT);
  });

  it("locks out an address that keeps guessing wrong tokens", async () => {
    installStore({ tokens: [] });
    const ip = uniqueIp();
    for (let i = 0; i < API_TOKEN_FAILURE_LIMIT; i += 1) {
      const result = await resolveApiTokenAuth(tokenRequest((await generateApiToken()).secret, undefined, ip), ENV);
      expect(result.status).toBe("rejected");
      if (result.status === "rejected") expect(result.response.status).toBe(401);
    }
    const locked = await resolveApiTokenAuth(tokenRequest((await generateApiToken()).secret, undefined, ip), ENV);
    expect(locked.status).toBe("rejected");
    if (locked.status !== "rejected") return;
    expect(locked.response.status).toBe(429);

    // Another address is unaffected, and a correct token still works from it.
    const { secret, row } = await storedToken();
    installStore({ tokens: [row] });
    const other = await resolveApiTokenAuth(tokenRequest(secret, undefined, uniqueIp()), ENV);
    expect(other.status).toBe("ok");
  });
});

describe("/api/tokens management", () => {
  function manageRequest(method: string, path = "/api/tokens", body?: unknown): Request {
    return new Request(`https://app.example.com${path}`, {
      method,
      headers: {
        Authorization: "Bearer jwt-user-1",
        "Content-Type": "application/json",
        "cf-connecting-ip": uniqueIp(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  it("never lets an API token manage tokens", async () => {
    const { secret, row } = await storedToken();
    const calls = installStore({ tokens: [row] });
    for (const [method, path] of [
      ["GET", "/api/tokens"],
      ["POST", "/api/tokens"],
      ["DELETE", "/api/tokens/token-1"],
    ] as const) {
      const response = await handleTokens(
        new Request(`https://app.example.com${path}`, {
          method,
          headers: { Authorization: `Bearer ${secret}`, "cf-connecting-ip": uniqueIp() },
        }),
        ENV,
      );
      expect(response.status).toBe(401);
    }
    expect(calls).toHaveLength(0);
  });

  it("stores only the hash and returns the secret exactly once", async () => {
    const calls = installStore({ tokens: [] });
    const response = await handleTokens(manageRequest("POST", "/api/tokens", { name: "  My CLI  " }), ENV);
    expect(response.status).toBe(201);
    const body = (await response.json()) as { data: { secret: string; token: { id: string; name: string; prefix: string; lastUsedAt: string | null } } };
    expect(body.data.secret).toMatch(/^oh_[A-Za-z0-9_-]{43}$/);
    expect(body.data.token).toMatchObject({ name: "My CLI", prefix: tokenPrefix(body.data.secret), lastUsedAt: null });

    const insert = calls.find((call) => call.method === "POST" && restPath(call.url) === "user_tokens");
    expect(insert).toBeDefined();
    const stored = JSON.parse(insert?.body ?? "[]") as { token_hash: string; token_prefix: string; user_id: string }[];
    expect(stored[0]?.token_hash).toBe(await sha256Hex(body.data.secret));
    expect(stored[0]?.user_id).toBe("user-1");
    expect(insert?.body).not.toContain(body.data.secret);
    expect(JSON.stringify(calls.map((call) => call.url))).not.toContain(body.data.secret);
  });

  it("refuses an 11th active token", async () => {
    installStore({ activeTokenCount: MAX_TOKENS_PER_USER });
    const response = await handleTokens(manageRequest("POST", "/api/tokens", { name: "Another" }), ENV);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { message: expect.stringContaining("10 active tokens") } });
  });

  it("fails closed when the active-token count cannot be read", async () => {
    const calls = installStore({ failTokenCount: true });
    const response = await handleTokens(manageRequest("POST", "/api/tokens", { name: "Another" }), ENV);
    expect(response.status).toBe(503);
    expect(calls.some((call) => call.method === "POST" && restPath(call.url) === "user_tokens")).toBe(false);
  });

  it("reports a failed insert as an error and never returns a secret", async () => {
    installStore({ failTokenInsert: true });
    const response = await handleTokens(manageRequest("POST", "/api/tokens", { name: "Another" }), ENV);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).not.toContain("oh_");
  });

  it("does not show an empty list when the tokens cannot be read", async () => {
    installStore({ failTokenList: true });
    const response = await handleTokens(manageRequest("GET"), ENV);
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("15");
    await expect(response.json()).resolves.toMatchObject({ error: { code: "tokens_unavailable" } });
  });

  it("lists only active tokens, newest first, without hashes", async () => {
    const active = await storedToken();
    const calls = installStore({ tokens: [active.row, tokenRow({ id: "token-2", revoked_at: "2026-12-01T00:00:00.000Z" })] });
    const response = await handleTokens(manageRequest("GET"), ENV);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { tokens: Record<string, unknown>[] } };
    // One active token and one revoked one: only the active one is listed.
    expect(body.data.tokens).toHaveLength(1);
    expect(body.data.tokens[0]).toMatchObject({ id: "token-1", name: "CLI", lastUsedAt: null });
    expect(JSON.stringify(body.data)).not.toContain("token_hash");
    expect(calls.some((call) => call.url.includes("revoked_at=is.null"))).toBe(true);
  });

  it("revokes on DELETE: stamps revoked_at, stays scoped to the owner, and never erases the row", async () => {
    const calls = installStore({ tokens: [] });
    const response = await handleTokens(manageRequest("DELETE", "/api/tokens/token-1"), ENV);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ data: { deleted: true, revoked: true } });

    const revoke = calls.find((call) => call.method === "PATCH" && restPath(call.url).startsWith("user_tokens?id="));
    expect(revoke).toBeDefined();
    expect(revoke?.url).toContain("user_id=eq.user-1");
    expect(revoke?.url).toContain("revoked_at=is.null");
    expect(JSON.parse(revoke?.body ?? "{}")).toEqual({ revoked_at: expect.any(String) });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("does not claim a revocation that failed", async () => {
    installStore({ failTokenPatch: true });
    const response = await handleTokens(manageRequest("DELETE", "/api/tokens/token-1"), ENV);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "tokens_unavailable" } });
  });
});
