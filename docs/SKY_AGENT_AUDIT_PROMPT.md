# SkyHarnex — Full Build, Deep Audit & Fix Mission (prompt for an engineering agent)

> Give this prompt to an agent that has a server (Linux or Windows) and GitHub access.

---

You are an engineering agent with your own server and full source access. Your mission: **build SkyHarnex from source, deeply audit the computer-use agent, fix every problem you find (starting with a known overlay-window bug), and report honestly.** Work carefully and do not claim anything you did not verify.

## Repositories

1. **Main repo (this product):** https://github.com/tomasrakpos/OpenHarnex
   - Work on branch `arena/d1ea3966-openharnex`. Create a work branch off it (e.g. `agent-audit/sky.8`) and open a PR back into it. If the repo is private and you lack access, ask for access first.
2. **Behavior reference (read-only benchmark, different stack — do NOT copy code):** https://github.com/walidboulanouar/freefall — "the open-source alternative to OpenAI Skydive": a voice+screen agent that streams while acting, with a fast-judge + big-planner model split and a very resilient stream. Our agent must reach the same robustness class: streaming narration while working, streams that do not break easily, and a stable/resilient run loop.

## What SkyHarnex is

- **OpenHarnex** — an existing React/Vite web app (do not touch its UI).
- **SkyHarnex desktop layer** (the product):
  - `desktop/` — Electron shell (secure `app://` loading of the built web app, tray, overlay window, OAuth helper).
  - `desktop/helper/` — native C# helper `SkyHelper.exe` (net8.0-windows, single-file): JSON-lines over stdio; masked screen capture (password fields blacked out via UI Automation), window listing, validated input injection, Esc×2 kill switch, built-in whisper voice typing (Whisper.net).
  - `src/features/sky/` — the floating overlay (chip/bar/panel morphs), settings panel, STT backends (web / **builtin whisper** / local server / cloud), provider bridge (OpenAI-compatible streaming), and the computer-use agent (`agent.ts`: observe → plan → safety gate → act, with retries and streaming narration).
  - `.github/workflows/windows-build.yml` — CI: web tests + build, .NET helper publish + ping smoke, NSIS Setup + Portable installers, auto-publish to a GitHub Release.

## Build it on your server

```bash
# Web (any OS; Node 22):
npm ci
npm run typecheck
npm test            # full unit suite
npm run test:dom    # DOM tests
npm run build       # dist/

# Desktop + native helper (Windows required for the installer; Linux can still lint/read):
cd desktop && npm install
# helper (on Windows): dotnet publish desktop/helper/SkyHelper.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o desktop/helper-publish
npm run dist        # NSIS Setup + Portable (Windows)
```

On a headless Linux server you can review-build the web app and audit all code; you cannot produce/verify the Windows installer or the helper EXE — say so honestly in the report. On a Windows server, run the packaged app end-to-end.

## Deep audit checklist (fix what you find)

1. **Agent loop** (`src/features/sky/agent.ts`): observe → plan → gate → act; `withRetry` (2 retries, abort-aware backoff), continue-on-transient-failure (stop only after 3 consecutive failures), instant stop semantics (AbortController + kill latch), token budget, step timeout, streaming narration (`onNarrate` → overlay say line, throttled).
2. **Provider bridge** (`src/features/sky/providerBridge.ts`): `streamChat` delta accumulation, JSON action parsing/validation, vision grounding, risk decider, error taxonomy.
3. **Safety** (`src/features/sky/safety.ts` + `types.ts` schema): gateAction rules — confirm for send/delete/buy/credential/security changes; allowlist/blocklist; private-app masking; the action schema must reject out-of-range coordinates, unknown kinds, empty type text; clipboard contents must never leak into descriptions.
4. **Voice typing** (`src/features/sky/stt.ts` + `desktop/helper/Program.cs` `stt.*`): builtin whisper path — model load (`stt.load`), PCM16/16 kHz chunk transcription (`stt.transcribe`), energy-VAD chunking, model download with progress (`sky:stt-download`), model path (BYOM `ggml-large-v3-turbo-q5_0.bin`) or download to the app-data `models/` dir; web/local/cloud fallbacks; clear Persian/English errors ("model-missing", mic denied, empty transcript).
5. **Overlay** (`src/features/sky/SkyOverlay.tsx`, `sky.css`, `desktop/main.js`): chip (96×86) / bar (300×72) / panel (338×500) morphs; window is resized (awaited `setOverlaySize`) BEFORE each morph so measure/paint never run against the old window size; click-through toggle; no close-flash; glow feather masks.
6. **Helper** (`desktop/helper/Program.cs`): capture masking correctness, action validation before injection, kill-switch latching, no secrets anywhere in logs/outputs.
7. **i18n**: every `sky.*` key exists in both English and Persian (`tests/i18nKeysExist.test.ts`).

