/**
 * Admin API for the dynamic billing registry (migration 0018).
 *
 * What the tests pin down:
 *   - every route is behind the admin gate: no session, no database call;
 *   - a price is validated as an exact decimal and never coerced to a default;
 *   - every mutation writes its own audit row (`billing.pricing.*`,
 *     `billing.policy.update`, `billing.settings.update`);
 *   - a deployment without migration 0018 gets 503 `pricing_registry_missing`
 *     instead of an empty registry that would silently refuse every request.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdminToken } from "../functions/api/_lib/adminAuth";
import { handleAdmin } from "../functions/api/_lib/adminHandlers";
import { flushBackground } from "../functions/api/_lib/background";

const ENV = {
  ADMIN_PASSWORD: "correct-horse-battery",
  ADMIN_SESSION_SECRET: "audit-session-secret",
  MASTER_ENCRYPTION_KEY: "audit-test-master-key-0123456789abcdef",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-test",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};

const PROVIDER_ID = "11111111-1111-4111-8111-111111111111";
const MODEL_ID = "22222222-2222-4222-8222-222222222222";
const PRICING_ID = "33333333-3333-4333-8333-333333333333";

interface Captured {
  path: string;
  method: string;
  body: unknown;
}

interface MockOptions {
  pricingRows?: Record<string, unknown>[];
  /** Answer the registry reads with this PostgREST error. */
  registryError?: { status: number; code: string; message: string } | null;
  usageRows?: Record<string, unknown>[];
}

const SETTINGS_ROW = {
  id: true,
  signup_open: true,
  default_signup_credits: 5,
  credits_per_usd: "100.000000",
  billing_margin_percent: "0.000",
  billing_credit_quantum: "0.000001",
  billing_min_request_credits: "0.000000",
  billing_missing_usage_policy: "estimate_conservative",
  billing_estimate_chars_per_token: "2.50",
  updated_at: "2026-12-01T00:00:00.000Z",
};

function pricingRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: PRICING_ID,
    provider_id: PROVIDER_ID,
    model_id: MODEL_ID,
    upstream_id: "gpt-4o-mini",
    input_price_per_mtok: "0.150000",
    output_price_per_mtok: "0.600000",
    cached_input_price_per_mtok: "0.030000",
    cache_write_price_per_mtok: null,
    reasoning_price_per_mtok: null,
    other_prices: {},
    currency: "USD",
    pricing_source: "provider_pricing_page",
    last_verified_at: "2026-12-01T00:00:00.000Z",
    enabled: true,
    use_provider_reported_cost: false,
    notes: null,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function installFetchMock(options: MockOptions = {}) {
  const calls: Captured[] = [];
  const pricingRows = options.pricingRows ?? [pricingRow()];
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path: url, method, body });

    const rest = url.includes("/rest/v1/") ? url.slice(url.indexOf("/rest/v1/") + "/rest/v1/".length) : "";

    if (rest.startsWith("model_pricing")) {
      if (options.registryError && method === "GET") {
        return json({ code: options.registryError.code, message: options.registryError.message }, options.registryError.status);
      }
      if (method === "POST") return json([{ ...pricingRow(), ...(Array.isArray(body) ? body[0] : {}) }], 201);
      if (method === "PATCH") {
        const match = pricingRows.find((row) => rest.includes(`id=eq.${row.id}`));
        return json([{ ...(match ?? pricingRow()), ...(body as Record<string, unknown>) }]);
      }
      if (method === "DELETE") return new Response(null, { status: 204 });
      return json(pricingRows);
    }

    if (rest.startsWith("provider_billing_policies")) {
      if (method === "POST") return json([{ ...(Array.isArray(body) ? body[0] : {}), updated_at: "2026-12-03T00:00:00.000Z" }]);
      return json([
        {
          provider_id: PROVIDER_ID,
          missing_usage_policy: "release",
          price_adjustment_percent: "2.500",
          min_request_credits: "0.010000",
          notes: null,
          updated_at: "2026-12-01T00:00:00.000Z",
        },
      ]);
    }

    if (rest.startsWith("app_settings")) {
      if (method === "PATCH") return json([{ ...SETTINGS_ROW, ...(body as Record<string, unknown>) }]);
      return json([SETTINGS_ROW]);
    }

    if (rest.startsWith("providers?")) {
      return json([
        { id: PROVIDER_ID, name: "Harnex", enabled: true },
        { id: "44444444-4444-4444-8444-444444444444", name: "Open", enabled: true },
        { id: "77777777-7777-4777-8777-777777777777", name: "Offline", enabled: false },
      ]);
    }

    if (rest.startsWith("catalog_models?")) {
      const row = (overrides: Record<string, unknown>) => ({
        enabled: true,
        upstream_verified: true,
        site_paid: false,
        ...overrides,
      });
      return json([
        row({ id: MODEL_ID, provider_id: PROVIDER_ID, upstream_id: "gpt-4o-mini", display_name: "GPT-4o mini" }),
        row({ id: "55555555-5555-4555-8555-555555555555", provider_id: "44444444-4444-4444-8444-444444444444", upstream_id: "claude-haiku-5.5", display_name: "Claude Haiku" }),
        // Never reachable by a site request, so never in need of a price.
        row({ id: "66666666-6666-4666-8666-666666666666", provider_id: PROVIDER_ID, upstream_id: "disabled-model", display_name: "Disabled", enabled: false }),
        row({ id: "66666666-6666-4666-8666-666666666667", provider_id: PROVIDER_ID, upstream_id: "unverified-model", display_name: "Unverified", upstream_verified: false }),
        row({ id: "66666666-6666-4666-8666-666666666668", provider_id: PROVIDER_ID, upstream_id: "paid-model", display_name: "Paid plan", site_paid: true }),
        row({ id: "66666666-6666-4666-8666-666666666669", provider_id: "77777777-7777-4777-8777-777777777777", upstream_id: "offline-provider-model", display_name: "Offline provider" }),
      ]);
    }

    if (rest.startsWith("usage_events?")) return json(options.usageRows ?? []);

    if (rest.startsWith("admin_audit_logs")) return new Response(null, { status: 201 });

    return json([]);
  });

  vi.stubGlobal("fetch", mockFetch);
  return calls;
}

