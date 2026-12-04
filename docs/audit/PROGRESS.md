# OpenHarnex audit v2 — running progress (secret-free)

Branch: `arena/b5606f89-openharnex` (base `d9a3f17` = main HEAD).
Method: gate protocol of `openharnex-full-backend-builder-credits-audit-prompt-v2.md`.
All live DB access so far is **read-only**. No production change has been made by this session.

## Phase 0 — Preflight: PASS (2026-12-04)

Capabilities:
- Repo read/write, git, gh: YES (branch active, writable).
- Shell + test runners: YES. Node v22.22.3, npm 10.9.8.
- SQL suite database: YES — disposable local PostgreSQL **17.12** via `embedded-postgres`
  (matches live PG 17.12), migrations applied with `scripts/apply-migrations.mjs`.
- Supabase live: YES via connected Supabase connector (project `ilejvqhezejsdftplpxr`,
  ACTIVE_HEALTHY, us-west-2). Read-only queries only.
- Cloudflare Pages deploy/log inspection: **NO direct access** (no Cloudflare connector;
  Vercel is connected but OFF and is never used). Deploy evidence comes from the
  GitHub check-run "Cloudflare Pages" + the repo's `verify4.yml` commit comments.
- HTTP fetch of `https://openharnex.pages.dev/` from the sandbox: **BLOCKED**
  (egress allowlist). The platform page-fetch tool reaches the site but renders
  the SPA (no script tags / raw bytes), so a byte-level sha256 comparison of the
  live bundle is **UNVERIFIED** from this environment. A `workflow_dispatch`
  live-probe workflow is added in this branch so the hash check can run in CI
  with the real build env after merge; manual steps are in the Phase A report.
- Browser automation: NO. Exact manual acceptance steps will be provided (allowed by §1.2).

Baseline (main HEAD `d9a3f17`, before any change):
- Unit: **112 files / 1146 tests — all pass** (`npx vitest run`).
- DOM: **11 files / 46 tests — all pass** (`npm run test:dom`).
- SQL: **5 files / 56 tests — all pass** (local PG 17.12, all 19 repo migrations applied cleanly).
- Typecheck: pass. Production build: pass.
- Pre-existing failures: none.

Handover verification (claims from the previous session):
1. "Migration 0020_agent_mode_and_admin_credit_preview already applied live" — **TRUE**.
   `supabase_migrations.schema_migrations` version `20261204125621`, name
   `0020_agent_mode_and_admin_credit_preview`. Live `routers.agent_mode` and
   `platform_routers.agent_mode` exist (boolean NOT NULL DEFAULT true);
   `public.admin_credit_preview(text, numeric)` exists. **Not re-run.**
   The migration file was missing from the repo — now added verbatim from the live
   recorded statements (`supabase/migrations/0020_agent_mode_and_admin_credit_preview.sql`)
   so repo ↔ live stay in sync. It is NOT applied to live again.
2. "Backup schema backup_20261204 exists" — **TRUE**, but it is a PARTIAL backup:
   4 tables only (`user_credits`, `credit_ledger`, `credit_admin_ledger`, `routers`).
   It is not a full-database restore point. Dashboard PITR status: UNVERIFIED
   (no access) — owner must check Dashboard → Database → Backups.
3. "Partial work on branch arena/a43763c4-openharnex (isBuildIntent,
   PLAIN_CHAT_SYSTEM_PROMPT, duplicate-path overwrite, validatePreviewHtml,
   regex leak sanitizer; 6 tests fail)" — **BRANCH NOT FOUND**. It does not exist
   on origin (`git ls-remote`), and no ref in the repository (all PR heads 1–6,
   all arena branches, tmp/live-probe, tags) contains `isBuildIntent`,
   `PLAIN_CHAT_SYSTEM_PROMPT`, `validatePreviewHtml`, `agent_mode` (code), or a
   0020 migration file. The work was evidently never pushed and is lost with the
   previous sandbox. Nothing could be salvaged directly; the correct ideas are
   re-implemented from scratch in this branch, root-cause first, tests first.
4. "Nothing from that branch is deployed; the site runs the old code" — consistent
   with evidence: main HEAD `d9a3f17` is what Cloudflare deployed (see Phase A).

## Phase A — What is actually live: REPORTED (read-only)

