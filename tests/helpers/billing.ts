/**
 * Shared mocks for the dynamic token-based billing flow (migration 0018):
 * the pricing registry and the reserve / settle RPCs.
 *
 * The RPC mocks mirror the database contract:
 *   - `reserve_user_credits` refuses when the available balance is below
 *     `p_min_required`, otherwise holds `least(p_amount, available)`, and is
 *     idempotent per `p_request_id`: an id that already has a reservation gets
 *     that reservation back with `ok = true`, whatever its status and without
 *     a balance check;
 *   - `settle_credit_reservation` charges `p_actual_amount` (bounded by the
 *     balance, never by the hold) and answers a replay with the amount it
 *     already charged.
 *
 * That is why the application must never pass a client-supplied request id:
 * a reused id would settle the first reservation as a replay and the upstream
 * call would be free.
 */
import { expect } from "vitest";

export interface PricingRowOptions {
  providerId: string;
  upstreamId: string;
  modelId?: string | null;
  id?: string;
  input?: string;
  output?: string;
  cached?: string | null;
  cacheWrite?: string | null;
  reasoning?: string | null;
  otherPrices?: Record<string, string>;
  enabled?: boolean;
  pricingSource?: string;
  lastVerifiedAt?: string | null;
  useProviderReportedCost?: boolean;
  /** Per-model credit multiplier (migration 0019); 1 = exactly the price. */
  creditMultiplier?: string;
}

export function pricingRow(options: PricingRowOptions): Record<string, unknown> {
  return {
    id: options.id ?? `pricing-${options.providerId}-${options.upstreamId}`,
    provider_id: options.providerId,
    model_id: options.modelId ?? null,
    upstream_id: options.upstreamId,
    input_price_per_mtok: options.input ?? "0.150000",
    output_price_per_mtok: options.output ?? "0.600000",
    cached_input_price_per_mtok: options.cached === undefined ? "0.030000" : options.cached,
    cache_write_price_per_mtok: options.cacheWrite ?? null,
    reasoning_price_per_mtok: options.reasoning ?? null,
    other_prices: options.otherPrices ?? {},
    currency: "USD",
    pricing_source: options.pricingSource ?? "provider_pricing_page",
    last_verified_at: options.lastVerifiedAt === undefined ? "2026-12-01T00:00:00.000Z" : options.lastVerifiedAt,
    enabled: options.enabled ?? true,
    use_provider_reported_cost: options.useProviderReportedCost ?? false,
    credit_multiplier: options.creditMultiplier ?? "1.000",
    notes: null,
  };
}

export function policyRow(
  providerId: string,
  options: { missingUsagePolicy?: string | null; priceAdjustmentPercent?: string; minRequestCredits?: string | null } = {},
): Record<string, unknown> {
  return {
    provider_id: providerId,
    missing_usage_policy: options.missingUsagePolicy ?? null,
    price_adjustment_percent: options.priceAdjustmentPercent ?? "0.000",
    min_request_credits: options.minRequestCredits ?? null,
    notes: null,
  };
}

export interface SettleCall {
  reservationId: string;
  amount: number;
  settlementStatus: string;
  usage: Record<string, unknown> | null;
}

export interface BillingState {
  balance: number;
  /** Amount currently held per reservation id. */
  holds: Map<string, number>;
  reserveCalls: { amount: number; minRequired: number; requestId: string | null }[];
  settleCalls: SettleCall[];
  /** Number of settle RPC requests received (including failed attempts). */
  settleAttempts: number;
  releaseCalls: string[];
  /** Usage rows received through `p_usage` (settle) and `usage_events` (REST). */
  usage: Record<string, unknown>[];
  /** Finalized reservations: id -> amount already charged (for replays). */
  settled: Map<string, number>;
  /** Every reservation ever created: id -> its request id and hold. */
  reservations: Map<string, { requestId: string | null; amount: number }>;
  handle(restPath: string, init?: RequestInit): Response | null;
}

export interface BillingStateOptions {
  balance: number;
  pricing?: Record<string, unknown>[];
  policies?: Record<string, unknown>[];
  /** Answer the reserve RPC with this error instead of a row. */
  reserveError?: { status: number; body: unknown } | null;
  /** Answer the settle RPC with this error instead of a row. */
  settleError?: { status: number; body: unknown } | null;
  /** Answer the release RPC with this error instead of a row. */
  releaseError?: { status: number; body: unknown } | null;
  /**
   * Per-attempt failure injection for the settle RPC: return an error for the
   * attempts that should fail (1-based), or null to let the call succeed.
   */
  settleFailure?: (attempt: number) => { status: number; body: unknown } | null;
}

