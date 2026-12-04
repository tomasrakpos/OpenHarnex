/**
 * Shared rate-limit counter (migration 0017).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, connect, denied, sqlEnabled } from "./helpers";

describe.skipIf(!sqlEnabled)("shared rate-limit counter", () => {
  let c: pg.Client;
  beforeAll(async () => {
    c = await connect();
  });
  afterAll(async () => {
    await c.end();
  });

  const check = (client: pg.Client, scope: string, key: string, limit: number, windowSeconds: number) =>
    client.query<{ allowed: boolean; retry_after: number }>(
      "select * from public.check_rate_limit($1, $2, $3, $4)",
      [scope, key, limit, windowSeconds],
    );

  it("allows up to the limit and then denies with a retry hint", async () => {
    const scope = `unit-${Date.now()}`;
    for (let i = 0; i < 3; i += 1) {
      const res = await check(c, scope, "203.0.113.1", 3, 60);
      expect(res.rows[0]).toEqual({ allowed: true, retry_after: 0 });
    }
    const deniedCall = await check(c, scope, "203.0.113.1", 3, 60);
    expect(deniedCall.rows[0]!.allowed).toBe(false);
    expect(deniedCall.rows[0]!.retry_after).toBeGreaterThan(0);
    expect(deniedCall.rows[0]!.retry_after).toBeLessThanOrEqual(60);
  });

  it("keeps keys and scopes independent", async () => {
    const scope = `unit-keys-${Date.now()}`;
    expect((await check(c, scope, "a", 1, 60)).rows[0]!.allowed).toBe(true);
    expect((await check(c, scope, "b", 1, 60)).rows[0]!.allowed).toBe(true);
    expect((await check(c, scope, "a", 1, 60)).rows[0]!.allowed).toBe(false);
    expect((await check(c, `${scope}-2`, "a", 1, 60)).rows[0]!.allowed).toBe(true);
  });

  it("never stores the raw caller key", async () => {
    const scope = `unit-hash-${Date.now()}`;
    const key = "203.0.113.77";
    await check(c, scope, key, 5, 60);
    const rows = await c.query<{ key_hash: string }>("select key_hash from public.rate_limit_buckets where scope = $1", [
      scope,
    ]);
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.key_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows.rows[0]!.key_hash).not.toContain(key);
  });

  it("counts concurrent calls exactly once each", async () => {
    // Three rounds of ten simultaneous calls against a limit of five. The window
    // is an hour so a round can never straddle a window boundary by accident.
    for (let round = 0; round < 3; round += 1) {
      const scope = `unit-race-${Date.now()}-${round}`;
      const clients = await Promise.all(Array.from({ length: 10 }, () => connect()));
      try {
        const results = await Promise.all(clients.map((client) => check(client, scope, "racer", 5, 3600)));
        const allowed = results.filter((r) => r.rows[0]!.allowed).length;
        expect(allowed, scope).toBe(5);
        const stored = await c.query<{ count: number }>(
          "select count from public.rate_limit_buckets where scope = $1",
          [scope],
        );
        expect(stored.rows).toEqual([{ count: 10 }]);
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
    }
  });

  it("treats a non-positive limit as disabled", async () => {
    const res = await check(c, `unit-off-${Date.now()}`, "k", 0, 60);
    expect(res.rows[0]).toEqual({ allowed: true, retry_after: 0 });
  });

  it("is callable by service_role only", async () => {
    const scope = `unit-priv-${Date.now()}`;
    await asRole(c, "authenticated", null, async () => {
      expect(await denied(c, () => check(c, scope, "k", 1, 60))).toBe(true);
      expect(await denied(c, () => c.query("select * from public.rate_limit_buckets"))).toBe(true);
    });
    await asRole(c, "anon", null, async () => {
      expect(await denied(c, () => check(c, scope, "k", 1, 60))).toBe(true);
    });
    await asRole(c, "service_role", null, async () => {
      expect((await check(c, scope, "k", 1, 60)).rows[0]!.allowed).toBe(true);
    });
  });
});