### A1 Deploy truth
- GitHub check-run "Cloudflare Pages" on `d9a3f17` (main HEAD): **success,
  completed 2026-12-04T11:05:41Z** (deploy id f45f5cbb-2e0e-404b-83b9-1f2c1c19bb54).
- The `verify4` probe comment on `d9a3f17` ran at **11:04:24Z — 77s BEFORE the
  deploy finished**, so its "prod entry assets/index-BKHWp3VE.js" is the PREVIOUS
  commit's bundle. Its other probes (api/config 200, api/session 401 without auth,
  api/health 200) are still valid evidence the Functions are alive.
- Local deterministic build of `d9a3f17` (no VITE_* env): entry `index-DWTopZ5i.js`.
  Cloudflare inlines public `VITE_*` env values into the bundle, so a sandbox build
  cannot reproduce its sha256. Both the old and the locally-built entry names now
  return the SPA fallback on live (Pages replaces the asset set per deploy), which
  is consistent with the 11:05:41Z deploy of `d9a3f17` being current.
- **Conclusion:** live = main HEAD `d9a3f17` per Cloudflare's own success record;
  byte-hash equality UNVERIFIED from this sandbox (capability gap, not a detected
  mismatch). Added `.github/workflows/live-probe.yml` (workflow_dispatch) that
  builds the exact commit with the repository's public env and compares sha256
  against live, posting the evidence as a commit comment. Manual check steps are
  in the gate report.

### A2 Supabase truth
- `schema_migrations`: 19 rows. Repo has 0001–0019 + (new) 0020. Live names match
  repo files except live `20261202112815` combines
  `0012_cloud_architecture_v2_and_0013_security_hardening` (repo keeps two files;
  content applied in one migration — cosmetic naming difference, no drift found).
- **Function parity (byte-exact, md5 of pg_get_functiondef, both PG 17.12):**
  `reserve_user_credits`, `settle_credit_reservation`, `commit_credit_reservation`,
  `release_credit_reservation`, `release_stale_credit_reservations`,
  `ensure_user_credits`, `admin_adjust_user_credits` — **all MATCH** the repo
  migrations. The v2 prompt's example drift ("admin_credit_preview declared in
  0016 but absent live") is stale: it is declared in 0016 in the repo, was absent,
  and 0020 (applied 12:56Z today) created it live.
- **GRANT finding A-1 (High):** live `admin_credit_preview` EXECUTE is granted to
  `anon, authenticated, postgres, service_role`. 0020's `REVOKE ALL ... FROM PUBLIC`
  does not remove Supabase's default per-role grants, so any signed-in user (and
  anon) can call this SECURITY DEFINER admin preview (leaks user count / totals).
  Fix ships as migration `0021_admin_credit_preview_lockdown.sql`
  (REVOKE from anon/authenticated/PUBLIC; GRANT service_role only). **Live apply
  needs owner approval (rule 2).** All other credit RPCs are service_role-only ✓.
- RLS: enabled on all 19 user-facing tables checked (user_credits, credit_ledger,
  credit_reservations, credit_admin_ledger, profiles, conversations, messages,
  project_artifacts, user_providers, user_models, routers, router_members,
  usage_events, model_pricing, provider_billing_policies, app_settings, providers,
  catalog_models, provider_keys) ✓.
- Data health: users without credit row **0**; balance ≠ Σ ledger **0**;
  stale holds (>30min) **0**; active holds **0**; `credit_admin_ledger.admin_id IS
  NULL` **0**; negative balances **0**; users **9**, signup grants **9** ✓.
- **Pricing finding A-2 (High, product):** 442 enabled catalog models, only **5**
  have an enabled `model_pricing` row. The other 437 fail closed with
  `pricing_unavailable` (503) — they never run free (good), but the catalog is
  effectively unusable beyond 5 models. **0 enabled routers / 0 platform_routers
  exist live**, so there is no "default router" today. Calibration (C6) and the
  router work (E) need a router + pricing decisions from the owner.

### A3 Backups
- `backup_20261204` schema: 4 credit/router tables (partial, see Phase 0).
- PITR / full restore point: **UNVERIFIED** — owner must check
  Dashboard → Database → Backups and confirm before any live migration.

### §6.4 "Token" section — identified (no change needed)
The credits/account UI "Token" section is **personal API tokens** (`oh_…`), NOT a
redeem/gift code:
- UI: `src/features/auth/AuthPanel.tsx:154-200` (create/list/revoke),
  `src/features/settings/SettingsDialog.tsx:604`,
  `src/features/layout/CreditJellyGauge.tsx:1075` (count tile).
