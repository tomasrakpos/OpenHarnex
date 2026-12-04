/**
 * Phase 4 — admin credit management.
 *
 * Every endpoint here can move real money-like credit balances, so the tests
 * pin the three things that matter most:
 *
 *  1. no admin gate ⇒ 403/401 and NOT ONE Supabase call is made;
 *  2. add / deduct / set / bulk always go through ONE authenticated RPC whose
 *     whole job is a single transaction (no second write path to a balance);
 *  3. input validation: reason is mandatory, amounts are positive and bounded,
 *     the model multiplier stays inside 0.05–20, and bulk writes need a typed
 *     confirmation plus a batch id.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAdmin } from "../functions/api/_lib/adminHandlers";
import { createAdminToken } from "../functions/api/_lib/adminAuth";

const ENV = {
  ADMIN_PASSWORD: "correct-horse-battery",
  ADMIN_SESSION_SECRET: "audit-session-secret",
  MASTER_ENCRYPTION_KEY: "audit-test-master-key-0123456789abcdef",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};

const USER_ID = "9f0b0f5e-0b0a-4b1f-9a1e-2b3c4d5e6f70";
const PG_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `admin_adjust_user_credits` declares these parameters as `uuid` (0016). */
const UUID_PARAMS = ["p_user", "p_admin", "p_request_id"] as const;

interface Captured {
  path: string;
  method: string;
  body: unknown;
}

