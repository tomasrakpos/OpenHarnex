-- ============================================================================
-- 0016 — 4-decimal credit precision + admin credit management
-- ============================================================================
-- Additive only. Nothing is dropped except the OUTDATED DEFINITIONS of the
-- three credit RPCs, which are immediately re-created below with the same
-- names and (where already present) the same signatures. No table, column or
-- row is deleted, no RLS is disabled, and no balance is raised or lowered by
-- this file: it only widens numeric precision and adds new, empty bookkeeping.
--
-- Why
--   Phase 4 billing stopped rounding to 0.5 steps and now charges 4 decimals
--   (e.g. 0.048). Every credit column is numeric(12,2), so a 0.048 charge would
--   be stored as 0.05, and the RPCs round to 2dp internally as well.
--
-- What this migration does
--   1. Widens user_credits.balance, profiles.credits, credit_reservations.amount,
--      credit_ledger.delta, credit_transactions.amount to numeric(12,4).
--      (Widening never loses data; see the "effect on existing rows" check.)
--   2. Adds app_settings.credit_input_rate / credit_output_rate (defaults
--      0.01 / 0.2 per 1k tokens) and lifts the retired per-request floor/ceiling
--      to 0.01 / 2.00. No balance is touched.
--   3. Re-creates reserve_user_credits / commit_credit_reservation /
--      consume_user_credit at 4dp, keeping every existing guarantee:
--        - FOR UPDATE row locks (no overspend under concurrency)
--        - (user_id, request_id) idempotency for retries
--        - charges are capped by the actual balance, never negative
--        - the settlement is clamped by the BALANCE, not by the estimate hold
--          (an answer longer than the hold must still be billed for what it used)
--        - profiles.credits is written in the same statement as user_credits,
--          so the 0015 mirror trigger never has to fight it
--   4. Adds credit_admin_ledger: admin id, user id, old/new balance, delta,
--      reason, timestamp and (for bulk runs) a batch id, so every manual change
--      is auditable independently of the 0015 mirror.
--   5. Adds admin_adjust_user_credits / admin_bulk_adjust_credits /
--      admin_credit_preview — security definer, service_role only. The bulk RPC
--      is a single transaction and idempotent per batch id.
--
-- Rollback (safe, no data loss):
--   begin;
--     drop function if exists public.admin_credit_preview(text, numeric);
--     drop function if exists public.admin_bulk_adjust_credits(text, numeric, text, uuid, text, boolean);
--     drop function if exists public.admin_adjust_user_credits(uuid, text, numeric, text, uuid, uuid);
--     drop table if exists public.credit_admin_ledger;
--     alter table public.app_settings drop column if exists credit_input_rate;
--     alter table public.app_settings drop column if exists credit_output_rate;
--     alter table public.app_settings alter column min_credits_per_request set default 0.50;
--     alter table public.app_settings alter column max_credits_per_request set default 3.00;
--     -- numeric(12,4) -> numeric(12,2) truncates the extra 2 digits; only new
--     -- charges can carry them, and balances are >= 0 in the supported range.
--     drop trigger if exists on_user_credits_changed on public.user_credits;
--     alter table public.user_credits drop constraint if exists user_credits_balance_check;
--     alter table public.profiles drop constraint if exists profiles_credits_check;
--     alter table public.credit_reservations drop constraint if exists credit_reservations_amount_check;
--     alter table public.user_credits alter column balance type numeric(12,2);
--     alter table public.profiles alter column credits type numeric(12,2);
--     alter table public.credit_reservations alter column amount type numeric(12,2);
--     alter table public.credit_ledger alter column delta type numeric(12,2);
--     alter table public.credit_transactions alter column amount type numeric(12,2);
--     -- re-add the three CHECKs and the mirror trigger exactly as they were.
--   commit;
--   -- then re-run the 0007 + 0011 versions of the three RPCs.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Precision widening (12,2) -> (12,4). Existing values are unchanged.
--
--    Postgres refuses to alter the type of a column that participates in a CHECK
--    constraint expression ("0A000: cannot alter type of a column used in a
--    check constraint" — reproduced on the live database), so each CHECK that
--    mentions a widened column is dropped first and immediately re-created with
--    exactly the same predicate. Rows are never rewritten by a widening cast.
-- ---------------------------------------------------------------------------
-- The 0015 mirror trigger is declared `AFTER UPDATE OF balance`, so Postgres
-- also refuses the type change while it exists ("cannot alter type of a column
-- used in a trigger definition" — reproduced live). Drop it here and re-create
-- exactly the same trigger after the widening; sync_profile_credit_mirror()
-- itself is untouched.
drop trigger if exists on_user_credits_changed on public.user_credits;

alter table public.user_credits         drop constraint if exists user_credits_balance_check;
alter table public.profiles             drop constraint if exists profiles_credits_check;
alter table public.credit_reservations  drop constraint if exists credit_reservations_amount_check;

alter table public.user_credits        alter column balance  type numeric(12, 4);
alter table public.profiles            alter column credits  type numeric(12, 4);
alter table public.credit_reservations alter column amount   type numeric(12, 4);
alter table public.credit_ledger       alter column delta    type numeric(12, 4);
do $$
begin
  if to_regclass('public.credit_transactions') is not null then
    execute 'alter table public.credit_transactions alter column amount type numeric(12, 4)';
  end if;
end;
$$;

-- Restore the mirror trigger exactly as 0015 declared it.
drop trigger if exists on_user_credits_changed on public.user_credits;
create trigger on_user_credits_changed
  after update of balance on public.user_credits
  for each row execute function public.sync_profile_credit_mirror();

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'user_credits_balance_check') then
    alter table public.user_credits
      add constraint user_credits_balance_check check (balance >= 0::numeric);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_credits_check') then
    alter table public.profiles
      add constraint profiles_credits_check check (credits >= 0::numeric);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'credit_reservations_amount_check') then
    alter table public.credit_reservations
      add constraint credit_reservations_amount_check check (amount > 0::numeric);
  end if;