- Backend: `/api/tokens` → `functions/api/_lib/tokenHandlers.ts` (table
  `user_tokens`, sha256-hashed secrets, revoke support); auth via
  `functions/api/_lib/tokenAuth.ts` (Bearer `oh_…`, 30 req/min/token,
  10 bad tries/min/IP). Capabilities: model catalog + chat as the owner.
It is a working, rate-limited, hashed-at-rest feature. Recommendation: keep;
optionally relabel to "کلید API (برای برنامه‌نویس‌ها)" for clarity. No dead route.

## Files-Read Ledger (complete reads; updated each gate)
| path | lines | purpose |
|---|---|---|
| package.json | 122 | scripts/deps; test entry points |
| vite.config.ts | ~700 (first 80 + handler map) | dev server wires the same handlers as Pages Functions |
| vitest.sql.config.ts / vitest.dom.config.ts | 17/16 | SQL/DOM suite configs |
| scripts/apply-migrations.mjs | 92 | local migration runner (refuses non-local) |
| scripts/pg-bootstrap.sql | 97 | Supabase stubs for plain PG |
| .github/workflows/ci.yml | ~80 | CI gates (Node 22, unit/DOM/SQL/build) |
| .github/workflows/verify4.yml | 33 | live probe posting commit comments |
| src/lib/coreSystemPrompt.ts | 56 | lean core builder prompt + markers |
| src/lib/skillHeuristic.ts | 76 | client keyword fallback routing |
| functions/api/_lib/serverChat.ts | 2131 | chat handler: BYOK/router/catalog paths, billing, skills |
| functions/api/_lib/skills/injection.ts | 307 | prompt injection; continuity+identity block (finding B-1) |
| functions/api/_lib/skills/index.ts | 269 | resolveSkillExecution; element-edit path |
| functions/api/_lib/skills/classifier.ts | 449 | paid LLM classifier on every auto turn (finding B-2) |
| functions/api/_lib/skills/types.ts | 160 | skill mode/category types |
| functions/api/_lib/upstream.ts | 1014 | provider adapters; pipeNormalizedStream (openai raw passthrough — finding B-3) |
| functions/api/_lib/credits.ts | 957 | credit policy, reserve/commit/release wrappers |
| functions/api/_lib/billing.ts | 802 | dynamic pricing settlement; aux free path (finding C-1) |
| functions/api/_lib/routersHandler.ts | 1056 (types + resolveRouterForChat fully) | router resolution; RouterRow lacks agent_mode |
| src/lib/streamSanitizer.ts | 451 | client leading-scratchpad regex sanitizer (insufficient for mid-stream leaks) |
| src/lib/codefiles.ts | 604 | file extraction; duplicate-path rename → styles-N.css (finding B-4) |
| src/lib/iterativePayload.ts | 305 | client payload; identity+anti-greeting directive on every path (finding B-1) |
| src/lib/previewHtml.ts | 723 | preview compiler; no validation gate (finding B-5) |
| src/lib/serverChat.ts | 409 | client /api/chat SSE consumer; billing frame |
| src/stores/chats.ts | 2849 (send/streamInto paths fully) | streaming state, preview gating, balance sync |
| src/features/layout/RightPanel.tsx | 1866 (state/candidates/iframe sections fully) | preview candidates, sandboxed iframe, watchdog |
| src/features/layout/CreditJellyGauge.tsx | 1144 (drain logic fully) | cosmetic drain ≤0.96; tokens tile |
| src/features/auth/AuthPanel.tsx | ~400 (tokens/credits sections fully) | Token section = API tokens |
| functions/api/_lib/tokenAuth.ts | ~200 (first 60 + flow) | oh_ token auth |
| supabase/migrations/0015,0016 | 195/658 (credit paths fully) | mirror trigger; reserve/settle/admin RPCs |
| tests/continuity.test.ts | 248 (first 80 + structure) | pins continuity injection contract |

