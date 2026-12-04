-- ============================================================================
-- OpenHarnex — seed: harnex gateway prices and the credit conversion
--
-- NOT a migration. Prices are operator data: they are edited in the admin
-- panel (Pricing tab) and change whenever the gateway changes its rates. This
-- file only records what was applied to production on 2026-12-04, so the
-- change is reviewable and can be replayed on another environment.
--
-- Source of the prices: the gateway's own public model list,
--   https://coarena.ai/api/v1/models  ->  `pricing.prompt` / `pricing.completion`
--   / `pricing.input_cache_write`, read on 2026-12-04. These are the rates the
--   site is charged per token, not the upstream vendors' list prices (which
--   the same response lists under `list_pricing`).
--
-- Conversion: `credits_per_usd = 20` (one credit = $0.05), margin 0, every
-- multiplier 1.000. At that rate a simple message (1,200 input + 300 output
-- tokens) costs:
--   gpt-6-2-astra 0.259200 · ergo-1-0 0.025200 · gemini-3-8-flash 0.024300
--   deepseek-v4-1-flash-1017 0.008640 · gpt-6-luna 0.003240   credits
-- The most expensive enabled model is therefore well under 0.5 credit, and a
-- two-credit account can start a request on any of them.
--
-- Idempotent: re-running updates the same five rows (audited as updates) and
-- changes the conversion only when it is not already 20.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Credit conversion: 100 (one credit per cent) -> 20 (one credit per 5 cents)
-- ---------------------------------------------------------------------------
with before as (
  select credits_per_usd, billing_margin_percent, billing_credit_quantum,
         billing_min_request_credits, billing_missing_usage_policy, billing_estimate_chars_per_token
    from public.app_settings
   where id = true
), changed as (
  update public.app_settings
     set credits_per_usd = 20.000000,
         updated_at = now()
   where id = true
     and credits_per_usd <> 20.000000
  returning id
)
insert into public.admin_audit_logs (scope, level, provider_id, router_id, user_id, message, metadata)
select 'billing.settings.update', 'warn', null, null, null,
       'Credit conversion / margin settings updated.',
       jsonb_build_object(
         'actor', jsonb_build_object('mode', 'sql_seed', 'id', null, 'email', null),
         'before', jsonb_build_object(
           'creditsPerUsd', to_char(b.credits_per_usd, 'FM999999990.000000'),
           'marginPercent', to_char(b.billing_margin_percent, 'FM999999990.000'),
           'creditQuantum', to_char(b.billing_credit_quantum, 'FM999999990.000000'),
           'minRequestCredits', to_char(b.billing_min_request_credits, 'FM999999990.000000'),
           'missingUsagePolicy', b.billing_missing_usage_policy,
           'estimateCharsPerToken', to_char(b.billing_estimate_chars_per_token, 'FM999999990.00')),
         'after', jsonb_build_object(
           'creditsPerUsd', '20.000000',
           'marginPercent', to_char(b.billing_margin_percent, 'FM999999990.000'),
           'creditQuantum', to_char(b.billing_credit_quantum, 'FM999999990.000000'),
           'minRequestCredits', to_char(b.billing_min_request_credits, 'FM999999990.000000'),
           'missingUsagePolicy', b.billing_missing_usage_policy,
           'estimateCharsPerToken', to_char(b.billing_estimate_chars_per_token, 'FM999999990.00'))
       )
  from before b
 where exists (select 1 from changed);

