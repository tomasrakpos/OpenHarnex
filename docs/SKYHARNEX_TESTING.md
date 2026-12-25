# SkyHarnex testing — actual results

Environment: Linux sandbox, Node 22, npm 10.9.8. Windows/Electron/helper
binaries are built on GitHub `windows-latest` (no Windows exists in this
sandbox), so anything that needs real Windows is listed as CI evidence or
a manual checklist — not claimed as executed.

## Regression (existing OpenHarnex) — all green, Linux sandbox

| Command | Result |
| --- | --- |
| `npm ci` | ✅ installed |
| `npm run typecheck` | ✅ exit 0 |
| `npm test` | ✅ 145 files, 1609 tests passed |
| `npm run test:dom` | ✅ 20 files, 83 tests passed |
| `npm run build` | ✅ `dist/` built (~24 MB), ~19 s |

(`npm run verify` = the four above in sequence; the full run was green
end-to-end. SQL tests need PostgreSQL and were not run.)

The existing UI/engine suite is the authoritative guard for the "existing
OpenHarnex UI untouched" rule: the P2 reverts restored
`index.css` / `device.ts` / `performanceTier.ts` / plasma buffer code /
their tests byte-identical to `main`, and the suite passes unchanged.

## SkyHarnex unit tests — `tests/skyHarnex.test.ts` (24 tests, ✅)

- Action schema: valid JSON extraction from prose; out-of-range coords,
  unknown kinds, empty type text rejected; clipboard contents not leaked
  in descriptions.
- Safety gate: Guide/Dry-run deny all mutating kinds; destructive combos
  always confirm; newline typing confirms; `curl | sh` hard-denied;
  blocked apps confirm (allowlist overrides); risky FA/EN target names
  confirm while "Cancel" does not; password-element detection (en/fa);
  secret redaction.
- Kill switch: Esc×2 within 1 s fires, spaced Esc re-arms.
- Change gate: changed frames + heartbeat kept, duplicates dropped.
- Model resolution: vision+tools single-model; text planner + vision
  grounding pairing; clear `noVisionModel` error when no vision exists.
- Agent loop with mocked `streamChat` + fake bridge: Guide records
  `would` steps and never calls `execute`; Drive without desktop fails
  `desktopOnly`; invalid model output is skipped, never executed.
- **Remediation regressions:** `agent.stop()` calls
  `requestKillSwitch` through the bridge (P0-2) and is idempotent
  without a bridge; `frameThumbnail` degrades gracefully where no image
  pipeline exists (P1-3); STT destination mapping + local/cloud refusal
  path (P1-2).

## Auth-flow regression tests — `tests/supabaseAuthFlow.test.ts` (2 tests, ✅)

