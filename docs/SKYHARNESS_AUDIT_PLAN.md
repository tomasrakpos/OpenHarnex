# SkyHarness — audit plan (this takeover)

Date: 2026-12-22 · Branch `arena/d1ea3966-openharnex` (base `main` @ 28689ec)
Subject: the SkyHarness computer-use agent previously built on branch
`arena/25b7c361-openharnex` (head a729df4, published as releases v1.0.0
and v1.0.1), taken over for remediation and delivery.

## Objective

1. Audit the previous agent's implementation against the requirements:
   the Freefall-derived computer-use loop (see
   `SKYHARNESS_ARCHITECTURE_MAPPING.md`), the OpenHarnex hard rule
   (existing UI/engine untouched; everything additive), the security
   model, and the packaging contract
   (`SkyHarness-Setup-<version>.exe` + portable + `SHA256SUMS.txt`).
2. Fix everything that blocks correct/safe operation (P0) or ships a
   broken promise (P1), revert unrequested UI changes (P2), correct the
   deliverable names/version.
3. Verify as much as this environment allows, prove the rest via CI on a
   real Windows runner, and document honestly what was **not** executed.

## Scope

| In scope | Out of scope |
| --- | --- |
| `src/features/sky/*`, `desktop/*` (Electron + C# helper), `scripts/sky/*`, `tests/skyHarness.test.ts`, `tests/supabaseAuthFlow.test.ts`, `docs/SKYHARNESS_*`, `README-SKYHARNESS.md`, `.github/workflows/windows-build.yml` | OpenHarnex chat/engine internals (only additive touch-points reviewed) |
| Small edits the previous agent made to existing files (`main.tsx`, `App.tsx`, `SettingsDialog`, `db/index`, `i18n`, `supabase`, `auth`, `siri-wave`) | Web deployment / Supabase dashboard config (owner-side steps, documented) |
| Reverts of unrequested existing-UI changes (perf tier, plasma caps, low-tier CSS) | Commercial code-signing (no certificate exists here) |

## Method

1. **Phase 0 — inventory & provenance.** Clone base/branch, diff
   `main..a729df4` (50 files, +6976/−28), list published release assets.
2. **Phase 1 — static audit.** Read every changed/new file end-to-end;
   cross-check against the engine reference (Freefall, MIT) concepts and
   against the OpenHarnex engine files the code builds on
   (`chatClient.ts`, `db/vault.ts`, `stores/providers.ts`, `lib/types`).
   Trace each user-visible promise in the docs to its implementing code.
   Record defects with file:line evidence (see `SKYHARNESS_AUDIT_REPORT.md`).
3. **Phase 2 — remediation.** Apply P0/P1 fixes, P2 reverts, naming and
   packaging corrections on this branch; add regression tests for every
   fixed defect that has a testable seam.
4. **Phase 3 — verification.** On Linux: `npm ci`, `npm run verify`
   (typecheck + full unit suite + DOM suite + production build), desktop
   JS syntax checks. On Windows (CI `windows-build.yml`, real
   `windows-latest` runner): Node build, `dotnet publish` of the C#
   helper, helper ping smoke test, electron-builder NSIS + portable
   installers, SHA256SUMS, artifact upload. **No public Release/tag is
   created** — the repository is public and this project stays private.
5. **Phase 4 — evidence & docs.** Record artifact names/sizes/hashes
   (`SKYHARNESS_ARTIFACT_INVENTORY.md`), what was tested where
   (`SKYHARNESS_TESTING.md`), and the residual-risk / manual-acceptance
   checklist for a real Windows machine.

## Environment limits (decide evidence policy up front)

- The audit sandbox is **Linux**: no Windows, no .NET SDK, no Wine, no
  Electron runtime. On-Windows runtime behavior (Notepad drive, Esc×2,
  password masking, uninstall) **cannot be executed here** and is not
  claimed; it is listed as a manual/CI checklist.
- Outbound network is restricted: artifact/release/log blobs
  (`*.blob.core.windows.net`, `release-assets.githubusercontent.com`,
  `results-receiver.actions.githubusercontent.com`) are unreachable, so
  EXE bytes cannot be pulled into this sandbox. Binary static analysis
  (7z listing, ClamAV, osslsigncode, binwalk) is additionally unavailable
  as tooling. Consequence: checksums are produced **by CI** and exposed
  as job annotations + `SHA256SUMS.txt`; the reviewer verifies the
  downloaded files against them on their own machine. This is stated in
  the report instead of being papered over.

## Acceptance criteria

- [x] Every P0 defect fixed; P1 fixed or explicitly documented; P2
      unrequested UI changes reverted (existing OpenHarnex UI untouched).
- [x] Deliverables named `SkyHarness-Setup-1.0.0-sky.2.exe` /
      `SkyHarness-Portable-1.0.0-sky.2.exe` + `SHA256SUMS.txt`.
- [x] `npm run verify` green on Linux (typecheck, 1609 unit + 83 DOM
      tests, production build).
- [x] Regression tests added for kill-switch, change gate, STT, PKCE.
- [x] CI builds the installers on a real Windows runner; artifacts only
      (no tag trigger, no public Release).
- [x] Docs produced: this plan, `SKYHARNESS_AUDIT_REPORT.md`,
      `SKYHARNESS_ARTIFACT_INVENTORY.md`, updated `README-SKYHARNESS.md`,
      `SKYHARNESS_ARCHITECTURE.md`, `SKYHARNESS_SECURITY.md`,
      `SKYHARNESS_TESTING.md`.
- [ ] On-Windows manual acceptance (checklist in `SKYHARNESS_TESTING.md`)
      — not executable in this sandbox, explicitly left to the reviewer.
