// Spend the credits, sign out, sign in again — the balance must not come back.
//
// The suspicion this pins down: "a user spends their 5 credits, signs out, signs in again and has 5 again".
// On the real (Supabase) path a sign-in is nothing but a new access token and a GET /api/session; the balance is
// read from `user_credits`, and the one-time signup grant is idempotent on the primary key. These tests drive the
// real handlers against a small PostgREST double and make that explicit, including the cases a happy-path test
// misses: the grant RPC being unreachable at the moment of the second sign-in (the code then falls back to direct
// table writes, which must not grant a second time either).
import { beforeEach, describe, expect, it, vi } from "vitest";

const ENV = {
  SUPABASE_URL: "https://relogin-test.supabase.co",
  SUPABASE_ANON_KEY: "anon-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "sb_secret_test_service_key_value",
  MASTER_ENCRYPTION_KEY: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
};

const USER = { id: "44444444-4444-4444-8444-444444444444", email: "returning@example.com" };

interface LedgerRow {
  user_id: string;
  delta: number;
  reason: string;
}

class Db {
  profiles = new Map<string, Record<string, unknown>>();
  userCredits = new Map<string, { user_id: string; balance: number; updated_at: string }>();
  ledger: LedgerRow[] = [];
  /** "down": the grant RPC answers 500 (a deploy, a pooler hiccup, a timeout). */
  rpc: "up" | "down" = "up";
  /** "down": the balance table itself answers 500 too (the database is struggling as a whole). */
  balances: "up" | "down" = "up";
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

  grants(): LedgerRow[] {
    return this.ledger.filter((row) => row.user_id === USER.id && row.reason === "signup_grant");
  }

  /** public.ensure_user_credits(): inserts once (ON CONFLICT DO NOTHING), never re-grants. */
  ensureUserCredits(userId: string, signup: number) {
    const existing = this.userCredits.get(userId);
    if (existing) return { balance: existing.balance, granted: false };
    this.userCredits.set(userId, { user_id: userId, balance: signup, updated_at: new Date().toISOString() });
    this.ledger.push({ user_id: userId, delta: signup, reason: "signup_grant" });
    const profile = this.profiles.get(userId);
    if (profile) profile.credits = signup;
    return { balance: signup, granted: true };
  }

  /** What the member has really spent: the authoritative balance and its mirror drop together (settle_credit_reservation). */
  spend(amount: number) {
    const row = this.userCredits.get(USER.id)!;
    row.balance = Math.max(0, Math.round((row.balance - amount) * 1e6) / 1e6);
    this.profiles.get(USER.id)!.credits = row.balance;
    this.ledger.push({ user_id: USER.id, delta: -amount, reason: "chat_usage" });
  }
}