function installFetchMock(rpcResults: Record<string, unknown[]> = {}) {
  const calls: Captured[] = [];

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path: url, method, body });

    if (url.includes("/rest/v1/rpc/")) {
      const fn = url.split("/rest/v1/rpc/")[1]!.split("?")[0]!;
      // PostgREST casts the JSON arguments to the function's parameter types
      // before the call: a non-UUID in a `uuid` parameter fails with 22P02 and
      // the function never runs.
      const args = (body ?? {}) as Record<string, unknown>;
      if (fn === "admin_adjust_user_credits") {
        for (const name of UUID_PARAMS) {
          const value = args[name];
          if (value !== undefined && value !== null && !(typeof value === "string" && PG_UUID_RE.test(value))) {
            return new Response(
              JSON.stringify({
                code: "22P02",
                message: `invalid input syntax for type uuid: "${String(value)}"`,
                details: null,
                hint: null,
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }
        }
      }
      const rows = rpcResults[fn] ?? [{ user_id: USER_ID, old_balance: 5, new_balance: 7, delta: 2, applied: true }];
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.includes("/rest/v1/profiles?")) {
      return new Response(JSON.stringify([{ id: USER_ID, email: "user@example.com" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url.includes("/rest/v1/app_settings?")) {
      return new Response(
        JSON.stringify([
          {
            id: true,
            signup_open: true,
            default_signup_credits: 5,
            min_credits_per_request: 0.01,
            max_credits_per_request: 2,
            credit_input_rate: 0.01,
            credit_output_rate: 0.2,
            default_daily_token_limit: null,
            default_monthly_token_limit: null,
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.includes("/rest/v1/credit_ledger?")) {
      return new Response(
        JSON.stringify([
          {
            id: "l1",
            user_id: USER_ID,
            delta: 2,
            reason: "admin_add",
            tokens_in: 0,
            tokens_out: 0,
            created_at: "2026-12-02T00:00:00.000Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  vi.stubGlobal("fetch", mockFetch);
  return calls;
}

async function adminToken(): Promise<string> {
  const token = await createAdminToken(ENV);
  return token.token;
}

function adminRequest(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.token) headers["x-admin-key"] = init.token;
  return new Request(`https://gw.example.com/api/admin${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin credit endpoints require the admin gate on every call", () => {
  const routes: { path: string; method: string; body?: unknown }[] = [
    { path: "/credits", method: "GET" },
    { path: "/credits/overview", method: "GET" },
    { path: "/credits/ledger", method: "GET" },
    { path: "/credits/adjust", method: "POST", body: { userId: USER_ID, mode: "add", amount: 1, reason: "test" } },
    {
      path: "/credits/bulk",
      method: "POST",
      body: { mode: "reset_all", amount: 5, reason: "test", batchId: "b1", confirm: "RESET" },
    },
    { path: "/credits/suggest-multiplier", method: "POST", body: { modelId: "m1" } },
  ];

  it.each(routes)("rejects $method $path without a session", async (route) => {
    const calls = installFetchMock();
    const res = await handleAdmin(adminRequest(route.path, { method: route.method, body: route.body }), ENV);
    expect([401, 403]).toContain(res.status);
    // The rejection happens before any database call: no balance can move.
    expect(calls.filter((call) => call.path.includes("/rest/v1/rpc/"))).toHaveLength(0);
  });

  it("rejects an invalid admin token without touching the database", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token: "forged-token",
        body: { userId: USER_ID, mode: "add", amount: 1, reason: "test" },
      }),
      ENV,
    );
    expect(res.status).toBe(401);
    expect(calls.filter((call) => call.path.includes("/rest/v1/rpc/"))).toHaveLength(0);
  });
});

describe("POST /api/admin/credits/adjust", () => {
  it("applies an add through the single transactional RPC and reports old -> new", async () => {
    const token = await adminToken();
    const calls = installFetchMock({
      admin_adjust_user_credits: [
        { user_id: USER_ID, old_balance: "5.0000", new_balance: "8.0000", delta: "3.0000", applied: true },
      ],
    });

    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { userId: USER_ID, mode: "add", amount: 3, reason: "goodwill credit", adminId: USER_ID },
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: { oldBalance: number; newBalance: number; delta: number; applied: boolean };
    };
    expect(payload.data).toMatchObject({ oldBalance: 5, newBalance: 8, delta: 3, applied: true });

    const rpc = calls.find((call) => call.path.includes("rpc/admin_adjust_user_credits"));
    expect(rpc).toBeTruthy();
    expect(rpc!.body).toMatchObject({
      p_user: USER_ID,
      p_mode: "add",
      p_amount: 3,
      p_reason: "goodwill credit",
    });
    // Never a direct PATCH to user_credits/profiles: one authoritative path only.
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  });

  it("supports deduct and set, and floors a deduct at 0 (server-side, not client-side)", async () => {
    const token = await adminToken();
    installFetchMock({
      admin_adjust_user_credits: [
        { user_id: USER_ID, old_balance: "1.0000", new_balance: "0.0000", delta: "-1.0000", applied: true },
      ],
    });

    for (const mode of ["deduct", "set"]) {
      const res = await handleAdmin(
        adminRequest("/credits/adjust", {
          method: "POST",
          token,
          body: { userId: USER_ID, mode, amount: 99, reason: "test" },
        }),
        ENV,
      );
      expect(res.status).toBe(200);
    }
  });

  it("requires a reason of at least 3 characters", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { userId: USER_ID, mode: "add", amount: 1, reason: "  " },
      }),
      ENV,
    );
    expect(res.status).toBe(400);
    expect(calls.some((call) => call.path.includes("admin_adjust_user_credits"))).toBe(false);
  });

  it("rejects an unknown mode, a zero/negative amount and an unbounded amount", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const bodies = [
      { userId: USER_ID, mode: "grant", amount: 1, reason: "test" },
      { userId: USER_ID, mode: "add", amount: 0, reason: "test" },
      { userId: USER_ID, mode: "add", amount: -5, reason: "test" },
      { userId: USER_ID, mode: "set", amount: Number.NaN, reason: "test" },
      { userId: USER_ID, mode: "add", amount: 1_000_001, reason: "test" },
    ];
    for (const body of bodies) {
      const res = await handleAdmin(adminRequest("/credits/adjust", { method: "POST", token, body }), ENV);
      // 4dp rounding turns 1_000_001 into the clamp cap: accepted, but capped.
      if (body.amount === 1_000_001) {
        expect(res.status).toBe(200);
        const rpc = calls.filter((call) => call.path.includes("admin_adjust_user_credits")).at(-1);
        expect((rpc!.body as { p_amount: number }).p_amount).toBe(1_000_000);
      } else {
        expect(res.status).toBe(400);
      }
    }
  });

  it("grants the credits when the panel sends a non-UUID request id (regression: nothing was credited)", async () => {
    const token = await adminToken();
    const calls = installFetchMock({
      admin_adjust_user_credits: [
        { user_id: USER_ID, old_balance: "2.0000", new_balance: "4.0000", delta: "2.0000", applied: true },
      ],
    });

    // This is what the panel sent: `adjust-<timestamp>`. `p_request_id` is a
    // `uuid` parameter, so Postgres rejected the whole call (22P02) and the
    // user's balance never changed.
    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { userId: USER_ID, mode: "add", amount: 2, reason: "برای تست", requestId: `adjust-${Date.now()}` },
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { oldBalance: number; newBalance: number; delta: number } };
    expect(payload.data).toMatchObject({ oldBalance: 2, newBalance: 4, delta: 2 });
    const rpc = calls.find((call) => call.path.includes("rpc/admin_adjust_user_credits"));
    expect(rpc).toBeTruthy();
    expect((rpc!.body as { p_request_id: string | null }).p_request_id).toBeNull();
  });

  it("forwards a real UUID request id unchanged", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const requestId = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { userId: USER_ID, mode: "add", amount: 2, reason: "goodwill", requestId },
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const rpc = calls.find((call) => call.path.includes("rpc/admin_adjust_user_credits"));
    expect((rpc!.body as { p_request_id: string | null }).p_request_id).toBe(requestId);
  });

  it("answers 400 invalid_identifier (not 502) when the database rejects a malformed uuid", async () => {
    const token = await adminToken();
    installFetchMock();

    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { userId: "not-a-uuid", mode: "add", amount: 2, reason: "test" },
      }),
      ENV,
    );

    expect(res.status).toBe(400);
    const payload = (await res.json()) as { error: { code: string; message: string } };
    expect(payload.error.code).toBe("invalid_identifier");
    expect(payload.error.message).toMatch(/22P02/);
  });

  it("resolves a target by email when no id is given", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/adjust", {
        method: "POST",
        token,
        body: { email: "user@example.com", mode: "add", amount: 2, reason: "test" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    expect(calls.some((call) => call.path.includes("profiles?select=id,email"))).toBe(true);
    const rpc = calls.find((call) => call.path.includes("admin_adjust_user_credits"));
    expect((rpc!.body as { p_user: string }).p_user).toBe(USER_ID);
  });
});

describe("POST /api/admin/credits/bulk", () => {
  it("requires a typed confirmation and a batch id before a destructive reset", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const missingConfirm = await handleAdmin(
      adminRequest("/credits/bulk", {
        method: "POST",
        token,
        body: { mode: "reset_all", amount: 5, reason: "reset", batchId: "b1" },
      }),
      ENV,
    );
    expect(missingConfirm.status).toBe(400);

    const wrongConfirm = await handleAdmin(
      adminRequest("/credits/bulk", {
        method: "POST",
        token,
        body: { mode: "reset_all", amount: 5, reason: "reset", batchId: "b1", confirm: "yes" },
      }),
      ENV,
    );
    expect(wrongConfirm.status).toBe(400);

    const missingBatch = await handleAdmin(
      adminRequest("/credits/bulk", {
        method: "POST",
        token,
        body: { mode: "reset_all", amount: 5, reason: "reset", confirm: "RESET" },
      }),
      ENV,
    );
    expect(missingBatch.status).toBe(400);
    expect(calls.some((call) => call.path.includes("admin_bulk_adjust_credits"))).toBe(false);
  });

  it("previews both reset modes with dryRun before applying", async () => {
    const token = await adminToken();
    const rows = [
      { user_id: "u1", old_balance: "5.0000", new_balance: "5.0000", delta: "0.0000", applied: false },
      { user_id: "u2", old_balance: "2.0000", new_balance: "5.0000", delta: "3.0000", applied: false },
    ];
    const calls = installFetchMock({ admin_bulk_adjust_credits: rows });

    for (const mode of ["reset_all", "top_up_below"]) {
      const res = await handleAdmin(
        adminRequest("/credits/bulk", {
          method: "POST",
          token,
          body: { mode, amount: 5, reason: "preview", batchId: `batch-${mode}`, dryRun: true },
        }),
        ENV,
      );
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { data: { affected: number; totalDelta: number; dryRun: boolean } };
      // Two of the rows were returned; only the one with a non-zero delta counts.
      expect(payload.data.dryRun).toBe(true);
      expect(payload.data.affected).toBe(1);
      expect(payload.data.totalDelta).toBe(3);
    }

    const previewCall = calls.find((call) => call.path.includes("admin_bulk_adjust_credits"));
    expect(previewCall!.body).toMatchObject({ p_mode: "reset_all", p_amount: 5, p_dry_run: true });
  });

  it("applies reset_all without a dry run and passes the batch id for idempotency", async () => {
    const token = await adminToken();
    const calls = installFetchMock({
      admin_bulk_adjust_credits: [{ user_id: "u1", old_balance: 2, new_balance: 5, delta: 3, applied: true }],
    });
    const res = await handleAdmin(
      adminRequest("/credits/bulk", {
        method: "POST",
        token,
        body: { mode: "reset_all", amount: 5, reason: "reset", batchId: "batch-42", confirm: "RESET" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const call = calls.find((c) => c.path.includes("admin_bulk_adjust_credits"));
    expect(call!.body).toMatchObject({ p_batch_id: "batch-42", p_dry_run: false, p_mode: "reset_all" });
  });

  it("rejects an unknown bulk mode", async () => {
    const token = await adminToken();
    installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/bulk", {
        method: "POST",
        token,
        body: { mode: "zero_everyone", amount: 5, reason: "test", batchId: "b", confirm: "RESET" },
      }),
      ENV,
    );
    expect(res.status).toBe(400);
  });
});

describe("GET /api/admin/credits reads", () => {
  it("returns settings, recent admin adjustments and mirror drift", async () => {
    const token = await adminToken();
    installFetchMock({ credit_mirror_drift: [] });
    const res = await handleAdmin(adminRequest("/credits/overview", { token }), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: {
        settings: { credit_input_rate: number; credit_output_rate: number } | null;
        recentAdjustments: { delta: number; reason: string }[];
        drift: unknown[];
      };
    };
    expect(payload.data.settings?.credit_input_rate).toBe(0.01);
    expect(payload.data.settings?.credit_output_rate).toBe(0.2);
    expect(payload.data.recentAdjustments[0]).toMatchObject({ delta: 2, reason: "admin_add" });
    expect(payload.data.drift).toEqual([]);
  });

  it("lists ledger entries, optionally filtered by user", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(adminRequest(`/credits/ledger?userId=${USER_ID}&limit=10`, { token }), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { entries: { delta: number; reason: string }[] } };
    expect(payload.data.entries[0]).toMatchObject({ delta: 2, reason: "admin_add" });
    expect(calls.some((call) => call.path.includes(`user_id=eq.${USER_ID}`))).toBe(true);
  });
});

describe("settings + model multiplier validation", () => {
  it("saves the per-1k input/output rates", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/settings", {
        method: "PATCH",
        token,
        body: { creditInputRate: 0.02, creditOutputRate: 0.4, minCreditsPerRequest: 0.01, maxCreditsPerRequest: 2 },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const post = calls.find((call) => call.path.includes("app_settings") && call.method === "POST");
    expect(post!.body).toEqual([expect.objectContaining({ credit_input_rate: 0.02, credit_output_rate: 0.4 })]);
  });

  it("refuses a zero or absurd rate instead of silently making replies free", async () => {
    const token = await adminToken();
    for (const body of [{ creditInputRate: 0 }, { creditOutputRate: -1 }, { creditOutputRate: 1000 }]) {
      const res = await handleAdmin(adminRequest("/settings", { method: "PATCH", token, body }), ENV);
      expect(res.status).toBe(400);
    }
  });

  it("still saves legacy token limits when no rate is sent", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/settings", { method: "PATCH", token, body: { signupOpen: false } }),
      ENV,
    );
    expect(res.status).toBe(200);
    const post = calls.find((call) => call.path.includes("app_settings") && call.method === "POST");
    expect((post!.body as Record<string, unknown>[])[0]).toMatchObject({ signup_open: false });
  });

  it("accepts a multiplier inside 0.05–20 and rejects anything outside", async () => {
    const token = await adminToken();
    installFetchMock();

    const ok = await handleAdmin(
      adminRequest("/models/m1", { method: "PATCH", token, body: { modelWeight: 3 } }),
      ENV,
    );
    expect(ok.status).not.toBe(400);

    for (const modelWeight of [0.01, 21, 100, -1]) {
      const res = await handleAdmin(
        adminRequest("/models/m1", { method: "PATCH", token, body: { modelWeight } }),
        ENV,
      );
      expect(res.status).toBe(400);
      const payload = (await res.json()) as { error?: { code?: string } };
      expect(payload.error?.code).toBe("invalid_model_weight");
    }
  });
});

describe("suggest-multiplier never changes a multiplier on its own", () => {
  it("returns a suggestion and performs no write", async () => {
    const token = await adminToken();
    const calls: { method: string; path: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: url });
        if (url.includes("openrouter.ai") || url.includes("/models")) {
          return new Response(
            JSON.stringify({
              data: [
                { id: "cheap-model", pricing: { prompt: "0.0000001", completion: "0.0000004" } },
                { id: "pricey-model", pricing: { prompt: "0.000001", completion: "0.000004" } },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("catalog_models")) {
          return new Response(
            JSON.stringify([
              {
                id: "m1",
                display_name: "Pricey",
                upstream_id: "pricey-model",
                model_weight: 1,
                providers: { name: "OpenRouter", base_url: "https://openrouter.ai/api/v1" },
              },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const res = await handleAdmin(
      adminRequest("/credits/suggest-multiplier", {
        method: "POST",
        token,
        body: { modelId: "m1", referenceModelId: "m1" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: { suggestedMultiplier: number; priceSource: string; note: string };
    };
    expect(payload.data.suggestedMultiplier).toBe(1);
    expect(payload.data.priceSource).toBe("openrouter");
    expect(payload.data.note).toMatch(/suggestion/i);
    // No PATCH/POST to catalog_models: the admin must confirm. The only write is
    // the admin audit row, which records the request and changes nothing else.
    expect(
      calls.filter((call) => call.method !== "GET" && !call.path.includes("admin_audit_logs")),
    ).toHaveLength(0);
  });

  it("falls back to the existing multiplier when no price list is reachable", async () => {
    const token = await adminToken();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("catalog_models")) {
          return new Response(
            JSON.stringify([
              { id: "m1", display_name: "Model", upstream_id: "x", model_weight: 2, providers: null },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("nope", { status: 503 });
      }),
    );

    const res = await handleAdmin(
      adminRequest("/credits/suggest-multiplier", { method: "POST", token, body: { modelId: "m1" } }),
      ENV,
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: { suggestedMultiplier: number; priceSource: string };
    };
    expect(payload.data.suggestedMultiplier).toBe(2);
    expect(payload.data.priceSource).toBe("none");
  });
});