function json(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json" } });
}

export function createBillingState(options: BillingStateOptions): BillingState {
  let nextId = 1;
  const state: BillingState = {
    balance: options.balance,
    holds: new Map(),
    reserveCalls: [],
    settleCalls: [],
    settleAttempts: 0,
    releaseCalls: [],
    usage: [],
    settled: new Map(),
    reservations: new Map(),
    handle(restPath, init) {
      if (restPath.startsWith("model_pricing?")) return json(options.pricing ?? []);
      if (restPath.startsWith("provider_billing_policies?")) return json(options.policies ?? []);

      if (restPath.startsWith("rpc/reserve_user_credits")) {
        if (options.reserveError) return json(options.reserveError.body, options.reserveError.status);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_amount: string;
          p_min_required: string;
          p_request_id?: string | null;
        };
        const amount = Number(body.p_amount);
        const minRequired = Number(body.p_min_required);
        const requestId = body.p_request_id ?? null;
        state.reserveCalls.push({ amount, minRequired, requestId });
        const reserved = [...state.holds.values()].reduce((sum, value) => sum + value, 0);
        const available = Math.max(0, state.balance - reserved);
        // Idempotency, exactly as in the database: the newest reservation with
        // this request id is returned as-is, even when it is already finalized.
        if (requestId !== null) {
          const existing = [...state.reservations.entries()]
            .reverse()
            .find(([, reservation]) => reservation.requestId === requestId);
          if (existing) {
            const [existingId, reservation] = existing;
            return json({
              ok: true,
              reservation_id: existingId,
              reserved_amount: reservation.amount,
              available_balance: available,
              balance: state.balance,
            });
          }
        }
        if (available < minRequired || amount <= 0) {
          return json({ ok: false, reservation_id: null, reserved_amount: 0, available_balance: available, balance: state.balance });
        }
        const hold = Math.min(amount, available);
        const id = `res-${nextId++}`;
        state.holds.set(id, hold);
        state.reservations.set(id, { requestId, amount: hold });
        return json({
          ok: true,
          reservation_id: id,
          reserved_amount: hold,
          available_balance: available - hold,
          balance: state.balance,
        });
      }

      if (restPath.startsWith("rpc/settle_credit_reservation")) {
        state.settleAttempts += 1;
        const injected = options.settleError
          ? options.settleError
          : (options.settleFailure?.(state.settleAttempts) ?? null);
        if (injected) return json(injected.body, injected.status);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          p_reservation_id: string;
          p_actual_amount: string;
          p_settlement_status: string;
          p_usage?: Record<string, unknown> | null;
        };
        const amount = Number(body.p_actual_amount);
        const usage = body.p_usage && Object.keys(body.p_usage).length > 0 ? body.p_usage : null;
        state.settleCalls.push({
          reservationId: body.p_reservation_id,
          amount,
          settlementStatus: body.p_settlement_status,
          usage,
        });
        if (state.settled.has(body.p_reservation_id)) {
          // Replay: the reservation is already finalized.
          return json({
            charged: state.settled.get(body.p_reservation_id) ?? 0,
            balance: state.balance,
            settlement_status: "settled",
            replayed: true,
          });
        }
        const charged = Math.max(0, Math.min(state.balance, amount));
        state.balance = Math.max(0, state.balance - charged);
        state.holds.delete(body.p_reservation_id);
        state.settled.set(body.p_reservation_id, charged);
        if (usage) state.usage.push(usage);
        return json({
          charged,
          balance: state.balance,
          settlement_status: charged > 0 ? body.p_settlement_status : "released",
          replayed: false,
        });
      }

      if (restPath.startsWith("rpc/release_credit_reservation")) {
        if (options.releaseError) return json(options.releaseError.body, options.releaseError.status);
        const body = JSON.parse(String(init?.body ?? "{}")) as { p_reservation_id: string };
        state.releaseCalls.push(body.p_reservation_id);
        state.holds.delete(body.p_reservation_id);
        return json(state.balance);
      }

      if (restPath.startsWith("usage_events")) {
        const rows = JSON.parse(String(init?.body ?? "[]")) as Record<string, unknown>[];
        state.usage.push(...rows);
        return new Response("", { status: 201 });
      }

      return null;
    },
  };
  return state;
}

/** Exact fixed-point comparison of a credit amount that travelled as a string. */
export function expectCredits(actual: unknown, expected: string): void {
  expect(typeof actual === "string" ? Number(actual).toFixed(6) : Number(actual).toFixed(6)).toBe(
    Number(expected).toFixed(6),
  );
}
