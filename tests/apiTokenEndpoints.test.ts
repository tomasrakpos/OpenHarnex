/**
 * Where a personal API token is accepted — and where it is not.
 *
 * `/api/chat` and `/api/models` accept `Authorization: Bearer oh_…`; every other
 * endpoint must keep treating it as no credential at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleServerChat, type ChatEnv } from "../functions/api/_lib/serverChat";
import { createBillingState, pricingRow } from "./helpers/billing";
import { handleModels, type ModelsEnv } from "../functions/api/_lib/modelsHandler";
import { handleSession } from "../functions/api/_lib/sessionHandlers";
import { handleConversations, type ConversationsEnv } from "../functions/api/_lib/conversationsHandler";
import { handleAdmin, type AdminEnv } from "../functions/api/_lib/adminHandlers";
import { handlePreviewIntent, type PreviewIntentEnv } from "../functions/api/preview-intent";
import { generateApiToken, sha256Hex, type ApiTokenRow } from "../functions/api/_lib/apiTokens";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { flushBackground } from "../functions/api/_lib/background";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv & ModelsEnv & ConversationsEnv & AdminEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

const REST = `${ENV.SUPABASE_URL}/rest/v1/`;

interface RecordedCall {
  method: string;
  url: string;
  body: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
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

interface StoreOptions {
  tokens?: ApiTokenRow[];
  status?: "active" | "blocked";
  upstreamStatus?: number;
}

interface UpstreamCall {
  url: string;
  body: string;
  auth: string | null;
}

interface Store {
  calls: RecordedCall[];
  upstreamCalls: UpstreamCall[];
  authCalls: number;
}

async function installStore(opts: StoreOptions = {}): Promise<Store> {
  const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
  const calls: RecordedCall[] = [];
  const upstreamCalls: UpstreamCall[] = [];
  let authCalls = 0;
  const billing = createBillingState({
    balance: 5,
    pricing: [pricingRow({ providerId: "site-prov-1", modelId: "site-model-1", upstreamId: "gpt-4o-mini" })],
  });

  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ method: (init?.method ?? "GET").toUpperCase(), url, body: typeof init?.body === "string" ? init.body : "" });

    if (url.endsWith("/auth/v1/user")) {
      authCalls += 1;
      return jsonResponse({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } });
    }

    if (!url.startsWith(REST)) {
      upstreamCalls.push({
        url,
        body: typeof init?.body === "string" ? init.body : "",
        auth: new Headers(init?.headers).get("Authorization"),
      });
      if (opts.upstreamStatus && opts.upstreamStatus >= 400) {
        return jsonResponse({ error: { message: "upstream refused" } }, opts.upstreamStatus);
      }
      return jsonResponse({
        choices: [{ message: { content: "Hello from model" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    }

    const path = url.slice(REST.length);
    if (path.startsWith("user_tokens")) {
      if (init?.method === "PATCH") return new Response(null, { status: 204 });
      const hash = decodeURIComponent(path.split("token_hash=eq.")[1]?.split("&")[0] ?? "");
      return jsonResponse((opts.tokens ?? []).filter((token) => hashes.get(token) === hash));
    }
    if (path.startsWith("profiles?")) {
      return jsonResponse([
        {
          id: "user-1",
          email: "user@example.com",
          display_name: "Alice",
          role: "user",
          status: opts.status ?? "active",
          credits: 5,
          daily_token_limit: null,
          monthly_token_limit: null,
          created_at: "2026-01-01T00:00:00.000Z",
          last_seen_at: new Date().toISOString(),
        },
      ]);
    }
    if (path.startsWith("app_settings?")) {
      return jsonResponse([
        {
          id: true,
          signup_open: true,
          default_signup_credits: 5,
          default_daily_token_limit: null,
          default_monthly_token_limit: null,
          updated_at: "2026-01-01T00:00:00.000Z",
        },
      ]);
    }
    if (path.startsWith("rpc/ensure_user_credits")) return jsonResponse([{ balance: 5, granted: false }]);
    if (path.startsWith("rpc/user_usage_totals")) return jsonResponse([{ input_tokens: 0, output_tokens: 0 }]);
    const billingResponse = billing.handle(path, init);
    if (billingResponse) return billingResponse;
    if (path.startsWith("catalog_models?")) {
      if (path.includes("id=eq.site-model-1")) {
        return jsonResponse([
          {
            id: "site-model-1",
            display_name: "Site GPT",
            upstream_id: "gpt-4o-mini",
            capabilities: ["text"],
            site_paid: false,
            providers: {
              id: "site-prov-1",
              name: "Site OpenAI",
              base_url: "https://site-upstream.example.com/v1",
              api_format: "openai",
              auth_header: "Authorization",
              auth_prefix: "Bearer ",
              extra_headers: {},
              icon: null,
              color: null,
              notes: null,
              enabled: true,
              created_at: "2026-01-01T00:00:00.000Z",
              updated_at: "2026-01-01T00:00:00.000Z",
            },
          },
        ]);
      }
      // Public catalog for /api/models.
      return jsonResponse([
        {
          id: "site-model-1",
          display_name: "Site GPT",
          context_window: 128000,
          capabilities: ["text"],
          tier: "free",
          pricing: "free",
          upstream_verified: true,
          site_paid: false,
          providers: { enabled: true, is_public_selectable: true },
        },
      ]);
    }
    if (path.startsWith("provider_keys?")) {
      return jsonResponse([
        {
          id: "site-key-1",
          provider_id: "site-prov-1",
          ciphertext: siteCiphertext,
          label: "Primary",
          enabled: true,
          cooldown_until: null,
          fail_count: 0,
          last_error: null,
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ]);
    }
    return jsonResponse([]);
  });

  vi.stubGlobal("fetch", mock);
  return {
    calls,
    upstreamCalls,
    get authCalls() {
      return authCalls;
    },
  };
}

const hashes = new WeakMap<ApiTokenRow, string>();
async function issuedToken(overrides: Partial<ApiTokenRow> = {}): Promise<{ secret: string; row: ApiTokenRow }> {
  const generated = await generateApiToken();
  const row = tokenRow({ token_prefix: generated.prefix, ...overrides });
  hashes.set(row, generated.hash);
  return { secret: generated.secret, row };
}

let ipCounter = 0;
function uniqueIp(): string {
  ipCounter += 1;
  return `192.0.2.${(ipCounter % 250) + 1}`;
}

function chatRequest(authorization: string | null, body: unknown = { model: "site-model-1", messages: [{ role: "user", content: "Hello" }], stream: false }): Request {
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "cf-connecting-ip": uniqueIp(),
      ...(authorization ? { Authorization: authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

function modelsRequest(authorization: string | null, method = "GET"): Request {
  return new Request("https://app.example.com/api/models", {
    method,
    headers: {
      "cf-connecting-ip": uniqueIp(),
      ...(authorization ? { Authorization: authorization } : {}),
    },
  });
}

afterEach(async () => {
  await flushBackground();
  vi.unstubAllGlobals();
});

describe("POST /api/chat with a personal API token", () => {
  it("answers as the token's owner, bills the owner's credits, and records last use", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row] });

    const response = await handleServerChat(chatRequest(`Bearer ${secret}`), ENV);

    expect(response.status).toBe(200);
    expect(response.headers.get("X-Billing-Source")).toBe("site");
    // The skill classifier may probe the same endpoint with a tiny budget; the
    // chat itself is the call that is not capped at 64 tokens.
    const chatCalls = store.upstreamCalls.filter((call) => !call.body.includes('"max_tokens":64'));
    expect(chatCalls).toHaveLength(1);
    expect(chatCalls[0]?.url).toBe("https://site-upstream.example.com/v1/chat/completions");
    // The upstream sees the provider key, never the caller's token.
    for (const call of store.upstreamCalls) expect(call.auth).toBe("Bearer sk-site-secret");
    // The token is never sent to Supabase Auth either.
    expect(store.authCalls).toBe(0);
    expect(JSON.stringify(store.calls)).not.toContain(secret);
    expect(JSON.stringify(store.upstreamCalls)).not.toContain(secret);

    const reserve = store.calls.find((call) => call.url.endsWith("rpc/reserve_user_credits"));
    expect(JSON.parse(reserve?.body ?? "{}")).toMatchObject({ p_user: "user-1" });
    const touch = store.calls.find((call) => call.method === "PATCH" && call.url.includes("user_tokens?id=eq.token-1"));
    expect(touch).toBeDefined();
    expect(JSON.parse(touch?.body ?? "{}")).toEqual({ last_used_at: expect.any(String) });
  });

  it("still accepts a browser session and refuses an anonymous request", async () => {
    const store = await installStore();
    const session = await handleServerChat(chatRequest("Bearer jwt-user-1"), ENV);
    expect(session.status).toBe(200);
    expect(store.authCalls).toBe(1);

    const anonymous = await handleServerChat(chatRequest(null), ENV);
    expect(anonymous.status).toBe(401);
    await expect(anonymous.json()).resolves.toMatchObject({ error: { message: "Sign in to use this model." } });
  });

  it("refuses an unknown token without calling the model", async () => {
    const store = await installStore({ tokens: [] });
    const response = await handleServerChat(chatRequest(`Bearer ${(await generateApiToken()).secret}`), ENV);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_token" } });
    expect(store.upstreamCalls).toHaveLength(0);
  });

  it("refuses a revoked token without calling the model", async () => {
    const { secret, row } = await issuedToken({ revoked_at: "2026-12-01T00:00:00.000Z" });
    const store = await installStore({ tokens: [row] });
    const response = await handleServerChat(chatRequest(`Bearer ${secret}`), ENV);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "token_revoked" } });
    expect(store.upstreamCalls).toHaveLength(0);
  });

  it("refuses a token whose owner is blocked", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row], status: "blocked" });
    const response = await handleServerChat(chatRequest(`Bearer ${secret}`), ENV);
    expect(response.status).toBe(403);
    expect(store.upstreamCalls).toHaveLength(0);
  });

  it("releases the reserved credits when the upstream refuses the request", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row], upstreamStatus: 500 });
    const response = await handleServerChat(chatRequest(`Bearer ${secret}`), ENV);
    expect(response.status).toBeGreaterThanOrEqual(500);
    await flushBackground();
    // Nothing was consumed upstream, so the hold is released and never settled.
    expect(store.calls.some((call) => call.url.endsWith("rpc/release_credit_reservation"))).toBe(true);
    expect(store.calls.some((call) => call.url.endsWith("rpc/settle_credit_reservation"))).toBe(false);
    expect(store.calls.some((call) => call.url.endsWith("rpc/commit_credit_reservation"))).toBe(false);
  });

  it("rejects a cross-site browser request before looking at the token", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row] });
    const request = new Request("https://app.example.com/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
        Origin: "https://evil.example.net",
        "cf-connecting-ip": uniqueIp(),
      },
      body: JSON.stringify({ model: "site-model-1", messages: [{ role: "user", content: "Hello" }] }),
    });
    const response = await handleServerChat(request, ENV);
    expect(response.status).toBe(403);
    expect(store.calls).toHaveLength(0);
  });
});

describe("GET /api/models with a personal API token", () => {
  it("stays public and costs nothing when no token is presented", async () => {
    const store = await installStore();
    const response = await handleModels(modelsRequest(null), ENV);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { id: string }[] };
    expect(body.data.map((model) => model.id)).toEqual(["site-model-1"]);
    expect(store.calls.some((call) => call.url.includes("user_tokens"))).toBe(false);
  });

  it("accepts a valid token and records last use", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row] });
    const response = await handleModels(modelsRequest(`Bearer ${secret}`), ENV);
    expect(response.status).toBe(200);
    const lookup = store.calls.find((call) => call.url.includes("token_hash=eq."));
    expect(lookup?.url).toContain(await sha256Hex(secret));
    expect(store.calls.some((call) => call.method === "PATCH" && call.url.includes("user_tokens?id=eq.token-1"))).toBe(true);
    expect(store.authCalls).toBe(0);
  });

  it("answers 401 for a wrong or revoked token instead of an anonymous catalog", async () => {
    const revoked = await issuedToken({ revoked_at: "2026-12-01T00:00:00.000Z" });
    await installStore({ tokens: [revoked.row] });
    const wrong = await handleModels(modelsRequest(`Bearer ${(await generateApiToken()).secret}`), ENV);
    expect(wrong.status).toBe(401);
    await expect(wrong.json()).resolves.toMatchObject({ error: { code: "invalid_token" } });

    const gone = await handleModels(modelsRequest(`Bearer ${revoked.secret}`), ENV);
    expect(gone.status).toBe(401);
    await expect(gone.json()).resolves.toMatchObject({ error: { code: "token_revoked" } });
  });

  it("allows GET only", async () => {
    await installStore();
    const response = await handleModels(modelsRequest(null, "POST"), ENV);
    expect(response.status).toBe(405);
  });
});

describe("endpoints that must not accept a personal API token", () => {
  it("rejects it on session, conversations and admin without touching the database", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row] });
    const headers = { Authorization: `Bearer ${secret}`, "cf-connecting-ip": uniqueIp() };

    const session = await handleSession(new Request("https://app.example.com/api/session", { headers }), ENV);
    expect(session.status).toBe(401);

    const conversations = await handleConversations(
      new Request("https://app.example.com/api/conversations", { headers }),
      ENV,
    );
    expect(conversations.status).toBe(401);

    const admin = await handleAdmin(new Request("https://app.example.com/api/admin/overview", { headers }), ENV);
    expect(admin.status).toBe(401);

    // Not one request reached Supabase Auth or the token table.
    expect(store.calls).toHaveLength(0);
  });

  it("treats it as anonymous on preview-intent instead of forwarding it to Supabase Auth", async () => {
    const { secret, row } = await issuedToken();
    const store = await installStore({ tokens: [row] });
    const response = await handlePreviewIntent(
      new Request("https://app.example.com/api/preview-intent", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
          "cf-connecting-ip": uniqueIp(),
        },
        body: JSON.stringify({ messages: [{ role: "user", content: "make a landing page" }] }),
      }),
      { ...ENV, SKILL_CLASSIFIER_API_KEY: "sk-classifier" } satisfies PreviewIntentEnv,
    );
    expect(response.status).toBe(200);
    // Anonymous path: no session lookup, and the classifier key is never used.
    expect(store.authCalls).toBe(0);
    expect(store.calls.some((call) => call.url.includes("token_hash=eq."))).toBe(false);
    expect(store.upstreamCalls).toHaveLength(0);
  });

  it("keeps the session endpoints working for a real session", async () => {
    await installStore();
    const headers = { Authorization: "Bearer jwt-user-1", "cf-connecting-ip": uniqueIp() };
    const session = await handleSession(new Request("https://app.example.com/api/session", { headers }), ENV);
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toMatchObject({ data: { id: "user-1", isAdmin: false } });
  });
});