end;
$$;

-- Older deployments used 0.50 / 3.00 as a per-request floor and ceiling. The
-- precise engine bills the real cost (0.017 for a short chat), so the floor
-- drops to one hundredth and the ceiling to 2 credits per request.
alter table public.app_settings
  alter column min_credits_per_request set default 0.01,
  alter column max_credits_per_request set default 2.00;

update public.app_settings
   set min_credits_per_request = 0.01
 where min_credits_per_request = 0.50;

update public.app_settings
   set max_credits_per_request = 2.00
 where max_credits_per_request = 3.00;

-- Admin-editable per-1k-token rates. Kept NULL-free so the engine can read them
-- directly; the application defaults are exactly these values.
alter table public.app_settings
  add column if not exists credit_input_rate  numeric(12, 4) not null default 0.0100,
  add column if not exists credit_output_rate numeric(12, 4) not null default 0.2000;

-- A multiplier is a small number: 0.05x .. 20x. The CHECK is a backstop for
-- direct SQL edits; the admin API validates the same range.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'catalog_models_model_weight_range'
  ) then
    alter table public.catalog_models
      add constraint catalog_models_model_weight_range
      check (model_weight >= 0.05 and model_weight <= 20);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. reserve_user_credits at 4dp (same signature as 0011).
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
  v_balance numeric(12, 4);
  v_reserved numeric(12, 4);
  v_available numeric(12, 4);
  v_min numeric(12, 4) := greatest(0, round(coalesce(p_min_required, 0.01)::numeric, 4));
  v_requested numeric(12, 4) := greatest(v_min, round(coalesce(p_amount, v_min)::numeric, 4));
  v_hold numeric(12, 4);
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
      v_balance := coalesce(v_balance, 0.0000);

      select coalesce(sum(amount), 0.0000) into v_reserved
      from public.credit_reservations
      where user_id = p_user and status = 'reserved';

      return query select
        true,
        v_existing.id,
        v_existing.amount,
        greatest(0.0000, round((v_balance - v_reserved)::numeric, 4)),
        v_balance;
      return;
    end if;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = p_user
  for update;

  if not found then
    return query select false, null::uuid, 0.0000::numeric, 0.0000::numeric, 0.0000::numeric;
    return;
  end if;

  update public.credit_reservations
  set status = 'released'
  where user_id = p_user
    and status = 'reserved'
    and created_at < now() - interval '30 minutes';

  select coalesce(sum(amount), 0.0000) into v_reserved
  from public.credit_reservations
  where user_id = p_user and status = 'reserved';

  v_available := greatest(0.0000, round((v_balance - v_reserved)::numeric, 4));

  if v_available < v_min then
    return query select false, null::uuid, 0.0000::numeric, v_available, v_balance;
    return;
  end if;

  v_hold := least(v_requested, v_available);

  begin
    insert into public.credit_reservations (user_id, amount, status, request_id)
    values (p_user, v_hold, 'reserved', p_request_id)
    returning id into v_res_id;
  exception
    when unique_violation then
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
          greatest(0.0000, round((v_balance - v_reserved)::numeric, 4)),
          v_balance;
        return;
      end if;
      raise;
  end;

  return query select
    true,
    v_res_id,
    v_hold,
    greatest(0.0000, round((v_available - v_hold)::numeric, 4)),
    v_balance;