## KNOWN BUG — fix/verify FIRST (overlay window position & feel)

**Symptom (user screenshot, packaged Setup on Windows 11):** the floating overlay (logo chip and the mic/speech box) opens in the **middle of the screen**. The user: *"Why is the floating window like this??? It should be at the TOP — it's really gotten bad."*

**Root cause (already found):** `desktop/main.js` `createOverlayWindow()` created the BrowserWindow with **no x/y** (Electron defaults to screen center) and `setOverlaySize()` preserved `y: bounds.y` — so the window lived mid-screen forever. A fix (commit "fix(overlay): window opens mid-screen") anchors creation + every resize to **top-center of the work area (`y = workArea.y + 16`)**. Your job:

1. Verify on a real Windows desktop: fresh start → chip at top-center; click icon → bar at top-center; ⋯ → panel top-center; ✕/close → chip; Esc path preserved.
2. Verify the sky.8 size-jump fix too: the box must open at its final size immediately (no "opens small then grows seconds later" on the icon or the ⋯ panel).
3. Check the mic/listening state ("Speech ..." box): it must render inside the bar at top-center, text not truncated/broken, interim transcript visible in the composer.
4. Multi-monitor: the overlay must anchor top-center of the display it currently lives on.
5. Polish what feels "really bad" visually: morph smoothness (0.22s eased), no flicker on state change, no layout jump when the say line appears.

**Acceptance:** on Windows, every overlay state is pinned top-center with smooth transitions and the app feels calm and predictable.

## Regression guardrails

- **Do not touch the existing OpenHarnex UI** — changes belong only in `src/features/sky/**`, `desktop/**`, `src/lib/i18n.ts` (`sky.*` keys), and `tests/skyHarnex.test.ts`.
- **Security:** never commit secrets; only the public anon/publishable Supabase key may appear (it already ships in the client bundle). No `service_role`/secret values anywhere — including logs, test fixtures, or docs.
- **No git tags / GitHub Releases** unless the owner explicitly asks (builds are CI artifacts; the owner separately manages a Release for downloads).
- **Naming:** product = SkyHarnex; installer stems `SkyHarnex-Setup/Portable-<version>`; version scheme `1.0.0-sky.N`.
- Keep English + Persian strings in sync.

## Deliverables

1. Fixes committed to your work branch + a clear PR description (what/why/how).
2. Test evidence: unit test output (must be green), build output, and — if you have Windows — screenshots/video of the overlay states and one end-to-end agent run (voice/text → plan → act on a real app).
3. If you can run the packaged app: download the whisper model from the settings (or point at `ggml-large-v3-turbo-q5_0.bin`) and verify Persian voice typing end-to-end.
4. **Honest report**: what you verified on real Windows vs. what you could not; every issue found (fixed + unfixed); how close the agent now is to the Freefall reference (streaming, resilience, stability).

---
_Generated for sky.8 (v1.0.0-sky.8). Owner: tomasrakpos._
