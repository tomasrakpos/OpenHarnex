/**
 * Account isolation at the database layer.
 *
 * The browser talks to Postgres with the user's own JWT, so whatever the
 * `authenticated` / `anon` roles can reach is the blast radius of a handler
 * bug or a stolen session. These tests run on a real server with every
 * migration applied and pin down, row by row, what each role can see and write.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, connect, createUser, denied, sqlEnabled } from "./helpers";

type Outcome = number | "denied";

/** Row count visible to the current role, or "denied" when privileges/RLS refuse. */
async function count(client: pg.Client, sql: string, args: unknown[] = []): Promise<Outcome> {
  await client.query("savepoint count_probe");
  try {
    const res = await client.query<{ n: number }>(sql, args);
    await client.query("rollback to savepoint count_probe");
    return res.rows[0]!.n;
  } catch (error) {
    await client.query("rollback to savepoint count_probe").catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    if (/permission denied|row-level security/i.test(message)) return "denied";
    throw error;
  }
}

/** Tables that hold per-account rows, with a predicate selecting one account's rows. */
const OWNED: Array<{ table: string; owner: string }> = [
  { table: "profiles", owner: "id = $1" },
  { table: "user_credits", owner: "user_id = $1" },
  { table: "credit_ledger", owner: "user_id = $1" },
  { table: "credit_transactions", owner: "user_id = $1" },
  { table: "conversations", owner: "user_id = $1" },
  { table: "messages", owner: "conversation_id in (select id from public.conversations where user_id = $1)" },
  { table: "project_artifacts", owner: "conversation_id in (select id from public.conversations where user_id = $1)" },
  { table: "user_providers", owner: "user_id = $1" },
  { table: "user_models", owner: "user_id = $1" },
  { table: "routers", owner: "owner_user_id = $1" },
  { table: "router_members", owner: "router_id in (select id from public.routers where owner_user_id = $1)" },
  { table: "usage_events", owner: "user_id = $1" },
  { table: "user_tokens", owner: "user_id = $1" },
  { table: "user_sync_records", owner: "user_id = $1" },
];

/** Tables that only the API (service_role) is meant to read. */
const SERVICE_ONLY = [
  "provider_keys",
  "providers",
  "platform_providers",
  "app_settings",
  "admin_audit_logs",
  "credit_reservations",
  "credit_admin_ledger",
  "rate_limit_buckets",
];

