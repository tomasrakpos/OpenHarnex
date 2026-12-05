-- ============================================================================
-- OpenHarnex — 0022 default price for unpriced models + where a price came from
--
-- Every site model consumes credits; only a user's own key is free. A model
-- that has no usable price (nothing in the registry, or a price of zero that
-- only says "the provider gives it away") is no longer refused and never free:
-- it is billed at a default price and the usage row says so
-- (`billing_flags` has `price_estimated:*`, `pricing_id` is NULL).
--
--   * `app_settings.billing_default_input_price_per_mtok`
--     `app_settings.billing_default_output_price_per_mtok`
--     USD per million tokens, greater than 0, defaults 1 and 4. Edited in the
--     admin panel (Pricing -> Advanced). A zero would make every unpriced model
--     free, so the CHECK refuses it and the application ignores it too.
--   * `model_pricing.price_origin` — 'manual' (an administrator typed the price;
--     the automatic update never overwrites it) or 'auto' (read from the
--     provider's own model list or a public catalog; the update may refresh it).
--     Every row that exists today is 'manual'.
--   * `model_pricing` can no longer hold a price of zero on both sides.
--
-- Additive and non-destructive: no balance, ledger row, usage row or existing
-- price is changed. Two columns with defaults on `app_settings`, one on
-- `model_pricing`, one extra CHECK that the existing rows already satisfy, and a
-- corrected table comment. It requires 0018 and 0019.
--
-- Rollback (only together with an application rollback):
--   begin;
--     alter table public.model_pricing drop constraint if exists model_pricing_not_free_check;
--     alter table public.model_pricing drop column if exists price_origin;
--     alter table public.app_settings
--       drop column if exists billing_default_input_price_per_mtok,
--       drop column if exists billing_default_output_price_per_mtok;
--   commit;
-- ============================================================================

begin;

alter table public.app_settings
  add column if not exists billing_default_input_price_per_mtok numeric(18, 6) not null default 1.000000
    check (billing_default_input_price_per_mtok > 0),
  add column if not exists billing_default_output_price_per_mtok numeric(18, 6) not null default 4.000000
    check (billing_default_output_price_per_mtok > 0);

comment on column public.app_settings.billing_default_input_price_per_mtok is
  'USD per million input tokens billed for a model that has no usable price (never 0).';
comment on column public.app_settings.billing_default_output_price_per_mtok is
  'USD per million output tokens billed for a model that has no usable price (never 0).';

alter table public.model_pricing
  add column if not exists price_origin text not null default 'manual'
    check (price_origin in ('manual', 'auto'));

comment on column public.model_pricing.price_origin is
  'manual = typed by an administrator (never overwritten automatically); auto = read from the provider model list or a public catalog and refreshed by the price update.';

-- A price of zero on both sides would make the model free. Added as a CHECK so
-- the database refuses it whatever writes the row.
alter table public.model_pricing drop constraint if exists model_pricing_not_free_check;
alter table public.model_pricing
  add constraint model_pricing_not_free_check
    check (input_price_per_mtok > 0 or output_price_per_mtok > 0);

comment on table public.model_pricing is
  'Per-model prices in USD per million tokens. A request is billed with the row matching (provider_id, upstream_id). No usable row (none, disabled, or free) means the default price from app_settings is billed and flagged price_estimated; a site model is never free.';

commit;
