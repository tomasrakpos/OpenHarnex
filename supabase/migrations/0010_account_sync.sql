-- OpenHarnex — account-scoped sync for the local workspace.
-- Run this after 0009_signup_credits_repair.sql in the Supabase SQL Editor.
--
-- What this gives users:
--   sign in on any device -> the same chats, messages, providers, models,
--   project versions, folders, settings and attachments appear; sign-out
--   wipes the local browser workspace (latest server copy is re-pulled on
--   the next sign-in).
--
-- Design notes:
--   * The local IndexedDB remains the source of truth at runtime; the server
--     is a mirror. Push happens on local writes (debounced), pull happens on
--     sign-in and on window focus. Conflicts are last-write-wins on the
--     client-supplied `updated_at` (milliseconds since epoch).
--   * Deletes are tombstones (`deleted_at` set, payload cleared) so an old
--     device cannot resurrect a deleted record.
--   * Rows never contain API keys: BYOK provider keys are mirrored through
--     the encrypted server vault (/api/user-providers), not this table.
--   * Only the account owner can read/write their rows (RLS below). The
--     service role bypasses RLS as usual for administration.
--   * Attachment bytes live in the private `user-files` Storage bucket under
--     `<auth.uid()>/<attachmentId>`; metadata is synced as records.

begin;

-- ---------------------------------------------------------------------------
-- Generic per-record sync mirror
-- ---------------------------------------------------------------------------
create table if not exists public.user_sync_records (
  user_id    uuid   not null references public.profiles (id) on delete cascade,
  collection text   not null check (char_length(collection) between 1 and 40),
  record_id  text   not null check (char_length(record_id) between 1 and 128),
  payload    jsonb  not null default '{}'::jsonb,
  updated_at bigint not null,                          -- client wall-clock ms, LWW key
  deleted_at bigint,                                   -- tombstone marker (ms)
  primary key (user_id, collection, record_id)
);

create index if not exists user_sync_records_user_collection_updated
  on public.user_sync_records (user_id, collection, updated_at desc);

alter table public.user_sync_records enable row level security;

drop policy if exists user_sync_records_select on public.user_sync_records;
create policy user_sync_records_select on public.user_sync_records
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists user_sync_records_insert on public.user_sync_records;
create policy user_sync_records_insert on public.user_sync_records
  for insert to authenticated with check (auth.uid() = user_id);

drop policy if exists user_sync_records_update on public.user_sync_records;
create policy user_sync_records_update on public.user_sync_records
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists user_sync_records_delete on public.user_sync_records;
create policy user_sync_records_delete on public.user_sync_records
  for delete to authenticated using (auth.uid() = user_id);

-- ---------------------------------------------------------------------------
-- Private bucket for attachment / project binary payloads
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('user-files', 'user-files', false)
on conflict (id) do nothing;

-- Objects are addressed as `<user_id>/<attachment_id>`; the first path
-- segment must match the caller's uid. No public URLs exist for these.
drop policy if exists user_files_select on storage.objects;
create policy user_files_select on storage.objects
  for select using (
    bucket_id = 'user-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists user_files_insert on storage.objects;
create policy user_files_insert on storage.objects
  for insert with check (
    bucket_id = 'user-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists user_files_update on storage.objects;
create policy user_files_update on storage.objects
  for update using (
    bucket_id = 'user-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists user_files_delete on storage.objects;
create policy user_files_delete on storage.objects
  for delete using (
    bucket_id = 'user-files'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

commit;
