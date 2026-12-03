/**
 * Credit engine on real PostgreSQL: signup grant, reservation, settlement,
 * refunds, idempotency, concurrency, admin adjustments and privilege grants.
 *
 * Every assertion here is about what the database actually does under load —
 * the unit suite mocks PostgREST and cannot see locking or race behaviour.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  balance,
  commit,
  connect,
  createUser,
  profileCredits,
  release,
  reservationStatus,
  reserve,
  sqlEnabled,
} from "./helpers";

describe.skipIf(!sqlEnabled)("credits: reservation, settlement, refunds", () => {
  let c: pg.Client;
  beforeAll(async () => {
    c = await connect();
  });
  afterAll(async () => {
    await c.end();
  });

  it("grants the signup credits exactly once and mirrors them on the profile", async () => {
    const user = await createUser(c, "signup");
    expect(await balance(c, user)).toBe(5);
    expect(await profileCredits(c, user)).toBe(5);

    const again = await c.query("select * from public.ensure_user_credits($1, 5)", [user]);
    expect(again.rows[0].granted).toBe(false);
    expect(Number(again.rows[0].balance)).toBe(5);

    const ledger = await c.query<{ n: number }>(
      "select count(*)::int as n from public.credit_ledger where user_id = $1 and reason = 'signup_grant'",
      [user],
    );
    expect(ledger.rows[0]!.n).toBe(1);
  });

  it("reserve → commit (legacy RPC) charges the actual amount, stored at the 0018 precision", async () => {
    const user = await createUser(c, "commit");
    const held = await reserve(c, user, 1);
    expect(held).toMatchObject({ ok: true, reserved: 1, available: 4, balance: 5 });
    expect(await reservationStatus(c, held.reservationId!)).toBe("reserved");

    const settled = await commit(c, held.reservationId!, 0.0173);
    expect(settled).toEqual({ charged: 0.0173, balance: 4.9827 });
    expect(await balance(c, user)).toBe(4.9827);
    expect(await profileCredits(c, user)).toBe(4.9827);
    expect(await reservationStatus(c, held.reservationId!)).toBe("committed");

    const ledger = await c.query<{ delta: string; reason: string }>(
      "select delta, reason from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    // 0018 widened every credit column to numeric(14,6); the value is unchanged.
    expect(ledger.rows).toEqual([{ delta: "-0.017300", reason: "chat_usage" }]);
  });

  it("reserve → release refunds the whole hold and writes no charge", async () => {
    const user = await createUser(c, "release");
    const held = await reserve(c, user, 2);
    expect(held.reserved).toBe(2);
    expect(await release(c, held.reservationId!)).toBe(5);
    expect(await balance(c, user)).toBe(5);
    expect(await reservationStatus(c, held.reservationId!)).toBe("released");

    const charges = await c.query<{ n: number }>(
      "select count(*)::int as n from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    expect(charges.rows[0]!.n).toBe(0);
  });

  it("is idempotent for a retried request id and for a repeated commit", async () => {
    const user = await createUser(c, "idempotent");
    const requestId = randomUUID();
    const first = await reserve(c, user, 1, requestId);
    const retry = await reserve(c, user, 1, requestId);
    expect(retry.reservationId).toBe(first.reservationId);
    expect(retry.available).toBe(4);

    const rows = await c.query<{ n: number }>(
      "select count(*)::int as n from public.credit_reservations where user_id = $1",
      [user],
    );
    expect(rows.rows[0]!.n).toBe(1);

    const once = await commit(c, first.reservationId!, 0.5);
    const twice = await commit(c, first.reservationId!, 0.5);
    expect(once).toEqual({ charged: 0.5, balance: 4.5 });
    // 0017: a replay reports what the ledger recorded (a lost response followed
    // by a retry must not look like a free request) and never charges twice.
    expect(twice).toEqual({ charged: 0.5, balance: 4.5 });
    expect(await balance(c, user)).toBe(4.5);
    const ledger = await c.query<{ n: number; total: string }>(
      "select count(*)::int as n, coalesce(sum(delta), 0)::text as total from public.credit_ledger where user_id = $1 and reason = 'chat_usage'",
      [user],
    );
    expect(ledger.rows[0]).toEqual({ n: 1, total: "-0.500000" });
  });

  it("creates one hold and reports the same availability when a request id is reserved concurrently", async () => {
    const user = await createUser(c, "same-request");
    const requestId = randomUUID();
    const clients = await Promise.all(Array.from({ length: 6 }, () => connect()));
    try {
      const results = await Promise.all(clients.map((client) => reserve(client, user, 1, requestId)));
      expect(results.every((r) => r.ok)).toBe(true);
      expect(new Set(results.map((r) => r.reservationId)).size).toBe(1);
      // Every caller must see the hold: a stale `available` would let a retry
      // believe it can still spend the same credit.
      expect(results.map((r) => r.available)).toEqual([4, 4, 4, 4, 4, 4]);
      const rows = await c.query<{ n: number }>(
        "select count(*)::int as n from public.credit_reservations where user_id = $1",
        [user],
      );
      expect(rows.rows[0]!.n).toBe(1);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("returns the exact 4-decimal balance after a release", async () => {
    const user = await createUser(c, "release-precision");
    await c.query("select * from public.admin_adjust_user_credits($1, 'set', 4.9876, 'seed')", [user]);
    const held = await reserve(c, user, 1);
    expect(held).toMatchObject({ ok: true, reserved: 1, available: 3.9876, balance: 4.9876 });
    // Before 0017 this returned 4.99 (the 0007 body declared numeric(12,2)).
    expect(await release(c, held.reservationId!)).toBe(4.9876);
    expect(await reservationStatus(c, held.reservationId!)).toBe("released");
    // A late release retry must never undo a commit.
    const second = await reserve(c, user, 1);
    await commit(c, second.reservationId!, 0.25);
    expect(await release(c, second.reservationId!)).toBe(4.7376);
    expect(await reservationStatus(c, second.reservationId!)).toBe("committed");
  });

  it("sweeps abandoned holds without touching fresh or settled ones", async () => {
    const user = await createUser(c, "sweeper");
    const abandoned = await reserve(c, user, 1);
    const fresh = await reserve(c, user, 1);
    await c.query("update public.credit_reservations set created_at = now() - interval '31 minutes' where id = $1", [
      abandoned.reservationId,
    ]);

    const swept = await c.query<{ release_stale_credit_reservations: number }>(
      "select public.release_stale_credit_reservations()",
    );
    expect(swept.rows[0]!.release_stale_credit_reservations).toBeGreaterThanOrEqual(1);
    expect(await reservationStatus(c, abandoned.reservationId!)).toBe("released");
    expect(await reservationStatus(c, fresh.reservationId!)).toBe("reserved");
    expect(await balance(c, user)).toBe(5);
  });

  it("grants a 4-decimal signup amount identically from the trigger and the API", async () => {
    const previous = await c.query<{ default_signup_credits: string }>(
      "select default_signup_credits from public.app_settings where id = true",
    );
    const restore = previous.rows[0]?.default_signup_credits ?? "5.00";
    try {
      await c.query("update public.app_settings set default_signup_credits = 2.125 where id = true");
      const viaTrigger = await createUser(c, "signup-trigger");
      expect(await balance(c, viaTrigger)).toBe(2.125);
      expect(await profileCredits(c, viaTrigger)).toBe(2.125);

      // The API path (p_signup_credits = null -> app_settings) for an account the
      // trigger has not granted yet: remove the trigger's row and re-run it.
      const viaApi = await createUser(c, "signup-api");
      await c.query("delete from public.user_credits where user_id = $1", [viaApi]);
      const granted = await c.query<{ granted: boolean }>("select * from public.ensure_user_credits($1, null)", [viaApi]);
      expect(granted.rows[0]!.granted).toBe(true);
      expect(await balance(c, viaApi)).toBe(2.125);
    } finally {
      await c.query("update public.app_settings set default_signup_credits = $1 where id = true", [restore]);
    }
  });

  it("keeps a fractional charge in the usage ledger (6 decimals since 0018)", async () => {
    const user = await createUser(c, "usage-precision");
    const inserted = await c.query<{ credits_charged: string }>(
      "insert into public.usage_events (user_id, model_name, provider_name, prompt_tokens, completion_tokens, status, credits_charged) values ($1, 'm', 'p', 1, 1, 'ok', 0.0125) returning credits_charged",
      [user],
    );
    // numeric(12,2) before 0017 stored 0.01; numeric(14,6) since 0018 keeps 0.0125.
    expect(inserted.rows[0]!.credits_charged).toBe("0.012500");
  });

  it("caps a hold at the available balance and refuses below the minimum", async () => {
    const user = await createUser(c, "insufficient");
    // A request larger than the balance is not an error: the hold is capped.
    const capped = await reserve(c, user, 10);
    expect(capped).toMatchObject({ ok: true, reserved: 5, available: 0, balance: 5 });
    expect(await balance(c, user)).toBe(5);

    // With the balance fully held, a new request is refused, not charged.
    const blocked = await reserve(c, user, 1);
    expect(blocked).toMatchObject({ ok: false, reservationId: null, available: 0, balance: 5 });

    // A user with no credit row at all is refused instead of raising.
    const ghost = randomUUID();
    expect(await reserve(c, ghost, 1)).toMatchObject({ ok: false, reservationId: null, balance: 0 });
  });

  it("bounds settlement by the balance and finalises a zero charge", async () => {
    const user = await createUser(c, "bounds");
    const held = await reserve(c, user, 1);
    const settled = await commit(c, held.reservationId!, 99);
    expect(settled).toEqual({ charged: 5, balance: 0 });

    // A zero charge finalises the hold instead of leaving it open for 30 minutes.
    await c.query("select * from public.admin_adjust_user_credits($1, 'set', 1, 'seed')", [user]);
    const empty = await reserve(c, user, 1);
    const zero = await commit(c, empty.reservationId!, 0);
    expect(zero.charged).toBe(0);
    expect(await reservationStatus(c, empty.reservationId!)).toBe("released");

    // 0017: with no minimum and nothing available the call is a refusal, not a
    // check-constraint error.
    await c.query("select * from public.admin_adjust_user_credits($1, 'set', 0, 'drain')", [user]);
    expect(await reserve(c, user, 1, null, 0)).toMatchObject({ ok: false, reservationId: null, available: 0 });
  });

  it("reclaims reservations abandoned for more than 30 minutes", async () => {
    const user = await createUser(c, "stale");
    const abandoned = await reserve(c, user, 4);
    await c.query("update public.credit_reservations set created_at = now() - interval '40 minutes' where id = $1", [
      abandoned.reservationId,
    ]);
    const fresh = await reserve(c, user, 1);
    expect(fresh.ok).toBe(true);
    expect(fresh.available).toBe(4);
    expect(await reservationStatus(c, abandoned.reservationId!)).toBe("released");
  });

  it("serialises concurrent reservations: no double spend", async () => {
    const user = await createUser(c, "race");
    const clients = await Promise.all(Array.from({ length: 8 }, () => connect()));
    try {
      const results = await Promise.all(clients.map((client) => reserve(client, user, 1, randomUUID())));
      const granted = results.filter((r) => r.ok);
      expect(granted).toHaveLength(5);
      expect(results.filter((r) => !r.ok)).toHaveLength(3);
      expect(granted.every((r) => r.reserved === 1)).toBe(true);

      // Settle all five at once: the balance must move exactly once per hold.
      const settlements = await Promise.all(granted.map((r) => commit(c, r.reservationId!, 0.5)));
      expect(settlements.reduce((sum, s) => sum + s.charged, 0)).toBe(2.5);
      expect(await balance(c, user)).toBe(2.5);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("collapses concurrent retries of the same request id into one hold", async () => {
    const user = await createUser(c, "race-retry");
    const requestId = randomUUID();
    const clients = await Promise.all(Array.from({ length: 4 }, () => connect()));
    try {
      const results = await Promise.all(clients.map((client) => reserve(client, user, 1, requestId)));
      expect(new Set(results.map((r) => r.reservationId)).size).toBe(1);
      const rows = await c.query<{ n: number }>(
        "select count(*)::int as n from public.credit_reservations where user_id = $1",
        [user],
      );
      expect(rows.rows[0]!.n).toBe(1);
      expect(results.every((r) => r.available === 4)).toBe(true);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("charges a reservation once when two settlements race", async () => {
    const user = await createUser(c, "race-commit");
    const held = await reserve(c, user, 1);
    const clients = await Promise.all(Array.from({ length: 3 }, () => connect()));
    try {
      const results = await Promise.all(clients.map((client) => commit(client, held.reservationId!, 0.75)));
      expect(results.reduce((sum, r) => sum + r.charged, 0)).toBe(0.75);
      expect(await balance(c, user)).toBe(4.25);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });
});

describe.skipIf(!sqlEnabled)("credits: admin adjustments", () => {
  let c: pg.Client;
  beforeAll(async () => {
    c = await connect();
  });
  afterAll(async () => {
    await c.end();
  });

  it("adds, deducts (clamped at zero) and sets balances with a full audit trail", async () => {
    const user = await createUser(c, "admin");
    const added = await c.query("select * from public.admin_adjust_user_credits($1, 'add', 2.5, 'bonus')", [user]);
    expect(added.rows[0]).toMatchObject({ old_balance: "5.0000", new_balance: "7.5000", delta: "2.5000", applied: true });
    expect(await balance(c, user)).toBe(7.5);
    expect(await profileCredits(c, user)).toBe(7.5);

    const deducted = await c.query("select * from public.admin_adjust_user_credits($1, 'deduct', 100, 'abuse')", [user]);
    expect(deducted.rows[0]).toMatchObject({ new_balance: "0.0000", delta: "-7.5000" });
    expect(await balance(c, user)).toBe(0);

    const set = await c.query("select * from public.admin_adjust_user_credits($1, 'set', 3.25, 'reset')", [user]);
    expect(set.rows[0]).toMatchObject({ old_balance: "0.0000", new_balance: "3.2500", delta: "3.2500" });

    const admin = await c.query<{ mode: string; reason: string; delta: string }>(
      "select mode, reason, delta from public.credit_admin_ledger where user_id = $1 order by created_at asc",
      [user],
    );
    expect(admin.rows.map((r) => r.mode)).toEqual(["add", "deduct", "set"]);
    expect(admin.rows.map((r) => r.reason)).toEqual(["bonus", "abuse", "reset"]);

    const ledger = await c.query<{ n: number }>(
      "select count(*)::int as n from public.credit_ledger where user_id = $1 and reason like 'admin_%'",
      [user],
    );
    expect(ledger.rows[0]!.n).toBe(3);
  });

  it("rejects a missing reason, an unknown mode and a negative amount", async () => {
    const user = await createUser(c, "admin-invalid");
    await expect(c.query("select * from public.admin_adjust_user_credits($1, 'add', 1, '  ')", [user])).rejects.toThrow(
      /reason is required/,
    );
    await expect(c.query("select * from public.admin_adjust_user_credits($1, 'gift', 1, 'x')", [user])).rejects.toThrow(
      /invalid mode/,
    );
    await expect(c.query("select * from public.admin_adjust_user_credits($1, 'add', -1, 'x')", [user])).rejects.toThrow(
      /invalid amount/,
    );
    await expect(c.query("select * from public.admin_adjust_user_credits($1, 'add', 1, 'x')", [randomUUID()])).rejects.toThrow(
      /no credit row/,
    );
    expect(await balance(c, user)).toBe(5);
  });

  it("refuses to push a balance below credits held by an in-flight request", async () => {
    const user = await createUser(c, "admin-reserved");
    await reserve(c, user, 3);
    await expect(
      c.query("select * from public.admin_adjust_user_credits($1, 'set', 1, 'too low')", [user]),
    ).rejects.toThrow(/reserved by an active request/);
    expect(await balance(c, user)).toBe(5);
  });

  it("bulk reset, top-up, dry run and batch replay", async () => {
    const low = await createUser(c, "bulk-low");
    const high = await createUser(c, "bulk-high");
    await c.query("select * from public.admin_adjust_user_credits($1, 'set', 9, 'seed')", [high]);

    const dry = await c.query(
      "select * from public.admin_bulk_adjust_credits('top_up_below', 6, 'dry', null, $1, true)",
      [`dry-${randomUUID()}`],
    );
    expect(dry.rows.every((r: { applied: boolean }) => r.applied === false)).toBe(true);
    expect(await balance(c, low)).toBe(5);

    const batch = `topup-${randomUUID()}`;
    const first = await c.query("select * from public.admin_bulk_adjust_credits('top_up_below', 6, 'top up', null, $1)", [
      batch,
    ]);
    const touched = first.rows.filter((r: { user_id: string }) => r.user_id === low || r.user_id === high);
    expect(touched).toHaveLength(1);
    expect(touched[0]).toMatchObject({ user_id: low, new_balance: "6.0000", applied: true });
    expect(await balance(c, low)).toBe(6);
    expect(await balance(c, high)).toBe(9);

    // Replaying the same batch id is a no-op that reports what already happened.
    const replay = await c.query("select * from public.admin_bulk_adjust_credits('top_up_below', 6, 'top up', null, $1)", [
      batch,
    ]);
    expect(replay.rows.every((r: { applied: boolean }) => r.applied === false)).toBe(true);
    expect(await balance(c, low)).toBe(6);

    const reset = await c.query("select * from public.admin_bulk_adjust_credits('reset_all', 3, 'reset', null, $1)", [
      `reset-${randomUUID()}`,
    ]);
    expect(reset.rows.length).toBeGreaterThanOrEqual(2);
    expect(await balance(c, low)).toBe(3);
    expect(await balance(c, high)).toBe(3);

    await expect(
      c.query("select * from public.admin_bulk_adjust_credits('reset_all', 3, 'x', null, null)"),
    ).rejects.toThrow(/batch id is required/);
  });

  it("keeps every credit function away from anon and authenticated", async () => {
    const functions = [
      "reserve_user_credits(uuid, numeric, numeric, uuid)",
      "commit_credit_reservation(uuid, numeric, text, uuid, integer, integer)",
      "release_credit_reservation(uuid)",
      "consume_user_credit(uuid, numeric)",
      "ensure_user_credits(uuid, numeric)",
      "admin_adjust_user_credits(uuid, text, numeric, text, uuid, uuid)",
      "admin_bulk_adjust_credits(text, numeric, text, uuid, text, boolean)",
      "user_usage_totals(uuid, timestamptz)",
    ];
    for (const fn of functions) {
      const res = await c.query<{ anon: boolean; auth: boolean; service: boolean }>(
        `select has_function_privilege('anon', $1, 'EXECUTE') as anon,
                has_function_privilege('authenticated', $1, 'EXECUTE') as auth,
                has_function_privilege('service_role', $1, 'EXECUTE') as service`,
        [fn],
      );
      expect(res.rows[0], fn).toEqual({ anon: false, auth: false, service: true });
    }
  });
});
