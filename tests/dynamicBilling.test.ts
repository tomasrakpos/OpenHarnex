/**
 * Acceptance suite for true dynamic token-based credit billing (migration 0018).
 *
 * Every charge is the provider's reported usage priced at the answering
 * model's own registry row, converted with the configured credits-per-USD,
 * margin and quantum. There is no fixed per-request charge and no default
 * price: a model without an enabled price cannot be billed.
 *
 * The eighteen cases below are the contract the rest of the suite is built on.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushBackground } from "../functions/api/_lib/background";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { Decimal } from "../functions/api/_lib/decimal";
import {
  calculateCost,
  convertCostToCredits,
  parseBillingSettings,
  parsePricingRow,
} from "../functions/api/_lib/pricing";
import { handleServerChat, type ChatEnv } from "../functions/api/_lib/serverChat";
import { createBillingState, expectCredits, pricingRow, type BillingState } from "./helpers/billing";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv = {
  SUPABASE_URL: "https://db.example.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

/** The default test price: $0.15 in / $0.60 out / $0.03 cached per million tokens. */
const INPUT_PRICE = "0.15";
const OUTPUT_PRICE = "0.6";
const CACHED_PRICE = "0.03";

/** Credits for a usage figure at the default price and 100 credits per USD. */
function priceUsage(input: number, output: number, cached = 0): string {
  const cost = Decimal.from(input)
    .mul(Decimal.from(INPUT_PRICE))
    .add(Decimal.from(cached).mul(Decimal.from(CACHED_PRICE)))
    .add(Decimal.from(output).mul(Decimal.from(OUTPUT_PRICE)))
    .div(Decimal.from(1_000_000));
  return cost.mul(Decimal.from(100)).round(6, "half_up").toFixed(6);
}

let ipCounter = 80;
let requestSeq = 0;
/** `requestId` overrides the client `x-request-id` (used by the replay test). */
function chatRequest(body: unknown, requestId?: string): Request {
  ipCounter += 1;
  requestSeq += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer jwt-user-1",
      "x-request-id": requestId ?? `123e4567-e89b-42d3-a456-42665544${String(requestSeq).padStart(4, "0")}`,
      "cf-connecting-ip": `203.0.113.${ipCounter % 250}`,
    },
    body: JSON.stringify(body),
  });
}

interface UpstreamReply {
  /** `json`: one JSON reply; `stream`: clean SSE; `error`: non-2xx; `abort`: dies mid-stream. */
  kind: "json" | "stream" | "error" | "abort";
  /** Omit (null) to make the provider report no usage at all. */
  usage?: Record<string, unknown> | null;
  content?: string;
  status?: number;
}

interface CatalogModel {
  id: string;
  display_name: string;
  upstream_id: string;
}

interface MockOptions {
  balance?: number;
  pricing?: Record<string, unknown>[];
  policies?: Record<string, unknown>[];
  settings?: Record<string, unknown>;
  catalog?: CatalogModel[];
  router?: { id: string; memberModelIds: string[] };
  upstream: UpstreamReply | ((call: { body: Record<string, unknown>; index: number }) => UpstreamReply);
  /** Usage the skill classifier's separate upstream call reports. */
  classifierUsage?: Record<string, unknown> | null;
  /** Hold every upstream answer until `size` calls arrived (concurrency test). */
  barrier?: { size: number; timeoutMs: number };
}

interface InstalledMock {
  billing: BillingState;
  upstreamCalls: { url: string; body: Record<string, unknown> }[];
}