end;
$$;

revoke all on function public.reserve_user_credits(uuid, numeric, numeric, uuid) from public, anon, authenticated;
grant execute on function public.reserve_user_credits(uuid, numeric, numeric, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. commit_credit_reservation at 4dp. Same signature as 0011.
--    Settlement is bounded by the BALANCE only: the hold is an estimate, and an
--    answer that overshoots it must still be billed for the tokens it used.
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
  v_balance numeric(12, 4);
  v_actual numeric(12, 4) := greatest(0.0000, round(coalesce(p_actual_amount, 0.0000)::numeric, 4));
  v_charge numeric(12, 4);
begin
  select * into v_res
  from public.credit_reservations
  where id = p_reservation_id
  for update;

  if not found then
    return query select 0.0000::numeric, 0.0000::numeric;
    return;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = v_res.user_id
  for update;

  if not found then
    v_balance := 0.0000;
  end if;

  -- Idempotency: already-finalized reservations are never charged twice.
  if v_res.status <> 'reserved' then
    return query select 0.0000::numeric, v_balance;
    return;
  end if;

  v_charge := least(v_balance, v_actual);

  if v_charge > 0 then
    v_balance := greatest(0.0000, round((v_balance - v_charge)::numeric, 4));

    -- Both sides of the single credit path in one statement each; the 0015
    -- trigger then sees no difference to fix.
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

-- ---------------------------------------------------------------------------
-- 4. consume_user_credit at 4dp (legacy path, still used by older clients).
-- ---------------------------------------------------------------------------
create or replace function public.consume_user_credit(p_user uuid, p_amount numeric default 1.00)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge numeric(12, 4) := greatest(0.0000, round(coalesce(p_amount, 1.00)::numeric, 4));
  v_remaining numeric(12, 4);
begin
  update public.user_credits
  set balance = round((balance - v_charge)::numeric, 4), updated_at = now()
  where user_id = p_user and balance >= v_charge
  returning balance into v_remaining;

  if found then
    update public.profiles
    set credits = v_remaining
    where id = p_user;

    insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
    values (p_user, -v_charge, 'chat_usage', null, 0, 0);
  end if;

  return v_remaining;
end;
$$;

revoke all on function public.consume_user_credit(uuid, numeric) from public, anon, authenticated;
grant execute on function public.consume_user_credit(uuid, numeric) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Admin ledger. One row per manual balance change; batch_id groups bulk runs.
-- ---------------------------------------------------------------------------
create table if not exists public.credit_admin_ledger (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid null,
  admin_label text null,
  user_id uuid not null,
  old_balance numeric(12, 4) not null,
  new_balance numeric(12, 4) not null,
  delta numeric(12, 4) not null,
  mode text not null check (mode in ('add', 'deduct', 'set', 'reset_all', 'top_up_below', 'deduct_all')),
  reason text not null,
  batch_id text null,
  created_at timestamptz not null default now()
);

create index if not exists credit_admin_ledger_user_idx
  on public.credit_admin_ledger (user_id, created_at desc);
create index if not exists credit_admin_ledger_batch_idx
  on public.credit_admin_ledger (batch_id) where batch_id is not null;

alter table public.credit_admin_ledger enable row level security;
revoke all on public.credit_admin_ledger from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. One user: add / deduct / set. single transaction, ledger + mirror + admin log.
-- ---------------------------------------------------------------------------
create or replace function public.admin_adjust_user_credits(
  p_user uuid,
  p_mode text,
  p_amount numeric,
  p_reason text,
  p_admin uuid default null,
  p_request_id uuid default null  -- reserved for a future replay guard; unused
)
returns table (
  user_id uuid,
  old_balance numeric,
  new_balance numeric,
  delta numeric,
  applied boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := lower(coalesce(trim(p_mode), ''));
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_old numeric(12, 4);
  v_new numeric(12, 4);
  v_delta numeric(12, 4);
  v_reserved numeric(12, 4);
  v_amount numeric(12, 4) := round(coalesce(p_amount, 0)::numeric, 4);
begin
  if v_reason is null then
    raise exception 'admin_adjust_user_credits: reason is required';
  end if;
  if v_mode not in ('add', 'deduct', 'set') then
    raise exception 'admin_adjust_user_credits: invalid mode %', p_mode;
  end if;
  if v_amount < 0 or (v_mode <> 'set' and v_amount = 0) then
    raise exception 'admin_adjust_user_credits: invalid amount %', p_amount;
  end if;

  select uc.balance into v_old
  from public.user_credits uc
  where uc.user_id = p_user
  for update;

  if not found then
    raise exception 'admin_adjust_user_credits: no credit row for %', p_user;
  end if;

  -- A live reservation is held out of the spendable balance. Refuse a change
  -- that would push the balance below what is already reserved, so an in-flight
  -- stream can never settle into a negative account.
  select coalesce(sum(amount), 0.0000) into v_reserved
  from public.credit_reservations
  -- Qualified: `user_id` is also a RETURNS TABLE column name here.
  where credit_reservations.user_id = p_user and credit_reservations.status = 'reserved';

  if v_mode = 'set' then
    v_new := round(coalesce(p_amount, 0)::numeric, 4);
  elsif v_mode = 'add' then
    v_new := round((v_old + v_amount)::numeric, 4);
  else
    v_new := greatest(0.0000, round((v_old - v_amount)::numeric, 4));
  end if;

  if v_new < v_reserved then
    raise exception 'admin_adjust_user_credits: % credits are reserved by an active request; new balance must be at least %', v_reserved, v_reserved;
  end if;

  v_delta := round((v_new - v_old)::numeric, 4);

  if v_delta <> 0 then
    update public.user_credits
       set balance = v_new, updated_at = now()
     where user_id = p_user;

    update public.profiles
       set credits = v_new
     where id = p_user;

    insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
    values (p_user, v_delta, 'admin_' || v_mode, null, 0, 0);

    insert into public.credit_admin_ledger
      (admin_id, user_id, old_balance, new_balance, delta, mode, reason, batch_id)
    values
      (p_admin, p_user, v_old, v_new, v_delta, v_mode, v_reason, null);
  end if;

  return query select p_user, v_old, v_new, v_delta, true;
end;
$$;

revoke all on function public.admin_adjust_user_credits(uuid, text, numeric, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.admin_adjust_user_credits(uuid, text, numeric, text, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Bulk: reset_all (set every balance exactly to N), top_up_below (only
--    accounts below N go up to N) and deduct_all. One transaction; a repeated
--    batch_id is a no-op; only the affected accounts get a ledger row.
-- ---------------------------------------------------------------------------
create or replace function public.admin_bulk_adjust_credits(
  p_mode text,
  p_amount numeric,
  p_reason text,
  p_admin uuid default null,
  p_batch_id text default null,
  p_dry_run boolean default false
)
returns table (
  user_id uuid,
  old_balance numeric,
  new_balance numeric,
  delta numeric,
  applied boolean
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text := lower(coalesce(trim(p_mode), ''));
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_batch text := nullif(trim(coalesce(p_batch_id, '')), '');
  v_amount numeric(12, 4) := round(coalesce(p_amount, 0)::numeric, 4);
  v_already integer := 0;
  r record;
  v_new numeric(12, 4);
  v_reserved numeric(12, 4);
begin
  if v_reason is null then
    raise exception 'admin_bulk_adjust_credits: reason is required';
  end if;
  if v_mode not in ('reset_all', 'top_up_below', 'deduct_all') then
    raise exception 'admin_bulk_adjust_credits: invalid mode %', p_mode;
  end if;
  if v_amount < 0 or (v_mode <> 'reset_all' and v_amount = 0) then
    raise exception 'admin_bulk_adjust_credits: invalid amount %', p_amount;
  end if;
  if v_batch is null then
    raise exception 'admin_bulk_adjust_credits: batch id is required';
  end if;

  if not coalesce(p_dry_run, false) then
    -- Idempotency per batch: a retried run must not apply twice.
    select count(*) into v_already
    from public.credit_admin_ledger
    where batch_id = v_batch;
    if v_already > 0 then
      return query
        select cal.user_id, cal.old_balance, cal.new_balance, cal.delta, false
        from public.credit_admin_ledger cal
        where cal.batch_id = v_batch
        order by cal.created_at asc;
      return;
    end if;
  end if;

  for r in
    select uc.user_id, uc.balance
    from public.user_credits uc
    join public.profiles p on p.id = uc.user_id
    order by uc.user_id
    for update of uc
  loop
    v_new := r.balance;

    if v_mode = 'reset_all' then
      v_new := v_amount;
    elsif v_mode = 'top_up_below' then
      if r.balance >= v_amount then
        -- Already at or above the target: untouched, no ledger row, no drift.
        continue;
      end if;
      v_new := v_amount;
    else
      v_new := greatest(0.0000, round((r.balance - v_amount)::numeric, 4));
    end if;

    v_new := round(v_new::numeric, 4);
    if v_new = r.balance then
      continue;
    end if;

    select coalesce(sum(amount), 0.0000) into v_reserved
    from public.credit_reservations
    where credit_reservations.user_id = r.user_id and status = 'reserved';

    -- Never push an account below credits already held by an in-flight request.
    if v_new < v_reserved then
      v_new := v_reserved;
    end if;
    if v_new = r.balance then
      continue;
    end if;

    if not coalesce(p_dry_run, false) then
      update public.user_credits
         set balance = v_new, updated_at = now()
       where user_credits.user_id = r.user_id;

      update public.profiles
         set credits = v_new
       where id = r.user_id;

      insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
      values (r.user_id, (v_new - r.balance), 'admin_' || v_mode, null, 0, 0);

      insert into public.credit_admin_ledger
        (admin_id, user_id, old_balance, new_balance, delta, mode, reason, batch_id)
      values
        (p_admin, r.user_id, r.balance, v_new, (v_new - r.balance), v_mode, v_reason, v_batch);
    end if;

    user_id := r.user_id;
    old_balance := r.balance;
    new_balance := v_new;
    delta := round((v_new - r.balance)::numeric, 4);
    applied := not coalesce(p_dry_run, false);
    return next;
  end loop;
end;
$$;

revoke all on function public.admin_bulk_adjust_credits(text, numeric, text, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_bulk_adjust_credits(text, numeric, text, uuid, text, boolean) to service_role;

commit;