## Findings (open → fixed mapping updated per phase)
- **B-1 (High, product-rule violation) — FIXED (B7):** Harnex identity + anti-greeting
  were injected on EVERY path. Fix: identity moved to a gated `HARNEX_IDENTITY_BLOCK`
  injected SERVER-SIDE only when `resolved.router.agent_mode === true` (RouterRow
  now declares the column; 0020 default true). `CONTINUITY_RULES_BLOCK` keeps only
  anti-greeting + iterative (BUILD intent only). Client `ITERATIVE_SYSTEM_DIRECTIVE`
  stripped of identity. `stripClientIdentityClaims` ignores/spoofs-proof client
  identity claims. Chat gets `PLAIN_CHAT_SYSTEM_BLOCK` (no anti-greeting → "سلام"
  gets a greeting). Tests: `tests/identityEnforcement.test.ts` (13, incl. router
  ON/OFF/null e2e + malicious payload), `tests/buildIntent.test.ts` (45).
- **B-2 (High, cost/latency) — FIXED (B7):** every auto turn paid a classifier LLM
  call. Fix: `classifyRequestCategory` short-circuits obvious chat (greeting/short
  simple question, no build signal) via shared `isSimpleChatTurn` → category chat,
  source heuristic, NO upstream call. Build/complex turns still classify. Proven:
  `dynamicBilling` test 1b — "سلام" = 1 upstream call, answer-only charge.
- **B-3 (High, leak) — FIXED (this phase):** `pipeNormalizedStream` passed
  OpenAI-format chunks through RAW; planning prose inside `content` reached the
  bubble. Fix: shared `src/lib/chatChannels.ts` `createChatChannelFilter` applied
  server-side in `pipeNormalizedStream` for EVERY format (openai now parsed +
  re-emitted, no longer raw passthrough; anthropic/gemini/custom content filtered;
  non-stream JSON replies filtered via `filterChatText`). File fences kept
  byte-identical; `<think>`-family blocks dropped (even split/unclosed); planning
  prose dropped line-by-line; Persian streams immediately; reasoning_content,
  tool_calls, usage, finish_reason, id/model/created and `[DONE]`/billing frames
  preserved. Billing still counts RAW upstream chars. Also fixed a PRE-EXISTING
  stream stall: a chunk yielding no downstream bytes (anthropic message_start/ping)
  hung the ReadableStream — pull now loops until output or upstream end.
  Tests: `tests/chatChannels.test.ts` (18) + `tests/chatChannelsServer.test.ts` (11).
- **B-4 (High, sprawl) — FIXED (this phase):** `blocksToVirtualFiles` renamed
  duplicate paths to `styles-2.css`…`styles-9.css`. Fix: newest-wins Map dedup per
  path; empty emissions never create/wipe a file; unnamed CSS additive;
  `redirectRoleDuplicatePath` collapses model-emitted `base-N.ext` onto an existing
  `base.ext` (newest wins) in BOTH `blocksToVirtualFiles` and
  `mergeProjectFileVersions` (cross-turn). Tests: `tests/fileSprawl.test.ts` (11).
- **B-5 (High, white page):** no pre-preview validation anywhere; missing linked
  files / empty body / truncated HTML render as a blank iframe.
- **A-1 (High, security):** admin_credit_preview executable by anon/authenticated
  live (default grants survived REVOKE FROM PUBLIC). Migration 0021 prepared.
- **A-2 (High, product):** 437/442 enabled models unpriced → 503 blocked; no
  routers exist live. Owner decisions needed for C6/E.
- **C-1 (Medium):** `auxiliary_price_unset` auxiliary calls run unpriced
  (`billing.ts` settleBillableRequest) — flagged but free. C7 will bill or remove.
- **C-2 (Medium):** failed/blank output still settles usage-based charge (no
  repair_of_failed concept). C3 scope, next phase.

## Phase status
- Phase 0: PASS.
- Phase A: REPORTED (this file + gate report in chat). Owner review requested;
  the user's handover explicitly directs the Phase B leak/sprawl root fixes, so
  those proceed in-repo (no live changes, no deploy) while C/D/E/F/G wait.
- Phase B: IN PROGRESS. **B4 (sprawl), B3 (channel leak), B7 (intent/identity,
  also fixes B-1/B-2) DONE + committed.** Remaining: B2 pre-preview validation,
  B1 white-page fixture, B5 preview-always-opens, B6 truncation detection.

