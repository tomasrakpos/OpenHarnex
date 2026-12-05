# OpenHarnex — Backend Hardening: Engineering Report (Spec V3, Part 22)

Date: 2026-12-01 · Base: `main@86671aa` · Prior audit: `/home/user/PHASE0_ARCHITECTURE_AUDIT.md`

All numbers below come from commands run in the sandbox. Each fix is labelled with how far it has been verified:

- **Implemented**: the code or SQL is written and type-checks / parses.
- **Unit-tested**: automated Vitest tests cover it, with fetch/PostgREST mocked.
- **Live-verified**: run against a real Supabase or Cloudflare deployment. **No item has reached this level.** The Supabase and Vercel connected apps were off during this session, so no grants, migrations or endpoints were checked on live infrastructure.

---

## 1. Verification numbers

| Check | Baseline | After |
|---|---|---|
| `npx vitest run` | 483 passed / 61 files | **507 passed / 62 files, 0 failed (15.9s)** |
| `npx tsc -b --noEmit` | 0 errors | **0 errors** |
| Extra `tsc --strict` on files outside the tsconfig projects (`worker/proxy.ts`, `api/[...route].ts`, `functions/api/health.ts`, new/changed tests) | n/a | **0 errors** |
| `0013_security_hardening.sql` parsed with the PostgreSQL grammar (pglast) | n/a | **30 statements; all 4 PL/pgSQL bodies parse** |
| Production build | `vite build` passed with an 8 GB heap | `npm run build` (sync-skills + `tsc -b` + vite) transformed all 4004 modules, then was **OOM-killed (exit 137) while rendering chunks**. The sandbox has about 2 GB of RAM. `vite build --sourcemap false` with a 1.4 GB heap **finished in 21.6s, exit 0**. The code compiles. Builds with sourcemaps need a machine with more RAM. |

No existing test was deleted or weakened. `tests/serverChat.test.ts` gained 1 case, and the new `tests/securityHardening.test.ts` has 23.

---

## 2. Fixes by severity

### CRITICAL

| ID | Problem | Fix | Status |
|---|---|---|---|
| C1 | **`profiles` privilege escalation.** 0012 added a `FOR ALL` own-row policy, and INSERT/DELETE were never revoked. A user could delete their own profile and re-insert it with `role='admin'`. `resolveAuth` trusts `profiles.role`. | `0013`: drops the `FOR ALL` policy. Revokes INSERT/DELETE/TRUNCATE/UPDATE from `anon`/`authenticated` and re-grants `UPDATE(display_name)` only. Re-creates the 0001 read-own and update-own policies. Also adds `role`/`status`/`display_name` if missing, which fixes databases built from MASTER only. | Implemented; SQL parses; static test. **Needs live grant check.** |
| C2 | **`platform_providers` admin policy trusted JWT `user_metadata.is_admin`.** Users can set this themselves. | `0013`: the policy now uses `public.is_admin()` (`profiles.role`). The table is revoked from browser roles; its plaintext `api_key` column has no code readers. | Implemented; static test. **Needs live check.** |
| C3 | **Signup credits.** 0012 `handle_new_user` granted a hard-coded 100 credits, bypassing the ledger and `app_settings`. A parallel `settle_completed_stream_credit` function wrote `profiles.credits` directly, so balances could drift apart. | `0013`: restored the 0009 flow (`app_settings.default_signup_credits` → `ensure_user_credits` ledger), keeping the 0012 name/avatar fill. The settle function (zero callers) is revoked from every role and marked DEPRECATED. | Implemented; static test. **Needs live check.** |
| C4 | **SSRF.** These hosts bypassed `isPrivateHost` (confirmed by running it with tsx): `[::ffff:127.0.0.1]`, `[::ffff:169.254.169.254]`, `fc00::/7`, `fe80::/10`, `metadata.google.internal`. `proxy.ts` and `worker/proxy.ts` had copies with the same gap. `safeFetch` checked redirect hops only. Saved providers (Path 2) were never re-checked after save. | `urlGuard.ts` now has a real IPv6 parser (details in the note under this table). Unparseable IPv6 fails closed. `proxy.ts` and `worker/proxy.ts` now import the shared function. `safeFetch` validates the **initial** target: https, port 443, no credentials, not private. `executeByokChat` re-checks `base_url` on every call → `400 provider_url_blocked`. | **Unit-tested:** 27 private encodings blocked and 10 public hosts allowed. `fetch` is never called for a blocked target. Path 2 with 4 malicious saved URLs → 400, with 0 upstream calls and 0 credit calls. |

