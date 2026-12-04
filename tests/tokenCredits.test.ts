// Comprehensive Vitest suite for the credit system:
//   - Dynamic token billing (0018): every charge is the provider's reported
//     usage at the answering model's configured price; missing usage follows an
//     explicit policy and is flagged; no fixed per-request charge exists.
//   - Atomic reservation under concurrent requests (no overspend)
//   - Mid-stream interruption (never assumed free: settled from the documented
//     estimate and marked uncertain)
//   - One-time 5-credit signup grant (`reason = 'signup_grant'`, idempotent across logins)
//   - Migration SQL invariants (tables, RLS, FOR UPDATE, unique user_id)
//
// The "token credit formula" block below covers the pre-0018 helpers, which
// remain in `credits.ts` for the legacy path and for existing history.

import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveAuth } from "../functions/api/_lib/auth";
import {
  calculateTokenCredits,
  DEFAULT_MAX_CREDITS_PER_REQUEST,
  DEFAULT_INPUT_RATE,
  DEFAULT_OUTPUT_RATE,
  DEFAULT_MIN_CREDITS_PER_REQUEST,
  calculateCreditBreakdown,
  capReservationToBalance,
  formatCreditDisplay,
  formatCreditNumber,
  normalizeModelMultiplier,
  DEFAULT_SIGNUP_CREDITS,
  estimateReservationCredits,
  estimateTokensFromLength,
  extractCreditPolicy,
  hasImagesInMessages,
  resolveModelWeight,
  resolveTaskWeight,
  roundCredits,
} from "../functions/api/_lib/credits";
import { encryptSecret } from "../functions/api/_lib/crypto";
import { flushBackground } from "../functions/api/_lib/background";
import { Decimal } from "../functions/api/_lib/decimal";
import { handleServerChat, validateChatRequest, type ChatEnv } from "../functions/api/_lib/serverChat";
import { policyRow, pricingRow, type PricingRowOptions } from "./helpers/billing";

const MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const ENV: ChatEnv = {
  SUPABASE_URL: "https://credits-test.supabase.co",
  SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
  MASTER_ENCRYPTION_KEY: MASTER_KEY,
};