function installFetchMock(siteCiphertext: string, options: MockOptions): InstalledMock {
  const balance = options.balance ?? 5;
  const billing = createBillingState({
    balance,
    pricing: options.pricing,
    policies: options.policies,
  });
  const upstreamCalls: { url: string; body: Record<string, unknown> }[] = [];
  let upstreamIndex = 0;
  let arrived = 0;
  let openBarrier: (() => void) | null = null;
  const barrier = options.barrier
    ? new Promise<void>((resolve) => {
        openBarrier = resolve;
      })
    : null;

  const encoder = new TextEncoder();
  const respond = (reply: UpstreamReply): Response => {
    const content = reply.content ?? "Hello there";
    const headers = { "Content-Type": "application/json" };
    if (reply.kind === "error") {
      return new Response(JSON.stringify({ error: { message: "upstream exploded" } }), {
        status: reply.status ?? 500,
        headers,
      });
    }
    const usage = reply.usage === undefined ? { prompt_tokens: 1200, completion_tokens: 300 } : reply.usage;
    if (reply.kind === "json") {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content }, finish_reason: "stop" }],
          ...(usage ? { usage } : {}),
        }),
        { status: 200, headers },
      );
    }
    const sseHeaders = { "Content-Type": "text/event-stream; charset=utf-8" };
    if (reply.kind === "abort") {
      // A real reset delivers the bytes it already sent and then fails.
      let pulls = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulls += 1;
          if (pulls === 1) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`));
          } else {
            controller.error(new Error("upstream connection reset"));
          }
        },
      });
      return new Response(stream, { status: 200, headers: sseHeaders });
    }
    const frames = [`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`];
    frames.push(
      `data: ${JSON.stringify({
        choices: [{ delta: {}, finish_reason: "stop" }],
        ...(usage ? { usage } : {}),
      })}\n\n`,
    );
    frames.push("data: [DONE]\n\n");
    return new Response(encoder.encode(frames.join("")), { status: 200, headers: sseHeaders });
  };

  const catalog = options.catalog ?? [
    { id: "site-model-1", display_name: "Site GPT", upstream_id: "gpt-4o-mini" },
  ];
  const providerRow = {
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
    is_active_for_router: true,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };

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
            credits: balance,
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
            ...options.settings,
          },
        ]);
      }

      if (restPath.startsWith("rpc/user_usage_totals")) return json([{ input_tokens: 0, output_tokens: 0 }]);

      if (restPath.startsWith("catalog_models?")) {
        return json(
          catalog.map((model) => ({
            ...model,
            capabilities: ["text"],
            site_paid: false,
            pricing: "free",
            upstream_verified: true,
            enabled: true,
            context_window: 128000,
            model_weight: 1,
            providers: providerRow,
          })),
        );
      }

      if (restPath.startsWith("routers?")) {
        if (!options.router) return json([]);
        return json([
          {
            id: options.router.id,
            owner_user_id: null,
            provider_id: "site-prov-1",
            provider_ids: ["site-prov-1"],
            user_provider_id: null,
            user_provider_ids: [],
            name: "Harnex Free Pool",
            type: "free",
            enabled: true,
            created_at: "2026-01-01T00:00:00.000Z",
            updated_at: "2026-01-01T00:00:00.000Z",
          },
        ]);
      }

      if (restPath.startsWith("router_members?")) {
        return json(
          (options.router?.memberModelIds ?? []).map((modelId, index) => ({
            id: `member-${index + 1}`,
            router_id: options.router?.id ?? "router-1",
            catalog_model_id: modelId,
            user_model_id: null,
            position: index,
            enabled: true,
          })),
        );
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

    // Upstream AI provider.
    const body = (() => {
      try {
        return JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    upstreamCalls.push({ url, body });

    // The skill classifier is its own small upstream call (max_tokens 64).
    if (body.max_tokens === 64) {
      const usage =
        options.classifierUsage === undefined ? { prompt_tokens: 120, completion_tokens: 8 } : options.classifierUsage;
      return json({
        choices: [{ message: { content: '{"category":"chat","confidence":0.9}' }, finish_reason: "stop" }],
        ...(usage ? { usage } : {}),
      });
    }

    if (barrier) {
      arrived += 1;
      if (arrived >= (options.barrier?.size ?? 1)) openBarrier?.();
      await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, options.barrier?.timeoutMs ?? 200))]);
    }

    const index = upstreamIndex++;
    const reply = typeof options.upstream === "function" ? options.upstream({ body, index }) : options.upstream;
    return respond(reply);
  });

  vi.stubGlobal("fetch", mockFetch);
  return { billing, upstreamCalls };
}

const defaultPricing = () => [
  pricingRow({
    providerId: "site-prov-1",
    modelId: "site-model-1",
    upstreamId: "gpt-4o-mini",
    input: INPUT_PRICE,
    output: OUTPUT_PRICE,
    cached: CACHED_PRICE,
  }),
];

const chat = (body: Record<string, unknown> = {}) =>
  chatRequest({
    model: "site-model-1",
    skillMode: "chat",
    messages: [{ role: "user", content: "Hello" }],
    stream: false,
    ...body,
  });

const flagsOf = (usage: Record<string, unknown> | null | undefined): string[] =>
  Array.isArray(usage?.billing_flags) ? (usage?.billing_flags as string[]) : [];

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dynamic token-based credit billing: acceptance", () => {
  it("1. charges exactly the reported tokens at the model's own price (plus the classifier call), with no fixed per-request charge", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing, upstreamCalls } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage: { prompt_tokens: 1200, completion_tokens: 300 } },
    });

    // No skillMode: the request also runs the skill classifier (120 in / 8 out
    // on the same model), and that call is part of the bill.
    const res = await handleServerChat(
      chatRequest({ model: "site-model-1", messages: [{ role: "user", content: "Explain the trade-offs between SQL and NoSQL databases." }], stream: false }),
      ENV,
    );

    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(2);
    const payload = (await res.json()) as {
      billing: { charged: number; balance: number; source: string; usageSource: string; settlementStatus: string };
    };
    // (1320 x $0.15 + 308 x $0.60) / 1,000,000 x 100 = 0.03828 credits.
    const expected = priceUsage(1320, 308);
    expect(expected).toBe("0.038280");
    expectCredits(payload.billing.charged, expected);
    expectCredits(payload.billing.balance, "4.961720");
    expect(payload.billing.source).toBe("site");
    expect(payload.billing.usageSource).toBe("actual");
    expect(payload.billing.settlementStatus).toBe("settled");
    expect(res.headers.get("X-Credits-Charged")).toBe("0.03828");
    expect(res.headers.get("X-Credits-Remaining")).toBe("4.96172");
    expect(res.headers.get("X-Billing-Usage-Source")).toBe("actual");
    expect(res.headers.get("X-Billing-Settlement")).toBe("settled");

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    expect(billing.settleCalls[0]?.settlementStatus).toBe("settled");
    expect(billing.settleCalls[0]?.usage).toMatchObject({
      prompt_tokens: 1320,
      completion_tokens: 308,
      cost_usd: "0.000382800000",
      credits_charged: "0.038280",
      credits_per_usd: "100.000000",
      margin_percent: "0.000",
      usage_source: "actual",
      settlement_status: "settled",
      upstream_model_id: "gpt-4o-mini",
    });
    expectCredits(billing.balance, "4.961720");
  });

  it("1b. B7/C5: a plain greeting skips the paid classifier — only the answer is billed", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing, upstreamCalls } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage: { prompt_tokens: 1200, completion_tokens: 300 } },
    });

    // "سلام" is a greeting → the heuristic routes it to chat WITHOUT an upstream
    // classifier call, so the bill is the answer alone (no 120/8 classifier tax).
    const res = await handleServerChat(
      chatRequest({ model: "site-model-1", messages: [{ role: "user", content: "سلام" }], stream: false }),
      ENV,
    );

    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(1); // answer only — no classifier call
    const payload = (await res.json()) as { billing: { charged: number; balance: number } };
    const expected = priceUsage(1200, 300);
    expect(expected).toBe("0.036000");
    expectCredits(payload.billing.charged, expected);
    expectCredits(payload.billing.balance, "4.964000");
    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.settleCalls[0]?.usage).toMatchObject({
      prompt_tokens: 1200,
      completion_tokens: 300,
      credits_charged: "0.036000",
    });
  });

  it("2. bills cached prompt tokens at the cached price, not the fresh-input price", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: {
        kind: "json",
        usage: { prompt_tokens: 3000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 2000 } },
      },
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing: { charged: number; usageSource: string } };

    // 1000 fresh + 2000 cached at $0.03 + 200 output.
    const expected = priceUsage(1000, 200, 2000);
    expect(expected).toBe("0.033000");
    expectCredits(payload.billing.charged, expected);
    expect(payload.billing.usageSource).toBe("actual");
    expect(billing.settleCalls[0]?.usage).toMatchObject({
      prompt_tokens: 3000,
      cached_tokens: 2000,
      cost_usd: "0.000330000000",
      credits_charged: "0.033000",
    });
    // The hold was the worst case; the charge is the real usage.
    expect(billing.reserveCalls[0]!.amount).toBeGreaterThan(Number(expected));
  });

  it("3. bills reasoning tokens only when the provider reports them outside the output count", () => {
    const pricing = parsePricingRow(
      pricingRow({
        providerId: "site-prov-1",
        upstreamId: "gemini-3-pro",
        input: INPUT_PRICE,
        output: OUTPUT_PRICE,
        cached: CACHED_PRICE,
        reasoning: "2.00",
      }),
    );
    expect(pricing).not.toBeNull();
    const settings = parseBillingSettings({});
    const usage = {
      inputTokens: 1000,
      outputTokens: 500,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      reasoningTokens: 200,
      reasoningIncludedInOutput: false,
      otherTokens: {},
      informational: {},
      reportedCostUsd: null,
      fields: { input: true, output: true, cached: true, cacheWrite: true, reasoning: true, cost: false },
      source: "actual" as const,
    };

    // (1000 x 0.15 + 500 x 0.60 + 200 x 2.00) / 1e6 = $0.000850 -> 0.085 credits.
    const separate = calculateCost(pricing!, usage);
    expect(separate.costUsd.toFixed(12)).toBe("0.000850000000");
    expect(separate.flags).toEqual([]);
    expect(convertCostToCredits(separate.costUsd, settings).credits.toFixed(6)).toBe("0.085000");

    // The same 200 reasoning tokens as a subset of `completion_tokens` are
    // already paid for and must not be billed again.
    const included = calculateCost(pricing!, { ...usage, reasoningIncludedInOutput: true });
    expect(included.costUsd.toFixed(12)).toBe("0.000450000000");
    expect(convertCostToCredits(included.costUsd, settings).credits.toFixed(6)).toBe("0.045000");

    // Without a configured reasoning price the output price is used and the
    // settlement is flagged uncertain.
    const noReasoningPrice = parsePricingRow(
      pricingRow({ providerId: "site-prov-1", upstreamId: "gemini-3-pro", reasoning: null }),
    );
    const fallback = calculateCost(noReasoningPrice!, usage);
    expect(fallback.flags).toContain("reasoning_price_unset");
    expect(fallback.uncertain).toBe(true);
    // 150 + 300 + (200 x 0.60) = 570 micro-dollars.
    expect(fallback.costUsd.toFixed(12)).toBe("0.000570000000");
  });

  it("4. streams a terminal billing frame and settles once from the final usage frame", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "stream", content: "hello", usage: { prompt_tokens: 100, completion_tokens: 50 } },
    });

    const res = await handleServerChat(chat({ stream: true }), ENV);
    expect(res.status).toBe(200);
    // The amount is unknown until the stream ends, so the header says pending.
    expect(res.headers.get("X-Credits-Charged")).toBe("pending");
    expect(res.headers.get("X-Billing-Source")).toBe("site");

    const text = await res.text();
    const match = text.match(/event: billing\ndata: (.+)\n/);
    expect(match).toBeTruthy();
    const frame = JSON.parse(match![1]!) as {
      billing: { charged: number; balance: number; usageSource: string; settlementStatus: string };
    };
    const expected = priceUsage(100, 50);
    expect(expected).toBe("0.004500");
    expectCredits(frame.billing.charged, expected);
    expectCredits(frame.billing.balance, "4.995500");
    expect(frame.billing.usageSource).toBe("actual");
    expect(frame.billing.settlementStatus).toBe("settled");

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    expectCredits(billing.balance, "4.995500");
  });

  it("5. a provider that reports no usage is charged the conservative estimate and marked uncertain", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage: null, content: "x".repeat(480) },
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Billing-Usage-Source")).toBe("estimated");
    expect(res.headers.get("X-Billing-Settlement")).toBe("uncertain");

    const usage = billing.settleCalls[0]?.usage ?? {};
    // 480 delivered characters at the documented 2.5 chars per token.
    expect(usage.completion_tokens).toBe(192);
    expect(Number(usage.prompt_tokens)).toBeGreaterThan(0);
    expect(usage.usage_source).toBe("estimated");
    expect(usage.settlement_status).toBe("uncertain");
    expect(flagsOf(usage)).toEqual(
      expect.arrayContaining(["missing_usage:input", "missing_usage:output", "policy:estimate_conservative"]),
    );
    // The charge is exactly the estimate priced at the model's own rates.
    const expected = priceUsage(Number(usage.prompt_tokens), 192);
    expectCredits(usage.credits_charged, expected);
    expect(Number(res.headers.get("X-Credits-Charged"))).toBeCloseTo(Number(expected), 6);
    expectCredits(billing.balance, (5 - Number(expected)).toFixed(6));
  });

  it("6. an interrupted stream is settled once from the estimate (never released, never assumed free)", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "abort", usage: null, content: "y".repeat(400) },
    });

    const res = await handleServerChat(chat({ stream: true }), ENV);
    expect(res.status).toBe(200);
    await drain(res);

    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.releaseCalls).toHaveLength(0);
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(usage.completion_tokens).toBe(160); // ceil(400 / 2.5)
    expect(usage.usage_source).toBe("estimated");
    expect(usage.settlement_status).toBe("uncertain");
    expect(flagsOf(usage)).toEqual(
      expect.arrayContaining(["interrupted", "missing_usage:output", "policy:estimate_conservative"]),
    );
    expectCredits(usage.credits_charged, priceUsage(Number(usage.prompt_tokens), 160));
    expect(Number(usage.credits_charged)).toBeGreaterThan(0);
  });

  it("7. an upstream that never answered releases the whole hold and charges nothing", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "error", status: 500 },
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(503);
    await flushBackground();

    expect(billing.reserveCalls).toHaveLength(1);
    expect(billing.settleCalls).toHaveLength(0);
    expect(billing.releaseCalls).toHaveLength(1);
    expect(billing.holds.size).toBe(0);
    expectCredits(billing.balance, "5.000000");
    // The attempt is still audited.
    expect(billing.usage).toHaveLength(1);
    expect(billing.usage[0]).toMatchObject({
      status: "error",
      usage_source: "none",
      settlement_status: "released",
      credits_charged: "0.000000",
    });
  });

  it("8. concurrent requests can never spend more than the balance (holds are capped at what is left)", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const usage = { prompt_tokens: 200, completion_tokens: 800 };

    // Learn both amounts for this exact request: the safe maximum the
    // reservation asks for (funded probe) and the realistic cost the unreserved
    // balance must cover (nearly empty probe, which is refused).
    const probe = installFetchMock(siteCiphertext, {
      balance: 100,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage },
    });
    await handleServerChat(chat(), ENV);
    await flushBackground();
    const safeMax = probe.billing.reserveCalls[0]!.amount;
    expect(safeMax).toBeGreaterThan(0);
    vi.unstubAllGlobals();

    const poor = installFetchMock(siteCiphertext, {
      balance: 0.001,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage },
    });
    const poorRes = await handleServerChat(chat(), ENV);
    expect(poorRes.status).toBe(402);
    const required = ((await poorRes.json()) as { error: { required: number } }).error.required;
    expect(poor.upstreamCalls).toHaveLength(0);
    vi.unstubAllGlobals();

    // A small balance is not locked out by the safe maximum: the request only
    // needs its realistic cost to be covered.
    expect(required).toBeGreaterThan(0.001);
    expect(required).toBeLessThan(safeMax);

    // With 2.5 safe maxima the first two requests hold a full safe maximum each,
    // the third holds what is left (still enough for its realistic cost) and the
    // last two are refused.
    const startingBalance = Number((safeMax * 2.5).toFixed(6));
    let unreserved = startingBalance;
    let accepted = 0;
    for (let i = 0; i < 5; i += 1) {
      if (unreserved < required) break;
      accepted += 1;
      unreserved -= Math.min(safeMax, unreserved);
    }
    expect(accepted).toBe(3);

    const { billing } = installFetchMock(siteCiphertext, {
      balance: startingBalance,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage },
      barrier: { size: 2, timeoutMs: 300 },
    });

    const responses = await Promise.all(
      Array.from({ length: 5 }, () => handleServerChat(chat(), ENV)),
    );
    const ok = responses.filter((res) => res.status === 200);
    const refused = responses.filter((res) => res.status === 402);
    expect(ok).toHaveLength(accepted);
    expect(refused).toHaveLength(5 - accepted);

    // All holds together never exceed the balance, and every accepted request
    // is charged its real cost.
    const held = [...billing.reservations.values()].reduce((sum, r) => sum + r.amount, 0);
    expect(held).toBeLessThanOrEqual(startingBalance + 1e-9);
    const charge = Number(priceUsage(200, 800));
    expect(charge).toBeCloseTo(0.051, 6);
    expect(billing.settleCalls).toHaveLength(accepted);
    expectCredits(billing.balance, (startingBalance - charge * accepted).toFixed(6));
    expect(billing.balance).toBeGreaterThanOrEqual(0);
    // The request whose hold had to be capped is visible in its usage row.
    const capped = billing.settleCalls.filter((call) => flagsOf(call.usage).includes("hold_capped_to_balance"));
    expect(capped).toHaveLength(1);

    for (const res of refused) {
      const payload = (await res.json()) as {
        error: { code: string; remaining: number; required: number; message: string };
      };
      expect(payload.error.code).toBe("credits_exhausted");
      expect(payload.error.required).toBeCloseTo(required, 6);
      expect(payload.error.remaining).toBeLessThan(required);
      // The credits are reserved by the running requests, not spent: the
      // message must not claim the account is empty.
      expect(payload.error.message).toMatch(/still running/i);
    }
  });

  it("9. a balance that cannot cover the realistic cost is refused with 402 and the required amount", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing, upstreamCalls } = installFetchMock(siteCiphertext, {
      balance: 0.004,
      pricing: defaultPricing(),
      upstream: { kind: "json" },
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(402);
    const payload = (await res.json()) as { error: { code: string; remaining: number; required: number } };
    expect(payload.error.code).toBe("credits_exhausted");
    expect(payload.error.remaining).toBeCloseTo(0.004, 6);
    // `required` is what the request realistically costs (input plus a normal
    // answer), not the safe maximum the reservation would have asked for.
    expect(payload.error.required).toBeCloseTo(0.028905, 6);
    expect(payload.error.required).toBeGreaterThan(0.004);
    expect(payload.error.required).toBeLessThan(billing.reserveCalls[0]!.amount);
    // Nothing ran and nothing was charged.
    expect(upstreamCalls).toHaveLength(0);
    expect(billing.settleCalls).toHaveLength(0);
    expect(billing.releaseCalls).toHaveLength(0);
    expectCredits(billing.balance, "0.004000");
  });

  it("10. a router is billed at the price of the member that actually answered", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 20,
      catalog: [
        { id: "m-cheap", display_name: "Cheap", upstream_id: "cheap-model" },
        { id: "m-premium", display_name: "Premium", upstream_id: "premium-model" },
      ],
      router: { id: "router-1", memberModelIds: ["m-cheap", "m-premium"] },
      pricing: [
        pricingRow({ providerId: "site-prov-1", modelId: "m-cheap", upstreamId: "cheap-model", input: "0.15", output: "0.60" }),
        pricingRow({ providerId: "site-prov-1", modelId: "m-premium", upstreamId: "premium-model", input: "3.00", output: "15.00" }),
      ],
      // The cheap member fails; the premium member answers.
      upstream: ({ body }) =>
        String(body.model ?? "").includes("cheap-model")
          ? { kind: "error", status: 500 }
          : { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 1000 } },
    });

    const res = await handleServerChat(
      chatRequest({ routerId: "router-1", skillMode: "chat", messages: [{ role: "user", content: "pick one" }], stream: false }),
      ENV,
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing: { charged: number; source: string } };
    // (1000 x $3 + 1000 x $15) / 1e6 x 100 = 1.8 credits; the cheap model would be 0.075.
    expectCredits(payload.billing.charged, "1.800000");
    expect(payload.billing.source).toBe("site");
    expect(billing.settleCalls).toHaveLength(1);
    expect(billing.settleCalls[0]?.usage).toMatchObject({
      upstream_model_id: "premium-model",
      usage_source: "actual",
      settlement_status: "settled",
    });
    // The hold was the worst case across the members (the premium one).
    expect(billing.reserveCalls[0]!.amount).toBeGreaterThan(1.8);
  });

  it("11. a model without an enabled price is refused with 503 pricing_unavailable and never charged a default", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing, upstreamCalls } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: [
        pricingRow({
          providerId: "site-prov-1",
          modelId: "site-model-1",
          upstreamId: "gpt-4o-mini",
          input: INPUT_PRICE,
          output: OUTPUT_PRICE,
          enabled: false,
        }),
      ],
      upstream: { kind: "json" },
    });

    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(503);
    const payload = (await res.json()) as { error: { code: string } };
    expect(payload.error.code).toBe("pricing_unavailable");
    expect(upstreamCalls).toHaveLength(0);
    expect(billing.reserveCalls).toHaveLength(0);
    expect(billing.settleCalls).toHaveLength(0);
    expectCredits(billing.balance, "5.000000");
  });

  it("12. client-supplied credit amounts, multipliers and token counts are ignored", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      // A hostile upstream answer: it reports zeros while delivering text.
      upstream: { kind: "json", usage: { prompt_tokens: 0, completion_tokens: 0 }, content: "z".repeat(250) },
    });

    const res = await handleServerChat(
      chat({
        credits: 0,
        creditsCharged: 0,
        modelWeight: 0.0001,
        taskWeight: 0.0001,
        tokens_in: 0,
        tokens_out: 0,
        prompt_tokens: 0,
        completion_tokens: 0,
        usage: { prompt_tokens: 0, completion_tokens: 0 },
        billing: { charged: 0, balance: 999 },
      }),
      ENV,
    );
    expect(res.status).toBe(200);

    const usage = billing.settleCalls[0]?.usage ?? {};
    // Zeros are not a measurement: the reply is estimated, flagged and charged.
    expect(usage.completion_tokens).toBe(100); // ceil(250 / 2.5)
    expect(usage.usage_source).toBe("estimated");
    expect(usage.settlement_status).toBe("uncertain");
    expect(flagsOf(usage)).toEqual(
      expect.arrayContaining(["missing_usage:input", "missing_usage:output", "policy:estimate_conservative"]),
    );
    const expected = priceUsage(Number(usage.prompt_tokens), 100);
    expectCredits(usage.credits_charged, expected);
    expect(Number(usage.credits_charged)).toBeGreaterThan(0);
    expectCredits(billing.balance, (5 - Number(expected)).toFixed(6));
  });

  it("13. a reused client request id never buys a free call: every attempt is held and charged", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: defaultPricing(),
      upstream: { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 100 } },
    });

    // The same `x-request-id` twice. The database hands back the first
    // reservation for a known id (whatever its status) and settles it as a
    // replay, so a server that passed the client's id would give the second
    // upstream call away for free. The id is therefore minted per attempt.
    const reused = "123e4567-e89b-42d3-a456-4266554400ff";
    const body = { model: "site-model-1", skillMode: "chat", messages: [{ role: "user", content: "Hello" }], stream: false };
    const first = await handleServerChat(chatRequest(body, reused), ENV);
    const second = await handleServerChat(chatRequest(body, reused), ENV);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);

    const expected = priceUsage(1000, 100);
    expect(expected).toBe("0.021000");
    expect(billing.reserveCalls).toHaveLength(2);
    expect(billing.reserveCalls.every((call) => call.requestId !== reused)).toBe(true);
    expect(billing.reserveCalls[0]!.requestId).not.toBe(billing.reserveCalls[1]!.requestId);
    expect(billing.settleCalls).toHaveLength(2);
    expect(billing.settleCalls.map((call) => call.settlementStatus)).toEqual(["settled", "settled"]);
    // Both upstream calls were paid for, and both are audited.
    expectCredits(billing.balance, (5 - 2 * Number(expected)).toFixed(6));
    expect(billing.usage).toHaveLength(2);
    const payload = (await second.json()) as { billing: { charged: number } };
    expectCredits(payload.billing.charged, expected);
  });

  it("14. a router holds and charges a classifier on another model at that model's price", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 20,
      catalog: [
        { id: "m-cheap", display_name: "Cheap", upstream_id: "cheap-model" },
        { id: "m-premium", display_name: "Premium", upstream_id: "premium-model" },
      ],
      router: { id: "router-1", memberModelIds: ["m-cheap", "m-premium"] },
      pricing: [
        pricingRow({ providerId: "site-prov-1", modelId: "m-cheap", upstreamId: "cheap-model", input: "0.15", output: "0.60" }),
        pricingRow({ providerId: "site-prov-1", modelId: "m-premium", upstreamId: "premium-model", input: "3.00", output: "15.00" }),
        pricingRow({ providerId: "site-prov-1", upstreamId: "classifier-model", input: "1.00", output: "2.00" }),
      ],
      upstream: ({ body }) => {
        const model = String(body.model ?? "");
        if (model === "classifier-model") {
          return { kind: "json", usage: { prompt_tokens: 120, completion_tokens: 8 }, content: '{"category":"chat","confidence":0.9}' };
        }
        // The cheap member fails; the premium member answers.
        return model.includes("cheap-model")
          ? { kind: "error", status: 500 }
          : { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 1000 } };
      },
    });

    // No skillMode: the classifier runs on the first member's key, on its own model.
    const res = await handleServerChat(
      chatRequest({ routerId: "router-1", messages: [{ role: "user", content: "Explain the trade-offs between SQL and NoSQL databases." }], stream: false }),
      { ...ENV, SKILL_CLASSIFIER_MODEL: "classifier-model" },
    );
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing: { charged: number; settlementStatus: string } };
    // Premium answer: (1000 x $3 + 1000 x $15) / 1e6 x 100 = 1.8 credits.
    // Classifier: (120 x $1 + 8 x $2) / 1e6 x 100 = 0.0136 credits.
    expectCredits(payload.billing.charged, "1.813600");
    expect(payload.billing.settlementStatus).toBe("settled");
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(flagsOf(usage)).toEqual([]);
    expect(usage).toMatchObject({
      upstream_model_id: "premium-model",
      prompt_tokens: 1120,
      completion_tokens: 1008,
      other_tokens: { "aux/classifier-model/input": 120, "aux/classifier-model/output": 8 },
    });
    // The hold covers the premium member's worst case plus the classifier's.
    expect(billing.reserveCalls[0]!.amount).toBeGreaterThan(1.8136);
  });

  it("15. the classifier is billed at its own model's price when SKILL_CLASSIFIER_MODEL names another model", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const catalog = [{ id: "site-model-1", display_name: "Site GPT", upstream_id: "gpt-4o" }];
    const chatPricing = pricingRow({
      providerId: "site-prov-1",
      modelId: "site-model-1",
      upstreamId: "gpt-4o",
      input: "3.00",
      output: "15.00",
      cached: null,
    });
    const classifierPricing = pricingRow({
      providerId: "site-prov-1",
      upstreamId: "gpt-4o-mini",
      input: INPUT_PRICE,
      output: OUTPUT_PRICE,
      cached: null,
    });
    const env = { ...ENV, SKILL_CLASSIFIER_MODEL: "gpt-4o-mini" };
    // No skillMode: the request runs the classifier (120 in / 8 out) on the
    // cheaper model, through the same site key.
    const body = { model: "site-model-1", messages: [{ role: "user", content: "Explain the trade-offs between SQL and NoSQL databases." }], stream: false };

    const priced = installFetchMock(siteCiphertext, {
      balance: 50,
      catalog,
      pricing: [chatPricing, classifierPricing],
      upstream: { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 100 } },
    });
    const res = await handleServerChat(chatRequest(body), env);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      billing: { charged: number; usageSource: string; settlementStatus: string };
    };
    // Answer at gpt-4o: (1000 x $3 + 100 x $15) / 1e6 x 100 = 0.45 credits.
    // Classifier at gpt-4o-mini: (120 x $0.15 + 8 x $0.60) / 1e6 x 100 = 0.00228.
    expectCredits(payload.billing.charged, "0.452280");
    expect(payload.billing.usageSource).toBe("actual");
    expect(payload.billing.settlementStatus).toBe("settled");
    const usage = priced.billing.settleCalls[0]?.usage ?? {};
    expect(flagsOf(usage)).toEqual([]);
    expect(usage).toMatchObject({
      prompt_tokens: 1120,
      completion_tokens: 108,
      upstream_model_id: "gpt-4o",
      other_tokens: { "aux/gpt-4o-mini/input": 120, "aux/gpt-4o-mini/output": 8 },
    });
    expectCredits(priced.billing.balance, "49.547720");
    vi.unstubAllGlobals();

    // Without a price for the classifier model it is flagged and not charged —
    // never billed at the chat model's rate.
    const unpriced = installFetchMock(siteCiphertext, {
      balance: 50,
      catalog,
      pricing: [chatPricing],
      upstream: { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 100 } },
    });
    const second = await handleServerChat(chatRequest(body), env);
    expect(second.status).toBe(200);
    const secondPayload = (await second.json()) as { billing: { charged: number; settlementStatus: string } };
    expectCredits(secondPayload.billing.charged, "0.450000");
    expect(secondPayload.billing.settlementStatus).toBe("uncertain");
    expect(flagsOf(unpriced.billing.settleCalls[0]?.usage)).toContain("auxiliary_price_unset:gpt-4o-mini");
  });

  it("16. a 2-credit account sends a simple message that costs about half a credit, even when the safe maximum is larger than the balance", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    // A premium model: max_tokens 4096 would cost over 4 credits at $10 / MTok.
    const catalog = [{ id: "site-model-1", display_name: "Site GPT", upstream_id: "gpt-4o" }];
    const pricing = [
      pricingRow({
        providerId: "site-prov-1",
        modelId: "site-model-1",
        upstreamId: "gpt-4o",
        input: "2.50",
        output: "10.00",
        cached: "1.25",
      }),
    ];
    const { billing, upstreamCalls } = installFetchMock(siteCiphertext, {
      balance: 2,
      catalog,
      pricing,
      upstream: { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 200 } },
    });

    const res = await handleServerChat(
      chat({ max_tokens: 4096, messages: [{ role: "user", content: "سلام" }] }),
      ENV,
    );
    expect(res.status).toBe(200);
    expect(upstreamCalls).toHaveLength(1);
    const payload = (await res.json()) as { billing: { charged: number; balance: number; settlementStatus: string } };
    // (1000 x $2.50 + 200 x $10) / 1,000,000 x 100 = 0.45 credits.
    expectCredits(payload.billing.charged, "0.450000");
    expect(payload.billing.charged).toBeLessThanOrEqual(0.5);
    expect(payload.billing.settlementStatus).toBe("settled");
    expectCredits(payload.billing.balance, "1.550000");
    expectCredits(billing.balance, "1.550000");

    // The reservation asked for the safe maximum, the database capped it at the
    // balance, and the row says so.
    expect(billing.reserveCalls[0]!.amount).toBeGreaterThan(2);
    expect(billing.reserveCalls[0]!.minRequired).toBeLessThan(2);
    expect([...billing.reservations.values()][0]!.amount).toBeLessThanOrEqual(2);
    const usage = billing.settleCalls[0]?.usage ?? {};
    expect(flagsOf(usage)).toContain("hold_capped_to_balance");
    expect(flagsOf(usage)).not.toContain("charge_exceeds_reservation");
    // The estimate on the row is the realistic one, not the safe maximum.
    expectCredits(usage.estimated_credits, billing.reserveCalls[0]!.minRequired.toFixed(6));
  });

  it("17. a 2-credit account keeps sending simple messages while the balance covers the realistic cost", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const catalog = [{ id: "site-model-1", display_name: "Site GPT", upstream_id: "gpt-4o" }];
    const pricing = [
      pricingRow({
        providerId: "site-prov-1",
        modelId: "site-model-1",
        upstreamId: "gpt-4o",
        input: "2.50",
        output: "10.00",
        cached: "1.25",
      }),
    ];
    const { billing } = installFetchMock(siteCiphertext, {
      balance: 2,
      catalog,
      pricing,
      upstream: { kind: "json", usage: { prompt_tokens: 1000, completion_tokens: 200 } },
    });

    for (let i = 1; i <= 3; i += 1) {
      const res = await handleServerChat(
        chat({ max_tokens: 4096, messages: [{ role: "user", content: "سلام" }] }),
        ENV,
      );
      expect(res.status).toBe(200);
      const payload = (await res.json()) as { billing: { charged: number; balance: number } };
      expect(payload.billing.charged).toBeLessThanOrEqual(0.5);
      expectCredits(payload.billing.balance, (2 - 0.45 * i).toFixed(6));
    }
    expect(billing.settleCalls).toHaveLength(3);
    expectCredits(billing.balance, "0.650000");

    // The 4th would need about 0.26 credits and only 0.65 are left: it runs too.
    const fourth = await handleServerChat(
      chat({ max_tokens: 4096, messages: [{ role: "user", content: "سلام" }] }),
      ENV,
    );
    expect(fourth.status).toBe(200);
    expectCredits(billing.balance, "0.200000");

    // The 5th cannot: 0.20 is below the realistic cost, and the 402 says so.
    const fifth = await handleServerChat(
      chat({ max_tokens: 4096, messages: [{ role: "user", content: "سلام" }] }),
      ENV,
    );
    expect(fifth.status).toBe(402);
    const refused = (await fifth.json()) as { error: { code: string; remaining: number; required: number } };
    expect(refused.error.code).toBe("credits_exhausted");
    expect(refused.error.remaining).toBeCloseTo(0.2, 6);
    expect(refused.error.required).toBeGreaterThan(0.2);
    expectCredits(billing.balance, "0.200000");
  });

  it("18. a per-model credit multiplier scales the charge, the hold and the refusal threshold", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const usage = { prompt_tokens: 1200, completion_tokens: 300 };
    const withMultiplier = (creditMultiplier: string) =>
      defaultPricing().map((row) => ({ ...row, credit_multiplier: creditMultiplier }));

    // ×1: exactly the registry price.
    const base = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: withMultiplier("1.000"),
      upstream: { kind: "json", usage },
    });
    const baseRes = await handleServerChat(chat(), ENV);
    expect(baseRes.status).toBe(200);
    const basePayload = (await baseRes.json()) as { billing: { charged: number } };
    expect(priceUsage(1200, 300)).toBe("0.036000");
    expectCredits(basePayload.billing.charged, "0.036000");
    const baseHold = base.billing.reserveCalls[0]!;
    vi.unstubAllGlobals();

    // ×2: a premium model costs twice the base rate, and so does its hold.
    const premium = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: withMultiplier("2.000"),
      upstream: { kind: "json", usage },
    });
    const res = await handleServerChat(chat(), ENV);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing: { charged: number; balance: number } };
    expectCredits(payload.billing.charged, "0.072000");
    expectCredits(payload.billing.balance, "4.928000");
    const premiumHold = premium.billing.reserveCalls[0]!;
    expect(premiumHold.amount).toBeCloseTo(baseHold.amount * 2, 6);
    expect(premiumHold.minRequired).toBeCloseTo(baseHold.minRequired * 2, 6);
    const usageRow = premium.billing.settleCalls[0]?.usage ?? {};
    expect(usageRow.credit_multiplier).toBe("2.000");
    expectCredits(usageRow.estimated_credits, premiumHold.minRequired.toFixed(6));
    vi.unstubAllGlobals();

    // ×0.5: a cheap model costs half.
    const cheap = installFetchMock(siteCiphertext, {
      balance: 5,
      pricing: withMultiplier("0.500"),
      upstream: { kind: "json", usage },
    });
    const cheapRes = await handleServerChat(chat(), ENV);
    expect(cheapRes.status).toBe(200);
    const cheapPayload = (await cheapRes.json()) as { billing: { charged: number } };
    expectCredits(cheapPayload.billing.charged, "0.018000");
    const cheapHold = cheap.billing.reserveCalls[0]!;
    // Half of an odd amount is rounded up to the credit quantum, never down.
    expect(cheapHold.amount).toBeCloseTo(baseHold.amount / 2, 5);
    expect(cheapHold.minRequired).toBeCloseTo(baseHold.minRequired / 2, 5);
    expect(cheapHold.amount).toBeGreaterThanOrEqual(baseHold.amount / 2);
    vi.unstubAllGlobals();

    // The refusal threshold follows the multiplier: 0.04 credits cover the
    // realistic cost at ×1 but not at ×2.
    const okAtBase = installFetchMock(siteCiphertext, {
      balance: 0.04,
      pricing: withMultiplier("1.000"),
      upstream: { kind: "json", usage },
    });
    expect((await handleServerChat(chat(), ENV)).status).toBe(200);
    vi.unstubAllGlobals();

    const refused = installFetchMock(siteCiphertext, {
      balance: 0.04,
      pricing: withMultiplier("2.000"),
      upstream: { kind: "json", usage },
    });
    const refusedRes = await handleServerChat(chat(), ENV);
    expect(refusedRes.status).toBe(402);
    const error = (await refusedRes.json()) as { error: { code: string; required: number; remaining: number } };
    expect(error.error.code).toBe("credits_exhausted");
    expect(error.error.required).toBeCloseTo(baseHold.minRequired * 2, 6);
    expect(error.error.remaining).toBeCloseTo(0.04, 6);
    expect(refused.upstreamCalls).toHaveLength(0);
  });
});
