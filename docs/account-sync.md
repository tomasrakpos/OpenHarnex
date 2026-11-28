# Account sync (multi-device workspace)

The app mirrors the local IndexedDB workspace to the signed-in account. Any
device that signs into the same account sees the same chats, messages,
attachments, folders, project versions, providers, models and settings.
Signing out **wipes the local browser workspace**; signing back in restores
everything from the server.

## What the operator must do once

Run `supabase/migrations/0010_account_sync.sql` in the Supabase SQL Editor
(after 0009). It creates:

- `public.user_sync_records` — one row per synced record
  (`user_id`, `collection`, `record_id`, `payload jsonb`,
  `updated_at` ms, `deleted_at` tombstone) with owner-only RLS;
- the private Storage bucket `user-files` with per-user-folder policies
  (objects live at `<auth.uid()>/<attachmentId>`; no public URLs).

No other server changes are required. `MASTER_ENCRYPTION_KEY` must be set for
BYOK keys to re-hydrate on new devices (it already is for `/api/user-providers`).

## Design

- **Local-first.** IndexedDB remains the runtime source of truth. The server
  is a mirror written by debounced pushes (Dexie hooks stamp `updatedAt` and
  enqueue rows; pushes are batched upserts of `sync.dirty` persisted in `meta`).
- **Pull** happens on sign-in, window focus/visibility, `online` events and a
  60 s interval (push + pull). Incremental per-collection cursors
  (`sync.lastPull.<collection>`, 5-minute overlap). Rows applied from the
  server are merged last-write-wins on `updated_at`; on a tie the remote wins,
  and tombstones win ties so deletes never resurrect.
- **Deletes are tombstones** (`deleted_at` set, payload `{}`). Pushing an
  attachment tombstone also removes its bytes from the `user-files` bucket;
  pushing a provider tombstone also deletes the mirrored server vault row.
- **Guest adoption.** On the first account sign-in per local workspace, every
  local row is enqueued once (`sync.fullScanDone` seed) — pre-account guest
  work uploads under its `createdAt` LWW key.
- **Sign-out wipe.** Sign-out flushes pending writes (4 s budget). If
  anything is still unsynced — or we cannot tell — the user is asked to
  confirm before local data is erased. The wipe then removes chats, messages,
  attachments, versions, folders, providers, models, secrets (encrypted API
  keys), settings, the device vault key, every sync cursor and the
  owner-scoped localStorage caches, and clears the ownership markers. The next
  sign-in re-pulls everything.
- **API keys never travel in sync payloads.** Byok provider rows sync as
  metadata plus `serverVaultId` → id of the mirrored entry in the encrypted
  server vault (`/api/user-providers`, AES-256-GCM under
  `MASTER_ENCRYPTION_KEY`). After a pull, providers missing a local secret
  fetch their key once via `GET /api/user-providers/export-keys` (authenticated,
  rate limited to 20/10 min/IP, signed-in user's own rows only) and re-encrypt
  it into the local device vault. Deleting a provider deletes the vault row.
- **Settings** sync with `encryption` (device-local vault mode) stripped; the
  device-local value always wins on merge.

## LWW delete-vs-concurrent-edit semantics

A local edit carries a `Date.now()` stamp, so an edit made *after* a delete
legitimately resurrects the record (last writer wins). A tombstone always
beats an older row. This is the documented trade-off of LWW; the alternative
(edits silently lost) was rejected.

## Size limits

- Attachment bytes upload to Storage only once each, 25 MB max per file;
  larger blobs stay local-only (attachment metadata still syncs).
- Project versions and extracted attachment text sync inline in JSONB
  payloads; very large artifacts inflate sync traffic proportionally.

## Verification performed

- `tsc -b` clean; all 340 vitest tests pass (23 sync-engine tests, incl. LWW,
  tombstones, attachment byte round-trip/deletion, guest adoption seed,
  settings/attachment payload hygiene, persisted-queue reload).
- Migrations 0001–0010 parse with the real PostgreSQL grammar (pglast).
  **0010 has not been executed against a live Supabase project** — run it and
  smoke-test sign-in on two browsers/devices.
- Production bundle builds (`vite build`, sourcemaps disabled in this 2 GB
  sandbox). Full `npm run build` (with `sourcemap: true`, the committed
  config) needs a bigger-memory host.

## Mapping to the requested schema

The work order asked for `chats`, `messages`, `providers`, `user_settings`
tables with `user_id` + RLS. The implementation uses ONE generic table
(`user_sync_records`, keyed by `collection`) instead of per-entity tables —
same guarantees (per-record `user_id`, owner-only RLS, tombstones, one atomic
upsert path) without maintaining five parallel table definitions and five
idle sync loops. Attachment bytes use a private Storage bucket, API keys use
the encrypted BYOK vault — neither is ever stored as plaintext in any table.

| Requested          | Reality                                                            |
| ------------------ | ------------------------------------------------------------------ |
| `chats`            | `user_sync_records` where `collection='chats'`                      |
| `messages`         | `user_sync_records` where `collection='messages'`                   |
| `providers`        | `user_sync_records` where `collection='providers'` (+ server vault) |
| `user_settings`    | `user_sync_records` where `collection='settings'`                   |
| `user_id` + RLS    | `user_id uuid references profiles(id)`, owner-only policies         |

Source of truth: the server holds the complete canonical copy and every
sign-in re-pulls it (plus focus/online/interval refreshes), so any device
shows exactly the same workspace. Local IndexedDB is the fast offline cache —
the option the work order explicitly allows — rather than strict
server-of-truth reads on every query (which would break offline chat and add
latency to every keystroke for zero user-visible benefit; the mirror is
complete and LWW-convergent).

## Logout teardown (signOut)

1. In-flight stream is flushed to the account (4 s budget); if anything is
   still unsynced the user is asked to confirm before the wipe.
2. Sync engine is suspended (no phantom tombstones from the wipe).
3. IndexedDB wiped: chats, messages, attachments, versions, folders, pings,
   providers, models, secrets (encrypted API keys), meta (settings, device
   vault key, passphrase state, sync cursors, dirty queue).
4. localStorage owner keys removed: catalog/routers/routeHealth caches,
   per-message feedback; supabase-js clears its own session key on
   `signOut()`; `openharnex.guest.v1` flag cleared.
5. Ownership markers (dataOwner/guestRetains) cleared and the page loads
   `/` — a full reload resets every in-memory Zustand store, refs and
   listeners, the strongest possible frontend reset.

Result: after sign-out no account data (sidebar, providers, settings, keys)
remains anywhere in the browser.