let ipSeq = 1;
function makeChatRequest(body: unknown, token = "jwt-user-1"): Request {
  ipSeq += 1;
  return new Request("https://app.example.com/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "cf-connecting-ip": `203.0.113.${(ipSeq % 240) + 1}`,
    },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ---------------------------------------------------------------------------
// In-memory atomic Supabase credit store matching 0007_token_credits.sql RPCs
// ---------------------------------------------------------------------------
interface LedgerEntry {
  id: string;
  user_id: string;
  delta: number;
  reason: string;
  model_id: string | null;
  tokens_in: number;
  tokens_out: number;
}

interface ReservationRow {
  id: string;
  user_id: string;
  amount: number;
  status: "reserved" | "committed" | "released" | "uncertain";
  settled_amount?: number;
}

/** Mirrors the 6-decimal credit precision of migration 0018. */
const round6 = (value: number): number => Math.round(value * 1_000_000) / 1_000_000;

/** USD per million tokens of the default pricing row in these tests. */
const INPUT_PRICE = "0.15";
const OUTPUT_PRICE = "0.6";
const CACHED_PRICE = "0.03";

/** Credits for a usage figure at the default prices and 100 credits per USD. */
function priceUsage(input: number, output: number, cached = 0): string {
  const cost = Decimal.from(input)
    .mul(Decimal.from(INPUT_PRICE))
    .add(Decimal.from(cached).mul(Decimal.from(CACHED_PRICE)))
    .add(Decimal.from(output).mul(Decimal.from(OUTPUT_PRICE)))
    .div(Decimal.from(1_000_000));
  return cost.mul(Decimal.from(100)).round(6, "half_up").toFixed(6);
}

class MockCreditDb {
  profiles = new Map<string, { id: string; email: string; display_name: string; role: string; status: string; credits: number; daily_token_limit: null; monthly_token_limit: null; created_at: string; last_seen_at: string }>();
  userCredits = new Map<string, { user_id: string; balance: number; updated_at: string }>();
  ledger: LedgerEntry[] = [];
  reservations = new Map<string, ReservationRow>();
  /** Usage rows received through `settle_credit_reservation` / `usage_events`. */
  usage: Record<string, unknown>[] = [];
  settings = {
    id: true,
    signup_open: true,
    default_signup_credits: DEFAULT_SIGNUP_CREDITS,
    min_credits_per_request: DEFAULT_MIN_CREDITS_PER_REQUEST,
    max_credits_per_request: DEFAULT_MAX_CREDITS_PER_REQUEST,
    default_daily_token_limit: null as number | null,
    default_monthly_token_limit: null as number | null,
    updated_at: "2026-01-01T00:00:00.000Z",
  };
  private idCounter = 0;

  ensureUserCredits(userId: string, signupCredits = this.settings.default_signup_credits) {
    const existing = this.userCredits.get(userId);
    if (existing) {
      return { balance: existing.balance, granted: false };
    }
    const grant = round6(Math.max(0, signupCredits));
    this.userCredits.set(userId, { user_id: userId, balance: grant, updated_at: new Date().toISOString() });
    this.ledger.push({
      id: `led-${++this.idCounter}`,
      user_id: userId,
      delta: grant,
      reason: "signup_grant",
      model_id: null,
      tokens_in: 0,
      tokens_out: 0,
    });
    const prof = this.profiles.get(userId);
    if (prof) prof.credits = grant;
    return { balance: grant, granted: true };
  }

  reserve(userId: string, amount: number, minRequired: number) {
    const row = this.userCredits.get(userId);
    if (!row) {
      return { ok: false, reservation_id: null, reserved_amount: 0, available_balance: 0, balance: 0 };
    }
    let activeReserved = 0;
    for (const r of this.reservations.values()) {
      if (r.user_id === userId && r.status === "reserved") activeReserved += r.amount;
    }
    const available = round6(Math.max(0, row.balance - activeReserved));
    const safeMin = round6(Math.max(0, minRequired));
    const safeReq = round6(Math.max(safeMin, amount));
    if (available < safeMin) {
      return {
        ok: false,
        reservation_id: null,
        reserved_amount: 0,
        available_balance: available,
        balance: row.balance,
      };
    }
    const hold = round6(Math.min(safeReq, available));
    const resId = `res-${++this.idCounter}`;
    this.reservations.set(resId, { id: resId, user_id: userId, amount: hold, status: "reserved" });
    return {
      ok: true,
      reservation_id: resId,
      reserved_amount: hold,
      available_balance: round6(Math.max(0, available - hold)),
      balance: row.balance,
    };
  }

  /**
   * `settle_credit_reservation` (0018): charges the exact amount (bounded by
   * the balance, never by the hold), finalizes the reservation and answers a
   * replay with the amount it already charged.
   */
  settle(
    reservationId: string,
    actualAmount: number,
    reason: string,
    modelId: string | null,
    tokensIn: number,
    tokensOut: number,
    settlementStatus: string,
    usage: Record<string, unknown> | null,
  ) {
    const res = this.reservations.get(reservationId);
    if (!res) return { charged: 0, balance: 0, settlement_status: "missing", replayed: false };
    const uc = this.userCredits.get(res.user_id);
    if (!uc) return { charged: 0, balance: 0, settlement_status: "missing", replayed: false };
    if (res.status !== "reserved") {
      return {
        charged: res.settled_amount ?? 0,
        balance: uc.balance,
        settlement_status: res.status === "committed" ? "settled" : res.status,
        replayed: true,
      };
    }
    const charge = round6(Math.min(uc.balance, Math.max(0, actualAmount)));
    if (charge > 0) {
      uc.balance = round6(Math.max(0, uc.balance - charge));
      uc.updated_at = new Date().toISOString();
      const prof = this.profiles.get(res.user_id);
      if (prof) prof.credits = uc.balance;
      res.status = settlementStatus === "uncertain" ? "uncertain" : "committed";
      res.settled_amount = charge;
      this.ledger.push({
        id: `led-${++this.idCounter}`,
        user_id: res.user_id,
        delta: -charge,
        reason,
        model_id: modelId,
        tokens_in: Math.max(0, Math.floor(tokensIn)),
        tokens_out: Math.max(0, Math.floor(tokensOut)),
      });
    } else {
      res.status = "released";
      res.settled_amount = 0;
    }
    if (usage) this.usage.push(usage);
    return {
      charged: charge,
      balance: uc.balance,
      settlement_status: charge > 0 ? settlementStatus : "released",
      replayed: false,
    };
  }

  commit(
    reservationId: string,
    actualAmount: number,
    reason: string,
    modelId: string | null,
    tokensIn: number,
    tokensOut: number,
  ) {
    const res = this.reservations.get(reservationId);
    if (!res) return { charged: 0, balance: 0 };
    const uc = this.userCredits.get(res.user_id);
    if (!uc) return { charged: 0, balance: 0 };
    if (res.status !== "reserved") return { charged: 0, balance: uc.balance };
    // Settle to the ACTUAL amount: the hold is only an estimate, so a reply that
    // overshoots it must still be billed (capped by the balance, migration 0016).
    const charge = roundCredits(Math.min(uc.balance, Math.max(0, actualAmount)));
    if (charge > 0) {
      uc.balance = roundCredits(Math.max(0, uc.balance - charge));
      uc.updated_at = new Date().toISOString();
      const prof = this.profiles.get(res.user_id);
      if (prof) prof.credits = uc.balance;
      res.status = "committed";
      this.ledger.push({
        id: `led-${++this.idCounter}`,
        user_id: res.user_id,
        delta: -charge,
        reason,
        model_id: modelId,
        tokens_in: Math.max(0, Math.floor(tokensIn)),
        tokens_out: Math.max(0, Math.floor(tokensOut)),
      });
    } else {
      res.status = "released";
    }
    return { charged: charge, balance: uc.balance };
  }

  release(reservationId: string) {
    const res = this.reservations.get(reservationId);
    if (!res) return 0;
    if (res.status === "reserved") res.status = "released";
    return this.userCredits.get(res.user_id)?.balance ?? 0;
  }
}

interface MockCatalogModel {
  id: string;
  display_name: string;
  upstream_id: string;
  model_weight: number;
  site_paid?: boolean;
  pricing?: string;
  context_window?: number;
  capabilities?: string[];
}

function installCreditFetchMock(opts: {
  db: MockCreditDb;
  siteCiphertext: string;
  modelWeight?: number;
  catalogModels?: MockCatalogModel[];
  /** Pricing rows; defaults to one row per catalog model at the test prices. */
  pricing?: PricingRowOptions[];
  policies?: Record<string, unknown>[];
  router?: { id: string; ownerUserId: string | null; memberModelIds: string[] };
  upstreamHandler: (url: string, init?: RequestInit) => Promise<Response> | Response;
  userId?: string;
  userEmail?: string;
}) {
  const userId = opts.userId ?? "user-1";
  const userEmail = opts.userEmail ?? "user1@example.com";
  let upstreamCount = 0;

  const defaultPricing: PricingRowOptions[] = opts.pricing ?? [
    ...(opts.catalogModels ?? []).map((model) => ({
      providerId: "site-prov-1",
      modelId: model.id,
      upstreamId: model.upstream_id,
      input: INPUT_PRICE,
      output: OUTPUT_PRICE,
      cached: CACHED_PRICE,
    })),
    ...(opts.catalogModels
      ? []
      : [
          {
            providerId: "site-prov-1",
            modelId: "site-model-1",
            upstreamId: "gpt-4o-mini",
            input: INPUT_PRICE,
            output: OUTPUT_PRICE,
            cached: CACHED_PRICE,
          },
        ]),
  ];

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.startsWith(`${ENV.SUPABASE_URL}/auth/v1/user`)) {
      return new Response(
        JSON.stringify({ id: userId, email: userEmail, user_metadata: { full_name: "Test User" } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.startsWith(`${ENV.SUPABASE_URL}/rest/v1/`)) {
      const restPath = url.slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
      const method = (init?.method ?? "GET").toUpperCase();

      if (restPath.startsWith("profiles")) {
        if (method === "POST") {
          const rows = JSON.parse(String(init?.body ?? "[]")) as Array<Record<string, unknown>>;
          const row = rows[0];
          const id = String(row?.id ?? userId);
          if (opts.db.profiles.has(id)) {
            // Simulate ON CONFLICT DO NOTHING with Prefer: resolution=ignore-duplicates
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          const created = {
            id,
            email: String(row?.email ?? userEmail),
            display_name: String(row?.display_name ?? "Test User"),
            role: String(row?.role ?? "user"),
            status: "active",
            credits: typeof row?.credits === "number" ? row.credits : opts.db.settings.default_signup_credits,
            daily_token_limit: null,
            monthly_token_limit: null,
            created_at: new Date().toISOString(),
            last_seen_at: new Date().toISOString(),
          };
          opts.db.profiles.set(id, created);
          return new Response(JSON.stringify([created]), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          });
        }
        const existing = opts.db.profiles.get(userId);
        return new Response(JSON.stringify(existing ? [existing] : []), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("app_settings?")) {
        return new Response(JSON.stringify([opts.db.settings]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/ensure_user_credits")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_user: string; p_signup_credits?: number };
        const result = opts.db.ensureUserCredits(body.p_user, body.p_signup_credits);
        return new Response(JSON.stringify([result]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("model_pricing?")) {
        return new Response(JSON.stringify(defaultPricing.map((row) => pricingRow(row))), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("provider_billing_policies?")) {
        return new Response(JSON.stringify(opts.policies ?? []), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/reserve_user_credits")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_user: string;
          p_amount: string | number;
          p_min_required: string | number;
        };
        const result = opts.db.reserve(body.p_user, Number(body.p_amount), Number(body.p_min_required));
        return new Response(JSON.stringify([result]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/settle_credit_reservation")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_reservation_id: string;
          p_actual_amount: string | number;
          p_reason: string;
          p_model_id: string | null;
          p_tokens_in: number;
          p_tokens_out: number;
          p_settlement_status: string;
          p_usage?: Record<string, unknown> | null;
        };
        const result = opts.db.settle(
          body.p_reservation_id,
          Number(body.p_actual_amount),
          body.p_reason,
          body.p_model_id,
          body.p_tokens_in,
          body.p_tokens_out,
          body.p_settlement_status,
          body.p_usage && Object.keys(body.p_usage).length > 0 ? body.p_usage : null,
        );
        return new Response(JSON.stringify([result]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/release_credit_reservation")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_reservation_id: string };
        const balance = opts.db.release(body.p_reservation_id);
        return new Response(JSON.stringify(balance), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("rpc/user_usage_totals")) {
        return new Response(JSON.stringify([{ input_tokens: 0, output_tokens: 0 }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (restPath.startsWith("usage_events")) {
        const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
        opts.db.usage.push(...rows);
        return new Response("", { status: 201 });
      }

      if (restPath.startsWith("catalog_models?")) {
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
        if (opts.catalogModels) {
          const rows = opts.catalogModels.map((m) => ({
            id: m.id,
            display_name: m.display_name,
            upstream_id: m.upstream_id,
            capabilities: m.capabilities ?? ["text"],
            site_paid: m.site_paid ?? false,
            pricing: m.pricing ?? "free",
            upstream_verified: true,
            enabled: true,
            context_window: m.context_window ?? 128000,
            model_weight: m.model_weight,
            providers: providerRow,
          }));
          return new Response(JSON.stringify(rows), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify([
            {
              id: "site-model-1",
              display_name: "Site Base Model",
              upstream_id: "gpt-4o-mini",
              capabilities: ["text"],
              site_paid: false,
              model_weight: opts.modelWeight ?? 1.0,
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
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("routers?")) {
        if (!opts.router) {
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify([
            {
              id: opts.router.id,
              owner_user_id: opts.router.ownerUserId,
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
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("router_members?")) {
        const members = opts.router?.memberModelIds ?? [];
        return new Response(
          JSON.stringify(
            members.map((modelId, index) => ({
              id: `member-${index + 1}`,
              router_id: opts.router?.id ?? "router-1",
              catalog_model_id: modelId,
              user_model_id: null,
              position: index,
              enabled: true,
            })),
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (restPath.startsWith("provider_keys?")) {
        return new Response(
          JSON.stringify([
            {
              id: "site-key-1",
              provider_id: "site-prov-1",
              ciphertext: opts.siteCiphertext,
              label: "Primary",
              enabled: true,
              cooldown_until: null,
              fail_count: 0,
              last_error: null,
              created_at: "2026-01-01T00:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    upstreamCount += 1;
    return await opts.upstreamHandler(url, init);
  });

  vi.stubGlobal("fetch", mockFetch);
  return {
    get upstreamCount() {
      return upstreamCount;
    },
  };
}

// ===========================================================================
// 1. Formula tests
// ===========================================================================
describe("token credit formula", () => {
  it("charges a few hundredths for a short chat message (old code charged the 3-credit cap)", () => {
    // A one-liner with a normal chat history: ~3k input, ~90 output.
    const shortChat = calculateTokenCredits({
      tokensIn: 3000,
      tokensOut: 90,
      modelWeight: 1,
      taskWeight: resolveTaskWeight("chat"),
    });
    // 3000/1000*0.01 + 90/1000*0.2 = 0.03 + 0.018 = 0.048
    expect(shortChat).toBe(0.048);
    expect(shortChat).toBeLessThan(0.06);

    // Tiny prompt, tiny answer.
    const tiny = calculateTokenCredits({ tokensIn: 120, tokensOut: 80, taskWeight: 1 });
    expect(tiny).toBe(0.0172);
  });

  it("scales with output tokens instead of jumping in 0.5 steps", () => {
    const longChat = calculateTokenCredits({ tokensIn: 500, tokensOut: 1100, modelWeight: 1, taskWeight: 1 });
    // 500/1000*0.01 + 1100/1000*0.2 = 0.005 + 0.22 = 0.225 (not 2.0)
    expect(longChat).toBe(0.225);
    // Monotonic: more tokens never costs less.
    const more = calculateTokenCredits({ tokensIn: 500, tokensOut: 2200, modelWeight: 1, taskWeight: 1 });
    expect(more).toBeGreaterThan(longChat);
  });

  it("hits the calibration targets: hello ≈ 0.05, login form ≤ 1, small edit ≈ 0.5", () => {
    const hello = calculateTokenCredits({ tokensIn: 3000, tokensOut: 90, taskWeight: resolveTaskWeight("chat") });
    expect(hello).toBeCloseTo(0.05, 2);

    const loginForm = calculateTokenCredits({
      tokensIn: 5000,
      tokensOut: 3000,
      taskWeight: resolveTaskWeight("website"),
    });
    expect(loginForm).toBeLessThanOrEqual(1);
    expect(loginForm).toBeGreaterThan(0.8);

    const smallEdit = calculateTokenCredits({
      tokensIn: 6000,
      tokensOut: 1500,
      taskWeight: resolveTaskWeight("website"),
    });
    expect(smallEdit).toBeCloseTo(0.5, 1);

    // 5 credits therefore cover a login form + several edits + a few messages.
    const ordinarySession = hello + loginForm + smallEdit + hello + hello;
    expect(ordinarySession).toBeLessThan(5);
  });

  it("applies skill-derived task weights and the model multiplier", () => {
    expect(resolveTaskWeight("chat")).toBe(1.0);
    expect(resolveTaskWeight("website")).toBe(1.5);
    expect(resolveTaskWeight("game")).toBe(1.5);
    expect(resolveTaskWeight("deep_thinking")).toBe(1.5);
    expect(resolveTaskWeight("vision")).toBe(1.2);
    expect(resolveTaskWeight("image_analysis")).toBe(1.2);
    expect(resolveTaskWeight("chat", { hasImages: true })).toBe(1.2);
    expect(resolveTaskWeight("other")).toBe(1.0);

    const base = { tokensIn: 3000, tokensOut: 400, taskWeight: 1 };
    const x1 = calculateTokenCredits({ ...base, modelWeight: 1 });
    const x03 = calculateTokenCredits({ ...base, modelWeight: 0.3 });
    const x3 = calculateTokenCredits({ ...base, modelWeight: 3 });
    expect(x03).toBeLessThan(x1);
    expect(x3).toBeGreaterThan(x1);
    // Multiplier is linear on the raw cost.
    expect(x3 / x1).toBeCloseTo(3, 1);
    expect(x03 / x1).toBeCloseTo(0.3, 1);

    // Task weight multiplies too: website (1.5) costs 1.5x the same chat tokens.
    const chatCost = calculateTokenCredits({ ...base, taskWeight: 1 });
    const siteCost = calculateTokenCredits({ ...base, taskWeight: resolveTaskWeight("website") });
    expect(siteCost / chatCost).toBeCloseTo(1.5, 1);
  });

  it("clamps the model multiplier into [0.05, 20]", () => {
    expect(resolveModelWeight(0)).toBe(1); // invalid -> default
    expect(resolveModelWeight(null)).toBe(1);
    expect(resolveModelWeight(0.001)).toBe(0.05);
    expect(resolveModelWeight(1000)).toBe(20);
    expect(normalizeModelMultiplier(-2)).toBeNull();
    expect(normalizeModelMultiplier("abc")).toBeNull();
    expect(normalizeModelMultiplier("2.5")).toBe(2.5);
  });

  it("bills cached prompt tokens at 10% of the input rate", () => {
    const allFresh = calculateTokenCredits({ tokensIn: 3000, tokensOut: 200, taskWeight: 1 });
    const mostlyCached = calculateTokenCredits({
      tokensIn: 3000,
      tokensCached: 2000,
      tokensOut: 200,
      taskWeight: 1,
    });
    expect(mostlyCached).toBeLessThan(allFresh);
    // 1000 fresh at full rate + 2000 cached at 10% + 200 output.
    const expected =
      (1000 / 1000) * DEFAULT_INPUT_RATE +
      (2000 / 1000) * DEFAULT_INPUT_RATE * 0.1 +
      (200 / 1000) * DEFAULT_OUTPUT_RATE;
    expect(mostlyCached).toBeCloseTo(expected, 4);
    // Cached tokens are carved out of tokensIn, never billed twice.
    const breakdown = calculateCreditBreakdown({ tokensIn: 3000, tokensCached: 2000, tokensOut: 200 });
    expect(breakdown.tokensIn).toBe(1000);
    expect(breakdown.tokensCached).toBe(2000);
  });

  it("respects adjustable rates and min/max caps from app_settings", () => {
    const policy = extractCreditPolicy({
      default_signup_credits: 5,
      min_credits_per_request: 0.01,
      max_credits_per_request: 2,
      credit_input_rate: 0.01,
      credit_output_rate: 0.2,
    });
    expect(policy).toMatchObject({ minCreditsPerRequest: 0.01, maxCreditsPerRequest: 2, inputRate: 0.01, outputRate: 0.2 });

    // A huge build is capped at maxCreditsPerRequest, not at 3.
    const capped = calculateTokenCredits({
      tokensIn: 20000,
      tokensOut: 12000,
      taskWeight: 1.5,
      policy,
    });
    expect(capped).toBe(2);

    // Nothing is free unless it produced no tokens at all.
    expect(calculateTokenCredits({ tokensIn: 10, tokensOut: 1, policy })).toBe(0.01);
    expect(calculateTokenCredits({ tokensIn: 0, tokensOut: 0, policy })).toBe(0);

    // Rates are configurable (a 5x output price raises the same request 5x).
    const expensive = extractCreditPolicy({ credit_output_rate: 1 });
    expect(calculateTokenCredits({ tokensIn: 0, tokensOut: 1000, policy: expensive })).toBe(1);
  });

  it("keeps 4-decimal precision and formats for display", () => {
    expect(roundCredits(0.123456)).toBe(0.1235);
    expect(formatCreditNumber(3)).toBe("3");
    expect(formatCreditNumber(0.048)).toBe("0.048");
    expect(formatCreditDisplay(0.1234)).toBe("0.12");
    expect(formatCreditDisplay(0.004)).toBe("<0.01");
    expect(formatCreditDisplay(0)).toBe("0");
  });

  it("holds a realistic amount, not the per-request cap, and never more than the balance", () => {
    const helloHold = estimateReservationCredits({ promptTokens: 120, maxTokens: 4096 });
    const chatHold = estimateReservationCredits({ promptTokens: 3000, maxTokens: 4096 });
    // Well below the old 3-credit hold, and bounded by the per-request cap.
    expect(helloHold).toBeLessThan(0.5);
    expect(chatHold).toBeLessThan(0.6);
    expect(chatHold).toBeGreaterThanOrEqual(helloHold);

    // The hold is capped at what the user has.
    expect(capReservationToBalance(chatHold, 0.2)).toBe(0.2);
    expect(capReservationToBalance(chatHold, 5)).toBe(chatHold);
    expect(capReservationToBalance(chatHold, 0)).toBe(0);
  });

  it("estimates tokens by dividing text length by 4 when provider usage is absent", () => {
    expect(estimateTokensFromLength("")).toBe(0);
    expect(estimateTokensFromLength("abcd")).toBe(1);
    expect(estimateTokensFromLength("x".repeat(401))).toBe(101);
  });

  it("detects multimodal image messages and strips client-spoofed credit fields", () => {
    expect(
      hasImagesInMessages([
        { role: "user", content: [{ type: "text", text: "Describe" }, { type: "image_url", image_url: { url: "https://example.com/a.png" } }] },
      ]),
    ).toBe(true);
    expect(hasImagesInMessages([{ role: "user", content: "Just text" }])).toBe(false);

    const validated = validateChatRequest({
      model: "site-model-1",
      messages: [{ role: "user", content: "hi" }],
      credits: 0,
      modelWeight: 0.01,
      taskWeight: 0.01,
    });
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect("credits" in validated.body).toBe(false);
      expect("modelWeight" in validated.body).toBe(false);
      expect("taskWeight" in validated.body).toBe(false);
    }
  });
});

// ===========================================================================
// 2. One-time 5-credit signup grant
// ===========================================================================
describe("one-time 5-credit signup grant", () => {
  it("grants exactly 5 credits once after first login with reason = 'signup_grant' and never resets on later logins", async () => {
    const db = new MockCreditDb();
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-test-secret");
    installCreditFetchMock({
      db,
      siteCiphertext,
      userId: "new-google-user",
      userEmail: "newuser@gmail.com",
      upstreamHandler: () => new Response("{}", { status: 200 }),
    });

    // Two concurrent first-login requests race against resolveAuth
    const [ctx1, ctx2] = await Promise.all([
      resolveAuth(makeChatRequest({}, "jwt-google-1"), ENV),
      resolveAuth(makeChatRequest({}, "jwt-google-1"), ENV),
    ]);

    expect(ctx1?.profile.credits).toBe(5);
    expect(ctx2?.profile.credits).toBe(5);
    const grants = db.ledger.filter((e) => e.user_id === "new-google-user" && e.reason === "signup_grant");
    expect(grants).toHaveLength(1);
    expect(grants[0]?.delta).toBe(5);

    // Spend 1.5 credits, then sign in again — balance must remain 3.5 (never reset to 5)
    const r = db.reserve("new-google-user", 3, 0.5);
    expect(r.ok).toBe(true);
    db.commit(r.reservation_id!, 1.5, "chat_usage", "site-model-1", 400, 900);
    expect(db.userCredits.get("new-google-user")?.balance).toBe(3.5);

    const ctxLater = await resolveAuth(makeChatRequest({}, "jwt-google-1"), ENV);
    expect(ctxLater?.profile.credits).toBe(3.5);
    expect(db.ledger.filter((e) => e.reason === "signup_grant")).toHaveLength(1);
  });
});

// ===========================================================================
// 3. Atomic reservations under concurrent requests
// ===========================================================================
describe("atomic credit reservations under concurrent requests", () => {
  it("prevents concurrent requests from spending beyond available balance and rejects excess with 402 credits_exhausted", async () => {
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    // Each request asks max_tokens=800 with a 400-character prompt.
    const chatBody = {
      model: "site-model-1",
      skillMode: "chat",
      max_tokens: 800,
      messages: [{ role: "user", content: "x".repeat(400) }],
      stream: false,
    };
    const answer = () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "A".repeat(3200) }, finish_reason: "stop" }],
          usage: { prompt_tokens: 200, completion_tokens: 800 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );

    // Measure the safe-max hold this request needs (conservative input estimate
    // + the full max_tokens at the model's price) on a funded account.
    const probe = new MockCreditDb();
    seedProfile(probe, 10);
    installCreditFetchMock({ db: probe, siteCiphertext, upstreamHandler: answer });
    await handleServerChat(makeChatRequest(chatBody), ENV);
    const hold = [...probe.reservations.values()][0]?.amount ?? 0;
    expect(hold).toBeGreaterThan(0);

    // And the realistic cost the unreserved balance must cover: a nearly empty
    // account is refused and told that amount.
    const poor = new MockCreditDb();
    seedProfile(poor, 0.001);
    installCreditFetchMock({ db: poor, siteCiphertext, upstreamHandler: answer });
    const poorRes = await handleServerChat(makeChatRequest(chatBody), ENV);
    expect(poorRes.status).toBe(402);
    const required = ((await poorRes.json()) as { error: { required: number } }).error.required;
    expect(required).toBeGreaterThan(0.001);
    expect(required).toBeLessThan(hold);

    // Fresh ledger: two full holds and a capped one fit; a fourth cannot.
    const db = new MockCreditDb();
    const startingBalance = round6(hold * 2.5);
    seedProfile(db, startingBalance);

    // Hold upstream responses open until both accepted requests are in flight so
    // reservations definitely overlap concurrently.
    let releaseUpstream!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseUpstream = resolve;
    });

    const spy = installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: async () => {
        await gate;
        return answer();
      },
    });

    // With 5 concurrent requests, 3 may reserve and run (the third holds what is
    // left, which still covers its realistic cost); 2 must fail 402.
    const pending = Array.from({ length: 5 }, () => handleServerChat(makeChatRequest(chatBody), ENV));

    // Wait a brief tick for all 5 concurrent handlers to hit reserve_user_credits
    await new Promise((r) => setTimeout(r, 30));
    releaseUpstream();

    const responses = await Promise.all(pending);
    const okResponses = responses.filter((r) => r.status === 200);
    const exhaustedResponses = responses.filter((r) => r.status === 402);

    expect(okResponses).toHaveLength(3);
    expect(exhaustedResponses).toHaveLength(2);
    expect(spy.upstreamCount).toBe(3);

    // The holds together never exceeded the balance.
    const totalHeld = [...db.reservations.values()].reduce((sum, r) => sum + r.amount, 0);
    expect(totalHeld).toBeLessThanOrEqual(startingBalance + 1e-9);

    // Every accepted request settles to its actual charge (200 in / 800 out),
    // except that no request can be charged more than the balance still has:
    // the third hold was capped below that charge, so the total is bounded by
    // the starting balance and the balance never goes negative.
    const perRequest = Number(priceUsage(200, 800));
    const chatUsage = db.ledger.filter((e) => e.reason === "chat_usage");
    expect(chatUsage).toHaveLength(3);
    for (const entry of chatUsage) {
      expect(-entry.delta).toBeLessThanOrEqual(perRequest + 1e-9);
      expect(-entry.delta).toBeGreaterThan(0);
    }
    const charged = -chatUsage.reduce((a, e) => a + e.delta, 0);
    expect(charged).toBeCloseTo(Math.min(startingBalance, perRequest * 3), 6);
    const leftover = db.userCredits.get("user-1")?.balance ?? -1;
    expect(leftover).toBeGreaterThanOrEqual(0);
    expect(leftover).toBeLessThan(hold);
    expect(charged).toBeCloseTo(startingBalance - leftover, 6);

    // Verify 402 payload includes credits_exhausted code and remaining count
    const errPayload = (await exhaustedResponses[0]!.json()) as {
      error: { code: string; remaining: number; required?: number; message: string };
    };
    expect(errPayload.error.code).toBe("credits_exhausted");
    // The 402 reports the real available balance and what the request needs.
    expect(errPayload.error.remaining).toBeLessThan(required);
    expect(errPayload.error.required).toBeCloseTo(required, 6);
    // The balance is reserved by the running requests, not spent.
    expect(errPayload.error.message).toMatch(/still running/i);

    // All reservations must be finalized (none stuck in "reserved")
    const stuck = [...db.reservations.values()].filter((r) => r.status === "reserved");
    expect(stuck).toHaveLength(0);
  });

  it("releases the full reservation when upstream fails (0 credits charged)", async () => {
    const db = new MockCreditDb();
    db.ensureUserCredits("user-1", 5.0);
    db.profiles.set("user-1", {
      id: "user-1",
      email: "user1@example.com",
      display_name: "User 1",
      role: "user",
      status: "active",
      credits: 5.0,
      daily_token_limit: null,
      monthly_token_limit: null,
      created_at: "2026-01-01T00:00:00.000Z",
      last_seen_at: new Date().toISOString(),
    });
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () => new Response("upstream down", { status: 503 }),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "Hello" }],
        stream: false,
      }),
      ENV,
    );

    expect(res.status).toBe(503);
    await flushBackground();
    expect(db.userCredits.get("user-1")?.balance).toBe(5.0);
    const allRes = [...db.reservations.values()];
    expect(allRes).toHaveLength(1);
    expect(allRes[0]?.status).toBe("released");
    expect(db.ledger.filter((e) => e.reason === "chat_usage")).toHaveLength(0);
    // The failed attempt is still audited, with nothing charged.
    expect(db.usage.at(-1)).toMatchObject({
      status: "error",
      credits_charged: "0.000000",
      usage_source: "none",
      settlement_status: "released",
    });
  });
});

// ===========================================================================
// 4. Mid-stream interruption
// ===========================================================================
describe("mid-stream interruption accounting", () => {
  it("settles the documented estimate when the client aborts mid-stream (never a silent zero)", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);

    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const encoder = new TextEncoder();

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () => {
        // Produce one 400-char chunk (~160 output tokens at 2.5 chars/token),
        // then pause until cancelled.
        let chunkSent = false;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (!chunkSent) {
              chunkSent = true;
              const event = `data: ${JSON.stringify({ choices: [{ delta: { content: "x".repeat(400) } }] })}\n\n`;
              controller.enqueue(encoder.encode(event));
            }
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      },
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "website",
        max_tokens: 4096,
        messages: [{ role: "user", content: "Build a landing page" }],
        stream: true,
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    // While the stream is open the safe-max hold is reserved.
    const activeRes = [...db.reservations.values()][0];
    expect(activeRes?.amount).toBeGreaterThan(0);
    expect(activeRes?.status).toBe("reserved");

    // Read the first chunk, then cancel mid-stream (Stop button).
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel("user_stopped");
    // Flush the async settlement callback.
    await new Promise((r) => setTimeout(r, 20));

    // The provider consumed the prompt and produced 400 characters before the
    // abort, so the request is settled from the conservative estimate and
    // flagged — never assumed free, never recorded as actual usage.
    const entry = db.ledger.find((e) => e.reason === "chat_usage");
    expect(entry).toBeTruthy();
    expect(entry?.tokens_out).toBe(160);
    expect(Number(entry?.tokens_in)).toBeGreaterThan(0);
    expect(entry?.delta).toBeCloseTo(-Number(priceUsage(Number(entry?.tokens_in), 160)), 6);
    expect(activeRes?.status).toBe("uncertain");
    expect(db.userCredits.get("user-1")?.balance).toBeCloseTo(5 + Number(entry?.delta), 6);
    const usage = db.usage.at(-1) ?? {};
    expect(usage).toMatchObject({
      status: "interrupted",
      usage_source: "estimated",
      settlement_status: "uncertain",
    });
    expect(usage.billing_flags).toEqual(
      expect.arrayContaining(["interrupted", "missing_usage:input", "missing_usage:output", "policy:estimate_conservative"]),
    );
    expect(db.ledger.find((e) => e.reason === "chat_stream_partial")).toBeUndefined();
  });

  it("uses the conservative chars-per-token estimate when a provider omits usage", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            // No `usage` field returned by upstream!
            choices: [{ message: { content: "A".repeat(4800) }, finish_reason: "stop" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "Write an essay" }],
        stream: false,
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    // ceil(4800 / 2.5) = 1920 output tokens, plus the estimated input.
    const entry = db.ledger.find((e) => e.reason === "chat_usage");
    expect(entry?.tokens_out).toBe(1920);
    const expected = Number(priceUsage(Number(entry?.tokens_in), 1920));
    expect(res.headers.get("X-Credits-Charged")).toBe(expected.toFixed(6).replace(/0+$/, "").replace(/\.$/, ""));
    expect(res.headers.get("X-Billing-Usage-Source")).toBe("estimated");
    expect(res.headers.get("X-Billing-Settlement")).toBe("uncertain");
    expect(entry?.delta).toBeCloseTo(-expected, 6);
    expect(res.headers.get("X-Credits-Remaining")).toBe((5 - expected).toFixed(6).replace(/0+$/, "").replace(/\.$/, ""));
  });
});

// ===========================================================================
// 5. SQL Migration invariants (0007_token_credits.sql)
// ===========================================================================
describe("0007_token_credits.sql migration invariants", () => {
  it("defines required tables, RLS policies, unique signup grant, and FOR UPDATE atomic reservation", () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), "supabase/migrations/0007_token_credits.sql"),
      "utf8",
    ).toLowerCase();

    expect(sql).toContain("create table if not exists public.user_credits");
    expect(sql).toContain("user_id uuid primary key");
    expect(sql).toContain("create table if not exists public.credit_ledger");
    expect(sql).toContain("create table if not exists public.credit_reservations");
    expect(sql).toContain("status text not null default 'reserved' check (status in ('reserved', 'committed', 'released'))");
    expect(sql).toContain("add column if not exists model_weight");
    expect(sql).toContain("add column if not exists min_credits_per_request");
    expect(sql).toContain("add column if not exists max_credits_per_request");

    // RLS: read own for user_credits & credit_ledger; revoke all writes from authenticated/anon
    expect(sql).toContain("alter table public.user_credits enable row level security");
    expect(sql).toContain("alter table public.credit_ledger enable row level security");
    expect(sql).toContain("alter table public.credit_reservations enable row level security");
    expect(sql).toContain("revoke all on public.user_credits from public, anon, authenticated");
    expect(sql).toContain("revoke all on public.credit_ledger from public, anon, authenticated");
    expect(sql).toContain("revoke all on public.credit_reservations from public, anon, authenticated");
    expect(sql).toContain("grant select on public.user_credits to authenticated");
    expect(sql).toContain("grant select on public.credit_ledger to authenticated");

    // Atomic locking & idempotent one-time signup grant
    expect(sql).toContain("for update");
    expect(sql).toContain("on conflict (user_id) do nothing");
    expect(sql).toContain("'signup_grant'");
    expect(sql).toContain("grant execute on function public.reserve_user_credits");
    expect(sql).toContain("to service_role");
  });
});

// ===========================================================================
// 6. Billing contract: cached tokens, multipliers, router, server trust
// ===========================================================================
function seedProfile(db: MockCreditDb, credits: number) {
  db.ensureUserCredits("user-1", credits);
  db.profiles.set("user-1", {
    id: "user-1",
    email: "user1@example.com",
    display_name: "User 1",
    role: "user",
    status: "active",
    credits,
    daily_token_limit: null,
    monthly_token_limit: null,
    created_at: "2026-01-01T00:00:00.000Z",
    last_seen_at: new Date().toISOString(),
  });
}

describe("billing contract", () => {
  it("bills cached prompt tokens at the cached price and reports the charge in the JSON body", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 3000,
              completion_tokens: 200,
              prompt_tokens_details: { cached_tokens: 2000 },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "Summarize the thread" }],
        stream: false,
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      billing?: { charged: number; balance: number; source: string; usageSource: string; settlementStatus: string };
    };
    // 1000 fresh input + 2000 cached at the cached price + 200 output.
    const expected = Number(priceUsage(1000, 200, 2000));
    expect(expected).toBeCloseTo(0.033, 6);
    expect(payload.billing?.charged).toBeCloseTo(expected, 6);
    expect(payload.billing?.balance).toBeCloseTo(5 - expected, 6);
    expect(payload.billing?.source).toBe("site");
    expect(payload.billing?.usageSource).toBe("actual");
    expect(payload.billing?.settlementStatus).toBe("settled");
    expect(res.headers.get("X-Credits-Charged")).toBe("0.033");
    expect(res.headers.get("X-Credits-Remaining")).toBe("4.967");
    const usage = db.usage.at(-1) ?? {};
    expect(usage).toMatchObject({
      prompt_tokens: 3000,
      completion_tokens: 200,
      cached_tokens: 2000,
      cost_usd: "0.000330000000",
      credits_charged: "0.033000",
      credits_per_usd: "100.000000",
      margin_percent: "0.000",
      usage_source: "actual",
      settlement_status: "settled",
    });
  });

  it("emits a terminal SSE billing frame for streaming replies", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const encoder = new TextEncoder();

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () => {
        const frames = [
          JSON.stringify({ choices: [{ delta: { content: "hello" } }] }),
          JSON.stringify({
            choices: [{ delta: {}, finish_reason: "stop" }],
            usage: { prompt_tokens: 100, completion_tokens: 50 },
          }),
          "[DONE]",
        ];
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const frame of frames) {
              controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
            }
            controller.close();
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      },
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
      ENV,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("event: billing");
    const match = text.match(/event: billing\ndata: (.+)\n/);
    expect(match).toBeTruthy();
    const frame = JSON.parse(match![1]!) as {
      billing: { charged: number; balance: number; source: string; usageSource: string; settlementStatus: string };
    };
    // 100 in / 50 out at $0.15 / $0.60 per million, 100 credits per USD.
    const expected = Number(priceUsage(100, 50));
    expect(expected).toBeCloseTo(0.0045, 6);
    expect(frame.billing.charged).toBeCloseTo(expected, 6);
    expect(frame.billing.balance).toBeCloseTo(5 - expected, 6);
    expect(frame.billing.source).toBe("site");
    expect(frame.billing.usageSource).toBe("actual");
    expect(frame.billing.settlementStatus).toBe("settled");
  });

  it("bills the price of the model that actually answered, not the router default", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 20.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    // First member is the cheap model, the answer comes from the premium one.
    installCreditFetchMock({
      db,
      siteCiphertext,
      router: { id: "router-1", ownerUserId: null, memberModelIds: ["m-cheap", "m-premium"] },
      catalogModels: [
        { id: "m-cheap", display_name: "Cheap", upstream_id: "cheap-model", model_weight: 1 },
        { id: "m-premium", display_name: "Premium", upstream_id: "premium-model", model_weight: 3 },
      ],
      pricing: [
        { providerId: "site-prov-1", modelId: "m-cheap", upstreamId: "cheap-model", input: "0.15", output: "0.60" },
        { providerId: "site-prov-1", modelId: "m-premium", upstreamId: "premium-model", input: "3.00", output: "15.00" },
      ],
      upstreamHandler: (_url, init) =>
        String(init?.body ?? "").includes("cheap-model")
          ? new Response(JSON.stringify({ error: { message: "boom" } }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            })
          : new Response(
              JSON.stringify({
                choices: [{ message: { content: "answer" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 1000, completion_tokens: 1000 },
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        routerId: "router-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "pick one" }],
        stream: false,
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing?: { charged: number; source: string } };
    const cheap = Number(priceUsage(1000, 1000));
    const premium = Number(
      Decimal.from(1000)
        .mul(Decimal.from("3"))
        .add(Decimal.from(1000).mul(Decimal.from("15")))
        .div(Decimal.from(1_000_000))
        .mul(Decimal.from(100))
        .round(6, "half_up")
        .toFixed(6),
    );
    expect(payload.billing?.source).toBe("site");
    // The premium model's own price (input 20x, output 25x the cheap model),
    // because it is the model that answered.
    expect(premium).toBeCloseTo(1.8, 6);
    expect(cheap).toBeCloseTo(0.075, 6);
    expect(payload.billing!.charged).toBeCloseTo(premium, 6);
    expect(payload.billing!.charged).toBeGreaterThan(cheap * 20);
    expect(payload.billing!.charged).not.toBeCloseTo(cheap, 4);
    expect(db.usage.at(-1)).toMatchObject({ upstream_model_id: "premium-model", usage_source: "actual" });
  });

  it("never deducts credits for a router backed by the user's own providers", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      router: { id: "router-byok", ownerUserId: "user-1", memberModelIds: [] },
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "byok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 1000, completion_tokens: 1000 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        routerId: "router-byok",
        skillMode: "chat",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      }),
      ENV,
    );

    // No members -> the router has nothing billable, and crucially no credits were touched.
    expect(res.status).toBe(503);
    const reservations = [...db.reservations.values()];
    expect(reservations).toHaveLength(0);
    expect(db.userCredits.get("user-1")?.balance).toBe(5.0);
    expect(db.ledger.filter((e) => e.reason === "chat_usage")).toHaveLength(0);
  });

  it("ignores client-supplied credit amounts, multipliers and token counts", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 0, completion_tokens: 0 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "hi" }],
        // Hostile client payload: these must never influence billing.
        credits: 0,
        charged: 0,
        modelWeight: 0.05,
        modelMultiplier: 0.05,
        model_weight: 0.05,
        tokens_in: 0,
        tokens_out: 0,
        usage: { prompt_tokens: 0, completion_tokens: 0 },
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing?: { charged: number; usageSource: string; settlementStatus: string } };
    const entry = db.ledger.find((e) => e.reason === "chat_usage");
    expect(entry).toBeTruthy();
    // A provider that reports 0/0 while answering is not believed: the server
    // estimate is billed and flagged, never the client's claim and never 0.
    expect(entry?.tokens_out).toBe(1);
    expect(Number(entry?.tokens_in)).toBeGreaterThan(0);
    const expected = Number(priceUsage(Number(entry?.tokens_in), 1));
    expect(payload.billing!.charged).toBeCloseTo(expected, 6);
    expect(payload.billing!.charged).toBeGreaterThan(0);
    expect(payload.billing!.usageSource).toBe("estimated");
    expect(payload.billing!.settlementStatus).toBe("uncertain");
    expect(entry?.delta).toBeCloseTo(-expected, 6);
  });

  it("charges for the input an upstream consumed when its stream dies immediately", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 5.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () => {
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new Error("upstream died"));
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      },
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
      ENV,
    );
    if (res.body) {
      await res.text().catch(() => "");
    }
    await new Promise((r) => setTimeout(r, 20));

    // The upstream answered (HTTP 200) and then died: the prompt was consumed,
    // so the input estimate is charged and the settlement is flagged uncertain.
    const entry = db.ledger.find((e) => e.reason === "chat_usage");
    expect(entry).toBeTruthy();
    expect(entry?.tokens_out).toBe(0);
    expect(Number(entry?.tokens_in)).toBeGreaterThan(0);
    expect(entry?.delta).toBeCloseTo(-Number(priceUsage(Number(entry?.tokens_in), 0)), 6);
    const reservation = [...db.reservations.values()][0];
    expect(reservation?.status).toBe("uncertain");
    expect(db.usage.at(-1)).toMatchObject({ status: "interrupted", usage_source: "estimated", settlement_status: "uncertain" });
  });
});

// ===========================================================================
// 7. Live regression: a nearly-empty balance must still be able to chat
// ===========================================================================
describe("low-balance regression (production bug: 2 credits could not send)", () => {
  // The deployed formula used to hold ~3 credits per request, so a user with
  // 2.00 credits (5 for signup - 3 for one "سلام") got 402 on every message and
  // could never spend the rest. Regression: balance 2.00, short message, the
  // request must succeed and charge the real amount.
  it("lets a 2.00-credit account send a short message and charges the real cost", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 2.0);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            // The live "سلام" came back with ~4.7k prompt tokens (system prompt +
            // history) and ~193 completion tokens.
            choices: [{ message: { content: "سلام! چطور می‌توانم کمک کنم؟" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 4704, completion_tokens: 193 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        max_tokens: 4096,
        messages: [{ role: "user", content: "سلام" }],
        stream: false,
      }),
      ENV,
    );

    // The old code answered 402 credits_exhausted here.
    expect(res.status).toBe(200);

    // (4704 x $0.15 + 193 x $0.60) / 1,000,000 x 100 credits = 0.08214
    const charge = Number(priceUsage(4704, 193));
    expect(charge).toBeCloseTo(0.08214, 6);
    expect(charge).toBeLessThan(0.3);

    const payload = (await res.json()) as { billing?: { charged: number; balance: number } };
    expect(payload.billing?.charged).toBeCloseTo(charge, 6);
    expect(payload.billing?.balance).toBeCloseTo(2 - charge, 6);
    expect(db.userCredits.get("user-1")?.balance).toBeCloseTo(2 - charge, 6);
    // And the balance is still usable: a second message goes through too.
    expect(payload.billing!.balance).toBeGreaterThan(1);
  });

  it("lets a 0.30 balance send a short message and charges the real cost", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 0.3);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");

    installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 3000, completion_tokens: 60 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        max_tokens: 4096,
        messages: [{ role: "user", content: "سلام" }],
        stream: false,
      }),
      ENV,
    );

    expect(res.status).toBe(200);
    const payload = (await res.json()) as { billing?: { charged: number; balance: number } };
    const charge = Number(priceUsage(3000, 60));
    expect(charge).toBeCloseTo(0.0486, 6);
    expect(payload.billing!.charged).toBeCloseTo(charge, 6);
    expect(payload.billing!.balance).toBeCloseTo(0.3 - charge, 6);
    // No reservation is left dangling in the "reserved" state.
    const stuck = [...db.reservations.values()].filter((r) => r.status === "reserved");
    expect(stuck).toHaveLength(0);
  });

  it("returns 402 when the balance cannot cover the request's hold", async () => {
    const db = new MockCreditDb();
    seedProfile(db, 0.004);
    const siteCiphertext = await encryptSecret(MASTER_KEY, "sk-site-secret");
    const spy = installCreditFetchMock({
      db,
      siteCiphertext,
      upstreamHandler: () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });

    const res = await handleServerChat(
      makeChatRequest({
        model: "site-model-1",
        skillMode: "chat",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      }),
      ENV,
    );
    expect(res.status).toBe(402);
    expect(spy.upstreamCount).toBe(0);
    expect(db.userCredits.get("user-1")?.balance).toBe(0.004);
    const payload = (await res.json()) as { error: { code: string; remaining: number; required?: number } };
    expect(payload.error.code).toBe("credits_exhausted");
    expect(payload.error.remaining).toBeCloseTo(0.004, 6);
    // The refusal states what the request realistically costs.
    expect(payload.error.required).toBeGreaterThan(0.004);
    expect([...db.reservations.values()]).toHaveLength(0);
  });
});
