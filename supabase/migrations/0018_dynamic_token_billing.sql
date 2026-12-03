-- ============================================================================
-- OpenHarnex — 0018 dynamic token-based billing
--
-- Replaces the fixed per-request credit formula with a model-aware,
-- usage-based engine:
--
--   * `model_pricing` — one row per (provider, exact upstream model id) with
--     input / output / cached-input / cache-write / reasoning prices per million
--     tokens, additional billable categories, currency, source and last-verified
--     date. A model without an enabled row cannot be billed; there is no
--     default price anywhere in the schema or the application.
--   * `provider_billing_policies` — per-provider missing-usage policy, price
--     adjustment and optional minimum request charge.
--   * `app_settings` — credit conversion (credits per USD), business margin,
--     minimum billable precision (quantum), optional minimum request charge,
--     the default missing-usage policy and the fallback estimator's
--     chars-per-token constant.
--   * `usage_events` / `credit_ledger` / `credit_reservations` — the auditable
--     record of every request: tokens per category, monetary cost, applied
--     conversion and margin, final credits, usage source (actual / partial /
--     estimated / none) and settlement status (settled / uncertain / released).
--   * `settle_credit_reservation()` — ONE transaction that charges the exact
--     amount, writes the ledger row and the usage event, and answers a replay
--     with the amount already charged (a retry can never charge twice).
--
-- Additive and non-destructive: no table, column or row is deleted, no balance
-- is changed, no RLS is disabled. Credit history (`credit_ledger`,
-- `credit_reservations`, `usage_events`) is preserved as-is; existing columns
-- are only widened from 4 to 6 decimals, which cannot lose data.
--
-- The legacy per-request settings (`min_credits_per_request`,
-- `max_credits_per_request`, `credit_input_rate`, `credit_output_rate`) and
-- `catalog_models.model_weight` are kept for history and for older builds, but
-- the dynamic engine does not read them: a charge is never clamped to a
-- per-request ceiling and never scaled by a model multiplier.
--
-- Rollback (only together with an application rollback):
--   begin;
--     drop function if exists public.settle_credit_reservation(uuid, numeric, text, uuid, integer, integer, text, uuid, jsonb);
--     drop function if exists public.billing_uuid(text);
--     drop function if exists public.billing_numeric(text);
--     drop function if exists public.billing_int(text);
--     drop index if exists public.usage_events_request_uidx;
--     drop index if exists public.credit_ledger_reservation_uidx;
--     drop table if exists public.provider_billing_policies;
--     drop table if exists public.model_pricing;
--     alter table public.usage_events
--       drop column if exists request_id, drop column if exists upstream_model_id,
--       drop column if exists pricing_id, drop column if exists reservation_id,
--       drop column if exists cached_tokens, drop column if exists reasoning_tokens,
--       drop column if exists cache_write_tokens, drop column if exists other_tokens,
--       drop column if exists cost_usd, drop column if exists provider_reported_cost_usd,
--       drop column if exists estimated_cost_usd, drop column if exists estimated_credits,
--       drop column if exists credits_per_usd, drop column if exists margin_percent,
--       drop column if exists price_adjustment_percent, drop column if exists usage_source,
--       drop column if exists settlement_status, drop column if exists billing_flags;
--     alter table public.credit_ledger
--       drop column if exists reservation_id, drop column if exists cost_usd,
--       drop column if exists usage_source, drop column if exists settlement_status;
--     alter table public.credit_reservations drop column if exists settled_amount;
--     alter table public.app_settings
--       drop column if exists credits_per_usd, drop column if exists billing_margin_percent,
--       drop column if exists billing_credit_quantum, drop column if exists billing_min_request_credits,
--       drop column if exists billing_missing_usage_policy, drop column if exists billing_estimate_chars_per_token;
--     -- re-apply the 0017 bodies of reserve_user_credits / release_credit_reservation
--     -- and the 0016 body of commit_credit_reservation.
--   commit;
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Pricing registry
-- ---------------------------------------------------------------------------
create table if not exists public.model_pricing (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.providers (id) on delete cascade,
  model_id uuid references public.catalog_models (id) on delete set null,
  upstream_id text not null,
  input_price_per_mtok numeric(18, 6) not null check (input_price_per_mtok >= 0),
  output_price_per_mtok numeric(18, 6) not null check (output_price_per_mtok >= 0),
  cached_input_price_per_mtok numeric(18, 6) check (cached_input_price_per_mtok >= 0),
  cache_write_price_per_mtok numeric(18, 6) check (cache_write_price_per_mtok >= 0),
  reasoning_price_per_mtok numeric(18, 6) check (reasoning_price_per_mtok >= 0),
  other_prices jsonb not null default '{}'::jsonb,
  currency text not null default 'USD' check (currency = 'USD'),
  pricing_source text not null,
  last_verified_at timestamptz,
  enabled boolean not null default true,
  use_provider_reported_cost boolean not null default false,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider_id, upstream_id)
);