-- ---------------------------------------------------------------------------
-- 2. The five enabled harnex models, at the gateway's own rates.
--    The gateway lists no cache-read rate for them, so cached prompt tokens
--    are priced at the prompt rate (which is what the site is charged).
-- ---------------------------------------------------------------------------
with provider as (
  select id from public.providers where name = 'harnex'
), seed (model_id, upstream_id, input_price, output_price, cached_price, cache_write_price, notes) as (
  values
    ('da8a2817-1cb2-4c90-b317-296803ce1b03'::uuid, 'deepseek-v4-1-flash-1017',
     0.180000::numeric, 0.720000::numeric, 0.180000::numeric, null::numeric,
     'Gateway rate read 2026-12-04 from coarena.ai/api/v1/models: $0.18 input / $0.72 output per MTok. No cache-read rate is listed, so cached prompt tokens are charged at the prompt rate. Upstream list price $0.30 / $1.20.'),
    ('eacc8df4-bc8b-43f6-b801-bb7c8ff1f405'::uuid, 'ergo-1-0',
     0.600000::numeric, 1.800000::numeric, 0.600000::numeric, 0.750000::numeric,
     'Gateway rate read 2026-12-04 from coarena.ai/api/v1/models: $0.60 input / $1.80 output per MTok, cache writes $0.75. No cache-read rate is listed, so cached prompt tokens are charged at the prompt rate. Upstream list price $1.00 / $3.00.'),
    ('12e145bb-6d92-4dd6-9050-285e896b6840'::uuid, 'gemini-3-8-flash',
     0.450000::numeric, 2.250000::numeric, 0.450000::numeric, null::numeric,
     'Gateway rate read 2026-12-04 from coarena.ai/api/v1/models: $0.45 input / $2.25 output per MTok. No cache-read rate is listed, so cached prompt tokens are charged at the prompt rate. Upstream list price $0.75 / $3.75 (promotional until 2026-12-31).'),
    ('a3742aa5-61ce-4af4-bfa1-53b25199d5e9'::uuid, 'gpt-6-luna',
     0.060000::numeric, 0.300000::numeric, 0.060000::numeric, null::numeric,
     'Gateway rate read 2026-12-04 from coarena.ai/api/v1/models: $0.06 input / $0.30 output per MTok. No cache-read rate is listed, so cached prompt tokens are charged at the prompt rate. The gateway bills requests with 272,000+ prompt tokens at $0.12 / $0.45; this registry has one price per model, so they are charged at the short-context rate.'),
    ('1dbcde1f-2994-45f5-88e5-18ce2e1081d9'::uuid, 'gpt-6-2-astra',
     4.800000::numeric, 24.000000::numeric, 4.800000::numeric, null::numeric,
     'Gateway rate read 2026-12-04 from coarena.ai/api/v1/models: $4.80 input / $24.00 output per MTok. No cache-read rate is listed, so cached prompt tokens are charged at the prompt rate. The gateway bills requests with 272,000+ prompt tokens at $9.60 / $36.00; this registry has one price per model, so they are charged at the short-context rate.')
), before as (
  select mp.id, mp.provider_id, mp.upstream_id, mp.input_price_per_mtok, mp.output_price_per_mtok,
         mp.cached_input_price_per_mtok, mp.cache_write_price_per_mtok, mp.pricing_source,
         mp.last_verified_at, mp.enabled, mp.use_provider_reported_cost, mp.credit_multiplier
    from public.model_pricing mp
    cross join provider p
   where mp.provider_id = p.id
), upserted as (
  insert into public.model_pricing (
    provider_id, model_id, upstream_id,
    input_price_per_mtok, output_price_per_mtok, cached_input_price_per_mtok, cache_write_price_per_mtok,
    reasoning_price_per_mtok, other_prices, currency, pricing_source, last_verified_at,
    enabled, use_provider_reported_cost, notes, credit_multiplier
  )
  select p.id, s.model_id, s.upstream_id,
         s.input_price, s.output_price, s.cached_price, s.cache_write_price,
         null, '{}'::jsonb, 'USD', 'gateway_model_list', '2026-12-04 00:00:00+00'::timestamptz,
         true, false, s.notes, 1.000
    from seed s
    cross join provider p
  on conflict (provider_id, upstream_id) do update set
    model_id = excluded.model_id,
    input_price_per_mtok = excluded.input_price_per_mtok,
    output_price_per_mtok = excluded.output_price_per_mtok,
    cached_input_price_per_mtok = excluded.cached_input_price_per_mtok,
    cache_write_price_per_mtok = excluded.cache_write_price_per_mtok,
    pricing_source = excluded.pricing_source,
    last_verified_at = excluded.last_verified_at,
    enabled = true,
    use_provider_reported_cost = false,
    notes = excluded.notes,
    credit_multiplier = excluded.credit_multiplier,
    updated_at = now()
  returning id, provider_id, upstream_id, input_price_per_mtok, output_price_per_mtok,
            cached_input_price_per_mtok, cache_write_price_per_mtok, reasoning_price_per_mtok,
            other_prices, pricing_source, last_verified_at, enabled, use_provider_reported_cost,
            credit_multiplier, (xmax = 0) as inserted
)
insert into public.admin_audit_logs (scope, level, provider_id, router_id, user_id, message, metadata)
select case when u.inserted then 'billing.pricing.create' else 'billing.pricing.update' end,
       'warn', u.provider_id, null, null,
       (case when u.inserted then 'Price created for harnex / ' else 'Price updated for harnex / ' end)
         || u.upstream_id || '.',
       jsonb_build_object(
         'actor', jsonb_build_object('mode', 'sql_seed', 'id', null, 'email', null),
         'pricingId', u.id,
         'before', case when u.inserted then null else jsonb_build_object(
           'providerId', b.provider_id,
           'upstreamId', b.upstream_id,
           'inputPerMtok', to_char(b.input_price_per_mtok, 'FM999999990.000000'),
           'outputPerMtok', to_char(b.output_price_per_mtok, 'FM999999990.000000'),
           'cachedInputPerMtok', case when b.cached_input_price_per_mtok is null then null
                                      else to_char(b.cached_input_price_per_mtok, 'FM999999990.000000') end,
           'cacheWritePerMtok', case when b.cache_write_price_per_mtok is null then null
                                     else to_char(b.cache_write_price_per_mtok, 'FM999999990.000000') end,
           'pricingSource', b.pricing_source,
           'lastVerifiedAt', b.last_verified_at,
           'enabled', b.enabled,
           'useProviderReportedCost', b.use_provider_reported_cost,
           'creditMultiplier', to_char(b.credit_multiplier, 'FM999999990.000')
         ) end,
         'after', jsonb_build_object(
           'providerId', u.provider_id,
           'upstreamId', u.upstream_id,
           'inputPerMtok', to_char(u.input_price_per_mtok, 'FM999999990.000000'),
           'outputPerMtok', to_char(u.output_price_per_mtok, 'FM999999990.000000'),
           'cachedInputPerMtok', to_char(u.cached_input_price_per_mtok, 'FM999999990.000000'),
           'cacheWritePerMtok', case when u.cache_write_price_per_mtok is null then null
                                     else to_char(u.cache_write_price_per_mtok, 'FM999999990.000000') end,
           'reasoningPerMtok', null,
           'otherPrices', u.other_prices,
           'pricingSource', u.pricing_source,
           'lastVerifiedAt', u.last_verified_at,
           'enabled', u.enabled,
           'useProviderReportedCost', u.use_provider_reported_cost,
           'creditMultiplier', to_char(u.credit_multiplier, 'FM999999990.000')
         )
       )
  from upserted u
  left join before b on b.id = u.id;

commit;