describe.skipIf(!sqlEnabled)("account isolation", () => {
  let c: pg.Client;
  let a: string;
  let b: string;
  const conversationB: { id: string } = { id: "" };
  const tokenHash: Record<string, string> = {};

  beforeAll(async () => {
    c = await connect();
    a = await createUser(c, "iso-a");
    b = await createUser(c, "iso-b");
    // token_hash is globally unique; keep each run's fixtures distinct.
    tokenHash.A = `hash-A-${a}`;
    tokenHash.B = `hash-B-${b}`;
    for (const [user, tag] of [
      [a, "A"],
      [b, "B"],
    ] as const) {
      const conv = await c.query<{ id: string }>(
        "insert into public.conversations (user_id, title) values ($1, $2) returning id",
        [user, `conv-${tag}`],
      );
      const conversationId = conv.rows[0]!.id;
      if (tag === "B") conversationB.id = conversationId;
      await c.query("insert into public.messages (conversation_id, content, role) values ($1, $2, 'user')", [
        conversationId,
        `msg-${tag}`,
      ]);
      await c.query(
        "insert into public.project_artifacts (conversation_id, version, file_path, code_content, is_current) values ($1, 1, 'App.tsx', $2, true)",
        [conversationId, `code-${tag}`],
      );
      const provider = await c.query<{ id: string }>(
        "insert into public.user_providers (user_id, name, base_url, api_format, api_key_ciphertext) values ($1, $2, 'https://api.example.com/v1', 'openai', 'cipher') returning id",
        [user, `prov-${tag}`],
      );
      const model = await c.query<{ id: string }>(
        "insert into public.user_models (user_id, user_provider_id, upstream_id, display_name) values ($1, $2, $3, $3) returning id",
        [user, provider.rows[0]!.id, `model-${tag}`],
      );
      // A user-owned router must point at one of that user's own providers.
      const router = await c.query<{ id: string }>(
        "insert into public.routers (owner_user_id, user_provider_id, name, type, enabled) values ($1, $2, $3, 'free', true) returning id",
        [user, provider.rows[0]!.id, `router-${tag}`],
      );
      await c.query(
        "insert into public.router_members (router_id, user_model_id, position, enabled) values ($1, $2, 0, true)",
        [router.rows[0]!.id, model.rows[0]!.id],
      );
      await c.query(
        "insert into public.user_tokens (user_id, name, token_prefix, token_hash) values ($1, $2, 'oh_abc', $3)",
        [user, `tok-${tag}`, tokenHash[tag]!],
      );
      await c.query(
        "insert into public.user_sync_records (user_id, collection, record_id, payload, updated_at) values ($1, 'chats', $2, '{}'::jsonb, 1)",
        [user, `rec-${tag}`],
      );
      await c.query(
        "insert into public.usage_events (user_id, model_name, provider_name, prompt_tokens, completion_tokens, status) values ($1, $2, 'p', 1, 1, 'ok')",
        [user, `model-${tag}`],
      );
      await c.query(
        "insert into public.credit_transactions (user_id, conversation_id, amount, status, description) values ($1, $2, 1, 'settled', $3)",
        [user, conversationId, `tx-${tag}`],
      );
    }
  });
  afterAll(async () => {
    await c.end();
  });

  it("shows account A its own rows and never account B's", async () => {
    await asRole(c, "authenticated", a, async () => {
      for (const { table, owner } of OWNED) {
        const own = await count(c, `select count(*)::int as n from public.${table} where ${owner}`, [a]);
        const foreign = await count(c, `select count(*)::int as n from public.${table} where ${owner}`, [b]);
        // Own rows are readable except on the two tables the API manages on the
        // user's behalf (user_providers, user_models): those have no client
        // policy at all, so the browser sees nothing and cannot read key material.
        if (table === "user_providers" || table === "user_models") {
          expect(own === 0 || own === "denied", `${table}: ${String(own)}`).toBe(true);
        } else {
          expect(own, table).toBe(1);
        }
        expect(foreign === 0 || foreign === "denied", `${table}: ${String(foreign)}`).toBe(true);
      }
    });
  });

  it("shows an anonymous caller no account rows at all", async () => {
    await asRole(c, "anon", null, async () => {
      for (const { table } of [...OWNED, ...SERVICE_ONLY.map((name) => ({ table: name }))]) {
        const seen = await count(c, `select count(*)::int as n from public.${table}`);
        expect(seen === 0 || seen === "denied", `${table}: ${String(seen)}`).toBe(true);
      }
    });
  });

  it("shows a signed-in user nothing in the service-only tables", async () => {
    await asRole(c, "authenticated", a, async () => {
      for (const table of SERVICE_ONLY) {
        const seen = await count(c, `select count(*)::int as n from public.${table}`);
        expect(seen === 0 || seen === "denied", table).toBe(true);
      }
    });
  });

  it("refuses direct writes to balances, ledgers and reservations", async () => {
    await asRole(c, "authenticated", a, async () => {
      expect(await denied(c, () => c.query("update public.user_credits set balance = 9999 where user_id = $1", [a]))).toBe(
        true,
      );
      expect(
        await denied(c, () =>
          c.query("insert into public.credit_ledger (user_id, delta, reason) values ($1, 1000, 'free credits')", [a]),
        ),
      ).toBe(true);
      expect(
        await denied(c, () =>
          c.query("insert into public.credit_reservations (user_id, amount, status) values ($1, 1, 'reserved')", [a]),
        ),
      ).toBe(true);
    });
    expect(Number((await c.query<{ balance: string }>("select balance from public.user_credits where user_id = $1", [a])).rows[0]!.balance)).toBe(5);
  });

  it("lets a user change only their display name", async () => {
    await asRole(c, "authenticated", a, async () => {
      const own = await c.query("update public.profiles set display_name = 'Alice' where id = $1", [a]);
      expect(own.rowCount).toBe(1);
      // Self-promotion and credit edits are refused by column privileges.
      expect(await denied(c, () => c.query("update public.profiles set role = 'admin' where id = $1", [a]))).toBe(true);
      expect(await denied(c, () => c.query("update public.profiles set status = 'blocked' where id = $1", [a]))).toBe(
        true,
      );
      expect(await denied(c, () => c.query("update public.profiles set credits = 9999 where id = $1", [a]))).toBe(true);
      const inside = await c.query<{ role: string; status: string; credits: string; display_name: string }>(
        "select role, status, credits, display_name from public.profiles where id = $1",
        [a],
      );
      expect(inside.rows[0]).toMatchObject({
        role: "user",
        status: "active",
        credits: "5.000000",
        display_name: "Alice",
      });
    });
    // asRole rolls back, so the privileged columns are untouched outside it too.
    const outside = await c.query<{ role: string; status: string; credits: string }>(
      "select role, status, credits from public.profiles where id = $1",
      [a],
    );
    expect(outside.rows[0]).toMatchObject({ role: "user", status: "active", credits: "5.000000" });
  });

  it("refuses writes aimed at another account's rows", async () => {
    await asRole(c, "authenticated", a, async () => {
      const update = await c.query("update public.conversations set title = 'hijacked' where user_id = $1", [b]);
      expect(update.rowCount).toBe(0);
      expect(
        await denied(c, () => c.query("insert into public.conversations (user_id, title) values ($1, 'forged')", [b])),
      ).toBe(true);
      expect(
        await denied(c, () =>
          c.query("insert into public.messages (conversation_id, content, role) values ($1, 'forged', 'user')", [
            conversationB.id,
          ]),
        ),
      ).toBe(true);
      const del = await c.query("delete from public.messages where conversation_id = $1", [conversationB.id]);
      expect(del.rowCount).toBe(0);
    });
    const still = await c.query<{ n: number }>("select count(*)::int as n from public.messages where conversation_id = $1", [
      conversationB.id,
    ]);
    expect(still.rows[0]!.n).toBe(1);
  });

  it("keeps provider credentials unreadable from the client", async () => {
    await asRole(c, "authenticated", a, async () => {
      expect(await denied(c, () => c.query("select api_key_ciphertext from public.user_providers"))).toBe(true);
      expect(await denied(c, () => c.query("select api_key from public.user_providers"))).toBe(true);
      // user_tokens is readable by its owner (RLS), never across accounts.
      expect(await count(c, "select count(*)::int as n from public.user_tokens where user_id = $1", [b])).toBe(0);
      const own = await c.query<{ token_hash: string }>("select token_hash from public.user_tokens where user_id = $1", [
        a,
      ]);
      // A user may read their own token rows, but only the opaque hash is stored.
      expect(own.rows).toEqual([{ token_hash: tokenHash.A }]);
    });
  });

  it("refuses the credit, admin and rate-limit RPCs to signed-in and anonymous callers", async () => {
    for (const [role, sub] of [
      ["authenticated", a],
      ["anon", null],
    ] as const) {
      await asRole(c, role, sub, async () => {
        expect(await denied(c, () => c.query("select * from public.reserve_user_credits($1, 1, 0.01, null)", [a]))).toBe(
          true,
        );
        expect(
          await denied(c, () => c.query("select * from public.commit_credit_reservation($1, 1, 'x', null, 0, 0)", [a])),
        ).toBe(true);
        expect(
          await denied(c, () => c.query("select * from public.admin_adjust_user_credits($1, 'add', 100, 'x')", [a])),
        ).toBe(true);
        expect(
          await denied(c, () =>
            c.query("select * from public.admin_bulk_adjust_credits('reset_all', 100, 'x', null, 'b')"),
          ),
        ).toBe(true);
        expect(await denied(c, () => c.query("select * from public.check_rate_limit('s', 'k', 1, 60)"))).toBe(true);
        expect(await denied(c, () => c.query("select * from public.release_stale_credit_reservations()"))).toBe(true);
      });
    }
  });

  it("gives service_role (the API handlers) full visibility of both accounts", async () => {
    await asRole(c, "service_role", null, async () => {
      for (const { table, owner } of OWNED) {
        const fromA = await count(c, `select count(*)::int as n from public.${table} where ${owner}`, [a]);
        const fromB = await count(c, `select count(*)::int as n from public.${table} where ${owner}`, [b]);
        expect(fromA, table).toBe(1);
        expect(fromB, table).toBe(1);
      }
    });
  });
});
