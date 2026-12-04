/**
 * Interrupted streams must never be assumed free.
 *
 * A stream that dies mid-flight has already consumed input tokens upstream,
 * and may have produced output nobody billed. The engine therefore settles it
 * from the documented conservative estimate (or the explicit provider policy),
 * records `usage_source = estimated|partial` and `settlement_status =
 * uncertain`, and never invents "actual" usage. A clean stream is settled from
 * the provider's own usage exactly once.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { Decimal } from "../functions/api/_lib/decimal";
import {
  handleServerChat,
  type ChatEnv,
} from "../functions/api/_lib/serverChat";
import { createBillingState, policyRow, pricingRow } from "./helpers/billing";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

const REQUEST_ID = "123e4567-e89b-42d3-a456-426655440000";

let ipCounter = 40;
function chatRequest(body: unknown, token = "jwt-user-1"): Request {
  ipCounter += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "x-request-id": REQUEST_ID,
      "cf-connecting-ip": `203.0.113.${ipCounter % 250}`,
    },
    body: JSON.stringify(body),
  });
}

type StreamKind = "abort" | "abortEmpty" | "abortWithUsage" | "streamError" | "clean";

/** USD per million tokens used by the pricing row in these tests. */
const INPUT_PRICE = "0.15";
const OUTPUT_PRICE = "0.6";

/** Credits for `prompt` input and `completion` output tokens at 100 credits/USD. */
function expectedCredits(prompt: number, completion: number): string {
  const cost = Decimal.from(prompt)
    .mul(Decimal.from(INPUT_PRICE))
    .add(Decimal.from(completion).mul(Decimal.from(OUTPUT_PRICE)))
    .div(Decimal.from(1_000_000));
  return cost.mul(Decimal.from(100)).round(6, "half_up").toFixed(6);
}

