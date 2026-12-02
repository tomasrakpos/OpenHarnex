// Admin connectivity + guard regressions (Cloudflare Pages production audit):
// - Supabase `sb_secret_…` keys must never be sent as `Authorization: Bearer`.
// - The site's own origin must never be 403'd when ALLOWED_ORIGIN is set.
// - Database failures surface an actionable, secret-free error.
// - `/admin` never renders the dashboard before the server confirms the token.
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdminToken } from "../functions/api/_lib/adminAuth";
import { describeSupabaseFailure, handleAdmin } from "../functions/api/_lib/adminHandlers";
import {
  isLegacyJwtKey,
  sbJson,
  serviceKeyKind,
  supabaseServiceHeaders,
  SupabaseRequestError,
} from "../functions/api/_lib/supabase";
import { allowedOrigin, rejectedOrigin } from "../functions/api/security";
import { classifyLoginFailure, classifyVerifyFailure, msUntilExpiry } from "../src/features/admin/adminGuard";
import { ApiError } from "../src/lib/api";

const SECRET_KEY = "sb_secret_abcdefghijklmnopqrstuvwxyz0123456789";
const LEGACY_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.c2lnbmF0dXJl";

const BASE_ENV = {
  ADMIN_PASSWORD: "correct-horse-battery",
  ADMIN_SESSION_SECRET: "test-session-secret",
  MASTER_ENCRYPTION_KEY: "test-master-key",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_test",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
}

