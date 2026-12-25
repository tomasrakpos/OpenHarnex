# SkyHarnex — audit report

Date: 2026-12-22 · Audited tree: branch `arena/25b7c361-openharnex` @ a729df4
(releases `v1.0.0`, `v1.0.1`) · Remediation: branch
`arena/d1ea3966-openharnex` @ 288740c (this repository).

Method and scope: see `SKYHARNEX_AUDIT_PLAN.md`. Every defect below was
found by end-to-end static reading of the implementation and cross-checked
against the implementing file/line; "fixed" means the fix is on this
branch and covered by `npm run verify` plus (where a seam exists) a
regression test.

## 1. Summary verdict

The architecture is sound and, at the concept level, faithful to the
Freefall-derived design (planner loop, deny→confirm→floor safety gate,
Esc×2 kill switch, change-gated capture, modes, pluggable STT, loopback
MCP, private mode). The Electron hardening and the key-handling story are
genuinely good (contextIsolation/sandbox, keys never cross IPC,
password fields blacked before encoding). **But three P0 defects made
the delivered build fail its core promises**: the floating bar never
rendered in the packaged app (the agent could not be started at all from
the UI), the in-app Stop did not actually stop the native helper's input
injection, and the deliverable was named and versioned wrong. Those are fixed
here, along with four P1 correctness gaps and the P2 UI regressions.

## 2. Findings

### P0 — the delivered product did not work / broke a hard requirement

| # | Finding | Evidence | Fix (on this branch) | Regression test |
| --- | --- | --- | --- | --- |
| P0-1 | **Overlay never renders the bar.** The `#sky-overlay` window fell through to `<App/>`: `isSkyOverlayRoute` was computed but never used (`src/main.tsx`), and `SkyLauncher` returns `null` outside preview builds. Neither window ever showed `SkyOverlay` in a packaged desktop build → the agent could not be started from the UI at all. | `src/main.tsx` (unused `isSkyOverlayRoute`), `SkyLauncher.tsx:26-27` | `main.tsx` renders `<SkyOverlay standalone />` for the overlay hash route; web/main window unchanged | covered by typecheck + build; runtime smoke in CI build only |
| P0-2 | **Stop button did not stop the helper.** `SkyAgent.stop()` sent `execute({kind:"observe"})` — a helper no-op (`new {ok=true}`) — instead of signalling the helper's `stopped` latch, which only flipped from the native Esc×2 hook. In-flight key/mouse injection continued after Stop. | `agent.ts` (old `stop()`), `desktop/helper/Program.cs` (`stopped` set only in `EmitKillSwitch`/hook) | New `kill` helper command (latches `stopped`, deliberately emits **no** event → no echo loop), `sky:request-kill-switch` IPC, `requestKillSwitch()` bridge, `agent.stop()` calls it; Esc×2 path unchanged | `tests/skyHarnex.test.ts` "stop latches the native helper kill switch" |
| P0-3 | **Deliverable name/version wrong.** Built at version `1.0.1` under a different temporary product name; the requirement is `SkyHarnex-Setup-<version>.exe` (+ portable) on the `1.0.0-sky.N` version scheme. | `desktop/package.json` `artifactName`s + `version` | `SkyHarnex-Setup/Portable-${version}`, version scheme `1.0.0-sky.N` (root + desktop + lockfile); product name standardized to **SkyHarnex** everywhere | CI artifact names in run metadata |

### P1 — wrong behavior in real use