function installFetchMock(
  kind: StreamKind,
  siteCiphertext: string,
  options: { policies?: Record<string, unknown>[]; missingUsagePolicy?: string } = {},
) {
  const billing = createBillingState({
    balance: 5,
    pricing: [
      pricingRow({
        providerId: "site-prov-1",
        modelId: "site-model-1",
        upstreamId: "gpt-4o-mini",
        input: INPUT_PRICE,
        output: OUTPUT_PRICE,
      }),
    ],
    policies: options.policies,
  });

  const sseChunk = (obj: unknown) =>
    new TextEncoder().encode(`data: ${JSON.stringify(obj)}\n\n`);
  const doneChunk = new TextEncoder().encode("data: [DONE]\n\n");

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const json = (payload: unknown, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });

    if (url.endsWith("/auth/v1/user")) {
      return json({ id: "user-1", email: "user@example.com", user_metadata: { display_name: "Alice" } });
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);

      const billingResponse = billing.handle(restPath, init);
      if (billingResponse) return billingResponse;

      if (restPath.startsWith("profiles?")) {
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
            default_daily_token_limit: null,
            default_monthly_token_limit: null,
            updated_at: "2026-01-01T00:00:00.000Z",
            ...(options.missingUsagePolicy ? { billing_missing_usage_policy: options.missingUsagePolicy } : {}),
          },
        ]);
      }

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

    // Upstream AI provider
    if (url === "https://site-upstream.example.com/v1/chat/completions") {
      const body = (() => {
        try {
          return JSON.parse(String(init?.body ?? "{}")) as { max_tokens?: number };
        } catch {
          return {};
        }
      })();
      // The skill classifier is a separate small call; answer it with JSON.
      if (body.max_tokens === 64) {
        return json({
          choices: [{ message: { content: '{"category":"chat","confidence":0.9}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 120, completion_tokens: 8 },
        });
      }
      if (kind === "abort") {
        // A real mid-stream reset delivers the bytes it already sent and *then*
        // fails. `controller.error()` in `start` would discard the queued chunk,
        // which would make this look like a stream that produced nothing.
        let pulls = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello" } }] }));
            } else {
              controller.error(new Error("upstream connection reset"));
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      if (kind === "abortEmpty") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("upstream connection reset"));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      if (kind === "abortWithUsage") {
        // Some providers send the usage frame before the connection drops.
        let pulls = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello" } }] }));
              controller.enqueue(
                sseChunk({
                  choices: [{ delta: {}, finish_reason: "stop" }],
                  usage: { prompt_tokens: 12, completion_tokens: 6 },
                }),
              );
            } else {
              controller.error(new Error("upstream connection reset"));
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      if (kind === "streamError") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello" } }] }));
            controller.enqueue(sseChunk({ error: { message: "provider exploded" } }));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(sseChunk({ choices: [{ delta: { content: "Hello there" } }] }));
          controller.enqueue(
            sseChunk({
              choices: [{ delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 12, completion_tokens: 6 },
            }),
          );
          controller.enqueue(doneChunk);
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }

    return new Response("unexpected fetch " + url, { status: 599 });
  });

  vi.stubGlobal("fetch", mockFetch);
  return { billing };
}

async function drain(response: Response): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  for (;;) {
    try {
      const { done } = await reader.read();
      if (done) break;
    } catch {
      break;
    }
  }
  // Let the settlement callback (settle / release) finish.
  await new Promise((resolve) => setTimeout(resolve, 20));
}

// B7: a plain greeting now skips the paid classifier. These billing tests
// exercise the classifier-inclusive bill, so they use a non-trivial question
// that still routes through the LLM classifier (chat cheapness is covered in
// buildIntent.test.ts and the dedicated greeting test in dynamicBilling).
const CLASSIFYING_PROMPT = "Explain the trade-offs between SQL and NoSQL databases.";
const chat = (body: Record<string, unknown> = {}) =>
  chatRequest({
    model: "site-model-1",
    messages: [{ role: "user", content: CLASSIFYING_PROMPT }],
    stream: true,
    ...body,
  });

const flagsOf = (usage: Record<string, unknown> | null | undefined): string[] =>
  Array.isArray(usage?.billing_flags) ? (usage?.billing_flags as string[]) : [];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("interrupted streams are billed from an explicit estimate, never assumed free", () => {
  it("abort (upstream dies mid-stream) settles the conservative estimate and marks it uncertain", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abort", siteCiphertext);

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.reserveCalls).toHaveLength(1);
    // The client id is never used as billing identity (a reused id would
    // replay the first reservation and make the upstream call free).
    expect(billing.reserveCalls[0]?.requestId).not.toBe(REQUEST_ID);
    expect(billing.reserveCalls[0]?.requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    // Settled once; the hold is not released as if nothing happened.
    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);

    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage).toMatchObject({
      status: "interrupted",
      usage_source: "estimated",
      settlement_status: "uncertain",
    });
    const flags = flagsOf(usage);
    expect(flags).toEqual(
      expect.arrayContaining(["interrupted", "missing_usage:input", "missing_usage:output", "policy:estimate_conservative"]),
    );
    // The reply that was delivered ("Hello", 5 chars) is estimated at
    // ceil(5 / 2.5) = 2 tokens, and the charge matches the estimate exactly.
    expect(usage.completion_tokens).toBe(2);
    expect(Number(usage.prompt_tokens)).toBeGreaterThan(0);
    expect(billing.settleCalls[0]?.amount.toFixed(6)).toBe(
      expectedCredits(Number(usage.prompt_tokens), 2),
    );
    expect(billing.settleCalls[0]?.settlementStatus).toBe("uncertain");
    expect(billing.balance).toBeLessThan(5);
  });

  it("mid-stream provider error is settled the same way and records status=error", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("streamError", siteCiphertext);

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage).toMatchObject({ status: "error", usage_source: "estimated", settlement_status: "uncertain" });
    expect(flagsOf(usage)).toEqual(expect.arrayContaining(["stream_error", "policy:estimate_conservative"]));
  });

  it("an interrupted stream that delivered nothing still pays for the input the provider consumed", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abortEmpty", siteCiphertext);

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage).toMatchObject({ status: "interrupted", completion_tokens: 0, settlement_status: "uncertain" });
    expect(Number(usage.prompt_tokens)).toBeGreaterThan(0);
    expect(billing.settleCalls[0]?.amount.toFixed(6)).toBe(expectedCredits(Number(usage.prompt_tokens), 0));
    expect(billing.settleCalls[0]?.amount).toBeGreaterThan(0);
  });

  it("a usage frame that arrived before the abort is billed exactly, not estimated", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abortWithUsage", siteCiphertext);

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    const usage = billing.settleCalls[0]?.usage ?? {};
    // 12 in / 6 out for the answer plus the classifier's 120 in / 8 out.
    expect(usage).toMatchObject({
      status: "interrupted",
      usage_source: "actual",
      settlement_status: "settled",
      prompt_tokens: 132,
      completion_tokens: 14,
    });
    expect(flagsOf(usage)).toContain("interrupted");
    expect(flagsOf(usage)).not.toContain("missing_usage:input");
    expect(billing.settleCalls[0]?.amount.toFixed(6)).toBe(expectedCredits(132, 14));
  });

  it("clean complete stream settles exactly once from the provider's usage", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("clean", siteCiphertext);

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.reserveCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    expect(billing.settleCalls).toHaveLength(1);
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage).toMatchObject({ status: "ok", usage_source: "actual", settlement_status: "settled" });
    expect(flagsOf(usage)).toEqual([]);
    expect(billing.settleCalls[0]?.amount.toFixed(6)).toBe(expectedCredits(132, 14));
    expect(Number(usage.credits_charged)).toBeGreaterThan(0);
  });
});

