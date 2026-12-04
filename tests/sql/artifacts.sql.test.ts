/**
 * Artifact versioning (migration 0017): one row per version, exactly one
 * current row, and appends that stay correct when they race.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, connect, createUser, denied, sqlEnabled } from "./helpers";

describe.skipIf(!sqlEnabled)("project artifacts", () => {
  let c: pg.Client;
  let user: string;
  let conversationId: string;

  beforeAll(async () => {
    c = await connect();
    user = await createUser(c, "artifacts");
    const conv = await c.query<{ id: string }>(
      "insert into public.conversations (user_id, title) values ($1, 'artifacts') returning id",
      [user],
    );
    conversationId = conv.rows[0]!.id;
  });
  afterAll(async () => {
    await c.end();
  });

  const append = (client: pg.Client, content: string) =>
    client.query<{ id: string; version: number; is_current: boolean }>(
      "select * from public.append_project_artifact($1, null, 'App.tsx', $2, '[]'::jsonb, 'react')",
      [conversationId, content],
    );

  it("appends sequential versions and keeps a single current row", async () => {
    const first = await append(c, "v1");
    expect(first.rows[0]).toMatchObject({ version: 1, is_current: true });
    const second = await append(c, "v2");
    expect(second.rows[0]).toMatchObject({ version: 2, is_current: true });

    const current = await c.query<{ n: number }>(
      "select count(*)::int as n from public.project_artifacts where conversation_id = $1 and is_current",
      [conversationId],
    );
    expect(current.rows[0]!.n).toBe(1);
  });

  it("produces unique, gapless versions when six saves race", async () => {
    const clients = await Promise.all(Array.from({ length: 6 }, () => connect()));
    try {
      const results = await Promise.all(clients.map((client, i) => append(client, `race-${i}`)));
      const versions = results.map((r) => r.rows[0]!.version).sort((x, y) => x - y);
      expect(versions).toEqual([3, 4, 5, 6, 7, 8]);
      expect(new Set(results.map((r) => r.rows[0]!.id)).size).toBe(6);

      const rows = await c.query<{ version: number; is_current: boolean }>(
        "select version, is_current from public.project_artifacts where conversation_id = $1 order by version",
        [conversationId],
      );
      expect(rows.rows.map((r) => r.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      const current = rows.rows.filter((r) => r.is_current);
      expect(current).toHaveLength(1);
      expect(current[0]!.version).toBe(8);
    } finally {
      await Promise.all(clients.map((client) => client.end()));
    }
  });

  it("rejects a duplicate version and a second current row at the index level", async () => {
    await expect(
      c.query(
        "insert into public.project_artifacts (conversation_id, version, file_path, code_content, is_current) values ($1, 1, 'x', 'dup', false)",
        [conversationId],
      ),
    ).rejects.toThrow(/unique/i);
    await expect(
      c.query(
        "insert into public.project_artifacts (conversation_id, version, file_path, code_content, is_current) values ($1, 99, 'x', 'second current', true)",
        [conversationId],
      ),
    ).rejects.toThrow(/unique/i);
  });

  it("activates an earlier version atomically", async () => {
    const target = await c.query<{ id: string }>(
      "select id from public.project_artifacts where conversation_id = $1 and version = 2",
      [conversationId],
    );
    const activated = await c.query<{ id: string; version: number; is_current: boolean }>(
      "select * from public.activate_project_artifact($1, $2)",
      [conversationId, target.rows[0]!.id],
    );
    expect(activated.rows[0]).toMatchObject({ version: 2, is_current: true });
    const current = await c.query<{ version: number }>(
      "select version from public.project_artifacts where conversation_id = $1 and is_current",
      [conversationId],
    );
    expect(current.rows).toEqual([{ version: 2 }]);
  });

  it("refuses artifacts from another conversation and unknown conversations", async () => {
    const other = await c.query<{ id: string }>(
      "insert into public.conversations (user_id, title) values ($1, 'other') returning id",
      [user],
    );
    const foreign = await c.query<{ id: string }>(
      "insert into public.project_artifacts (conversation_id, version, file_path, code_content, is_current) values ($1, 1, 'App.tsx', 'other', true) returning id",
      [other.rows[0]!.id],
    );
    await expect(
      c.query("select * from public.activate_project_artifact($1, $2)", [conversationId, foreign.rows[0]!.id]),
    ).rejects.toThrow(/does not belong/);
    await expect(
      c.query("select * from public.append_project_artifact($1, null, 'App.tsx', 'x', '[]'::jsonb, 'react')", [
        randomUUID(),
      ]),
    ).rejects.toThrow(/not found/);
  });

  it("keeps the artifact RPCs away from anon and authenticated", async () => {
    await asRole(c, "authenticated", user, async () => {
      expect(await denied(c, () => append(c, "forged"))).toBe(true);
      expect(
        await denied(c, () => c.query("select * from public.activate_project_artifact($1, $2)", [conversationId, randomUUID()])),
      ).toBe(true);
    });
  });
});
