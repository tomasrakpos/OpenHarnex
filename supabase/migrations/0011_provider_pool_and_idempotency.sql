-- OpenHarnex — 0011: independent provider pool flags, health stamps, admin audit log,
-- and idempotent credit reservations.
-- Run after 0001_init.sql .. 0010_account_sync.sql in the Supabase SQL editor.
--
-- Why:
--   * Admins must be able to hide a provider from the public chat picker WITHOUT
--     killing the router/agent failover chain that depends on it (two independent flags).
--   * The admin panel needs a persisted 🟢/🟡/🔴 health stamp per provider.
--   * Failover exhaustion and inline provider verification must leave an audit trail
--     for admins (`admin_audit_logs`), service_role only.
--   * A client-supplied `x-request-id` makes the pre-flight reservation idempotent:
--     retrying the same request can never double-hold or double-charge credits.

-- ---------------------------------------------------------------------------
-- 1. Providers: split public visibility from router availability + health stamp
-- ---------------------------------------------------------------------------
alter table public.providers
  add column if not exists is_public_selectable boolean not null default true,
  add column if not exists is_active_for_router boolean not null default true,
  add column if not exists last_health_status text
    check (last_health_status is null or last_health_status in ('online', 'degraded', 'offline')),
  add column if not exists last_health_latency_ms integer,
  add column if not exists last_health_checked_at timestamptz;

-- Backfill: public visibility follows the legacy `enabled` flag; routers keep
-- working for every existing provider unless an admin opts out explicitly.
update public.providers
  set is_public_selectable = enabled
  where is_public_selectable is distinct from enabled;

create index if not exists providers_public_selectable_idx
  on public.providers (is_public_selectable)
  where is_public_selectable;

create index if not exists providers_router_active_idx
  on public.providers (is_active_for_router)
  where is_active_for_router;

