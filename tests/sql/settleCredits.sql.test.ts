/**
 * Dynamic token billing on real PostgreSQL (migration 0018).
 *
 * `settle_credit_reservation()` is the only path that turns a hold into a
 * charge, so these tests assert what the unit suite cannot see: one
 * transaction for charge + ledger + usage row, 6-decimal precision, a charge
 * bounded by the balance and not by the hold, idempotent replays, and the
 * privileges of the registry tables.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  asRole,
  balance,
  connect,
  createUser,
  denied,
  profileCredits,
  reservationStatus,
  reserve,
  sqlEnabled,
} from "./helpers";

interface SettleResult {
  charged: number;
  balance: number;
  settlementStatus: string;
  replayed: boolean;
}

async function settle(
  client: pg.Client,
  reservationId: string,
  amount: number | string,
  options: {
    reason?: string;
    modelId?: string | null;
    tokensIn?: number;
    tokensOut?: number;
    settlementStatus?: string;
    requestId?: string | null;
    usage?: Record<string, unknown>;
  } = {},
): Promise<SettleResult> {
  const res = await client.query(
    "select * from public.settle_credit_reservation($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)",
    [
      reservationId,
      amount,
      options.reason ?? "chat_usage",
      options.modelId ?? null,
      options.tokensIn ?? 0,
      options.tokensOut ?? 0,
      options.settlementStatus ?? "settled",
      options.requestId ?? null,
      JSON.stringify(options.usage ?? {}),
    ],
  );
  const row = res.rows[0] as Record<string, unknown>;
  return {
    charged: Number(row.charged),
    balance: Number(row.balance),
    settlementStatus: String(row.settlement_status),
    replayed: Boolean(row.replayed),
  };
}

const USAGE = (extra: Record<string, unknown> = {}) => ({
  provider_name: "Harnex",
  model_name: "GPT-4o mini",
  upstream_model_id: "gpt-4o-mini",
  prompt_tokens: 1200,
  completion_tokens: 300,
  cached_tokens: 2000,
  status: "ok",
  latency_ms: 850,
  billing_source: "site",
  cost_usd: "0.000382800000",
  estimated_cost_usd: "0.000382800000",
  estimated_credits: "0.038280",
  credits_per_usd: "100.000000",
  margin_percent: "0.000",
  price_adjustment_percent: "0.000",
  usage_source: "actual",
  billing_flags: [],
  ...extra,
});

describe.skipIf(!sqlEnabled)("0018: settle_credit_reservation", () => {
  let c: pg.Client;
  beforeAll(async () => {
    c = await connect();
  });
  afterAll(async () => {
    await c.end();
  });

  it("charges the exact amount at 6 decimals and writes ledger + usage row in one transaction", async () => {
    const user = await createUser(c, "settle");
    const requestId = randomUUID();
    const held = await reserve(c, user, 0.5, requestId, 0.5);
    expect(held).toMatchObject({ ok: true, reserved: 0.5, available: 4.5, balance: 5 });

    const result = await settle(c, held.reservationId!, "0.0382804", {
      tokensIn: 1200,
      tokensOut: 300,
      requestId,
      usage: USAGE(),
    });
    // Rounded to the 6-decimal credit precision, never to the hold.
    expect(result).toEqual({ charged: 0.03828, balance: 4.96172, settlementStatus: "settled", replayed: false });
    expect(await balance(c, user)).toBe(4.96172);
    expect(await profileCredits(c, user)).toBe(4.96172);
    expect(await reservationStatus(c, held.reservationId!)).toBe("committed");

    const ledger = await c.query<{
      delta: string;
      reason: string;
      tokens_in: number;
      tokens_out: number;
      cost_usd: string | null;
      usage_source: string | null;
      settlement_status: string | null;
      reservation_id: string | null;
    }>(
      "select delta, reason, tokens_in, tokens_out, cost_usd, usage_source, settlement_status, reservation_id from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    expect(ledger.rows).toEqual([
      {
        delta: "-0.038280",
        reason: "chat_usage",
        tokens_in: 1200,
        tokens_out: 300,
        cost_usd: "0.000382800000",
        usage_source: "actual",
        settlement_status: "settled",
        reservation_id: held.reservationId,
      },
    ]);

    const usage = await c.query<Record<string, unknown>>(
      "select request_id, reservation_id, upstream_model_id, prompt_tokens, completion_tokens, cached_tokens, credits_charged, cost_usd, estimated_credits, credits_per_usd, usage_source, settlement_status, billing_flags from public.usage_events where request_id = $1",
      [requestId],
    );
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toEqual({
      request_id: requestId,
      reservation_id: held.reservationId,
      upstream_model_id: "gpt-4o-mini",
      prompt_tokens: 1200,
      completion_tokens: 300,
      cached_tokens: 2000,
      credits_charged: "0.038280",
      cost_usd: "0.000382800000",
      estimated_credits: "0.038280",
      credits_per_usd: "100.000000",
      usage_source: "actual",
      settlement_status: "settled",
      billing_flags: [],
    });

    const reservation = await c.query<{ settled_amount: string }>(
      "select settled_amount from public.credit_reservations where id = $1",
      [held.reservationId],
    );
    expect(reservation.rows[0]!.settled_amount).toBe("0.038280");
  });

  it("bills a reply that cost more than its hold, bounded only by the balance", async () => {
    const user = await createUser(c, "overshoot");
    const held = await reserve(c, user, 0.01, null, 0.01);
    expect(held.reserved).toBe(0.01);

    const result = await settle(c, held.reservationId!, 0.25);
    expect(result).toEqual({ charged: 0.25, balance: 4.75, settlementStatus: "settled", replayed: false });

    // More than the account has: the charge stops at the balance.
    const second = await reserve(c, user, 0.01, null, 0.01);
    const capped = await settle(c, second.reservationId!, 10);
    expect(capped).toEqual({ charged: 4.75, balance: 0, settlementStatus: "settled", replayed: false });
    expect(await balance(c, user)).toBe(0);
    expect(await profileCredits(c, user)).toBe(0);
  });

  it("releases the hold and writes no charge when the amount is zero", async () => {
    const user = await createUser(c, "zero");
    const requestId = randomUUID();
    const held = await reserve(c, user, 0.5, requestId, 0.5);

    const result = await settle(c, held.reservationId!, 0, {
      requestId,
      usage: USAGE({ usage_source: "none", status: "error", cost_usd: "0", estimated_credits: "0" }),
    });
    expect(result).toEqual({ charged: 0, balance: 5, settlementStatus: "released", replayed: false });
    expect(await balance(c, user)).toBe(5);
    expect(await reservationStatus(c, held.reservationId!)).toBe("released");

    const ledger = await c.query<{ n: number }>(
      "select count(*)::int as n from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    expect(ledger.rows[0]!.n).toBe(0);
    // The attempt is still audited, with nothing charged.
    const usage = await c.query<{ credits_charged: string; settlement_status: string }>(
      "select credits_charged, settlement_status from public.usage_events where request_id = $1",
      [requestId],
    );
    expect(usage.rows).toEqual([{ credits_charged: "0.000000", settlement_status: "released" }]);
  });

  it("keeps an estimate-based charge as `uncertain` everywhere", async () => {
    const user = await createUser(c, "uncertain");
    const requestId = randomUUID();
    const held = await reserve(c, user, 0.5, requestId, 0.5);

    const result = await settle(c, held.reservationId!, "0.015600", {
      settlementStatus: "uncertain",
      requestId,
      usage: USAGE({
        prompt_tokens: 400,
        completion_tokens: 160,
        usage_source: "estimated",
        billing_flags: ["interrupted", "missing_usage:output", "policy:estimate_conservative"],
      }),
    });
    expect(result).toEqual({ charged: 0.0156, balance: 4.9844, settlementStatus: "uncertain", replayed: false });
    expect(await reservationStatus(c, held.reservationId!)).toBe("uncertain");

    const ledger = await c.query<{ settlement_status: string; usage_source: string }>(
      "select settlement_status, usage_source from public.credit_ledger where reservation_id = $1",
      [held.reservationId],
    );
    expect(ledger.rows).toEqual([{ settlement_status: "uncertain", usage_source: "estimated" }]);
    const usage = await c.query<{ settlement_status: string; billing_flags: unknown }>(
      "select settlement_status, billing_flags from public.usage_events where request_id = $1",
      [requestId],
    );
    expect(usage.rows[0]!.settlement_status).toBe("uncertain");
    expect(usage.rows[0]!.billing_flags).toEqual(["interrupted", "missing_usage:output", "policy:estimate_conservative"]);
  });

  it("answers a replay with the recorded charge and never charges or records twice", async () => {
    const user = await createUser(c, "replay");
    const requestId = randomUUID();
    const held = await reserve(c, user, 0.5, requestId, 0.5);

    const first = await settle(c, held.reservationId!, "0.027000", { requestId, usage: USAGE() });
    const second = await settle(c, held.reservationId!, "0.027000", { requestId, usage: USAGE() });
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ charged: 0.027, balance: 4.973, settlementStatus: "settled", replayed: true });
    expect(await balance(c, user)).toBe(4.973);

    const ledger = await c.query<{ n: number; total: string }>(
      "select count(*)::int as n, coalesce(sum(delta), 0)::text as total from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    expect(ledger.rows[0]).toEqual({ n: 1, total: "-0.027000" });
    const usage = await c.query<{ n: number }>(
      "select count(*)::int as n from public.usage_events where request_id = $1",
      [requestId],
    );
    expect(usage.rows[0]!.n).toBe(1);

    // A replay after an uncertain or released settlement reports that status.
    const uncertain = await reserve(c, user, 0.1, null, 0.1);
    await settle(c, uncertain.reservationId!, "0.01", { settlementStatus: "uncertain" });
    expect((await settle(c, uncertain.reservationId!, "0.01")).settlementStatus).toBe("uncertain");

    const released = await reserve(c, user, 0.1, null, 0.1);
    await settle(c, released.reservationId!, 0);
    const replayed = await settle(c, released.reservationId!, 0);
    expect(replayed).toMatchObject({ charged: 0, settlementStatus: "released", replayed: true });
  });

  it("hands a reused request id the finalized reservation (why the app never passes a client id)", async () => {
    const user = await createUser(c, "reuse");
    const requestId = randomUUID();
    const first = await reserve(c, user, 0.5, requestId, 0.5);
    await settle(c, first.reservationId!, "0.027000", { requestId, usage: USAGE() });

    // The same id again, with nothing left to hold: the RPC still answers
    // `ok` with the first reservation, and settling it is only a replay.
    await c.query("update public.user_credits set balance = 0 where user_id = $1", [user]);
    const again = await reserve(c, user, 0.5, requestId, 0.5);
    expect(again.ok).toBe(true);
    expect(again.reservationId).toBe(first.reservationId);
    const replay = await settle(c, again.reservationId!, "0.027000", { requestId, usage: USAGE() });
    expect(replay.replayed).toBe(true);
    expect(await balance(c, user)).toBe(0);

    // A caller that let the client choose the id would therefore give the
    // second upstream call away for free. The application mints a fresh id
    // for every attempt (functions/api/_lib/serverChat.ts).
    const fresh = await reserve(c, user, 0.5, randomUUID(), 0.5);
    expect(fresh.ok).toBe(false);
  });

  it("answers `missing` for an unknown reservation and ignores an invalid usage payload", async () => {
    const missing = await settle(c, randomUUID(), 0.5);
    expect(missing).toEqual({ charged: 0, balance: 0, settlementStatus: "missing", replayed: false });

    const user = await createUser(c, "bad-usage");
    const held = await reserve(c, user, 0.5, null, 0.5);
    // Malformed ids and numbers in the JSON payload must not abort the charge.
    const result = await settle(c, held.reservationId!, "0.01", {
      usage: USAGE({
        provider_id: "not-a-uuid",
        model_id: "123",
        prompt_tokens: "many",
        completion_tokens: -5,
        cost_usd: "abc",
        billing_flags: null,
      }),
    });
    expect(result).toMatchObject({ charged: 0.01, settlementStatus: "settled" });
  });

  it("serializes concurrent settlements of the same reservation into one charge", async () => {
    const user = await createUser(c, "race");
    const held = await reserve(c, user, 0.5, null, 0.5);
    const clients = await Promise.all(Array.from({ length: 5 }, () => connect()));
    try {
      const results = await Promise.all(
        clients.map((client) => settle(client, held.reservationId!, "0.02")),
      );
      expect(results.filter((r) => !r.replayed)).toHaveLength(1);
      expect(results.filter((r) => r.replayed)).toHaveLength(4);
      expect(results.every((r) => r.charged === 0.02)).toBe(true);
      expect(await balance(c, user)).toBe(4.98);
      const ledger = await c.query<{ n: number }>(
        "select count(*)::int as n from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
        [user],
      );
      expect(ledger.rows[0]!.n).toBe(1);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("holds at 6-decimal precision and requires the whole hold when asked", async () => {
    const user = await createUser(c, "precision");
    const held = await reserve(c, user, 0.1234567, null, 0.1234567);
    expect(held).toMatchObject({ ok: true, reserved: 0.123457, available: 4.876543, balance: 5 });

    // The application passes the hold as `p_min_required`: a hold that does not
    // fit is refused instead of being silently reduced.
    const tooBig = await reserve(c, user, 4.9, null, 4.9);
    expect(tooBig).toMatchObject({ ok: false, reserved: 0, available: 4.876543 });
    const partial = await reserve(c, user, 4.9, null, 0.01);
    expect(partial).toMatchObject({ ok: true, reserved: 4.876543, available: 0 });
  });

  it("a small balance is not locked out: the hold is capped at what is available and the real cost is charged", async () => {
    const user = await createUser(c, "capped");
    // 2 credits left (the signup grant is 5).
    await c.query("update public.user_credits set balance = 2 where user_id = $1", [user]);
    await c.query("update public.profiles set credits = 2 where id = $1", [user]);

    // The application asks for the safe maximum (4.1 credits: the full
    // max_tokens at the model's price) but only requires the realistic cost
    // (0.27). The hold is capped at the balance instead of refusing the request.
    const held = await reserve(c, user, 4.1, randomUUID(), 0.27);
    expect(held).toMatchObject({ ok: true, reserved: 2, available: 0, balance: 2 });

    // While the first request holds everything, a second one cannot start.
    const blocked = await reserve(c, user, 4.1, randomUUID(), 0.27);
    expect(blocked).toMatchObject({ ok: false, reserved: 0, available: 0, balance: 2 });

    // The real cost is charged and the rest of the hold is released.
    const settled = await settle(c, held.reservationId!, "0.45");
    expect(settled).toMatchObject({ charged: 0.45, balance: 1.55, replayed: false });
    expect(await balance(c, user)).toBe(1.55);
    expect(await profileCredits(c, user)).toBe(1.55);

    // Three more messages go through the same way: 1.55 -> 1.10 -> 0.65 -> 0.20.
    for (const [before, after] of [[1.55, 1.1], [1.1, 0.65], [0.65, 0.2]] as const) {
      const next = await reserve(c, user, 4.1, randomUUID(), 0.27);
      expect(next).toMatchObject({ ok: true, reserved: before, available: 0, balance: before });
      expect((await settle(c, next.reservationId!, "0.45")).charged).toBe(0.45);
      expect(await balance(c, user)).toBe(after);
    }

    // The fifth cannot: 0.20 is below the realistic cost, and the refusal
    // reports what is available and what the request needs.
    const poor = await reserve(c, user, 4.1, randomUUID(), 0.27);
    expect(poor).toMatchObject({ ok: false, reserved: 0, available: 0.2, balance: 0.2 });
  });
});

describe.skipIf(!sqlEnabled)("0019: per-model credit multiplier", () => {
  let c: pg.Client;
  let providerId: string;
  let pricingId: string;
  beforeAll(async () => {
    c = await connect();
    const provider = await c.query<{ id: string }>(
      "insert into public.providers (name, base_url, api_format) values ($1, $2, 'openai') returning id",
      [`sql-test-0019-${Date.now()}`, "https://upstream.example.com/v1"],
    );
    providerId = provider.rows[0]!.id;
    const pricing = await c.query<{ id: string }>(
      `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source)
       values ($1, 'gpt-4o-mini', 0.15, 0.6, 'provider_pricing_page') returning id`,
      [providerId],
    );
    pricingId = pricing.rows[0]!.id;
  });
  afterAll(async () => {
    await c.query("delete from public.providers where id = $1", [providerId]);
    await c.end();
  });

  it("defaults to 1 (exactly the price) and refuses a multiplier outside (0, 100]", async () => {
    const row = await c.query<{ credit_multiplier: string }>(
      "select credit_multiplier from public.model_pricing where id = $1",
      [pricingId],
    );
    expect(Number(row.rows[0]!.credit_multiplier)).toBe(1);

    for (const bad of [0, -1, 100.001, 1000]) {
      await expect(
        c.query("update public.model_pricing set credit_multiplier = $2 where id = $1", [pricingId, bad]),
      ).rejects.toThrow(/credit_multiplier|check/i);
    }

    // A premium model (×2) and a cheap one (×0.5) are ordinary values.
    for (const [value, stored] of [[2, 2], [0.5, 0.5]] as const) {
      const updated = await c.query<{ credit_multiplier: string }>(
        "update public.model_pricing set credit_multiplier = $2 where id = $1 returning credit_multiplier",
        [pricingId, value],
      );
      expect(Number(updated.rows[0]!.credit_multiplier)).toBe(stored);
    }
  });

  it("records the applied multiplier on the usage row of the settlement", async () => {
    const user = await createUser(c, "multiplier");
    const held = await reserve(c, user, 0.5, randomUUID(), 0.5);
    const settled = await settle(c, held.reservationId!, "0.072", {
      usage: {
        provider_id: providerId,
        pricing_id: pricingId,
        credit_multiplier: "2.000",
        cost_usd: "0.00036",
        usage_source: "actual",
      },
    });
    expect(settled).toMatchObject({ charged: 0.072, replayed: false });

    const row = await c.query<{ credit_multiplier: string | null; credits_charged: string }>(
      "select credit_multiplier, credits_charged from public.usage_events where reservation_id = $1",
      [held.reservationId],
    );
    expect(Number(row.rows[0]!.credit_multiplier)).toBe(2);
    expect(Number(row.rows[0]!.credits_charged)).toBe(0.072);

    // A payload without the field (an older build) still settles; the column stays NULL.
    const second = await reserve(c, user, 0.5, randomUUID(), 0.5);
    await settle(c, second.reservationId!, "0.036", { usage: { provider_id: providerId, pricing_id: pricingId } });
    const legacy = await c.query<{ credit_multiplier: string | null }>(
      "select credit_multiplier from public.usage_events where reservation_id = $1",
      [second.reservationId],
    );
    expect(legacy.rows[0]!.credit_multiplier).toBeNull();
  });
});

describe.skipIf(!sqlEnabled)("0018: pricing registry and policies", () => {
  let c: pg.Client;
  let providerId: string;
  beforeAll(async () => {
    c = await connect();
    const provider = await c.query<{ id: string }>(
      "insert into public.providers (name, base_url, api_format) values ($1, $2, 'openai') returning id",
      [`sql-test-${Date.now()}`, "https://upstream.example.com/v1"],
    );
    providerId = provider.rows[0]!.id;
  });
  afterAll(async () => {
    await c.query("delete from public.providers where id = $1", [providerId]);
    await c.end();
  });

  it("stores exact prices per (provider, upstream id) and refuses a duplicate or a negative price", async () => {
    const inserted = await c.query<{ id: string; input_price_per_mtok: string }>(
      `insert into public.model_pricing
         (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, cached_input_price_per_mtok, reasoning_price_per_mtok, pricing_source, last_verified_at)
       values ($1, 'gpt-4o-mini', 0.15, 0.6, 0.03, null, 'provider_pricing_page', now())
       returning id, input_price_per_mtok`,
      [providerId],
    );
    expect(inserted.rows[0]!.input_price_per_mtok).toBe("0.150000");

    await expect(
      c.query(
        `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source)
         values ($1, 'gpt-4o-mini', 1, 1, 'duplicate')`,
        [providerId],
      ),
    ).rejects.toThrow(/unique|duplicate/i);

    await expect(
      c.query(
        `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source)
         values ($1, 'negative', -1, 1, 'bad')`,
        [providerId],
      ),
    ).rejects.toThrow(/input_price_per_mtok|check/i);

    await expect(
      c.query(
        `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source, currency)
         values ($1, 'euro', 1, 1, 'bad', 'EUR')`,
        [providerId],
      ),
    ).rejects.toThrow(/currency|check/i);
  });

  it("constrains provider policies and defaults the conversion settings", async () => {
    const policy = await c.query<{ missing_usage_policy: string; price_adjustment_percent: string }>(
      `insert into public.provider_billing_policies (provider_id, missing_usage_policy, price_adjustment_percent)
       values ($1, 'release', 2.5)
       returning missing_usage_policy, price_adjustment_percent`,
      [providerId],
    );
    expect(policy.rows[0]).toEqual({ missing_usage_policy: "release", price_adjustment_percent: "2.500" });

    await expect(
      c.query(
        "insert into public.provider_billing_policies (provider_id, missing_usage_policy) values ($1, 'be_nice')",
        [providerId],
      ),
    ).rejects.toThrow(/missing_usage_policy|check/i);

    const settings = await c.query<Record<string, string>>(
      "select credits_per_usd, billing_margin_percent, billing_credit_quantum, billing_min_request_credits, billing_missing_usage_policy, billing_estimate_chars_per_token from public.app_settings limit 1",
    );
    expect(settings.rows[0]).toEqual({
      credits_per_usd: "100.000000",
      billing_margin_percent: "0.000",
      billing_credit_quantum: "0.000001",
      billing_min_request_credits: "0.000000",
      billing_missing_usage_policy: "estimate_conservative",
      billing_estimate_chars_per_token: "2.50",
    });
  });

  it("keeps the registry, the policies and the settlement RPC for the service role only", async () => {
    const user = await createUser(c, "privileges");
    const held = await reserve(c, user, 0.5, null, 0.5);

    for (const role of ["anon", "authenticated"] as const) {
      await asRole(c, role, role === "authenticated" ? user : null, async () => {
        expect(await denied(c, () => c.query("select * from public.model_pricing"))).toBe(true);
        expect(await denied(c, () => c.query("select * from public.provider_billing_policies"))).toBe(true);
        expect(await denied(c, () => c.query("select * from public.settle_credit_reservation($1, 0.01)", [held.reservationId]))).toBe(true);
        expect(await denied(c, () => c.query("select * from public.reserve_user_credits($1, 0.01, 0.01, null)", [user]))).toBe(true);
      });
    }
    // The service role (the API's own connection) is unaffected.
    const asService = await asRole(c, "service_role", null, async () => {
      const rows = await c.query<{ n: number }>("select count(*)::int as n from public.model_pricing");
      return rows.rows[0]!.n;
    });
    expect(asService).toBeGreaterThanOrEqual(1);
  });
});