create index if not exists model_pricing_model_idx on public.model_pricing (model_id);
create index if not exists model_pricing_enabled_idx
  on public.model_pricing (provider_id, upstream_id) where enabled;

comment on table public.model_pricing is
  'Per-model prices in USD per million tokens. A request is billed with the row matching (provider_id, upstream_id); no row means the request is refused, never billed at a default.';
comment on column public.model_pricing.cached_input_price_per_mtok is
  'NULL = not configured. Reported cached tokens then fall back to the input price and the settlement is flagged uncertain.';
comment on column public.model_pricing.reasoning_price_per_mtok is
  'Only used when the provider reports reasoning OUTSIDE the output token count (Gemini thoughts). NULL falls back to the output price, flagged uncertain.';
comment on column public.model_pricing.use_provider_reported_cost is
  'When true and the provider reports its own USD cost (OpenRouter usage.cost), that amount is charged instead of the registry prices.';

alter table public.model_pricing enable row level security;
-- No policies: prices are operator data, read and written only through the
-- service-role admin API.
revoke all on public.model_pricing from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Provider billing policies
-- ---------------------------------------------------------------------------
create table if not exists public.provider_billing_policies (
  provider_id uuid primary key references public.providers (id) on delete cascade,
  missing_usage_policy text
    check (missing_usage_policy in ('estimate_conservative', 'charge_reservation', 'release')),
  price_adjustment_percent numeric(7, 3) not null default 0
    check (price_adjustment_percent >= -100 and price_adjustment_percent <= 1000),
  min_request_credits numeric(14, 6) check (min_request_credits >= 0),
  notes text,
  updated_at timestamptz not null default now()
);

comment on table public.provider_billing_policies is
  'Per-provider overrides: what to do when the upstream does not report usage, a justified price adjustment (e.g. a gateway fee) and an optional minimum request charge.';

alter table public.provider_billing_policies enable row level security;
revoke all on public.provider_billing_policies from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Conversion and fallback settings
-- ---------------------------------------------------------------------------
alter table public.app_settings
  add column if not exists credits_per_usd numeric(18, 6) not null default 100.000000
    check (credits_per_usd > 0),
  add column if not exists billing_margin_percent numeric(7, 3) not null default 0
    check (billing_margin_percent >= 0 and billing_margin_percent <= 1000),
  add column if not exists billing_credit_quantum numeric(14, 6) not null default 0.000001
    check (billing_credit_quantum > 0),
  add column if not exists billing_min_request_credits numeric(14, 6) not null default 0
    check (billing_min_request_credits >= 0),
  add column if not exists billing_missing_usage_policy text not null default 'estimate_conservative'
    check (billing_missing_usage_policy in ('estimate_conservative', 'charge_reservation', 'release')),
  add column if not exists billing_estimate_chars_per_token numeric(6, 2) not null default 2.50
    check (billing_estimate_chars_per_token >= 1 and billing_estimate_chars_per_token <= 8);

comment on column public.app_settings.credits_per_usd is
  'Credit-to-cost conversion: credits charged per 1 USD of provider cost (100 = one credit per cent).';
comment on column public.app_settings.billing_margin_percent is
  'Business margin added on top of provider cost: credits = cost_usd * credits_per_usd * (1 + margin/100).';
comment on column public.app_settings.billing_credit_quantum is
  'Minimum billable precision: every charge is rounded to a multiple of this value.';
comment on column public.app_settings.billing_missing_usage_policy is
  'Default when an upstream does not report usage: estimate_conservative (charge the documented estimate, mark uncertain), charge_reservation (charge the whole hold, mark uncertain) or release (charge nothing, mark uncertain).';

