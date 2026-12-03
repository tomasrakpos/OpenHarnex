// Phase B — the 5-credit guarantee at /api/session.
//
// Reproduces the reported symptom end-to-end through the real handlers:
//   * a user whose auth.users row exists but whose profiles / user_credits rows
//     were never created (e.g. the auth trigger was not deployed yet, or the
//     database was bootstrapped from the old 100-credit MASTER schema);
//   * /api/session must lazily create both rows and answer with exactly 5.00
//     credits — the same value the header/profile gauge renders;
//   * a second request must NOT reset the balance (no re-grant, one ledger row);
//   * a spent balance (e.g. 3.5) must be returned verbatim;
//   * an operator-configured app_settings.default_signup_credits is honoured.
import { beforeEach, describe, expect, it, vi } from "vitest";

const ENV = {
  SUPABASE_URL: "https://session-test.supabase.co",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_service_key_value",
  MASTER_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

const USER = { id: "11111111-1111-4111-8111-111111111111", email: "new.user@example.com" };

interface LedgerRow {
  user_id: string;
  delta: number;
  reason: string;
}

class SessionDb {
  profiles = new Map<string, Record<string, unknown>>();
  userCredits = new Map<string, { user_id: string; balance: number; updated_at: string }>();
  ledger: LedgerRow[] = [];
  settings = {
    id: true,
    signup_open: true,
    default_signup_credits: 5,
    min_credits_per_request: 0.5,
    max_credits_per_request: 3,
    default_daily_token_limit: null as number | null,
    default_monthly_token_limit: null as number | null,
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  writes: string[] = [];

  ensureUserCredits(userId: string, signupCredits?: number) {
    const existing = this.userCredits.get(userId);
    if (existing) return { balance: existing.balance, granted: false };
    const grant = Math.round(Math.max(0, signupCredits ?? this.settings.default_signup_credits) * 100) / 100;
    this.userCredits.set(userId, { user_id: userId, balance: grant, updated_at: new Date().toISOString() });
    this.ledger.push({ user_id: userId, delta: grant, reason: "signup_grant" });
    const prof = this.profiles.get(userId);
    if (prof) prof.credits = grant;
    return { balance: grant, granted: true };
  }
}

function installSupabaseMock(db: SessionDb, options: { rejectToken?: string } = {}) {
  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    if (url.startsWith(`${ENV.SUPABASE_URL}/auth/v1/user`)) {
      // Supabase Auth rejects an unknown/revoked token with 401.
      const bearer = (new Headers(init?.headers).get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      if (options.rejectToken && bearer === options.rejectToken) {
        return json({ message: "invalid JWT" }, 401);
      }
      return json({ id: USER.id, email: USER.email, user_metadata: { full_name: "New User" } });
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
      const method = (init?.method ?? "GET").toUpperCase();
      db.writes.push(`${method} ${restPath}`);

      if (restPath.startsWith("profiles")) {
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Array<Record<string, unknown>>;
          const row = rows[0] ?? {};
          const id = String(row.id ?? USER.id);
          if (db.profiles.has(id)) return json([]); // ON CONFLICT DO NOTHING
          const created = {
            id,
            email: String(row.email ?? USER.email),
            display_name: String(row.display_name ?? "New User"),
            role: String(row.role ?? "user"),
            status: "active",
            credits: row.credits ?? db.settings.default_signup_credits,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: new Date().toISOString(),
            last_seen_at: new Date().toISOString(),
          };
          db.profiles.set(id, created);
          return json([created], 201);
        }
        const existing = db.profiles.get(USER.id);
        return json(existing ? [existing] : []);
      }

      if (restPath.startsWith("app_settings")) return json([db.settings]);

      if (restPath.startsWith("rpc/ensure_user_credits")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_user: string; p_signup_credits?: number };
        return json([db.ensureUserCredits(body.p_user, body.p_signup_credits)]);
      }

      // Any other REST call (usage totals, ledger reads, …) answers empty.
      return json([]);
    }

    return json({}, 404);
  });
  vi.stubGlobal("fetch", mockFetch);
  return mockFetch;
}