async function adminToken(): Promise<string> {
  return (await createAdminToken(ENV)).token;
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

const validPrice = (overrides: Record<string, unknown> = {}) => ({
  providerId: PROVIDER_ID,
  modelId: MODEL_ID,
  upstreamId: "gpt-4o-mini",
  inputPerMtok: "0.15",
  outputPerMtok: "0.6",
  cachedInputPerMtok: "0.03",
  pricingSource: "provider_pricing_page",
  lastVerifiedAt: "2026-12-01",
  enabled: true,
  useProviderReportedCost: false,
  ...overrides,
});

const audits = (calls: Captured[], scope: string) =>
  calls.filter(
    (call) =>
      call.path.includes("/rest/v1/admin_audit_logs") &&
      Array.isArray(call.body) &&
      (call.body[0] as { scope?: string })?.scope === scope,
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin pricing endpoints require the admin gate", () => {
  const routes: { path: string; method: string; body?: unknown }[] = [
    { path: "/pricing", method: "GET" },
    { path: "/pricing", method: "POST", body: validPrice() },
    { path: `/pricing/${PRICING_ID}`, method: "PATCH", body: validPrice() },
    { path: `/pricing/${PRICING_ID}`, method: "DELETE" },
    { path: `/pricing/policies/${PROVIDER_ID}`, method: "PATCH", body: { missingUsagePolicy: "release" } },
    { path: "/pricing/settings", method: "PATCH", body: { creditsPerUsd: "100" } },
    { path: "/pricing/usage", method: "GET" },
  ];

  it.each(routes)("rejects $method $path without a session and never touches the database", async (route) => {
    const calls = installFetchMock();
    const res = await handleAdmin(adminRequest(route.path, { method: route.method, body: route.body }), ENV);
    expect([401, 403]).toContain(res.status);
    expect(calls.filter((call) => call.path.includes("/rest/v1/model_pricing"))).toHaveLength(0);
    expect(calls.filter((call) => call.path.includes("/rest/v1/app_settings"))).toHaveLength(0);
  });

  it("rejects a forged token without touching the database", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/pricing", { method: "POST", token: "forged-token", body: validPrice() }),
      ENV,
    );
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe("GET /api/admin/pricing", () => {
  it("returns the registry, the models without a price, the policies and the settings", async () => {
    const token = await adminToken();
    installFetchMock();

    const res = await handleAdmin(adminRequest("/pricing", { token }), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: {
        entries: Record<string, unknown>[];
        unpricedModels: Record<string, unknown>[];
        providers: Record<string, unknown>[];
        policies: Record<string, unknown>[];
        settings: Record<string, string>;
      };
    };

    expect(payload.data.entries).toHaveLength(1);
    expect(payload.data.entries[0]).toMatchObject({
      id: PRICING_ID,
      providerName: "Harnex",
      modelName: "GPT-4o mini",
      upstreamId: "gpt-4o-mini",
      inputPerMtok: "0.150000",
      outputPerMtok: "0.600000",
      cachedInputPerMtok: "0.030000",
      enabled: true,
      // A row written before 0019 has no multiplier: exactly the price.
      creditMultiplier: "1.000",
    });
    // The priced model is not listed; the other reachable catalog model is.
    // Models a site request can never reach (disabled, unverified, reserved
    // for paid plans, disabled provider) are not listed either: they are
    // refused before billing, so a price for them would never be used.
    expect(payload.data.unpricedModels).toHaveLength(1);
    expect(payload.data.unpricedModels[0]).toMatchObject({
      upstreamId: "claude-haiku-5.5",
      providerName: "Open",
      enabled: true,
      sitePaid: false,
    });
    expect(payload.data.providers).toHaveLength(3);
    expect(payload.data.policies[0]).toMatchObject({
      providerId: PROVIDER_ID,
      missingUsagePolicy: "release",
      priceAdjustmentPercent: "2.500",
      minRequestCredits: "0.010000",
    });
    expect(payload.data.settings).toEqual({
      creditsPerUsd: "100.000000",
      marginPercent: "0.000",
      creditQuantum: "0.000001",
      minRequestCredits: "0.000000",
      missingUsagePolicy: "estimate_conservative",
      estimateCharsPerToken: "2.50",
    });
  });

  it("answers 503 pricing_registry_missing when migration 0018 is not applied", async () => {
    const token = await adminToken();
    installFetchMock({
      registryError: { status: 404, code: "42P01", message: 'relation "public.model_pricing" does not exist' },
    });

    const res = await handleAdmin(adminRequest("/pricing", { token }), ENV);
    expect(res.status).toBe(503);
    const payload = (await res.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("pricing_registry_missing");
  });
});

describe("POST /api/admin/pricing", () => {
  it("stores exact decimals and audits the creation", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const res = await handleAdmin(
      adminRequest("/pricing", { method: "POST", token, body: validPrice({ inputPerMtok: "0.1500001" }) }),
      ENV,
    );
    expect(res.status).toBe(201);
    const payload = (await res.json()) as { data: { entry: Record<string, unknown> } };
    expect(payload.data.entry).toMatchObject({ upstreamId: "gpt-4o-mini", providerId: PROVIDER_ID });

    const insert = calls.find((call) => call.path.includes("/rest/v1/model_pricing") && call.method === "POST");
    expect(insert).toBeTruthy();
    expect((insert!.body as Record<string, unknown>[])[0]).toMatchObject({
      provider_id: PROVIDER_ID,
      model_id: MODEL_ID,
      upstream_id: "gpt-4o-mini",
      // Six decimals, half-up: the value is rounded, never invented.
      input_price_per_mtok: "0.150000",
      output_price_per_mtok: "0.600000",
      cached_input_price_per_mtok: "0.030000",
      cache_write_price_per_mtok: null,
      reasoning_price_per_mtok: null,
      currency: "USD",
      pricing_source: "provider_pricing_page",
      enabled: true,
      use_provider_reported_cost: false,
      // No multiplier was given: exactly the registry price.
      credit_multiplier: "1.000",
    });

    await flushBackground();
    const audit = audits(calls, "billing.pricing.create");
    expect(audit).toHaveLength(1);
    expect((audit[0]!.body as Record<string, unknown>[])[0]).toMatchObject({
      scope: "billing.pricing.create",
      provider_id: PROVIDER_ID,
    });
  });

  it("stores the per-model credit multiplier and refuses an impossible one", async () => {
    const token = await adminToken();

    // A premium model costs twice the base rate, a cheap one half.
    for (const [given, stored] of [["2", "2.000"], ["0.5", "0.500"], [2, "2.000"], [undefined, "1.000"]] as const) {
      const calls = installFetchMock();
      const res = await handleAdmin(
        adminRequest("/pricing", { method: "POST", token, body: validPrice({ creditMultiplier: given }) }),
        ENV,
      );
      expect(res.status).toBe(201);
      const payload = (await res.json()) as { data: { entry: Record<string, unknown> } };
      expect(payload.data.entry).toMatchObject({ creditMultiplier: stored });
      const insert = calls.find((call) => call.path.includes("/rest/v1/model_pricing") && call.method === "POST");
      expect((insert!.body as Record<string, unknown>[])[0]).toMatchObject({ credit_multiplier: stored });
      await flushBackground();
      const audit = audits(calls, "billing.pricing.create");
      const metadata = (audit[0]!.body as { metadata: { after: Record<string, unknown> } }[])[0]!.metadata;
      expect(metadata.after).toMatchObject({ creditMultiplier: stored });
      vi.unstubAllGlobals();
    }

    // Never coerced: zero, a negative value, more than 100 and a non-number are refused.
    const badCalls = installFetchMock();
    for (const creditMultiplier of [0, "0", -1, "101", "double", true, {}]) {
      const res = await handleAdmin(
        adminRequest("/pricing", { method: "POST", token, body: validPrice({ creditMultiplier }) }),
        ENV,
      );
      expect(res.status).toBe(400);
      const payload = (await res.json()) as { error: { code: string; message: string } };
      expect(payload.error.code).toBe("invalid_pricing");
      expect(payload.error.message).toMatch(/creditMultiplier/);
    }
    expect(badCalls.filter((call) => call.path.includes("/rest/v1/model_pricing"))).toHaveLength(0);
  });

  it("rejects an invalid price instead of storing a default", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const cases: Record<string, unknown>[] = [
      validPrice({ providerId: "not-a-uuid" }),
      validPrice({ upstreamId: "" }),
      validPrice({ inputPerMtok: undefined }),
      validPrice({ inputPerMtok: "free" }),
      validPrice({ inputPerMtok: -1 }),
      validPrice({ pricingSource: "" }),
      validPrice({ enabled: "yes" }),
      validPrice({ lastVerifiedAt: "last tuesday" }),
    ];
    for (const body of cases) {
      const res = await handleAdmin(adminRequest("/pricing", { method: "POST", token, body }), ENV);
      expect(res.status).toBe(400);
      const payload = (await res.json()) as { error: { code: string } };
      expect(payload.error.code).toBe("invalid_pricing");
    }
    expect(calls.filter((call) => call.path.includes("/rest/v1/model_pricing"))).toHaveLength(0);
  });

  it("maps a duplicate price to 409 and an unknown provider to 400", async () => {
    const token = await adminToken();
    const cases: { code: string; status: number; expected: number; error: string }[] = [
      { code: "23505", status: 409, expected: 409, error: "pricing_exists" },
      { code: "23503", status: 409, expected: 400, error: "pricing_unknown_reference" },
    ];

    for (const testCase of cases) {
      const calls: Captured[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const method = (init?.method ?? "GET").toUpperCase();
          calls.push({ path: url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
          if (url.includes("/rest/v1/model_pricing") && method === "POST") {
            return new Response(JSON.stringify({ code: testCase.code, message: "constraint violation" }), {
              status: testCase.status,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
        }),
      );

      const res = await handleAdmin(adminRequest("/pricing", { method: "POST", token, body: validPrice() }), ENV);
      expect(res.status).toBe(testCase.expected);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(testCase.error);
      // The failed insert is never audited as a successful price change.
      expect(audits(calls, "billing.pricing.create")).toHaveLength(0);
      vi.unstubAllGlobals();
    }
  });
});

describe("PATCH / DELETE /api/admin/pricing/:id", () => {
  it("replaces the editable fields and audits before and after", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const res = await handleAdmin(
      adminRequest(`/pricing/${PRICING_ID}`, {
        method: "PATCH",
        token,
        body: validPrice({ inputPerMtok: "2.5", outputPerMtok: "10", enabled: false, notes: "new price list" }),
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { entry: Record<string, unknown> } };
    expect(payload.data.entry).toMatchObject({ inputPerMtok: "2.500000", outputPerMtok: "10.000000", enabled: false });

    const patch = calls.find((call) => call.path.includes(`/model_pricing?id=eq.${PRICING_ID}`) && call.method === "PATCH");
    expect(patch).toBeTruthy();
    expect((patch!.body as Record<string, unknown>)).toMatchObject({
      input_price_per_mtok: "2.500000",
      output_price_per_mtok: "10.000000",
      enabled: false,
      notes: "new price list",
    });

    await flushBackground();
    const audit = audits(calls, "billing.pricing.update");
    expect(audit).toHaveLength(1);
    const metadata = (audit[0]!.body as { metadata: Record<string, unknown> }[])[0]!.metadata as unknown as {
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    };
    expect(metadata.before).toMatchObject({ inputPerMtok: "0.150000", outputPerMtok: "0.600000" });
    expect(metadata.after).toMatchObject({ inputPerMtok: "2.500000", outputPerMtok: "10.000000" });
  });

  it("answers 404 for an unknown id and 400 for a malformed one", async () => {
    const token = await adminToken();
    installFetchMock({ pricingRows: [] });
    const missing = await handleAdmin(
      adminRequest(`/pricing/${PRICING_ID}`, { method: "PATCH", token, body: validPrice() }),
      ENV,
    );
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("pricing_not_found");

    const malformed = await handleAdmin(
      adminRequest("/pricing/not-a-uuid", { method: "DELETE", token }),
      ENV,
    );
    expect(malformed.status).toBe(400);
  });

  it("deletes the row and audits what was removed", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const res = await handleAdmin(adminRequest(`/pricing/${PRICING_ID}`, { method: "DELETE", token }), ENV);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { deleted: true, id: PRICING_ID } });
    expect(calls.some((call) => call.method === "DELETE" && call.path.includes("model_pricing"))).toBe(true);

    await flushBackground();
    expect(audits(calls, "billing.pricing.delete")).toHaveLength(1);
  });
});

describe("PATCH /api/admin/pricing/policies/:providerId", () => {
  it("upserts the provider policy with exact decimals and audits it", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const res = await handleAdmin(
      adminRequest(`/pricing/policies/${PROVIDER_ID}`, {
        method: "PATCH",
        token,
        body: { missingUsagePolicy: "charge_reservation", priceAdjustmentPercent: "2.5", minRequestCredits: "0.01", notes: "gateway fee" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);

    const upsert = calls.find(
      (call) => call.path.includes("provider_billing_policies?on_conflict=provider_id") && call.method === "POST",
    );
    expect(upsert).toBeTruthy();
    expect((upsert!.body as Record<string, unknown>[])[0]).toMatchObject({
      provider_id: PROVIDER_ID,
      missing_usage_policy: "charge_reservation",
      price_adjustment_percent: "2.500",
      min_request_credits: "0.010000",
      notes: "gateway fee",
    });

    await flushBackground();
    expect(audits(calls, "billing.policy.update")).toHaveLength(1);
  });

  it("rejects an unknown policy, an out-of-range adjustment and a malformed provider id", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    for (const body of [
      { missingUsagePolicy: "be_nice" },
      { priceAdjustmentPercent: "-101" },
      { priceAdjustmentPercent: "lots" },
      { minRequestCredits: "-1" },
    ]) {
      const res = await handleAdmin(
        adminRequest(`/pricing/policies/${PROVIDER_ID}`, { method: "PATCH", token, body }),
        ENV,
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_policy");
    }
    const bad = await handleAdmin(
      adminRequest("/pricing/policies/nope", { method: "PATCH", token, body: {} }),
      ENV,
    );
    expect(bad.status).toBe(400);
    expect(calls.filter((call) => call.path.includes("provider_billing_policies"))).toHaveLength(0);
  });
});

describe("PATCH /api/admin/pricing/settings", () => {
  it("patches only the supplied conversion settings and audits before and after", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    const res = await handleAdmin(
      adminRequest("/pricing/settings", {
        method: "PATCH",
        token,
        body: { creditsPerUsd: "120", billingMarginPercent: "15", billingMissingUsagePolicy: "release" },
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { settings: Record<string, string> } };
    expect(payload.data.settings).toMatchObject({
      creditsPerUsd: "120.000000",
      marginPercent: "15.000",
      missingUsagePolicy: "release",
    });

    const patch = calls.find((call) => call.path.includes("app_settings?id=eq.true") && call.method === "PATCH");
    expect(patch).toBeTruthy();
    expect(patch!.body).toMatchObject({
      credits_per_usd: "120.000000",
      billing_margin_percent: "15.000",
      billing_missing_usage_policy: "release",
    });
    // Untouched settings are not in the patch.
    expect(patch!.body).not.toHaveProperty("billing_credit_quantum");
    expect(patch!.body).not.toHaveProperty("billing_estimate_chars_per_token");

    await flushBackground();
    const audit = audits(calls, "billing.settings.update");
    expect(audit).toHaveLength(1);
    const metadata = (audit[0]!.body as { metadata: Record<string, unknown> }[])[0]!.metadata as unknown as {
      before: Record<string, unknown>;
      after: Record<string, unknown>;
    };
    expect(metadata.before).toMatchObject({ creditsPerUsd: "100.000000", marginPercent: "0.000" });
    expect(metadata.after).toMatchObject({ creditsPerUsd: "120.000000", marginPercent: "15.000" });
  });

  it("rejects an empty patch and impossible values", async () => {
    const token = await adminToken();
    const calls = installFetchMock();

    for (const body of [
      {},
      { creditsPerUsd: "0" },
      { creditsPerUsd: "-5" },
      { billingMarginPercent: "-1" },
      { billingCreditQuantum: "0" },
      { billingCreditQuantum: "0.0000001" },
      { billingMissingUsagePolicy: "whatever" },
      { billingEstimateCharsPerToken: "50" },
    ]) {
      const res = await handleAdmin(adminRequest("/pricing/settings", { method: "PATCH", token, body }), ENV);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_billing_settings");
    }
    expect(calls.filter((call) => call.method === "PATCH")).toHaveLength(0);
  });
});

describe("GET /api/admin/pricing/usage", () => {
  it("reports the real charges next to the estimate and totals them per model", async () => {
    const token = await adminToken();
    const calls = installFetchMock({
      usageRows: [
        {
          id: "u1",
          user_id: "user-1",
          provider_id: PROVIDER_ID,
          provider_name: "Harnex",
          model_id: MODEL_ID,
          model_name: "GPT-4o mini",
          upstream_model_id: "gpt-4o-mini",
          prompt_tokens: 1000,
          completion_tokens: 200,
          cached_tokens: 0,
          reasoning_tokens: 0,
          cache_write_tokens: 0,
          cost_usd: "0.000270000000",
          provider_reported_cost_usd: null,
          estimated_cost_usd: "0.000270000000",
          estimated_credits: "0.027000",
          credits_charged: "0.027000",
          credits_per_usd: "100.000000",
          margin_percent: "0.000",
          price_adjustment_percent: "0.000",
          usage_source: "actual",
          settlement_status: "settled",
          billing_flags: [],
          status: "ok",
          latency_ms: 900,
          created_at: "2026-12-03T10:00:00.000Z",
        },
        {
          id: "u2",
          user_id: "user-1",
          provider_id: PROVIDER_ID,
          provider_name: "Harnex",
          model_id: MODEL_ID,
          model_name: "GPT-4o mini",
          upstream_model_id: "gpt-4o-mini",
          prompt_tokens: 400,
          completion_tokens: 160,
          cached_tokens: 0,
          reasoning_tokens: 0,
          cache_write_tokens: 0,
          cost_usd: "0.000000000000",
          provider_reported_cost_usd: null,
          estimated_cost_usd: "0.000156000000",
          estimated_credits: "0.015600",
          credits_charged: "0.015600",
          credits_per_usd: "100.000000",
          margin_percent: "0.000",
          price_adjustment_percent: "0.000",
          usage_source: "estimated",
          settlement_status: "uncertain",
          billing_flags: ["interrupted", "missing_usage:output", "policy:estimate_conservative"],
          status: "interrupted",
          latency_ms: 400,
          created_at: "2026-12-03T11:00:00.000Z",
        },
      ],
    });

    const res = await handleAdmin(adminRequest("/pricing/usage?days=7&limit=50", { token }), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      data: {
        days: number;
        limit: number;
        truncated: boolean;
        totals: Record<string, unknown>;
        byModel: Record<string, unknown>[];
        events: Record<string, unknown>[];
      };
    };
    expect(payload.data.days).toBe(7);
    expect(payload.data.limit).toBe(50);
    expect(payload.data.truncated).toBe(false);
    expect(payload.data.totals).toMatchObject({
      requests: 2,
      costUsd: "0.000270000000",
      estimatedCostUsd: "0.000426000000",
      credits: "0.042600",
      estimatedCredits: "0.042600",
      actual: 1,
      estimated: 1,
      uncertain: 1,
    });
    expect(payload.data.byModel).toEqual([
      { model: "gpt-4o-mini", requests: 2, costUsd: "0.000270000000", credits: "0.042600", estimatedCredits: "0.042600", uncertain: 1 },
    ]);
    expect(payload.data.events[1]).toMatchObject({
      id: "u2",
      usageSource: "estimated",
      settlementStatus: "uncertain",
      creditsCharged: "0.015600",
      billingFlags: ["interrupted", "missing_usage:output", "policy:estimate_conservative"],
    });

    const query = calls.find((call) => call.path.includes("/rest/v1/usage_events?"));
    expect(query).toBeTruthy();
    expect(query!.path).toContain("created_at=gte.");
    expect(query!.path).toContain("limit=50");
  });

  it("marks the page as truncated when the window has more rows than the limit", async () => {
    const token = await adminToken();
    const row = (id: string) => ({
      id,
      user_id: "user-1",
      provider_id: PROVIDER_ID,
      provider_name: "Harnex",
      model_id: MODEL_ID,
      model_name: "GPT-4o mini",
      upstream_model_id: "gpt-4o-mini",
      prompt_tokens: 10,
      completion_tokens: 5,
      cost_usd: "0.000001000000",
      credits_charged: "0.000100",
      usage_source: "actual",
      settlement_status: "settled",
      billing_flags: [],
      status: "ok",
      created_at: "2026-12-03T10:00:00.000Z",
    });
    installFetchMock({ usageRows: [row("u1"), row("u2")] });

    const res = await handleAdmin(adminRequest("/pricing/usage?limit=2", { token }), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { truncated: boolean; totals: { requests: number } } };
    // The totals only describe the page, so the client is told the page is
    // not the whole window.
    expect(payload.data.truncated).toBe(true);
    expect(payload.data.totals.requests).toBe(2);
  });

  it("passes the settlement filter through to the query", async () => {
    const token = await adminToken();
    const calls = installFetchMock();
    const res = await handleAdmin(adminRequest("/pricing/usage?settlement=uncertain", { token }), ENV);
    expect(res.status).toBe(200);
    const query = calls.find((call) => call.path.includes("/rest/v1/usage_events?"));
    expect(query!.path).toContain("settlement_status=eq.uncertain");
  });
});
