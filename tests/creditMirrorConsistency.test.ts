// Credits-display consistency: the number the header shows (user_credits.balance)
// and the number the admin panel shows (profiles.credits) must never diverge.
//
// Two legacy objects could move one without the other, so this suite pins the
// 0015 contract at the SQL-source level:
//   * the legacy consume_user_credit(uuid, integer) overload is dropped
//     (Postgres resolved int4 arguments to it, skipping user_credits + ledger);
//   * settle_completed_stream_credit can no longer write profiles.credits alone
//     and is revoked from PUBLIC as well as every app role;
//   * drift detection/repair helpers exist and only ever lower a stale mirror;
//   * a trigger keeps profiles.credits following user_credits.balance.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

const migration = read("supabase/migrations/0015_single_credit_path.sql");
const sql = migration.toLowerCase();

describe("0015 — one authoritative credit path", () => {
  it("drops the legacy integer overload of consume_user_credit", () => {
    expect(sql).toContain("to_regprocedure('public.consume_user_credit(uuid, integer)')");
    expect(sql).toContain("drop function public.consume_user_credit(uuid, integer)");
    // It is revoked before the drop so nothing can slip through in between.
    const revokeAt = sql.indexOf("revoke all on function public.consume_user_credit(uuid, integer)");
    const dropAt = sql.indexOf("drop function public.consume_user_credit(uuid, integer)");
    expect(revokeAt).toBeGreaterThan(-1);
    expect(dropAt).toBeGreaterThan(revokeAt);
  });

  it("keeps the numeric overload as the only supported one, service_role-only", () => {
    expect(sql).toContain("public.consume_user_credit(uuid, numeric)");
    expect(sql).toContain("grant execute on function public.consume_user_credit(uuid, numeric) to service_role");
    expect(sql).toContain("raise exception '0015: public.consume_user_credit(uuid, numeric) is missing");
  });

  it("closes the PUBLIC grant 0013 left on the settlement shim", () => {
    expect(sql).toContain(
      "revoke all on function public.settle_completed_stream_credit(uuid, uuid, numeric, text) from public, anon, authenticated, service_role",
    );
    expect(sql).toContain("deprecated by 0013/0015");
  });

  it("ships drift detection and a lower-only repair helper", () => {
    expect(sql).toContain("create or replace function public.credit_mirror_drift()");
    expect(sql).toContain("create or replace function public.resync_credit_mirrors(p_only_user uuid default null)");
    expect(sql).toMatch(/update public\.profiles p\s+set credits = uc\.balance/);
    // The repair must never raise a balance: no arithmetic on the mirror.
    const repairFn = sql.slice(
      sql.indexOf("create or replace function public.resync_credit_mirrors"),
      sql.indexOf("revoke all on function public.resync_credit_mirrors"),
    );
    expect(repairFn).not.toMatch(/credits\s*\+/);
    expect(repairFn).not.toContain("insert into public.credit_ledger");
    expect(repairFn).not.toContain("update public.user_credits");
  });

  it("keeps the mirror in step with a trigger on user_credits", () => {
    expect(sql).toContain("create or replace function public.sync_profile_credit_mirror()");
    expect(sql).toContain("after update of balance on public.user_credits");
    expect(sql).toContain("drop trigger if exists on_user_credits_changed on public.user_credits");
    expect(sql).toContain("credits is distinct from new.balance");
  });

  it("is non-destructive: additive only, no table/column drops, no balance raise", () => {
    expect(sql).not.toMatch(/drop\s+table/);
    expect(sql).not.toMatch(/drop\s+column/);
    expect(sql).not.toMatch(/truncate/);
    expect(sql).not.toMatch(/delete\s+from/);
    // The only DROP statements are the two legacy function retirements.
    const drops = sql.match(/drop\s+(function|trigger)[^;]*/g) ?? [];
    expect(drops.length).toBe(2);
  });

  it("asserts the 5.00 default so an old file cannot reintroduce 100", () => {
    expect(sql).toContain("alter column credits set default 5.00");
  });
});

describe("the backend always targets the ledger-backed credit path", () => {
  const credits = read("functions/api/_lib/credits.ts");
  const auth = read("functions/api/_lib/auth.ts");

  it("charges through the reservation RPCs, not the legacy consume call", () => {
    expect(credits).toContain('"rpc/commit_credit_reservation"');
    expect(credits).toContain('"rpc/reserve_user_credits"');
    // The consume call survives only as a pre-0007 fallback, and it is inside
    // the "Legacy fallback" branch.
    const legacyAt = credits.indexOf("Legacy fallback (deployments before 0007_token_credits.sql)");
    expect(legacyAt).toBeGreaterThan(-1);
    expect(credits.indexOf('"rpc/consume_user_credit"')).toBeGreaterThan(legacyAt);
  });

  it("rounds the amount to two decimals so a fractional charge never binds to an integer overload", () => {
    expect(credits).toContain("const actualAmount = roundCredits(Math.max(0, input.actualAmount));");
  });
});
