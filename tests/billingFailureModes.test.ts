/**
 * What happens to a chat request when the billing database misbehaves.
 *
 * The invariants under test:
 *   - a reservation that cannot be created must stop the request (503), never
 *     fall through to the non-atomic legacy path and never reach the provider;
 *   - a configured token limit that cannot be verified must stop the request;
 *   - a settlement that cannot be confirmed must never charge a second time,
 *     must be retried after the response, and must leave an audit trail.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HandlerContext } from "../functions/api/_lib/background";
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

let ipCounter = 90;
function chatRequest(): Request {
  ipCounter += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer jwt-user-1",
      "cf-connecting-ip": `203.0.113.${ipCounter % 250}`,
    },
    body: JSON.stringify({
      model: "site-model-1",
      // B7: a non-trivial question keeps the classifier in the bill (a plain
      // greeting now skips it; chat cheapness is tested separately).
      messages: [{ role: "user", content: "Explain the trade-offs between SQL and NoSQL databases." }],
      stream: false,
    }),
  });
}

interface MockOptions {
  reserve?: "ok" | "fail";
  usageTotals?: "ok" | "fail";
  dailyLimit?: number | null;
  /** "ok": every settlement succeeds. "flaky": first attempt fails. "pending": the three synchronous attempts fail. */
  settle?: "ok" | "flaky" | "pending";
}

function installFetchMock(siteCiphertext: string, opts: MockOptions = {}) {
  const upstreamCalls: string[] = [];
  // The skill classifier shares the provider endpoint; only real chat
  // completions count as "the provider was asked to answer".
  const chatCalls: string[] = [];
  const usageRecords: Record<string, unknown>[] = [];
  const auditRows: Record<string, unknown>[] = [];
  const billing = createBillingState({
    balance: 5,
    pricing: [pricingRow({ providerId: "site-prov-1", modelId: "site-model-1", upstreamId: "gpt-4o-mini" })],
    reserveError: opts.reserve === "fail" ? { status: 500, body: { message: "boom" } } : null,
    settleFailure: (attempt) => {
      const fail =
        opts.settle === "flaky" ? attempt === 1 : opts.settle === "pending" ? attempt <= 3 : false;
      return fail ? { status: 500, body: { message: "boom" } } : null;
    },
  });

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

    if (url.endsWith("/auth/v1/user")) {
      return json({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } });
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
      const method = (init?.method ?? "GET").toUpperCase();

      if (restPath.startsWith("profiles?")) {
        if (method === "PATCH") return json([{ id: "user-1" }]);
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
            last_seen_at: new Date().toISOString(),
          },
        ]);
      }
      if (restPath.startsWith("app_settings?")) {
        return json([
          {
            id: true,
            signup_open: true,
            default_signup_credits: 5,
            default_daily_token_limit: opts.dailyLimit ?? null,
            default_monthly_token_limit: null,
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ]);
      }
      if (restPath.startsWith("rpc/ensure_user_credits")) return json([{ balance: 5, granted: false }]);
      if (restPath.startsWith("rpc/user_usage_totals")) {
        return opts.usageTotals === "fail" ? json({ message: "boom" }, 500) : json([{ input_tokens: 0, output_tokens: 0 }]);
      }
      const billingResponse = billing.handle(restPath, init);
      if (billingResponse) {
        // Settled usage travels inside the RPC payload (failed attempts charge nothing).
        if (billingResponse.ok && restPath.startsWith("rpc/settle_credit_reservation")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as { p_usage?: Record<string, unknown> };
          if (body.p_usage) usageRecords.push(body.p_usage);
        }
        return billingResponse;
      }
      if (restPath.startsWith("admin_audit_logs")) {
        const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
        auditRows.push(...rows);
        return new Response("", { status: 201 });
      }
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
            },
          },
        ]);
      }
      if (restPath.startsWith("provider_keys?")) {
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

    upstreamCalls.push(url);
    const body = JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
    if (body.max_tokens === 64) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"category":"chat","confidence":0.9}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 120, completion_tokens: 8 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    chatCalls.push(url);
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: "Hello from model" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });

  vi.stubGlobal("fetch", mockFetch);
  return {
    upstreamCalls,
    chatCalls,
    usageRecords,
    auditRows,
    billing,
    get settleAttempts() {
      return billing.settleAttempts;
    },
  };
}