The C4 IPv6 parser blocks:
- IPv4-mapped, IPv4-compatible and IPv4-translated addresses.
- NAT64, Teredo and the documentation range.
- 6to4 addresses that embed a private IPv4 address.
- Unique-local, link-local, site-local and multicast ranges.
- `.internal`, `.local`, `.localhost` and `.home.arpa` names, plus the bare name `metadata`.
- Multicast and reserved IPv4 ranges.
- Raw numeric hostnames such as `2130706433` and `0x7f.1`.

### HIGH

| ID | Problem | Fix | Status |
|---|---|---|---|
| H1 | **Upsert IDOR.** `POST /api/conversations` with someone else's id used `merge-duplicates`, which rewrote `user_id` (account takeover of the row). A foreign message id moved that message into the attacker's conversation. | Pre-checks (`conversationIdOwnedByOther`, `messageIdInOtherConversation`) → `409 id_conflict` and no write. Saving your own rows and creating new ids work unchanged. | Unit-tested. |
| H2 | **Token in URL.** `?access_token=` was accepted on every `/api/conversations` route. | Accepted only on `POST /api/conversations/:id/interrupt`, the `sendBeacon` path, which cannot set headers. | Unit-tested: a query token on GET → 401 with no auth lookup; the beacon → 200. |
| H3 | **`user_providers` exposed to browsers.** 0012's `FOR ALL` policy exposed `api_key_ciphertext` and allowed a direct PATCH of `base_url`. | `0013`: policy dropped and the table revoked from browser roles. The app only accesses it with the service role; the browser queries only `user_sync_records`. The C4 call-time re-check also covers already-tampered rows. | Implemented; static test. **Needs live check.** |
| H4 | **Unauthenticated endpoints that cost money.** | **`/api/preview-intent`:** when accounts are on, anonymous callers get the deterministic no-LLM classification; only verified users spend `SKILL_CLASSIFIER_*`. Behaviour without Supabase is unchanged. **`/api/provider-inspect`:** anonymous callers are limited to 10/min (signed-in users 30/min) and get `Retry-After`. **Client:** `src/lib/serverChat.ts` and `providerInspectClient.ts` now send `Authorization` when signed in. **`/api/coarena` is intentionally still public:** it is the free-model product surface, and it stays IP rate-limited. | Unit-tested: anonymous → 0 classifier calls; signed-in → 1; empty env → 200. |
| H5 | **No password reset.** | `POST /api/auth/reset` → Supabase `/auth/v1/recover` with a same-origin `redirect_to`. It always returns the same 200, so it cannot be used to find accounts. Limits: 5/h per IP and 3/h per email; 503 when not configured. Routed via `auth/[[path]].ts`, Vite and Vercel. | Unit-tested. **There is no UI form yet**: login is Google-only. Setting the new password uses `supabase.auth.updateUser`. |
| H6 | **No health endpoint.** | `GET/HEAD /api/health` returns only booleans and status strings: a database probe (2.5s timeout) plus encryption and admin-secret configured flags. Returns 503 when the database is degraded, with `no-store`. Wired into `functions/api/health.ts`, `vite.config.ts` and `api/[...route].ts`. | Unit-tested. |

### MEDIUM

| Item | Fix | Status |
|---|---|---|
| Unbounded artifact history | `?limit=` with default 50 and max 200 | Implemented |
| No back-off hint when router failover is exhausted | `Retry-After: 60` on 429/503 | Implemented |
| `GET /api/routers/:id` returned 405 | Returns the caller's own router, or 404 | Implemented (not unit-tested) |
| No server-side attachment size cap (browser uploads straight to Storage) | `0013`: `user-files` bucket `file_size_limit` = 25 MB, the same as the client's `MAX_BLOB_BYTES`. Applied only if no limit is set. | Implemented; **needs live check** |
| No CI | `.github/workflows/ci.yml`: `npm ci` → typecheck → vitest | Not run on GitHub yet |
| Docs only covered migrations 0001–0008 | `DEPLOYMENT_AND_CHANGES.txt` and `docs/SETUP.fa.md` now list 0001→0013. MASTER has a header warning. The README test count is updated. | Done |

