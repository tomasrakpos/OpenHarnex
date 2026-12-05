/**
 * 0022 on real PostgreSQL: a default price for models without a usable price, where a price came from,
 * and a database that refuses a price of zero on both sides (a site model is never free).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, sqlEnabled } from "./helpers";

describe.skipIf(!sqlEnabled)("0022: default price and price origin", () => {
  let c: pg.Client;
  let providerId: string;
  let pricingId: string;

  beforeAll(async () => {
    c = await connect();
    const provider = await c.query<{ id: string }>(
      "insert into public.providers (name, base_url, api_format) values ($1, $2, 'openai') returning id",
      [`sql-test-0022-${Date.now()}`, "https://upstream.example.com/v1"],
    );
    providerId = provider.rows[0]!.id;
    const pricing = await c.query<{ id: string }>(
      `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source)
       values ($1, 'gpt-4o-mini', 0.15, 0.6, 'provider_pricing_page') returning id`,
      [providerId],
    );
    pricingId = pricing.rows[0]!.id;
  });
  afterAll(async () => {
    await c.query("delete from public.providers where id = $1", [providerId]);
    await c.end();
  });

  it("the default price starts at $1 in / $4 out per million tokens and can never be zero or negative", async () => {
    const row = await c.query<{ input: string; output: string }>(
      `select billing_default_input_price_per_mtok as input, billing_default_output_price_per_mtok as output
         from public.app_settings limit 1`,
    );
    expect(Number(row.rows[0]!.input)).toBe(1);
    expect(Number(row.rows[0]!.output)).toBe(4);

    for (const [column, value] of [
      ["billing_default_input_price_per_mtok", 0],
      ["billing_default_input_price_per_mtok", -1],
      ["billing_default_output_price_per_mtok", 0],
      ["billing_default_output_price_per_mtok", -0.5],
    ] as const) {
      await c.query("begin");
      await expect(c.query(`update public.app_settings set ${column} = $1`, [value])).rejects.toMatchObject({
        code: "23514",
        constraint: `app_settings_${column}_check`,
      });
      await c.query("rollback");
    }

    // An ordinary change is accepted (and undone, other suites read these settings).
    await c.query("begin");
    const changed = await c.query<{ input: string }>(
      "update public.app_settings set billing_default_input_price_per_mtok = 2.5 returning billing_default_input_price_per_mtok as input",
    );
    expect(Number(changed.rows[0]!.input)).toBe(2.5);
    await c.query("rollback");
  });

  it("a price is 'manual' unless it says otherwise, and only 'manual' or 'auto' exist", async () => {
    const stored = await c.query<{ price_origin: string }>("select price_origin from public.model_pricing where id = $1", [
      pricingId,
    ]);
    expect(stored.rows[0]!.price_origin).toBe("manual");

    const auto = await c.query<{ price_origin: string }>(
      "update public.model_pricing set price_origin = 'auto' where id = $1 returning price_origin",
      [pricingId],
    );
    expect(auto.rows[0]!.price_origin).toBe("auto");

    await expect(c.query("update public.model_pricing set price_origin = 'weird' where id = $1", [pricingId])).rejects.toMatchObject({
      code: "23514",
      constraint: "model_pricing_price_origin_check",
    });
    await c.query("update public.model_pricing set price_origin = 'manual' where id = $1", [pricingId]);
  });

  it("a price of zero on both sides is refused, whichever way it is written; one free side is fine", async () => {
    await expect(
      c.query("update public.model_pricing set input_price_per_mtok = 0, output_price_per_mtok = 0 where id = $1", [pricingId]),
    ).rejects.toMatchObject({ code: "23514", constraint: "model_pricing_not_free_check" });

    await expect(
      c.query(
        `insert into public.model_pricing (provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok, pricing_source)
         values ($1, 'free-both-sides', 0, 0, 'catalog')`,
        [providerId],
      ),
    ).rejects.toMatchObject({ code: "23514", constraint: "model_pricing_not_free_check" });

    // Embedding-style models are priced on one side only; that stays allowed.
    const oneSide = await c.query<{ input: string; output: string }>(
      "update public.model_pricing set input_price_per_mtok = 0.02, output_price_per_mtok = 0 where id = $1 returning input_price_per_mtok as input, output_price_per_mtok as output",
      [pricingId],
    );
    expect(Number(oneSide.rows[0]!.input)).toBe(0.02);
    expect(Number(oneSide.rows[0]!.output)).toBe(0);
  });
});