-- ---------------------------------------------------------------------------
-- 4. Six-decimal credits
--    Widening never rewrites a value. Postgres refuses to change the type of a
--    column used by a CHECK constraint or by a trigger definition, so those
--    are dropped first and re-created with the same predicates afterwards.
-- ---------------------------------------------------------------------------
drop trigger if exists on_user_credits_changed on public.user_credits;

alter table public.user_credits        drop constraint if exists user_credits_balance_check;
alter table public.profiles            drop constraint if exists profiles_credits_check;
alter table public.credit_reservations drop constraint if exists credit_reservations_amount_check;
alter table public.credit_reservations drop constraint if exists credit_reservations_status_check;
alter table public.usage_events        drop constraint if exists usage_events_credits_charged_check;
alter table public.app_settings        drop constraint if exists app_settings_check;
alter table public.app_settings        drop constraint if exists app_settings_default_signup_credits_check;
alter table public.app_settings        drop constraint if exists app_settings_min_credits_per_request_check;

alter table public.user_credits        alter column balance type numeric(14, 6);
alter table public.profiles            alter column credits type numeric(14, 6);
alter table public.credit_reservations alter column amount  type numeric(14, 6);
alter table public.credit_ledger       alter column delta   type numeric(14, 6);
alter table public.usage_events        alter column credits_charged type numeric(14, 6);
alter table public.credit_admin_ledger alter column old_balance type numeric(14, 6);
alter table public.credit_admin_ledger alter column new_balance type numeric(14, 6);
alter table public.credit_admin_ledger alter column delta       type numeric(14, 6);
alter table public.app_settings        alter column default_signup_credits type numeric(14, 6);
alter table public.app_settings        alter column min_credits_per_request type numeric(14, 6);
alter table public.app_settings        alter column max_credits_per_request type numeric(14, 6);
do $$
begin
  if to_regclass('public.credit_transactions') is not null then
    execute 'alter table public.credit_transactions alter column amount type numeric(14, 6)';
  end if;
end;
$$;

alter table public.user_credits
  add constraint user_credits_balance_check check (balance >= 0);
alter table public.profiles
  add constraint profiles_credits_check check (credits >= 0);
alter table public.credit_reservations
  add constraint credit_reservations_amount_check check (amount > 0);
-- `uncertain`: charged from an estimate or with a fallback price; the amount is
-- real, the usage behind it is not confirmed.
alter table public.credit_reservations
  add constraint credit_reservations_status_check
  check (status in ('reserved', 'committed', 'released', 'uncertain'));
alter table public.usage_events
  add constraint usage_events_credits_charged_check check (credits_charged >= 0);
alter table public.app_settings
  add constraint app_settings_check check (max_credits_per_request >= min_credits_per_request);
alter table public.app_settings
  add constraint app_settings_default_signup_credits_check check (default_signup_credits >= 0);
alter table public.app_settings
  add constraint app_settings_min_credits_per_request_check check (min_credits_per_request >= 0);

create trigger on_user_credits_changed
  after update of balance on public.user_credits
  for each row execute function public.sync_profile_credit_mirror();

-- ---------------------------------------------------------------------------
-- 5. Auditable usage record
-- ---------------------------------------------------------------------------
alter table public.credit_reservations
  add column if not exists settled_amount numeric(14, 6);

alter table public.credit_ledger
  add column if not exists reservation_id uuid,
  add column if not exists cost_usd numeric(20, 12),
  add column if not exists usage_source text
    check (usage_source in ('actual', 'partial', 'estimated', 'none')),
  add column if not exists settlement_status text
    check (settlement_status in ('settled', 'uncertain', 'released', 'pending', 'failed'));

create unique index if not exists credit_ledger_reservation_uidx
  on public.credit_ledger (reservation_id) where reservation_id is not null;

alter table public.usage_events
  add column if not exists request_id uuid,
  add column if not exists upstream_model_id text,
  add column if not exists pricing_id uuid references public.model_pricing (id) on delete set null,
  add column if not exists reservation_id uuid,
  add column if not exists cached_tokens integer not null default 0 check (cached_tokens >= 0),
  add column if not exists reasoning_tokens integer not null default 0 check (reasoning_tokens >= 0),
  add column if not exists cache_write_tokens integer not null default 0 check (cache_write_tokens >= 0),
  add column if not exists other_tokens jsonb not null default '{}'::jsonb,
  add column if not exists cost_usd numeric(20, 12),
  add column if not exists provider_reported_cost_usd numeric(20, 12),
  add column if not exists estimated_cost_usd numeric(20, 12),
  add column if not exists estimated_credits numeric(14, 6),
  add column if not exists credits_per_usd numeric(18, 6),
  add column if not exists margin_percent numeric(7, 3),
  add column if not exists price_adjustment_percent numeric(7, 3),
  add column if not exists usage_source text
    check (usage_source in ('actual', 'partial', 'estimated', 'none')),
  add column if not exists settlement_status text
    check (settlement_status in ('settled', 'uncertain', 'released', 'pending', 'failed', 'not_billed')),
  add column if not exists billing_flags jsonb not null default '[]'::jsonb;