function sessionRequest(token = "session-jwt"): Request {
  return new Request("https://openharnex.test/api/session", {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
}

async function readSession(response: Response) {
  const payload = (await response.json()) as {
    data: {
      credits: number;
      role: string;
      status: string;
      id: string;
      displayName: string;
    };
  };
  return payload.data;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("/api/session — auth failures are reported, never dressed up as a balance", () => {
  it("rejects an invalid token with 401 instead of answering credits: 0", async () => {
    const db = new SessionDb();
    installSupabaseMock(db, { rejectToken: "revoked-or-invalid-jwt" });
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    // The token is verified against Supabase Auth; the mock answers 401 there.
    const res = await handleSession(sessionRequest("revoked-or-invalid-jwt"), ENV);

    expect(res.status).toBe(401);
    const payload = (await res.json()) as { error?: { status?: number }; data?: { credits?: number } };
    // No session body and, critically, no fabricated zero balance.
    expect(payload.data).toBeUndefined();
    expect(payload.error?.status).toBe(401);
    // A rejected token must not create or touch any credit row.
    expect(db.ledger).toHaveLength(0);
    expect(db.userCredits.size).toBe(0);
  });

  it("answers 503 when the project is not configured, not an empty session", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const res = await handleSession(sessionRequest(), {
      SUPABASE_URL: ENV.SUPABASE_URL,
      SUPABASE_ANON_KEY: ENV.SUPABASE_ANON_KEY,
    });

    expect(res.status).toBe(503);
    const payload = (await res.json()) as { data?: unknown };
    expect(payload.data).toBeUndefined();
  });

  it("returns the canonical ledger balance even when profiles.credits disagrees", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    // First request creates the profile + the 5.00 ledger row.
    await handleSession(sessionRequest(), ENV);
    // Simulate a legacy mirror drift: profiles.credits says 0, ledger says 5.
    db.profiles.get(USER.id)!.credits = 0;

    const data = await readSession(await handleSession(sessionRequest(), ENV));
    // The session answers from `user_credits`, so a drifted mirror cannot lock
    // an account that actually has credits.
    expect(data.credits).toBe(5);
  });
});

describe("/api/session — lazy 5-credit bootstrap", () => {
  it("creates a missing profile + balance row on the first request and answers 5 credits", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const res = await handleSession(sessionRequest(), ENV);
    expect(res.status).toBe(200);
    const data = await readSession(res);

    expect(data.id).toBe(USER.id);
    expect(data.credits).toBe(5);
    expect(db.userCredits.get(USER.id)?.balance).toBe(5);
    expect(db.profiles.get(USER.id)?.credits).toBe(5);
    const grants = db.ledger.filter((entry) => entry.user_id === USER.id && entry.reason === "signup_grant");
    expect(grants).toHaveLength(1);
    expect(grants[0]?.delta).toBe(5);
  });

  it("never re-grants on the next request (balance is read, not reset)", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    await handleSession(sessionRequest(), ENV);
    // Spend 1.5 credits between the two requests.
    const live = db.userCredits.get(USER.id)!;
    live.balance = 3.5;
    db.profiles.get(USER.id)!.credits = 3.5;

    const second = await readSession(await handleSession(sessionRequest(), ENV));
    expect(second.credits).toBe(3.5);
    expect(db.userCredits.get(USER.id)?.balance).toBe(3.5);
    expect(db.ledger.filter((entry) => entry.reason === "signup_grant")).toHaveLength(1);
  });

  it("does not resurrect an exhausted (0) balance", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    db.profiles.set(USER.id, {
      id: USER.id,
      email: USER.email,
      display_name: "New User",
      role: "user",
      status: "active",
      credits: 0,
      daily_token_limit: null,
      monthly_token_limit: null,
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: new Date().toISOString(),
    });
    db.userCredits.set(USER.id, { user_id: USER.id, balance: 0, updated_at: new Date().toISOString() });

    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");
    const data = await readSession(await handleSession(sessionRequest(), ENV));

    expect(data.credits).toBe(0);
    expect(db.ledger).toHaveLength(0);
  });

  it("honours an operator-configured default_signup_credits", async () => {
    const db = new SessionDb();
    db.settings.default_signup_credits = 7;
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const data = await readSession(await handleSession(sessionRequest(), ENV));
    expect(data.credits).toBe(7);
    expect(db.ledger[0]?.delta).toBe(7);
  });

  it("repairs a profile that exists without a user_credits row (legacy 100-credit DB)", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    // A database bootstrapped from the old MASTER schema: profile exists with
    // the retired 100 balance and no authoritative user_credits row.
    db.profiles.set(USER.id, {
      id: USER.id,
      email: USER.email,
      display_name: "New User",
      role: "user",
      status: "active",
      credits: 100,
      daily_token_limit: null,
      monthly_token_limit: null,
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: new Date().toISOString(),
    });

    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");
    const data = await readSession(await handleSession(sessionRequest(), ENV));

    // The authoritative row is created with the product grant (5), never 100.
    expect(data.credits).toBe(5);
    expect(db.userCredits.get(USER.id)?.balance).toBe(5);
    expect(db.ledger.filter((entry) => entry.reason === "signup_grant")).toHaveLength(1);
  });

  it("uses the configured signup value when repairing an existing profile without a balance row", async () => {
    const db = new SessionDb();
    db.settings.default_signup_credits = 9;
    installSupabaseMock(db);
    // Existing profile (auth trigger ran, ledger never did) with no credits row.
    db.profiles.set(USER.id, {
      id: USER.id,
      email: USER.email,
      display_name: "New User",
      role: "user",
      status: "active",
      credits: 9,
      daily_token_limit: null,
      monthly_token_limit: null,
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: new Date().toISOString(),
    });

    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");
    const data = await readSession(await handleSession(sessionRequest(), ENV));

    expect(data.credits).toBe(9);
    expect(db.ledger).toHaveLength(1);
    expect(db.ledger[0]?.delta).toBe(9);
  });

  it("returns 401 without a bearer token and never writes", async () => {
    const db = new SessionDb();
    installSupabaseMock(db);
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const res = await handleSession(
      new Request("https://openharnex.test/api/session", { method: "GET" }),
      ENV,
    );
    expect(res.status).toBe(401);
    expect(db.writes.filter((line) => line.startsWith("POST") || line.startsWith("PATCH"))).toHaveLength(0);
  });
});
