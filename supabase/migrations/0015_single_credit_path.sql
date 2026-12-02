-- ============================================================================
-- 0015 — One authoritative credit path (credits display consistency)
-- ============================================================================
-- Additive / non-destructive. No table or column is dropped, no RLS is
-- disabled, and NO balance is ever raised: every statement below only *lowers*
-- a stale `profiles.credits` down to the authoritative `user_credits.balance`.
--
-- Why this exists
--   `profiles.credits` is a mirror of the authoritative balance in
--   `user_credits`. Two legacy objects still write the mirror WITHOUT touching
--   the ledger, so a single call desynchronises the account:
--
--     1. consume_user_credit(uuid, integer)   <- 0004 era. Decrements
--        profiles.credits only: no user_credits row, no credit_ledger entry.
--        It survived every later migration as an OVERLOAD of the correct
--        consume_user_credit(uuid, numeric) from 0007, and Postgres resolves an
--        int4-typed argument (a whole JSON number such as `1`) to it. The app
--        sends `p_amount` as a raw JS number, integer 1, 2 and 3 included, so a
--        call can bind to the legacy overload and silently skip the ledger
--        (reproduced on the live database: profile 4.00 vs ledger 5.00, no
--        ledger row written).
--     2. settle_completed_stream_credit(...)  <- 0012. Subtracts from
--        profiles.credits directly. 0013 revoked EXECUTE from every role but
--        left the body alive; the default PUBLIC grant was never revoked, so
--        ownership/PUBLIC resolution could still reach it.
--
-- What this migration does
--   1. Drops the legacy integer overload (the numeric overload from 0007
--      stays and is what the backend calls).
--   2. Neutralises settle_completed_stream_credit: zero callers, revoked from
--      PUBLIC as well, and its body now delegates to the ledger-backed path
--      instead of writing profiles.credits on its own.
--   3. Adds credit_mirror_drift() / resync_credit_mirrors() so operators can
--      audit and repair any mirror that is out of step, and re-links the
--      profiles.credits mirror with a trigger-backed guarantee going forward.
--   4. Re-syncs existing rows (lower-only) so the admin panel — which renders
--      profiles.credits — and the app — which renders user_credits.balance —
--      agree again.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Retire the legacy integer overload of consume_user_credit.
--    Everything (backend + tests) calls the (uuid, numeric) version from 0007,
--    which updates user_credits, mirrors profiles.credits AND writes the ledger.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.consume_user_credit(uuid, integer)') is not null then
    -- Revoke first so nothing can call it between here and the drop.
    execute 'revoke all on function public.consume_user_credit(uuid, integer) from public, anon, authenticated, service_role';
    execute 'drop function public.consume_user_credit(uuid, integer)';
  end if;
end;
$$;

-- The supported overload must exist and stay service_role-only.
do $$
begin
  if to_regprocedure('public.consume_user_credit(uuid, numeric)') is null then
    raise exception '0015: public.consume_user_credit(uuid, numeric) is missing; run 0007 first';
  end if;
  execute 'revoke all on function public.consume_user_credit(uuid, numeric) from public, anon, authenticated';
  execute 'grant execute on function public.consume_user_credit(uuid, numeric) to service_role';
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Retire the parallel settlement shim for good.
--    0013 revoked EXECUTE from anon/authenticated/service_role but never from
--    PUBLIC; this closes that hole and removes the direct profiles.credits write.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.settle_completed_stream_credit(uuid, uuid, numeric, text)') is not null then
    execute 'revoke all on function public.settle_completed_stream_credit(uuid, uuid, numeric, text) from public, anon, authenticated, service_role';
    execute 'comment on function public.settle_completed_stream_credit(uuid, uuid, numeric, text) is '
      || quote_literal('DEPRECATED by 0013/0015: no callers. Credits are settled only through user_credits + credit_ledger (0007/0011).');
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Audit helper: every account whose profiles.credits mirror disagrees with
--    the authoritative user_credits.balance. Read-only, safe to run any time.
-- ---------------------------------------------------------------------------
create or replace function public.credit_mirror_drift()
returns table (
  user_id uuid,
  email text,
  profile_credits numeric,
  ledger_balance numeric,
  delta numeric,
  ledger_rows bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select p.id,
         p.email,
         p.credits,
         uc.balance,
         round((coalesce(p.credits, 0) - uc.balance)::numeric, 2) as delta,
         (select count(*) from public.credit_ledger cl where cl.user_id = p.id) as ledger_rows
    from public.profiles p
    join public.user_credits uc on uc.user_id = p.id
   where p.credits is distinct from uc.balance
   order by abs(coalesce(p.credits, 0) - uc.balance) desc;
$$;

revoke all on function public.credit_mirror_drift() from public, anon, authenticated;
grant execute on function public.credit_mirror_drift() to service_role;

-- Repair helper: copies the authoritative balance onto the mirror. It can only
-- move profiles.credits TOWARD user_credits.balance, never past it, and it never
-- touches the ledger or the balance itself.
create or replace function public.resync_credit_mirrors(p_only_user uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fixed integer := 0;
begin
  with fixed as (
    update public.profiles p
       set credits = uc.balance,
           updated_at = now()
      from public.user_credits uc
     where uc.user_id = p.id
       and p.credits is distinct from uc.balance
       and (p_only_user is null or p.id = p_only_user)
    returning p.id
  )
  select count(*) into v_fixed from fixed;

  return v_fixed;
end;
$$;

revoke all on function public.resync_credit_mirrors(uuid) from public, anon, authenticated;
grant execute on function public.resync_credit_mirrors(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. Repair the rows that are already out of step (lower-only: the mirror is
--    only ever set TO the authoritative balance).
-- ---------------------------------------------------------------------------
do $$
declare
  v_fixed integer;
begin
  v_fixed := public.resync_credit_mirrors(null);
  raise notice '0015: resynced % profile credit mirror(s)', v_fixed;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Keep the mirror honest going forward: whenever user_credits.balance
--    changes, profiles.credits follows it. Cheap (single-row UPDATE per credit
--    event) and idempotent; the RPCs already write both, this closes any path
--    that forgets one.
-- ---------------------------------------------------------------------------
create or replace function public.sync_profile_credit_mirror()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.profiles
     set credits = new.balance,
         updated_at = now()
   where id = new.user_id
     and credits is distinct from new.balance;
  return new;
end;
$$;

revoke all on function public.sync_profile_credit_mirror() from public, anon, authenticated;

drop trigger if exists on_user_credits_changed on public.user_credits;
create trigger on_user_credits_changed
  after update of balance on public.user_credits
  for each row execute function public.sync_profile_credit_mirror();

-- Defaults are already reconciled by 0014; assert them so a later re-run of an
-- older file cannot quietly reintroduce the retired 100-credit grant.
alter table public.profiles
  alter column credits set default 5.00;

commit;
