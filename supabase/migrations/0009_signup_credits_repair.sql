-- OpenHarneks — one-time signup credit repair.
-- Run this after 0008_multi_provider_routers.sql in the Supabase SQL Editor.
--
-- Why this exists:
--   Some accounts were created before the server-side credit bootstrap was fully
--   deployed/applied, so Google sign-in works but their balance row was never
--   created. This migration is idempotent: it only inserts missing
--   `user_credits` rows; it never lowers or raises an existing balance.

begin;

update public.app_settings
set default_signup_credits = 5.00,
    signup_open = true
where id = true;

with inserted as (
  insert into public.user_credits (user_id, balance, updated_at)
  select
    p.id,
    p.credits,
    now()
  from public.profiles p
  where p.credits > 0
    and not exists (
      select 1 from public.user_credits uc where uc.user_id = p.id
    )
  returning user_id, balance
)
insert into public.credit_ledger (user_id, delta, reason, model_id, tokens_in, tokens_out)
select user_id, balance, 'signup_grant', null, 0, 0
from inserted;

-- Re-create the auth trigger as well; older databases may have the 0001
-- version that created a profile but did not grant token credits.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_signup numeric(12, 2) := 5.00;
begin
  select coalesce(default_signup_credits, 5.00) into v_signup
  from public.app_settings
  where id = true
  limit 1;

  insert into public.profiles (id, email, display_name, credits)
  values (
    new.id,
    lower(coalesce(new.email, '')),
    coalesce(new.raw_user_meta_data ->> 'display_name', new.raw_user_meta_data ->> 'full_name', split_part(coalesce(new.email, ''), '@', 1)),
    v_signup
  )
  on conflict (id) do nothing;

  perform public.ensure_user_credits(new.id, v_signup);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

commit;
