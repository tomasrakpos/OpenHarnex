/**
 * Rate limiting: the in-memory guard always applies, and the optional shared
 * Supabase counter (migration 0017) is consulted for the critical scopes when
 * RATE_LIMIT_BACKEND is enabled. The shared counter must fail open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkRateLimit,
  CRITICAL_SCOPES,
  distributedLimiterEnabled,
  enforceRateLimit,
  resetRateLimitWarnings,
  type RateLimitEnv,
} from "../functions/api/_lib/rateLimit";
import { rateLimit, rateLimitPeek } from "../functions/api/security";

const ENV: RateLimitEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

function req(ip: string): Request {
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: { "cf-connecting-ip": ip },
  });
}

function stubSharedCounter(handler: (body: Record<string, unknown>) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/rest/v1/rpc/check_rate_limit")) {
      return handler(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    }
    return new Response("unexpected fetch " + url, { status: 599 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  resetRateLimitWarnings();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("distributedLimiterEnabled", () => {
  it("is off by default", () => {
    expect(distributedLimiterEnabled(ENV, "server-chat")).toBe(false);
    expect(distributedLimiterEnabled({ ...ENV, RATE_LIMIT_BACKEND: "memory" }, "server-chat")).toBe(false);
  });

  it("needs a configured Supabase service key", () => {
    expect(distributedLimiterEnabled({ RATE_LIMIT_BACKEND: "supabase" }, "server-chat")).toBe(false);
    expect(distributedLimiterEnabled({ ...ENV, RATE_LIMIT_BACKEND: "supabase" }, "server-chat")).toBe(true);
  });

  it("covers only the critical scopes unless supabase-all is selected", () => {
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    expect(CRITICAL_SCOPES.has("server-chat")).toBe(true);
    expect(CRITICAL_SCOPES.has("api-token")).toBe(true);
    expect(CRITICAL_SCOPES.has("api-token-invalid")).toBe(true);
    expect(distributedLimiterEnabled(env, "server-chat")).toBe(true);
    expect(distributedLimiterEnabled(env, "api-token")).toBe(true);
    expect(distributedLimiterEnabled(env, "models")).toBe(false);
    expect(distributedLimiterEnabled({ ...env, RATE_LIMIT_BACKEND: "supabase-all" }, "models")).toBe(true);
  });
});

describe("rateLimitPeek", () => {
  it("reports the decision without recording a call", () => {
    const scope = "unit-peek-a";
    const key = "203.0.113.77";
    expect(rateLimitPeek(scope, key, 2, 60_000)).toEqual({ ok: true, retryAfter: 0 });
    // Peeking never consumes budget.
    for (let i = 0; i < 5; i += 1) expect(rateLimitPeek(scope, key, 2, 60_000).ok).toBe(true);
    expect(rateLimit(scope, key, 2, 60_000).ok).toBe(true);
    expect(rateLimit(scope, key, 2, 60_000).ok).toBe(true);
    // Budget spent: peeking and calling both refuse, and Retry-After is set.
    const peeked = rateLimitPeek(scope, key, 2, 60_000);
    expect(peeked.ok).toBe(false);
    expect(peeked.retryAfter).toBeGreaterThan(0);
    expect(rateLimit(scope, key, 2, 60_000).ok).toBe(false);
    // Other keys are unaffected.
    expect(rateLimitPeek(scope, "203.0.113.78", 2, 60_000).ok).toBe(true);
  });

  it("lets a spent budget expire with the window", () => {
    vi.useFakeTimers();
    try {
      const scope = "unit-peek-b";
      const key = "203.0.113.79";
      expect(rateLimit(scope, key, 1, 1_000).ok).toBe(true);
      expect(rateLimitPeek(scope, key, 1, 1_000).ok).toBe(false);
      vi.advanceTimersByTime(1_001);
      expect(rateLimitPeek(scope, key, 1, 1_000).ok).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("enforceRateLimit (memory)", () => {
  it("allows up to the limit and then answers 429 with Retry-After", async () => {
    const request = req("203.0.113.10");
    for (let i = 0; i < 3; i += 1) {
      expect(await enforceRateLimit(request, {}, "unit-memory-a", undefined, 3, 60_000, "Slow down.")).toBeNull();
    }
    const blocked = await enforceRateLimit(request, {}, "unit-memory-a", undefined, 3, 60_000, "Slow down.");
    expect(blocked).not.toBeNull();
    expect(blocked!.status).toBe(429);
    expect(blocked!.headers.get("Retry-After")).toMatch(/^\d+$/);
    expect(Number(blocked!.headers.get("Retry-After"))).toBeGreaterThan(0);
    const body = (await blocked!.json()) as { error: { code?: string; message?: string; status?: number } };
    expect(body.error.code).toBe("rate_limited");
    expect(body.error.message).toBe("Slow down.");
    expect(body.error.status).toBe(429);
  });

  it("buckets by the platform-verified address", async () => {
    expect(await enforceRateLimit(req("203.0.113.20"), {}, "unit-memory-b", undefined, 1, 60_000, "Slow down.")).toBeNull();
    // A different caller is unaffected…
    expect(await enforceRateLimit(req("203.0.113.21"), {}, "unit-memory-b", undefined, 1, 60_000, "Slow down.")).toBeNull();
    // …and a caller cannot escape its bucket by spoofing x-forwarded-for.
    const spoof = new Request("https://app.example.com/api/chat", {
      method: "POST",
      headers: { "cf-connecting-ip": "203.0.113.20", "x-forwarded-for": "198.51.100.1" },
    });
    const blocked = await enforceRateLimit(spoof, {}, "unit-memory-b", undefined, 1, 60_000, "Slow down.");
    expect(blocked?.status).toBe(429);
  });

  it("accepts an explicit key (per-user limits)", async () => {
    const request = req("203.0.113.30");
    expect(await enforceRateLimit(request, {}, "unit-memory-c", "user-1", 1, 60_000, "Slow down.")).toBeNull();
    expect(await enforceRateLimit(request, {}, "unit-memory-c", "user-2", 1, 60_000, "Slow down.")).toBeNull();
    expect((await enforceRateLimit(request, {}, "unit-memory-c", "user-1", 1, 60_000, "Slow down."))?.status).toBe(429);
  });
});

describe("enforceRateLimit (shared Supabase counter)", () => {
  it("denies when the shared counter says the caller is over the limit", async () => {
    const fetchMock = stubSharedCounter(() =>
      new Response(JSON.stringify([{ allowed: false, retry_after: 7 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    const blocked = await enforceRateLimit(req("203.0.113.40"), env, "server-chat", undefined, 30, 60_000, "Slow down.");
    expect(blocked?.status).toBe(429);
    expect(blocked!.headers.get("Retry-After")).toBe("7");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init?.body))).toEqual({
      p_scope: "server-chat",
      p_key: "203.0.113.40",
      p_limit: 30,
      p_window_seconds: 60,
    });
  });

  it("allows when the shared counter allows", async () => {
    stubSharedCounter(() =>
      new Response(JSON.stringify([{ allowed: true, retry_after: 0 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    expect(await enforceRateLimit(req("203.0.113.41"), env, "server-chat", undefined, 30, 60_000, "Slow down.")).toBeNull();
  });

  it("does not call the shared counter for non-critical scopes", async () => {
    const fetchMock = stubSharedCounter(() => new Response("[]", { status: 200 }));
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    expect(await enforceRateLimit(req("203.0.113.42"), env, "models", undefined, 120, 60_000, "Slow down.")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails open when the RPC is missing (migration 0017 not applied) or unreachable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubSharedCounter(() =>
      new Response(JSON.stringify({ code: "PGRST202", message: "Could not find the function" }), { status: 404 }),
    );
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    expect(await enforceRateLimit(req("203.0.113.43"), env, "server-chat", undefined, 30, 60_000, "Slow down.")).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    expect(await enforceRateLimit(req("203.0.113.44"), env, "server-chat", undefined, 30, 60_000, "Slow down.")).toBeNull();
    // The warning is emitted once per isolate, not once per request.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps the in-memory limit as a floor even when the shared counter allows", async () => {
    stubSharedCounter(() =>
      new Response(JSON.stringify([{ allowed: true, retry_after: 0 }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const env = { ...ENV, RATE_LIMIT_BACKEND: "supabase" };
    const request = req("203.0.113.45");
    expect(await enforceRateLimit(request, env, "coarena-chat", undefined, 1, 60_000, "Slow down.")).toBeNull();
    const blocked = await enforceRateLimit(request, env, "coarena-chat", undefined, 1, 60_000, "Slow down.");
    expect(blocked?.status).toBe(429);
  });

  it("checkRateLimit reports the decision without building a response", async () => {
    const decision = await checkRateLimit(req("203.0.113.46"), {}, "unit-decision", undefined, 1, 60_000);
    expect(decision).toEqual({ ok: true, retryAfter: 0 });
    const denied = await checkRateLimit(req("203.0.113.46"), {}, "unit-decision", undefined, 1, 60_000);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.retryAfter).toBeGreaterThan(0);
  });
});