-- One usage row per request. NULL request ids (rows written before 0018) stay
-- distinct, so the index can be added to a live table without touching history.
create unique index if not exists usage_events_request_uidx on public.usage_events (request_id);
create index if not exists usage_events_settlement_idx
  on public.usage_events (settlement_status, created_at desc);

comment on column public.usage_events.usage_source is
  'actual = provider reported input and output; partial = one of them was estimated; estimated = both; none = nothing to bill.';
comment on column public.usage_events.settlement_status is
  'settled = exact charge; uncertain = charged from an estimate or a fallback price; released = hold released, nothing charged; pending = charge not yet confirmed; not_billed = BYOK.';

-- ---------------------------------------------------------------------------
-- 6. Safe casts for the JSON usage payload
-- ---------------------------------------------------------------------------
create or replace function public.billing_uuid(p_value text)
returns uuid
language sql
immutable
set search_path = public
as $$
  select case
    when p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_value::uuid
    else null
  end;
$$;

create or replace function public.billing_numeric(p_value text)
returns numeric
language sql
immutable
set search_path = public
as $$
  select case
    when p_value ~ '^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)$' then p_value::numeric
    else null
  end;
$$;

create or replace function public.billing_int(p_value text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case
    when p_value ~ '^[0-9]{1,9}$' then p_value::integer
    else null
  end;
$$;

revoke all on function public.billing_uuid(text) from public, anon, authenticated;
revoke all on function public.billing_numeric(text) from public, anon, authenticated;
revoke all on function public.billing_int(text) from public, anon, authenticated;
grant execute on function public.billing_uuid(text) to service_role;
grant execute on function public.billing_numeric(text) to service_role;
grant execute on function public.billing_int(text) to service_role;

-- ---------------------------------------------------------------------------
-- 7. reserve_user_credits at 6 decimals (same signature and guarantees as 0017)
-- ---------------------------------------------------------------------------
create or replace function public.reserve_user_credits(
  p_user uuid,
  p_amount numeric,
  p_min_required numeric default 0.01,
  p_request_id uuid default null
)
returns table (
  ok boolean,
  reservation_id uuid,
  reserved_amount numeric,
  available_balance numeric,
  balance numeric
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_balance numeric(14, 6);
  v_reserved numeric(14, 6);
  v_available numeric(14, 6);
  v_min numeric(14, 6) := greatest(0, round(coalesce(p_min_required, 0.01)::numeric, 6));
  v_requested numeric(14, 6) := greatest(v_min, round(coalesce(p_amount, v_min)::numeric, 6));
  v_hold numeric(14, 6);
  v_res_id uuid;
  v_existing public.credit_reservations%rowtype;
begin
  -- Idempotency: a retry of the same request reuses its reservation instead of
  -- holding twice (or failing on the unique index). The existing row is
  -- returned whatever its status, so the application MUST mint a fresh
  -- request id for every attempt and never pass a client-supplied one: a reused
  -- id would get a finalized reservation back and settle it as a replay, which
  -- would make the second upstream call free.
  if p_request_id is not null then
    select * into v_existing
    from public.credit_reservations cr
    where cr.user_id = p_user and cr.request_id = p_request_id
    order by cr.created_at desc
    limit 1
    for update;

    if found then
      select uc.balance into v_balance
      from public.user_credits uc
      where uc.user_id = p_user;
      v_balance := coalesce(v_balance, 0);

      select coalesce(sum(cr.amount), 0) into v_reserved
      from public.credit_reservations cr
      where cr.user_id = p_user and cr.status = 'reserved';

      return query select
        true,
        v_existing.id,
        v_existing.amount,
        greatest(0, round((v_balance - v_reserved)::numeric, 6)),
        v_balance;
      return;
    end if;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = p_user
  for update;

  if not found then
    return query select false, null::uuid, 0::numeric, 0::numeric, 0::numeric;
    return;
  end if;

  update public.credit_reservations cr
  set status = 'released'
  where cr.user_id = p_user
    and cr.status = 'reserved'
    and cr.created_at < now() - interval '30 minutes';

  select coalesce(sum(cr.amount), 0) into v_reserved
  from public.credit_reservations cr
  where cr.user_id = p_user and cr.status = 'reserved';

  v_available := greatest(0, round((v_balance - v_reserved)::numeric, 6));

  if v_available < v_min then
    return query select false, null::uuid, 0::numeric, v_available, v_balance;
    return;
  end if;

  v_hold := least(v_requested, v_available);

  if v_hold <= 0 then
    return query select false, null::uuid, 0::numeric, v_available, v_balance;
    return;
  end if;

  begin
    insert into public.credit_reservations (user_id, amount, status, request_id)
    values (p_user, v_hold, 'reserved', p_request_id)
    returning credit_reservations.id into v_res_id;
  exception
    when unique_violation then
      select * into v_existing
      from public.credit_reservations cr
      where cr.user_id = p_user and cr.request_id = p_request_id
      order by cr.created_at desc
      limit 1;
      if found then
        select uc.balance into v_balance
        from public.user_credits uc
        where uc.user_id = p_user;
        v_balance := coalesce(v_balance, 0);

        select coalesce(sum(cr.amount), 0) into v_reserved
        from public.credit_reservations cr
        where cr.user_id = p_user and cr.status = 'reserved';

        return query select
          true,
          v_existing.id,
          v_existing.amount,
          greatest(0, round((v_balance - v_reserved)::numeric, 6)),
          v_balance;
        return;
      end if;
      raise;
  end;

  return query select
    true,
    v_res_id,
    v_hold,
    greatest(0, round((v_available - v_hold)::numeric, 6)),
    v_balance;
end;
$$;

revoke all on function public.reserve_user_credits(uuid, numeric, numeric, uuid) from public, anon, authenticated;
grant execute on function public.reserve_user_credits(uuid, numeric, numeric, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 8. settle_credit_reservation: charge + ledger + usage event, atomically
-- ---------------------------------------------------------------------------
create or replace function public.settle_credit_reservation(
  p_reservation_id uuid,
  p_actual_amount numeric,
  p_reason text default 'chat_usage',
  p_model_id uuid default null,
  p_tokens_in integer default 0,
  p_tokens_out integer default 0,
  p_settlement_status text default 'settled',
  p_request_id uuid default null,
  p_usage jsonb default '{}'::jsonb
)
returns table (
  charged numeric,
  balance numeric,
  settlement_status text,
  replayed boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.credit_reservations%rowtype;
  v_balance numeric(14, 6);
  v_actual numeric(14, 6) := greatest(0, round(coalesce(p_actual_amount, 0)::numeric, 6));
  v_charge numeric(14, 6);
  v_status text := case
    when lower(coalesce(trim(p_settlement_status), '')) = 'uncertain' then 'uncertain'
    else 'settled'
  end;
  v_final_status text;
  -- The reservation keeps its own vocabulary ('committed'); the settlement
  -- status returned to the caller and stored on the ledger/usage rows is
  -- 'settled' or 'uncertain'.
  v_res_status text := case when v_status = 'uncertain' then 'uncertain' else 'committed' end;
  v_request_id uuid;
  v_recorded numeric(14, 6);
begin
  select * into v_res
  from public.credit_reservations cr
  where cr.id = p_reservation_id
  for update;

  if not found then
    return query select 0::numeric, 0::numeric, 'missing'::text, false;
    return;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = v_res.user_id
  for update;

  if not found then
    v_balance := 0;
  end if;

  v_request_id := coalesce(v_res.request_id, p_request_id);

  -- Replay: a finalized reservation is never charged again. The amount that
  -- was recorded is reported so a lost response followed by a retry looks the
  -- same to the caller as the first, successful call.
  if v_res.status <> 'reserved' then
    select coalesce(-cl.delta, 0) into v_recorded
    from public.credit_ledger cl
    where cl.reservation_id = v_res.id and cl.delta < 0
    order by cl.created_at desc
    limit 1;

    return query select
      coalesce(v_recorded, 0)::numeric,
      v_balance,
      case v_res.status when 'committed' then 'settled' else v_res.status end,
      true;
    return;
  end if;

  -- The charge is bounded by the balance, never by the hold: a reply that cost
  -- more than was reserved is still billed for what it used.
  v_charge := least(v_balance, v_actual);

  if v_charge > 0 then
    v_balance := greatest(0, round((v_balance - v_charge)::numeric, 6));

    update public.user_credits
    set balance = v_balance, updated_at = now()
    where user_id = v_res.user_id;

    update public.profiles
    set credits = v_balance
    where id = v_res.user_id;

    v_final_status := v_status;

    update public.credit_reservations
    set status = v_res_status, settled_amount = v_charge
    where id = v_res.id;

    insert into public.credit_ledger (
      user_id, delta, reason, model_id, tokens_in, tokens_out,
      request_id, reservation_id, cost_usd, usage_source, settlement_status
    )
    values (
      v_res.user_id,
      -v_charge,
      coalesce(nullif(trim(p_reason), ''), 'chat_usage'),
      p_model_id,
      greatest(0, coalesce(p_tokens_in, 0)),
      greatest(0, coalesce(p_tokens_out, 0)),
      v_request_id,
      v_res.id,
      public.billing_numeric(p_usage->>'cost_usd'),
      nullif(p_usage->>'usage_source', ''),
      v_final_status
    );
  else
    v_final_status := 'released';

    update public.credit_reservations
    set status = 'released', settled_amount = 0
    where id = v_res.id;
  end if;

  -- The usage record is part of the same transaction, so a charge can never
  -- exist without its audit row, and a retry cannot write a second one.
  if p_usage is not null and p_usage <> '{}'::jsonb and v_request_id is not null then
    insert into public.usage_events (
      user_id, provider_id, model_id, model_name, provider_name,
      prompt_tokens, completion_tokens, status, latency_ms,
      billing_source, credits_charged, user_provider_id,
      request_id, upstream_model_id, pricing_id, reservation_id,
      cached_tokens, reasoning_tokens, cache_write_tokens, other_tokens,
      cost_usd, provider_reported_cost_usd, estimated_cost_usd, estimated_credits,
      credits_per_usd, margin_percent, price_adjustment_percent,
      usage_source, settlement_status, billing_flags
    )
    values (
      v_res.user_id,
      public.billing_uuid(p_usage->>'provider_id'),
      public.billing_uuid(p_usage->>'model_id'),
      coalesce(nullif(p_usage->>'model_name', ''), ''),
      coalesce(nullif(p_usage->>'provider_name', ''), ''),
      coalesce(public.billing_int(p_usage->>'prompt_tokens'), 0),
      coalesce(public.billing_int(p_usage->>'completion_tokens'), 0),
      coalesce(nullif(p_usage->>'status', ''), 'ok'),
      public.billing_int(p_usage->>'latency_ms'),
      coalesce(nullif(p_usage->>'billing_source', ''), 'site'),
      v_charge,
      public.billing_uuid(p_usage->>'user_provider_id'),
      v_request_id,
      nullif(p_usage->>'upstream_model_id', ''),
      public.billing_uuid(p_usage->>'pricing_id'),
      v_res.id,
      coalesce(public.billing_int(p_usage->>'cached_tokens'), 0),
      coalesce(public.billing_int(p_usage->>'reasoning_tokens'), 0),
      coalesce(public.billing_int(p_usage->>'cache_write_tokens'), 0),
      coalesce(p_usage->'other_tokens', '{}'::jsonb),
      public.billing_numeric(p_usage->>'cost_usd'),
      public.billing_numeric(p_usage->>'provider_reported_cost_usd'),
      public.billing_numeric(p_usage->>'estimated_cost_usd'),
      public.billing_numeric(p_usage->>'estimated_credits'),
      public.billing_numeric(p_usage->>'credits_per_usd'),
      public.billing_numeric(p_usage->>'margin_percent'),
      public.billing_numeric(p_usage->>'price_adjustment_percent'),
      nullif(p_usage->>'usage_source', ''),
      v_final_status,
      coalesce(p_usage->'billing_flags', '[]'::jsonb)
    )
    on conflict (request_id) do nothing;
  end if;

  return query select v_charge, v_balance, v_final_status, false;
end;
$$;

revoke all on function public.settle_credit_reservation(uuid, numeric, text, uuid, integer, integer, text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.settle_credit_reservation(uuid, numeric, text, uuid, integer, integer, text, uuid, jsonb)
  to service_role;

commit;