describe("explicit missing-usage policies", () => {
  it("policy `release`: nothing is charged, the hold is released and the row is flagged uncertain", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abort", siteCiphertext, {
      policies: [policyRow("site-prov-1", { missingUsagePolicy: "release" })],
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(0);
    expect(billing.releaseCalls).toHaveLength(1);
    expect(billing.balance).toBe(5);
    const usage = billing.usage.at(-1) ?? {};
    expect(usage).toMatchObject({
      status: "interrupted",
      credits_charged: "0.000000",
      settlement_status: "uncertain",
      usage_source: "estimated",
    });
    expect(flagsOf(usage)).toEqual(expect.arrayContaining(["interrupted", "policy:release"]));
  });

  it("policy `charge_reservation`: the pre-request estimate is charged and flagged uncertain", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abort", siteCiphertext, {
      policies: [policyRow("site-prov-1", { missingUsagePolicy: "charge_reservation" })],
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    // The estimate is the realistic cost (input plus a normal answer), never
    // the safe maximum the reservation asked for and never the whole balance.
    expect(billing.settleCalls[0]?.amount.toFixed(6)).toBe(billing.reserveCalls[0]?.minRequired.toFixed(6));
    expect(billing.settleCalls[0]?.amount).toBeLessThan(billing.reserveCalls[0]!.amount);
    expect(billing.settleCalls[0]?.settlementStatus).toBe("uncertain");
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage).toMatchObject({ settlement_status: "uncertain", usage_source: "estimated" });
    expect(flagsOf(usage)).toContain("policy:charge_reservation");
  });

  it("the global setting applies when the provider has no policy of its own", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abort", siteCiphertext, { missingUsagePolicy: "release" });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(0);
    expect(billing.releaseCalls).toHaveLength(1);
  });

  it("a provider policy overrides the global setting", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock("abort", siteCiphertext, {
      missingUsagePolicy: "release",
      policies: [policyRow("site-prov-1", { missingUsagePolicy: "estimate_conservative" })],
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    expect(billing.settleCalls[0]?.settlementStatus).toBe("uncertain");
  });
});