| # | Finding | Evidence | Fix | Test |
| --- | --- | --- | --- | --- |
| P1-1 | **Clicks land wrong on multi-monitor / offset windows.** `NormToScreen` mapped the model's normalized frame coords onto `SystemInformation.VirtualScreen` while the frame is the captured *window/screen rect*. A window not covering the virtual desktop got every click/scroll/drag shifted. | `desktop/helper/Program.cs` `NormToScreen` | Coordinates now map onto the **last capture rect** (`captureRect`, set per capture; black frames clear it); `SendInput` absolute mapping unchanged | static + helper compiles in CI |
| P1-2 | **Local/cloud STT was never wired.** `toggleMic` early-returned `sttFailed` unless the backend was browser Web Speech; `transcribeLocal`/`transcribeCloud` existed but nothing called them. | `SkyOverlay.tsx` (old `toggleMic`), `stt.ts` | New `startBlobStt`: MediaRecorder clip → `transcribeLocal` (loopback Whisper) / `transcribeCloud` (user's own key); `toggleMic` routes by destination; cloud resolves base URL + key from the user's provider/vault | `tests/skyHarnex.test.ts` STT destination + unsupported-backend tests |
| P1-3 | **Change gate computed then discarded.** `const gate = new ChangeGate(); … void gate;` — every step sent a fresh frame, wasting image tokens and violating the spec's change/heartbeat gating. | `agent.ts` (old observe step) | Wire it: `frameThumbnail()` (96×60 gray, canvas) per capture; `gate.check()` → plan only when the screen **changed or heartbeat (2 s)** elapsed; static screen → cheap re-observe. No DOM (tests) → graceful fallback, always plan | thumbnail fallback test; existing ChangeGate unit tests |
| P1-4 | **MCP `/act` bypassed the safety gate.** `helper.execute(action)` ran raw actions for anything with the bearer token — no gate, no schema; the mapping doc claimed "routed through the same safety gate". | `desktop/mcpServer.js` `/act` | Kind whitelist (same set the helper accepts) added at the MCP edge; deviation now **documented** in `SKYHARNEX_SECURITY.md` (renderer gate does not apply on the token-gated local path) | `node --check`; manual (see checklist) |
| P1-5 | **Shared Supabase client switched to PKCE globally** (needed by desktop `exchangeCodeForSession`). Web Google sign-in previously used the implicit default; untested risk to the web flow. | `src/lib/supabase.ts` | Kept PKCE (`detectSessionInUrl: true` exchanges `?code=` on return — works for both surfaces); added regression tests pinning the config; web sign-in is checklist item #9 | `tests/supabaseAuthFlow.test.ts` |

### P2 — unrequested changes to the existing OpenHarnex UI (reverted)

| # | Finding | Evidence | Fix |
| --- | --- | --- | --- |
| P2-1 | Low-tier glass: `backdrop-filter: none` replaced with `blur(6px)`, fills lightened — changes existing UI on weak hardware | `src/index.css` diff hunk | reverted to `main` (byte-identical) |
| P2-2 | Plasma background buffer caps raised 1280×800→2560×1440 (low 640×360→1280×720) | `plasma-shader-background.tsx` | reverted to `main` |
| P2-3 | 4-core machines no longer counted low-end (`cores < 4`) | `device.ts`, `performanceTier.ts` + their tests | reverted to `main` (`cores <= 4`) incl. tests |
| P2-4 | Docs referenced `WINDOWS_PFX_*` signing env vars; the build actually uses `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` | `SKYHARNEX_PLAN.md` vs `windows-build.yml` | docs corrected |
| P2-5 | Naming inconsistency: one build round renamed the product and its docs to a different temporary name, while the product name is **SkyHarnex** (`SkyHarnex-*` installers, `README-SKYHARNEX.md`) | release assets v1.0.0 vs v1.0.1 | standardized to **SkyHarnex** across code comments, UI strings (en+fa), docs, workflow, artifact names |

### Confirmed good (no action)

- **Key handling**: providers keys stay in the existing AES-GCM vault
  (non-extractable `CryptoKey`), decrypted only in the renderer for the
  `streamChat()` call; never on IPC, never logged, never in the audit log.
- **Engine reuse**: `providerBridge.ts` reuses `streamChat`/`detectFormat`/
  `listModels` + vault `getKey`; openai/anthropic/gemini/custom; local
  endpoints (Ollama/LM Studio/vLLM/llama.cpp) work via custom providers;
  `noVisionModel` hard-refuses blind runs.
- **Safety gate** (`safety.ts`): deny→confirm→risky-name floor ordering,
  `curl|sh` hard deny, destructive combos always confirm, blocked-app
  list, newline-typing confirm, multilingual risky words, redaction.
- **Password privacy**: UIA `IsPassword` fields blacked in the helper
  before JPEG encoding; values never read; private mode → black frame.
- **Electron**: contextIsolation on, nodeIntegration off, sandbox on,
  `app://`-locked navigation, single instance, no auto-update, MCP
  loopback-only with ≥32-char token and off by default.
- **Additive rule**: Dexie `version(2)` tables + i18n keys + Settings tab
  only; after the P2 reverts the pre-existing UI is byte-identical to
  `main` (verified: `git diff 28689ec` empty for all pre-existing
  UI/engine files except the reviewed additive touch-points).
- **Tests**: 24 unit tests in `tests/skyHarnex.test.ts` (schema, gate,
  kill switch, change gate, model resolution, mocked agent loop) — valid
  and kept.

## 3. Verification matrix

| What | Where | Result |
| --- | --- | --- |
| `npm ci` | Linux sandbox | ✅ |
| `npm run typecheck` | Linux sandbox | ✅ |
| `npm test` (full unit suite) | Linux sandbox | ✅ 145 files / 1609 tests |
| `npm run test:dom` | Linux sandbox | ✅ 20 files / 83 tests |
| `npm run build` (web `dist/`) | Linux sandbox | ✅ ~19 s |
| `node --check` desktop JS | Linux sandbox | ✅ 4 files |
| Regression tests (kill-switch, change gate, STT, PKCE) | Linux sandbox | ✅ 26 tests |
| `dotnet publish` SkyHelper.exe | CI `windows-latest`, run 51047870678 | ✅ success |
| Helper ping smoke test over JSON lines | CI `windows-latest`, run 51047870678 | ✅ success (real Windows E2E of the stdio protocol) |
| electron-builder NSIS + portable + SHA256SUMS | CI `windows-latest`, run 51047870678 | ✅ success — `SkyHarnex-Setup/Portable-1.0.0-sky.2.exe` (hashes in `SKYHARNEX_ARTIFACT_INVENTORY.md` §2) |
| On-Windows runtime (Notepad drive, Esc×2, masking, uninstall) | **not executed here** (no Windows in sandbox) | manual checklist in `SKYHARNEX_TESTING.md` |
| EXE static analysis (ClamAV/7z/osslsigncode/binwalk) | **not executable here** (tooling + artifact download blocked) | see `SKYHARNEX_ARTIFACT_INVENTORY.md` for the honest status and how to verify |

## 4. Residual risks & known platform limits

1. **On-Windows runtime is unverified by this audit.** Everything that
   runs on Windows (input injection, UIA, DPI, NSIS install/uninstall,
   SmartScreen) has only been compiled and smoke-tested in CI. The
   manual checklist must be executed once on a real machine before
   distributing the installer.
2. **Self-signed test signing.** No commercial certificate exists here;
   SmartScreen will warn. Set `WIN_CSC_LINK`/`WIN_CSC_KEY_PASSWORD` to
   sign properly (documented in `SKYHARNEX_SECURITY.md`).
3. **MCP trust model.** A local process holding the ≥32-char token can
   act without the renderer gate (kind-whitelisted only). Off by
   default; treat the token like a password.
4. **Grounding quality depends on the user's vision model.** Wrong
   coordinates are possible; the guide-mode default + per-step confirm +
   audit log are the mitigations.
5. **Web PKCE flow**: config is pinned by test; one live web Google
   sign-in should be done once after deploy (checklist item #9).
6. **Elevated (UAC) windows** cannot be controlled from a non-elevated
   helper (Windows platform limit).

## 5. Deviations from the previous tree (intentional)

- Feature/product name **SkyHarnex** everywhere (one earlier build round
  used a different temporary name); version scheme `1.0.0-sky.N`;
  installer stems `SkyHarnex-Setup/Portable-${version}`.
- CI: no `v*`-tag trigger and **no GitHub Release publishing** at all
  (permissions `contents: read`) — the repository is public and this
  project stays private; deliverables are workflow artifacts only.
- Change-gate semantics: while the screen is static the planner call is
  skipped (≤2 s heartbeat) instead of resending the identical frame —
  this is the change/heartbeat gating the spec calls for.
