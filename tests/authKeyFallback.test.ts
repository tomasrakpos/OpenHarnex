// Regression — Supabase auth must not die when only the service key is wired in.
//
// Symptom this pins down: a Cloudflare Pages project whose Functions only had
// `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (no `SUPABASE_ANON_KEY`) made
// `verifyAccessToken()` return null before it ever called Supabase, so
// `/api/session` and `/api/chat` answered 401 for every signed-in visitor, the
// store never received a profile, and the credit gauge / admin catalog stayed
// locked. The anon key is only needed as the `apikey` header, and the service
// key is equally valid there.
//
// `/auth/v1/user` is the token *verifier*: it answers with the caller identified
// by the Bearer token, so passing a service key as `apikey` does not widen
// anyone's privileges. These tests also assert that the key never leaks into a
// response body or an error message.
import { beforeEach, describe, expect, it, vi } from "vitest";

const SUPABASE_URL = "https://fallback-test.supabase.co";
const SERVICE_KEY = "sb_secret_fallback_service_key_value";
const ANON_KEY = "sb_publishable_fallback_anon_value";
const USER_ID = "44444444-4444-4444-8444-444444444444";
const USER_EMAIL = "returning.account@example.com";
const TOKEN = "browser-access-token";

interface Call {
  url: string;
  apikey: string | null;
  authorization: string | null;
}

/** Records every upstream auth call so a test can inspect the headers sent. */
function installFetch(options: { tokenValid?: boolean } = {}) {
  const calls: Call[] = [];
  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      apikey: headers.get("apikey"),
      authorization: headers.get("Authorization"),
    });

    // Supabase Auth rejects unknown tokens with 401.
    if (url.endsWith("/auth/v1/user")) {
      if (options.tokenValid === false) {
        return new Response(JSON.stringify({ message: "invalid JWT" }), { status: 401 });
      }
      return new Response(
        JSON.stringify({
          id: USER_ID,
          email: USER_EMAIL,
          user_metadata: { full_name: "Returning Account" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/auth/v1/health")) return new Response("{}", { status: 200 });
    // PostgREST: one profile row that already holds the canonical 5.00 balance.
    if (url.includes("/rest/v1/profiles")) {
      return new Response(
        JSON.stringify([
          {
            id: USER_ID,
            email: USER_EMAIL,
            display_name: "Returning Account",
            role: "user",
            status: "active",
            credits: 5,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: "2026-01-01T00:00:00.000Z",
            last_seen_at: new Date().toISOString(),
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/app_settings")) {
      return new Response(
        JSON.stringify([
          {
            id: true,
            signup_open: true,
            default_signup_credits: 5,
            min_credits_per_request: 0.5,
            max_credits_per_request: 3,
            default_daily_token_limit: null,
            default_monthly_token_limit: null,
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/rest/v1/rpc/ensure_user_credits")) {
      return new Response(JSON.stringify([{ balance: 5, granted: false }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", mockFetch);
  return calls;
}

const SERVICE_ONLY = {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  MASTER_ENCRYPTION_KEY: "0".repeat(64),
};

const BOTH_KEYS = { ...SERVICE_ONLY, SUPABASE_ANON_KEY: ANON_KEY };

function sessionRequest(token: string = TOKEN): Request {
  return new Request("https://openharnex.test/api/session", {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("verifyAccessToken — apikey resolution", () => {
  it("verifies the token with the service key when the anon key is absent", async () => {
    const calls = installFetch();
    const { verifyAccessToken } = await import("../functions/api/_lib/supabase");

    const user = await verifyAccessToken(sessionRequest(), SERVICE_ONLY);

    expect(user).toEqual({
      id: USER_ID,
      email: USER_EMAIL,
      displayName: "Returning Account",
    });
    const verifier = calls.find((call) => call.url.endsWith("/auth/v1/user"));
    expect(verifier?.apikey).toBe(SERVICE_KEY);
    // The caller's own token is what identifies the user — never the key.
    expect(verifier?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it("prefers the anon key when both are configured", async () => {
    const calls = installFetch();
    const { verifyAccessToken } = await import("../functions/api/_lib/supabase");

    await verifyAccessToken(sessionRequest(), BOTH_KEYS);

    const verifier = calls.find((call) => call.url.endsWith("/auth/v1/user"));
    expect(verifier?.apikey).toBe(ANON_KEY);
  });

  it("treats a blank anon key as absent instead of sending an empty apikey", async () => {
    const calls = installFetch();
    const { verifyAccessToken } = await import("../functions/api/_lib/supabase");

    const user = await verifyAccessToken(sessionRequest(), { ...SERVICE_ONLY, SUPABASE_ANON_KEY: "   " });

    expect(user?.id).toBe(USER_ID);
    expect(calls.find((call) => call.url.endsWith("/auth/v1/user"))?.apikey).toBe(SERVICE_KEY);
  });

  it("still returns null when neither key is present (no silent fake user)", async () => {
    const calls = installFetch();
    const { verifyAccessToken, supabasePublicKey } = await import("../functions/api/_lib/supabase");

    const user = await verifyAccessToken(sessionRequest(), { SUPABASE_URL });

    expect(user).toBeNull();
    expect(supabasePublicKey({ SUPABASE_URL })).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("a rejected token is still a rejection, not a serviced user", async () => {
    installFetch({ tokenValid: false });
    const { verifyAccessToken } = await import("../functions/api/_lib/supabase");

    expect(await verifyAccessToken(sessionRequest("bogus"), SERVICE_ONLY)).toBeNull();
  });
});

describe("/api/session with only the service key configured", () => {
  it("answers 200 with the canonical 5.00 credits instead of 401", async () => {
    installFetch();
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const res = await handleSession(sessionRequest(), SERVICE_ONLY);

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { data: { id: string; credits: number } };
    expect(payload.data.id).toBe(USER_ID);
    expect(payload.data.credits).toBe(5);
    // Nothing secret may reach the browser.
    const body = JSON.stringify(payload);
    expect(body).not.toContain(SERVICE_KEY);
    expect(body).not.toContain(TOKEN);
  });

  it("keeps answering 401 without a bearer token", async () => {
    installFetch();
    const { handleSession } = await import("../functions/api/_lib/sessionHandlers");

    const res = await handleSession(
      new Request("https://openharnex.test/api/session", { method: "GET" }),
      SERVICE_ONLY,
    );

    expect(res.status).toBe(401);
  });
});

describe("/api/health readiness probe", () => {
  it("reports ok when only the service key is configured", async () => {
    installFetch();
    const { handleHealth } = await import("../functions/api/_lib/healthHandler");

    const res = await handleHealth(new Request("https://openharnex.test/api/health"), SERVICE_ONLY);

    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; checks: { database: string } };
    expect(body.status).toBe("ok");
    expect(body.checks.database).toBe("ok");
  });

  it("still reports unconfigured when neither key is set", async () => {
    installFetch();
    const { handleHealth } = await import("../functions/api/_lib/healthHandler");

    const res = await handleHealth(new Request("https://openharnex.test/api/health"), {
      SUPABASE_URL,
    });

    const body = (await res.json()) as { checks: { database: string } };
    expect(body.checks.database).toBe("unconfigured");
  });
});
