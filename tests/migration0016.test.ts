// Static invariants of migration 0016 (4-decimal credits + admin management).
// The migration is additive: it may only DROP objects it re-creates immediately,
// and every admin RPC must stay service_role-only and transactional.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.join(process.cwd(), "supabase/migrations/0016_credit_precision_and_admin.sql"),
  "utf8",
).toLowerCase();

describe("0016 migration invariants", () => {
  it("widens every credit column to numeric(12,4)", () => {
    expect(sql).toContain("alter table public.user_credits        alter column balance  type numeric(12, 4)");
    expect(sql).toContain("alter table public.profiles            alter column credits  type numeric(12, 4)");
    expect(sql).toContain("alter table public.credit_reservations alter column amount   type numeric(12, 4)");
    expect(sql).toContain("alter table public.credit_ledger       alter column delta    type numeric(12, 4)");
    expect(sql).toContain("credit_transactions alter column amount type numeric(12, 4)");
  });

  it("survives the CHECK-constraint and mirror-trigger blockers", () => {
    // Postgres refuses a type change while a CHECK or an AFTER UPDATE OF trigger
    // references the column; both are dropped and restored in the same file.
    expect(sql).toContain("drop constraint if exists user_credits_balance_check");
    expect(sql).toContain("drop constraint if exists profiles_credits_check");
    expect(sql).toContain("drop constraint if exists credit_reservations_amount_check");
    expect(sql).toContain("drop trigger if exists on_user_credits_changed on public.user_credits");
    expect(sql).toContain("create trigger on_user_credits_changed");
    expect(sql).toContain("execute function public.sync_profile_credit_mirror()");
    expect(sql).toContain("check (balance >= 0::numeric)");
    expect(sql).toContain("check (credits >= 0::numeric)");
    expect(sql).toContain("check (amount > 0::numeric)");
  });

  it("adds the editable rates and relaxes the retired 0.5 / 3.0 caps", () => {
    expect(sql).toContain("credit_input_rate  numeric(12, 4) not null default 0.0100");
    expect(sql).toContain("credit_output_rate numeric(12, 4) not null default 0.2000");
    expect(sql).toContain("min_credits_per_request set default 0.01");
    expect(sql).toContain("max_credits_per_request set default 2.00");
    expect(sql).toContain("where min_credits_per_request = 0.50");
    expect(sql).toContain("where max_credits_per_request = 3.00");
  });

  it("keeps the multiplier bounded in the database too", () => {
    expect(sql).toContain("catalog_models_model_weight_range");
    expect(sql).toContain("check (model_weight >= 0.05 and model_weight <= 20)");
  });

  it("keeps every credit RPC at 4 decimals with the same guarantees", () => {
    for (const fn of ["reserve_user_credits", "commit_credit_reservation", "consume_user_credit"]) {
      expect(sql).toContain(`create or replace function public.${fn}`);
    }
    expect(sql).toContain("security definer");
    expect(sql).toContain("for update");
    // The signup grant path is not redefined here: 5 credits stay exactly once.
    expect(sql).not.toContain("create or replace function public.ensure_user_credits");
    // Settlement is bounded by the balance only (the hold is just an estimate).
    expect(sql).toContain("v_charge := least(v_balance, v_actual)");
    expect(sql).toContain("round(coalesce(p_actual_amount, 0.0000)::numeric, 4)");
  });

  it("creates the admin ledger and its transactional RPCs, service_role only", () => {
    expect(sql).toContain("create table if not exists public.credit_admin_ledger");
    expect(sql).toContain("old_balance numeric(12, 4) not null");
    expect(sql).toContain("batch_id text null");
    expect(sql).toContain("create or replace function public.admin_adjust_user_credits");
    expect(sql).toContain("create or replace function public.admin_bulk_adjust_credits");
    for (const fn of ["admin_adjust_user_credits", "admin_bulk_adjust_credits"]) {
      expect(sql).toMatch(
        new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role`),
      );
      expect(sql).toMatch(
        new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`),
      );
    }
    // An admin row is written for each change, with old/new/delta/mode/reason.
    expect(sql).toContain("insert into public.credit_admin_ledger");
    expect(sql).toContain("'admin_' || v_mode");
    // Never a negative balance and never below an active reservation.
    expect(sql).toContain("greatest(0.0000");
    expect(sql).toContain("if v_new < v_reserved then");
  });

  it("makes bulk runs idempotent per batch id", () => {
    expect(sql).toContain("from public.credit_admin_ledger\n    where batch_id = v_batch");
    expect(sql).toContain("where cal.batch_id = v_batch");
  });

  it("is additive: no table or column is dropped, no RLS is disabled", () => {
    const executable = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    expect(executable).not.toMatch(/drop table/);
    expect(executable).not.toMatch(/drop column/);
    expect(executable).not.toMatch(/disable row level security/);
    expect(sql).toContain("alter table public.credit_admin_ledger enable row level security");
  });

  it("ships a documented rollback", () => {
    expect(sql).toContain("-- rollback");
    expect(sql).toContain("drop table if exists public.credit_admin_ledger");
    expect(sql).toContain("alter column balance type numeric(12,2)");
  });
});
