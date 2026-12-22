# SkyHarness — Plan

> OpenHarnex (web app) → Windows desktop app (Electron) + **SkyHarness**
> computer-use agent (see, hear, act on the Windows desktop using the
> provider/model the user already added in OpenHarnex).
>
> Hard rule: **the existing OpenHarnex UI and engine are not changed.**
> Every SkyHarness change is additive (`sky-` prefixed CSS, new files,
> new Settings tab, additive Dexie tables, additive i18n keys).

## 0. Reconnaissance (done)

- **OpenHarnex**: Vite 6 + React 18 + TS + Tailwind v4 + Zustand + Dexie
  (`apiset-pro`). Keys are AES-GCM encrypted in IndexedDB with a
  non-extractable `CryptoKey` (`src/db/vault.ts`, `src/lib/crypto.ts`).
  Providers/models/chats/settings live in Dexie; chat goes through
  `src/lib/chatClient.ts` (`streamChat`, `buildBody`, `extractText`)
  supporting `openai | anthropic | gemini | custom` formats with vision
  image parts. Server API (`functions/api/*`) is framework-agnostic
  `Request → Response` and already runs inside the Vite dev server
  (`vite.config.ts` middleware) — the desktop loopback server reuses the
  exact same handlers and routing table.
- **Freefall** (MIT, `github.com/walidboulanouar/freefall`): Python brain +
  Rust clients. Concepts adopted (reimplemented, not copied):
  planner loop with per-turn frames, line-command grammar, change-gated
  capture, safety gate (deny → confirm → decider score → name floor),
  Esc×2 kill switch, single-acting lock, pluggable STT, MCP server,
  private mode, dry-run/guide/background/drive modes. See
  `SKYHARNESS_ARCHITECTURE_MAPPING.md` for the full mapping and the
  deliberate deviations (JSON schema actions instead of line grammar,
  renderer-side agent loop instead of Python brain, C# helper instead of
  Rust client).

## 1. Target architecture

```
┌─ Electron main process (Node) ────────────────────────────────┐
│  • Main window: loopback http://127.0.0.1:<port>/ serving     │
│    the unchanged Vite dist/ + functions/api/* handlers        │
│  • Overlay window: frameless, always-on-top, focusable:false, │
│    WDA_EXCLUDEFROMCAPTURE (never in agent screenshots)        │
│  • Tray, single-instance, auto-start, Esc×2 kill switch       │
│  • Helper client: spawns SkyHelper.exe (C#), JSON-lines/stdio │
│  • IPC relay: overlay ⇄ main window (no keys ever cross IPC)  │
└──────────────┬───────────────────────────────┬────────────────┘
               │ IPC (validated, typed)        │ stdio JSON-lines
┌──────────────▼───────────────┐   ┌───────────▼────────────────┐
│ Main-window renderer         │   │ SkyHelper.exe (C#/.NET 8)  │
│ (unchanged OpenHarnex UI +   │   │ • per-monitor screenshot   │
│  SkyHarness agent loop)      │   │ • UI Automation tree       │
│ • vault keys stay in memory  │   │ • SendInput click/type/key │
│ • streamChat() reuse         │   │ • window list/focus/open   │
│ • safety gate, audit log     │   │ • clipboard                │
│ • Dexie sky* tables          │   │ • password-field masking   │
└──────────────────────────────┘   └────────────────────────────┘
```

**Provider bridge decision (documented):** the agent loop runs in the
main-window renderer and reuses `streamChat()` + the existing vault.
The alternative (loop in main process) would force plaintext keys over
IPC and duplicate all provider logic. Keys never leave renderer memory;
IPC carries only screenshots, validated actions and status.

## 2. Phases

| # | Scope | Status |
|---|-------|--------|
| 0 | Recon + `SKYHARNESS_PLAN.md` + `SKYHARNESS_ARCHITECTURE_MAPPING.md` | ✅ |
| 1 | Electron shell: loopback server, main window, preload, tray, single-instance; NSIS + portable packaging; CI workflow | ✅ |
| 2 | Windows helper (C#): screenshot, UIA, SendInput, windows, clipboard; JSON-lines protocol; mocked in tests | ✅ |
| 3 | Agent runtime: JSON action schema, safety gate, provider bridge (single + two-role), Guide/Dry-run | ✅ |
| 4 | Overlay bar + voice (Web Speech / loopback whisper / cloud STT) + push-to-talk + Esc×2 stop | ✅ |
| 5 | Background/Drive modes, confirmations, blocklist, private mode, audit log, task history + replay | ✅ |
| 6 | E2E tests, final packaging, signing notes, docs | ✅ (Windows E2E runs in CI) |

## 3. Risks & mitigations

| Risk | Mitigation |
|------|------------|
| UI regression | No existing component/style/route/store is modified except: one additive Settings tab, additive i18n keys, additive Dexie `version(2)`. `npm run verify` must stay green. |
| Key leakage | Keys never cross IPC, never logged, never written to disk. Screenshots masked over password fields before sending. |
| CORS / server parity | Loopback server runs the same `functions/api/*` handlers as the Vite dev server. BYOK works with zero server config. |
| Helper availability | Helper is optional at build time: without it the agent runs in Guide/Dry-run (observe-only) and says so. CI builds it with `dotnet`. |
| Signing | No commercial cert in this environment → CI builds unsigned + documents SmartScreen warning. `signtool` hooks are wired via env vars (`WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`) for when a cert exists. |
| Electron in sandbox | Sandbox is Linux: NSIS is produced by CI (`windows-latest`). Locally we verify typecheck/tests/build and the desktop bundle. |

## 4. Acceptance criteria

- [ ] `npm run verify` green (typecheck + unit + DOM + build).
- [ ] New SkyHarness unit tests green (schema, safety, masking, kill
      switch, change gate, limits, provider bridge with mocks).
- [ ] `npm run dist:win` (or the CI workflow) produces
      `SkyHarness-Setup-<version>.exe` + `SkyHarness-Portable-<version>.exe`.
- [ ] CI `windows-build.yml` builds `SkyHarness-Setup-<version>.exe`,
      `SkyHarness-Portable-<version>.exe`, `SHA256SUMS.txt` as artifacts.
- [ ] Web build unchanged: SkyHarness UI hidden in browsers
      (`window.skyDesktop` absent), no behavior change.
- [ ] Docs: `README-SKYHARNESS.md`, `SKYHARNESS_ARCHITECTURE.md`,
      `SKYHARNESS_SECURITY.md`, `SKYHARNESS_TESTING.md`,
      `SKYHARNESS_MAPPING.md`.

## 5. Execution status

- Phases 0–5 implemented in code (the sky feature + desktop shell are
  additive; after the audit's P2 reverts, pre-existing UI/engine files
  match `main` except reviewed additive touch-points).
- Remediation branch (`arena/d1ea3966-openharnex`): audit fixes applied
  (see `SKYHARNESS_AUDIT_REPORT.md`); `npm run verify` green
  (typecheck, 1609 unit incl. 26 SkyHarness/auth regression tests,
  83 DOM, build).
- Phase 6: installer/helper binaries are produced by
  `.github/workflows/windows-build.yml` on `windows-latest` (the audit
  sandbox is Linux and cannot download the Electron binary or run
  `dotnet`); artifacts + `SHA256SUMS.txt`, self-signed test signing
  fallback wired; no tag/Release publishing (private project). CI run
  evidence and the manual acceptance checklist live in
  `SKYHARNESS_TESTING.md`.