---

## 3. Files

**Changed (18):**
- `functions/api/_lib/urlGuard.ts`
- `functions/api/_lib/serverChat.ts`
- `functions/api/_lib/conversationsHandler.ts`
- `functions/api/_lib/authHandlers.ts`
- `functions/api/_lib/routersHandler.ts`
- `functions/api/proxy.ts`
- `functions/api/preview-intent.ts`
- `functions/api/provider-inspect.ts`
- `worker/proxy.ts`
- `api/[...route].ts`
- `vite.config.ts`
- `src/lib/serverChat.ts`
- `src/lib/providerInspectClient.ts`
- `tests/serverChat.test.ts`
- `supabase/MASTER_CLOUD_SCHEMA.sql` (comment only)
- `DEPLOYMENT_AND_CHANGES.txt`
- `docs/SETUP.fa.md`
- `README.md`

**New:**
- `supabase/migrations/0013_security_hardening.sql`
- `functions/api/_lib/healthHandler.ts`
- `functions/api/health.ts`
- `tests/securityHardening.test.ts`
- `.github/workflows/ci.yml`
- `ENGINEERING_REPORT.md`

No new dependencies. No table, column or row is dropped, and RLS is never disabled. `0013` replaces three over-broad *policies* with narrower ones. A test fails the build if 0013 ever contains `DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `DELETE FROM` or `DISABLE RLS`.

## 4. Left untouched (already solid; their tests still pass)

- **Credit pipeline:** atomic reserve (`FOR UPDATE` + `p_request_id` + orphan sweep), and every abort path releases the reservation.
- **Secrets and tokens:** BYOK AES-256-GCM, SHA-256 tokens and Supabase token introspection.
- **Auth and admin:** `resolveAuth` ignore-duplicates and the constant-time admin gate.
- **Isolation:** the skills sanitizer, plus account isolation and wipe-on-switch.
- **HTTP safeguards:** the CORS allowlist, 512 KB body cap, CSP/HSTS, and redirect re-validation that strips auth headers.

## 5. Remaining risks

1. **DNS rebinding / private DNS names.** The SSRF guard is lexical. Workers have no resolver, so a public hostname that resolves to a private address is not caught. Cloudflare's egress limits the impact; on Vercel it is a real gap.
2. **Rate limits are per-isolate memory.** Strict global limits need a Durable Object, KV or Upstash.
3. **`/api/coarena` is anonymous** by product decision.
4. **Admin sessions** are 8h stateless HMAC tokens with no server-side revoke.
5. **Unbounded or client-supplied data:** `/api/chat` history is client-supplied (spec 9.2), and admin usage reads use `limit=50000` without pagination.
6. **No password-reset UI** yet.
7. **Unused code:** `user_tokens` are issued but never accepted, and `consumeCredit` is dead code.
8. **Nothing is live-verified.**

## 6. Deployment steps

1. Turn on the **Supabase** connected app or open the SQL Editor. Back up, then run `supabase/migrations/0013_security_hardening.sql` (idempotent).
2. Verify (each should return `false`):
   - `has_table_privilege('authenticated','public.profiles','INSERT')`
   - the same query with `'DELETE'`
   - `has_table_privilege('authenticated','public.user_providers','SELECT')`
3. Deploy, then check that `GET /api/health` returns `{"status":"ok"}`.
4. Add your site origin to Supabase Auth → Redirect URLs, so reset links work.
5. Sign up a test user and confirm the balance equals `app_settings.default_signup_credits` (5.00), not 100.

---

## 7. Chat reliability: blank pages after follow-ups, forgotten history, dropped streams (2026-12-04)

Symptoms reported: a second request ("add a chat room") ends in a blank page; "fix it" ends in another blank page and each round is worse; replies are cut when the user switches apps; the model forgets earlier sites and messages, especially after switching model; a message sometimes gets no answer.

Verification levels as above. Everything below is **Unit-tested**; the two flows marked ◆ were also **driven in a real Chromium against the real app code and a local mock provider** (not a real phone, not a real provider, not a deployed Vercel/Supabase).

| Cause found in the code | Change |
|---|---|
| Every chat asked for at most **4096 output tokens**. A login form fits, a login form plus a chat room does not; the reply was cut inside a file and stored as a finished answer. The finish reason was recorded and never read. | Build/edit requests ask for 16,384 when the setting is still the 4096 default (`src/lib/outputLimit.ts`). A provider that refuses is asked again with the limit it names (client and edge); if the wording is unreadable the client goes back to the user's own setting, the edge to 8192. |
| A cut-off reply was never finished. | `finishCutOffReply` continues it (max 4 rounds, stops without progress, only the end of the reply is re-sent, overlap and repeated code fences are stitched away). Replies that end mid-file are detected even when the provider reports no finish reason. ◆ |
| The relay (`pipeNormalizedStream`) always appended `[DONE]` / a synthetic `stop`, so a provider that hung up looked like a finished answer, and a real `max_tokens` / `MAX_TOKENS` reason was overwritten by that `stop`. | It now reports only endings the upstream really reported, and sends a keep-alive comment every 12 s during long silences. |
| A half-written file became "the current project": the preview rendered a blank page (an unclosed `<script>` swallows the document) and it was sent back to the model as the base. | Files from a reply that ended inside them are flagged `partial` and never replace a complete version. The preview, the chat card and the message say "cut off / Continue" instead of showing a blank page. ◆ |
| The project was sent up to three times (system prompt, old answer, snapshot), the copies could disagree (the stored "latest version" held only the last partial edit), the snapshot cut files at 22 KB without saying so, history was cut to the last 15 messages with no trace, and a system message over 32,000 characters is refused by `/api/chat`. | One snapshot built from the thread being answered (`src/lib/context.ts`), every file accounted for (full or outline), split below the server cap, sized to the model's context window, plus a short deterministic project history (what was asked, which files each answer wrote). |
| `send()` attached the new message to a stored leaf pointer that can lag behind; the screen healed it, the model's context did not. | It uses the same tree-derived leaf as the screen. |
| The heavy design skills (a first build injects ~12k tokens) and an extra classifier call were sent again on "fix it". | An edit of an existing project gets the lean core rules only (~1.3k tokens) and skips the classifier (`src/lib/followUp.ts`). |
| Router members got a fixed 4.5 s to start answering; direct models 45 s per key although the platform wants the first byte within ~25 s. | The router wait scales with the prompt and every attempt shares one 23 s budget; `callWithRotation` takes a deadline. |
| Own-key sends waited on `/api/preview-intent` (LLM classifier plus web search) with no limit. | 8 s limit. |
| A connection dying mid-reply was classified as **CORS** (`classifyException` calls every `TypeError` CORS) and never retried; four error messages (`error.network`, `error.signInRequired`, `error.accountBlocked`, `error.quotaReached`) and two more keys existed in no dictionary, so users saw raw key text. | Mid-stream failures are `network`; the keys exist; a test fails if a used key is undefined. |
| Nothing picked an interrupted reply up again. | `ResumeCoordinator`: after a connection failure, once the page is visible and online, the reply continues by itself (3 tries with growing pauses, never over a newer message). A Web Lock and a screen wake lock are held while streaming (best effort). The 90 s silence limit no longer counts time in the background, is 150 s, and is 25 s after a long absence. ◆ |

Knobs: `BUILD_MAX_OUTPUT_TOKENS` (`outputLimit.ts`), `STREAM_HEARTBEAT_MS` (`upstream.ts`), `FIRST_BYTE_BUDGET_MS` / `ROUTER_UPSTREAM_TIMEOUT_MS` (`serverChat.ts`), `MAX_AUTO_CONTINUES` / `MAX_AUTO_RESUMES`, and the existing `SKILL_MAX_TOKENS` / `SKILL_MAX_TOKENS_PER_SKILL` environment variables for the first-build skill weight.

Not done, on purpose: a reply that keeps being generated **on the server** while the user is away. iOS suspends background pages whatever they hold, so the page can only resume when the user returns. Server-side persistence would change billing and needs a live Supabase and Vercel to test. The platform limits assumed here (first byte within ~25 s, streaming up to ~300 s on the Edge runtime) come from Vercel's documentation and were not checked on the live project.