describe("Supabase service-role headers (root cause of the empty admin panel)", () => {
  it("sends an sb_secret key only as apikey — never as a Bearer token", () => {
    const headers = supabaseServiceHeaders({ SUPABASE_SERVICE_ROLE_KEY: ` ${SECRET_KEY} ` });
    expect(headers.get("apikey")).toBe(SECRET_KEY);
    expect(headers.get("authorization")).toBeNull();
  });

  it("keeps apikey + Bearer for a legacy JWT service_role key (backward compatible)", () => {
    const headers = supabaseServiceHeaders({ SUPABASE_SERVICE_ROLE_KEY: LEGACY_KEY });
    expect(headers.get("apikey")).toBe(LEGACY_KEY);
    expect(headers.get("authorization")).toBe(`Bearer ${LEGACY_KEY}`);
  });

  it("detects key kinds without exposing them", () => {
    expect(isLegacyJwtKey(LEGACY_KEY)).toBe(true);
    expect(isLegacyJwtKey(SECRET_KEY)).toBe(false);
    expect(isLegacyJwtKey("eyJnot-a-jwt")).toBe(false);
    expect(serviceKeyKind({ SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY })).toBe("secret");
    expect(serviceKeyKind({ SUPABASE_SERVICE_ROLE_KEY: LEGACY_KEY })).toBe("legacy_jwt");
    expect(serviceKeyKind({ SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_x" })).toBe("publishable");
    expect(serviceKeyKind({})).toBe("missing");
  });

  it("admin user list reaches PostgREST with an sb_secret key (no Bearer on any call)", async () => {
    const seen: Headers[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        seen.push(headers);
        // Emulate Supabase: an opaque key in the Bearer slot is rejected.
        if ((headers.get("authorization") ?? "").includes("sb_secret_")) {
          return json({ message: "Invalid JWT", code: "PGRST301" }, 401);
        }
        const url = String(input);
        if (url.includes("/rest/v1/profiles")) {
          return json([
            {
              id: "u1",
              email: "a@example.com",
              display_name: "A",
              role: "user",
              status: "active",
              credits: 5,
              created_at: "2026-11-01T00:00:00Z",
              last_seen_at: "2026-12-01T00:00:00Z",
            },
          ]);
        }
        return json([]);
      }),
    );
    const env = { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY };
    const { token } = await createAdminToken(env);
    const response = await handleAdmin(
      new Request("https://harnex.app/api/admin/users", {
        headers: { "x-admin-key": token, Origin: "https://harnex.app" },
      }),
      env,
    );
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { data: { users: Array<{ email: string }> } };
    expect(payload.data.users.map((user) => user.email)).toEqual(["a@example.com"]);
    const restCalls = seen.filter((headers) => headers.get("apikey") === SECRET_KEY);
    expect(restCalls.length).toBeGreaterThan(0);
    expect(restCalls.every((headers) => headers.get("authorization") === null)).toBe(true);
  });
});

describe("actionable database errors (no more generic 500, no secret leak)", () => {
  it("sbJson throws a typed error carrying status and PostgREST code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ message: "Could not find the table 'public.profiles'", code: "PGRST205" }, 404)),
    );
    const error = await sbJson(
      { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY },
      "profiles?select=id",
    ).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(SupabaseRequestError);
    expect((error as SupabaseRequestError).status).toBe(404);
    expect((error as SupabaseRequestError).code).toBe("PGRST205");
  });

  it("maps auth / schema failures to clear codes", () => {
    expect(describeSupabaseFailure(new SupabaseRequestError("Invalid API key", 401))?.code).toBe("supabase_auth_failed");
    expect(describeSupabaseFailure(new SupabaseRequestError("missing", 404, "PGRST205"))?.code).toBe(
      "supabase_schema_missing",
    );
    expect(describeSupabaseFailure(new SupabaseRequestError("boom", 500))?.code).toBe("supabase_error");
    expect(describeSupabaseFailure(new Error("plain"))).toBeNull();
  });

  it("a rejected service key returns 502 supabase_auth_failed without echoing the key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ message: "Invalid API key" }, 401)));
    const env = { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY };
    const { token } = await createAdminToken(env);
    const response = await handleAdmin(
      new Request("https://harnex.app/api/admin/users", { headers: { "x-admin-key": token } }),
      env,
    );
    expect(response.status).toBe(502);
    const text = await response.text();
    expect(text).toContain("supabase_auth_failed");
    expect(text).toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(text).not.toContain(SECRET_KEY);
    expect(text).not.toContain("abcdefghij");
  });

  it("diagnostics reports the key type and profiles/user_credits reachability, never the key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([])));
    const env = { ...BASE_ENV, SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY };
    const { token } = await createAdminToken(env);
    const response = await handleAdmin(
      new Request("https://harnex.app/api/admin/diagnostics", { headers: { "x-admin-key": token } }),
      env,
    );
    const text = await response.text();
    expect(text).not.toContain(SECRET_KEY);
    const payload = JSON.parse(text) as {
      data: { checks: { serviceKey: { ok: boolean; detail: string }; database: { tables: Record<string, unknown> } } };
    };
    expect(payload.data.checks.serviceKey).toEqual({ ok: true, detail: "secret" });
    expect(Object.keys(payload.data.checks.database.tables)).toEqual(
      expect.arrayContaining(["profiles", "user_credits"]),
    );
  });
});

describe("Origin policy on Cloudflare Pages", () => {
  const configured = { ALLOWED_ORIGIN: "https://harnex.app" };
  const req = (url: string, origin: string) => new Request(url, { headers: { Origin: origin } });

  it("always allows the deployment's own origin even when ALLOWED_ORIGIN lists another", () => {
    expect(allowedOrigin(req("https://www.harnex.app/api/admin/users", "https://www.harnex.app"), configured)).toBe(
      "https://www.harnex.app",
    );
    expect(
      allowedOrigin(req("https://abc123.harnex.pages.dev/api/admin/users", "https://abc123.harnex.pages.dev"), configured),
    ).toBe("https://abc123.harnex.pages.dev");
    expect(rejectedOrigin(req("https://harnex.app/api/admin/users", "https://harnex.app"), configured)).toBe(false);
  });

  it("still rejects foreign origins, with or without ALLOWED_ORIGIN", () => {
    expect(rejectedOrigin(req("https://harnex.app/api/admin/users", "https://evil.example.com"), configured)).toBe(true);
    expect(rejectedOrigin(req("https://harnex.app/api/admin/users", "https://evil.example.com"), {})).toBe(true);
    // A look-alike host is not same-origin.
    expect(rejectedOrigin(req("https://harnex.app/api/admin/users", "https://harnex.app.evil.com"), configured)).toBe(
      true,
    );
    expect(rejectedOrigin(req("https://harnex.app/api/admin/users", "http://harnex.app"), configured)).toBe(true);
  });

  it("keeps explicitly listed extra origins working", () => {
    expect(
      allowedOrigin(req("https://api.harnex.app/api/admin/users", "https://harnex.app"), configured),
    ).toBe("https://harnex.app");
  });

  it("an admin call from the site itself is not 403 when ALLOWED_ORIGIN misses it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json([])));
    const env = { ...BASE_ENV, ...configured, SUPABASE_SERVICE_ROLE_KEY: SECRET_KEY };
    const { token } = await createAdminToken(env);
    const ok = await handleAdmin(
      new Request("https://harnex.pages.dev/api/admin/diagnostics", {
        headers: { "x-admin-key": token, Origin: "https://harnex.pages.dev" },
      }),
      env,
    );
    expect(ok.status).toBe(200);
    const foreign = await handleAdmin(
      new Request("https://harnex.pages.dev/api/admin/diagnostics", {
        headers: { "x-admin-key": token, Origin: "https://evil.example.com" },
      }),
      env,
    );
    expect(foreign.status).toBe(403);
  });
});

