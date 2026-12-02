-- ============================================================================
-- 0014 — Schema reconciliation & the one-time 5-credit signup guarantee
-- ============================================================================
-- Additive / non-destructive. No table, column or row is dropped, no RLS is
-- disabled, no balance is lowered. Safe to re-run (idempotent).
--
-- Why this exists
--   * supabase/MASTER_CLOUD_SCHEMA.sql still carries the retired 12-phase
--     defaults: profiles.credits DEFAULT 100 and a handle_new_user() that
--     writes 100 straight into user_credits, bypassing the ledger. A database
--     bootstrapped from that file alone therefore grants 100 credits instead
--     of the product's 5, and its user_credits/credit_ledger rows never get a
--     `signup_grant` audit entry.
--   * 0007 / 0009 / 0011 / 0013 already ship the correct machinery
--     (ensure_user_credits, reserve/commit/release RPCs, ledger-backed signup).
--     This migration re-asserts that machinery for databases that skipped any
--     of those steps, and repairs accounts that never got a user_credits row.
--
-- Security notes
--   * Credits are ONLY granted once, keyed by the user_credits primary key.
--     Later logins read the existing balance; nothing is reset or topped up.
--   * An explicit, already-spent balance is never resurrected.
--   * RLS on profiles is left as 0013 configured it: authenticated users may
--     SELECT their own row and UPDATE display_name only. `credits` and `role`
--     stay service_role-only.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Defaults: the product grants 5.00, never 100. Existing rows untouched.
-- ---------------------------------------------------------------------------
alter table public.profiles
  alter column credits set default 5.00;

do $$
begin
  -- Only narrow the default; never rewrite balances that already exist.
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'credits'
      and data_type in ('integer', 'bigint', 'smallint')
  ) then
    execute 'alter table public.profiles alter column credits type numeric(12, 2) using credits::numeric(12, 2)';
  end if;
end;
$$;

-- app_settings.default_signup_credits drives every grant below. Create the row
-- if an older database never inserted it (0001 seeds it; MASTER-only does not).
do $$
begin
  if to_regclass('public.app_settings') is not null then
    insert into public.app_settings (id, signup_open, default_signup_credits)
    values (true, true, 5.00)
    on conflict (id) do nothing;

    update public.app_settings
       set default_signup_credits = 5.00
     where id = true
       and default_signup_credits is null;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Authoritative balance table + immutable ledger + reservations
--    (identical to 0007; re-created only when missing).
-- ---------------------------------------------------------------------------
create table if not exists public.user_credits (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  balance numeric(12, 2) not null default 5.00 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.credit_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  delta numeric(12, 2) not null,
  reason text not null,
  model_id uuid references public.catalog_models (id) on delete set null,
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  created_at timestamptz not null default now()
);

create table if not exists public.credit_reservations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  status text not null default 'reserved' check (status in ('reserved', 'committed', 'released')),
  created_at timestamptz not null default now()
);

alter table public.credit_reservations
  add column if not exists request_id uuid;

create index if not exists credit_ledger_user_time_idx
  on public.credit_ledger (user_id, created_at desc);

create index if not exists credit_reservations_user_status_idx
  on public.credit_reservations (user_id, status, created_at desc);

create unique index if not exists credit_reservations_user_request_uidx
  on public.credit_reservations (user_id, request_id)
  where request_id is not null;

alter table public.user_credits enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.credit_reservations enable row level security;

revoke all on public.user_credits from public, anon, authenticated;
revoke all on public.credit_ledger from public, anon, authenticated;
revoke all on public.credit_reservations from public, anon, authenticated;

grant select on public.user_credits to authenticated;
grant select on public.credit_ledger to authenticated;

drop policy if exists "user_credits: read own" on public.user_credits;
create policy "user_credits: read own"
  on public.user_credits for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "credit_ledger: read own" on public.credit_ledger;
create policy "credit_ledger: read own"
  on public.credit_ledger for select
  to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 3. ensure_user_credits(user_id, signup_credits): grant 5 once, then keep.
