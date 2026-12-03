/**
 * Admin audit trail.
 *
 * Every mutating /api/admin request must leave a row in `admin_audit_logs` that
 * says who did it, what they asked for and how it ended — with the acting admin
 * taken from the verified session (never from the request body) and with
 * credentials redacted. Before this, only provider verification was audited.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleAdmin } from "../functions/api/_lib/adminHandlers";
import { flushBackground } from "../functions/api/_lib/background";

const ENV = {
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
};
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const USER_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROVIDER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

interface Captured {
  path: string;
  method: string;
  body: unknown;
}

function installFetchMock(responses: Record<string, unknown> = {}) {
  const calls: Captured[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/auth/v1/user")) {
        return json({ id: ADMIN_ID, email: "admin@example.com", user_metadata: { full_name: "Admin" } });
      }
      if (!url.includes("/rest/v1/")) return json([], 404);
      const path = url.split("/rest/v1/")[1]!;
      calls.push({ path, method, body: init?.body ? JSON.parse(String(init.body)) : null });

      if (path.startsWith("profiles?")) {
        return json([
          {
            id: ADMIN_ID,
            email: "admin@example.com",
            display_name: "Admin",
            role: "admin",
            status: "active",
            credits: 5,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: "2026-01-01T00:00:00.000Z",
            last_seen_at: new Date().toISOString(),
          },
        ]);
      }
      if (path.startsWith("app_settings")) return json([{ id: true, signup_open: true }]);
      if (path.startsWith("rpc/ensure_user_credits")) return json([{ balance: 5, granted: false }]);
      if (path.startsWith("rpc/admin_adjust_user_credits")) {
        return json(responses.adjust ?? [{ user_id: USER_ID, old_balance: 5, new_balance: 8, delta: 3, applied: true }]);
      }
      if (path.startsWith("providers?") && method === "GET") {
        return json([{ id: PROVIDER_ID, name: "OpenAI", base_url: "https://api.openai.com/v1", api_format: "openai" }]);
      }
      if (path.startsWith("provider_keys")) return json([]);
      if (path.startsWith("admin_audit_logs")) return new Response("", { status: 201 });
      return json([]);
    }),
  );
  return calls;
}

function adminRequest(path: string, method: string, body?: unknown): Request {
  return new Request(`https://app.example.com/api/admin${path}`, {
    method,
    headers: {
      Authorization: "Bearer admin-jwt",
      "Content-Type": "application/json",
      "cf-connecting-ip": "203.0.113.10",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const auditRows = (calls: Captured[]) =>
  calls.filter((call) => call.path.startsWith("admin_audit_logs")).map((call) => call.body as Record<string, unknown>[]);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("admin audit trail", () => {
  it("records who, what and outcome for a credit adjustment", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/adjust", "POST", {
        userId: USER_ID,
        mode: "add",
        amount: 3,
        reason: "goodwill credit",
        // A forged actor in the body must be ignored.
        adminId: OTHER_ID,
      }),
      ENV,
    );
    await flushBackground();

    expect(res.status).toBe(200);
    const rpc = calls.find((call) => call.path.startsWith("rpc/admin_adjust_user_credits"));
    expect(rpc?.body).toMatchObject({ p_user: USER_ID, p_admin: ADMIN_ID });

    const rows = auditRows(calls);
    expect(rows).toHaveLength(1);
    expect(rows[0]![0]).toMatchObject({
      scope: "admin.credits.adjust",
      level: "info",
      user_id: null,
      message: "POST /api/admin/credits/adjust -> 200",
    });
    expect(rows[0]![0]!.metadata).toMatchObject({
      actor: { mode: "session", id: ADMIN_ID, email: "admin@example.com" },
      status: 200,
      body: { userId: USER_ID, mode: "add", amount: 3, reason: "goodwill credit", adminId: OTHER_ID },
    });
  });

  it("redacts credentials from the audited body", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest(`/providers/${PROVIDER_ID}/keys`, "POST", {
        keys: ["sk-live-super-secret-1", "sk-live-super-secret-2"],
        labels: ["primary", "backup"],
      }),
      ENV,
    );
    await flushBackground();

    // The response itself is irrelevant here (key storage may be unconfigured);
    // whatever happened, the audit row must not contain the keys.
    expect(res.status).toBeGreaterThanOrEqual(200);
    const serialized = JSON.stringify(auditRows(calls));
    expect(auditRows(calls)[0]![0]).toMatchObject({ scope: "admin.providers.keys.add" });
    expect(serialized).not.toContain("sk-live-super-secret");
    expect(serialized).toContain("[redacted]");
    expect(serialized).toContain("primary");
  });

  it("audits a rejected request as a warning", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(
      adminRequest("/credits/adjust", "POST", { userId: USER_ID, mode: "add", amount: 3, reason: "x" }),
      ENV,
    );
    await flushBackground();

    expect(res.status).toBe(400);
    expect(calls.some((call) => call.path.startsWith("rpc/admin_adjust_user_credits"))).toBe(false);
    const rows = auditRows(calls);
    expect(rows).toHaveLength(1);
    expect(rows[0]![0]).toMatchObject({ level: "warn", message: "POST /api/admin/credits/adjust -> 400" });
  });

  it("does not audit read-only requests", async () => {
    const calls = installFetchMock();
    const res = await handleAdmin(adminRequest("/credits/overview", "GET"), ENV);
    await flushBackground();

    expect(res.status).toBe(200);
    expect(auditRows(calls)).toHaveLength(0);
  });

  it("names the provider or user a change targets", async () => {
    const calls = installFetchMock();
    await handleAdmin(adminRequest(`/providers/${PROVIDER_ID}`, "PATCH", { name: "OpenAI EU" }), ENV);
    await handleAdmin(adminRequest(`/users/${USER_ID}`, "PATCH", { status: "blocked" }), ENV);
    await flushBackground();

    const rows = auditRows(calls).map((row) => row[0]!);
    expect(rows).toHaveLength(2);
    // Scopes stay low-cardinality (no ids); the target id is its own column.
    expect(rows[0]).toMatchObject({ scope: "admin.providers.update", provider_id: PROVIDER_ID });
    expect(rows[1]).toMatchObject({ scope: "admin.users.update", user_id: USER_ID });
  });
});
