-- ============================================================================
-- OpenHarnex — 0017 backend integrity
--
-- Fixes found by executing 0001 → 0016 on a real PostgreSQL server
-- (scripts/apply-migrations.mjs + tests/sql) and by the backend audit:
--
--   1. admin_adjust_user_credits() always failed with
--      `column reference "user_id" is ambiguous`: the UPDATE on user_credits
--      used an unqualified `user_id`, which collides with the RETURNS TABLE
--      column of the same name. Every admin credit adjustment since 0016 has
--      therefore returned an error and written nothing.
--   2. reserve_user_credits() raised a check-constraint error (HTTP 500)
--      instead of answering `ok = false` when the hold rounded to zero
--      (p_min_required = 0 and no available balance).
--   3. ensure_user_credits() and handle_new_user() rounded the signup grant to
--      2 decimals while the whole engine is 4-decimal since 0016, and five
--      columns (usage_events.credits_charged, the signup/per-request settings,
--      catalog_models.model_weight) were still numeric(_,2).
--      release_credit_reservation() still declared its balance variable
--      numeric(12,2), so the balance it returned after a release was rounded to
--      2 decimals.
--   4. project_artifacts had no uniqueness: two concurrent saves could create
--      the same version and leave two `is_current` rows. Adds the constraints
--      plus atomic append/activate RPCs used by /api/conversations.
--   5. commit_credit_reservation() answered a replay with `charged = 0` even
--      though the reservation had already been charged, so a retried commit
--      reported the request as free. It now reports the recorded charge.
--   6. Shared rate-limit counter (public.check_rate_limit) for the scopes that
--      spend money or are anonymous. The application only calls it when
--      RATE_LIMIT_BACKEND=supabase (or supabase-all) and fails open.
--   7. release_stale_credit_reservations() so abandoned holds can be swept by
--      a cron instead of waiting for the user's next request.
--
-- Safe & idempotent. Nothing here deletes user data or weakens RLS: every new
-- object is revoked from anon/authenticated and granted to service_role only.
--
-- Rollback (only if the app is rolled back to a build that does not know 0017):
--   drop function if exists public.append_project_artifact(uuid, uuid, text, text, jsonb, text);
--   drop function if exists public.activate_project_artifact(uuid, uuid);
--   drop function if exists public.check_rate_limit(text, text, integer, integer);
--   drop function if exists public.release_stale_credit_reservations();
--   (re-apply 0016 to restore commit_credit_reservation / the previous bodies)
--   drop table if exists public.rate_limit_buckets;
--   drop index if exists public.project_artifacts_conversation_version_uidx;
--   drop index if exists public.project_artifacts_one_current_uidx;
--   drop index if exists public.credit_ledger_user_request_uidx;
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. admin_adjust_user_credits: qualify every column that collides with a
--    RETURNS TABLE output name. Signature and behaviour are unchanged.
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
  select coalesce(sum(cr.amount), 0.0000) into v_reserved
  from public.credit_reservations cr
  where cr.user_id = p_user and cr.status = 'reserved';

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
    update public.user_credits uc
       set balance = v_new, updated_at = now()
     where uc.user_id = p_user;

    update public.profiles pr
       set credits = v_new
     where pr.id = p_user;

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
-- 2. reserve_user_credits: a hold of zero is a refusal, not a 500.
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
  -- Idempotency: a retry of the same client request reuses its reservation
  -- instead of holding twice (or failing on the unique index).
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
      v_balance := coalesce(v_balance, 0.0000);

      select coalesce(sum(cr.amount), 0.0000) into v_reserved
      from public.credit_reservations cr
      where cr.user_id = p_user and cr.status = 'reserved';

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

  update public.credit_reservations cr
  set status = 'released'
  where cr.user_id = p_user
    and cr.status = 'reserved'
    and cr.created_at < now() - interval '30 minutes';

  select coalesce(sum(cr.amount), 0.0000) into v_reserved
  from public.credit_reservations cr
  where cr.user_id = p_user and cr.status = 'reserved';

  v_available := greatest(0.0000, round((v_balance - v_reserved)::numeric, 4));

  if v_available < v_min then
    return query select false, null::uuid, 0.0000::numeric, v_available, v_balance;
    return;
  end if;

  v_hold := least(v_requested, v_available);

  -- 0017: `amount > 0` is a table constraint, so a zero hold (no minimum and
  -- nothing available) must be reported as a refusal instead of raising.
  if v_hold <= 0 then
    return query select false, null::uuid, 0.0000::numeric, v_available, v_balance;
    return;
  end if;

  begin
    insert into public.credit_reservations (user_id, amount, status, request_id)
    values (p_user, v_hold, 'reserved', p_request_id)
    returning credit_reservations.id into v_res_id;
  exception
    when unique_violation then
      -- Another transaction inserted the same (user, request_id) after the
      -- sums above were taken, so re-read both before answering: a stale
      -- `available_balance` would let the caller overdraw the account.
      select * into v_existing
      from public.credit_reservations cr
      where cr.user_id = p_user and cr.request_id = p_request_id
      order by cr.created_at desc
      limit 1;
      if found then
        select uc.balance into v_balance
        from public.user_credits uc
        where uc.user_id = p_user;
        v_balance := coalesce(v_balance, 0.0000);

        select coalesce(sum(cr.amount), 0.0000) into v_reserved
        from public.credit_reservations cr
        where cr.user_id = p_user and cr.status = 'reserved';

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
-- 3. ensure_user_credits: 4-decimal grant, matching the rest of the engine.
-- ---------------------------------------------------------------------------
create or replace function public.ensure_user_credits(p_user uuid, p_signup_credits numeric default 5.00)
returns table (balance numeric, granted boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_grant numeric(12, 4);
  v_balance numeric(12, 4);
begin
  if p_signup_credits is null then
    select coalesce(default_signup_credits, 5.00)
      into v_grant
      from public.app_settings
     where id = true
     limit 1;
  else
    v_grant := p_signup_credits;
  end if;
  v_grant := greatest(0, round(coalesce(v_grant, 5.00)::numeric, 4));

  insert into public.user_credits (user_id, balance, updated_at)
  values (p_user, v_grant, now())
  on conflict (user_id) do nothing
  returning user_credits.balance into v_balance;

  if found then
    insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
    values (p_user, v_grant, 'signup_grant', null, 0, 0);
    update public.profiles pr
       set credits = v_balance,
           updated_at = now()
     where pr.id = p_user
       and (pr.credits is null or pr.credits <> v_balance);
    return query select v_balance, true;
    return;
  end if;

  -- Row already existed: NEVER re-grant. Return the live balance.
  select uc.balance into v_balance
    from public.user_credits uc
   where uc.user_id = p_user;
  return query select coalesce(v_balance, 0.0000), false;
end;
$$;

revoke all on function public.ensure_user_credits(uuid, numeric) from public, anon, authenticated;
grant execute on function public.ensure_user_credits(uuid, numeric) to service_role;

-- ---------------------------------------------------------------------------
-- 3z. 0016 moved the credit engine to 4 decimals but left five columns at 2:
--     the usage ledger silently rounded every charge (0.0125 -> 0.01), and the
--     admin-set signup grant / per-request bounds / model multiplier could not
--     hold what the application computes. Widening numeric scale is lossless.
--     (usage_events is rewritten under a brief ACCESS EXCLUSIVE lock.)
-- ---------------------------------------------------------------------------
alter table public.app_settings
  alter column default_signup_credits type numeric(12, 4),
  alter column min_credits_per_request type numeric(8, 4),
  alter column max_credits_per_request type numeric(8, 4);

alter table public.catalog_models
  alter column model_weight type numeric(8, 4);

alter table public.usage_events
  alter column credits_charged type numeric(12, 4);

-- ---------------------------------------------------------------------------
-- 3a. handle_new_user: grant with the same 4-decimal precision as the API path.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_signup numeric(12, 4) := 5.0000;
  v_name text;
begin
  if to_regclass('public.app_settings') is not null then
    begin
      select coalesce(default_signup_credits, 5.0000)
        into v_signup
        from public.app_settings
       where id = true
       limit 1;
    exception when undefined_column then
      v_signup := 5.0000;
    end;
  end if;
  v_signup := greatest(0, round(coalesce(v_signup, 5.0000)::numeric, 4));

  v_name := coalesce(
    new.raw_user_meta_data ->> 'display_name',
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'name',
    split_part(coalesce(new.email, ''), '@', 1)
  );

  insert into public.profiles (id, email, display_name, full_name, avatar_url, credits)
  values (
    new.id,
    lower(coalesce(new.email, new.id::text || '@users.openharnex.local')),
    v_name,
    v_name,
    coalesce(new.raw_user_meta_data ->> 'avatar_url', new.raw_user_meta_data ->> 'picture'),
    v_signup
  )
  on conflict (id) do nothing;

  -- One-time signup grant (ledger-backed). Safe under concurrent first logins.
  perform public.ensure_user_credits(new.id, v_signup);

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3b. release_credit_reservation: return the true 4-decimal balance. The
--     0007 body declared `v_balance numeric(12,2)`, so the balance reported
--     after a release (and shown to the user) lost its last two digits.
-- ---------------------------------------------------------------------------
create or replace function public.release_credit_reservation(p_reservation_id uuid)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_balance numeric(12, 4);
begin
  -- Only an open hold is released: a late retry can never undo a commit.
  update public.credit_reservations
  set status = 'released'
  where id = p_reservation_id and status = 'reserved'
  returning user_id into v_user_id;

  if v_user_id is null then
    select user_id into v_user_id
    from public.credit_reservations
    where id = p_reservation_id;
  end if;

  select uc.balance into v_balance
  from public.user_credits uc
  where uc.user_id = v_user_id;

  return coalesce(v_balance, 0.0000);
end;
$$;

revoke all on function public.release_credit_reservation(uuid) from public, anon, authenticated;
grant execute on function public.release_credit_reservation(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3c. commit_credit_reservation: a replay reports the charge that was
--     actually recorded instead of 0. The first call is unchanged.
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

  -- Idempotency: already-finalized reservations are never charged twice. A
  -- replay of a committed reservation reports what the ledger recorded.
  if v_res.status <> 'reserved' then
    return query select
      coalesce((
        select -cl.delta
        from public.credit_ledger cl
        where cl.user_id = v_res.user_id
          and cl.request_id = v_res.request_id
          and cl.delta < 0
        order by cl.created_at desc
        limit 1
      ), 0.0000)::numeric,
      v_balance;
    return;
  end if;

  v_charge := least(v_balance, v_actual);

  if v_charge > 0 then
    v_balance := greatest(0.0000, round((v_balance - v_charge)::numeric, 4));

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
-- 4. A charged request can appear in the ledger only once.
--    Refuses to run when existing data would violate the index, so the
--    operator can repair it deliberately instead of losing rows.
-- ---------------------------------------------------------------------------
do $$
declare
  v_dups integer;
begin
  select count(*) into v_dups
  from (
    select user_id, request_id
    from public.credit_ledger
    where request_id is not null
    group by user_id, request_id
    having count(*) > 1
  ) d;

  if v_dups > 0 then
    raise exception '0017: % (user_id, request_id) pair(s) appear more than once in credit_ledger; reconcile them before adding the unique index', v_dups;
  end if;
end;
$$;

create unique index if not exists credit_ledger_user_request_uidx
  on public.credit_ledger (user_id, request_id)
  where request_id is not null;

-- ---------------------------------------------------------------------------
-- 5. Artifact versioning: one row per (conversation, version), exactly one
--    current row, and atomic append/activate.
-- ---------------------------------------------------------------------------
do $$
declare
  v_dup_versions integer;
  v_multi_current integer;
begin
  select count(*) into v_dup_versions
  from (
    select conversation_id, version
    from public.project_artifacts
    group by conversation_id, version
    having count(*) > 1
  ) d;

  select count(*) into v_multi_current
  from (
    select conversation_id
    from public.project_artifacts
    where is_current
    group by conversation_id
    having count(*) > 1
  ) c;

  if v_dup_versions > 0 or v_multi_current > 0 then
    raise exception '0017: project_artifacts needs repair before the unique indexes can be created (% duplicate version(s), % conversation(s) with several current rows)',
      v_dup_versions, v_multi_current;
  end if;
end;
$$;

create unique index if not exists project_artifacts_conversation_version_uidx
  on public.project_artifacts (conversation_id, version);

create unique index if not exists project_artifacts_one_current_uidx
  on public.project_artifacts (conversation_id)
  where is_current;

create or replace function public.append_project_artifact(
  p_conversation_id uuid,
  p_message_id uuid,
  p_file_path text,
  p_code_content text,
  p_files jsonb default '[]'::jsonb,
  p_preview_type text default 'react'
)
returns setof public.project_artifacts
language plpgsql
security definer
set search_path = public
as $$
declare
  v_version integer;
begin
  -- Serialise appends per conversation: both the next version number and the
  -- single-current flag are derived from the rows below, so two concurrent
  -- saves must not interleave (the unique indexes are the backstop).
  perform 1 from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'append_project_artifact: conversation % not found', p_conversation_id;
  end if;

  select coalesce(max(a.version), 0) + 1 into v_version
  from public.project_artifacts a
  where a.conversation_id = p_conversation_id;

  update public.project_artifacts a
     set is_current = false
   where a.conversation_id = p_conversation_id
     and a.is_current;

  return query
  insert into public.project_artifacts
    (conversation_id, message_id, version, file_path, code_content, files, preview_type, is_current)
  values
    (p_conversation_id, p_message_id, v_version, p_file_path, p_code_content,
     coalesce(p_files, '[]'::jsonb), p_preview_type, true)
  returning *;
end;
$$;

revoke all on function public.append_project_artifact(uuid, uuid, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.append_project_artifact(uuid, uuid, text, text, jsonb, text) to service_role;

create or replace function public.activate_project_artifact(
  p_conversation_id uuid,
  p_artifact_id uuid
)
returns setof public.project_artifacts
language plpgsql
security definer
set search_path = public
as $$
begin
  perform 1 from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'activate_project_artifact: conversation % not found', p_conversation_id;
  end if;

  if not exists (
    select 1 from public.project_artifacts a
    where a.id = p_artifact_id and a.conversation_id = p_conversation_id
  ) then
    raise exception 'activate_project_artifact: artifact % does not belong to conversation %',
      p_artifact_id, p_conversation_id;
  end if;

  update public.project_artifacts a
     set is_current = false
   where a.conversation_id = p_conversation_id
     and a.is_current
     and a.id <> p_artifact_id;

  return query
  update public.project_artifacts a
     set is_current = true
   where a.id = p_artifact_id
     and a.conversation_id = p_conversation_id
  returning a.*;
end;
$$;

revoke all on function public.activate_project_artifact(uuid, uuid) from public, anon, authenticated;
grant execute on function public.activate_project_artifact(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Shared rate-limit counter.
--    Fixed windows keyed by a SHA-256 of the caller key, so no raw IP is
--    stored. Only service_role may call it; the table has RLS with no policies.
-- ---------------------------------------------------------------------------
create table if not exists public.rate_limit_buckets (
  scope text not null,
  key_hash text not null,
  window_start timestamptz not null,
  count integer not null default 0,
  primary key (scope, key_hash, window_start)
);

create index if not exists rate_limit_buckets_window_idx
  on public.rate_limit_buckets (window_start);

alter table public.rate_limit_buckets enable row level security;
revoke all on public.rate_limit_buckets from public, anon, authenticated;
grant all on public.rate_limit_buckets to service_role;

create or replace function public.check_rate_limit(
  p_scope text,
  p_key text,
  p_limit integer,
  p_window_seconds integer
)
returns table (allowed boolean, retry_after integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_window_seconds integer := greatest(1, coalesce(p_window_seconds, 60));
  v_window timestamptz;
  v_count integer;
begin
  if p_scope is null or coalesce(p_limit, 0) <= 0 then
    return query select true, 0;
    return;
  end if;

  v_window := to_timestamp(
    floor(extract(epoch from v_now) / v_window_seconds) * v_window_seconds
  );

  insert into public.rate_limit_buckets (scope, key_hash, window_start, count)
  values (
    left(p_scope, 80),
    -- sha256(bytea) is a core PostgreSQL function: unlike pgcrypto's digest()
    -- it does not depend on where the extension is installed (Supabase keeps
    -- pgcrypto in the `extensions` schema, outside this function's search_path).
    encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex'),
    v_window,
    1
  )
  on conflict (scope, key_hash, window_start)
  do update set count = public.rate_limit_buckets.count + 1
  returning public.rate_limit_buckets.count into v_count;

  -- Opportunistic sweep of windows that can no longer affect a decision.
  if random() < 0.02 then
    delete from public.rate_limit_buckets b
     where b.window_start < v_now - interval '1 hour';
  end if;

  if v_count > p_limit then
    return query select
      false,
      greatest(1, ceil(extract(epoch from (v_window + v_window_seconds * interval '1 second' - v_now)))::integer);
  else
    return query select true, 0;
  end if;
end;
$$;

revoke all on function public.check_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 7. Sweep abandoned holds. reserve_user_credits already releases a user's
--    own stale holds lazily; this lets a cron release everyone's.
-- ---------------------------------------------------------------------------
create or replace function public.release_stale_credit_reservations(
  p_older_than interval default interval '30 minutes'
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.credit_reservations cr
     set status = 'released'
   where cr.status = 'reserved'
     and cr.created_at < now() - coalesce(p_older_than, interval '30 minutes');
  get diagnostics v_released = row_count;
  return v_released;
end;
$$;

revoke all on function public.release_stale_credit_reservations(interval) from public, anon, authenticated;
grant execute on function public.release_stale_credit_reservations(interval) to service_role;

commit;
