// Static invariants of migration 0019 (per-model credit multiplier).
// The migration is additive: one column with a default on each of two tables
// and a body-only replacement of the settlement RPC. It must never touch a
// balance, a ledger row or a price.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(
  path.join(process.cwd(), "supabase/migrations/0019_model_credit_multiplier.sql"),
  "utf8",
).toLowerCase();

describe("0019 migration invariants", () => {
  it("adds a bounded multiplier that defaults to exactly the price", () => {
    expect(sql).toContain(
      "alter table public.model_pricing\n  add column if not exists credit_multiplier numeric(8, 3) not null default 1.000",
    );
    expect(sql).toContain("check (credit_multiplier > 0 and credit_multiplier <= 100)");
    expect(sql).toContain("alter table public.usage_events\n  add column if not exists credit_multiplier numeric(8, 3)");
  });

  it("keeps the settlement RPC's signature, privileges and guarantees", () => {
    expect(sql).toContain("create or replace function public.settle_credit_reservation(");
    expect(sql).toContain("security definer");
    expect(sql).toContain("v_charge := least(v_balance, v_actual)");
    // The only change to the body: the new audit column.
    expect(sql).toContain("public.billing_numeric(p_usage->>'credit_multiplier')");
    expect(sql).toContain(
      "grant execute on function public.settle_credit_reservation(uuid, numeric, text, uuid, integer, integer, text, uuid, jsonb)",
    );
    expect(sql).toContain("to service_role");
  });

  it("changes no balance, ledger row or price", () => {
    // The migration's own statements: comments and the RPC body (which does
    // write a charge, exactly as 0018 did) are not part of them.
    const statements = sql
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .replace(/as\s+\$\$[\s\S]*?\$\$;/g, "as $$ $$;");
    expect(statements).not.toMatch(/\bupdate\s+public\./);
    expect(statements).not.toMatch(/\bdelete\s+from\b/);
    expect(statements).not.toMatch(/\bdrop\s+(table|column)\b/);
    expect(statements).not.toMatch(/\binsert\s+into\b/);
    expect(statements).not.toMatch(/\btruncate\b/);
  });
});