function contextSpy(): HandlerContext & { tasks: Promise<unknown>[] } {
  const tasks: Promise<unknown>[] = [];
  return {
    tasks,
    waitUntil: (task: Promise<unknown>) => {
      tasks.push(task);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("billing database failures", () => {
  it("refuses the request with 503 when a reservation cannot be created", async () => {
    const spy = installFetchMock(await encryptSecret(MASTER_KEY, "sk-site-secret"), { reserve: "fail" });
    const res = await handleServerChat(chatRequest(), ENV);

    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    await expect(res.json()).resolves.toMatchObject({ error: { code: "billing_unavailable" } });
    // The provider must never be asked to answer on an unreserved request.
    expect(spy.chatCalls).toEqual([]);
  });

  it("refuses the request with 503 when a configured token limit cannot be verified", async () => {
    const spy = installFetchMock(await encryptSecret(MASTER_KEY, "sk-site-secret"), {
      usageTotals: "fail",
      dailyLimit: 10_000,
    });
    const res = await handleServerChat(chatRequest(), ENV);

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toMatchObject({ error: { code: "usage_unavailable" } });
    expect(spy.chatCalls).toEqual([]);
    expect(spy.upstreamCalls).toEqual([]);
  });

  it("does not touch usage totals when no limit is configured", async () => {
    const spy = installFetchMock(await encryptSecret(MASTER_KEY, "sk-site-secret"), { usageTotals: "fail" });
    const res = await handleServerChat(chatRequest(), ENV);

    expect(res.status).toBe(200);
    expect(spy.chatCalls).toHaveLength(1);
  });

  it("retries a failed settlement and charges the confirmed amount", async () => {
    const spy = installFetchMock(await encryptSecret(MASTER_KEY, "sk-site-secret"), { settle: "flaky" });
    const res = await handleServerChat(chatRequest(), ENV);

    expect(res.status).toBe(200);
    // The settle RPC is idempotent, so the transient failure is retried at once.
    expect(spy.settleAttempts).toBe(2);
    // 10 in / 5 out for the answer + 120 in / 8 out for the classifier, at
    // $0.15 / $0.60 per million tokens and 100 credits per USD.
    expect(res.headers.get("X-Credits-Charged")).toBe("0.00273");
    expect(res.headers.get("X-Billing-Settlement")).toBe("settled");
    expect(spy.usageRecords.at(-1)).toMatchObject({
      status: "ok",
      credits_charged: "0.002730",
      usage_source: "actual",
      settlement_status: "settled",
    });
    expect(spy.billing.balance).toBeCloseTo(5 - 0.00273, 6);
  });

  it("reports an unconfirmed settlement as pending and recovers it in the background", async () => {
    const spy = installFetchMock(await encryptSecret(MASTER_KEY, "sk-site-secret"), { settle: "pending" });
    const ctx = contextSpy();
    const res = await handleServerChat(chatRequest(), ENV, ctx);

    expect(res.status).toBe(200);
    // Three synchronous attempts, then the truth: nothing confirmed yet.
    expect(spy.settleAttempts).toBe(3);
    expect(res.headers.get("X-Credits-Charged")).toBe("pending");
    expect(res.headers.get("X-Billing-Settlement")).toBe("pending");
    // No usage row claims a charge that has not happened.
    expect(spy.usageRecords).toHaveLength(0);
    expect(spy.billing.balance).toBe(5);
    // The late retry is registered with the platform so it survives the response.
    expect(ctx.tasks.length).toBeGreaterThan(0);

    await Promise.all(ctx.tasks);
    expect(spy.settleAttempts).toBe(4);
    // The charge is applied exactly once and its audit row is written with it.
    expect(spy.billing.balance).toBeCloseTo(5 - 0.00273, 6);
    expect(spy.usageRecords).toHaveLength(1);
    expect(spy.usageRecords[0]).toMatchObject({ credits_charged: "0.002730", settlement_status: "settled" });
    expect(spy.auditRows.some((row) => row.scope === "billing.commit_recovered")).toBe(true);
  }, 20_000);
});
