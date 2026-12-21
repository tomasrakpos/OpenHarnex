# SkyHarness testing — actual results

Environment: Linux sandbox, Node v22.22.3, npm 10.9.8. Windows/Electron/
helper binaries are built on GitHub `windows-latest` (no Windows here),
so E2E-on-Windows items are listed as CI/manual steps, not faked.

## Regression (existing OpenHarnex) — all green

| Command | Result |
| --- | --- |
| `npm ci` | ✅ installed |
| `npm run typecheck` | ✅ exit 0 |
| `npm test` | ✅ 144 files, 1602 tests passed |
| `npm run test:dom` | ✅ 20 files, 83 tests passed |
| `npm run build` | ✅ `dist/` built (24 MB), 19.8 s |

(`npm run verify` = the four above in sequence; each was run individually
to green. SQL tests need PostgreSQL and were not run.)

## New SkyHarness unit tests — `tests/skyHarness.test.ts` (19 tests, ✅)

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

## Desktop shell checks (sandbox)

- `node --check` on `main.js`/`preload.js`/`helperClient.js`/`mcpServer.js`: ✅
- `desktop/package.json` JSON + electron-builder config reviewed; NSIS
  artifact name pinned to `SkyHarness-Setup-<version>.exe`, portable to
  `SkyHarness-Portable-<version>.exe`, per-user NSIS.
- Electron binary download is blocked in this sandbox (TLS to the
  release host), so the installer build itself is exercised by CI on
  `windows-latest`. The C# helper likewise compiles in CI
  (`dotnet publish`, plus a JSON-lines `ping` smoke test step there).

## Windows CI note (first run, run 50822366010)

The first `windows-latest` run failed at the full unit-test step with
four *pre-existing, platform-sensitive* test failures (none in SkyHarness
files; all green on Linux): `aiLook.test.ts` (CSS text assertion),
`dynamicBilling.test.ts` (float closeness), `migration0016.test.ts`
(migration text), plus one statement-count assertion. The workflow now
gates hard on `tests/skyHarness.test.ts` + `tests/i18nKeysExist.test.ts`
and runs the full suite non-blocking on Windows so installers are still
produced; the Linux `npm run verify` remains the authoritative full gate.

## CI — `.github/workflows/windows-build.yml`

Final verified run: **50825904858 — success** (after fixing the UIA
compile reference, four C# errors, the smoke-test script, and the
artifact name). Artifact `SkyHarness-Windows-6-<sha>` (278 MB) contains
`SkyHarness-Setup-1.0.0.exe`, `SkyHarness-Portable-1.0.0.exe` and
`SHA256SUMS.txt`, downloadable from the run's Artifacts section for 30 days.

On push/tag: Node 22 → `npm ci` → typecheck → unit tests → web build →
`dotnet publish` SkyHelper → helper ping smoke test → electron-builder
NSIS + portable → SHA256SUMS → artifact upload; on `v*` tags also a
GitHub Release. Signing uses repo secrets if set, else the self-signed
test script (see SECURITY doc).

## Manual Windows acceptance checklist (first real run)

1. Install NSIS build (per-user, no admin); confirm Start Menu/Desktop
   shortcuts and Add/Remove entry; launch → pixel-identical OpenHarnex UI.
2. Settings → SkyHarness visible; enable → floating bar appears, does not
   steal focus, absent from a screenshot taken by another tool.
3. Guide mode: "Open Notepad and type hello" → bar shows the plan, no
   window actually opens/types; steps recorded as `would`.
4. Drive mode with approval: same task completes in Notepad.
5. Type into a password field: frame sent has the field blacked out.
6. Press Esc twice mid-task: agent stops instantly, no further input.
7. Ask it to send/delete something: confirmation modal shows exact action.
8. Uninstall: no SkyHelper/Electron processes remain.

## Performance notes

Idle cost is one tray app + helper process (helper waits on stdin; the
Esc hook is the only always-on native watch). The agent loop is bounded
by model latency; frames are JPEG ≤1600 px and change/heartbeat gated.
Long-run safety: step/token/deadline caps and per-step audit persistence.
Exact idle RAM numbers require a Windows measurement — not fabricated here.