describe("admin route guard decisions", () => {
  it("redirects home on a wrong password / unauthorized login", () => {
    expect(classifyLoginFailure(new ApiError({ status: 401, message: "Wrong password." }))).toEqual({
      kind: "redirect",
    });
    expect(classifyLoginFailure(new ApiError({ status: 403, message: "Origin not allowed." }))).toEqual({
      kind: "redirect",
    });
  });

  it("keeps rate-limit / not-configured / offline on the form", () => {
    expect(classifyLoginFailure(new ApiError({ status: 429, message: "slow" }))).toMatchObject({
      reason: "rate_limited",
    });
    expect(
      classifyLoginFailure(new ApiError({ status: 503, message: "x", code: "admin_not_configured" })),
    ).toMatchObject({ reason: "not_configured" });
    expect(classifyLoginFailure(new Error("offline"))).toMatchObject({ kind: "message" });
  });

  it("never treats an unconfirmed token as valid", () => {
    expect(classifyVerifyFailure(new ApiError({ status: 401, message: "expired" }))).toBe("redirect");
    expect(classifyVerifyFailure(new ApiError({ status: 500, message: "boom" }))).toBe("locked");
    expect(classifyVerifyFailure(new ApiError({ status: 0, message: "network" }))).toBe("locked");
    expect(classifyVerifyFailure(new TypeError("fetch failed"))).toBe("locked");
  });

  it("computes expiry safely", () => {
    expect(msUntilExpiry(new Date(10_000).toISOString(), 4_000)).toBe(6_000);
    expect(msUntilExpiry(new Date(1_000).toISOString(), 4_000)).toBe(0);
    expect(msUntilExpiry("not-a-date")).toBe(0);
  });

  it("AdminApp lazy-loads the dashboard and renders no chrome before auth", () => {
    const source = fs
      .readFileSync(path.resolve(process.cwd(), "src/features/admin/AdminApp.tsx"), "utf8")
      .replace(/\r\n?/g, "\n");
    // Only a type import of AdminPage: the dashboard chunk is not loaded before auth.
    expect(source).not.toMatch(/import\s+\{[^}]*\bAdminPage\b[^}]*\}\s+from\s+"@\/features\/admin\/AdminPage"/);
    expect(source).toContain('import type { AdminDiagnostics } from "@/features/admin/AdminPage"');
    expect(source).toContain('React.lazy(() =>\n  import("@/features/admin/AdminPage")');
    // The locked branch returns before the top bar is even built.
    const lockedBranch = source.indexOf('if (phase !== "ready")');
    const topbar = source.indexOf("const topbar =");
    expect(lockedBranch).toBeGreaterThan(-1);
    expect(topbar).toBeGreaterThan(lockedBranch);
    // The old "show the panel when the server is unreachable" fallback is gone.
    expect(source).not.toContain("Server unreachable: keep the token, show the panel");
  });
});
