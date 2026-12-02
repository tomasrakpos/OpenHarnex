// Migration 0014 — schema reconciliation & the one-time 5-credit signup grant.
//
// These are source-level guards: they pin the SQL contract that the runtime
// (/api/session via resolveAuth → ensure_user_credits) depends on. They are
// intentionally text-based, matching the existing 0007/0013 migration tests.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const readSql = (rel: string) =>
  readFileSync(path.resolve(process.cwd(), rel), "utf8").replace(/\r\n/g, "\n");

const migration = readSql("supabase/migrations/0014_schema_reconciliation.sql");
const migrationLower = migration.toLowerCase();
const master = readSql("supabase/MASTER_CLOUD_SCHEMA.sql");
const masterLower = master.toLowerCase();

describe("0014 schema reconciliation", () => {
  it("is non-destructive and idempotent", () => {
    expect(migrationLower).not.toMatch(/drop\s+table/);
    expect(migrationLower).not.toMatch(/truncate\s+(table\s+)?public\./);
    expect(migrationLower).not.toMatch(/drop\s+column/);
    expect(migrationLower).not.toMatch(/delete\s+from/);
    expect(migrationLower).not.toMatch(/disable\s+row\s+level\s+security/);
    expect(migrationLower).toContain("begin;");
    expect(migrationLower).toContain("commit;");
    // Re-runnable: every create/alter is guarded.
    for (const statement of migrationLower.match(/create table[^;]+/g) ?? []) {
      expect(statement).toContain("if not exists");
    }
  });

  it("moves the profile default to 5.00 without rewriting existing balances", () => {
    expect(migrationLower).toContain("alter table public.profiles\n  alter column credits set default 5.00");
    // A repair UPDATE must be scoped to NULL balances only — spent 0.00 stays 0.00.
    const repairUpdates = migrationLower.match(/update public\.profiles[\s\S]*?;/g) ?? [];
    expect(repairUpdates.length).toBeGreaterThan(0);
    for (const update of repairUpdates) {
      expect(update).toMatch(/where[\s\S]*(is null|credits <>)/);
    }
  });

  it("re-creates the ledger-backed credit machinery (never a naive decrement)", () => {
    expect(migrationLower).toContain("create table if not exists public.user_credits");
    expect(migrationLower).toContain("create table if not exists public.credit_ledger");
    expect(migrationLower).toContain("create table if not exists public.credit_reservations");
    expect(migrationLower).toContain("create or replace function public.ensure_user_credits(");
    // One-time grant audit entry, keyed by the primary-key conflict.
    expect(migrationLower).toContain("'signup_grant'");
    expect(migrationLower).toContain("on conflict (user_id) do nothing");
    // Browser roles can read their balance but never write it.
    expect(migrationLower).toContain("revoke all on public.user_credits from public, anon, authenticated");
    expect(migrationLower).toContain("grant select on public.user_credits to authenticated");
    expect(migrationLower).toContain("revoke all on function public.ensure_user_credits(uuid, numeric) from public, anon, authenticated");
    expect(migrationLower).toContain("grant execute on function public.ensure_user_credits(uuid, numeric) to service_role");
  });

  it("ensure_user_credits preserves an existing balance on later logins", () => {
    const fn = migrationLower.slice(
      migrationLower.indexOf("create or replace function public.ensure_user_credits"),
      migrationLower.indexOf("revoke all on function public.ensure_user_credits"),
    );
    // First insert grants exactly once…
    expect(fn).toContain("on conflict (user_id) do nothing");
    expect(fn).toContain("returning user_credits.balance into v_balance");
    // …and the non-inserted branch reads the live balance instead of granting.
    expect(fn).toMatch(/if found then[\s\S]*return query select v_balance, true;[\s\S]*end if;/);
    expect(fn).toMatch(/select uc\.balance into v_balance[\s\S]*return query select coalesce\(v_balance, 0\.00\), false;/);
    expect(fn).not.toMatch(/balance\s*=\s*balance\s*\+\s*/); // no silent top-up
  });

  it("backfills users that have no user_credits row with exactly 5 credits", () => {
    // user_credits declares only (user_id, balance, updated_at) in 0007/0014, so
    // the backfill must not list a `created_at` column that does not exist.
    expect(migrationLower).toMatch(/insert into public\.user_credits \(user_id, balance, updated_at\)/);
    expect(migrationLower).not.toMatch(/insert into public\.user_credits \(user_id, balance, created_at/);
    expect(migrationLower).toMatch(/select p\.id,\s*5\.00,\s*now\(\)/);
    expect(migrationLower).toMatch(/where not exists \(select 1 from public\.user_credits uc where uc\.user_id = p\.id\)/);
    expect(migrationLower).toMatch(/on conflict \(user_id\) do nothing/);
    // Each repaired account also gets exactly one ledger entry.
    expect(migrationLower).toMatch(
      /insert into public\.credit_ledger \(user_id, delta, reason, model_id, tokens_in, tokens_out\)\s*select user_id, balance, 'signup_grant'/,
    );
  });

  it("re-creates the auth.users trigger with the 5-credit grant and profile fill", () => {
    expect(migrationLower).toContain("create or replace function public.handle_new_user()");
    expect(migrationLower).toContain("perform public.ensure_user_credits(new.id, v_signup)");
    expect(migrationLower).toContain("coalesce(default_signup_credits, 5.00)");
    expect(migrationLower).toContain("drop trigger if exists on_auth_user_created on auth.users");
    expect(migrationLower).toContain("create trigger on_auth_user_created");
    expect(migrationLower).toContain("after insert on auth.users");
    expect(migrationLower).toContain("on conflict (id) do nothing");
    expect(migrationLower).toContain("display_name");
    expect(migrationLower).toContain("avatar_url");
  });

  it("keeps credits and role out of reach for authenticated users", () => {
    expect(migrationLower).toContain("revoke update on public.profiles from anon, authenticated");
    expect(migrationLower).toContain("grant update (display_name) on public.profiles to authenticated");
    expect(migrationLower).toContain("revoke insert, delete, truncate, references, trigger on public.profiles from anon, authenticated");
    expect(migrationLower).toContain("create policy \"profiles: read own\"");
    expect(migrationLower).toContain("using (id = auth.uid())");
    expect(migrationLower).not.toMatch(/grant update \(display_name, credits/);
  });
});

describe("MASTER_CLOUD_SCHEMA is no longer a 100-credit source", () => {
  it("defaults profiles.credits to 5.00 and grants 5 on signup", () => {
    expect(masterLower).toContain("credits numeric(12, 2) default 5.00");
    expect(masterLower).not.toContain("default 100");
    expect(masterLower).not.toContain("values ($1, 100)");
    expect(masterLower).toContain("values ($1, 5.00)");
    expect(masterLower).not.toMatch(/\n\s*100\s*\n\s*\)\s*\n\s*on conflict \(id\) do update/);
  });

  it("points operators at 0014 for the authoritative grant", () => {
    expect(masterLower).toContain("0014_schema_reconciliation.sql");
  });
});