## Phase B gate report — B7 intent routing + rule 4.4 identity (2026-12-04)
- **Status:** PASS (in-repo; no live change, no deploy).
- **Files read (this unit):** `functions/api/_lib/skills/injection.ts` (full),
  `classifier.ts` (full), `index.ts` (barrel + resolveSkillExecution),
  `types.ts` (ClassificationResult), `src/lib/coreSystemPrompt.ts` (full),
  `src/lib/iterativePayload.ts` (full), `src/lib/skillHeuristic.ts` (full),
  `functions/api/_lib/routersHandler.ts` (RouterRow + resolveRouterForChat),
  `serverChat.ts` (3 injection sites + router skillCtx), spec §5.2 B7 + rule 4.4.
  Existing contracts: continuity/coreProtocol/coreBugfixesPass/twelvePhase/
  liveStatus/externalSkills/elementEdit/openRouterIntegration tests.
- **Findings:** B-1, B-2 (above), B7 routing.
- **Changes:** NEW `src/lib/buildIntent.ts` (shared chat-vs-build heuristic);
  `coreSystemPrompt.ts` (+PLAIN_CHAT prompt); `injection.ts` (identity split +
  gated block + stripClientIdentityClaims + intent-aware injectSkillSystemPrompt);
  `classifier.ts` (simple-chat short-circuit); `types.ts` (+heuristic source);
  `routersHandler.ts` (RouterRow.agent_mode); `serverChat.ts` (intent+agentMode
  wiring at 3 sites); `iterativePayload.ts` (intent-based base prompt, identity
  removed from client directive). Tests: buildIntent (45), identityEnforcement (13),
  dynamicBilling 1b (cheap greeting); updated 8 legacy-contract tests.
- **Tests:** unit 117 files / 1246 PASS; DOM 11/46 PASS; SQL 5/56 PASS;
  `tsc -b --noEmit` PASS. Routing: "سلام"/"خوبی?"/general question/"یه سایت چیه؟"
  = chat; "برام فرم لاگین بساز"/edit follow-up = build. Identity: BYOK/direct never
  Harnex; router agent_mode ON=yes, OFF/null=no; malicious client claim stripped.
- **Live verification:** N/A (no deploy). agent_mode column live default true (0020).
- **Approvals:** none (in-repo). 0021 live apply + A-2 pricing/router still await owner.
- **Open items:** B2/B1/B5/B6; C0 gauge; C/D/E/F/G. NOTE: legacy billing tests that
  hard-coded a classifier charge for "Hello" now use a classifying prompt; the
  greeting cheapness is asserted separately (dynamicBilling 1b).

## Phase B gate report — B4 + B3 (2026-12-04)
- **Status:** PASS (in-repo; no live change, no deploy).
- **Files read (this unit):** `src/lib/codefiles.ts` (full), `tests/codefiles.test.ts`
  (full), `functions/api/_lib/upstream.ts` (full, 1013→1090 lines),
  `functions/api/_lib/serverChat.ts` (stream + non-stream call sites, skillCtx
  scope), `functions/api/_lib/skills/index.ts` (resolveSkillExecution →
  `needsPreview` = website|game|element-edit), `functions/api/_lib/usageAdapters.ts`
  (StreamUsageTracker.observe/merge/finish, adaptAnthropic), `src/lib/serverChat.ts`
  (client delta/reasoning channels), `tests/fullStackAuditFixes.test.ts` (imports).
- **Findings:** B-3, B-4 (above) + pre-existing anthropic stream stall (fixed).
- **Changes:** `src/lib/chatChannels.ts` (new, dependency-free shared filter);
  `src/lib/codefiles.ts` (B4 dedup/redirect); `functions/api/_lib/upstream.ts`
  (filter integration + stall fix); `functions/api/_lib/serverChat.ts` (buildMode
  wiring at 3 stream sites + 3 non-stream sites). Tests: `tests/fileSprawl.test.ts`,
  `tests/chatChannels.test.ts`, `tests/chatChannelsServer.test.ts`.
- **Tests:** unit 115 files / 1186 PASS (baseline 112/1146); DOM 11/46 PASS;
  SQL 5/56 PASS (local PG 17.12, 21 migrations); `tsc -b --noEmit` PASS.
  B4 reproduced 8 fail/3 pass pre-fix → 11/11 post-fix. B3 filter 18/18, server 11/11.
- **Live verification:** N/A (no deploy this phase; live byte-hash still UNVERIFIED
  per Phase A capability gap — `live-probe.yml` is the remedy).
- **Approvals:** none required (in-repo only). 0021 live apply + A-2 pricing/router
  decisions still await owner.
- **Open items:** B7/B2/B1/B5/B6; C0 gauge drain; C-phase billing; D/E/F/G.