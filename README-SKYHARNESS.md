# OpenHarnex Desktop + SkyHarness

OpenHarnex (unchanged web UI/engine) packaged as a Windows desktop app,
with **SkyHarness** — a computer-use agent that sees your screen, hears
your voice, and acts on Windows using the *same* API keys and models you
already added in OpenHarnex. Private project; not for public release.

## Install

1. Download `SkyHarness-Setup-<version>.exe` (per-user install, no admin)
   or `SkyHarness-Portable-<version>.exe` (no install), plus
   `SHA256SUMS.txt`, and verify the hash.
2. SmartScreen may warn because v1 installers are signed only with a
   self-signed *test* certificate (or unsigned if built without one).
   Click **More info → Run anyway** only if you trust where you got the file.
3. The app appears in Start Menu / Desktop; uninstall via
   *Settings → Apps* (a proper Uninstaller is registered).

## Use

- Open **Settings → SkyHarness** (desktop only; the tab is hidden on web).
- **Enable SkyHarness**, pick a planner model (your own providers), mode:
  - **Guide** *(default)* — only shows what it would do. Nothing is clicked.
  - **Dry-run** — plans every step, injects nothing.
  - **Background** — tries UI Automation without moving your mouse;
    escalates to Drive only with your approval.
  - **Drive** — real mouse/keyboard control.
- The floating bar appears on top of other windows (it does not grab focus
  when shown, and is excluded from captures). Type a task or press the
  microphone and speak (push-to-talk).
- **Stop immediately:** the red stop button, or press **Esc twice**
  anywhere on Windows (the native helper watches for it globally).
- Sensitive actions (send, delete, buy, credentials, security settings,
  destructive shortcuts, typing into browsers/terminals/password fields)
  pop a confirmation with the exact action. Nothing is auto-approved.
- Browsers, password managers, terminals and Windows Settings are
  blocked by default; allowlist them in settings only if you mean it.
- **Private mode:** set a window-title fragment; only that window is
  captured, everything else is black and never sent.
- **Audit log:** Settings → SkyHarness shows every action (time, tool,
  target, result) and can be cleared. It never contains keys or content.
- **Voice:** Browser speech recognition (audio goes to your browser
  vendor's speech service), a local Whisper server on your machine
  (fully offline), or cloud transcription via *your* provider key.
  The settings show exactly where audio goes *before* first use.
  No audio is recorded while not listening.

## Google sign-in (desktop app)

The desktop app opens Google sign-in in its own child window and returns
here when done — no system-browser round trip. Required in the
**Supabase dashboard → Authentication → URL Configuration → Redirect
URLs**:

```
openharnex://auth/callback
```

This entry is **already configured** in the project (2026-12-22), and
CI builds from v1.0.0-sky.3 on bake `VITE_SUPABASE_URL` +
`VITE_SUPABASE_ANON_KEY` (public anon client key) into the bundle, so
sign-in works out of the box. The web (Cloudflare Pages) sign-in flow
is unchanged.

## Shortcuts

| Input | Effect |
| --- | --- |
| Mic button | Push-to-talk start/stop |
| Enter in bar | Send typed task |
| Red stop button | Stop task now, drop queued input |
| Esc × 2 (anywhere) | Kill switch: stop everything |

## Build it yourself (Windows)

Requires Node 22 and .NET 8 SDK.

```powershell
npm ci
npm run build
dotnet publish desktop/helper/SkyHelper.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o desktop/helper-publish
cd desktop; npm install; npm run dist   # -> desktop/release/SkyHarness-Setup-<ver>.exe + Portable
```

Or push this branch / run the workflow from the Actions tab:
`.github/workflows/windows-build.yml` builds on `windows-latest` and the
installers come down as a workflow artifact with `SHA256SUMS.txt`
(**no** GitHub Release is published — this project stays private).

## Known limits

- UAC/elevated windows cannot be controlled from a non-elevated helper.
- Some Chromium/Electron surfaces refuse Background (UIA-only) control
  and report `needs-focus`; SkyHarness then asks before using Drive.
- Browser voice recognition needs a reachable speech service; otherwise
  use the local Whisper server or type.
- A vision-capable model (yours) is required; without one SkyHarness
  refuses to run instead of acting blind.

See `docs/SKYHARNESS_ARCHITECTURE.md`, `docs/SKYHARNESS_SECURITY.md`,
`docs/SKYHARNESS_TESTING.md`, `docs/SKYHARNESS_MAPPING.md`, and the
takeover audit: `docs/SKYHARNESS_AUDIT_PLAN.md`,
`docs/SKYHARNESS_AUDIT_REPORT.md`, `docs/SKYHARNESS_ARTIFACT_INVENTORY.md`.
