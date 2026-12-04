-- ============================================================================
-- OpenHarnex — 0019 per-model credit multiplier
--
-- A model's price is what the provider charges in USD per million tokens; what
-- the model is worth to the site is a business decision. This migration adds
-- the per-model credit multiplier the admin panel edits, so a premium model can
-- cost twice the base rate and a cheap one half without inventing a USD price:
--
--   credits = cost_usd × credits_per_usd × (1 + margin%/100)
--             × (1 + provider_adjustment%/100) × credit_multiplier
--
--   * `model_pricing.credit_multiplier` — per (provider, exact upstream model
--     id), default 1.000. `2` = twice the base rate, `0.5` = half, `1` = exactly
--     the registry price. The hold and the refusal threshold use it too, so a
--     multiplier can never make a charge larger than what was reserved.
--   * `usage_events.credit_multiplier` — the multiplier that was applied, next
--     to the other conversion factors, so a past charge stays explainable after
--     the registry row is edited.
--   * `settle_credit_reservation()` — same signature and guarantees as 0018; it
--     only records the new column.
--
-- Additive and non-destructive: one column with a default on each of two
-- tables and a function body replacement. No balance, ledger row or price is
-- changed. It requires 0018 (model_pricing).
--
-- Rollback (only together with an application rollback):
--   begin;
--     alter table public.usage_events drop column if exists credit_multiplier;
--     alter table public.model_pricing drop column if exists credit_multiplier;
--     -- re-apply the 0018 body of settle_credit_reservation to stop reading it.
--   commit;
-- ============================================================================

begin;

alter table public.model_pricing
  add column if not exists credit_multiplier numeric(8, 3) not null default 1.000
    check (credit_multiplier > 0 and credit_multiplier <= 100);

comment on column public.model_pricing.credit_multiplier is
  'Per-model credit multiplier applied after the USD conversion: 2 = twice the base rate, 0.5 = half, 1 = exactly the registry price.';

alter table public.usage_events
  add column if not exists credit_multiplier numeric(8, 3);

comment on column public.usage_events.credit_multiplier is
  'The answering model''s credit multiplier at settlement time (NULL for rows written before 0019).';

-- ---------------------------------------------------------------------------
-- settle_credit_reservation: the 0018 body, recording credit_multiplier.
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
      credit_multiplier, usage_source, settlement_status, billing_flags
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
      public.billing_numeric(p_usage->>'credit_multiplier'),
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