-- ---------------------------------------------------------------------------
-- 2. Admin audit log (service_role only — no policies)
-- ---------------------------------------------------------------------------
create table if not exists public.admin_audit_logs (
  id bigserial primary key,
  scope text not null,
  level text not null default 'warn' check (level in ('info', 'warn', 'error')),
  provider_id uuid references public.providers (id) on delete set null,
  router_id uuid,
  user_id uuid references public.profiles (id) on delete set null,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists admin_audit_logs_created_idx
  on public.admin_audit_logs (created_at desc);

create index if not exists admin_audit_logs_provider_idx
  on public.admin_audit_logs (provider_id, created_at desc);

alter table public.admin_audit_logs enable row level security;
revoke all on public.admin_audit_logs from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Idempotent reservations keyed by the client request id
-- ---------------------------------------------------------------------------
alter table public.credit_reservations
  add column if not exists request_id uuid;

create unique index if not exists credit_reservations_user_request_uidx
  on public.credit_reservations (user_id, request_id)
  where request_id is not null;

alter table public.credit_ledger
  add column if not exists request_id uuid;

comment on column public.credit_reservations.request_id is
  'Client-supplied x-request-id (uuid). Retried requests with the same id reuse the same reservation instead of double-holding.';

-- ---------------------------------------------------------------------------
-- 4. reserve_user_credits: replay-safe on (user_id, request_id)
-- ---------------------------------------------------------------------------
-- Drop the old exact signature so PostgREST never sees two overloads.
drop function if exists public.reserve_user_credits(uuid, numeric, numeric);

create or replace function public.reserve_user_credits(
  p_user uuid,
  p_amount numeric,
  p_min_required numeric default 0.50,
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
  v_balance numeric(12, 2);
  v_reserved numeric(12, 2);
  v_available numeric(12, 2);
  v_min numeric(12, 2) := greatest(0, round(coalesce(p_min_required, 0.50)::numeric, 2));
  v_requested numeric(12, 2) := greatest(v_min, round(coalesce(p_amount, v_min)::numeric, 2));
  v_hold numeric(12, 2);
  v_res_id uuid;
  v_existing public.credit_reservations%rowtype;
begin
  -- Idempotency: a retry of the same client request reuses its open reservation
  -- instead of holding twice (or failing on the unique index).
  if p_request_id is not null then
    select * into v_existing
    from public.credit_reservations
    where user_id = p_user and request_id = p_request_id
    order by created_at desc
    limit 1
    for update;

    if found then
      select uc.balance into v_balance
      from public.user_credits uc
      where uc.user_id = p_user;
      v_balance := coalesce(v_balance, 0.00);

      select coalesce(sum(amount), 0.00) into v_reserved
      from public.credit_reservations
      where user_id = p_user and status = 'reserved';

      return query select
        true,
        v_existing.id,
        v_existing.amount,
        greatest(0.00, round((v_balance - v_reserved)::numeric, 2)),
        v_balance;
      return;
    end if;
  end if;

  -- Lock the user's balance row first so concurrent requests serialize cleanly.
  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = p_user
  for update;

  if not found then
    return query select false, null::uuid, 0.00::numeric, 0.00::numeric, 0.00::numeric;
    return;
  end if;

  -- Release orphaned reservations older than 30 minutes (e.g. crashed worker).
  update public.credit_reservations
  set status = 'released'
  where user_id = p_user
    and status = 'reserved'
    and created_at < now() - interval '30 minutes';

  select coalesce(sum(amount), 0.00) into v_reserved
  from public.credit_reservations
  where user_id = p_user and status = 'reserved';

  v_available := greatest(0.00, round((v_balance - v_reserved)::numeric, 2));

  if v_available < v_min then
    return query select false, null::uuid, 0.00::numeric, v_available, v_balance;
    return;
  end if;

  v_hold := least(v_requested, v_available);

  begin
    insert into public.credit_reservations (user_id, amount, status, request_id)
    values (p_user, v_hold, 'reserved', p_request_id)
    returning id into v_res_id;
  exception
    when unique_violation then
      -- Lost a race with a concurrent retry carrying the same request_id: reuse theirs.
      select * into v_existing
      from public.credit_reservations
      where user_id = p_user and request_id = p_request_id
      order by created_at desc
      limit 1;
      if found then
        return query select
          true,
          v_existing.id,
          v_existing.amount,
          greatest(0.00, round((v_balance - v_reserved)::numeric, 2)),
          v_balance;
        return;
      end if;
      raise;
  end;

  return query select
    true,
    v_res_id,
    v_hold,
    greatest(0.00, round((v_available - v_hold)::numeric, 2)),
    v_balance;
end;
$$;

revoke all on function public.reserve_user_credits(uuid, numeric, numeric, uuid) from public, anon, authenticated;
grant execute on function public.reserve_user_credits(uuid, numeric, numeric, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 5. commit_credit_reservation: stamp the reservation's request_id on the ledger
-- ---------------------------------------------------------------------------
create or replace function public.commit_credit_reservation(
  p_reservation_id uuid,
  p_actual_amount numeric,
  p_reason text default 'chat_usage',
  p_model_id uuid default null,
  p_tokens_in integer default 0,
  p_tokens_out integer default 0
)
returns table (charged numeric, balance numeric)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_res public.credit_reservations%rowtype;
  v_balance numeric(12, 2);
  v_actual numeric(12, 2) := greatest(0.00, round(coalesce(p_actual_amount, 0.00)::numeric, 2));
  v_charge numeric(12, 2);
begin
  select * into v_res
  from public.credit_reservations
  where id = p_reservation_id
  for update;

  if not found then
    return query select 0.00::numeric, 0.00::numeric;
    return;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = v_res.user_id
  for update;

  if not found then
    v_balance := 0.00;
  end if;

  -- Idempotency: already-finalized reservations are never charged twice.
  if v_res.status <> 'reserved' then
    return query select 0.00::numeric, v_balance;
    return;
  end if;

  v_charge := least(v_balance, v_res.amount, v_actual);

  if v_charge > 0 then
    v_balance := greatest(0.00, round((v_balance - v_charge)::numeric, 2));

    update public.user_credits
    set balance = v_balance, updated_at = now()
    where user_id = v_res.user_id;

    update public.profiles
    set credits = v_balance
    where id = v_res.user_id;

    update public.credit_reservations
    set status = 'committed'
    where id = v_res.id;

    insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out, request_id)
    values (
      v_res.user_id,
      -v_charge,
      coalesce(nullif(trim(p_reason), ''), 'chat_usage'),
      p_model_id,
      greatest(0, coalesce(p_tokens_in, 0)),
      greatest(0, coalesce(p_tokens_out, 0)),
      v_res.request_id
    );
  else
    update public.credit_reservations
    set status = 'released'
    where id = v_res.id;
  end if;

  return query select v_charge, v_balance;
end;
$$;

revoke all on function public.commit_credit_reservation(uuid, numeric, text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.commit_credit_reservation(uuid, numeric, text, uuid, integer, integer) to service_role;
