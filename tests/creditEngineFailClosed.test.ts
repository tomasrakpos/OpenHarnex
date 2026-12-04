/**
 * The credit engine must fail closed.
 *
 * Before this change any failure of the reserve/commit RPCs silently dropped to
 * the pre-0007 "legacy" path: a non-atomic hold that concurrent requests can
 * overdraw, and a second charge through `consume_user_credit` when a commit
 * response was lost. Only a deployment that is genuinely missing the RPC may
 * still use that path.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  commitCreditReservation,
  CreditEngineUnavailableError,
  isMissingRpcError,
  releaseCreditReservation,
  reserveUserCredits,
  type CreditReservationHandle,
} from "../functions/api/_lib/credits";

const ENV = { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-test" };
const RESERVATION: CreditReservationHandle = {
  ok: true,
  reservationId: "res-1",
  reservedAmount: 1,
  availableBalance: 4,
  balance: 5,
};
const COMMIT_INPUT = { actualAmount: 0.5, reason: "chat_usage", modelId: null, tokensIn: 10, tokensOut: 5 };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const MISSING_RPC = () => json({ code: "PGRST202", message: "Could not find the function in the schema cache" }, 404);

function stub(handler: (path: string) => Response | Promise<Response>) {
  const paths: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).slice(`${ENV.SUPABASE_URL}/rest/v1/`.length);
    paths.push(path);
    return handler(path);
  });
  vi.stubGlobal("fetch", fetchMock);
  return paths;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reserveUserCredits", () => {
  it("returns the reservation when the RPC answers", async () => {
    const paths = stub(() =>
      json({ ok: true, reservation_id: "res-1", reserved_amount: 1, available_balance: 4, balance: 5 }),
    );
    await expect(reserveUserCredits(ENV, "user-1", 1, 0.01, 5, "req-1")).resolves.toEqual({
      ok: true,
      reservationId: "res-1",
      reservedAmount: 1,
      availableBalance: 4,
      balance: 5,
    });
    expect(paths).toEqual(["rpc/reserve_user_credits"]);
  });

  it("fails closed when the RPC errors transiently instead of holding credits non-atomically", async () => {
    const paths = stub(() => json({ message: "boom" }, 500));
    await expect(reserveUserCredits(ENV, "user-1", 1, 0.01, 5, "req-1")).rejects.toBeInstanceOf(
      CreditEngineUnavailableError,
    );
    // No legacy fallback, and no second call without the request id.
    expect(paths).toEqual(["rpc/reserve_user_credits"]);
  });

  it("fails closed when the RPC is forbidden", async () => {
    stub(() => json({ message: "permission denied for function reserve_user_credits" }, 403));
    await expect(reserveUserCredits(ENV, "user-1", 1, 0.01, 5, "req-1")).rejects.toBeInstanceOf(
      CreditEngineUnavailableError,
    );
  });

  it("fails closed when the network is down", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(reserveUserCredits(ENV, "user-1", 1, 0.01, 5, "req-1")).rejects.toBeInstanceOf(
      CreditEngineUnavailableError,
    );
  });

  it("uses the legacy path only when the RPC is not mounted at all", async () => {
    const paths = stub(() => MISSING_RPC());
    const handle = await reserveUserCredits(ENV, "user-1", 1, 0.01, 5, "req-1");
    expect(handle).toMatchObject({ ok: true, legacy: true, reservationId: null, reservedAmount: 1, balance: 5 });
    // 4-arg call, then the pre-0011 3-arg call.
    expect(paths).toEqual(["rpc/reserve_user_credits", "rpc/reserve_user_credits"]);
  });

  it("still refuses a legacy user who cannot afford the minimum", async () => {
    stub(() => MISSING_RPC());
    const handle = await reserveUserCredits(ENV, "user-1", 1, 0.01, 0);
    expect(handle).toMatchObject({ ok: false, legacy: true, availableBalance: 0 });
  });
});

describe("commitCreditReservation", () => {
  it("retries a transient failure and returns the confirmed charge", async () => {
    let calls = 0;
    const paths = stub(() => {
      calls += 1;
      return calls < 3 ? json({ message: "boom" }, 500) : json({ charged: 0.5, balance: 4.5 });
    });
    await expect(commitCreditReservation(ENV, "user-1", RESERVATION, COMMIT_INPUT)).resolves.toEqual({
      charged: 0.5,
      balance: 4.5,
    });
    expect(paths).toEqual(["rpc/commit_credit_reservation", "rpc/commit_credit_reservation", "rpc/commit_credit_reservation"]);
  });

  it("never charges a second time when every attempt fails", async () => {
    const paths = stub(() => json({ message: "boom" }, 500));
    await expect(commitCreditReservation(ENV, "user-1", RESERVATION, COMMIT_INPUT)).resolves.toEqual({
      charged: 0,
      balance: null,
      pending: true,
    });
    // Three commit attempts and nothing else: `consume_user_credit` would be a
    // second charge for a reservation that may already be committed.
    expect(paths).toEqual(["rpc/commit_credit_reservation", "rpc/commit_credit_reservation", "rpc/commit_credit_reservation"]);
  });

  it("does not retry a non-transient failure", async () => {
    const paths = stub(() => json({ message: "invalid amount" }, 400));
    await expect(commitCreditReservation(ENV, "user-1", RESERVATION, COMMIT_INPUT)).resolves.toMatchObject({
      pending: true,
    });
    expect(paths).toEqual(["rpc/commit_credit_reservation"]);
  });

  it("reports pending when the RPC answers with no row", async () => {
    stub(() => json([]));
    await expect(commitCreditReservation(ENV, "user-1", RESERVATION, COMMIT_INPUT)).resolves.toEqual({
      charged: 0,
      balance: null,
      pending: true,
    });
  });

  it("uses the legacy charge only when the RPC is not mounted", async () => {
    const paths = stub((path) => (path === "rpc/commit_credit_reservation" ? MISSING_RPC() : json(4.5)));
    await expect(commitCreditReservation(ENV, "user-1", RESERVATION, COMMIT_INPUT)).resolves.toEqual({
      charged: 0.5,
      balance: 4.5,
    });
    expect(paths).toEqual(["rpc/commit_credit_reservation", "rpc/consume_user_credit"]);
  });
});

describe("releaseCreditReservation", () => {
  it("retries a transient failure", async () => {
    let calls = 0;
    const paths = stub(() => {
      calls += 1;
      return calls === 1 ? json({ message: "boom" }, 503) : json(5);
    });
    await expect(releaseCreditReservation(ENV, RESERVATION)).resolves.toBe(5);
    expect(paths).toHaveLength(2);
  });

  it("returns null after exhausting retries so the caller can schedule a late retry", async () => {
    const paths = stub(() => json({ message: "boom" }, 500));
    await expect(releaseCreditReservation(ENV, RESERVATION)).resolves.toBeNull();
    expect(paths).toHaveLength(3);
  });

  it("does nothing for a legacy handle", async () => {
    const paths = stub(() => json(5));
    await expect(releaseCreditReservation(ENV, { ...RESERVATION, reservationId: null, legacy: true })).resolves.toBe(5);
    expect(paths).toEqual([]);
  });
});

describe("isMissingRpcError", () => {
  it("recognises PostgREST's missing-function answers and nothing else", async () => {
    const { SupabaseRequestError } = await import("../functions/api/_lib/supabase");
    expect(isMissingRpcError(new SupabaseRequestError("nope", 404, "PGRST202"))).toBe(true);
    expect(isMissingRpcError(new SupabaseRequestError("nope", 404))).toBe(true);
    expect(isMissingRpcError(new Error("Could not find the function public.reserve_user_credits"))).toBe(true);
    expect(isMissingRpcError(new SupabaseRequestError("permission denied for function", 403))).toBe(false);
    expect(isMissingRpcError(new SupabaseRequestError("boom", 500))).toBe(false);
    expect(isMissingRpcError(new TypeError("fetch failed"))).toBe(false);
  });
});
