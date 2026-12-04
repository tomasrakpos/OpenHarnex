/**
 * Best-effort database writes must reach the platform's waitUntil.
 *
 * Regression guard for the floating `void` promises: key-health updates,
 * usage rows and the activity touch were started and then cancelled when the
 * handler returned on Cloudflare Pages / Vercel Edge.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushBackground } from "../functions/api/_lib/background";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { handleServerChat, type ChatEnv } from "../functions/api/_lib/serverChat";
import { createBillingState, pricingRow } from "./helpers/billing";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const ENV: ChatEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};
const REQUEST_ID = "123e4567-e89b-42d3-a456-426655440000";

let ipCounter = 90;
function chatRequest(body: unknown): Request {
  ipCounter += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer jwt-user-1",
      "x-request-id": REQUEST_ID,
      "cf-connecting-ip": `203.0.113.${ipCounter}`,
    },
    body: JSON.stringify(body),
  });
}

interface RestCall {
  method: string;
  path: string;
  body: unknown;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

function installFetchMock(siteCiphertext: string, lastSeenAt: string) {
  const calls: RestCall[] = [];
  const billing = createBillingState({
    balance: 5,
    pricing: [pricingRow({ providerId: "site-prov-1", modelId: "site-model-1", upstreamId: "gpt-4o-mini" })],
  });
  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.endsWith("/auth/v1/user")) {
      return json({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } });
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
      calls.push({ method, path: restPath, body: init?.body ? JSON.parse(String(init.body)) : null });

      if (restPath.startsWith("profiles?")) {
        if (method === "PATCH") return new Response(null, { status: 204 });
        return json([
          {
            id: "user-1",
            email: "user@example.com",
            display_name: "Alice",
            role: "user",
            status: "active",
            credits: 5,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: "2026-01-01T00:00:00.000Z",
            last_seen_at: lastSeenAt,
          },
        ]);
      }
      if (restPath.startsWith("app_settings?")) {
        return json([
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
      const billingResponse = billing.handle(restPath, init);
      if (billingResponse) return billingResponse;
      if (restPath.startsWith("rpc/user_usage_totals")) return json([{ input_tokens: 0, output_tokens: 0 }]);
      if (restPath.startsWith("catalog_models?")) {
        return json([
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
      if (restPath.startsWith("provider_keys?")) {
        if (method === "PATCH") return new Response(null, { status: 204 });
        return json([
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
      return json([]);
    }

    // Upstream AI provider: always down, so the key is cooled down and the
    // reservation released.
    if (url === "https://site-upstream.example.com/v1/chat/completions") {
      return json({ error: { message: "upstream down" } }, 500);
    }

    return new Response("unexpected fetch " + url, { status: 599 });
  });

  vi.stubGlobal("fetch", mockFetch);
  return { calls };
}

const find = (calls: RestCall[], method: string, prefix: string) =>
  calls.filter((call) => call.method === method && call.path.startsWith(prefix));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("background writes survive the response", () => {
  it("hands key-health, usage and activity writes to ctx.waitUntil", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { calls } = installFetchMock(siteCiphertext, "2026-01-01T00:00:00.000Z");

    const tasks: Promise<unknown>[] = [];
    const ctx = { waitUntil: (task: Promise<unknown>) => void tasks.push(task) };

    const res = await handleServerChat(
      chatRequest({ model: "site-model-1", messages: [{ role: "user", content: "Hello" }], stream: true }),
      ENV,
      ctx,
    );
    expect(res.status).toBe(503);

    // Nothing best-effort has been awaited at this point: the response is
    // already decided. The writes are queued with the platform instead.
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    await Promise.allSettled(tasks);

    // The key was cooled down, so the next request skips it.
    const keyPatches = find(calls, "PATCH", "provider_keys?");
    expect(keyPatches.length).toBeGreaterThanOrEqual(1);
    expect(keyPatches[0]!.body).toMatchObject({ fail_count: 1 });
    expect(typeof (keyPatches[0]!.body as { cooldown_until?: string }).cooldown_until).toBe("string");

    // The failed attempt is in the usage ledger: the upstream never answered,
    // so the hold was released and nothing was charged.
    const usage = find(calls, "POST", "usage_events");
    expect(usage.length).toBeGreaterThanOrEqual(1);
    expect(usage.at(-1)!.body).toMatchObject([
      { status: "error", credits_charged: "0.000000", usage_source: "none", settlement_status: "released" },
    ]);

    // The stale activity touch ran in the background.
    const profilePatches = find(calls, "PATCH", "profiles?");
    expect(profilePatches).toHaveLength(1);
    expect(profilePatches[0]!.body).toMatchObject({ last_seen_at: expect.any(String) });
  });

  it("still completes the writes without a platform hook (tests, vite dev)", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { calls } = installFetchMock(siteCiphertext, new Date().toISOString());

    const res = await handleServerChat(
      chatRequest({ model: "site-model-1", messages: [{ role: "user", content: "Hello" }], stream: true }),
      ENV,
    );
    expect(res.status).toBe(503);
    await flushBackground();

    expect(find(calls, "PATCH", "provider_keys?").length).toBeGreaterThanOrEqual(1);
    expect(find(calls, "POST", "usage_events").length).toBeGreaterThanOrEqual(1);
    // A fresh profile is not touched at all.
    expect(find(calls, "PATCH", "profiles?")).toHaveLength(0);
  });
});