function installSupabase(db: Db) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    // Every access token is valid: a new sign-in is a new token for the same account.
    if (url.startsWith(`${ENV.SUPABASE_URL}/auth/v1/user`)) {
      return json({ id: USER.id, email: USER.email, user_metadata: { full_name: "Returning Member" } });
    }
    if (!url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) return json({}, 404);

    const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = () => JSON.parse(String(init?.body ?? "[]")) as Array<Record<string, unknown>> & Record<string, unknown>;

    if (restPath.startsWith("app_settings")) return json([db.settings]);

    if (restPath.startsWith("profiles")) {
      if (method === "POST") {
        const row = body()[0] ?? {};
        const id = String(row.id ?? USER.id);
        const existing = db.profiles.get(id);
        if (existing) {
          const prefer = new Headers(init?.headers).get("Prefer") ?? "";
          if (/resolution=merge-duplicates/.test(prefer)) {
            Object.assign(existing, row); // an upsert overwrites the row (credits mirror included)
            return json([existing], 201);
          }
          if (/resolution=ignore-duplicates/.test(prefer)) return json([], 201); // ON CONFLICT DO NOTHING
          return json({ code: "23505", message: "duplicate key value violates unique constraint" }, 409);
        }
        const created = {
          id,
          email: String(row.email ?? USER.email),
          display_name: "Returning Member",
          role: "user",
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
      if (method === "PATCH") return json([]);
      const existing = db.profiles.get(USER.id);
      return json(existing ? [existing] : []);
    }

    if (restPath.startsWith("rpc/ensure_user_credits")) {
      if (db.rpc === "down") return json({ message: "upstream connect error" }, 500);
      const args = JSON.parse(String(init?.body ?? "{}")) as { p_user: string; p_signup_credits?: number };
      return json([db.ensureUserCredits(args.p_user, args.p_signup_credits ?? db.settings.default_signup_credits)]);
    }

    if (restPath.startsWith("user_credits")) {
      if (db.balances === "down") return json({ message: "upstream connect error" }, 500);
      if (method === "POST") {
        const row = body()[0] ?? {};
        const id = String(row.user_id);
        const existing = db.userCredits.get(id);
        if (existing) {
          const prefer = new Headers(init?.headers).get("Prefer") ?? "";
          if (/resolution=merge-duplicates/.test(prefer)) {
            existing.balance = Number(row.balance); // an upsert would overwrite the balance — the bug this suite guards against
            return json([{ user_id: id, balance: existing.balance }], 201);
          }
          // `resolution=ignore-duplicates`: the row is left alone and nothing is returned. A plain insert is a 409.
          if (/resolution=ignore-duplicates/.test(prefer)) return json([], 201);
          return json({ code: "23505", message: "duplicate key value violates unique constraint" }, 409);
        }
        const balance = Number(row.balance);
        db.userCredits.set(id, { user_id: id, balance, updated_at: new Date().toISOString() });
        return json([{ user_id: id, balance }], 201);
      }
      const row = db.userCredits.get(USER.id);
      return json(row ? [{ balance: row.balance }] : []);
    }

    if (restPath.startsWith("credit_ledger") && method === "POST") {
      for (const row of body()) db.ledger.push({ user_id: String(row.user_id), delta: Number(row.delta), reason: String(row.reason) });
      return json([], 201);
    }

    return json([]); // usage totals, reservation sweeps, …
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

let tokenCounter = 0;
/** One sign-in = one fresh access token + the first request every client makes: GET /api/session. */
async function signIn(): Promise<{ credits: number; status: number }> {
  tokenCounter += 1;
  const { handleSession } = await import("../functions/api/_lib/sessionHandlers");
  const res = await handleSession(
    new Request("https://openharnex.test/api/session", {
      method: "GET",
      headers: { Authorization: `Bearer access-token-${tokenCounter}`, Accept: "application/json" },
    }),
    ENV,
  );
  const payload = (await res.json()) as { data?: { credits: number } };
  return { credits: payload.data?.credits ?? Number.NaN, status: res.status };
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  tokenCounter = 0;
});

describe("sign out and sign in again does not bring the credits back", () => {
  it("spends all 5, then signs out and in three times: always 0, exactly one signup grant", async () => {
    const db = new Db();
    installSupabase(db);

    expect((await signIn()).credits).toBe(5); // first sign-in: the one-time grant
    db.spend(5);
    expect(db.userCredits.get(USER.id)?.balance).toBe(0);

    for (let again = 1; again <= 3; again += 1) {
      const session = await signIn(); // sign out (nothing happens on the server) → sign in (a new token)
      expect(session.status, `sign-in #${again + 1}`).toBe(200);
      expect(session.credits, `balance after sign-in #${again + 1}`).toBe(0);
    }
    expect(db.userCredits.get(USER.id)?.balance).toBe(0);
    expect(db.profiles.get(USER.id)?.credits).toBe(0);
    expect(db.grants()).toHaveLength(1);
    expect(db.ledger.filter((row) => row.delta > 0)).toHaveLength(1);
  });

  it("a partly spent balance is returned as it is, however often the member signs in", async () => {
    const db = new Db();
    installSupabase(db);
    await signIn();
    db.spend(2.5);

    for (let again = 0; again < 3; again += 1) expect((await signIn()).credits).toBe(2.5);
    expect(db.grants()).toHaveLength(1);
  });
});

describe("…even when the grant RPC is unreachable at the moment of the second sign-in", () => {
  it("a partly spent balance is read from user_credits and nothing is granted", async () => {
    const db = new Db();
    installSupabase(db);
    await signIn();
    db.spend(2.5);

    db.rpc = "down";
    const session = await signIn();
    expect(session.status).toBe(200);
    expect(session.credits).toBe(2.5);
    expect(db.userCredits.get(USER.id)?.balance).toBe(2.5);
    expect(db.grants()).toHaveLength(1);
  });

  it("an exhausted balance stays exhausted", async () => {
    const db = new Db();
    installSupabase(db);
    await signIn();
    db.spend(5);

    db.rpc = "down";
    expect((await signIn()).credits).toBe(0);
    expect(db.userCredits.get(USER.id)?.balance).toBe(0);
    expect(db.grants()).toHaveLength(1);
  });

  it("a brand-new member is granted once by the fallback, and the RPC coming back does not grant again", async () => {
    const db = new Db();
    installSupabase(db);

    db.rpc = "down";
    expect((await signIn()).credits).toBe(5); // fallback: direct, idempotent insert
    expect(db.grants()).toHaveLength(1);

    db.spend(5);
    db.rpc = "up";
    expect((await signIn()).credits).toBe(0);
    expect(db.grants()).toHaveLength(1);
  });
});

describe("…and when the database is struggling as a whole at that moment", () => {
  it("shows the balance mirrored on the profile, never the signup default", async () => {
    const db = new Db();
    installSupabase(db);
    await signIn();
    db.spend(2.5);

    db.rpc = "down";
    db.balances = "down";
    const session = await signIn();
    expect(session.status).toBe(200);
    expect(session.credits).toBe(2.5);
    expect(db.grants()).toHaveLength(1);
  });

  it("an exhausted mirror is shown as 0, not as a fresh 5", async () => {
    const db = new Db();
    installSupabase(db);
    await signIn();
    db.spend(5);

    db.rpc = "down";
    db.balances = "down";
    expect((await signIn()).credits).toBe(0);

    db.rpc = "up";
    db.balances = "up";
    expect((await signIn()).credits).toBe(0); // and once the database is back, still nothing granted
    expect(db.grants()).toHaveLength(1);
  });
});