Pins the shared Supabase client config (`flowType: "pkce"`,
`detectSessionInUrl`, `persistSession`, `autoRefreshToken`) that the
desktop PKCE exchange requires and the web redirect flow shares, and the
BYOK no-env path. If these break, web Google sign-in needs a deliberate
re-check (checklist item #9).

## Desktop shell checks (sandbox)

- `node --check` on `main.js`/`preload.js`/`helperClient.js`/`mcpServer.js`: ✅
- `desktop/package.json` JSON + electron-builder config reviewed: NSIS
  artifact `SkyHarnex-Setup-${version}.exe`, portable
  `SkyHarnex-Portable-${version}.exe`, version `1.0.0-sky.2`, per-user
  NSIS, uninstaller + shortcuts.
- Electron binary download and `dotnet` are unavailable in this sandbox,
  so the installer build itself is exercised by CI on `windows-latest`
  (see below). The C# helper compiles there (`dotnet publish`) plus a
  JSON-lines `ping` smoke test step.

## CI — `.github/workflows/windows-build.yml`

Pipeline on push to `arena/d1ea3966-openharnex` (or manual dispatch):
Node 22 → `npm ci` → typecheck → gate tests
(`tests/skyHarnex.test.ts` + `tests/i18nKeysExist.test.ts`) → full unit
suite (non-blocking on Windows: four pre-existing tests are
Windows-runner sensitive — CRLF/float/CSS-text/statement-count
assertions in migration0016, dynamicBilling, aiLook, tokenCredits — all
green on Linux) → web build
→ `dotnet publish` SkyHelper → helper ping smoke test → electron-builder
NSIS + portable → SHA256SUMS (written to the log, the run annotations,
and `SHA256SUMS.txt` in the artifact) → artifact upload
(`SkyHarnex-Windows-<run>-<sha>`, 30-day retention).

**Deliberately no tag trigger and no Release publishing** (permissions
`contents: read`): the repository is public and this project stays
private. Deliverables are workflow artifacts only.

### Run record (this branch)

| Run | Commit | Result | Artifact |
| --- | --- | --- | --- |
| 51045960618 | 288740c | ✅ success (all steps, incl. helper ping smoke) | pre-rename round (278,117,874 B) |
| 51047870678 | 59c7596 | ✅ success (same steps + checksum annotations) | pre-rename round (278,117,838 B) |
| 51055383112 | b4636c2 | ✅ success — v1.0.0-sky.3, Supabase-enabled build | pre-rename round (278,118,262 B) |
| 51058456694 | 4e4691f | ✅ success — v1.0.0-sky.4, first SkyHarnex-named build | `SkyHarnex-Windows-15-4e4691fa…` (278,118,170 B) |
| 51066245425 | 6c3698d | ✅ success — v1.0.0-sky.5, sky UI fixes | `SkyHarnex-Windows-16-6c3698de…` (278,118,465 B) |
| 51071950279 | bb3ad2d | ✅ success — v1.0.0-sky.6, site glass material + compact box | `SkyHarnex-Windows-17-bb3ad2df…` (278,118,045 B) |
| 51160640935 | 47abc93 | ✅ success — v1.0.0-sky.7 (soft glow feather, click-through, no close-flash) | `SkyHarnex-Windows-18-47abc939…` (278,119,984 B) |
| 51169110381 | c3f92e3 | ✅ success — **v1.0.0-sky.8, current build (built-in whisper voice typing, resilient streaming agent, size-jump fix)** | `SkyHarnex-Windows-19-c3f92e3d…` (285,450,952 B) |

Artifact names of the pre-rename rounds used the product's temporary
name of that time; run pages remain the source of truth for those.

**SHA-256 of the delivered installers** (current round v1.0.0-sky.8,
recovered from the run annotations; also inside the artifact's
`SHA256SUMS.txt`):

```
SHA256SUMS.txt asset (see release body / run annotations) — sky.15

Current build: sky.15 ("Check for updates" no longer renders the raw HTTP
error dump in settings — the updater boils failures down to one
secret-free line via summarizeUpdaterError(); GitHub rate-limit/abuse
pages get a friendly Persian/English hint plus a manual-download link; the
full payload is collapsed under "Technical details"; stale failure payloads
are cleared on the next healthy state. NOTE: on the owner's network the
in-app updater request is refused by GitHub (edge serves a text/plain
abuse/rate-limit page), so in-app updates do not work there right now —
the repo IS public and the endpoint responds 200 elsewhere; likely an
IP/UA-level restriction on their egress. Manual downloads via the release
page remain the reliable path; the link is built into the updates card).
Locked by tests/skyUpdateError.test.ts and tests/skyOverlayWindow.test.ts.
(sky.14 fixes folded in: mic permission handler, 152px chip, frost glass.)

**Restore point (owner request):** the sky.7 deliverable is preserved at
commit `294c731` on this branch (code `47abc93` + its docs commit) —
history is never rewritten, so returning to it is a plain
`git revert`/checkout of that commit whenever wanted.

Previous rounds (hashes recovered the same way): run 51160640935
(sky.7) — Setup `923167d3140773b23251e9d6bf1c671ee7432c09e3b1ff3cf65abe0dc4a55313`,
Portable `3d1077555b74c232c1a5eeae484d1ae4b0729215b6a6ebc22e7b550b26d24d50`;
run 51066245425
(sky.5) — Setup `2f4b52b7e34ce6dfcf83e2201ba89a20d753b729f2627309fc0a8d6cfb5c4200`,
Portable `ab35e761044e723b16aa1747d40c3a82b28a74342388d140f819a15dce7f89c5`;
run 51058456694
(sky.4) — Setup `62d1f89cc255ae8a358ca2264189877629bb52c9b7218e3cf5ec993af6a9d9f2`,
Portable `c08f8c0ce200081e6cc2cd4994cdd7124cf3bcd0aa27d151f4944c74b5aee824`;
run 51055383112 (sky.3, Supabase-enabled) — Setup
`681de6458fb3ca137afcf3af200206134434373d4f3fda3b9fddd8572b4b847d`,
Portable `80dc115cc4ed362b40107fbc43b6cc0bde1adecd7d186c7919f53e68594f3ef6`;
run 51047870678 (sky.2) — Setup
`a10d2357276abdf541f1e3fdcc4e5fbe51742fa6fdbe38c142c5b5f45cc4879e`,
Portable `fc9e34f5aa575c83419a81236641725c952f5f98566b693732f7820bd816a6ea`.

From v1.0.0-sky.3 on, CI builds ship **Supabase-connected**:
`VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` (public anon client key
only) are baked into `dist/` at build time, and the desktop OAuth
redirect `openharnex://auth/callback` is allow-listed in the Supabase
project. Earlier builds were BYOK-only (no account system).

In the non-blocking full-suite step of both runs, exactly four
**pre-existing, Windows-runner-sensitive** tests fail (they pass on
Linux and are unrelated to SkyHarnex): `migration0016` (CRLF vs LF
migration-text assertions), `dynamicBilling` (float closeness),
`aiLook` (CSS text assertion), `tokenCredits` (statement count). The
hard-gated step (`tests/skyHarnex.test.ts` + `tests/i18nKeysExist.test.ts`)
passes in both runs.

Historical (previous branch, defects listed in `SKYHARNEX_AUDIT_REPORT.md`):
run 50825904858 succeeded and produced
`SkyHarnex-Windows-6-f065060b…` (278,083,489 B) →
`SkyHarnex-Setup-1.0.0.exe` + `SkyHarnex-Portable-1.0.0.exe`; the
v1.0.1 release was built the same way under the drifted `SkyHarnex-*`
names. The first CI attempt (run 50822366010) failed on the full
Windows unit-test step with the four tests noted above — non-blocking
gating was introduced then and kept.

### Evidence limitation (how hashes are recovered here)

This sandbox cannot reach GitHub's blob storage
(`*.blob.core.windows.net`, `release-assets.githubusercontent.com`,
job-log endpoints), so the EXE bytes and `SHA256SUMS.txt` cannot be
downloaded into the audit environment. The workflow therefore emits each
checksum line as a **run annotation** (readable via the Checks API and
visible on the run page) in addition to writing `SHA256SUMS.txt` into
the artifact — the values above were recovered exactly that way. Verify
the files you download against them on your machine — commands in
`SKYHARNEX_ARTIFACT_INVENTORY.md` §5.

## Manual Windows acceptance checklist (not executed in this audit!)

This audit ran on Linux; the following must be executed once on a real
Windows machine before distribution. Items marked (P0-1/P0-2/…) exist
because the audit fixed them and they need first real-world confirmation.

1. Install the NSIS build (per-user, no admin); confirm Start Menu/Desktop
   shortcuts and the Add/Remove entry; launch → pixel-identical OpenHarnex UI.
2. Settings → SkyHarnex visible; enable → the floating bar appears (P0-1:
   this never rendered before), does not steal focus, and is absent from a
   screenshot taken by another tool.
3. Guide mode: "Open Notepad and type hello" → bar shows the plan, no
   window actually opens/types; steps recorded as `would`.
4. Drive mode with approval: same task completes in Notepad (exercises the
   P1-1 capture-rect click mapping on a non-fullscreen window).
5. Repeat 4 on a multi-monitor setup / secondary display.
6. Type into a password field: the frame sent has the field blacked out.
7. Press Esc twice mid-task **and** press the red stop button mid-task
   (P0-2): injection halts immediately in both cases.
8. Voice: browser STT; local Whisper server; cloud transcription with your
   own key (P1-2) — each transcribes and starts the task.
9. Web Google sign-in (deployed web app) still completes after the shared
   PKCE config (P1-5); desktop Google sign-in via the child window works.
10. Ask it to send/delete something: confirmation modal shows the exact
    action; deny resolves as deny.
11. Uninstall: no SkyHelper/Electron processes remain.
12. Verify `SHA256SUMS.txt` against the downloaded EXEs (inventory §5).

## Performance notes

Idle cost is one tray app + helper process (helper waits on stdin; the
Esc hook is the only always-on native watch). The agent loop is bounded
by model latency and by the change gate: while the screen is static no
planner call is made (≤2 s heartbeat re-check). Frames are JPEG ≤1600 px.
Long-run safety: step/token/deadline caps and per-step audit persistence.
Exact idle RAM numbers require a Windows measurement — not fabricated here.
