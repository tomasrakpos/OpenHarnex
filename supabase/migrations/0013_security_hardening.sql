-- ============================================================================
-- 0013 — Security hardening for the 0012 cloud schema
-- ============================================================================
-- Additive / tightening only. No table, column or row is dropped; no RLS is
-- disabled. Every statement is idempotent and safe to re-run.
--
-- Fixes (see PHASE0_ARCHITECTURE_AUDIT.md):
--   C1  profiles privilege escalation: 0012 added a FOR ALL "own row" policy
--       and INSERT/DELETE were never revoked, so a user could delete their
--       profile and re-insert it with role = 'admin'. The server trusts
--       profiles.role (resolveAuth → adminGate).
--   C2  platform_providers trusted JWT user_metadata.is_admin, which any user
--       can set on themselves via supabase.auth.updateUser(). Replaced with
--       the server-maintained public.is_admin() (profiles.role).
--   C3  0012 handle_new_user granted a hard-coded 100 credits by writing
--       user_credits directly, bypassing the ledger and app_settings policy.
--       Restored the 0009 behaviour (app_settings.default_signup_credits via
--       ensure_user_credits) while keeping the 0012 full_name / avatar_url
--       fill. The unused settle_completed_stream_credit (writes
--       profiles.credits directly → desync with user_credits) is retired from
--       every role.
--   H3  user_providers FOR ALL policy re-exposed api_key_ciphertext and let a
--       browser client PATCH base_url directly (bypassing SSRF validation).
--       The app only touches this table with the service role.
--
-- Browser code only queries public.user_sync_records directly (accountSync.ts),
-- so none of the tables tightened here are read by the frontend.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- profiles: make sure the columns the server and is_admin() rely on exist
-- (a database bootstrapped only from MASTER_CLOUD_SCHEMA.sql lacks them).
-- ---------------------------------------------------------------------------
alter table public.profiles add column if not exists display_name text;
alter table public.profiles add column if not exists role text not null default 'user';
alter table public.profiles add column if not exists status text not null default 'active';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass and conname = 'profiles_role_check'
  ) then
    alter table public.profiles
      add constraint profiles_role_check check (role in ('user', 'admin')) not valid;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.profiles'::regclass and conname = 'profiles_status_check'
  ) then
    alter table public.profiles
      add constraint profiles_status_check check (status in ('active', 'blocked')) not valid;
  end if;
end;
$$;

-- C1: browser roles may read their own row and edit display_name only.
drop policy if exists "Users access own profile" on public.profiles;

revoke insert, delete, truncate, references, trigger on public.profiles from anon, authenticated;
revoke update on public.profiles from anon, authenticated;
grant update (display_name) on public.profiles to authenticated;
revoke all on public.profiles from anon;

drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own"
  on public.profiles for select
  to authenticated
  using (id = auth.uid());

drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own"
  on public.profiles for update
  to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- ---------------------------------------------------------------------------
-- C2: single source of truth for admin checks inside the database.
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role = 'admin'
      and p.status = 'active'
  );
$$;

revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated, service_role;

drop policy if exists "Admins full access platform providers" on public.platform_providers;
create policy "Admins full access platform providers"
  on public.platform_providers for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- platform_providers.api_key is plaintext and no code path reads this table
-- from the browser; keep it service-role only.
revoke all on public.platform_providers from anon, authenticated;

-- ---------------------------------------------------------------------------
-- H3: user_providers is server-only (service role). Remove browser access.
-- ---------------------------------------------------------------------------
drop policy if exists "Users access own providers" on public.user_providers;
revoke all on public.user_providers from anon, authenticated;

-- ---------------------------------------------------------------------------
-- C3: signup credits follow app_settings + the ledger again.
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
      select coalesce(default_signup_credits, 5.00) into v_signup
      from public.app_settings
      where id = true
      limit 1;
    exception when undefined_column then
      v_signup := 5.00;
    end;
  end if;
  v_signup := coalesce(v_signup, 5.00);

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
  on conflict (id) do update
    set full_name = coalesce(public.profiles.full_name, excluded.full_name),
        avatar_url = coalesce(public.profiles.avatar_url, excluded.avatar_url),
        display_name = coalesce(public.profiles.display_name, excluded.display_name);

  -- Ledger-backed grant (0007/0009). Idempotent: does nothing when the
  -- user_credits row already exists.
  if to_regprocedure('public.ensure_user_credits(uuid, numeric)') is not null then
    perform public.ensure_user_credits(new.id, v_signup);
  end if;

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Retire the parallel settlement path (zero callers in the codebase).
do $$
begin
  if to_regprocedure('public.settle_completed_stream_credit(uuid, uuid, numeric, text)') is not null then
    execute 'revoke all on function public.settle_completed_stream_credit(uuid, uuid, numeric, text) from public, anon, authenticated, service_role';
    execute 'comment on function public.settle_completed_stream_credit(uuid, uuid, numeric, text) is '
      || quote_literal('DEPRECATED by 0013: credits are settled only through user_credits/credit_ledger RPCs (0007/0011).');
  end if;
end;
$$;

-- credit_transactions is a dead parallel log; keep read-own for history but
-- make sure browsers can never write it.
revoke insert, update, delete, truncate on public.credit_transactions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Attachments: browsers upload straight to Storage (accountSync.ts), so the
-- size cap must be enforced by Storage itself. Mirrors the client's
-- MAX_BLOB_BYTES (25 MB). Only applied when no limit has been set already.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('storage.buckets') is not null then
    update storage.buckets
      set file_size_limit = 26214400
      where id = 'user-files' and file_size_limit is null;
  end if;
end;
$$;

commit;