--    SECURITY DEFINER so the auth trigger can call it even though browser
--    roles have no write access. Callable by service_role only.
-- ---------------------------------------------------------------------------
create or replace function public.ensure_user_credits(
  p_user uuid,
  p_signup_credits numeric default 5.00
)
returns table (balance numeric, granted boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_grant numeric(12, 2);
  v_balance numeric(12, 2);
begin
  -- 5.00 unless app_settings overrides it. Never below zero.
  if p_signup_credits is null then
    select coalesce(default_signup_credits, 5.00)
      into v_grant
      from public.app_settings
     where id = true
     limit 1;
  else
    v_grant := p_signup_credits;
  end if;
  v_grant := greatest(0, round(coalesce(v_grant, 5.00)::numeric, 2));

  insert into public.user_credits (user_id, balance, updated_at)
  values (p_user, v_grant, now())
  on conflict (user_id) do nothing
  returning user_credits.balance into v_balance;

  if found then
    -- First row for this account: record the one-time audit entry.
    insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
    values (p_user, v_grant, 'signup_grant', null, 0, 0);

    update public.profiles
       set credits = v_balance,
           updated_at = now()
     where id = p_user
       and (public.profiles.credits is null or public.profiles.credits <> v_balance);

    return query select v_balance, true;
    return;
  end if;

  -- Row already existed: NEVER re-grant. Return the live balance.
  select uc.balance into v_balance
    from public.user_credits uc
   where uc.user_id = p_user;

  return query select coalesce(v_balance, 0.00), false;
end;
$$;

revoke all on function public.ensure_user_credits(uuid, numeric) from public, anon, authenticated;
grant execute on function public.ensure_user_credits(uuid, numeric) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Backfill: registered users with no ledger row get exactly one 5-credit
--    grant. ON CONFLICT DO NOTHING keeps this safe to re-run, and users who
--    already have a row are never touched (spent balances are preserved).
-- ---------------------------------------------------------------------------
-- NOTE: user_credits has no `created_at` column (0007 declares user_id,
-- balance, updated_at only) — the column list must match that exactly.
with inserted as (
  insert into public.user_credits (user_id, balance, updated_at)
  select p.id, 5.00, now()
    from public.profiles p
   where not exists (select 1 from public.user_credits uc where uc.user_id = p.id)
  on conflict (user_id) do nothing
  returning user_id, balance
)
insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
select user_id, balance, 'signup_grant', null, 0, 0
  from inserted;

-- Keep profiles.credits in sync for the users we just repaired. Only rows that
-- have no meaningful balance (NULL) are written, so a spent 0.00 stays 0.00.
update public.profiles p
   set credits = uc.balance,
       updated_at = now()
  from public.user_credits uc
 where uc.user_id = p.id
   and p.credits is null;

-- ---------------------------------------------------------------------------
-- 5. Auth trigger: one profile + exactly one 5-credit grant per new user.
--    Mirrors 0013 (display_name / full_name / avatar_url fill) and is
--    idempotent thanks to ON CONFLICT DO NOTHING + the ledger primary grant.
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_signup numeric(12, 2) := 5.00;
  v_name text;
begin
  if to_regclass('public.app_settings') is not null then
    begin
      select coalesce(default_signup_credits, 5.00)
        into v_signup
        from public.app_settings
       where id = true
       limit 1;
    exception when undefined_column then
      v_signup := 5.00;
    end;
  end if;
  v_signup := greatest(0, round(coalesce(v_signup, 5.00)::numeric, 2));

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

  -- One-time 5-credit grant (ledger-backed). Safe under concurrent first logins.
  perform public.ensure_user_credits(new.id, v_signup);

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 6. Keep public.profiles read-own / write-narrow (re-assert 0013; harmless
--    when 0013 already ran). Contributors must never move credits or role.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'profiles' and policyname = 'profiles: read own'
  ) then
    drop policy if exists "Users access own profile" on public.profiles;
    create policy "profiles: read own"
      on public.profiles for select
      to authenticated
      using (id = auth.uid());
  end if;
end;
$$;

revoke insert, delete, truncate, references, trigger on public.profiles from anon, authenticated;
revoke update on public.profiles from anon, authenticated;
grant update (display_name) on public.profiles to authenticated;

commit;
